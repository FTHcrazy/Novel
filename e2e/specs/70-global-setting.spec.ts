/**
 * 全局设定中心 ↔ 主窗：跨书共享设定的真实落库与广播刷新。
 *
 * jsdom 测不到的链路：独立窗口装载主进程数据 → 建分类落 novel_global_setting_*
 * → global-setting-changed 广播 → 窗口 reload 重载列表。
 *
 * 造分类从**全局设定窗口自己**发 IPC（发送方是要被测的窗口），落库回读从
 * 主窗发（两个 window 各持一套 preload，证明数据真在主进程共享，不在内存）。
 */
import { expect, test, waitForWindow } from "../fixtures/electron-app";

interface GsCategory {
  id: string;
  name: string;
  kind: string;
}

test.describe("全局设定中心（跨窗口落库与广播）", () => {
  test("@journey @area:global-setting 独立窗口建分类 → 主窗口回读落库 → 广播重载", async ({
    novel,
    app,
  }) => {
    const name = `全局境界E2E-${Date.now().toString().slice(-6)}`;

    await test.step("书架 → 打开全局设定中心（真实新窗口）", async () => {
      await novel.getByRole("button", { name: "全局设定中心" }).click();
    });
    const gs = await waitForWindow(app, "globalSetting");

    await test.step("窗口装载完成：出现空态引导或分类工具栏", async () => {
      await expect(
        gs.getByText(/还没有设定分类|新建分类|新建空白分类/).first(),
      ).toBeVisible({ timeout: 20_000 });
    });

    const created = await test.step("从全局设定窗口建分类（真实 IPC 落主进程库）", async () => {
      return gs.evaluate(async (categoryName) => {
        const api = (window as unknown as {
          electronAPI: {
            novel: {
              globalCategoryAdd: (
                id: string,
                name: string,
                kind: string,
                color?: string,
              ) => Promise<GsCategory | null>;
            };
          };
        }).electronAPI.novel;
        const id = `e2e-gs-${Date.now()}`;
        const result = await api.globalCategoryAdd(id, categoryName, "custom", "#3b82f6");
        return { id, result };
      }, name);
    });
    expect(created.result, "globalCategoryAdd 应返回落库后的分类").not.toBeNull();
    // handler 的返回值只有 { id, kind }（name / color 不在返回契约里），
    // 所以名字要在下一步从 globalSettingLoad 回读验证，不在这里断言。
    expect(created.result?.id).toBe(created.id);

    await test.step("主窗口回读：分类确实进了主进程共享库", async () => {
      const categories = await novel.evaluate(async () => {
        const api = (window as unknown as {
          electronAPI: {
            novel: {
              globalSettingLoad: () => Promise<{ categories: GsCategory[] }>;
            };
          };
        }).electronAPI.novel;
        return api.globalSettingLoad();
      });
      expect(
        categories.categories.some((c) => c.id === created.id && c.name === name),
        "主窗口应能从主进程库读到全局设定窗口刚建的分类",
      ).toBe(true);
    });

    await test.step("广播：窗口侧经 broadcast 触发 reload，列表刷新出新分类", async () => {
      // 从主窗口广播；全局设定窗口订阅 global-setting-changed → reload。
      await novel.evaluate(async () => {
        const api = (window as unknown as {
          electronAPI: {
            windowAPI: { broadcast: (e: string, d?: unknown) => Promise<void> };
          };
        }).electronAPI;
        await api.windowAPI.broadcast("global-setting-changed", undefined);
      });
      await expect(gs.getByText(name, { exact: true }).first()).toBeVisible({
        timeout: 15_000,
      });
    });
  });
});
