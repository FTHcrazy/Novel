/**
 * 时间轴画布（v9 原型横向/纵向双布局还原，§8）
 *
 * 几何真相全部来自 @/shared/novel/outline（hit.ts 常量 + highlightRect），
 * 渲染层不自带第二套数字（§15 守卫）。唯一的运行期输入是**实测卡高**：
 * `.ol-ev` 的 min-height 150 只是下限，实际卡高由内容撑出，行高 / 同槽堆叠
 * 间距 / 纵向槽行距都随它派生（写死 150 会让卡底戳出泳道行、堆叠卡互相压住）。
 * 拖拽走 store.hitTest / updateDragTarget / finishDrag——命中与落格高亮同源；
 * 松手在走廊外吸回原格。
 *
 * 本文件只做**编排**（AGENTS §6.2.2）：数据订阅、本地 UI 状态、手势接线、
 * 画布骨架。其余按关注点拆到同级文件：
 * - use-axis-geometry  数据 + 视口 → 坐标（行带 / 列带 / 卡矩形 / 可见区间）
 * - virtual-range      可见区间纯函数      - use-viewport  滚动画布视口测量
 * - ZoneLayer          区域并集轮廓        - EraLayer      时间线段（横 / 纵）
 * - LinkLayer          推进链箭头与断口    - FloatLayer    浮卡与牵线
 * - DragHighlight      落格高亮（只订阅 drag.target）
 * - LaneHead           泳道标头            - axis-parts    内联输入 / 右键菜单
 * - axis-menu-items    右键条目（纯函数）  - axis-geometry  常量与取色
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, InputNumber, Modal } from "antd";
import {
  EV_W,
  GUTTER,
  STEP,
  V_COL_GAP,
  V_COL_W,
  V_GUTTER,
  matchLabel,
  stackCardTop,
} from "@/shared/novel/outline";
import { PLACEHOLDER_ERA_ID, useOutlineStore } from "../../store/useOutlineStore";
import { beginCardDrag } from "../../dragGesture";
import type {
  OutlineCastDTO,
  OutlineEventDTO,
  OutlineLaneDTO,
  OutlineZoneDTO,
} from "@/shared/types/electron";
import EventCard, { type CardActions } from "../EventCard";
import DragHighlight from "./DragHighlight";
import {
  useCardDragGesture,
  useCastDragGesture,
  useEraResize,
  useWheelZoom,
} from "./use-axis-gestures";
import { useAxisViewport, VIEWPORT_PAD_X, VIEWPORT_PAD_Y } from "./use-viewport";
import { useMeasuredCardHeight } from "./use-card-height";
import { useAxisGeometry } from "./use-axis-geometry";
import {
  EMPTY_CASTS,
  LANES_TOP,
  NOOP_CARD_ACTIONS,
  STRIP_H,
  V_SLOTS_TOP,
  V_SLOT_PAD,
  laneColorOf,
  zoneColor,
} from "./axis-geometry";
import { ContextMenu, ZoneStyleMenu, type MenuEntry } from "./axis-parts";
import FloatLayer from "./FloatLayer";
import CastPicker from "../CastPicker";
import ZoneLayer, { type ZoneActions } from "./ZoneLayer";
import { EraRail, EraStrip, type EraPreview } from "./EraLayer";
import LaneHead from "./LaneHead";
import LinkLayer from "./LinkLayer";
import {
  canvasMenuItems,
  eraMenuItems,
  eventMenuItems,
  laneMenuItems,
  stripMenuItems,
} from "./axis-menu-items";
import "./index.scss";

export default function OutlineAxis() {
  const dir = useOutlineStore((s) => s.dir);
  const zoom = useOutlineStore((s) => s.zoom);
  const lanes = useOutlineStore((s) => s.lanes);
  const events = useOutlineStore((s) => s.events);
  const entities = useOutlineStore((s) => s.entities);
  const casts = useOutlineStore((s) => s.casts);
  const zones = useOutlineStore((s) => s.zones);
  const eras = useOutlineStore((s) => s.eras);
  const chapterRefs = useOutlineStore((s) => s.chapterRefs);
  const query = useOutlineStore((s) => s.query);
  const selEventId = useOutlineStore((s) => s.selEventId);
  const zoneArm = useOutlineStore((s) => s.zoneArm);
  // 只订阅 drag.eventId：target 随跨格每帧变化，整份 drag 进依赖会让画布
  // 每次跨格都重渲染（落格高亮由 DragHighlight 自己订阅 target）。
  const dragEventId = useOutlineStore((s) => s.drag?.eventId ?? null);
  const dragging = dragEventId !== null;
  const tidyFlash = useOutlineStore((s) => s.tidyFlash);
  /** 一键整理闪光：store 自持 2s 定时熄灭（tidyFlash 置 null），组件只读
      当前值——切视图重挂载不会重新起播一轮闪光 */
  const flashIds = useMemo(() => new Set(tidyFlash?.ids ?? []), [tidyFlash]);
  /* ── 画布滚动定位（搜索命中导航 / Ctrl+Enter 定位选中卡共用）：
      消费后置 null，避免视图切换重挂载时重放滚动 ── */
  const scrollRequest = useOutlineStore((s) => s.scrollRequest);

  const selectEvent = useOutlineStore((s) => s.selectEvent);
  const selectEntity = useOutlineStore((s) => s.selectEntity);
  const patchEvent = useOutlineStore((s) => s.patchEvent);
  const moveCast = useOutlineStore((s) => s.moveCast);
  const createZoneFromPair = useOutlineStore((s) => s.createZoneFromPair);
  const removeCast = useOutlineStore((s) => s.removeCast);
  const addCast = useOutlineStore((s) => s.addCast);
  const renameLane = useOutlineStore((s) => s.renameLane);
  const deleteLane = useOutlineStore((s) => s.deleteLane);
  const patchZone = useOutlineStore((s) => s.patchZone);
  const deleteZone = useOutlineStore((s) => s.deleteZone);
  const addEraNextTo = useOutlineStore((s) => s.addEraNextTo);
  const addEraAt = useOutlineStore((s) => s.addEraAt);
  const patchEra = useOutlineStore((s) => s.patchEra);
  const deleteEra = useOutlineStore((s) => s.deleteEra);
  const setCastPosition = useOutlineStore((s) => s.setCastPosition);
  const collectFloats = useOutlineStore((s) => s.collectFloats);
  const addTrayEvent = useOutlineStore((s) => s.addTrayEvent);
  const addLane = useOutlineStore((s) => s.addLane);
  const addEvent = useOutlineStore((s) => s.addEvent);
  const tidy = useOutlineStore((s) => s.tidy);

  const axisRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  /** 缩放换算：屏幕坐标 → 画布自然坐标（CSS zoom 只缩显示，几何常量仍是自然 px） */
  const toCanvasX = (clientX: number, rectLeft: number): number =>
    (clientX - rectLeft) / zoom;
  /** chip 拖拽幽灵（fixed，跟手；用 ref 改位置，避免每帧 React 渲染整块画布） */
  const castGhostRef = useRef<HTMLDivElement>(null);

  const [editingLane, setEditingLane] = useState<string | null>(null);
  const [editingEra, setEditingEra] = useState<string | null>(null);
  const [editingZone, setEditingZone] = useState<string | null>(null);
  /** era 拖边预览（拖动只改本地，松手一次提交） */
  const [eraPreview, setEraPreview] = useState<EraPreview | null>(null);
  /** 松手提交用：updater 里做副作用会被 StrictMode 调两次（重复 pushUndo + 落库） */
  const eraPreviewRef = useRef<EraPreview | null>(null);
  /** chip / 浮卡拖拽会话（拖出成浮卡 / 拖到别的卡收纳） */
  const [castDrag, setCastDrag] = useState<{
    eventId: string;
    entityId: string;
    dropOn: string | null;
    /** 手势来源：chip 拖出时源 chip 淡出；浮卡拖动时卡内 chip 不动 */
    kind: "chip" | "float";
  } | null>(null);
  /** chip 拖拽幽灵的实体与首帧位置（有值才渲染 fixed 卡片） */
  const [castGhost, setCastGhost] = useState<{
    entityId: string;
    color: string;
    x: number;
    y: number;
  } | null>(null);
  /** 「改长度…」弹框：只改跨度，起点不动（长度 ≥ 1 格） */
  const [eraEdit, setEraEdit] = useState<{
    id: string;
    from: number;
    len: number;
  } | null>(null);
  /** 右键菜单（.cmenu）与区域样式浮层（.zmenu） */
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    items: MenuEntry[];
  } | null>(null);
  const [zoneMenu, setZoneMenu] = useState<{
    x: number;
    y: number;
    zoneId: string;
  } | null>(null);

  /** hover 中的区域：成员卡统一打同色描边环（成员关系用「卡的反向反馈」表达，
      不再只靠框的精细几何） */
  const [hotZone, setHotZone] = useState<string | null>(null);
  /** 「＋ 添加出场」浮层：整块画布只渲染一份，卡片只上报 id + 屏幕锚点 */
  const [castPicker, setCastPicker] = useState<{
    eventId: string;
    anchor: { left: number; top: number };
  } | null>(null);
  const openCastPicker = useCallback(
    (id: string, anchor: DOMRect): void =>
      setCastPicker({
        eventId: id,
        // 贴着「＋」右下角弹：bottomRight 让浮层向左展开，靠右缘的卡也不溢出
        anchor: { left: anchor.right - 18, top: anchor.bottom - 2 },
      }),
    [],
  );
  const leaveZone = useCallback((zoneId: string): void => {
    setHotZone((cur) => (cur === zoneId ? null : cur));
  }, []);

  /**
   * 实测卡高（见 use-card-height）：行高 / 堆叠间距 / 槽行距都由它派生。
   * 只有方向切换要重绑（换的是画布 DOM 容器）；卡内容变化由 ResizeObserver
   * 与 childList 观察自己上报，不用把 events / casts 塞进依赖。
   */
  const cardH = useMeasuredCardHeight(canvasRef, dir);

  /* ── 视口 → 几何：从数据 + 实测卡高 + 可见区间派生全部坐标 ── */
  const viewport = useAxisViewport(axisRef, zoom, dir);
  const geo = useAxisGeometry({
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
  });
  const {
    sortedLanes,
    laneIndex,
    compacted,
    slotCount,
    chainMap,
    laneBands,
    fallbackBand,
    searchHits,
    layout,
    chainNo,
    colBands,
    colX,
    cardBoxes,
    zonesByEvent,
    rowPitch,
    visibleEvents,
    visibleZones,
    visibleEras,
    castsByEvent,
    chainIndexOf,
    entitiesById,
  } = geo;

  /* ── 画布滚动定位（搜索命中 / Ctrl+Enter 共用）──
     手动把卡心对到滚动容器视口中心：scrollIntoView 会被更外层的滚动祖先
     劫持（滚了外层不滚内层），且对 zoom 画布的坐标换算不可靠——两边都用
     getBoundingClientRect（视觉像素），scrollBy 增量即准确。
     虚拟化之后目标卡可能还不在 DOM 里：这时先用 cardBoxes 的几何滚到位，
     下一帧卡片渲染出来再精确对一次心。 */
  useEffect(() => {
    if (!scrollRequest) return undefined;
    const axis = axisRef.current;
    if (!axis) return undefined;

    const center = (el: HTMLElement): void => {
      const aRect = axis.getBoundingClientRect();
      const eRect = el.getBoundingClientRect();
      const dx = eRect.left + eRect.width / 2 - (aRect.left + aRect.width / 2);
      const dy = eRect.top + eRect.height / 2 - (aRect.top + aRect.height / 2);
      axis.scrollBy({ left: dx, top: dy, behavior: "smooth" });
    };
    const selector = `[data-event-id="${scrollRequest.eventId}"]`;
    const el = axis.querySelector<HTMLElement>(selector);
    if (el) {
      center(el);
      useOutlineStore.setState({ scrollRequest: null });
      return undefined;
    }

    const box = cardBoxes.get(scrollRequest.eventId);
    if (box) {
      const safeZoom = zoom > 0 ? zoom : 1;
      axis.scrollLeft =
        ((box.left + box.right) / 2) * safeZoom +
        VIEWPORT_PAD_X -
        axis.clientWidth / 2;
      axis.scrollTop =
        ((box.top + box.bottom) / 2) * safeZoom +
        VIEWPORT_PAD_Y -
        axis.clientHeight / 2;
    }
    useOutlineStore.setState({ scrollRequest: null });
    const frame = window.requestAnimationFrame(() => {
      const rendered = axis.querySelector<HTMLElement>(selector);
      if (rendered) center(rendered);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [scrollRequest, cardBoxes, zoom]);

  /* ── 手势（拖拽 / chip 拖出 / 缩放）：命令式 DOM 接线在 use-axis-gestures ── */
  useCardDragGesture({
    dragging,
    dir,
    zoom,
    laneBands,
    colBands,
    rowPitch,
    canvasRef,
    ghostRef,
  });
  useWheelZoom(canvasRef, dir);
  const beginCastDrag = useCastDragGesture({
    zoom,
    entities,
    canvasRef,
    castGhostRef,
    setCastDrag,
    setCastGhost,
  });

  /* ── 右键菜单（设计稿 openEvMenu / openEraMenu / openLaneMenu / 空白菜单） ── */
  const openEventMenu = (
    event: OutlineEventDTO,
    x: number,
    y: number,
  ): void => {
    const chain = event.laneId ? (chainMap.get(event.laneId) ?? []) : [];
    const at = chain.findIndex((item) => item.id === event.id);
    setMenu({
      x,
      y,
      items: eventMenuItems(at, event.breakBefore, {
        addAfter: () => void useOutlineStore.getState().addEventAfter(event.id),
        toggleBreak: () =>
          void patchEvent(event.id, { breakBefore: !event.breakBefore }),
        remove: () => void useOutlineStore.getState().deleteEvent(event.id),
      }),
    });
  };

  /** 时间段右键（设计稿 openEraMenu）：改名 / 改长度 / 前后新增 / 删除（占位段无删除） */
  const openEraMenu = (eraId: string, x: number, y: number): void => {
    const era = eras.find((item) => item.id === eraId);
    if (!era) return;
    setMenu({
      x,
      y,
      items: eraMenuItems(era.id === PLACEHOLDER_ERA_ID, {
        rename: () => setEditingEra(era.id),
        editLength: () =>
          setEraEdit({
            id: era.id,
            from: era.fromSlot,
            len: Math.max(1, era.toSlot - era.fromSlot + 1),
          }),
        addBefore: () => {
          void addEraNextTo(era.id, true).then((id) => {
            if (id) setEditingEra(id);
          });
        },
        addAfter: () => {
          void addEraNextTo(era.id, false).then((id) => {
            if (id) setEditingEra(id);
          });
        },
        remove: () => void deleteEra(era.id),
      }),
    });
  };

  /* ── 泳道标头 ── */
  const openLaneMenu = (lane: OutlineLaneDTO, x: number, y: number): void => {
    setMenu({
      x,
      y,
      items: laneMenuItems(lanes.length, {
        rename: () => setEditingLane(lane.id),
        remove: () => void deleteLane(lane.id),
      }),
    });
  };

  /* ── 卡片交互按 id 派发（EventCard memo 的前提）──
     内联闭包每次渲染都是新引用，memo 的浅比较永远过不了。抽成一份「带 id
     参数」的对象，用 useMemo 挂在真正影响行为的依赖上：依赖没变 → 同一份
     actions → 卡片跳过重渲染；依赖变了 → 新对象（旧闭包不会被复用）。 */
  /** 区域 id → 取色（hover 描边环用）：一次建表，别在每张卡里 zones.find */
  const zoneColorById = useMemo(() => {
    const map = new Map<string, string>();
    for (const zone of zones) map.set(zone.id, zoneColor(zone));
    return map;
  }, [zones]);

  const cardActions = useMemo<CardActions>(
    () => ({
      onPointerDown: (id, e) => beginCardDrag(id, e),
      onClick: (id) => {
        if (zoneArm && zoneArm !== id) {
          void createZoneFromPair(zoneArm, id);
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
      onCastPointerDown: (id, entityId, e) => {
        const cast = castsByEvent
          .get(id)
          ?.find((item) => item.entityId === entityId);
        if (cast) beginCastDrag(cast, e);
      },
      onCastClick: (id, entityId) => {
        selectEvent(id);
        selectEntity(entityId);
      },
    }),
    [
      zoneArm,
      selectEvent,
      selectEntity,
      createZoneFromPair,
      removeCast,
      addCast,
      beginCastDrag,
      castsByEvent,
      openCastPicker,
    ],
  );

  /* ── 卡片渲染（横/纵共用） ── */
  const renderCard = (event: OutlineEventDTO): React.ReactNode => {
    const eventGeo = layout.get(event.id);
    if (!eventGeo) return null;
    const own = castsByEvent.get(event.id) ?? EMPTY_CASTS;
    const isDragging = dragEventId === event.id;
    const dimmed = searchHits !== null && !searchHits.has(event.id);
    const slotInfo = chainIndexOf.get(event.id);
    // 区域 hover：本卡属于 hover 中的区域 → 打同色描边环
    const hotColor =
      hotZone && zonesByEvent.get(event.id)?.includes(hotZone)
        ? zoneColorById.get(hotZone)
        : undefined;
    return (
      <div
        key={event.id}
        className={`ol-cellcard${isDragging ? " is-dragging" : ""}`}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openEventMenu(event, e.clientX, e.clientY);
        }}
        style={
          dir === "h"
            ? {
                left: GUTTER + eventGeo.slot * STEP + (STEP - EV_W) / 2,
                top: stackCardTop(
                  (laneBands[eventGeo.laneIdx] ?? fallbackBand).top,
                  eventGeo.stackIdx,
                  cardH,
                ),
              }
            : {
                left: colX(eventGeo.laneIdx) + eventGeo.stackIdx * (EV_W + 8),
                top: V_SLOTS_TOP + eventGeo.slot * rowPitch + V_SLOT_PAD,
              }
        }
      >
        <EventCard
          event={event}
          chainNumber={chainNo.get(event.id) ?? 1}
          casts={own}
          entities={entities}
          entitiesById={entitiesById}
          selected={selEventId === event.id}
          chapterCount={chapterRefs[event.id] ?? 0}
          zoneArmTarget={zoneArm === event.id}
          armPending={zoneArm !== null && zoneArm !== event.id}
          dimmed={dimmed}
          hotZoneColor={hotColor}
          flashed={flashIds.has(event.id)}
          setsize={slotInfo?.size}
          posinset={slotInfo?.index}
          draggingEntityId={
            castDrag?.eventId === event.id && castDrag.kind === "chip"
              ? castDrag.entityId
              : null
          }
          castDropTarget={castDrag?.dropOn === event.id}
          actions={cardActions}
        />
      </div>
    );
  };

  /** 区域动作：一份引用走到底，避免 hover / 拖拽时区域层被新回调拖着重算 */
  const zoneActions = useMemo<ZoneActions>(
    () => ({
      enter: (zoneId: string) => setHotZone(zoneId),
      leave: leaveZone,
      rename: (zoneId, name) => void patchZone(zoneId, { name }),
      remove: (zoneId) => void deleteZone(zoneId),
      openStyleMenu: setZoneMenu,
    }),
    [leaveZone, patchZone, deleteZone, setZoneMenu],
  );

  const renderZone = (zone: OutlineZoneDTO): React.ReactNode => (
    <ZoneLayer
      key={zone.id}
      zone={zone}
      dir={dir}
      geo={geo}
      hotZone={hotZone}
      editingZone={editingZone}
      onEditingZone={setEditingZone}
      actions={zoneActions}
    />
  );

  const renderLaneHead = (
    lane: OutlineLaneDTO,
    compact: boolean,
    idx: number,
  ): React.ReactNode => (
    <LaneHead
      lane={lane}
      compact={compact}
      color={laneColorOf(idx)}
      index={idx}
      count={(chainMap.get(lane.id) ?? []).length}
      dim={!matchLabel(lane.name, query)}
      editing={editingLane === lane.id}
      onEdit={setEditingLane}
      onRename={(laneId, name) => void renameLane(laneId, name)}
      onOpenMenu={openLaneMenu}
    />
  );

  /* ── era：拖边改范围（拖动预览、松手一次提交；手势接线在 use-axis-gestures） ── */
  const eraResize = useEraResize({
    zoom,
    rowPitch,
    previewRef: eraPreviewRef,
    setPreview: setEraPreview,
    onCommit: (eraId, from, to) => void patchEra(eraId, { fromSlot: from, toSlot: to }),
  });

  const vColsHeight = V_SLOTS_TOP + slotCount * rowPitch + 64;
  const lastBand = laneBands[laneBands.length - 1];
  const hCanvasHeight =
    (lastBand ? lastBand.top + lastBand.height : LANES_TOP) + 64;

  /* 浮卡（cardX/cardY 都有值才画） */
  const floatCasts = casts.filter(
    (cast): cast is OutlineCastDTO & { cardX: number; cardY: number } =>
      cast.cardX !== null && cast.cardY !== null,
  );

  /** 浮卡收纳汇总条：有浮卡时常驻画布右下角，一键全部收回（P1：隐藏收纳
   *  动作不再只靠「拖回宿主卡」这一个不可发现的交互） */
  const floatBar =
    floatCasts.length > 0 ? (
      <div className="ol-floatbar">
        <span className="ol-floatbar__txt">
          {floatCasts.length} 张浮卡未收纳
        </span>
        <Button
          type="text"
          className="ol-floatbar__btn"
          onClick={() => void collectFloats()}
        >
          一键收回
        </Button>
      </div>
    ) : null;

  /** 画布右键（设计稿 v6.5 分支）：时间条空白＝按列新增时间段；其余空白＝新增事件 / 时间线 / 整理 */
  const openCanvasMenu = (e: React.MouseEvent): void => {
    const target = e.target as HTMLElement;
    if (
      target.closest(
        "[data-event-id],.ol-era,.ol-band__label,.ol-lanehead,.ol-cmenu,.ol-zmenu",
      )
    ) {
      return; // 卡 / 时间段 / 区域标签 / 泳道标头各自处理
    }
    if (target.closest(".ol-fcard")) {
      e.preventDefault(); // 浮卡没有右键菜单，但也别弹系统菜单
      return;
    }
    e.preventDefault();
    const canvas = canvasRef.current;
    const rect = canvas?.getBoundingClientRect();
    const addEraThenEdit = (slot: number) => (): void => {
      void addEraAt(slot).then((id) => {
        if (id) setEditingEra(id);
      });
    };
    if (dir === "h" && target.closest(".ol-strip") && rect) {
      // 换算扣除 GUTTER 偏移：点击列 = 新段起始格（默认 2 格）
      const col = Math.max(
        0,
        Math.floor((toCanvasX(e.clientX, rect.left) - GUTTER) / STEP),
      );
      setMenu({
        x: e.clientX,
        y: e.clientY,
        items: stripMenuItems({ addEra: addEraThenEdit(col) }),
      });
      return;
    }
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: canvasMenuItems(dir === "v", {
        addTrayEvent: () => void addTrayEvent(),
        addLane: () => void addLane(),
        addEra: addEraThenEdit(0),
        tidy: () => tidy(),
      }),
    });
  };

  /** 浮卡拖放：拖回宿主卡＝收回卡内（设计稿：浮卡拖到事件卡上就是收纳） */
  const floatLayer = (
    <FloatLayer
      casts={floatCasts}
      entities={entities}
      boxes={cardBoxes}
      zoom={zoom}
      onMove={(eventId, entityId, x, y) =>
        void setCastPosition(eventId, entityId, x, y)
      }
      onDropTarget={(eventId, entityId, dropOn) =>
        setCastDrag(
          dropOn ? { eventId, entityId, dropOn, kind: "float" } : null,
        )
      }
      onDrop={(eventId, entityId, toEventId) => {
        if (toEventId === eventId) {
          void setCastPosition(eventId, entityId, -1, -1);
          return;
        }
        void moveCast(eventId, entityId, toEventId);
      }}
    />
  );

  /* 连线层（横/纵共用）：推进链箭头 SVG + 断口按钮，同一份几何两种主轴 */
  const visibleIds = useMemo(
    () => new Set(visibleEvents.map((event) => event.id)),
    [visibleEvents],
  );
  const rejoinChain = useCallback(
    (eventId: string) => void patchEvent(eventId, { breakBefore: false }),
    [patchEvent],
  );
  const linksLayer = (
    <LinkLayer
      dir={dir}
      sortedLanes={sortedLanes}
      chainMap={chainMap}
      cardBoxes={cardBoxes}
      visibleIds={visibleIds}
      onSelectEvent={selectEvent}
      onRejoin={rejoinChain}
    />
  );

  const highlight = (
    <DragHighlight
      dir={dir}
      laneIndex={laneIndex}
      laneBands={laneBands}
      fallbackBand={fallbackBand}
      colBands={colBands}
      rowPitch={rowPitch}
    />
  );

  const eraLayerProps = {
    eras: visibleEras,
    slotCount,
    events,
    preview: eraPreview,
    editingEra,
    onEditEra: setEditingEra,
    onRename: (eraId: string, name: string) =>
      void patchEra(eraId, { name }),
    onResize: eraResize,
    onOpenMenu: (era: { id: string }, x: number, y: number) =>
      openEraMenu(era.id, x, y),
  };

  return (
    <div className="ol-axis" ref={axisRef} onContextMenu={openCanvasMenu}>
      {dir === "h" ? (
        <div
          className={`ol-hcanvas${dragging ? " is-dragging" : ""}`}
          ref={canvasRef}
          role="list"
          aria-label="时间轴事件"
          style={{
            width: GUTTER + slotCount * STEP + 80,
            minHeight: hCanvasHeight,
            // CSS zoom（Chromium）：布局与滚动条随之缩放，滚动容器无需自算 sizer
            zoom,
          }}
        >
          <div
            className="ol-strip__head"
            style={{ width: 92, height: STRIP_H }}
          >
            时间线 · {compacted.length} 段
          </div>
          <EraStrip {...eraLayerProps} />
          {/* 槽位刻度尺：只画刻度线不写数字（每格 6px、逢五 10px），给
              「故意空一格」「数着对位」一个可参照的韵律 */}
          <div
            className="ol-ruler"
            style={{ left: GUTTER, width: slotCount * STEP }}
            aria-hidden="true"
          >
            {Array.from({ length: slotCount + 1 }, (_, i) => (
              <span
                key={i}
                className={`ol-ruler__tick${i % 5 === 0 ? " is-major" : ""}`}
                style={{ left: i * STEP }}
              />
            ))}
          </div>
          {sortedLanes.map((lane, laneIdx) => {
            const band = laneBands[laneIdx] ?? fallbackBand;
            return (
              <div
                key={lane.id}
                className="ol-lanerow"
                style={{
                  top: band.top,
                  height: band.height,
                }}
              >
                {renderLaneHead(lane, false, laneIdx)}
              </div>
            );
          })}
          {visibleZones.map(renderZone)}
          {visibleEvents.map(renderCard)}
          {highlight}
          {linksLayer}
          {floatLayer}
        </div>
      ) : (
        <div className="ol-vwrap" style={{ zoom }}>
          <EraRail
            {...eraLayerProps}
            railHeight={vColsHeight}
            rowPitch={rowPitch}
          />
          <div
            className={`ol-vcols${dragging ? " is-dragging" : ""}`}
            ref={canvasRef}
            role="list"
            aria-label="时间轴事件"
            style={{
              width:
                colBands.length > 0
                  ? colBands[colBands.length - 1].left +
                    colBands[colBands.length - 1].width +
                    80
                  : V_GUTTER + sortedLanes.length * (V_COL_W + V_COL_GAP),
              minHeight: vColsHeight,
            }}
          >
            {sortedLanes.map((lane, laneIdx) => (
              <div
                key={lane.id}
                className="ol-vcol"
                style={{
                  left: colX(laneIdx),
                  width: colBands[laneIdx]?.width ?? V_COL_W,
                }}
              >
                {/* 设计稿纵向顺序：列头 36 → 区域标签留白 56 → 首槽（92） */}
                <div className="ol-vcol__head">
                  {renderLaneHead(lane, true, laneIdx)}
                </div>
                <div className="ol-vcol__sp" />
              </div>
            ))}
            {visibleZones.map(renderZone)}
            {visibleEvents.map(renderCard)}
            {highlight}
            {linksLayer}
            {floatLayer}
          </div>
        </div>
      )}

      {/* 加出场浮层：整块画布唯一一份（评审 P0-1）。
          用 fixed 锚点 + 门户渲染：画布子树有 CSS zoom，只有视口坐标两边
          才是同一套；卡片里的「＋」只上报 id 与自身 getBoundingClientRect。 */}
      {castPicker && (
        <CastPicker
          entities={entities}
          casts={castsByEvent.get(castPicker.eventId) ?? EMPTY_CASTS}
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

      {/* 浮卡收纳汇总条：sticky 钉在滚动容器视口右下（绝对定位会随画布
          内容滚走，长画布上根本看不见） */}
      {floatBar}

      {dragEventId &&
        (() => {
          const dragEvent = events.find((event) => event.id === dragEventId);
          if (!dragEvent) return null;
          const ownCasts = castsByEvent.get(dragEventId) ?? EMPTY_CASTS;
          const slotInfo = chainIndexOf.get(dragEventId);
          // 整卡跟手（设计稿 .ev-wrap.moving）：复用卡片本体，视觉与原位完全一致，
          // 不另造一个简化幽灵——尺寸/内容/chip 折行都自然对齐。
          // ghost 是 fixed 定位、渲染在 zoom 容器外，不会随画布缩放——
          // 用 transform: scale 补上（left/top 不受 transform 影响，跟随逻辑无需换算）
          return (
            <div
              className="ol-dragghost"
              ref={ghostRef}
              aria-hidden
              style={{
                transform: `scale(${zoom})`,
                transformOrigin: "top left",
              }}
            >
              <EventCard
                event={dragEvent}
                chainNumber={chainNo.get(dragEvent.id) ?? 1}
                casts={ownCasts}
                entities={entities}
                selected={selEventId === dragEvent.id}
                chapterCount={chapterRefs[dragEvent.id] ?? 0}
                setsize={slotInfo?.size}
                posinset={slotInfo?.index}
                actions={NOOP_CARD_ACTIONS}
              />
            </div>
          );
        })()}

      {events.length === 0 && (
        <div className="ol-axis__empty">
          <b>画布还是空的</b>
          {/* 新草稿自带「主线」：有轨道行时就别再让用户「先建一条时间线」，
              直接告诉他卡片能落到哪里（托盘拖入 / N 追加链尾）。 */}
          {lanes.length === 0
            ? "先建一条时间线，再按 N 新建第一个事件"
            : "从左侧托盘把卡片拖到轨道行，或按 N 新建第一个事件"}
          {lanes.length > 0 && (
            <Button
              type="text"
              className="ol-axis__empty-cta"
              onClick={() => void addEvent(null)}
            >
              新建第一个事件（N）
            </Button>
          )}
        </div>
      )}

      {/* 搜索空态（§8.9）：命中集合为空时明确告知，而不是整屏压暗 */}
      {events.length > 0 && searchHits !== null && searchHits.size === 0 && (
        <div className="ol-axis__empty">
          <b>没找到「{query.trim()}」</b>
          搜索范围含标题、摘要、时间文本、角色名与别名、时间线 / 区域 / 时间段名
        </div>
      )}

      {/* 改长度：右键时间段 → ⤢ 改长度…（§13）：起点不动，只改跨几格 */}
      <Modal
        title="改时间段长度"
        open={eraEdit !== null}
        okText="保存"
        cancelText="取消"
        onCancel={() => setEraEdit(null)}
        onOk={() => {
          if (!eraEdit) return;
          const len = Math.max(1, Math.round(eraEdit.len));
          void patchEra(eraEdit.id, {
            fromSlot: eraEdit.from,
            toSlot: eraEdit.from + len - 1,
          });
          setEraEdit(null);
        }}
      >
        {eraEdit && (
          <div className="ol-erarange">
            <div className="ol-erarange__row">
              <span>第</span>
              <InputNumber
                min={1}
                value={eraEdit.from + 1}
                onChange={(value) =>
                  setEraEdit({ ...eraEdit, from: Math.max(0, (value ?? 1) - 1) })
                }
              />
              <span>格起，共</span>
              <InputNumber
                min={1}
                value={eraEdit.len}
                onChange={(value) =>
                  setEraEdit({ ...eraEdit, len: Math.max(1, value ?? 1) })
                }
              />
              <span>格</span>
            </div>
            {(() => {
              // 段内的卡不能被框甩出去：给出该段实际需要的最短长度
              const slots = events
                .filter(
                  (event) =>
                    event.laneId !== null &&
                    event.slot >= eraEdit.from &&
                    event.slot <= eraEdit.from + Math.max(1, eraEdit.len) - 1,
                )
                .map((event) => event.slot);
              if (slots.length === 0) return null;
              const span = Math.max(...slots) - eraEdit.from + 1;
              if (span <= Math.max(1, eraEdit.len)) return null;
              return (
                <div className="ol-erarange__hint">
                  这段里已有卡片，最短 {span} 格（框不会把自己的事件甩到外面）
                </div>
              );
            })()}
          </div>
        )}
      </Modal>

      {/* chip 拖拽幽灵：跟手的一枚浮卡（设计稿 .fcard.dragging）。
          fixed 在 zoom 容器外不随画布缩放，用 transform 补上（left/top 不受
          transform 影响，跟随逻辑无需换算） */}
      {castGhost && (
        <div
          ref={castGhostRef}
          className="ol-fcard is-ghost"
          style={{
            left: castGhost.x - 16,
            top: castGhost.y - 15,
            transform: `scale(${zoom})`,
            transformOrigin: "top left",
          }}
        >
          <span
            className="ol-fcard__av"
            style={{ background: castGhost.color }}
          >
            {
              [
                ...(entitiesById.get(castGhost.entityId)?.name ?? "?"),
              ][0]
            }
          </span>
          <span className="ol-fcard__nm">
            {entitiesById.get(castGhost.entityId)?.name ?? "?"}
          </span>
        </div>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menu.items}
          onClose={() => setMenu(null)}
        />
      )}

      {zoneMenu &&
        (() => {
          const zone = zones.find((item) => item.id === zoneMenu.zoneId);
          if (!zone) return null;
          return (
            <ZoneStyleMenu
              x={zoneMenu.x}
              y={zoneMenu.y}
              zone={zone}
              onClose={() => setZoneMenu(null)}
            />
          );
        })()}
    </div>
  );
}
