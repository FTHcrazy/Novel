/**
 * 快照域 hook 的回归测试（P2-11 第三刀：`useNovelSnapshotActions` 拆分）。
 *
 * 三条拆分时最容易在搬运中弄丢的纪律：
 * 1. 并发序号 —— 抽屉开着切章，先发的旧章响应后到，不得覆盖新章列表；
 * 2. 回滚跨章防护 —— 列表可能是上一次请求的残留，A 章快照不能灌进 B 章；
 * 3. 存档正文取 liveContentOf（屏幕上这一刻），且成功后头部插入不重拉。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NovelChapter, NovelSnapshot } from "../types";
import { useNovelSnapshotActions } from "./useNovelSnapshotActions";

// vi.mock 会被提升到文件顶 —— 桩函数必须用 vi.hoisted 创建，否则工厂里
// 引用到的变量还没初始化（TDZ），整个测试文件会在收集阶段就挂掉。
const { fetchChapterSnapshots, createChapterSnapshot, fetchSnapshotContent } = vi.hoisted(() => ({
  fetchChapterSnapshots: vi.fn(),
  createChapterSnapshot: vi.fn(),
  fetchSnapshotContent: vi.fn(),
}));

vi.mock("../services/novel-service", () => ({
  fetchChapterSnapshots,
  createChapterSnapshot,
  fetchSnapshotContent,
}));

const chapter: NovelChapter = {
  id: "c1",
  workId: "w1",
  volumeId: "",
  title: "第一章",
  content: "落库的旧正文",
  wordCount: 6,
  status: "draft",
  sort: 1,
  updatedAt: 0,
};

function makeSnapshot(overrides: Partial<NovelSnapshot> = {}): NovelSnapshot {
  return {
    id: "s1",
    chapterId: "c1",
    deltaWords: 4,
    kind: "auto",
    label: "",
    createdAt: 1,
    ...overrides,
  };
}

function renderActions(chapters: NovelChapter[] = [chapter]) {
  return renderHook(() =>
    useNovelSnapshotActions({
      activeChapterId: "c1",
      chapters,
      liveContentOf: (c: NovelChapter) => `live:${c.id}`,
      countBySettings: (text: string) => text.length,
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("useNovelSnapshotActions · 并发序号", () => {
  it("旧章的迟到的响应不得覆盖新章的列表", async () => {
    const { result } = renderActions();

    // 第一章的请求先发、后到（挂起，不进 act —— 此时还没有 state 更新）
    let resolveOld!: (list: NovelSnapshot[]) => void;
    fetchChapterSnapshots.mockImplementationOnce(
      () => new Promise<NovelSnapshot[]>((resolve) => (resolveOld = resolve)),
    );
    const staleRequest = result.current.loadSnapshots("c-old");

    // 第二章的请求后发、先到：act 里等它落定，让 fresh 被 flush 进 state
    const fresh = [makeSnapshot({ chapterId: "c2", label: "新章快照" })];
    fetchChapterSnapshots.mockImplementationOnce(async () => fresh);
    await act(async () => {
      await result.current.loadSnapshots("c2");
    });
    expect(result.current.snapshots).toEqual(fresh);

    // 旧响应此刻才回来：序号已过期，必须被丢弃
    resolveOld([makeSnapshot({ chapterId: "c-old", label: "旧章快照" })]);
    await act(async () => {
      await staleRequest;
    });
    expect(result.current.snapshots).toEqual(fresh);
  });

  it("装载失败不清空列表（保留上一次的时间线）", async () => {
    const { result } = renderActions();
    const first = [makeSnapshot()];
    fetchChapterSnapshots.mockResolvedValueOnce(first);
    await act(async () => {
      await result.current.loadSnapshots("c1");
    });
    expect(result.current.snapshots).toEqual(first);

    fetchChapterSnapshots.mockRejectedValueOnce(new Error("ipc down"));
    await act(async () => {
      await result.current.loadSnapshots("c1");
    });
    expect(result.current.snapshots).toEqual(first);
  });
});

describe("useNovelSnapshotActions · 回滚跨章防护", () => {
  it("当前章的快照可以回滚出正文（正文按需经 fetchSnapshotContent 单条取）", async () => {
    const { result } = renderActions();
    const list = [makeSnapshot({ id: "s9", chapterId: "c1" })];
    fetchChapterSnapshots.mockResolvedValueOnce(list);
    await act(async () => {
      await result.current.loadSnapshots("c1");
    });

    fetchSnapshotContent.mockResolvedValueOnce("历史正文");
    await expect(result.current.rollbackSnapshot("s9")).resolves.toBe("历史正文");
    // 防护语义不变：只允许取「属于当前章」的快照
    expect(fetchSnapshotContent).toHaveBeenCalledWith("c1", "s9");
  });

  it("列表残留的别章快照必须拒绝（防把 A 章历史灌进 B 章并落库）", async () => {
    const { result } = renderActions();
    const list = [makeSnapshot({ id: "s-x", chapterId: "c-other" })];
    fetchChapterSnapshots.mockResolvedValueOnce(list);
    await act(async () => {
      await result.current.loadSnapshots("c1");
    });

    await expect(result.current.rollbackSnapshot("s-x")).resolves.toBeNull();
    expect(fetchSnapshotContent).not.toHaveBeenCalled();
  });

  it("不存在的快照 id 返回 null", async () => {
    const { result } = renderActions();
    await expect(result.current.rollbackSnapshot("nope")).resolves.toBeNull();
  });
});

describe("useNovelSnapshotActions · 手动存档（P1-6）", () => {
  it("正文取 liveContentOf（屏幕上这一刻），字数用同口径函数算", async () => {
    const { result } = renderActions();
    const saved = makeSnapshot({ id: "s-new", label: "里程碑" });
    createChapterSnapshot.mockResolvedValueOnce(saved);

    const snapshot = await result.current.createSnapshot("里程碑");
    expect(snapshot).toEqual(saved);
    expect(createChapterSnapshot).toHaveBeenCalledWith(
      "c1",
      "live:c1", // 不是 chapter.content 的落库旧稿 —— 草稿链顶端才算数
      7, // 桩 countBySettings = text.length，"live:c1" 共 7 字符
      "里程碑",
    );
  });

  it("成功后头部插入，不整表重拉（不打乱抽屉滚动位置）", async () => {
    const { result } = renderActions();
    const initial = [makeSnapshot({ id: "s1" })];
    fetchChapterSnapshots.mockResolvedValueOnce(initial);
    await act(async () => {
      await result.current.loadSnapshots("c1");
    });

    const created = makeSnapshot({ id: "s2", label: "新档" });
    createChapterSnapshot.mockResolvedValueOnce(created);
    await act(async () => {
      await result.current.createSnapshot("新档");
    });

    expect(result.current.snapshots.map((s) => s.id)).toEqual(["s2", "s1"]);
    // 只在装载时调用过一次 fetch：存档路径不得重拉
    expect(fetchChapterSnapshots).toHaveBeenCalledTimes(1);
  });

  it("落库返回 null 时不改列表", async () => {
    const { result } = renderActions();
    createChapterSnapshot.mockResolvedValueOnce(null);
    const snapshot = await result.current.createSnapshot("x");
    expect(snapshot).toBeNull();
    expect(result.current.snapshots).toEqual([]);
  });

  it("当前章不在章节表里（尚未切好）就不存档", async () => {
    const { result } = renderActions([]);
    const snapshot = await result.current.createSnapshot("x");
    expect(snapshot).toBeNull();
    expect(createChapterSnapshot).not.toHaveBeenCalled();
  });
});

describe("useNovelSnapshotActions · 拆分契约", () => {
  it("loadSnapshots 引用恒定（不因重渲染重建，调用方可以安全依赖）", async () => {
    const { result, rerender } = renderActions();
    const first = result.current.loadSnapshots;
    rerender();
    await waitFor(() => expect(result.current.loadSnapshots).toBe(first));
  });
});
