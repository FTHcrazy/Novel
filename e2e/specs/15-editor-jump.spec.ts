/**
 * S03 · Ctrl+P 模糊搜索 → Enter 跳章 → 正文与章节树同步定位（`chapter-jump-palette`）。
 *
 * 证明的两件 jsdom 测不到的事：
 * ① 真键盘事件（window 级 keydown → 注册表 → store）打开浮层，浮层里的
 *    过滤与 Enter 直达走的是**虚拟列表**（Virtuoso 在 jsdom 里根本不渲染行）；
 * ② 跳章之后，章节树的滚动由 `activeChapterId` 统一驱动（scrollIntoView 的真实滚动），
 *    而正文换成目标章的独有文字 —— 由 `chapterContent` 逐字回读背书。
 *
 * 关于 `novel_editor_position`：跳转路径**不写**这个键（它只在滚动 / 光标变化时
 * 防抖写，POSITION.debounceMs = 500，novel-config.ts:74），所以本用例不拿它当
 * 主证据 —— 用「库里目标章正文逐字一致 + UI 渲染出同一段字」这一对反向验证代替。
 */
import { expect, test } from "../fixtures/electron-app";
import { editorContent, editorRoot } from "../helpers/editor";
import {
  addChapters,
  chapterContentOf,
  createWorkWithChapter,
  loadBundle,
  reloadAndOpenWork,
} from "../helpers/work";

const WORK_NAME = `跳章面板 ${Date.now().toString().slice(-6)}`;

const FIRST_BODY = "第一章的独有正文。";

/** 三章各带一句独有正文：用来反向证明「真的换了章」，而不是只换了标题 */
const EXTRA_CHAPTERS = [
  { title: "雾港来客", content: "雾港来客的独有正文。" },
  { title: "夜航船", content: "夜航船的独有正文。" },
  { title: "雪线之上", content: "雪线之上的独有正文。" },
] as const;

const TARGET_TITLE = "夜航船";
const TARGET_BODY = "夜航船的独有正文。";

test.describe("编辑器 · 跳章面板", () => {
  test("@journey @area:editor Ctrl+P 模糊搜索章节 → ↑↓ 选中 → Enter 跳转 → 正文与章节树同步定位", async ({
    novel,
  }) => {
    await test.step("造数据：第一章 + 雾港来客 / 夜航船 / 雪线之上，然后整体 reload", async () => {
      await createWorkWithChapter(novel, WORK_NAME, FIRST_BODY);
      const bundle = await loadBundle(novel);
      await addChapters(novel, bundle.works[0].id, bundle.volumes[0].id, [
        ...EXTRA_CHAPTERS,
      ]);
      // addChapter 不广播 + 编辑器常驻挂载：不 reload 章节树里就没有新章
      await reloadAndOpenWork(novel, WORK_NAME);
    });

    const palette = novel.getByRole("dialog", { name: "章节快速跳转" });

    await test.step("Ctrl+P 打开面板，输入「夜航」后只剩一条", async () => {
      await novel.keyboard.press("Control+p");
      await expect(palette).toBeVisible();

      // 章节树的搜索框与跳章面板的搜索框同名 aria-label="搜索章节"
      // （ChapterTree/index.tsx:652 / ChapterJumpPalette/index.tsx:91），
      // 必须作用域到 dialog，否则 strict mode 直接撞车
      await palette.getByRole("textbox", { name: "搜索章节" }).fill("夜航");
      await expect(palette.getByRole("button", { name: /夜航船/ })).toBeVisible();
      await expect(palette.getByRole("button", { name: /雾港来客/ })).toHaveCount(0);
    });

    await test.step("Enter 跳转：面板关闭，编辑器标题换成夜航船", async () => {
      await novel.keyboard.press("Enter");
      await expect(palette).toBeHidden();

      // 标题是 Button（EditorPane/index.tsx:1204-1219）。作用域到编辑器根，
      // 否则会同时命中章节树里那一行的同名按钮
      await expect(
        editorRoot(novel).getByRole("button", { name: /夜航船/ }),
      ).toBeVisible();
    });

    await test.step("正文渲染出目标章独有正文（真的换了章）", async () => {
      await expect(editorContent(novel)).toContainText(TARGET_BODY);
      await expect(editorContent(novel)).not.toContainText(FIRST_BODY);
    });

    await test.step("章节树定位：当前章那一行被选中且在视口内", async () => {
      // aria-selected={active}（ChapterTreeItem/index.tsx:193）
      const selected = novel.getByRole("treeitem", { selected: true });
      await expect(selected).toHaveCount(1);
      await expect(selected).toContainText(TARGET_TITLE);
      // scrollIntoView 由 activeChapterId 驱动（ChapterTree/index.tsx:112-118）
      await expect(selected).toBeInViewport();
    });

    await test.step("落库：目标章正文经 IPC 逐字回读一致", async () => {
      const bundle = await loadBundle(novel);
      const target = bundle.chapters.find((chapter) => chapter.title === TARGET_TITLE);
      expect(target, "库里应有「夜航船」这一章").toBeTruthy();
      expect(
        await chapterContentOf(novel, target?.id ?? ""),
        "目标章正文应与造数据时写入的逐字一致",
      ).toBe(TARGET_BODY);
    });
  });
});
