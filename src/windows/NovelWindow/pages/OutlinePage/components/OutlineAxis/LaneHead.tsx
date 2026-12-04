/**
 * 泳道标头（横向行首 / 纵向列头共用）
 *
 * 从 OutlineAxis 拆出（AGENTS §6.2.2）：双击改名、右键菜单、色点 + 序号 +
 * 事件数都只依赖「这条泳道」本身，画布其余部分不该为它承担行数。
 */
import type { CSSProperties, ReactElement } from "react";
import type { OutlineLaneDTO } from "@/shared/types/electron";
import { InlineInput } from "./axis-parts";

export interface LaneHeadProps {
  lane: OutlineLaneDTO;
  /** 纵向列头更窄：内联输入框与字号按 compact 收一档 */
  compact: boolean;
  /** 泳道色槽（--lc）：色点、纵向轨道线共用 */
  color: string;
  index: number;
  /** 链内事件数 */
  count: number;
  /** 搜索压暗（不匹配的泳道整头变灰） */
  dim: boolean;
  editing: boolean;
  onEdit: (laneId: string | null) => void;
  onRename: (laneId: string, name: string) => void;
  onOpenMenu: (lane: OutlineLaneDTO, x: number, y: number) => void;
}

export default function LaneHead({
  lane,
  compact,
  color,
  index,
  count,
  dim,
  editing,
  onEdit,
  onRename,
  onOpenMenu,
}: LaneHeadProps): ReactElement {
  return (
    <div
      className={`ol-lanehead${dim ? " is-dim" : ""}${compact ? " is-compact" : ""}`}
      style={{ "--lc": color } as CSSProperties}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpenMenu(lane, e.clientX, e.clientY);
      }}
    >
      {editing ? (
        <InlineInput
          initial={lane.name}
          maxLength={20}
          width={80}
          onCommit={(value) => {
            onEdit(null);
            onRename(lane.id, value);
          }}
        />
      ) : (
        <b
          title={lane.name || "未命名时间线"}
          onDoubleClick={() => onEdit(lane.id)}
        >
          {/* 泳道色点（设计稿 .lane-dot）：颜色按泳道序号取强调色槽，
              纵向列头的 2px 轨道色线也读同一个 --lc */}
          <span className="ol-lanehead__dot" />
          {/* 序号前缀：色盲用户也能区分轨道（色点之外的第二维度） */}
          <span className="ol-lanehead__no">{index + 1}</span>
          {lane.name || "未命名时间线"}
        </b>
      )}
      <span className="ol-lanehead__cnt">{count} 事件</span>
    </div>
  );
}
