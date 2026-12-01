/**
 * Word（.docx）导出的 OOXML 生成
 *
 * 为什么手写而不引 `docx` 包：只需要「标题 + 正文段落」这一种版式，而 `docx`
 * 会往打包产物里多塞一个 2MB+ 的运行时；更要紧的是它自带一套排版抽象，
 * 我们要的口径（章序、卷序、首行缩进）已经在 shared 里定好了，再过一层
 * 反而要多写映射代码。这里生成的是**最小可用包**：4 个部件、
 * 5 个段落样式，Word / WPS / LibreOffice 都能直接打开。
 *
 * 这里是纯函数层（无 IO、无依赖），单元测试直接比对字符串 —— 这类代码
 * 出错的方式很隐蔽：少一个命名空间或 `Content_Types` 条目，生成过程不报错、
 * 文件能写盘，只是 Word 打开时说「文件已损坏」。所以下面每条结构约束都在
 * `docx-ooxml.test.ts` 里钉住。
 */
import type { DocxBlock } from "./docx-blocks";

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

/** 包内部件路径（顺序即打包顺序，测试按它逐项校验） */
export const DOCX_PATHS = {
  contentTypes: "[Content_Types].xml",
  rootRels: "_rels/.rels",
  document: "word/document.xml",
  documentRels: "word/_rels/document.xml.rels",
  styles: "word/styles.xml",
} as const;

/**
 * XML 文本清洗。
 *
 * 两件事缺一不可：
 * 1. 转义 `& < >`（`"` `'` 只出现在属性里，正文不转也能过，但转了一劳永逸）；
 * 2. **剔除 XML 1.0 不允许的控制字符**（0x00–0x08、0x0B、0x0C、0x0E–0x1F）。
 *    第 2 条是真正的坑：正文里混进一个 0x0C（从 PDF 复制分页符时很常见），
 *    XML 解析器直接判定文档非法 —— 而 JSZip 照样打包成功、文件照样写盘，
 *    用户双击时只看到「无法打开，内容有问题」。
 */
export function escapeDocxText(raw: string): string {
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

const W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE_DOC_REL =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const STYLES_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles";

/** 段落角色 → 样式 id */
const STYLE_OF: Record<DocxBlock["kind"], string> = {
  book: "BookTitle",
  volume: "VolumeTitle",
  chapter: "ChapterTitle",
  body: "BodyText",
};

export function buildContentTypesXml(): string {
  return (
    `${XML_HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `</Types>`
  );
}

/** 包级关系：告诉 Word「正文部件在哪」，缺了它文件就是一堆无名 zip 条目 */
export function buildRootRelsXml(): string {
  return (
    `${XML_HEAD}<Relationships xmlns="${REL_NS}">` +
    `<Relationship Id="rId1" Type="${OFFICE_DOC_REL}" Target="word/document.xml"/>` +
    `</Relationships>`
  );
}

/** 正文部件的内部关系：指向样式表 */
export function buildDocumentRelsXml(): string {
  return (
    `${XML_HEAD}<Relationships xmlns="${REL_NS}">` +
    `<Relationship Id="rIdStyles" Type="${STYLES_REL}" Target="styles.xml"/>` +
    `</Relationships>`
  );
}

/** 段落公用属性片段（缩进 / 间距 / 大纲级别） */
interface ParagraphOptions {
  align?: "center";
  /** 首行缩进两字：同时给 `firstLineChars`（字符数，中文版口径）与 `firstLine`（twips 兜底） */
  firstLineIndent?: boolean;
  /** 段前 / 段后间距（twips，1/20 磅） */
  before?: number;
  after?: number;
  /** 大纲级别：让 Word 的导航窗格能像目录一样展开 */
  outlineLevel?: number;
}

function styleParagraph(
  styleId: string,
  text: string,
  options: ParagraphOptions = {},
): string {
  const props: string[] = [`<w:pStyle w:val="${styleId}"/>`];
  if (options.outlineLevel !== undefined) {
    props.push(`<w:outlineLvl w:val="${options.outlineLevel}"/>`);
  }
  if (options.align) props.push(`<w:jc w:val="${options.align}"/>`);
  if (options.before !== undefined || options.after !== undefined) {
    const before = options.before ?? 0;
    const after = options.after ?? 0;
    props.push(`<w:spacing w:before="${before}" w:after="${after}"/>`);
  }
  if (options.firstLineIndent) {
    props.push('<w:ind w:firstLine="480" w:firstLineChars="200"/>');
  }

  // 空段落（作者用来分场景的空行）也要能落地：没有 w:r 时段落高度由
  // pPr 里的行距撑开，Word 会渲染成正常一行；带上空的 w:r 反而更稳
  const run = `<w:r><w:t xml:space="preserve">${escapeDocxText(text)}</w:t></w:r>`;
  return `<w:p><w:pPr>${props.join("")}</w:pPr>${run}</w:p>`;
}

/** 正文部件：标题按角色套样式，正文行按 indent 二选一 */
export function buildDocumentXml(blocks: readonly DocxBlock[]): string {
  const body = blocks
    .map((block) => {
      if (block.kind === "book") {
        return styleParagraph("BookTitle", block.text, { align: "center", after: 240 });
      }
      if (block.kind === "volume") {
        return styleParagraph("VolumeTitle", block.text, {
          align: "center",
          before: 360,
          after: 180,
          outlineLevel: 0,
        });
      }
      if (block.kind === "chapter") {
        return styleParagraph("ChapterTitle", block.text, {
          before: 240,
          after: 120,
          outlineLevel: 1,
        });
      }
      return block.indent === false
        ? styleParagraph("BodyPlain", block.text, {})
        : styleParagraph(STYLE_OF.body, block.text, { firstLineIndent: true });
    })
    .join("");

  // A4（11906×16838 twips）+ 2.54cm 四边距：Word 默认版心，读者不用再调
  const section =
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
    '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="851" w:footer="992" w:gutter="0"/>' +
    "</w:sectPr>";

  return `${XML_HEAD}<w:document xmlns:w="${W_NS}"><w:body>${body}${section}</w:body></w:document>`;
}

/**
 * 样式表。
 *
 * 字体给「宋体 + Times New Roman」组合：中文按 eastAsia 走宋体，西文/数字走
 * Times —— Word 在只设 `w:ascii` 时会给中文也套西文字体，导出的稿子里汉字
 * 是等宽的宋体替代字体（真机看着「不像书稿」）。
 */
export function buildStylesXml(): string {
  const style = (
    id: string,
    name: string,
    pPr: string,
    rPr: string,
  ): string =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>` +
    `<w:qFormat/><w:pPr>${pPr}</w:pPr><w:rPr>${rPr}</w:rPr></w:style>`;

  const fonts = (size: number, bold: boolean): string =>
    '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/>' +
    (bold ? "<w:b/><w:bCs/>" : "") +
    `<w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`;

  return (
    `${XML_HEAD}<w:styles xmlns:w="${W_NS}">` +
    `<w:docDefaults><w:rPrDefault><w:rPr>${fonts(24, false)}</w:rPr></w:rPrDefault>` +
    // 1.5 倍行距（line=360 auto）是中文书稿的通行值；单倍在大屏上挤成一片
    `<w:pPrDefault><w:pPr><w:spacing w:line="360" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>` +
    style("BookTitle", "书名", '<w:jc w:val="center"/><w:spacing w:after="240"/>', fonts(44, true)) +
    style(
      "VolumeTitle",
      "卷标题",
      '<w:keepNext/><w:jc w:val="center"/><w:spacing w:before="360" w:after="180"/><w:outlineLvl w:val="0"/>',
      fonts(36, true),
    ) +
    style(
      "ChapterTitle",
      "章标题",
      '<w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="1"/>',
      fonts(30, true),
    ) +
    style(
      "BodyText",
      "正文",
      '<w:ind w:firstLine="480" w:firstLineChars="200"/><w:jc w:val="both"/>',
      fonts(24, false),
    ) +
    style("BodyPlain", "正文（不缩进）", '<w:jc w:val="both"/>', fonts(24, false)) +
    `</w:styles>`
  );
}

/** 一次性拿到全部部件：打包层只管照单写 zip，不再关心 OOXML 细节 */
export function buildDocxParts(
  blocks: readonly DocxBlock[],
): Array<{ path: string; content: string }> {
  return [
    { path: DOCX_PATHS.contentTypes, content: buildContentTypesXml() },
    { path: DOCX_PATHS.rootRels, content: buildRootRelsXml() },
    { path: DOCX_PATHS.document, content: buildDocumentXml(blocks) },
    { path: DOCX_PATHS.documentRels, content: buildDocumentRelsXml() },
    { path: DOCX_PATHS.styles, content: buildStylesXml() },
  ];
}
