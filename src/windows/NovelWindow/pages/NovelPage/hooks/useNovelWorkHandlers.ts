/**
 * 作品管理 handlers（R29，P2-11 第三刀：从 `useNovelPage` 拆出）
 *
 * 组合层只做「调数据层 + 提示」的编排：创建 / 重命名 / 设题材 / 删除 /
 * 一键重置模板。删除与重置都牵动「草稿失效 + 行囊重播」两条侧线，
 * 顺序不能反 —— 先 clearDrafts 再动数据，防抖不会拿已删 id 落库。
 */

import { useCallback } from "react";
import { formatThousands } from "../novel-utils";
import type { useNovelData } from "./useNovelData";
import type { useNovelViewState } from "./useNovelViewState";

export interface NovelWorkHandlersDeps {
  data: ReturnType<typeof useNovelData>;
  view: ReturnType<typeof useNovelViewState>;
  /** 删除 / 重置前撤草稿与在途防抖（防抖拿已删 chapterId 落库会钉死保存态） */
  clearDrafts: () => void;
  /** 重置连行囊清库重播（模板主角沈青梧），显式刷一次主角绑定 */
  refreshProtagonist: () => Promise<void>;
  /** 重置后 +1 让行囊窗口按 key 重挂载，避免旧内存文档盖回重播种数据 */
  setPackNonce: (update: (n: number) => number) => void;
}

export function useNovelWorkHandlers(deps: NovelWorkHandlersDeps) {
  const { data, view, clearDrafts, refreshProtagonist, setPackNonce } = deps;

  const handleCreateWork = useCallback(
    (name: string, genre?: string): boolean => {
      const work = data.createWork(name, genre);
      if (!work) return false;
      // 题材是可选步骤：选了就顺手确认一句，让作者知道自己填的东西确实生效了
      view.showToast(
        work.genre
          ? `已创建「${work.name}」（题材：${work.genre}），写下第一章吧`
          : `已创建「${work.name}」，写下第一章吧`,
      );
      return true;
    },
    [data, view],
  );

  const handleRenameWork = useCallback(
    (name: string): boolean => {
      const ok = data.renameWork(data.activeWorkId, name);
      if (ok) view.showToast("作品已重命名");
      return ok;
    },
    [data, view],
  );

  /** 设置当前作品题材（空串 = 清空）：AI 起名 / 润色的风格锚点 */
  const handleSetWorkGenre = useCallback(
    (genre: string): boolean => {
      const ok = data.setWorkGenre(data.activeWorkId, genre);
      if (ok) {
        view.showToast(genre.trim() ? `题材已设为「${genre.trim()}」` : "已清空题材");
      }
      return ok;
    },
    [data, view],
  );

  const handleDeleteWork = useCallback((): void => {
    // 整部作品的章节 id 全部失效：草稿与在途防抖一并清空，
    // 否则防抖会拿已删除的 chapterId 落库 → 保存态永久 failed
    clearDrafts();
    data.deleteWork(data.activeWorkId);
    view.showToast("作品及其关联数据已删除", "info");
  }, [data, clearDrafts, view]);

  /** 一键重置为模板书籍（调试）：重载后回到模板第一章 */
  const handleResetTemplate = useCallback(async (): Promise<void> => {
    // 清库重播会把章节 id 整批换掉：旧草稿与在途防抖全部失效，先撤掉，
    // 免得防抖拿已删除的 chapterId 落库把保存态钉死在 failed
    clearDrafts();
    const summary = await data.resetTemplate();
    if (!summary) {
      view.showToast("重置失败，请重试", "warning");
      return;
    }
    // 重置会连行囊一起清空重播（模板行囊的主角是沈青梧），
    // 而作品 id 不变（模板书 id 固定）、hook 的 workId 依赖不会触发重读 → 显式刷一次
    await refreshProtagonist();
    // 行囊数据被连库重播：+1 代号让行囊窗口按 key 重挂载重新装载，
    // 否则它持重置前内存文档，下一次保存会把旧文档盖回重播种数据
    setPackNonce((n) => n + 1);
    view.showToast(
      `已重置为模板书籍 · ${summary.chapters} 章 / 约 ${formatThousands(summary.words)} 字`,
      "info",
    );
  }, [data, clearDrafts, view, refreshProtagonist, setPackNonce]);

  return {
    handleCreateWork,
    handleRenameWork,
    handleSetWorkGenre,
    handleDeleteWork,
    handleResetTemplate,
  };
}
