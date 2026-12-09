/**
 * NovelPage 三层文件体量守卫（P2-11）
 *
 * 三个巨型文件（组合层 / 数据层 / 页面）此前分别长到 3938 / 2883 / 1350 行，
 * 一次改不动、也没人敢拆。P2-11 拆了两刀：
 *
 * - 第一刀：「设定域」「导出域」「设定中心联动」三块拆成独立 hook；
 * - 第二刀：AI 五域（润色 / 续写 / 摘要 / 抽取 / 救援）连同共用底座
 *   （门控 + 上下文 + 按范围取正文）拆成 7 个 hook，组合层 3652 → 2154 行。
 * - 第四刀：数据层里那七条跨窗口订阅通道（只打 bundle 行级补丁、不重载）
 *   整块搬进 `useNovelBundleSync`，数据层 970 → 526 行。
 *
 * 这里把**当前体量钉成天花板**：只许往下调，不许再涨回去。
 *
 * 为什么要守卫而不是写进文档：涨回来永远是「顺手加个 handler」造成的，
 * 没有任何报错，也没有人会去看文档。超限时这里会直接红，逼着把新逻辑放到
 * 对应的领域文件里（设定 → `useNovelSettingActions`、导出 → `useNovelExport`、
 * 设定中心 → `useNovelSettingCenter`、AI → `useNovelAi*`）。
 *
 * 下调方式：拆完一块就把对应数字改成新行数 —— 但别为了让测试通过而调高，
 * 那样这个守卫就失去意义了。
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = "src/windows/NovelWindow/pages/NovelPage";

function lineCount(relative: string): number {
  return readFileSync(path.resolve(process.cwd(), relative), "utf8").split("\n").length;
}

/** 文件 → 行数天花板（P2-11 拆分后的实际体量，只降不升） */
const CEILINGS: Record<string, number> = {
  // 这里按 `split("\n")` 计数，末行换行会多出 1（`wc -l` 口径 +1）
  // 2154 → 924 行（第三刀）：位置记忆 / 速记大纲 / 重排确认 / 作品 / 卷章批量
  // / 资料卡 / 行囊桥 / 自建类型八个域整块搬走，组合层只剩装配与 return
  [`${ROOT}/hooks/useNovelPage.ts`]: 925,
  // 2414 → 945 → 526 行（第四刀）：七条跨窗口订阅通道（行囊境界 / 主角名、
  // 书架灵感 / 作品元数据、关系图 links、要素 entities、全局设定镜像）连同
  // 「只打行级补丁不重载」的统一口径整块搬进 `useNovelBundleSync`，
  // 本文件只剩装载、派生与接线
  [`${ROOT}/hooks/useNovelData.ts`]: 526,
  // 1183 → 926 行（第三刀）：页面壳逻辑（跨窗口导航 / 阅读加载 / 出场索引 /
  // 能力桥）搬进 useNovelPageShell，页面根只剩「取值 → 渲染」
  [`${ROOT}/NovelPage.tsx`]: 927,
};

/** 拆分出来的领域文件还可以继续长，但不该长成第二个巨型文件 */
const DOMAIN_CEILING = 600;

/**
 * 文件数预算（碎片化上限，只降不升）。
 *
 * 行数天花板只约束「单个文件多大」，约束不了「一共有多少个文件」——
 * 一个 900 行的文件按行数机械切成 15 个 60 行的小文件，上面两条断言全绿，
 * 可读性反而更差。碎片化不是行数问题，是文件数问题，所以要单独钉。
 *
 * 预算 = 拆分完成时的实际数量 + 3：留一点余量给真正的新业务域，
 * 又不至于涨到没人管。**余量用完之后应该合并，而不是再上调这个数字。**
 */
const FILE_BUDGETS: Record<string, number> = {
  // 43 个（P2-11 四刀拆分后的实际数量），预算 46
  [`${ROOT}/hooks`]: 46,
};

function countSources(dir: string): number {
  return readdirSync(path.resolve(process.cwd(), dir)).filter(
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts"),
  ).length;
}

describe("NovelPage 体量守卫（P2-11）", () => {
  for (const [file, ceiling] of Object.entries(CEILINGS)) {
    it(`${path.basename(file)} 不超过 ${ceiling} 行`, () => {
      expect(
        lineCount(file),
        `${file} 已经涨到 ${lineCount(file)} 行（天花板 ${ceiling}）：` +
          "新逻辑请放进对应领域 hook，不要继续堆在这个文件里",
      ).toBeLessThanOrEqual(ceiling);
    });
  }

  it("拆出来的领域 hook 各自不超过 600 行", () => {
    for (const file of [
      `${ROOT}/hooks/useNovelSettingActions.ts`,
      `${ROOT}/hooks/useNovelExport.ts`,
      `${ROOT}/hooks/useNovelSettingCenter.ts`,
      // AI 五域（P2-11 第二刀）
      `${ROOT}/hooks/useNovelAiGate.ts`,
      `${ROOT}/hooks/useNovelAiPayload.ts`,
      `${ROOT}/hooks/useNovelAiPolish.ts`,
      `${ROOT}/hooks/useNovelAiContinuation.ts`,
      `${ROOT}/hooks/useNovelAiSummary.ts`,
      `${ROOT}/hooks/useNovelAiExtract.ts`,
      `${ROOT}/hooks/useNovelAiRescue.ts`,
      // 数据域七件套 + 卷域（P2-11 第三刀）
      `${ROOT}/hooks/useNovelWorkActions.ts`,
      `${ROOT}/hooks/useNovelChapterActions.ts`,
      `${ROOT}/hooks/useNovelVolumeActions.ts`,
      `${ROOT}/hooks/useNovelEntityActions.ts`,
      `${ROOT}/hooks/useNovelOutlineActions.ts`,
      `${ROOT}/hooks/useNovelSnapshotActions.ts`,
      `${ROOT}/hooks/useNovelSearchActions.ts`,
      // 组合层拆分（P2-11 第三刀）
      `${ROOT}/hooks/useNovelChapterPositions.ts`,
      `${ROOT}/hooks/useNovelNoteActions.ts`,
      `${ROOT}/hooks/useNovelReorderConfirm.ts`,
      `${ROOT}/hooks/useNovelEntityPageActions.ts`,
      `${ROOT}/hooks/useNovelPackBridge.ts`,
      `${ROOT}/hooks/useNovelCustomTypes.ts`,
      `${ROOT}/hooks/useNovelWorkHandlers.ts`,
      `${ROOT}/hooks/useNovelChapterHandlers.ts`,
      `${ROOT}/hooks/useNovelPageShell.ts`,
      // 跨窗口增量同步（P2-11 第四刀）
      `${ROOT}/hooks/useNovelBundleSync.ts`,
    ]) {
      expect(lineCount(file), `${file} 已超出单文件 600 行的拆分阈值`).toBeLessThanOrEqual(
        DOMAIN_CEILING,
      );
    }
  });

  it("拆分目录的文件数不超过预算（防止碎成一堆小文件）", () => {
    for (const [dir, budget] of Object.entries(FILE_BUDGETS)) {
      const actual = countSources(dir);
      // 先自检：路径或过滤规则失效时会统计成 0，那样这条断言就永远绿了
      expect(actual, `${dir} 未统计到任何源文件：路径或过滤规则可能已失效`).toBeGreaterThan(
        0,
      );
      expect(
        actual,
        `${dir} 已有 ${actual} 个源文件（预算 ${budget}）：` +
          "先看能不能合并回唯一的引用方，而不是继续新增文件。" +
          "确属新业务域时可以上调预算，但要在提交说明里写清理由——" +
          "别只是为了让它变绿",
      ).toBeLessThanOrEqual(budget);
    }
  });

  it("组合层仍然只做组合：领域实现留在拆分出去的 hook 里", () => {
    const page = readFileSync(
      path.resolve(process.cwd(), `${ROOT}/hooks/useNovelPage.ts`),
      "utf8",
    );
    // 导出编排整个搬走了：页面里不该再出现落盘调用
    expect(page).not.toContain("exportTxtFile(");
    expect(page).not.toContain("exportDocxFile(");
    // 设定 CRUD 的实现留在 useNovelSettingActions
    expect(page).not.toContain("INSERT INTO novel_setting");
    // AI 请求与「按范围取正文」也整个搬走了：页面只拿到已编排好的回调，
    // 谁要是又在页面里直接发起模型调用，这条会立刻红（那是 P2-11 第二刀的底线）
    expect(page).not.toContain("aiGenerate");
    expect(page).not.toContain("buildL3Payload(");
  });
});
