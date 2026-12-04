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
// P2-17：检索下推 FTS5 —— 索引 DDL 在 novel-fts，就绪旗标接线在 novel-db
const FTS = read("electron/novel/novel-fts.ts");
const NOVEL_DB = read("electron/novel/novel-db.ts");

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
    // instr 保留为回退路径（短词 <3 字 / FTS 不可用）
    expect(body).toContain("instr(content, ?) > 0");
    expect(body).not.toContain("LIKE");
  });

  it("命中章圈定下推 FTS5（P2-17：主进程不再为一次搜索全扫正文）", () => {
    const body = searchHandlerBody();
    // FTS 路径在 handler 里成对出现：能力判定 + MATCH 查询
    expect(body).toContain("canUseFts(needle)");
    expect(body).toContain("isChapterFtsReady()");
    expect(body).toContain("buildFtsMatchQuery(needle)");
    // ⚠️ MATCH 左侧必须用完整表名：FTS5 不接受别名（`f MATCH ?` 报
    // `no such column: f`，实机踩过坑——三字检索静默失败）
    expect(body).toContain("FROM novel_chapters_fts");
    expect(body).toContain("novel_chapters_fts MATCH ?");
    expect(body).not.toMatch(/\bf MATCH\b/);
    // FTS 只圈候选（LIMIT 封顶），处数/片段口径仍走原有纯函数
    expect(body).toContain("LIMIT ?");
  });

  it("FTS 查询异常必须降级 instr，不能抛成渲染层未处理拒绝（实机教训）", () => {
    const body = searchHandlerBody();
    expect(body).toContain("searchByFts()");
    expect(body).toContain("searchByInstr()");
    // try { searchByFts } catch 降级：兜底日志 + 回退查询
    const tryAt = body.indexOf("try {");
    const catchAt = body.indexOf("} catch (error)");
    expect(tryAt).toBeGreaterThan(-1);
    expect(catchAt).toBeGreaterThan(tryAt);
    expect(body.slice(catchAt)).toContain("searchByInstr()");
    expect(body.slice(catchAt)).toContain("降级 instr 全扫");
  });

  it("FTS 索引三件套齐全：trigram 分词 + 触发器随写维护 + 就绪旗标接线", () => {
    // trigram 才有「全等子串」语义；unicode61 会把整段中文当一个 token
    expect(FTS).toContain("tokenize='trigram'");
    // external content：正文不落两份，索引只存分词
    expect(FTS).toContain("content='novel_chapters'");
    // 三触发器随写维护（保存 / 删除 / 回收站物理清理都不漂移）
    expect(FTS).toContain("novel_chapters_fts_ai AFTER INSERT");
    expect(FTS).toContain("novel_chapters_fts_au AFTER UPDATE");
    expect(FTS).toContain("novel_chapters_fts_ad AFTER DELETE");
    // 启动接线：建索引失败只降级回 instr，不能挡住登录
    expect(NOVEL_DB).toContain("chapterFtsReady = ensureChapterFts(novelDb)");
    expect(NOVEL_DB).toContain("export function isChapterFtsReady()");
    expect(NOVEL_DB).toContain("FTS5 索引不可用，全书检索回退 instr 全扫");
  });

  it("FTS 启动自愈：计数对账之外还要 integrity-check（实机教训：计数一致 ≠ 索引健康）", () => {
    // 2026-12-03 事故：索引页损坏但行数对得上，计数对账放行了，结果章节
    // 保存触发 `au` 触发器就报 malformed —— 启动时必须深度校验并自愈。
    expect(FTS).toContain("VALUES('integrity-check')");
    // 校验不过 → rebuild → 复验，仍不过才放弃（返回 false 走 instr 回退）
    const checkAt = FTS.indexOf("FTS_INTEGRITY_CHECK_SQL)");
    const rebuildAt = FTS.indexOf("rebuildChapterFts(database);", checkAt);
    const recheckAt = FTS.indexOf("FTS_INTEGRITY_CHECK_SQL);", rebuildAt);
    expect(checkAt).toBeGreaterThan(-1);
    expect(rebuildAt).toBeGreaterThan(checkAt);
    expect(recheckAt).toBeGreaterThan(rebuildAt);
  });

  it("chapter-save 自愈：malformed 不能直接抛给用户，rebuild 后重试一次", () => {
    // 索引损坏时 UPDATE 触发器报 malformed，正文表其实无损 —— 索引是派生
    // 数据，rebuild 永远安全；失败一次就报「保存失败」是虚假警报。
    const from = NOVEL_HANDLERS.indexOf('"novel-chapter-save"');
    expect(from, "找不到 novel-chapter-save").toBeGreaterThan(-1);
    const to = NOVEL_HANDLERS.indexOf("ipcMain.handle", from + 1);
    const body = stripComments(to === -1 ? NOVEL_HANDLERS.slice(from) : NOVEL_HANDLERS.slice(from, to));
    expect(body).toContain('error.message.includes("database disk image is malformed")');
    expect(body).toContain("rebuildChapterFts(getDb())");
    // 重试：catch 分支里要有第二次 save() 调用
    const catchAt = body.indexOf("rebuildChapterFts(getDb())");
    expect(body.slice(catchAt)).toContain("return save() === true");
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
