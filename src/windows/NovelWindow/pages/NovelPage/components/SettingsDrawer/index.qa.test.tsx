import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import SettingsDrawer from "./index";
import { useNovelViewStore } from "../../store/useNovelViewStore";

/**
 * QA 独立回归面（REQ-050 修法 ③）——不复用实现者测试，专门打「破坏面最广」的
 * 那部分：改的是「点外部关闭」的**事件分流机制**，一旦退化成「吞事件 / 堆监听」，
 * 受害的是整页所有点击，而不是某一个按钮。
 *
 * 与实现者 `index.test.tsx` 的分工：
 * - 实现者钉「该关的关、该不关的不关」；
 * - 本文件钉「**绝不吞事件**（preventDefault + stopPropagation 双查）」与
 *   「**反复开合不泄漏监听**」（20 次后 document 上的 mousedown 净增为 0）。
 */
const buildProps = (over: Partial<Parameters<typeof SettingsDrawer>[0]> = {}) => ({
  ...over,
});

/** 收起态判据：两个右侧抽屉都没有开着 */
const isClosed = () => {
  const state = useNovelViewStore.getState();
  return !state.settingsOpen && !state.snapshotOpen;
};

beforeEach(() => {
  useNovelViewStore.getState().reset();
  useNovelViewStore.setState({ settingsOpen: true });
});

/** 记录 type==="mousedown" 的监听器引用计数（只看我们自己关心的那类） */
function trackMouseDownListeners() {
  const active = new Map<EventListenerOrEventListenerObject, number>();
  // 原始方法签名是重载的（keyof DocumentEventMap），这里统一按宽松签名接住，
  // 才能原样转发 spy 收到的任意 type / listener
  type RawAdd = (
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: boolean | AddEventListenerOptions,
  ) => void;
  type RawRemove = (
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: boolean | EventListenerOptions,
  ) => void;
  const addOrig = document.addEventListener.bind(document) as RawAdd;
  const removeOrig = document.removeEventListener.bind(document) as RawRemove;
  const addSpy = vi
    .spyOn(document, "addEventListener")
    .mockImplementation(((
      type: string,
      listener: EventListenerOrEventListenerObject,
      opts?: boolean | AddEventListenerOptions,
    ) => {
      if (type === "mousedown") {
        active.set(listener, (active.get(listener) ?? 0) + 1);
      }
      return addOrig(type, listener, opts);
    }) as typeof document.addEventListener);
  const removeSpy = vi
    .spyOn(document, "removeEventListener")
    .mockImplementation(((
      type: string,
      listener: EventListenerOrEventListenerObject,
      opts?: boolean | EventListenerOptions,
    ) => {
      if (type === "mousedown") {
        const next = (active.get(listener) ?? 0) - 1;
        if (next <= 0) active.delete(listener);
        else active.set(listener, next);
      }
      return removeOrig(type, listener, opts);
    }) as typeof document.removeEventListener);
  return {
    activeCount: () => active.size,
    restore: () => {
      addSpy.mockRestore();
      removeSpy.mockRestore();
    },
  };
}

describe("SettingsDrawer 回归面：mousedown 分流不吞事件（REQ-050 修法 ③）", () => {
  afterEach(() => {
    cleanup();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("外部 mousedown：既 preventDefault 不调，也不 stopPropagation（同一次点击能继续冒泡）", () => {
    render(<SettingsDrawer {...buildProps()} />);

    const outside = document.createElement("div");
    document.body.appendChild(outside);

    const down = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    const preventSpy = vi.spyOn(down, "preventDefault");
    const stopSpy = vi.spyOn(down, "stopPropagation");
    // 冒泡到 document 的兜底监听：若中途被 stopPropagation，这里不会收到
    const bubbleSpy = vi.fn();
    document.addEventListener("mousedown", bubbleSpy);

    outside.dispatchEvent(down);

    expect(isClosed()).toBe(true);
    expect(preventSpy).not.toHaveBeenCalled();
    // 关键：绝不拦截冒泡——否则同一次点击里「关闭」与「触发被点元素」会互相吞
    expect(stopSpy).not.toHaveBeenCalled();
    // 事件确实走完了整条冒泡链（document 收到了）
    expect(bubbleSpy).toHaveBeenCalledTimes(1);
  });

  it("外部 click 不被本次 mousedown 影响：同一交互里 click 照常派发给被点元素", () => {
    render(<SettingsDrawer {...buildProps()} />);

    const button = document.createElement("button");
    document.body.appendChild(button);
    const clickSpy = vi.fn();
    button.addEventListener("click", clickSpy);

    // 真实点击序列：mousedown → mouseup → click
    fireEvent.mouseDown(button);
    fireEvent.mouseUp(button);
    fireEvent.click(button);

    expect(isClosed()).toBe(true);
    // 若第一击被「关闭路径」吃掉，这里会是 0 —— 这正是 REQ-050 的现象
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it("反复开合 20 次后 document 上不留残余 mousedown 监听（无泄漏）", () => {
    const tracker = trackMouseDownListeners();

    const { unmount } = render(<SettingsDrawer {...buildProps()} />);
    const baselineAfterOpen = tracker.activeCount();
    expect(baselineAfterOpen).toBeGreaterThanOrEqual(1);

    for (let i = 0; i < 20; i += 1) {
      act(() => useNovelViewStore.setState({ settingsOpen: false }));
      act(() => useNovelViewStore.setState({ settingsOpen: true }));
    }

    // 开着的时候仍然是「那份」（不因反复开合而堆积）
    expect(tracker.activeCount()).toBe(baselineAfterOpen);

    // 关闭 + 卸载：effect cleanup 摘掉监听，净量归零
    act(() => useNovelViewStore.setState({ settingsOpen: false }));
    expect(tracker.activeCount()).toBe(0);

    unmount();
    expect(tracker.activeCount()).toBe(0);
    tracker.restore();
  });

  it("store action 引用恒定：重渲染 20 次也不会重装监听（比 props 回调更稳）", () => {
    const tracker = trackMouseDownListeners();

    const { rerender, unmount } = render(<SettingsDrawer {...buildProps()} />);
    for (let i = 0; i < 20; i += 1) {
      // 抽屉的关闭动作现在是 store 上的固定 action（create 时定义一次），
      // 不存在「父组件内联箭头每次换引用 → effect remove+add」这条路径
      rerender(<SettingsDrawer {...buildProps()} />);
    }
    expect(tracker.activeCount()).toBe(1);

    unmount();
    expect(tracker.activeCount()).toBe(0);
    tracker.restore();
  });
});
