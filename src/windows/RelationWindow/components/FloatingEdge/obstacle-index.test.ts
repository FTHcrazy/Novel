/**
 * 障碍索引单测（审阅 P1-14）：一次建表，多条边共用
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  buildObstacleIndex,
  obstaclesBetween,
  publishObstacles,
  queryObstacles,
  resetObstacles,
} from "./obstacle-index";

const node = (id: string, x: number, y: number, width = 180, height = 60) => ({
  id,
  x,
  y,
  width,
  height,
});

beforeEach(resetObstacles);

describe("buildObstacleIndex / queryObstacles", () => {
  it("按包围盒取回命中的卡，尺寸为 0 的卡不进索引", () => {
    const index = buildObstacleIndex([
      node("a", 0, 0),
      node("b", 500, 0),
      { ...node("c", 0, 0), width: 0 },
    ]);
    expect(index.size).toBe(2);
    const hits = queryObstacles(index, { minX: -10, minY: -10, maxX: 200, maxY: 80 });
    expect(hits.map((rect) => rect.x)).toEqual([0]);
  });

  it("跨格的卡只返回一次（多格命中要去重）", () => {
    // 宽卡横跨三个网格（cell 默认 240）
    const index = buildObstacleIndex([node("wide", 100, 0, 600, 60)]);
    const hits = queryObstacles(index, { minX: 0, minY: 0, maxX: 700, maxY: 60 });
    expect(hits).toHaveLength(1);
  });

  it("exclude 里的端点不当作障碍", () => {
    const index = buildObstacleIndex([node("a", 0, 0), node("b", 100, 0)]);
    const hits = queryObstacles(index, { minX: 0, minY: 0, maxX: 300, maxY: 80 }, ["a"]);
    expect(hits).toHaveLength(1);
    expect(hits[0].x).toBe(100);
  });

  it("空索引查询直接返回空（首帧不分配）", () => {
    expect(queryObstacles(buildObstacleIndex([]), { minX: 0, minY: 0, maxX: 9, maxY: 9 })).toEqual(
      [],
    );
    expect(obstaclesBetween({ minX: 0, minY: 0, maxX: 9, maxY: 9 }, "a", "b")).toEqual([]);
  });
});

describe("publishObstacles / obstaclesBetween", () => {
  it("发布后全体边查同一份索引，端点自动排除", () => {
    publishObstacles([node("a", 0, 0), node("middle", 200, 0), node("b", 400, 0)]);
    const hits = obstaclesBetween({ minX: 0, minY: 0, maxX: 500, maxY: 80 }, "a", "b");
    expect(hits).toHaveLength(1);
    expect(hits[0].x).toBe(200);
  });

  it("重新发布会整份替换（拖完卡不会用到旧坐标）", () => {
    publishObstacles([node("middle", 200, 0)]);
    publishObstacles([node("middle", 900, 0)]);
    expect(obstaclesBetween({ minX: 0, minY: 0, maxX: 500, maxY: 80 }, "a", "b")).toEqual([]);
    expect(
      obstaclesBetween({ minX: 800, minY: 0, maxX: 1200, maxY: 80 }, "a", "b")[0].x,
    ).toBe(900);
  });
});
