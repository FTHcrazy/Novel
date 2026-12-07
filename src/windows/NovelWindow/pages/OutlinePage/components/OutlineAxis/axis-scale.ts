/**
 * 画布缩放换算的唯一产地（评审 P2-18）
 *
 * 缩放口径散落过四个文件：`index.tsx` 的 `(clientX - rect.left) / zoom`、
 * `use-axis-gestures` 重复三份、`FloatLayer` 的位移除 zoom、`use-viewport`
 * 的 scrollLeft ÷zoom，再加 JSX 里乘法撑滚动范围。每换一种缩放实现就要把
 * 这些点同时改对，漏一处就是「点不中卡 / 拖拽错位 / 滚不到底」。
 *
 * 统一口径（**布局尺寸 = 自然尺寸，视觉尺寸靠 sizer 占位撑出**）：
 * - 画布内几何全部是自然坐标（STEP / rowPitch 的自然 px），与缩放无关；
 * - `getBoundingClientRect()` 与 clientX/Y 都是视觉像素 → ÷zoom 回到自然；
 * - 滚动容器的 scrollLeft / clientWidth 也是视觉像素 → ÷zoom 回到自然；
 * - 画布元素的 offsetWidth / offsetHeight 是**布局**尺寸（不受 transform 影响），
 *   因此实测卡高、浮卡宽度天然是自然坐标，不需要再除 zoom；
 * - 滚动范围由外层 sizer 按「自然尺寸 × zoom」撑出（CSS 用 `--ol-*` 变量算）。
 */
import type { CSSProperties } from "react";

/** 视口左上角与尺寸（画布自然坐标） */
export interface AxisViewport {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 滚动容器的原始读数（视觉像素） */
export interface ScrollRead {
  scrollLeft: number;
  scrollTop: number;
  clientWidth: number;
  clientHeight: number;
}

/** 内容原点相对滚动容器内边距的偏移（与 index.scss 的 .ol-axis padding 同步） */
export const VIEWPORT_PAD_X = 20;
export const VIEWPORT_PAD_Y = 16;

/** 缩放系数兜底：0 / 负数一律当 1，避免除零把坐标算成 Infinity */
export const zoomOf = (zoom: number): number => (zoom > 0 ? zoom : 1);

/** 屏幕坐标 → 画布自然坐标 */
export function toCanvasPoint(
  clientX: number,
  clientY: number,
  origin: { left: number; top: number },
  zoom: number,
): { x: number; y: number } {
  const z = zoomOf(zoom);
  return { x: (clientX - origin.left) / z, y: (clientY - origin.top) / z };
}

/** 屏幕位移 → 画布自然位移（拖拽跟手、吸附步长换算用） */
export function toCanvasDelta(
  dx: number,
  dy: number,
  zoom: number,
): { x: number; y: number } {
  const z = zoomOf(zoom);
  return { x: dx / z, y: dy / z };
}

/** 滚动容器读数 → 可见视口（画布自然坐标） */
export function toCanvasViewport(
  read: ScrollRead,
  zoom: number,
): AxisViewport {
  const z = zoomOf(zoom);
  return {
    x: (read.scrollLeft - VIEWPORT_PAD_X) / z,
    y: (read.scrollTop - VIEWPORT_PAD_Y) / z,
    w: read.clientWidth / z,
    h: read.clientHeight / z,
  };
}

/**
 * 把自然坐标上的一个点对到滚动视口中心，返回需要的 scrollLeft / scrollTop。
 * 滚动条读数是视觉像素，所以要「自然 × zoom」再加内边距偏移。
 */
export function scrollForCenter(
  point: { x: number; y: number },
  read: { clientWidth: number; clientHeight: number },
  zoom: number,
): { left: number; top: number } {
  const z = zoomOf(zoom);
  return {
    left: point.x * z + VIEWPORT_PAD_X - read.clientWidth / 2,
    top: point.y * z + VIEWPORT_PAD_Y - read.clientHeight / 2,
  };
}

/**
 * 缩放容器（sizer）的 inline 变量。
 *
 * sizer 自身参与布局、尺寸 = 自然尺寸 × zoom（CSS 用 `max(100%, …)` 兜住
 * 「内容比视口窄」的情形）；画布本体绝对定位在其中、`transform: scale()`
 * 缩放，布局尺寸仍是自然尺寸 —— 于是卡高、连线、命中全部可以按自然坐标写。
 */
export function sizerStyle(
  width: number,
  height: number,
  zoom: number,
): CSSProperties {
  return {
    "--ol-zoom": zoomOf(zoom),
    "--ol-w": `${width}px`,
    "--ol-h": `${height}px`,
  } as CSSProperties;
}
