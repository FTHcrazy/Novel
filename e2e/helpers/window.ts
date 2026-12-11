/**
 * 真实窗口缩放 helper —— 小屏挤压回归的基础设施。
 *
 * 为什么必须动真窗口而不是 page.setViewportSize：Playwright 的 viewport
 * 对 Electron BrowserWindow 无效（页面跟随窗口内容区尺寸），媒体查询 /
 * 容器查询响应的是**真实布局宽度**。只有 win.setSize 能触发那一套降档。
 *
 * 约定：
 * - 目标窗口按「页面 URL 的 path」反查（各窗口装载不同 entry，如
 *   index.html / pack.html，天然唯一），调用方传自己的 page 即可。
 * - setSize 会被主进程夹紧到 minWidth/minHeight：回读 getSize 作为
 *   真实生效尺寸返回，测试里想要「窗口下限」语义时直接用它断言。
 * - 布局收敛不在这里等（sleep 是 §6.10 明令禁止的姿势）：降档 UI 的
 *   断言一律用 expect/expect.poll 自动重试，ResizeObserver 与样式
 *   重算的延迟被重试窗口吸收。
 */
import type { ElectronApplication, Page } from "@playwright/test";

export async function resizeWindow(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number,
): Promise<{ width: number; height: number }> {
  const path = new URL(page.url()).pathname;
  const size = await app.evaluate(
    ({ BrowserWindow }, { path, width, height }) => {
      const target = BrowserWindow.getAllWindows().find((win) =>
        win.webContents.getURL().includes(path),
      );
      if (!target) {
        throw new Error(`未找到装载 ${path} 的 BrowserWindow`);
      }
      target.setSize(width, height);
      const [w, h] = target.getSize();
      return { width: w, height: h };
    },
    { path, width, height },
  );
  return size;
}

/** 文档级横向溢出探针：返回 true = 没有横向滚动条（布局没被撑破） */
export async function noHorizontalOverflow(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const doc = document.scrollingElement ?? document.documentElement;
    return doc.scrollWidth <= doc.clientWidth;
  });
}
