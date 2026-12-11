/**
 * S06 · 敏感词：手动扫描 → 正文红字 / 面板统计 / 状态条角标三处同源 → 点结果跳定位
 *（`sensitive-detection-journey`）。
 *
 * 这条最核心的口径是**「没扫描就一个字不标」**：默认检测机制是 `manual`
 *（sensitive/types.ts:138-143），正文标注源是「最近一次扫描结果」，
 * 无结果时装饰层不产出（useSensitiveDetection.ts:140-146 / sensitive-editor.ts:126-131）。
 * CodeMirror 的 decoration 只在真编辑器里存在，jsdom 的纯函数测试碰不到它。
 *
 * 三处同源是这条旅程的价值：红字（装饰属性）、面板统计、状态条角标都来自
 * 同一份 `chapterResult`；任一处偷偷另算，这里就红。
 */
import { expect, test } from "../fixtures/electron-app";
import {
  configGet,
  addChapters,
  chapterContentOf,
  createWorkWithChapter,
  loadBundle,
  reloadAndOpenWork,
} from "../helpers/work";

const WORK_NAME = `敏感词 ${Date.now().toString().slice(-6)}`;
const LONG_CHAPTER_TITLE = "长正文与敏感词";
/** 内置词库里的词（sensitive/builtin-words.ts:18）：故意不用用户自建词，少一条 IPC 依赖 */
const HIT_WORD = "色情";

/**
 * 30 行正文，**末行**才命中敏感词。
 *
 * 为什么要有 30 行：命中处在长文末尾，「点结果跳正文」之后它必须在视口里，
 * 那才证明真的滚动定位了 —— 短正文点不点都在视口里，等于没验。
 */
const LONG_BODY = [
  ...Array.from(
    { length: 30 },
    (_unused, index) => `第 ${index + 1} 行：这一段是长正文，用来验证滚动定位。`,
  ),
  `末尾这一行出现了敏感词：${HIT_WORD}。`,
].join("\n");

test.describe("编辑器 · 敏感词检测", () => {
  test("@journey @area:editor 敏感词：手动扫描本章 → 正文红字 + 面板计数 + 状态条角标三处同源 → 点结果跳正文定位", async ({
    novel,
  }) => {
    await test.step("造数据：短首章 + 一章 31 行、末行含内置敏感词的长章，然后整体 reload", async () => {
      await createWorkWithChapter(novel, WORK_NAME, "开篇的短正文。");
      const bundle = await loadBundle(novel);
      await addChapters(novel, bundle.works[0].id, bundle.volumes[0].id, [
        { title: LONG_CHAPTER_TITLE, content: LONG_BODY },
      ]);
      await reloadAndOpenWork(novel, WORK_NAME);
    });

    await test.step("点开长章（不靠键入 31 行，靠真实 IPC 造好再打开）", async () => {
      const row = novel
        .getByRole("treeitem")
        .filter({ hasText: LONG_CHAPTER_TITLE });
      // T3 `.nv-chapter__hit`：行内真正可点的是这个按钮（ChapterTreeItem/index.tsx:240）
      await row.locator(".nv-chapter__hit").click();
      await expect(
        novel.getByTestId("editor-host").locator('[contenteditable="true"]'),
      ).toContainText("末尾这一行出现了敏感词");
    });

    const host = novel.getByTestId("editor-host");

    await test.step("扫描前：正文里一个标注都没有（手动模式的负向口径）", async () => {
      await expect(host.locator("[data-sensitive-word]")).toHaveCount(0);
    });

    await test.step("点状态条「敏感」角标打开面板（该动作同时展开右栏）", async () => {
      /*
       * 角标的可访问名其实是 `safety 敏感 0` —— 图标是 `<span role="img" aria-label="safety">`
       * （antd icons），会算进按钮名里，所以不能用 `/^敏感/` 锚定开头。
       * `/敏感 \d/` 仍然唯一：另一颗「敏感词标注显示」是 role=switch 且不带数字。
       */
      await novel.getByRole("button", { name: /敏感 \d/ }).click();

      const mechanism = novel.getByRole("radiogroup", { name: "检测机制" });
      await expect(mechanism).toBeVisible();
      // 默认就是手动：这正是本用例要验的口径（NvSegmented 把 aria-label 透给 antd 根节点）
      await expect(mechanism.getByRole("radio", { name: "手动" })).toBeChecked();
    });

    await test.step("点「扫描本章」→ 三处同源：红字 / 面板统计 / 状态条角标", async () => {
      await novel.getByRole("button", { name: "扫描本章" }).click();

      // ① 正文装饰属性（sensitive-editor.ts:129）
      await expect(
        host.locator(`[data-sensitive-word='${HIT_WORD}']`),
      ).toHaveCount(1);

      // ② 面板统计：`${处数} 处 · ${词数} 词 · ${章数} 章`（SensitivePanel/index.tsx:362-366）
      //    T3 `.nv-sm__stat`：纯文本节点，没有 role / testid
      await expect(novel.locator(".nv-sm__stat")).toHaveText("1 处 · 1 词 · 1 章");

      // ③ 状态条角标跟着变成 1（同样是「safety 敏感 1」，所以只锚结尾）
      await expect(novel.getByRole("button", { name: /敏感 1$/ })).toBeVisible();
    });

    await test.step("点命中结果跳正文：命中处真的进了视口（长文末行）", async () => {
      // T3 `.nv-sm-hit`：结果行是按钮但没有可访问名（SensitivePanel/index.tsx:239-256）
      await novel.locator(".nv-sm-hit").first().click();
      await expect(
        host.locator(`[data-sensitive-word='${HIT_WORD}']`),
      ).toBeInViewport();
    });

    await test.step("落库：扫描是只读动作 —— 配置仍是 manual、正文原文未变", async () => {
      const raw = await configGet(novel, "novel_sensitive_config");
      // 该键没写过时是 null，取默认值 manual（DEFAULT_SENSITIVE_CONFIG）
      const mode = raw ? (JSON.parse(raw) as { mode?: string }).mode : "manual";
      expect(mode, "面板没有偷偷改检测机制（未落库时按默认 manual 计）").toBe("manual");

      const bundle = await loadBundle(novel);
      const longChapter = bundle.chapters.find(
        (chapter) => chapter.title === LONG_CHAPTER_TITLE,
      );
      expect(longChapter, "库里应有那章长正文").toBeTruthy();
      const content = (await chapterContentOf(novel, longChapter?.id ?? "")) ?? "";
      // 只读性证据：若有人把「扫描」实现成改写正文，这里立刻红
      expect(content).toBe(LONG_BODY);
      expect(content.endsWith(`敏感词：${HIT_WORD}。`)).toBe(true);
    });
  });
});
