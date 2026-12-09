/**
 * S0 启动冒烟：证明「真进程 + 真库 + 真 preload」这条链路是通的。
 *
 * 这两条用例的价值不在断言本身，而在于它们**跑的是真实 Electron**：
 * 主进程启动 → 四本库各自建库/迁移 → preload contextBridge → 渲染层首屏。
 * 任何一环断了（IPC 通道改名、schema 迁移写坏、preload 白名单少一项、
 * 窗口入口没登记），这里都会红，而 jsdom 单测永远看不见。
 *
 * 选择器约定：只用语义定位（role / placeholder），不碰 antd 生成的 class。
 * 后续 S1 会把主线界面补上 data-testid 并加守卫禁止 `.ant-` / `nth-child`。
 */
import {
  E2E_EMAIL,
  disposeApp,
  expect,
  launchApp,
  test,
  waitForWindow,
} from "../fixtures/electron-app";

test.describe("S0 · 启动冒烟", () => {
  test("@smoke 已登录用户启动 → 主窗口装载且书架可见", async ({
    novel,
    signals,
  }) => {
    // 书架区块有 aria-label（BookshelfPage 的 <section aria-label="我的书架">），
    // 既是真实可访问性锚点，也天然抗样式重构
    await expect(novel.getByRole("region", { name: "我的书架" })).toBeVisible();
    // 首屏不该出现未捕获异常（console.error 只记录不断言：
    // antd 的废弃告警会污染它，作为证据附件更有用）
    expect(signals.uncaught, "渲染层未捕获异常").toEqual([]);
    if (signals.consoleErrors.length > 0) {
      test.info().annotations.push({
        type: "console.error",
        description: signals.consoleErrors.join("\n"),
      });
    }
  });

  test("@smoke 首次登录旅程：输入邮箱 → 确认 → 进入书架", async () => {
    // seedUser: false = 空 auth.db，走完整登录路径（不预置用户）
    const context = await launchApp({ seedUser: false });
    try {
      const loginPage = await waitForWindow(context.app, "login");
      await loginPage.getByPlaceholder("name@example.com").fill(E2E_EMAIL);
      await loginPage.getByRole("button", { name: "确认" }).click();

      // 登录确认 → 主进程 switchUserDb → 建主窗口，这是 jsdom 里完全无法验证的一段
      const novel = await waitForWindow(context.app, "novel");
      await expect(novel.getByRole("region", { name: "我的书架" })).toBeVisible();
      expect(context.signals.uncaught, "渲染层未捕获异常").toEqual([]);
    } finally {
      await disposeApp(context);
    }
  });
});
