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
 */
import type { LayoutPoint } from "../../utils/graph-layout";

/** 一条边两端的锚点沿边框滑动比例（-0.5~0.5，0 = 边中点） */
export interface EdgeAnchorShift {
  sourceShift: number;
  targetShift: number;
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

  const shifts = new Map<string, EdgeAnchorShift>();
  for (const edge of edges) {
    shifts.set(edge.id, {
      sourceShift: rankShift.get(`${edge.id}#source`) ?? 0,
      targetShift: rankShift.get(`${edge.id}#target`) ?? 0,
    });
  }
  return shifts;
}
