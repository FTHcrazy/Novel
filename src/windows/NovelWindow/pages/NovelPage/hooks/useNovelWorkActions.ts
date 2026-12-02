/**
 * 作品（书）的写操作（P2-11 第三刀：从 `useNovelData` 拆出）
 *
 * 新建 / 重命名 / 设置题材 / 删除 / 重置模板。与卷章拆开的理由：这几件事
 * 动的是「换书」这条边界（切作品、清活动章、必要时整体重载），与单本书内部的
 * 卷章编辑不是同一类操作，混在一个文件里时最容易在删除兜底那段读错 state。
 *
 * state 仍留在数据层（`bundle` 是单一真相），这里只接依赖、只搬逻辑。
 */

import { useCallback } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { NovelBundle, NovelWork } from "../types";
import type { RestorePosition } from "../novel-utils";
import {
  addWork as addWorkRemote,
  createNovelId,
  renameWork as renameWorkRemote,
  resetTemplateBook,
  setWorkGenre as setWorkGenreRemote,
  trashWork as trashWorkRemote,
} from "../services/novel-service";

export interface NovelWorkActionsDeps {
  setBundle: Dispatch<SetStateAction<NovelBundle | null>>;
  bundle: NovelBundle | null;
  activeWorkId: string;
  setActiveWorkId: Dispatch<SetStateAction<string>>;
  setActiveChapterId: Dispatch<SetStateAction<string | null>>;
  /** 重置模板 / 换书后清空「上次续写位置」（R6），避免新书记住旧书页码 */
  setLastPosition: Dispatch<SetStateAction<RestorePosition | null>>;
  /** 删掉最后一部作品后要整体重载，把编辑器落到「空态引导」 */
  load: () => Promise<void>;
}

export function useNovelWorkActions(deps: NovelWorkActionsDeps) {
  const {
    setBundle,
    bundle,
    activeWorkId,
    setActiveWorkId,
    setActiveChapterId,
    setLastPosition,
    load,
  } = deps;

  // ── 作品管理（R29） ────────────────────────────────────────────────

  /**
   * 新建作品：本地先建并切为当前作品（空作品由「写下第一章」兜底），异步落库。
   *
   * `genre` 是有值才写的可选字段：不传 / 空串 = 未设置题材，AI 层按书名 +
   * 要素弱兜底（题材不是建书的必经步骤）。
   */
  const createWork = useCallback(
    (name: string, genre?: string): NovelWork | null => {
      const trimmed = name.trim();
      if (!trimmed || !bundle) return null;
      const genreDraft = genre?.replace(/\s+/g, " ").trim();
      const work: NovelWork = {
        id: createNovelId("w"),
        name: trimmed,
        createdAt: Date.now(),
        ...(genreDraft ? { genre: genreDraft } : {}),
      };
      setBundle((current) =>
        current ? { ...current, works: [...current.works, work] } : current,
      );
      setActiveWorkId(work.id);
      setActiveChapterId(null);
      void addWorkRemote(work);
      return work;
    },
    [bundle],
  );

  /** 作品重命名：空名不落 */
  const renameWork = useCallback((workId: string, name: string): boolean => {
    const trimmed = name.trim();
    if (!trimmed || !workId) return false;
    setBundle((current) =>
      current
        ? {
            ...current,
            works: current.works.map((work) =>
              work.id === workId ? { ...work, name: trimmed } : work,
            ),
          }
        : current,
    );
    void renameWorkRemote(workId, trimmed);
    return true;
  }, []);

  /**
   * 设置作品题材（空串 = 清空）。
   * 题材是 AI 起名 / 润色的风格锚点，**允许建书时跳过、之后随时补** —— 所以
   * 它单独一条通道，而不是塞进「重命名」里连带保存。
   */
  const setWorkGenre = useCallback((workId: string, genre: string): boolean => {
    if (!workId) return false;
    const trimmed = genre.replace(/\s+/g, " ").trim();
    setBundle((current) =>
      current
        ? {
            ...current,
            works: current.works.map((work) =>
              work.id === workId ? { ...work, genre: trimmed || undefined } : work,
            ),
          }
        : current,
    );
    void setWorkGenreRemote(workId, trimmed || null);
    return true;
  }, []);

  /**
   * 删除作品（R29）：本地级联摘除 + 远端事务级联删除。
   * 删的是当前作品 → 切到剩余第一部；全部删完 → 清空活动态并重载，
   * **停在空态**（主进程不再自动播种模板书，新用户默认就是空书架）。
   */
  const deleteWork = useCallback(
    (workId: string): void => {
      if (!bundle) return;
      const remaining = bundle.works.filter((work) => work.id !== workId);
      const entityIds = new Set(
        bundle.entities
          .filter((entity) => entity.workId === workId)
          .map((entity) => entity.id),
      );
      setBundle((current) =>
        current
          ? {
              ...current,
              works: current.works.filter((work) => work.id !== workId),
              volumes: current.volumes.filter(
                (volume) => volume.workId !== workId,
              ),
              chapters: current.chapters.filter(
                (chapter) => chapter.workId !== workId,
              ),
              entities: current.entities.filter(
                (entity) => entity.workId !== workId,
              ),
              links: current.links.filter(
                (link) =>
                  !entityIds.has(link.fromId) && !entityIds.has(link.toId),
              ),
              settings: current.settings.filter(
                (item) => item.workId !== workId,
              ),
              notes: current.notes.filter((note) => note.workId !== workId),
              outlineEntries: current.outlineEntries.filter(
                (entry) => entry.workId !== workId,
              ),
            }
          : current,
      );
      // 删除兜底：远端走软删除（移入回收站），不级联销毁 —— 误删可在
      // 书架顶栏「回收站」页面里原样恢复（卷章正文 / 要素 / 行囊从未被删）
      void trashWorkRemote(workId);

      if (remaining.length > 0) {
        if (activeWorkId === workId) {
          const nextWorkId = remaining[0].id;
          setActiveWorkId(nextWorkId);
          setActiveChapterId(
            bundle.chapters.find((chapter) => chapter.workId === nextWorkId)
              ?.id ?? null,
          );
        }
        return;
      }

      // 最后一部也被删除：清掉活动态后重新装载。
      // ⚠️ 这里必须先把 activeWorkId / activeChapterId 清空 —— load 只在
      // current 为空时才接受远端首选项，残留旧 id 会让编辑器停在已不存在的作品上。
      // 重载后 works 为空是**正常终态**：编辑器显示空态引导「新建作品」。
      setActiveWorkId("");
      setActiveChapterId(null);
      void load();
    },
    [bundle, activeWorkId, load],
  );

  /**
   * 一键重置为模板书籍（调试）：主进程清库重播种后全量重载。
   * 必须先清空活动作品 / 章节 id 再 load——load 只在 current 为空时才
   * 接受远端首选项，残留旧 id 会让编辑器停在已不存在的作品上。
   * 返回重置摘要（卷 / 章 / 字数 / 要素数），主进程失败时返回 null。
   */
  const resetTemplate = useCallback(async (): Promise<{
    volumes: number;
    chapters: number;
    words: number;
    entities: number;
  } | null> => {
    let summary: Awaited<ReturnType<typeof resetTemplateBook>>;
    try {
      summary = await resetTemplateBook();
    } catch {
      return null;
    }
    setActiveWorkId("");
    setActiveChapterId(null);
    setLastPosition(null);
    await load();
    return summary;
  }, [load]);


  return {
    createWork,
    renameWork,
    setWorkGenre,
    deleteWork,
    resetTemplate,
  };
}
