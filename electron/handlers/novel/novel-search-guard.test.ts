/**
 * 全书检索守卫（P2-12：检索下推主进程）
 *
 * 钉三件事，都是「写错了不报错、只悄悄变差」的那类：
 * 1. **IPC 三步登记**（AGENTS §登记）：handler / preload / d.ts 缺一步就静默不通；
 * 2. **匹配必须是 `instr()` 而不是 `LIKE`**：`LIKE` 会把关键词里的 `%` / `_` 当
 *    通配符、且对 ASCII 大小写不敏感 —— 于是主进程全量检索与渲染层补算草稿章
 *    用的是两套口径，同一个词在两处能给出不同的处数；
 * 3. **渲染层不得再为检索 `ensureAllContents`**：那是「把整本正文搬进渲染进程」
 *    的老路子，加回去就白改了（2000 章 ≈ 12 MB 字符串，实际内存两三倍）。
 *
 * better-sqlite3 的 native 按 Electron ABI 编译，vitest（node 进程）跑不了真实
 * 建库，故与 novel-db-split.test.ts 同口径，把不变量钉在源码上。
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** P2-14 拆分配套：读取某个 handler 模块按域拆出的全部源文件（拼接文本，CRLF 归一） */
function readHandlerSources(base: string): string {
  const cut = Math.max(base.lastIndexOf("/"), base.lastIndexOf("\\"));
  const dir = base.slice(0, cut);
  const prefix = base.slice(cut + 1);
  const absDir = `${process.cwd()}/${dir}`;
  return readdirSync(absDir)
    .filter(
      (name) =>
        name.startsWith(prefix) && name.endsWith(".ts") && !name.endsWith(".test.ts"),
    )
    .sort()
    .map((name) => readFileSync(`${absDir}/${name}`, "utf8").replace(/\r\n/g, "\n"))
    .join("\n");
}

const read = (relative: string): string =>
  readFileSync(path.resolve(process.cwd(), relative), "utf8");

const NOVEL_HANDLERS = readHandlerSources("electron/handlers/novel/novel-handlers");
const PRELOAD = read("electron/preload.ts");
const ELECTRON_TYPES = read("src/shared/types/electron.d.ts");
// P2-11 域拆分后，渲染层检索逻辑收进了 useNovelSearchActions（原 useNovelData 的 searchBook）
const SEARCH_ACTIONS = read(
  "src/windows/NovelWindow/pages/NovelPage/hooks/useNovelSearchActions.ts",
);

/** 去注释：反向断言（not.toContain）在此之前必须先剥掉，否则会被注释里的旧写法骗到（AGENTS §6.6） */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

/** 取 `ipcMain.handle("novel-search-book", ...)` 到下一个 handler 之间的那段 */
function searchHandlerBody(): string {
  const from = NOVEL_HANDLERS.indexOf('"novel-search-book"');
  expect(from, "novel-handlers.ts 里找不到 novel-search-book").toBeGreaterThan(-1);
  const to = NOVEL_HANDLERS.indexOf("ipcMain.handle", from + 1);
  const body = to === -1 ? NOVEL_HANDLERS.slice(from) : NOVEL_HANDLERS.slice(from, to);
  return stripComments(body);
}

/** 取渲染层 `const searchBook = useCallback(` 的函数体 */
function rendererSearchBody(): string {
  const from = SEARCH_ACTIONS.indexOf("const searchBook = useCallback(");
  expect(from, "useNovelSearchActions.ts 里找不到 searchBook").toBeGreaterThan(-1);
  const to = SEARCH_ACTIONS.indexOf("\n  );", from);
  expect(to, "searchBook 的函数体没有正常闭合").toBeGreaterThan(from);
  return stripComments(SEARCH_ACTIONS.slice(from, to));
}

describe("全书检索守卫（P2-12）", () => {
  it("IPC 三步登记齐全（handler / preload / d.ts）", () => {
    expect(stripComments(NOVEL_HANDLERS)).toContain('"novel-search-book"');
    expect(PRELOAD).toContain("trackedInvoke('novel-search-book'");
    expect(ELECTRON_TYPES).toContain(
      "searchBook: (workId: string, keyword: string) => Promise<NovelSearchHitDTO[]>",
    );
    // DTO 本身也要 export：渲染层 import type 才拿得到
    expect(ELECTRON_TYPES).toContain("export interface NovelSearchHitDTO");
  });

  it("匹配用 instr() 全等子串，不用 LIKE", () => {
    const body = searchHandlerBody();
    expect(body).toContain("instr(content, ?) > 0");
    expect(body).not.toContain("LIKE");
  });

  it("只捞命中章、排除软删除（不要把整本正文 SELECT 出来再逐章筛）", () => {
    const body = searchHandlerBody();
    expect(body).toContain("deleted_at IS NULL");
    // 处数与片段在主进程算完，渲染层不再拿正文
    expect(body).toContain("countTextOccurrences(");
    expect(body).toContain("buildSearchSnippet(");
    // 与渲染层补算同口径：按处数倒序
    expect(body).toContain("b.count - a.count");
  });

  it("渲染层检索不再 ensureAllContents，只补算有草稿的章", () => {
    const body = rendererSearchBody();
    expect(body).toContain("fetchSearchBook(");
    expect(body).not.toContain("ensureAllContents");
    // 主进程读的是已落库正文，当前章草稿要靠 liveContentOf 补一版
    expect(body).toContain("liveContentOf(");
    expect(body).toContain("draftMap");
  });
});
