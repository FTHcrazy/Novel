/**
 * 待归类托盘（§7.1 / FR-03）：画布左缘固定竖条，laneId=null 的事件只渲染在这里。
 * 拖拽期间指针悬入 = 高亮提示，松手 = 转待归类（store.setDragTrayHint）。
 */
import { useCallback, useMemo, useRef, useState } from "react";
import { useOutlineStore, trayCount } from "../../store/useOutlineStore";
import { chainNumbers, looseEvents, type ChainEvent } from "@/shared/novel/outline";
import { sharedSearchHits } from "../../search-hits";
import type { OutlineEventDTO } from "@/shared/types/electron";
import { beginCardDrag } from "../../dragGesture";
import EventCard, { type CardActions } from "../EventCard";
import CastPicker from "../CastPicker";
import "./index.scss";

const asChain = (event: OutlineEventDTO): ChainEvent => ({
  id: event.id,
  laneId: event.laneId,
  slot: event.slot,
  sort: event.sort,
  breakBefore: event.breakBefore,
});

export default function OutlineTray() {
  const events = useOutlineStore((s) => s.events);
  const entities = useOutlineStore((s) => s.entities);
  const casts = useOutlineStore((s) => s.casts);
  const lanes = useOutlineStore((s) => s.lanes);
  const zones = useOutlineStore((s) => s.zones);
  const eras = useOutlineStore((s) => s.eras);
  const query = useOutlineStore((s) => s.query);
  const selEventId = useOutlineStore((s) => s.selEventId);
  const zoneArm = useOutlineStore((s) => s.zoneArm);
  // 只订阅真正影响渲染的两个布尔：整份 drag 进依赖会让拖拽每跨一格都重跑检索
  const dragging = useOutlineStore((s) => s.drag !== null);
  const dragToTray = useOutlineStore((s) => s.drag?.toTray ?? false);
  const selectEvent = useOutlineStore((s) => s.selectEvent);
  const armZone = useOutlineStore((s) => s.armZone);
  const removeCast = useOutlineStore((s) => s.removeCast);
  const addCast = useOutlineStore((s) => s.addCast);
  const setDragTrayHint = useOutlineStore((s) => s.setDragTrayHint);
  const finishDrag = useOutlineStore((s) => s.finishDrag);

  const rootRef = useRef<HTMLDivElement>(null);
  /** 加出场浮层：托盘也只渲染一份（每卡一套 Popover = 每卡一套状态机） */
  const [castPicker, setCastPicker] = useState<{
    eventId: string;
    anchor: { left: number; top: number };
  } | null>(null);
  const openCastPicker = useCallback(
    (id: string, anchor: DOMRect): void =>
      setCastPicker({
        eventId: id,
        anchor: { left: anchor.right - 18, top: anchor.bottom - 2 },
      }),
    [],
  );
  const loose = useMemo(() => looseEvents(events.map(asChain)), [events]);
  const numbers = useMemo(() => chainNumbers(loose), [loose]);
  const count = trayCount(events);
  /** 命中集合与画布 / 列表共用一次扫描（键是六个数组引用 + 关键词） */
  const searchHits = useMemo(
    () => sharedSearchHits({ events, entities, casts, lanes, zones, eras }, query),
    [events, entities, casts, lanes, zones, eras, query],
  );
  /** 事件 / 出场索引：避免逐卡 `events.find` + `casts.filter`（N² 与 N×M） */
  const eventById = useMemo(
    () => new Map(events.map((item) => [item.id, item])),
    [events],
  );
  const castsByEvent = useMemo(() => {
    const map = new Map<string, typeof casts>();
    for (const cast of casts) {
      const list = map.get(cast.eventId);
      if (list) list.push(cast);
      else map.set(cast.eventId, [cast]);
    }
    return map;
  }, [casts]);
  const actions = useMemo<CardActions>(
    () => ({
      onPointerDown: (id, e) => beginCardDrag(id, e),
      onClick: (id) => {
        // 包区域两步选点：托盘卡不参与（必须在线上），仅选中
        if (zoneArm) {
          armZone(null);
          return;
        }
        selectEvent(id);
      },
      onRemoveCast: (id, entityId) => {
        void removeCast(id, entityId);
      },
      onAddCast: (id, entityId) => {
        void addCast(id, entityId);
      },
      onOpenCastPicker: openCastPicker,
    }),
    [zoneArm, armZone, selectEvent, removeCast, addCast, openCastPicker],
  );

  return (
    <aside
      ref={rootRef}
      className={`ol-tray${dragToTray ? " is-hint" : ""}`}
      onDragOver={(e) => e.preventDefault()}
      onPointerEnter={() => {
        if (dragging) setDragTrayHint(true);
      }}
      onPointerLeave={() => {
        if (dragToTray) setDragTrayHint(false);
      }}
      onPointerUp={() => {
        if (dragToTray) void finishDrag(true);
      }}
    >
      <div className="ol-tray__head">
        待归类
        <span className="ol-tray__cnt">{count}</span>
      </div>
      {castPicker && (
        <CastPicker
          entities={entities}
          casts={castsByEvent.get(castPicker.eventId) ?? []}
          anchor={castPicker.anchor}
          open
          onOpenChange={(next) => {
            if (!next) setCastPicker(null);
          }}
          onPick={(entityId) => {
            void addCast(castPicker.eventId, entityId);
            setCastPicker(null);
          }}
        />
      )}
      <div className="ol-tray__list">
        {loose.length === 0 && (
          <div className="ol-tray__empty">
            没有待归类的事件
            <br />
            按 N 新建，或把时间格上的卡拖进来
          </div>
        )}
        {loose.map((item) => {
          const event = eventById.get(item.id);
          if (!event) return null;
          const own = castsByEvent.get(event.id) ?? [];
          return (
            <div className="ol-tray__item" key={event.id} data-event-id={event.id}>
              <EventCard
                event={event}
                chainNumber={numbers.get(event.id) ?? 1}
                casts={own}
                entities={entities}
                selected={selEventId === event.id}
                zoneArmTarget={zoneArm === event.id}
                dimmed={searchHits !== null && !searchHits.has(event.id)}
                actions={actions}
              />
            </div>
          );
        })}
      </div>
    </aside>
  );
}
