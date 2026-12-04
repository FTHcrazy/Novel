/**
 * 视图状态切片（模式 / 方向 / 搜索 / 缩放 / 选中）
 *
 * 从 useOutlineStore 拆出（AGENTS §6.2.2）：一个域一个切片文件，组装见
 * `../useOutlineStore.ts`。切片只认 `set` / `get`，不 import store 实例。
 */


import type { OutlineState, OutlineSlice } from "../outline-types";

export type ViewSlice = Pick<
  OutlineState,
  | "setMode"
  | "setDir"
  | "setQuery"
  | "setZoom"
  | "selectEvent"
  | "selectEntity"
  | "armZone"
>;

export const createViewSlice: OutlineSlice<ViewSlice> = (set) => ({
  setMode: (mode) => set({ mode }),
  setDir: (dir) => set({ dir }),
  setQuery: (query) => set({ query }),
  setZoom: (zoom) => set({ zoom: Math.min(2, Math.max(0.5, zoom)) }),
  selectEvent: (id) => set({ selEventId: id, selEntityId: null }),
  selectEntity: (id) => set({ selEntityId: id }),
  armZone: (eventId) => set({ zoneArm: eventId }),
});

