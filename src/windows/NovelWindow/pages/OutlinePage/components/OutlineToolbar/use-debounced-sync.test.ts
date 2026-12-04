/**
 * 搜索框防抖（审阅 P1-6）：本地即时、落库延迟、外部值优先
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useDebouncedSync } from "./use-debounced-sync";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useDebouncedSync", () => {
  it("敲字立刻回显，但延迟到静默之后才落库", () => {
    const commit = vi.fn();
    const { result } = renderHook(() => useDebouncedSync<string>("", commit, 120));
    const [, update] = result.current;

    act(() => update("开"));
    act(() => update("开篇"));
    expect(result.current[0]).toBe("开篇");
    expect(commit).not.toHaveBeenCalled();

    act(() => vi.advanceTimersByTime(120));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith("开篇");
  });

  it("flush 跳过等待直接落库（回车 / 清空路径）", () => {
    const commit = vi.fn();
    const { result } = renderHook(() => useDebouncedSync<string>("", commit, 120));
    act(() => result.current[1]("开篇"));
    act(() => result.current[2]());

    expect(commit).toHaveBeenCalledWith("开篇");
    act(() => vi.advanceTimersByTime(500));
    // 已经落过库，定时器被取消，不会写第二遍
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("外部值变化覆盖草稿（切项目 / 清空搜索）", () => {
    const commit = vi.fn();
    const { result, rerender } = renderHook(
      ({ external }: { external: string }) => useDebouncedSync<string>(external, commit, 120),
      { initialProps: { external: "旧词" } },
    );
    expect(result.current[0]).toBe("旧词");

    rerender({ external: "" });
    expect(result.current[0]).toBe("");
  });

  it("卸载时清掉在途定时器（不再写库）", () => {
    const commit = vi.fn();
    const { result, unmount } = renderHook(() => useDebouncedSync<string>("", commit, 120));
    act(() => result.current[1]("开篇"));
    unmount();
    act(() => vi.advanceTimersByTime(500));
    expect(commit).not.toHaveBeenCalled();
  });
});
