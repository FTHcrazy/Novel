/**
 * 主进程源文件体量守卫（P2-14，铁律 #17 的主进程侧落点）
 *
 * 渲染侧的天花板在 `novel-page-size-guard.test.ts`（按文件名单钉死）；
 * 主进程侧文件多、且按域持续拆分，这里改用**规则式**守卫自动发现：
 *
 * 1. `electron/handlers/` 与 `electron/` 根目录的所有非测试源文件 ≤1000 行
 *    —— 「顺手加个 handler」把文件堆回巨型文件时这里直接红；
 * 2. 按域拆出的领域文件（`*-handlers-*.ts` / `*-shared.ts`）≤600 行
 *    —— 不许拆分之后又长成第二个巨型文件。
 *
 * 下调方式：拆完一块就把对应文件改小 —— 但别为了让测试通过而放宽阈值，
 * 那样这个守卫就失去意义了。
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const FILE_LIMIT = 1000;
const DOMAIN_LIMIT = 600;

/**
 * 既有巨型文件的体量天花板（只降不升）：
 * - main.ts（1694）：窗口生命周期 / 托盘 / 协议 / 单实例锁的启动序列，
 *   拆分风险高，先钉住不让它继续涨，后续单独排期拆分。
 *
 * 最近一次下调：出队通道 `window-pending-drain` 拆进
 * `core/window/window-pending-drain.ts`（1722 → 1694）。
 */
const PINNED_CEILINGS: Record<string, number> = {
  // 统一使用正斜杠键（下方 allSources 会把路径分隔符归一成 /）；
  // 口径为 split("\n") 计数（= wc -l +1，与 novel-page-size-guard 同口径）
  "electron/main.ts": 1694,
  "electron/handlers/novel/novel-setting-handlers.ts": 895,
  "electron/handlers/novel/novel-global-setting-handlers.ts": 734,
  "electron/handlers/novel/novel-setting-shared.ts": 844,
};

/**
 * 文件数预算（碎片化上限，只降不升）。
 *
 * `FILE_LIMIT` / `DOMAIN_LIMIT` 只管「单个文件多大」，管不住「切成了多少个文件」：
 * 按行数机械切分能让所有行数断言全绿，而目录里堆满六十行的小文件。
 * 这里对拆分热点目录单独设预算，与渲染侧 `novel-page-size-guard` 同构。
 *
 * 预算 = 拆分完成时的实际数量 + 3。**余量用完靠合并解决，不许上调。**
 */
const FILE_BUDGETS: Record<string, number> = {
  // 31 个（novel 域按业务拆完后的实际数量），预算 34
  "electron/handlers/novel": 34,
};

const GUARD_DIRS = [
  "electron",
  "electron/core",
  "electron/core/window",
  "electron/handlers/novel",
  "electron/handlers/ai",
  "electron/handlers/map",
  "electron/handlers/system",
  "electron/novel",
  "electron/map",
  "electron/ai",
];

function listSources(dir: string): string[] {
  const abs = path.resolve(process.cwd(), dir);
  return readdirSync(abs)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => path.join(dir, name).replace(/\\/g, "/"));
}

function lineCount(relative: string): number {
  return readFileSync(path.resolve(process.cwd(), relative), "utf8").split("\n").length;
}

/** 是否为按域拆出的领域文件（P2-14 拆分产物及其后续） */
function isDomainFile(relative: string): boolean {
  return relative.includes("handlers/") && /-(handlers|shared)-[a-z-]*\.ts$/.test(relative);
}

const allSources = GUARD_DIRS.flatMap(listSources);

describe("主进程源文件体量守卫（P2-14）", () => {
  it("handlers 与 electron 根下的源文件各不超过 1000 行（铁律 #17）", () => {
    const offenders = allSources
      .filter((file) => lineCount(file) > (PINNED_CEILINGS[file] ?? FILE_LIMIT))
      .map((file) => `${file}: ${lineCount(file)} 行（天花板 ${PINNED_CEILINGS[file] ?? FILE_LIMIT}）`);
    expect(
      offenders,
      "超过行数上限的文件：请按业务域拆到同目录的领域文件里（main.ts 见 PINNED_CEILINGS 注释）",
    ).toEqual([]);
  });

  it("拆出来的领域文件各不超过 600 行", () => {
    const domainFiles = allSources.filter(isDomainFile);
    // 守卫自身要确认清单非空，防止目录调整后规则悄悄失效
    expect(domainFiles.length).toBeGreaterThan(15);
    const offenders = domainFiles.filter((file) => lineCount(file) > DOMAIN_LIMIT);
    expect(
      offenders.map((file) => `${file}: ${lineCount(file)} 行`),
      "超过 600 行的领域文件：继续按子域拆分",
    ).toEqual([]);
  });

  it("拆分热点目录的文件数不超过预算（防止碎成一堆小文件）", () => {
    for (const [dir, budget] of Object.entries(FILE_BUDGETS)) {
      const actual = listSources(dir).length;
      // 先自检：目录改名或过滤规则失效时会统计成 0，这条断言就形同虚设
      expect(actual, `${dir} 未统计到任何源文件：目录或过滤规则可能已失效`).toBeGreaterThan(
        0,
      );
      expect(
        actual,
        `${dir} 已有 ${actual} 个源文件（预算 ${budget}）：` +
          "优先合并回唯一的引用方，而不是继续新增文件。" +
          "确属新业务域时可以上调预算，但要在提交说明里写清理由",
      ).toBeLessThanOrEqual(budget);
    }
  });

  it("四个注册外壳仍然只做注册汇聚（不再堆 handler 实现）", () => {
    for (const shell of [
      "electron/handlers/novel/novel-handlers.ts",
      "electron/handlers/novel/novel-pack-handlers.ts",
      "electron/handlers/novel/outline-handlers.ts",
      "electron/handlers/ai/ai-handlers.ts",
    ]) {
      const source = readFileSync(path.resolve(process.cwd(), shell), "utf8");
      expect(
        (source.match(/ipcMain\.handle\(/g) ?? []).length,
        `${shell} 外壳里不允许再出现 ipcMain.handle —— 实现请放进对应领域文件`,
      ).toBe(0);
    }
  });
});
