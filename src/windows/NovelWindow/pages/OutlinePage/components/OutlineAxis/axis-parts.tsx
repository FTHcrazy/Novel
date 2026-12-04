/**
 * 画布小部件：就地改名输入框、右键菜单、区域样式浮层
 *
 * 从 OutlineAxis 拆出（AGENTS §6.2.2「按功能域拆」）：三者都是自足的浮层，
 * 只依赖 store 动作与自身状态，与画布几何无关。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Input } from "antd";
import type { OutlineZoneDTO } from "@/shared/types/electron";
import { useOutlineStore } from "../../store/useOutlineStore";

/** 就地改名小输入框（双击浮出，Enter/失焦提交，Esc 取消；bare=嵌进标签页的无边框样式） */
export function InlineInput({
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
export type MenuEntry =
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
export function ContextMenu({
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
export function ZoneStyleMenu({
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
