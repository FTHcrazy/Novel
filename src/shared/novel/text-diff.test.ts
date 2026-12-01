import { describe, expect, it } from "vitest";
import { countDiff, diffLines } from "./text-diff";

describe("diffLines 行级对比", () => {
  it("完全相同的文本 → 全是 same", () => {
    const lines = diffLines("一\n二\n三", "一\n二\n三");
    expect(lines.every((line) => line.kind === "same")).toBe(true);
    expect(lines).toHaveLength(3);
  });

  it("中间改一行 → 前后仍是 same，改动处一删一增", () => {
    const lines = diffLines("一\n二\n三", "一\n改动\n三");
    expect(lines).toEqual([
      { kind: "same", text: "一" },
      { kind: "del", text: "二" },
      { kind: "add", text: "改动" },
      { kind: "same", text: "三" },
    ]);
  });

  it("只在末尾追加 → 全是 add", () => {
    const lines = diffLines("一", "一\n二\n三");
    expect(lines.slice(1)).toEqual([
      { kind: "add", text: "二" },
      { kind: "add", text: "三" },
    ]);
  });

  it("过滤 add / del 能还原两侧原文（顺序指令流的自洽性）", () => {
    const before = "甲\n乙\n丙\n丁";
    const after = "甲\n丙\n戊\n丁";
    const lines = diffLines(before, after);
    expect(lines.filter((l) => l.kind !== "add").map((l) => l.text).join("\n")).toBe(before);
    expect(lines.filter((l) => l.kind !== "del").map((l) => l.text).join("\n")).toBe(after);
  });

  it("\\r\\n 归一化：从别处粘贴的正文不该整篇都算「改过」", () => {
    const lines = diffLines("一\r\n二", "一\n二");
    expect(lines.every((line) => line.kind === "same")).toBe(true);
  });

  it("空章节 vs 有正文 → 全部是 add（新建后的首次对比）", () => {
    const lines = diffLines("", "一\n二");
    expect(lines).toEqual([
      { kind: "add", text: "一" },
      { kind: "add", text: "二" },
    ]);
  });

  it("超长文本降级成粗粒度对比，不卡死（不会退化成 O(n·m) 全表）", () => {
    const before = Array.from({ length: 400 }, (_, i) => `旧行 ${i}`).join("\n");
    const after = Array.from({ length: 400 }, (_, i) => `新行 ${i}`).join("\n");
    const started = Date.now();
    const lines = diffLines(before, after);
    expect(Date.now() - started).toBeLessThan(500);
    // 降级后仍能给出结论：有删有增
    expect(countDiff(lines)).toEqual({ added: 400, removed: 400 });
  });

  it("输出不截断：行数是「改了多少」的唯一依据，截了统计就跟着错", () => {
    const before = Array.from({ length: 1200 }, () => "旧").join("\n");
    const after = Array.from({ length: 1200 }, () => "新").join("\n");
    const lines = diffLines(before, after);
    expect(countDiff(lines)).toEqual({ added: 1200, removed: 1200 });
  });
});

describe("countDiff 统计", () => {
  it("分别数出新增与删除行", () => {
    expect(
      countDiff([
        { kind: "same", text: "x" },
        { kind: "add", text: "a" },
        { kind: "add", text: "b" },
        { kind: "del", text: "c" },
      ]),
    ).toEqual({ added: 2, removed: 1 });
  });

  it("空输入返回零", () => {
    expect(countDiff([])).toEqual({ added: 0, removed: 0 });
  });
});
