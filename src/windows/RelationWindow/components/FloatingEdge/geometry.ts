/**
 * 浮动边的几何计算（纯函数，无 DOM、无随机、可单测）。
 *
 * 传统 React Flow 边从「固定手柄」连出：两节点上下错位时，曲线控制点仍按固定侧
 * （左/右）取方向，于是会绕出截图里那种大回环。这里改为「沿两节点中心连线」求
 * 节点边框交点 —— 连线的起点/终点始终落在两节点彼此最接近的那条边上，再交给
 * bezier 曲线，就是 XMind 那种自然、不绕路的短线。
 *
 * 刻意不引 @xyflow/system 的 `getBoundsOfRects`：本文件的矩形边框相交只有 20 行，
 * 直接写成纯函数更好单测、也不依赖内部类型。
 */
import { Position } from "@xyflow/react";

/** 节点在画布坐标系里的绝对矩形（左上角 + 尺寸） */
export interface NodeRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface XYPoint {
  x: number;
  y: number;
}

/** 一条浮动边所需的全部端点参数（起点 / 终点 + 各自出边方向） */
export interface FloatingEdgeParams {
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  sourcePos: Position;
  targetPos: Position;
}

/**
 * 从 `from` 的中心朝 `to` 的中心引一条射线，求它与 `from` 矩形边框的交点。
 *
 * 这是「最近侧自然连出」的核心：交点必然落在 `from` 朝向 `to` 的那条边上。
 * 用「到左右边 / 到上下边的缩放系数取较小者」实现矩形边框的射线相交，
 * 比「先判象限再按边算」少一堆 if，且角点方向自然落到某一侧。
 *
 * `shift` ∈ [-0.5, 0.5]：锚点沿所在边**滑动**的比例（0 = 边中点，即原始行为）。
 * 枢纽节点上多条边若都从「中心射线交点」这一个点出线，会挤成一束互相缠绕；
 * 上层按「同一节点的各条边按方向角排序」给每条边分配不同 shift，锚点沿边框
 * 扇形铺开，线条自然错开 —— 这就是「换个方向连线就不缠绕」的几何表达。
 */
export function intersectRectFromCenter(
  from: NodeRect,
  to: NodeRect,
  shift = 0,
): XYPoint {
  const halfW = Math.max(from.width, 0) / 2;
  const halfH = Math.max(from.height, 0) / 2;
  const fromCx = from.x + halfW;
  const fromCy = from.y + halfH;
  const toCx = to.x + to.width / 2;
  const toCy = to.y + to.height / 2;

  const dx = toCx - fromCx;
  const dy = toCy - fromCy;

  // 中心重合时没有方向可言：退回右缘中点，避免除零
  if (dx === 0 && dy === 0) {
    return { x: fromCx + halfW, y: fromCy };
  }

  const tx = dx !== 0 ? halfW / Math.abs(dx) : Number.POSITIVE_INFINITY;
  const ty = dy !== 0 ? halfH / Math.abs(dy) : Number.POSITIVE_INFINITY;
  const t = Math.min(tx, ty);

  // 理论上不可达（宽高 > 0 时 t 必有限），兜底回中心
  if (!Number.isFinite(t)) {
    return { x: fromCx, y: fromCy };
  }

  const point = { x: fromCx + dx * t, y: fromCy + dy * t };
  if (shift === 0) return point;

  // 交点落在左右缘（tx < ty，先撞竖直边）→ 沿竖直方向滑；
  // 落在上下缘 → 沿水平方向滑。角点情形归入水平边，影响可忽略。
  // 滑动幅度按所在边长度取比例，钳制在 ±40% 内留出角点余量，不滑出边框。
  const clamped = Math.max(-0.4, Math.min(0.4, shift));
  if (tx < ty) {
    point.y += clamped * from.height;
  } else {
    point.x += clamped * from.width;
  }
  return point;
}

/**
 * 判断点落在矩形的哪条边上（用于给 bezier 曲线选控制点方向）。
 *
 * 用「到四条边距离取最小」而不是阈值比较：浮点下更稳。角点（两条边距离同为 0）
 * 按 左 > 右 > 上 > 下 的顺序兜底，任选一侧对曲线形状影响可忽略。
 */
export function edgePositionOf(rect: NodeRect, point: XYPoint): Position {
  const distLeft = point.x - rect.x;
  const distRight = rect.x + rect.width - point.x;
  const distTop = point.y - rect.y;
  const distBottom = rect.y + rect.height - point.y;
  const min = Math.min(distLeft, distRight, distTop, distBottom);

  if (min === distLeft) return Position.Left;
  if (min === distRight) return Position.Right;
  if (min === distTop) return Position.Top;
  return Position.Bottom;
}

/**
 * 一条边两端的完整参数：`source` 朝 `target` 的出点、`target` 朝 `source` 的出点。
 * 两个交点分别落在两节点「相向」的边上，曲线从此自然进出。
 *
 * `sourceShift` / `targetShift`：两端锚点沿边框的滑动比例（见
 * `intersectRectFromCenter` 的 shift 说明），由上层按同一节点的边扇形分配。
 */
export function getFloatingEdgeParams(
  source: NodeRect,
  target: NodeRect,
  sourceShift = 0,
  targetShift = 0,
): FloatingEdgeParams {
  const sourcePoint = intersectRectFromCenter(source, target, sourceShift);
  const targetPoint = intersectRectFromCenter(target, source, targetShift);
  return {
    sx: sourcePoint.x,
    sy: sourcePoint.y,
    tx: targetPoint.x,
    ty: targetPoint.y,
    sourcePos: edgePositionOf(source, sourcePoint),
    targetPos: edgePositionOf(target, targetPoint),
  };
}

/** 边的二次几何：三段贝塞尔路径 + 关系名的锚点 */
export interface FloatingEdgePath {
  /** SVG path 的 d 属性（M + C） */
  path: string;
  labelX: number;
  labelY: number;
}

/** 控制柄长度的上下限：太短线不弓起（弓起才会绕到别的边上），长线不成折线 */
const CONTROL_MIN = 24;
const CONTROL_MAX = 84;

/** 某条边的外法线：线从这里垂直离开卡片，是「不绕圈」的关键 */
function outwardNormal(side: Position): XYPoint {
  switch (side) {
    case Position.Left:
      return { x: -1, y: 0 };
    case Position.Right:
      return { x: 1, y: 0 };
    case Position.Top:
      return { x: 0, y: -1 };
    default:
      return { x: 0, y: 1 };
  }
}

/** 贝塞尔曲线上 t 处的点（三次，P0..P3） */
function bezierAt(
  p0: XYPoint,
  p1: XYPoint,
  p2: XYPoint,
  p3: XYPoint,
  t: number,
): XYPoint {
  const mt = 1 - t;
  return {
    x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
    y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
  };
}

/** 障碍矩形的内缩余量：边贴着卡片边缘走不算「压卡」，进入内部才算 */
const AVOID_INSET = 2;

/** 曲线是否穿过第三方卡片（采样 12 点，含端点附近，避开只差 1px 的误判） */
function curveCrossesRect(
  p0: XYPoint,
  p1: XYPoint,
  p2: XYPoint,
  p3: XYPoint,
  rect: NodeRect,
): boolean {
  const left = rect.x + AVOID_INSET;
  const right = rect.x + rect.width - AVOID_INSET;
  const top = rect.y + AVOID_INSET;
  const bottom = rect.y + rect.height - AVOID_INSET;
  if (right <= left || bottom <= top) return false;
  for (let index = 1; index < 12; index += 1) {
    const t = index / 12;
    const point = bezierAt(p0, p1, p2, p3, t);
    if (point.x >= left && point.x <= right && point.y >= top && point.y <= bottom) {
      return true;
    }
  }
  return false;
}

/**
 * 生成边的贝塞尔路径（三次，控制点沿两端卡片的外法线外扩）。
 *
 * 为什么不用 React Flow 的 `getBezierPath`：它按「手柄朝向」决定控制点偏移，
 * 当两端卡片一大一小、或出入点落在宽卡的上下缘时，偏移量按**水平**距离算，
 * 于是短线也会绕出大回环 —— 实机上看起来就是「明明挨着却非要从外面兜一圈」。
 *
 * 这里控制柄长度 = clamp(两端直线距离 × 0.35, 24, 84)：短线几乎贴着直线走，
 * 长线也只留一段柔和弧；方向永远沿卡片外法线，线从卡片边缘垂直进出、不横穿
 * 卡片。关系名默认取贝塞尔 t=0.5 的点，正好落在弧线中段；调用方可传 `labelT`
 * 把标注沿曲线前后挪动（同一枢纽的多条边错开，避免标签相压）。
 *
 * `obstacles` 是两端之外的第三方卡片矩形。紧凑网格里枢纽的多个邻居排在同一行，
 * 父到远端邻居的边必然穿过中间的卡片（React Flow 边在节点下层 → 视觉上「卡片
 * 压在线上」）。检测到穿越时，把两个控制点沿连线法线成对拱起，直到弧线绕过
 * 所有障碍；试探 6 档 × 两侧，仍绕不开就退回原路径（密集图不追求完美）。
 */
export function buildFloatingEdgePath(
  params: FloatingEdgeParams,
  obstacles: readonly NodeRect[] = [],
  labelT = 0.5,
): FloatingEdgePath {
  const { sx, sy, tx, ty, sourcePos, targetPos } = params;
  const distance = Math.hypot(tx - sx, ty - sy);
  const reach = Math.min(CONTROL_MAX, Math.max(CONTROL_MIN, distance * 0.35));
  const from = outwardNormal(sourcePos);
  const to = outwardNormal(targetPos);

  const p0 = { x: sx, y: sy };
  const p3 = { x: tx, y: ty };
  const baseC1 = { x: sx + from.x * reach, y: sy + from.y * reach };
  const baseC2 = { x: tx + to.x * reach, y: ty + to.y * reach };

  let c1 = baseC1;
  let c2 = baseC2;
  // 只有基础路径真的撞到第三方卡片才绕行 —— 否则「远处节点」「两端自身」也会
  // 被当成障碍，把本该笔直的短线平白拱成弧线。
  const blocked = obstacles.some((rect) => curveCrossesRect(p0, baseC1, baseC2, p3, rect));
  if (blocked && distance > 0) {
    // 连线法线：把控制点朝它偏移，弧线就整体拱向一侧
    const nx = -(ty - sy) / distance;
    const ny = (tx - sx) / distance;
    let found = false;
    for (const lift of [40, 80, 130, 190]) {
      for (const sign of [1, -1]) {
        const trialC1 = { x: baseC1.x + nx * lift * sign, y: baseC1.y + ny * lift * sign };
        const trialC2 = { x: baseC2.x + nx * lift * sign, y: baseC2.y + ny * lift * sign };
        if (obstacles.some((rect) => curveCrossesRect(p0, trialC1, trialC2, p3, rect))) continue;
        c1 = trialC1;
        c2 = trialC2;
        found = true;
        break;
      }
      if (found) break;
    }
    // 全被挡住时保留原路径：至少不比「不避障」更差，也不制造夸张的大回环
  }

  // 标注落在曲线的 `labelT` 处（默认 0.5 = 中点）。同一枢纽的多条边由上层
  // 错开这个位置，避免关系名在中段挤成一堆（见 anchor-shifts 的 labelT）。
  const t = Math.min(0.8, Math.max(0.2, labelT));
  const labelPoint = bezierAt(p0, c1, c2, p3, t);
  const labelX = labelPoint.x;
  const labelY = labelPoint.y;

  const round = (value: number): number => Math.round(value * 10) / 10;
  return {
    path: `M${round(sx)},${round(sy)} C${round(c1.x)},${round(c1.y)} ${round(c2.x)},${round(c2.y)} ${round(tx)},${round(ty)}`,
    labelX: round(labelX),
    labelY: round(labelY),
  };
}

/** 节点还没量出尺寸时的首帧兜底：直接连两点，别让边闪一帧再出现 */
export function buildStraightEdgePath(params: FloatingEdgeParams): FloatingEdgePath {
  const { sx, sy, tx, ty } = params;
  const round = (value: number): number => Math.round(value * 10) / 10;
  return {
    path: `M${round(sx)},${round(sy)} L${round(tx)},${round(ty)}`,
    labelX: round((sx + tx) / 2),
    labelY: round((sy + ty) / 2),
  };
}
