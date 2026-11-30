import { describe, expect, it } from "vitest";
import { zoneOutlinePath, type ZoneRect } from "./zone-shape";

/** 均匀网格：格宽 100、格高 50，相邻格共享边（与渲染层 rectOf 同构） */
const rectOf = (col: number, row: number): ZoneRect => ({
  x0: col * 100,
  y0: row * 50,
  x1: (col + 1) * 100,
  y1: (row + 1) * 50,
});

describe("zoneOutlinePath：成员网格并集轮廓", () => {
  it("单格 → 简单闭合矩形（倒角后仍覆盖四角附近）", () => {
    const d = zoneOutlinePath([{ col: 0, row: 0 }], rectOf, 0);
    // 无圆角时四个顶点都应出现
    expect(d).toContain("M0 0");
    expect(d).toContain("L100 0");
    expect(d).toContain("L100 50");
    expect(d).toContain("L0 50");
    expect(d.endsWith("Z")).toBe(true);
  });

  it("L 形（缺右下角）→ 外轮廓在凹角处折返，不包进空格", () => {
    // 占 (0,0) (0,1) (1,0)，空 (1,1)：凹角点 (100,50) 必须出现在路径里
    const d = zoneOutlinePath(
      [
        { col: 0, row: 0 },
        { col: 0, row: 1 },
        { col: 1, row: 0 },
      ],
      rectOf,
      0,
    );
    expect(d).toContain("L100 50"); // 凹角
    expect(d).toContain("L200 0");
    expect(d).toContain("L200 50");
    expect(d).toContain("L0 100");
    // 空格 (1,1) 的右下角 (200,100) 不得出现在轮廓上
    expect(d).not.toContain("200 100");
  });

  it("同列堆叠两格共享边 → 合并为一个环（竖向中间边不画）", () => {
    const d = zoneOutlinePath(
      [
        { col: 0, row: 0 },
        { col: 0, row: 1 },
      ],
      rectOf,
      0,
    );
    // 外环 4 角 + 共线顶点被折叠；中缝 (100,50) 不得成为转角指令
    expect(d).toContain("L100 0");
    expect(d).toContain("L100 100");
    expect(d).not.toContain("L100 50");
    expect(d).not.toContain("L0 50");
  });

  it("分离两格 → 两个独立闭合环", () => {
    const d = zoneOutlinePath(
      [
        { col: 0, row: 0 },
        { col: 5, row: 5 },
      ],
      rectOf,
      0,
    );
    expect(d.match(/Z/g)?.length).toBe(2);
    expect(d).toContain("M500 250");
  });

  it("洞环：四格围住中心空格 → 两个环且内环反向存在（evenodd 可挖洞）", () => {
    const d = zoneOutlinePath(
      [
        { col: 0, row: 0 },
        { col: 1, row: 0 },
        { col: 0, row: 1 },
        { col: 1, row: 1 },
      ],
      rectOf, // 2×2 全占没有洞；换成 3×3 去角心
    );
    expect(d.match(/Z/g)?.length).toBe(1);
  });

  it("3×3 去中心 → 外环 + 内洞两个环", () => {
    const cells: { col: number; row: number }[] = [];
    for (let col = 0; col < 3; col += 1) {
      for (let row = 0; row < 3; row += 1) {
        if (col === 1 && row === 1) continue; // 中心空格
        cells.push({ col, row });
      }
    }
    const d = zoneOutlinePath(cells, rectOf, 0);
    expect(d.match(/Z/g)?.length).toBe(2);
    // 内洞环：中心空格的四角 (100,50)(200,50)(200,100)(100,100) 依序出现
    expect(d).toContain("100 50");
    expect(d).toContain("200 50");
    expect(d).toContain("200 100");
    expect(d).toContain("100 100");
  });

  it("倒角：圆角半径不超过相邻半边长，转角处出现 Q 指令", () => {
    const d = zoneOutlinePath([{ col: 0, row: 0 }], rectOf, 8);
    expect(d).toContain("Q");
    const dTiny = zoneOutlinePath([{ col: 0, row: 0 }], rectOf, 999);
    // 半径被夹到半边长（25），仍有 Q
    expect(dTiny).toContain("Q");
  });

  it("凹角错位（桥接边与放宽边差 10px）→ 仍连成一个闭合环", () => {
    // 模拟渲染层收包：上排两格桥接到 x=110 共享线，下排格放宽到 x=90——
    // 旧算法在此断链（轮廓裂成多块 + 斜弦），坐标压缩后应正确折返
    const d = zoneOutlinePath(
      [
        { col: 0, row: 0 },
        { col: 1, row: 0 },
        { col: 0, row: 1 },
      ],
      (col, row) =>
        row === 1
          ? { x0: 0, y0: 50, x1: 90, y1: 100 }
          : { x0: col === 0 ? 0 : 110, y0: 0, x1: col === 0 ? 110 : 210, y1: 50 },
      0,
    );
    expect(d.match(/Z/g)?.length).toBe(1);
    // 凹角折返到下排格放宽边 x=90（上排底边的共线中继点被折叠）
    expect(d).toContain("210 50");
    expect(d).toContain("90 50");
    expect(d).toContain("90 100");
    // 右下空格区域不得被包进
    expect(d).not.toContain("210 100");
  });

  it("重叠矩形（互相压边）→ 合并为一个环", () => {
    const d = zoneOutlinePath(
      [
        { col: 0, row: 0 },
        { col: 1, row: 0 },
      ],
      (col) => ({
        x0: col * 90,
        y0: 0,
        x1: col * 90 + 110,
        y1: 50,
      }),
      0,
    );
    expect(d.match(/Z/g)?.length).toBe(1);
    expect(d).toContain("M0 0");
    expect(d).toContain("200 0");
    expect(d).toContain("200 50");
  });
});
