/**
 * 一键整理 = 时间线压缩（outline-plan-spec v7.1 §8.10，FR-24）
 *
 * 语义（v10.1 修订）：整理是**全画布列压缩 + 列插入**，不再逐泳道各自压平——
 * 逐线压平会把副线刻意留出的空档吃掉，主线 / 副线事件的相对交错
 * （主线第 N 格对副线第 M 格）全被打乱。三步：
 *
 * ① 拆堆叠 = 在堆叠槽位**向全画布插入新列**：k 卡堆叠占 s..s+k-1，其后
 *    所有线的事件整体右移——新列插在相邻线下一事件前方，不吞并任何已有格
 *    （堆叠是临时草稿态，拆散是定稿态）。
 * ② 全局列压缩：只删「**所有泳道都空**」的列，首个占用列锚定不动——
 *    空档只要被任何一条线的事件占住就不会被吃掉；各线交错原样保留。
 *    单泳道时所有空档都全局为空，行为与逐线压平完全一致（单轨不动）。
 * ③ 时代段是压缩的硬边界：事件的时代归属按**原始槽号**定格，列压缩是
 *    单调映射，后段事件绝不越过前段事件（不跨段回缩）；段区间随成员
 *    重映射（§8.4），空段保跨度只平移（作者领地，RK-32）。
 *
 * zone/era 区间随成员重映射：移动前按旧区间记成员 id，移动后按成员
 * 新槽号 min/max 写回——整理前后框住的永远是同一组事件；空区间不动
 * （作者还没框东西，没有「跟着走」的语义）。
 *
 * 幂等：整理后所有全局为空的列已被删除，第二次整理零移动（moves 为空）。
 */
import type { ChainEvent } from "./chain";
import { chainOf, compareChain } from "./chain";
import type { EraRange } from "./eras";

/** 时代带区间类型与 eras.ts 同源（id/name/from/to），避免第二套几何 */
export type { EraRange };

/** 区域：一条泳道内的槽号区间（渲染层完整 DTO 的位置子集） */
export interface ZoneRange {
  id: string;
  laneId: string;
  fromSlot: number;
  toSlot: number;
}

export interface TidyResult {
  /** eventId → 新槽号（只有发生移动的事件才会出现在 Map 里） */
  moves: Map<string, number>;
  /** zoneId → [fromSlot, toSlot]（只有区间真的变了才出现） */
  zoneRemaps: Map<string, { fromSlot: number; toSlot: number }>;
  /** eraId → [fromSlot, toSlot]（同上） */
  eraRemaps: Map<string, { fromSlot: number; toSlot: number }>;
}

/** 整理前记录成员：zone 按旧区间 + 同线取成员（era 的成员由归属表直接算） */
function zoneMembersOf(
  events: readonly ChainEvent[],
  zones: readonly ZoneRange[],
): Map<string, Set<string>> {
  const zoneMembers = new Map<string, Set<string>>();
  for (const zone of zones) {
    const members = new Set<string>();
    for (const event of events) {
      if (event.laneId === zone.laneId && event.slot >= zone.fromSlot && event.slot <= zone.toSlot) {
        members.add(event.id);
      }
    }
    zoneMembers.set(zone.id, members);
  }
  return zoneMembers;
}

/** 成员新槽号的 bbox 写回；没有成员的区间保持原值不动 */
function remapRange(
  memberSlots: number[],
  original: { fromSlot: number; toSlot: number },
): { fromSlot: number; toSlot: number } {
  if (memberSlots.length === 0) return original;
  return { fromSlot: Math.min(...memberSlots), toSlot: Math.max(...memberSlots) };
}

/**
 * 事件 → 时代段序号（与 normalizeEras 同一归属规则：区间内属于该段，
 * 覆盖外就近并入——否则段会为了「收留」它而拉伸，压缩时又对不上号）。
 */
function eraIndexOf(eras: readonly EraRange[], slot: number): number {
  if (eras.length === 0) return -1;
  const inside = eras.findIndex((era) => slot >= era.fromSlot && slot <= era.toSlot);
  if (inside >= 0) return inside;
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  eras.forEach((era, index) => {
    const distance =
      slot < era.fromSlot ? era.fromSlot - slot : slot > era.toSlot ? slot - era.toSlot : 0;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  return best;
}

/**
 * 一键整理（时间线压缩）。纯函数：输入整盘事件 + 区间，输出「要写什么」，
 * 不直接改输入（调用方把 moves 应用到自己的状态机再落库）。
 */
export function tidyTimeline(
  events: readonly ChainEvent[],
  laneIds: readonly string[],
  zones: readonly ZoneRange[],
  eras: readonly EraRange[],
): TidyResult {
  const zoneMembers = zoneMembersOf(events, zones);

  const originalOf = new Map<string, number>();
  /** 事件 → 所属时代段（按**原始槽号**归属：整理不改变事件的时代归属） */
  const eraOf = new Map<string, number>();
  for (const event of events) {
    originalOf.set(event.id, event.slot);
    if (event.laneId !== null) eraOf.set(event.id, eraIndexOf(eras, event.slot));
  }

  // ① 拆堆叠 = 在堆叠槽位向全画布**插入新列**：k 卡堆叠占 s..s+k-1，
  //    其后所有线的事件整体右移——新列插在相邻线下一事件**前方**，
  //    不吞并链上 / 别线已有格（副线刻意留的空档不会被堆叠展开吃掉）。
  const insertions = new Map<number, number>();
  const stackIndex = new Map<string, number>();
  for (const laneId of laneIds) {
    const chain = chainOf(events, laneId);
    let start = 0;
    while (start < chain.length) {
      const slot = chain[start].slot;
      let end = start;
      while (end < chain.length && chain[end].slot === slot) end += 1;
      const size = end - start;
      if (size > 1) {
        insertions.set(slot, (insertions.get(slot) ?? 0) + size - 1);
        for (let j = 0; j < size; j += 1) stackIndex.set(chain[start + j].id, j);
      }
      start = end;
    }
  }
  /** 原始列 c 之前插入的新列总数（插在 s 之后 → 只影响 c > s） */
  const insertedBefore = (column: number): number => {
    let total = 0;
    for (const [slot, count] of insertions) {
      if (slot < column) total += count;
    }
    return total;
  };
  const slotOf = new Map<string, number>();
  for (const event of events) {
    if (event.laneId === null) continue;
    const j = stackIndex.get(event.id);
    slotOf.set(event.id, event.slot + insertedBefore(event.slot) + (j !== undefined ? j : 0));
  }

  // ② 全局列压缩：删「所有泳道都空」的列，首个占用列锚定（前导空档不动）。
  //    不同线同列的事件映射到同一新列——同时性 / 交错对位原样保留。
  const used = [...new Set(slotOf.values())].sort((a, b) => a - b);
  const anchor = used.length > 0 ? used[0] : 0;
  const compactOf = new Map<number, number>();
  used.forEach((slot, index) => compactOf.set(slot, anchor + index));
  /** 任意列的映射：占用列走 compactOf；空列扣掉左侧已删列数（era 边界同映） */
  const remapColumn = (column: number): number => {
    if (used.length === 0 || column <= anchor) return column;
    let usedBefore = 0;
    for (const u of used) {
      if (u < column) usedBefore += 1;
      else break;
    }
    return column - Math.max(0, column - anchor - usedBefore);
  };
  const finalOf = (eventId: string): number => {
    const slot = slotOf.get(eventId);
    if (slot === undefined) return originalOf.get(eventId) ?? 0;
    return compactOf.get(slot) ?? slot;
  };

  // ③ 净移动：终槽 ≠ 原槽才记（拆堆叠的中间位移不计——绕一圈回原位 = 零移动）
  const moves = new Map<string, number>();
  for (const eventId of slotOf.keys()) {
    const target = finalOf(eventId);
    if (target !== originalOf.get(eventId)) moves.set(eventId, target);
  }

  // ④ zone 区间按成员终槽 bbox 重映射（自动伸展 / 收缩；空区间不动）
  const zoneRemaps = new Map<string, { fromSlot: number; toSlot: number }>();
  for (const zone of zones) {
    const slots = [...(zoneMembers.get(zone.id) ?? [])]
      .map((id) => finalOf(id))
      .filter((slot) => slot >= 0);
    const next = remapRange(slots, { fromSlot: zone.fromSlot, toSlot: zone.toSlot });
    if (next.fromSlot !== zone.fromSlot || next.toSlot !== zone.toSlot) {
      zoneRemaps.set(zone.id, next);
    }
  }

  // ⑤ era 区间：非空段收窄到成员 bbox；空段保跨度只平移（领地语义 RK-32）
  const membersByEra: number[][] = eras.map(() => []);
  for (const [eventId, eraIdx] of eraOf) {
    if (eraIdx >= 0 && slotOf.has(eventId)) membersByEra[eraIdx].push(finalOf(eventId));
  }
  const eraRemaps = new Map<string, { fromSlot: number; toSlot: number }>();
  /** 原始列 → 终列：先吃掉堆叠插入、再吃掉列压缩 */
  const shiftColumn = (column: number): number =>
    remapColumn(column + insertedBefore(column));
  eras.forEach((era, index) => {
    const list = membersByEra[index];
    const next =
      list.length > 0
        ? { fromSlot: Math.min(...list), toSlot: Math.max(...list) }
        : (() => {
            const from = shiftColumn(era.fromSlot);
            return { fromSlot: from, toSlot: from + (era.toSlot - era.fromSlot) };
          })();
    if (next.fromSlot !== era.fromSlot || next.toSlot !== era.toSlot) {
      eraRemaps.set(era.id, next);
    }
  });

  return { moves, zoneRemaps, eraRemaps };
}

/**
 * 幂等判定：moves 为空即「已整理到位」——第二次整理零写入
 * （§17 守卫 9 的判定来源）。
 */
export function tidyIsNoop(result: TidyResult): boolean {
  return result.moves.size === 0;
}

/**
 * 链序单调校验（守卫 9）：展开后每个链的顺序与原链序一致且逐格递增 1。
 * 仅对单泳道压缩结果成立（多线交错保留时空洞按设计存在），用于单测对拍，
 * 运行时不调。
 */
export function assertChainOrderKept(
  before: readonly ChainEvent[],
  after: readonly ChainEvent[],
  laneId: string,
): boolean {
  const orderBefore = chainOf(before, laneId).map((event) => event.id);
  const orderAfter = chainOf(after, laneId).map((event) => event.id);
  if (orderBefore.join(",") !== orderAfter.join(",")) return false;
  const chain = chainOf(after, laneId);
  for (let index = 1; index < chain.length; index += 1) {
    if (chain[index].slot !== chain[index - 1].slot + 1) return false;
  }
  return true;
}

/** 应用移动后的纯视图（不改输入数组；测试与乐观更新共用） */
export function applySlotMoves(
  events: readonly ChainEvent[],
  moves: ReadonlyMap<string, number>,
): ChainEvent[] {
  return events
    .map((event) =>
      moves.has(event.id) ? { ...event, slot: moves.get(event.id) as number } : event,
    )
    .sort(compareChain);
}
