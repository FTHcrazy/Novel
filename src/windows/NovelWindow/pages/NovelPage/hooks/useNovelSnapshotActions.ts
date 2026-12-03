/**
 * 章节快照（P2-11 第三刀：从 `useNovelData` 拆出）
 *
 * 快照是「章节正文」的时间线：装载（按章拉取）、回滚（把历史正文交回编辑器）、
 * 手动存档（P1-6 里程碑）。它们共享同一条并发纪律——抽屉开着时切章，两个请求
 * 并发，先发的响应后到会把列表覆盖成旧章的，所以请求序号（`snapshotSeqRef`）
 * 必须和列表 state 住在同一个文件里，拆开任何一边都会让判据失守。
 */

import { useCallback, useRef, useState } from "react";
import type { NovelChapter, NovelSnapshot } from "../types";
import { createChapterSnapshot, fetchChapterSnapshots, fetchSnapshotContent } from "../services/novel-service";

export interface NovelSnapshotActionsDeps {
  activeChapterId: string | null;
  /** 当前作品的章节（存档要按 id 定位当前章） */
  chapters: NovelChapter[];
  /** 草稿 > 缓存 > 库的正文取值链（存档要拿屏幕上这一刻的稿子） */
  liveContentOf: (chapter: NovelChapter) => string;
  /** 字数口径跟随编辑器设置（快照与正文区显示同一个数） */
  countBySettings: (content: string) => number;
}

export function useNovelSnapshotActions(deps: NovelSnapshotActionsDeps) {
  const { activeChapterId, chapters, liveContentOf, countBySettings } = deps;

  const [snapshots, setSnapshots] = useState<NovelSnapshot[]>([]);

  /** 快照请求序号：抽屉开着时切章会有两个请求并发，先发的 A 章响应后到会把列表覆盖成 A 的 */
  const snapshotSeqRef = useRef(0);

  const loadSnapshots = useCallback(
    async (chapterId: string): Promise<void> => {
      const seq = (snapshotSeqRef.current += 1);
      try {
        const list = await fetchChapterSnapshots(chapterId);
        if (seq !== snapshotSeqRef.current) return;
        setSnapshots(list);
      } catch {
        // 装载失败不清空列表：抽屉会显示上一次的时间线，好过凭空白屏
      }
    },
    [],
  );

  /** 回滚：按需取该快照正文，由上层灌入编辑器（需求稿 R3）。
   *  列表只回元数据（P2-15），正文在这里单条取 —— 只在作者真点「回滚」时付出一次解压成本。 */
  const rollbackSnapshot = useCallback(
    async (snapshotId: string): Promise<string | null> => {
      const target = snapshots.find((snapshot) => snapshot.id === snapshotId);
      // ⚠️ 必须校验快照属于当前章：抽屉开着时切章，列表可能是上一次请求的结果
      // （并发后到也会覆盖），直接返回正文会把 A 章的历史内容灌进 B 章并立刻落库
      if (!target || target.chapterId !== activeChapterId) return null;
      return fetchSnapshotContent(target.chapterId, target.id);
    },
    [snapshots, activeChapterId],
  );

  /**
   * 手动「存为版本」（P1-6）：把**屏幕上这一刻**的正文存成一个带备注的里程碑。
   *
   * 正文取 `liveContentOf`（草稿 → 缓存 → 库，从新到旧），因为它们分别对应
   * 「刚敲下还没进缓存」「进了缓存还没落库」「已经落库」三种状态 —— 只有这条
   * 链路的顶端才是作者此刻看到的稿子。
   *
   * 成功后直接把新快照塞到列表头部，不再整表重拉：重拉会打乱抽屉里的滚动位置。
   */
  const createSnapshot = useCallback(
    async (label: string): Promise<NovelSnapshot | null> => {
      const chapter = chapters.find((item) => item.id === activeChapterId);
      if (!chapter) return null;
      const content = liveContentOf(chapter);
      const snapshot = await createChapterSnapshot(
        chapter.id,
        content,
        countBySettings(content),
        label,
      );
      if (snapshot) setSnapshots((current) => [snapshot, ...current]);
      return snapshot;
    },
    [activeChapterId, chapters, countBySettings, liveContentOf],
  );

  return { snapshots, loadSnapshots, rollbackSnapshot, createSnapshot };
}
