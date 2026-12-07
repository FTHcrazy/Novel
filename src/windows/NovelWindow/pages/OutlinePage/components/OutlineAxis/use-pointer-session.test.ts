/**
 * window 指针会话：挂 / 摘 / 单会话 / 卸载回收（评审 P2-17）
 *
 * 这里的断言全部围绕「监听生命周期」：拖拽中卸载必须摘干净，
 * 否则切方向 / 关窗口后闭包还挂在 window 上，会对已卸载组件 setState。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { usePointerSession } from "./use-pointer-session";

function fire(type: string, init: PointerEventInit = {}): void {
  act(() => {
    window.dispatchEvent(new PointerEvent(type, { bubbles: true, ...init }));
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("usePointerSession", () => {
  it("pointerup 后三个监听全部摘除，onUp 只回调一次", () => {
    const onMove = vi.fn();
    const onUp = vi.fn();
    const onCancel = vi.fn();
    const remove = vi.spyOn(window, "removeEventListener");
    const { result } = renderHook(() => usePointerSession());

    act(() => result.current({ onMove, onUp, onCancel }));
    fire("pointermove");
    expect(onMove).toHaveBeenCalledTimes(1);

    fire("pointerup");
    expect(onUp).toHaveBeenCalledTimes(1);
    fire("pointermove");
    fire("pointerup");
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onUp).toHaveBeenCalledTimes(1);
    for (const type of ["pointermove", "pointerup", "pointercancel"]) {
      expect(
        remove.mock.calls.some(([name]) => name === type),
        `${type} 应被摘除`,
      ).toBe(true);
    }
  });

  it("pointercancel 会结束会话并回调 onCancel", () => {
    const onCancel = vi.fn();
    const onMove = vi.fn();
    const { result } = renderHook(() => usePointerSession());

    act(() => result.current({ onMove, onCancel }));
    fire("pointercancel");
    expect(onCancel).toHaveBeenCalledTimes(1);
    fire("pointermove");
    expect(onMove).not.toHaveBeenCalled();
  });

  it("onMove 拿到 end()：就地中止后不再收到后续 move", () => {
    const onMove = vi.fn(
      (_event: PointerEvent, end: () => void): void => end(),
    );
    const { result } = renderHook(() => usePointerSession());

    act(() => result.current({ onMove }));
    fire("pointermove");
    fire("pointermove");
    expect(onMove).toHaveBeenCalledTimes(1);
  });

  it("卸载时摘除监听（拖拽中途切视图 / 关窗口）", () => {
    const onMove = vi.fn();
    const remove = vi.spyOn(window, "removeEventListener");
    const { result, unmount } = renderHook(() => usePointerSession());

    act(() => result.current({ onMove }));
    unmount();

    fire("pointermove");
    expect(onMove).not.toHaveBeenCalled();
    for (const type of ["pointermove", "pointerup", "pointercancel"]) {
      expect(
        remove.mock.calls.some(([name]) => name === type),
        `${type} 应在卸载时摘除`,
      ).toBe(true);
    }
  });

  it("新会话先收尾旧会话：连续按下两张卡不会留下两套 move", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { result } = renderHook(() => usePointerSession());

    act(() => result.current({ onMove: first }));
    act(() => result.current({ onMove: second }));
    fire("pointermove");
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });
});
