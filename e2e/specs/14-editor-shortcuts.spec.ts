/**
 * S02 / S05 · 编辑器快捷键矩阵与专注模式。
 *
 * 这两条都在验「真键盘路由」——jsdom 里键盘事件只能得到一个合成对象，
 * 而这里按键要穿过 Electron 窗口 → Chromium → CodeMirror/React 三层：
 *
 * - `Ctrl+S` 的**轻提示**是防抖保存不会产生的信号（防抖路径静默落库），
 *   所以它是「快捷键真的被按下并执行了」的唯一正面证据；
 * - `Esc` 是**分层**的（设定中心 → 排版 → 快照 → 专注），要证明它一次只退一层；
 * - `F11` 专注 / `F12` 阅读改变的是真实布局与 `EditorView.editable`，
 *   前者量得出来（栏宽），后者要靠「键入不落库」的数据级证据。
 */
import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/electron-app";
import {
  editorRoot,
  openSettingsDrawer,
  typeInEditor,
  waitSaved,
} from "../helpers/editor";
import {
  addChapters,
  chapterContentOf,
  createWorkWithChapter,
  loadBundle,
  reloadAndOpenWork,
} from "../helpers/work";

const SHORTCUT_WORK = `快捷键矩阵 ${Date.now().toString().slice(-6)}`;
const FOCUS_WORK = `专注模式 ${Date.now().toString().slice(-6)}`;

/** 整库正文快照（id → 正文）：用于「键入必须不改变任何一章」这种全量断言 */
async function readAllContents(page: Page): Promise<Record<string, string>> {
  const bundle = await loadBundle(page);
  const result: Record<string, string> = {};
  for (const chapter of bundle.chapters) {
    result[chapter.id] = (await chapterContentOf(page, chapter.id)) ?? "";
  }
  return result;
}

/** 任意一章正文里是否已经出现这段文字（只有真落库才会为 true） */
async function savedIntoAnyChapter(page: Page, text: string): Promise<boolean> {
  const bundle = await loadBundle(page);
  for (const chapter of bundle.chapters) {
    const content = await chapterContentOf(page, chapter.id);
    if ((content ?? "").includes(text)) return true;
  }
  return false;
}

/**
 * 编辑器根的宽度（专注模式下左右栏让位的布局证据）。
 *
 * 为什么不用 `editor-host`：正文宿住在 `.nv-editor__paper` 里，而纸面有
 * `max-width: var(--nv-paper-width, 42em)`（EditorPane/index.scss:147-149），
 * 窗口一宽就被纸面卡住 —— 拿它当探针会「两栏让位了但数字不变」。
 * 变化的是编辑器**根**（两栏之间的整片区域）。
 */
function editorWidth(page: Page): Promise<number> {
  return editorRoot(page).evaluate((element) => element.clientWidth);
}

test.describe("编辑器 · 快捷键矩阵", () => {
  test("@journey @area:editor 快捷键矩阵：Ctrl+S 立即落盘 / Ctrl+P 开跳章 / Esc 逐层关闭 / F11 专注 / F12 阅读", async ({
    novel,
  }) => {
    await test.step("建书 + 造三章备用（跳章面板要有内容才像真实场景），再整体 reload", async () => {
      await createWorkWithChapter(novel, SHORTCUT_WORK, "快捷键矩阵的起始正文。");
      const bundle = await loadBundle(novel);
      await addChapters(novel, bundle.works[0].id, bundle.volumes[0].id, [
        { title: "备用章一" },
        { title: "备用章二" },
        { title: "备用章三" },
      ]);
      // addChapter 不广播，编辑器又是常驻挂载 —— 不 reload 就看不见新造的章
      await reloadAndOpenWork(novel, SHORTCUT_WORK);
    });

    const TYPED = "快捷键立即落盘的这段字";

    await test.step("Ctrl+S：敲完不等防抖就保存 → 轻提示出现 + 正文已落库", async () => {
      await typeInEditor(novel, TYPED);
      await novel.keyboard.press("Control+s");

      /*
       * 这条轻提示是 Ctrl+S 独有的信号：`handleSaveNow` 成功后
       * `showToast("已保存 · HH:MM")`（useNovelPage.ts:170-178），
       * 而 800ms 防抖保存是静默的。所以它一出现就证明「真键盘事件命中了注册表」。
       */
      await expect(
        novel.getByRole("status").filter({ hasText: /已保存 · \d{2}:\d{2}/ }),
      ).toBeVisible({ timeout: 10_000 });

      // 数据级证据：不能靠防抖（防抖还要 800ms），所以此刻库里就该有这段字
      await expect
        .poll(() => savedIntoAnyChapter(novel, TYPED), {
          message: "Ctrl+S 之后正文应已落库（若这里超时 = 快捷键没生效，只走了防抖或什么都没做）",
        })
        .toBe(true);
    });

    await test.step("Ctrl+P 打开跳章面板，再按一次收起（toggle 语义）", async () => {
      await novel.keyboard.press("Control+p");
      const palette = novel.getByRole("dialog", { name: "章节快速跳转" });
      await expect(palette).toBeVisible();

      /*
       * 面板的结果列表是 Virtuoso（ChapterJumpPalette/index.tsx:110-132），
       * 只挂可视行 —— 空查询时不会把所有章节都渲染出来。所以「面板里有内容」
       * 用「输入唯一前缀 → 只剩一条」来验，而不是点名某一行必须已挂载。
       */
      await palette.getByRole("textbox", { name: "搜索章节" }).fill("备用章一");
      await expect(palette.getByRole("button", { name: /备用章一/ })).toBeVisible();

      // 再按一次 Ctrl+P 关闭（useNovelPage.ts:671 是 toggle 语义）
      await novel.keyboard.press("Control+p");
      await expect(palette).toBeHidden();
    });

    await test.step("Esc 分层：一次只退一层（设定中心 → 排版抽屉）", async () => {
      const drawer = await openSettingsDrawer(novel);

      /*
       * 用快捷键开设定中心，而不是「⋯ → 设定中心」：
       * 后者是一次抽屉**外部**的 mousedown，会先触发抽屉的「点外部关闭」
       * （SettingsDrawer/index.tsx:92-109），抽屉当场关掉，
       * 于是「设定中心 → 排版」这条优先级链就再也测不到了。这不是绕过被测逻辑 ——
       * Ctrl+Shift+S 是注册表里 openSettings 的默认键位（registry.ts），同样是用户路径。
       */
      await novel.keyboard.press("Control+Shift+S");
      const settingCenter = novel.getByRole("dialog", { name: /设定中心/ });
      await expect(settingCenter).toBeVisible();

      await novel.keyboard.press("Escape");
      await expect(settingCenter).toBeHidden();
      // 第一层只关设定中心：抽屉必须还开着（useNovelPage.ts:649-667 的优先级顺序）
      await expect(drawer).toBeVisible();

      await novel.keyboard.press("Escape");
      await expect(drawer).toBeHidden();
    });

    await test.step("F11 专注模式：顶栏与状态条让位，再按恢复", async () => {
      // T3 `.nv-page`（NovelPage.tsx:391）；`.nv-page__head` / `.nv-status` 的
      // 隐藏规则在 NovelPage/index.scss:59-64（display:none）
      const pageRoot = novel.locator(".nv-page");
      await novel.keyboard.press("F11");
      await expect(pageRoot).toHaveClass(/is-focus/);
      await expect(novel.locator(".nv-page__head")).toBeHidden();
      await expect(novel.locator(".nv-status")).toBeHidden();

      await novel.keyboard.press("F11");
      await expect(pageRoot).not.toHaveClass(/is-focus/);
      await expect(novel.locator(".nv-status")).toBeVisible();
    });

    await test.step("F12 阅读模式：正文只读（键入不落库），再按复原", async () => {
      const before = await readAllContents(novel);

      await novel.keyboard.press("F12");
      // T3 `.nv-editor.is-readmode`（EditorPane/index.tsx:1175-1177）
      await expect(editorRoot(novel)).toHaveClass(/is-readmode/);
      const host = novel.getByTestId("editor-host").locator("[contenteditable]");
      // 只读的正解是 EditorView.editable.of(false)（EditorPane/index.tsx:221-224）
      await expect(host).toHaveAttribute("contenteditable", "false");

      const READ_ONLY_TYPED = "阅读模式下不该出现的字";
      await host.click();
      await novel.keyboard.type(READ_ONLY_TYPED, { delay: 8 });
      // 先看 DOM：键入若被接受，正文立刻会多出这段字
      await expect(host).not.toContainText(READ_ONLY_TYPED);

      await novel.keyboard.press("F12");
      await expect(host).toHaveAttribute("contenteditable", "true");

      // 再看库：整库正文逐字不变（「只读真的只读」的数据级证据）
      const after = await readAllContents(novel);
      expect(after, "阅读模式下键入不应改变任何一章的正文").toEqual(before);
    });
  });
});

test.describe("编辑器 · 专注模式", () => {
  test("@journey @area:editor 专注模式：F11 进 → 三栏收拢、正文可写 → Esc 逐层退（先关快照再退专注）", async ({
    novel,
  }) => {
    await test.step("建书并写下第一章", async () => {
      await createWorkWithChapter(novel, FOCUS_WORK, "专注模式前的正文。");
    });

    const baselineWidth = await test.step("记录专注前的正文宽度（基线）", async () =>
      editorWidth(novel),
    );

    const snapshot = novel.getByRole("complementary").filter({ hasText: "历史快照" });

    await test.step("F11 进专注：顶栏/状态条消失、左右两栏按派生值折叠、正文真的变宽", async () => {
      await novel.keyboard.press("F11");
      await expect(novel.locator(".nv-page")).toHaveClass(/is-focus/);
      await expect(novel.locator(".nv-page__head")).toBeHidden();
      await expect(novel.locator(".nv-status")).toBeHidden();

      // T3 章节树根：class 由 collapsed 派生（ChapterTree/index.tsx:644）
      await expect(novel.locator(".nv-tree")).toHaveClass(/nv-tree--collapsed/);
      // T3 右栏 aside（SupportPanel/index.tsx:581）
      await expect(novel.locator(".nv-panel")).toHaveClass(/is-collapsed/);

      // 布局证据而不是换 class 的证据：两栏让位后编辑器根必然变宽
      await expect
        .poll(() => editorWidth(novel), {
          message: "专注模式下编辑器根应明显变宽（左右两栏让位）",
        })
        .toBeGreaterThan(baselineWidth + 40);
    });

    const TYPED = "专注模式下写下的这段字";

    await test.step("专注态仍能写并落库", async () => {
      await typeInEditor(novel, TYPED);
      await waitSaved(novel);
      await expect
        .poll(() => savedIntoAnyChapter(novel, TYPED), {
          message: "专注模式下写下的正文也应落库",
        })
        .toBe(true);
    });

    await test.step("先退出专注，再打开「历史快照」抽屉（Esc 链的上层）", async () => {
      /*
       * 顺序说明（以实测链路为准）：点正文拿焦点会触发抽屉的「点外部关闭」
       * （与 SettingsDrawer/index.tsx:92-109 同一套文档级 mousedown 分流），
       * 所以「先开快照再在专注态里打字」实测会把快照关掉 —— 那样 Esc 就直接
       * 退专注了，分层语义根本没被覆盖。改成：专注态先写完 → 退出 → 开快照 →
       * 再进专注 → Esc，这才真的走「快照 → 专注」两层。
       */
      await novel.keyboard.press("F11");
      await expect(novel.locator(".nv-page")).not.toHaveClass(/is-focus/);

      await novel.getByRole("button", { name: "更多入口" }).click();
      /*
       * 顶栏「⋯」的下拉在 1200×760 里会溢出视口（AGENTS §6.10 第十三个坑：
       * antd 浮层落在视口外，Playwright 判 `outside of viewport`，连 force 都点不到）。
       * 官方出路是 focus() + Enter —— focus 不检查视口，Enter 仍走菜单项的原生 click。
       */
      const snapshotEntry = novel.getByRole("menuitem", { name: /历史快照/ });
      await snapshotEntry.focus();
      await snapshotEntry.press("Enter");
      await expect(snapshot).toBeVisible();

      // 带着打开的抽屉再进专注：抽屉与专注模式互不牵连
      await novel.keyboard.press("F11");
      await expect(novel.locator(".nv-page")).toHaveClass(/is-focus/);
      await expect(snapshot).toBeVisible();
    });

    await test.step("Esc 只关快照（专注仍在），再 Esc 才退出专注", async () => {
      await novel.keyboard.press("Escape");
      await expect(snapshot).toBeHidden();
      // 第一层只退一层（useNovelPage.ts:649-667：快照在专注之前）
      await expect(novel.locator(".nv-page")).toHaveClass(/is-focus/);

      await novel.keyboard.press("Escape");
      await expect(novel.locator(".nv-page")).not.toHaveClass(/is-focus/);
      await expect(novel.locator(".nv-page__head")).toBeVisible();
    });

    await test.step("退出后三栏恢复：树不再折叠、编辑器根宽度回到基线附近", async () => {
      await expect(novel.locator(".nv-tree")).not.toHaveClass(/nv-tree--collapsed/);
      await expect
        .poll(async () => Math.abs((await editorWidth(novel)) - baselineWidth), {
          message: "退出专注后编辑器根宽度应回到基线（±8px）",
        })
        .toBeLessThanOrEqual(8);
    });
  });
});
