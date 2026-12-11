/**
 * 主窗口生命周期：关闭 → 隐藏到托盘（进程不退、窗口不销毁）→ 再唤起（S15）。
 *
 * 为什么这条只有实机能测：
 * 「点 X 关掉窗口」在这里**不是**关闭应用 —— `electron/main.ts:496-501` 的
 * `close` 处理器先 `preventDefault()` 再 `hide()`，窗口对象与整个渲染进程都还活着。
 * jsdom 里没有 BrowserWindow；单测里也验不了「进程还在、窗口没 destroyed、
 * 再次唤起后内存里的文档还在」。而这条语义一旦被写成 `destroy()`（比如为了
 * 「关得干净」顺手改掉），用户点一次 X 就丢一次应用状态，且**没有任何报错**。
 *
 * 断言分三段，缺一段都不算过：
 *   ① 关闭后：`isVisible() === false` 且 `isDestroyed() === false`
 *      （hide 而不是 destroy —— 这就是本用例的核心判据）；
 *   ② 进程真的活着：同一个 pid 还能响应 `app.evaluate`，不是被重启出来的新进程；
 *   ③ 唤起后（`app.emit("activate")` 走的是托盘「显示窗口」与 dock 点击的同一条
 *      `showPrimaryWindow`）窗口重新可见，正文经真实 IPC 回读逐字未变。
 */
import { expect, RENDERER_PATH, test } from "../fixtures/electron-app";
import { chapterContentOf } from "../helpers/work";

const SUFFIX = Date.now().toString().slice(-6);
const WORK_NAME = `托盘生命周期 ${SUFFIX}`;
const BODY = "隐藏到托盘再唤起，这一段正文必须一个字节都不变。";

/** 主窗的 BrowserWindow 句柄操作（只在主进程里可做，所以整段进 evaluate） */
interface WindowProbe {
  visible: boolean;
  destroyed: boolean;
}

test.describe("窗口生命周期 · 托盘隐藏与恢复", () => {
  test("@journey @area:boot 关主窗只隐藏不销毁 → 进程存活 → activate 唤起 → 数据不变", async ({
    app,
    novel,
  }) => {
    let chapterId = "";

    await test.step("建书写正文并等落库（后面用它证明隐藏/恢复没动数据）", async () => {
      await novel.locator('[data-tour-target="shelf-new-work"]').click();
      const dialog = novel.getByRole("dialog");
      await dialog.getByPlaceholder("给这本书起个名字").fill(WORK_NAME);
      await dialog.getByRole("button", { name: "下一步" }).click();
      await dialog.getByRole("button", { name: "创建并开写" }).click();
      await expect(dialog).toBeHidden();

      await novel.getByRole("button", { name: "写下第一章" }).click();
      const body = novel.getByTestId("editor-host").locator('[contenteditable="true"]');
      await expect(body).toBeVisible();
      await body.click();
      await novel.keyboard.type(BODY, { delay: 12 });
      // 先确认落库：否则「数据没变」可能只是「本来就没写进去」
      await expect(novel.getByTestId("editor-save-state")).toHaveAttribute(
        "data-save-state",
        "saved",
        { timeout: 15_000 },
      );

      chapterId = await novel.evaluate(async () => {
        const api = (
          window as unknown as {
            electronAPI: {
              novel: { editorLoad: (includeContent?: boolean) => Promise<{
                chapters: { id: string }[];
              }> };
            };
          }
        ).electronAPI.novel;
        const bundle = await api.editorLoad(false);
        return bundle.chapters[0]?.id ?? "";
      });
      expect(chapterId, "建章后应能拿到 chapterId").toBeTruthy();
    });

    /** 进程 pid：跨过整个隐藏 / 唤起过程后必须一模一样 */
    const pidBefore = await app.evaluate(() => process.pid);

    await test.step("① 点主窗的 X：close 被拦成 hide()，窗口既不可见也没被销毁", async () => {
      const after: WindowProbe = await app.evaluate(({ BrowserWindow }, marker) => {
        const win = BrowserWindow.getAllWindows().find((candidate) =>
          candidate.webContents.getURL().includes(marker),
        );
        if (!win) throw new Error("找不到主窗口");
        // 与用户点标题栏 X 完全同一条通道：触发 close 事件
        win.close();
        /*
         * `isDestroyed()` 是 Electron 里唯一「在已销毁窗口上调用也安全」的查询，
         * 所以先读它：被 destroy 掉时后面所有 getter 都会抛
         * "Object has been destroyed"，那会把失败信息搅成一句无关的异常，
         * 而真正该说的那句话是「close 必须是隐藏，不是销毁」。
         */
        const destroyed = win.isDestroyed();
        return { destroyed, visible: destroyed ? false : win.isVisible() };
      }, RENDERER_PATH.novel);

      expect(
        after.destroyed,
        "close 必须是「隐藏到托盘」：窗口对象还活着（写成 destroy 就是这里红）",
      ).toBe(false);
      expect(after.visible, "关闭后主窗必须不可见（hide）").toBe(false);
    });

    await test.step("② 进程仍存活：同一 pid 还能响应主进程调用，且窗口句柄仍在池子里", async () => {
      const pidAfter = await app.evaluate(() => process.pid);
      expect(pidAfter, "主进程 pid 不该变（变了说明应用被重启，不是隐藏）").toBe(pidBefore);

      const survived = await app.evaluate(({ BrowserWindow }, marker) => {
        const wins = BrowserWindow.getAllWindows();
        const win = wins.find((candidate) => candidate.webContents.getURL().includes(marker));
        return {
          count: wins.length,
          found: Boolean(win),
          visible: win?.isVisible() ?? null,
          destroyed: win?.isDestroyed() ?? null,
        };
      }, RENDERER_PATH.novel);
      expect(survived.found, "隐藏后主窗句柄仍应存在").toBe(true);
      expect(survived.destroyed, "隐藏后主窗不应被销毁").toBe(false);
      expect(survived.visible, "隐藏后主窗仍应不可见").toBe(false);
    });

    await test.step("③ 唤起：app.emit('activate') 走 showPrimaryWindow，窗口重新可见", async () => {
      /*
       * 托盘项「显示窗口」与 dock/系统栏点击最终都落到 `showPrimaryWindow()`
       * （main.ts:1151-1164）。托盘图标本身是系统级 UI，Playwright 点不到，
       * 所以从主进程直接发 `activate` —— 走的是同一个入口，没有跳过任何被测逻辑。
       */
      await app.evaluate(({ app: electronApp }) => {
        electronApp.emit("activate");
      });

      await expect
        .poll(
          () =>
            app.evaluate(({ BrowserWindow }, marker) => {
              const win = BrowserWindow.getAllWindows().find((candidate) =>
                candidate.webContents.getURL().includes(marker),
              );
              return win?.isVisible() ?? false;
            }, RENDERER_PATH.novel),
          { message: "activate 之后主窗应重新可见", timeout: 15_000 },
        )
        .toBe(true);
    });

    await test.step("④ 数据不变：正文经真实 IPC 逐字回读，编辑器仍挂载着同一个文档", async () => {
      const pidAfterShow = await app.evaluate(() => process.pid);
      expect(pidAfterShow, "唤起也不该换进程").toBe(pidBefore);

      expect(
        await chapterContentOf(novel, chapterId),
        "隐藏 → 唤起全程不该碰正文（novel.db 逐字回读）",
      ).toBe(BODY);

      // UI 侧同样还在：页面没被重新装载，编辑器里的正文仍在
      await expect(
        novel.getByTestId("editor-host").locator('[contenteditable="true"]'),
      ).toContainText(BODY);
    });
  });
});
