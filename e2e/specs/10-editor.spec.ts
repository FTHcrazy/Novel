/**
 * S2 · 编辑器写作落库（第一条真旅程）
 *
 * 这条用例覆盖的是**至今完全没有自动化**的一段链路：
 *   建书（UI）→ 建章（UI）→ CodeMirror 输入 → 800ms 防抖落库 → 真 sqlite 提交
 *   → 返回书架 → 重新打开作品 → 正文从库里重新读回并渲染
 *
 * 为什么 jsdom 单测替代不了它：`novel-editor.test.ts` 只能测纯函数（字数、段落切分），
 * `EditorPane` 的输入最终要经 `ipcRenderer.invoke('novel-chapter-save')` 落到主进程的
 * better-sqlite3。防抖时序、事务提交、正文懒加载回填、切页后重新装载 —— 每一环都只在
 * 真进程里存在。
 *
 * 断言分三层，任何一层单独通过都不能算过：
 *   ① UI 层：顶栏保存指示器翻到 `saved`（用户看到的「已保存」）
 *   ② 数据层：经**真实 IPC** 回读正文，逐字比对（落库了，不只是内存里）
 *   ③ 往返层：返回书架再重新打开，编辑器重新渲染出同一段文字（读路径也对）
 */
import { expect, test } from "../fixtures/electron-app";

/** 书名带时间戳后缀：避免与模板书籍或上次残留重名，用例可重复执行 */
const WORK_NAME = `E2E 落库校验 ${Date.now().toString().slice(-6)}`;

/** 中文 + 全角标点：顺带验证 IME 式的 insertText 能进入 CodeMirror */
const BODY = "风从窗缝里灌进来，灯芯抖了一下，他把笔搁在未干的墨迹上。";

/** 回读探针的返回形状（evaluate 内部无法引用外部 interface，故在此声明并由用例断言） */
interface PersistProbe {
  found: boolean;
  chapterCount: number;
  exact: boolean;
}

test.describe("编辑器 · 写作落库", () => {
  test("@journey @area:editor 新建作品 → 写下第一章 → 输入 → 落库 → 重开回显", async ({
    novel,
  }) => {
    // 分步：失败时报告直接指出卡在哪个阶段，不用从堆栈反推
    await test.step("建书：书架 → 新建作品 → 书名 → 创建并开写", async () => {
      // 用新手引导锚点定位这颗按钮：页面上「新建作品」有两处（顶栏按钮 + 网格虚线卡），
      // 按名字定位会撞 strict mode。锚点是应用自有、稳定且语义明确的属性。
      await test.step("打开新建作品弹框", async () => {
        await novel.locator('[data-tour-target="shelf-new-work"]').click();
      });

      const dialog = novel.getByRole("dialog");
      await test.step("填书名并进入第 2 步", async () => {
        await dialog.getByPlaceholder("给这本书起个名字").fill(WORK_NAME);
        await dialog.getByRole("button", { name: "下一步" }).click();
      });
      await test.step("创建并开写", async () => {
        await dialog.getByRole("button", { name: "创建并开写" }).click();
        // 弹框关闭有过渡：遮罩还在时点编辑器会被拦截。
        // 等它真的隐藏，等价于用户「等弹框消失再操作」。
        await expect(dialog).toBeHidden();
      });
    });

    // ── ② 建章：空作品进编辑器是空态，必须点「写下第一章」才真有章节可写 ──
    const body = novel.getByTestId("editor-host").locator('[contenteditable="true"]');
    await test.step("建章并输入正文", async () => {
      await novel.getByRole("button", { name: "写下第一章" }).click();

      // CodeMirror 的 contenteditable 由它在 editor-host 内部生成；
      // 只依赖宿主 testid + 标准属性，不锚 `.cm-*` 类名（AGENTS §6.10）
      await expect(body).toBeVisible();
      await body.click();
      await novel.keyboard.type(BODY, { delay: 15 });
    });

    // ── ③ UI 层：防抖 800ms 后顶栏必须翻到 saved（失败态会停在 failed） ──
    await test.step("等待保存指示器翻到已保存", async () => {
      const saveState = novel.getByTestId("editor-save-state");
      await expect(saveState).toHaveAttribute("data-save-state", "saved", {
        timeout: 15_000,
      });
    });

    // ── ④ 数据层：走真实 IPC 回读正文，逐字比对 ──
    // 这是「真的落库了」的硬证据：chapterContent 读的是 novel.db，不是渲染层内存。
    const probe = await test.step("经真实 IPC 回读正文比对", async () => {
      return novel.evaluate(async (text): Promise<PersistProbe> => {
        const scope = window as unknown as {
          electronAPI?: {
            novel?: {
              editorLoad?: (includeContent?: boolean) => Promise<{
                chapters: { id: string; content: string }[];
              }>;
              chapterContent?: (chapterId: string) => Promise<string | null>;
            };
          };
        };
        const api = scope.electronAPI?.novel;
        if (!api?.editorLoad || !api.chapterContent) {
          throw new Error("novel IPC 未暴露，无法回读正文");
        }
        const bundle = await api.editorLoad(true);
        const hit = bundle.chapters.find((chapter) =>
          (chapter.content ?? "").includes(text),
        );
        if (!hit) {
          return { found: false, chapterCount: bundle.chapters.length, exact: false };
        }
        const raw = await api.chapterContent(hit.id);
        return {
          found: true,
          chapterCount: bundle.chapters.length,
          exact: (raw ?? "").trim() === text.trim(),
        };
      }, BODY);
    });

    expect(probe.found, "IPC 回读应能在章节里找到本次输入（找不到 = 没落库）").toBe(true);
    expect(probe.exact, "落库正文应与输入逐字一致（不一致 = 丢字/截断/编码问题）").toBe(
      true,
    );

    // ── ⑤ 往返层：返回书架 → 重新打开作品 → 正文回显 ──
    // 这一段走的是「载入」路径（editorLoad + 正文懒加载），与写入路径互为反向验证。
    await test.step("返回书架并重新打开作品，正文回显", async () => {
      await novel.getByRole("button", { name: "返回书架" }).click();
      const bookCard = novel.getByRole("button", { name: new RegExp(WORK_NAME) });
      await expect(bookCard).toBeVisible();
      await bookCard.click();
      await expect(body).toContainText(BODY);
    });
  });
});
