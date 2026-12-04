/**
 * 浮卡层：cardX/cardY 有值即画浮卡，并用虚线牵回宿主事件（设计稿 v9.4）
 *
 * 从 OutlineAxis 拆出（AGENTS §6.2.2）：浮卡有独立的拖拽会话与坐标系换算，
 * 与画布的事件卡 / 区域渲染无关，单独成文件后两边的 effect 不再互相牵制。
 */
import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "antd";
import type { OutlineCastDTO, OutlineEntityDTO } from "@/shared/types/electron";
import { freeLinkPath, type Box } from "@/shared/novel/outline";
import { ENTITY_TYPE_COLOR } from "../EventCard/constants";
import { useOutlineStore } from "../../store/useOutlineStore";

/** 浮卡层：cardX/cardY 有值即画浮卡 + 实线牵回宿主事件（设计稿 v9.4） */
export default function FloatLayer({
  casts,
  entities,
  boxes,
  zoom,
  onMove,
  onDropTarget,
  onDrop,
}: {
  casts: (OutlineCastDTO & { cardX: number; cardY: number })[];
  entities: OutlineEntityDTO[];
  /** 事件卡矩形（与画布渲染同源）：牵线端点、避让都按它算 */
  boxes: Map<string, Box>;
  /** 画布缩放：拖动位移是屏幕像素，回写画布坐标前要除掉 */
  zoom: number;
  onMove: (eventId: string, entityId: string, x: number, y: number) => void;
  /** 拖动经过事件卡：回传落点（父层据此高亮目标卡、让源 chip 淡出） */
  onDropTarget: (
    eventId: string,
    entityId: string,
    dropOn: string | null,
  ) => void;
  /** 松手落在事件卡上＝收纳；toEventId 等于宿主时父层收回卡内 */
  onDrop: (eventId: string, entityId: string, toEventId: string) => void;
}) {
  /** 拖动只改本地预览，松手一次落库（此前每帧 pointermove 都在写 IPC） */
  const [preview, setPreview] = useState<{
    key: string;
    x: number;
    y: number;
  } | null>(null);
  /** 正在拖的浮卡（设计稿 .fcard.dragging：抬起阴影 + pointer-events:none） */
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  /** 浮卡实测尺寸：宽度随名字变，牵线端点要落在胶囊轮廓上（不能用估算宽） */
  const [sizes, setSizes] = useState<Record<string, { w: number; h: number }>>(
    {},
  );
  const cardRefs = useRef(new Map<string, HTMLDivElement>());

  useLayoutEffect(() => {
    const measure = (): void => {
      const next: Record<string, { w: number; h: number }> = {};
      cardRefs.current.forEach((el, key) => {
        next[key] = { w: el.offsetWidth, h: el.offsetHeight };
      });
      setSizes((prev) => {
        const keys = Object.keys(next);
        const same =
          keys.length === Object.keys(prev).length &&
          keys.every(
            (key) =>
              prev[key]?.w === next[key].w && prev[key]?.h === next[key].h,
          );
        return same ? prev : next;
      });
    };
    measure();
    // hover 展开 ↩ / × 会把卡片撑宽，牵线端点要跟着重新落到轮廓上；
    // 观察不到时（jsdom）退回一次性测量，不影响逻辑。
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    cardRefs.current.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
    // 只在浮卡集合 / 实体名变化时重建观察：拖动改的是坐标，量高会强制每帧 layout
  }, [casts.length, entities]);

  if (casts.length === 0) return null;
  const keyOf = (cast: OutlineCastDTO): string =>
    `${cast.eventId}-${cast.entityId}`;
  const posOf = (
    cast: OutlineCastDTO & { cardX: number; cardY: number },
  ): { x: number; y: number } =>
    preview && preview.key === keyOf(cast)
      ? preview
      : { x: cast.cardX, y: cast.cardY };
  const drag = (
    cast: OutlineCastDTO & { cardX: number; cardY: number },
    e: React.PointerEvent,
  ): void => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const baseX = cast.cardX;
    const baseY = cast.cardY;
    let moved = false;
    let last = { x: baseX, y: baseY };
    /** 指针下方的事件卡（浮卡自身 pointer-events:none，不会挡住命中） */
    let dropOn: string | null = null;
    const cleanup = (): void => {
      window.removeEventListener("pointermove", onMoveEvt);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
    const finish = (commit: boolean): void => {
      cleanup();
      setPreview(null);
      setDraggingKey(null);
      onDropTarget(cast.eventId, cast.entityId, null);
      if (!commit || !moved) return;
      if (dropOn) {
        onDrop(cast.eventId, cast.entityId, dropOn);
        return;
      }
      onMove(cast.eventId, cast.entityId, last.x, last.y);
    };
    const onMoveEvt = (move: PointerEvent): void => {
      if (move.buttons === 0) {
        finish(false);
        return;
      }
      const dx = (move.clientX - startX) / zoom;
      const dy = (move.clientY - startY) / zoom;
      if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
      if (!moved) setDraggingKey(keyOf(cast));
      moved = true;
      last = { x: baseX + dx, y: baseY + dy };
      setPreview({ key: keyOf(cast), ...last });
      const under = document.elementFromPoint(
        move.clientX,
        move.clientY,
      ) as HTMLElement | null;
      const cardEl = under?.closest("[data-event-id]") as HTMLElement | null;
      const next = cardEl?.dataset.eventId ?? null;
      if (next !== dropOn) {
        dropOn = next;
        onDropTarget(cast.eventId, cast.entityId, dropOn);
      }
    };
    const onUp = (): void => finish(true);
    const onCancel = (): void => finish(false);
    window.addEventListener("pointermove", onMoveEvt);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
  };
  const allBoxes = [...boxes.values()];
  return (
    <div className="ol-free">
      <svg className="ol-free__links" width="100%" height="100%">
        {casts.map((cast) => {
          const host = boxes.get(cast.eventId);
          if (!host) return null;
          const pos = posOf(cast);
          const size = sizes[keyOf(cast)] ?? { w: 96, h: 28 };
          const card: Box = {
            left: pos.x,
            top: pos.y,
            right: pos.x + size.w,
            bottom: pos.y + size.h,
          };
          // 牵线颜色跟主题走（--app-outline-link 四套主题各自派生），
          // 角色类型色只留在浮卡左缘的 3px 身份条上（设计稿 --fc）
          return (
            <path
              key={keyOf(cast)}
              d={freeLinkPath(
                card,
                host,
                allBoxes.filter((box) => box !== host),
                size.h / 2,
                12,
              )}
              className="ol-free__line"
            />
          );
        })}
      </svg>
      {casts.map((cast) => {
        const entity = entities.find((item) => item.id === cast.entityId);
        const pos = posOf(cast);
        const key = keyOf(cast);
        const color = entity
          ? ENTITY_TYPE_COLOR[entity.type][0]
          : "var(--app-outline-link)";
        return (
          <div
            key={key}
            ref={(el) => {
              if (el) cardRefs.current.set(key, el);
              else cardRefs.current.delete(key);
            }}
            className={`ol-fcard${draggingKey === key ? " is-dragging" : ""}`}
            style={
              { left: pos.x, top: pos.y, "--fc": color } as React.CSSProperties
            }
            title={`${entity?.name ?? "?"}｜拖到别的事件卡上＝改成那一场出场`}
            onPointerDown={(e) => drag(cast, e)}
            onDoubleClick={(e) => {
              e.stopPropagation();
              // 双击看汇总（设计稿 selectChar）：右栏切到该角色
              useOutlineStore.getState().selectEvent(cast.eventId);
              useOutlineStore.getState().selectEntity(cast.entityId);
            }}
          >
            <span className="ol-fcard__av" style={{ background: color }}>
              {[...(entity?.name ?? "?")][0]}
            </span>
            <span className="ol-fcard__nm">{entity?.name ?? "?"}</span>
            <Button
              type="text"
              className="ol-fcard__btn"
              title="收回事件卡内"
              aria-label="收回事件卡内"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onMove(cast.eventId, cast.entityId, -1, -1);
              }}
            >
              ↩
            </Button>
            <Button
              type="text"
              className="ol-fcard__btn is-del"
              title="移除这处出场"
              aria-label="移除这处出场"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                void useOutlineStore
                  .getState()
                  .removeCast(cast.eventId, cast.entityId);
              }}
            >
              ×
            </Button>
          </div>
        );
      })}
    </div>
  );
}
