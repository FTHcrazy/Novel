import { defineConfig } from "@playwright/test";

/**
 * E2E（真实进程）配置。
 *
 * 与 vitest.config.ts 的分工：vitest 跑 jsdom 单测与源码守卫，本配置跑**真实
 * Electron**（真主进程 / 真 preload / 真 sqlite / 真多窗口）。两者互不重叠：
 * vitest 的 include 只收 `src/**` 与 `electron/**`，不会误收 e2e/。
 *
 * 运行前提：必须先有构建产物（`pnpm build`），因为被测对象是 dist-electron
 * 与 dist —— 跑 dev server 会让 HMR 抖动把用例变成 flaky。
 */
export default defineConfig({
  testDir: "./e2e/specs",

  /**
   * 串行起步，不并行。
   *
   * 主进程有 `app.requestSingleInstanceLock()`（main.ts），锁文件按 user-data
   * 目录建立 —— 每个 spec 用独立临时目录理论上可并行。但真窗口装载、GPU 初始化、
   * sqlite 冷启动在并发下互相拖慢，且失败现场更难判读。先用串行拿到可信信号，
   * 需要提速时再按域拆 shard（配合独立 user-data 目录）。
   */
  workers: 1,
  fullyParallel: false,

  /** 真进程冷启动 + antd 首屏 + 建库迁移，60s 是宽松上限（不是常态耗时） */
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,

  reporter: [
    ["list"],
    // JSON 报告给 AI 直接读：失败用例 + 错误栈 + 附件路径，不需要人去翻 HTML
    ["json", { outputFile: "e2e/.artifacts/last-run.json" }],
    ["html", { outputFolder: "e2e/.artifacts/html", open: "never" }],
  ],

  outputDir: "e2e/.artifacts/traces",

  use: {
    // 不留 video：Playwright 的 video 选项不支持 Electron（上下文由应用持有），
    // 写了也不会产出文件。trace + 失败截图 + 保留的 user-data 目录足够复原现场。
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
});
