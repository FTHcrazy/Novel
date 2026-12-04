/**
 * 关系图布局（确定性分层力导向，R27）
 *
 * 产品要求「打开就有一张稳定的图」：布局必须在**首帧之前**算完，且同一输入
 * 每次得到同一张图。因此全程不用 `Math.random`、固定迭代次数、收尾取整到 1px。
 *
 * 2026-12 实机反馈「关系线依旧缠绕」后重做，三条结构性改动：
 *
 * ① **按连通分量分别布局**：原来全图挤在一个力场里，两组本来毫无关系的子图
 *    会互相排斥、互相穿插，边跨过整张图去连别的簇 —— 拆开各自布局、再按
 *    包围盒拼版，分量之间天然没有一条边，纠缠立刻少一半（用户手动拆图正是
 *    这个效果）。
 * ② **BFS 分层播种**：从连通分量里度数最高的节点向外一圈圈铺开，力导向从
 *    「接近最终形态」的初值出发，树状结构更整齐（链状地点群不会蜷成一团），
 *    收敛也更快。
 * ③ **矩形碰撞力**：资料卡是 190×40 的宽扁卡，圆形碰撞半径要么左右撞不开、
 *    要么上下空出一大片。按卡片真实矩形算重叠，横向留 26px、纵向留 14px，
 *    线才有地方走、卡也不会叠。
 */
import {
  forceCenter,
  forceLink,
  forceManyBody,
  forceSimulation,
  type Force,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";
import type { RelationGraphEdge, RelationGraphNode } from "@/shared/novel/relation-graph";

export interface LayoutPoint {
  x: number;
  y: number;
}

/** 资料卡外接盒（与 EntityNode 实测尺寸 190×40 对齐） */
export const NODE_BOX = { width: 190, height: 40 } as const;

/** 卡片之间的最小留白：横向要容得下边的弧线与关系名，纵向只需不贴边 */
const PAD_X = 26;
const PAD_Y = 14;
/** 连通分量之间的留白：仍比卡间距大，但不再大到把小簇甩出屏幕 */
const COMPONENT_GAP = 72;
/**
 * 蛇形网格播种：列数与步距。
 *
 * 卡片是 190×40 的宽扁块，横向并排要 216px，竖向叠放只要 64px —— 紧凑布局
 * 必须尽量「折行」而不是拉成一条长线。4 列蛇形让 6 节点链压成 864×104 的
 * 扁块，一屏能装下的要素数是竖长链的十几倍（实机反馈「整理后信息量不够」）。
 */
const SEED_COLS = 3;
const SEED_STEP_X = NODE_BOX.width + PAD_X;
const SEED_STEP_Y = NODE_BOX.height + 24;

interface SimNode extends SimulationNodeDatum {
  id: string;
}

interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * 按卡片真实矩形做碰撞（而不是圆形半径）。
 *
 * 只在两个方向都重叠时推开，推开方向取「相对侵入更浅」的那条轴 —— 宽扁卡
 * 相邻时优先左右挪，避免为了躲 20px 的横向重叠而上下弹开 190px。
 */
function forceRectCollide(): Force<SimNode, undefined> {
  let nodes: SimNode[] = [];
  const fullW = NODE_BOX.width + PAD_X * 2;
  const fullH = NODE_BOX.height + PAD_Y * 2;

  const force = ((alpha: number): void => {
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = (b.x ?? 0) - (a.x ?? 0);
        const dy = (b.y ?? 0) - (a.y ?? 0);
        const overlapX = fullW - Math.abs(dx);
        const overlapY = fullH - Math.abs(dy);
        if (overlapX <= 0 || overlapY <= 0) continue;
        if (overlapX / fullW <= overlapY / fullH) {
          const push = (dx >= 0 ? 1 : -1) * overlapX * 0.5 * alpha;
          a.x = (a.x ?? 0) - push;
          b.x = (b.x ?? 0) + push;
        } else {
          const push = (dy >= 0 ? 1 : -1) * overlapY * 0.5 * alpha;
          a.y = (a.y ?? 0) - push;
          b.y = (b.y ?? 0) + push;
        }
      }
    }
  }) as Force<SimNode, undefined>;

  force.initialize = (next: SimulationNodeDatum[]): void => {
    nodes = next as SimNode[];
  };
  return force;
}

/** 邻接表（去重平行边：两条「同门」不该让节点度数翻倍、播种偏位） */
function buildAdjacency(
  ids: ReadonlySet<string>,
  edges: readonly RelationGraphEdge[],
): Map<string, string[]> {
  const adjacency = new Map<string, string[]>();
  for (const id of ids) adjacency.set(id, []);
  const seen = new Set<string>();
  for (const edge of edges) {
    if (edge.source === edge.target) continue;
    if (!ids.has(edge.source) || !ids.has(edge.target)) continue;
    const key = edge.source < edge.target ? `${edge.source}|${edge.target}` : `${edge.target}|${edge.source}`;
    if (seen.has(key)) continue;
    seen.add(key);
    adjacency.get(edge.source)!.push(edge.target);
    adjacency.get(edge.target)!.push(edge.source);
  }
  // 邻接顺序固定下来：d3 的求解顺序会影响细微位置，排序后才能「同输入同输出」
  for (const list of adjacency.values()) list.sort();
  return adjacency;
}

/** 连通分量：按输入顺序扫描，保证分量顺序与分量内顺序都可复现 */
function splitComponents(
  nodes: readonly RelationGraphNode[],
  adjacency: Map<string, string[]>,
): string[][] {
  const visited = new Set<string>();
  const components: string[][] = [];
  for (const node of nodes) {
    if (visited.has(node.id)) continue;
    const queue = [node.id];
    const ids: string[] = [];
    visited.add(node.id);
    while (queue.length > 0) {
      const current = queue.shift()!;
      ids.push(current);
      for (const next of adjacency.get(current) ?? []) {
        if (visited.has(next)) continue;
        visited.add(next);
        queue.push(next);
      }
    }
    components.push(ids);
  }
  return components;
}

/**
 * 蛇形网格播种：从度数最高的节点出发按 BFS 序列铺进固定列数的网格。
 *
 * 旧的同心圆播种对链状图是灾难：每层只有 1 个节点时半径 = 170×深度，6 节点
 * 链被直接摆成一条长射线，力导向再顺着把它拉直 —— 实机截图里「整理后竖到
 * 底、右边全空」就是这么来的。卡片是 190×40 的宽扁块，横向并排要 216px、
 * 竖向叠放只要 64px，所以紧凑布局必须「折行」：4 列蛇形把 6 节点链压成
 * 864×104 的扁块，一屏能装下的要素数是竖长链的十几倍。
 *
 * 用 BFS 序列（而非按层放射）是为了让父节点与子节点在序列里相邻 —— 折行后
 * 绝大多数边落在同行相邻格或折行处的上下格，天然短且少交叉。
 */
function seedComponent(ids: string[], adjacency: Map<string, string[]>): SimNode[] {
  let root = ids[0];
  let rootDegree = -1;
  for (const id of ids) {
    const degree = adjacency.get(id)?.length ?? 0;
    if (degree > rootDegree) {
      root = id;
      rootDegree = degree;
    }
  }

  const visited = new Set<string>([root]);
  const queue = [root];
  const order: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    order.push(current);
    for (const next of adjacency.get(current) ?? []) {
      if (visited.has(next)) continue;
      visited.add(next);
      queue.push(next);
    }
  }
  // 理论不可达（分量内 BFS 必覆盖全部分量节点），兜底补上防外部脏数据
  for (const id of ids) {
    if (!visited.has(id)) order.push(id);
  }

  return order.map((id, index) => {
    const row = Math.floor(index / SEED_COLS);
    const col = index % SEED_COLS;
    // 奇数行反向：行尾与下一行行头落在同一列，折行处的边是短竖线
    const x = (row % 2 === 0 ? col : SEED_COLS - 1 - col) * SEED_STEP_X;
    return { id, x, y: row * SEED_STEP_Y };
  });
}

/**
 * 模拟后的矩形分离：逐个消解残余重叠。
 *
 * 力导向里的碰撞力是按 alpha 衰减的，密集枢纽（一个角色连二十个地点）在
 * 收敛末期 alpha 很小，重叠消不干净 —— 实机上就是「两张卡压在一起」。
 * 收尾用确定性的分离轮次（推满半个重叠量、固定遍历顺序）补齐，最多 120 轮，
 * 已无重叠就提前退出。
 */
function separateRects(nodes: SimNode[], passes = 120): void {
  const fullW = NODE_BOX.width + PAD_X * 2;
  const fullH = NODE_BOX.height + PAD_Y * 2;
  for (let pass = 0; pass < passes; pass += 1) {
    let moved = false;
    for (let i = 0; i < nodes.length; i += 1) {
      for (let j = i + 1; j < nodes.length; j += 1) {
        const a = nodes[i];
        const b = nodes[j];
        const dx = (b.x ?? 0) - (a.x ?? 0);
        const dy = (b.y ?? 0) - (a.y ?? 0);
        const overlapX = fullW - Math.abs(dx);
        const overlapY = fullH - Math.abs(dy);
        if (overlapX <= 0 || overlapY <= 0) continue;
        moved = true;
        if (overlapX / fullW <= overlapY / fullH) {
          const push = (dx >= 0 ? 1 : -1) * overlapX * 0.5;
          a.x = (a.x ?? 0) - push;
          b.x = (b.x ?? 0) + push;
        } else {
          const push = (dy >= 0 ? 1 : -1) * overlapY * 0.5;
          a.y = (a.y ?? 0) - push;
          b.y = (b.y ?? 0) + push;
        }
      }
    }
    if (!moved) break;
  }
}

/** 一个连通分量的完整布局：分层播种 → 短程力导向 → 矩形去重叠 */
function layoutComponent(
  ids: string[],
  adjacency: Map<string, string[]>,
  ticks: number,
): Map<string, LayoutPoint> {
  const result = new Map<string, LayoutPoint>();
  if (ids.length === 1) {
    result.set(ids[0], { x: 0, y: 0 });
    return result;
  }

  const simNodes = seedComponent(ids, adjacency);
  const idSet = new Set(ids);
  const simLinks: SimulationLinkDatum<SimNode>[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    for (const other of adjacency.get(id) ?? []) {
      if (!idSet.has(other)) continue;
      const key = id < other ? `${id}|${other}` : `${other}|${id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      simLinks.push({ source: id, target: other });
    }
  }

  const simulation = forceSimulation(simNodes)
    // 斥力只做「别贴在一起」的局部微调：种子已是紧凑网格，强斥力(-680)会把
    // 链重新撑成巨网。截断距离压到 700，200 节点时也不做无谓的全局两两计算。
    .force("charge", forceManyBody().strength(-140).distanceMax(700))
    // 杆长贴近蛇形网格的横向步距：竖向折行处的边本就只有 64px，弱杆长不会
    // 把它拉回 210 那条竖长链。strength 仍用 d3 默认 1/min(度数)，枢纽稳。
    .force("link", forceLink<SimNode, SimulationLinkDatum<SimNode>>(simLinks).id((node) => node.id).distance(SEED_STEP_X * 0.7))
    .force("center", forceCenter(0, 0))
    .force("collide", forceRectCollide())
    // 快收敛：种子已经很好，不需要几百 tick 去「找形状」，多跑只是给斥力
    // 更多机会把紧凑网格重新撑散。
    .alphaDecay(0.09)
    .stop();

  for (let i = 0; i < ticks; i += 1) {
    if (simulation.alpha() <= simulation.alphaMin()) break;
    simulation.tick();
  }

  separateRects(simNodes);

  for (const node of simNodes) {
    result.set(node.id, { x: node.x ?? 0, y: node.y ?? 0 });
  }
  return result;
}

/** 分量包围盒（含卡片半宽 / 半高） */
function boundsOf(points: Iterable<LayoutPoint>): Rect {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minX = Math.min(minX, point.x - NODE_BOX.width / 2);
    minY = Math.min(minY, point.y - NODE_BOX.height / 2);
    maxX = Math.max(maxX, point.x + NODE_BOX.width / 2);
    maxY = Math.max(maxY, point.y + NODE_BOX.height / 2);
  }
  return { minX, minY, maxX, maxY };
}

/**
 * 分量拼版：按高度从大到小放进「货架」，货架宽度取总面积的平方根附近。
 *
 * 为什么不用「全部叠在原点再让斥力分开」：那正是分量互相穿插的来源。货架
 * 摆放没有任何力学参与，分量之间必然不重叠，位置也完全可复现。
 */
function packComponents(components: Array<{ ids: string[]; points: Map<string, LayoutPoint> }>): Map<string, LayoutPoint> {
  const boxes = components.map((component) => ({
    ...component,
    rect: boundsOf(component.points.values()),
  }));

  let totalArea = 0;
  for (const box of boxes) {
    totalArea +=
      (box.rect.maxX - box.rect.minX + COMPONENT_GAP) *
      (box.rect.maxY - box.rect.minY + COMPONENT_GAP);
  }
  const shelfWidth = Math.max(900, Math.sqrt(totalArea) * 1.6);

  // 高的先放、同高按首个节点 id —— 排序结果与输入顺序无关，布局才可复现
  const ordered = [...boxes].sort((a, b) => {
    const heightDiff = b.rect.maxY - b.rect.minY - (a.rect.maxY - a.rect.minY);
    if (heightDiff !== 0) return heightDiff;
    return a.ids[0] < b.ids[0] ? -1 : a.ids[0] > b.ids[0] ? 1 : 0;
  });

  const placed = new Map<string, LayoutPoint>();
  let cursorX = 0;
  let cursorY = 0;
  let rowHeight = 0;

  for (const box of ordered) {
    const width = box.rect.maxX - box.rect.minX;
    const height = box.rect.maxY - box.rect.minY;
    if (cursorX > 0 && cursorX + width > shelfWidth) {
      cursorX = 0;
      cursorY += rowHeight + COMPONENT_GAP;
      rowHeight = 0;
    }
    const offsetX = cursorX - box.rect.minX;
    const offsetY = cursorY - box.rect.minY;
    for (const [id, point] of box.points) {
      placed.set(id, { x: point.x + offsetX, y: point.y + offsetY });
    }
    cursorX += width + COMPONENT_GAP;
    rowHeight = Math.max(rowHeight, height);
  }

  // 整体居中到原点：画布 fitView 以原点为基准，偏到一边会多出无谓的平移量
  const bounds = boundsOf(placed.values());
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  for (const [id, point] of placed) {
    placed.set(id, { x: point.x - centerX, y: point.y - centerY });
  }
  return placed;
}

/**
 * 计算节点坐标。
 *
 * 返回 Map<nodeId, {x,y}>；未参与布局的 id 不会出现在结果里（调用方按需兜底）。
 * 只给外层节点（没有边的孤立节点）各自成一个分量，会按货架排成整齐的一列。
 */
export function layoutGraphNodes(
  nodes: readonly RelationGraphNode[],
  edges: readonly RelationGraphEdge[],
): Map<string, LayoutPoint> {
  const result = new Map<string, LayoutPoint>();
  if (nodes.length === 0) return result;

  const ids = new Set(nodes.map((node) => node.id));
  const adjacency = buildAdjacency(ids, edges);
  const components = splitComponents(nodes, adjacency);

  const laidOut = components.map((componentIds) => ({
    ids: componentIds,
    points: layoutComponent(componentIds, adjacency, 260),
  }));

  const packed = packComponents(laidOut);
  for (const [id, point] of packed) {
    result.set(id, { x: Math.round(point.x), y: Math.round(point.y) });
  }
  return result;
}

/**
 * 池子「一键上图」的落点。
 *
 * 用黄金角螺旋而不是随机/固定点：连续点上图时会自然摊开成向日葵盘，
 * 不会叠在同一个坐标上；也不依赖当前视口（点在按钮上时没有落点坐标）。
 * 纯函数、确定性 —— 同样的 count 永远给同一个位置，单测可断言。
 */
export function suggestNodeSpot(count: number, origin: LayoutPoint = { x: 0, y: 0 }): LayoutPoint {
  const safeCount = Math.max(0, Math.floor(count));
  const angle = safeCount * 2.399963229728653; // 黄金角（弧度）
  const radius = 150 + Math.sqrt(safeCount) * 34;
  return {
    x: Math.round(origin.x + Math.cos(angle) * radius),
    y: Math.round(origin.y + Math.sin(angle) * radius),
  };
}
