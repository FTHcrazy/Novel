/**
 * 超长文本挤压（S11）与回收站行降档（S12）。
 *
 * 这两条都挑「产品允许的最大值」而不是随便造个长串：
 * - 书名 maxLength = 50（`BookWorkMenu/index.tsx` 的「作品名称」输入框）；
 * - 章名 maxLength = 60（`ChapterTreeItem/index.tsx:181` 的「章节名称」输入框）。
 * 用产品上限造数据，断言的才是「用户真能写进去的名字不会撑破布局」；
 * 随手造个 200 字的名字反而证明不了什么（那种输入产品根本收不下）。
 *
 * 为什么必须实机：`text-overflow: ellipsis` 收口与否取决于**真实排版宽度**
 * （字体度量 + flex 收缩 + 容器查询），jsdom 里 `scrollWidth === clientWidth === 0`，
 * 这条断言永远无从谈起（这正是 helpers/layout.ts 存在的理由）。
 *
 * 挤压断言三条判据（见 helpers/layout.ts 的 expectClippedText）：
 *   scrollWidth > clientWidth 且 text-overflow: ellipsis 且 右缘不出视口，
 *   最后再补一条文档级「无横向滚动条」。
 */
import { expect, test } from "../fixtures/electron-app";
import { expectClippedText, expectNoBlowout } from "../helpers/layout";
import {
  addChapters,
  chapterContentOf,
  createWorkWithChapter,
  loadBundle,
  reloadAndOpenWork,
  workCard,
} from "../helpers/work";
import { noHorizontalOverflow, resizeWindow } from "../helpers/window";

const SUFFIX = Date.now().toString().slice(-6);

/**
 * 书名：正好 50 字（产品上限）。
 * 中段压进唯一后缀，避免「同名作品」在别的 spec 里撞上（本 spec 自带 user-data 目录，
 * 但作者真机上重跑时书架可能残留上一次的临时数据）。
 */
const LONG_WORK_NAME = `长名${SUFFIX}${"很长的作品名称用来验证书架卡片顶栏与章节栏都不会被撑破".repeat(2)}`.slice(
  0,
  50,
);

/**
 * 章名：正好 60 字（产品上限）。填充用「文」补足，避免用阿拉伯数字
 * 把任何前缀匹配搞脏；长度在落库断言里再核一遍。
 */
const LONG_CHAPTER_TITLE =
  "很长很长的章节标题用来验证省略号收口不会把章节栏撑宽也不会把回收站行撑破的一章".padEnd(
    60,
    "文",
  );

/** 长名章节的正文：用来在删除 / 恢复之后证明内容没被搬走 */
const LONG_CHAPTER_BODY = "这一章有一个很长很长的标题，正文本身很短。";

/** `listTrash` 的最小探针 */
interface TrashProbe {
  items: { kind: string; id: string; name: string }[];
}

test.describe("超长文本挤压", () => {
  test("@journey @area:shelf @squeeze 50 字书名 / 60 字章名：四个文本宿主全部收口且仍可点", async ({
    novel,
    app,
  }) => {
    await test.step("造数据：50 字书名的作品 + 60 字章名的章节（都是产品上限）", async () => {
      await createWorkWithChapter(novel, LONG_WORK_NAME, "第一章的正文。");
      const bundle = await loadBundle(novel);
      const workId = bundle.works[0]?.id ?? "";
      const volumeId = bundle.volumes[0]?.id ?? "";
      expect(workId, "建书后应能拿到 workId").toBeTruthy();

      const [longId] = await addChapters(novel, workId, volumeId, [
        { title: LONG_CHAPTER_TITLE, content: LONG_CHAPTER_BODY },
      ]);
      expect(longId, "应造出那一章长名章节").toBeTruthy();

      // addChapter 不广播 + 编辑器常驻挂载：必须整体 reload 才能让章节树看见新章
      await reloadAndOpenWork(novel, LONG_WORK_NAME);
    });

    await test.step("缩到主窗下限 960×640（挤压的前提是真实布局宽度）", async () => {
      const size = await resizeWindow(app, novel, 960, 640);
      expect(size.width, "主窗应落在宽度下限").toBe(960);
    });

    await test.step("回到书架：书卡书名被省略号收口，卡片仍可点", async () => {
      await novel.getByRole("button", { name: "返回书架" }).click();
      const card = workCard(novel, LONG_WORK_NAME);
      await expect(card).toBeVisible({ timeout: 30_000 });

      // T3 `.bs-card__name`（BookCard/index.scss:210-217 的 ellipsis 口径）
      await expectClippedText(
        novel,
        card.locator(".bs-card__name"),
        "书架卡书名（50 字）",
      );
      await expectNoBlowout(novel, [["书架卡", card]]);
    });

    await test.step("重开作品并选中长名章节：顶栏面包屑与章节树行都收口", async () => {
      await workCard(novel, LONG_WORK_NAME).click();
      const body = novel
        .getByTestId("editor-host")
        .locator('[contenteditable="true"]');
      await expect(body).toBeVisible({ timeout: 30_000 });

      const row = novel.getByRole("treeitem").filter({ hasText: LONG_CHAPTER_TITLE });
      await expect(row).toBeVisible();
      // 点行体（.nv-chapter__hit 是行中段那颗真按钮）→ 该章成为当前章
      await row.click();
      await expect(novel.getByRole("treeitem", { selected: true })).toContainText(
        LONG_CHAPTER_TITLE,
      );

      // T3 `.nv-topbar__crumb-chapter`（NovelTopBar/index.scss:102-108）
      await expectClippedText(
        novel,
        novel.locator(".nv-topbar__crumb-chapter"),
        "编辑器顶栏面包屑章名（60 字）",
      );
      // T3 `.nv-chapter__title`（ChapterTreeItem/index.scss:201-207）
      await expectClippedText(
        novel,
        row.locator(".nv-chapter__title"),
        "章节树行标题（60 字）",
      );
      await expectNoBlowout(novel, [
        ["编辑器顶栏", novel.locator(".nv-topbar")],
        ["章节树", novel.locator(".nv-tree")],
        ["正文宿主", novel.getByTestId("editor-host")],
      ]);
    });

    await test.step("长名行仍然可操作：用行内删除按钮真的把它移入回收站", async () => {
      const row = novel.getByRole("treeitem").filter({ hasText: LONG_CHAPTER_TITLE });
      // 删除按钮常态宽度 0，靠行悬浮展开（ChapterTreeItem/index.scss:266-269）——
      // 所以必须先 hover 行，再点行内那颗带 aria-label 的真按钮
      await row.hover();
      await row.getByRole("button", { name: `删除章节 ${LONG_CHAPTER_TITLE}` }).click();

      // 确认浮层文案是「「标题」将移入回收站…」（ChapterTree/index.tsx:404）
      await expect(novel.getByText(/将移入回收站/)).toBeVisible({ timeout: 15_000 });
      /*
       * 浮层确认按钮走 `focus()` + `Enter`，不点：antd 浮层由 body 末尾的 portal
       * 定位，960×640 下它可能整块落到视口下缘之外（AGENTS §6.10 第十三个坑），
       * 点击会被可点击性判定一直拒（"element is outside of the viewport"）。
       * 键盘激活走的是同一条 onClick，没有跳过任何被测逻辑。
       */
      const confirmTrash = novel.getByRole("button", { name: "移入回收站", exact: true });
      await confirmTrash.focus();
      await confirmTrash.press("Enter");
    });

    await test.step("回收站行：行名同样收口，且「恢复」仍可点", async () => {
      await novel.getByRole("button", { name: "返回书架" }).click();
      await novel.getByRole("button", { name: /回收站/ }).click();
      await expect(novel.getByRole("heading", { name: "回收站" })).toBeVisible();

      // T3 `.rb-row__name`（TrashRow/index.scss:61-68）
      await expectClippedText(
        novel,
        novel.locator(".rb-row__name"),
        "回收站行名（60 字章名）",
      );
      await expectNoBlowout(novel, [["回收站行", novel.locator(".rb-row")]]);

      // 「恢复」按钮带 UndoOutlined 图标，可访问名是「undo 恢复」——
      // 所以按正则取，并作用域到行内动作区（页头还有一颗「批量恢复」，多选态才出现）
      await novel
        .locator(".rb-row__actions")
        .getByRole("button", { name: /恢复/ })
        .click();
      await expect(novel.getByText("回收站是空的")).toBeVisible({ timeout: 20_000 });
    });

    await test.step("库里仍是原样的最长值：书名 50 字、章名 60 字，正文逐字未变", async () => {
      // 数据侧自检：这两个长度就是产品上限，别让「造短了」把断言变成空转
      expect(LONG_WORK_NAME.length, "书名样本应正好 50 字").toBe(50);
      expect(LONG_CHAPTER_TITLE.length, "章名样本应正好 60 字").toBe(60);

      const probe = await novel.evaluate(async () => {
        const api = (
          window as unknown as {
            electronAPI: {
              novel: {
                editorLoad: (includeContent?: boolean) => Promise<{
                  works: { id: string; name: string }[];
                  chapters: { id: string; title: string }[];
                }>;
                listTrash: () => Promise<TrashProbe>;
              };
            };
          }
        ).electronAPI.novel;
        const bundle = await api.editorLoad(false);
        const trash = await api.listTrash();
        return {
          workName: bundle.works[0]?.name ?? "",
          titles: bundle.chapters.map((chapter) => chapter.title),
          chapterId: bundle.chapters.find((chapter) => chapter.title.length === 60)?.id ?? "",
          trashCount: trash.items.length,
        };
      });

      expect(probe.workName.length, "书名应仍是最长值 50 字（显示被截断 ≠ 数据被截断）").toBe(
        50,
      );
      expect(probe.workName, "书名逐字应与写入一致").toBe(LONG_WORK_NAME);
      expect(probe.titles, "章名应仍是最长值 60 字且没被改动").toContain(
        LONG_CHAPTER_TITLE,
      );
      expect(probe.trashCount, "恢复后回收站应为空").toBe(0);

      expect(
        (await chapterContentOf(novel, probe.chapterId)) ?? "",
        "长名章节的正文必须逐字还在（删除 → 恢复只清标记）",
      ).toContain(LONG_CHAPTER_BODY);
    });
  });
});

test.describe("回收站行挤压", () => {
  test("@journey @area:trash @squeeze 960 宽同时命中 1080/980 两档：搜索框收窄、行内动作跨行、恢复仍生效", async ({
    novel,
    app,
  }) => {
    const WORK_NAME = `回收站挤压 ${SUFFIX}`;
    /** 软删前后都要用的章节 id：造数据那一步写进它，后面的正文回读才拿得到 */
    let chapterId = "";

    await test.step("造一本作品并写入正文，然后软删进回收站（真实 IPC + 真实落库）", async () => {
      await createWorkWithChapter(novel, WORK_NAME, "回收站挤压用例的正文。");
      const trashed = await novel.evaluate(async (name) => {
        const api = (
          window as unknown as {
            electronAPI: {
              novel: {
                editorLoad: (includeContent?: boolean) => Promise<{
                  works: { id: string; name: string }[];
                  chapters: { id: string }[];
                }>;
                trashWork: (id: string) => Promise<boolean>;
              };
            };
          }
        ).electronAPI.novel;
        const bundle = await api.editorLoad(false);
        const work = bundle.works.find((item) => item.name === name);
        if (!work) throw new Error("找不到刚建立的作品");
        const ok = await api.trashWork(work.id);
        return { ok, chapterId: bundle.chapters[0]?.id ?? "" };
      }, WORK_NAME);
      expect(trashed.ok, "trashWork 应返回 true").toBe(true);
      chapterId = trashed.chapterId;

      await novel.getByRole("button", { name: "返回书架" }).click();
      await novel.getByRole("button", { name: /回收站/ }).click();
      await expect(novel.getByRole("heading", { name: "回收站" })).toBeVisible();
      await expect(novel.locator(".rb-row")).toHaveCount(1, { timeout: 20_000 });
    });

    await test.step("缩到主窗下限 960×640（同时落进 1080 与 980 两个断点）", async () => {
      const size = await resizeWindow(app, novel, 960, 640);
      expect(size.width, "主窗应落在宽度下限").toBe(960);
    });

    await test.step("≤1080 档：筛选栏换行、搜索框从 260px 收到 200px", async () => {
      // RecycleBinPage/index.scss:188-190 基础 260px → :415-431 的 ≤1080 改 200px
      await expect
        .poll(
          () =>
            novel
              .locator(".rb-page__search")
              .evaluate((element) => getComputedStyle(element).width),
          { message: "960 宽下搜索框应是 200px", timeout: 15_000 },
        )
        .toBe("200px");
      await expect
        .poll(() =>
          novel
            .locator(".rb-page__bar")
            .evaluate((element) => getComputedStyle(element).flexWrap),
        )
        .toBe("wrap");
    });

    await test.step("≤980 档：行内动作区跨整行（grid-column: 1 / -1），不被按钮挤到换行", async () => {
      // TrashRow/index.scss:155-164
      const placement = await novel.locator(".rb-row__actions").evaluate((element) => {
        const style = getComputedStyle(element);
        return {
          start: style.gridColumnStart,
          end: style.gridColumnEnd,
        };
      });
      expect(
        placement,
        "960 宽下动作区应占满整行（1 / -1），而不是被挤成第二列的换行",
      ).toEqual({ start: "1", end: "-1" });

      // 动作区里的两颗按钮仍在视口内、可点（收窄 ≠ 收走）。
      // 「恢复」的可访问名是「undo 恢复」（图标名会掺进来），所以按正则取
      const restore = novel
        .locator(".rb-row__actions")
        .getByRole("button", { name: /恢复/ });
      await expect(restore).toBeVisible();
      await expect(restore).toBeEnabled();
      await expect(restore).toBeInViewport();
    });

    await test.step("布局没被撑破：回收站无横向滚动条", async () => {
      await expect
        .poll(() => noHorizontalOverflow(novel), { timeout: 10_000 })
        .toBe(true);
    });

    await test.step("最窄档下恢复真的生效：回收站归零、作品回架、正文逐字未变", async () => {
      await novel
        .locator(".rb-row__actions")
        .getByRole("button", { name: /恢复/ })
        .click();
      await expect(novel.getByText("回收站是空的")).toBeVisible({ timeout: 20_000 });

      const probe = await novel.evaluate(async ({ name, id }) => {
        const api = (
          window as unknown as {
            electronAPI: {
              novel: {
                editorLoad: (includeContent?: boolean) => Promise<{
                  works: { id: string; name: string }[];
                }>;
                listTrash: () => Promise<TrashProbe>;
                chapterContent: (chapterId: string) => Promise<string | null>;
              };
            };
          }
        ).electronAPI.novel;
        const bundle = await api.editorLoad(false);
        const trash = await api.listTrash();
        return {
          back: bundle.works.some((work) => work.name === name),
          trashCount: trash.items.length,
          content: (await api.chapterContent(id)) ?? "",
        };
      }, { name: WORK_NAME, id: chapterId });

      expect(probe.trashCount, "恢复后回收站应为空").toBe(0);
      expect(probe.back, "恢复后作品应回到在架列表").toBe(true);
      expect(probe.content, "正文必须逐字还在").toContain("回收站挤压用例的正文。");
    });

    await test.step("回到书架：作品卡重新可见（UI 也回来了，不只库里对）", async () => {
      await novel.getByRole("button", { name: "回到书架" }).click();
      await expect(workCard(novel, WORK_NAME)).toBeVisible({ timeout: 20_000 });
    });
  });
});
