/**
 * useNovelData 要素增量测试：`novel-entities-changed.restored` 必须按 id upsert。
 *
 * 钉三件在真机上会「静默看起来没生效」的事：
 * ① 大纲把角色写进作品、或之后在大纲改了名字，作品页必须**覆盖**同 id 的卡，
 *    只补「内存里没有的 id」会让作品页永远停在旧名字；
 * ② 绑定作品时作者往往还停在大纲页 / 书架（当前书不是那一本），要素增量不能
 *    按当前作品过滤，否则库里有、切回作品看不到；
 * ③ links 没有 workId 归属，仍必须按书过滤（串书会污染派生计数）。
 *
 * 服务层整体 mock（与 link-sync 测试同范式）：只验证 hook 的编排，IPC 归 handler。
 */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NovelBundleDTO, NovelEntityDTO, NovelLinkDTO } from "@/shared/types/electron";

const serviceMocks = vi.hoisted(() => ({
  addChapter: vi.fn(),
  addLink: vi.fn(),
  addSettingCategory: vi.fn(),
  addSettingLevel: vi.fn(),
  batchAddSettingLevels: vi.fn(),
  addVolume: vi.fn(),
  addWork: vi.fn(),
  createNovelId: vi.fn((prefix: string) => `${prefix}-test-${Math.random().toString(36).slice(2, 8)}`),
  fetchChapterSnapshots: vi.fn(),
  fetchChapterContent: vi.fn(),
  fetchChaptersContent: vi.fn(),
  fetchConfigMany: vi.fn(),
  fetchNovelBundle: vi.fn(),
  fetchNovelBundleMeta: vi.fn(),
  fetchSearchBook: vi.fn(async () => []),
  mergeSettingLevel: vi.fn(),
  openEditorSession: vi.fn(),
  patchSettingCategory: vi.fn(),
  patchSettingLevel: vi.fn(),
  removeLink: vi.fn(),
  removeNote: vi.fn(),
  removeOutlineEntry: vi.fn(),
  removeSettingCategory: vi.fn(),
  removeSettingLevel: vi.fn(),
  removeWork: vi.fn(),
  removeChapter: vi.fn(),
  renameChapter: vi.fn(),
  renameVolume: vi.fn(),
  renameWork: vi.fn(),
  resetTemplateBook: vi.fn(),
  saveChapterContent: vi.fn(),
  saveChapterOrder: vi.fn(),
  saveChapterOutline: vi.fn(),
  saveEntity: vi.fn(),
  saveNameFavorites: vi.fn(),
  saveNote: vi.fn(),
  saveOutlineEntry: vi.fn(),
  saveSettingCategoryOrder: vi.fn(),
  saveSettingLevelOrder: vi.fn(),
  saveVolumeOrder: vi.fn(),
  searchAcrossBook: vi.fn(),
  setChapterStatus: vi.fn(),
  splitSettingLevel: vi.fn(),
}));
vi.mock("../services/novel-service", () => serviceMocks);

const { useNovelData } = await import("./useNovelData");

const WORK = "w1";

function makeEntity(overrides: Partial<NovelEntityDTO> = {}): NovelEntityDTO {
  return {
    id: "ol-n-1",
    workId: WORK,
    type: "character",
    name: "林晚",
    aliases: [],
    summary: "主角",
    content: "",
    fields: {},
    sort: 1,
    ...overrides,
  };
}

function makeLink(overrides: Partial<NovelLinkDTO> = {}): NovelLinkDTO {
  return {
    id: "l-old",
    fromType: "character",
    fromId: "e1",
    toType: "location",
    toId: "e2",
    relation: "出身",
    ...overrides,
  };
}

function makeBundle(entities: NovelEntityDTO[] = [makeEntity()]): NovelBundleDTO {
  return {
    works: [{ id: WORK, name: "测试书", createdAt: 1 }],
    volumes: [],
    chapters: [],
    entities,
    links: [makeLink()],
    settings: [],
    notes: [],
    outlineEntries: [],
    recovery: null,
  };
}

let entityHandlers: Array<(...args: unknown[]) => void> = [];

function emitEntities(payload: unknown): void {
  act(() => {
    for (const handler of entityHandlers) handler(payload, undefined);
  });
}

async function renderLoadedBundle(bundle: NovelBundleDTO = makeBundle()) {
  serviceMocks.fetchNovelBundleMeta.mockResolvedValue(bundle);
  serviceMocks.fetchConfigMany.mockResolvedValue({});
  serviceMocks.fetchChapterContent.mockResolvedValue(null);
  serviceMocks.fetchChaptersContent.mockResolvedValue({});
  const { result } = renderHook(() => useNovelData());
  await waitFor(() => expect(result.current.loading).toBe(false));
  return result;
}

beforeEach(() => {
  vi.clearAllMocks();
  entityHandlers = [];
  serviceMocks.openEditorSession.mockResolvedValue(true);
  (window as unknown as { electronAPI?: unknown }).electronAPI = {
    windowAPI: {
      on: vi.fn((name: string, handler: (...args: unknown[]) => void) => {
        if (name === "novel-entities-changed") entityHandlers.push(handler);
      }),
      off: vi.fn((name: string, handler: (...args: unknown[]) => void) => {
        if (name === "novel-entities-changed") {
          entityHandlers = entityHandlers.filter((item) => item !== handler);
        }
      }),
      send: vi.fn(),
      sendTo: vi.fn(),
      setCloseGuard: vi.fn(),
      respondClose: vi.fn(),
    },
    novel: {},
  };
});

afterEach(() => {
  cleanup();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe("要素增量按 id upsert", () => {
  it("同 id 的卡以库为准覆盖（大纲改名后作品页要跟着变）", async () => {
    const result = await renderLoadedBundle();
    emitEntities({
      workId: WORK,
      restored: [makeEntity({ name: "林晚晴" })],
    });
    expect(result.current.entities).toHaveLength(1);
    expect(result.current.entities[0].name).toBe("林晚晴");
  });

  it("内存里没有的卡追加进来（绑定作品时的手建角色）", async () => {
    const result = await renderLoadedBundle();
    emitEntities({
      workId: WORK,
      restored: [makeEntity({ id: "ol-n-2", name: "陆沉" })],
    });
    expect(result.current.entities.map((entity) => entity.id)).toEqual(["ol-n-1", "ol-n-2"]);
  });

  it("当前作品不是推来的那本也先进内存：切到那本书立刻可见，不必重新装载", async () => {
    const result = await renderLoadedBundle();
    const other = makeEntity({ id: "ol-n-3", workId: "w-other", name: "苏晚" });
    emitEntities({ workId: "w-other", restored: [other] });
    // 当前书不串入
    expect(result.current.entities.map((entity) => entity.id)).toEqual(["ol-n-1"]);
    // 切到那本书（真实动作：书架点书卡，只切 activeWorkId、不重新 load）
    act(() => result.current.setActiveWorkId("w-other"));
    await waitFor(() =>
      expect(result.current.entities.map((entity) => entity.id)).toContain("ol-n-3"),
    );
  });

  it("links 仍按 workId 过滤：别的书的关联不会串进当前 bundle", async () => {
    const result = await renderLoadedBundle();
    emitEntities({
      workId: "w-other",
      restored: [makeEntity({ id: "ol-n-3", workId: "w-other" })],
      links: [makeLink({ id: "l-other" })],
    });
    expect(result.current.links.map((link) => link.id)).toEqual(["l-old"]);
  });

  it("内容完全没变时不替换数组引用（避免无意义重渲染）", async () => {
    const result = await renderLoadedBundle();
    const before = result.current.entities;
    emitEntities({ workId: WORK, restored: [] });
    expect(result.current.entities).toBe(before);
  });
});
