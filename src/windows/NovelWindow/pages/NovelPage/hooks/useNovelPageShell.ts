/**
 * 页面壳逻辑（P2-11 第三刀：从 `NovelPage.tsx` 拆出）
 *
 * 页面根 JSX 之外的「装配型逻辑」：书架 / 关系图 → 编辑器的跨窗口导航消费、
 * 阅读模式的滚动加载与开合锚点、出场章索引与资料详情派生、能力句柄回交
 * 窗口根。它们都只依赖 data / editor / view 与几个回调，与 JSX 无关 ——
 * 搬走后页面根只剩「取值 → 渲染」一条线。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EntityAppearance, EntityTerm, NovelChapter } from "../types";
import {
  appearancesOf,
  resetAppearances,
  syncAppearances,
} from "../store/useAppearanceStore";
import { formatNumberedLabel, volumeDisplayName } from "../novel-utils";
import type { NovelEditorBridge } from "../../../utils/entity-jump";
import { useTrashBundleReload } from "./useTrashBundleReload";
import type { useNovelData } from "./useNovelData";
import type { useNovelEditorState } from "./useNovelEditorState";
import type { useNovelViewState } from "./useNovelViewState";
import type { WorkManageMenuHandle } from "../components/WorkManageMenu";

export interface NovelPageShellDeps {
  data: ReturnType<typeof useNovelData>;
  editor: ReturnType<typeof useNovelEditorState>;
  view: ReturnType<typeof useNovelViewState>;
  /** 标注词库（出场索引的输入） */
  terms: EntityTerm[];
  /** 书架 → 编辑器的打开请求（token 守卫防 StrictMode 双执行） */
  openRequest: { token: number; workId?: string; chapterId?: string; entityId?: string } | null;
  onOpenRequestConsumed?: () => void;
  /** 窗口根持有的能力句柄回传（唯一监听 rel-open-entity 的地方） */
  onEditorBridge?: ((bridge: NovelEditorBridge | null) => void) | null;
  handleSelectChapter: (chapterId: string) => void;
  handleRestoreRecovery: () => void;
}

type Data = NovelPageShellDeps["data"];
type Editor = NovelPageShellDeps["editor"];
type View = NovelPageShellDeps["view"];

export function useNovelPageShell(deps: NovelPageShellDeps) {
  const {
    data,
    editor,
    view,
    terms,
    openRequest,
    onOpenRequestConsumed,
    onEditorBridge,
    handleSelectChapter,
    handleRestoreRecovery,
  } = deps;
  const d = data as Data;
  const ed = editor as Editor;
  const v = view as View;

  const { loadSnapshots, activeChapterId } = d;

  /**
   * 章节状态切换（草稿 ⇄ 完稿）后把顶栏保存指示器推到「已保存」。
   *
   * 状态切换是**即时落库**的直写动作（不走草稿防抖），落库后 saveState
   * 还停在 idle「待输入」，作者会以为刚才那一下没生效。切换成功发起即
   * 刷 saved + lastSavedAt，与正文保存共用同一根指示器。
   */
  const handleToggleChapterStatus = useCallback(
    (chapterId: string) => {
      d.toggleChapterStatus(chapterId);
      ed.markSaved();
    },
    [d, ed],
  );

  /**
   * 右栏首屏 Tab 按数据定一次（O-14）。
   *
   * 必须等 `data.loading` 转 false 再判：装载中要素恒为 0，早判一次会把所有
   * 书都判成「大纲」，老书作者原本的默认位置就丢了。`seedPanelTab` 自带
   * 「只生效一次」门闩，用户手动切过之后本 effect 即使再跑也不会改状态。
   */
  useEffect(() => {
    if (d.loading) return;
    v.seedPanelTab(d.entities.length > 0);
  }, [d.loading, d.entities.length, v]);

  /**
   * 阅读模式「滚动到首/尾自动加载上下章」：从 data.groups（卷按 sort、卷内
   * 章按 sort 已排好）扁平化出全书有序章节 id，据此定位当前章的 prev/next。
   *
   * openAnchor 是一次性信号：'bottom' 表示这次切章要定位到文末（加载上一章），
   * 'top' 定位到文首（加载下一章 / 正常切章）。EditorPane 消费后经回调清空。
   */
  const orderedChapterIds = useMemo(
    () => d.groups.flatMap((group) => group.chapters.map((chapter) => chapter.id)),
    [d.groups],
  );
  const [openAnchor, setOpenAnchor] = useState<"top" | "bottom">("top");
  /**
   * 回收换章锚点的一次性信号。必须是稳定引用：EditorPane 的「换章滚动定位」
   * effect 把它放在依赖数组里，若像之前那样传内联箭头函数，每次重渲染都会换
   * 一个新引用 → effect 被反复触发 → 走到 `scrollTop = 0` 分支，表现为「选中
   * 文字（setSelection 引起页面根重渲染）后正文自动跳回顶部」。
   */
  const handleOpenAnchorApplied = useCallback((): void => {
    setOpenAnchor("top");
  }, []);

  const handleLoadPrevChapter = useCallback((): void => {
    const index = orderedChapterIds.indexOf(d.activeChapterId ?? "");
    const prevId = index > 0 ? orderedChapterIds[index - 1] : null;
    if (!prevId) return;
    setOpenAnchor("bottom");
    handleSelectChapter(prevId);
  }, [orderedChapterIds, d.activeChapterId, handleSelectChapter]);

  const handleLoadNextChapter = useCallback((): void => {
    const index = orderedChapterIds.indexOf(d.activeChapterId ?? "");
    const nextId =
      index >= 0 && index < orderedChapterIds.length - 1
        ? orderedChapterIds[index + 1]
        : null;
    if (!nextId) return;
    setOpenAnchor("top");
    handleSelectChapter(nextId);
  }, [orderedChapterIds, d.activeChapterId, handleSelectChapter]);

  const { reload, setActiveWorkId, selectChapter, works } = d;

  // 回收站恢复 / 彻底删除广播 → bundle 全量重载（见 useTrashBundleReload）：
  // NovelPage 常驻挂载，不重载的话恢复出来的卷 / 章在内存里「看不见」（实机教训）
  useTrashBundleReload(reload);

  /**
   * 作品管理菜单的命令式句柄：空书架空态里的「新建作品」直接开它的创建弹框
   * （创建弹框只此一份，不另抄一个同名 Modal）。
   */
  const workMenuRef = useRef<WorkManageMenuHandle>(null);

  // 书架 → 编辑器：消费打开请求（token 守卫，StrictMode 双执行只消费一次）
  const consumedTokenRef = useRef<number | null>(null);
  useEffect(() => {
    if (!openRequest || consumedTokenRef.current === openRequest.token) return;
    consumedTokenRef.current = openRequest.token;
    void (async () => {
      const { workId, chapterId, entityId } = openRequest;
      // 书架新建的作品尚未进编辑器内存 → 先重载全量再选中
      if (workId && !works.some((work) => work.id === workId)) {
        await reload();
      }
      if (workId) setActiveWorkId(workId);
      if (chapterId) selectChapter(chapterId);
      // 资料卡放在切书之后：要素列表随 bundle 重载，提前开只会指向上一本书的 id
      if (entityId) v.openEntityDetail(entityId);
      onOpenRequestConsumed?.();
    })();
  }, [openRequest, works, reload, setActiveWorkId, selectChapter, v, onOpenRequestConsumed]);

  // 快照抽屉按需加载：打开时才查该章的版本时间线
  useEffect(() => {
    if (!v.snapshotOpen || !activeChapterId) return;
    void loadSnapshots(activeChapterId);
  }, [v.snapshotOpen, activeChapterId, loadSnapshots]);

  /**
   * 崩溃恢复横幅的「查看快照」：切到出问题的那一章 → 展开快照抽屉 → 收起横幅。
   *
   * 三件事必须一起做：只开抽屉而不切章，用户看到的是「当前章还没有快照」，
   * 会把这条提示当成误报；不收起横幅，则他在核对完之后还得再关一次。
   */
  const handleOpenRecoverySnapshots = useCallback((): void => {
    const chapterId = d.recovery?.chapterId;
    if (chapterId) d.selectChapter(chapterId);
    v.openSnapshot();
    handleRestoreRecovery();
  }, [d, v, handleRestoreRecovery]);

  /**
   * 出场章数索引交给 store（渲染后同步）：
   * 全书按章缓存，自动保存时只重扫「正在写的那一章」，
   * 页面根不再持有这个索引 —— 保存正文不会再把整棵树推一遍。
   */
  useEffect(() => {
    syncAppearances(d.chapters, terms);
  }, [d.chapters, terms]);

  /**
   * 正文懒加载后的全书回填（实机报障：要素「出场章节」只剩 7 条）。
   *
   * 元数据装载里未加载章的 content 是空串，上面的索引只能扫到零星几章
   * 已加载的正文 —— 出场章节列表、出场角标全都不全。这里在装载 / 章节集合
   * 变化后对全部章节做一次后台 `ensureAll`：拉取与扫描两侧都是分批调度
   * （让出主线程），编辑器首屏不受影响；回填完成后自动保存依旧只重扫
   * 正在写的那一章。全量已在缓存时 ensureAll 直接空跑，不产生 IPC。
   */
  useEffect(() => {
    if (!d.activeWorkId) return;
    void d.ensureAllContents(d.chapters.map((chapter) => chapter.id));
  }, [d.activeWorkId, d.chapters, d.ensureAllContents]);

  // 切作品先清索引：上一本书的倒排索引留着会短暂读到别的书的出场章
  useEffect(() => {
    return () => resetAppearances();
  }, [d.activeWorkId]);

  const chapterById = useMemo(() => {
    const map = new Map<string, NovelChapter>();
    for (const chapter of d.chapters) map.set(chapter.id, chapter);
    return map;
  }, [d.chapters]);

  /**
   * 检索面板的按卷筛选（P1-4）。
   *
   * `of` 走 chapterById 这张表而不是每次 `find`：检索命中上千章时，
   * 「每命中一次扫一遍章节数组」会在渲染期变成千万级比较。
   */
  const searchVolumes = useMemo(
    () => ({
      options: d.volumes
        .slice()
        .sort((a, b) => a.sort - b.sort)
        .map((volume) => ({
          id: volume.id,
          label: volumeDisplayName(
            volume,
            ed.settings.numberStyle,
            ed.settings.volumeSuffix,
          ),
        })),
      of: (chapterId: string) => chapterById.get(chapterId)?.volumeId ?? null,
    }),
    [d.volumes, chapterById, ed.settings.numberStyle, ed.settings.volumeSuffix],
  );

  /**
   * 出场章节（R21 升级）：读 store 的倒排索引，不再自己扫全书。
   * 老实现在渲染体里对**每一章**跑 `findTermMatches`（字数 × 词条的正则），
   * 详情卡开着时自动保存每 800ms 就触发一遍全书扫描。
   */
  const getAppearances = useCallback(
    (entityId: string): EntityAppearance[] => {
      const chapterIds = appearancesOf(entityId);
      if (chapterIds.length === 0) return [];
      const { numberStyle, chapterSuffix } = ed.settings;
      const list: EntityAppearance[] = [];
      for (const chapterId of chapterIds) {
        const chapter = chapterById.get(chapterId);
        if (!chapter) continue;
        const number = d.chapterNumbers.get(chapterId) ?? 0;
        list.push({
          chapterId,
          title: chapter.title,
          label:
            number > 0
              ? formatNumberedLabel(numberStyle, chapterSuffix, number)
              : "",
        });
      }
      return list;
    },
    [chapterById, d.chapterNumbers, ed.settings],
  );

  const detailEntity = useMemo(
    () => (v.detailEntityId ? d.getEntityById(v.detailEntityId) : null),
    [v.detailEntityId, d],
  );

  const detailHighlighted = useMemo(() => {
    if (!detailEntity) return false;
    return ed.settings.annotationTypes.includes(detailEntity.type);
  }, [detailEntity, ed.settings.annotationTypes]);

  const handleToggleHighlight = useCallback(() => {
    if (!detailEntity) return;
    ed.toggleAnnotationType(detailEntity.type);
    v.showToast(
      detailHighlighted
        ? `已关闭「${detailEntity.name}」类型的高亮`
        : `已在正文中高亮「${detailEntity.name}」`,
      "info",
    );
  }, [detailEntity, detailHighlighted, ed, v]);

  const handleSearch = useCallback(
    (keyword: string) => d.searchBook(keyword),
    [d],
  );

  /** 作品 id → 书名：全局灵感搜索结果的来源标签 */
  const workNameOf = useCallback(
    (workId: string): string =>
      d.works.find((work) => work.id === workId)?.name ?? "其他作品",
    [d.works],
  );

  /**
   * 当前作品题材：只给「AI 排阶梯」用（R-AI-18）—— 让生成的境界名贴合
   * 本书世界观。未设置时传 null，prompt 走中性口径（不硬猜）。
   */
  const activeWorkGenre = useMemo(
    () => d.works.find((work) => work.id === d.activeWorkId)?.genre ?? null,
    [d.works, d.activeWorkId],
  );

  /**
   * 把能力句柄交给窗口根（唯一监听 `rel-open-entity` 的地方）。
   *
   * `activeWorkId` 是**getter**：句柄在窗口根手里跨多次渲染存活，若传快照，
   * 事件到来时会拿挂载那一刻的旧作品 id 去判定，异书确认就退化成「总是同书」。
   */
  useEffect(() => {
    if (!onEditorBridge) return undefined;
    onEditorBridge({
      // ready：数据装载完成前 activeWorkId 恒为 ""，窗口根据此挂起跳转、
      // 就绪后重判 —— 拿空 id 判定会把异书跳转误判成「空态直开」
      ready: () => !d.loading,
      activeWorkId: () => d.activeWorkId,
      workNameOf,
      switchWork: (workId: string) => d.setActiveWorkId(workId),
      openEntity: (entityId: string) => v.openEntityDetail(entityId),
      flushSave: () => ed.flushSave(),
      toast: (text: string, tone?: string) =>
        v.showToast(text, tone as Parameters<View["showToast"]>[1]),
    });
    return () => onEditorBridge(null);
  }, [
    onEditorBridge,
    workNameOf,
    d.loading,
    d.activeWorkId,
    d.setActiveWorkId,
    ed.flushSave,
    v.openEntityDetail,
    v.showToast,
  ]);

  return {
    handleToggleChapterStatus,
    openAnchor,
    handleOpenAnchorApplied,
    handleLoadPrevChapter,
    handleLoadNextChapter,
    workMenuRef,
    handleOpenRecoverySnapshots,
    searchVolumes,
    getAppearances,
    detailEntity,
    detailHighlighted,
    handleToggleHighlight,
    handleSearch,
    workNameOf,
    activeWorkGenre,
  };
}
