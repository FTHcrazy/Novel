import { describe, expect, it } from "vitest";
import {
  buildBookDocxBlocks,
  buildChapterDocxBlocks,
  buildVolumeDocxBlocks,
} from "./docx-blocks";
import type { ExportNumberingOptions, PlainTextChapter, PlainTextVolume } from "./plain-text";

const options: ExportNumberingOptions = {
  numberStyle: "chinese",
  chapterSuffix: "章",
  volumeSuffix: "卷",
};

const chapter = (over: Partial<PlainTextChapter> = {}): PlainTextChapter => ({
  id: "c1",
  volumeId: "v1",
  title: "灵潮起",
  content: "第一段。\n第二段。",
  sort: 1,
  ...over,
});

const volume = (over: Partial<PlainTextVolume> = {}): PlainTextVolume => ({
  id: "v1",
  name: "风起",
  sort: 1,
  ...over,
});

describe("buildChapterDocxBlocks 段落切分", () => {
  it("标题行与 TXT 同一口径（第一章 灵潮起）", () => {
    const blocks = buildChapterDocxBlocks(chapter(), 1, options);
    expect(blocks[0]).toEqual({ kind: "chapter", text: "第一章 灵潮起" });
  });

  it("正文按行切段，行首空白剥掉（缩进交给 Word 的 firstLineChars）", () => {
    const blocks = buildChapterDocxBlocks(
      chapter({ content: "\u3000\u3000第一段。\n  第二段。" }),
      1,
      options,
    );
    expect(blocks.slice(1)).toEqual([
      { kind: "body", text: "第一段。", indent: true },
      { kind: "body", text: "第二段。", indent: true },
    ]);
  });

  it("作者关掉首行缩进时正文原样输出（不替他决定排版）", () => {
    const blocks = buildChapterDocxBlocks(
      chapter({ content: "\u3000\u3000第一段。" }),
      1,
      { ...options, paragraphIndent: false },
    );
    expect(blocks[1]).toEqual({ kind: "body", text: "\u3000\u3000第一段。", indent: false });
  });

  it("空行保留成空段落：作者用它分场景，删掉会把两场戏并成一段", () => {
    const blocks = buildChapterDocxBlocks(
      chapter({ content: "上\uff0c\n\n下。" }),
      1,
      options,
    );
    expect(blocks.map((block) => block.text)).toEqual(["第一章 灵潮起", "上，", "", "下。"]);
  });

  it("\\r\\n 归一化：留着 \\r 在 Word 里会渲染成方块", () => {
    const blocks = buildChapterDocxBlocks(chapter({ content: "上\r\n下" }), 1, options);
    expect(blocks[1].text).toBe("上");
    expect(blocks[2].text).toBe("下");
  });
});

describe("buildVolumeDocxBlocks 卷内范围", () => {
  const chapters = [
    chapter({ id: "c1", sort: 1 }),
    chapter({ id: "c2", sort: 2, title: "入城" }),
    chapter({ id: "c9", volumeId: "v2", sort: 1, title: "别卷" }),
  ];
  const numbers = new Map([
    ["c1", 1],
    ["c2", 2],
    ["c9", 7],
  ]);

  it("只收本卷的章，按 sort 排序，序号取全书章序表", () => {
    const blocks = buildVolumeDocxBlocks(volume(), chapters, numbers, options);
    expect(blocks[0]).toEqual({ kind: "volume", text: "第一卷 · 风起" });
    expect(blocks.filter((block) => block.kind === "chapter").map((b) => b.text)).toEqual([
      "第一章 灵潮起",
      "第二章 入城",
    ]);
  });

  it("占位卷名不裸写（未命名卷 → 只写序号）", () => {
    const blocks = buildVolumeDocxBlocks(
      volume({ name: "未命名卷" }),
      chapters,
      numbers,
      options,
    );
    expect(blocks[0].text).toBe("第一卷");
  });
});

describe("buildBookDocxBlocks 整本装配", () => {
  const volumes = [volume({ id: "v1", sort: 1 }), volume({ id: "v2", sort: 2, name: "别卷" })];
  const chapters = [
    chapter({ id: "c2", sort: 2, title: "入城" }),
    chapter({ id: "c1", sort: 1 }),
    chapter({ id: "c9", volumeId: "v2", sort: 1, title: "别卷第一章" }),
  ];

  it("书名在最前，卷按 sort，章序跨卷连续", () => {
    const blocks = buildBookDocxBlocks("测试书", volumes, chapters, options);
    expect(blocks[0]).toEqual({ kind: "book", text: "测试书" });
    expect(blocks.filter((block) => block.kind === "volume").map((b) => b.text)).toEqual([
      "第一卷 · 风起",
      "第二卷 · 别卷",
    ]);
    expect(blocks.filter((block) => block.kind === "chapter").map((b) => b.text)).toEqual([
      "第一章 灵潮起",
      "第二章 入城",
      "第三章 别卷第一章",
    ]);
  });

  it("空书名退化为「未命名作品」，不留一个空标题段", () => {
    const blocks = buildBookDocxBlocks("   ", volumes, chapters, options);
    expect(blocks[0].text).toBe("未命名作品");
  });
});
