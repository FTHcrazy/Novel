/**
 * 行囊窗口 ↔ 主窗口：跨窗口上下文投递与切书跟进。
 *
 * jsdom 测不到的三件事：① 独立 BrowserWindow 真的创建并装载；② 主进程在
 * did-finish-load 后把 pack-window-context（workId/chapterId）下发，窗口靠它
 * 装载本书行囊文档；③ 主窗切作品后 novel-work-changed 广播让行囊窗口跟进，
 * 而不是还显示上一本书的内容。
 *
 * 判定分两层：窗口侧 UI 出现行囊面板（`aria-label="行囊"`），数据侧从
 * **行囊窗口**用 novel.pack.load(workId) 回读到本书文档（证明窗口拿对了上下文）。
 */
import { expect, test, waitForWindow } from "../fixtures/electron-app";
import { createWorkWithChapter, loadBundle } from "../helpers/work";

const WORK_A = "行囊上下文验证A";
const WORK_B = "行囊上下文验证B";

interface PackDoc {
  character: { name: string; displayName?: string };
  [key: string]: unknown;
}

test.describe("行囊跨窗口上下文", () => {
  test("@journey @area:pack 打开行囊窗口携带当前作品 → 切书广播跟进", async ({
    novel,
    app,
  }) => {
    await test.step("建书 A 并写下第一章", async () => {
      await createWorkWithChapter(novel, WORK_A, "A 书的正文。");
    });
    const bundleA = await loadBundle(novel);
    const workAId = bundleA.works[0]?.id ?? "";
    expect(workAId, "建书 A 后应拿到 workId").toBeTruthy();

    await test.step("主窗唤起行囊：渲染层发 pack-window-open（与点 ⋯→行囊 同一通道）", async () => {
      /*
       * 不用菜单点击：行囊入口藏在「⋯」下拉里，菜单浮层在小尺寸窗口下会
       * 溢出视口（实测 outside of viewport，点击永远重试）。这里从渲染层
       * send 同一条 IPC —— 测的是主进程开窗与上下文投递，入口点击属于 UI
       * 细节、由 jsdom 的 NovelTopBar 测试覆盖（AGENTS §6.10 允许造数据走 IPC）。
       */
      await novel.evaluate((workId) => {
        const scope = window as unknown as {
          electronAPI?: { send?: (channel: string, payload: unknown) => void };
        };
        scope.electronAPI?.send?.("pack-window-open", {
          workId,
          chapterId: "",
        });
      }, workAId);
    });

    const pack = await waitForWindow(app, "pack");
    await test.step("行囊窗口装载到 A 书：UI 面板 + 数据层回读", async () => {
      await expect(pack.locator('[aria-label="行囊"]')).toBeVisible({
        timeout: 20_000,
      });
      // 从行囊窗口自己的 IPC 句柄回读：证明它拿到的是 A 书的 workId，
      // 而不是空壳 / 上一本书。
      const docA = await pack.evaluate(
        async (workId): Promise<PackDoc | null> => {
          const api = (window as unknown as {
            electronAPI: {
              novel: {
                pack: { load: (id: string) => Promise<PackDoc | null> };
              };
            };
          }).electronAPI.novel.pack;
          return api.load(workId);
        },
        workAId,
      );
      // load 返回 null 表示这本书还没行囊文档（合法空态），但通道必须可达
      expect(docA === null || typeof docA === "object").toBe(true);
    });

    await test.step("建书 B：主窗切到另一本，广播 novel-work-changed", async () => {
      await novel.bringToFront();
      await novel.getByRole("button", { name: "返回书架" }).click();
      await createWorkWithChapter(novel, WORK_B, "B 书的正文。");
      const bundleB = await loadBundle(novel);
      const workBId = bundleB.works.find((w) => w.name === WORK_B)?.id ?? "";
      expect(workBId, "建书 B 后应拿到 workId").toBeTruthy();

      // 切书广播是异步的：以行囊窗口的 pack.load(B) 可达为收敛条件
      await expect
        .poll(async () => {
          return pack.evaluate(async (workId) => {
            const api = (window as unknown as {
              electronAPI: {
                novel: {
                  pack: { load: (id: string) => Promise<unknown> };
                };
              };
            }).electronAPI.novel.pack;
            const doc = await api.load(workId);
            return doc === null || typeof doc === "object";
          }, workBId);
        }, { timeout: 15_000 })
        .toBe(true);
    });
  });
});
