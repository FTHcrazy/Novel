/**
 * 区域（zone）band 层：成员网格并集轮廓 + 标签页
 *
 * 从 OutlineAxis 拆出（AGENTS §6.2.2）。一个区域的几何要从「成员卡的 (槽位 ×
 * 堆叠层) 网格」算起：成员当占用格、追踪并集外轮廓，相邻卡共享边自然合并，
 * 凹形 / 环形都能贴卡走（zone-shape.ts）。这段推演对每个区域独立、与画布其余
 * 部分无耦合，单独成组件后主画布只按 zone 列表 map 一遍。
 */
import { memo, type CSSProperties, type ReactElement } from "react";
import {
  EV_W,
  GUTTER,
  ROW_TOP,
  STACK_GAP,
  STEP,
  V_COL_GAP,
  V_COL_W,
  zoneOutlinePath,
  type AxisDirection,
  type ZoneRect,
} from "@/shared/novel/outline";
import type { OutlineZoneDTO } from "@/shared/types/electron";
import { InlineInput } from "./axis-parts";
import {
  V_SLOTS_TOP,
  V_SLOT_PAD,
  ZONE_NEST_MAX,
  ZONE_NEST_STEP,
  zoneColor,
} from "./axis-geometry";
import type { AxisGeometry } from "./use-axis-geometry";

/**
 * 区域上的动作：合成一个对象传入，父层用 useMemo 稳住引用。
 * 逐个回调传参会让 `memo` 恒失效——父层每次渲染都新建箭头函数，
 * 区域层于是跟着 hover / 拖拽一起重算轮廓（评审 P2-12）。
 */
export interface ZoneActions {
  /** 指针进入区域（框线 / 标签）：成员卡联动描边 */
  enter: (zoneId: string) => void;
  /** 指针离开区域：只在「当前 hover 仍是自己」时清除，避免遮叠框互相清掉 */
  leave: (zoneId: string) => void;
  rename: (zoneId: string, name: string) => void;
  remove: (zoneId: string) => void;
  openStyleMenu: (menu: { x: number; y: number; zoneId: string }) => void;
}

export interface ZoneLayerProps {
  zone: OutlineZoneDTO;
  dir: AxisDirection;
  /** 几何对象由 useAxisGeometry 整体 memo，引用稳定 */
  geo: AxisGeometry;
  hotZone: string | null;
  editingZone: string | null;
  onEditingZone: (zoneId: string | null) => void;
  actions: ZoneActions;
}

function ZoneLayer({
  zone,
  dir,
  geo,
  hotZone,
  editingZone,
  onEditingZone,
  actions,
}: ZoneLayerProps): ReactElement | null {
  const {
    laneIndex,
    zoneMembers,
    zoneDepth,
    zoneNestByLane,
    layout,
    laneBands,
    fallbackBand,
    colBands,
    colX,
    rowPitch,
  } = geo;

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
        onEditingZone(null);
        if (value) actions.rename(zone.id, value);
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
          actions.remove(zone.id);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          e.stopPropagation();
          actions.remove(zone.id);
        }}
      >
        ✕
      </span>
    </>
  );
  const labelProps = {
    className: `ol-band__label${editing ? " is-editing" : ""}`,
    title: zone.name || "未命名区域（双击改名）",
    onDoubleClick: () => onEditingZone(zone.id),
    // 标签也接入 hover 高亮（框线悬停区小，标签是最稳的悬停目标）
    onPointerEnter: () => actions.enter(zone.id),
    onPointerLeave: () => actions.leave(zone.id),
    // 设计稿：区域标签右键＝样式浮层（形状 / 线条 / 填充 / 颜色 / 删除）
    onContextMenu: (e: React.MouseEvent<HTMLSpanElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = e.currentTarget.getBoundingClientRect();
      actions.openStyleMenu({ x: rect.left, y: rect.bottom + 6, zoneId: zone.id });
    },
    style: { "--zc": color } as CSSProperties,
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
  const laneCardCells = geo.laneCardCells(zone.laneId);
  /** 成员格集合：cells × members 的 `some` 是平方项，换成 Set 查表 */
  const memberKeys = new Set(memberCells.map((c) => `${c.slot},${c.stack}`));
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
      const key = `${slot},${stack}`;
      if (!memberKeys.has(key) && laneCardCells.has(key)) continue;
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
    y0:
      (laneBands[li] ?? fallbackBand).top +
      ROW_TOP -
      6 +
      row * (geo.cardH + STACK_GAP),
    y1: hasCell(col, row + 1)
      ? (laneBands[li] ?? fallbackBand).top +
        ROW_TOP -
        6 +
        (row + 1) * (geo.cardH + STACK_GAP)
      : (laneBands[li] ?? fallbackBand).top +
        ROW_TOP -
        6 +
        row * (geo.cardH + STACK_GAP) +
        geo.cardH +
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
      : V_SLOTS_TOP + row * rowPitch + 5 + V_SLOT_PAD + geo.cardH + 8,
  });
  // 嵌套 lift 烘进最上排成员格的 y0：外层框**顶边**上移（底边贴卡不动），
  // 标签贴各自框顶、天然错开——此前「div 上移 lift、轮廓框内下移 lift」两者
  // 抵消，外框实际没长高，嵌套区域框线全部贴卡同高、标签互相压线
  const minRow = Math.min(...cells.map((c) => c.row));
  // 纵向标签挂框右缘外侧，右侧剩余空间不足 110px 时改挂框顶上方
  const colRightBound =
    li + 1 < geo.sortedLanes.length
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
      className={`ol-band${dir === "v" ? " is-vt" : ""} ${shape}${hotZone === zone.id ? " is-hot" : ""}`}
      style={
        {
          left: bx0,
          top: by0,
          width: bx1 - bx0,
          height: by1 - by0,
          "--zc": color,
        } as CSSProperties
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
          onPointerEnter={() => actions.enter(zone.id)}
          onPointerLeave={() => actions.leave(zone.id)}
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
}

export default memo(ZoneLayer);
