/**
 * 推进链连线层：箭头 + 断口标记 + 首次断口引导
 *
 * 从 OutlineAxis 拆出（AGENTS §6.2.2）。路径/线型严格按设计稿：主色 2px 曲线 +
 * 6px 淡 glow + 实心三角箭头；同格走短直线（横向同格竖排走上下、纵向同格横排
 * 走左右）、跨格错位大走圆角肘、有卡挡路从中点绕行（links.ts）。断口落在路径
 * 两端中点，双击可重接——「首次引导气泡」是这一层独有的本地状态，一并搬进来。
 */
import { memo, useEffect, useMemo, useState, type ReactElement } from "react";
import { Button } from "antd";
import {
  boxesInRect,
  buildBoxGrid,
  chainLinkPath,
  type AxisDirection,
  type Box,
  type ChainEvent,
  type ChainLink,
} from "@/shared/novel/outline";
import type { OutlineLaneDTO } from "@/shared/types/electron";

export interface LinkLayerProps {
  dir: AxisDirection;
  sortedLanes: OutlineLaneDTO[];
  chainMap: Map<string, ChainEvent[]>;
  cardBoxes: Map<string, Box>;
  /** 视口内的事件 id：两端都不在视口里的连线不画（虚拟化的收尾） */
  visibleIds?: ReadonlySet<string>;
  onSelectEvent: (eventId: string) => void;
  /** 双击断口＝接回（breakBefore 置 false） */
  onRejoin: (eventId: string) => void;
}

/** 首次断口引导看过就不再出现（localStorage 跨会话记住） */
const HINT_KEY = "ol-break-hint";

/** 障碍查询向外扩的量：曲线绕行 / 圆角肘都不会超出「两卡包围盒 + 这段」 */
const OBSTACLE_MARGIN = 80;

function LinkLayer({
  dir,
  sortedLanes,
  chainMap,
  cardBoxes,
  visibleIds,
  onSelectEvent,
  onRejoin,
}: LinkLayerProps): ReactElement {
  /* ── 推进链箭头 + 断口标记（横/纵共用，主轴随 dir） ── */
  const links = useMemo(() => {
    const items: ChainLink[] = [];
    const breaks: { eventId: string; x: number; y: number }[] = [];
    // 障碍先按网格分桶：真正挡路的只可能是两卡包围盒附近的卡，此前每条线
    // 都扫全量（300 卡 ≈ 36 万次比较/次重算，评审 P2-11）
    const grid = buildBoxGrid(cardBoxes.values());
    for (const lane of sortedLanes) {
      const chain = chainMap.get(lane.id) ?? [];
      for (let i = 0; i < chain.length - 1; i += 1) {
        const from = chain[i];
        const to = chain[i + 1];
        // 两端都不在视口：连线整条不可见，连路径都不用算
        if (visibleIds && !visibleIds.has(from.id) && !visibleIds.has(to.id)) {
          continue;
        }
        const a = cardBoxes.get(from.id);
        const b = cardBoxes.get(to.id);
        if (!a || !b) continue;
        const obstacles = boxesInRect(grid, {
          left: Math.min(a.left, b.left) - OBSTACLE_MARGIN,
          top: Math.min(a.top, b.top) - OBSTACLE_MARGIN,
          right: Math.max(a.right, b.right) + OBSTACLE_MARGIN,
          bottom: Math.max(a.bottom, b.bottom) + OBSTACLE_MARGIN,
        }).filter((box) => box !== a && box !== b);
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
  }, [dir, sortedLanes, chainMap, cardBoxes, visibleIds]);

  const [hintSeen, setHintSeen] = useState(
    () => localStorage.getItem(HINT_KEY) === "1",
  );
  const showHint = links.breaks.length > 0 && !hintSeen;
  useEffect(() => {
    if (!showHint) return undefined;
    const timer = window.setTimeout(() => {
      localStorage.setItem(HINT_KEY, "1");
      setHintSeen(true);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [showHint]);

  const rejoin = (eventId: string): void => {
    localStorage.setItem(HINT_KEY, "1");
    setHintSeen(true);
    onRejoin(eventId);
  };

  return (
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
          onClick={() => onSelectEvent(item.eventId)}
          onDoubleClick={() => rejoin(item.eventId)}
        >
          ✂
        </Button>
      ))}
      {/* 断口首次引导：气泡挂第一个断口旁，6s 自动消失且不再出现 */}
      {showHint && links.breaks[0] && (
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
}

export default memo(LinkLayer);
