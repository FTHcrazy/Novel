/**
 * 卡矩形网格索引：分桶 / 查询 / 去重（评审 P2-11）
 *
 * 断言围绕两件事：格外的卡查不出来（省掉的就是这部分比较），格内的卡
 * 一条不漏（漏了会画穿卡片），跨多格的卡只返回一次。
 */
import { describe, expect, it } from "vitest";
import { boxFromRect } from "./links";
import { boxesInRect, buildBoxGrid } from "./spatial";

const box = (x: number, y: number, w = 100, h = 100) => boxFromRect({ x, y, w, h });

describe("buildBoxGrid / boxesInRect", () => {
  it("查询只返回包围盒覆盖格里的卡，远处卡不参与", () => {
    const near = box(10, 10);
    const far = box(2000, 2000);
    const grid = buildBoxGrid([near, far], 256);

    const hits = boxesInRect(grid, { left: 0, top: 0, right: 300, bottom: 300 });
    expect(hits).toContain(near);
    expect(hits).not.toContain(far);
  });

  it("横跨多格的卡只返回一次", () => {
    const wide = box(0, 0, 900, 100); // 跨 4 格
    const grid = buildBoxGrid([wide], 256);
    expect(boxesInRect(grid, { left: 0, top: 0, right: 1000, bottom: 100 })).toEqual([
      wide,
    ]);
  });

  it("空索引 / 空矩形不出错", () => {
    const grid = buildBoxGrid([], 256);
    expect(boxesInRect(grid, { left: 0, top: 0, right: 10, bottom: 10 })).toEqual([]);
  });

  it("坐标异常（Infinity）退回全量，不画错线", () => {
    const a = box(0, 0);
    const b = box(5000, 5000);
    const grid = buildBoxGrid([a, b], 256);
    const hits = boxesInRect(grid, {
      left: Number.NEGATIVE_INFINITY,
      top: Number.NEGATIVE_INFINITY,
      right: Number.POSITIVE_INFINITY,
      bottom: Number.POSITIVE_INFINITY,
    });
    expect(hits).toHaveLength(2);
  });

  it("格宽为 0 时按 256 兜底，不会死循环", () => {
    const a = box(10, 10);
    const grid = buildBoxGrid([a], 0);
    expect(grid.cell).toBe(256);
    expect(
      boxesInRect(grid, { left: 0, top: 0, right: 200, bottom: 200 }),
    ).toEqual([a]);
  });
});
