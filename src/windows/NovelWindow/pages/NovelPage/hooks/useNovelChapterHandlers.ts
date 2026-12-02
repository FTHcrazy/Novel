/**
 * 章节批量操作 + 快照回滚 / 存版 handlers（P2-11 第三刀：从 `useNovelPage` 拆出）
 *
 * 删除 / 批量删除 / 复制 / 合并 / 拆章共享同一条纪律：**先撤草稿与在途防抖，
 * 再动数据** —— 顺序反了，800ms 后的防抖会拿已删除的 chapterId 落库，主进程
 * 如实返回 false，保存态就永久停在 failed。批量删除还多一条：整批删完后要
 * 把活动章落到一棵还活着的树上（首个被删章原位置优先）。快照回滚与存版
 * 也住在这里：它们与编辑器灌正文的路径强耦合。
 */

import { useCallback } from "react";
import { formatClock } from "../novel-utils";
import type { useNovelData } from "./useNovelData";
import type { useNovelEditorState } from "./useNovelEditorState";
import type { useNovelViewState } from "./useNovelViewState";

export interface NovelChapterHandlersDeps {
  data: ReturnType<typeof useNovelData>;
  editor: Pick<
    ReturnType<typeof useNovelEditorState>,
    "dropChapterDraft" | "applyExternalContent"
  >;
  view: ReturnType<typeof useNovelViewState>;
}

export function useNovelChapterHandlers(deps: NovelChapterHandlersDeps) {
  const { data, editor, view } = deps;

  /** 删除章节（行内已 Popconfirm 确认）：删当前章由数据层自动切邻居 */
  const handleDeleteChapter = useCallback(
    (chapterId: string): void => {
      // 先撤草稿与在途防抖，再删章节：顺序反了的话，800ms 后的防抖会拿
      // 一个已删除的 chapterId 去落库，主进程如实返回 false，保存态就
      // 永久停在 failed（30s 兜底会一直重试这个注定失败的请求）
      editor.dropChapterDraft(chapterId);
      data.deleteChapter(chapterId);
      view.showToast("章节及其历史快照已删除", "info");
    },
    [data, editor, view],
  );

  /**
   * 批量删除（多选后用）：逐章撤草稿 + 软删除，最后统一提示。
   *
   * 顺序同单章删除：先 `dropChapterDraft` 再删。反过来的话，800ms 后的防抖
   * 会拿着已删掉的 id 去落库，主进程如实返回 false，保存态就永久红着。
   */
  const handleBatchDeleteChapters = useCallback(
    (chapterIds: string[]): void => {
      if (chapterIds.length === 0) return;
      const gone = new Set(chapterIds);
      const ordered = data.groups.flatMap((group) =>
        group.chapters.map((chapter) => chapter.id),
      );
      // 删之前先记下「第一个被删章原来所在的位置」：整批删完后按这个位置
      // 落一棵还活着的章。逐章删的内部会切邻居，但邻居可能也在这批里 ——
      // 结果是活动章指向一个刚被删掉的 id，编辑器就停在一个列表里没有的章上
      const firstGone = ordered.findIndex((id) => gone.has(id));
      for (const chapterId of chapterIds) {
        editor.dropChapterDraft(chapterId);
        data.deleteChapter(chapterId);
      }
      const active = data.activeChapterId;
      if (active && gone.has(active)) {
        const alive = ordered.filter((id) => !gone.has(id));
        const fallback = alive[Math.min(firstGone, alive.length - 1)] ?? alive[0];
        if (fallback) data.selectChapter(fallback);
      }
      view.showToast(`已将 ${chapterIds.length} 章移入回收站`, "info");
    },
    [data, editor, view],
  );

  /** 批量复制：副本紧跟各自原章，正文由数据层先确保加载 */
  const handleDuplicateChapters = useCallback(
    async (chapterIds: string[]): Promise<void> => {
      const count = await data.duplicateChapters(chapterIds);
      if (count === 0) {
        view.showToast("复制失败，请重试", "warning");
        return;
      }
      view.showToast(`已复制 ${count} 章，副本就在原章节后面`, "info");
    },
    [data, view],
  );

  /** 合并选中章节（同卷且相邻）：保留第一章，其余进回收站 */
  const handleMergeChapters = useCallback(
    async (chapterIds: string[]): Promise<void> => {
      const result = await data.mergeChapters(chapterIds);
      if (!result.ok) {
        view.showToast(result.reason ?? "合并失败", "warning");
        return;
      }
      view.showToast(
        `已合并 ${result.merged} 章；被并的章在回收站里，可恢复`,
        "info",
      );
    },
    [data, view],
  );

  /**
   * 拆章（右键菜单「在此处拆章」）：光标前留原章，光标后另起一章。
   *
   * 新章标题自动叫「原标题（续）」—— 拆章最常发生的场景就是「这段该单独成章」，
   * 名字留给作者回到左栏双击改；为了一个名字先弹个输入框，反而挡住写作。
   */
  const handleSplitChapterAt = useCallback(
    async (offset: number): Promise<void> => {
      const chapter = data.activeChapter;
      if (!chapter) return;
      const title = `${chapter.title}（续）`;
      const result = await data.splitChapter(chapter.id, offset, title);
      if (!result.ok) {
        view.showToast(
          result.reason === "edge"
            ? "光标停在章首或章尾，这里拆开没有意义"
            : "拆章失败，请重试",
          "warning",
        );
        return;
      }
      view.showToast(
        `已拆出「${title}」，可在左栏改名；拆错了选中两章合并即可还原`,
        "info",
      );
    },
    [data, view],
  );

  const handleRollback = useCallback(
    async (snapshotId: string, snapshotTime: number): Promise<void> => {
      const content = await data.rollbackSnapshot(snapshotId);
      const chapterId = data.activeChapterId;
      if (content === null || !chapterId) {
        view.showToast("回滚失败，请重试", "warning");
        return;
      }
      editor.applyExternalContent(chapterId, content);
      view.showToast(`已回滚至 ${formatClock(snapshotTime)} 的快照`);
    },
    [data, editor, view],
  );

  /**
   * 存为版本（P1-6）：把此刻的正文打成一个带备注的里程碑。
   *
   * 备注可空 —— 强制起名会让作者在半路停下来编名字，反而少用这个功能；
   * 抽屉里显示成「版本」，作者自己也知道那是哪一刻。
   */
  const handleSaveVersion = useCallback(
    async (label: string): Promise<void> => {
      const snapshot = await data.createSnapshot(label);
      if (!snapshot) {
        view.showToast("存为版本失败，请重试", "warning");
        return;
      }
      view.showToast(
        snapshot.label ? `已存为版本「${snapshot.label}」` : "已存为版本",
        "info",
      );
    },
    [data, view],
  );

  return {
    handleDeleteChapter,
    handleBatchDeleteChapters,
    handleDuplicateChapters,
    handleMergeChapters,
    handleSplitChapterAt,
    handleRollback,
    handleSaveVersion,
  };
}
