/**
 * 小屏挤压回归（真实窗口 resize）——三个 P0 挤压面。
 *
 * 为什么只有实机测得到：媒体查询 / 容器查询响应**真实布局宽度**，
 * jsdom 里永远命中同一档；page.setViewportSize 对 Electron 无效。
 * 这里用 resizeWindow 走主进程 win.setSize，让真实的 BrowserWindow
 * 被缩到各窗口的尺寸下限（960×640 / 380×480），验证三件事：
 *
 * ① 编辑器：容器查询五档降档后纸面仍可写、正文照常落库（主战场不能挤坏）；
 * ② 书架：顶栏在 1240/1080 两档降级后，所有入口仍可达、不撑出横向滚动条；
 * ③ 行囊：380–880 条幅三档临界值切换（wide≥760 / narrow<600），窄档
 *   次要工具收进「更多」、核心模块不折叠、「保存」这条底线仍可达
 *   （pack-config 的纯函数单测覆盖不了 contentWidth 的临界抖动，spec FR-12 修过）。
 *
 * 挤压断言的口径：不逐像素比对设计稿，只断「降档后动作可达 + 布局不撑破」
 * ——前者来自 scss 里的结构性降档（元素隐藏 / 收进菜单），后者来自文档级
 * 横向溢出探针。
 */
import { expect, test } from "../fixtures/electron-app";
import { waitForWindow } from "../fixtures/electron-app";
import { createWorkWithChapter, loadBundle } from "../helpers/work";
import { noHorizontalOverflow, resizeWindow } from "../helpers/window";

/* ─────────────────────────── 编辑器 ─────────────────────────── */

test("@journey @area:editor 主窗缩到 960×640：纸面容器查询降档，正文仍可打字落库", async ({
  novel,
  app,
}) => {
  await test.step("建书并写下第一章（默认 1200×760）", async () => {
    await createWorkWithChapter(novel, "挤压编辑器验证", "缩窗前的正文。");
  });

  /** 读纸面容器查询命中的档位变量 + 编辑器宿主真实宽度 */
  const readPaper = () =>
    novel.evaluate(() => {
      const paper = document.querySelector<HTMLElement>(".nv-editor__paper");
      const host = document.querySelector<HTMLElement>(
        '[data-testid="editor-host"]',
      );
      if (!paper || !host) throw new Error("纸面/编辑器宿主不存在");
      const cs = getComputedStyle(paper);
      return {
        hostWidth: host.clientWidth,
        widthVar: cs.getPropertyValue("--nv-paper-width").trim(),
        gutterVar: cs.getPropertyValue("--nv-paper-gutter").trim(),
      };
    });

  await test.step("缩到主窗下限 960×640，等容器查询收敛到 ≤760 档", async () => {
    const size = await resizeWindow(app, novel, 960, 640);
    // 主窗 minWidth 就是 960：确认真的缩到底了
    expect(size.width, "主窗应落在宽度下限").toBe(960);

    // ≤760 档的纸面宽度是 100%（任何 >760 档都是 em 值）。
    // hostWidth < 760 保证命中的就是这一档；gutter 有 16px/10px 两档，
    // 由后续断言按实测宽度对表。
    await expect
      .poll(async () => (await readPaper()).hostWidth, { timeout: 15_000 })
      .toBeLessThan(760);
    await expect
      .poll(async () => (await readPaper()).widthVar, { timeout: 15_000 })
      .toBe("100%");
  });

  await test.step("降档后 gutter 与实测宽度对表（520 是两档分界）", async () => {
    const p = await readPaper();
    expect(p.widthVar, "窄容器档纸面应通栏").toBe("100%");
    expect(
      p.gutterVar,
      `容器宽 ${p.hostWidth}px 的 gutter 应命中对应档`,
    ).toBe(p.hostWidth <= 520 ? "10px" : "16px");
  });

  await test.step("挤到最窄也要能写下：输入 → 防抖落库 → IPC 逐字回读", async () => {
    const editor = novel
      .getByTestId("editor-host")
      .locator('[contenteditable="true"]');
    await expect(editor).toBeVisible();
    await editor.click();
    await novel.keyboard.type("挤到 960 也要能写下的一句话。", { delay: 12 });
    await expect(novel.getByTestId("editor-save-state")).toHaveAttribute(
      "data-save-state",
      "saved",
      { timeout: 15_000 },
    );

    // 落库硬证据：chapterContent 读的是 novel.db（与 10-editor 同口径）
    const saved = await novel.evaluate(async () => {
      const api = (window as unknown as {
        electronAPI: {
          novel: {
            editorLoad: (c?: boolean) => Promise<{
              chapters: { id: string; title: string }[];
            }>;
            chapterContent: (id: string) => Promise<string | null>;
          };
        };
      }).electronAPI.novel;
      const bundle = await api.editorLoad(false);
      const chapter = bundle.chapters[0];
      if (!chapter) throw new Error("bundle 里没有章节");
      return api.chapterContent(chapter.id);
    });
    expect(saved ?? "", "缩窗后打的字必须真的落库").toContain(
      "挤到 960 也要能写下的一句话。",
    );
  });

  await test.step("布局没被撑破：文档无横向滚动条", async () => {
    await expect
      .poll(() => noHorizontalOverflow(novel), { timeout: 10_000 })
      .toBe(true);
  });
});

/* ─────────────────────────── 书架顶栏 ─────────────────────────── */

test("@journey @area:shelf 主窗缩到 960×640：顶栏降两档，入口全部仍可达", async ({
  novel,
  app,
}) => {
  await test.step("建一本书（保证书架有内容，且测试起点在书架）", async () => {
    await createWorkWithChapter(novel, "挤压书架验证", "书架书的正文。");
    await novel.getByRole("button", { name: "返回书架" }).click();
  });

  await test.step("缩到主窗下限 960×640", async () => {
    const size = await resizeWindow(app, novel, 960, 640);
    expect(size.width, "主窗应落在宽度下限").toBe(960);
    expect(size.height, "主窗应落在高度下限").toBe(640);
  });

  await test.step("≤1080 档：状态语让位（__meta 隐藏）", async () => {
    // 「本地优先 · 全部数据存本机」在 1080 以下 display:none，是降档的硬证据
    await expect(novel.locator(".bs-topbar__meta")).toBeHidden({
      timeout: 15_000,
    });
  });

  await test.step("≤1080 档：搜索框收到 156px（scss 硬值）", async () => {
    await expect
      .poll(() =>
        novel
          .locator(".bs-topbar__search")
          .evaluate((el) => getComputedStyle(el).width),
      )
      .toBe("156px");
  });

  await test.step("三个主入口按钮全部仍可见可点", async () => {
    for (const cls of [
      "bs-topbar__global-setting",
      "bs-topbar__outline",
      "bs-topbar__import",
    ]) {
      const button = novel.locator(`.${cls}`);
      await expect(button, `${cls} 在最窄档必须仍可达`).toBeVisible();
      await expect(button).toBeEnabled();
    }
  });

  await test.step("布局没被撑破：书架无横向滚动条", async () => {
    await expect
      .poll(() => noHorizontalOverflow(novel), { timeout: 10_000 })
      .toBe(true);
  });
});

/* ─────────────────────────── 行囊三档 ─────────────────────────── */

test("@journey @area:pack 行囊条幅 380–880：三档临界切换，核心底线不被收走", async ({
  novel,
  app,
}) => {
  await test.step("建书并从渲染层发 pack-window-open（与 ⋯→行囊 同通道）", async () => {
    await createWorkWithChapter(novel, "挤压行囊验证", "行囊书的正文。");
    const workId = (await loadBundle(novel)).works[0]?.id ?? "";
    await novel.evaluate((id) => {
      const scope = window as unknown as {
        electronAPI?: { send?: (channel: string, payload: unknown) => void };
      };
      scope.electronAPI?.send?.("pack-window-open", { workId: id, chapterId: "" });
    }, workId);
  });

  const pack = await waitForWindow(app, "pack");
  await expect(pack.locator('[aria-label="行囊"]')).toBeVisible({
    timeout: 20_000,
  });

  /*
   * 行囊是双形态（spec v1.3）：台账 = 默认形态（记账界面，没有 PackHeader），
   * 进阶 = 分区仪表盘（compact/tier 那套降档只在它身上）。
   * 所以宽档的代表动作是**点「进阶」radio** —— 形态 ↔ 条幅联动（FR-11）会
   * 把窗口自己展开到 720（比硬 setSize(880) 更真实，还不吃 maxWidth
   * 「工作区一半」的机器差异）。窄档再用 setSize 往下压。
   */
  await test.step("切「进阶」：条幅联动展开到 720，仪表盘工具平铺、无「更多」", async () => {
    await pack.getByText("进阶", { exact: true }).click();
    // mid 档（600–759）：compact=false → 工具平铺。
    // 这一步同时是「档位冻结」缺陷的回归哨兵：useElementWidth 曾把
    // observer 留在已卸载的台账 body 上，进阶后档位永远停在切之前那一拍
    // （708px 宽仍判 narrow）—— 修复前这条红在 help=0 / more=1。
    await expect(pack.locator('[title="帮助中心"]')).toBeVisible({
      timeout: 15_000,
    });
    await expect(pack.locator('[title="更多"]')).toHaveCount(0);
  });

  await test.step("压到临界以下 599：窄档，次要工具收进「更多」", async () => {
    // 599 < PACK_WINDOW_BREAKPOINTS.narrow(600)：宽档按钮必须消失，
    // 「更多」必须出现 —— contentWidth 由 ResizeObserver 实测，重试窗口吸收抖动
    await resizeWindow(app, pack, 599, 560);
    await expect(pack.locator('[title="更多"]')).toBeVisible({ timeout: 15_000 });
    await expect(pack.locator('[title="帮助中心"]')).toHaveCount(0);
  });

  await test.step("窄档下「更多」菜单展开可达：量纲 / 模块管理都在里面", async () => {
    await pack.locator('[title="更多"]').click();
    const menu = pack.locator(".cpk-dropdown");
    await expect(menu).toBeVisible();
    await expect(menu.getByText(/量纲设置/)).toBeVisible();
    await expect(menu.getByText(/模块管理/)).toBeVisible();
    /*
     * 不能按 Escape 收菜单：行囊窗口的 Esc 语义是「关窗」（index.tsx 的
     * 分层 Esc 链——没有弹窗开着时就 requestClose）。这是产品语义，
     * 不是缺陷。再点一次触发钮走 antd Dropdown 的 toggle 收起。
     */
    await pack.locator('[title="更多"]').click();
    await expect(menu).toBeHidden();
  });

  await test.step("下沿 380×480（窗口下限）：核心模块不折叠，「保存」仍可达", async () => {
    const size = await resizeWindow(app, pack, 380, 480);
    expect(size.width, "行囊应落在条幅宽度下限").toBe(380);

    // CORE_PACK_MODULE_KEYS（summary/attributes/realm）在窄档强制常驻：
    // 「总属性汇总」是第一块，它在 = 核心底线在
    await expect(pack.getByText("总属性汇总", { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    // 保存按钮是条幅的底线操作：再窄也要看得见、点得到。
    // 干净态下它是 disabled（没有未保存改动不许点）—— 这正是它的正确状态，
    // 所以只断「可达」，不断「enabled」。
    const saveButton = pack.getByRole("button", { name: /^保存/ });
    await expect(saveButton).toBeVisible();
    await expect(saveButton).toBeInViewport();
  });
});
