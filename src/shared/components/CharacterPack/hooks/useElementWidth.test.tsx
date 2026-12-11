/**
 * useElementWidth：callback ref 在**元素替换**时必须重测并重连 observer。
 *
 * 回归背景（E2E 45-squeeze 抓到的真实缺陷）：行囊台账 / 进阶双形态切换会把
 * body 整只换掉，旧实现（RefObject + 空依赖 effect）把 ResizeObserver 留在
 * 已卸载的旧节点上，width 冻结在切形态前那一拍 —— 进阶 708px 宽仍判窄档，
 * 之后拉窗口档位永不更新。jsdom 没有 ResizeObserver，恰好能 stub 进来精确
 * 复现「换元素」这一步。
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useElementWidth } from "./useElementWidth";

type FakeEntry = { contentRect: { width: number } };

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  callback: (entries: FakeEntry[]) => void;
  observed: Element[] = [];
  disconnected = false;

  constructor(callback: (entries: FakeEntry[]) => void) {
    this.callback = callback;
    FakeResizeObserver.instances.push(this);
  }
  observe(node: Element): void {
    this.observed.push(node);
  }
  disconnect(): void {
    this.disconnected = true;
  }
  /** 测试驱动：手动派发一次宽度 */
  emit(width: number): void {
    this.callback([{ contentRect: { width } }]);
  }
}

const g = globalThis as unknown as { ResizeObserver?: typeof FakeResizeObserver };

describe("useElementWidth", () => {
  beforeEach(() => {
    FakeResizeObserver.instances = [];
    g.ResizeObserver = FakeResizeObserver;
  });
  afterEach(() => {
    delete g.ResizeObserver;
    vi.restoreAllMocks();
  });

  it("挂载元素后量一次并连接 observer；observer 派发更新宽度", () => {
    const { result } = renderHook(() => useElementWidth<HTMLDivElement>());
    const el = document.createElement("div");
    // jsdom 的 clientWidth 恒为 0：同步量一次给 0，随后 observer 接管
    act(() => result.current.ref(el));

    expect(FakeResizeObserver.instances).toHaveLength(1);
    expect(FakeResizeObserver.instances[0]!.observed).toContain(el);
    expect(result.current.node).toBe(el);

    act(() => FakeResizeObserver.instances[0]!.emit(708));
    expect(result.current.width).toBe(708);
  });

  it("元素被替换（双形态切 body）时：断开旧 observer、量新元素并重连", () => {
    const { result } = renderHook(() => useElementWidth<HTMLDivElement>());
    const first = document.createElement("div");
    act(() => result.current.ref(first));
    act(() => FakeResizeObserver.instances[0]!.emit(380));
    expect(result.current.width).toBe(380);

    const second = document.createElement("div");
    act(() => result.current.ref(second));

    // 旧 observer 断开、新 observer 观察新节点 —— 这一步就是冻结缺陷的判据
    expect(FakeResizeObserver.instances[0]!.disconnected).toBe(true);
    expect(FakeResizeObserver.instances).toHaveLength(2);
    expect(FakeResizeObserver.instances[1]!.observed).toContain(second);
    expect(result.current.node).toBe(second);

    // 新元素跟着新 observer 走：宽度不再挂在旧节点上
    act(() => FakeResizeObserver.instances[1]!.emit(708));
    expect(result.current.width).toBe(708);
  });

  it("ref 置 null（元素卸载）不抛错，observer 断开", () => {
    const { result } = renderHook(() => useElementWidth<HTMLDivElement>());
    const el = document.createElement("div");
    act(() => result.current.ref(el));
    act(() => result.current.ref(null));
    expect(FakeResizeObserver.instances[0]!.disconnected).toBe(true);
    expect(result.current.node).toBeNull();
  });
});
