/**
 * 编辑器（NovelPage）E2E helper。
 *
 * 存在的理由：编辑器的排版抽屉 / 查找面板 / 状态条都不是「一个按钮一个名字」
 * 的形态 —— 四颗滑块没有可访问名、查找面板在 CodeMirror 的 panel 容器里
 * （React 树之外）、排版值散落在 computed style 与 CSS 自定义属性上。
 * 这些口径只写一次，spec 里只表达「用户在做什么」。
 *
 * 选择器纪律（AGENTS §6.10 + 设计稿 §3.0 的四级优先）：
 * T1 role/testid 优先；取不到才降到 T3 应用自有 class，并逐处注明文件:行出处。
 * 禁止 `.ant-*`、`nth-child`、`:nth()`、`text=`。
 */
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";

/** 正文宿主：CodeMirror 的 contenteditable（不用 `.cm-*` 类名，那是第三方 T4） */
export function editorContent(page: Page): Locator {
  return page.getByTestId("editor-host").locator('[contenteditable="true"]');
}

/** 编辑器根：应用自有 class，仅用于把「正文区」与「章节树」区分开 */
export function editorRoot(page: Page): Locator {
  // T3 `.nv-editor`（EditorPane/index.tsx:1175）。用它而不是 xpath 向上找祖先：
  // 目标 class 是应用自有的语义容器，过滤条件又是它必须包含正文宿主
  return page.locator(".nv-editor").filter({ has: page.getByTestId("editor-host") });
}

/**
 * 打开「排版与偏好」抽屉，返回抽屉根（调用方一律作用域化使用）。
 *
 * 抽屉是 `<aside class="nv-setting">`（SettingsDrawer/index.tsx:112），
 * 收起态 `visibility: hidden`（SettingsDrawer/index.scss:19-33），
 * 所以 `toBeVisible()` 就是可靠的「已打开」判据。
 * 页面上的另一个 `<aside>` 是右栏 `.nv-panel`，按标题文案区分。
 */
export async function openSettingsDrawer(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "排版与偏好" }).click();
  const drawer = page.getByRole("complementary").filter({ hasText: "排版与偏好" });
  await expect(drawer).toBeVisible();
  return drawer;
}

/**
 * 抽屉里的某一颗滑块。
 *
 * 为什么不能用 `getByRole("slider", { name: "字号" })`：产品只给了 `<label>字号</label>`
 * 兄弟节点，没有 `aria-label` / `aria-labelledby`（SettingsDrawer/index.tsx:126-162），
 * 四颗滑块在可访问树里同名。所以退到 T3 行容器（`.nv-setting__row`，同上 :124）
 * + 行内文本过滤 —— 这是本仓唯一还缺可访问名的交互控件。
 */
export function sliderIn(scope: Locator, label: string): Locator {
  return scope
    .locator(".nv-setting__row")
    .filter({ hasText: label })
    .getByRole("slider");
}

/**
 * 把滑块推到家（`Home` = min，`End` = max）。
 *
 * 键盘语义由 `@rc-component/slider` 提供（`es/Handles/Handle.js:80-100`），
 * 不用鼠标点轨道：轨道几何位置随窗口宽度漂移，是挤压用例的天敌。
 */
export async function setSliderExtreme(
  slider: Locator,
  at: "min" | "max",
): Promise<void> {
  // 先显式 focus：抽屉刚打开时可能还在 visibility 过渡里，press 的隐式 focus 不可靠
  await slider.focus();
  await slider.press(at === "min" ? "Home" : "End");
}

/** 正文的真实排版观感（测得出来的那一层：computed style + 内联自定义属性） */
export interface TypographyProbe {
  /** `.cm-content` 的 computed font-size（由主题 `&` 选择器继承下来） */
  fontSize: string;
  /** `.cm-content` 的 computed line-height（主题里是数字倍数，Chromium 折算成 px） */
  lineHeight: string;
  /** `.nv-editor` 上的 `--nv-indent`（首行缩进，开关导致 "2em" / "0"） */
  indentVar: string;
  /** `.nv-editor` 上的 `--nv-paragraph-spacing`（段间距，em 单位） */
  paragraphVar: string;
}

/**
 * 读正文排版观感。
 *
 * 依据：`buildTheme` 把 fontSize 写进 `EditorView.theme` 的 `&`（EditorPane/index.tsx:228-236），
 * lineHeight 写在 `.cm-content`（:240-243）；两个 CSS 变量挂在 `.nv-editor` 的内联
 * style 上（:1178-1187）。所以字号从正文宿主取、变量从编辑器根取。
 */
export async function readTypography(page: Page): Promise<TypographyProbe> {
  const root = editorRoot(page);
  await expect(root).toHaveCount(1);
  return root.evaluate((element) => {
    // 阅读模式下 contenteditable 会变成 "false"，这里按属性存在性取，不锁值
    const host = element.querySelector<HTMLElement>("[contenteditable]");
    if (!host) throw new Error("正文宿主（contenteditable）不存在");
    const hostStyle = getComputedStyle(host);
    const rootStyle = getComputedStyle(element);
    return {
      fontSize: hostStyle.fontSize,
      lineHeight: hostStyle.lineHeight,
      indentVar: rootStyle.getPropertyValue("--nv-indent").trim(),
      paragraphVar: rootStyle.getPropertyValue("--nv-paragraph-spacing").trim(),
    };
  });
}

/** 在正文里键入（先点正文拿到焦点：CodeMirror 的 keymap 只在它自己的 DOM 里生效） */
export async function typeInEditor(
  page: Page,
  text: string,
  delay = 12,
): Promise<void> {
  const body = editorContent(page);
  await expect(body).toBeVisible();
  await body.click();
  await page.keyboard.type(text, { delay });
}

/** 等顶栏保存指示器翻到 saved（= 防抖落库真的完成，不只是内存里改了） */
export async function waitSaved(page: Page): Promise<void> {
  // data-save-state 是产品为自动化/用户显式挂的锚点（NovelTopBar/index.tsx:359-360）
  await expect(page.getByTestId("editor-save-state")).toHaveAttribute(
    "data-save-state",
    "saved",
    { timeout: 15_000 },
  );
}

/**
 * 打开查找 / 替换面板（CodeMirror 原生 DOM 面板），返回面板根。
 *
 * 必须先点正文：`Mod-f` / `Mod-h` 绑在 CodeMirror 的 keymap 上（EditorPane/index.tsx:628-629），
 * 不在窗口级 —— 焦点跑到顶栏时按键不会进面板。
 */
export async function openFindPanel(
  page: Page,
  mode: "find" | "replace",
): Promise<Locator> {
  await editorContent(page).click();
  await page.keyboard.press(mode === "replace" ? "Control+h" : "Control+f");
  const panel = page.getByRole("search", { name: "查找与替换" });
  await expect(panel).toBeVisible();
  return panel;
}

/**
 * 查找面板的命中计数节点。
 *
 * T3 `.nv-find__count`（find-panel.ts:72）：这是全批唯一一个「既没有 role 也没有
 * testid」的节点 —— 它在 CodeMirror 的 panel 容器里（React 树之外，加不了 testid）。
 * 文案口径见 find-panel.ts:503-527：`${当前} / ${总数}`、`无结果`、`表达式无效`。
 */
export function findCount(panel: Locator): Locator {
  return panel.locator(".nv-find__count");
}

/** 把 `"1 / 2"` 解析成总数；无法解析时返回 -1（让断言给出可读的失败） */
export function parseFindTotal(text: string): number {
  const match = /\d+\s*\/\s*(\d+)/.exec(text);
  return match ? Number(match[1]) : -1;
}

/** 底部状态条的可读快照 */
export interface StatusBarProbe {
  /** 「本章 N 字」整段文案 */
  chapter: string;
  /** 「今日新增 N 字」整段文案 */
  today: string;
  /** 「今日目标 N 字」整段文案 */
  goal: string;
  /** 进度条的 aria-valuenow（0–100，`calcGoalProgress` 的取整结果） */
  progress: number;
}

/**
 * 读底部状态条。
 *
 * T3 `.nv-status__item` / `.nv-status__goal-label`（StatusBar/index.tsx:63/71/77-79）：
 * 三处都是纯文本节点，没有任何 role；进度条本身是 `role="progressbar"`
 * 带 `aria-valuenow`（:80-86），所以进度走 T1。
 */
export async function readStatusBar(page: Page): Promise<StatusBarProbe> {
  return page.evaluate(() => {
    const compact = (text: string | null | undefined): string =>
      (text ?? "").replace(/\s+/g, " ").trim();
    const items = Array.from(document.querySelectorAll(".nv-status__item")).map(
      (element) => compact(element.textContent),
    );
    const bar = document.querySelector('[role="progressbar"]');
    return {
      chapter: items.find((text) => text.startsWith("本章")) ?? "",
      today: items.find((text) => text.startsWith("今日新增")) ?? "",
      goal: compact(
        document.querySelector(".nv-status__goal-label")?.textContent,
      ),
      progress: Number(bar?.getAttribute("aria-valuenow") ?? "-1"),
    };
  });
}
