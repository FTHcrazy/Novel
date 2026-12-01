import { describe, expect, it } from "vitest";
import {
  buildContentTypesXml,
  buildDocxParts,
  buildDocumentRelsXml,
  buildDocumentXml,
  buildRootRelsXml,
  buildStylesXml,
  DOCX_PATHS,
  escapeDocxText,
} from "./docx-ooxml";
import type { DocxBlock } from "./docx-blocks";

describe("escapeDocxText", () => {
  it("转义五个 XML 特殊字符", () => {
    expect(escapeDocxText('a<b>c&d"e\'f')).toBe(
      "a&lt;b&gt;c&amp;d&quot;e&apos;f",
    );
  });

  it("剔除 XML 1.0 非法控制字符（0x0C 从 PDF 复制分页符时很常见）", () => {
    // 留着这一个字符，打包与写盘都不报错，Word 打开只会说「内容有问题」
    expect(escapeDocxText("上\u000C下\u0000!\u001F")).toBe("上下!");
  });

  it("保留正文排版需要的空白：全角空格 / 换行 / 制表", () => {
    expect(escapeDocxText("\u3000a\tb")).toBe("\u3000a\tb");
  });
});

const blocks: DocxBlock[] = [
  { kind: "book", text: "测试书" },
  { kind: "volume", text: "第一卷 · 风起" },
  { kind: "chapter", text: "第一章 灵潮起" },
  { kind: "body", text: "正文一段。", indent: true },
  { kind: "body", text: "原文缩进保留。", indent: false },
  { kind: "body", text: "" },
];

describe("buildDocumentXml 段落样式映射", () => {
  const xml = buildDocumentXml(blocks);

  it("四种角色各用各自样式，序号与标题原样进正文", () => {
    expect(xml).toContain('<w:pStyle w:val="BookTitle"/>');
    expect(xml).toContain('<w:pStyle w:val="VolumeTitle"/>');
    expect(xml).toContain('<w:pStyle w:val="ChapterTitle"/>');
    expect(xml).toContain("第一卷 · 风起");
  });

  it("正文缩进只靠 firstLineChars，不在文本里补空格", () => {
    expect(xml).toContain('<w:ind w:firstLine="480" w:firstLineChars="200"/>');
  });

  it("关掉缩进的正文走 BodyPlain（同一段文字，不套缩进）", () => {
    expect(xml).toContain('<w:pStyle w:val="BodyPlain"/>');
    expect(xml).toContain("原文缩进保留。");
  });

  it("空段落也能落地（分场景的空行）", () => {
    expect(xml).toContain('<w:p><w:pPr><w:pStyle w:val="BodyText"/><w:ind w:firstLine="480" w:firstLineChars="200"/></w:pPr><w:r><w:t xml:space="preserve"></w:t></w:r></w:p>');
  });

  it("卷 / 章带大纲级别，Word 导航窗格能当目录用", () => {
    expect(xml).toMatch(/<w:pStyle w:val="VolumeTitle"\/><w:outlineLvl w:val="0"\/>/);
    expect(xml).toMatch(/<w:pStyle w:val="ChapterTitle"\/><w:outlineLvl w:val="1"\/>/);
  });

  it("结尾带 sectPr（A4 + 常规页边距），否则 Word 用美式 Letter 且边距为 0", () => {
    expect(xml).toContain('<w:pgSz w:w="11906" w:h="16838"/>');
    expect(xml).toContain('<w:pgMar w:top="1440"');
  });

  it("每个 w:t 都带 xml:space=preserve（否则首尾空格被 Word 吃掉）", () => {
    const textNodes = xml.match(/<w:t[^>]*>/g) ?? [];
    expect(textNodes.length).toBeGreaterThan(0);
    for (const node of textNodes) expect(node).toContain('xml:space="preserve"');
  });
});

describe("buildStylesXml 样式表", () => {
  const xml = buildStylesXml();

  it("五个段落样式齐备（含 default 的 Normal）", () => {
    for (const id of ["BookTitle", "VolumeTitle", "ChapterTitle", "BodyText", "BodyPlain"]) {
      expect(xml).toContain(`w:styleId="${id}"`);
    }
    expect(xml).toContain('w:styleId="Normal"');
  });

  it("中文字体走 eastAsia，只写 ascii 会让汉字落到替代字体", () => {
    expect(xml).toContain('w:eastAsia="宋体"');
    expect(xml).toContain('w:ascii="Times New Roman"');
  });

  it("正文样式自带首行缩进，标题带 keepNext（别把章标题留在页脚）", () => {
    expect(xml).toMatch(/w:styleId="BodyText"[\s\S]*?w:firstLineChars="200"/);
    expect(xml).toMatch(/w:styleId="ChapterTitle"[\s\S]*?<w:keepNext\/>/);
  });
});

describe("包结构", () => {
  it("五个部件齐全，正文在前（部分阅读器要求第一条是 Content_Types）", () => {
    const parts = buildDocxParts(blocks);
    expect(parts.map((part) => part.path)).toEqual([
      DOCX_PATHS.contentTypes,
      DOCX_PATHS.rootRels,
      DOCX_PATHS.document,
      DOCX_PATHS.documentRels,
      DOCX_PATHS.styles,
    ]);
    expect(parts.every((part) => part.content.startsWith("<?xml"))).toBe(true);
  });

  it("Content_Types 声明了 rels/xml 默认类型与两个 Override", () => {
    const xml = buildContentTypesXml();
    expect(xml).toContain('Extension="rels"');
    expect(xml).toContain('PartName="/word/document.xml"');
    expect(xml).toContain('PartName="/word/styles.xml"');
  });

  it("包级关系指向正文部件，正文关系指向样式表（缺一条就是「文件已损坏」）", () => {
    expect(buildRootRelsXml()).toContain('Target="word/document.xml"');
    expect(buildDocumentRelsXml()).toContain('Target="styles.xml"');
  });

  it("部件里的标签成对（手写 XML 最容易漏的闭合）", () => {
    for (const part of buildDocxParts(blocks)) {
      const opens = (part.content.match(/<w:[a-zA-Z]+(?=[\s/>])/g) ?? []).length;
      const selfClosing = (part.content.match(/<w:[a-zA-Z]+[^>]*\/>/g) ?? []).length;
      const closes = (part.content.match(/<\/w:[a-zA-Z]+>/g) ?? []).length;
      expect(opens, `${part.path} 标签未闭合`).toBe(closes + selfClosing);
    }
  });
});
