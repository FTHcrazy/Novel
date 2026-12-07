/**
 * 画布视口测量（虚拟化输入）
 *
 * 滚动容器是 `.ol-axis`（overflow:auto），画布通过 `transform: scale` 缩放，
 * 因此 scrollLeft / clientWidth 都是**屏幕像素**，÷zoom 才回到画布自然坐标
 * ——换算口径统一在 axis-scale.ts（评审 P2-18），这里只负责「何时重测」。
 *
 * 只在滚动位移超过阈值时才 setState：滚动事件本身每帧都来，但可见区间
 * 变化 8 列（约 2000px）才需要重算一次，避免滚动时每帧重渲染画布。
 */
import { useEffect, useRef, useState, type RefObject } from "react";
import {
  VIEWPORT_PAD_X,
  VIEWPORT_PAD_Y,
  toCanvasViewport,
  type AxisViewport,
} from "./axis-scale";

export { VIEWPORT_PAD_X, VIEWPORT_PAD_Y };
export type { AxisViewport };

const EMPTY: AxisViewport = { x: 0, y: 0, w: 0, h: 0 };

/** 位移多少自然像素才重算区间（远小于 overscan 覆盖的宽度） */
const STEP_THRESHOLD = 120;

export function useAxisViewport(
  ref: RefObject<HTMLElement | null>,
  zoom: number,
  resetKey: string,
): AxisViewport {
  const [viewport, setViewport] = useState<AxisViewport>(EMPTY);
  const frame = useRef(0);
  const last = useRef<AxisViewport>(EMPTY);

  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;

    const read = (): AxisViewport => toCanvasViewport(node, zoom);

    const flush = (): void => {
      frame.current = 0;
      const next = read();
      const prev = last.current;
      const moved =
        Math.abs(next.x - prev.x) >= STEP_THRESHOLD ||
        Math.abs(next.y - prev.y) >= STEP_THRESHOLD ||
        Math.abs(next.w - prev.w) >= 1 ||
        Math.abs(next.h - prev.h) >= 1;
      if (!moved) return;
      last.current = next;
      setViewport(next);
    };

    const schedule = (): void => {
      if (frame.current !== 0) return;
      frame.current = window.requestAnimationFrame(flush);
    };

    flush(); // 首帧立即测量，避免先渲染全量再收敛
    node.addEventListener("scroll", schedule, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(node);
    window.addEventListener("resize", schedule);
    return () => {
      if (frame.current !== 0) window.cancelAnimationFrame(frame.current);
      frame.current = 0;
      last.current = EMPTY;
      node.removeEventListener("scroll", schedule);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [ref, zoom, resetKey]);

  return viewport;
}
