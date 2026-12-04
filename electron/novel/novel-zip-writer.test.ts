/**
 * 自研 ZIP 写包器单测。
 *
 * 最硬的一条是「与 JSZip.loadAsync 往返互测」：JSZip 是第三方标准实现，
 * 它能解析我们手写的容器并读回原字节，等价于格式正确性验证 —— 比断言
 * 原始字节可靠得多（2026-12-03 事故教训：JSZip 3.x 移除了同步 generate()，
 * 自动备份静默失败，故此处用 loadAsync 当裁判）。
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { buildZipBuffer, crc32, toDosDateTime } from "./novel-zip-writer";

describe("crc32", () => {
  it("标准校验向量（IEEE 802.3 多项式）", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
    expect(crc32(Buffer.from(""))).toBe(0);
    expect(crc32(Buffer.from("hello"))).toBe(0x3610a686);
  });
});

describe("toDosDateTime", () => {
  it("按 ZIP 规范编码（日期从 1980 年起算，时间 2 秒精度）", () => {
    const { dosTime, dosDate } = toDosDateTime(new Date(2026, 11, 3, 16, 25, 37));
    expect(dosDate).toBe(((2026 - 1980) << 9) | (12 << 5) | 3);
    expect(dosTime).toBe((16 << 11) | (25 << 5) | Math.floor(37 / 2));
  });

  it("1970 年份回退到 1980 下限（DOS 格式 earliest year）", () => {
    const { dosDate } = toDosDateTime(new Date(1970, 0, 1, 0, 0, 0));
    expect(dosDate).toBe((1 << 5) | 1); // 1980-01-01
  });
});

describe("buildZipBuffer：容器正确性（JSZip 往返互测）", () => {
  it("JSZip 能解析并原样读回条目（DEFLATE 路径）", async () => {
    const text = Buffer.from("这是一段会被压缩的中文正文。".repeat(200), "utf8");
    const zip = buildZipBuffer([
      { name: "novel.db", data: text },
      {
        name: "manifest.json",
        data: Buffer.from(JSON.stringify({ exportedAt: "2026-12-03" }), "utf8"),
      },
    ]);
    const loaded = await JSZip.loadAsync(zip);
    const files = Object.keys(loaded.files).sort();
    expect(files).toEqual(["manifest.json", "novel.db"]);
    const back = await loaded.file("novel.db")!.async("nodebuffer");
    expect(back.equals(text)).toBe(true);
    const manifest = await loaded.file("manifest.json")!.async("string");
    expect(JSON.parse(manifest)).toEqual({ exportedAt: "2026-12-03" });
  });

  it("大数据（几 MB）压缩往返不损坏", async () => {
    const big = Buffer.alloc(3 * 1024 * 1024);
    for (let i = 0; i < big.length; i += 4096) {
      big.write(`第${i}段`, i, "utf8");
    }
    const zip = buildZipBuffer([{ name: "big.db", data: big }]);
    const loaded = await JSZip.loadAsync(zip);
    const back = await loaded.file("big.db")!.async("nodebuffer");
    expect(back.equals(big)).toBe(true);
  });

  it("压缩不划算的短条目自动降级 STORE，JSZip 仍可读回", async () => {
    const tiny = Buffer.from("ok", "utf8");
    const zip = buildZipBuffer([{ name: "tiny.txt", data: tiny }]);
    const loaded = await JSZip.loadAsync(zip);
    expect((await loaded.file("tiny.txt")!.async("nodebuffer")).equals(tiny)).toBe(true);
    // ZIP 本地文件头第 8 字节起是 compression method：0=STORE, 8=DEFLATE
    expect(zip.readUInt16LE(8)).toBe(0);
  });

  it("deflateLevel: 6 也能往返（与手动导出同一等级）", async () => {
    const data = Buffer.from("level6".repeat(100), "utf8");
    const zip = buildZipBuffer([{ name: "a.txt", data }], { deflateLevel: 6 });
    const loaded = await JSZip.loadAsync(zip);
    expect((await loaded.file("a.txt")!.async("nodebuffer")).equals(data)).toBe(true);
  });

  it("非法输入当场抛错：空条目列表 / 空文件名 / 控制字符", () => {
    expect(() => buildZipBuffer([])).toThrow("至少需要一个条目");
    expect(() => buildZipBuffer([{ name: "", data: Buffer.alloc(1) }])).toThrow("非法 ZIP 条目名");
    expect(() =>
      buildZipBuffer([{ name: "bad\u0000name", data: Buffer.alloc(1) }]),
    ).toThrow("非法 ZIP 条目名");
  });
});
