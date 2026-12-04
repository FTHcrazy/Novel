/**
 * 画布虚拟化区间单测（outline-plan-spec §12.1 视口 ±10 列）
 *
 * 关注三件事：
 * 1. 首个视口（scroll=0）要覆盖从 0 开始的若干格，不能把首屏裁掉；
 * 2. 滚动到中段时区间跟着平移，且带 overscan 容差；
 * 3. 视口尺寸未知（首帧 / jsdom）时退化为「全可见」，绝不空画布。
 */
import { describe, expect, it } from "vitest";
import { rangeOfSlots, rangeOfSpans, within } from "./virtual-range";

describe("rangeOfSlots：等距格子的可见区间", () => {
  it("scroll=0 时从第 0 格开始（from 不为负）", () => {
    const range = rangeOfSlots({ scroll: 0, size: 1200, origin: 108, pitch: 252 });
    expect(range.from).toBe(0);
    // 108 + 1200 = 1308 → 第 4.76 格，overscan 8 → 至少覆盖到 12
    expect(range.to).toBeGreaterThanOrEqual(4);
    expect(range.to).toBeLessThanOrEqual(14);
  });

  it("滚动到 100 格附近时区间跟着平移", () => {
    const range = rangeOfSlots({
      scroll: 108 + 100 * 252,
      size: 1200,
      origin: 108,
      pitch: 252,
    });
    expect(range.from).toBeLessThanOrEqual(100);
    expect(range.to).toBeGreaterThanOrEqual(104);
  });

  it("视口尺寸为 0 时退化为全可见（不裁首屏）", () => {
    const range = rangeOfSlots({ scroll: 0, size: 0, origin: 108, pitch: 252 });
    expect(range.from).toBe(0);
    expect(range.to).toBe(Number.POSITIVE_INFINITY);
  });

  it("overscan 为 0 时区间紧贴视口", () => {
    const range = rangeOfSlots({
      scroll: 108 + 10 * 252,
      size: 252,
      origin: 108,
      pitch: 252,
      overscan: 0,
    });
    expect(range).toEqual({ from: 10, to: 11 });
  });
});

describe("rangeOfSpans：变高段落的可见区间", () => {
  const spans = [
    { start: 56, length: 240 },
    { start: 296, length: 240 },
    { start: 536, length: 400 },
  ];

  it("只覆盖与视口相交的段落", () => {
    const range = rangeOfSpans({ spans, scroll: 300, size: 260, overscan: 0 });
    expect(range).toEqual({ from: 1, to: 2 });
  });

  it("首屏（scroll=0）不裁掉第一段", () => {
    const range = rangeOfSpans({ spans, scroll: 0, size: 200, overscan: 0 });
    expect(range.from).toBe(0);
    expect(range.to).toBe(0);
  });

  it("落在所有段落之外的空白时贴住最近一段", () => {
    const range = rangeOfSpans({ spans, scroll: -400, size: 200, overscan: 0 });
    expect(range).toEqual({ from: 0, to: 0 });
    const tail = rangeOfSpans({ spans, scroll: 4000, size: 200, overscan: 0 });
    expect(tail).toEqual({ from: 2, to: 2 });
  });

  it("尺寸未知时全可见", () => {
    expect(rangeOfSpans({ spans, scroll: 0, size: 0 })).toEqual({
      from: 0,
      to: spans.length - 1,
    });
  });
});

describe("within：下标判定", () => {
  it("闭区间，且支持 Infinity 上界", () => {
    expect(within({ from: 2, to: 5 }, 2)).toBe(true);
    expect(within({ from: 2, to: 5 }, 6)).toBe(false);
    expect(within({ from: 2, to: Number.POSITIVE_INFINITY }, 999)).toBe(true);
  });
});
