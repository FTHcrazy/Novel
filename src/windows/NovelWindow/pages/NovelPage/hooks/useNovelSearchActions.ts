/**
 * 全书检索（P2-11 第三刀：从 `useNovelData` 拆出）
 *
 * P2-12 之后检索的主算力在主进程（`novel-search-book` 只捞命中章、在那边数
 * 处数与片段）；渲染层只补一件事——**还没落库的草稿章**。主进程读的是库里的
 * 旧稿，当前章（以及任何停在 800ms 防抖里的章）的改动只有本地知道，用
 * `liveContentOf` 重算后覆盖同章结果。这条「远端为主、草稿覆盖」的补算逻辑
 * 与编辑器草稿状态强耦合，独立成文件后边界不再混在全量数据层里。
 */

import { useCallback } from "react";
import type { NovelChapter, SearchHit } from "../types";
import {
  fetchSearchBook,
  searchAcrossBook,
} from "../services/novel-service";
import { useNovelEditorStore } from "../store/useNovelEditorStore";

export interface NovelSearchActionsDeps {
  activeWorkId: string;
  /** 当前作品的章节（草稿覆盖要按章逐个补算正文） */
  chapters: NovelChapter[];
  /** 草稿 > 缓存 > 库的正文取值链（防抖未落库的改动只有它读得到） */
  liveContentOf: (chapter: NovelChapter) => string;
}

export function useNovelSearchActions(deps: NovelSearchActionsDeps) {
  const { activeWorkId, chapters, liveContentOf } = deps;

  const searchBook = useCallback(
    async (keyword: string): Promise<SearchHit[]> => {
      // P2-12：正文不再整体搬进渲染层。主进程 `instr()` 只捞命中章，处数与片段
      // 在那边算完回来 —— 旧实现要先 ensureAllContents 把整本正文拉一遍。
      const remote = await fetchSearchBook(activeWorkId, keyword);

      // 主进程读的是**已落库**正文：当前章（以及任何还停在 800ms 防抖里的章）
      // 改动没落库，只信主进程会搜到改之前那一版。这里对「有草稿的章」用
      // liveContentOf 在本地重算，再把主进程那份同章结果换掉。
      const drafts = useNovelEditorStore.getState().draftMap;
      const pending = chapters.filter(
        (chapter) => typeof drafts[chapter.id] === "string",
      );
      if (pending.length === 0) return remote;

      const local = await searchAcrossBook(
        keyword,
        pending.map((chapter) => ({ ...chapter, content: liveContentOf(chapter) })),
      );
      const overridden = new Set(pending.map((chapter) => chapter.id));
      return [...remote.filter((hit) => !overridden.has(hit.chapterId)), ...local].sort(
        (a, b) => b.count - a.count,
      );
    },
    [activeWorkId, chapters, liveContentOf],
  );

  return { searchBook };
}
