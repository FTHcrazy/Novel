/**
 * Electron 真实进程启动夹具（E2E 基座）。
 *
 * 为什么需要这一层：`vitest` 全线跑在 jsdom 里，从不启动 Electron 运行时
 *（见 vitest.config.ts：只收「不 import electron 的测试」），所以真实
 * preload / IPC / better-sqlite3 / 多窗口联动 一律测不到。这里用 Playwright 的
 * `_electron` 拉起**真主进程**，让回归落在真实进程边界上。
 *
 * 本文件负责四件事（每条都有对应实现与理由）：
 * 1. **用户数据强隔离**：每个 spec 一套临时 `user-data-dir`，绝不碰真实账号库；
 * 2. **免登录直达主窗口**：预置 `auth.db` 的单行用户，不引入任何测试后门；
 * 3. **环境消毒**：剔除会让 Electron 退化成纯 Node 的注入变量；
 * 4. **证据收集**：未捕获异常 / console.error / 失败时保留 user-data 目录。
 */
import nodeCrypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import {
  _electron as electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
} from "@playwright/test";

/** E2E 专用账号：只写进临时 user-data 目录，与真实用户无关 */
export const E2E_EMAIL = "e2e@novel.local";

/**
 * 引导状态的 config 键。
 *
 * 唯一事实源是 `src/shared/novel/constants.ts` 的 `STORAGE_KEYS.guideState`；
 * 这里写字面量是因为 Playwright 的编译器不保证解析 tsconfig 的 `@/` 别名。
 * 两者一旦漂移，夹具会写进一个没人读的键、引导重新弹出来挡住点击 —— 症状很明显。
 */
const GUIDE_STORAGE_KEY = "novel_guide_state_v1";

/**
 * 「引导已看完」的持久化记录（形状对齐 `shared/novel/guide-state.ts` 的 GuideRecord）。
 *
 * `tooltipSeen` 预置已知弱提示 id（目前只有选区建卡提示 T-03），
 * 免得它在「选中文字」类旅程里突然冒出来。
 */
const GUIDE_DONE_RECORD = JSON.stringify({
  version: 1,
  state: "done",
  currentStep: 1,
  stepsViewed: [1, 2, 3, 4, 5, 6],
  tooltipSeen: ["T-03"],
  helpOpened: false,
  updatedAt: 0,
});

/** 仓库根（e2e/fixtures → 上两层）：Electron 的 `.` 入口按此解析 */
const REPO_ROOT = path.resolve(__dirname, "..", "..");

/**
 * 窗口身份判据：渲染层入口路径（与 electron/window-entries.ts 的
 * RENDERER_ENTRY_PATHS 一一对应）。
 *
 * 用 URL 片段而不是窗口标题判断：标题取自 HTML `<title>`，多个窗口可能重复，
 * 且装载完成前是空串；URL 里的入口路径唯一且稳定。
 */
export const RENDERER_PATH = {
  login: "src/windows/LoginWindow/index.html",
  novel: "src/windows/NovelWindow/index.html",
  relation: "src/windows/RelationWindow/index.html",
  settings: "src/windows/SettingsWindow/index.html",
  pack: "src/windows/PackWindow/index.html",
  globalSetting: "src/windows/GlobalSettingWindow/index.html",
  map: "src/windows/MapWindow/index.html",
} as const;

export type WindowEntry = keyof typeof RENDERER_PATH;

/** 渲染层信号：页面未捕获异常 / console.error */
export interface RendererSignals {
  uncaught: string[];
  consoleErrors: string[];
}

export interface LaunchOptions {
  /**
   * 是否预置 auth.db 里的用户记录。
   * true（默认）= 跳过登录表单，启动即进主窗口；
   * false = 走「首次登录」路径，供登录旅程使用。
   */
  seedUser?: boolean;
  email?: string;
  /**
   * 是否强制软件渲染（`--disable-gpu`），默认 true。
   *
   * 【实测】无人值守会话里 GPU 合成路径产不出帧：`requestAnimationFrame`
   * 约 0.1–0.3 fps，Playwright 的「连续两帧稳定」判定于是每次动作多等 7–14s
   *（一条 5 步旅程 40s，且与业务代码无关）。加 `--disable-gpu` 后回到 60fps。
   *
   * 需要真实 GPU 行为的地图（pixi.js）或视觉基线用例可置 false，
   * 但要接受该环境下会重新变慢 —— 先确认这类用例在本机跑得动。
   */
  software?: boolean;
}

/** 启动上下文：一次应用启动的全部句柄，fixture 与用例都从它派生 */
export interface LaunchContext {
  app: ElectronApplication;
  userDataDir: string;
  signals: RendererSignals;
}

const AUTH_DB_DDL = `
  CREATE TABLE IF NOT EXISTS user (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    email TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now', 'localtime')),
    updated_at TEXT DEFAULT (datetime('now', 'localtime'))
  )
`;

/**
 * 预置 auth.db。
 *
 * 依据 `handlers/system/user-handlers.ts` 的 `getCachedUser()`：它只读
 * `auth.db` 的 `user` 表 id=1 一行；有 email 就 `switchUserDb()` 并预创建主窗口。
 * 所以**不需要**为测试加任何「跳过登录」开关 —— 库里有用户就等于已登录。
 *
 * DDL 必须与 `core/db.ts` 的 `initDb()` 逐字一致（应用侧是 IF NOT EXISTS，
 * 形状不同会让后续写入走偏）。
 */
function seedAuthDb(userDataDir: string, email: string): void {
  const db = new Database(path.join(userDataDir, "auth.db"));
  try {
    db.exec(AUTH_DB_DDL);
    db.prepare(
      `INSERT INTO user (id, email) VALUES (1, ?)
       ON CONFLICT(id) DO UPDATE SET email = excluded.email`,
    ).run(email);
  } finally {
    db.close();
  }
}

/**
 * 动效降温样式。
 *
 * 为什么需要：Playwright 的可点击性判定要求元素「连续两帧包围盒不变」。
 * 本仓的书架卡片 / 弹框有入场动画，实测首次点击要等 **10–14s** 才「stable」，
 * 而这不是产品缺陷 —— 是自动化在等动画结束。
 *
 * 为什么用 `0.01ms` 而不是 `transition: none`：antd 的 CSSMotion 靠 `transitionend`
 * 收尾卸载（Modal 关不掉就一直在遮罩上拦点击）。本仓 `motion.scss` 的
 * `reduced-motion` mixin 也是这个写法，这里与之对齐并补到全局（mixin 只覆盖挂了它的组件）。
 */
const FREEZE_MOTION_CSS = `
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-delay: 0s !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    transition-delay: 0s !important;
    scroll-behavior: auto !important;
  }
`;

/**
 * 页面预处理：挂异常监听 + 动效降温 + 减少动效媒体查询。
 *
 * 现存窗口与后续创建的窗口都要处理（主窗口是启动后才创建的）。
 * 样式注入必须等 `domcontentloaded`：窗口刚创建时文档还是 about:blank，
 * 此时 addStyleTag 会挂在空文档上，导航后即失效。
 */
function preparePage(page: Page, signals?: RendererSignals): void {
  void page.emulateMedia({ reducedMotion: "reduce" }).catch(() => undefined);

  const injectFreeze = (): void => {
    void page.addStyleTag({ content: FREEZE_MOTION_CSS }).catch(() => undefined);
  };
  page.on("domcontentloaded", injectFreeze);
  void page
    .waitForLoadState("domcontentloaded")
    .then(injectFreeze)
    .catch(() => undefined);

  if (!signals) return;
  page.on("pageerror", (error) => {
    signals.uncaught.push(error.message);
  });
  page.on("console", (message) => {
    if (message.type() === "error") signals.consoleErrors.push(message.text());
  });
}

/** 把预处理挂到所有现存与未来的窗口上（窗口创建即挂，尽量早于首屏） */
function attachSignals(app: ElectronApplication): RendererSignals {
  const signals: RendererSignals = { uncaught: [], consoleErrors: [] };
  const prepare = (page: Page): void => preparePage(page, signals);

  for (const page of app.windows()) prepare(page);
  app.on("window", prepare);
  return signals;
}

/**
 * 启动应用。返回启动上下文。
 *
 * ⚠️ 隔离断言是**安全阀**不是形式主义：`--user-data-dir` 若因任何原因未生效，
 * 应用会直接读写真实用户的 `auth.db` / `novel.db`（退出时还会写自动备份）。
 * 所以启动后立刻回读 `app.getPath('userData')`，不一致就中止。
 */
export async function launchApp(
  options: LaunchOptions = {},
): Promise<LaunchContext> {
  const { seedUser = true, email = E2E_EMAIL, software = true } = options;

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "novel-e2e-"));
  if (seedUser) seedAuthDb(userDataDir, email);
  // 引导状态必须在启动前落库（详见 markGuideDone 的注释：与主窗口抢时序必输）
  markGuideDone(userDataDir, email);

  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value;
  }
  // 本机 shell 注入了 ELECTRON_RUN_AS_NODE=1：留着它 Electron 会退化成纯 Node，
  // 主进程里 `require('electron')` 拿到 undefined（表现为 `app.whenReady` 不是函数）。
  delete env.ELECTRON_RUN_AS_NODE;
  // 沙箱注入的 --require shim 与真实应用无关，别带进被测进程
  delete env.NODE_OPTIONS;
  // 有它主进程会去连 dev server 而不是读 dist 产物；E2E 必须跑构建产物
  delete env.VITE_DEV_SERVER_URL;
  delete env.VITE_OPEN_DEVTOOLS;

  const app = await electron.launch({
    args: [
      ".",
      `--user-data-dir=${userDataDir}`,
      // 反节流三件套：E2E 跑在无人值守的桌面会话里，窗口常被判为「遮挡/后台」。
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
      // 关键的一条：本环境下 GPU 合成路径不出帧（rAF ≈ 0.3fps），
      // 每个动作因此多等 7–14s。软件渲染恢复 60fps。详见 LaunchOptions.software。
      ...(software ? ["--disable-gpu"] : []),
    ],
    cwd: REPO_ROOT,
    env,
  });

  const resolved = await app.evaluate(({ app: electronApp }) =>
    electronApp.getPath("userData"),
  );
  if (path.resolve(resolved) !== path.resolve(userDataDir)) {
    await app.close().catch(() => undefined);
    fs.rmSync(userDataDir, { recursive: true, force: true });
    throw new Error(
      `user-data 隔离失败：期望 ${userDataDir}，实际 ${resolved}。已中止，避免写入真实用户数据。`,
    );
  }

  return { app, userDataDir, signals: attachSignals(app) };
}

/**
 * 等到某个入口的窗口装载完成。
 *
 * 不能用 `firstWindow()`：主进程启动时**先**建登录窗、再预创建主窗
 *（main.ts 的 `createLoginWindow(cachedUser)` + `ensurePrimaryWindow()`），
 * 谁先返回取决于装载耗时，按 URL 判身份才确定。
 *
 * 也不能只监听 `window` 事件：事件触发时 URL 往往仍是 about:blank，
 * 等 URL 到位必须轮询 `app.windows()`。
 */
export async function waitForWindow(
  app: ElectronApplication,
  entry: WindowEntry,
  timeout = 25_000,
): Promise<Page> {
  const marker = RENDERER_PATH[entry];
  const find = (): Page | undefined =>
    app.windows().find((page) => page.url().includes(marker));

  await expect
    .poll(() => find() !== undefined, {
      timeout,
      message: `等待 ${entry} 窗口装载（URL 含 ${marker}）`,
    })
    .toBe(true);

  const page = find();
  if (!page) throw new Error(`${entry} 窗口在轮询通过后消失`);
  await page.waitForLoadState("domcontentloaded");
  return page;
}

/**
 * 免等待确认已登录。
 *
 * 登录窗在「欢迎回来」模式下有个 5s 定时器才自动确认
 *（LoginWindow/App.tsx 的 setTimeout(..., 5000)），再叠加主进程
 * LOGIN_WINDOW_MIN_DISPLAY_MS=2000 —— 每条用例白等 5s 不可接受。
 * 这里走渲染层同一个出口 `login-confirm`（与用户点「确认」同一条通道），
 * 只跳过定时器，没有跳过任何被测逻辑。
 */
export async function confirmCachedUserLogin(
  loginPage: Page,
  email: string,
): Promise<void> {
  await loginPage.waitForLoadState("domcontentloaded");
  await loginPage.evaluate((value) => {
    const scope = window as unknown as {
      electronAPI?: { send?: (channel: string, payload: unknown) => void };
    };
    const send = scope.electronAPI?.send;
    if (typeof send !== "function") {
      throw new Error("preload 未暴露 electronAPI.send，无法确认登录");
    }
    send("login-confirm", { type: "user-login-confirmed", email: value });
  }, email);
}

/**
 * 预置 novel.db 的 `novel_config`（引导状态等）。
 *
 * 为什么必须在**启动前**写库，而不能等窗口起来用 IPC 写：
 * 主进程在有缓存用户时会 `createLoginWindow()` + `ensurePrimaryWindow()` **同时**
 * 预创建主窗口，主窗口一挂载就去读引导状态。用 IPC 写等于和它抢时序 ——
 * 抢输的那一半用例会带着 antd Tour 遮罩（一层 `pointer-events: auto` 的 SVG rect）
 * 跑完全程，表现为「元素可见但点不动」，随机超时。
 *
 * 目录名规则来自 `core/db.ts` 的 `getUserDataDir()`：`<安全前缀>-<sha256(小写 email) 前 16 位>`。
 * 这里复刻同一规则（改规则时两处必须同步，否则数据会落进另一个目录）。
 */
function seedNovelConfig(
  userDataDir: string,
  email: string,
  entries: Record<string, string>,
): void {
  const normalized = email.trim().toLowerCase();
  const safePrefix = normalized
    .replace(/[^a-z0-9._-]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 64)
    .replace(/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i, "user");
  const emailHash = nodeCrypto
    .createHash("sha256")
    .update(normalized)
    .digest("hex")
    .slice(0, 16);

  const userDir = path.join(userDataDir, "user-data", `${safePrefix || "user"}-${emailHash}`);
  fs.mkdirSync(userDir, { recursive: true });

  const db = new Database(path.join(userDir, "novel.db"));
  try {
    // 与 novel-db.ts 的 DDL 逐字一致；其余业务表由应用启动时的
    // CREATE TABLE IF NOT EXISTS 补全，不会覆盖这里的写入
    db.exec(`
      CREATE TABLE IF NOT EXISTS novel_config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT DEFAULT (datetime('now', 'localtime'))
      )
    `);
    const upsert = db.prepare(
      `INSERT INTO novel_config (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    );
    for (const [key, value] of Object.entries(entries)) upsert.run(key, value);
  } finally {
    db.close();
  }
}

/**
 * 标记「新手引导已看完」，让主窗口不再自动播放 6 步引导。
 *
 * 为什么必须做：首启时 `NovelGuideTour` 会盖一层 antd Tour 遮罩（SVG rect，
 * `pointer-events: auto`），元素可见但**不可点击**，点击会一直重试到 30s 超时。
 * 而且引导卡片的关闭按钮已按产品要求移除，唯一出口是连点 6 次「下一步」——
 * 对自动化来说既慢又跨视图，所以从源头让它不开播。
 */
function markGuideDone(userDataDir: string, email: string): void {
  seedNovelConfig(userDataDir, email, { [GUIDE_STORAGE_KEY]: GUIDE_DONE_RECORD });
}

/**
 * 原生文件对话框打桩（保存框 / 选择框）。
 *
 * 为什么必须打桩：`novel-backup-export` 与 `novel-backup-pick` 都会弹**系统级**
 * 文件对话框，它不属于 Chromium 的渲染内容 —— Playwright 既看不到也点不到。
 * 不打桩就只能跳过这两条通道测备份，那等于没测（落盘路径与来源对账全在里头）。
 *
 * 打桩点选在主进程的 `dialog` 模块对象上：
 * - 它是单例，handler 里 `import { dialog } from "electron"` 拿到的是同一个对象，
 *   改它的方法就改了 handler 的行为，**不需要为测试加任何开关或后门**；
 * - 返回值形状与真实对话框一致（`{ canceled, filePath }` / `{ canceled, filePaths }`），
 *   所以 handler 里的 `.zip` 补全、`lastPickedRestorePath` 对账等逻辑全部照常执行。
 *
 * ⚠️ 只对**当前这次启动**有效，且两边要配对使用：导出用 `savePath`，
 * 恢复用 `openPath`。恢复通道只认「刚经选包对话框选出的那一个包」，
 * 所以若不先桩 `openPath` 就直接调 restore，会被来源校验拒掉（这是预期行为）。
 */
export async function stubFileDialogs(
  app: ElectronApplication,
  answers: { savePath?: string; openPath?: string },
): Promise<void> {
  await app.evaluate(async (electronModule, payload) => {
    const dialog = electronModule.dialog as unknown as {
      showSaveDialog: unknown;
      showOpenDialog: unknown;
    };
    if (payload.savePath) {
      dialog.showSaveDialog = async () => ({
        canceled: false,
        filePath: payload.savePath,
      });
    }
    if (payload.openPath) {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [payload.openPath],
      });
    }
  }, answers);
}

/**
 * 收尾：直接让主进程退出，再兜底清理临时目录。
 *
 * 不把 `electronApp.close()` 作为唯一手段：
 * - 主窗口关闭语义是「隐藏到托盘」；
 * - `before-quit` 有关窗守卫（武装时会 preventDefault 弹窗）；
 * - `will-quit` 还要补一份自动备份（同步压包，慢）。
 * E2E 不需要走这条路径（退出/备份另有专门旅程覆盖），用 `app.exit(0)` 保证确定性。
 */
export async function disposeApp(
  context: LaunchContext,
  keepUserData = false,
): Promise<void> {
  const { app, userDataDir } = context;
  await app
    .evaluate(({ app: electronApp }) => {
      electronApp.exit(0);
    })
    .catch(() => undefined);
  await Promise.race([
    app.close().catch(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, 5_000)),
  ]);

  if (!keepUserData) {
    fs.rmSync(userDataDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  }
}

/**
 * 默认夹具：已登录启动。
 *
 * `ctx` 是唯一真正启动应用的夹具，其余三个都是它的视图，
 * 这样「一次启动」不会被多个 fixture 重复触发（重复启动会撞单实例锁）。
 */
interface Fixtures {
  ctx: LaunchContext;
  app: ElectronApplication;
  novel: Page;
  signals: RendererSignals;
}

export const test = base.extend<Fixtures>({
  ctx: async ({}, use, testInfo) => {
    const context = await launchApp();
    const loginPage = await waitForWindow(context.app, "login");
    await confirmCachedUserLogin(loginPage, E2E_EMAIL);

    await use(context);

    // 失败时保留临时 user-data 目录：里面有 novel.db 与日志，是最硬的现场证据
    const failed = testInfo.status !== testInfo.expectedStatus;
    await disposeApp(context, failed);
  },

  app: async ({ ctx }, use) => {
    await use(ctx.app);
  },

  signals: async ({ ctx }, use) => {
    await use(ctx.signals);
  },

  novel: async ({ ctx }, use) => {
    await use(await waitForWindow(ctx.app, "novel"));
  },
});

export { expect };
