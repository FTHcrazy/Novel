import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { fetchSettingMirror } from "../services/novel-service";
import type { NovelBundle, NovelEntity, NovelLink, SettingCategory } from "../types";
import {
  PACK_NAME_EVENT,
  PACK_REALM_EVENT,
  readEventDetail,
  type PackNameEventDetail,
  type PackRealmEventDetail,
} from "@/shared/components/CharacterPack/pack-config";
import {
  NOVEL_NOTE_EVENT,
  type NovelNoteChangedDetail,
} from "@/shared/novel/note-events";
import {
  NOVEL_WORK_META_EVENT,
  type NovelWorkMetaDetail,
} from "@/shared/novel/work-events";
import { subscribeDualChannel } from "@/shared/novel/dual-channel";

interface NovelBundleSyncOptions {
  setBundle: Dispatch<SetStateAction<NovelBundle | null>>;
  /** 当前作品 id：跨窗口增量要据此判「是不是本书的事」 */
  activeWorkId: string;
  /** 本书设定（按书过滤后）：判「有没有引用项」，决定要不要跟随全局库 */
  settings: SettingCategory[];
  /**
   * 装载在途标记。
   *
   * 装载进行中 bundle 马上要被整体替换，此刻打内存补丁纯属浪费 ——
   * 装载响应本身就来自数据库，已落库的变更天然随它回来。
   */
  loadInFlightRef: MutableRefObject<boolean>;
}

/**
 * 跨窗口 / 跨进程增量同步 → `bundle` 内存补丁（从 `useNovelData` 拆出，P2-11 第四刀）
 *
 * **统一口径：只打行级补丁，不整体重载。** 重载会把 `chapters` / `entities` /
 * `settings` 全部换成新对象，而编辑器正在编辑的正文基线就取自这些对象
 * （`EditorPane` 用 `draft ?? chapter?.content`，引用一变就重新灌入，未落库的
 * 文字被顶掉）。所以这里每条通道都按 id 合并，改完只换受影响的那张表。
 *
 * 通道清单与来源：
 * - `PACK_REALM_EVENT` / `PACK_NAME_EVENT`：行囊窗口改主角境界 / 主角名；
 * - `NOVEL_NOTE_EVENT`：书架改灵感；
 * - `NOVEL_WORK_META_EVENT`：书架右键改书名 / 题材 / 封面 / 删除作品；
 * - `novel-links-changed`：关系图窗口写回关系增量（含反向同步的 removed / relations / notes）；
 * - `novel-entities-changed`：要素进回收站 / 恢复 / 大纲把手建角色写进作品；
 * - `global-setting-changed`：全局设定库写入 → 本书引用镜像就地刷新。
 *
 * 不负责：装载（`load` 在数据层）、视图状态、任何写库动作。
 */
export function useNovelBundleSync({
  setBundle,
  activeWorkId,
  settings,
  loadInFlightRef,
}: NovelBundleSyncOptions): void {
  /**
   * 当前作品 id 的最新值（供 `novel-links-changed` 的 `[]` 依赖监听读取）。
   *
   * 为什么必须有它：图窗口可以停在 A 书，而主窗口已经切到 B 书。此时 A 的
   * delta 若照单全收，就会把 A 的关系并进 B 的 `bundle.links`（内存串书；
   * `entityLinkCount` 靠要素 id 过滤才没露出来）。
   */
  const activeWorkIdRef = useRef(activeWorkId);
  useEffect(() => {
    activeWorkIdRef.current = activeWorkId;
  });

  /**
   * 行囊改了主角境界 → 这里跟着改同一行。
   *
   * 不做整体重载：重载会打断正在编辑的正文与面板状态，而这条改动只涉及
   * `novel_links` 的一行（同一 from + to_type='level' + relation 只留一条）。
   * 只打内存补丁，右侧角色卡上的境界名就会立刻变。
   */
  const applyRealmLinkChange = useCallback(
    (link: PackRealmEventDetail["link"]) => {
      if (!link) return;
      setBundle((current) => {
        if (!current) return current;
        // 另一个窗口可能开着别的书：目标要素不在本书就整条忽略，
        // 否则会把别人书里的关联行灌进来（多窗口下是真实场景）
        if (!current.entities.some((entity) => entity.id === link.fromId)) {
          return current;
        }
        const others = current.links.filter(
          (candidate) =>
            !(
              candidate.fromType === link.fromType &&
              candidate.fromId === link.fromId &&
              candidate.toType === "level" &&
              candidate.relation === link.relation
            ),
        );
        return {
          ...current,
          links: [{ ...link, toType: "level" } as NovelLink, ...others],
        };
      });
    },
    [setBundle],
  );

  useEffect(() => {
    const handler = (...args: unknown[]) => {
      const detail = readEventDetail<PackRealmEventDetail>(args);
      if (!detail || typeof detail !== "object") return;
      // 跨窗口 / 跨作品防串书：bundle 的 entities 包含**全部作品**的要素，
      // 只校验 fromId 存在是不够的 —— 别作品的境界变更会被打进当前内存 links
      if (detail.workId && detail.workId !== activeWorkId) return;
      applyRealmLinkChange(detail.link);
    };
    return subscribeDualChannel(PACK_REALM_EVENT, handler);
  }, [applyRealmLinkChange, activeWorkId]);

  /**
   * 行囊（或另一个窗口）改了主角名：把本地 bundle 里那个要素的名字同步过来。
   *
   * 为什么需要：名字的单一事实源是实体，但本地的 `bundle.entities` 是**一份内存
   * 快照** —— 行囊窗口改的是库里的行，这个窗口的内存副本不会自己变。
   * 不跟进的话，右侧要素栏会一直显示旧名（行囊头部已是新名，同屏两个名字）。
   *
   * 定位靠事件里的 `entityId`，不靠名字猜：同名要素是真实存在的，
   * 「按旧名找」会改错人。
   *
   * `origin === "panel"` 的是本窗口自己发的（`updateEntity` 里），
   * 内存已经改过，跳过避免重复 setState。
   */
  useEffect(() => {
    const handler = (...args: unknown[]) => {
      const detail = readEventDetail<PackNameEventDetail & { origin?: string }>(
        args,
      );
      if (!detail || typeof detail !== "object") return;
      if (detail.workId && detail.workId !== activeWorkId) return;
      if (detail.origin === "panel") return;
      const displayName = detail.displayName ?? "";
      const entityId = detail.entityId ?? "";
      if (!displayName || !entityId) return;
      setBundle((current) => {
        if (!current) return current;
        const index = current.entities.findIndex(
          (entity) => entity.id === entityId,
        );
        if (index < 0) return current;
        const target = current.entities[index];
        if (target.name === displayName) return current;
        const entities = [...current.entities];
        entities[index] = { ...target, name: displayName };
        return { ...current, entities };
      });
    };
    return subscribeDualChannel(PACK_NAME_EVENT, handler);
  }, [activeWorkId, setBundle]);

  /**
   * 书架（或别的窗口）改了灵感 → 就地 patch `bundle.notes`（P2-4）。
   *
   * 书架与编辑器同窗常驻、各自持一份内存快照，不跟进的话灵感面板会一直
   * 显示旧内容。补丁按 id 定位：已有该行 → 整行替换（书架发的是改完的完整
   * 行，含 content / pinned / workId / foreshadowId）；没有 → 插到最前
   * （与 addNote 的落点一致）。不重载 —— 整体重载会打断正在编辑的正文。
   *
   * 装载在途时不打：bundle 即将被整体替换，装载响应来自数据库，
   * 书架已落库的变更天然随它回来。
   */
  useEffect(() => {
    const handler = (...args: unknown[]) => {
      if (loadInFlightRef.current) return;
      const detail = readEventDetail<NovelNoteChangedDetail>(args);
      if (!detail || typeof detail !== "object") return;
      setBundle((current) => {
        if (!current) return current;
        if (detail.action === "remove") {
          const noteId = detail.noteId ?? "";
          if (!noteId || !current.notes.some((note) => note.id === noteId)) {
            return current;
          }
          return {
            ...current,
            notes: current.notes.filter((note) => note.id !== noteId),
          };
        }
        const note = detail.note;
        if (!note || !note.id) return current;
        if (current.notes.some((existing) => existing.id === note.id)) {
          // 整行替换前先比一次内容，相同就返回原引用，避免无谓的下游重算
          const unchanged = current.notes.find(
            (existing) => existing.id === note.id,
          );
          if (
            unchanged &&
            unchanged.content === note.content &&
            unchanged.pinned === note.pinned &&
            unchanged.workId === note.workId &&
            unchanged.foreshadowId === note.foreshadowId
          ) {
            return current;
          }
          return {
            ...current,
            notes: current.notes.map((existing) =>
              existing.id === note.id ? note : existing,
            ),
          };
        }
        return { ...current, notes: [note, ...current.notes] };
      });
    };
    return subscribeDualChannel(NOVEL_NOTE_EVENT, handler);
  }, [loadInFlightRef, setBundle]);

  /**
   * 书架右键改书名 / 题材 / 封面 / 删除作品后，就地补这一行（2.56.0）。
   *
   * 不做整包重载：编辑器可能正有未落库的正文与草稿，重载会打断码字；
   * 而作品元数据只影响顶栏与 AI 题材锚点，行级补丁足够。
   */
  useEffect(() => {
    const handler = (...args: unknown[]) => {
      if (loadInFlightRef.current) return;
      const detail = readEventDetail<NovelWorkMetaDetail>(args);
      if (!detail || typeof detail !== "object" || !detail.workId) return;
      setBundle((current) => {
        if (!current) return current;
        if (detail.action === "remove") {
          if (!current.works.some((work) => work.id === detail.workId)) return current;
          return {
            ...current,
            works: current.works.filter((work) => work.id !== detail.workId),
          };
        }
        if (!detail.patch) return current;
        const target = current.works.find((work) => work.id === detail.workId);
        if (!target) return current;
        // 字段没真变就别换引用：作品列表 / 顶栏会跟着整包重算
        const unchanged = Object.entries(detail.patch).every(
          ([key, value]) =>
            (target as unknown as Record<string, unknown>)[key] === value,
        );
        if (unchanged) return current;
        const next = { ...target, ...detail.patch };
        return {
          ...current,
          works: current.works.map((work) =>
            work.id === detail.workId ? next : work,
          ),
        };
      });
    };
    return subscribeDualChannel(NOVEL_WORK_META_EVENT, handler);
  }, [loadInFlightRef, setBundle]);

  // ── 全局库变更 → 就地刷新本书的引用镜像（1.45.1，H7 / REQ-041 ③） ──────
  //
  // 主进程在每次全局写成功后已同步 `novel_setting_*` 的镜像行（syncReferences），
  // **数据是对的**；但本窗口的 `bundle` 是一份内存快照，不跟进就仍显示旧值 ——
  // 用户必须切作品或重开窗口才看得到，1.45.0 CHANGELOG 写的「即时跟随」因此不成立。
  //
  // 判据：本书**有引用项**（`sourceGlobalId` 非空）才需要跟随。书内自建分类不受
  // 全局写影响，没有引用项时整条链路纯属空转（还要白跑一次 IPC）。
  // 不判广播负载里的 `kinds`：该事件只在「全局库写入」与「本书建立 / 上架引用」
  // 之后发出，而 `kinds` 只区分改的是分类还是等级，不改变「要不要刷新」的结论。
  //
  // 订阅只挂一次：preload 的 `on/off` 按 handler 引用配对，把 settings 放进
  // effect 依赖会让 handler 每次渲染换引用 → 旧监听摘不掉，所以判据走 ref。
  const settingsRef = useRef<SettingCategory[]>([]);
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  const refreshSettingMirror = useCallback(async (): Promise<void> => {
    let mirror: SettingCategory[];
    try {
      mirror = await fetchSettingMirror();
    } catch {
      // 刷新失败保留旧值：下一次广播 / 下次装载会再试。这里不弹错 ——
      // 用户什么都没操作，弹「设定刷新失败」只会被当成新 bug 报上来。
      return;
    }
    setBundle((current) => {
      if (!current) return current;
      const byId = new Map(mirror.map((category) => [category.id, category]));
      return {
        ...current,
        // ⚠️ 只换 `settings` 一张表，且只换「引用态」行：
        // - 只换 settings（chapters / links / 草稿一律不动）保住的是「本章 chapter
        //   **对象引用不变**」这条不变量：`NovelPage` 把它作为 activeChapter 传给
        //   **没有 key** 的 EditorPane，而 EditorPane 取的是 `draft ?? chapter?.content`
        //   —— 引用一变就可能重挂载 / 重新灌入，正在编辑的正文基线随之被顶掉。
        //   整体 `load()` 会把 chapters 的每个对象都换掉，正是这样踩的雷。
        // - 只换引用行：引用项在书侧是**只读**的（10 个写通道都被主进程拒），
        //   不存在会被这次替换覆盖掉的本地乐观编辑；书内自建分类的编辑照旧。
        // 判据看「当前行是不是引用」而不是「新行是不是引用」：全局项被删时镜像
        // 会被就地固化成本书副本（`sourceGlobalId` → null），那一行同样要跟。
        settings: current.settings.map((category) => {
          const incoming = byId.get(category.id);
          if (!incoming) return category;
          if (!category.sourceGlobalId && !incoming.sourceGlobalId) return category;
          return incoming;
        }),
      };
    });
  }, [setBundle]);

  /**
   * 关系图窗口写回（R27 / S3 / W-15）：`novel-links-changed` 带**增量**，
   * 按 id 并进本地 links，**不重载 bundle**。
   *
   * 为什么不 `load()`：装载会把 chapters / entities / settings 全部换成新对象，
   * 编辑器正在编辑的正文基线随之被顶掉（见上面 global-setting 那条的长注释）；
   * 而这次变化只涉及 links 一张表，恰好是「按 id 合并」最安全的场景。
   * 三处派生（EntityCard 关联数 / EntityDetail 关系列表 / 面板 meta）都从
   * `links` 派生，合并即自动更新。
   */
  useEffect(() => {
    const api = window.electronAPI?.windowAPI;
    if (!api) return undefined;
    const handler = (...args: unknown[]): void => {
      const payload = args[0] as
        | {
            workId?: unknown;
            created?: unknown;
            notes?: unknown;
            removed?: unknown;
            relations?: unknown;
          }
        | undefined;
      if (!payload || typeof payload !== "object") return;
      // 缺省 workId（境界绑定反查不到作品）＝按 id 合并；有值就必须是本作品 ——
      // 图窗口停在 A 书、主窗口已切到 B 书时，A 的增量不能并进 B
      const deltaWorkId = typeof payload.workId === "string" ? payload.workId : "";
      if (deltaWorkId && activeWorkIdRef.current && deltaWorkId !== activeWorkIdRef.current) {
        return;
      }
      const created = Array.isArray(payload.created)
        ? (payload.created as NovelLink[])
        : [];
      const notes = Array.isArray(payload.notes)
        ? (payload.notes as Array<{ id: string; note: string | null }>)
        : [];
      // S4 反向同步：图窗口不删关系，但契约要对称 —— 将来图侧支持「解除」时
      // 主窗口不该因为少认一个字段而卡在旧数据上
      const removed = Array.isArray(payload.removed) ? (payload.removed as string[]) : [];
      const relations = Array.isArray(payload.relations)
        ? (payload.relations as Array<{ id: string; relation: string }>)
        : [];
      if (
        created.length === 0 &&
        notes.length === 0 &&
        removed.length === 0 &&
        relations.length === 0
      ) {
        return;
      }

      setBundle((current) => {
        if (!current) return current;
        let links = current.links;
        let changed = false;

        if (removed.length > 0) {
          const gone = new Set(removed);
          const kept = links.filter((link) => !gone.has(link.id));
          if (kept.length !== links.length) {
            links = kept;
            changed = true;
          }
        }
        if (created.length > 0) {
          const known = new Set(links.map((link) => link.id));
          const fresh = created.filter((link) => link.id && !known.has(link.id));
          if (fresh.length > 0) {
            links = [...fresh, ...links];
            changed = true;
          }
        }
        if (relations.length > 0) {
          const byId = new Map(relations.map((item) => [item.id, item.relation]));
          let touched = false;
          links = links.map((link) => {
            const next = byId.get(link.id);
            if (next === undefined || next === link.relation) return link;
            touched = true;
            return { ...link, relation: next };
          });
          if (touched) changed = true;
        }
        if (notes.length > 0) {
          const byId = new Map(notes.map((item) => [item.id, item.note]));
          let touched = false;
          links = links.map((link) => {
            if (!byId.has(link.id)) return link;
            const note = byId.get(link.id) ?? undefined;
            if ((link.note ?? undefined) === note) return link;
            touched = true;
            return { ...link, note };
          });
          if (touched) changed = true;
        }
        return changed ? { ...current, links } : current;
      });
    };
    api.on("novel-links-changed", handler);
    return () => api.off("novel-links-changed", handler);
  }, [setBundle]);

  /**
   * 要素变更的反向同步（删除进回收站 / 从回收站恢复 / 大纲把手建角色写进作品）。
   *
   * 与 links 同一套口径：按 id 合并、不重载 bundle。`restored` 必须带**完整
   * 本体**：新建时内存里没有这张卡，改名时内存里还是旧值，只给 id 都无从修。
   *
   * 两条与 links 不同的取舍：
   * - `restored` 是 **upsert**（已有则覆盖）。上一版只补内存里没有的 id，导致
   *   大纲改名推过来后作品页一直显示旧名字（实机报障）。
   * - 要素增量**不按当前作品过滤**：DTO 自带 workId、id 全局唯一，按 id 合并
   *   不会串书；而绑定作品时作者往往还停在大纲页，当前书不是那一本，滤掉就
   *   变成「库里有、切回作品看不到」。links 没有 workId 归属，仍按书过滤。
   */
  useEffect(() => {
    const api = window.electronAPI?.windowAPI;
    if (!api) return undefined;
    const handler = (...args: unknown[]): void => {
      const payload = args[0] as
        | { workId?: unknown; deleted?: unknown; restored?: unknown; links?: unknown }
        | undefined;
      if (!payload || typeof payload !== "object") return;
      const deltaWorkId = typeof payload.workId === "string" ? payload.workId : "";
      const deleted = Array.isArray(payload.deleted) ? (payload.deleted as string[]) : [];
      const restored = Array.isArray(payload.restored) ? (payload.restored as NovelEntity[]) : [];
      const backLinks = Array.isArray(payload.links) ? (payload.links as NovelLink[]) : [];
      if (deleted.length === 0 && restored.length === 0) return;
      const sameWork =
        !deltaWorkId || !activeWorkIdRef.current || deltaWorkId === activeWorkIdRef.current;
      const linksDelta = sameWork ? backLinks : [];
      const gone = new Set(deleted);
      setBundle((current) => {
        if (!current) return current;
        let entities = current.entities;
        let links = current.links;
        if (gone.size > 0) {
          entities = entities.filter((entity) => !gone.has(entity.id));
          links = links.filter(
            (link) =>
              !(link.fromType === "entity" && gone.has(link.fromId)) &&
              !(link.toType === "entity" && gone.has(link.toId)),
          );
        }
        if (restored.length > 0) {
          const incoming = new Map(restored.filter((item) => item?.id).map((item) => [item.id, item]));
          let overwritten = false;
          const merged = entities.map((entity) => {
            const next = incoming.get(entity.id);
            if (!next) return entity;
            overwritten = true;
            return next;
          });
          const known = new Set(entities.map((entity) => entity.id));
          const fresh = [...incoming.values()].filter((entity) => !known.has(entity.id));
          if (overwritten || fresh.length > 0) entities = [...merged, ...fresh];
        }
        if (linksDelta.length > 0) {
          const knownLinks = new Set(links.map((link) => link.id));
          const freshLinks = linksDelta.filter((link) => link.id && !knownLinks.has(link.id));
          if (freshLinks.length > 0) links = [...freshLinks, ...links];
        }
        if (entities === current.entities && links === current.links) return current;
        return { ...current, entities, links };
      });
    };
    api.on("novel-entities-changed", handler);
    return () => api.off("novel-entities-changed", handler);
  }, [setBundle]);

  useEffect(() => {
    const handler = (): void => {
      // 装载在途时不刷：装载响应本身就来自数据库，天然带最新镜像，
      // 此刻再读一次纯属浪费（同 novel-note-changed 那条补丁的取舍）
      if (loadInFlightRef.current) return;
      if (!settingsRef.current.some((category) => category.sourceGlobalId)) return;
      void refreshSettingMirror();
    };
    const api = window.electronAPI?.windowAPI;
    if (!api) return undefined;
    // ⚠️ `off` 必须传**同一个 handler 引用**：preload 的 on/off 按引用配对，
    // 传一个新箭头函数等于没摘掉监听（每次重订阅都会多积一条）
    api.on("global-setting-changed", handler);
    return () => api.off("global-setting-changed", handler);
  }, [loadInFlightRef, refreshSettingMirror]);
}
