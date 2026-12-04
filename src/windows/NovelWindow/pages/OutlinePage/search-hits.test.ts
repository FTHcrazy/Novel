/**
 * 共享检索命中（审阅 P1-6）：同一份输入只扫一遍
 */
import { describe, expect, it, beforeEach } from "vitest";
import {
  resetSearchHitsCache,
  searchHitsCacheQuery,
  sharedSearchHits,
} from "./search-hits";
import type { SearchScope } from "@/shared/novel/outline";

function scopeOf(title: string): SearchScope {
  return {
    events: [
      { id: "e1", title, body: "", whenText: "", laneId: "l1", slot: 0 },
      { id: "e2", title: "另一件事", body: "", whenText: "", laneId: "l1", slot: 1 },
    ],
    entities: [],
    casts: [],
    lanes: [{ id: "l1", name: "主线" }],
    zones: [],
    eras: [],
  };
}

beforeEach(() => resetSearchHitsCache());

describe("sharedSearchHits", () => {
  it("无搜索词返回 null", () => {
    expect(sharedSearchHits(scopeOf("开篇"), "  ")).toBeNull();
  });

  it("按标题命中，且返回的集合可直接 has", () => {
    const hits = sharedSearchHits(scopeOf("开篇"), "开篇");
    expect(hits?.has("e1")).toBe(true);
    expect(hits?.has("e2")).toBe(false);
  });

  it("同一份数组 + 同一关键词：第二次直接命中缓存，返回同一个 Set", () => {
    const scope = scopeOf("开篇");
    const first = sharedSearchHits(scope, "开篇");
    const second = sharedSearchHits(scope, "开篇");
    expect(second).toBe(first);
  });

  it("换了关键词要重算（缓存不能拿旧结果糊弄）", () => {
    const scope = scopeOf("开篇");
    const first = sharedSearchHits(scope, "开篇");
    const second = sharedSearchHits(scope, "另一");
    expect(second).not.toBe(first);
    expect(second?.has("e2")).toBe(true);
    expect(searchHitsCacheQuery()).toBe("另一");
  });

  it("数据数组换了引用要重算（不可变更新下引用变＝内容变）", () => {
    const scope = scopeOf("开篇");
    const before = sharedSearchHits(scope, "开篇");
    const next = scopeOf("开篇改过");
    next.events = [{ ...next.events[0] }, next.events[1]];
    const after = sharedSearchHits(next, "开篇");
    expect(after).not.toBe(before);
  });
});
