/**
 * 右键菜单条目（纯函数）
 *
 * 这些条目决定作者能不能找到「接回连线」「删除时间段」「删除时间线」——
 * 它们是纯函数，可以脱离画布直接断言，不必挂载 antd + React Flow。
 */
import { describe, expect, it } from "vitest";
import type { MenuEntry } from "./axis-parts";
import {
  canvasMenuItems,
  eraMenuItems,
  eventMenuItems,
  laneMenuItems,
  stripMenuItems,
} from "./axis-menu-items";

const noopHandlers = {
  addAfter: () => undefined,
  toggleBreak: () => undefined,
  remove: () => undefined,
};

type ActionItem = Extract<MenuEntry, { key: string }>;

function labels(items: MenuEntry[]): string[] {
  return items.flatMap((item) => ("label" in item ? [item.label] : []));
}

function action(items: MenuEntry[], key: string): ActionItem {
  const found = items.find(
    (item): item is ActionItem => "key" in item && item.key === key,
  );
  if (!found) throw new Error(`菜单里没有 ${key}`);
  return found;
}

describe("eventMenuItems", () => {
  it("链内首段（index 0）没有「断开 / 接回」：前面没有连线可断", () => {
    const items = eventMenuItems(0, false, noopHandlers);
    expect(labels(items)).toEqual(["＋ 在此事件后新增", "✕ 删除此事件"]);
  });

  it("非首段按当前状态给出「断开」或「接回」文案", () => {
    const breakable = eventMenuItems(2, false, noopHandlers);
    expect(labels(breakable)).toContain("✂ 断开与上一段的连线");
    const rejoined = eventMenuItems(2, true, noopHandlers);
    expect(labels(rejoined)).toContain("＋ 接回与上一段的连线");
    expect(labels(rejoined)).not.toContain("✂ 断开与上一段的连线");
  });

  it("删除项是 danger，且回调真的被点掉的那一项触发", () => {
    let removed = "";
    const items = eventMenuItems(1, false, {
      ...noopHandlers,
      remove: () => {
        removed = "yes";
      },
    });
    const del = action(items, "del");
    expect(del.danger).toBe(true);
    del.run();
    expect(removed).toBe("yes");
  });
});

describe("eraMenuItems", () => {
  const handlers = {
    rename: () => undefined,
    editLength: () => undefined,
    addBefore: () => undefined,
    addAfter: () => undefined,
    remove: () => undefined,
  };

  it("占位段不可删（空画布的「第一段」改名即转正）", () => {
    const items = eraMenuItems(true, handlers);
    expect(items.some((item) => "key" in item && item.key === "del")).toBe(false);
    expect(labels(items)).toContain("⤢ 改长度…");
  });

  it("真实段有删除项", () => {
    const items = eraMenuItems(false, handlers);
    expect(items.some((item) => "key" in item && item.key === "del")).toBe(true);
  });
});

describe("laneMenuItems", () => {
  it("最后一条时间线的删除文案说明「至少保留一条」", () => {
    const items = laneMenuItems(1, {
      rename: () => undefined,
      remove: () => undefined,
    });
    expect(labels(items)).toContain("✕ 删除时间线（至少保留一条）");
  });

  it("多条时用普通文案", () => {
    const items = laneMenuItems(3, {
      rename: () => undefined,
      remove: () => undefined,
    });
    expect(labels(items)).toContain("✕ 删除时间线");
  });
});

describe("canvasMenuItems / stripMenuItems", () => {
  const handlers = {
    addTrayEvent: () => undefined,
    addLane: () => undefined,
    addEra: () => undefined,
    tidy: () => undefined,
  };

  it("横向空白菜单不含「新增时间段」（时间条空白才按列新增）", () => {
    const items = canvasMenuItems(false, handlers);
    expect(items.some((item) => "key" in item && item.key === "era")).toBe(false);
    expect(labels(items)).toContain("✳ 一键整理");
  });

  it("纵向空白菜单带「新增时间段」", () => {
    const items = canvasMenuItems(true, handlers);
    expect(items.some((item) => "key" in item && item.key === "era")).toBe(true);
  });

  it("时间条空白只给「新增时间段」，并按点击列回调", () => {
    let slot = -1;
    const items = stripMenuItems({
      addEra: () => {
        slot = 0;
      },
    });
    expect(items).toHaveLength(1);
    action(items, "era").run();
    expect(slot).toBe(0);
  });
});
