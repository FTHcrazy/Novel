import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SNAPSHOT_CODEC_DEFLATE,
  SNAPSHOT_CODEC_PLAIN,
  decodeSnapshotContent,
  encodeSnapshotContent,
} from "./novel-snapshot-codec";

/** 一段有代表性的中文正文（400 字以上才会进压缩分支） */
const LONG = "他站在城墙上，看着远处的烽火一盏盏亮起来。".repeat(30);
const SHORT = "他站在城墙上。";

describe("快照正文编码：压不压得动", () => {
  it("短正文原样落盘（压完反而更大，不压）", () => {
    const packed = encodeSnapshotContent(SHORT);
    expect(packed.codec).toBe(SNAPSHOT_CODEC_PLAIN);
    expect(packed.content).toBe(SHORT);
  });

  it("长正文压成 BLOB，且体积明显变小", () => {
    const packed = encodeSnapshotContent(LONG);
    expect(packed.codec).toBe(SNAPSHOT_CODEC_DEFLATE);
    expect(Buffer.isBuffer(packed.content)).toBe(true);
    const before = Buffer.byteLength(LONG, "utf8");
    const after = (packed.content as Buffer).length;
    expect(after).toBeLessThan(before);
  });

  it("编码 → 解码无损（含换行与多字节字符）", () => {
    const text = `${LONG}\n\n第一段结尾。\n😀 emoji 与 ascii 混排`;
    const packed = encodeSnapshotContent(text);
    expect(decodeSnapshotContent(packed)).toBe(text);
  });
});

describe("快照正文解码：老数据与异常形态", () => {
  it("老行（codec 缺省 / plain 的 TEXT）原样返回", () => {
    expect(decodeSnapshotContent({ content: LONG })).toBe(LONG);
    expect(decodeSnapshotContent({ content: LONG, codec: SNAPSHOT_CODEC_PLAIN })).toBe(LONG);
  });

  it("plain 却拿到 BLOB（手工改库）时按 utf8 读出，不抛", () => {
    const blob = Buffer.from(LONG, "utf8");
    expect(decodeSnapshotContent({ content: blob, codec: SNAPSHOT_CODEC_PLAIN })).toBe(LONG);
  });

  it("标了 deflate 却是字符串时不炸整条装载链路（按原文返回）", () => {
    expect(
      decodeSnapshotContent({ content: LONG, codec: SNAPSHOT_CODEC_DEFLATE }),
    ).toBe(LONG);
  });
});

/**
 * 源码守卫：写入必须成对写 codec，读取必须过解码。
 *
 * 这几处漏了都**不报错**：漏写 codec 会让压缩后的 BLOB 被当成明文读成乱码；
 * 漏解码会让抽屉里显示乱码正文、点恢复把乱码写进章节。所以在源码层钉死。
 */
describe("快照编码：接入点守卫", () => {
  const HANDLERS = readFileSync(
    path.resolve(process.cwd(), "electron/handlers/novel/novel-handlers.ts"),
    "utf8",
  )
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

  it("自动快照与手动版本两条 INSERT 都写了 codec 列并传了编码结果", () => {
    expect(HANDLERS.match(/INSERT INTO novel_snapshots[^;]*codec/gi)?.length).toBe(2);
    expect(HANDLERS.match(/encodeSnapshotContent\(content\)/g)?.length).toBe(2);
  });

  it("快照列表读出正文时过解码（否则抽屉里是乱码）", () => {
    expect(HANDLERS).toContain("decodeSnapshotContent(row)");
  });

  it("崩溃恢复不再在 SQL 里比正文（BLOB 与 TEXT 永不相等，会条条误报）", () => {
    expect(HANDLERS).not.toContain("c.content <> s.content");
    expect(HANDLERS).toContain("decodeSnapshotContent({");
  });
});
