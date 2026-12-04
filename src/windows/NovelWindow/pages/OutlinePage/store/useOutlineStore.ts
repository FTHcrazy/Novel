/**
 * 大纲工作台状态（outline-plan-spec v7.1 §17 B4，独立 Zustand store）
 *
 * 一功能模块一 store（AGENTS §6.2）：六表数据 + 撤销栈 + 选中态 + 拖拽会话
 * 全在这里收口——拖拽落格、era 自适应、一键整理都是「多个 effect 互相驱动」
 * 的高发区，散在组件里必然复现闭包陷阱（判据见 §6.2）。
 *
 * 撤销栈（§8.11）：深度快照、上限 50 步、满丢最旧；恢复 = 内存整体还原 +
 * `bulkSave` 单事务落库（不存在「撤销了一半」）。
 *
 * 本文件只做**组装**（AGENTS §6.2.2 单文件上限）：状态形状见 `outline-types`，
 * 反馈桥 / 落库出口 / 变换小工具见 `outline-support`，六个域切片见 `slices/`。
 * 新增动作请放进对应域切片，别在这里堆 —— 体量守卫钉着这个文件的行数。
 */
import { create } from "zustand";
import type {
  OutlineEventDTO,
  OutlineEraDTO,
} from "@/shared/types/electron";
import { compactEras, looseEvents } from "@/shared/novel/outline";
import type { OutlineState } from "./outline-types";
import { asChain, asEraRange, PLACEHOLDER_ERA_ID, invalidateLoadSeq } from "./outline-support";
import { createViewSlice } from "./slices/view-slice";
import { createProjectSlice } from "./slices/project-slice";
import { createEventSlice } from "./slices/event-slice";
import { createCastSlice } from "./slices/cast-slice";
import { createZoneEraSlice } from "./slices/zone-era-slice";
import { createTidyDragSlice } from "./slices/tidy-drag-slice";

export type { OutlineMode, OutlineDir } from "./outline-types";
export {
  bindOutlineFeedback,
  PLACEHOLDER_ERA_ID,
  ZONE_COLOR_SLOTS,
} from "./outline-support";

export const useOutlineStore = create<OutlineState>((set, get, api) => ({
  project: null,
  lanes: [],
  events: [],
  entities: [],
  casts: [],
  zones: [],
  eras: [],
  chapterRefs: {},
  loading: false,

  mode: "axis",
  dir: "h",
  query: "",
  selEventId: null,
  selEntityId: null,
  zoneArm: null,
  drag: null,
  undoStack: [],
  bodyFocusToken: 0,
  zoom: 1,
  tidyFlash: null,
  scrollRequest: null,

  ...createViewSlice(set, get, api),
  ...createProjectSlice(set, get, api),
  ...createEventSlice(set, get, api),
  ...createCastSlice(set, get, api),
  ...createZoneEraSlice(set, get, api),
  ...createTidyDragSlice(set, get, api),
}));

/** 测试隔离用 */
export function resetOutlineStore(): void {
  invalidateLoadSeq(); // 作废在途装载，避免上一个用例的迟到结果污染本用例
  useOutlineStore.setState({
    project: null,
    lanes: [],
    events: [],
    entities: [],
    casts: [],
    zones: [],
    eras: [],
    chapterRefs: {},
    loading: false,
    mode: "axis",
    dir: "h",
    query: "",
    selEventId: null,
    selEntityId: null,
    zoneArm: null,
    drag: null,
    undoStack: [],
    bodyFocusToken: 0,
    zoom: 1,
  });
}

/** 托盘事件数（空态文案用） */
export function trayCount(events: readonly OutlineEventDTO[]): number {
  return looseEvents(events.map(asChain)).length;
}

/** 全局槽号上限（画布宽 / 时代 rail 长度） */
export function maxSlotOf(events: readonly OutlineEventDTO[]): number {
  return events.reduce(
    (max, event) => (event.laneId ? Math.max(max, event.slot) : max),
    0,
  );
}

/** 收拢后的 era 视图（渲染层直接画，不再自己算）。
 *  占位段（FR-15a）必须对渲染层可见：空画布上它是「第一段」，改名即转正；
 *  这里只在有真实段时才把占位滤掉——之前全程过滤，导致空画布时间线带恒空、
 *  计数恒显「0 段」，作者永远看不到可以双击改名的起点。 */
export function compactedEras(eras: readonly OutlineEraDTO[]): OutlineEraDTO[] {
  const real = eras.filter((era) => era.id !== PLACEHOLDER_ERA_ID);
  if (real.length === 0) {
    const placeholder = eras.find((era) => era.id === PLACEHOLDER_ERA_ID);
    return placeholder ? [placeholder] : [];
  }
  return compactEras(real.map(asEraRange))
    .map((range) => {
      const era = real.find((item) => item.id === range.id);
      return era
        ? { ...era, fromSlot: range.fromSlot, toSlot: range.toSlot }
        : era;
    })
    .filter((era): era is OutlineEraDTO => era !== undefined);
}