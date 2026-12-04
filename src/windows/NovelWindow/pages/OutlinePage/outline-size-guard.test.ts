/**
 * 大纲工作台体量守卫（AGENTS §6.2.2 单文件 ≤1000 行 / 领域文件 ≤600 行）
 *
 * 拆之前：画布 `OutlineAxis/index.tsx` 2014 行（一个组件里塞了测量、虚拟化、
 * 区域轮廓推演、时代带、连线、泳道标头、浮卡、五类右键菜单），store
 * `useOutlineStore.ts` 1549 行（六表 CRUD + 撤销栈 + 拖拽会话 + 项目生命周期）。
 * 两个文件都超过「一次改不动」的临界点：改一处要读完整份，评审只能看 diff。
 *
 * 拆分落点：
 * - 画布 → `use-axis-geometry`（数据 + 视口 → 坐标）/ `use-axis-gestures`
 *   （命令式手势）/ `ZoneLayer` / `EraLayer` / `LinkLayer` / `FloatLayer` /
 *   `LaneHead` / `DragHighlight` / `axis-parts` / `axis-menu-items` / `axis-geometry`
 * - store → `outline-types`（状态形状）/ `outline-support`（反馈桥 + 落库出口 +
 *   变换小工具）/ `slices/*` 六个域切片，组装文件只剩默认值与 spread
 *
 * 这里把**拆分后的实际体量钉成天花板**：只许往下调，不许涨回去。涨回来永远
 * 是「顺手在这里加个分支」造成的，没有报错也没人看文档——所以要守卫。
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const AXIS = "src/windows/NovelWindow/pages/OutlinePage/components/OutlineAxis";
const STORE = "src/windows/NovelWindow/pages/OutlinePage/store";

/** 按 `split("\n")` 计数（末行换行会多出 1，比 `wc -l` 大 1） */
function lineCount(relative: string): number {
  return readFileSync(path.resolve(process.cwd(), relative), "utf8").split("\n")
    .length;
}

function read(relative: string): string {
  return readFileSync(path.resolve(process.cwd(), relative), "utf8");
}

/** 组装文件的天花板（拆分后实测体量，只降不升） */
const CEILINGS: Record<string, number> = {
  // 2014 → 995：只留数据订阅 / 本地 UI 状态 / 卡片渲染 / 画布骨架
  [`${AXIS}/index.tsx`]: 1000,
  // 1549 → 126：只剩默认值、切片 spread、reset 与三个纯函数
  [`${STORE}/useOutlineStore.ts`]: 130,
};

/** 拆出来的领域文件不该长成第二个巨型文件 */
const DOMAIN_CEILING = 600;

const DOMAIN_FILES = [
  `${AXIS}/use-axis-geometry.ts`,
  `${AXIS}/use-axis-gestures.ts`,
  `${AXIS}/use-viewport.ts`,
  `${AXIS}/virtual-range.ts`,
  `${AXIS}/axis-geometry.ts`,
  `${AXIS}/axis-parts.tsx`,
  `${AXIS}/axis-menu-items.ts`,
  `${AXIS}/ZoneLayer.tsx`,
  `${AXIS}/EraLayer.tsx`,
  `${AXIS}/LinkLayer.tsx`,
  `${AXIS}/FloatLayer.tsx`,
  `${AXIS}/LaneHead.tsx`,
  `${AXIS}/DragHighlight.tsx`,
  `${STORE}/outline-types.ts`,
  `${STORE}/outline-support.ts`,
  `${STORE}/slices/view-slice.ts`,
  `${STORE}/slices/project-slice.ts`,
  `${STORE}/slices/event-slice.ts`,
  `${STORE}/slices/cast-slice.ts`,
  `${STORE}/slices/zone-era-slice.ts`,
  `${STORE}/slices/tidy-drag-slice.ts`,
];

describe("大纲工作台体量守卫（§6.2.2）", () => {
  for (const [file, ceiling] of Object.entries(CEILINGS)) {
    it(`${path.basename(file)} 不超过 ${ceiling} 行`, () => {
      expect(
        lineCount(file),
        `${file} 已经涨到 ${lineCount(file)} 行（天花板 ${ceiling}）：` +
          "新逻辑请放进对应领域文件（画布见 use-axis-* / *Layer，store 见 slices/*），" +
          "不要继续堆在组装文件里",
      ).toBeLessThanOrEqual(ceiling);
    });
  }

  it("拆出来的领域文件各自不超过 600 行", () => {
    for (const file of DOMAIN_FILES) {
      expect(
        lineCount(file),
        `${file} 已超出单文件 600 行的拆分阈值`,
      ).toBeLessThanOrEqual(DOMAIN_CEILING);
    }
  });

  it("画布组装件不再自带几何推演与子层渲染", () => {
    const page = read(`${AXIS}/index.tsx`);
    // 区域并集轮廓整个搬进 ZoneLayer（八边形推演 + 嵌套 lift）
    expect(page).not.toContain("zoneOutlinePath");
    expect(page).not.toContain("ZONE_NEST_STEP");
    // 行带 / 列带 / 卡矩形只在 use-axis-geometry 里算
    expect(page).not.toContain("laneRowHeight(");
    expect(page).not.toContain("buildColBands(");
    // 手势接线在 use-axis-gestures（window 监听 + 原生 wheel）
    expect(page).not.toContain("window.addEventListener(\"pointermove\"");
    expect(page).not.toContain("addEventListener(\"wheel\"");
  });

  it("store 组装件只做组装：动作实现留在域切片里", () => {
    const page = read(`${STORE}/useOutlineStore.ts`);
    // 落库调用与落格/撤销/拖拽实现都不该出现在组装文件
    expect(page).not.toContain("bulkSaveOutline");
    expect(page).not.toContain("saveOutlineEvent");
    expect(page).not.toContain("tidyTimeline");
    expect(page).not.toContain("hitHorizontal");
    // 切片必须全部 spread 进来（漏一个域 = 该域动作静默丢失）
    for (const slice of [
      "createViewSlice",
      "createProjectSlice",
      "createEventSlice",
      "createCastSlice",
      "createZoneEraSlice",
      "createTidyDragSlice",
    ]) {
      expect(page, `组装文件缺少 ${slice}`).toContain(`...${slice}(`);
    }
  });

  it("切片不反向 import store 实例（否则形成 store → 切片 → store 循环）", () => {
    for (const file of DOMAIN_FILES.filter((item) =>
      item.includes("/slices/"),
    )) {
      const text = read(file);
      expect(text, `${file} 不应 import store 实例`).not.toContain(
        'from "../useOutlineStore"',
      );
      expect(text, `${file} 不应读 store 单例`).not.toContain(
        "useOutlineStore.getState",
      );
    }
  });
});
