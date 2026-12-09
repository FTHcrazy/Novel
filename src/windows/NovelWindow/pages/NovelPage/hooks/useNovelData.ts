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
} from "../types";
// 拆章 / 合并 / 复制要落 word_count，口径必须与编辑器显示一致（同一个函数）
import { countWords } from "@/shared/novel/word-count";
// 设定域（分类 / 等级项 CRUD）从本文件拆出（P2-11），这里只做组合
import { useNovelSettingActions } from "./useNovelSettingActions";
// 跨窗口增量同步（P2-11 第四刀）：七条订阅通道整块搬走，这里只接线
import { useNovelBundleSync } from "./useNovelBundleSync";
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

  // 跨窗口 / 跨进程增量同步（P2-11 第四刀）：七条订阅通道（行囊境界 / 主角名、
  // 书架灵感 / 作品元数据、关系图 links、要素 entities、全局设定镜像）连同
  // 「只打行级补丁不重载」的统一口径整块搬进 useNovelBundleSync —— 它们只做
  // bundle 补丁，与装载 / 写库无关，留在这里会把数据层顶回体量天花板。
  useNovelBundleSync({ setBundle, activeWorkId, settings, loadInFlightRef });

  /** 光标 / 滚动恢复完成后由编辑器回调清空，避免切章时误用旧位置 */
  const consumeLastPosition = useCallback(
    (): void => setLastPosition(null),
    [],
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
