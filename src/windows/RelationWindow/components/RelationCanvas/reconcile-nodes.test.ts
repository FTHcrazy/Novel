/**
 * 节点对账单测：拖一张卡不应该把其余节点对象全换成新的
 * （评审 P0-7：拖一次节点 → 全图重派生 + 全节点数组替换）
 */
import { describe, expect, it } from "vitest";
import { reconcileNodes } from "./reconcile-nodes";

type Node = {
  id: string;
  position: { x: number; y: number };
  selected?: boolean;
  data: { label: string };
};

const node = (id: string, x: number, y: number, selected = false): Node => ({
  id,
  position: { x, y },
  selected,
  data: { label: id },
});

describe("reconcileNodes", () => {
  it("只有一个节点移动时，其余节点保持原引用", () => {
    const current = [node("a", 0, 0), node("b", 10, 10), node("c", 20, 20)];
    const next = [node("a", 0, 0), node("b", 99, 99), node("c", 20, 20)];

    const merged = reconcileNodes(current, next);

    expect(merged[0]).toBe(current[0]);
    expect(merged[1]).not.toBe(current[1]);
    expect(merged[1].position).toEqual({ x: 99, y: 99 });
    expect(merged[2]).toBe(current[2]);
  });

  it("完全没有变化时返回原数组引用（React Flow 可短路 diff）", () => {
    const current = [node("a", 0, 0), node("b", 10, 10)];
    const next = [node("a", 0, 0), node("b", 10, 10)];
    expect(reconcileNodes(current, next)).toBe(current);
  });

  it("选中态变化只换命中的那两个节点", () => {
    const current = [node("a", 0, 0, true), node("b", 10, 10), node("c", 20, 20)];
    const next = [node("a", 0, 0, false), node("b", 10, 10, true), node("c", 20, 20)];

    const merged = reconcileNodes(current, next);
    expect(merged[0]).not.toBe(current[0]);
    expect(merged[1]).not.toBe(current[1]);
    expect(merged[2]).toBe(current[2]);
  });

  it("节点集合变化时整份采用新数组", () => {
    const current = [node("a", 0, 0)];
    const next = [node("a", 0, 0), node("b", 5, 5)];
    const merged = reconcileNodes(current, next);
    expect(merged).toHaveLength(2);
    expect(merged[1].id).toBe("b");
  });

  it("data 引用变化（密度档 / 类型色）同样换新节点", () => {
    const current = [node("a", 0, 0)];
    const next = [{ ...node("a", 0, 0), data: { label: "a2" } }];
    expect(reconcileNodes(current, next)[0]).toBe(next[0]);
  });
});
