/**
 * 拖拽落格高亮（与命中判定同源：highlightRect）
 *
 * 单独成组件而不是写在 OutlineAxis 里，是为了**只订阅 drag.target**：
 * 拖一次卡 target 会随跨格变化几十次，若挂在画布顶层，每次都要重渲染
 * 整个画布（含全部卡片与区域）。这里订阅点下沉后，跨格只重渲染这个方块。
 */
import { highlightRect, type ColBand, type LaneBand } from "@/shared/novel/outline";
import type { OutlineDir } from "../../store/useOutlineStore";
import { useOutlineStore } from "../../store/useOutlineStore";

/** 纵向首槽位置（列头 36 + 区域标签留白 56） */
const V_SLOTS_TOP = 92;

export default function DragHighlight({
  dir,
  laneIndex,
  laneBands,
  fallbackBand,
  colBands,
  rowPitch,
}: {
  dir: OutlineDir;
  laneIndex: Map<string, number>;
  laneBands: LaneBand[];
  fallbackBand: LaneBand;
  colBands: ColBand[];
  rowPitch: number;
}) {
  const target = useOutlineStore((s) => s.drag?.target ?? null);
  if (!target) return null;
  const laneIdx = (target.laneId ? laneIndex.get(target.laneId) : undefined) ?? 0;
  const band = laneBands[laneIdx] ?? fallbackBand;
  const rect =
    dir === "h"
      ? highlightRect(target, "h", laneIdx, 0, band)
      : highlightRect(
          target,
          "v",
          laneIdx,
          V_SLOTS_TOP,
          band,
          rowPitch,
          colBands[laneIdx],
        );
  return (
    <div
      className="ol-cellhl"
      style={{
        left: rect.x,
        top: rect.y,
        width: rect.width,
        height: rect.height,
      }}
    />
  );
}
