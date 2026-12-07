/**
 * 泳道与事件切片（新增 / 改 / 删 / 落格）
 *
 * 从 useOutlineStore 拆出（AGENTS §6.2.2）：一个域一个切片文件，组装见
 * `../useOutlineStore.ts`。切片只认 `set` / `get`，不 import store 实例。
 */
import type { OutlineState, OutlineSlice } from "../outline-types";

import {
  commit,
  fb,
  adaptEras,
  persistShiftedEvents,
  PLACEHOLDER_ERA_ID,
} from "../outline-support";
import {
  deleteOutlineEvent,
  deleteOutlineLane,
  saveOutlineEra,
  saveOutlineEras,
  saveOutlineEvent,
  saveOutlineLane,
} from "../../../NovelPage/services/outline-service";
import { nextLaneName } from "@/shared/novel/outline";
import type { OutlineEventDTO, OutlineLaneDTO } from "@/shared/types/electron";

export type EventSlice = Pick<
  OutlineState,
  | "addLane"
  | "renameLane"
  | "deleteLane"
  | "addEvent"
  | "addEventAfter"
  | "addTrayEvent"
  | "patchEvent"
  | "placeEvent"
  | "deleteEvent"
>;

export const createEventSlice: OutlineSlice<EventSlice> = (set, get) => ({
  addLane: async () => {
    const project = get().project;
    if (!project) return;
    if (get().lanes.length >= 12) {
      void fb().message.warning("泳道已达上限（12 条）");
      return;
    }
    get().pushUndo();
    // 默认名：无线 = 主线；有线 = 副线 N（跳过已占用序号）——落库就有名字，
    // 行头不再出现「未命名时间线」，作者要改也是在这个名字上改
    const lane: OutlineLaneDTO = {
      id: `ol-l-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      name: nextLaneName(get().lanes.map((item) => item.name)),
      note: "",
      sort: get().lanes.length,
    };
    set({ lanes: [...get().lanes, lane] });
    await commit(saveOutlineLane({ ...lane, projectId: project.id }));
  },

  renameLane: async (laneId, name) => {
    const lane = get().lanes.find((item) => item.id === laneId);
    if (!lane) return;
    get().pushUndo();
    const next = { ...lane, name: name.trim().slice(0, 20) };
    set({
      lanes: get().lanes.map((item) => (item.id === laneId ? next : item)),
    });
    await commit(saveOutlineLane({ ...next, projectId: get().project?.id ?? "" }));
  },

  /** 删线：事件转待归类（槽号保留）+ 浮卡收回 + 线上 zone 随删 + era 收包（FR-13）
   *  §8.7 写「era 不受影响」，指的是不随线删除而消失/移位；成员被移出时间线后
   *  区间仍应按剩余成员收缩——否则守卫 7「槽位变更即自适应」在删线路径上失效。 */
  deleteLane: async (laneId) => {
    const state = get();
    const lane = state.lanes.find((item) => item.id === laneId);
    if (!lane || state.lanes.length <= 1) {
      if (state.lanes.length <= 1) void fb().message.warning("至少保留一条时间线");
      return;
    }
    const movedIds = new Set(
      state.events.filter((event) => event.laneId === laneId).map((event) => event.id),
    );
    const count = movedIds.size;
    get().pushUndo();
    const events = state.events.map((event) =>
      event.laneId === laneId ? { ...event, laneId: null } : event,
    );
    // 段可能因成员流失而收缩 → 后面的段左移；段内的卡必须跟着走
    const adapted = adaptEras(events, state.eras);
    const eras = adapted.eras;
    set({
      lanes: state.lanes.filter((item) => item.id !== laneId),
      events: adapted.events,
      // 浮卡宿主不在格里了：内存侧一并收回（守卫 11；DB 侧 lane-delete 已做）
      casts: state.casts.map((cast) =>
        movedIds.has(cast.eventId) && (cast.cardX !== null || cast.cardY !== null)
          ? { ...cast, cardX: null, cardY: null }
          : cast,
      ),
      zones: state.zones.filter((zone) => zone.laneId !== laneId),
      eras,
    });
    await commit(deleteOutlineLane(laneId));
    const projectId = state.project?.id;
    if (projectId) {
      // 被段位移带动的卡先落库（段收缩 → 后续段左移 → 段内卡跟走）
      await persistShiftedEvents(projectId, events, adapted.events);
      // 收缩过的时间段一次批量写：逐个 save 是 N 次 IPC + N 次 fsync
      // （删一条线可能牵动几十个 era，评审 P2-14）
      const changed = eras.filter((era) => {
        if (era.id === PLACEHOLDER_ERA_ID) return false;
        const before = state.eras.find((item) => item.id === era.id);
        return (
          before !== undefined &&
          (before.fromSlot !== era.fromSlot || before.toSlot !== era.toSlot)
        );
      });
      if (changed.length > 0) {
        await commit(saveOutlineEras(projectId, changed));
      }
    }
    void fb().message.success(
      `已删除「${lane.name || "未命名时间线"}」· ${count} 个事件转入待归类`,
    );
  },

  /** 新建事件（FR-02 / §8.7）：追加到当前泳道链尾并选中。
   *  锚点 = 选中事件 → 该线末槽 + 1；无选中 → 第一条线的末槽 + 1；
   *  一条线都没有 → 待归类托盘（没有「当前泳道」可追加）。 */
  addEvent: async (anchorId) => {
    const state = get();
    if (!state.project) return;
    get().pushUndo();
    const selected = anchorId
      ? state.events.find((event) => event.id === anchorId)
      : state.selEventId
        ? state.events.find((event) => event.id === state.selEventId)
        : null;
    const laneId =
      selected?.laneId ?? (state.lanes.length > 0
        ? [...state.lanes].sort((a, b) => a.sort - b.sort)[0].id
        : null);
    const laneEvents = laneId
      ? state.events.filter((event) => event.laneId === laneId)
      : [];
    const slot = laneEvents.length
      ? Math.max(...laneEvents.map((event) => event.slot)) + 1
      : 0;
    const event: OutlineEventDTO = {
      id: `ol-e-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      laneId,
      slot,
      sort: 0,
      breakBefore: false,
      title: "",
      body: "",
      whenText: "",
      starred: false,
    };
    // 新开一槽，槽位变更同样触发 era 自适应（守卫 7）
    const events = [...state.events, event];
    const adapted = adaptEras(events, state.eras);
    // 新卡自己也可能被段位移带偏（所在段收拢）：落库用最终槽号
    const placed = adapted.events.find((item) => item.id === event.id) ?? event;
    set({
      events: adapted.events,
      eras: adapted.eras,
      selEventId: event.id,
      zoneArm: null,
    });
    await commit(saveOutlineEvent({ ...placed, projectId: state.project.id }));
    await persistShiftedEvents(
      state.project.id,
      events,
      adapted.events,
      new Set([event.id]),
    );
  },

  /** 在此事件后新增（设计稿右键「＋ 在此事件后新增」）：不改整条链的顺序，
   *  只插到该事件所在格的堆叠尾——同槽 sort 取 max+1，视觉上落在它后面。 */
  addEventAfter: async (eventId) => {
    const state = get();
    const anchor = state.events.find((item) => item.id === eventId);
    if (!anchor || !state.project) return;
    get().pushUndo();
    const siblings = state.events.filter(
      (item) => item.id !== anchor.id && item.laneId === anchor.laneId && item.slot === anchor.slot,
    );
    const sort = siblings.length
      ? Math.max(...siblings.map((item) => item.sort)) + 1
      : anchor.sort + 1;
    const event: OutlineEventDTO = {
      id: `ol-e-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      laneId: anchor.laneId,
      slot: anchor.slot,
      sort,
      breakBefore: false,
      title: "",
      body: "",
      whenText: "",
      starred: false,
    };
    const events = [...state.events, event];
    const adapted = adaptEras(events, state.eras);
    const placed = adapted.events.find((item) => item.id === event.id) ?? event;
    set({
      events: adapted.events,
      eras: adapted.eras,
      selEventId: event.id,
      zoneArm: null,
    });
    await commit(saveOutlineEvent({ ...placed, projectId: state.project.id }));
    await persistShiftedEvents(
      state.project.id,
      events,
      adapted.events,
      new Set([event.id]),
    );
    void fb().message.success("已新建一段（插入同格堆叠尾）· 在右栏改标题");
  },

  /** 空白右键新增：lane=null 直接进待归类托盘（v7.0：绝不隐式吸附到格子） */
  addTrayEvent: async () => {
    const state = get();
    if (!state.project) return;
    get().pushUndo();
    const loose = state.events.filter((item) => item.laneId === null);
    const sort = loose.length ? Math.max(...loose.map((item) => item.sort)) + 1 : 0;
    const event: OutlineEventDTO = {
      id: `ol-e-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      laneId: null,
      slot: 0,
      sort,
      breakBefore: false,
      title: "",
      body: "",
      whenText: "",
      starred: false,
    };
    set({ events: [...state.events, event], selEventId: event.id, zoneArm: null });
    await commit(saveOutlineEvent({ ...event, projectId: state.project.id }));
    void fb().message.success("已创建待归类事件 · 拖到画布时间格松手即可入链");
  },

  patchEvent: async (id, patch) => {
    const state = get();
    const event = state.events.find((item) => item.id === id);
    if (!event || !state.project) return;
    get().pushUndo();
    const next = { ...event, ...patch };
    const events = state.events.map((item) => (item.id === id ? next : item));
    set({ events });
    await commit(saveOutlineEvent({ ...next, projectId: state.project.id }));
  },

  /** 落格（FR-03）：写 lane_id + slot；转待归类时浮卡收回（守卫 11） */
  placeEvent: async (id, laneId, slot) => {
    const state = get();
    const event = state.events.find((item) => item.id === id);
    if (!event || !state.project) return;
    if (event.laneId === laneId && event.slot === slot) return; // 落回原格零写入
    get().pushUndo();
    // 同槽堆叠：落在已占格时排到该格现有卡之后（否则 sort 相撞，顺序随机）
    const siblings = state.events.filter(
      (item) => item.id !== id && item.laneId === laneId && item.slot === slot,
    );
    const sort = siblings.length
      ? Math.max(...siblings.map((item) => item.sort)) + 1
      : 0;
    const next: OutlineEventDTO = { ...event, laneId, slot, sort };
    const events = state.events.map((item) => (item.id === id ? next : item));
    // 所有槽位变更路径都触发 era 自适应（守卫 7）
    const adapted = adaptEras(events, state.eras);
    const eras = adapted.eras;
    // 落格的卡也会被段位移带走：段收拢 / 让位后卡跟着走，才不会「框在左、卡在右」
    // （真机反馈：拖进第二段却停在该段开头右侧——段被收拢，卡留在旧槽）
    const landed = adapted.events.find((item) => item.id === id) ?? next;
    const casts =
      laneId === null
        ? state.casts.map((cast) =>
            cast.eventId === id ? { ...cast, cardX: null, cardY: null } : cast,
          )
        : state.casts;
    set({ events: adapted.events, eras, casts });
    await commit(saveOutlineEvent({ ...landed, projectId: state.project.id }));
    await persistShiftedEvents(
      state.project.id,
      events,
      adapted.events,
      new Set([id]),
    );
    for (const era of eras) {
      const before = state.eras.find((item) => item.id === era.id);
      if (
        !before ||
        before.fromSlot !== era.fromSlot ||
        before.toSlot !== era.toSlot
      ) {
        if (era.id !== PLACEHOLDER_ERA_ID) {
          await commit(saveOutlineEra({ ...era, projectId: state.project.id }));
        }
      }
    }
  },

  /** 删事件：级联删出场 + 清章节引用（主进程事务）+ era 收缩（FR-02） */
  deleteEvent: async (id) => {
    const state = get();
    if (!state.project) return;
    const removed = state.events.find((item) => item.id === id);
    get().pushUndo();
    const events = state.events.filter((item) => item.id !== id);
    // 删卡 → 段收缩 → 后续段左移：段内的卡跟着走
    const adapted = adaptEras(events, state.eras);
    const eras = adapted.eras;
    set({
      events: adapted.events,
      eras,
      casts: state.casts.filter((cast) => cast.eventId !== id),
      selEventId: state.selEventId === id ? null : state.selEventId,
    });
    await commit(deleteOutlineEvent(id));
    await persistShiftedEvents(state.project.id, events, adapted.events);
    for (const era of eras) {
      const before = state.eras.find((item) => item.id === era.id);
      if (
        !before ||
        before.fromSlot !== era.fromSlot ||
        before.toSlot !== era.toSlot
      ) {
        if (era.id !== PLACEHOLDER_ERA_ID) {
          await commit(saveOutlineEra({ ...era, projectId: state.project.id }));
        }
      }
    }
    void fb().message.success(
      `已删除「${removed?.title || "未命名事件"}」· Ctrl+Z 可撤销`,
    );
  },
});
