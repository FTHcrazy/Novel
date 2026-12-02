/**
 * 历史快照正文的落盘编码（P2-13 快照表体积）。
 *
 * 为什么会胖：`novel_snapshots` 每章环形保留 20 版**全文**副本。2000 章 × 3000 字
 * ≈ 1.2 亿字符，中文按 UTF-8 三字节算就是 300 MB 量级的单表 —— 备份包里也是这个数。
 *
 * 做法：写入时 raw deflate 压缩（中文正文压缩比通常 2.5~3 倍），读取时按 `codec`
 * 解压。老库里的行 `codec = 'plain'`（列默认值），照原样读，不需要数据迁移。
 *
 * 两条边界：
 * 1. **压不小就别压**：几百字的短章、已高度压缩的文本，deflate 头 + 解压开销
 *    反而更大，直落后 codec 仍写 `plain`。
 * 2. **codec 与类型不符时不抛错**：`deflate` 却拿到字符串（手工改库 / 半截迁移）
 *    说明数据已被破坏，此时按原文返回比抛穿整条装载链路更安全 —— 作者至少要
 *    能看见自己的稿子并手动存一份。
 */
import { deflateRawSync, inflateRawSync } from "node:zlib";

export const SNAPSHOT_CODEC_PLAIN = "plain";
export const SNAPSHOT_CODEC_DEFLATE = "deflate";

/**
 * 低于这个长度不压：deflate 的最小收益区在 400 字以上，
 * 再短的话「压完更大」的概率明显上升。
 */
const MIN_COMPRESS_CHARS = 400;

/** 快照正文行（`codec` 可缺省：老库 / 老查询可能不 select 它） */
export interface SnapshotContentRow {
  content: string | Buffer;
  codec?: string | null;
}

/** 落盘前的编码结果：content 为 Buffer 时按 BLOB 存，为字符串时是 TEXT */
export interface EncodedSnapshotContent {
  content: string | Buffer;
  codec: string;
}

/**
 * 编码快照正文。
 * @param content 作者正文（渲染层算好传入的那一份）
 */
export function encodeSnapshotContent(content: string): EncodedSnapshotContent {
  if (content.length < MIN_COMPRESS_CHARS) {
    return { content, codec: SNAPSHOT_CODEC_PLAIN };
  }
  const packed = deflateRawSync(Buffer.from(content, "utf8"), { level: 6 });
  if (packed.length >= Buffer.byteLength(content, "utf8")) {
    return { content, codec: SNAPSHOT_CODEC_PLAIN };
  }
  return { content: packed, codec: SNAPSHOT_CODEC_DEFLATE };
}

/**
 * 解码快照正文（对 `plain` / 老行零成本透传）。
 * @param row 至少含 content，codec 缺省按 plain 处理
 */
export function decodeSnapshotContent(row: SnapshotContentRow): string {
  const raw = row.content;
  if (row.codec !== SNAPSHOT_CODEC_DEFLATE) {
    return typeof raw === "string" ? raw : raw.toString("utf8");
  }
  if (typeof raw === "string") return raw;
  return inflateRawSync(raw).toString("utf8");
}
