/**
 * 浮动边几何单测（R27 / S3 连线优化）
 *
 * 只钉「行为」：两节点错位时，出点/入点必须落在彼此最近的那条边上，
 * 方向也要跟着对 —— 这样曲线才不会绕大回环。不断言内部用了哪个私有函数。
 */
import { Position } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import {
  buildFloatingEdgePath,
  edgePositionOf,
  getFloatingEdgeParams,
  intersectRectFromCenter,
  type NodeRect,
} from "./geometry";

describe("intersectRectFromCenter：中心连线与矩形边框的交点", () => {
  it("目标在正右方：交点落在右缘中点", () => {
    const from: NodeRect = { x: 0, y: 0, width: 100, height: 40 };
    const to: NodeRect = { x: 300, y: 0, width: 100, height: 40 };
    expect(intersectRectFromCenter(from, to)).toEqual({ x: 100, y: 20 });
  });

  it("目标在正上方：交点落在上缘中点", () => {
    const from: NodeRect = { x: 0, y: 100, width: 100, height: 40 };
    const to: NodeRect = { x: 0, y: 0, width: 100, height: 40 };
    expect(intersectRectFromCenter(from, to)).toEqual({ x: 50, y: 100 });
  });

  it("目标在正左方：交点落在左缘中点", () => {
    const from: NodeRect = { x: 0, y: 0, width: 100, height: 40 };
    const to: NodeRect = { x: -200, y: 0, width: 100, height: 40 };
    expect(intersectRectFromCenter(from, to)).toEqual({ x: 0, y: 20 });
  });

  it("目标在正下方：交点落在下缘中点", () => {
    const from: NodeRect = { x: 0, y: 0, width: 100, height: 40 };
    const to: NodeRect = { x: 0, y: 200, width: 100, height: 40 };
    expect(intersectRectFromCenter(from, to)).toEqual({ x: 50, y: 40 });
  });

  it("中心重合时退回右缘中点（不除零、不产出 NaN）", () => {
    const from: NodeRect = { x: 10, y: 10, width: 100, height: 40 };
    const to: NodeRect = { x: 10, y: 10, width: 100, height: 40 };
    expect(intersectRectFromCenter(from, to)).toEqual({ x: 110, y: 30 });
  });
});

describe("intersectRectFromCenter 的 shift：锚点沿边框滑动（扇形错位）", () => {
  const from: NodeRect = { x: 0, y: 0, width: 100, height: 40 };
  const to: NodeRect = { x: 300, y: 0, width: 100, height: 40 };

  it("shift=0 与原始行为一致（右缘中点）", () => {
    expect(intersectRectFromCenter(from, to, 0)).toEqual({ x: 100, y: 20 });
  });

  it("右缘交点随 shift 沿竖直方向滑（0.25 × 高 40 = 10px）", () => {
    expect(intersectRectFromCenter(from, to, 0.25)).toEqual({ x: 100, y: 30 });
    expect(intersectRectFromCenter(from, to, -0.25)).toEqual({ x: 100, y: 10 });
  });

  it("上下缘交点随 shift 沿水平方向滑", () => {
    const above: NodeRect = { x: 0, y: -200, width: 100, height: 40 };
    // 交点在上缘中点 (50, 0)；shift=0.25 → x += 0.25 × 100 = 25
    expect(intersectRectFromCenter(from, above, 0.25)).toEqual({ x: 75, y: 0 });
  });

  it("滑动被钳制在 ±40%：0.5 只滑 0.4 × 边长，不滑出角点", () => {
    // 钳制后 shift = 0.4 → y = 20 + 0.4 × 40 = 36（不是 40 的角点）
    expect(intersectRectFromCenter(from, to, 0.5)).toEqual({ x: 100, y: 36 });
  });

  it("shift 后的点仍在最近侧的边上（edgePositionOf 不变）", () => {
    const point = intersectRectFromCenter(from, to, 0.35);
    expect(edgePositionOf(from, point)).toBe(Position.Right);
  });
});

describe("edgePositionOf：点落在哪条边", () => {
  const rect: NodeRect = { x: 0, y: 0, width: 100, height: 40 };

  it("四边各自归位", () => {
    expect(edgePositionOf(rect, { x: 0, y: 20 })).toBe(Position.Left);
    expect(edgePositionOf(rect, { x: 100, y: 20 })).toBe(Position.Right);
    expect(edgePositionOf(rect, { x: 50, y: 0 })).toBe(Position.Top);
    expect(edgePositionOf(rect, { x: 50, y: 40 })).toBe(Position.Bottom);
  });

  it("角点按 左 > 右 > 上 > 下 兜底（不抛异常）", () => {
    expect(edgePositionOf(rect, { x: 0, y: 0 })).toBe(Position.Left);
  });
});

describe("getFloatingEdgeParams：两端最近侧 + 方向", () => {
  it("水平错位（右/左）：出点在右缘、入点在左缘", () => {
    const source: NodeRect = { x: 0, y: 0, width: 100, height: 40 };
    const target: NodeRect = { x: 300, y: 0, width: 100, height: 40 };

    const params = getFloatingEdgeParams(source, target);
    expect(params.sourcePos).toBe(Position.Right);
    expect(params.sx).toBe(100);
    expect(params.targetPos).toBe(Position.Left);
    expect(params.tx).toBe(300);
  });

  it("垂直错位（上/下）：出点在底、入点在顶", () => {
    const source: NodeRect = { x: 0, y: 0, width: 100, height: 40 };
    const target: NodeRect = { x: 0, y: 200, width: 100, height: 40 };

    const params = getFloatingEdgeParams(source, target);
    expect(params.sourcePos).toBe(Position.Bottom);
    expect(params.targetPos).toBe(Position.Top);
  });

  it("斜向错位取「最近侧」：宽扁节点朝右下的目标从底边出（而不是绕到右缘）", () => {
    // source 宽 100 高 40，target 在右下方 —— 纵向占比更近，线从底边自然出，
    // 这正是「不绕大回环」的关键：出点贴着两节点相向的最近边。
    const source: NodeRect = { x: 0, y: 0, width: 100, height: 40 };
    const target: NodeRect = { x: 300, y: 200, width: 100, height: 40 };

    const params = getFloatingEdgeParams(source, target);
    expect(params.sourcePos).toBe(Position.Bottom);
    expect(params.targetPos).toBe(Position.Top);
  });
});

describe("buildFloatingEdgePath：沿卡片外法线出线，短线不兜圈", () => {
  it("水平相邻：路径起于出点、止于入点，控制点沿外法线外扩", () => {
    const params = getFloatingEdgeParams(
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 300, y: 0, width: 100, height: 40 },
    );
    const { path, labelX, labelY } = buildFloatingEdgePath(params);
    // 距离 200 → 控制柄 70；右缘出 (100,20) → (170,20)，左缘入 (300,20) → (230,20)
    expect(path).toBe("M100,20 C170,20 230,20 300,20");
    expect(labelX).toBe(200);
    expect(labelY).toBe(20);
  });

  it("labelT 把标注沿曲线挪动：0.34 更靠源头、0.66 更靠目标", () => {
    const params = getFloatingEdgeParams(
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 300, y: 0, width: 100, height: 40 },
    );
    const early = buildFloatingEdgePath(params, [], 0.34);
    const late = buildFloatingEdgePath(params, [], 0.66);
    // 出点 100、入点 300：落在中点两侧，且各自都还在两点之间
    expect(early.labelX).toBeGreaterThan(100);
    expect(early.labelX).toBeLessThan(200);
    expect(late.labelX).toBeGreaterThan(200);
    expect(late.labelX).toBeLessThan(300);
    // 路径本身不受标注位置影响
    expect(early.path).toBe(late.path);
  });

  it("labelT 越界时钳制在 0.2~0.8，标注不会被推进卡片轮廓", () => {
    const params = getFloatingEdgeParams(
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 300, y: 0, width: 100, height: 40 },
    );
    expect(buildFloatingEdgePath(params, [], 0).labelX).toBe(
      buildFloatingEdgePath(params, [], 0.2).labelX,
    );
    expect(buildFloatingEdgePath(params, [], 1).labelX).toBe(
      buildFloatingEdgePath(params, [], 0.8).labelX,
    );
  });

  it("短边控制柄有下限但远小于距离，不会弓成回环", () => {
    const params = getFloatingEdgeParams(
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 140, y: 0, width: 100, height: 40 },
    );
    const { path } = buildFloatingEdgePath(params);
    // 距离 40 → 控制柄取到下限 24；两端控制点不会越过对方锚点
    expect(path).toBe("M100,20 C124,20 116,20 140,20");
  });

  it("垂直相邻：竖直方向出线，标签落在弧线中段", () => {
    const params = getFloatingEdgeParams(
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 0, y: 200, width: 100, height: 40 },
    );
    const { path, labelX, labelY } = buildFloatingEdgePath(params);
    // 距离 160 → 控制柄 56；底边出 (50,40) → (50,96)，顶边入 (50,200) → (50,144)
    expect(path).toBe("M50,40 C50,96 50,144 50,200");
    expect(labelX).toBe(50);
    expect(labelY).toBe(120);
  });

  it("两端卡片重合（零距离）不产出 NaN", () => {
    const params = getFloatingEdgeParams(
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 0, y: 0, width: 100, height: 40 },
    );
    const { path } = buildFloatingEdgePath(params);
    expect(path).toContain("M");
    expect(path).not.toContain("NaN");
  });
});

describe("buildFloatingEdgePath：第三方卡片挡路时弧线绕行", () => {
  it("同排中间卡挡在直连路径上：弧线拱起绕开，不再压卡", () => {
    // 张衍 (0,0) → 溥沧派 (600,0)，残玉 (250,2) 正好排在中间同一行
    const params = getFloatingEdgeParams(
      { x: 0, y: 0, width: 150, height: 40 },
      { x: 600, y: 0, width: 150, height: 40 },
    );
    const blocker = { x: 250, y: 2, width: 150, height: 40 };
    const plain = buildFloatingEdgePath(params);
    const avoided = buildFloatingEdgePath(params, [blocker]);

    // 解析控制点，验证弧线确实被拱离了中间卡所在的行
    const numbers = avoided.path.match(/-?\d+(\.\d+)?/g)!.map(Number);
    const c1y = numbers[3];
    const c2y = numbers[5];
    expect(Math.abs(c1y)).toBeGreaterThan(40);
    expect(Math.abs(c2y)).toBeGreaterThan(40);
    // 标签也跟着移到弧线中段，不再压在中间卡上
    expect(Math.abs(avoided.labelY)).toBeGreaterThan(Math.abs(plain.labelY));
  });

  it("障碍不在两端之间时路径不变（远处节点不干扰）", () => {
    const params = getFloatingEdgeParams(
      { x: 0, y: 0, width: 100, height: 40 },
      { x: 300, y: 0, width: 100, height: 40 },
    );
    const plain = buildFloatingEdgePath(params);
    const far = buildFloatingEdgePath(params, [{ x: 1000, y: 0, width: 100, height: 40 }]);
    expect(far).toEqual(plain);
  });

  it("两端自身不作为障碍：紧邻卡片不会被误判为挡路", () => {
    const source = { x: 0, y: 0, width: 100, height: 40 };
    const target = { x: 300, y: 0, width: 100, height: 40 };
    const params = getFloatingEdgeParams(source, target);
    const plain = buildFloatingEdgePath(params);
    const withEnds = buildFloatingEdgePath(params, [source, target]);
    expect(withEnds).toEqual(plain);
  });
});
