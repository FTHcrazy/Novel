import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { tracePerf } from "../../../perf-trace";
import {
  useNovelContentStore,
} from "../store/useNovelContentStore";
// 拆章要拿「编辑器里的草稿」而不只是库里的正文 —— 那是当前章真正的最新文字
import { useNovelEditorStore } from "../store/useNovelEditorStore";
import {
  fetchChapterContent,
  fetchChaptersContent,
  fetchConfigMany,
  fetchNovelBundleMeta,
  fetchSettingMirror,
  openEditorSession,
} from "../services/novel-service";
import {
  buildChapterGroups,
  buildChapterNumbersFromGroups,
  parseJsonOrNull,
  sanitizeNameFavorites,
  sanitizeRestorePosition,
  sortNotes,
  type ChapterGroup,
  type RestorePosition,
} from "../novel-utils";
import {
  STORAGE_KEYS,
} from "../novel-config";
import type {
  NameFavorite,
  NovelBundle,
  NovelChapter,
  NovelEntity,
  NovelLink,
  SettingCategory,
} from "../types";
// 拆章 / 合并 / 复制要落 word_count，口径必须与编辑器显示一致（同一个函数）
import { countWords } from "@/shared/novel/word-count";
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
// 设定域（分类 / 等级项 CRUD）从本文件拆出（P2-11），这里只做组合
import { useNovelSettingActions } from "./useNovelSettingActions";
import { useNovelWorkActions } from "./useNovelWorkActions";
import { useNovelChapterActions } from "./useNovelChapterActions";
import { useNovelVolumeActions } from "./useNovelVolumeActions";
import { useNovelEntityActions } from "./useNovelEntityActions";
import { useNovelOutlineActions } from "./useNovelOutlineActions";
import { useNovelSnapshotActions } from "./useNovelSnapshotActions";
import { useNovelSearchActions } from "./useNovelSearchActions";

/**
 * 小说编辑器数据层 Hook
 *
 * 负责：作品 / 卷 / 章节 / 要素 / 关联 / 灵感 / 大纲 / 快照的加载与 CRUD，
 * 以及由原始表派生的领域数据（卷章分组、要素关联视图）。
 * 全部写操作先做乐观本地更新，再异步落库（novel_* 表，userDb）；
 * 不负责：输入草稿、弹窗开关、筛选折叠等视图状态（分别在另外两个 Hook）。
 */
export function useNovelData() {
  const [bundle, setBundle] = useState<NovelBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeWorkId, setActiveWorkId] = useState("");
  const [activeChapterId, setActiveChapterId] = useState<string | null>(null);
  /** 上次续写位置（R6）：仅启动恢复用，消费一次后清空 */
  const [lastPosition, setLastPosition] = useState<RestorePosition | null>(
    null,
  );
  /** 起名工具收藏夹（R18 ④）：跨作品单键存储，UI 按 workId 过滤 */
  const [nameFavorites, setNameFavorites] = useState<NameFavorite[]>([]);
  /**
   * 已落库的收藏夹快照。
   *
   * 收藏夹的落库由 effect 以 `nameFavorites` 为唯一触发（见下方「收藏夹落库」），
   * 这个 ref 用来区分「刚从库里读出来的」和「用户真的改过的」——
   * 装载那一次与库内必然一致，不该再回写一遍。
   */
  const favoritesSavedRef = useRef<NameFavorite[] | null>(null);
  /** 装载失败提示：异常时编辑器不能停在永久空态，要给用户可重试的错误态 */
  const [loadError, setLoadError] = useState("");
  /**
   * 装载序号：挂载 / 删最后一部作品 / resetTemplate / reload 四个入口都可能并发，
   * 旧响应后到会把新 bundle 覆盖回去 —— 只认最后一次发起的请求。
   */
  const loadSeqRef = useRef(0);
  /**
   * 装载在途标记（灵感补丁的闸门，与 loadSeqRef 同一范式）：装载进行中
   * bundle 马上要被整体替换，此刻打补丁纯属浪费 —— 装载响应本身就来自
   * 数据库，书架已落库的变更天然随它回来。
   */
  const loadInFlightRef = useRef(false);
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

  const load = useCallback(async (): Promise<void> => {
    const seq = (loadSeqRef.current += 1);
    loadInFlightRef.current = true;
    setLoading(true);
    const loadStart = Date.now();
    try {
      // 三个请求互不依赖，串行会把首屏拖成三倍往返（且 bundle 要等位置记忆
      // 那一次 IPC 才落地，注释里写的「并行加载」才名副其实）
      // 正文懒加载（2.73.0）：editor-load 只取元数据（includeContent=false），
      // 正文经 useNovelContentStore 按需回填 —— 首屏不再把全书正文拉过 IPC
      // config 批读（2.73.0）：position + namingFavorites 两个键合并为一次 IPC
      const [next, configValues] = await Promise.all([
        fetchNovelBundleMeta(),
        fetchConfigMany([STORAGE_KEYS.position, STORAGE_KEYS.namingFavorites]),
      ]);
      const positionJson = configValues[STORAGE_KEYS.position] ?? null;
      const favoritesJson = configValues[STORAGE_KEYS.namingFavorites] ?? null;
      if (seq !== loadSeqRef.current) return;
      const saved = sanitizeRestorePosition(
        parseJsonOrNull(positionJson),
        next.works,
        next.chapters,
      );
      // 全量重载 = 章节集合可能变化（删书 / 重置模板），正文缓存一并清空，
      // 由下方的当前章预取 effect 重新按需回填
      useNovelContentStore.getState().reset();
      setBundle(next);
      setActiveWorkId(
        (current) => current || saved?.workId || next.works[0]?.id || "",
      );
      if (saved) {
        setActiveChapterId((current) => current ?? saved.chapterId);
        setLastPosition(saved);
      } else {
        setActiveChapterId(
          (current) => current ?? next.chapters[0]?.id ?? null,
        );
      }
      // 收藏夹在库里是 JSON 字符串（config 整读整写），必须先 parse 再交给
      // sanitize —— 少了 parseJsonOrNull 时 Array.isArray(字符串) 恒为 false，
      // 表现为「每次启动收藏夹都是空的」，且首次收藏会用空数组覆盖历史数据
      const loadedFavorites = sanitizeNameFavorites(
        parseJsonOrNull(favoritesJson),
      );
      setNameFavorites(loadedFavorites);
      // 与库内一致：下方落库 effect 因此不会把刚读出来的原样再写一遍
      favoritesSavedRef.current = loadedFavorites;
      setLoadError("");
      // 崩溃恢复标记与 editor_open 埋点都在这里开启：本 Hook 只有编辑器在用，
      // 书架 / 行囊走的是各自的装载通道，不该被算成「编辑器会话进行中」
      void openEditorSession();
      tracePerf("editor", "data-load", {
        durationMs: Date.now() - loadStart,
        status: "ok",
        extra: { works: next.works.length, chapters: next.chapters.length },
      });
    } catch {
      // 没有 catch 的话 rejection 会一路冒到 `void load()` 成为未捕获错误，
      // bundle 保持 null → 编辑器永远空态、也没有任何重试入口
      if (seq !== loadSeqRef.current) return;
      tracePerf("editor", "data-load", {
        durationMs: Date.now() - loadStart,
        status: "error",
      });
      setLoadError("小说数据装载失败，请重试");
    } finally {
      if (seq === loadSeqRef.current) {
        loadInFlightRef.current = false;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // 正文懒加载 runner 注册：store 不认识 service，拉取能力由数据层注入。
  // 卸载时反注册，避免 store 残留指向已卸载窗口的 fetcher。
  useEffect(() => {
    useNovelContentStore.getState().registerFetcher({
      fetchOne: fetchChapterContent,
      fetchMany: fetchChaptersContent,
    });
    return () => useNovelContentStore.getState().registerFetcher(null);
  }, []);

  // 订阅正文缓存：正文回填后这里触发重渲染，让派生 chapters 带上最新 content。
  // 只订阅 contents 引用（回填时整块换引用），loaded 集合变化必然伴随 contents 变化。
  const contentMap = useNovelContentStore((state) => state.contents);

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
    [],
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
  }, [activeWorkId]);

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
  }, []);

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
  }, []);

  /** 光标 / 滚动恢复完成后由编辑器回调清空，避免切章时误用旧位置 */
  const consumeLastPosition = useCallback(
    (): void => setLastPosition(null),
    [],
  );

  // ── 派生切片 ──────────────────────────────────────────────────────
  // 依赖一律写成「这一张表的引用」而不是整个 bundle。
  // 此前写成 [bundle, activeWorkId]，而 bundle 是「任一表写入即换引用」的整块
  // state —— 于是存一条灵感、加一条关联，也会把卷章分组、全书序号、词库、
  // 大纲全部重算一遍。细化后只有真正被改的那张表的下游会重算。
  const allEntities = useMemo(() => bundle?.entities ?? [], [bundle?.entities]);
  const entities = useMemo(
    () => allEntities.filter((entity) => entity.workId === activeWorkId),
    [allEntities, activeWorkId],
  );
  const links = useMemo(() => bundle?.links ?? [], [bundle?.links]);
  /**
   * 本书「要素 ↔ 要素」的关联条数（不含境界绑定 `to_type='level'`）。
   * 面板头的「N 个要素 · M 条关联」用它：关系图窗口写回后，M 随 links 自动 +1
   * （W-15 的第三处）。跨书边不计数 —— 与关系图的「数据不出本书」同口径。
   */
  const entityLinkCount = useMemo(() => {
    if (entities.length === 0) return 0;
    const ids = new Set(entities.map((entity) => entity.id));
    return links.filter(
      (link) => link.toType !== "level" && ids.has(link.fromId) && ids.has(link.toId),
    ).length;
  }, [entities, links]);
  /** 小说设定（按作品隔离）；境界体系是其中 kind='realm' 的那一个 */
  const settings = useMemo(
    () =>
      (bundle?.settings ?? []).filter((item) => item.workId === activeWorkId),
    [bundle?.settings, activeWorkId],
  );

  // 设定域（分类 / 等级项 CRUD）搬到独立 hook（P2-11）：它是数据层里最大的一块
  // 自洽逻辑，只需要「读 bundle / 写 bundle」，不该继续拉长这个文件。
  const {
    createSettingCategory,
    createSettingCategoryWithLevels,
    patchSettingCategory,
    deleteSettingCategory,
    reorderSettingCategories,
    addSettingLevel,
    batchAddSettingLevels,
    patchSettingLevel,
    deleteSettingLevel,
    reorderSettingLevels,
    splitSettingLevel,
    mergeSettingLevel,
  } = useNovelSettingActions({ bundle, setBundle, activeWorkId, settings });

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
  }, []);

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
  }, []);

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
  }, []);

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
  }, [refreshSettingMirror]);
  /** 等级项索引：关联视图与当前境界绑定把 novel_setting_levels.id 翻译成可读名。
   *  派生段的名字补上父阶前缀（「第4段」→「练气 · 第4段」）：单看一行也要
   *  能看出是哪一阶的进度；默认命名自带父前缀时原样保留（1.38.1） */
  const levelRungIndex = useMemo(() => {
    const index = new Map<string, { name: string; systemName: string }>();
    for (const category of bundle?.settings ?? []) {
      const byId = new Map(category.levels.map((level) => [level.id, level]));
      for (const level of category.levels) {
        let name = level.name;
        if (level.parentId) {
          const parent = byId.get(level.parentId);
          if (parent && !name.startsWith(parent.name)) {
            name = `${parent.name} · ${name}`;
          }
        }
        index.set(level.id, { name, systemName: category.name });
      }
    }
    return index;
  }, [bundle?.settings]);
  const volumes = useMemo(
    () =>
      (bundle?.volumes ?? []).filter(
        (volume) => volume.workId === activeWorkId,
      ),
    [bundle?.volumes, activeWorkId],
  );
  const chapters = useMemo(() => {
    const scoped = (bundle?.chapters ?? []).filter(
      (chapter) => chapter.workId === activeWorkId,
    );
    // 正文懒加载：bundle 里的 content 是空串（元数据），已加载的正文从缓存合并。
    // 未加载章保持空串，消费方在需要全量正文前先 ensureAll（见 store 注释）。
    if (Object.keys(contentMap).length === 0) return scoped;
    return scoped.map((chapter) =>
      contentMap[chapter.id] !== undefined
        ? { ...chapter, content: contentMap[chapter.id] }
        : chapter,
    );
  }, [bundle?.chapters, activeWorkId, contentMap]);
  /**
   * 当前作品的灵感（1.41.0 起并入「未分组」）：workId 为空串的灵感是
   * 跨作品收集池（书架灵感库的「未归属」），此前被 workId 过滤排掉 ——
   * 书架里记了一条未归属灵感，回到编辑器灵感面板却一片空白（用户报障）。
   * 未归属灵感对当前作品同样可见可编辑；搜索时它不带来源标签。
   */
  const notes = useMemo(
    () =>
      sortNotes(
        (bundle?.notes ?? []).filter(
          (note) => note.workId === activeWorkId || !note.workId,
        ),
      ),
    [bundle?.notes, activeWorkId],
  );
  /** 全部作品的灵感（bundle 原始全量）：灵感面板全局搜索的数据源 */
  const allNotes = useMemo(
    () => sortNotes(bundle?.notes ?? []),
    [bundle?.notes],
  );
  const outlineEntries = useMemo(
    () =>
      (bundle?.outlineEntries ?? []).filter(
        (entry) => entry.workId === activeWorkId,
      ),
    [bundle?.outlineEntries, activeWorkId],
  );
  const works = useMemo(() => bundle?.works ?? [], [bundle?.works]);
  const recovery = useMemo(() => bundle?.recovery ?? null, [bundle?.recovery]);

  const groups: ChapterGroup[] = useMemo(
    () => buildChapterGroups(volumes, chapters),
    [volumes, chapters],
  );

  /**
   * 全书章节序号（拖拽重排后自动跟随的派生属性）。
   *
   * 复用上面那份 groups，而不是让 buildChapterNumbers 内部再建一遍分组：
   * 3000 章 / 60 卷时建分组是 O(章 + 卷) 的实打实开销，而这两个派生值
   * 每次保存正文（chapters 换新数组）都会一起重算。
   */
  const chapterNumbers = useMemo(
    () => buildChapterNumbersFromGroups(groups),
    [groups],
  );

  const activeChapter = useMemo(
    () => chapters.find((chapter) => chapter.id === activeChapterId) ?? null,
    [chapters, activeChapterId],
  );

  // 正文预取：当前章 + 前后各一章。编辑器「点哪章切哪章」的高频路径，
  // 预取相邻章让翻章几乎零等待；其余章节留到搜索 / 导出等触发时再回填。
  useEffect(() => {
    if (!activeChapterId || chapters.length === 0) return;
    const flat = groups.flatMap((group) => group.chapters);
    const index = flat.findIndex((chapter) => chapter.id === activeChapterId);
    if (index < 0) return;
    const prefetch = [
      flat[index]?.id,
      flat[index - 1]?.id,
      flat[index + 1]?.id,
    ].filter((id): id is string => Boolean(id));
    void useNovelContentStore.getState().ensureMany(prefetch);
  }, [activeChapterId, chapters.length, groups]);

  // 切换作品后旧的章节 id 不属于当前作品：重置到该作品的第一章，
  // 否则编辑器停在空态、且 handleNewChapter 拿不到 volumeId 兜底
  useEffect(() => {
    if (
      activeChapterId &&
      chapters.length > 0 &&
      !chapters.some((chapter) => chapter.id === activeChapterId)
    ) {
      setActiveChapterId(chapters[0].id);
    }
  }, [activeChapterId, chapters]);

  const selectChapter = useCallback((chapterId: string) => {
    setActiveChapterId(chapterId);
  }, []);

  /**
   * 确保给定章节的正文已加载（搜索 / 导出 / 全书扫描等低频功能触发前调用）。
   *
   * 未加载章节在 chapters 里 content 为空串，直接遍历会静默漏命中 / 缺正文；
   * 这里先把缺失正文一次性回填进缓存，再让调用方读 `chapter.content`。
   */
  const ensureAllContents = useCallback(
    async (chapterIds: string[]): Promise<void> => {
      await useNovelContentStore.getState().ensureAll(chapterIds);
    },
    [],
  );

  /**
   * 同步读取「带最新正文」的当前作品章节列表。
   *
   * 与 `chapters` 派生值的区别：后者是 useMemo，闭包捕获的是渲染时的快照；
   * 而「ensure 回填 → 重建」这种先 await 再读的场景，旧闭包里的 content 仍是
   * 空串。这里从 store 的**当前**缓存实时合并，专供 ensure 之后的消费方使用。
   */
  const readChaptersWithContent = useCallback((): NovelChapter[] => {
    const scoped = (bundle?.chapters ?? []).filter(
      (chapter) => chapter.workId === activeWorkId,
    );
    const store = useNovelContentStore.getState();
    return scoped.map((chapter) =>
      store.isLoaded(chapter.id)
        ? { ...chapter, content: store.contentOf(chapter.id) }
        : chapter,
    );
  }, [bundle?.chapters, activeWorkId]);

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

  // ── 领域写操作（第三刀拆分）：写逻辑在各域文件里维护，这里只接线。 ──
  // bundle 仍是唯一真相源：各域 hook 只拿 setter 与派生只读视图，
  // 谁都不本地持有第二份 bundle，乐观更新与落库路径收敛在各域文件内。
  const workActions = useNovelWorkActions({
    setBundle,
    bundle,
    activeWorkId,
    setActiveWorkId,
    setActiveChapterId,
    setLastPosition,
    load,
  });
  const chapterActions = useNovelChapterActions({
    setBundle,
    bundle,
    activeWorkId,
    activeChapterId,
    setActiveChapterId,
    volumes,
    chapters,
    groups,
  });
  const volumeActions = useNovelVolumeActions({
    setBundle,
    bundle,
    activeWorkId,
    activeChapterId,
    setActiveChapterId,
    volumes,
    groups,
  });
  const entityActions = useNovelEntityActions({
    setBundle,
    bundle,
    activeWorkId,
    entities,
    links,
    levelRungIndex,
    nameFavorites,
    setNameFavorites,
    favoritesSavedRef,
  });
  const outlineActions = useNovelOutlineActions({
    setBundle,
    activeWorkId,
  });
  const snapshotActions = useNovelSnapshotActions({
    activeChapterId,
    chapters,
    liveContentOf,
    countBySettings,
  });
  const searchActions = useNovelSearchActions({
    activeWorkId,
    chapters,
    liveContentOf,
  });

  return {
    works,
    volumes,
    chapters,
    entities,
    links,
    entityLinkCount,
    settings,
    /** 境界体系分类：全书唯一，角色卡「当前境界」只认它 */
    realmCategory: useMemo(
      () => settings.find((category) => category.kind === "realm") ?? null,
      [settings],
    ),
    notes,
    allNotes,
    outlineEntries,
    groups,
    chapterNumbers,
    activeChapter,
    activeChapterId,
    activeWorkId,
    recovery,
    loading,
    loadError,
    lastPosition,
    setActiveWorkId,
    selectChapter,
    consumeLastPosition,
    ...workActions,
    ...chapterActions,
    ...volumeActions,
    ...outlineActions,
    ...entityActions,
    ...snapshotActions,
    ...searchActions,
    createSettingCategory,
    createSettingCategoryWithLevels,
    patchSettingCategory,
    deleteSettingCategory,
    reorderSettingCategories,
    addSettingLevel,
    batchAddSettingLevels,
    patchSettingLevel,
    deleteSettingLevel,
    reorderSettingLevels,
    splitSettingLevel,
    mergeSettingLevel,
    liveContentOf,
    ensureAllContents,
    readChaptersWithContent,
    reload: load,
  };
}
