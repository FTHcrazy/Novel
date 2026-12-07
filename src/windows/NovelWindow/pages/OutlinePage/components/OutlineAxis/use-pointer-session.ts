/**
 * window 级指针会话（拖拽类手势的统一托管）
 *
 * 为什么要有这个：画布上的三类拖拽（整卡 / chip 拖出 / 浮卡拖拽 / 时间段拖边）
 * 都是「pointerdown 时在 window 上挂 move/up/cancel，松手时摘掉」。此前只靠
 * pointerup / pointercancel 摘除 —— 拖到一半切方向、切模式、关窗口，组件卸载
 * 时闭包还挂在 window 上：轻则幽灵留在原地，重则对已卸载组件 setState 报警。
 * 由 effect 托管后，卸载必回收（评审 P2-17）。
 *
 * 只做「挂 / 摘 / 单会话」三件事，不碰坐标也不碰 store：
 * 坐标换算留给各手势，这里保持可单测。
 */
import { useCallback, useEffect, useRef } from "react";

export interface PointerSessionHandlers {
  /** 每次指针移动；需要就地中止时调用 `end()` 再自行收尾 */
  onMove: (event: PointerEvent, end: () => void) => void;
  onUp?: (event: PointerEvent) => void;
  onCancel?: () => void;
}

/**
 * 返回 `begin(handlers)`：开始一次会话，内部保证同一时刻只有一份监听。
 * 新会话开始会先收尾旧会话 —— 连续按下两张卡不会留下两套 move 处理。
 */
export function usePointerSession(): (handlers: PointerSessionHandlers) => void {
  const cleanupRef = useRef<(() => void) | null>(null);

  const end = useCallback((): void => {
    const cleanup = cleanupRef.current;
    cleanupRef.current = null;
    cleanup?.();
  }, []);

  // 卸载兜底：窗口被关掉 / 切视图时把手势监听摘干净
  useEffect(() => end, [end]);

  return useCallback(
    (handlers: PointerSessionHandlers): void => {
      end();
      const onMove = (event: PointerEvent): void => handlers.onMove(event, end);
      const onUp = (event: PointerEvent): void => {
        end();
        handlers.onUp?.(event);
      };
      const onCancel = (): void => {
        end();
        handlers.onCancel?.();
      };
      const cleanup = (): void => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      };
      cleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    },
    [end],
  );
}
