/**
 * 布局确定性单测（R27）
 *
 * 产品要求「打开就有一张稳定的图」：布局必须在首帧前算完，且同一输入每次
 * 得到同一张图（否则每次开窗位置都在变，用户会以为数据变了）。
 */
import { describe, expect, it } from "vitest";
import { layoutGraphNodes, suggestNodeSpot } from "./graph-layout";
import type { RelationGraphEdge, RelationGraphNode } from "@/shared/novel/relation-graph";

function node(id: string, name: string): RelationGraphNode {
  return {
    id,
    entityId: id,
    type: "character",
    name,
    aliases: [],
    summary: "",
    realm: "",
    relationCount: 1,
    linked: true,
  };
}

function edge(id: string, source: string, target: string): RelationGraphEdge {
  return {
    id,
    source,
    target,
    relation: "同门",
    relations: ["同门"],
    extraCount: 0,
    label: "同门",
    linkIds: [`${id}-row`],
    notes: [undefined],
  };
}

describe("layoutGraphNodes", () => {
  it("空图不产出坐标", () => {
    expect(layoutGraphNodes([], []).size).toBe(0);
  });

  it("同一输入两次布局完全一致（不是随机播种）", () => {
    const nodes = [node("a", "甲"), node("b", "乙"), node("c", "丙")];
    const edges = [edge("e1", "a", "b"), edge("e2", "b", "c")];
    const first = layoutGraphNodes(nodes, edges);
    const second = layoutGraphNodes(nodes, edges);
    expect([...first.entries()]).toEqual([...second.entries()]);
  });

  it("每个节点都有有限坐标，且不重叠在同一点", () => {
    const nodes = [node("a", "甲"), node("b", "乙"), node("c", "丙"), node("d", "丁")];
    const edges = [edge("e1", "a", "b"), edge("e2", "c", "d")];
    const points = layoutGraphNodes(nodes, edges);
    expect(points.size).toBe(4);
    for (const point of points.values()) {
      expect(Number.isFinite(point.x)).toBe(true);
      expect(Number.isFinite(point.y)).toBe(true);
    }
    const unique = new Set([...points.values()].map((point) => `${point.x},${point.y}`));
    expect(unique.size).toBe(4);
  });

  it("边指向不存在的节点时不抛错（脏数据已在派生层过滤，这里兜底）", () => {
    const nodes = [node("a", "甲"), node("b", "乙")];
    const edges = [edge("e1", "a", "ghost")];
    expect(() => layoutGraphNodes(nodes, edges)).not.toThrow();
  });

  it("200 节点 / 400 边的布局在预算内（S0 的性能下限，阈值给 CI 留足余量）", () => {
    const nodes = Array.from({ length: 200 }, (_, index) =>
      node(`n${index}`, `要素${index}`),
    );
    // 环形拓扑 + 少量跨环长边：比纯链更接近真实关系网
    const edges = nodes.flatMap((item, index) => [
      edge(`e${index}a`, item.id, nodes[(index + 1) % nodes.length].id),
      edge(`e${index}b`, item.id, nodes[(index * 7 + 13) % nodes.length].id),
    ]);

    const started = performance.now();
    const points = layoutGraphNodes(nodes, edges);
    const elapsed = performance.now() - started;

    expect(points.size).toBe(200);
    // 实测（vitest / Node 环境）：200 节点约 190~210ms（已用 alphaDecay=0.05
    // 把迭代从 ~260 降到 ~135）。阈值放到 800ms 是抗 CI 抖动，不是性能目标。
    expect(elapsed).toBeLessThan(800);
  });
});

describe("suggestNodeSpot：一键上图的落点", () => {
  it("确定性：同样的序号给同一个点", () => {
    expect(suggestNodeSpot(3)).toEqual(suggestNodeSpot(3));
  });

  it("连续点上图不会叠在同一个坐标上", () => {
    const points = [0, 1, 2, 3, 4, 5].map((index) => suggestNodeSpot(index));
    const unique = new Set(points.map((point) => `${point.x},${point.y}`));
    expect(unique.size).toBe(points.length);
    expect(points[0]).not.toEqual(points[1]);
  });

  it("围绕原点且随序号外扩（螺旋而不是一条线）", () => {
    const near = suggestNodeSpot(1);
    const far = suggestNodeSpot(20);
    const distance = (point: { x: number; y: number }) => Math.hypot(point.x, point.y);
    expect(distance(far)).toBeGreaterThan(distance(near));
  });
});

describe("连通分量：各自成簇，拼版不重叠（实机反馈「两簇互相穿插」）", () => {
  /** 卡片包围盒（与 EntityNode 的 190×40 对齐） */
  const BOX = { width: 190, height: 40 };

  function boxesOverlap(
    a: { x: number; y: number },
    b: { x: number; y: number },
  ): boolean {
    return (
      Math.abs(a.x - b.x) < BOX.width - 4 && Math.abs(a.y - b.y) < BOX.height - 4
    );
  }

  it("两个互不相连的三角簇各自成形，簇间一条边都没有", () => {
    const nodes = [
      node("a1", "甲一"),
      node("a2", "甲二"),
      node("a3", "甲三"),
      node("b1", "乙一"),
      node("b2", "乙二"),
      node("b3", "乙三"),
    ];
    const edges = [
      edge("e1", "a1", "a2"),
      edge("e2", "a2", "a3"),
      edge("e3", "a3", "a1"),
      edge("e4", "b1", "b2"),
      edge("e5", "b2", "b3"),
      edge("e6", "b3", "b1"),
    ];
    const points = layoutGraphNodes(nodes, edges);

    // 两个簇的包围盒必须沿某一轴完全分开（挤在一起就是分量没拆）
    const bbox = (ids: string[]) => {
      const list = ids.map((id) => points.get(id)!);
      return {
        minX: Math.min(...list.map((p) => p.x)) - BOX.width / 2,
        maxX: Math.max(...list.map((p) => p.x)) + BOX.width / 2,
        minY: Math.min(...list.map((p) => p.y)) - BOX.height / 2,
        maxY: Math.max(...list.map((p) => p.y)) + BOX.height / 2,
      };
    };
    const a = bbox(["a1", "a2", "a3"]);
    const b = bbox(["b1", "b2", "b3"]);
    const separated =
      a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY;
    expect(separated).toBe(true);
  });

  it("枢纽带 12 个叶子：任意两张卡不叠在一起（密集枢纽也不能压卡）", () => {
    const nodes = [node("hub", "陈歌"), ...Array.from({ length: 12 }, (_, i) => node(`l${i}`, `叶${i}`))];
    const edges = nodes.slice(1).map((item, index) => edge(`e${index}`, "hub", item.id));
    const points = layoutGraphNodes(nodes, edges);

    const ids = nodes.map((item) => item.id);
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        expect(
          boxesOverlap(points.get(ids[i])!, points.get(ids[j])!),
          `${ids[i]} 与 ${ids[j]} 的卡片叠在一起`,
        ).toBe(false);
      }
    }
  });
});

/**
 * 实机反馈「整理后不重叠了，但一屏信息量不够」：旧的同心圆播种 + 大杆长把
 * 链状图拉成竖到底的长条，右边整片空着。紧凑度必须钉死——否则调参时很容易
 * 在「不重叠」达标后把布局重新撑散，而没有任何测试会红。
 */
describe("紧凑度：不重叠的同时一屏要装得下", () => {
  const BOX = { width: 190, height: 40 };

  function extent(points: Map<string, { x: number; y: number }>) {
    const xs = [...points.values()].map((p) => p.x);
    const ys = [...points.values()].map((p) => p.y);
    return {
      width: Math.max(...xs) - Math.min(...xs) + BOX.width,
      height: Math.max(...ys) - Math.min(...ys) + BOX.height,
    };
  }

  it("8 节点链压成扁块，不再是竖到底的长线", () => {
    const nodes = Array.from({ length: 8 }, (_, i) => node(`n${i}`, `节点${i}`));
    const edges = nodes.slice(1).map((item, index) => edge(`e${index}`, nodes[index].id, item.id));
    const { width, height } = extent(layoutGraphNodes(nodes, edges));
    // 链以前高 170×7≈1190；蛇形 3 列后应压到 ~800 宽 / ~400 高以内
    expect(width).toBeLessThan(900);
    expect(height).toBeLessThan(420);
    expect(width).toBeGreaterThan(height);
  });

  it("主链 + 两个独立小簇：整体宽高比接近画布（不浪费半屏空白）", () => {
    const ids = ["张衍", "残玉", "溥沧派", "善渊观", "德修观", "阅楼", "蚀文", "竹筹", "悦幸峰", "千人岩"];
    const pairs = [
      ["张衍", "残玉"], ["张衍", "溥沧派"], ["张衍", "善渊观"], ["善渊观", "溥沧派"],
      ["善渊观", "德修观"], ["德修观", "阅楼"], ["阅楼", "蚀文"], ["蚀文", "竹筹"],
      ["悦幸峰", "千人岩"],
    ];
    const points = layoutGraphNodes(
      ids.map((id) => node(id, id)),
      pairs.map((pair, index) => edge(`e${index}`, pair[0], pair[1])),
    );
    const { width, height } = extent(points);
    const ratio = width / height;
    // 画布 900×680 ≈ 1.32；旧竖链 ratio < 0.5。把区间卡在 [0.9, 2.2]
    expect(ratio).toBeGreaterThan(0.9);
    expect(ratio).toBeLessThan(2.2);
    expect(width).toBeLessThan(900);
    expect(height).toBeLessThan(600);
  });

  it("枢纽带 8 个叶子：整体仍在画布尺度内", () => {
    const nodes = [node("hub", "枢纽"), ...Array.from({ length: 8 }, (_, i) => node(`l${i}`, `叶${i}`))];
    const edges = nodes.slice(1).map((item, index) => edge(`e${index}`, "hub", item.id));
    const { width, height } = extent(layoutGraphNodes(nodes, edges));
    expect(width).toBeLessThan(900);
    expect(height).toBeLessThan(600);
  });
});
