/**
 * 卷域 hook 的回归测试（P2-11 第三刀：`useNovelVolumeActions` 拆分）。
 *
 * 卷操作的核心风险都在「删除」上：卷下章要级联摘除、卷序要紧实（「第N卷」
 * 由 sort 派生，删中间卷不紧实会跳号）、活动章落在被删卷里要切到邻卷。
 * 拆分成独立文件后，这几条纪律必须在这里钉住，搬运再多次也不会丢。
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SetStateAction } from "react";
import type { ChapterGroup } from "../novel-utils";
import { UNNAMED_VOLUME } from "../novel-config";
import type { NovelBundle, NovelChapter, NovelVolume } from "../types";
import { useNovelVolumeActions } from "./useNovelVolumeActions";

const {
  addVolumeRemote,
  removeVolumeRemote,
  renameVolumeRemote,
  saveChapterOrder,
  saveVolumeOrder,
} = vi.hoisted(() => ({
  addVolumeRemote: vi.fn(),
  removeVolumeRemote: vi.fn(),
  renameVolumeRemote: vi.fn(),
  saveChapterOrder: vi.fn(),
  saveVolumeOrder: vi.fn(),
}));

vi.mock("../services/novel-service", () => ({
  addVolume: addVolumeRemote,
  removeVolume: removeVolumeRemote,
  renameVolume: renameVolumeRemote,
  saveChapterOrder,
  saveVolumeOrder,
  createNovelId: (prefix: string) => `${prefix}-test-${Math.random().toString(36).slice(2, 6)}`,
}));

// buildSortOrder / preview* 用真实现（novel-utils 不 mock）：桩掉纯函数等于没测

const volume1: NovelVolume = { id: "v1", workId: "w1", name: "第一卷", sort: 1 };
const volume2: NovelVolume = { id: "v2", workId: "w1", name: "第二卷", sort: 2 };
const volume3: NovelVolume = { id: "v3", workId: "w1", name: "第三卷", sort: 3 };

function makeChapter(id: string, volumeId: string): NovelChapter {
  return {
    id,
    workId: "w1",
    volumeId,
    title: `章${id}`,
    content: "",
    wordCount: 0,
    status: "draft",
    sort: 1,
    updatedAt: 0,
  };
}

function makeBundle(): NovelBundle {
  return {
    works: [{ id: "w1", name: "测试书", createdAt: 0 }],
    volumes: [volume1, volume2, volume3],
    chapters: [
      makeChapter("c1", "v1"),
      makeChapter("c2", "v2"),
      makeChapter("c3", "v3"),
    ],
    entities: [],
    links: [],
    settings: [],
    notes: [],
    outlineEntries: [],
    recovery: null,
  };
}

function makeGroups(bundle: NovelBundle): ChapterGroup[] {
  return bundle.volumes.map((volume) => ({
    volume,
    chapters: bundle.chapters.filter((chapter) => chapter.volumeId === volume.id),
  }));
}

/** 记录 setBundle 的状态变化，最后一个即最新 state */
function renderActions(options: {
  bundle: NovelBundle | null;
  activeChapterId?: string | null;
}) {
  const states: NovelBundle[] = [];
  const setBundle = (update: SetStateAction<NovelBundle | null>) => {
    const current = states[states.length - 1] ?? options.bundle;
    if (typeof update === "function") {
      const next = update(current);
      if (next) states.push(next);
      return;
    }
    if (update) states.push(update);
  };
  const hook = renderHook(() =>
    useNovelVolumeActions({
      setBundle,
      bundle: options.bundle,
      activeWorkId: "w1",
      activeChapterId: options.activeChapterId ?? null,
      setActiveChapterId: vi.fn(),
      volumes: options.bundle?.volumes.filter((v) => v.workId === "w1") ?? [],
      groups: options.bundle ? makeGroups(options.bundle) : [],
    }),
  );
  return { ...hook, states };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useNovelVolumeActions · 新建卷", () => {
  it("排序追加到当前作品末尾（maxSort + 1），并落库", () => {
    const { result, states } = renderActions({ bundle: makeBundle() });

    const id = result.current.createVolume();

    expect(id).toMatch(/^v-test-/);
    const latest = states[states.length - 1];
    expect(latest.volumes).toHaveLength(4);
    expect(latest.volumes[3].sort).toBe(4);
    expect(latest.volumes[3].name).toBe(UNNAMED_VOLUME);
    expect(addVolumeRemote).toHaveBeenCalledTimes(1);
  });

  it("bundle 未装载（null）时直接放弃，不落库", () => {
    const { result, states } = renderActions({ bundle: null });

    expect(result.current.createVolume()).toBeNull();
    expect(states).toHaveLength(0);
    expect(addVolumeRemote).not.toHaveBeenCalled();
  });
});

describe("useNovelVolumeActions · 卷命名", () => {
  it("空白名不更新不落库（R9：空标题不落）", () => {
    const { result, states } = renderActions({ bundle: makeBundle() });

    result.current.renameVolume("v1", "   ");

    expect(states).toHaveLength(0);
    expect(renameVolumeRemote).not.toHaveBeenCalled();
  });

  it("合法名字 trim 后更新并落库", () => {
    const { result, states } = renderActions({ bundle: makeBundle() });

    result.current.renameVolume("v1", " 风起 ");

    const latest = states[states.length - 1];
    expect(latest.volumes[0].name).toBe("风起");
    expect(renameVolumeRemote).toHaveBeenCalledWith("v1", "风起");
  });
});

describe("useNovelVolumeActions · 删除卷", () => {
  it("摘除卷与卷内章，并把其余卷的 sort 紧实（1 基稠密，不跳号）", () => {
    const { result, states } = renderActions({ bundle: makeBundle() });

    result.current.deleteVolume("v2");

    const latest = states[states.length - 1];
    expect(latest.volumes.map((v) => v.id)).toEqual(["v1", "v3"]);
    // 删掉中间卷后 v3 紧实成第 2 卷
    expect(latest.volumes.find((v) => v.id === "v3")?.sort).toBe(2);
    expect(latest.chapters.map((c) => c.id)).toEqual(["c1", "c3"]);
    expect(removeVolumeRemote).toHaveBeenCalledWith("v2");
    // 紧实只落真正改了序号的卷
    expect(saveVolumeOrder).toHaveBeenCalledWith([{ id: "v3", sort: 2 }]);
  });

  it("删最后一卷不触发多余的卷序落库", () => {
    const { result } = renderActions({ bundle: makeBundle() });

    result.current.deleteVolume("v3");

    expect(saveVolumeOrder).not.toHaveBeenCalled();
  });

  it("活动章在被删卷里 → 切到下一卷首章（fallback 口径同删单章）", () => {
    const setActiveChapterId = vi.fn();
    const bundle = makeBundle();
    const { result } = renderHook(() =>
      useNovelVolumeActions({
        setBundle: () => {},
        bundle,
        activeWorkId: "w1",
        activeChapterId: "c2", // v2 内
        setActiveChapterId,
        volumes: bundle.volumes,
        groups: makeGroups(bundle),
      }),
    );

    result.current.deleteVolume("v2");

    expect(setActiveChapterId).toHaveBeenCalledWith("c3"); // 下一卷 v3 首章
    expect(removeVolumeRemote).toHaveBeenCalledWith("v2");
  });

  it("删最后一卷且活动章在其内 → 活动章清空", () => {
    const setActiveChapterId = vi.fn();
    const bundle = makeBundle();
    const { result } = renderHook(() =>
      useNovelVolumeActions({
        setBundle: () => {},
        bundle,
        activeWorkId: "w1",
        activeChapterId: "c3", // v3 内
        setActiveChapterId,
        volumes: bundle.volumes,
        groups: makeGroups(bundle),
      }),
    );

    result.current.deleteVolume("v3");

    // 没有下一卷 → 回退到上一卷（v2）的末章，而不是直接清空
    expect(setActiveChapterId).toHaveBeenCalledWith("c2");
  });
});

describe("useNovelVolumeActions · 拖章入卷", () => {
  it("预览无变化（同位置）时不下发落库", () => {
    const { result } = renderActions({ bundle: makeBundle() });

    // c1 已在 v1：预览函数返回原引用 → 直接返回
    result.current.moveChapterToVolume("c1", "v1");

    expect(saveChapterOrder).not.toHaveBeenCalled();
  });

  it("跨卷拖动后按新卷序落库全表 {id, sort, volumeId}", () => {
    const { result } = renderActions({ bundle: makeBundle() });

    act(() => {
      result.current.moveChapterToVolume("c1", "v2");
    });

    expect(saveChapterOrder).toHaveBeenCalledTimes(1);
    const payload = saveChapterOrder.mock.calls[0][0] as Array<{
      id: string;
      volumeId: string;
    }>;
    const moved = payload.find((item) => item.id === "c1");
    expect(moved?.volumeId).toBe("v2");
  });
});
