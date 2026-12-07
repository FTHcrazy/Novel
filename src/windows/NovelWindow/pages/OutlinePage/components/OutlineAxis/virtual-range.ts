/**
 * 画布虚拟化的可见区间计算（纯函数，可直接单测）
 *
 * 为什么需要：大纲画布此前无条件渲染全部事件卡（`events.filter(...).map(renderCard)`），
 * 500 事件 ≈ 1.5 万 DOM 节点 + 500 个 antd Popover，进入画布与任何一次重渲染都要
 * 付这笔固定成本（outline-plan-spec §12.1 / §15 要求视口 ±10 列虚拟化）。
 *
 * 输入一律是**画布自然坐标**（不含缩放）：调用方先把 scrollLeft / clientWidth
 * 按 axis-scale 的口径换成自然坐标再传进来，区间计算本身不知道缩放的存在。
 */

/** 一维可见下标区间（闭区间；to 不设上限，越界由调用方裁剪） */
export interface IndexRange {
  from: number;
  to: number;
}

/**
 * 等距格子的可见下标（横向 = 槽列，纵向 = 槽行）。
 *
 * @param scroll 视口在该轴上的起点（自然坐标）
 * @param size   视口在该轴上的尺寸（自然坐标）
 * @param origin 第 0 格在该轴上的起点
 * @param pitch  格距
 * @param overscan 额外保留的格数（滚动容差，避免边缘卡片在滚动时闪现）
 *
 * 视口尺寸为 0 时（首帧未测量 / jsdom）返回「全可见」——此时宁可多渲染，
 * 也不要让画布空着，测量完成后立刻收敛。
 */
export function rangeOfSlots(input: {
  scroll: number;
  size: number;
  origin: number;
  pitch: number;
  overscan?: number;
}): IndexRange {
  const { scroll, size, origin, pitch, overscan = 8 } = input;
  if (size <= 0 || pitch <= 0) return { from: 0, to: Number.POSITIVE_INFINITY };
  const from = Math.floor((scroll - origin) / pitch) - overscan;
  const to = Math.ceil((scroll + size - origin) / pitch) + overscan;
  return { from: Math.max(0, from), to };
}

/**
 * 变长段落（泳道行带 / 纵向列带）的可见下标。
 *
 * 行高随同槽堆叠深度变化、列宽随列内堆叠深度变化，所以不能按固定步距算，
 * 只能按段落的 [start, start+length) 与视口求交。
 */
export function rangeOfSpans(input: {
  spans: readonly { start: number; length: number }[];
  scroll: number;
  size: number;
  overscan?: number;
}): IndexRange {
  const { spans, scroll, size, overscan = 1 } = input;
  if (spans.length === 0) return { from: 0, to: -1 };
  if (size <= 0) return { from: 0, to: spans.length - 1 };

  const end = scroll + size;
  let first = -1;
  let last = -1;
  for (let index = 0; index < spans.length; index += 1) {
    const span = spans[index];
    if (span.start + span.length < scroll || span.start > end) continue;
    if (first < 0) first = index;
    last = index;
  }
  // 视口落在所有段落之外（滚动到画布尾部空白 / 首帧）：贴住最近的一段，
  // 否则整块画布会一张卡都不画。
  if (first < 0) {
    first = scroll < spans[0].start ? 0 : spans.length - 1;
    last = first;
  }
  return {
    from: Math.max(0, first - overscan),
    to: Math.min(spans.length - 1, last + overscan),
  };
}

/** 下标是否落在区间内（to 可为 Infinity） */
export function within(range: IndexRange, value: number): boolean {
  return value >= range.from && value <= range.to;
}
