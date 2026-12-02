/**
 * 正文检索的文本原语（P2-12）。
 *
 * 为什么放进 shared：同一次「全书检索」要在**两个进程**里各算一半 ——
 * 主进程按 SQL 找出命中的章并算处数与片段（不把整本正文搬进渲染层），
 * 渲染层再给「正在编辑、改动还停在草稿里」的那一章补算一次。
 * 两边各写一份 countOccurrences / buildSearchSnippet 必然漂移（同一关键词
 * 主进程说 3 处、渲染层说 4 处），所以统一在这里。
 *
 * 只放纯函数：不碰 DOM、不碰 DB、不 import 任何页面模块。
 */

/**
 * 子串出现次数。
 *
 * 用 indexOf 循环而不是 `split(needle).length - 1`：后者会为每章分配一个
 * 全章大小的数组，长篇检索一次就是几百 MB 的临时分配。
 */
export function countTextOccurrences(text: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let at = text.indexOf(needle);
  while (at !== -1) {
    count += 1;
    at = text.indexOf(needle, at + needle.length);
  }
  return count;
}

/** 字符级截断，超出补省略号（用于列表摘要） */
export function truncateText(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, max).join("")}…`;
}

/**
 * 抽取命中词附近的片段，避免整章塞进检索结果。
 * @param radius 命中词前后各留多少字
 */
export function buildSearchSnippet(
  content: string,
  keyword: string,
  radius = 24,
): string {
  if (!keyword) return truncateText(content.replace(/\s+/g, " "), radius * 2);

  const plain = content.replace(/\s+/g, " ");
  const index = plain.toLowerCase().indexOf(keyword.toLowerCase());
  if (index === -1) return truncateText(plain, radius * 2);

  const start = Math.max(0, index - radius);
  const end = Math.min(plain.length, index + keyword.length + radius);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < plain.length ? "…" : "";
  return `${prefix}${plain.slice(start, end)}${suffix}`;
}
