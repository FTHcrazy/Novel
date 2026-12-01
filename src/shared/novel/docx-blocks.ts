/**
 * Word（.docx）导出的「段落模型」
 *
 * 与 `plain-text.ts` 的分工：
 * - `plain-text.ts` 产出**一串字符**（TXT 的全部内容）；
 * - 这里产出**带角色的段落数组**（书名 / 卷名 / 章名 / 正文行）。
 *
 * 为什么不直接复用 `buildBookPlainText` 再按 "\n" 切：TXT 里的空行、缩进、
 * 标题行都是**字面上的空格与换行**，而 Word 里它们分别是段落属性
 * （段后距 / `w:ind` 首行缩进 / `pStyle`）。把一段文字反解析回结构，等于
 * 在导出链路里重新实现一遍排版规则 —— 迟早和 TXT 侧分家。所以两边都从
 * 「卷 → 章 → 行」这同一份结构派生，只是渲染目标不同。
 *
 * 序号口径不在这里定：标题行直接调用 `plain-text.ts` 的
 * `buildChapterHeading` / `buildVolumeHeading`，与 TXT 导出共用同一个函数。
 */
import {
  buildChapterGroups,
  buildChapterHeading,
  buildChapterNumbers,
  buildVolumeHeading,
  type ExportNumberingOptions,
  type PlainTextChapter,
  type PlainTextVolume,
} from "./plain-text";

/** 段落角色：决定它在 Word 里用哪个段落样式 */
export type DocxBlockKind = "book" | "volume" | "chapter" | "body";

export interface DocxBlock {
  kind: DocxBlockKind;
  text: string;
  /**
   * 仅对 `body` 有意义：该行是否套「正文（首行缩进两字）」样式。
   * 作者在设置里关掉首行缩进时，正文按原样输出，不替他决定排版。
   */
  indent?: boolean;
}

/**
 * 正文按行切段，并按需剥掉行首空白。
 *
 * 为什么 docx 侧要**剥**而行首缩进交给样式（TXT 侧却是补全角空格）：
 * Word 的首行缩进是 `w:ind w:firstLineChars="200"`（2 字符），已经视觉缩进了；
 * 文本里再带两个全角空格，读者会看到「缩进 4 格」。所以两条导出链在这一步
 * 刻意走反方向 —— 这正是不复用 `normalizeParagraphIndent` 的原因。
 */
function bodyBlocks(content: string, indent: boolean): DocxBlock[] {
  // 统一换行符：从别处粘贴来的正文可能带 \r\n，留着会把 \r 渲染成方块
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  return lines.map((line) => ({
    kind: "body" as const,
    // 空行保留成空段落：作者用空行分场景（***），删掉会把两场戏并成一段
    text: indent ? line.replace(/^[\s\u3000]+/, "") : line,
    indent,
  }));
}

/** 单章：章标题 + 正文 */
export function buildChapterDocxBlocks(
  chapter: PlainTextChapter,
  chapterNumber: number,
  options: ExportNumberingOptions,
): DocxBlock[] {
  const indent = options.paragraphIndent !== false;
  return [
    { kind: "chapter", text: buildChapterHeading(chapter, chapterNumber, options) },
    ...bodyBlocks(chapter.content, indent),
  ];
}

/** 单卷：卷标题 + 卷内各章（章节序号取全书章序表，与界面一致） */
export function buildVolumeDocxBlocks(
  volume: PlainTextVolume,
  chapters: PlainTextChapter[],
  chapterNumbers: Map<string, number>,
  options: ExportNumberingOptions,
): DocxBlock[] {
  const blocks: DocxBlock[] = [{ kind: "volume", text: buildVolumeHeading(volume, options) }];
  for (const chapter of chapters
    .filter((item) => item.volumeId === volume.id)
    .sort((a, b) => a.sort - b.sort)) {
    blocks.push(
      ...buildChapterDocxBlocks(chapter, chapterNumbers.get(chapter.id) ?? 1, options),
    );
  }
  return blocks;
}

/** 整本：书名 + 按卷序逐卷（卷序 / 章序由 shared 的分组与编号派生） */
export function buildBookDocxBlocks(
  bookTitle: string,
  volumes: PlainTextVolume[],
  chapters: PlainTextChapter[],
  options: ExportNumberingOptions,
): DocxBlock[] {
  const chapterNumbers = buildChapterNumbers(volumes, chapters);
  const blocks: DocxBlock[] = [
    { kind: "book", text: bookTitle.trim() || "未命名作品" },
  ];
  for (const group of buildChapterGroups(volumes, chapters)) {
    blocks.push(
      ...buildVolumeDocxBlocks(group.volume, chapters, chapterNumbers, options),
    );
  }
  return blocks;
}
