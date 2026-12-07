/**
 * 整理 / 撤销 / 拖拽切片（含命中判定）
 *
 * 从 useOutlineStore 拆出（AGENTS §6.2.2）：一个域一个切片文件，组装见
 * `../useOutlineStore.ts`。切片只认 `set` / `get`，不 import store 实例。
 */
import type {
  OutlineSnapshot,
  OutlineState,
  OutlineSlice,
} from "../outline-types";

import {
  commit,
  fb,
  asChain,
  asEraRange,
  adaptEras,
  UNDO_LIMIT,
  PLACEHOLDER_ERA_ID,
  ensurePlaceholderEra,
} from "../outline-support";
import { bulkSaveOutline } from "../../../NovelPage/services/outline-service";
import {
  hitHorizontal,
  hitVertical,
  tidyTimeline,
} from "@/shared/novel/outline";
import type { ColBand, LaneBand } from "@/shared/novel/outline";

export type TidyDragSlice = Pick<
  OutlineState,
  | "tidy"
  | "undo"
  | "pushUndo"
  | "focusEventBody"
  | "startDrag"
  | "updateDragTarget"
  | "setDragTrayHint"
  | "finishDrag"
  | "hitTest"
>;

export const createTidyDragSlice: OutlineSlice<TidyDragSlice> = (set, get) => ({
  tidy: () => {
    const state = get();
    if (!state.project) return;
    const realEras = state.eras.filter((era) => era.id !== PLACEHOLDER_ERA_ID);
    const result = tidyTimeline(
      state.events.map(asChain),
      state.lanes.map((lane) => lane.id),
      state.zones.map((zone) => ({
        id: zone.id,
        laneId: zone.laneId,
        fromSlot: zone.fromSlot,
        toSlot: zone.toSlot,
      })),
      realEras.map(asEraRange),
    );
    const hasFloats = state.casts.some(
      (cast) => cast.cardX !== null || cast.cardY !== null,
    );
    if (
      result.moves.size === 0 &&
      result.zoneRemaps.size === 0 &&
      result.eraRemaps.size === 0 &&
      !hasFloats
    ) {
      void fb().message.success("已整理：没有可收拢的空白时间格，画布上也没有浮卡");
      return;
    }
    // 快照必须在任何状态变更之前拍
    get().pushUndo();
    const events = state.events.map((event) => {
      const slot = result.moves.get(event.id);
      return slot === undefined ? event : { ...event, slot };
    });
    const zones = state.zones.map((zone) => {
      const range = result.zoneRemaps.get(zone.id);
      return range ? { ...zone, ...range } : zone;
    });
    const remapped = realEras.map((era) => {
      const range = result.eraRemaps.get(era.id);
      return range ? { ...era, ...range } : era;
    });
    // 重映射后仍要让位 / 收拢（区段可能因 bbox 变化互相顶到）；被搬动的段
    // 里的卡跟着走，整存一次落库
    const adapted = adaptEras(events, remapped);
    const eras = adapted.eras;
    // FR-24 ②：浮卡统一收回卡内（整理是定稿动作）
    const casts = state.casts.map((cast) =>
      cast.cardX === null && cast.cardY === null
        ? cast
        : { ...cast, cardX: null, cardY: null },
    );
    set({
      events: adapted.events,
      zones,
      eras: ensurePlaceholderEra(eras),
      casts,
    });
    // 闪光反馈：净移动的卡（拆堆叠绕一圈回原位的零移动不闪）。
    // 熄灭由 store 自持定时器负责——组件不本地追 token，否则切换
    // 大纲/时间轴视图重挂载时会重新起播一轮闪光
    const flashToken = (get().tidyFlash?.token ?? 0) + 1;
    set({ tidyFlash: { ids: [...result.moves.keys()], token: flashToken } });
    window.setTimeout(() => {
      if (get().tidyFlash?.token === flashToken) set({ tidyFlash: null });
    }, 2000);
    void commit(
      bulkSaveOutline(state.project.id, {
        lanes: state.lanes,
        events: adapted.events,
        entities: state.entities,
        casts,
        zones,
        eras,
      }),
    );
    void fb().message.success(
      `已整理：${result.moves.size} 张卡移动到位，区域与时间段自动跟随${hasFloats ? "，浮卡已收回" : ""}`,
    );
  },

  pushUndo: () => {
    const state = get();
    // 快照存引用而不是深拷贝：store 里所有写路径都是不可变更新
    // （map / filter / 展开），旧数组本身就成了冻结快照，叶子对象也不会被原地改。
    // 之前逐表 JSON.parse(JSON.stringify(...))，每次编辑要把六表（正文单条上限
    // 2 万字）序列化 + 反序列化，50 步栈常驻上百 MB——纯属为「万一有人原地改」
    // 交的保费。守卫见同目录 useOutlineStore.test.ts「快照共享引用」用例。
    const snapshot: OutlineSnapshot = {
      lanes: state.lanes,
      events: state.events,
      entities: state.entities,
      casts: state.casts,
      zones: state.zones,
      eras: state.eras,
      selEventId: state.selEventId,
    };
    const stack = [...state.undoStack, snapshot];
    if (stack.length > UNDO_LIMIT) stack.shift();
    set({ undoStack: stack });
  },

  /** Ctrl+Z（FR-26）：整体还原 + bulkSave 单事务落库 */
  undo: () => {
    const state = get();
    const stack = [...state.undoStack];
    const snapshot = stack.pop();
    if (!snapshot) {
      void fb().message.info("没有可撤销的操作");
      return;
    }
    set({
      undoStack: stack,
      lanes: snapshot.lanes,
      events: snapshot.events,
      entities: snapshot.entities,
      casts: snapshot.casts,
      zones: snapshot.zones,
      eras: snapshot.eras,
      selEventId: snapshot.selEventId,
    });
    if (state.project) {
      void commit(
        bulkSaveOutline(state.project.id, {
          lanes: snapshot.lanes,
          events: snapshot.events,
          entities: snapshot.entities,
          casts: snapshot.casts,
          zones: snapshot.zones,
          eras: snapshot.eras.filter((era) => era.id !== PLACEHOLDER_ERA_ID),
        }),
      );
    }
    void fb().message.success("已撤销（Ctrl+Z 可继续回退）");
  },

  focusEventBody: () => set({ bodyFocusToken: get().bodyFocusToken + 1 }),

  startDrag: (eventId, clientX, clientY) => {
    const event = get().events.find((item) => item.id === eventId);
    if (!event) return;
    set({
      drag: {
        eventId,
        from: { laneId: event.laneId, slot: event.slot },
        target: null,
        toTray: false,
        origin: { x: clientX, y: clientY },
      },
    });
  },

  updateDragTarget: (target) => {
    const drag = get().drag;
    if (!drag) return;
    set({ drag: { ...drag, target, toTray: false } });
  },

  setDragTrayHint: (on) => {
    const drag = get().drag;
    if (!drag) return;
    set({ drag: { ...drag, toTray: on, target: null } });
  },

  finishDrag: async (commit) => {
    const drag = get().drag;
    set({ drag: null });
    if (!drag || !commit) return;
    // 拖进托盘松手 = 转待归类（槽号保留，浮卡收回）
    if (drag.toTray) {
      if (drag.from.laneId === null) return; // 本就是待归类：吸回原位零写入
      await get().placeEvent(drag.eventId, null, drag.from.slot);
      void fb().message.success("已转入待归类 · 拖回时间格即可重新入链");
      return;
    }
    if (!drag.target) return;
    await get().placeEvent(drag.eventId, drag.target.laneId, drag.target.slot);
    if (drag.target.laneId !== drag.from.laneId) {
      const laneName =
        get().lanes.find((lane) => lane.id === drag.target?.laneId)?.name ?? "";
      void fb().message.success(
        `已移入「${laneName || "未命名时间线"}」第 ${drag.target.slot + 1} 格`,
      );
    }
    // 同一条时间线内挪格静默：卡片已落位、视觉自明，Toast 属噪音
  },

  hitTest: (x, y, slotsTop, bands, rowPitch) => {
    const state = get();
    // 渲染顺序 = sort 升序；命中必须用同一顺序，否则 lanes 数组乱序时落错行
    const laneIds = [...state.lanes]
      .sort((a, b) => a.sort - b.sort)
      .map((lane) => lane.id);
    if (laneIds.length === 0) return null;
    return state.dir === "h"
      ? hitHorizontal(x, y, laneIds, bands as readonly LaneBand[])
      : hitVertical(
          x,
          y,
          laneIds,
          slotsTop,
          rowPitch,
          bands as readonly ColBand[],
        );
  },
});
