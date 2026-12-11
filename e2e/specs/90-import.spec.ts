/**
 * 书架：TXT 导入 → 主进程真读文件 → 拆章 → 单事务落库 → 书架可见。
 *
 * 这是 jsdom 完全测不到的一条：原生 showOpenDialog 打桩后由**真主进程**
 * fs.readFile 读盘、ArrayBuffer 过三道 IPC 克隆、渲染层解码拆章，再一次性
 * 事务写作品+卷+章。任何一环断掉（对话框没打桩 / 字节 detach / 事务回滚）
 * 书架上都看不到这本书。
 *
 * 判定三层：importBook 返回计数 → editorLoad 回读作品与章节 → 书架 UI 可见。
 */
import fs from "node:fs";
import path from "node:path";
import {
  expect,
  test,
  stubFileDialogs,
} from "../fixtures/electron-app";
import { loadBundle } from "../helpers/work";

const WORK_NAME = `E2E 导入 ${Date.now().toString().slice(-6)}`;
/** 两章之间用回目行分隔，触发渲染层的 TXT 拆章规则 */
const TXT_BODY = [
  "第一章 风起",
  "风从窗缝里灌进来，灯芯抖了一下。",
  "",
  "第二章 夜行",
  "他披上斗篷，走进没有灯的巷子。",
].join("\n");

test.describe("书架 · TXT 导入", () => {
  test("@journey @area:import 选真实 TXT → 拆章 → 单事务落库 → 书架可见", async ({
    novel,
    app,
    ctx,
  }) => {
    // 书名 = 文件名（去扩展名），导入流程无命名弹框（见 useBookImport）。
    const txtPath = path.join(ctx.userDataDir, `${WORK_NAME}.txt`);
    fs.writeFileSync(txtPath, TXT_BODY, "utf-8");
    await stubFileDialogs(app, { openPath: txtPath });

    await test.step("书架 → 导入书籍（原生对话框已打桩到真实 TXT）", async () => {
      // 两处「导入书籍」（顶栏 + 空态卡）同名；用顶栏的 aria-label 精确定位。
      await novel.getByLabel("导入书籍").click();
      // 文件名即书名，导入完成后有成功提示（antd message）。
      await expect(
        novel.getByText(new RegExp(`${WORK_NAME}.*导入完成`)).first(),
      ).toBeVisible({ timeout: 30_000 });
    });

    await test.step("回读：作品与章节都在库里（事务整体成功）", async () => {
      const bundle = await loadBundle(novel);
      const work = bundle.works.find((w) => w.name === WORK_NAME);
      expect(work, "导入的作品应出现在 editorLoad 回读里").toBeTruthy();
      const chapters = bundle.chapters.filter((c) => c.workId === work?.id);
      expect(chapters.length, "TXT 两回应应拆成至少 2 章").toBeGreaterThanOrEqual(2);
    });

    await test.step("书架 UI 可见：导入的作品卡片出现", async () => {
      await expect(
        novel.getByRole("button", { name: new RegExp(WORK_NAME) }).first(),
      ).toBeVisible({ timeout: 15_000 });
    });
  });
});
