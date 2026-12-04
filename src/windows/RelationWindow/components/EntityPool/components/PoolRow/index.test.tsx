/**
 * 池子行的重渲染判据（审阅 P1-15）
 *
 * 单独测比较函数而不是渲染次数：行的像素只由这几个字段决定，把判据钉死
 * 比数 DOM 更稳定，也更能说明「为什么有的字段故意不比较」。
 */
import { describe, expect, it } from "vitest";
import { samePoolRow, type PoolRowProps } from "./compare";
import type { RelationGraphNode } from "@/shared/novel/relation-graph";

const baseNode = (overrides: Partial<RelationGraphNode> = {}): RelationGraphNode => ({
  id: "a",
  entityId: "a",
  type: "character",
  name: "林晚",
  aliases: [],
  summary: "",
  realm: "",
  relationCount: 1,
  linked: true,
  ...overrides,
});

/** 回调必须是同一份引用：比较函数把「回调换引用」也当作变化（见最后一条用例） */
const noop = (): void => undefined;

const props = (overrides: Partial<PoolRowProps> = {}): PoolRowProps => ({
  node: baseNode(),
  typeLabel: "角色",
  selected: false,
  onSelect: noop,
  onAdd: noop,
  onRemove: noop,
  onKeyDown: noop,
  ...overrides,
});

describe("samePoolRow", () => {
  it("node 换了对象但显示字段一致：视为没变（跳过重渲染）", () => {
    expect(samePoolRow(props(), props())).toBe(true);
  });

  it("是否上图 / 关联数 / 改名 / 选中，任一变化都要重渲染", () => {
    expect(samePoolRow(props(), props({ node: baseNode({ linked: false }) }))).toBe(false);
    expect(samePoolRow(props(), props({ node: baseNode({ relationCount: 2 }) }))).toBe(false);
    expect(samePoolRow(props(), props({ node: baseNode({ name: "林晚晚" }) }))).toBe(false);
    expect(samePoolRow(props(), props({ selected: true }))).toBe(false);
    expect(samePoolRow(props(), props({ typeLabel: "地点" }))).toBe(false);
  });

  it("别名 / 简介变了不算行变化（只影响池子的检索，行内不显示）", () => {
    expect(
      samePoolRow(
        props(),
        props({ node: baseNode({ aliases: ["晚晚"], summary: "主角" }) }),
      ),
    ).toBe(true);
  });

  it("回调换引用要重渲染（否则行会拿着旧闭包操作错误的节点）", () => {
    expect(samePoolRow(props(), props({ onAdd: (): void => undefined }))).toBe(false);
    expect(samePoolRow(props(), props({ onKeyDown: (): void => undefined }))).toBe(false);
  });
});
