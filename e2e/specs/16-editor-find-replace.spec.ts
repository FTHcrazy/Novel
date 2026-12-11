/**
 * S04 · Ctrl+F / Ctrl+H 查找替换（`find-replace-panel`）。
 *
 * 这条链路有一半在 **CodeMirror 的 panel 容器里**（React 树之外）：
 * 面板 DOM 由 `find-panel.ts` 直接 `createElement` 拼出来，jsdom 里既没有
 * CodeMirror 的 view 也没有这段 DOM —— 只有真进程 + 真编辑器才存在。
 *
 * 断言分三层：
 * ① 命中计数口径：「第几个 / 共几处」，且「第几个」跟着光标走；
 * ② 替换真的改了正文（替换当前处 → 总数 -1，再全部替换 → 无结果）；
 * ③ 落库正文逐字回读（`chapterContent`），并确认 Esc 只关面板、不顺带退专注。
 */
import { expect, test } from "../fixtures/electron-app";
import {
  editorContent,
  findCount,
  openFindPanel,
  parseFindTotal,
  waitSaved,
} from "../helpers/editor";
import { chapterContentOf, createWorkWithChapter, loadBundle } from "../helpers/work";

const WORK_NAME = `查找替换 ${Date.now().toString().slice(-6)}`;

/** 「月光」恰好 2 处，中间隔着全角标点（顺带验证全角字符的扫描口径） */
const BODY = "月光落在檐上，月光也落在井里。";
const REPLACED = "星光落在檐上，星光也落在井里。";

test.describe("编辑器 · 查找替换", () => {
  test("@journey @area:editor Ctrl+F 打开查找 → 命中计数 → 下一个 → Ctrl+H 替换 / 全部替换 → 正文落库", async ({
    novel,
  }) => {
    await test.step("建书并写下含两处「月光」的正文", async () => {
      await createWorkWithChapter(novel, WORK_NAME, BODY);
    });

    const panel = await test.step("Ctrl+F 打开查找面板（先点正文：Mod-f 绑在编辑器 keymap 上）", async () =>
      openFindPanel(novel, "find"),
    );

    await test.step("输入「月光」：计数 1 / 2", async () => {
      await panel.getByRole("textbox", { name: "查找内容" }).fill("月光");
      // 文案口径见 find-panel.ts:503-527：「当前 / 总数」，输入完就报下一处
      await expect(findCount(panel)).toHaveText("1 / 2");
    });

    await test.step("点「下一个」：当前处前进到第 2 处", async () => {
      await panel.getByRole("button", { name: "下一个" }).click();
      await expect(findCount(panel)).toHaveText("2 / 2");
    });

    await test.step("Ctrl+H 展开替换行", async () => {
      // 先把焦点还给正文：Mod-h 绑在 CodeMirror 的 keymap 上（EditorPane/index.tsx:629），
      // 而查找框在 contentDOM 之外，事件不一定经过 keymap
      await editorContent(novel).click();
      await novel.keyboard.press("Control+h");
      await expect(panel.getByRole("textbox", { name: "替换为" })).toBeVisible();
      // 展开箭头同步 aria-expanded=true（find-panel.ts:185）
      await expect(panel.getByRole("button", { name: "展开替换" })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    });

    await test.step("替换当前处 → 再全部替换 → 计数「无结果」", async () => {
      await panel.getByRole("textbox", { name: "替换为" }).fill("星光");

      /*
       * 「替换」按钮必须 exact: true：Playwright 的 role name 默认是**子串**匹配，
       * 「展开替换」「全部替换」都会一起命中（实测 strict mode 报 3 个元素）。
       */
      await panel.getByRole("button", { name: "替换", exact: true }).click();
      // 只断不变量：命中总数从 2 降到 1。当前处是第几处取决于光标，
      // 断具体序号等于把「光标语义」焊进用例，一改产品就假红
      await expect
        .poll(async () => parseFindTotal(await findCount(panel).innerText()), {
          message: "替换当前处之后命中总数应从 2 降到 1",
        })
        .toBe(1);

      await panel.getByRole("button", { name: "全部替换" }).click();
      await expect(findCount(panel)).toHaveText("无结果");
    });

    await test.step("落库：正文里「月光」0 处、「星光」2 处（整段逐字比对）", async () => {
      // 必须等 saved：读早了拿到的是防抖前的旧正文
      await waitSaved(novel);
      const bundle = await loadBundle(novel);
      const content = (await chapterContentOf(novel, bundle.chapters[0].id)) ?? "";
      expect(content.match(/月光/g)?.length ?? 0, "「月光」应被全部替换掉").toBe(0);
      expect(content.match(/星光/g)?.length ?? 0, "「星光」应出现 2 处").toBe(2);
      expect(content, "整段正文应与预期逐字一致").toBe(REPLACED);
    });

    await test.step("Esc 关闭面板，且没有顺带退出专注模式", async () => {
      await novel.keyboard.press("Escape");
      await expect(panel).toBeHidden();
      // 面板自己在 scope 里吃掉了 Esc 并 preventDefault（useNovelShortcuts.ts:72 会跳过），
      // 所以这一下不该把专注模式也带走
      await expect(novel.locator(".nv-page")).not.toHaveClass(/is-focus/);
    });
  });
});
