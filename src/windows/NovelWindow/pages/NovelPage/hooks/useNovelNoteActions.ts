/**
 * 大纲板 + 灵感速记动作组（P2-11 第三刀：从 `useNovelPage` 拆出）
 *
 * 「灵感 → 伏笔 → 章节梗概」是同一条单向流（O-12）：速记可一键转伏笔、
 * 伏笔落在卷上、梗概挂在章上。动作组连同两个面板的动作集合 memo 一起搬走
 * —— 面板只拿自己需要的动作，跨面板联动在这一层编排，两个面板互不依赖。
 */

import { useCallback, useMemo, useState } from "react";
import type { ForeshadowPatch, NovelNote } from "../types";
import { buildForeshadowDraft } from "../novel-utils";
import type { InspirationActions } from "../components/InspirationPanel";
import type { OutlineActions } from "../components/OutlinePanel";
import type { useNovelData } from "./useNovelData";
import type { useNovelViewState } from "./useNovelViewState";

/** 数据层 / 视图层直接沿用组合层的返回形状，消费方零适配 */
export interface NovelNoteActionsDeps {
  data: ReturnType<typeof useNovelData>;
  view: ReturnType<typeof useNovelViewState>;
  /** R-AI-11 第三入口：翻灵感时顺手要几个走向 */
  requestRescue: (scope: "inspiration") => void;
}

export function useNovelNoteActions(deps: NovelNoteActionsDeps) {
  const { data, view, requestRescue } = deps;

  // ── 大纲板（R7）：章节一句话梗概 + 伏笔条目 ──────────────────────────
  const handleEditChapterNote = useCallback(
    (chapterId: string, note: string): void => {
      data.updateChapterOutlineNote(chapterId, note);
      view.showToast(note.trim() ? "已保存章节梗概" : "已清除章节梗概", "info");
    },
    [data, view],
  );

  const handleAddForeshadow = useCallback(
    (volumeId: string, title: string, note: string, chapterId?: string): void => {
      const entry = data.addOutlineEntry({
        workId: data.activeWorkId,
        kind: "foreshadow",
        volumeId,
        chapterId,
        title,
        note,
        status: "open",
      });
      if (!entry) {
        view.showToast("伏笔标题不能为空", "warning");
        return;
      }
      view.showToast(`已记录伏笔「${entry.title}」`);
    },
    [data, view],
  );

  const handleUpdateForeshadow = useCallback(
    (entryId: string, patch: ForeshadowPatch): void => {
      data.updateOutlineEntry(entryId, patch);
      view.showToast("伏笔已更新");
    },
    [data, view],
  );

  const handleToggleForeshadow = useCallback(
    (entryId: string, resolved: boolean): void => {
      data.toggleOutlineEntryStatus(entryId);
      view.showToast(resolved ? "伏笔已标记回收" : "伏笔已恢复待回收");
    },
    [data, view],
  );

  const handleRemoveForeshadow = useCallback(
    (entryId: string, title: string): void => {
      data.removeOutlineEntry(entryId);
      view.showToast(`已删除伏笔「${title}」`, "info");
    },
    [data, view],
  );

  // ── 灵感速记（R7）：编辑 / 置顶 / 一键转伏笔 ────────────────────────
  const handleUpdateNote = useCallback(
    (noteId: string, content: string): void => {
      data.updateNote(noteId, { content });
      view.showToast("灵感已更新");
    },
    [data, view],
  );

  const handleTogglePinNote = useCallback(
    (noteId: string, pinned: boolean): void => {
      data.updateNote(noteId, { pinned });
      view.showToast(pinned ? "已置顶该灵感" : "已取消置顶", "info");
    },
    [data, view],
  );

  const handleRemoveNote = useCallback(
    (noteId: string): void => {
      data.removeNote(noteId);
      view.showToast("已删除灵感", "info");
    },
    [data, view],
  );

  /**
   * 灵感归属迁移（O-12 单向流）：workId 传 '' 退回未归属池。
   *
   * 落库走 `moveNote` 专用通道（saveNote 的 upsert 不更新 work_id）；
   * 归属到本书后，该条立即进入 data.notes（未归属本就在列表里，归属后仍是）。
   */
  const handleMoveNote = useCallback(
    (noteId: string, workId: string): void => {
      const note = data.notes.find((item) => item.id === noteId);
      if (!note || note.workId === workId) return;
      data.moveNote(noteId, workId);
      if (!workId) {
        view.showToast("已退回灵感池（未归属）", "info");
      } else {
        const work = data.works.find((item) => item.id === workId);
        view.showToast(`已归属到《${work?.name ?? "作品"}》`, "info");
      }
    },
    [data, view],
  );

  /**
   * 灵感 → 伏笔一键转化（R7 联动 / O-12 归属前置）
   *
   * 落到当前章节所在的卷（没有章节则落最后一卷，一卷都没有就顺手建一卷），
   * 埋设章取当前章；转完把右栏切到大纲，让用户立刻看到落点。
   *
   * `workId` 由调用方决定：未归属灵感在 InspirationPanel 里先弹归属选择，
   * 选中后传入；已归属灵感传自身 workId（省略则用 note 上的值）。转伏笔前
   * 若归属目标与当前不同，先走 moveNote 单向迁移，再用**归属后的 note**建
   * 伏笔，保证 entry.workId 与灵感本体一致（buildForeshadowDraft 取 note.workId）。
   */
  const handlePromoteNote = useCallback(
    (noteId: string, workId?: string): void => {
      const source = data.notes.find((item) => item.id === noteId);
      if (!source) return;
      if (source.foreshadowId) {
        view.showToast("这条灵感已经转成伏笔了", "info");
        return;
      }
      // 归属前置：目标作品 id 必须非空（未归属灵感由 UI 先选作品再进来）
      const targetWorkId = workId ?? source.workId;
      if (!targetWorkId) {
        view.showToast("请先选择归属作品，再转为伏笔", "warning");
        return;
      }
      const note: NovelNote =
        targetWorkId === source.workId
          ? source
          : { ...source, workId: targetWorkId };
      if (targetWorkId !== source.workId) data.moveNote(noteId, targetWorkId);

      const activeVolumeId = data.activeChapter?.volumeId ?? null;
      const volumeId =
        activeVolumeId ?? data.groups.at(-1)?.volume.id ?? data.createVolume();
      if (!volumeId) {
        view.showToast("还没有可挂载的卷，请先新建一卷", "warning");
        return;
      }
      const entry = data.addOutlineEntry(
        buildForeshadowDraft(
          note,
          volumeId,
          activeVolumeId === volumeId ? data.activeChapter?.id : undefined,
        ),
      );
      if (!entry) {
        view.showToast("转化失败，请重试", "warning");
        return;
      }
      data.updateNote(noteId, { foreshadowId: entry.id });
      view.selectPanelTab("outline");
      view.showToast(`已转为伏笔「${entry.title}」`);
    },
    [data, view],
  );

  /** O-12：「查看全部」打开全局灵感抽屉（与书架共享同一份 allNotes） */
  const [globalIdeaOpen, setGlobalIdeaOpen] = useState(false);
  const openGlobalIdea = useCallback((): void => setGlobalIdeaOpen(true), []);
  const closeGlobalIdea = useCallback((): void => setGlobalIdeaOpen(false), []);

  /**
   * 大纲 / 灵感面板动作组
   *
   * 面板只拿自己需要的动作，不直接接触数据层 Hook；跨面板联动（灵感 → 伏笔）
   * 在这一层编排，避免两个面板互相依赖。
   */
  const outlineActions: OutlineActions = useMemo(
    () => ({
      onEditChapterNote: handleEditChapterNote,
      onAddForeshadow: handleAddForeshadow,
      onUpdateForeshadow: handleUpdateForeshadow,
      onToggleForeshadow: handleToggleForeshadow,
      onRemoveForeshadow: handleRemoveForeshadow,
    }),
    [
      handleEditChapterNote,
      handleAddForeshadow,
      handleUpdateForeshadow,
      handleToggleForeshadow,
      handleRemoveForeshadow,
    ],
  );

  const inspirationActions: InspirationActions = useMemo(
    () => ({
      onAddNote: data.addNote,
      onUpdateNote: handleUpdateNote,
      onTogglePin: handleTogglePinNote,
      onRemoveNote: handleRemoveNote,
      onPromoteNote: handlePromoteNote,
      onMoveNote: handleMoveNote,
      onOpenAll: openGlobalIdea,
      // R-AI-11 第三入口：翻灵感时顺手要几个走向
      onRescue: () => requestRescue("inspiration"),
    }),
    [
      data.addNote,
      handleUpdateNote,
      handleTogglePinNote,
      handleRemoveNote,
      handlePromoteNote,
      handleMoveNote,
      openGlobalIdea,
      requestRescue,
    ],
  );

  return {
    outlineActions,
    inspirationActions,
    globalIdeaOpen,
    closeGlobalIdea,
    handleMoveNote,
    handleUpdateNote,
    handleTogglePinNote,
    handleRemoveNote,
  };
}
