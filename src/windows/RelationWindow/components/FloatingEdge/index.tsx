/**
 * 浮动边（XMind 风格）—— 两端从两节点边框的最近点自然连出。
 *
 * 为什么不用 React Flow 内置的 default/bezier 边：内置边从节点的「固定手柄」
 * 位置取控制点，两节点上下错位时会绕大回环。这里每次渲染都按节点**当前**的
 * 绝对矩形现算交点（`useInternalNode` 订阅节点移动），拖动时边即时跟着最近侧走。
 *
 * 路径也不再交给 `getBezierPath`：它按手柄朝向算控制点偏移，宽卡上下缘出入时
 * 偏移量按水平距离取，短线也会兜出一个大圈。改由 `buildFloatingEdgePath` 沿
 * 卡片外法线出线、控制柄长度随距离收敛（见 geometry.ts）。
 *
 * 边仍是无向展示、有向入参：箭头（markerEnd）指向数据层的 target，给用户方向感，
 * 但不改变「一条边 = 一对要素」的合并语义。
 */
import { memo, useMemo } from "react";
import { BaseEdge, useInternalNode, useStoreApi, type EdgeProps, type InternalNode } from "@xyflow/react";
import {
  buildFloatingEdgePath,
  buildStraightEdgePath,
  getFloatingEdgeParams,
  type NodeRect,
} from "./geometry";

/** InternalNode → 几何用的绝对矩形（宽高以实测为准，未测到时回退声明值） */
function rectOf(node: InternalNode | undefined): NodeRect | null {
  if (!node) return null;
  const width = node.measured.width ?? node.width ?? 0;
  const height = node.measured.height ?? node.height ?? 0;
  const { x, y } = node.internals.positionAbsolute;
  return { x, y, width, height };
}

function FloatingEdgeInner({
  id,
  source,
  target,
  markerEnd,
  style,
  interactionWidth,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  label,
  labelStyle,
  labelShowBg,
  labelBgStyle,
  labelBgPadding,
  labelBgBorderRadius,
  data,
}: EdgeProps) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);

  const sourceRect = rectOf(sourceNode);
  const targetRect = rectOf(targetNode);

  // 首帧节点可能还没量出宽高：此时退回「按手柄」的连接线，避免边闪现消失。
  // 量出来之后 useInternalNode 会触发重渲染，自动切回「最近侧」的浮动几何。
  const measured =
    sourceRect !== null &&
    targetRect !== null &&
    sourceRect.width > 0 &&
    sourceRect.height > 0 &&
    targetRect.width > 0 &&
    targetRect.height > 0;

  // 扇形错位锚点：同一节点的多条边由上层按方向角排序分配 shift（-0.35~0.35），
  // 没分配到时为 0 = 原始「边中点」行为。枢纽节点由此不再挤成一束缠绕线。
  const edgeData = data as { sourceShift?: unknown; targetShift?: unknown } | undefined;
  const sourceShift = typeof edgeData?.sourceShift === "number" ? edgeData.sourceShift : 0;
  const targetShift = typeof edgeData?.targetShift === "number" ? edgeData.targetShift : 0;

  const params = measured
    ? getFloatingEdgeParams(
        sourceRect as NodeRect,
        targetRect as NodeRect,
        sourceShift,
        targetShift,
      )
    : {
        sx: sourceX,
        sy: sourceY,
        tx: targetX,
        ty: targetY,
        sourcePos: sourcePosition,
        targetPos: targetPosition,
      };

  // 障碍绕行：只把「中心落在两端之间、且不是端点」的卡片交给几何层。紧凑网格
  // 里挡路的总是同一行的中间格，筛掉远处节点后每条边只看 1~2 张卡，不做全图扫描。
  // 订阅 nodeLookup 而非逐节点 useInternalNode —— 后者的 hook 数量随节点数暴涨。
  // 障碍绕行：只把「中心落在两端之间、且不是端点」的卡片交给几何层。紧凑网格
  // 里挡路的总是同一行的中间格，筛掉远处节点后每条边只看 1~2 张卡，不做全图扫描。
  // 用 useStoreApi 在端点变化时读一次当前节点位置，不订阅整个 nodeLookup ——
  // 后者会让任意节点移动都触发所有边重算，200 节点拖拽时会卡。
  const storeApi = useStoreApi();
  const obstacleRects = useMemo<NodeRect[]>(() => {
    if (!measured) return [];
    const minX = Math.min(params.sx, params.tx) - 60;
    const maxX = Math.max(params.sx, params.tx) + 60;
    const minY = Math.min(params.sy, params.ty) - 60;
    const maxY = Math.max(params.sy, params.ty) + 60;
    const rects: NodeRect[] = [];
    for (const [nodeId, node] of storeApi.getState().nodeLookup) {
      if (nodeId === source || nodeId === target) continue;
      const rect = rectOf(node);
      if (rect === null || rect.width <= 0 || rect.height <= 0) continue;
      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      if (cx >= minX && cx <= maxX && cy >= minY && cy <= maxY) rects.push(rect);
    }
    return rects;
  }, [storeApi, measured, params.sx, params.sy, params.tx, params.ty, source, target]);

  const { path, labelX, labelY } = measured
    ? buildFloatingEdgePath(params, obstacleRects)
    : buildStraightEdgePath(params);

  return (
    <BaseEdge
      id={id}
      path={path}
      markerEnd={markerEnd}
      style={style}
      interactionWidth={interactionWidth}
      label={label}
      labelX={labelX}
      labelY={labelY}
      labelStyle={labelStyle}
      labelShowBg={labelShowBg}
      labelBgStyle={labelBgStyle}
      labelBgPadding={labelBgPadding}
      labelBgBorderRadius={labelBgBorderRadius}
    />
  );
}

export default memo(FloatingEdgeInner);
