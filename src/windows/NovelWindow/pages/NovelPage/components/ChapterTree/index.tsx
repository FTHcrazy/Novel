import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tracePerf } from "../../../../perf-trace";
import { PlusOutlined, SearchOutlined } from "@ant-design/icons";
import { Button, Input, Popconfirm } from "antd";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { DragEndEvent, DragStartEvent } from "@dnd-kit/core";
import { Virtuoso } from "react-virtuoso";
import type { VirtuosoHandle } from "react-virtuoso";
import VolumeNode from "../VolumeNode";
import ChapterTreeItem from "../ChapterTreeItem";
import type { ChapterGroup } from "../../novel-utils";
import { volumeDisplayName } from "../../novel-utils";
import type { LabelNumberStyle, NovelChapter, NovelVolume } from "../../types";
import {
  selectEffectiveLeftOpen,
  useNovelViewStore,
} from "../../store/useNovelViewStore";
import "./index.scss";

interface ChapterTreeProps {
  groups: ChapterGroup[];
  /** 全书章节序号（拖拽重排后自动跟随的派生属性） */
  chapterNumbers: Map<string, number>;
  /** 序号标签配置：数字样式 + 卷后缀（第一卷 / 第2部 …） */
  numberStyle: LabelNumberStyle;
  volumeSuffix: string;
  activeChapterId: string | null;
  onSelect: (chapterId: string) => void;
  /** 点击章节状态圆点：草稿 ⇄ 完稿 */
  onToggleStatus: (chapterId: string) => void;
  onCreate: () => void;
  /** 在指定卷末尾新建章节（卷头悬浮 + 按钮） */
  onCreateChapterInVolume: (volumeId: string) => void;
  onCreateVolume: () => void;
  /** 双击章节标题快捷重命名 */
  onRenameChapter: (chapterId: string, title: string) => void;
  /** 删除章节（行内 Popconfirm 确认后触发） */
  onDeleteChapter: (chapterId: string) => void;
  /** 拖拽：章节落到章节位置（同卷重排 / 跨卷移动） */
  onReorderChapter: (fromId: string, toId: string) => void;
  /** 拖拽：章节落到卷头（移入该卷末尾） */
  onMoveChapterToVolume: (chapterId: string, volumeId: string) => void;
  /** 拖拽：卷落到卷头（重排卷顺序） */
  onReorderVolume: (fromId: string, toId: string) => void;
  /** 双击卷名重命名 */
  onRenameVolume: (volumeId: string, name: string) => void;
  /** 删除卷（共享 Popconfirm 确认后触发） */
  onDeleteVolume: (volumeId: string) => void;
  /** 生成 / 查看本章 AI 摘要（R-AI-09） */
  onOpenSummary: (chapterId: string) => void;
  /** 批量：复制选中的章（副本紧跟各自原章） */
  onBatchDuplicate: (chapterIds: string[]) => void;
  /** 批量：合并选中的章（同卷且相邻，被并的章进回收站） */
  onBatchMerge: (chapterIds: string[]) => void;
  /** 批量：把选中的章移入回收站 */
  onBatchDelete: (chapterIds: string[]) => void;
  /**
   * 是否在行内渲染 AI 摘要入口（REQ-063）：由页面层按「AI 是否该出现」透传，
   * 默认 true 保持既有行为。见 `ChapterTreeItem` 的同名 prop。
   */
  showSummary?: boolean;
  /** AI 摘要入口是否处于「待授权」态（O-06）：L3 总开关没开，点了先弹授权 */
  aiNeedsConsent?: boolean;
}

/** 扁平行模型：卷头行 + 已展开的章行（Virtuoso 只接受一维列表） */
type TreeRow =
  | { kind: "volume"; volume: NovelVolume; chapterCount: number }
  | { kind: "chapter"; chapter: NovelChapter };

/**
 * 批量动作（删除 / 合并）的浮层锚点。
 *
 * 这类动作没有「被点的那一行」可挂（点的是底部批量条），钉在视口底部中央；
 * 仍然要给一个 fixed 占位元素 —— Popconfirm 的 children 不能为空，
 * 空 children 时 antd 会退回坐标 (0,0) 弹在左上角。
 */
const BATCH_ANCHOR_STYLE = {
  position: "fixed" as const,
  left: "50%",
  bottom: 96,
  width: 1,
  height: 1,
};

/**
 * 左栏章节树（设计方案 §05 ①：236px · 卷 → 章两级）
 *
 * 排序唯一入口是拖拽（R9）；原「排序模式 + 上下移按钮」已随拖拽下线。
 * 搜索输入由本组件自持（局部交互状态不下沉到页面），检测结果供下列表使用。
 * 列表用 Virtuoso 虚拟化：卷章结构扁平化为一维行（卷头行 + 章行），
 * 长篇上千章时只挂载可视区；折叠状态提升到本组件——
 * 虚拟化后离屏行会被卸载，行内局部状态会丢失，不能留在行组件里。
 *
 * 激活章变化（点左栏、点大纲、点要素详情的「出场章节」、Ctrl+P 跳转……）
 * 一律以 `activeChapterId` 为唯一信号，列表自动滚到该章 —— 跳转入口五花八门，
 * 逐个埋滚动调用必然漏；盯住状态才是收口。
 */
export default function ChapterTree({
  groups,
  chapterNumbers,
  numberStyle,
  volumeSuffix,
  activeChapterId,
  onSelect,
  onToggleStatus,
  onCreate,
  onCreateChapterInVolume,
  onCreateVolume,
  onRenameChapter,
  onDeleteChapter,
  onReorderChapter,
  onMoveChapterToVolume,
  onReorderVolume,
  onRenameVolume,
  onDeleteVolume,
  onOpenSummary,
  onBatchDuplicate,
  onBatchMerge,
  onBatchDelete,
  showSummary = true,
  aiNeedsConsent = false,
}: ChapterTreeProps) {
  /**
   * 左栏是否收起：直接订阅视图 store（P2-11 第三刀）。
   *
   * 原来由 `NovelPage.tsx` 传 `collapsed={!view.leftOpen}` —— 页面根为了一个
   * class 名持有并透传整条链路。收起与否只有这里用（决定 `nv-tree--collapsed`），
   * 谁用谁订阅。读派生值（专注模式下同样算收起），与侧栏实际是否可见同源。
   */
  const collapsed = !useNovelViewStore(selectEffectiveLeftOpen);
  const [keyword, setKeyword] = useState("");
  /** 折叠的卷 id 集合（默认全部展开） */
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const listRef = useRef<VirtuosoHandle | null>(null);

  /**
   * 批量选中集（多选）。
   *
   * 状态留在本组件内而不下沉到页面：它只影响左栏的勾选框与底部批量条，
   * 页面根拿到它只会白重渲染一次。动作（复制/合并/删）由页面透传进来。
   *
   * `anchorId` 是 Shift 连选的起点 —— 必须与选中集一起维护，否则用户
   * 「先点第 3 章、再 Shift 点第 7 章」会变成从上次勾选的地方算起。
   */
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [anchorId, setAnchorId] = useState<string | null>(null);
  /** 多选态：任意一章被勾选即算（此时行首序号位让给勾选框） */
  const selectionMode = selectedIds.size > 0;

  const clearSelection = useCallback((): void => {
    setSelectedIds(new Set());
    setAnchorId(null);
  }, []);

  /**
   * 章节被删 / 被并 / 换书后，选中集里会留下已不存在的 id —— 底部条会显示
   * 「已选 3 章」却只剩 1 行能勾，点删除还会去删不存在的东西。这里按当前
   * 章节列表对账一次，把失效的 id 摘掉。
   */
  useEffect(() => {
    if (selectedIds.size === 0) return;
    const alive = new Set(groups.flatMap((group) => group.chapters.map((item) => item.id)));
    let dirty = false;
    const next = new Set<string>();
    for (const id of selectedIds) {
      if (alive.has(id)) next.add(id);
      else dirty = true;
    }
    if (!dirty) return;
    if (next.size === 0) setAnchorId(null);
    setSelectedIds(next);
  }, [groups, selectedIds]);

  // 组件挂载计时：以「挂载 → 首帧真正绘制」为准（双 rAF 兜过合成器）
  useEffect(() => {
    const mountStart = Date.now();
    let raf2 = 0;
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        tracePerf("editor", "chapter-tree-mount", {
          durationMs: Date.now() - mountStart,
          extra: {
            chapterCount: groups.reduce((n, g) => n + g.chapters.length, 0),
          },
        });
      });
    });
    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
    };
  }, []);

  /**
   * 删除确认浮层（§6.1.2「超长虚拟化列表行」例外）。
   *
   * 行自己不挂 Popconfirm：数千行各带一个 Portal + 状态机，滚动时反复
   * mount/unmount 是主要抖动源。改为**全列表共享唯一一个** Popconfirm，
   * 行只上报「要删哪一卷/章 + 锚点 DOM」，浮层按需定位。
   * `anchor` 一起存：虚拟化下被点的那一行可能在浮层关闭前就滚出视口，
   * 届时锚点已脱离文档，Popconfirm 会自行贴到视口边缘而不是崩掉。
   * 章节与卷共用这一个浮层：文案与级联说明按 kind 分支。
   */
  const [pendingDelete, setPendingDelete] = useState<{
    /** batch = 批量移入回收站；merge = 合并（都要先问一句） */
    kind: "chapter" | "volume" | "batch" | "merge";
    id: string;
    /** 批量动作的目标章节；单章 / 单卷动作不用 */
    ids?: string[];
    anchor: HTMLElement | null;
  } | null>(null);

  /**
   * 章节标题的悬浮说明（唯一浮层，与上面 Popconfirm 同范式）。
   *
   * 所有章节标题 hover 都在列表右侧展示完整章节名（产品裁定，不区分是否
   * 被省略号截断）。行自己不挂浮层：数千行各带一个浮层组件正是虚拟化列表
   * 卡顿的老路；行只上报「标题 + 锚点坐标」，全列表共享这一个气泡。
   * 锚点用坐标而非 DOM 引用——虚拟化下行随时可能滚出视口被卸载，引用会变 null。
   *
   * 气泡自绘 + portal 到 body（antd Tooltip 两轮都翻车：默认容器被树根
   * overflow:hidden 裁掉；显式 body 后真机仍不出现，rc-trigger 受控 open
   * 的浮层不可观测）。纯 div 没有这些坑，且 rc 给浮层统一 pointer-events:none
   * 的行为我们自己带上。
   *
   * 浮层挂在行的**右侧**（列表边缘外）：盖在章节栏内部会挡住状态点 /
   * 删除按钮这些行内操作。
   */
  const [titleTip, setTitleTip] = useState<{ title: string; x: number; y: number } | null>(
    null,
  );

  const showTitleTip = useCallback((title: string, el: HTMLElement | null): void => {
    if (!el) return;
    // 横向锚定章节栏的**右边界**（不是标题右缘）：标题右边还有字数列，
    // 钉标题缘会让气泡压住列表内文字；钉栏缘让它整体落在列表外的正文区
    const treeRect = el.closest(".nv-tree")?.getBoundingClientRect();
    const titleRect = el.getBoundingClientRect();
    if (!treeRect) return;
    setTitleTip({
      title,
      x: treeRect.right + 8,
      y: titleRect.top + titleRect.height / 2,
    });
  }, []);

  const hideTitleTip = useCallback((): void => setTitleTip(null), []);

  /**
   * 滚动收起后的「落点重判」：滚轮滚动不产生 mousemove，滚停后即使鼠标
   * 停在一行截断标题上也不会再触发 mouseenter —— 气泡就此消失，直到用户
   * 晃一下鼠标才回来。所以滚动期间先收起（锚点留在旧坐标会悬空），停稳
   * 后用最后已知鼠标位置 + elementFromPoint 重判一次落点，能续上就续上。
   */
  const lastMouseRef = useRef<{ x: number; y: number } | null>(null);
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /**
   * 程序化滚动的抑制标记：`scrollToIndex`（切章 / 检索导航 / 大纲跳转触发的
   * 自动对位）同样会走 `onScroll` —— 滚停后的「落点重判」拿着 lastMouseRef
   * 里**陈旧的**鼠标位置去找行，气泡就凭空冒出来，且此后没有 mouseleave
   * 来收它（用户指针根本不在这行上）。跳转前立标记，标记存在期间的滚动
   * 不做重判；用户一旦在列表上移动鼠标就清除 —— 真实滚轮滚动前必有 mousemove，
   * 不会误伤「滚停重判」的正常续显。
   */
  const programmaticScrollRef = useRef(false);

  const handleListMouseMove = useCallback((event: React.MouseEvent): void => {
    programmaticScrollRef.current = false;
    lastMouseRef.current = { x: event.clientX, y: event.clientY };
  }, []);

  /** 指针离开列表：悬停上下文整体作废，气泡收起且不再被滚动重判唤醒 */
  const handleListMouseLeave = useCallback((): void => {
    lastMouseRef.current = null;
    if (settleTimerRef.current) {
      clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
    hideTitleTip();
  }, [hideTitleTip]);

  const handleListScroll = useCallback((): void => {
    hideTitleTip();
    if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      if (programmaticScrollRef.current) return;
      const pos = lastMouseRef.current;
      if (!pos) return;
      const under = document.elementFromPoint(pos.x, pos.y);
      // 热区是整行：elementFromPoint 可能落在字数列 / 序号上，向上找行根
      // 卷行同样续显：卷头根是 .nv-volume__head，完整名在 .nv-volume__name
      const chapterRow =
        under instanceof HTMLElement ? under.closest<HTMLElement>(".nv-chapter__row") : null;
      if (chapterRow) {
        const titleEl = chapterRow.querySelector<HTMLElement>(".nv-chapter__title");
        if (titleEl) showTitleTip(titleEl.textContent ?? "", chapterRow);
        return;
      }
      const volumeHead =
        under instanceof HTMLElement ? under.closest<HTMLElement>(".nv-volume__head") : null;
      if (volumeHead) {
        const nameEl = volumeHead.querySelector<HTMLElement>(".nv-volume__name");
        if (nameEl) showTitleTip(nameEl.textContent ?? "", volumeHead);
      }
    }, 180);
  }, [hideTitleTip, showTitleTip]);

  useEffect(
    () => () => {
      if (settleTimerRef.current) clearTimeout(settleTimerRef.current);
    },
    [],
  );

  const requestDelete = useCallback(
    (kind: "chapter" | "volume", id: string, anchor: HTMLElement | null) => {
      setPendingDelete({ kind, id, anchor });
    },
    [],
  );

  const handleRequestDelete = useCallback(
    (chapterId: string, anchor: HTMLElement | null) => {
      requestDelete("chapter", chapterId, anchor);
    },
    [requestDelete],
  );

  const handleRequestDeleteVolume = useCallback(
    (volumeId: string, anchor: HTMLElement | null) => {
      requestDelete("volume", volumeId, anchor);
    },
    [requestDelete],
  );

  /** 待删目标的文案与确认动作：章节 / 卷 / 批量 / 合并各一套，级联影响写进 description */
  const pendingDeleteAction = useMemo(() => {
    if (!pendingDelete) return null;

    // 批量动作先分流：它们的目标是一组 id，不该再去 groups 里找「那一行」
    if (pendingDelete.kind === "batch" || pendingDelete.kind === "merge") {
      const ids = pendingDelete.ids ?? [];
      if (ids.length === 0) return null;
      if (pendingDelete.kind === "batch") {
        return {
          title: `把 ${ids.length} 章移入回收站？`,
          description: "正文与历史快照都保留，可在书架「回收站」里逐章恢复。",
          okText: "移入回收站",
          onConfirm: () => {
            onBatchDelete(ids);
            clearSelection();
          },
        };
      }
      return {
        title: `把这 ${ids.length} 章合并成一章？`,
        description:
          "正文按顺序拼接，保留第一章的标题；被并掉的章移入回收站，可在书架「回收站」里找回。",
        okText: "合并",
        onConfirm: () => {
          onBatchMerge(ids);
          clearSelection();
        },
      };
    }

    const group = groups.find((item) =>
      pendingDelete.kind === "volume"
        ? item.volume.id === pendingDelete.id
        : item.chapters.some((chapter) => chapter.id === pendingDelete.id),
    );
    if (!group) return null;
    if (pendingDelete.kind === "volume") {
      const count = group.chapters.length;
      const name = volumeDisplayName(group.volume, numberStyle, volumeSuffix);
      // ⚠️ 文案不能再说「不可恢复」：卷与章节的删除现在是软删除（进回收站），
      // 正文 / 历史快照 / 大纲条目全都保留，恢复后原样回来。
      return {
        title: "删除这个卷？",
        description:
          count > 0
            ? `「${name}」及其下 ${count} 章将移入回收站，可在书架「回收站」里恢复。`
            : `「${name}」（空卷）将移入回收站，可在书架「回收站」里恢复。`,
        okText: "移入回收站",
        onConfirm: () => onDeleteVolume(pendingDelete.id),
      };
    }
    const chapter = group.chapters.find(
      (item) => item.id === pendingDelete.id,
    );
    if (!chapter) return null;
    return {
      title: "删除章节",
      description: `「${chapter.title}」将移入回收站，可在书架「回收站」里恢复。`,
      okText: "移入回收站",
      onConfirm: () => onDeleteChapter(pendingDelete.id),
    };
  }, [
    groups,
    pendingDelete,
    numberStyle,
    volumeSuffix,
    onDeleteChapter,
    onDeleteVolume,
    onBatchDelete,
    onBatchMerge,
    clearSelection,
  ]);

  /**
   * 锚点位置：取被点删除按钮的视口矩形，转成相对页面的绝对坐标。
   *
   * 用坐标而非 DOM 锚点：虚拟化下被点的那一行随时可能滚出视口被卸载，
   * 直接引用那个 DOM 会让 antd 在定位时读到 null 或 0 尺寸。
   * 记下坐标后即使行被回收，浮层仍指向用户当时点的那一屏位置。
   */
  const deleteAnchorStyle = useMemo(() => {
    const rect = pendingDelete?.anchor?.getBoundingClientRect();
    if (!rect) return undefined;
    return {
      position: "fixed" as const,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }, [pendingDelete]);

  const searching = keyword.trim().length > 0;

  const filtered = useMemo(() => {
    const trimmed = keyword.trim().toLowerCase();
    if (!trimmed) return groups;
    return groups
      .map((group) => ({
        volume: group.volume,
        chapters: group.chapters.filter((chapter) =>
          chapter.title.toLowerCase().includes(trimmed),
        ),
      }))
      .filter((group) => group.chapters.length > 0);
  }, [groups, keyword]);

  const rows = useMemo<TreeRow[]>(() => {
    const list: TreeRow[] = [];
    for (const group of filtered) {
      list.push({
        kind: "volume",
        volume: group.volume,
        chapterCount: group.chapters.length,
      });
      // 搜索时强制展开：折叠中的命中章不能被藏起来
      if (searching || !folded.has(group.volume.id)) {
        for (const chapter of group.chapters) {
          list.push({ kind: "chapter", chapter });
        }
      }
    }
    return list;
  }, [filtered, folded, searching]);

  /**
   * 列表当前可见章节的顺序：Shift 连选按它取区间（折叠 / 搜索过滤后的可见顺序为准）。
   *
   * 声明必须排在上面那个 `handleChapterClick` 之后 —— 这里引用的 `rows` 在
   * 本函数体里更靠下才算出，提前声明会在渲染期读到未初始化的 const。
   */
  const visibleChapterIds = useMemo(
    () =>
      rows.flatMap((row) => (row.kind === "chapter" ? [row.chapter.id] : [])),
    [rows],
  );

  /** 行点击：普通点击切章并退出多选；Ctrl/Cmd 追加；Shift 连选 */
  const handleChapterClick = useCallback(
    (chapterId: string, modifiers?: { additive?: boolean; range?: boolean }): void => {
      if (modifiers?.range && anchorId) {
        const from = visibleChapterIds.indexOf(anchorId);
        const to = visibleChapterIds.indexOf(chapterId);
        if (from >= 0 && to >= 0) {
          const [start, end] = from <= to ? [from, to] : [to, from];
          setSelectedIds(new Set(visibleChapterIds.slice(start, end + 1)));
          return;
        }
      }
      if (modifiers?.additive) {
        setSelectedIds((current) => {
          const next = new Set(current);
          if (next.has(chapterId)) next.delete(chapterId);
          else next.add(chapterId);
          return next;
        });
        setAnchorId(chapterId);
        return;
      }
      // 普通点击 = 打开这一章：多选是临时态，打开某章即退出
      setAnchorId(chapterId);
      if (selectedIds.size > 0) clearSelection();
      onSelect(chapterId);
    },
    [visibleChapterIds, selectedIds, anchorId, clearSelection, onSelect],
  );

  /** 勾选框：只切换勾选，不动当前章（用户在攒要合并的几章，不该跳来跳去） */
  const handleToggleSelect = useCallback((chapterId: string): void => {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(chapterId)) next.delete(chapterId);
      else next.add(chapterId);
      return next;
    });
    setAnchorId(chapterId);
  }, []);

  /**
   * 批量动作的入参顺序 = 全书章节顺序（合并要靠它拼正文）。
   *
   * 用**全部**章节而不是当前可见列表：搜索时把某几章过滤掉了，用户并没有
   * 取消勾选 —— 拿可见列表去拼，底部写着「已选 3 章」却只合并了 2 章。
   */
  const selectedInOrder = useMemo(() => {
    if (selectedIds.size === 0) return [];
    return groups
      .flatMap((group) => group.chapters.map((chapter) => chapter.id))
      .filter((id) => selectedIds.has(id));
  }, [groups, selectedIds]);

  /**
   * 激活章变化 → 列表滚动到该章。
   *
   * 只依赖 `activeChapterId`：无论跳转从哪来（左栏点击 / 大纲 / 要素的出场章节 /
   * Ctrl+P），激活章一变就滚，不区分来源。
   *
   * 三种情况静默跳过，都不是错误：
   * - `index < 0`：目标章被搜索词滤掉、或所在卷处于折叠状态（不可见就无从滚）；
   * - `activeChapterId` 为空：没有激活章；
   * - 列表尚未挂载（`rows` 为空时渲染的是空态 div，没有 Virtuoso 实例）。
   */
  useEffect(() => {
    if (!activeChapterId) return;
    const index = rows.findIndex(
      (row) => row.kind === "chapter" && row.chapter.id === activeChapterId,
    );
    if (index < 0) return;
    programmaticScrollRef.current = true;
    listRef.current?.scrollToIndex({ index, align: "center" });
  }, [activeChapterId, rows]);

  const toggleVolume = (volumeId: string): void => {
    setFolded((current) => {
      const next = new Set(current);
      if (next.has(volumeId)) {
        next.delete(volumeId);
      } else {
        next.add(volumeId);
      }
      return next;
    });
  };

  // ── 拖拽（@dnd-kit，1.39.1 替换 HTML5 dataTransfer）──────────────
  //
  // 一个 DndContext 管整个树，行 id 前缀区分归属：
  // - 「ch:」章行：拖到别的章行上 = 落到那个位置（同卷重排 / 跨卷移动），
  //   拖到卷头上 = 移入该卷末尾；
  // - 「vol:」卷头：拖到别的卷头上 = 重排卷顺序。
  //
  // PointerSensor 带 distance 约束：行上的点击（选章 / 状态点 / 展开卷）
  // 不会误触发拖拽。相比 HTML5 拖拽，浮起的拖拽随动卡片 + 自动滚屏
  // （拖到列表边缘时 Virtuoso 跟着滚动）是这次换库换来的体验。
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  /** 正在拖拽的行（浮层展示与落点去重都用它） */
  const [drag, setDrag] = useState<{
    id: string;
    kind: "chapter" | "volume";
    label: string;
  } | null>(null);

  const handleDragStart = useCallback(
    (event: DragStartEvent): void => {
      const rawId = String(event.active.id);
      if (rawId.startsWith("ch:")) {
        const chapterId = rawId.slice(3);
        const chapter = filtered
          .flatMap((group) => group.chapters)
          .find((item) => item.id === chapterId);
        if (chapter) {
          setDrag({ id: rawId, kind: "chapter", label: chapter.title });
        }
      } else if (rawId.startsWith("vol:")) {
        const volumeId = rawId.slice(4);
        const group = filtered.find((item) => item.volume.id === volumeId);
        if (group) {
          setDrag({
            id: rawId,
            kind: "volume",
            label: volumeDisplayName(group.volume, numberStyle, volumeSuffix),
          });
        }
      }
    },
    [filtered, numberStyle, volumeSuffix],
  );

  const clearDrag = useCallback((): void => setDrag(null), []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent): void => {
      clearDrag();
      const activeId = String(event.active.id);
      const overId = event.over ? String(event.over.id) : null;
      if (!overId || overId === activeId) return;

      if (activeId.startsWith("ch:")) {
        const fromId = activeId.slice(3);
        if (overId.startsWith("ch:")) {
          onReorderChapter(fromId, overId.slice(3));
        } else if (overId.startsWith("vol:")) {
          onMoveChapterToVolume(fromId, overId.slice(4));
        }
        return;
      }
      if (activeId.startsWith("vol:") && overId.startsWith("vol:")) {
        onReorderVolume(activeId.slice(4), overId.slice(4));
      }
    },
    [clearDrag, onReorderChapter, onMoveChapterToVolume, onReorderVolume],
  );

  return (
    <div className={`nv-tree${collapsed ? " nv-tree--collapsed" : ""}`}>
      <label className="nv-tree__search">
        <SearchOutlined className="nv-tree__search-icon" />
        <Input
          variant="borderless"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
          placeholder="按标题找章节"
          aria-label="搜索章节"
        />
      </label>

      {rows.length === 0 ? (
        <div className="nv-tree__list">
          <p className="nv-tree__empty">没有匹配的章节</p>
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={handleDragStart}
          onDragEnd={handleDragEnd}
          onDragCancel={clearDrag}
        >
          <Virtuoso
            ref={listRef}
            className="nv-tree__list"
            data={rows}
            overscan={12}
            onScroll={handleListScroll}
            onMouseMove={handleListMouseMove}
            onMouseLeave={handleListMouseLeave}
            computeItemKey={(_, row) =>
              row.kind === "volume" ? row.volume.id : row.chapter.id
            }
            itemContent={(_, row) =>
              row.kind === "volume" ? (
                <VolumeNode
                  volume={row.volume}
                  numberStyle={numberStyle}
                  volumeSuffix={volumeSuffix}
                  chapterCount={row.chapterCount}
                  open={searching || !folded.has(row.volume.id)}
                  dragActiveId={drag?.id ?? null}
                  onToggleOpen={() => toggleVolume(row.volume.id)}
                  onRenameVolume={onRenameVolume}
                  onCreateChapter={onCreateChapterInVolume}
                  onRequestDelete={handleRequestDeleteVolume}
                  onTitleHover={showTitleTip}
                  onTitleHoverEnd={hideTitleTip}
                />
              ) : (
                <ChapterTreeItem
                  chapter={row.chapter}
                  chapterNumber={chapterNumbers.get(row.chapter.id) ?? 0}
                  active={row.chapter.id === activeChapterId}
                  selected={selectedIds.has(row.chapter.id)}
                  selectionMode={selectionMode}
                  onToggleSelect={handleToggleSelect}
                  dragActiveId={drag?.id ?? null}
                  onSelect={handleChapterClick}
                  onToggleStatus={onToggleStatus}
                  onRename={onRenameChapter}
                  onRequestDelete={handleRequestDelete}
                  onOpenSummary={onOpenSummary}
                  showSummary={showSummary}
                  aiNeedsConsent={aiNeedsConsent}
                  onTitleHover={showTitleTip}
                  onTitleHoverEnd={hideTitleTip}
                />
              )
            }
          />
          {/*
            拖拽随动浮层：跟随光标的小卡片，告诉作者「拖的是哪一章/卷」。
            HTML5 拖拽的原位半透明鬼影在窄行上几乎认不出内容，这是体验主诉。
          */}
          <DragOverlay dropAnimation={null}>
            {drag ? <div className="nv-tree__drag-chip">{drag.label}</div> : null}
          </DragOverlay>
        </DndContext>
      )}

      {/* 章节完整标题的共享气泡：钉在标题行右缘中点（fixed 定位，body portal），
          落在列表外的正文区，不遮行内状态点 / 删除按钮。样式见 .nv-tree__title-tip */}
      {titleTip
        ? createPortal(
            <div
              className="nv-tree__title-tip"
              role="tooltip"
              style={{ left: titleTip.x, top: titleTip.y }}
            >
              {titleTip.title}
            </div>,
            document.body,
          )
        : null}

      {/*
        底部：多选态换成批量操作条。
        不另开一条浮动工具条 —— 236px 的窄栏里再飘一条会盖住章节行，
        就地复用 footer 这块「永远在视口底部」的位置。宽度也不变：
        四个按钮按 12px 字号 + 紧凑内距排一行，够放。
      */}
      {selectionMode ? (
        <div className="nv-tree__batch">
          <div className="nv-tree__batch-head">
            <span className="nv-tree__batch-count">已选 {selectedIds.size} 章</span>
            <Button
              type="text"
              size="small"
              className="nv-tree__batch-cancel"
              onClick={clearSelection}
              title="退出多选"
            >
              取消
            </Button>
          </div>
          <div className="nv-tree__batch-acts">
            <Button
              className="nv-tree__batch-btn"
              onClick={() => onBatchDuplicate(selectedInOrder)}
              title="复制选中的章，副本紧跟各自原章之后"
            >
              复制
            </Button>
            <Button
              className="nv-tree__batch-btn"
              disabled={selectedIds.size < 2}
              title={
                selectedIds.size < 2
                  ? "至少选两章才能合并"
                  : "同卷且相邻的章可以合并成一章"
              }
              onClick={() => {
                // 合并是不可逆的正文拼接（被并的章还能从回收站捞回），先问一句
                if (selectedInOrder.length >= 2) {
                  setPendingDelete({
                    kind: "merge",
                    id: "",
                    ids: selectedInOrder,
                    anchor: null,
                  });
                }
              }}
            >
              合并
            </Button>
            <Button
              className="nv-tree__batch-btn nv-tree__batch-btn--danger"
              onClick={() => {
                setPendingDelete({
                  kind: "batch",
                  id: "",
                  ids: selectedInOrder,
                  anchor: null,
                });
              }}
              title="把选中的章移入回收站"
            >
              删除
            </Button>
          </div>
        </div>
      ) : (
        <div className="nv-tree__foot">
          {/* 两键形态对齐交互稿：新章节是主色实底（首日动作，最常按），新卷是描边
              次要按钮（一书只建几次）。主键按内容宽度收，次键吃满剩余宽度。 */}
          <Button
            className="nv-tree__foot-btn nv-tree__foot-btn--primary"
            onClick={onCreate}
            data-tour-target="tree-new-chapter"
          >
            <PlusOutlined />新章节
          </Button>
          <Button
            className="nv-tree__foot-btn"
            onClick={onCreateVolume}
            title="在当前作品末尾新建一卷"
            data-tour-target="tree-new-volume"
          >
            <PlusOutlined />新卷
          </Button>
        </div>
      )}

      {/*
        删除确认浮层：**全列表唯一一个**，`open` 由 pendingDelete 驱动，
        锚点用被点击的那颗删除按钮。Virtuoso 会在浮层挂载后测量行高，
        浮层本身挂在 portal 上、不参与列表布局，不会引起虚拟列表抖动。
        章节 / 卷 / 批量删除 / 合并共用：文案、确认键与动作由 pendingDeleteAction 给出。
        批量动作没有行内锚点（anchor 为 null），锚点元素退到页面底部中央。
      */}
      {pendingDelete && pendingDeleteAction && (
        <Popconfirm
          open
          title={pendingDeleteAction.title}
          description={pendingDeleteAction.description}
          okText={pendingDeleteAction.okText}
          cancelText="取消"
          okButtonProps={{ danger: pendingDelete.kind !== "merge" }}
          onConfirm={() => {
            pendingDeleteAction.onConfirm();
            setPendingDelete(null);
          }}
          onCancel={() => setPendingDelete(null)}
        >
          {/* 定位锚点：用被点删除按钮当时的视口坐标做一个固定定位的占位元素。
              行已被虚拟滚动回收也不影响 —— 浮层指向的是用户点击时的位置 */}
          <span
            className="nv-tree__del-anchor"
            style={deleteAnchorStyle ?? BATCH_ANCHOR_STYLE}
          />
        </Popconfirm>
      )}
    </div>
  );
}
