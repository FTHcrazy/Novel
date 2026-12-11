/**
 * 设置窗口 ↔ 主窗口：主题切换跨窗口生效（PLANNED_SCENARIOS 的唯一遗留项）。
 *
 * jsdom 里两个窗口不存在、windowAPI.broadcast 是空实现，这条链路只能实机验：
 *   设置窗口点主题
 *     → ThemeProvider.setTheme 写 localStorage + windowAPI.broadcast("theme-changed")
 *     → 主进程 window-broadcast 排除发送窗口、投递给其它窗口
 *     → 主窗口 ThemeProvider 的 api.on handler 收到 → setThemeState
 *     → <html data-theme> 切换 → CSS 变量整体换肤
 *
 * 断言必须落在**主窗口的 DOM 属性**上：只看设置窗口自己变（setThemeState 本地
 * 立即生效）证明不了广播；看 localStorage 也证明不了「另一个窗口渲染层收到」。
 * 主窗口 data-theme 变了才是端到端证据。
 */
import { expect, test, waitForWindow } from "../fixtures/electron-app";

test.describe("设置 · 主题跨窗口", () => {
  test("@journey @area:settings 设置窗口切主题 → 主窗口 data-theme 同步", async ({
    novel,
    app,
  }) => {
    // 主窗口初始主题：默认 aurora（夹具未预置 novel.theme）
    await expect(novel.locator("html")).toHaveAttribute("data-theme", "aurora");

    await test.step("主窗口标题栏 → 打开设置窗口（真实新窗口）", async () => {
      await novel.getByRole("button", { name: "设置" }).click();
    });
    const settings = await waitForWindow(app, "settings");

    await test.step("设置窗口：外观页 → 切换主题选择器", async () => {
      // 设置窗口默认落在「外观」页（settings-pages.tsx 的第一项）。
      // 这里的 ThemeSwitcher 是 variant="button"，**没有 aria-label**，
      // 可访问名就是当前主题名（「柔雾紫蓝」）。别套 icon 形态的 aria-label。
      const trigger = settings.getByRole("button", { name: "柔雾紫蓝" });
      await expect(trigger).toBeVisible({ timeout: 15_000 });
      await trigger.click();
    });

    await test.step("选「月夜暗色」→ 设置窗口自己先变", async () => {
      /*
       * 主题项在 antd Popover 里，placement="left" 会把浮层推到设置窗视口外
       * （实测 Playwright 判 outside of viewport，force 点击也不行）。这是浮层
       * 几何溢出，不是本用例要证明的点 —— 用键盘激活：focus 不检查 viewport，
       * Enter 走的是按钮原生的 click 路径，setTheme 照常执行。
       */
      const option = settings.getByRole("button", { name: /月夜暗色/ });
      await expect(option).toBeVisible({ timeout: 10_000 });
      await option.focus();
      await settings.keyboard.press("Enter");
      await expect(settings.locator("html")).toHaveAttribute(
        "data-theme",
        "midnight",
      );
    });

    await test.step("关键断言：主窗口 data-theme 跟着变（只有广播到达才会）", async () => {
      await expect(novel.locator("html")).toHaveAttribute(
        "data-theme",
        "midnight",
        { timeout: 15_000 },
      );
    });

    await test.step("刷新主窗口：主题从 localStorage 恢复（持久化闭环）", async () => {
      await novel.reload();
      await novel.waitForLoadState("domcontentloaded");
      await expect(novel.locator("html")).toHaveAttribute(
        "data-theme",
        "midnight",
      );
    });
  });
});
