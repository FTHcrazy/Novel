/**
 * 画布手势接线（整卡拖拽 / chip 拖出 / Ctrl+滚轮缩放）
 *
 * 从 OutlineAxis 拆出（AGENTS §6.2.2）。三件事共同点：都是**命令式 DOM 手势**
 * ——window 级 pointer 监听、fixed 幽灵直接改 style、原生 wheel 监听（React 的
 * onWheel 在根上 passive，preventDefault 无效）。这类代码只跟坐标与会话状态
 * 打交道，跟画布 JSX 无关，混在组件里会把「渲染什么」和「怎么跟手」搅在一起。
 */
import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { Dispatch, PointerEvent as ReactPointerEvent, SetStateAction } from "react";
import { STEP, type AxisDirection, type ColBand, type LaneBand } from "@/shared/novel/outline";
import type { OutlineCastDTO, OutlineEntityDTO } from "@/shared/types/electron";
import { useOutlineStore } from "../../store/useOutlineStore";
import { ENTITY_TYPE_COLOR } from "../EventCard/constants";
import { V_SLOTS_TOP } from "./axis-geometry";
import type { EraEdge, EraPreview } from "./EraLayer";

export interface CastDragSession {
  eventId: string;
  entityId: string;
  dropOn: string | null;
  kind: "chip" | "float";
}

export interface CastGhost {
  entityId: string;
  color: string;
  x: number;
  y: number;
}

/**
 * 整卡拖拽：window 级 pointer 跟随
 *
 * 旧实现把监听挂在 .ol-axis 上、且用「画布相对坐标」定位 fixed 的 ghost：
 * ① 从托盘拖出时指针在 axis 外，move/up 都收不到 → ghost 不跟随；
 * ② 点托盘卡片的 pointerup 落在 axis 外 → drag 不清除 → ghost 残留左下角。
 * 统一改 window 监听 + 视口坐标（fixed 元素唯一正确的坐标系）。
 */
export function useCardDragGesture(options: {
  dragging: boolean;
  dir: AxisDirection;
  zoom: number;
  laneBands: LaneBand[];
  colBands: ColBand[];
  rowPitch: number;
  /** 几何基准（hitTest 用画布自然坐标，与渲染同一套） */
  canvasRef: RefObject<HTMLDivElement | null>;
  /** 跟手幽灵（整卡副本，位置直接改 style，不走 React 渲染） */
  ghostRef: RefObject<HTMLDivElement | null>;
}): void {
  const {
    dragging,
    dir,
    zoom,
    laneBands,
    colBands,
    rowPitch,
    canvasRef,
    ghostRef,
  } = options;

  /** 抓取偏移（指针相对卡片左上角）：整卡跟手时保持按下点不动，而不是跳到指针下方 */
  const grabRef = useRef({ x: 14, y: 12 });

  useEffect(() => {
    if (!dragging) return undefined;

    const toCanvasX = (clientX: number, rectLeft: number): number =>
      (clientX - rectLeft) / zoom;
    const toCanvasY = (clientY: number, rectTop: number): number =>
      (clientY - rectTop) / zoom;

    // ghost 初始位置 = pointerdown 的视口坐标（只设一次，之后由 pointermove 直接改 DOM，
    // 不走 React 渲染，避免 target 更新时把它们重置回起点）。
    // 整卡跟手：按「指针相对卡左上角」的偏移定位，卡片不会在手指下跳动（设计稿
    // .ev-wrap.moving 是整卡 fixed 跟随，不是从指针处冒出一张新卡）。
    const dragState = useOutlineStore.getState().drag;
    const origin = dragState?.origin;
    if (ghostRef.current && origin && dragState) {
      const cardEl = document.querySelector<HTMLElement>(
        `[data-event-id="${dragState.eventId}"]`,
      );
      const rect = cardEl?.getBoundingClientRect();
      grabRef.current =
        rect && rect.width > 0
          ? { x: origin.x - rect.left, y: origin.y - rect.top }
          : { x: 14, y: 12 };
      ghostRef.current.style.left = `${origin.x - grabRef.current.x}px`;
      ghostRef.current.style.top = `${origin.y - grabRef.current.y}px`;
    }

    const onMove = (e: PointerEvent): void => {
      const state = useOutlineStore.getState();
      if (!state.drag) return;
      if (ghostRef.current) {
        ghostRef.current.style.left = `${e.clientX - grabRef.current.x}px`;
        ghostRef.current.style.top = `${e.clientY - grabRef.current.y}px`;
      }
      const under = e.target as HTMLElement | null;
      if (under?.closest?.(".ol-tray")) return; // 托盘的 enter/leave 自己管 toTray
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const inCanvas =
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top &&
        e.clientY <= rect.bottom;
      const target = inCanvas
        ? dir === "h"
          ? state.hitTest(
              toCanvasX(e.clientX, rect.left),
              toCanvasY(e.clientY, rect.top),
              0,
              laneBands,
            )
          : state.hitTest(
              toCanvasX(e.clientX, rect.left),
              toCanvasY(e.clientY, rect.top),
              V_SLOTS_TOP,
              colBands,
              rowPitch,
            )
        : null;
      // 目标没变就不重复写 store（拖拽期间避免每帧无谓重渲染）
      const prev = state.drag.target;
      if (
        prev?.laneId !== target?.laneId ||
        prev?.slot !== target?.slot ||
        (prev === null) !== (target === null)
      ) {
        state.updateDragTarget(target);
      }
    };
    const onUp = (): void => {
      const state = useOutlineStore.getState();
      if (state.drag) void state.finishDrag(true);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragging, dir, laneBands, rowPitch, zoom, colBands, canvasRef, ghostRef]);
}

/**
 * chip 拖拽：拖到别的卡改挂，拖到空白成浮卡（FR-22 / FR-23）
 *
 * 早期 chip 上没有任何拖动逻辑（浮卡能力不可达），moveCast 也没有调用点。
 * 用 window 监听而不是 pointer capture：幽灵要把指针移到卡外才可见。
 */
export function useCastDragGesture(options: {
  zoom: number;
  entities: readonly OutlineEntityDTO[];
  /** 画布容器：把松手点换算成浮卡坐标（自然坐标） */
  canvasRef: RefObject<HTMLDivElement | null>;
  /** chip 拖拽幽灵（fixed，跟手；用 ref 改位置，避免每帧 React 渲染整块画布） */
  castGhostRef: RefObject<HTMLDivElement | null>;
  setCastDrag: Dispatch<SetStateAction<CastDragSession | null>>;
  setCastGhost: Dispatch<SetStateAction<CastGhost | null>>;
}): (cast: OutlineCastDTO, e: ReactPointerEvent) => void {
  const {
    zoom,
    entities,
    canvasRef,
    castGhostRef,
    setCastDrag,
    setCastGhost,
  } = options;

  return useCallback(
    (cast: OutlineCastDTO, e: ReactPointerEvent): void => {
      if (e.button !== 0) return;
      const moveCast = useOutlineStore.getState().moveCast;
      const setCastPosition = useOutlineStore.getState().setCastPosition;
      const entity = entities.find((item) => item.id === cast.entityId);
      const color = entity
        ? ENTITY_TYPE_COLOR[entity.type][0]
        : "var(--app-text-muted)";
      const startX = e.clientX;
      const startY = e.clientY;
      let started = false;
      const cleanup = (): void => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };
      /** 指针下方的事件卡（含源卡：拖回源卡＝放回原位，不做任何改动） */
      const targetUnder = (x: number, y: number): string | null => {
        const el = document.elementFromPoint(x, y) as HTMLElement | null;
        const card = el?.closest("[data-event-id]") as HTMLElement | null;
        return card?.dataset.eventId ?? null;
      };
      const onMove = (move: PointerEvent): void => {
        if (move.buttons === 0) {
          cleanup();
          setCastDrag(null);
          setCastGhost(null);
          return;
        }
        if (!started) {
          if (
            Math.abs(move.clientX - startX) < 4 &&
            Math.abs(move.clientY - startY) < 4
          ) {
            return;
          }
          started = true;
          // 设计稿：拖出即生成一张跟手的浮卡幽灵（--fc = 实体类型色）
          setCastGhost({
            entityId: cast.entityId,
            color,
            x: move.clientX,
            y: move.clientY,
          });
        }
        if (castGhostRef.current) {
          castGhostRef.current.style.left = `${move.clientX - 16}px`;
          castGhostRef.current.style.top = `${move.clientY - 15}px`;
        }
        const under = targetUnder(move.clientX, move.clientY);
        // 源卡不高亮（拖回原处不算落点）
        const dropOn = under && under !== cast.eventId ? under : null;
        setCastDrag((prev) =>
          prev && prev.dropOn === dropOn
            ? prev
            : {
                eventId: cast.eventId,
                entityId: cast.entityId,
                dropOn,
                kind: "chip",
              },
        );
      };
      const onUp = (up: PointerEvent): void => {
        cleanup();
        setCastDrag(null);
        setCastGhost(null);
        if (!started) return; // 只是点了一下：交给 onClick 做汇总
        const under = targetUnder(up.clientX, up.clientY);
        if (under === cast.eventId) return; // 拖回原卡＝放回原位
        if (under) {
          void moveCast(cast.eventId, cast.entityId, under);
          return;
        }
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        const x = (up.clientX - rect.left) / zoom - 30;
        const y = (up.clientY - rect.top) / zoom - 14;
        if (x < 0 || y < 0) return; // 拖出画布 = 取消，归属不变
        void setCastPosition(cast.eventId, cast.entityId, x, y);
      };
      const onCancel = (): void => {
        cleanup();
        setCastDrag(null);
        setCastGhost(null);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    },
    [entities, zoom, canvasRef, castGhostRef, setCastDrag, setCastGhost],
  );
}

/**
 * 画布缩放：Ctrl/⌘ + 滚轮（0.5–2）
 *
 * React 的 onWheel 在根上是 passive 的，preventDefault 必须走原生监听；
 * 监听挂画布容器（横/纵两分支共用引用），切方向时重挂。
 */
export function useWheelZoom(
  canvasRef: RefObject<HTMLDivElement | null>,
  dir: AxisDirection,
): void {
  useEffect(() => {
    const node = canvasRef.current;
    if (!node) return undefined;
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const z = useOutlineStore.getState().zoom;
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1;
      useOutlineStore.getState().setZoom(Math.round(z * factor * 100) / 100);
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [canvasRef, dir]);
}

/**
 * 时间段拖边改范围：拖动只做本地预览，松手一次提交
 *
 * 基准必须跟渲染同一坐标系（era 入参取自 compactedEras 已收拢的结果），否则
 * 存在空洞时按下位置与视觉位置不一致、松手会跳。副作用（patchEra）放在
 * pointerup 而不是 setState updater 里：StrictMode 会把 updater 调两次，
 * 那就是双份撤销 + 双份落库。
 */
export function useEraResize(options: {
  zoom: number;
  /** 纵向槽行距（吸附步长按主轴切换） */
  rowPitch: number;
  previewRef: RefObject<EraPreview | null>;
  setPreview: Dispatch<SetStateAction<EraPreview | null>>;
  onCommit: (
    eraId: string,
    from: number,
    to: number,
  ) => void;
}): (
  era: { id: string; fromSlot: number; toSlot: number },
  edge: EraEdge,
  e: ReactPointerEvent,
) => void {
  const { zoom, rowPitch, previewRef, setPreview, onCommit } = options;

  return useCallback(
    (
      era: { id: string; fromSlot: number; toSlot: number },
      edge: EraEdge,
      e: ReactPointerEvent,
    ): void => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startY = e.clientY;
      const baseFrom = era.fromSlot;
      const baseTo = era.toSlot;
      /** 吸附格边界：只有真的移动过半格才认（与设计稿 Math.round 同口径） */
      let moved = false;
      const onMove = (move: PointerEvent): void => {
        const step = edge === "l" || edge === "r" ? STEP : rowPitch;
        const delta =
          edge === "l" || edge === "r"
            ? Math.round((move.clientX - startX) / zoom / step)
            : Math.round((move.clientY - startY) / zoom / step);
        if (delta !== 0) moved = true;
        let from = baseFrom;
        let to = baseTo;
        if (edge === "l") from = Math.max(0, Math.min(baseFrom + delta, baseTo));
        if (edge === "r") to = Math.max(baseTo + delta, baseFrom);
        if (edge === "t") from = Math.max(0, Math.min(baseFrom + delta, baseTo));
        if (edge === "b") to = Math.max(baseTo + delta, baseFrom);
        const next = { id: era.id, from, to };
        previewRef.current = next;
        setPreview(next);
      };
      const onUp = (): void => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        const preview = previewRef.current;
        previewRef.current = null;
        setPreview(null);
        // 没移动＝误触：不写库、不进撤销栈
        if (!moved || !preview || preview.id !== era.id) return;
        onCommit(era.id, preview.from, preview.to);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    },
    [zoom, rowPitch, previewRef, setPreview, onCommit],
  );
}
