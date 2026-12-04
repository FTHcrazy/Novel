/**
 * 时间线带（era）：横向缎带 + 纵向轨道
 *
 * 从 OutlineAxis 拆出（AGENTS §6.2.2）。横纵两个方向画的是同一份数据、同一套
 * 交互（双击改名 / 拖边改范围 / 右键菜单），差别只在「主轴是 x 还是 y」：
 * 横向用 left/width + 左右拖边，纵向用 top/height + 上下拖边。所以这里用一个
 * 内部 `EraBox` 承载共有结构，两个方向各导出薄薄一层布局壳。
 */
import type {
  CSSProperties,
  PointerEvent as ReactPointerEvent,
  ReactElement,
} from "react";
import { GUTTER, STEP } from "@/shared/novel/outline";
import type { OutlineEraDTO, OutlineEventDTO } from "@/shared/types/electron";
import { PLACEHOLDER_ERA_ID } from "../../store/useOutlineStore";
import { InlineInput } from "./axis-parts";
import { V_SLOTS_TOP } from "./axis-geometry";

export interface EraRange {
  from: number;
  to: number;
}

/** 拖边预览（拖动只改本地，松手一次提交） */
export interface EraPreview extends EraRange {
  id: string;
}

export type EraEdge = "l" | "r" | "t" | "b";

export interface EraLayerProps {
  eras: OutlineEraDTO[];
  slotCount: number;
  events: OutlineEventDTO[];
  preview: EraPreview | null;
  editingEra: string | null;
  onEditEra: (eraId: string | null) => void;
  onRename: (eraId: string, name: string) => void;
  onResize: (era: OutlineEraDTO, edge: EraEdge, e: ReactPointerEvent) => void;
  onOpenMenu: (era: OutlineEraDTO, x: number, y: number) => void;
}

/** 段内事件数（预览优先：拖边中按预览范围数，与画面一致） */
function countInRange(range: EraRange, events: OutlineEventDTO[]): number {
  let count = 0;
  for (const event of events) {
    if (event.laneId === null) continue;
    if (event.slot >= range.from && event.slot <= range.to) count += 1;
  }
  return count;
}

interface EraBoxProps
  extends Omit<EraLayerProps, "slotCount" | "preview" | "eras"> {
  era: OutlineEraDTO;
  range: EraRange;
  previewing: boolean;
  vertical: boolean;
  /** 纵向槽行距（随实测卡高变化，横向下不用） */
  rowPitch: number;
}

function EraBox({
  era,
  range,
  previewing,
  vertical,
  rowPitch,
  events,
  editingEra,
  onEditEra,
  onRename,
  onResize,
  onOpenMenu,
}: EraBoxProps): ReactElement {
  const { from, to } = range;
  const isPh = era.id === PLACEHOLDER_ERA_ID;
  const count = countInRange(range, events);
  const style: CSSProperties = vertical
    ? {
        top: V_SLOTS_TOP + from * rowPitch,
        height: (to - from + 1) * rowPitch,
      }
    : { left: from * STEP, width: (to - from + 1) * STEP };
  return (
    <div
      className={`ol-era${vertical ? " is-v" : ""}${isPh ? " is-ph" : ""}${previewing ? " is-resizing" : ""}`}
      style={style}
      title={`第 ${from + 1}-${to + 1} 格 · ${count} 个事件`}
      role="group"
      aria-label={`时间段 ${era.name || "未命名时间段"}，第 ${from + 1} 到 ${to + 1} 格`}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpenMenu(era, e.clientX, e.clientY);
      }}
    >
      {editingEra === era.id ? (
        <InlineInput
          initial={era.name}
          maxLength={20}
          width={vertical ? 90 : 120}
          onCommit={(value) => {
            onEditEra(null);
            if (value) onRename(era.id, value);
          }}
        />
      ) : (
        <b onDoubleClick={() => onEditEra(era.id)}>
          {era.name ||
            (isPh && !vertical ? "未命名时间段（双击改名）" : "未命名时间段")}
        </b>
      )}
      <i>
        {isPh && count === 0
          ? vertical
            ? "拖下缘调范围 · 右键增段"
            : "拖右缘调范围 · 右键增段"
          : `${count} 事件`}
      </i>
      <span
        className={`ol-era__edge ${vertical ? "is-t" : "is-l"}`}
        onPointerDown={(e) => onResize(era, vertical ? "t" : "l", e)}
      />
      <span
        className={`ol-era__edge ${vertical ? "is-b" : "is-r"}`}
        onPointerDown={(e) => onResize(era, vertical ? "b" : "r", e)}
      />
    </div>
  );
}

/** 横向缎带：时间线段横排，段右缘可拖 */
export function EraStrip({
  eras,
  slotCount,
  preview,
  ...rest
}: EraLayerProps): ReactElement {
  return (
    <div className="ol-strip" style={{ left: GUTTER, width: slotCount * STEP }}>
      {eras.map((era) => {
        const range =
          preview?.id === era.id
            ? { from: preview.from, to: preview.to }
            : { from: era.fromSlot, to: era.toSlot };
        return (
          <EraBox
            key={era.id}
            era={era}
            range={range}
            previewing={preview?.id === era.id}
            vertical={false}
            rowPitch={0}
            {...rest}
          />
        );
      })}
    </div>
  );
}

/** 纵向轨道：时间线段沿 y 排，段下缘可拖 */
export function EraRail({
  eras,
  slotCount,
  preview,
  railHeight,
  rowPitch,
  ...rest
}: EraLayerProps & {
  railHeight: number;
  rowPitch: number;
}): ReactElement {
  return (
    <div className="ol-vrail" style={{ minHeight: railHeight }}>
      <div className="ol-vrail__head">时间线 · {eras.length} 段</div>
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
      {eras.map((era) => {
        const range =
          preview?.id === era.id
            ? { from: preview.from, to: preview.to }
            : { from: era.fromSlot, to: era.toSlot };
        return (
          <EraBox
            key={era.id}
            era={era}
            range={range}
            previewing={preview?.id === era.id}
            vertical
            rowPitch={rowPitch}
            {...rest}
          />
        );
      })}
    </div>
  );
}
