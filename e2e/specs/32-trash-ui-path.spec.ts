/**
 * 删除章节 / 删除卷的**真实 UI 触发路径**（S14，`ui-path-delete-chapter-volume`）。
 *
 * 与 30-trash 的分工：那两条用 IPC 直接调 `deleteChapter` / `deleteVolume`，
 * 验的是**批号语义**；这一条验的是「用户在界面上怎么点到那一步」：
 *   章节树行内删除按钮（`aria-label="删除章节 <标题>"`）
 *     → ChapterTree 唯一那颗 Popconfirm（标题「删除章节」，确认键「移入回收站」）
 *   卷头删除按钮（`aria-label="删除第N卷"`）
 *     → 同一颗 Popconfirm（描述里带「及其下 N 章将移入回收站」）
 *     → 回收站页面能看到、能恢复
 *
 * 为什么值得单独一条：行内删除按钮**常态宽度是 0**（`.nv-chapter__del` 靠行悬浮
 * 展开，ChapterTreeItem/index.scss:240-269），卷头删除按钮常态 `opacity: 0`
 * （VolumeNode/index.scss:143-176）。这两处「悬浮才出现」的交互在 jsdom 里
 * 只能靠 fireEvent 硬点，真实的可点性（几何 / 层级 / 事件冒泡顺序）测不到；
 * 而它们恰恰是最容易「看起来有按钮、实际点不动」的地方。
 *
 * Popconfirm 的确认键走 `focus()` + `Enter`：antd 浮层由 body 末尾的 portal 定位，
 * 960×640 下可能整块落到视口下缘之外（AGENTS §6.10 第十三个坑），点击会被
 * 可点击性判定一直拒。键盘激活走同一条 onClick，没有跳过任何被测逻辑。
 */
import { expect, test } from "../fixtures/electron-app";
import {
  addChapters,
  chapterContentOf,
  createWorkWithChapter,
  loadBundle,
  reloadAndOpenWork,
} from "../helpers/work";

const SUFFIX = Date.now().toString().slice(-6);
const WORK_NAME = `删除路径 ${SUFFIX}`;

/** 要单独删掉的那一章（含正文：恢复后要逐字比对） */
const CHAPTER_TO_DELETE = "要单独删掉的那一章";
const CHAPTER_TO_DELETE_BODY = "单独删掉的那一章的正文，恢复之后必须逐字还在。";
/** 随卷一起删掉的两章 */
const CHAPTER_IN_VOLUME_A = "随卷删掉的第一章";
const CHAPTER_IN_VOLUME_A_BODY = "随卷删掉的第一章正文。";
const CHAPTER_IN_VOLUME_B = "随卷删掉的第二章";
const CHAPTER_IN_VOLUME_B_BODY = "随卷删掉的第二章正文。";
/**
 * 删卷那一刻卷内**仍在架**的章数：首章（「写下第一章」建的）+ 随卷的两章。
 * 单独删掉的那一章已经进回收站，不在这个数里 —— 这正是「同批」口径。
 */
const REMAINING_IN_VOLUME = 3;

/** `listTrash` 的最小探针（真实 IPC） */
interface TrashProbe {
  items: {
    kind: string;
    id: string;
    name: string;
    chapters: number;
  }[];
}

test.describe("回收站 · UI 删除路径", () => {
  test("@journey @area:trash 行内删除章节 → 删除整卷 → 回收站分类计数 → 恢复后正文完好", async ({
    novel,
  }) => {
    /** 造完数据后记下来的三个 id：后续每一步的库断言都用它们 */
    let workId = "";
    let volumeId = "";
    let deletedChapterId = "";
    let keptChapterIds: string[] = [];

    await test.step("造数据：一本作品 + 三章（其中一章稍后单独删）", async () => {
      await createWorkWithChapter(novel, WORK_NAME, "第一章的正文。");
      const bundle = await loadBundle(novel);
      workId = bundle.works[0]?.id ?? "";
      volumeId = bundle.volumes[0]?.id ?? "";
      expect(workId, "建书后应能拿到 workId").toBeTruthy();
      expect(volumeId, "建书后应能拿到 volumeId").toBeTruthy();

      const ids = await addChapters(novel, workId, volumeId, [
        { title: CHAPTER_TO_DELETE, content: CHAPTER_TO_DELETE_BODY },
        { title: CHAPTER_IN_VOLUME_A, content: CHAPTER_IN_VOLUME_A_BODY },
        { title: CHAPTER_IN_VOLUME_B, content: CHAPTER_IN_VOLUME_B_BODY },
      ]);
      deletedChapterId = ids[0];
      keptChapterIds = ids.slice(1);
      expect(keptChapterIds.length, "应造出随卷删除的两章").toBe(2);

      // addChapter 不广播 + 编辑器常驻挂载：必须整体 reload，章节树才看得见新章
      await reloadAndOpenWork(novel, WORK_NAME);
    });

    await test.step("行内删除一章：悬浮展开的删除按钮 → Popconfirm → 移入回收站", async () => {
      const row = novel.getByRole("treeitem").filter({ hasText: CHAPTER_TO_DELETE });
      await expect(row).toHaveCount(1);
      // 删除按钮常态宽度 0（靠 .nv-chapter:hover 展开），所以先悬浮行再点它
      await row.hover();
      await row.getByRole("button", { name: `删除章节 ${CHAPTER_TO_DELETE}` }).click();

      // 单选题：确认浮层里只有这一颗「移入回收站」（okText，ChapterTree/index.tsx:405）
      await expect(novel.getByText(/将移入回收站/)).toBeVisible({ timeout: 15_000 });
      const confirm = novel.getByRole("button", { name: "移入回收站", exact: true });
      await confirm.focus();
      await confirm.press("Enter");

      // 章节树里那一行真的消失了（UI 侧），并已落到回收站（库侧）
      await expect(
        novel.getByRole("treeitem").filter({ hasText: CHAPTER_TO_DELETE }),
      ).toHaveCount(0, { timeout: 15_000 });

      const trash = await novel.evaluate(async () => {
        const api = (
          window as unknown as {
            electronAPI: { novel: { listTrash: () => Promise<TrashProbe> } };
          }
        ).electronAPI.novel;
        return api.listTrash();
      });
      expect(trash.items.length, "删一章只应产生 1 条回收站条目").toBe(1);
      expect(trash.items[0].kind, "条目类型应是章节").toBe("chapter");
      expect(trash.items[0].id, "条目 id 应是被删的那一章").toBe(deletedChapterId);
    });

    await test.step("删除整卷：卷头删除按钮 → Popconfirm 描述里点名「及其下 N 章」", async () => {
      // displayName 由序号派生（默认「第一卷」），用正则避开数字样式差异
      const volumeHead = novel.locator(".nv-volume");
      await volumeHead.hover();
      const del = novel.getByRole("button", { name: /^删除第.+卷$/ });
      await expect(del).toBeVisible();
      await del.click();

      // 描述必须说清「会带走几章」—— 这是用户判断代价的唯一入口。
      // 单独删掉的那一章已经进回收站了，所以这里统计的是**仍在架**的 3 章。
      await expect(
        novel.getByText(new RegExp(`及其下\\s*${REMAINING_IN_VOLUME}\\s*章将移入回收站`)),
      ).toBeVisible({ timeout: 15_000 });
      const confirm = novel.getByRole("button", { name: "移入回收站", exact: true });
      await confirm.focus();
      await confirm.press("Enter");
    });

    await test.step("同批语义：卷条目带走 2 章，先前单独删的那章仍各自成条", async () => {
      const probe = await novel.evaluate(async () => {
        const api = (
          window as unknown as {
            electronAPI: { novel: { listTrash: () => Promise<TrashProbe> } };
          }
        ).electronAPI.novel;
        return api.listTrash();
      });

      expect(probe.items.length, "卷条目 + 先前那条章节条目，正好 2 条").toBe(2);
      const volumeItem = probe.items.find((item) => item.kind === "volume");
      const chapterItems = probe.items.filter((item) => item.kind === "chapter");
      expect(volumeItem, "删卷后应有 1 条卷条目").toBeTruthy();
      expect(volumeItem?.id, "卷条目 id 应是被删的那一卷").toBe(volumeId);
      expect(
        volumeItem?.chapters,
        "卷条目只数「与本卷同批」的章节（随卷走的是仍在架的 3 章）",
      ).toBe(REMAINING_IN_VOLUME);
      expect(chapterItems.length, "随卷走的章节不该在回收站里单列").toBe(1);
      expect(chapterItems[0].id, "单列的那条应是先前单独删掉的章节").toBe(deletedChapterId);
    });

    await test.step("回收站页面：分类计数（作品 0 / 卷 1 / 章节 1）与两条行都可见", async () => {
      await novel.getByRole("button", { name: "返回书架" }).click();
      await novel.getByRole("button", { name: /回收站/ }).click();
      await expect(novel.getByRole("heading", { name: "回收站" })).toBeVisible();
      await expect(
        novel.getByText(/作品\s*0\s*\/\s*卷\s*1\s*\/\s*章节\s*1/),
        "分类计数是去重逻辑的可观测结果",
      ).toBeVisible({ timeout: 20_000 });
      await expect(novel.locator(".rb-row")).toHaveCount(2);
    });

    await test.step("点「恢复」把卷带回：只带回同批 2 章，正文逐字完好", async () => {
      // 卷那一行：行内动作区的「恢复」按钮（图标名会掺进可访问名，按正则取）
      const volumeRow = novel.locator(".rb-row").filter({ hasText: "卷" }).filter({
        has: novel.locator(".rb-row__kind--volume"),
      });
      await expect(volumeRow).toHaveCount(1);
      await volumeRow.getByRole("button", { name: /恢复/ }).click();

      await expect(novel.locator(".rb-row")).toHaveCount(1, { timeout: 20_000 });

      const probe = await novel.evaluate(async ({ vid, keep }) => {
        const api = (
          window as unknown as {
            electronAPI: {
              novel: {
                editorLoad: (includeContent?: boolean) => Promise<{
                  volumes: { id: string; sort: number }[];
                  chapters: { id: string; volumeId: string | null }[];
                }>;
                listTrash: () => Promise<TrashProbe>;
                chapterContent: (id: string) => Promise<string | null>;
              };
            };
          }
        ).electronAPI.novel;
        const bundle = await api.editorLoad(false);
        const contents: Record<string, string> = {};
        for (const id of keep) contents[id] = (await api.chapterContent(id)) ?? "";
        const trash = await api.listTrash();
        return {
          volumeBack: bundle.volumes.some((volume) => volume.id === vid),
          chaptersInVolume: bundle.chapters.filter((chapter) => chapter.volumeId === vid)
            .length,
          remaining: trash.items.map((item) => ({ kind: item.kind, id: item.id })),
          contents,
        };
      }, { vid: volumeId, keep: keptChapterIds });

      expect(probe.volumeBack, "恢复后卷应回到在架列表").toBe(true);
      expect(
        probe.chaptersInVolume,
        "随卷删的 3 章应一起回来（同批）",
      ).toBe(REMAINING_IN_VOLUME);
      expect(probe.remaining.length, "只剩先前单独删掉的那一章").toBe(1);
      expect(probe.remaining[0]).toEqual({ kind: "chapter", id: deletedChapterId });
      expect(probe.contents[keptChapterIds[0]], "第一章正文逐字不变").toBe(
        CHAPTER_IN_VOLUME_A_BODY,
      );
      expect(probe.contents[keptChapterIds[1]], "第二章正文逐字不变").toBe(
        CHAPTER_IN_VOLUME_B_BODY,
      );
    });

    await test.step("再恢复那一章：回收站清空，正文与删除前逐字一致", async () => {
      await novel.locator(".rb-row").getByRole("button", { name: /恢复/ }).click();
      await expect(novel.getByText("回收站是空的")).toBeVisible({ timeout: 20_000 });
      expect(
        await chapterContentOf(novel, deletedChapterId),
        "恢复只清标记、不重建：正文必须与删除前逐字一致",
      ).toBe(CHAPTER_TO_DELETE_BODY);
    });
  });
});
