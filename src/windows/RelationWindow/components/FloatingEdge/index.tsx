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
import { BaseEdge, useInternalNode, type EdgeProps, type InternalNode } from "@xyflow/react";
import {
  buildFloatingEdgePath,
  buildStraightEdgePath,
  getFloatingEdgeParams,
  type FloatingEdgePath,
  type NodeRect,
} from "./geometry";
import { obstaclesBetween } from "./obstacle-index";

/** 空障碍（首帧未测量 / 图里只有两张卡时共用一份，免得每次渲染新建数组） */
const NO_OBSTACLES: NodeRect[] = [];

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
  const edgeData = data as
    | { sourceShift?: unknown; targetShift?: unknown; labelT?: unknown }
    | undefined;
  const sourceShift = typeof edgeData?.sourceShift === "number" ? edgeData.sourceShift : 0;
  const targetShift = typeof edgeData?.targetShift === "number" ? edgeData.targetShift : 0;
  /** 关系名在曲线上的位置（0.5 = 中点）：同一枢纽的多条边由上层错开 */
  const labelT = typeof edgeData?.labelT === "number" ? edgeData.labelT : 0.5;

  /**
   * 路径计算整体 memo（审阅 P1-14）。
   *
   * 此前每次渲染都重算：12 段采样 × 障碍 × 最多 9 次试探，选中变化 / 导出态
   * 切换这类「边的样式变了但几何没变」的重渲染也要全跑一遍。依赖只列端点
   * 矩形的**数值**，矩形对象每次渲染都是新引用，列对象等于没 memo。
   */
  const sx = sourceRect?.x ?? 0;
  const sy = sourceRect?.y ?? 0;
  const sw = sourceRect?.width ?? 0;
  const sh = sourceRect?.height ?? 0;
  const tx = targetRect?.x ?? 0;
  const ty = targetRect?.y ?? 0;
  const tw = targetRect?.width ?? 0;
  const th = targetRect?.height ?? 0;

  const pathData = useMemo<FloatingEdgePath>(() => {
    if (!measured || !sourceRect || !targetRect) {
      return buildStraightEdgePath({
        sx: sourceX,
        sy: sourceY,
        tx: targetX,
        ty: targetY,
        sourcePos: sourcePosition,
        targetPos: targetPosition,
      });
    }
    const params = getFloatingEdgeParams(
      sourceRect,
      targetRect,
      sourceShift,
      targetShift,
    );
    // 障碍只取「落在两端包围盒附近」的卡：紧凑网格里挡路的总是同一行的
    // 中间格，共享索引一次建表后这里只查几格，不再每条边扫全图。
    const obstacles = obstaclesBetween(
      {
        minX: Math.min(params.sx, params.tx) - 60,
        maxX: Math.max(params.sx, params.tx) + 60,
        minY: Math.min(params.sy, params.ty) - 60,
        maxY: Math.max(params.sy, params.ty) + 60,
      },
      source,
      target,
    );
    return buildFloatingEdgePath(
      params,
      obstacles.length > 0 ? obstacles : NO_OBSTACLES,
      labelT,
    );
  }, [
    measured,
    sx,
    sy,
    sw,
    sh,
    tx,
    ty,
    tw,
    th,
    sourceShift,
    targetShift,
    labelT,
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    source,
    target,
  ]);

  const { path, labelX, labelY } = pathData;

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
