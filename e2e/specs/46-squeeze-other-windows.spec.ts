/**
 * 另外两个工作面的挤压回归（S09 / S10）。
 *
 * 为什么必须实机：
 * 1. **大纲工作台**是主窗口的第 4 视图（不是独立窗口），工具栏那五档断点写在
 *    `OutlineToolbar/index.scss:117-150`，全部是 `@media (max-width)` —— 响应的是
 *    **真实布局宽度**。jsdom 里媒体查询永远命中同一档，`page.setViewportSize`
 *    对 Electron 的 BrowserWindow 也无效，只有主进程 `win.setSize` 能触发降档。
 * 2. **关系图窗口**是第二个 BrowserWindow（`electron/main.ts:963` minWidth 720），
 *    三栏降档（池子 268→220→184 / 详情卡 320→264→236）同样只在真窗口里生效。
 *    单测能证明「scss 里写了规则」，证明不了「720 宽时三栏真的换了档且画布还能用」。
 *
 * 断言口径（与 45-squeeze 一致，不逐像素比对设计稿）：
 *   ① 每一档的**结构性降档证据**（元素隐藏 / max-width 换值）真的命中；
 *   ② 降档后**动作仍可达**（按钮可见可用、文档无横向滚动条）；
 *   ③ 数据侧仍有真库回读（事件落 novel_outline_events、关系落 novel_links）。
 *
 * ⚠️ 主窗 minWidth 就是 960（`electron/main.ts:457`），所以大纲工具栏的
 * `@media (max-width: 920px)` 与 `(max-width: 860px)` 两档**产品里不可达**。
 * 本用例不断言「五档全命中」，而是在 960 这一档断言 `zoom-reset` 与 `sep`
 * **仍然可见** —— 反过来证明那两档确实没被触发（否则断言会假绿）。
 */
import { expect, test, waitForWindow } from "../fixtures/electron-app";
import { expectNoBlowout } from "../helpers/layout";
import { createWorkWithChapter, loadBundle, seedEntities } from "../helpers/work";
import { noHorizontalOverflow, resizeWindow } from "../helpers/window";

/** `window.electronAPI.outline.projectList()` 的最小探针（真实 IPC） */
interface OutlineProjectListProbe {
  drafts: { id: string; name: string; eventCount: number }[];
  works: { id: string; name: string; eventCount: number }[];
}

/** 读一个大纲工具栏元素的 computed 值（一次 evaluate 取全，避免多轮往返） */
async function toolbarStyle(
  target: import("@playwright/test").Locator,
  props: readonly string[],
): Promise<Record<string, string>> {
  return target.evaluate((element, names) => {
    const style = getComputedStyle(element);
    const out: Record<string, string> = {};
    for (const name of names) out[name] = style.getPropertyValue(name).trim();
    return out;
  }, props as string[]);
}

test.describe("大纲工作台 · 工具栏五档", () => {
  test("@journey @area:outline @squeeze 大纲工具栏逐档降级：1280/1120/1000 三档命中，960 下 920/860 两档不命中", async ({
    novel,
    app,
  }) => {
    await test.step("从书架顶栏进大纲工作台，并新建一个事件", async () => {
      // 入口是 ShelfTopBar 的「大纲工作台」按钮（ShelfTopBar/index.tsx:118）。
      // 用正则而非精确名：antd 图标会往可访问名里掺一个 role=img 的名字。
      await novel.getByRole("button", { name: /大纲工作台/ }).click();
      const toolbar = novel.locator(".ol-toolbar");
      await expect(toolbar).toBeVisible({ timeout: 20_000 });

      // 无草稿时 openDraft() 会现场补一份（project-slice.ts:140），
      // 标题随即从「大纲工作台」变成「未命名大纲」—— 等它落定再继续点
      await expect(novel.locator(".ol-toolbar__title")).toHaveText(/大纲/, {
        timeout: 20_000,
      });

      await novel.getByRole("button", { name: /新事件/ }).click();
    });

    await test.step("落库证据：事件真进了 novel_outline_events（projectList 的 eventCount）", async () => {
      await expect
        .poll(
          async () =>
            novel.evaluate(async () => {
              const api = (
                window as unknown as {
                  electronAPI: { outline: { projectList: () => Promise<OutlineProjectListProbe> } };
                }
              ).electronAPI.outline;
              const list = await api.projectList();
              return list.drafts[0]?.eventCount ?? 0;
            }),
          { message: "点「新事件」后当前草稿的事件数应 ≥ 1", timeout: 20_000 },
        )
        .toBeGreaterThanOrEqual(1);
    });

    /** 四个右侧动作（搜索框 + 事件线轨道 + 一键整理 + 新事件）—— 每档都要可达 */
    const fourActions = () => [
      novel.getByPlaceholder("搜索事件、角色"),
      novel.getByRole("button", { name: /事件线轨道/ }),
      novel.getByRole("button", { name: /一键整理/ }),
      novel.getByRole("button", { name: /新事件/ }),
    ];

    await test.step("1400 宽：>1280，统计文案可见、标题 max-width 260px", async () => {
      const size = await resizeWindow(app, novel, 1400, 860);
      expect(size.width, "1400 宽不该被夹紧").toBe(1400);

      await expect(novel.locator(".ol-toolbar__meta")).toBeVisible({ timeout: 15_000 });
      await expect
        .poll(() => toolbarStyle(novel.locator(".ol-toolbar__title"), ["max-width"]))
        .toEqual({ "max-width": "260px" });
      for (const action of fourActions()) {
        await expect(action).toBeVisible();
        await expect(action).toBeEnabled();
      }
      await expect.poll(() => noHorizontalOverflow(novel)).toBe(true);
    });

    await test.step("1200 宽：≤1280 档命中，统计文案让位（不是被挤掉，是 display:none）", async () => {
      await resizeWindow(app, novel, 1200, 760);
      await expect(novel.locator(".ol-toolbar__meta")).toBeHidden({ timeout: 15_000 });
      // 这一档还没到 1120：标题仍是最宽的 260px，证明刚才隐藏的只是 meta
      await expect
        .poll(() => toolbarStyle(novel.locator(".ol-toolbar__title"), ["max-width"]))
        .toEqual({ "max-width": "260px" });
      for (const action of fourActions()) {
        await expect(action).toBeVisible();
        await expect(action).toBeEnabled();
      }
      await expect.poll(() => noHorizontalOverflow(novel)).toBe(true);
    });

    await test.step("1100 宽：≤1120 档命中，标题收到 160px", async () => {
      await resizeWindow(app, novel, 1100, 720);
      await expect
        .poll(() => toolbarStyle(novel.locator(".ol-toolbar__title"), ["max-width"]), {
          timeout: 15_000,
        })
        .toEqual({ "max-width": "160px" });
      for (const action of fourActions()) {
        await expect(action).toBeVisible();
        await expect(action).toBeEnabled();
      }
      await expect.poll(() => noHorizontalOverflow(novel)).toBe(true);
    });

    await test.step("1000 宽：≤1000 档命中，标题收到 120px", async () => {
      await resizeWindow(app, novel, 1000, 700);
      await expect
        .poll(() => toolbarStyle(novel.locator(".ol-toolbar__title"), ["max-width"]), {
          timeout: 15_000,
        })
        .toEqual({ "max-width": "120px" });
      for (const action of fourActions()) {
        await expect(action).toBeVisible();
        await expect(action).toBeEnabled();
      }
      await expect.poll(() => noHorizontalOverflow(novel)).toBe(true);
    });

    await test.step("960 宽（主窗下限）：120px 保持，920/860 两档不命中（缩放百分比与分隔线仍在）", async () => {
      const size = await resizeWindow(app, novel, 960, 640);
      expect(size.width, "主窗应落在宽度下限").toBe(960);

      await expect
        .poll(() => toolbarStyle(novel.locator(".ol-toolbar__title"), ["max-width"]), {
          timeout: 15_000,
        })
        .toEqual({ "max-width": "120px" });

      /*
       * 这两条是「档位没被误判」的哨兵：
       * `.ol-toolbar__zoom-reset` 在 ≤920 才 display:none、`.ol-toolbar__sep` 在 ≤860
       * 才 display:none（OutlineToolbar/index.scss:136-145）。主窗缩到下限 960 时
       * 它们**必须仍然可见** —— 若哪天有人把断点调宽，这里立刻红。
       */
      await expect(novel.getByRole("button", { name: "重置缩放" })).toBeVisible();
      await expect(novel.locator(".ol-toolbar__sep")).toBeVisible();

      for (const action of fourActions()) {
        await expect(action).toBeVisible();
        await expect(action).toBeEnabled();
      }
      await expect.poll(() => noHorizontalOverflow(novel)).toBe(true);
    });

    await test.step("降档后再按一次四个动作：仍然真的能点（不只是看得见）", async () => {
      // 「一键整理」是幂等的纯整理动作（不造事件、不改标题），拿它当可达性探针
      await novel.getByRole("button", { name: /一键整理/ }).click();
      // 搜索框仍能输入并回显（交互没被 overflow 容器吃掉）
      const search = novel.getByPlaceholder("搜索事件、角色");
      await search.fill("降档后仍可输入");
      await expect(search).toHaveValue("降档后仍可输入");
      await search.fill("");
    });
  });
});

test.describe("关系图窗口 · 720 下限", () => {
  test("@journey @area:relation @squeeze 关系图窗缩到 720：三栏降档、画布仍可用、关系仍能落库", async ({
    novel,
    app,
  }) => {
    await test.step("建书 + 造两个要素，并 reload 让主窗口重新装载 bundle", async () => {
      await createWorkWithChapter(novel, "挤压关系图验证", "关系图挤压用例的正文。");
      const workId = (await loadBundle(novel)).works[0]?.id ?? "";
      expect(workId, "建书后应能拿到 workId").toBeTruthy();
      await seedEntities(novel, workId, ["沈砚", "裴照"]);

      // novel-entity-save 不广播，且编辑器常驻挂载 —— 不整体 reload 主窗口
      // 内存里就没有这两个要素，右侧「N 个要素」也会是 0（见 40-relation 的注释）
      await novel.reload();
      await novel.waitForLoadState("domcontentloaded");
      const card = novel.getByRole("button", { name: /挤压关系图验证/ });
      await expect(card).toBeVisible({ timeout: 30_000 });
      await card.click();
      await expect(
        novel.getByTestId("editor-host").locator('[contenteditable="true"]'),
      ).toBeVisible();
    });

    await test.step("从工具箱进人物关系网络（真实第二个窗口）", async () => {
      // 右栏默认折叠，header 里的按钮会被编辑器标题压住而点不动 —— 先展开
      const reopen = novel.getByRole("button", { name: /展开面板/ });
      if (await reopen.isVisible().catch(() => false)) await reopen.click();
      await novel.getByRole("button", { name: "工具" }).click();
      await novel.getByRole("button", { name: /人物关系网络/ }).click();
    });

    const relation = await waitForWindow(app, "relation");

    await test.step("首开即绑上下文：池子里出现两个要素", async () => {
      await expect(relation.getByText("沈砚", { exact: true })).toBeVisible({
        timeout: 25_000,
      });
      await expect(relation.getByText("裴照", { exact: true })).toBeVisible();
    });

    await test.step("只把一个要素放上图：让「另有 N 个在池子里」这句提示真的渲染出来", async () => {
      // 池子行尾按钮 aria-label 带书名号（PoolRow/index.tsx:77），精确点它
      await relation.getByRole("button", { name: "把「沈砚」放到画布上" }).click();
      // 提示的渲染条件是 poolCount > 0（RelationCanvas/index.tsx:418-425）：
      // 留一个在池子里，这句才在 DOM 里，后面的「≤960 隐藏」才不是空断言
      await expect(relation.locator(".rel-canvas__pool-hint")).toBeVisible({
        timeout: 20_000,
      });
      await expect(relation.locator(".rel-canvas__stats")).toContainText("另有");
    });

    await test.step("缩到窗口下限 720×600：回读真实生效尺寸", async () => {
      const size = await resizeWindow(app, relation, 720, 600);
      expect(size.width, "关系图窗应落在 720 宽度下限").toBe(720);
      expect(size.height, "关系图窗应落在 600 高度下限").toBe(600);
    });

    await test.step("→820 档：池子收到 184px，标题行改竖排（计数不把标题挤出去）", async () => {
      // T3 `.rel-pool` / `.rel-pool__title`（EntityPool/index.scss:161-177）
      await expect
        .poll(
          () =>
            relation
              .locator(".rel-pool")
              .evaluate((element) => getComputedStyle(element).width),
          { message: "720 宽下 .rel-pool 应命中 ≤820 档（184px）", timeout: 15_000 },
        )
        .toBe("184px");

      await expect
        .poll(() =>
          relation
            .locator(".rel-pool__title")
            .evaluate((element) => getComputedStyle(element).flexDirection),
        )
        .toBe("column");
    });

    await test.step("→960 档：画布工具栏里那句可省略的提示让位", async () => {
      // T3 `.rel-canvas__pool-hint`（RelationCanvas/index.scss:72-75：≤960 display:none）
      await expect(relation.locator(".rel-canvas__pool-hint")).toBeHidden({
        timeout: 15_000,
      });
      // 统计条本身与缩放动作仍在（降档只砍提示，不砍信息与操作）
      await expect(relation.locator(".rel-canvas__stats")).toBeVisible();
      await expect(relation.getByRole("button", { name: "缩小" })).toBeVisible();
      await expect(relation.getByRole("button", { name: "放大" })).toBeVisible();
    });

    await test.step("点池子里的要素：详情卡挂载并命中 ≤800 档（236px）", async () => {
      const row = relation.locator("[data-pool-row]").filter({ hasText: "沈砚" });
      await expect(row).toHaveCount(1);
      await row.click();

      const card = relation.locator(".rel-card");
      // T3 `.rel-card`（NodeDetailCard/index.scss:222-236：≤960 → 264px、≤800 → 236px）
      await expect(card).toBeVisible({ timeout: 15_000 });
      await expect
        .poll(
          () => card.evaluate((element) => getComputedStyle(element).width),
          { message: "≤800 档详情卡宽度应是 236px", timeout: 15_000 },
        )
        .toBe("236px");
      // 「可读」的可观测口径：卡片里能读到要素名与它的标题
      await expect(card.getByText("沈砚")).toBeVisible();

      await expectNoBlowout(relation, [
        ["左侧要素池", relation.locator(".rel-pool")],
        // T3 `.rel-canvas__actions`（RelationCanvas/index.tsx:428：缩放/适应/导出那片动作区）
        ["画布动作区", relation.locator(".rel-canvas__actions")],
        ["节点详情卡", card],
      ]);
    });

    await test.step("画布仍可用：真关系从关系图窗口提交并落 novel_links", async () => {
      const committed = await relation.evaluate(async () => {
        const api = (
          window as unknown as {
            electronAPI: {
              novel: {
                editorLoad: (includeContent?: boolean) => Promise<{
                  works: { id: string }[];
                  entities: { id: string; name: string }[];
                  links: unknown[];
                }>;
                graphCommit: (request: unknown) => Promise<{
                  ok: boolean;
                  message?: string;
                }>;
              };
            };
          }
        ).electronAPI.novel;
        const bundle = await api.editorLoad(false);
        const from = bundle.entities.find((entity) => entity.name === "沈砚");
        const to = bundle.entities.find((entity) => entity.name === "裴照");
        if (!from || !to) throw new Error("关系图窗口读不到两个要素");
        const result = await api.graphCommit({
          workId: bundle.works[0]?.id ?? "",
          expectedRev: 0,
          addLinks: [
            {
              id: `e2e-link-squeeze-${Date.now()}`,
              fromType: "entity",
              fromId: from.id,
              toType: "entity",
              toId: to.id,
              relation: "同窗",
            },
          ],
        });
        const after = await api.editorLoad(false);
        return { ok: result.ok, message: result.message ?? "", links: after.links.length };
      });

      expect(committed.ok, `关系提交应成功：${committed.message}`).toBe(true);
      expect(committed.links, "库里应真的有这条关系（不是只改了内存）").toBe(1);
    });
  });
});
