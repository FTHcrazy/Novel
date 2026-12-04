/**
 * 障碍索引（审阅 P1-14）
 *
 * 浮动边要「绕开挡在中间的卡片」，但此前每条边各扫一遍 `nodeLookup`（E×N），
 * 而且每次都给整张图的节点新建一遍 `NodeRect`。拖动枢纽节点时一帧要跑几十条
 * 边、每条边扫 200 个节点 —— 这是拖动掉帧的主要来源之一。
 *
 * 改成「一帧建一次、全体边共享」：
 * - 画布在 `nodes` 变化后调用 `publishObstacles()` 建一次网格索引（O(N)）；
 * - 每条边只查自己包围盒覆盖的几格（O(挡路的卡)），不再全图扫。
 *
 * 为什么用模块级单例而不是 props / context：索引每帧都变，走 props 会让每次
 * 拖动都把**全部**边重新渲染一遍（正是要避免的事）。索引只用于「连线怎么绕」，
 * 晚一帧最多让线头绕过旧位置的卡，肉眼不可见；这是有意换来的取舍。
 */
import type { NodeRect } from "./geometry";

/** 网格边长：略大于一张卡（约 180px 宽），一张卡通常只落进 1~2 格 */
const CELL = 240;

export interface ObstacleNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ObstacleIndex {
  /** 网格键（`cx:cy`）→ 落在该格的卡 */
  buckets: Map<string, ObstacleNode[]>;
  cell: number;
  /** 卡数：0 时查询直接短路 */
  size: number;
}

const cellKey = (cx: number, cy: number): string => `${cx}:${cy}`;

export function buildObstacleIndex(
  nodes: Iterable<ObstacleNode>,
  cell: number = CELL,
): ObstacleIndex {
  const buckets = new Map<string, ObstacleNode[]>();
  let size = 0;
  for (const node of nodes) {
    if (node.width <= 0 || node.height <= 0) continue;
    size += 1;
    const minCx = Math.floor(node.x / cell);
    const maxCx = Math.floor((node.x + node.width) / cell);
    const minCy = Math.floor(node.y / cell);
    const maxCy = Math.floor((node.y + node.height) / cell);
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      for (let cy = minCy; cy <= maxCy; cy += 1) {
        const key = cellKey(cx, cy);
        const bucket = buckets.get(key);
        if (bucket) bucket.push(node);
        else buckets.set(key, [node]);
      }
    }
  }
  return { buckets, cell, size };
}

export interface ObstacleBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * 查包围盒内的卡（不含 `exclude` 里的 id）。
 *
 * 跨格的卡会在多格里出现，用 `seen` 去重；同一帧里多个边查询互不影响。
 */
export function queryObstacles(
  index: ObstacleIndex,
  box: ObstacleBox,
  exclude: readonly string[] = [],
): NodeRect[] {
  if (index.size === 0) return [];
  const { cell } = index;
  const minCx = Math.floor(box.minX / cell);
  const maxCx = Math.floor(box.maxX / cell);
  const minCy = Math.floor(box.minY / cell);
  const maxCy = Math.floor(box.maxY / cell);
  const rects: NodeRect[] = [];
  const seen = new Set<string>();
  for (let cx = minCx; cx <= maxCx; cx += 1) {
    for (let cy = minCy; cy <= maxCy; cy += 1) {
      const bucket = index.buckets.get(cellKey(cx, cy));
      if (!bucket) continue;
      for (const node of bucket) {
        if (seen.has(node.id) || exclude.includes(node.id)) continue;
        seen.add(node.id);
        rects.push({ x: node.x, y: node.y, width: node.width, height: node.height });
      }
    }
  }
  return rects;
}

/* ── 模块级共享索引（画布发布，边查询） ── */

let current: ObstacleIndex | null = null;

/** 画布在 `nodes` 变化后调用一次；O(N)，与边的条数无关 */
export function publishObstacles(nodes: Iterable<ObstacleNode>): void {
  current = buildObstacleIndex(nodes);
}

/** 测试隔离 */
export function resetObstacles(): void {
  current = null;
}

/** 边查询：两端之间的挡路卡（`source` / `target` 自身不算） */
export function obstaclesBetween(
  box: ObstacleBox,
  source: string,
  target: string,
): NodeRect[] {
  if (!current) return [];
  return queryObstacles(current, box, [source, target]);
}
