/**
 * React Flow 节点数组对账
 *
 * 为什么需要：`nodes` 是受控的，每次 props 派生出的「理想节点集」都会生成一批
 * 新对象；直接 `setNodes(derived)` 会把**全部**节点对象换掉，React Flow 只能
 * 逐个重渲染。而拖动一张卡实际只改了一个坐标 —— 其余节点保持原引用，React Flow
 * 与 EntityNode 的 memo 才有机会跳过。
 *
 * 判据只认「渲染相关内容」：坐标与 data。data 用浅比较而不是引用比较——
 * 上层每次派生都会重新构造 `{ node, color, plan }`，引用必然不同，而里面的值
 * （node 对象来自未重建的 doc、颜色与密度档是常量）大多没变。
 *
 * **选中态不归派生层管**（审阅 P1-8）：派生只描述「图长什么样」，选中是交互态，
 * 由画布单独同步（只碰真正翻转的那一两个节点）。这里对账时一律沿用当前节点的
 * `selected`，免得「重算一次 data 就把选中态抹掉」。
 */

export interface FlowNodeLike {
  id: string;
  position: { x: number; y: number };
  selected?: boolean;
  data: unknown;
}

/** data 浅比较：键数相同且每个值 Object.is 相等 */
function sameData(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== "object" || typeof right !== "object") return false;
  if (left === null || right === null) return false;
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) =>
    Object.is(
      (left as Record<string, unknown>)[key],
      (right as Record<string, unknown>)[key],
    ),
  );
}

export function reconcileNodes<T extends FlowNodeLike>(
  current: readonly T[],
  next: readonly T[],
): T[] {
  if (current.length !== next.length) return [...next];
  const byId = new Map(current.map((node) => [node.id, node]));
  let reused = 0;
  const merged = next.map((node) => {
    const prev = byId.get(node.id);
    if (!prev) return node;
    if (
      prev.position.x === node.position.x &&
      prev.position.y === node.position.y &&
      sameData(prev.data, node.data)
    ) {
      reused += 1;
      return prev;
    }
    // 重建节点：坐标 / data 变了，但选中态沿用当前值（派生层不带 selected）
    return prev.selected === node.selected
      ? node
      : ({ ...node, selected: prev.selected } as T);
  });
  // 全都能复用就返回原数组：React Flow 内部对数组引用做短路，省一次全量 diff
  return reused === next.length ? (current as unknown as T[]) : merged;
}

