/**
 * 扇形锚点分配单测（实机反馈「关系线缠绕」的几何修复）
 *
 * 只钉行为：同一节点的多条边必须拿到**互不相同**的 shift（错开），
 * 单条边回中点（0），方位角顺序决定 shift 单调。
 */
import { describe, expect, it } from "vitest";
import { computeEdgeAnchorShifts } from "./anchor-shifts";

describe("computeEdgeAnchorShifts", () => {
  it("单条边两端都是 0（回边中点）", () => {
    const positions = new Map([
      ["a", { x: 0, y: 0 }],
      ["b", { x: 100, y: 0 }],
    ]);
    const shifts = computeEdgeAnchorShifts(
      [{ id: "e1", source: "a", target: "b" }],
      positions,
    );
    expect(shifts.get("e1")).toEqual({ sourceShift: 0, targetShift: 0, labelT: 0.5 });
  });

  it("同一节点上的多条边 shift 互不相同（扇形错开）", () => {
    // hub 连向三个方向的节点
    const positions = new Map([
      ["hub", { x: 0, y: 0 }],
      ["r", { x: 200, y: 0 }],
      ["d", { x: 0, y: 200 }],
      ["l", { x: -200, y: 0 }],
    ]);
    const edges = [
      { id: "e-r", source: "hub", target: "r" },
      { id: "e-d", source: "hub", target: "d" },
      { id: "e-l", source: "hub", target: "l" },
    ];
    const shifts = computeEdgeAnchorShifts(edges, positions);
    const hubShifts = edges.map((edge) => shifts.get(edge.id)!.sourceShift);
    expect(new Set(hubShifts).size).toBe(3);
    // 方位角排序：右(0) < 下(π/2) < 左(π) → shift 单调递增
    expect(hubShifts[0]).toBeLessThan(hubShifts[1]!);
    expect(hubShifts[1]!).toBeLessThan(hubShifts[2]!);
  });

  it("两端独立分配：target 节点用自己的方位角序", () => {
    const positions = new Map([
      ["a", { x: 0, y: 0 }],
      ["b", { x: 100, y: 0 }],
      ["c", { x: 200, y: 0 }],
    ]);
    const edges = [
      { id: "e1", source: "a", target: "b" },
      { id: "e2", source: "c", target: "b" },
    ];
    const shifts = computeEdgeAnchorShifts(edges, positions);
    // b 有两条入边：从 a 来（角 π）与从 c 来（角 0），错开且互不相同
    const bShifts = [
      shifts.get("e1")!.targetShift,
      shifts.get("e2")!.targetShift,
    ];
    expect(bShifts[0]).not.toBe(bShifts[1]);
  });

  it("坐标缺失时不抛异常，回退原点", () => {
    const shifts = computeEdgeAnchorShifts(
      [{ id: "e1", source: "ghost-a", target: "ghost-b" }],
      new Map(),
    );
    expect(shifts.get("e1")).toEqual({ sourceShift: 0, targetShift: 0, labelT: 0.5 });
  });

  it("同一节点扇出多条边：标注位置按角度序前后错开，不再全挤在中点", () => {
    const positions = new Map([
      ["hub", { x: 0, y: 0 }],
      ["up", { x: 300, y: -60 }],
      ["down", { x: 300, y: 80 }],
    ]);
    const edges = [
      { id: "e-up", source: "hub", target: "up" },
      { id: "e-down", source: "hub", target: "down" },
    ];
    const shifts = computeEdgeAnchorShifts(edges, positions);
    const up = shifts.get("e-up")!.labelT;
    const down = shifts.get("e-down")!.labelT;
    // 角度序：上(-0.2rad) < 下(0.26rad) → 先偏源头、后偏目标
    expect(up).toBeCloseTo(0.34, 5);
    expect(down).toBeCloseTo(0.66, 5);
    // 都留在曲线中段，不会被挪进卡片轮廓里
    for (const t of [up, down]) {
      expect(t).toBeGreaterThan(0.2);
      expect(t).toBeLessThan(0.8);
    }
  });

  it("只有入边的节点不改标注位置：独生子出边仍在中点", () => {
    const positions = new Map([
      ["a", { x: 0, y: 0 }],
      ["b", { x: 100, y: 0 }],
      ["c", { x: 100, y: 100 }],
    ]);
    // a→b 是唯一出边；c→b 只是入边，不该把 a→b 的 labelT 推出中点
    const shifts = computeEdgeAnchorShifts(
      [
        { id: "e1", source: "a", target: "b" },
        { id: "e2", source: "c", target: "b" },
      ],
      positions,
    );
    expect(shifts.get("e1")!.labelT).toBe(0.5);
  });
});
