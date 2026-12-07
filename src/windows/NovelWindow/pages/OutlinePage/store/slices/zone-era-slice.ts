/**
 * 区域与时间段切片（两步成区 / 样式 / 增删改）
 *
 * 从 useOutlineStore 拆出（AGENTS §6.2.2）：一个域一个切片文件，组装见
 * `../useOutlineStore.ts`。切片只认 `set` / `get`，不 import store 实例。
 */
import type { OutlineState, OutlineSlice } from "../outline-types";

import {
  commit,
  fb,
  asChain,
  asEraRange,
  adaptEras,
  persistShiftedEvents,
  mergeEraRanges,
  PLACEHOLDER_ERA_ID,
  ZONE_COLOR_SLOTS,
  ensurePlaceholderEra,
} from "../outline-support";
import {
  deleteOutlineEra,
  deleteOutlineZone,
  saveOutlineEra,
  saveOutlineEras,
  saveOutlineEvent,
  saveOutlineZone,
} from "../../../NovelPage/services/outline-service";
import {
  chainOf,
  resizeEra,
  resolveEraOverlaps,
} from "@/shared/novel/outline";
import type { OutlineEraDTO, OutlineZoneDTO } from "@/shared/types/electron";

export type ZoneEraSlice = Pick<
  OutlineState,
  | "createZoneFromPair"
  | "patchZone"
  | "deleteZone"
  | "addEraNextTo"
  | "addEraAt"
  | "patchEra"
  | "deleteEra"
>;

export const createZoneEraSlice: OutlineSlice<ZoneEraSlice> = (set, get) => ({
  createZoneFromPair: async (aId, bId) => {
    const state = get();
    const a = state.events.find((event) => event.id === aId);
    const b = state.events.find((event) => event.id === bId);
    if (!a || !b || !a.laneId || !b.laneId || a.laneId !== b.laneId) {
      void fb().message.warning("两个事件必须在同一条线的时间格上");
      return;
    }
    const project = state.project;
    if (!project) return;
    // 成员按**链序切片**：框选「第一章 → 目标章节」要包住链上从起点到目标
    // 的所有章节（含同槽堆叠的中间章节），只排除链序在目标之后的卡片——
    // 槽号区间做不到（同槽堆叠的邻卡会被卷进来），链上两点之间切片才可以
    const chain = chainOf(state.events.map(asChain), a.laneId);
    const ia = chain.findIndex((item) => item.id === aId);
    const ib = chain.findIndex((item) => item.id === bId);
    if (ia < 0 || ib < 0) return;
    const [lo, hi] = ia <= ib ? [ia, ib] : [ib, ia];
    const members = chain.slice(lo, hi + 1);
    const memberSlots = members.map((item) => item.slot);
    const from = Math.min(...memberSlots);
    const to = Math.max(...memberSlots);
    // 默认色从七色槽按已有区域数轮换（相邻区域不撞色）；用户仍可右键标签自定义
    const zone: OutlineZoneDTO = {
      id: `ol-z-${Date.now()}`,
      laneId: a.laneId,
      name: "",
      note: "",
      colorSlot: ZONE_COLOR_SLOTS[state.zones.length % ZONE_COLOR_SLOTS.length],
      shape: "brace",
      solid: false,
      filled: false,
      fromSlot: from,
      toSlot: to,
      // 显式成员＝链序切片（起点 → 目标含中间章节）；渲染按成员收包，
      // 同槽堆叠的邻卡（链序在目标之后）不会被卷进来
      memberIds: members.map((item) => item.id),
      sort: state.zones.length,
    };
    get().pushUndo();
    set({ zones: [...state.zones, zone], zoneArm: null });
    await commit(saveOutlineZone({ ...zone, projectId: project.id }));
    void fb().message.success(`已框住第 ${from + 1}-${to + 1} 格 · 双击标签改名`);
  },

  patchZone: async (id, patch) => {
    const state = get();
    const zone = state.zones.find((item) => item.id === id);
    if (!zone || !state.project) return;
    get().pushUndo();
    const next = { ...zone, ...patch };
    set({ zones: state.zones.map((item) => (item.id === id ? next : item)) });
    await commit(saveOutlineZone({ ...next, projectId: state.project.id }));
  },

  deleteZone: async (id) => {
    const zone = get().zones.find((item) => item.id === id);
    get().pushUndo();
    set({ zones: get().zones.filter((item) => item.id !== id) });
    await commit(deleteOutlineZone(id));
    void fb().message.success(
      `已删除区域「${zone?.name || "未命名区域"}」· 事件与角色都不受影响`,
    );
  },

  /** 时代带：前方 / 后方新增（默认 1 格紧贴，自动进改名，FR-15b）。
   *  锚点为 0 或占位段时不能直接取 from-1/0 —— 新段会与邻段重叠落库，
   *  这里统一跑一遍让位 + 收拢再写回。
   *  占位段（空白大纲首段）先转正再贴着新增：直接按占位过滤会把用户划下的
   *  领地整个吞掉——新段落在 0..0 顶替原段，视觉上就是「原来的时间段被吞」。 */
  addEraNextTo: async (eraId, before) => {
    const state = get();
    if (!state.project) return null;
    if (eraId === PLACEHOLDER_ERA_ID) {
      await get().patchEra(PLACEHOLDER_ERA_ID, {});
      const promoted = get()
        .eras.find((era) => era.id !== PLACEHOLDER_ERA_ID);
      if (!promoted) return null;
      return get().addEraAt(
        before ? promoted.fromSlot - 1 : promoted.toSlot + 1,
        0,
      );
    }
    const eras = state.eras.filter((era) => era.id !== PLACEHOLDER_ERA_ID);
    const anchor = eras.find((era) => era.id === eraId);
    const from = anchor
      ? before
        ? anchor.fromSlot - 1
        : anchor.toSlot + 1
      : 0;
    // 相邻新增默认 1 格（设计稿 addEraAdjacent）：就地改名 / 拖边拉伸由用户决定跨度
    return get().addEraAt(from, 0);
  },

  /** 新增时间段（默认 2 格＝span 1）并写回：让位 → 成员 bbox → 空洞收拢。
   *  返回新段 id，调用方据此立即进入就地改名（设计稿 inlineEraName）。 */
  addEraAt: async (slot, span = 1) => {
    const state = get();
    if (!state.project) return null;
    const eras = state.eras.filter((era) => era.id !== PLACEHOLDER_ERA_ID);
    const from = Math.max(0, Math.floor(slot));
    const to = Math.max(from, from + Math.max(0, Math.floor(span)));
    const era: OutlineEraDTO = {
      id: `ol-era-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name: "",
      note: "",
      colorSlot: "",
      fromSlot: from,
      toSlot: to,
      sort: eras.length,
    };
    get().pushUndo();
    const withNew = [...eras, era];
    const placed = resolveEraOverlaps(withNew, era.id, from, to);
    const adapted = adaptEras(
      state.events,
      mergeEraRanges(withNew, placed.eras),
    );
    const resolved = adapted.eras;
    // 新段把后面的段顶开 → 被顶开的段里的卡跟着走
    set({ eras: ensurePlaceholderEra(resolved), events: adapted.events });
    const saved = resolved.find((item) => item.id === era.id) ?? era;
    await commit(saveOutlineEra({ ...saved, projectId: state.project.id }));
    await persistShiftedEvents(state.project.id, state.events, adapted.events);
    for (const item of resolved) {
      if (item.id === era.id) continue;
      const beforeState = eras.find((prev) => prev.id === item.id);
      if (
        beforeState &&
        (beforeState.fromSlot !== item.fromSlot || beforeState.toSlot !== item.toSlot)
      ) {
        await commit(saveOutlineEra({ ...item, projectId: state.project.id }));
      }
    }
    void fb().message.success(
      `已新增时间段（第 ${saved.fromSlot + 1}-${saved.toSlot + 1} 格）· 双击名称就地改名`,
    );
    return era.id;
  },

  patchEra: async (id, patch) => {
    const state = get();
    const era = state.eras.find((item) => item.id === id);
    if (!era || !state.project) return;
    const next = { ...era, ...patch };
    // 非法区间直接拒绝：先校验再拍快照，避免撤销栈里塞一条空操作
    if (next.toSlot < next.fromSlot) return;
    get().pushUndo();
    const projectId = state.project.id;
    // 占位段「转正」：任何改名 / 改范围都让它变成普通段（落库）
    if (id === PLACEHOLDER_ERA_ID) {
      const real: OutlineEraDTO = { ...next, id: `ol-era-${Date.now()}` };
      const adapted = adaptEras(
        state.events,
        state.eras.filter((item) => item.id !== PLACEHOLDER_ERA_ID).concat(real),
      );
      const eras = ensurePlaceholderEra(adapted.eras);
      set({ eras, events: adapted.events });
      await commit(saveOutlineEra({ ...real, projectId }));
      await persistShiftedEvents(projectId, state.events, adapted.events);
      return;
    }
    // 手动改长度：编辑段新范围生效 → 邻段保跨度让位 → 空洞收拢；
    // 段被推动时它的卡 / 区域框一起走（只挪框不挪卡会读成「事件跑进别的时间段」）
    const realEras = state.eras.filter((item) => item.id !== PLACEHOLDER_ERA_ID);
    const resized = resizeEra(
      realEras.map(asEraRange),
      state.events.map(asChain),
      state.zones.map((zone) => ({
        id: zone.id,
        fromSlot: zone.fromSlot,
        toSlot: zone.toSlot,
      })),
      id,
      next.fromSlot,
      next.toSlot,
    );
    const eras = ensurePlaceholderEra(mergeEraRanges(realEras, resized.eras)).map(
      (item) => {
        if (item.id !== id) return item;
        // mergeEraRanges 只回填槽号、其余字段取自改动前的段：把 patch 里的
        // 非几何字段（改名 / 换色 / 备注）重新盖上，否则改名连内存都进不去
        //（UI 立刻显示旧名，落库自然也是旧名）。
        const meta = { ...patch } as Partial<OutlineEraDTO>;
        delete meta.fromSlot;
        delete meta.toSlot;
        return { ...item, ...meta };
      },
    );
    const events = state.events.map((event) => {
      const slot = resized.moves.get(event.id);
      return slot === undefined ? event : { ...event, slot };
    });
    const zones = state.zones.map((zone) => {
      const shift = resized.zoneShifts.get(zone.id);
      return shift ? { ...zone, ...shift } : zone;
    });
    set({ eras, events, zones });
    // 被编辑段本身无条件落库：改名 / 换色不产生槽位差，旧逻辑「只有区间变化
    // 才写库」会把新名字静默吞掉——重启后段名回退为空（空白大纲首次命名必踩）。
    const edited = eras.find((item) => item.id === id);
    if (edited && id !== PLACEHOLDER_ERA_ID) {
      await commit(saveOutlineEra({ ...edited, projectId }));
    }
    for (const item of eras) {
      if (item.id === id || item.id === PLACEHOLDER_ERA_ID) continue;
      const before = state.eras.find((prev) => prev.id === item.id);
      if (
        !before ||
        before.fromSlot !== item.fromSlot ||
        before.toSlot !== item.toSlot
      ) {
        await commit(saveOutlineEra({ ...item, projectId }));
      }
    }
    for (const event of events) {
      if (resized.moves.has(event.id)) {
        await commit(saveOutlineEvent({ ...event, projectId }));
      }
    }
    for (const zone of zones) {
      if (resized.zoneShifts.has(zone.id)) {
        await commit(saveOutlineZone({ ...zone, projectId }));
      }
    }
    if (resized.clamped) void fb().message.info("已顶到最左格");
    else if (resized.expanded) {
      void fb().message.info("长度已覆盖本段时间段内的全部事件");
    }
  },

  deleteEra: async (id) => {
    if (id === PLACEHOLDER_ERA_ID) return; // 占位段不可删（§8.5）
    const state = get();
    const era = state.eras.find((item) => item.id === id);
    get().pushUndo();
    // 删段后相邻段收拢：渲染层的 compactedEras 也会收拢，但它只搬段框——
    // 段内的卡必须同步跟着走，否则「框在左、卡在右」。这里一次算好并落库，
    // 保证重启后段与卡的相对位置与画布一致（不然又回到有洞的旧区间）。
    const adapted = adaptEras(
      state.events,
      state.eras.filter((item) => item.id !== id),
    );
    set({ eras: ensurePlaceholderEra(adapted.eras), events: adapted.events });
    await commit(deleteOutlineEra(id));
    if (state.project) {
      await persistShiftedEvents(state.project.id, state.events, adapted.events);
      const moved = adapted.eras.filter((item) => {
        const before = state.eras.find((prev) => prev.id === item.id);
        return (
          before !== undefined &&
          (before.fromSlot !== item.fromSlot || before.toSlot !== item.toSlot)
        );
      });
      if (moved.length > 0) {
        await commit(saveOutlineEras(state.project.id, moved));
      }
    }
    // 渲染层 compactedEras 会把空洞收拢：相邻段贴过来，事件槽号不变
    void fb().message.success(
      `已删除时间段「${era?.name || "未命名时间段"}」· 事件不受影响，相邻段已收拢`,
    );
  },

  /** 一键整理（FR-24）：链序展开 + zone/era 成员重映射 + 浮卡收回。
   *  真相只有一份：`shared/novel/outline/tidy.ts`（此前 store 里另有一套只改
   *  slot 的循环，区域框不跟随、浮卡不收回，且快照拍在原地修改之后导致撤销
   *  无效）。这里只负责「应用 + 落库」，且**先拍快照再产生新数组**。 */
});
