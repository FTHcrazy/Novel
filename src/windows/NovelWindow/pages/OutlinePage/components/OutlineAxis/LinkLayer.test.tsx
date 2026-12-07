/**
 * 连线层：视口裁剪 + 障碍网格（评审 P2-11）
 *
 * 1. 两端都不在视口的连线不画（虚拟化收尾，省掉路径计算与 DOM）；
 * 2. 网格索引不能把「真挡路的卡」漏掉：渲染出的 d 必须与「显式把挡路卡
 *    当障碍」算出来的一致。
 */
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { boxFromRect, chainLinkPath, type ChainEvent } from "@/shared/novel/outline";
import LinkLayer from "./LinkLayer";

const lane = { id: "l1", name: "主线", note: "", sort: 0 };
const chainEvent = (id: string, slot: number): ChainEvent => ({
  id,
  laneId: "l1",
  slot,
  sort: slot,
  breakBefore: false,
});

const cardBox = (slot: number) =>
  boxFromRect({ x: 20 + slot * 252, y: 100, w: 168, h: 150 });

const props = (overrides: Partial<Parameters<typeof LinkLayer>[0]> = {}) => {
  const chain = [0, 1, 2, 3, 4].map((slot) => chainEvent(`e${slot}`, slot));
  return {
    dir: "h" as const,
    sortedLanes: [lane],
    chainMap: new Map([["l1", chain]]),
    cardBoxes: new Map(chain.map((event) => [event.id, cardBox(event.slot)])),
    onSelectEvent: () => undefined,
    onRejoin: () => undefined,
    ...overrides,
  };
};

describe("LinkLayer：视口裁剪", () => {
  it("只保留至少一端在视口内的连线", () => {
    const view = props({ visibleIds: new Set(["e2", "e3"]) });
    const { container } = render(<LinkLayer {...view} />);
    // 5 张卡共 4 段：只剩 e1-e2 / e2-e3 / e3-e4 三段
    expect(container.querySelectorAll(".ol-links__path")).toHaveLength(3);

    const all = render(<LinkLayer {...props()} />);
    expect(all.container.querySelectorAll(".ol-links__path")).toHaveLength(4);
  });
});

describe("LinkLayer：障碍网格", () => {
  it("两卡之间的挡路卡仍被算进去（网格不漏障碍）", () => {
    const base = props();
    // 在 e0 与 e1 之间塞一张卡（不在链上，只当障碍）
    const blocker = boxFromRect({ x: 150, y: 120, w: 168, h: 150 });
    const boxes = new Map(base.cardBoxes);
    boxes.set("block", blocker);

    const { container } = render(<LinkLayer {...base} cardBoxes={boxes} />);
    const rendered = container.querySelector(".ol-links__path")?.getAttribute("d");

    const expected = chainLinkPath(
      boxes.get("e0")!,
      boxes.get("e1")!,
      "h",
      [blocker],
      false,
    );
    expect(rendered).toBe(expected.d);
    // 挡路与否形态确实不同（防止测试自证：期望值本身也要能区分）
    const straight = chainLinkPath(boxes.get("e0")!, boxes.get("e1")!, "h", [], false);
    expect(expected.d).not.toBe(straight.d);
  });
});
