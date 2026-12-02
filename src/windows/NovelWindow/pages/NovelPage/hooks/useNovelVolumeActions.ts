/**
 * 卷的写操作（P2-11 第三刀：从 `useNovelChapterActions` 拆出）
 *
 * 卷是「章的分组骨架」：新建 / 拖章入卷 / 卷头重排 / 卷命名 / 删卷。
 * 与章操作（拆 / 合 / 复制 / 删）分开的理由：卷的每次改动都牵动**排序链**
 * （buildSortOrder 重算全表 + 卷序落库），而章的写操作大多只动单章正文与
 * 状态 —— 两类落库形态不同，混在一个文件里时 deleteVolume 那种「删组还要
 * 处理组内章的去向」的边界逻辑最容易读漏。
 */

import { useCallback } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { NovelBundle, NovelVolume } from "../types";
import type { ChapterGroup } from "../novel-utils";
import { UNNAMED_VOLUME } from "../novel-config";
import {
  addVolume as addVolumeRemote,
  createNovelId,
  removeVolume as removeVolumeRemote,
  renameVolume as renameVolumeRemote,
  saveChapterOrder,
  saveVolumeOrder,
} from "../services/novel-service";
import {
  buildSortOrder,
  previewChapterToVolume,
  previewVolumeReorder,
} from "../novel-utils";

export interface NovelVolumeActionsDeps {
  setBundle: Dispatch<SetStateAction<NovelBundle | null>>;
  bundle: NovelBundle | null;
  activeWorkId: string;
  activeChapterId: string | null;
  setActiveChapterId: Dispatch<SetStateAction<string | null>>;
  /** 当前作品的卷（排序 / 入卷都以它为基准表） */
  volumes: NovelVolume[];
  /** 当前作品的卷章分组（删卷要按分组定位章的去向） */
  groups: ChapterGroup[];
}

export function useNovelVolumeActions(deps: NovelVolumeActionsDeps) {
  const {
    setBundle,
    bundle,
    activeWorkId,
    activeChapterId,
    setActiveChapterId,
    volumes,
    groups,
  } = deps;

  /** 新建卷（左栏底部入口）：排序追加到当前作品末尾 */
  const createVolume = useCallback((): string | null => {
    if (!bundle) return null;
    const maxSort = volumes.reduce(
      (max, volume) => Math.max(max, volume.sort),
      0,
    );
    const volume: NovelVolume = {
      id: createNovelId("v"),
      workId: activeWorkId,
      // 卷头展示由 sort 派生（第N卷 / 第N部…），存储名仅作兜底
      name: UNNAMED_VOLUME,
      sort: maxSort + 1,
    };
    setBundle((current) =>
      current ? { ...current, volumes: [...current.volumes, volume] } : current,
    );
    void addVolumeRemote(volume);
    return volume.id;
  }, [bundle, volumes, activeWorkId]);

  /** 拖拽章节到卷头：移入该卷并排到末尾 */
  const moveChapterToVolume = useCallback(
    (chapterId: string, volumeId: string) => {
      if (!bundle) return;
      const nextChapters = previewChapterToVolume(
        bundle.chapters,
        chapterId,
        volumeId,
      );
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

  /** 拖拽卷头重排卷顺序 */
  const reorderVolumes = useCallback(
    (fromId: string, toId: string) => {
      if (!bundle) return;
      const scoped = bundle.volumes.filter(
        (volume) => volume.workId === activeWorkId,
      );
      const ordered = previewVolumeReorder(scoped, fromId, toId);
      if (ordered === scoped) return;
      const order = new Map(ordered.map((volume) => [volume.id, volume.sort]));
      const nextVolumes = bundle.volumes.map((volume) =>
        order.has(volume.id)
          ? { ...volume, sort: order.get(volume.id) ?? volume.sort }
          : volume,
      );
      setBundle({ ...bundle, volumes: nextVolumes });
      void saveVolumeOrder(
        ordered.map((volume) => ({ id: volume.id, sort: volume.sort })),
      );
    },
    [bundle, activeWorkId],
  );

  /** 卷命名（R9 扩展）：卷头展示为「第N卷 - 名字」，序号仍由 sort 派生 */
  const renameVolume = useCallback((volumeId: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setBundle((current) =>
      current
        ? {
            ...current,
            volumes: current.volumes.map((volume) =>
              volume.id === volumeId ? { ...volume, name: trimmed } : volume,
            ),
          }
        : current,
    );
    void renameVolumeRemote(volumeId, trimmed);
  }, []);

  /**
   * 删除卷（卷头悬浮删除，弹层里已二次确认）。
   *
   * 卷下章节 / 快照 / 大纲条目由主进程同事务级联清理；本地摘除后把同作品
   * 其余卷的 sort 紧实——卷头「第N卷」由 sort 派生，删掉中间卷不紧实会
   * 显示成「第1卷 / 第3卷」跳号。紧实复用拖拽重排同一套 buildSortOrder
   * （1 基、稠密），变更量走既有 novel-volume-order 批量落库。
   *
   * ⚠️ 调用方（useNovelPage.handleDeleteVolume）必须先对该卷下每一章
   * `editor.dropChapterDraft(chapterId)`：草稿与在途防抖活在编辑器 store 里，
   * 留着它们，800ms 后的防抖会拿已删除的 chapterId 去落库，主进程如实返回
   * false，保存态就永久停在 failed（30s 兜底会一直重试这个注定失败的请求）。
   */
  const deleteVolume = useCallback(
    (volumeId: string): void => {
      if (!bundle) return;
      const removed = bundle.volumes.find((volume) => volume.id === volumeId);
      if (!removed) return;
      const survivors = bundle.volumes
        .filter(
          (volume) => volume.id !== volumeId && volume.workId === activeWorkId,
        )
        .sort((a, b) => a.sort - b.sort);
      const compact = buildSortOrder(survivors);
      setBundle((current) =>
        current
          ? {
              ...current,
              volumes: current.volumes
                .filter((volume) => volume.id !== volumeId)
                .map((volume) =>
                  compact.has(volume.id)
                    ? { ...volume, sort: compact.get(volume.id) ?? volume.sort }
                    : volume,
                ),
              chapters: current.chapters.filter(
                (chapter) => chapter.volumeId !== volumeId,
              ),
            }
          : current,
      );
      // 激活章在被删卷里 → 切到邻卷（先下一卷首章，再上一卷末章），口径同删单章
      const activeInside = groups.some(
        (group) =>
          group.volume.id === volumeId &&
          group.chapters.some((chapter) => chapter.id === activeChapterId),
      );
      if (activeInside) {
        const rest = groups
          .filter((group) => group.volume.id !== volumeId)
          .sort((a, b) => a.volume.sort - b.volume.sort);
        const nextGroup = rest.find((group) => group.volume.sort > removed.sort);
        const prevGroups = rest.filter(
          (group) => group.volume.sort < removed.sort,
        );
        const fallbackId =
          nextGroup?.chapters[0]?.id ??
          prevGroups[prevGroups.length - 1]?.chapters.slice(-1)[0]?.id ??
          null;
        setActiveChapterId(fallbackId);
      }
      void removeVolumeRemote(volumeId);
      const orderUpdates = survivors
        .filter((volume) => volume.sort !== compact.get(volume.id))
        .map((volume) => ({ id: volume.id, sort: compact.get(volume.id)! }));
      if (orderUpdates.length > 0) void saveVolumeOrder(orderUpdates);
    },
    [bundle, groups, activeChapterId, activeWorkId],
  );

  return {
    createVolume,
    moveChapterToVolume,
    reorderVolumes,
    renameVolume,
    deleteVolume,
  };
}
