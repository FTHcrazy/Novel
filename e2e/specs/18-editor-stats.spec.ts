/**
 * S07 · 输入 → 本章字数 / 今日新增 / 目标进度条 → 与 `usage_log` 聚合逐字对齐
 *（`word-count-and-daily-goal`）。
 *
 * jsdom 测不到的是**同一条数据链的两端**：
 * 渲染层 store 由键入即时推进（`useWritingStats` 订阅链），
 * 主进程的「今日净增」却是 `novel_usage_log` 里 `chapter_save` 事件 delta 的和
 *（novel-handlers-config.ts:83-95）。
 * 两侧任一处另算（比如渲染层只算会话增量、或主进程记成累加字数），
 * 状态条与书架「今日新增」就会对不上 —— 这条用例把两侧钉在同一个数上。
 */
import { expect, test } from "../fixtures/electron-app";
import {
  editorContent,
  openSettingsDrawer,
  readStatusBar,
  setSliderExtreme,
  sliderIn,
  typeInEditor,
  waitSaved,
} from "../helpers/editor";
import {
  configGet,
  createWorkWithChapter,
  loadBundle,
  usageToday,
} from "../helpers/work";

const WORK_NAME = `字数与目标 ${Date.now().toString().slice(-6)}`;

/** 100 个汉字、无空白：`withPunctuation` 口径下计数正好 100（word-count.ts:45-53） */
const TYPED = "码".repeat(100);
const GOAL = 500;

test.describe("编辑器 · 字数与今日目标", () => {
  test("@journey @area:editor 输入 → 本章字数/今日新增实时更新 → 目标进度条 → 与 usage_log 聚合逐字对齐", async ({
    novel,
  }) => {
    await test.step("建书并保证第一章是空正文（今日从 0 起算）", async () => {
      await createWorkWithChapter(novel, WORK_NAME, "");
      // 「写下第一章」的 addChapter 是异步 IPC：等它在库里真的出现，
      // 否则第一笔键入可能保存到一个还不存在的章节上（顶栏会翻成 failed）
      await expect
        .poll(async () => (await loadBundle(novel)).chapters.length, {
          message: "第一章应已落库",
        })
        .toBe(1);
      await expect
        .poll(async () => (await usageToday(novel)).todayWords, {
          message: "空正文不该产生今日字数",
        })
        .toBe(0);
    });

    const drawer = await test.step("打开排版抽屉，把今日目标推到下限 500", async () => {
      const opened = await openSettingsDrawer(novel);
      await setSliderExtreme(sliderIn(opened, "今日目标"), "min");
      await expect(
        opened
          .locator(".nv-setting__row")
          .filter({ hasText: "今日目标" })
          .locator(".nv-setting__value"),
      ).toHaveText(String(GOAL));
      return opened;
    });

    await test.step("关闭抽屉（点抽屉里自己那颗「关闭」）", async () => {
      /*
       * 标题栏也有一颗 aria-label="关闭"（WindowHeader/index.tsx:119），
       * 直接 `page.getByRole("button", { name: "关闭" })` 会撞 strict mode，
       * 所以必须作用域到抽屉 —— 这不是选择器洁癖，是同一个可访问名确实出现了两次。
       */
      await drawer.getByRole("button", { name: "关闭" }).click();
      await expect(drawer).toBeHidden();
    });

    await test.step("键入 100 个汉字", async () => {
      await typeInEditor(novel, TYPED, 8);
      await expect
        .poll(
          async () =>
            (await editorContent(novel).innerText()).replace(/\s/g, "").length,
          { message: "正文里应真的有 100 个字" },
        )
        .toBe(100);
    });

    await test.step("状态条三处同帧更新 + 进度条 20%", async () => {
      // 本章字数每键都在变，这里等它收敛到 100
      await expect
        .poll(async () => (await readStatusBar(novel)).chapter, {
          message: "「本章 N 字」应实时跟上键入",
        })
        .toMatch(/^本章 100 字$/);

      const bar = await readStatusBar(novel);
      // 「今日新增」读的是今日累计净增（today-stats.ts 文件头定的口径）
      expect(bar.today, "今日新增应等于本次净增的 100 字").toMatch(/^今日新增 100 字$/);
      expect(bar.goal, "今日目标应是我们刚推到的下限").toMatch(/^今日目标 500 字$/);
      expect(bar.progress, "100 / 500 → 进度 20%（calcGoalProgress 取整）").toBe(20);

      // 进度条不只是一个 aria-valuenow：它的宽度也得真的变了。
      // 断言的是内联 style（React 写的是 scaleX(0.2)），computed transform 会被
      // 折算成 matrix(...)，与源码字面量对不上 —— 所以读 style 属性而不是 toHaveCSS
      await expect
        .poll(async () => (await novel.locator(".nv-status__fill").getAttribute("style")) ?? "", {
          message: "进度条填充宽度应变为 scaleX(0.2)",
        })
        .toMatch(/scaleX\(0\.2\)/);
    });

    await test.step("落库：使用日志聚合与目标值都对得上", async () => {
      await waitSaved(novel);
      const usage = await usageToday(novel);
      expect(
        usage.todayWords,
        "主进程按 chapter_save 的 delta 求和，应正好等于本次新增的 100 字",
      ).toBe(100);

      const raw = await configGet(novel, "novel_editor_settings");
      expect(raw, "排版设置应已落库").toBeTruthy();
      const settings = JSON.parse(raw ?? "{}") as { dailyGoal?: number };
      expect(settings.dailyGoal, "今日目标应写进 user.db 的 config 表").toBe(GOAL);
    });
  });
});
