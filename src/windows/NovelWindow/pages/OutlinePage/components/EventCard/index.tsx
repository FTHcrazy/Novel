/**
 * 事件卡（v9 原型 .ev 同源还原，§8.1）：
 * 序号方块 + 标题 / 固定两行摘要 / 时间·出场数 / 出场 chip（超宽折叠 +N）
 * + 常驻占位的 ✕（hover 浮现，行宽零位移）+「＋」加出场钮（Popover 选实体）。
 * 拖拽与点击都由父容器接手（onPointerDown / onClick 透传）。
 */
import { memo, useMemo, type CSSProperties } from "react";
import { PlusOutlined } from "@ant-design/icons";
import type { OutlineCastDTO, OutlineEntityDTO, OutlineEventDTO } from "@/shared/types/electron";
import { foldChips } from "@/shared/novel/outline";
import { EntityAvatar } from "../CastPicker";
import "./index.scss";

const CHIP_ROW_WIDTH = 158; // 卡内宽（208 - 2×12 内距 - 26 右缘加号位）

/**
 * 单卡交互（按 id 传参，不按卡闭包）
 *
 * 为什么不让父层给每张卡各传一组回调：内联闭包每次渲染都是新引用，卡片的
 * memo 永远命中不了。收成一份「带 id 参数」的对象后，父层只需按真正影响行为
 * 的依赖做 useMemo，卡片 props 稳定，拖拽 / 悬停 / 检索时才跳得过重渲染。
 */
export interface CardActions {
  onPointerDown?: (id: string, e: React.PointerEvent) => void;
  onClick?: (id: string) => void;
  onRemoveCast: (id: string, entityId: string) => void;
  onAddCast: (id: string, entityId: string) => void;
  /** chip 按下：拖出成浮卡 / 拖到别的卡改挂（父容器接管手势） */
  onCastPointerDown?: (id: string, entityId: string, e: React.PointerEvent) => void;
  /** 点 chip = 右栏角色汇总（FR-10） */
  onCastClick?: (id: string, entityId: string) => void;
  /**
   * 打开「加出场」浮层：只上报事件 id 与锚点，浮层由画布渲染**唯一一份**。
   * 此前每张卡挂一个 antd Popover（500 卡 = 500 套状态机），评审 P0-1。
   */
  onOpenCastPicker?: (id: string, anchor: DOMRect) => void;
}

function EventCard({
  event,
  chainNumber,
  casts,
  entities,
  entitiesById,
  selected,
  zoneArmTarget,
  chapterCount,
  actions,
  draggingEntityId,
  castDropTarget,
  dimmed,
  hotZoneColor,
  flashed,
  setsize,
  posinset,
}: {
  event: OutlineEventDTO;
  chainNumber: number;
  casts: OutlineCastDTO[];
  entities: OutlineEntityDTO[];
  selected: boolean;
  /** 已拍入章节数（chapterRefs 计数，>0 才显示徽标） */
  chapterCount?: number;
  zoneArmTarget?: boolean;
  /** 交互集合（按 id 传参，稳定引用；见 CardActions 注释） */
  actions: CardActions;
  /** 正在被拖的 chip（淡出 32%） */
  draggingEntityId?: string | null;
  /** 当前是改挂落点（主色外环） */
  castDropTarget?: boolean;
  /** 搜索未命中（只压暗不隐藏，§8.9） */
  dimmed?: boolean;
  /** 所属区域 hover 中：用区域色打描边环（成员关系的反向反馈） */
  hotZoneColor?: string;
  /** 一键整理后净移动过：主色脉冲闪光 2s */
  flashed?: boolean;
  /** 同线事件总数 / 当前位次（无障碍：aria-setsize / posinset） */
  setsize?: number;
  posinset?: number;
  /**
   * 实体索引：父层一遍建好传下来（此前每张卡各自 `new Map(entities)`，
   * N 张卡 × E 个实体，500×500 就是 25 万次插入）；未传时退化自建以兼容单卡用法。
   */
  entitiesById?: ReadonlyMap<string, OutlineEntityDTO>;
  /** 包区域待选态：本卡不是起点但已有起点 → 点它会「框住」而不是选中（进 memo 比较） */
  armPending?: boolean;
}) {
  const byId = useMemo(
    () => entitiesById ?? new Map(entities.map((entity) => [entity.id, entity])),
    [entitiesById, entities],
  );

  /** 已拉出成浮卡的角色 → 卡内 chip 不再展示（否则同一角色在卡上和画布上各出现一次） */
  const floating = useMemo(
    () =>
      new Set(
        casts
          .filter((cast) => cast.cardX !== null && cast.cardY !== null)
          .map((cast) => cast.entityId),
      ),
    [casts],
  );

  /** cast 序（按 sort）→ {entityId, name}；chip 折叠按估算宽截断 */
  const chipList = useMemo(
    () =>
      [...casts]
        .filter((cast) => !floating.has(cast.entityId))
        .sort((a, b) => a.sort - b.sort)
        .map((cast) => ({
          entityId: cast.entityId,
          name: byId.get(cast.entityId)?.name ?? "?",
        })),
    [casts, byId, floating],
  );
  const fold = foldChips(
    chipList.map((item) => item.name),
    CHIP_ROW_WIDTH,
  );
  const visible = chipList.slice(0, fold.visible.length);

  /** 搜索（§8.9 只高亮不隐藏）：命中集合由父层统一算，卡内不再自判 */
  const dim = dimmed === true;

  return (
    <div
      className={[
        "ol-ev",
        selected ? "is-sel" : "",
        dim ? "is-dim" : "",
        zoneArmTarget ? "is-arm" : "",
        castDropTarget ? "is-castdrop" : "",
        hotZoneColor ? "is-zh" : "",
        flashed ? "is-flash" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={
        hotZoneColor
          ? ({ "--zc": hotZoneColor } as CSSProperties)
          : undefined
      }
      onPointerDown={(e) => actions.onPointerDown?.(event.id, e)}
      onClick={() => actions.onClick?.(event.id)}
      data-event-id={event.id}
      role="listitem"
      tabIndex={0}
      aria-selected={selected}
      aria-setsize={setsize}
      aria-posinset={posinset}
      aria-label={`第 ${event.slot + 1} 格、第 ${chainNumber} 段、${event.title || "未命名事件"}、${casts.length} 个出场`}
    >
      <div className="ol-ev__top">
        <span className="ol-ev__idx">{chainNumber}</span>
        <span className="ol-ev__t" title={event.title || "未命名事件"}>
          {event.title || "未命名事件"}
        </span>
      </div>
      <div className={`ol-ev__d${event.body ? "" : " is-empty"}`}>
        {event.body || "还没有摘要…"}
      </div>
      <div className="ol-ev__when">
        <span>{event.whenText || "时间未定"}</span>
        <span className="ol-ev__dot" />
        <span>{casts.length} 出场</span>
        {!!chapterCount && chapterCount > 0 && (
          <span className="ol-ev__chap">已拍 {chapterCount} 章</span>
        )}
      </div>
      <div className="ol-ev__casts">
        {visible.map((item) => {
          const entity = byId.get(item.entityId);
          return (
            <span
              className={`ol-cast${draggingEntityId === item.entityId ? " is-dragging" : ""}`}
              key={item.entityId}
              title={`${item.name}（拖到别的卡可改挂，拖到空白成浮卡）`}
              onPointerDown={(e) => {
                // chip 的手势不能冒泡成「拖整张卡」
                e.stopPropagation();
                if ((e.target as HTMLElement).closest(".ol-cast__x")) return;
                actions.onCastPointerDown?.(event.id, item.entityId, e);
              }}
              onClick={(e) => {
                e.stopPropagation();
                actions.onCastClick?.(event.id, item.entityId);
              }}
            >
              <EntityAvatar entity={entity} />
              <span className="ol-cast__nm">{item.name}</span>
              <span
                className="ol-cast__x"
                role="button"
                tabIndex={0}
                aria-label={`移除 ${item.name} 出场`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.onRemoveCast(event.id, item.entityId);
                }}
                onKeyDown={(e) => {
                  if (e.key !== "Enter" && e.key !== " ") return;
                  e.preventDefault();
                  e.stopPropagation();
                  actions.onRemoveCast(event.id, item.entityId);
                }}
              >
                ✕
              </span>
            </span>
          );
        })}
        {fold.hiddenCount > 0 && <span className="ol-cast__more">+{fold.hiddenCount}</span>}
        <span
          className="ol-ev__cast-add"
          role="button"
          tabIndex={0}
          aria-label="添加出场"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            actions.onOpenCastPicker?.(
              event.id,
              e.currentTarget.getBoundingClientRect(),
            );
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" && e.key !== " ") return;
            e.preventDefault();
            e.stopPropagation();
            actions.onOpenCastPicker?.(
              event.id,
              e.currentTarget.getBoundingClientRect(),
            );
          }}
        >
          <PlusOutlined />
        </span>
      </div>
    </div>
  );
}

/**
 * 卡片 memo（AGENTS §6.2 / 评审 P0-3）：画布一次只渲染视口内几十张卡，
 * 但拖拽 / 悬停 / 检索 / 缩放都会让父层重渲染；卡片按 props 浅比较后跳过
 * 重渲染，前提是父层传下来的回调与数组都是**按 id 稳定**的（见 OutlineAxis
 * 的 cardHandlers 与 castsByEvent）。
 */
export default memo(EventCard);
