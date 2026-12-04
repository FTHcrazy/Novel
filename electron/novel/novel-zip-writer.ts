/**
 * 最小 ZIP 写包器（自动备份专用，纯同步）
 *
 * 背景：自动备份在**退出路径**上也要能出包，而退出后 Promise 不保证 resolve，
 * 所以必须是同步实现。JSZip 2.x 的 `generate()` 是同步的，但 3.0 已移除
 * （实测 `This method has been removed in JSZip 3.0`，自动备份静默失败），
 * 3.x 只剩 `generateAsync`。与其为退出路径造一套「等异步完成」的复杂机制，
 * 不如用 Node 内置 zlib 手写 ZIP 容器 —— 本模块只有 ~120 行，且是纯函数，
 * vitest 可以直接测，还能和 JSZip.loadAsync 做往返互测。
 *
 * ZIP 结构（仅覆盖本项目需要的最小集）：
 *   [本地文件头 + 数据] × N
 *   [中央目录] × N
 *   [EOCD]
 *
 * - 压缩：`zlib.deflateRawSync`（method 8）。若压缩后反而更大（如已压缩
 *   的 manifest 或极短条目），自动改 STORE（method 0）原样存；
 * - CRC32：自带查表实现，不依赖 Node 版本（`zlib.crc32` 要 20.15+）；
 * - 文件名按 UTF-8 编码并置语言标志位（EFS）—— 本项目条目名都是 ASCII，
 *   这里仍按规范写，避免将来传中文文件名时在 Windows 解压器里乱码。
 */

import zlib from "node:zlib";

/** 单个待打包条目：文件名 + 原始字节 */
export interface ZipEntryInput {
  name: string;
  data: Buffer;
}

/** 打包选项：压缩等级（默认 1 —— 自动备份跑在主进程同步栈上，速度优先） */
export interface ZipBuildOptions {
  deflateLevel?: number;
  /** DOS 时间戳来源；默认 new Date() */
  timestamp?: Date;
}

// ── CRC32（查表实现） ──────────────────────────────────────────────────────

let crcTable: Uint32Array | null = null;

function getCrcTable(): Uint32Array {
  if (crcTable) return crcTable;
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  crcTable = table;
  return table;
}

/** ZIP 标准的 CRC-32（IEEE 802.3 多项式，初始值/终值都取反） */
export function crc32(data: Buffer): number {
  const table = getCrcTable();
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = table[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ── DOS 时间戳 ──────────────────────────────────────────────────────────────

/** ZIP 用的 DOS 时间：2 秒精度；日期从 1980 年起算 */
export function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const dosTime =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const dosDate =
    ((Math.max(date.getFullYear(), 1980) - 1980) << 9) |
    ((date.getMonth() + 1) << 5) |
    date.getDate();
  return { dosTime, dosDate };
}

// ── 容器拼装 ────────────────────────────────────────────────────────────────

const U16 = 2;
const U32 = 4;

/** 小端写入工具：避免逐字段手算 offset 出错 */
class ByteWriter {
  private chunks: Buffer[] = [];
  private length = 0;

  u16(value: number): this {
    const b = Buffer.alloc(U16);
    b.writeUInt16LE(value & 0xffff, 0);
    return this.push(b);
  }

  u32(value: number): this {
    const b = Buffer.alloc(U32);
    b.writeUInt32LE(value >>> 0, 0);
    return this.push(b);
  }

  bytes(b: Buffer): this {
    return this.push(b);
  }

  private push(b: Buffer): this {
    this.chunks.push(b);
    this.length += b.length;
    return this;
  }

  get lengthValue(): number {
    return this.length;
  }

  /** 无法在一个 Buffer 上随机写 offset，中央目录里要回填偏移 —— 拼好后再改 */
  toBuffer(): Buffer {
    return Buffer.concat(this.chunks, this.length);
  }
}

function writeDosTime(w: ByteWriter, t: { dosTime: number; dosDate: number }): void {
  w.u16(t.dosTime).u16(t.dosDate);
}

/** 文件名里的控制字符会让部分解压器直接拒包，当场拒绝而不是写出坏 zip */
function hasControlChar(name: string): boolean {
  for (let i = 0; i < name.length; i += 1) {
    if (name.charCodeAt(i) <= 0x1f) return true;
  }
  return false;
}

/**
 * 把条目打包成 ZIP 字节流（全同步、纯函数）。
 *
 * 抛错场景：空条目列表、文件名为空 / 含非法字符（控制字符）—— 这类是
 * 编程错误，宁可当场炸也不写出一份坏 zip 让恢复时才发现。
 */
export function buildZipBuffer(entries: ZipEntryInput[], options: ZipBuildOptions = {}): Buffer {
  if (entries.length === 0) throw new Error("ZIP 至少需要一个条目");
  const level = options.deflateLevel ?? 1;
  const { dosTime, dosDate } = toDosDateTime(options.timestamp ?? new Date());

  const local = new ByteWriter();
  const central = new ByteWriter();
  const eocd = new ByteWriter();

  for (const entry of entries) {
    if (!entry.name || hasControlChar(entry.name)) {
      throw new Error(`非法 ZIP 条目名: ${JSON.stringify(entry.name)}`);
    }
    const nameBytes = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const deflated = zlib.deflateRawSync(entry.data, { level });
    const useDeflate = deflated.length < entry.data.length;
    const payload = useDeflate ? deflated : entry.data;
    const method = useDeflate ? 8 : 0;
    const headerOffset = local.lengthValue;

    // 本地文件头（30 字节 + 文件名）
    local
      .u32(0x04034b50)
      .u16(20) // version needed
      .u16(0x0800) // flags：bit3 置 0（尺寸已预知），bit11 置 1（EFS，UTF-8 文件名）
      .u16(method);
    writeDosTime(local, { dosTime, dosDate });
    local
      .u32(crc)
      .u32(payload.length)
      .u32(entry.data.length)
      .u16(nameBytes.length)
      .u16(0) // extra len
      .bytes(nameBytes)
      .bytes(payload);

    // 中央目录头（46 字节 + 文件名）
    central
      .u32(0x02014b50)
      .u16(20) // version made by
      .u16(20) // version needed
      .u16(0x0800)
      .u16(method);
    writeDosTime(central, { dosTime, dosDate });
    central
      .u32(crc)
      .u32(payload.length)
      .u32(entry.data.length)
      .u16(nameBytes.length)
      .u16(0) // extra len
      .u16(0) // comment len
      .u16(0) // disk number start
      .u16(0) // internal attrs
      .u32(0) // external attrs
      .u32(headerOffset)
      .bytes(nameBytes);
  }

  const centralOffset = local.lengthValue;
  const centralSize = central.lengthValue;

  // EOCD（22 字节）
  eocd
    .u32(0x06054b50)
    .u16(0) // disk number
    .u16(0) // central directory disk
    .u16(entries.length)
    .u16(entries.length)
    .u32(centralSize)
    .u32(centralOffset)
    .u16(0); // comment len

  return Buffer.concat([local.toBuffer(), central.toBuffer(), eocd.toBuffer()]);
}
