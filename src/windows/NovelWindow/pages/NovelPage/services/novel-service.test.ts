import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSearchBook, searchAcrossBook } from "./novel-service";
import type { NovelChapter } from "../types";

/**
 * 全书检索是渲染层唯一的「全书级同步 CPU 工作」：防抖每触发一次就要扫一遍
 * 每一章。这里钉住两件事 —— 计数口径正确，以及**未命中的章不建摘要**
 * （摘要里的全文正则才是卡顿的真正来源）。
 */

function chapter(id: string, content: string): NovelChapter {
  return {
    id,
    workId: "w1",
    volumeId: "v1",
    title: id,
    content,
    wordCount: content.length,
    status: "draft",
    sort: 1,
    updatedAt: 0,
  };
}

describe("searchAcrossBook —— 全书检索", () => {
  it("空关键词直接返回，不扫任何章节", async () => {
    await expect(searchAcrossBook("   ", [chapter("c1", "青梧")])).resolves.toEqual(
      [],
    );
  });

  it("按章聚合命中次数，并按次数倒序", async () => {
    const hits = await searchAcrossBook("青梧", [
      chapter("c1", "青梧"),
      chapter("c2", "青梧见青梧"),
      chapter("c3", "旁白"),
    ]);
    expect(hits.map((hit) => hit.chapterId)).toEqual(["c2", "c1"]);
    expect(hits[0].count).toBe(2);
    expect(hits[1].count).toBe(1);
  });

  it("未命中的章不进结果、也不生成摘要", async () => {
    const hits = await searchAcrossBook("灵潮", [chapter("c1", "青梧走进山门")]);
    expect(hits).toEqual([]);
  });

  it("关键词两端空白被忽略（输入框里的偶发空格不该搜不到）", async () => {
    const hits = await searchAcrossBook("  青梧  ", [chapter("c1", "青梧")]);
    expect(hits).toHaveLength(1);
  });

  it("重叠出现的关键词也逐次计数（indexOf 步进不漏）", async () => {
    // "aa" 在 "aaaa" 里出现 3 次（非重叠），split 与 indexOf 口径一致
    const hits = await searchAcrossBook("aa", [chapter("c1", "aaaa")]);
    expect(hits[0].count).toBe(2);
  });

  it("命中章带摘要片段", async () => {
    const hits = await searchAcrossBook("灵潮", [
      chapter("c1", "他感受到一阵灵潮涌动，山门随之震动"),
    ]);
    expect(hits[0].snippet).toContain("灵潮");
  });
});

/**
 * P2-12：全书检索下推主进程。这里只钉转发契约 —— 空输入不发 IPC、
 * 关键词 trim 后再传、主进程给的命中要补上 UI 当 key 用的 `id`。
 */
describe("fetchSearchBook —— 检索下推主进程（P2-12）", () => {
  const searchBook = vi.fn(async () => [
    { chapterId: "c2", chapterTitle: "第二章", count: 3, snippet: "…青梧…" },
    { chapterId: "c1", chapterTitle: "第一章", count: 1, snippet: "…青梧…" },
  ]);

  function stubApi(): void {
    vi.stubGlobal("electronAPI", { novel: { searchBook } });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    searchBook.mockClear();
  });

  it("空关键词 / 空作品不发 IPC（省一次全书扫描）", async () => {
    stubApi();
    await expect(fetchSearchBook("w1", "   ")).resolves.toEqual([]);
    await expect(fetchSearchBook("", "青梧")).resolves.toEqual([]);
    expect(searchBook).not.toHaveBeenCalled();
  });

  it("关键词两端空白 trim 后再下发，命中补上 id 并保留主进程给的顺序", async () => {
    stubApi();
    const hits = await fetchSearchBook("w1", "  青梧  ");
    expect(searchBook).toHaveBeenCalledWith("w1", "青梧");
    expect(hits).toEqual([
      { id: "c2-青梧", chapterId: "c2", chapterTitle: "第二章", count: 3, snippet: "…青梧…" },
      { id: "c1-青梧", chapterId: "c1", chapterTitle: "第一章", count: 1, snippet: "…青梧…" },
    ]);
  });
});
