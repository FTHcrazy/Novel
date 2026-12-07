/**
 * 缩放换算纯函数（评审 P2-18）：屏幕 ↔ 自然坐标的口径只在这里定义，
 * 四处于是一套数。
 */
import { describe, expect, it } from "vitest";
import {
  VIEWPORT_PAD_X,
  VIEWPORT_PAD_Y,
  scrollForCenter,
  sizerStyle,
  toCanvasPoint,
  toCanvasViewport,
  zoomOf,
} from "./axis-scale";

describe("toCanvasPoint：屏幕坐标 → 画布自然坐标", () => {
  it("缩放 2 倍时，屏幕位移要减半才是自然位移", () => {
    const origin = { left: 100, top: 40 };
    expect(toCanvasPoint(300, 240, origin, 2)).toEqual({ x: 100, y: 100 });
    expect(toCanvasPoint(300, 240, origin, 1)).toEqual({ x: 200, y: 200 });
    expect(toCanvasPoint(300, 240, origin, 0.5)).toEqual({ x: 400, y: 400 });
  });

  it("缩放系数异常（0 / 负数）退回 1，不产出 Infinity", () => {
    expect(zoomOf(0)).toBe(1);
    expect(zoomOf(-2)).toBe(1);
    const point = toCanvasPoint(150, 60, { left: 50, top: 10 }, 0);
    expect(point).toEqual({ x: 100, y: 50 });
  });
});

describe("toCanvasViewport：滚动读数 → 可见视口", () => {
  it("滚动量先扣内边距偏移，再按缩放回到自然坐标", () => {
    const read = {
      scrollLeft: VIEWPORT_PAD_X + 400,
      scrollTop: VIEWPORT_PAD_Y + 200,
      clientWidth: 800,
      clientHeight: 600,
    };
    expect(toCanvasViewport(read, 2)).toEqual({
      x: 200,
      y: 100,
      w: 400,
      h: 300,
    });
  });
});

describe("scrollForCenter：把自然点对到视口中心", () => {
  it("与 toCanvasViewport 互逆（点落在视口正中）", () => {
    const scroll = scrollForCenter(
      { x: 1000, y: 500 },
      { clientWidth: 800, clientHeight: 600 },
      1.5,
    );
    const viewport = toCanvasViewport(
      {
        scrollLeft: scroll.left,
        scrollTop: scroll.top,
        clientWidth: 800,
        clientHeight: 600,
      },
      1.5,
    );
    expect(viewport.x + viewport.w / 2).toBeCloseTo(1000);
    expect(viewport.y + viewport.h / 2).toBeCloseTo(500);
  });
});

describe("sizerStyle：滚动占位只认自然尺寸 × zoom", () => {
  it("输出缩放与两个自然尺寸变量", () => {
    expect(sizerStyle(2400, 900, 1.25)).toMatchObject({
      "--ol-zoom": 1.25,
      "--ol-w": "2400px",
      "--ol-h": "900px",
    });
  });
});
