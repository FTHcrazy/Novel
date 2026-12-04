import type { StateCreator } from "zustand";
import type {
  OutlineCastDTO,
  OutlineEntityDTO,
  OutlineEventDTO,
  OutlineLaneDTO,
  OutlineProjectDTO,
  OutlineZoneDTO,
  OutlineEraDTO,
} from "@/shared/types/electron";
import type { DropTarget, ColBand, LaneBand } from "@/shared/novel/outline";

/**
 * 大纲 store 的类型面（切片共用）
 *
 * 从 useOutlineStore 拆出（AGENTS §6.2.2）：状态形状是各域切片的公共契约，
 * 单独成文件后 `store/slices/*` 只依赖它，不反向依赖组装文件（避免循环）。
 */
export type OutlineMode = "axis" | "list";
export type OutlineDir = "h" | "v";

/** 撤销快照：六表相关数据 + 选中态（§8.11） */
export interface OutlineSnapshot {
  lanes: OutlineLaneDTO[];
  events: OutlineEventDTO[];
  entities: OutlineEntityDTO[];
  casts: OutlineCastDTO[];
  zones: OutlineZoneDTO[];
  eras: OutlineEraDTO[];
  selEventId: string | null;
}

export interface DragSession {
  eventId: string;
  /** 起始位置（取消时吸回） */
  from: { laneId: string | null; slot: number };
  /** 当前命中（null = 走廊外，松手吸回；toTray = 悬在托盘上，松手转待归类） */
  target: DropTarget | null;
  /** 指针悬在待归类托盘上（FR-03：入链卡拖进托盘 = 转待归类） */
  toTray: boolean;
  /** 按下时的视口坐标：fixed 定位的拖拽 ghost 用它做初始位置（坐标系不能混用） */
  origin: { x: number; y: number };
}

export interface OutlineState {
  // ── 数据 ──
  project: OutlineProjectDTO | null;
  lanes: OutlineLaneDTO[];
  events: OutlineEventDTO[];
  entities: OutlineEntityDTO[];
  casts: OutlineCastDTO[];
  zones: OutlineZoneDTO[];
  eras: OutlineEraDTO[];
  chapterRefs: Record<string, number>;
  loading: boolean;

  // ── UI 状态 ──
  mode: OutlineMode;
  dir: OutlineDir;
  query: string;
  selEventId: string | null;
  selEntityId: string | null;
  /** 「包一个区域」待选态：起点事件 id（FR-14a） */
  zoneArm: string | null;
  drag: DragSession | null;
  undoStack: OutlineSnapshot[];
  /** Enter 聚焦正文：自增即请求右栏聚焦（跨组件信号，不做全局 DOM 查询） */
  bodyFocusToken: number;
  /** 画布缩放（0.5–2，session 级不落库）：Ctrl+滚轮 / 工具栏按钮调整 */
  zoom: number;

  // ── 装载与项目生命周期 ──
  load: (projectId: string) => Promise<void>;
  openDraft: (projectId?: string) => Promise<void>;
  newDraft: () => Promise<void>;
  renameProject: (name: string) => Promise<void>;
  /** 按 id 改名：弹框打开期间切换大纲也不会写错项目 */
  renameProjectOf: (projectId: string, name: string) => Promise<void>;
  trashProject: (projectId: string) => Promise<boolean>;
  bindWork: (name: string, genre: string | null) => Promise<boolean>;
  /** 绑定已有作品（作品先行）：workName 仅用于成功提示 */
  bindExistingWork: (workId: string, workName: string) => Promise<boolean>;

  // ── 视图状态 ──
  setMode: (mode: OutlineMode) => void;
  setDir: (dir: OutlineDir) => void;
  setQuery: (query: string) => void;
  setZoom: (zoom: number) => void;
  selectEvent: (id: string | null) => void;
  selectEntity: (id: string | null) => void;
  armZone: (eventId: string | null) => void;

  // ── 泳道 ──
  addLane: () => Promise<void>;
  renameLane: (laneId: string, name: string) => Promise<void>;
  deleteLane: (laneId: string) => Promise<void>;

  // ── 事件 ──
  addEvent: (anchorId?: string | null) => Promise<void>;
  /** 在此事件后新增：插到该事件所在格的堆叠尾（设计稿右键「＋ 在此事件后新增」） */
  addEventAfter: (eventId: string) => Promise<void>;
  /** 空白右键：新建待归类事件（进托盘，绝不隐式吸附） */
  addTrayEvent: () => Promise<void>;
  patchEvent: (id: string, patch: Partial<OutlineEventDTO>) => Promise<void>;
  placeEvent: (
    id: string,
    laneId: string | null,
    slot: number,
  ) => Promise<void>;
  deleteEvent: (id: string) => Promise<void>;

  // ── 实体 / 出场 ──
  addEntity: (type: OutlineEntityDTO["type"], name: string) => Promise<void>;
  /** 实体资料编辑（名 / 别名 / 简介） */
  patchEntity: (id: string, patch: Partial<OutlineEntityDTO>) => Promise<void>;
  deleteEntity: (entityId: string) => Promise<void>;
  addCast: (eventId: string, entityId: string) => Promise<void>;
  removeCast: (eventId: string, entityId: string) => Promise<void>;
  moveCast: (
    eventId: string,
    entityId: string,
    toEventId: string,
  ) => Promise<void>;
  /** 浮卡移动（cardX/cardY）；x/y 为负 = 收回卡内（置 null） */
  setCastPosition: (
    eventId: string,
    entityId: string,
    x: number,
    y: number,
  ) => Promise<void>;
  /** 一键收回所有浮卡（视觉态，不进撤销栈，与单卡收回同语义） */
  collectFloats: () => Promise<void>;

  /** 画布滚动定位请求（搜索命中导航 / Ctrl+Enter 定位选中卡共用）；
   *  画布消费后置 null，避免重挂载重放 */
  readonly scrollRequest: { eventId: string; token: number } | null;
  scrollToEvent: (eventId: string) => void;

  // ── 区域 / 时代带 ──
  createZoneFromPair: (aId: string, bId: string) => Promise<void>;
  patchZone: (id: string, patch: Partial<OutlineZoneDTO>) => Promise<void>;
  deleteZone: (id: string) => Promise<void>;
  addEraNextTo: (eraId: string | null, before: boolean) => Promise<string | null>;
  /** 时间条空白右键：按点击列新增（默认 2 格，随后就地改名）；span 可指定额外跨度 */
  addEraAt: (slot: number, span?: number) => Promise<string | null>;
  patchEra: (id: string, patch: Partial<OutlineEraDTO>) => Promise<void>;
  deleteEra: (id: string) => Promise<void>;

  // ── 整理 / 撤销 / 拖拽 ──
  tidy: () => void;
  /** 最近一次整理净移动的事件 id（store 自持 2s 后置 null 熄灭画布闪光） */
  readonly tidyFlash: { ids: string[]; token: number } | null;
  undo: () => void;
  pushUndo: () => void;
  /** Enter：请求右栏聚焦选中事件的正文 */
  focusEventBody: () => void;
  startDrag: (eventId: string, clientX: number, clientY: number) => void;
  updateDragTarget: (target: DropTarget | null) => void;
  /** 指针进/出待归类托盘（拖拽期间） */
  setDragTrayHint: (on: boolean) => void;
  finishDrag: (commit: boolean) => Promise<void>;
  /** 命中判定（与高亮同源：组件的高亮 overlay 也调这里）。
   *  行高 / 列宽随同槽堆叠深度变化，因此传入渲染层算好的行带（横向）或
   *  列带（纵向）而不是统一行距 / 列距。 */
  hitTest: (
    x: number,
    y: number,
    slotsTop: number,
    bands: readonly LaneBand[] | readonly ColBand[],
    rowPitch?: number,
  ) => DropTarget | null;
}

/**
 * 切片签名：每个域返回 `OutlineState` 的一个子集
 *
 * 用 `StateCreator` 而不是裸函数，`set` / `get` / `api` 的类型与组装时一致，
 * 切片里可以直接 `get().patchEvent(...)` 跨域调用，切分不改任何调用语义。
 */
export type OutlineSlice<T> = StateCreator<OutlineState, [], [], T>;
