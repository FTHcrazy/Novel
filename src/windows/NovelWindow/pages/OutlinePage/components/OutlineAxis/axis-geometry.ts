/**
 * 画布几何常量与取色（渲染、虚拟化、命中三处共用一套数字）
 *
 * 从 OutlineAxis 拆出（AGENTS §6.2.2）：常量与取色函数与组件生命周期无关，
 * 单独成文件后画布组件只保留编排逻辑，数值口径也更好校对。
 */
import {
  V_COL_W,
  V_COL_GAP,
  V_GUTTER,
  type ChainEvent,
} from "@/shared/novel/outline";
import type {
  OutlineCastDTO,
  OutlineEventDTO,
  OutlineZoneDTO,
} from "@/shared/types/electron";
import type { CardActions } from "../EventCard";

export const asChain = (event: OutlineEventDTO): ChainEvent => ({
  id: event.id,
  laneId: event.laneId,
  slot: event.slot,
  sort: event.sort,
  breakBefore: event.breakBefore,
});

// 横向行带：行内上留白（区域 / 时代标签位）+ 卡 + 下留白；行高随堆叠深度变化
export const LANES_TOP = 56; // 时间线带 44 + 12 间隙
export const STRIP_H = 44;
export const V_SLOTS_TOP = 92; // 纵向：列头 36 + 区域标签留白 56
/** 纵向行槽内距（设计稿 .v-slot padding-top:12）：卡片不贴行槽上沿 */
export const V_SLOT_PAD = 12;
/** 纵向时间线 rail 宽度（与 index.scss 的 .ol-vrail width 同步）：
 *  缩放占位层要按「rail + 间隙 + 列区」算画布自然宽，才能撑出滚动范围 */
export const V_RAIL_W = 112;
/** 纵向 rail 与首列之间的留白（与 index.scss 的 .ol-vwrap gap 同步） */
export const V_RAIL_GAP = 48;

/** 纵向列左缘兜底：列带缺失时退回常量列距（实际列位见组件内的 colX——
 *  列宽随堆叠深度自适应后，列左缘只能由渲染层算出的列带给出） */
export const colXFallback = (laneIdx: number): number =>
  V_GUTTER + laneIdx * (V_COL_W + V_COL_GAP);
// 首帧兜底卡高：真实的 .ol-ev 高度由内容（两行摘要 + 出场区）撑出，min-height
// 150 只是下限。几何一旦按 150 写死，同槽第二张卡就会压住第一张、卡底也会戳出
// 行框——渲染后用实测值校正（见 measureCardHeight）。
export const CARD_H_FALLBACK = 172;

/** 无出场的卡共用同一个空数组：否则每次渲染都给每张卡新建 `[]`，memo 永远失效 */
export const EMPTY_CASTS: OutlineCastDTO[] = [];

/** 拖拽幽灵卡只做视觉：交互一律不接（避免拖影上还能点出菜单 / 改挂） */
export const NOOP_CARD_ACTIONS: CardActions = {
  onRemoveCast: () => undefined,
  onAddCast: () => undefined,
};

/** 区域嵌套：每层外框上移（横）/左扩（纵）的步长 = 标签页高 20 + 呼吸位 4 */
export const ZONE_NEST_STEP = 24;
/** 横向嵌套外框最多上移层数：再往上会压进时代带（行内上留白只有 58px） */
export const ZONE_NEST_MAX = 2;

export const ZONE_COLOR: Record<string, string> = {
  teal: "var(--app-accent-teal)",
  rose: "var(--app-accent-rose)",
  blue: "var(--app-accent-blue)",
  purple: "var(--app-accent-purple)",
  amber: "var(--app-accent-amber)",
  green: "var(--app-accent-green)",
  orange: "var(--app-accent-orange)",
};

export function zoneColor(zone: OutlineZoneDTO): string {
  return ZONE_COLOR[zone.colorSlot] ?? "var(--app-accent-teal)";
}

/**
 * 泳道色槽（设计稿 LANE_SLOTS）：数据里没有颜色字段，按排序后的序号取强调色。
 * 同一条泳道在横向标头、纵向列头、色点、轨道细线上用同一个 --lc，保证一致。
 */
export const LANE_SLOTS = [
  "blue",
  "rose",
  "amber",
  "teal",
  "purple",
  "green",
  "orange",
] as const;
export const laneColorOf = (index: number): string =>
  `var(--app-accent-${LANE_SLOTS[index % LANE_SLOTS.length]})`;
