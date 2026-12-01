/**
 * 行级文本对比（版本 diff 的纯函数内核）
 *
 * 为什么自己写：`diff` 系列包动辄 40KB+，而这里只要「按行比、能出增删」这一种
 * 形态 —— 且在 300px 宽的抽屉里展示，逐字符的精细 diff 反而看不清。
 *
 * 性能约束是真实存在的：一章 3000 字 ≈ 60 行，但作者可能一次对比整卷
 * （2000+ 行）。LCS 的动态规划是 O(n·m)，两个 2000 行的稿子就是 400 万格，
 * 在渲染进程里同步跑会直接卡住一帧以上。所以：
 * 1. 先剥掉公共前后缀（真实稿件的改动集中在中间，剥完通常只剩几十行）；
 * 2. 中间段仍然过大时**降级**成「整段删除 + 整段新增」—— diff 会粗一档，
 *    但结论（这一版整体换过）不错，且不会卡界面。
 */
export type DiffKind = "same" | "add" | "del";

export interface DiffLine {
  kind: DiffKind;
  text: string;
}

/** 中间段规模上限（两侧行数之积）：超过就降级成粗粒度对比 */
const MAX_DP_CELLS = 40_000;

function splitLines(text: string): string[] {
  // 空文本视为「零行」而不是「一个空行」：空章节参与对比时不该先冒出一行
  // 「删除了（空行）」，作者读到会以为丢了内容
  if (text === "") return [];
  return text.replace(/\r\n?/g, "\n").split("\n");
}

/**
 * 行级 diff：`before` → `after`。
 *
 * 输出是**顺序指令流**：`same` 原样保留、`del` 只在 before 里、`add` 只在 after 里。
 * 调用方按顺序渲染即可还原两侧（过滤掉 del 得 after，过滤掉 add 得 before）。
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);

  // 公共前缀 / 后缀先剥掉：绝大多数改动只涉及中间一小段
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }

  const aMid = a.slice(head, a.length - tail);
  const bMid = b.slice(head, b.length - tail);
  const middle = diffMiddle(aMid, bMid);

  const out: DiffLine[] = [];
  for (let i = 0; i < head; i += 1) {
    out.push({ kind: "same", text: a[i] });
  }
  out.push(...middle);
  // 后缀从尾部往前取，取够就停；顺序保持原序
  const tailStart = Math.max(head, a.length - tail);
  for (let i = tailStart; i < a.length; i += 1) {
    out.push({ kind: "same", text: a[i] });
  }
  // 不做输出截断：行数是「改了多少」的唯一依据，截了统计就跟着错。
  // 展示侧（快照抽屉）自己决定画多少行 —— 那是渲染取舍，不是 diff 的结论。
  return out;
}

/** 中间段：小规模走 LCS，大规模降级 */
function diffMiddle(a: string[], b: string[]): DiffLine[] {
  if (a.length === 0 && b.length === 0) return [];
  if (a.length === 0) return b.map((text) => ({ kind: "add" as const, text }));
  if (b.length === 0) return a.map((text) => ({ kind: "del" as const, text }));
  if (a.length * b.length > MAX_DP_CELLS) {
    return [
      ...a.map((text) => ({ kind: "del" as const, text })),
      ...b.map((text) => ({ kind: "add" as const, text })),
    ];
  }

  // LCS 表：dp[i][j] = a[i..] 与 b[j..] 的最长公共子序列长度
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp = new Uint16Array(rows * cols);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      dp[i * cols + j] =
        a[i] === b[j]
          ? dp[(i + 1) * cols + (j + 1)] + 1
          : Math.max(dp[(i + 1) * cols + j], dp[i * cols + (j + 1)]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
      out.push({ kind: "del", text: a[i] });
      i += 1;
    } else {
      out.push({ kind: "add", text: b[j] });
      j += 1;
    }
  }
  for (; i < a.length; i += 1) {
    out.push({ kind: "del", text: a[i] });
  }
  for (; j < b.length; j += 1) {
    out.push({ kind: "add", text: b[j] });
  }
  return out;
}

/** 增删行数统计（列表行上显示「+12 −3」用） */
export function countDiff(lines: readonly DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === "add") added += 1;
    else if (line.kind === "del") removed += 1;
  }
  return { added, removed };
}
