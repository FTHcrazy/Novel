/**
 * 卡矩形的空间网格（连线避让 / 局部查询用）
 *
 * 为什么需要：连线的避让判定此前是「每条线都把全量卡片当障碍扫一遍」，
 * `chainLinkPath` 内部对障碍做最多 4 次 `rectsHit` —— 300 卡时约 36 万次
 * 比较/次重算，拖动时每帧都跑（评审 P2-11）。而真正挡路的只可能是落在
 * 两卡包围盒附近的卡，远处那些一眼就能排除。
 *
 * 这里把卡片按固定网格分桶（一格 = cell 像素），查询时只遍历包围盒覆盖的
 * 那几格。纯函数、无 DOM 依赖，可直接单测；与关系图的 FloatingEdge 索引
 * 是同一思路，但那个依赖 React Flow 的 nodeLookup，跨窗口也不能互引。
 */

import type { Box } from "./links";

export interface BoxGrid {
  cell: number;
  buckets: Map<string, Box[]>;
}

export interface GridRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** 单次查询最多扫多少格：防止异常坐标（Infinity / 巨型矩形）退化成全量 */
const MAX_CELLS_PER_AXIS = 64;

const keyOf = (cx: number, cy: number): string => `${cx}:${cy}`;

export function buildBoxGrid(boxes: Iterable<Box>, cell = 256): BoxGrid {
  const buckets = new Map<string, Box[]>();
  const size = cell > 0 ? cell : 256;
  for (const box of boxes) {
    const x0 = Math.floor(box.left / size);
    const x1 = Math.floor(box.right / size);
    const y0 = Math.floor(box.top / size);
    const y1 = Math.floor(box.bottom / size);
    for (let cx = x0; cx <= x1; cx += 1) {
      for (let cy = y0; cy <= y1; cy += 1) {
        const key = keyOf(cx, cy);
        const bucket = buckets.get(key);
        if (bucket) bucket.push(box);
        else buckets.set(key, [box]);
      }
    }
  }
  return { cell: size, buckets };
}

/** 与矩形相交（按格近似：返回该格内可能相交的卡） */
export function boxesInRect(grid: BoxGrid, rect: GridRect): Box[] {
  const { cell, buckets } = grid;
  const x0 = Math.floor(rect.left / cell);
  let x1 = Math.floor(rect.right / cell);
  const y0 = Math.floor(rect.top / cell);
  let y1 = Math.floor(rect.bottom / cell);
  if (!Number.isFinite(x0) || !Number.isFinite(y0) || !Number.isFinite(x1) || !Number.isFinite(y1)) {
    // 坐标异常时退回全量：宁可多绕一次，也不画错
    return [...new Set([...buckets.values()].flat())];
  }
  x1 = Math.min(x1, x0 + MAX_CELLS_PER_AXIS - 1);
  y1 = Math.min(y1, y0 + MAX_CELLS_PER_AXIS - 1);
  const seen = new Set<Box>();
  const out: Box[] = [];
  for (let cx = x0; cx <= x1; cx += 1) {
    for (let cy = y0; cy <= y1; cy += 1) {
      const bucket = buckets.get(keyOf(cx, cy));
      if (!bucket) continue;
      for (const box of bucket) {
        if (seen.has(box)) continue;
        seen.add(box);
        out.push(box);
      }
    }
  }
  return out;
}
