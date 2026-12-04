/**
 * 实体与出场切片（要素 / chip 浮卡 / 滚动定位）
 *
 * 从 useOutlineStore 拆出（AGENTS §6.2.2）：一个域一个切片文件，组装见
 * `../useOutlineStore.ts`。切片只认 `set` / `get`，不 import store 实例。
 */
import type { OutlineState, OutlineSlice } from "../outline-types";

import {
  commit,
  fb,
  entityName,
  castOf,
} from "../outline-support";
import {
  deleteOutlineEntity,
  moveOutlineCast,
  removeOutlineCast,
  saveOutlineEntity,
  setOutlineCast,
} from "../../../NovelPage/services/outline-service";
import type { OutlineCastDTO, OutlineEntityDTO } from "@/shared/types/electron";

export type CastSlice = Pick<
  OutlineState,
  | "addEntity"
  | "patchEntity"
  | "deleteEntity"
  | "addCast"
  | "removeCast"
  | "moveCast"
  | "setCastPosition"
  | "collectFloats"
  | "scrollToEvent"
>;

export const createCastSlice: OutlineSlice<CastSlice> = (set, get) => ({
  addEntity: async (type, name) => {
    const project = get().project;
    if (!project || !name.trim()) return;
    const entity: OutlineEntityDTO = {
      id: `ol-n-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      type,
      name: name.trim().slice(0, 40),
      aliases: "",
      body: "",
      colorSlot: "",
    };
    set({ entities: [...get().entities, entity] });
    await commit(saveOutlineEntity({ ...entity, projectId: project.id }));
  },

  /** 实体资料编辑（角色页做的别名 / 简介，工作台汇总卡可直接补） */
  patchEntity: async (id, patch) => {
    const state = get();
    const entity = state.entities.find((item) => item.id === id);
    if (!entity || !state.project) return;
    get().pushUndo();
    const next: OutlineEntityDTO = {
      ...entity,
      ...patch,
      name: (patch.name ?? entity.name).trim().slice(0, 40),
      aliases: (patch.aliases ?? entity.aliases).slice(0, 200),
      body: (patch.body ?? entity.body).slice(0, 2000),
    };
    set({
      entities: state.entities.map((item) => (item.id === id ? next : item)),
    });
    await commit(saveOutlineEntity({ ...next, projectId: state.project.id }));
  },

  /** 删实体：级联清出场 chip（主进程事务） */
  deleteEntity: async (entityId) => {
    const state = get();
    const entity = state.entities.find((item) => item.id === entityId);
    if (!entity) return;
    get().pushUndo();
    set({
      entities: state.entities.filter((item) => item.id !== entityId),
      casts: state.casts.filter((cast) => cast.entityId !== entityId),
      selEntityId: state.selEntityId === entityId ? null : state.selEntityId,
    });
    await commit(deleteOutlineEntity(entityId));
    void fb().message.success(`已删除「${entity.name}」及其出场记录`);
  },

  /** 添加出场：同一事件同一实体一枚 chip（FR-05，服务端幂等兜底） */
  addCast: async (eventId, entityId) => {
    const state = get();
    if (
      state.casts.some(
        (cast) => cast.eventId === eventId && cast.entityId === entityId,
      )
    ) {
      void fb().message.warning("这个事件里已经有一张了");
      return;
    }
    get().pushUndo();
    const sort = state.casts.filter((cast) => cast.eventId === eventId).length;
    const cast: OutlineCastDTO = {
      eventId,
      entityId,
      roleLabel: "",
      sort,
      cardX: null,
      cardY: null,
    };
    set({ casts: [...state.casts, cast] });
    await commit(setOutlineCast(cast));
  },

  /** 移除出场：只影响本处，提示其他处数量（FR-08） */
  removeCast: async (eventId, entityId) => {
    const state = get();
    get().pushUndo();
    set({
      casts: state.casts.filter(
        (cast) => cast.eventId !== eventId || cast.entityId !== entityId,
      ),
    });
    await commit(removeOutlineCast(eventId, entityId));
    const elsewhere = state.casts.filter(
      (cast) => cast.entityId === entityId && cast.eventId !== eventId,
    ).length;
    const name =
      state.entities.find((entity) => entity.id === entityId)?.name ?? "";
    void fb().message.success(
      `已移除「${name}」在这处出场` +
        (elsewhere > 0 ? ` · 它还在其他 ${elsewhere} 个事件里` : ""),
    );
  },

  /** 改挂（FR-23）：目标已有同实体 chip → 拦截（服务端同样拒绝） */
  moveCast: async (eventId, entityId, toEventId) => {
    if (eventId === toEventId) return;
    if (!get().events.some((event) => event.id === toEventId)) return;
    const ok = await moveOutlineCast(eventId, entityId, toEventId);
    if (!ok) {
      void fb().message.warning("这个事件里已经有一张了");
      return;
    }
    get().pushUndo();
    const state = get();
    const source = castOf(state.casts, eventId, entityId);
    set({
      casts: state.casts
        .filter(
          (cast) => !(cast.eventId === eventId && cast.entityId === entityId),
        )
        .concat({ ...source, eventId: toEventId, cardX: null, cardY: null }),
    });
    void fb().message.success(
      `已把「${entityName(state.entities, entityId)}」收进「${
        get().events.find((event) => event.id === toEventId)?.title || "未命名事件"
      }」`,
    );
  },

  /** 浮卡位置：拖动只更新坐标（视觉态，不进撤销栈）；负坐标 = 收回卡内 */
  setCastPosition: async (eventId, entityId, x, y) => {
    const state = get();
    const cast = state.casts.find(
      (item) => item.eventId === eventId && item.entityId === entityId,
    );
    if (!cast) return;
    const recall = x < 0 || y < 0;
    const next: OutlineCastDTO = {
      ...cast,
      cardX: recall ? null : x,
      cardY: recall ? null : y,
    };
    set({
      casts: state.casts.map((item) =>
        item.eventId === eventId && item.entityId === entityId ? next : item,
      ),
    });
    await commit(setOutlineCast(next));
  },

  /** 一键收回所有浮卡：与单卡「拖回宿主卡 = 收纳」同语义（视觉态） */
  collectFloats: async () => {
    const state = get();
    const floats = state.casts.filter(
      (cast) => cast.cardX !== null || cast.cardY !== null,
    );
    if (floats.length === 0) return;
    const floated = new Set(floats.map((c) => `${c.eventId}/${c.entityId}`));
    set({
      casts: state.casts.map((cast) =>
        floated.has(`${cast.eventId}/${cast.entityId}`)
          ? { ...cast, cardX: null, cardY: null }
          : cast,
      ),
    });
    await Promise.all(
      floats.map((cast) =>
        commit(setOutlineCast({ ...cast, cardX: null, cardY: null })),
      ),
    );
    void fb().message.success(`已收回 ${floats.length} 张浮卡`);
  },

  scrollToEvent: (eventId) => {
    set({
      scrollRequest: {
        eventId,
        token: (get().scrollRequest?.token ?? 0) + 1,
      },
    });
  },

  /** 「包一个区域」（FR-14a）：两步选点成区，跨线拦截 */
});
