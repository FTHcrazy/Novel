/**
 * 大纲 store 的内部支撑件（反馈桥 / 落库出口 / 变换小工具 / 常量）
 *
 * 从 useOutlineStore 拆出（AGENTS §6.2.2）。这些是各域切片都要用的底座：
 * 反馈桥与 `commit()` 决定「写失败怎么提示」，`adaptEras` / `mergeEraRanges`
 * 决定「槽位变更后时间段怎么自适应」。它们**不引用 store 实例**，所以切片
 * 可以放心 import，不会形成 `store → 切片 → store` 的循环。
 */
import { message as staticMessage, Modal as staticModal } from "antd";
import type { ModalFuncProps } from "antd";
import type {
  OutlineCastDTO,
  OutlineEntityDTO,
  OutlineEraDTO,
  OutlineEventDTO,
} from "@/shared/types/electron";
import {
  normalizeErasWithShifts,
  type ChainEvent,
  type EraRange,
} from "@/shared/novel/outline";
import { saveOutlineEvent } from "../../NovelPage/services/outline-service";

export const UNDO_LIMIT = 50;

// ── 反馈桥（antd v6：静态 message/Modal 消费不了上下文主题，控制台警告）
// store 不在组件树里拿不到 App.useApp()：OutlinePage 挂载时把实例桥进来，
// 未挂载（理论不可达）时退回静态 API，保证任何路径都有反馈出口。
type OutlineFeedback = {
  message: Pick<typeof staticMessage, "success" | "error" | "warning" | "info">;
  modal: (config: ModalFuncProps) => { destroy: () => void; update: (config: ModalFuncProps) => void };
};

let outlineFeedback: OutlineFeedback | null = null;

/** OutlinePage 挂载期注入 App 实例，卸载时传 null 解绑 */
export function bindOutlineFeedback(next: OutlineFeedback | null): void {
  outlineFeedback = next;
}

export function fb(): OutlineFeedback {
  if (outlineFeedback) return outlineFeedback;
  return {
    message: staticMessage,
    modal: (config) => staticModal.confirm(config),
  };
}

/**
 * 落库失败统一提示（§11.3-1）。
 *
 * 所有写路径都是「乐观更新 + 后台落库」，返回 false 表示主进程拒绝或事务
 * 失败（库被锁、磁盘满、项目已被别处删除）。此前一律忽略返回值，界面显示
 * 已保存、重启即丢。这里串行提示并做 2s 节流：一次批量操作连爆多条不刷屏，
 * 但绝不静默。
 */
let saveFailAt = 0;

function reportSaveFailure(): void {
  const now = Date.now();
  if (now - saveFailAt < 2000) return;
  saveFailAt = now;
  void fb().message.error("保存失败：改动只在当前窗口生效，请检查磁盘空间后重试");
}

/** 写路径统一出口：返回 false 即提示 */
export async function commit(pending: Promise<boolean>): Promise<boolean> {
  const ok = await pending;
  if (!ok) reportSaveFailure();
  return ok;
}

/** 事件 → 纯位置视图（算法层输入） */
export const asChain = (event: OutlineEventDTO): ChainEvent => ({
  id: event.id,
  laneId: event.laneId,
  slot: event.slot,
  sort: event.sort,
  breakBefore: event.breakBefore,
});

export const asEraRange = (era: OutlineEraDTO): EraRange => ({
  id: era.id,
  name: era.name,
  fromSlot: era.fromSlot,
  toSlot: era.toSlot,
});

/** 槽位变更路径统一收口：era 自适应（守卫 7/8）+ **段内卡跟随段位移**
 *
 *  让位 / 收拢只搬段框；不同步搬卡就会出现「框在左、卡在右」——真机反馈里
 *  「卡拖进第二段却停在段开头右侧」就是这条漏了（段从 4..5 收拢到 2..2，卡
 *  仍留在槽 4）。位移口径由 normalizeErasWithShifts 给出，这里落成新槽号。 */
export function adaptEras(
  events: OutlineEventDTO[],
  eras: OutlineEraDTO[],
): { events: OutlineEventDTO[]; eras: OutlineEraDTO[] } {
  const outcome = normalizeErasWithShifts(eras.map(asEraRange), events.map(asChain));
  // 归一化按 id 保序输出；写回 DTO
  const nextEras = eras.map((era) => {
    const next = outcome.eras.find((item) => item.id === era.id);
    return next
      ? { ...era, fromSlot: next.fromSlot, toSlot: next.toSlot }
      : era;
  });
  if (outcome.shifts.size === 0) return { events, eras: nextEras };
  const nextEvents = events.map((event) => {
    const delta = outcome.shifts.get(event.id);
    return delta === undefined
      ? event
      : { ...event, slot: Math.max(0, event.slot + delta) };
  });
  return { events: nextEvents, eras: nextEras };
}

/**
 * 被段位移带动的卡统一落库（调用方自己改的那张用 skip 排除，避免重复写）
 *
 * 这些卡的槽号变化是「段动」的连带结果，不写库则重启后卡回到旧槽、又跟段
 * 脱节。并行发起而不是串行 await：一次落格可能带动同段十几张卡。
 */
export async function persistShiftedEvents(
  projectId: string,
  before: readonly OutlineEventDTO[],
  after: readonly OutlineEventDTO[],
  skip?: ReadonlySet<string>,
): Promise<void> {
  const prev = new Map(before.map((event) => [event.id, event.slot]));
  const moved = after.filter((event) => {
    if (skip?.has(event.id)) return false;
    const slot = prev.get(event.id);
    return slot !== undefined && slot !== event.slot;
  });
  if (moved.length === 0) return;
  await commit(
    Promise.all(
      moved.map((event) => saveOutlineEvent({ ...event, projectId })),
    ).then((results) => results.every(Boolean)),
  );
}

/** 纯区间结果（EraRange）合并回渲染层 DTO：保住 note / colorSlot / sort */
export function mergeEraRanges(
  original: readonly OutlineEraDTO[],
  ranges: readonly EraRange[],
): OutlineEraDTO[] {
  const byId = new Map(original.map((era) => [era.id, era]));
  return ranges.map((range) => {
    const base = byId.get(range.id);
    return base
      ? { ...base, fromSlot: range.fromSlot, toSlot: range.toSlot }
      : {
          id: range.id,
          name: range.name,
          note: "",
          colorSlot: "",
          sort: 0,
          fromSlot: range.fromSlot,
          toSlot: range.toSlot,
        };
  });
}

/** 空画布占位段（FR-15a）：UI 态不落库；改名 / 新增段后「转正」 */
export const PLACEHOLDER_ERA_ID = "__placeholder__";

/**
 * 区域默认色槽（与 OutlineAxis 的 ZONE_SLOTS / ZONE_COLOR 同一组七色）：
 * 新建区域按下标轮换取色，相邻区域不撞色；colorSlot 仍可经样式浮层自定义。
 */
export const ZONE_COLOR_SLOTS = [
  "teal",
  "rose",
  "blue",
  "amber",
  "purple",
  "green",
  "orange",
] as const;

export function ensurePlaceholderEra(eras: OutlineEraDTO[]): OutlineEraDTO[] {
  if (eras.length > 0) return eras;
  return [
    {
      id: PLACEHOLDER_ERA_ID,
      name: "",
      note: "",
      colorSlot: "",
      fromSlot: 0,
      toSlot: 2,
      sort: 0,
    },
  ];
}

/** 装载代次：显式切换大纲时旧请求可能还在飞，迟到的旧结果不得覆盖新选中的
 *  项目与它刚编辑过的选中态。每次 load 领一个号，只有最新号能写状态。 */
let outlineLoadSeq = 0;

export const nextLoadSeq = (): number => {
  outlineLoadSeq += 1;
  return outlineLoadSeq;
};
export const currentLoadSeq = (): number => outlineLoadSeq;
/** 作废在途装载（测试隔离用） */
export const invalidateLoadSeq = (): void => {
  outlineLoadSeq += 1;
};

/** 出场汇总里的实体名（找不到时兜底「出场」） */
export function entityName(entities: OutlineEntityDTO[], entityId: string): string {
  return entities.find((entity) => entity.id === entityId)?.name ?? "出场";
}

export function castOf(
  casts: OutlineCastDTO[],
  eventId: string,
  entityId: string,
): OutlineCastDTO {  const found = casts.find(
    (cast) => cast.eventId === eventId && cast.entityId === entityId,
  );
  return (
    found ?? {
      eventId,
      entityId,
      roleLabel: "",
      sort: 0,
      cardX: null,
      cardY: null,
    }
  );
}
