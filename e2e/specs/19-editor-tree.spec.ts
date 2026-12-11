/**
 * S08 · 200 章：章节树虚拟滚动可用 + 跳章后当前章 scrollIntoView 定位
 *（`chapter-tree-200-scroll`）。
 *
 * 为什么必须实机：`ChapterTree` 用 Virtuoso 渲染（overscan = 12，
 * ChapterTree/index.tsx:668-720），jsdom 里 Virtuoso 几乎不产出任何行，
 * 「200 章会不会把 DOM 撑爆 / 滚不滚得到底 / 跳章后目标行有没有进视口」
 * 这三件事在单测里全是盲区。
 *
 * 顺带锁住一条容易被忽略的产品口径：**章节树行标题必须省略号收口**，
 * 不能被超长章名把整栏撑宽（`.nv-chapter__title` 的 ellipsis 断在
 * ChapterTreeItem/index.scss:201-207）。这也是 layout helper 的首个真实调用方。
 *
 * 拖拽重排（`drag-sort-kanban`）是同一份文件里的第二条用例：章节树与卷头用的是
 * `@dnd-kit` 的 PointerSensor（distance: 6，见 ChapterTree/index.tsx:581-583），
 * 它没有 KeyboardSensor，所以只能走真指针手势 —— 这一类手势在 jsdom 里完全不存在。
 */
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../fixtures/electron-app";
import { editorRoot } from "../helpers/editor";
import { expectClippedText, expectNoBlowout } from "../helpers/layout";
import {
  addChapters,
  chapterContentOf,
  createWorkWithChapter,
  loadBundle,
  reloadAndOpenWork,
  type SeedChapter,
} from "../helpers/work";

const WORK_NAME = `两百章 ${Date.now().toString().slice(-6)}`;

/** 首章之外的批量章数（含首章共 200 章） */
const BATCH_COUNT = 199;
const LAST_TITLE = "批量章节 199";
const JUMP_TITLE = "批量章节 150";
/** 搜索前缀：命中 190–199 共 10 行 */
const BATCH_PREFIX = "批量章节 19";

/**
 * 第 175 章换成一个「产品允许范围内够长」的章名（maxLength = 60，
 * ChapterTreeItem/index.tsx:181），用来验行标题的省略号收口。
 * 刻意不含阿拉伯数字：否则会污染 BATCH_PREFIX 的匹配集合。
 */
const LONG_TITLE = "很长很长的章节标题用来验证省略号收口不会把章节栏撑宽的一章";

function batchChapters(): SeedChapter[] {
  return Array.from({ length: BATCH_COUNT }, (_unused, index) => {
    const number = index + 1;
    return {
      title:
        number === 175
          ? LONG_TITLE
          : `批量章节 ${String(number).padStart(3, "0")}`,
      content: `第 ${number} 章的正文。`,
    };
  });
}

/** 章节树里当前被选中的那一行（`aria-selected={active}`，ChapterTreeItem/index.tsx:193） */
function selectedRow(page: Page) {
  return page.getByRole("treeitem", { selected: true });
}

test.describe("编辑器 · 200 章章节树", () => {
  test("@journey @area:editor 200 章：章节树虚拟滚动可用 → 跳章后当前章 scrollIntoView 定位", async ({
    novel,
  }) => {
    await test.step("造 200 章（首章 + 199 章真实 addChapter IPC）并整体 reload", async () => {
      await createWorkWithChapter(novel, WORK_NAME, "第一章的正文。");
      const bundle = await loadBundle(novel);
      await addChapters(novel, bundle.works[0].id, bundle.volumes[0].id, batchChapters());
      await reloadAndOpenWork(novel, WORK_NAME);
    });

    await test.step("虚拟化生效：treeitem 只挂可视区，远少于 200 行", async () => {
      const count = await novel.getByRole("treeitem").count();
      expect(count, "200 章下章节树至少要挂出一行").toBeGreaterThan(0);
      expect(
        count,
        "Virtuoso 只挂可视区 + overscan 12，行数不该接近 200",
      ).toBeLessThan(60);
    });

    await test.step("滚动到底：能看到最后一章", async () => {
      const lastRow = novel.getByRole("treeitem").filter({ hasText: LAST_TITLE });
      // T3 `.nv-tree__list`：Virtuoso 的滚动容器（ChapterTree/index.tsx:670）
      await novel.locator(".nv-tree__list").hover();
      // Virtuoso 的总高是估算值，一次大 delta 未必落到最后一行，
      // 所以轮询补几次滚动（不 sleep：每次轮询的副作用就是再滚一段）
      await expect
        .poll(
          async () => {
            await novel.mouse.wheel(0, 12_000);
            return lastRow.count();
          },
          { message: "章节树滚到底应能看到最后一章", timeout: 20_000 },
        )
        .toBeGreaterThan(0);
      await expect(lastRow).toBeInViewport();
    });

    await test.step("Ctrl+P 跳到「批量章节 150」：编辑器标题与章节树同步定位", async () => {
      await novel.keyboard.press("Control+p");
      const palette = novel.getByRole("dialog", { name: "章节快速跳转" });
      await expect(palette).toBeVisible();
      // 面板搜索框与章节树搜索框同名 aria-label，必须作用域到 dialog
      await palette.getByRole("textbox", { name: "搜索章节" }).fill(JUMP_TITLE);
      await novel.keyboard.press("Enter");
      await expect(palette).toBeHidden();

      // 编辑器标题（Button）单独确认：只靠章节树定位证明不了「正文也换了章」
      await expect(
        editorRoot(novel).getByRole("button", { name: new RegExp(JUMP_TITLE) }),
      ).toBeVisible();

      await expect(selectedRow(novel)).toContainText(JUMP_TITLE);
      // 列表滚动由 activeChapterId 统一驱动（ChapterTree/index.tsx:112-118）：
      // 目标行进视口就是 scrollIntoView 的硬证据
      await expect(selectedRow(novel)).toBeInViewport();
    });

    await test.step("搜索过滤后行数收敛（190–199 这一批）", async () => {
      const search = novel.getByRole("textbox", { name: "搜索章节" });
      await search.fill(BATCH_PREFIX);
      await expect
        .poll(() => novel.getByRole("treeitem").count(), {
          message: "按「批量章节 19」过滤后应只剩 190–199 这 10 行",
        })
        .toBeLessThanOrEqual(11);
    });

    await test.step("超长章名被省略号收口，不撑宽章节栏", async () => {
      const search = novel.getByRole("textbox", { name: "搜索章节" });
      await search.fill(LONG_TITLE.slice(0, 6));
      const row = novel.getByRole("treeitem").filter({ hasText: "很长很长的章节标题" });
      await expect(row).toHaveCount(1);
      // T3 `.nv-chapter__title`：行内标题 span（ChapterTreeItem/index.tsx:249）
      await expectClippedText(
        novel,
        row.locator(".nv-chapter__title"),
        "章节树行标题（超长章名）",
      );
      await expectNoBlowout(novel, [
        ["章节树", novel.locator(".nv-tree")],
        ["正文宿主", novel.getByTestId("editor-host")],
      ]);
    });

    await test.step("落库：200 章都在架、sort 单调、目标章正文可读", async () => {
      const bundle = await loadBundle(novel);
      expect(bundle.chapters.length, "含首章共 200 章").toBe(200);

      const sorts = bundle.chapters.map((chapter) => chapter.sort);
      const ascending = [...sorts].sort((left, right) => left - right);
      expect(sorts, "同一卷内的 sort 应单调不减（顺序没被打乱）").toEqual(ascending);

      const target = bundle.chapters.find((chapter) => chapter.title === JUMP_TITLE);
      expect(target, "库里应有「批量章节 150」").toBeTruthy();
      expect(
        (await chapterContentOf(novel, target?.id ?? "")) ?? "",
        "被跳转的那一章必须有真正文（不是空壳行）",
      ).toContain("第 150 章的正文");
    });
  });
});

/* ─────────────────────────── 拖拽重排（@drag） ─────────────────────────── */

const SORT_WORK_NAME = `拖拽排序 ${Date.now().toString().slice(-6)}`;
/** 四章标题按顺序可辨识：断言的是「谁在谁前面」，不是序号本身 */
const SORT_TITLES = ["排序章 一", "排序章 二", "排序章 三", "排序章 四"] as const;
/** 拖拽最大尝试次数：dnd-kit 的指针手势在无人值守环境偶发丢事件，允许重试手势 */
const DRAG_ATTEMPTS = 3;

/** 按标题定位章节树里的一行 */
function rowByTitle(page: Page, title: string): Locator {
  return page.getByRole("treeitem").filter({ hasText: title });
}

/**
 * 用真指针做一次拖拽手势。
 *
 * 为什么必须分步 move：ChapterTree 只挂 `PointerSensor({ distance: 6 })`
 * （ChapterTree/index.tsx:581-583）—— 位移不足 6px 时传感器根本不激活
 * （那是为了让「点一行选章」不被误判成拖拽）；而 dnd-kit 的碰撞检测每一帧
 * 都要收到 pointermove，直接一步跳到目标是拿不到 `over` 的。
 */
async function pointerDrag(page: Page, from: Locator, to: Locator): Promise<boolean> {
  const source = await from.boundingBox();
  const target = await to.boundingBox();
  if (!source || !target) return false;

  const start = { x: source.x + source.width / 2, y: source.y + source.height / 2 };
  const end = { x: target.x + target.width / 2, y: target.y + target.height / 2 };

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  // 第一步纵向越过 6px 激活阈值，再分步走向目标行中心
  await page.mouse.move(start.x, start.y + 10, { steps: 3 });
  await page.mouse.move(end.x, end.y, { steps: 16 });
  await page.mouse.move(end.x, end.y + 1, { steps: 2 });
  await page.mouse.up();
  return true;
}

/** 等防误触确认框浮出；没浮出返回 null（调用方据此重试手势，不降级断言） */
async function waitReorderModal(page: Page): Promise<Locator | null> {
  const modal = page.getByRole("dialog").filter({ hasText: "确认调整章节顺序" });
  try {
    await expect(modal).toBeVisible({ timeout: 5_000 });
    return modal;
  } catch {
    return null;
  }
}

/**
 * 拖到确认框出现为止（最多 DRAG_ATTEMPTS 次）。
 *
 * ⚠️ 重试的是**手势**，不是断言：最终判据（预览内容 / 落库顺序）一次都不放宽。
 * 三次都拖不出来就抛错中止 —— 明确报「拖拽在本机不可用」并要求看 trace，
 * 不许 `test.skip` 把它变成一条绿色假象。
 */
async function dragUntilModal(
  page: Page,
  fromTitle: string,
  toTitle: string,
): Promise<Locator> {
  for (let attempt = 1; attempt <= DRAG_ATTEMPTS; attempt += 1) {
    const from = rowByTitle(page, fromTitle);
    const to = rowByTitle(page, toTitle);
    await expect(from, `第 ${attempt} 次拖拽前「${fromTitle}」应在列表里`).toHaveCount(1);
    await expect(to, `第 ${attempt} 次拖拽前「${toTitle}」应在列表里`).toHaveCount(1);

    if (!(await pointerDrag(page, from, to))) continue;
    const modal = await waitReorderModal(page);
    if (modal) return modal;
    // 没浮出：把可能的残留选中/浮层清干净，换下一次手势
    await page.mouse.move(0, 0);
  }
  throw new Error(
    `拖拽「${fromTitle}」→「${toTitle}」连续 ${DRAG_ATTEMPTS} 次都没有唤出防误触确认框。` +
      `这是 dnd-kit 指针手势在本机环境下的不稳定，不是用例降级 —— 请先看 trace 与截图。`,
  );
}

test.describe("编辑器 · 拖拽排序", () => {
  test("@journey @area:editor @drag 拖拽章节重排：防误触预览 → 取消不落库 → 确认后 sort 真落库", async ({
    novel,
  }) => {
    await test.step("造 4 章（标题可辨识）并整体 reload 让章节树看见它们", async () => {
      await createWorkWithChapter(novel, SORT_WORK_NAME, "首章正文。");
      const bundle = await loadBundle(novel);
      await addChapters(
        novel,
        bundle.works[0].id,
        bundle.volumes[0].id,
        SORT_TITLES.map((title) => ({ title, content: `${title}的正文。` })),
      );
      await reloadAndOpenWork(novel, SORT_WORK_NAME);
    });

    /** 库里这四章的真实顺序（按 sort 排完再取标题）—— 判据一律落在这上面 */
    const storedOrder = (): Promise<string[]> =>
      novel.evaluate(async (prefix) => {
        const api = (
          window as unknown as {
            electronAPI: {
              novel: {
                editorLoad: (includeContent?: boolean) => Promise<{
                  chapters: { title: string; sort: number }[];
                }>;
              };
            };
          }
        ).electronAPI.novel;
        const bundle = await api.editorLoad(false);
        return [...bundle.chapters]
          .sort((left, right) => left.sort - right.sort)
          .map((chapter) => chapter.title)
          .filter((title) => title.startsWith(prefix));
      }, "排序章 ");

    let modal!: Locator;

    await test.step("拖「排序章 三」到「排序章 一」上：浮出确认框，并列出序号变更", async () => {
      modal = await dragUntilModal(novel, SORT_TITLES[2], SORT_TITLES[0]);
      // 预览必须点名被移动的那一章，并说明影响几处（ReorderConfirmModal 的正文）
      await expect(modal.getByText(SORT_TITLES[2])).toBeVisible();
      await expect(
        modal.getByText(/本次拖拽将影响以下\s*\d+\s*处序号/),
      ).toBeVisible();
    });

    await test.step("取消：预览作废，库里顺序一个都没动", async () => {
      await modal.getByRole("button", { name: "取消", exact: true }).click();
      await expect(modal).toBeHidden({ timeout: 15_000 });

      expect(
        await storedOrder(),
        "点了取消还落库 = 防误触是假的（这条是 R9 的核心承诺）",
      ).toEqual([...SORT_TITLES]);
    });

    await test.step("再拖一次并确认调整：sort 真的落库（三排到一前面）", async () => {
      modal = await dragUntilModal(novel, SORT_TITLES[2], SORT_TITLES[0]);
      await modal.getByRole("button", { name: "确认调整", exact: true }).click();
      // 确认后立刻有 toast（applyReorder 里的 showToast），先抓它再等落库
      await expect(novel.getByText("章节顺序已更新")).toBeVisible({ timeout: 15_000 });
      await expect(modal).toBeHidden({ timeout: 15_000 });

      // 落库是异步的（saveChapterOrder 是 void 调用），用轮询等它到位
      await expect
        .poll(storedOrder, {
          message:
            "确认后库里顺序应是「三 → 一 → 二 → 四」（moveItemBefore 语义：挪到目标之前）",
          timeout: 20_000,
        })
        .toEqual([SORT_TITLES[2], SORT_TITLES[0], SORT_TITLES[1], SORT_TITLES[3]]);
    });

    await test.step("UI 也真的换了位：三那一行的纵向位置在一之上，且正文未被搬动", async () => {
      const third = await rowByTitle(novel, SORT_TITLES[2]).boundingBox();
      const first = await rowByTitle(novel, SORT_TITLES[0]).boundingBox();
      expect(third, "「排序章 三」应仍在可视区").toBeTruthy();
      expect(first, "「排序章 一」应仍在可视区").toBeTruthy();
      expect(
        (third?.y ?? 0) < (first?.y ?? 0),
        "重排后「排序章 三」应排在「排序章 一」上面（列表顺序 = 库顺序）",
      ).toBe(true);

      // 顺序变了，内容不该跟着串：随机取一章回读正文，仍是它自己的那一句
      const ids = await novel.evaluate(async () => {
        const api = (
          window as unknown as {
            electronAPI: {
              novel: {
                editorLoad: (includeContent?: boolean) => Promise<{
                  chapters: { id: string; title: string; sort: number }[];
                }>;
              };
            };
          }
        ).electronAPI.novel;
        const bundle = await api.editorLoad(false);
        return [...bundle.chapters]
          .sort((left, right) => left.sort - right.sort)
          .filter((chapter) => chapter.title.startsWith("排序章 "))
          .map((chapter) => ({ id: chapter.id, title: chapter.title }));
      });
      expect(ids.length, "应能找到四章排序章").toBe(4);
      expect(
        (await chapterContentOf(novel, ids[0].id)) ?? "",
        `重排只改 sort：第一章现在是「${ids[0].title}」，正文必须还是它自己的`,
      ).toContain(`${ids[0].title}的正文。`);
    });
  });
});
