/**
 * E2E 造数据 helper。
 *
 * 纪律（AGENTS §6.10）：造数据允许走真实 IPC（跳过点击省时间），
 * 但**判定必须落在 UI 呈现或数据库回读上**，不在造数据那一侧自证。
 */
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";

export interface NovelBundleProbe {
  works: { id: string; name: string }[];
  volumes: { id: string; workId: string; sort: number; name: string }[];
  chapters: {
    id: string;
    workId: string;
    volumeId: string | null;
    sort: number;
    title: string;
  }[];
  entities: { id: string; workId: string; name: string; type: string }[];
}

/** 从渲染层拿 IPC 句柄（只声明本 helper 用到的面） */
export function novelApi(page: Page) {
  return page.evaluate(() => {
    const api = (window as unknown as { electronAPI?: { novel?: unknown } })
      .electronAPI?.novel;
    if (!api) throw new Error("novel IPC 未暴露");
    return Boolean(api);
  });
}

/**
 * 建书（两步弹框）→ 写下第一章 → 写入正文 → 等落库。
 *
 * `body === ""` 时表示「只要一章空正文」：不键入、也就不等 `saved` ——
 * 编辑器初始 `saveState` 是 `idle`，没有任何输入就不会有防抖落库，
 * 硬等 `saved` 会一直等到超时（这是调用方要的语义，不是缺陷）。
 */
export async function createWorkWithChapter(
  page: Page,
  name: string,
  body: string,
): Promise<void> {
  await page.locator('[data-tour-target="shelf-new-work"]').click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder("给这本书起个名字").fill(name);
  await dialog.getByRole("button", { name: "下一步" }).click();
  await dialog.getByRole("button", { name: "创建并开写" }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: "写下第一章" }).click();
  const editor = page
    .getByTestId("editor-host")
    .locator('[contenteditable="true"]');
  await expect(editor).toBeVisible();
  if (!body) return;
  await editor.click();
  await page.keyboard.type(body, { delay: 12 });
  await expect(page.getByTestId("editor-save-state")).toHaveAttribute(
    "data-save-state",
    "saved",
    { timeout: 15_000 },
  );
}

/** editorLoad 的最小探针（真实 IPC 回读） */
export async function loadBundle(page: Page): Promise<NovelBundleProbe> {
  return page.evaluate(async () => {
    const api = (window as unknown as {
      electronAPI: { novel: { editorLoad: (c?: boolean) => Promise<NovelBundleProbe> } };
    }).electronAPI.novel;
    return api.editorLoad(false);
  });
}

/** 造两个人物实体（走真实 IPC saveEntity），返回 id */
export async function seedEntities(
  page: Page,
  workId: string,
  names: string[],
): Promise<string[]> {
  return page.evaluate(
    async ({ workId, names }) => {
      const api = (window as unknown as {
        electronAPI: {
          novel: { saveEntity: (entity: unknown) => Promise<boolean> };
        };
      }).electronAPI.novel;
      const ids: string[] = [];
      for (let i = 0; i < names.length; i += 1) {
        const id = `e2e-ent-${Date.now()}-${i}`;
        await api.saveEntity({
          id,
          workId,
          type: "character",
          name: names[i],
          aliases: [],
          summary: "",
          content: "",
          fields: {},
          sort: i + 1,
        });
        ids.push(id);
      }
      return ids;
    },
    { workId, names },
  );
}

/* ───────────── 批量造章 / 开书 / 回读（U1 扩展） ───────────── */

/** 批量造的章节描述：`content` 省略即空正文，`volumeId` 省略即落在传入的卷 */
export interface SeedChapter {
  title: string;
  content?: string;
  volumeId?: string;
}

/** 今日聚合（novel-usage-today 的返回形状，唯一事实源在 src/shared/types/electron.d.ts） */
export interface UsageTodayProbe {
  todayWords: number;
  saveCount: number;
  streakDays: number;
}

/**
 * 批量造章（真实 `addChapter` IPC，一条一条按卷内最大 sort 递增）。
 *
 * 为什么允许走 IPC 而不是点「新建章节」：200 章点不动（见 S08），而且造数据
 * 本身不是被测对象 —— 被测的是「章节树在新数据下的行为」。判定仍一律落在
 * UI 或库回读上，不在造数据这一侧自证。
 *
 * ⚠️ `addChapter` **不广播**（与 `novel-entity-save` 同性质），造完必须整体
 * reload 才能让主窗口看见 —— 用 `reloadAndOpenWork`。
 */
export async function addChapters(
  page: Page,
  workId: string,
  volumeId: string,
  items: readonly SeedChapter[],
): Promise<string[]> {
  return page.evaluate(
    async ({ workId, volumeId, items }) => {
      const api = (window as unknown as {
        electronAPI: {
          novel: {
            editorLoad: (includeContent?: boolean) => Promise<{
              chapters: { id: string; volumeId: string | null; sort: number }[];
            }>;
            addChapter: (chapter: unknown) => Promise<boolean>;
          };
        };
      }).electronAPI.novel;

      const bundle = await api.editorLoad(false);
      // 与产品同一口径：新章的 sort 取「同卷最大 sort + 1」（删除过章节后
      // length + 1 会撞号，见 useNovelChapterActions 的 createChapter）
      let nextSort =
        bundle.chapters
          .filter((chapter) => chapter.volumeId === volumeId)
          .reduce((max, chapter) => Math.max(max, chapter.sort), 0) + 1;

      const now = Date.now();
      const ids: string[] = [];
      for (const [index, item] of items.entries()) {
        const content = item.content ?? "";
        // 造数据用的字数：非空白字符数（产品口径见 src/shared/novel/word-count.ts）。
        // 这里不算「被测逻辑」，只是让章节树/状态条有合理的字数可显示
        const wordCount = content.replace(/\s/g, "").length;
        const id = `e2e-ch-${now}-${index}`;
        await api.addChapter({
          id,
          workId,
          volumeId: item.volumeId ?? volumeId,
          title: item.title,
          content,
          wordCount,
          status: "draft",
          sort: nextSort,
          updatedAt: now,
        });
        nextSort += 1;
        ids.push(id);
      }
      return ids;
    },
    { workId, volumeId, items },
  );
}

/** 正则转义：书名/章名含中文与数字，仍按字面量匹配，别让它们变成元字符 */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 书架上定位某本作品卡（真按钮，可访问名就是书名） */
export function workCard(page: Page, workName: string): Locator {
  return page.getByRole("button", { name: new RegExp(escapeRegExp(workName)) });
}

/**
 * 从书架点开指定作品并等正文宿主就绪（**不负责 reload**）。
 *
 * 重启后 / 造完数据 reload 后用。前置条件：当前在书架主页。
 */
export async function openWorkFromShelf(
  page: Page,
  workName: string,
): Promise<void> {
  const card = workCard(page, workName);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.click();
  await expect(
    page.getByTestId("editor-host").locator('[contenteditable="true"]'),
  ).toBeVisible();
}

/**
 * 造完数据后整体 reload，再重开作品（语义抄 40-relation.spec.ts:104-123）。
 *
 * **为什么必须 reload**：编辑器是**常驻挂载**的，`addChapter` / `novel-entity-save`
 * 这类单次落库通道**不广播**（广播只给恢复流程的 `novel-data-replaced`），
 * 所以「返回书架 → 再打开同一本书」不会重拉 bundle —— 新造的章节在内存里
 * 根本不存在，章节树自然看不见。只有整体 reload 才会重新走 editor-load。
 */
export async function reloadAndOpenWork(
  page: Page,
  workName: string,
): Promise<void> {
  await page.reload();
  await page.waitForLoadState("domcontentloaded");
  await openWorkFromShelf(page, workName);
}

/** config 表回读（`novel_editor_settings` / `novel_sensitive_config` …）：真实 IPC */
export async function configGet(page: Page, key: string): Promise<string | null> {
  return page.evaluate((configKey) => {
    const api = (window as unknown as {
      electronAPI: { novel: { configGet: (k: string) => Promise<string | null> } };
    }).electronAPI.novel;
    return api.configGet(configKey);
  }, key);
}

/** 今日聚合（`novel-usage-today`）：主进程按 usage_log 的 chapter_save delta 求和 */
export async function usageToday(page: Page): Promise<UsageTodayProbe> {
  return page.evaluate(() => {
    const api = (window as unknown as {
      electronAPI: {
        novel: {
          usageToday: () => Promise<UsageTodayProbe>;
        };
      };
    }).electronAPI.novel;
    return api.usageToday();
  });
}

/** 单章正文回读（`chapterContent`）：读的是 novel.db，不是渲染层内存 */
export async function chapterContentOf(
  page: Page,
  chapterId: string,
): Promise<string | null> {
  return page.evaluate((id) => {
    const api = (window as unknown as {
      electronAPI: { novel: { chapterContent: (x: string) => Promise<string | null> } };
    }).electronAPI.novel;
    return api.chapterContent(id);
  }, chapterId);
}
