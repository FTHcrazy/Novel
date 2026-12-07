/**
 * 关系图布局（确定性分层 + 层内重心排序，R27 / 实机二轮整改）
 *
 * 产品要求「打开就有一张稳定的图」：布局必须在**首帧之前**算完，且同一输入
 * 每次得到同一张图。因此全程不用 `Math.random`、不跑迭代求解、收尾取整到 1px。
 *
 * 2026-12 二轮实机反馈「一键整理后又挤又交叉，还不如手动摆的」之后重做：
 *
 * ① **改分层布局**：原来的「蛇形网格播种 + 弱力导向」是一对互相抵消的力 ——
 *    网格把节点排整齐，斥力又把它推开，最终位置由 alpha 衰减的时点决定，
 *    边长了、交叉回来了。分层（BFS 定层 + 层内排序）没有这种内部对抗：
 *    有边相连的节点天然相邻，跨层边只会出现在回边（环）上。
 * ② **层内重心排序**：同层节点按「与参考层邻居的平均位置」排序，两轮前后扫描
 *    （Sugiyama 的重心法）。这是去交叉的主要手段，且完全确定性 —— 排序键
 *    相同就退回旧位置、再退回 id。
 * ③ **层块货架**：一层一个块（层内超过 4 个折成多列），块按阅读顺序横向排，
 *    一行放不下换行。八节点的链仍然压成扁块，不会退回「竖到底的长条」。
 * ④ **按连通分量分别布局再拼版**：两个毫无关系的子图不互相排斥、不互相穿插
 *    （这条是上一轮就验证过的，保留）。
 */
import type { RelationGraphEdge, RelationGraphNode } from "@/shared/novel/relation-graph";

export interface LayoutPoint {
  x: number;
  y: number;
}

/** 资料卡外接盒（宽度与 EntityNode 实测的一致；高度取容错上界，见契约测试） */
export const NODE_BOX = { width: 190, height: 40 } as const;

/** 同层相邻节点的横向步距：卡宽 + 26，够放关系名与边的弧线 */
const COL_STEP = NODE_BOX.width + 26;
/** 层内纵向步距：卡高 + 16，行间不贴边、也不留大片空白 */
const ROW_STEP = NODE_BOX.height + 16;
/** 层块之间的留白（也就是「层间距」）：比行距大，视觉上读得出前后两圈 */
const LAYER_GAP = 64;
/** 货架换行时的行距 */
const SHELF_ROW_GAP = 40;
/** 单列最多叠几张卡：再多就折列，避免一列竖到看不见头 */
const ROWS_PER_COL = 4;
/**
 * 货架宽度上限。
 *
 * 不是「越大越省地方」：画布可视宽约 900，排到 800 时 fitView 的缩放最接近 1，
 * 字不会缩到看不清；八节点链能折成 3×3 的扁块（宽 622 / 高 280），宽高比落在
 * 画布尺度内；再大三列就排不进同一行，浅层树的第三层会被挤回左边、层次读不出来。
 * 这个数值与紧凑度、分层两条测试是同一个契约。
 */
const SHELF_WIDTH = 800;
/** 连通分量之间的留白 */
const COMPONENT_GAP = 72;
/**
 * 层数不超过这个值时**不折行**：四层以内的图横向一排读起来最清楚（角色 → 势力
 * → 地点 → 更远），这正是作者手动整理时的摆法。折行的代价是层次被切断 ——
 * 实测「角色/势力/地点/更远」四层若折成 3+1，最后一层孤零零落到第二行左侧，
 * 比折行省下的那点宽度糟糕得多。更深的图（长链、环）才上货架。
 */
const FLAT_LAYER_LIMIT = 4;

interface Rect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** 一层按列折叠后的摆放块 */
interface LayerBlock {
  ids: string[];
  width: number;
  height: number;
}

/** 邻接表（去重平行边：两条「同门」不该让节点度数翻倍、分层偏位） */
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
  // 邻接顺序固定下来：排序与遍历都按它走，才能「同输入同输出」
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
 * BFS 分层：从「根」向外一圈一圈编号。
 *
 * 根的选择有三条规则，顺序不能反：
 *
 * ① **角色优先**：关系图是「以人为中心」的图 —— 作者手动整理时也是把主角摆
 *    左边、势力与地点往右铺。若只按度数选根，一个连接了三处的城池会当根，
 *    整张图被读成「地点为中心的辐射」，与作者心里的结构相反（实机对比就是
 *    这个差别：一键整理把地点放中间，手动整理把角色放左端）。
 * ② 角色之间比**关系条数**：沈长青与江左各连两条边时，度数打平；但沈长青那
 *    条「所属 +1」合并了两行关系，relationCount 更高 —— 关系更密的那位才是
 *    作者心里的主角。只按 id 选会随机把配角/主角摆到左端。
 * ③ 再打平才按 id —— 保证同一张图每次都是同一个根。
 */
interface NodeMeta {
  type: string;
  relationCount: number;
}

function buildLayers(
  ids: string[],
  adjacency: Map<string, string[]>,
  metaOf: Map<string, NodeMeta>,
): string[][] {
  const characters = ids.filter((id) => metaOf.get(id)?.type === "character");
  const candidates = characters.length > 0 ? characters : ids;
  let root = candidates[0];
  let bestDegree = -1;
  let bestCount = -1;
  for (const id of candidates) {
    const degree = adjacency.get(id)?.length ?? 0;
    const count = metaOf.get(id)?.relationCount ?? 0;
    if (
      degree > bestDegree ||
      (degree === bestDegree && count > bestCount) ||
      (degree === bestDegree && count === bestCount && id < root)
    ) {
      root = id;
      bestDegree = degree;
      bestCount = count;
    }
  }

  const depth = new Map<string, number>([[root, 0]]);
  const queue = [root];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const nextDepth = (depth.get(current) ?? 0) + 1;
    for (const next of adjacency.get(current) ?? []) {
      if (depth.has(next)) continue;
      depth.set(next, nextDepth);
      queue.push(next);
    }
  }

  // 兜底：邻接表理论上覆盖整个分量，脏数据下若有不可达节点，归到末层
  const unreached = ids.filter((id) => !depth.has(id));
  if (unreached.length > 0) {
    const maxDepth = Math.max(0, ...depth.values());
    for (const id of unreached) depth.set(id, maxDepth + 1);
  }

  const layers: string[][] = [];
  for (const id of ids) {
    const index = depth.get(id) ?? 0;
    (layers[index] ??= []).push(id);
  }
  return layers.filter((layer) => layer.length > 0);
}

/**
 * 层内重心排序（两轮前后扫描）。
 *
 * 每轮先把第 d 层按「上一层邻居的平均下标」重排，再从末层往回扫一遍。排序键
 * 相同时退回旧下标、再退回 id —— 三条 tie-break 保证结果与输入顺序无关，
 * 同一张图每次打开都是同一个样子。
 */
function orderLayers(
  layers: string[][],
  adjacency: Map<string, string[]>,
): string[][] {
  const position = new Map<string, number>();
  const reindex = (): void => {
    layers.forEach((layer) => layer.forEach((id, index) => position.set(id, index)));
  };
  reindex();

  const sortAgainst = (layer: string[], reference: string[]): string[] => {
    const refPos = new Map(reference.map((id, index) => [id, index]));
    const weight = new Map<string, number>();
    for (const id of layer) {
      const near = (adjacency.get(id) ?? []).filter((other) => refPos.has(other));
      weight.set(
        id,
        near.length > 0
          ? near.reduce((sum, other) => sum + (refPos.get(other) ?? 0), 0) / near.length
          : position.get(id) ?? 0,
      );
    }
    return layer.slice().sort((a, b) => {
      const diff = (weight.get(a) ?? 0) - (weight.get(b) ?? 0);
      if (Math.abs(diff) > 1e-6) return diff < 0 ? -1 : 1;
      const oldDiff = (position.get(a) ?? 0) - (position.get(b) ?? 0);
      if (oldDiff !== 0) return oldDiff;
      return a < b ? -1 : a > b ? 1 : 0;
    });
  };

  for (let round = 0; round < 2; round += 1) {
    for (let depth = 1; depth < layers.length; depth += 1) {
      layers[depth] = sortAgainst(layers[depth], layers[depth - 1]);
    }
    reindex();
    for (let depth = layers.length - 2; depth >= 0; depth -= 1) {
      layers[depth] = sortAgainst(layers[depth], layers[depth + 1]);
    }
    reindex();
  }
  return layers;
}

/**
 * 层 → 坐标：一层一个块，块内竖直排、超 4 个折列，块按阅读顺序上货架。
 *
 * 块内**按列居中**而不是顶部对齐：一层只有 1 张卡时它落在整块的中线上，
 * 与旁边 4 张卡的块视觉平衡（否则短层永远贴顶，读起来像漏了节点）。
 */
function placeLayers(layers: string[][]): Map<string, LayoutPoint> {
  const blocks: LayerBlock[] = layers.map((layer) => {
    const cols = Math.max(1, Math.ceil(layer.length / ROWS_PER_COL));
    const deepest = Math.min(layer.length, ROWS_PER_COL);
    return {
      ids: layer,
      width: cols * COL_STEP,
      height: (deepest - 1) * ROW_STEP + NODE_BOX.height,
    };
  });

  // 先分组为行：放不下就换行（这一遍只算宽度，纵向居中要等知道行高）。
  // 浅层图（≤4 层）一律一排 —— 见 FLAT_LAYER_LIMIT 的说明。
  const foldable = blocks.length > FLAT_LAYER_LIMIT;
  const rows: LayerBlock[][] = [];
  let current: LayerBlock[] = [];
  let usedWidth = 0;
  for (const block of blocks) {
    const needed = current.length > 0 ? LAYER_GAP + block.width : block.width;
    if (foldable && current.length > 0 && usedWidth + needed > SHELF_WIDTH) {
      rows.push(current);
      current = [block];
      usedWidth = block.width;
      continue;
    }
    current.push(block);
    usedWidth += needed;
  }
  if (current.length > 0) rows.push(current);

  const placed = new Map<string, LayoutPoint>();
  let top = 0;
  for (const row of rows) {
    const rowHeight = Math.max(...row.map((block) => block.height));
    let left = 0;
    for (const block of row) {
      const centerY = top + rowHeight / 2;
      /*
       * 行槽按「块内最多行数」统一，不是按每列各自的行数：
       * 9 个叶子折成 4/4/1 三列时，末列只有 1 个 —— 若它自己居中，会落在
       * 两行之间，与左边两列的高低参差。统一行槽后末列占第一槽，整层齐平。
       */
      const linesInBlock = Math.min(block.ids.length, ROWS_PER_COL);
      block.ids.forEach((id, index) => {
        const col = Math.floor(index / ROWS_PER_COL);
        const line = index % ROWS_PER_COL;
        placed.set(id, {
          x: left + col * COL_STEP,
          y: centerY + (line - (linesInBlock - 1) / 2) * ROW_STEP,
        });
      });
      left += block.width + LAYER_GAP;
    }
    top += rowHeight + SHELF_ROW_GAP;
  }
  return placed;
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

/** 一个连通分量的完整布局：分层 → 层内排序 → 上货架 → 居中到原点 */
function layoutComponent(
  ids: string[],
  adjacency: Map<string, string[]>,
  metaOf: Map<string, NodeMeta>,
): Map<string, LayoutPoint> {
  if (ids.length === 1) return new Map([[ids[0], { x: 0, y: 0 }]]);
  const placed = placeLayers(orderLayers(buildLayers(ids, adjacency, metaOf), adjacency));

  // 居中到原点：分量拼版按包围盒对齐，先归零省掉一次偏移
  const bounds = boundsOf(placed.values());
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const centerY = (bounds.minY + bounds.maxY) / 2;
  for (const [id, point] of placed) {
    placed.set(id, { x: point.x - centerX, y: point.y - centerY });
  }
  return placed;
}

/**
 * 分量拼版：按高度从大到小放进「货架」，货架宽度固定为 SHELF_WIDTH。
 *
 * 为什么不用「全部叠在原点再让斥力分开」：那正是分量互相穿插的来源。货架
 * 摆放没有任何力学参与，分量之间必然不重叠，位置也完全可复现。
 */
function packComponents(
  components: Array<{ ids: string[]; points: Map<string, LayoutPoint> }>,
): Map<string, LayoutPoint> {
  const boxes = components.map((component) => ({
    ...component,
    rect: boundsOf(component.points.values()),
  }));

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
    if (cursorX > 0 && cursorX + width > SHELF_WIDTH) {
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
 * 没有边的孤立节点各自成一个分量，按货架排成整齐的一列。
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
  /** 类型与关系条数只用于「选根」，不参与排序，所以不必进布局的其他环节 */
  const metaOf = new Map(
    nodes.map((node) => [node.id, { type: node.type, relationCount: node.relationCount }] as const),
  );

  const laidOut = components.map((componentIds) => ({
    ids: componentIds,
    points: layoutComponent(componentIds, adjacency, metaOf),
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
