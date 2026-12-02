/**
 * 小说编辑器视图状态（模块级 Zustand store）
 *
 * ── 为什么要从 hook 搬到 store（P2-11 第三刀）──────────────���──────────
 *
 * 这些字段（三栏开合 / 右栏 Tab / 抽屉开关 / 工具二级面板 / 轻提示）原本住在
 * `useNovelViewState` 里，由 `NovelPage.tsx` 一次性取出再逐层往下传：
 * `NovelTopBar` 收 12 个开关类 props、`ChapterTree` 收 `collapsed`、
 * `SettingsDrawer` / `SnapshotDrawer` / `ChapterJumpPalette` 各收 `open` + `onClose`。
 * 后果是「点一下顶栏齿轮」要穿过三层才算完，中间任何一层改 props 都要全链跟着改。
 *
 * 收进 store 后，**用谁谁自己订阅**：顶栏读 `rightDrawer`、抽屉读自己的 `open`，
 * 页面根不再持有这些字段，也就不再为「左栏收起来了」重渲染整棵 JSX 树。
 *
 * ── 与 useNovelEditorStore 的边界 ──────────────────────────────────
 *
 * 排版 / 标注类型 / 阅读模式是**持久化设置**，归 `useNovelEditorStore`；
 * 本 store 只放「不落库、关窗即忘」的展示态。唯一例外是右栏宽度：它的持久化
 * 另走 config 的 `novel_panel_width` 键（与排版设置分开存），仍算视图状态。
 *
 * ── 副作用只有一个入口 ─────────────────────────────────────────────
 *
 * 宽度恢复 / 防抖落库 / 卸载兜底 / 小屏自适应都要 `window`，不能写在 store
 * 初始化里（测试环境没有 window，模块一被 import 就炸）。所以收进
 * `bootstrapViewState()`，由页面挂载时调一次，返回清理函数。
 */

import { create } from "zustand";
import type { ToastPayload } from "@/shared/novel/use-auto-toast";
import { LAYOUT, PANEL_WIDTH, TOAST_DURATION_MS } from "../novel-config";
import { clampPanelWidth, parseJsonOrNull } from "../novel-utils";
import { fetchPanelWidth, savePanelWidth } from "../services/novel-service";
import type { EntityType } from "../types";

export type PanelTab = "outline" | "entity" | "note" | "search" | "tools";

/**
 * 工具箱二级面板：null = 启动器首页。
 *
 * 提升到视图状态（原先是 SupportPanel 内部 state）是为了让底部状态条上的
 * 敏感词角标能一键直达面板 —— 不必先切到「工具」Tab 再点卡片。
 */
export type ToolSub =
  | "naming"
  | "sensitive"
  /** 一致性校对（R-AI-10a，纯本地） */
  | "consistency"
  /** 从本章抽取设定（R-AI-08） */
  | "extract"
  | null;

export type EntityFilter = EntityType | "all";

// 类型出处已收口到共享 hook（P3-3）；此处 re-export 保持 NovelToast 的 import 路径不变
export type { ToastPayload } from "@/shared/novel/use-auto-toast";
export type ToastTone = ToastPayload["tone"];

/** 右侧那格抽屉的唯一真相（settings / snapshot 共用同一个位置） */
export type RightDrawer = "settings" | "snapshot" | null;

export interface NovelViewState {
  leftOpen: boolean;
  rightOpen: boolean;
  rightWidth: number;
  focusMode: boolean;
  /** 全局标注层开关（需求稿 §2 风险对策：提供一键关闭标注层） */
  annotationOn: boolean;
  panelTab: PanelTab;
  /** 首屏 Tab 是否已按数据定过（O-14）；用户自己切过就再也不干预 */
  panelTabSeeded: boolean;
  toolSub: ToolSub;
  entityFilter: EntityFilter;
  detailEntityId: string | null;
  jumpOpen: boolean;
  snapshotOpen: boolean;
  settingsOpen: boolean;
  settingCenterOpen: boolean;
  /**
   * 打开设定中心时要聚焦的分类 id
   *
   * 从角色卡「新建境界体系 / 管理」进来时传 realm 分类 id —— 直接落到境界
   * 阶梯上，而不是让作者在分类列表里再找一遍。
   */
  settingFocusId: string | null;
  /** 自定义类型管理弹框（R23） */
  typeManagerOpen: boolean;
  toast: ToastPayload | null;

  toggleLeft: () => void;
  toggleRight: () => void;
  /** 拖拽右栏边界：只更新内存宽度（夹取到 280–460），落库由 bootstrap 的防抖接管 */
  setRightWidth: (next: number) => void;
  toggleFocus: () => void;
  exitFocus: () => void;
  toggleAnnotation: () => void;
  selectPanelTab: (tab: PanelTab) => void;
  seedPanelTab: (hasEntities: boolean) => void;
  setToolSub: (sub: ToolSub) => void;
  openToolSub: (name: Exclude<ToolSub, null>) => void;
  closeToolSub: () => void;
  setEntityFilter: (filter: EntityFilter) => void;
  openEntityDetail: (entityId: string) => void;
  closeEntityDetail: () => void;
  openJump: () => void;
  closeJump: () => void;
  openSnapshot: () => void;
  closeSnapshot: () => void;
  toggleSnapshot: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  toggleSettings: () => void;
  /** 关闭右侧抽屉：一次关干净（关掉排版不该露出底下那个快照） */
  closeRightDrawer: () => void;
  openSettingCenter: (focusId?: string | null) => void;
  closeSettingCenter: () => void;
  toggleSettingCenter: () => void;
  openTypeManager: () => void;
  closeTypeManager: () => void;
  /** 页内带遮罩浮层统一关闭（REQ-053：顶栏点击即离开浮层） */
  dismissPageOverlays: () => void;
  showToast: (text: string, tone?: ToastTone) => void;
  closeToast: () => void;
  /** 测试 / 切书复位用：把全部视图态恢复初始值 */
  reset: () => void;
}

/** 轻提示计时器：模块级单例，showToast 重入时先清再起 */
let toastTimer = 0;

const INITIAL = {
  leftOpen: true,
  rightOpen: false,
  rightWidth: LAYOUT.rightRailWidth,
  focusMode: false,
  annotationOn: true,
  panelTab: "entity" as PanelTab,
  panelTabSeeded: false,
  toolSub: null as ToolSub,
  entityFilter: "all" as EntityFilter,
  detailEntityId: null as string | null,
  jumpOpen: false,
  snapshotOpen: false,
  settingsOpen: false,
  settingCenterOpen: false,
  settingFocusId: null as string | null,
  typeManagerOpen: false,
  toast: null as ToastPayload | null,
};

export const useNovelViewStore = create<NovelViewState>()((set, get) => ({
  ...INITIAL,

  toggleLeft: () => {
    // 用户手动开合即接管：此后窗口变化不再还原左栏状态
    set({ leftOpen: !get().leftOpen });
    autoCollapseDisabled = true;
  },
  toggleRight: () => set({ rightOpen: !get().rightOpen }),
  setRightWidth: (next) => set({ rightWidth: clampPanelWidth(next) }),

  toggleFocus: () => set({ focusMode: !get().focusMode }),
  exitFocus: () => set({ focusMode: false }),
  toggleAnnotation: () => set({ annotationOn: !get().annotationOn }),

  selectPanelTab: (tab) =>
    set({
      panelTab: tab,
      // 切 Tab 即退出工具箱二级面板，回到该 Tab 的首页
      toolSub: null,
      rightOpen: true,
      // 用户自己选过就不再让首屏规则插手
      panelTabSeeded: true,
    }),

  /**
   * 首屏 Tab 按数据定一次（O-14）：有要素才落「要素」，否则落「大纲」。
   *
   * 为什么不在初值里判：初值只能同步算，而要素是异步装载的 —— 开局恒为 0，
   * 任何「按要素数选」的初始化都只会得到「大纲」，老书作者便再也回不到默认。
   */
  seedPanelTab: (hasEntities) => {
    if (get().panelTabSeeded) return;
    set({ panelTabSeeded: true, ...(hasEntities ? {} : { panelTab: "outline" }) });
  },

  setToolSub: (sub) => set({ toolSub: sub }),
  /**
   * 直达工具面板（状态条角标 / 工具箱卡片共用）。
   *
   * 必须同时切到「工具」Tab 并展开右栏 —— 只设 toolSub 会让面板渲染在看不
   * 见的 Tab 下，表现为「点了没反应」。
   */
  openToolSub: (name) => set({ toolSub: name, panelTab: "tools", rightOpen: true }),
  closeToolSub: () => set({ toolSub: null }),

  setEntityFilter: (filter) => set({ entityFilter: filter }),

  /**
   * 打开要素详情。**必须一并切回「要素」tab**：
   * 用户在右栏切到笔记 / 搜索 / 工具后，再去点正文里的高亮词，期望是「看到这个
   * 要素的详情」。只开面板不切 tab，右栏会停在原 tab、详情渲染在看不见的地方，
   * 表现为「点了没反应」。正文高亮与悬浮卡两条入口都收口到这里。
   */
  openEntityDetail: (entityId) =>
    set({ detailEntityId: entityId, panelTab: "entity", rightOpen: true }),
  closeEntityDetail: () => set({ detailEntityId: null }),

  openJump: () => set({ jumpOpen: true }),
  closeJump: () => set({ jumpOpen: false }),

  /**
   * 右侧 300px 抽屉只有**一格位置**：`历史快照` 与 `排版与偏好` 都是
   * `position:absolute; right:0` 的自绘浮层，两者同时 open 会完全重叠
   * （后渲染的盖住前者）。表现就是真机反馈那一串怪象：点 ✕ 只关掉上面那个、
   * 底下那个还在 → 「关不掉」；再点顶栏又叠一层 → 「怎么冒出历史快照」。
   *
   * 所以四个开关统一互斥：开 A 必关 B。渲染层再读派生值 `rightDrawer`，
   * 顶栏高亮与面板可见性因此**永远同源**。
   */
  openSnapshot: () => set({ settingsOpen: false, snapshotOpen: true }),
  closeSnapshot: () => set({ snapshotOpen: false }),
  toggleSnapshot: () =>
    set((state) => ({ settingsOpen: false, snapshotOpen: !state.snapshotOpen })),
  openSettings: () => set({ snapshotOpen: false, settingsOpen: true }),
  closeSettings: () => set({ settingsOpen: false }),
  toggleSettings: () =>
    set((state) => ({ snapshotOpen: false, settingsOpen: !state.settingsOpen })),
  closeRightDrawer: () => set({ settingsOpen: false, snapshotOpen: false }),

  /** 打开设定中心；focusId 传 realm 分类 id 即直接落到境界阶梯 */
  openSettingCenter: (focusId = null) =>
    set({ settingFocusId: focusId, settingCenterOpen: true }),
  closeSettingCenter: () => set({ settingCenterOpen: false, settingFocusId: null }),
  /**
   * 顶栏「本书设定」即开关：再点一次收起（REQ-050 修法 ③ 的正面要求 ——
   * 这两颗原本「只开不关」，让「再点一次」表现得像「第一次无效」）。
   * 开时清掉聚焦分类（从顶栏进来的通用入口不该停在某个分类上）。
   */
  toggleSettingCenter: () =>
    set((state) =>
      state.settingCenterOpen
        ? { settingCenterOpen: false, settingFocusId: null }
        : { settingCenterOpen: true, settingFocusId: null },
    ),

  openTypeManager: () => set({ typeManagerOpen: true }),
  closeTypeManager: () => set({ typeManagerOpen: false }),

  /**
   * 页内浮层（REQ-053）：`设定中心` 与 `自定义类型管理` 都是**带遮罩的 antd Modal**。
   *
   * 与「快照 / 排版」那两个无遮罩抽屉不同，它们会给整个视口盖一层
   * `.ant-modal-wrap`（`position: fixed; inset: 0`），顶栏按钮也在它的命中范围里。
   * 于是「浮层开着时点顶栏功能按钮」的第一击会被 wrap 自己收走（wrap 点空白即关）。
   * 语义侧在这里补：点击落在顶栏上即「离开当前浮层」，先收浮层再执行按钮动作。
   */
  dismissPageOverlays: () =>
    set({ settingCenterOpen: false, settingFocusId: null, typeManagerOpen: false }),

  showToast: (text, tone = "success") => {
    // 重复同文案也要重置计时器：id 用时间戳，订阅方按对象比较
    const next = { id: Date.now(), text, tone };
    if (toastTimer) window.clearTimeout(toastTimer);
    set({ toast: next });
    toastTimer = window.setTimeout(() => {
      toastTimer = 0;
      set({ toast: null });
    }, TOAST_DURATION_MS);
  },
  closeToast: () => {
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = 0;
    set({ toast: null });
  },

  reset: () => set({ ...INITIAL }),
}));

/** 派生：右侧那格抽屉的**唯一真相**（settings 优先，永不两个叠一屏） */
export function selectRightDrawer(state: NovelViewState): RightDrawer {
  if (state.settingsOpen) return "settings";
  if (state.snapshotOpen) return "snapshot";
  return null;
}

/** 派生：是否有「带遮罩的页内浮层」开着（顶栏要不要抬到遮罩之上，看它） */
export function selectPageOverlayOpen(state: NovelViewState): boolean {
  return state.settingCenterOpen || state.typeManagerOpen;
}

/** 派生：专注模式下左右栏让位，避免视觉噪音 */
export function selectEffectiveLeftOpen(state: NovelViewState): boolean {
  return state.leftOpen && !state.focusMode;
}

export function selectEffectiveRightOpen(state: NovelViewState): boolean {
  return state.rightOpen && !state.focusMode;
}

// ── 副作用编排 ────────────────────────────────────────────────────
//
// 这些都必须「挂载一次、卸载清一次」，所以不放 store 初始化里，也不放组件
// useEffect 里反复抄。所有 ref 镜像换成 getState() 直读 —— 原来三个
// `leftOpenRef` / `rightOpenRef` / `rightWidthRef` 的存在理由就是「effect 里
// 要读最新值又不进依赖」，store 的 getState() 天然满足。

/** 用户手动开合过左栏后，小屏自适应不再接管 */
let autoCollapseDisabled = false;
/** 上一次是「被自动收起」的吗：宽回来只还原这一次，不覆盖用户手动收起 */
let autoCollapsed = false;
/** 首帧的基准宽度不能盖掉用户上次拖出来的宽度 */
let widthLoaded = false;

/**
 * 视图状态的 window 级副作用，页面挂载时调一次。
 *
 * 做四件事：① 恢复上次拖出来的右栏宽度；② 宽度变化防抖落库；③ 卸载时补一次
 * 落库（拖完立刻关窗时 300ms 防抖会因 clearTimeout 丢掉最后一次）；④ 小屏自适应。
 *
 * @returns 清理函数（卸载时调；会顺手补一次宽度落库）
 */
export function bootstrapViewState(): () => void {
  const store = useNovelViewStore;

  // ① 宽度恢复
  let cancelled = false;
  void fetchPanelWidth()
    .then((raw) => {
      if (cancelled) return;
      store.getState().setRightWidth(clampPanelWidth(parseJsonOrNull(raw)));
    })
    .catch(() => {
      // IPC 失败：保持基准宽度，拖拽链路照常可用
    })
    .finally(() => {
      if (!cancelled) widthLoaded = true;
    });
  const cancelRestore = () => {
    cancelled = true;
  };

  // ② 宽度防抖落库：拖拽过程只改内存，停手 PANEL_WIDTH.debounceMs 后才写
  let widthTimer = 0;
  const unsubscribeWidth = store.subscribe((state, previous) => {
    if (state.rightWidth === previous.rightWidth) return;
    if (!widthLoaded) return;
    if (widthTimer) window.clearTimeout(widthTimer);
    widthTimer = window.setTimeout(() => {
      widthTimer = 0;
      void savePanelWidth(store.getState().rightWidth);
    }, PANEL_WIDTH.debounceMs);
  });

  // ④ 小屏自适应
  //
  // 判据是「窗口宽 - 当前占用的栏宽 < 正文最小可用宽度」，而不是写死一个窗口
  // 宽度阈值 —— 右栏是按需打开的，它一开可用宽度立刻少一个面板宽（拖宽到
  // 460 时更挤），这时才收起左栏才是对的。左栏收起由本函数负责，右栏永不
  // 自动收（用户刚点开的面板立刻消失会被当成 bug）。
  let mounted = false;
  const sync = (): void => {
    const { leftOpen, rightOpen, rightWidth } = store.getState();
    const railBudget = LAYOUT.leftRailWidth + (rightOpen ? rightWidth : 0);
    const tight = window.innerWidth - railBudget < LAYOUT.minStageWidth;

    if (tight) {
      if (!leftOpen || autoCollapseDisabled) return;
      autoCollapsed = true;
      store.setState({ leftOpen: false });
      // 首次同步（挂载）不提示：窗口本来就小不是「刚发生的变化」
      if (mounted) store.getState().showToast("窗口较窄，已收起章节树", "info");
      return;
    }
    // 宽回来只还原「被自动收起」的那次，不覆盖用户手动收起
    if (!autoCollapsed) return;
    autoCollapsed = false;
    store.setState({ leftOpen: true });
  };

  // 先同步再置位：挂载那一次不算「窗口变窄」，不提示
  sync();
  mounted = true;
  window.addEventListener("resize", sync);

  return () => {
    cancelRestore();
    if (widthTimer) window.clearTimeout(widthTimer);
    unsubscribeWidth();
    window.removeEventListener("resize", sync);
    // ③ 卸载兜底：拖完立刻关窗 / 切回书架时，防抖还没到点就被 clearTimeout 了
    if (widthLoaded) void savePanelWidth(store.getState().rightWidth);
    autoCollapseDisabled = false;
    autoCollapsed = false;
    widthLoaded = false;
  };
}
