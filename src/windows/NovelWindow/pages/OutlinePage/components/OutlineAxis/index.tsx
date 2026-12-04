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
 * 时间线带（era）：compactedEras 渲染、双击改名、拖边改范围（拖动只做预览、
 * 松手一次 patchEra → 邻段让位 + 空洞收拢）、右键前后新增 / 删除；占位段不可删。
 * 区域（zone）：band 描边 + 标签页；标签双击改名、✕ 删除。
 * 浮卡：casts.cardX/cardY 有值即画浮卡 + 虚线牵回宿主事件，拖动改坐标。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button, Input, InputNumber, Modal } from "antd";
import {
  chainNumbers,
  chainOf,
  chainLinkPath,
  freeLinkPath,
  boxFromRect,
  matchLabel,
  outlineSearchHits,
  STEP,
  ROW_H,
  ROW_GAP,
  ROW_TOP,
  STACK_GAP,
  type LaneBand,
  laneRowHeight,
  stackCardTop,
  GUTTER,
  EV_W,
  buildColBands,
  zoneOutlinePath,
  type ZoneRect,
  V_COL_W,
  V_COL_GAP,
  V_GUTTER,
  type ChainEvent,
  type ChainLink,
  type Box,
} from "@/shared/novel/outline";
import {
  PLACEHOLDER_ERA_ID,
  compactedEras,
  maxSlotOf,
  useOutlineStore,
} from "../../store/useOutlineStore";
import { beginCardDrag } from "../../dragGesture";
import type {
  OutlineCastDTO,
  OutlineEntityDTO,
  OutlineEraDTO,
  OutlineEventDTO,
  OutlineLaneDTO,
  OutlineZoneDTO,
} from "@/shared/types/electron";
import EventCard, { type CardActions } from "../EventCard";
import { ENTITY_TYPE_COLOR } from "../EventCard/constants";
import DragHighlight from "./DragHighlight";
import { useAxisViewport, VIEWPORT_PAD_X, VIEWPORT_PAD_Y } from "./use-viewport";
import { rangeOfSlots, rangeOfSpans, within } from "./virtual-range";
import "./index.scss";

const asChain = (event: OutlineEventDTO): ChainEvent => ({
  id: event.id,
  laneId: event.laneId,
  slot: event.slot,
  sort: event.sort,
  breakBefore: event.breakBefore,
});

// 横向行带：行内上留白（区域 / 时代标签位）+ 卡 + 下留白；行高随堆叠深度变化
const LANES_TOP = 56; // 时间线带 44 + 12 间隙
const STRIP_H = 44;
const V_SLOTS_TOP = 92; // 纵向：列头 36 + 区域标签留白 56
/** 纵向行槽内距（设计稿 .v-slot padding-top:12）：卡片不贴行槽上沿 */
const V_SLOT_PAD = 12;

/** 纵向列左缘兜底：列带缺失时退回常量列距（实际列位见组件内的 colX——
 *  列宽随堆叠深度自适应后，列左缘只能由渲染层算出的列带给出） */
const colXFallback = (laneIdx: number): number =>
  V_GUTTER + laneIdx * (V_COL_W + V_COL_GAP);
// 首帧兜底卡高：真实的 .ol-ev 高度由内容（两行摘要 + 出场区）撑出，min-height
// 150 只是下限。几何一旦按 150 写死，同槽第二张卡就会压住第一张、卡底也会戳出
// 行框——渲染后用实测值校正（见 measureCardHeight）。
const CARD_H_FALLBACK = 172;

/** 无出场的卡共用同一个空数组：否则每次渲染都给每张卡新建 `[]`，memo 永远失效 */
const EMPTY_CASTS: OutlineCastDTO[] = [];

/** 拖拽幽灵卡只做视觉：交互一律不接（避免拖影上还能点出菜单 / 改挂） */
const NOOP_CARD_ACTIONS: CardActions = {
  onRemoveCast: () => undefined,
  onAddCast: () => undefined,
};

/** 区域嵌套：每层外框上移（横）/左扩（纵）的步长 = 标签页高 20 + 呼吸位 4 */
const ZONE_NEST_STEP = 24;
/** 横向嵌套外框最多上移层数：再往上会压进时代带（行内上留白只有 58px） */
const ZONE_NEST_MAX = 2;

const ZONE_COLOR: Record<string, string> = {
  teal: "var(--app-accent-teal)",
  rose: "var(--app-accent-rose)",
  blue: "var(--app-accent-blue)",
  purple: "var(--app-accent-purple)",
  amber: "var(--app-accent-amber)",
  green: "var(--app-accent-green)",
  orange: "var(--app-accent-orange)",
};

function zoneColor(zone: OutlineZoneDTO): string {
  return ZONE_COLOR[zone.colorSlot] ?? "var(--app-accent-teal)";
}

/**
 * 泳道色槽（设计稿 LANE_SLOTS）：数据里没有颜色字段，按排序后的序号取强调色。
 * 同一条泳道在横向标头、纵向列头、色点、轨道细线上用同一个 --lc，保证一致。
 */
const LANE_SLOTS = [
  "blue",
  "rose",
  "amber",
  "teal",
  "purple",
  "green",
  "orange",
] as const;
const laneColorOf = (index: number): string =>
  `var(--app-accent-${LANE_SLOTS[index % LANE_SLOTS.length]})`;

/** 就地改名小输入框（双击浮出，Enter/失焦提交，Esc 取消；bare=嵌进标签页的无边框样式） */
function InlineInput({
  initial,
  maxLength,
  width,
  bare,
  placeholder,
  onCommit,
}: {
  initial: string;
  maxLength: number;
  width: number;
  bare?: boolean;
  placeholder?: string;
  onCommit: (value: string) => void;
}) {
  const [value, setValue] = useState(initial);
  // Enter 提交后必然再触发一次失焦：done 闸保证 onCommit 只跑一次
  const done = useRef(false);
  const finish = (final: string): void => {
    if (done.current) return;
    done.current = true;
    onCommit(final.trim());
  };
  return (
    <Input
      size="small"
      autoFocus
      value={value}
      maxLength={maxLength}
      placeholder={placeholder}
      style={{ width }}
      className={bare ? "ol-inline-bare" : undefined}
      onChange={(e) => setValue(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") finish(""); // 取消：空串让上层跳过落库
      }}
      onPressEnter={() => finish(value)}
      onBlur={() => finish(value)}
    />
  );
}

/** 右键菜单项（设计稿 .cmenu：分隔线 / 普通项 / danger 项） */
type MenuEntry =
  | { key: string; label: string; danger?: boolean; run: () => void }
  | { sep: true };

/** 关闭浮层的通用手势：点外部 / Esc（延迟一帧，避免触发它的同一次 mousedown 立刻关掉） */
function useDismiss(
  ref: React.RefObject<HTMLElement | null>,
  onClose: () => void,
): void {
  useEffect(() => {
    const onDown = (e: MouseEvent): void => {
      if (ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") onClose();
    };
    const timer = window.setTimeout(
      () => document.addEventListener("mousedown", onDown),
      0,
    );
    document.addEventListener("keydown", onKey);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [ref, onClose]);
}

/**
 * 画布右键菜单（设计稿 v6.3 `.cmenu` 同源）：
 * fixed 跟随光标、越界内收 8px、点空白 / Esc 关闭；挂在 react 树里而不是 body，
 * 但定位用视口坐标，所以不受画布滚动影响。
 */
function ContextMenu({
  x,
  y,
  items,
  onClose,
}: {
  x: number;
  y: number;
  items: MenuEntry[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)),
    });
  }, [x, y]);
  useDismiss(ref, onClose);
  return (
    <div ref={ref} className="ol-cmenu" style={pos} role="menu">
      {items.map((item, index) =>
        "sep" in item ? (
          <div key={`sep-${index}`} className="ol-cmenu__sep" />
        ) : (
          <Button
            key={item.key}
            type="text"
            role="menuitem"
            className={`ol-cmenu__item${item.danger ? " is-danger" : ""}`}
            onClick={() => {
              onClose();
              item.run();
            }}
          >
            {item.label}
          </Button>
        ),
      )}
    </div>
  );
}

const ZONE_SHAPES: { value: OutlineZoneDTO["shape"]; label: string }[] = [
  { value: "brace", label: "括号" },
  { value: "box", label: "方框" },
  { value: "pill", label: "胶囊" },
];

const ZONE_SLOTS = [
  "teal",
  "rose",
  "blue",
  "amber",
  "purple",
  "green",
  "orange",
] as const;

/**
 * 区域样式浮层（设计稿 `.zmenu` 同源）：挂在区域标签下方，
 * 形状 / 线条 / 填充 / 颜色 即时生效且菜单保持打开，删除走同一入口（可撤销）。
 */
function ZoneStyleMenu({
  x,
  y,
  zone,
  onClose,
}: {
  x: number;
  y: number;
  zone: OutlineZoneDTO;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const patchZone = useOutlineStore((s) => s.patchZone);
  const deleteZone = useOutlineStore((s) => s.deleteZone);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    setPos({
      left: Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)),
      top: Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)),
    });
  }, [x, y]);
  useDismiss(ref, onClose);
  return (
    <div
      ref={ref}
      className="ol-zmenu"
      style={pos}
      role="dialog"
      aria-label="区域样式"
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="ol-zmenu__row">
        <b>形状</b>
        {ZONE_SHAPES.map((shape) => (
          <Button
            key={shape.value}
            type="text"
            className={`ol-zmenu__opt${
              (zone.shape || "brace") === shape.value ? " is-on" : ""
            }`}
            onClick={() => void patchZone(zone.id, { shape: shape.value })}
          >
            {shape.label}
          </Button>
        ))}
      </div>
      <div className="ol-zmenu__row">
        <b>线条</b>
        <Button
          type="text"
          className={`ol-zmenu__opt${zone.solid ? "" : " is-on"}`}
          onClick={() => void patchZone(zone.id, { solid: false })}
        >
          虚线
        </Button>
        <Button
          type="text"
          className={`ol-zmenu__opt${zone.solid ? " is-on" : ""}`}
          onClick={() => void patchZone(zone.id, { solid: true })}
        >
          实线
        </Button>
      </div>
      <div className="ol-zmenu__row">
        <b>填充</b>
        <Button
          type="text"
          className={`ol-zmenu__opt${zone.filled ? "" : " is-on"}`}
          onClick={() => void patchZone(zone.id, { filled: false })}
        >
          无
        </Button>
        <Button
          type="text"
          className={`ol-zmenu__opt${zone.filled ? " is-on" : ""}`}
          onClick={() => void patchZone(zone.id, { filled: true })}
        >
          淡底
        </Button>
      </div>
      <div className="ol-zmenu__row">
        <b>颜色</b>
        {ZONE_SLOTS.map((slot) => (
          <span
            key={slot}
            role="button"
            tabIndex={0}
            aria-label={`颜色 ${slot}`}
            className={`ol-zmenu__sw${zone.colorSlot === slot ? " is-on" : ""}`}
            style={{ background: `var(--app-accent-${slot})` }}
            onClick={() => void patchZone(zone.id, { colorSlot: slot })}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                void patchZone(zone.id, { colorSlot: slot });
              }
            }}
          />
        ))}
      </div>
      <Button
        type="text"
        className="ol-zmenu__del"
        onClick={() => {
          onClose();
          void deleteZone(zone.id);
        }}
      >
        删除区域
      </Button>
    </div>
  );
}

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
  const addEventAfter = useOutlineStore((s) => s.addEventAfter);
  const addTrayEvent = useOutlineStore((s) => s.addTrayEvent);
  const addLane = useOutlineStore((s) => s.addLane);
  const addEvent = useOutlineStore((s) => s.addEvent);
  const tidy = useOutlineStore((s) => s.tidy);

  const canvasRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  /** 缩放换算：屏幕坐标 → 画布自然坐标（CSS zoom 只缩显示，几何常量仍是自然 px） */
  const toCanvasX = (clientX: number, rectLeft: number): number =>
    (clientX - rectLeft) / zoom;
  const toCanvasY = (clientY: number, rectTop: number): number =>
    (clientY - rectTop) / zoom;
  /** 抓取偏移（指针相对卡片左上角）：整卡跟手时保持按下点不动，而不是跳到指针下方 */
  const grabRef = useRef({ x: 14, y: 12 });
  /** chip 拖拽幽灵（fixed，跟手；用 ref 改位置，避免每帧 React 渲染整块画布） */
  const castGhostRef = useRef<HTMLDivElement>(null);
  const [editingLane, setEditingLane] = useState<string | null>(null);
  const [editingEra, setEditingEra] = useState<string | null>(null);
  const [editingZone, setEditingZone] = useState<string | null>(null);
  /** era 拖边预览（拖动只改本地，松手一次提交） */
  const [eraPreview, setEraPreview] = useState<{
    id: string;
    from: number;
    to: number;
  } | null>(null);
  /** 松手提交用：updater 里做副作用会被 StrictMode 调两次（重复 pushUndo + 落库） */
  const eraPreviewRef = useRef<{ id: string; from: number; to: number } | null>(
    null,
  );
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
  } | null>(null);  /** 右键菜单（.cmenu）与区域样式浮层（.zmenu） */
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

  /** 卡片实测高度（首帧用兜底值，挂载后按真实 DOM 校正） */
  const [cardH, setCardH] = useState(CARD_H_FALLBACK);
  /** hover 中的区域：成员卡统一打同色描边环（成员关系用「卡的反向反馈」表达，
      不再只靠框的精细几何） */
  const [hotZone, setHotZone] = useState<string | null>(null);
  /** 一键整理闪光：store 自持 2s 定时熄灭（tidyFlash 置 null），组件只读
      当前值——切视图重挂载不会重新起播一轮闪光 */
  const tidyFlash = useOutlineStore((s) => s.tidyFlash);
  const flashIds = useMemo(
    () => new Set(tidyFlash?.ids ?? []),
    [tidyFlash],
  );
  /* ── 画布滚动定位（搜索命中导航 / Ctrl+Enter 定位选中卡共用）：
      消费后置 null，避免视图切换重挂载时重放滚动 ── */
  const scrollRequest = useOutlineStore((s) => s.scrollRequest);
  const axisRef = useRef<HTMLDivElement | null>(null);
  /* 定位 effect 放在几何（cardBoxes）之后：虚拟化后目标卡可能还没渲染，
     需要按几何先滚过去（见下文 locate 段） */
  /* ── 断口首次引导：气泡提示「双击 ✂ 可接回」，展示 6s 或点击后不再出现 ── */
  const [breakHintSeen, setBreakHintSeen] = useState(
    () => localStorage.getItem("ol-break-hint") === "1",
  );

  /**
   * 量一次真实卡高：`.ol-ev` 的 min-height 150 只是下限，标题行 / 时间行的
   * 行高会把它撑到 ~170。横向行高、同槽堆叠间距、纵向槽行距全部由卡高派生，
   * 写死 150 就会「卡底戳出泳道行 + 第二张卡压住第一张」。
   * 主题切换 / 窗口缩放改变行高时，ResizeObserver 会再校正一次。
   */
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const measure = (): void => {
      let max = 0;
      canvas
        .querySelectorAll<HTMLElement>(".ol-cellcard .ol-ev")
        .forEach((el) => {
          max = Math.max(max, el.offsetHeight);
        });
      if (max > 0)
        setCardH((prev) => (Math.abs(prev - max) > 0.5 ? max : prev));
    };
    measure();
    const observer = new ResizeObserver(measure);
    canvas
      .querySelectorAll<HTMLElement>(".ol-cellcard .ol-ev")
      .forEach((el) => {
        observer.observe(el);
      });
    return () => observer.disconnect();
  }, [dir, events, casts, lanes]);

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
  const maxSlot = maxSlotOf(events);
  // 画布列数要同时容纳「事件最大槽」与「时间段最大格」：右键在末尾新增时间段时
  // 段体会比事件更靠右，只按事件算会被缎带的 clip-path 裁掉。
  const slotCount = Math.max(
    maxSlot + 1,
    ...compacted.map((era) => era.toSlot + 1),
    3,
  );

  /** 链派生只做一次：layout / 序号 / 连线 / 泳道计数共用（此前每条线都重算一遍 events.map） */
  const chainMap = useMemo(() => {
    const chains = events.map(asChain);
    const map = new Map<string, ChainEvent[]>();
    for (const lane of sortedLanes) map.set(lane.id, chainOf(chains, lane.id));
    return map;
  }, [sortedLanes, events]);

  /** 区域成员（渲染唯一口径）：显式 memberIds 优先——同槽堆叠多卡时槽号区间
   *  表达不了「只包选中几张」；空数组（旧数据 / 兜底）退回槽号区间收包 */
  const zoneMembers = (zone: OutlineZoneDTO): OutlineEventDTO[] => {
    const ids =
      zone.memberIds && zone.memberIds.length > 0
        ? new Set(zone.memberIds)
        : null;
    return events.filter(
      (event) =>
        event.laneId === zone.laneId &&
        (ids ? ids.has(event.id) : event.slot >= zone.fromSlot && event.slot <= zone.toSlot),
    );
  };

  /**
   * 区域嵌套深度：同泳道内两个区域**重叠**时，跨度大的当外层（框定范围大的
   * 区域包在外面、小的依次在内）；包含关系自然满足，跨度相等按 id 决胜负，
   * 保证包含关系单向、深度无环。视觉区间 = 成员卡的槽位收包
   * （renderZone 画的不是 fromSlot/toSlot 本身）。
   */
  const zoneDepth = useMemo(() => {
    const ranges = new Map<string, { lane: string; from: number; to: number }>();
    for (const zone of zones) {
      const members = zoneMembers(zone);
      if (members.length === 0) continue; // 空区不渲染，不参与嵌套
      ranges.set(zone.id, {
        lane: zone.laneId,
        from: Math.min(...members.map((event) => event.slot)),
        to: Math.max(...members.map((event) => event.slot)),
      });
    }
    const depth = new Map<string, number>();
    for (const [id, range] of ranges) {
      let level = 0;
      for (const [otherId, other] of ranges) {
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
  }, [zones, events]);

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

  /** 搜索命中（标题/正文/别名 + 泳道/区域/时代带名）；null = 无搜索 */
  const searchHits = useMemo(
    () =>
      outlineSearchHits({ events, entities, casts, lanes, zones, eras }, query),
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
  const colX = (laneIdx: number): number =>
    colBands[laneIdx]?.left ?? colXFallback(laneIdx);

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
  const viewport = useAxisViewport(axisRef, zoom, dir);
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
  }, [zones, events, layout]);

  /* ── 拖拽：window 级 pointer 跟随 ──
     旧实现把监听挂在 .ol-axis 上、且用「画布相对坐标」定位 fixed 的 ghost：
     ① 从托盘拖出时指针在 axis 外，move/up 都收不到 → ghost 不跟随；
     ② 点托盘卡片的 pointerup 落在 axis 外 → drag 不清除 → ghost 残留左下角。
     统一改 window 监听 + 视口坐标（fixed 元素唯一正确的坐标系）。 */
  const dragging = dragEventId !== null;
  useEffect(() => {
    if (!dragging) return undefined;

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
  }, [dragging, dir, laneBands, rowPitch, zoom, colBands]);

  /* ── 画布缩放：Ctrl/⌘ + 滚轮（0.5–2）。
     React 的 onWheel 在根上是 passive 的，preventDefault 必须走原生监听；
     监听挂 canvasRef（横/纵两分支共用引用），切方向时重挂。 ── */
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
  }, [dir]);

  /* ── chip 拖拽：拖到别的卡改挂，拖到空白成浮卡（FR-22 / FR-23） ──
     早期 chip 上没有任何拖动逻辑（浮卡能力不可达），moveCast 也没有调用点。 */
  // 稳定身份：卡片回调缓存按它做依赖，否则每次渲染都会重建整批回调（memo 失效）
  const beginCastDrag = useCallback((cast: OutlineCastDTO, e: React.PointerEvent): void => {
    if (e.button !== 0) return;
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
      const x = toCanvasX(up.clientX, rect.left) - 30;
      const y = toCanvasY(up.clientY, rect.top) - 14;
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
  }, [entities, moveCast, setCastPosition, zoom]);

  /* ── 右键菜单（设计稿 openEvMenu / openEraMenu / openLaneMenu / 空白菜单） ── */
  const openEventMenu = (
    event: OutlineEventDTO,
    x: number,
    y: number,
  ): void => {
    const chain = event.laneId ? (chainMap.get(event.laneId) ?? []) : [];
    const at = chain.findIndex((item) => item.id === event.id);
    const items: MenuEntry[] = [
      {
        key: "after",
        label: "＋ 在此事件后新增",
        run: () => void addEventAfter(event.id),
      },
    ];
    // 链内非首段才有「断开 / 接回」（首段前面没有连线）
    if (at > 0) {
      items.push({
        key: "break",
        label: event.breakBefore
          ? "＋ 接回与上一段的连线"
          : "✂ 断开与上一段的连线",
        run: () =>
          void patchEvent(event.id, { breakBefore: !event.breakBefore }),
      });
    }
    items.push({ sep: true });
    items.push({
      key: "del",
      label: "✕ 删除此事件",
      danger: true,
      // 设计稿 removeEvent：直接删 + toast（不弹二次确认），Ctrl+Z 可整段找回
      run: () => void useOutlineStore.getState().deleteEvent(event.id),
    });
    setMenu({ x, y, items });
  };

  /* ── 卡片交互按 id 派发（EventCard memo 的前提）──
     内联闭包每次渲染都是新引用，memo 的浅比较永远过不了。抽成一份「带 id
     参数」的对象，用 useMemo 挂在真正影响行为的依赖上：依赖没变 → 同一份
     actions → 卡片跳过重渲染；依赖变了 → 新对象（旧闭包不会被复用）。 */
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
    ],
  );

  /* ── 卡片渲染（横/纵共用） ── */
  const renderCard = (event: OutlineEventDTO): React.ReactNode => {
    const geo = layout.get(event.id);
    if (!geo) return null;
    const own = castsByEvent.get(event.id) ?? EMPTY_CASTS;
    const isDragging = dragEventId === event.id;
    const dimmed = searchHits !== null && !searchHits.has(event.id);
    const slotInfo = chainIndexOf.get(event.id);
    // 区域 hover：本卡属于 hover 中的区域 → 打同色描边环
    const hotColor = (() => {
      if (!hotZone) return undefined;
      if (!zonesByEvent.get(event.id)?.includes(hotZone)) return undefined;
      const zone = zones.find((item) => item.id === hotZone);
      return zone ? zoneColor(zone) : undefined;
    })();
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
                left: GUTTER + geo.slot * STEP + (STEP - EV_W) / 2,
                top: stackCardTop(
                  (laneBands[geo.laneIdx] ?? fallbackBand).top,
                  geo.stackIdx,
                  cardH,
                ),
              }
            : {
                left:
                  colX(geo.laneIdx) + geo.stackIdx * (EV_W + 8),
                top: V_SLOTS_TOP + geo.slot * rowPitch + V_SLOT_PAD,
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

  /* ── 推进链箭头 + 断口标记（横/纵共用，主轴随 dir） ──
     路径/线型严格按设计稿：主色 2px 曲线 + 6px 淡 glow + 实心三角箭头；
     同格走短直线（横向同格竖排走上下、纵向同格横排走左右）、跨格错位大走
     圆角肘、有卡挡路从中点绕行（links.ts）。断口落在路径两端中点，双击可重接。 */
  const links = useMemo(() => {
    const items: ChainLink[] = [];
    const breaks: { eventId: string; x: number; y: number }[] = [];
    const all = [...cardBoxes.values()];
    for (const lane of sortedLanes) {
      const chain = chainMap.get(lane.id) ?? [];
      for (let i = 0; i < chain.length - 1; i += 1) {
        const from = chain[i];
        const to = chain[i + 1];
        const a = cardBoxes.get(from.id);
        const b = cardBoxes.get(to.id);
        if (!a || !b) continue;
        const obstacles = all.filter((box) => box !== a && box !== b);
        const link = chainLinkPath(a, b, dir, obstacles, from.slot === to.slot);
        if (to.breakBefore) {
          breaks.push({
            eventId: to.id,
            x: (link.start.x + link.end.x) / 2,
            y: (link.start.y + link.end.y) / 2,
          });
        } else {
          items.push(link);
        }
      }
    }
    return { items, breaks };
  }, [dir, sortedLanes, chainMap, cardBoxes]);

  /* 断口引导：首次出现断口 6s 后记住（localStorage），点击/双击 ✂ 也算看过 */
  const showBreakHint = links.breaks.length > 0 && !breakHintSeen;
  useEffect(() => {
    if (!showBreakHint) return undefined;
    const timer = window.setTimeout(() => {
      localStorage.setItem("ol-break-hint", "1");
      setBreakHintSeen(true);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [showBreakHint]);

  /* ── era：拖边改范围（拖动预览、松手一次提交） ──
     era 入参取自 compactedEras（已收拢），基准必须跟渲染同一坐标系，否则存在
     空洞时按下位置与视觉位置不一致、松手会跳。 */
  const eraResize = (
    era: OutlineEraDTO,
    edge: "l" | "r" | "t" | "b",
    e: React.PointerEvent,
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
      eraPreviewRef.current = next;
      setEraPreview(next);
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const preview = eraPreviewRef.current;
      eraPreviewRef.current = null;
      setEraPreview(null);
      // 没移动＝误触：不写库、不进撤销栈
      if (!moved || !preview || preview.id !== era.id) return;
      // 副作用不能放在 setState updater 里（StrictMode 会调两次 → 双份撤销 + 双份落库）
      void patchEra(era.id, { fromSlot: preview.from, toSlot: preview.to });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  /** 时间段右键（设计稿 openEraMenu）：改名 / 改长度 / 前后新增 / 删除（占位段无删除） */
  const openEraMenu = (era: OutlineEraDTO, x: number, y: number): void => {
    const items: MenuEntry[] = [
      { key: "rename", label: "✎ 改名", run: () => setEditingEra(era.id) },
      {
        key: "length",
        label: "⤢ 改长度…",
        run: () =>
          setEraEdit({
            id: era.id,
            from: era.fromSlot,
            len: Math.max(1, era.toSlot - era.fromSlot + 1),
          }),
      },
      { sep: true },
      {
        key: "before",
        label: "＋ 前方新增时间段",
        run: () => {
          void addEraNextTo(era.id, true).then((id) => {
            if (id) setEditingEra(id);
          });
        },
      },
      {
        key: "after",
        label: "＋ 后方新增时间段",
        run: () => {
          void addEraNextTo(era.id, false).then((id) => {
            if (id) setEditingEra(id);
          });
        },
      },
    ];
    if (era.id !== PLACEHOLDER_ERA_ID) {
      items.push({ sep: true });
      items.push({
        key: "del",
        label: "✕ 删除时间段",
        danger: true,
        run: () => void deleteEra(era.id),
      });
    }
    setMenu({ x, y, items });
  };

  const eraCount = (era: OutlineEraDTO): number =>
    events.filter(
      (event) =>
        event.laneId !== null &&
        event.slot >= era.fromSlot &&
        event.slot <= era.toSlot,
    ).length;

  /** 预览优先：拖边中的段用本地预览范围渲染 */
  const eraRangeOf = (era: OutlineEraDTO): { from: number; to: number } => {
    if (eraPreview?.id === era.id)
      return { from: eraPreview.from, to: eraPreview.to };
    return { from: era.fromSlot, to: era.toSlot };
  };

  const renderEraStrip = (): React.ReactNode => (
    <div className="ol-strip" style={{ left: GUTTER, width: slotCount * STEP }}>
      {compacted.map((era) => {
        const isPh = era.id === PLACEHOLDER_ERA_ID;
        const { from, to } = eraRangeOf(era);
        const count = eraCount(era);
        const resizing = eraPreview?.id === era.id;
        return (
          <div
            key={era.id}
            className={`ol-era${isPh ? " is-ph" : ""}${resizing ? " is-resizing" : ""}`}
            style={{ left: from * STEP, width: (to - from + 1) * STEP }}
            title={`第 ${from + 1}-${to + 1} 格 · ${count} 个事件`}
            role="group"
            aria-label={`时间段 ${era.name || "未命名时间段"}，第 ${from + 1} 到 ${to + 1} 格`}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openEraMenu(era, e.clientX, e.clientY);
            }}
          >
            {editingEra === era.id ? (
              <InlineInput
                initial={era.name}
                maxLength={20}
                width={120}
                onCommit={(value) => {
                  setEditingEra(null);
                  if (value) void patchEra(era.id, { name: value });
                }}
              />
            ) : (
              <b onDoubleClick={() => setEditingEra(era.id)}>
                {era.name ||
                  (isPh ? "未命名时间段（双击改名）" : "未命名时间段")}
              </b>
            )}
            <i>
              {isPh && count === 0
                ? "拖右缘调范围 · 右键增段"
                : `${count} 事件`}
            </i>
            <span
              className="ol-era__edge is-l"
              onPointerDown={(e) => eraResize(era, "l", e)}
            />
            <span
              className="ol-era__edge is-r"
              onPointerDown={(e) => eraResize(era, "r", e)}
            />
          </div>
        );
      })}
    </div>
  );

  const renderEraRail = (railHeight: number): React.ReactNode => (
    <div className="ol-vrail" style={{ minHeight: railHeight }}>
      <div className="ol-vrail__head">时间线 · {compacted.length} 段</div>
      {/* 槽位刻度尺（rail 右缘）：只画刻度线不写数字，与横向同构 */}
      <div className="ol-vrail__ruler" aria-hidden="true">
        {Array.from({ length: slotCount + 1 }, (_, i) => (
          <span
            key={i}
            className={`ol-vrail__tick${i % 5 === 0 ? " is-major" : ""}`}
            style={{ top: V_SLOTS_TOP + i * rowPitch }}
          />
        ))}
      </div>
      {compacted.map((era) => {
        const isPh = era.id === PLACEHOLDER_ERA_ID;
        const { from, to } = eraRangeOf(era);
        const count = eraCount(era);
        const resizing = eraPreview?.id === era.id;
        return (
          <div
            key={era.id}
            className={`ol-era is-v${isPh ? " is-ph" : ""}${resizing ? " is-resizing" : ""}`}
            style={{
              top: V_SLOTS_TOP + from * rowPitch,
              height: (to - from + 1) * rowPitch,
            }}
            title={`第 ${from + 1}-${to + 1} 格 · ${count} 个事件`}
            role="group"
            aria-label={`时间段 ${era.name || "未命名时间段"}，第 ${from + 1} 到 ${to + 1} 格`}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openEraMenu(era, e.clientX, e.clientY);
            }}
          >
            {editingEra === era.id ? (
              <InlineInput
                initial={era.name}
                maxLength={20}
                width={90}
                onCommit={(value) => {
                  setEditingEra(null);
                  if (value) void patchEra(era.id, { name: value });
                }}
              />
            ) : (
              <b onDoubleClick={() => setEditingEra(era.id)}>
                {era.name || (isPh ? "未命名时间段" : "未命名时间段")}
              </b>
            )}
            <i>
              {isPh && count === 0
                ? "拖下缘调范围 · 右键增段"
                : `${count} 事件`}
            </i>
            <span
              className="ol-era__edge is-t"
              onPointerDown={(e) => eraResize(era, "t", e)}
            />
            <span
              className="ol-era__edge is-b"
              onPointerDown={(e) => eraResize(era, "b", e)}
            />
          </div>
        );
      })}
    </div>
  );

  /* ── 区域 band ── */
  const renderZone = (zone: OutlineZoneDTO): React.ReactNode => {
    const li = laneIndex.get(zone.laneId);
    if (li === undefined) return null;
    const color = zoneColor(zone);
    const shape = `is-${zone.shape}${zone.solid ? " is-solid" : ""}${zone.filled ? " is-filled" : ""}`;
    // 成员按 zoneMembers 解析（memberIds 优先：链序切片只包起点 → 目标章节）
    const members = zoneMembers(zone);
    // 空区不渲染（设计稿 v7.1）：区间内没有任何事件时数据保留、框不画，
    // 否则把 from/to 里的空格也框出来，看起来像「轨道行上凭空多了块区域」
    if (members.length === 0) return null;
    const editing = editingZone === zone.id;
    const depth = Math.min(zoneDepth.get(zone.id) ?? 0, ZONE_NEST_MAX);
    // 外层框上移、内层框贴卡：lift 与「被几个区域包住」相反（最大嵌套的在内层不动）
    const lift =
      Math.max(0, (zoneNestByLane.get(zone.laneId) ?? 0) - depth) *
      ZONE_NEST_STEP;
    const label = editing ? (
      <InlineInput
        initial={zone.name}
        maxLength={20}
        width={120}
        bare
        placeholder="输入区域名称"
        onCommit={(value) => {
          setEditingZone(null);
          if (value) void patchZone(zone.id, { name: value });
        }}
      />
    ) : (
        <>
          <span className="ol-band__name">{zone.name || "未命名区域"}</span>
          <span
            className="ol-band__x"
            role="button"
            tabIndex={0}
            aria-label="删除区域"
            onClick={(e) => {
              e.stopPropagation();
              void deleteZone(zone.id);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter" && e.key !== " ") return;
              e.preventDefault();
              e.stopPropagation();
              void deleteZone(zone.id);
            }}
          >
            ✕
          </span>
        </>
      );
    const labelProps = {
      className: `ol-band__label${editing ? " is-editing" : ""}`,
      title: zone.name || "未命名区域（双击改名）",
      onDoubleClick: () => setEditingZone(zone.id),
      // 标签也接入 hover 高亮（框线悬停区小，标签是最稳的悬停目标）
      onPointerEnter: () => setHotZone(zone.id),
      onPointerLeave: () =>
        setHotZone((cur) => (cur === zone.id ? null : cur)),
      // 设计稿：区域标签右键＝样式浮层（形状 / 线条 / 填充 / 颜色 / 删除）
      onContextMenu: (e: React.MouseEvent<HTMLSpanElement>) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        setZoneMenu({ x: rect.left, y: rect.bottom + 6, zoneId: zone.id });
      },
      style: { "--zc": color } as React.CSSProperties,
    };
    // ── 成员网格并集轮廓（凹形区域）──
    // 「包住第 1~3 张」的成员集在 (槽位 × 堆叠层) 网格上是 L 形，矩形 band 会
    // 把目标之后的同槽邻卡也罩进去；把成员卡当占用格、追踪并集外轮廓，
    // 相邻卡共享边自然合并，凹形 / 环形都能贴卡走（zone-shape.ts）
    const memberCells = members.map((m) => ({
      slot: m.slot,
      stack: layout.get(m.id)?.stackIdx ?? 0,
    }));
    // 成员包围盒内的**空格**补桥接（对齐旧矩形带行为）：链上卡片被移走 / 拖到
    // 别的线之后，中间留下的空槽、空堆层不再把区域轮廓断成两块；已被非成员卡
    // 占住的格不补——仍然不圈无关卡
    const laneCardCells = new Set(
      events
        .filter((event) => event.laneId === zone.laneId)
        .map((event) => `${event.slot},${layout.get(event.id)?.stackIdx ?? 0}`),
    );
    let loSlot = Number.POSITIVE_INFINITY;
    let hiSlot = Number.NEGATIVE_INFINITY;
    let loStack = Number.POSITIVE_INFINITY;
    let hiStack = Number.NEGATIVE_INFINITY;
    for (const cell of memberCells) {
      loSlot = Math.min(loSlot, cell.slot);
      hiSlot = Math.max(hiSlot, cell.slot);
      loStack = Math.min(loStack, cell.stack);
      hiStack = Math.max(hiStack, cell.stack);
    }
    const occupied = new Set<string>();
    // 统一成 (col,row)：横向 col=槽、row=堆叠层；纵向 col=堆叠层、row=槽
    const cells: { col: number; row: number }[] = [];
    for (let slot = loSlot; slot <= hiSlot; slot += 1) {
      for (let stack = loStack; stack <= hiStack; stack += 1) {
        const isMember = memberCells.some(
          (c) => c.slot === slot && c.stack === stack,
        );
        if (!isMember && laneCardCells.has(`${slot},${stack}`)) continue;
        occupied.add(`${slot},${stack}`);
        cells.push(
          dir === "h" ? { col: slot, row: stack } : { col: stack, row: slot },
        );
      }
    }
    const hasCell = (slot: number, stack: number): boolean =>
      occupied.has(`${slot},${stack}`);
    const hRect = (col: number, row: number): ZoneRect => ({
      // 相邻槽共享边（x1(slot) = x0(slot+1)），并集轮廓才连得起来
      x0: GUTTER + col * STEP + 5,
      x1: hasCell(col + 1, row)
        ? GUTTER + (col + 1) * STEP + 5
        : GUTTER + col * STEP + STEP - 5,
      y0: (laneBands[li] ?? fallbackBand).top + ROW_TOP - 6 + row * (cardH + STACK_GAP),
      y1: hasCell(col, row + 1)
        ? (laneBands[li] ?? fallbackBand).top +
          ROW_TOP -
          6 +
          (row + 1) * (cardH + STACK_GAP)
        : (laneBands[li] ?? fallbackBand).top +
          ROW_TOP -
          6 +
          row * (cardH + STACK_GAP) +
          cardH +
          12,
    });
    const vRect = (col: number, row: number): ZoneRect => ({
      // 相邻堆叠列共享边；最右列放宽 28px 给框体呼吸（x0 已内收 12，
      // 28-12=16px 右缘边距，与旧版 bandWidth 收口一致）
      x0: colX(li) - 12 + col * (EV_W + 8),
      x1: hasCell(row, col + 1)
        ? colX(li) - 12 + (col + 1) * (EV_W + 8)
        : colX(li) - 12 + col * (EV_W + 8) + EV_W + 28,
      y0: V_SLOTS_TOP + row * rowPitch + 5,
      y1: hasCell(row + 1, col)
        ? V_SLOTS_TOP + (row + 1) * rowPitch + 5
        : V_SLOTS_TOP + row * rowPitch + 5 + V_SLOT_PAD + cardH + 8,
    });
    // 嵌套 lift 烘进最上排成员格的 y0：外层框**顶边**上移（底边贴卡不动），
    // 标签贴各自框顶、天然错开——此前「div 上移 lift、轮廓框内下移 lift」两者
    // 抵消，外框实际没长高，嵌套区域框线全部贴卡同高、标签互相压线
    const minRow = Math.min(...cells.map((c) => c.row));
    // 纵向标签挂框右缘外侧，右侧剩余空间不足 110px 时改挂框顶上方
    const colRightBound =
      li + 1 < sortedLanes.length
        ? colX(li + 1)
        : colX(li) + (colBands[li]?.width ?? V_COL_W) + V_COL_GAP;
    const maxCol = Math.max(...cells.map((c) => c.col));
    const baseRect = (col: number, row: number): ZoneRect => {
      const r = dir === "h" ? hRect(col, row) : vRect(col, row);
      return row === minRow ? { ...r, y0: r.y0 - lift } : r;
    };
    let bx0 = Number.POSITIVE_INFINITY;
    let by0 = Number.POSITIVE_INFINITY;
    let bx1 = Number.NEGATIVE_INFINITY;
    let by1 = Number.NEGATIVE_INFINITY;
    for (const cell of cells) {
      const r = baseRect(cell.col, cell.row);
      bx0 = Math.min(bx0, r.x0);
      by0 = Math.min(by0, r.y0);
      bx1 = Math.max(bx1, r.x1);
      by1 = Math.max(by1, r.y1);
    }
    // 纵向嵌套外框右缘向右伸展（同旧版 grow）：外层右侧让出层级边距，
    // 截断在邻列卡片之前；横向嵌套仍只向上长
    const grow =
      dir === "v" && lift > 0
        ? Math.min(lift, Math.max(0, colRightBound - 12 - bx1))
        : 0;
    const rawRect = (col: number, row: number): ZoneRect => {
      const r = baseRect(col, row);
      if (grow > 0 && col === maxCol) return { ...r, x1: r.x1 + grow };
      return r;
    };
    for (const cell of cells) {
      const r = rawRect(cell.col, cell.row);
      bx0 = Math.min(bx0, r.x0);
      by0 = Math.min(by0, r.y0);
      bx1 = Math.max(bx1, r.x1);
      by1 = Math.max(by1, r.y1);
    }
    const pathD = zoneOutlinePath(
      cells,
      (col, row) => {
        const r = rawRect(col, row);
        return {
          x0: r.x0 - bx0,
          y0: r.y0 - by0,
          x1: r.x1 - bx0,
          y1: r.y1 - by0,
        };
      },
      // pill 撑到半宽/半高（胶囊）；brace/box 用各自圆角（同旧版 border-radius）
      zone.shape === "pill"
        ? Math.min(bx1 - bx0, by1 - by0) / 2
        : zone.shape === "brace"
          ? dir === "h"
            ? 14
            : 6
          : 12,
    );
    const innerLabel = dir === "v" && colRightBound - 8 - bx1 < 110;
    return (
      <div
        key={zone.id}
        className={`ol-band${dir === "v" ? " is-vt" : ""} ${shape}${hotZone === zone.id ? " is-hot" : ""}`}
        style={
          {
            left: bx0,
            top: by0,
            width: bx1 - bx0,
            height: by1 - by0,
            "--zc": color,
          } as React.CSSProperties
        }
      >
        <svg className="ol-band__frame" aria-hidden="true">
          <path d={pathD} fillRule="evenodd" />
          {/* 命中辅助：加宽的透明描边接收 hover（1px 虚线悬停精度太差），
              成员卡联动打同色描边环 */}
          <path
            d={pathD}
            className="ol-band__hit"
            fillRule="evenodd"
            onPointerEnter={() => setHotZone(zone.id)}
            onPointerLeave={() =>
              setHotZone((cur) => (cur === zone.id ? null : cur))
            }
          />
        </svg>
        <span
          {...labelProps}
          className={`ol-band__label${dir === "v" && innerLabel ? " is-inner" : ""}${editing ? " is-editing" : ""}`}
        >
          {label}
        </span>
      </div>
    );
  };

  /* ── 泳道标头 ── */
  const openLaneMenu = (lane: OutlineLaneDTO, x: number, y: number): void => {
    const last = lanes.length <= 1;
    setMenu({
      x,
      y,
      items: [
        { key: "rename", label: "✎ 改名", run: () => setEditingLane(lane.id) },
        { sep: true },
        {
          key: "del",
          label: last ? "✕ 删除时间线（至少保留一条）" : "✕ 删除时间线",
          danger: true,
          run: () => void deleteLane(lane.id),
        },
      ],
    });
  };

  const renderLaneHead = (
    lane: OutlineLaneDTO,
    compact: boolean,
    color: string,
    idx: number,
  ): React.ReactNode => {
    const dim = !matchLabel(lane.name, query);
    const count = (chainMap.get(lane.id) ?? []).length;
    return (
      <div
        className={`ol-lanehead${dim ? " is-dim" : ""}${compact ? " is-compact" : ""}`}
        style={{ "--lc": color } as React.CSSProperties}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openLaneMenu(lane, e.clientX, e.clientY);
        }}
      >
        {editingLane === lane.id ? (
          <InlineInput
            initial={lane.name}
            maxLength={20}
            width={80}
            onCommit={(value) => {
              setEditingLane(null);
              void renameLane(lane.id, value);
            }}
          />
        ) : (
          <b
            title={lane.name || "未命名时间线"}
            onDoubleClick={() => setEditingLane(lane.id)}
          >
            {/* 泳道色点（设计稿 .lane-dot）：颜色按泳道序号取强调色槽，
                纵向列头的 2px 轨道色线也读同一个 --lc */}
            <span className="ol-lanehead__dot" />
            {/* 序号前缀：色盲用户也能区分轨道（色点之外的第二维度） */}
            <span className="ol-lanehead__no">{idx + 1}</span>
            {lane.name || "未命名时间线"}
          </b>
        )}
        <span className="ol-lanehead__cnt">{count} 事件</span>
      </div>
    );
  };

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
    if (dir === "h" && target.closest(".ol-strip") && rect) {
      // 换算扣除 GUTTER 偏移：点击列 = 新段起始格（默认 2 格）
      const col = Math.max(
        0,
        Math.floor((toCanvasX(e.clientX, rect.left) - GUTTER) / STEP),
      );
      setMenu({
        x: e.clientX,
        y: e.clientY,
        items: [
          {
            key: "era",
            label: "＋ 新增时间段",
            run: () => {
              void addEraAt(col).then((id) => {
                if (id) setEditingEra(id);
              });
            },
          },
        ],
      });
      return;
    }
    const items: MenuEntry[] = [
      {
        key: "ev",
        label: "＋ 新增事件（进待归类）",
        run: () => void addTrayEvent(),
      },
      { key: "lane", label: "＋ 新增时间线", run: () => void addLane() },
    ];
    if (dir === "v") {
      items.push({
        key: "era",
        label: "＋ 新增时间段",
        run: () => {
          void addEraAt(0).then((id) => {
            if (id) setEditingEra(id);
          });
        },
      });
    }
    items.push({ sep: true });
    items.push({ key: "tidy", label: "✳ 一键整理", run: () => tidy() });
    setMenu({ x: e.clientX, y: e.clientY, items });
  };

  /* 连线层（横/纵共用）：推进链箭头 SVG + 断口按钮，同一份几何两种主轴 */
  const linksLayer = (
    <>
      <svg className="ol-links" width="100%" height="100%">
        {/* glow：主色 6px、12% 透明，压在主线下面（设计稿 arrow 同款） */}
        {links.items.map((item, index) => (
          <path key={`g${index}`} d={item.d} className="ol-links__glow" />
        ))}
        {links.items.map((item, index) => (
          <path key={`l${index}`} d={item.d} className="ol-links__path" />
        ))}
        {links.items.map((item, index) => {
          const len = item.short ? 8 : 11;
          const half = item.short ? 4 : 5;
          const bx = item.end.x - item.tan.x * len;
          const by = item.end.y - item.tan.y * len;
          const points = [
            `${item.end.x},${item.end.y}`,
            `${bx - item.tan.y * half},${by + item.tan.x * half}`,
            `${bx + item.tan.y * half},${by - item.tan.x * half}`,
          ].join(" ");
          return (
            <polygon
              key={`a${index}`}
              points={points}
              className="ol-links__head"
            />
          );
        })}
      </svg>
      {/* 断口：双击接回（旧实现只是不画线，作者看不到断在哪） */}
      {links.breaks.map((item) => (
        <Button
          key={item.eventId}
          type="text"
          className="ol-break"
          style={{ left: item.x - 9, top: item.y - 9 }}
          title="推进链在此断开 · 双击接回"
          aria-label="推进链断口，双击接回"
          onClick={() => selectEvent(item.eventId)}
          onDoubleClick={() => {
            localStorage.setItem("ol-break-hint", "1");
            setBreakHintSeen(true);
            void patchEvent(item.eventId, { breakBefore: false });
          }}
        >
          ✂
        </Button>
      ))}
      {/* 断口首次引导：气泡挂第一个断口旁，6s 自动消失且不再出现 */}
      {showBreakHint && links.breaks[0] && (
        <div
          className="ol-break-hint"
          style={{
            left: links.breaks[0].x + 14,
            top: links.breaks[0].y - 9,
          }}
        >
          推进链在此断开 · 双击 ✂ 可接回
        </div>
      )}
    </>
  );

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
          {renderEraStrip()}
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
                {renderLaneHead(lane, false, laneColorOf(laneIdx), laneIdx)}
              </div>
            );
          })}
          {[...zones].sort((a, b) => a.sort - b.sort).map(renderZone)}
          {visibleEvents.map(renderCard)}
          <DragHighlight
            dir={dir}
            laneIndex={laneIndex}
            laneBands={laneBands}
            fallbackBand={fallbackBand}
            colBands={colBands}
            rowPitch={rowPitch}
          />
          {linksLayer}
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
                // 拖回宿主卡＝收回卡内（设计稿：浮卡拖到事件卡上就是收纳）
                void setCastPosition(eventId, entityId, -1, -1);
                return;
              }
              void moveCast(eventId, entityId, toEventId);
            }}
          />
        </div>
      ) : (
        <div className="ol-vwrap" style={{ zoom }}>
          {renderEraRail(vColsHeight)}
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
                  {renderLaneHead(lane, true, laneColorOf(laneIdx), laneIdx)}
                </div>
                <div className="ol-vcol__sp" />
              </div>
            ))}
            {[...zones].sort((a, b) => a.sort - b.sort).map(renderZone)}
            {visibleEvents.map(renderCard)}
<DragHighlight
              dir={dir}
              laneIndex={laneIndex}
              laneBands={laneBands}
              fallbackBand={fallbackBand}
              colBands={colBands}
              rowPitch={rowPitch}
            />
            {linksLayer}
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
          </div>
        </div>
      )}

      {/* 浮卡收纳汇总条：sticky 钉在滚动容器视口右下（绝对定位会随画布
          内容滚走，长画布上根本看不见） */}
      {floatBar}

      {dragEventId &&
        (() => {
          const dragEvent = events.find((event) => event.id === dragEventId);
          if (!dragEvent) return null;
          const ownCasts = casts.filter(
            (cast) => cast.eventId === dragEventId,
          );
          const laneChain = dragEvent.laneId
            ? (chainMap.get(dragEvent.laneId) ?? [])
            : [];
          const posinset =
            laneChain.findIndex((item) => item.id === dragEvent.id) + 1;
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
                setsize={laneChain.length}
                posinset={posinset > 0 ? posinset : undefined}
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
                ...(entities.find((item) => item.id === castGhost.entityId)
                  ?.name ?? "?"),
              ][0]
            }
          </span>
          <span className="ol-fcard__nm">
            {entities.find((item) => item.id === castGhost.entityId)?.name ??
              "?"}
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

/** 浮卡层：cardX/cardY 有值即画浮卡 + 实线牵回宿主事件（设计稿 v9.4） */
function FloatLayer({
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
