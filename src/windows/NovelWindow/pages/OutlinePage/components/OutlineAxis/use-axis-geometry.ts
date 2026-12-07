/**
 * 画布几何派生（渲染 / 虚拟化 / 连线的唯一口径）
 *
 * 从 OutlineAxis 拆出（AGENTS §6.2.2）：这一整块只是「数据 + 视口 → 坐标」的
 * 纯派生，与组件生命周期、事件处理无关，独立成文件后画布组件只保留编排。
 * 顺序不能乱：`chainMap → layout → cardBoxes` 是条依赖链，后一个吃前一个，
 * 所以全部放在同一个 hook 里按依赖顺序声明，避免调用方漏算某一级。
 *
 * 入参只收数据与实测卡高（`cardH`），不读 store：这样几何可以在测试里直接喂
 * 假数据验证，不必先起一个 store。
 */
import { useCallback, useMemo } from "react";
import {
  EV_W,
  GUTTER,
  ROW_GAP,
  ROW_H,
  STEP,
  boxFromRect,
  buildColBands,
  chainNumbers,
  chainOf,
  laneRowHeight,
  stackCardTop,
  type AxisDirection,
  type Box,
  type ChainEvent,
  type LaneBand,
} from "@/shared/novel/outline";
import type {
  OutlineCastDTO,
  OutlineEraDTO,
  OutlineEntityDTO,
  OutlineEventDTO,
  OutlineLaneDTO,
  OutlineZoneDTO,
} from "@/shared/types/electron";
import {
  compactedEras,
  maxSlotOf,
  PLACEHOLDER_ERA_ID,
} from "../../store/useOutlineStore";
import { sharedSearchHits } from "../../search-hits";
import {
  asChain,
  colXFallback,
  LANES_TOP,
  V_SLOT_PAD,
  V_SLOTS_TOP,
  ZONE_NEST_MAX,
  ZONE_NEST_STEP,
} from "./axis-geometry";
import { rangeOfSlots, rangeOfSpans, within } from "./virtual-range";
import type { AxisViewport } from "./use-viewport";

/** 空占格集合：无卡泳道共用一份，避免每次渲染新建 Set */
const EMPTY_CELLS: Set<string> = new Set();
/** 空成员表：无成员区域共用一份（渲染层 return null，不新建数组） */
const EMPTY_EVENTS: OutlineEventDTO[] = [];

export interface AxisGeometryInput {
  dir: AxisDirection;
  lanes: readonly OutlineLaneDTO[];
  events: readonly OutlineEventDTO[];
  entities: readonly OutlineEntityDTO[];
  casts: readonly OutlineCastDTO[];
  zones: readonly OutlineZoneDTO[];
  eras: readonly OutlineEraDTO[];
  query: string;
  /** 实测卡高（几何全部由它派生，写死会让卡底戳出行框） */
  cardH: number;
  /** 视口（画布自然坐标），决定哪些卡进树 */
  viewport: AxisViewport;
}

export interface AxisGeometry {
  sortedLanes: OutlineLaneDTO[];
  laneIndex: Map<string, number>;
  compacted: OutlineEraDTO[];
  slotCount: number;
  chainMap: Map<string, ChainEvent[]>;
  zoneMembers: (zone: OutlineZoneDTO) => OutlineEventDTO[];
  /** 区域视觉区间（成员卡槽位收包）：裁剪与嵌套判定同源 */
  zoneRanges: Map<string, { lane: string; from: number; to: number }>;
  zoneDepth: Map<string, number>;
  zoneNestByLane: Map<string, number>;
  laneBands: LaneBand[];
  fallbackBand: LaneBand;
  searchHits: Set<string> | null;
  layout: Map<string, { laneIdx: number; slot: number; stackIdx: number }>;
  chainNo: Map<string, number>;
  colBands: ReturnType<typeof buildColBands>;
  colX: (laneIdx: number) => number;
  cardBoxes: Map<string, Box>;
  zonesByEvent: Map<string, string[]>;
  /** 某泳道已被卡片占住的 (槽,堆叠层) 格：区域轮廓跳过这些格，不圈无关卡 */
  laneCardCells: (laneId: string) => Set<string>;
  /** 实测卡高（区域轮廓贴卡用） */
  cardH: number;
  rowPitch: number;
  slotRange: { from: number; to: number };
  laneRange: { from: number; to: number };
  /** 视口内的区域（已按 sort 排序）：区域轮廓不做全量渲染 */
  visibleZones: OutlineZoneDTO[];
  /** 视口内的时间段（占位段恒保留） */
  visibleEras: OutlineEraDTO[];
  visibleEvents: OutlineEventDTO[];
  castsByEvent: Map<string, OutlineCastDTO[]>;
  chainIndexOf: Map<string, { index: number; size: number }>;
  entitiesById: Map<string, OutlineEntityDTO>;
}

export function useAxisGeometry(input: AxisGeometryInput): AxisGeometry {
  const {
    dir,
    lanes,
    events,
    entities,
    casts,
    zones,
    eras,
    query,
    cardH,
    viewport,
  } = input;

  /** 纵向槽行距：不小于常量下限，且随实测卡高 + 呼吸位走 */
  const rowPitch = Math.max(ROW_H, cardH + ROW_GAP);

  const sortedLanes = useMemo(
    () => [...lanes].sort((a, b) => a.sort - b.sort),
    [lanes],
  );
  const laneIndex = useMemo(
    () => new Map(sortedLanes.map((lane, index) => [lane.id, index])),
    [sortedLanes],
  );
  const compacted = useMemo(() => compactedEras(eras), [eras]);
  // 画布列数要同时容纳「事件最大槽」与「时间段最大格」：右键在末尾新增时间段时
  // 段体会比事件更靠右，只按事件算会被缎带的 clip-path 裁掉。
  const slotCount = useMemo(() => {
    const maxSlot = maxSlotOf(events as OutlineEventDTO[]);
    return Math.max(
      maxSlot + 1,
      ...compacted.map((era) => era.toSlot + 1),
      3,
    );
  }, [events, compacted]);

  /** 链派生只做一次：layout / 序号 / 连线 / 泳道计数共用（此前每条线都重算一遍） */
  const chainMap = useMemo(() => {
    const chains = events.map(asChain);
    const map = new Map<string, ChainEvent[]>();
    for (const lane of sortedLanes) map.set(lane.id, chainOf(chains, lane.id));
    return map;
  }, [sortedLanes, events]);

  /** 区域成员（渲染唯一口径）：显式 memberIds 优先——同槽堆叠多卡时槽号区间
   *  表达不了「只包选中几张」；空数组（旧数据 / 兜底）退回槽号区间收包。
   *
   *  按泳道先分桶、再逐 zone 只扫本泳道事件：此前每个 zone 都 filter 全量
   *  events，而 zone 在每次渲染（含 hover 改色）都会重跑一遍（评审 P2-12）。
   *  成员表随 events / zones 变化建一次，渲染层只查表。 */
  const zoneMembersOf = useMemo(() => {
    const byLane = new Map<string, OutlineEventDTO[]>();
    for (const event of events) {
      if (event.laneId === null) continue;
      const bucket = byLane.get(event.laneId);
      if (bucket) bucket.push(event);
      else byLane.set(event.laneId, [event]);
    }
    const map = new Map<string, OutlineEventDTO[]>();
    for (const zone of zones) {
      const ids = zone.memberIds?.length ? new Set(zone.memberIds) : null;
      const laneEvents = byLane.get(zone.laneId);
      if (!laneEvents) {
        map.set(zone.id, EMPTY_EVENTS);
        continue;
      }
      map.set(
        zone.id,
        ids
          ? laneEvents.filter((event) => ids.has(event.id))
          : laneEvents.filter(
              (event) =>
                event.slot >= zone.fromSlot && event.slot <= zone.toSlot,
            ),
      );
    }
    return map;
  }, [events, zones]);

  const zoneMembers = useCallback(
    (zone: OutlineZoneDTO): OutlineEventDTO[] =>
      zoneMembersOf.get(zone.id) ?? EMPTY_EVENTS,
    [zoneMembersOf],
  );

  /** 区域视觉区间 = 成员卡的槽位收包（ZoneLayer 画的不是 fromSlot/toSlot 本身） */
  const zoneRanges = useMemo(() => {
    const map = new Map<string, { lane: string; from: number; to: number }>();
    for (const zone of zones) {
      const members = zoneMembersOf.get(zone.id) ?? EMPTY_EVENTS;
      if (members.length === 0) continue; // 空区不渲染，不参与嵌套
      let from = Number.POSITIVE_INFINITY;
      let to = Number.NEGATIVE_INFINITY;
      for (const member of members) {
        if (member.slot < from) from = member.slot;
        if (member.slot > to) to = member.slot;
      }
      map.set(zone.id, { lane: zone.laneId, from, to });
    }
    return map;
  }, [zones, zoneMembersOf]);

  /**
   * 区域嵌套深度：同泳道内两个区域**重叠**时，跨度大的当外层（框定范围大的
   * 区域包在外面、小的依次在内）；包含关系自然满足，跨度相等按 id 决胜负，
   * 保证包含关系单向、深度无环。
   */
  const zoneDepth = useMemo(() => {
    const depth = new Map<string, number>();
    for (const [id, range] of zoneRanges) {
      let level = 0;
      for (const [otherId, other] of zoneRanges) {
        if (otherId === id || other.lane !== range.lane) continue;
        const overlaps = other.from <= range.to && other.to >= range.from;
        if (!overlaps) continue;
        const spanDiff = other.to - other.from - (range.to - range.from);
        // 跨度大者在外；全等跨度 id 小的当外层（稳定且无环）
        if (spanDiff > 0 || (spanDiff === 0 && otherId < id)) level += 1;
      }
      depth.set(id, level);
    }
    return depth;
  }, [zoneRanges]);

  /** 每条泳道的最大嵌套深度：行带按它加高顶部留白，嵌套标签不压时代带 */
  const zoneNestByLane = useMemo(() => {
    const map = new Map<string, number>();
    for (const zone of zones) {
      const level = Math.min(zoneDepth.get(zone.id) ?? 0, ZONE_NEST_MAX);
      map.set(zone.laneId, Math.max(map.get(zone.laneId) ?? 0, level));
    }
    return map;
  }, [zones, zoneDepth]);

  /**
   * 横向泳道行带：行高 = 上留白 + 本行最大堆叠层数 × 卡高 + 层间距 + 下留白。
   * 行带是渲染（行框 / 卡位 / zone / 连线）、命中、落格高亮的唯一几何来源，
   * 不再假设「所有行一样高、每行只放一张卡」。
   * 含嵌套区域的行额外加高顶部留白：外层框逐级上移后标签仍落在自己行内，
   * 不会压住时代带 / 上一行。
   */
  const laneBands = useMemo(() => {
    // 每条泳道同槽最多几张卡 = 该行要竖向展开的层数
    const depths = sortedLanes.map((lane) => {
      const depthBySlot = new Map<number, number>();
      for (const item of chainMap.get(lane.id) ?? []) {
        depthBySlot.set(item.slot, (depthBySlot.get(item.slot) ?? 0) + 1);
      }
      return Math.max(1, ...depthBySlot.values());
    });
    const bands: LaneBand[] = [];
    let cursor = LANES_TOP;
    for (let i = 0; i < sortedLanes.length; i++) {
      const nest = zoneNestByLane.get(sortedLanes[i].id) ?? 0;
      const pad = nest > 1 ? (nest - 1) * ZONE_NEST_STEP : 0;
      const height = laneRowHeight(depths[i], cardH);
      bands.push({ top: cursor + pad, height: height + pad });
      cursor += height + pad;
    }
    return bands;
  }, [sortedLanes, chainMap, cardH, zoneNestByLane]);

  /** 行带兜底（泳道索引尚未同步时也不把卡画到画布外） */
  const fallbackBand = useMemo(
    () => ({ top: LANES_TOP, height: laneRowHeight(1, cardH) }),
    [cardH],
  );

  /** 搜索命中（标题/正文/别名 + 泳道/区域/时代带名）；null = 无搜索。
   *  与托盘 / 列表共用一次扫描（键是六个数组引用 + 关键词，见 search-hits）。 */
  const searchHits = useMemo(
    () => sharedSearchHits({ events, entities, casts, lanes, zones, eras }, query),
    [events, entities, casts, lanes, zones, eras, query],
  );

  /** 事件 → 卡片几何（横/纵统一）：{laneIdx, slot, stackIdx} */
  const layout = useMemo(() => {
    const map = new Map<
      string,
      { laneIdx: number; slot: number; stackIdx: number }
    >();
    for (const lane of sortedLanes) {
      const chain = chainMap.get(lane.id) ?? [];
      const perSlot = new Map<number, number>();
      for (const item of chain) {
        const stackIdx = perSlot.get(item.slot) ?? 0;
        perSlot.set(item.slot, stackIdx + 1);
        map.set(item.id, {
          laneIdx: laneIndex.get(lane.id) ?? 0,
          slot: item.slot,
          stackIdx,
        });
      }
    }
    return map;
  }, [sortedLanes, chainMap, laneIndex]);

  const chainNo = useMemo(() => {
    const merged = new Map<string, number>();
    for (const lane of sortedLanes) {
      for (const [id, no] of chainNumbers(chainMap.get(lane.id) ?? [])) {
        merged.set(id, no);
      }
    }
    return merged;
  }, [sortedLanes, chainMap]);

  /* ── 纵向列带：列宽随该列最大同槽堆叠数自适应撑开 ──
     同槽堆叠卡在纵向是横向排的，列宽写死 420 只放得下两张，第三张起会溢出
     列框、压穿区域线甚至压进邻列轨道——与横向「行高随堆叠深度展开」对偶，
     列宽也必须与堆叠深度同源（buildColBands）。命中 / 高亮 / 渲染共用这一份。 */
  const colBands = useMemo(() => {
    const depths = sortedLanes.map((lane) => {
      const bySlot = new Map<number, number>();
      for (const item of chainMap.get(lane.id) ?? []) {
        bySlot.set(item.slot, (bySlot.get(item.slot) ?? 0) + 1);
      }
      return Math.max(1, ...bySlot.values());
    });
    return buildColBands(depths);
  }, [sortedLanes, chainMap]);

  /** 纵向列左缘唯一来源：列带优先，缺列时退回常量列距 */
  const colX = useCallback(
    (laneIdx: number): number =>
      colBands[laneIdx]?.left ?? colXFallback(laneIdx),
    [colBands],
  );

  /**
   * 卡片矩形（横/纵统一坐标系）：连线端点落点、浮卡牵线避让、推进链绕行
   * 都消费这一份几何，不在渲染时各算一套坐标。
   */
  const cardBoxes = useMemo(() => {
    const map = new Map<string, Box>();
    for (const [id, geo] of layout) {
      const x =
        dir === "h"
          ? GUTTER + geo.slot * STEP + (STEP - EV_W) / 2
          : (colBands[geo.laneIdx]?.left ?? colXFallback(geo.laneIdx)) +
            geo.stackIdx * (EV_W + 8);
      const y =
        dir === "h"
          ? stackCardTop(
              (laneBands[geo.laneIdx] ?? fallbackBand).top,
              geo.stackIdx,
              cardH,
            )
          : V_SLOTS_TOP + geo.slot * rowPitch + V_SLOT_PAD;
      map.set(id, boxFromRect({ x, y, w: EV_W, h: cardH }));
    }
    return map;
  }, [layout, dir, laneBands, fallbackBand, cardH, rowPitch, colBands]);

  /* ── 视口虚拟化（outline-plan-spec §12.1「视口 ±10 列」）──
     此前无条件渲染全部事件卡：500 事件 ≈ 1.5 万 DOM 节点 + 500 个 antd
     Popover 状态机，进画布与任何一次重渲染都要付这笔固定成本。这里按
     scrollLeft / scrollTop（÷zoom 回到画布自然坐标）算出可见槽区间与可见
     泳道区间，区间外的卡不进 React 树；overscan 由虚拟化函数自身兜住，
     滚动时不会出现边缘卡片闪现。视口未测量（首帧 / jsdom）时退化为全可见。 */
  const slotRange = useMemo(
    () =>
      dir === "h"
        ? rangeOfSlots({
            scroll: viewport.x,
            size: viewport.w,
            origin: GUTTER,
            pitch: STEP,
          })
        : rangeOfSlots({
            scroll: viewport.y,
            size: viewport.h,
            origin: V_SLOTS_TOP,
            pitch: rowPitch,
          }),
    [dir, viewport, rowPitch],
  );
  const laneRange = useMemo(
    () =>
      dir === "h"
        ? rangeOfSpans({
            spans: laneBands.map((band) => ({
              start: band.top,
              length: band.height,
            })),
            scroll: viewport.y,
            size: viewport.h,
          })
        : rangeOfSpans({
            spans: colBands.map((band) => ({
              start: band.left,
              length: band.width,
            })),
            scroll: viewport.x,
            size: viewport.w,
          }),
    [dir, viewport, laneBands, colBands],
  );
  /** 可见事件（区间外的卡不渲染）；待归类事件不在这条通道上 */
  const visibleEvents = useMemo(
    () =>
      events.filter((event) => {
        if (event.laneId === null) return false;
        const geo = layout.get(event.id);
        if (!geo) return false;
        return within(slotRange, geo.slot) && within(laneRange, geo.laneIdx);
      }),
    [events, layout, slotRange, laneRange],
  );

  /**
   * 可见区域（视口裁剪）与可见时代段。
   *
   * 卡片虚拟化之后，框与线仍在全量渲染：区域轮廓本身是「成员格 × 邻居」的
   * 推演，几百个区域全量跑一遍，滚动时每帧都在付（评审 P2-12 的延伸）。区域
   * 按「泳道可见 + 区间与可见槽相交」裁剪；时代段只按槽区间裁剪（数量少，
   * 但同一份区间判断没必要每帧重复）。均按 sort 保序输出，渲染层不再排序。
   */
  const visibleZones = useMemo(() => {
    const list: OutlineZoneDTO[] = [];
    for (const zone of [...zones].sort((a, b) => a.sort - b.sort)) {
      const li = laneIndex.get(zone.laneId);
      if (li === undefined || !within(laneRange, li)) continue;
      const range = zoneRanges.get(zone.id);
      if (!range) continue;
      if (range.to < slotRange.from || range.from > slotRange.to) continue;
      list.push(zone);
    }
    return list;
  }, [zones, zoneRanges, laneIndex, laneRange, slotRange]);

  const visibleEras = useMemo(
    () =>
      compacted.filter(
        (era) =>
          era.id === PLACEHOLDER_ERA_ID ||
          (era.toSlot >= slotRange.from && era.fromSlot <= slotRange.to),
      ),
    [compacted, slotRange],
  );

  /* ── 每卡 O(N) 查找的公共索引：一遍建好，渲染时只查表 ──
     此前 renderCard 里每卡 casts.filter（N×M）、laneChain.findIndex（ΣK²）、
     EventCard 内 new Map(entities)（N×E），500 卡 × 500 实体是十万量级。 */
  const castsByEvent = useMemo(() => {
    const map = new Map<string, OutlineCastDTO[]>();
    for (const cast of casts) {
      const list = map.get(cast.eventId);
      if (list) list.push(cast);
      else map.set(cast.eventId, [cast]);
    }
    return map;
  }, [casts]);
  const chainIndexOf = useMemo(() => {
    const map = new Map<string, { index: number; size: number }>();
    for (const lane of sortedLanes) {
      const chain = chainMap.get(lane.id) ?? [];
      chain.forEach((item, index) => {
        map.set(item.id, { index: index + 1, size: chain.length });
      });
    }
    return map;
  }, [sortedLanes, chainMap]);
  const entitiesById = useMemo(
    () => new Map(entities.map((entity) => [entity.id, entity])),
    [entities],
  );

  /** 某泳道已占格（区域轮廓桥接用）：按泳道先分好桶，逐 zone 只查表 */
  const laneCells = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const event of events) {
      if (event.laneId === null) continue;
      const cell = `${event.slot},${layout.get(event.id)?.stackIdx ?? 0}`;
      const bucket = map.get(event.laneId);
      if (bucket) bucket.add(cell);
      else map.set(event.laneId, new Set([cell]));
    }
    return map;
  }, [events, layout]);
  const laneCardCells = useCallback(
    (laneId: string): Set<string> => laneCells.get(laneId) ?? EMPTY_CELLS,
    [laneCells],
  );

  /** 事件 → 所在区域 id 列表（区域 hover 时给成员卡打同色描边环） */
  const zonesByEvent = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const zone of zones) {
      for (const member of zoneMembers(zone)) {
        const list = map.get(member.id);
        if (list) list.push(zone.id);
        else map.set(member.id, [zone.id]);
      }
    }
    return map;
  }, [zones, zoneMembers]);

  return useMemo(() => ({
    sortedLanes,
    laneIndex,
    compacted,
    slotCount,
    chainMap,
    zoneMembers,
    zoneRanges,
    zoneDepth,
    zoneNestByLane,
    laneBands,
    fallbackBand,
    searchHits,
    layout,
    chainNo,
    colBands,
    colX,
    cardBoxes,
    zonesByEvent,
    laneCardCells,
    cardH,
    rowPitch,
    slotRange,
    laneRange,
    visibleEvents,
    visibleZones,
    visibleEras,
    castsByEvent,
    chainIndexOf,
    entitiesById,
  }), [
    sortedLanes,
    laneIndex,
    compacted,
    slotCount,
    chainMap,
    zoneMembers,
    zoneRanges,
    zoneDepth,
    zoneNestByLane,
    laneBands,
    fallbackBand,
    searchHits,
    layout,
    chainNo,
    colBands,
    colX,
    cardBoxes,
    zonesByEvent,
    laneCardCells,
    cardH,
    rowPitch,
    slotRange,
    laneRange,
    visibleEvents,
    visibleZones,
    visibleEras,
    castsByEvent,
    chainIndexOf,
    entitiesById,
  ]);
}
