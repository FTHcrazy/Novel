/**
 * 扇形锚点分配（纯函数，无 DOM、可单测）。
 *
 * 缠绕的主因：浮动边的两端都取「中心射线与边框的交点」，同一节点上的多条边
 * 交点重合于同一个点，枢纽节点（主角、核心地点）的线挤成一束互相缠绕。
 * 这里按「同一节点各条边的指向方位角」排序，给每条边在该节点上的锚点分配
 * 一个沿边框滑动的 shift ∈ [-0.35, 0.35]，锚点扇形铺开、线条自然错开 ——
 * 「换个方向连线就不缠绕」的几何表达。
 *
 * 只用布局坐标算排序（不追踪拖拽后的实时角度）：shift 只负责「错开」，
 * 拖动后顺序略旧不影响避缠效果，memo 也不会随拖拽每帧重算。
 *
 * 同一份角度序还顺带决定关系名的落点（`labelT`）：标注默认在曲线中点，而同一
 * 枢纽扇出的多条弧在中段会挤到同一片区域，标签互相压住。按出边角度序把落点
 * 沿曲线前后错开，标签就跟着弧线分开。
 */
import type { LayoutPoint } from "../../utils/graph-layout";

/** 一条边两端的锚点沿边框滑动比例（-0.5~0.5，0 = 边中点） */
export interface EdgeAnchorShift {
  sourceShift: number;
  targetShift: number;
  /**
   * 关系名落在曲线上的位置（0~1，0.5 = 中点）。
   *
   * 同一节点扇出的多条边，各自曲线的中点常常挨在同一片区域 —— 两段弧从同一点
   * 出发、绕过不同的目标，走到一半时都回到「两列之间」的同一带，于是关系名互相
   * 压住（实机截图：藏书阁的「收藏」与「运行」叠在一起）。按各边在该节点上的
   * 角度序，把标注位置沿曲线前后错开（0.34~0.66），同一枢纽的标签就自然拉开。
   */
  labelT: number;
}

interface GraphEdgeTuple {
  id: string;
  source: string;
  target: string;
}

export function computeEdgeAnchorShifts(
  edges: ReadonlyArray<GraphEdgeTuple>,
  positions: Map<string, LayoutPoint>,
): Map<string, EdgeAnchorShift> {
  // nodeId → 该节点上每条关联边的方位角
  const byNode = new Map<
    string,
    Array<{ edgeId: string; end: "source" | "target"; angle: number }>
  >();
  for (const edge of edges) {
    const sp = positions.get(edge.source) ?? { x: 0, y: 0 };
    const tp = positions.get(edge.target) ?? { x: 0, y: 0 };
    if (!byNode.has(edge.source)) byNode.set(edge.source, []);
    if (!byNode.has(edge.target)) byNode.set(edge.target, []);
    byNode.get(edge.source)!.push({
      edgeId: edge.id,
      end: "source",
      angle: Math.atan2(tp.y - sp.y, tp.x - sp.x),
    });
    byNode.get(edge.target)!.push({
      edgeId: edge.id,
      end: "target",
      angle: Math.atan2(sp.y - tp.y, sp.x - tp.x),
    });
  }

  // nodeId → 该节点的**出边**方位角（只用于分配标注位置，与锚点分配分开统计：
  // 混入入边会让一条独生子的出边也被算成「多条」，标注位置无端偏出中点）
  const outByNode = new Map<string, Array<{ edgeId: string; angle: number }>>();
  for (const edge of edges) {
    const sp = positions.get(edge.source) ?? { x: 0, y: 0 };
    const tp = positions.get(edge.target) ?? { x: 0, y: 0 };
    if (!outByNode.has(edge.source)) outByNode.set(edge.source, []);
    outByNode.get(edge.source)!.push({
      edgeId: edge.id,
      angle: Math.atan2(tp.y - sp.y, tp.x - sp.x),
    });
  }

  const rankShift = new Map<string, number>();
  for (const entries of byNode.values()) {
    entries.sort((a, b) => a.angle - b.angle);
    const count = entries.length;
    for (let index = 0; index < count; index += 1) {
      // 单条边回到边中点；多条边在 ±35% 内均布，留角点余量
      const shift = count === 1 ? 0 : (index / (count - 1)) * 0.7 - 0.35;
      rankShift.set(`${entries[index].edgeId}#${entries[index].end}`, shift);
    }
  }

  const rankLabelT = new Map<string, number>();
  for (const entries of outByNode.values()) {
    entries.sort((a, b) => a.angle - b.angle);
    const count = entries.length;
    for (let index = 0; index < count; index += 1) {
      // 0.34~0.66 之间按角度序前后错开：中点撞车时，一个偏源头、一个偏目标
      const labelT = count === 1 ? 0.5 : 0.34 + (index / (count - 1)) * 0.32;
      rankLabelT.set(entries[index].edgeId, labelT);
    }
  }

  const shifts = new Map<string, EdgeAnchorShift>();
  for (const edge of edges) {
    shifts.set(edge.id, {
      sourceShift: rankShift.get(`${edge.id}#source`) ?? 0,
      targetShift: rankShift.get(`${edge.id}#target`) ?? 0,
      labelT: rankLabelT.get(edge.id) ?? 0.5,
    });
  }
  return shifts;
}
