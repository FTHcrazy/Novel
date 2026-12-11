/**
 * 书架单本导出（S13，`shelf-work-export`）。
 *
 * 覆盖的是**一条完整但从未被自动化碰过的链路**：
 *   书卡右键 → 作品操作菜单 → 「导出当前作品」
 *     → 渲染层用 fetchShelfWorkContent 拉整书（真实 IPC）
 *     → buildBookPlainText 拼 TXT（书名行 / 卷标题 / 章序号 + 正文）
 *     → novel-export-file 弹**系统**保存框 + fsp.writeFile 落盘
 *
 * 为什么必须实机（三件事 jsdom 全都碰不到）：
 * 1. 系统保存框不属于 Chromium 渲染内容，Playwright 既看不到也点不到 ——
 *    只能像 20-backup 那样把 `dialog.showSaveDialog` 打桩（夹具已支持 savePath）。
 *    打桩换掉的只是「用户选了哪个路径」，`.txt` 补全、文件名消毒、utf8 写盘
 *    这些都在 handler 里照常执行。
 * 2. 文件真的写到了磁盘上：断言必须是 `fs.readFileSync` 读回来的内容，
 *    而不是「点了按钮没报错」。文本导出的典型故障（空文件 / 截断 / 编码坏）
 *    在 UI 上完全看不出来。
 * 3. 拼装口径来自 shared 的单一实现（`buildBookPlainText`）—— 它与编辑器顶栏的
 *    「导出整本」是同一条产线，这条用例钉住的是「书架这条入口用对了那条产线」。
 */
import fs from "node:fs";
import path from "node:path";
import { expect, stubFileDialogs, test } from "../fixtures/electron-app";
import { createWorkWithChapter, workCard } from "../helpers/work";

const SUFFIX = Date.now().toString().slice(-6);
const WORK_NAME = `导出作品 ${SUFFIX}`;
/** 正文：含全角标点，顺带盯 utf8 编码 */
const BODY = "夜里他把最后一页写完，压在镇纸下面，转身吹熄了灯。";

test.describe("书架 · 单本导出", () => {
  test("@journey @area:shelf 右键书卡导出当前作品：保存框打桩 → 真落盘 → 内容完整", async ({
    ctx,
    novel,
  }) => {
    // 导出文件落在临时 user-data 目录里：用例结束随目录一起删，不污染本机。
    // 末尾的清理步骤仍显式删一次 —— 失败时目录会被夹具保留，别留半个 txt 误导下一个人。
    const exportPath = path.join(ctx.userDataDir, "e2e-shelf-export.txt");

    await test.step("建书并写下第一章（正文非空，导出才有意义）", async () => {
      await createWorkWithChapter(novel, WORK_NAME, BODY);
      await novel.getByRole("button", { name: "返回书架" }).click();
      await expect(workCard(novel, WORK_NAME)).toBeVisible({ timeout: 20_000 });
    });

    await test.step("右键书卡 → 作品操作菜单里点「导出当前作品」", async () => {
      // 系统保存框先打桩成固定路径，否则点击会卡在一个 Playwright 看不见的窗口上
      await stubFileDialogs(ctx.app, { savePath: exportPath });

      // 右键菜单按光标落位（BookWorkMenu 的透明捕获层 + 定点浮层）：
      // 菜单的可访问名带着书名，恰好是「这本书的菜单」的唯一判据
      await workCard(novel, WORK_NAME).click({ button: "right" });
      const menu = novel.getByRole("menu", { name: `《${WORK_NAME}》作品操作` });
      await expect(menu).toBeVisible({ timeout: 15_000 });

      await menu.getByRole("menuitem", { name: /导出当前作品/ }).click();
      // 导出成功后菜单自行收起（两个直接动作点完立刻关菜单，再弹原生对话框）
      await expect(menu).toBeHidden({ timeout: 15_000 });
    });

    await test.step("① 落盘层：文件真的出现且非空（UI 报「已导出」不等于写成功了）", async () => {
      // 成功回执带着真实路径（handler 返回 { path }）—— 这条先证明通道走通了
      await expect(novel.getByText(new RegExp(`已导出`))).toBeVisible({
        timeout: 20_000,
      });

      expect(fs.existsSync(exportPath), `导出文件应写到 ${exportPath}`).toBe(true);
      expect(fs.statSync(exportPath).size, "导出的 TXT 不应是空文件").toBeGreaterThan(0);
    });

    await test.step("② 内容层：书名行 / 卷标题 / 章序号 / 正文逐字都在", async () => {
      const text = fs.readFileSync(exportPath, "utf8");

      // 整本第一行是《书名》（buildBookPlainText:208）
      expect(text.split("\n")[0], "首行应是书名行").toBe(`《${WORK_NAME}》`);
      // 卷标题行按序号派生（默认中文数字 + 「卷」）：buildVolumeHeading
      expect(text, "应写出卷标题行").toMatch(/第[一二三四五六七八九十百\d]+卷/);
      // 章标题行 = 序号标签 + 章名（buildChapterPlainText:148-160）
      expect(text, "应写出章序号标题行").toMatch(/第[一二三四五六七八九十百\d]+章/);
      // 正文逐字（导出只做缩进规范化与尾部去空白，不重写内容）
      expect(text, "正文必须逐字写进文件").toContain(BODY);
    });

    await test.step("清理导出的临时文件", async () => {
      fs.rmSync(exportPath, { force: true });
      expect(fs.existsSync(exportPath), "临时导出文件应已删除").toBe(false);
    });
  });
});
