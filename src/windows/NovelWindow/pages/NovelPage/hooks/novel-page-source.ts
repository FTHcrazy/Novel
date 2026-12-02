/**
 * 「useNovelPage 源码视图」—— 供源码型守卫使用（P2-11 第二刀的配套件）。
 *
 * 为什么需要它：AI 五域（润色 / 续写 / 摘要 / 抽取 / 救援）从 `useNovelPage`
 * 拆成七个 hook 之后，那些「钉行为」的守卫还在按老路径 `readFileSync(useNovelPage.ts)`
 * 断言 `expect(SRC).toContain(...)`，于是**代码没坏、测试先红**。
 *
 * 两种错误的修法，这里选了后者：
 * 1. 把断言改成「去哪个文件找」—— 守卫从此绑死文件布局，下一次拆分又要全改一遍；
 * 2. 给守卫一个**拼装视图**：按声明顺序把拆分后的文件接起来，函数体照样连续，
 *    断言一个字都不用动。
 *
 * ⚠️ 拼接顺序有语义：`bodyOf(name, endMarker)` 依赖「函数 A 的后面紧跟函数 B」。
 * 顺序按「上游 → 下游」（门控 → payload → 五域）排列，与拆分前的原始顺序一致。
 * 新增 AI 域文件时要加进 `USE_NOVEL_PAGE_PARTS`，否则它的断言会静默落空。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

/** 拆分后组成页面的文件，顺序 = 拆分前在 `useNovelPage.ts` 里的声明顺序 */
export const USE_NOVEL_PAGE_PARTS = [
  // 组合层本体（含模板 / 批量 / 位置记忆等非 AI 域）
  "useNovelPage.ts",
  // AI 共用底座与按范围取正文
  "useNovelAiGate.ts",
  "useNovelAiPayload.ts",
  // 五个功能域
  "useNovelAiPolish.ts",
  "useNovelAiContinuation.ts",
  "useNovelAiSummary.ts",
  "useNovelAiExtract.ts",
  "useNovelAiRescue.ts",
  // 起名插入与建卡（naming adopt 上报产地，P2-11 第三刀拆出）
  "useNovelEntityPageActions.ts",
] as const;

const HOOKS_DIR = path.resolve(
  process.cwd(),
  "src/windows/NovelWindow/pages/NovelPage/hooks",
);

/** 读单个文件（需要「只在某个文件里找」的断言，例如静态 Modal 检查） */
export function readHookSource(file: string): string {
  return readFileSync(path.join(HOOKS_DIR, file), "utf8");
}

/**
 * 拼装后的源码视图：拆分前后对守卫而言是同一份源码。
 *
 * 分隔符用纯换行（不加注释）：`stripComments()` / `not.toContain()` 这类
 * 反向断言不该被我们自己的分隔标记喂出假结果。
 */
export function readNovelPageSource(): string {
  return USE_NOVEL_PAGE_PARTS.map((file) => readHookSource(file)).join("\n");
}

/**
 * 取一个「顶层 `const xxx = useCallback(`」到 `endMarker` 之间的函数体。
 *
 * 为什么不用固定宽度兜底（老写法的 `start + 4000`）：拼接视图里相邻文件是
 * 首尾相接的，一个 4000 字的窗口可能跨过两三个域，把**别的域**的 `modal.confirm`
 * 也算进来 —— 那会让「续写必须先确认」这种断言变成假绿。
 *
 * 所以兜底改成「切到下一个顶层声明为止」：hook 体内的嵌套缩进都 >= 4 空格，
 * 2 空格的 `const` / `function` / 段落注释就是当前 hook 的边界。
 */
export function sliceHookBody(
  source: string,
  name: string,
  endMarker?: string,
  label = name,
): string {
  const start = source.indexOf(`const ${name} = useCallback(`);
  if (start < 0) {
    throw new Error(`找不到 ${label}：源码里没有 \`const ${name} = useCallback(\``);
  }
  if (endMarker) {
    const end = source.indexOf(endMarker, start + 1);
    if (end > start) return source.slice(start, end);
  }
  const nextDecl = /\n(?: {2}(?:const |let |function |\/\*\*|return \{)|\})/.exec(
    source.slice(start + 1),
  );
  if (!nextDecl) return source.slice(start);
  return source.slice(start, start + 1 + nextDecl.index);
}
