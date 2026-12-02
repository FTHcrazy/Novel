/**
 * 卷 / 章节的写操作（P2-11 第三刀：从 `useNovelData` 拆出）
 *
 * 收的是「一本书的骨架怎么改」：新建 / 重命名 / 排序 / 移动 / 拆合复制删。
 * 全部先做乐观内存补丁再异步落库 —— 与数据层其余部分同一套约定。
 *
 * 为什么是「接收 deps 的 hook」而不是独立 hook：这些动作改的是 `useNovelData`
 * 持有的那份 `bundle`（单一真相），拆成独立 hook 就得复制一份 state，
 * 立刻出现两个产地。所以这里只搬**逻辑**，state 仍留在数据层，由依赖注入。
 */

import { useCallback } from "react";
import type { Dispatch, SetStateAction } from "react";
import { UNNAMED_VOLUME } from "../novel-config";
import { previewChapterReorder, previewInsertAfterOrigin } from "../novel-utils";
import type { NovelBundle, NovelChapter, NovelVolume } from "../types";
import type { ChapterGroup } from "../novel-utils";
import {
  addChapter as addChapterRemote,
  addVolume as addVolumeRemote,
  createNovelId,
  duplicateChapters as duplicateChaptersRemote,
  mergeChapters as mergeChaptersRemote,
  removeChapter as removeChapterRemote,
  renameChapter as renameChapterRemote,
  saveChapterContent,
  saveChapterOrder,
  setChapterStatus,
  splitChapter as splitChapterRemote,
} from "../services/novel-service";
import { countWords } from "@/shared/novel/word-count";
import { useNovelContentStore } from "../store/useNovelContentStore";
import { useNovelEditorStore } from "../store/useNovelEditorStore";

export interface NovelChapterActionsDeps {
  setBundle: Dispatch<SetStateAction<NovelBundle | null>>;
  bundle: NovelBundle | null;
  activeWorkId: string;
  activeChapterId: string | null;
  setActiveChapterId: Dispatch<SetStateAction<string | null>>;
  volumes: NovelVolume[];
  chapters: NovelChapter[];
  /** 当前作品的卷章分组（合并章节要判「同卷且相邻」） */
  groups: ChapterGroup[];
}

export function useNovelChapterActions(deps: NovelChapterActionsDeps) {
  const {
    setBundle,
    bundle,
    activeWorkId,
    activeChapterId,
    setActiveChapterId,
    volumes,
    chapters,
    groups,
  } = deps;

  /** 保存正文并同步本地字数 / 更新时间（novel-chapter-save，主进程同事务写快照） */
  const updateChapterContent = useCallback(
    async (
      chapterId: string,
      content: string,
      wordCount: number,
    ): Promise<boolean> => {
      setBundle((current) =>
        current
          ? {
              ...current,
              chapters: current.chapters.map((chapter) =>
                chapter.id === chapterId
                  ? { ...chapter, content, wordCount, updatedAt: Date.now() }
                  : chapter,
              ),
            }
          : current,
      );
      // 正文缓存同步：保存后缓存里是旧值，派生 chapters 会拿旧正文覆盖新草稿
      useNovelContentStore.getState().setContent(chapterId, content);
      return saveChapterContent(chapterId, content, wordCount);
    },
    [],
  );

  const createChapter = useCallback(
    (volumeId?: string): string | null => {
      if (!bundle) return null;
      let targetVolumeId = volumeId ?? volumes[volumes.length - 1]?.id ?? null;

      // 目标作品还没有任何卷（全新作品 / 空作品）：自动创建第一卷，
      // 保证「写下第一章」永远可用（需求稿 R1：零配置开写）
      if (!targetVolumeId) {
        const createdVolume: NovelVolume = {
          id: createNovelId("v"),
          workId: activeWorkId,
          // 序号由 sort 派生，存储名保持「未命名卷」，避免卷头出现「第一卷 · 第一卷」
          name: UNNAMED_VOLUME,
          sort: 1,
        };
        targetVolumeId = createdVolume.id;
        setBundle((current) =>
          current
            ? { ...current, volumes: [...current.volumes, createdVolume] }
            : current,
        );
        void addVolumeRemote(createdVolume);
      }

      const siblings = bundle.chapters.filter(
        (chapter) => chapter.volumeId === targetVolumeId,
      );
      const id = createNovelId("c");
      const chapter: NovelChapter = {
        id,
        workId: activeWorkId,
        volumeId: targetVolumeId,
        // 序号是排序的派生属性（见 chapterNumbers），标题只存章节名
        title: "未命名",
        content: "",
        wordCount: 0,
        status: "draft",
        // 取卷内最大 sort + 1：删除过章节后 length+1 会撞号
        sort:
          siblings.reduce((max, chapter) => Math.max(max, chapter.sort), 0) + 1,
        updatedAt: Date.now(),
      };

      setBundle((current) =>
        current
          ? { ...current, chapters: [...current.chapters, chapter] }
          : current,
      );
      setActiveChapterId(id);
      void addChapterRemote(chapter);
      return id;
    },
    [bundle, volumes, activeWorkId],
  );

  /**
   * 拖拽重排（R9）：把 fromId 章节拖到 toId 章节的位置。
   * 同卷 = 卷内重排；跨卷 = 移入目标卷并落到目标章节的位置。
   * 排序计算在 previewChapterReorder 纯函数中，与确认弹框的预览共用一套逻辑；
   * 应用后把受影响章节的 {sort, volumeId} 批量落库。
   */
  const reorderChapters = useCallback(
    (fromId: string, toId: string) => {
      if (!bundle) return;
      const nextChapters = previewChapterReorder(bundle.chapters, fromId, toId);
      if (nextChapters === bundle.chapters) return;
      setBundle({ ...bundle, chapters: nextChapters });
      void saveChapterOrder(
        nextChapters.map((chapter) => ({
          id: chapter.id,
          sort: chapter.sort,
          volumeId: chapter.volumeId,
        })),
      );
    },
    [bundle],
  );

  /** 章节重命名（R1）：空标题与同名不落 */
  const renameChapter = useCallback((chapterId: string, title: string) => {
    const trimmed = title.trim();
    if (!trimmed) return;
    setBundle((current) =>
      current
        ? {
            ...current,
            chapters: current.chapters.map((chapter) =>
              chapter.id === chapterId
                ? { ...chapter, title: trimmed, updatedAt: Date.now() }
                : chapter,
            ),
          }
        : current,
    );
    void renameChapterRemote(chapterId, trimmed);
  }, []);

  /** 章节状态切换（草稿 ⇄ 完稿） */
  const toggleChapterStatus = useCallback(
    (chapterId: string) => {
      const target = chapters.find((chapter) => chapter.id === chapterId);
      if (!target) return;
      const nextStatus = target.status === "done" ? "draft" : "done";
      setBundle((current) =>
        current
          ? {
              ...current,
              chapters: current.chapters.map((chapter) =>
                chapter.id === chapterId
                  ? { ...chapter, status: nextStatus }
                  : chapter,
              ),
            }
          : current,
      );
      void setChapterStatus(chapterId, nextStatus);
    },
    [chapters],
  );

  /**
   * 删除章节：本地摘除 + 远端同事务清理快照。
   * 删的是当前章节 → 按展示顺序自动切到后一个，没有后一个切前一个；
   * 快照由主进程随章节一并删除。
   *
   * ⚠️ 调用方（useNovelPage.handleDeleteChapter）必须**先**调
   * `editor.dropChapterDraft(chapterId)`：本函数只管数据层，而草稿与在途
   * 防抖活在 store 里——留着它们，800ms 后的防抖会拿已删除的 chapterId
   * 落库，主进程找不到章节如实返回 false，保存态就永久停在 failed。
   */
  const deleteChapter = useCallback(
    (chapterId: string): void => {
      if (!bundle) return;
      const ordered = groups.flatMap((group) => group.chapters);
      const index = ordered.findIndex((chapter) => chapter.id === chapterId);
      if (index < 0) return;
      const wasActive = activeChapterId === chapterId;
      setBundle((current) =>
        current
          ? {
              ...current,
              chapters: current.chapters.filter(
                (chapter) => chapter.id !== chapterId,
              ),
            }
          : current,
      );
      if (wasActive) {
        setActiveChapterId(
          (ordered[index + 1] ?? ordered[index - 1])?.id ?? null,
        );
      }
      void removeChapterRemote(chapterId);
    },
    [bundle, groups, activeChapterId],
  );

  /**
   * 读某章「当前真正该用的正文」。
   *
   * 三级兜底，顺序不能换：
   * 1. 编辑器草稿（`draftMap`）—— 当前章的防抖还没落库，这才是最新文字；
   * 2. 正文缓存（已加载的章）；
   * 3. bundle 里的 `content`（首次装载带回来的那份，可能已过期）。
   */
  const liveContentOf = useCallback((chapter: NovelChapter): string => {
    const draft = useNovelEditorStore.getState().draftMap[chapter.id];
    if (typeof draft === "string") return draft;
    const store = useNovelContentStore.getState();
    return store.isLoaded(chapter.id) ? store.contentOf(chapter.id) : chapter.content;
  }, []);

  /** 字数口径跟随编辑器设置（含标点 / 纯汉字），拆出来的两段加起来仍等于原章 */
  const countBySettings = useCallback(
    (content: string): number =>
      countWords(content, useNovelEditorStore.getState().settings.wordCountMode),
    [],
  );

  /**
   * 拆章（P1）：把一章按偏移切成两章，光标前留原章，光标后另起新章。
   *
   * 两段正文在这里切好、字数在这里算好，再交给主进程单事务落库 ——
   * 让主进程自己读库来切，切到的是防抖还没落的那版旧稿。
   *
   * 返回 `{ ok: true, id }` 或失败原因：`edge` = 切点落在章首 / 章尾（等于没切），
   * `missing` = 选中的章已不在，`failed` = 落库失败。区分开才能给出准确提示。
   */
  const splitChapter = useCallback(
    async (
      chapterId: string,
      offset: number,
      newTitle: string,
    ): Promise<
      { ok: true; id: string } | { ok: false; reason: "edge" | "missing" | "failed" }
    > => {
      if (!bundle) return { ok: false, reason: "missing" };
      const chapter = bundle.chapters.find((item) => item.id === chapterId);
      if (!chapter) return { ok: false, reason: "missing" };

      const content = liveContentOf(chapter);
      // 切点必须在章内：0 = 整章搬走（原章空），length = 一个字都没切出去
      if (!Number.isInteger(offset) || offset <= 0 || offset >= content.length) {
        return { ok: false, reason: "edge" };
      }
      const head = content.slice(0, offset);
      const tail = content.slice(offset);
      const headWords = countBySettings(head);
      const newId = createNovelId("c");
      const tailChapter: NovelChapter = {
        id: newId,
        workId: chapter.workId,
        volumeId: chapter.volumeId,
        title: newTitle,
        content: tail,
        wordCount: countBySettings(tail),
        status: "draft",
        sort: chapter.sort + 1,
        updatedAt: Date.now(),
      };

      const ok = await splitChapterRemote({
        chapterId,
        head: { content: head, wordCount: headWords },
        tail: {
          id: newId,
          title: newTitle,
          content: tail,
          wordCount: tailChapter.wordCount,
        },
      });
      if (!ok) return { ok: false, reason: "failed" };

      setBundle((current) => {
        if (!current) return current;
        const patched = current.chapters.map((item) =>
          item.id === chapterId
            ? { ...item, content: head, wordCount: headWords, updatedAt: Date.now() }
            : item,
        );
        return {
          ...current,
          chapters: previewInsertAfterOrigin(patched, [
            { afterId: chapterId, chapter: tailChapter },
          ]),
        };
      });
      // 正文缓存与草稿一起换新：草稿里还是**整章**原文，留着它，编辑器下次
      // 渲染就会拿全文覆盖掉刚写好的前段，800ms 后的防抖再把全文写回库里，
      // 这次拆章白做。drop 掉草稿 + 更新 bundle，编辑器自然回落到前段。
      useNovelContentStore.getState().setContent(chapterId, head);
      useNovelContentStore.getState().setContent(newId, tail);
      useNovelEditorStore.getState().dropChapterDraft(chapterId);
      return { ok: true, id: newId };
    },
    [bundle, liveContentOf, countBySettings],
  );

  /**
   * 复制章节（P1）：每份副本紧跟自己的原章之后，标题加「（副本）」。
   *
   * 正文要先确保加载：未加载的章 `content` 是空串，直接复制会得到一个空副本
   * —— 用户看到的是「复制成功」，点进去却一个字都没有。
   *
   * 返回实际复制的章数（0 = 没有可复制的）。
   */
  const duplicateChapters = useCallback(
    async (chapterIds: string[]): Promise<number> => {
      if (!bundle || chapterIds.length === 0) return 0;
      const wanted = new Set(chapterIds);
      const ordered = groups
        .flatMap((group) => group.chapters)
        .filter((chapter) => wanted.has(chapter.id));
      if (ordered.length === 0) return 0;

      await useNovelContentStore
        .getState()
        .ensureAll(ordered.map((chapter) => chapter.id));

      const copies: Array<{ afterId: string; chapter: NovelChapter }> = [];
      const payload: Array<{
        afterId: string;
        id: string;
        title: string;
        content: string;
        wordCount: number;
      }> = [];
      for (const origin of ordered) {
        const content = liveContentOf(origin);
        const copy: NovelChapter = {
          ...origin,
          id: createNovelId("c"),
          title: `${origin.title}（副本）`,
          content,
          wordCount: countBySettings(content),
          // 副本一律从草稿起：原章的「完稿」是原章的进度，不是这份副本的
          status: "draft",
          updatedAt: Date.now(),
        };
        copies.push({ afterId: origin.id, chapter: copy });
        payload.push({
          afterId: origin.id,
          id: copy.id,
          title: copy.title,
          content,
          wordCount: copy.wordCount,
        });
      }

      const ok = await duplicateChaptersRemote(payload);
      if (!ok) return 0;
      setBundle((current) =>
        current
          ? { ...current, chapters: previewInsertAfterOrigin(current.chapters, copies) }
          : current,
      );
      for (const item of copies) {
        useNovelContentStore.getState().setContent(item.chapter.id, item.chapter.content);
      }
      return copies.length;
    },
    [bundle, groups, liveContentOf, countBySettings],
  );

  /**
   * 合并章节（P1）：按顺序拼正文，保留第一章，其余章移入回收站。
   *
   * 两条硬约束（不满足就拒绝，而不是「差不多就行」）：
   * - **同一卷**：跨卷合并等于擅自把章节搬到别的卷；
   * - **卷内相邻**：中间夹着没选中的章时，合并结果会把那章的位置挤掉，
   *   作者看到的是「顺序突然变了」。
   *
   * 被并掉的章只打 `deleted_at`（回收站可捞回），拼接过后的正文写进保留章。
   * 返回 `{ ok, merged }`：`merged` 是实际并进去的章数（含保留章）。
   */
  const mergeChapters = useCallback(
    async (
      chapterIds: string[],
    ): Promise<{ ok: boolean; merged: number; reason?: string }> => {
      if (!bundle) return { ok: false, merged: 0, reason: "数据还没装载好" };
      const wanted = new Set(chapterIds);
      const orderedAll = groups.flatMap((group) => group.chapters);
      const picked = orderedAll.filter((chapter) => wanted.has(chapter.id));
      if (picked.length < 2) {
        return { ok: false, merged: 0, reason: "至少要选两章才能合并" };
      }
      const volumeId = picked[0].volumeId;
      if (picked.some((chapter) => chapter.volumeId !== volumeId)) {
        return { ok: false, merged: 0, reason: "只能合并同一卷里的章节" };
      }
      // 卷内相邻性：选中集合在「该卷完整序列」里的下标必须连续
      const laneIds = orderedAll
        .filter((chapter) => chapter.volumeId === volumeId)
        .map((chapter) => chapter.id);
      const positions = picked.map((chapter) => laneIds.indexOf(chapter.id));
      const contiguous = positions.every(
        (pos, index) => index === 0 || pos === positions[index - 1] + 1,
      );
      if (!contiguous) {
        return { ok: false, merged: 0, reason: "中间夹着没选中的章节，请选相邻的几章" };
      }

      await useNovelContentStore
        .getState()
        .ensureAll(picked.map((chapter) => chapter.id));

      const kept = picked[0];
      const content = picked.map((chapter) => liveContentOf(chapter)).join("\n\n");
      const wordCount = countBySettings(content);
      const removedIds = picked.slice(1).map((chapter) => chapter.id);

      const ok = await mergeChaptersRemote({
        keptId: kept.id,
        content,
        wordCount,
        removedIds,
      });
      if (!ok) return { ok: false, merged: 0, reason: "落库失败，请重试" };

      const removed = new Set(removedIds);
      setBundle((current) =>
        current
          ? {
              ...current,
              chapters: current.chapters
                .filter((chapter) => !removed.has(chapter.id))
                .map((chapter) =>
                  chapter.id === kept.id
                    ? { ...chapter, content, wordCount, updatedAt: Date.now() }
                    : chapter,
                ),
            }
          : current,
      );
      useNovelContentStore.getState().setContent(kept.id, content);
      // 保留章的草稿里是合并前的正文，必须撤掉，否则编辑器会拿旧文覆盖合并结果
      useNovelEditorStore.getState().dropChapterDraft(kept.id);
      for (const id of removedIds) {
        // 被并掉的章从缓存里撤掉，避免回收站恢复后又读到合并前的旧正文
        useNovelEditorStore.getState().dropChapterDraft(id);
      }
      if (removedIds.includes(activeChapterId ?? "")) setActiveChapterId(kept.id);
      return { ok: true, merged: picked.length };
    },
    [bundle, groups, activeChapterId, liveContentOf, countBySettings],
  );


  return {
    updateChapterContent,
    createChapter,
    reorderChapters,
    renameChapter,
    toggleChapterStatus,
    deleteChapter,
    splitChapter,
    duplicateChapters,
    mergeChapters,
  };
}
