/**
 * 灵感速记 / 伏笔大纲 / 章节梗概与摘要的写操作（P2-11 第三刀：从 `useNovelData` 拆出）
 *
 * 「灵感 → 伏笔」「梗概 → 摘要」是同一批文本资产的两条流转：都在 `bundle` 上
 * 打补丁、都要按 `workId` 隔离、都允许空串语义（清除）。放一个文件里，
 * 转录与撤销的判据才不会分叉。
 */

import { useCallback } from "react";
import type { Dispatch, SetStateAction } from "react";
import type {
  ForeshadowPatch,
  NotePatch,
  NovelBundle,
  NovelNote,
  OutlineEntry,
  OutlineEntryDraft,
} from "../types";
import {
  createNovelId,
  moveNote as moveNoteRemote,
  removeNote as removeNoteRemote,
  removeOutlineEntry as removeOutlineEntryRemote,
  saveChapterOutline,
  saveChapterSummary,
  saveNote as saveNoteRemote,
  saveOutlineEntry,
} from "../services/novel-service";
import {
  clearChapterSummariesByBatch,
  patchChapterOutlineNote,
  patchChapterSummary,
  patchNote,
  patchOutlineEntry,
} from "../novel-utils";

export interface NovelOutlineActionsDeps {
  setBundle: Dispatch<SetStateAction<NovelBundle | null>>;
  activeWorkId: string;
}

export function useNovelOutlineActions(deps: NovelOutlineActionsDeps) {
  const { setBundle, activeWorkId } = deps;

  const addNote = useCallback(
    (content: string): string | null => {
      const trimmed = content.trim();
      if (!trimmed) return null;
      const note: NovelNote = {
        id: createNovelId("n"),
        workId: activeWorkId,
        content: trimmed,
        createdAt: Date.now(),
        pinned: false,
      };
      setBundle((current) =>
        current ? { ...current, notes: [note, ...current.notes] } : current,
      );
      void saveNoteRemote(note);
      // 返回新 id 供调用方记录（R-AI-11 的「存为灵感」撤销要能精确删掉这一条；
      // 只回 void 的话调用方只能「猜哪条是刚写的」，撤销会删错笔记）
      return note.id;
    },
    [activeWorkId],
  );

  /**
   * 灵感局部更新（R7）：正文 / 置顶 / 已转伏笔标记。
   * 空正文与不存在的 id 由 patchNote 直接返回原引用，这里不做二次校验。
   */
  const updateNote = useCallback((noteId: string, patch: NotePatch): void => {
    setBundle((current) => {
      if (!current) return current;
      const next = patchNote(current.notes, noteId, patch);
      if (next === current.notes) return current;
      const target = next.find((note) => note.id === noteId);
      if (target) void saveNoteRemote(target);
      return { ...current, notes: next };
    });
  }, []);

  const removeNote = useCallback((noteId: string): void => {
    setBundle((current) =>
      current
        ? {
            ...current,
            notes: current.notes.filter((note) => note.id !== noteId),
          }
        : current,
    );
    void removeNoteRemote(noteId);
  }, []);

  /**
   * 灵感归属迁移（O-12 单向流）：workId 传 '' 退回未归属池。
   *
   * 落库必须走 `novel-note-move` 专用通道 —— `saveNote` 的 upsert 只更新
   * content/pinned/foreshadow_id，刻意不碰 work_id（DB 层防误改归属）。
   * 内存 bundle 用 patchNote 就地反映，切回书架读到的是同一份库行。
   */
  const moveNote = useCallback((noteId: string, workId: string): void => {
    setBundle((current) => {
      if (!current) return current;
      const next = patchNote(current.notes, noteId, { workId });
      if (next === current.notes) return current;
      return { ...current, notes: next };
    });
    void moveNoteRemote(noteId, workId);
  }, []);

  /** 章节一句话梗概（大纲板行内编辑，空串即清除） */
  const updateChapterOutlineNote = useCallback(
    (chapterId: string, note: string): void => {
      setBundle((current) => {
        if (!current) return current;
        const next = patchChapterOutlineNote(current.chapters, chapterId, note);
        if (next === current.chapters) return current;
        void saveChapterOutline(chapterId, note.trim());
        return { ...current, chapters: next };
      });
    },
    [],
  );

  /**
   * 章节 AI 摘要落库 + 本地乐观更新（R-AI-09）。
   * `model` 空串 = 手工编辑清空来源标记（M6 溯源）。
   */
  const updateChapterSummary = useCallback(
    (chapterId: string, summary: string, model?: string, batch?: string): void => {
      setBundle((current) => {
        if (!current) return current;
        const next = patchChapterSummary(
          current.chapters,
          chapterId,
          summary,
          model,
          Date.now(),
          batch,
        );
        if (next === current.chapters) return current;
        void saveChapterSummary(chapterId, summary.trim(), model, batch);
        return { ...current, chapters: next };
      });
    },
    [],
  );

  /**
   * 按批次清空 AI 摘要的本地镜像（M6「按批次一键撤销」）。
   *
   * **不落库**：撤销本身由 `undoSummaryBatch` 在主进程一次 UPDATE 完成，
   * 这里只跟上内存，让章节行图标和右栏立即回到「无摘要」。
   * 分两步而不是靠 `reload()`：重载会把编辑器正文、面板状态一起重置，
   * 作者为撤销一次 AI 生成付出的代价不该是丢掉手上的光标位置。
   */
  const clearSummaryBatch = useCallback((batch: string): void => {
    setBundle((current) => {
      if (!current) return current;
      const next = clearChapterSummariesByBatch(current.chapters, batch);
      if (next === current.chapters) return current;
      return { ...current, chapters: next };
    });
  }, []);

  /**
   * 新建伏笔条目（R7 大纲板 / 灵感一键转化共用入口）。
   * 新条目插到列表头部，返回创建结果供调用方回填「已转为伏笔」标记。
   */
  const addOutlineEntry = useCallback(
    (draft: OutlineEntryDraft): OutlineEntry | null => {
      const title = draft.title.trim();
      if (!title) return null;
      const entry: OutlineEntry = {
        ...draft,
        title,
        note: draft.note.trim(),
        id: createNovelId("f"),
        createdAt: Date.now(),
      };
      setBundle((current) =>
        current
          ? { ...current, outlineEntries: [entry, ...current.outlineEntries] }
          : current,
      );
      void saveOutlineEntry(entry);
      return entry;
    },
    [],
  );

  /** 伏笔编辑（标题 / 说明） */
  const updateOutlineEntry = useCallback(
    (entryId: string, patch: ForeshadowPatch): void => {
      setBundle((current) => {
        if (!current) return current;
        const next = patchOutlineEntry(current.outlineEntries, entryId, patch);
        if (next === current.outlineEntries) return current;
        const target = next.find((entry) => entry.id === entryId);
        if (target) void saveOutlineEntry(target);
        return { ...current, outlineEntries: next };
      });
    },
    [],
  );

  /** 伏笔回收状态切换（待回收 ⇄ 已回收） */
  const toggleOutlineEntryStatus = useCallback((entryId: string): void => {
    setBundle((current) => {
      if (!current) return current;
      const target = current.outlineEntries.find(
        (entry) => entry.id === entryId,
      );
      if (!target) return current;
      const next: OutlineEntry = {
        ...target,
        status: target.status === "resolved" ? "open" : "resolved",
      };
      void saveOutlineEntry(next);
      return {
        ...current,
        outlineEntries: current.outlineEntries.map((entry) =>
          entry.id === entryId ? next : entry,
        ),
      };
    });
  }, []);

  const removeOutlineEntry = useCallback((entryId: string): void => {
    setBundle((current) =>
      current
        ? {
            ...current,
            outlineEntries: current.outlineEntries.filter(
              (entry) => entry.id !== entryId,
            ),
          }
        : current,
    );
    void removeOutlineEntryRemote(entryId);
  }, []);

  return {
    addNote,
    updateNote,
    removeNote,
    moveNote,
    updateChapterOutlineNote,
    updateChapterSummary,
    clearSummaryBatch,
    addOutlineEntry,
    updateOutlineEntry,
    toggleOutlineEntryStatus,
    removeOutlineEntry,
  };
}
