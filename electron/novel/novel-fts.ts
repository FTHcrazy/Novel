/**
 * 全书检索 FTS5 索引（P2-17：检索下推 SQLite 全文索引）
 *
 * `novel-search-book` 原实现是 `instr()` 全扫 + JS 二次计数：长书检索期间
 * 所有窗口的 IPC 都在主进程排队。本模块把「找出哪些章命中」下推给 FTS5：
 *
 * - **external content**（`content='novel_chapters'`）：正文不落两份，
 *   索引只存分词，磁盘开销可控；
 * - **trigram 分词**：把任意 ≥3 字子串当成一个可查询词 —— 与渲染层草稿补算
 *   用的「全等子串」口径对齐（unicode61 会把一整段中文当成一个 token，不可用）；
 * - **三触发器随写维护**：章节保存 / 删除 / 回收站物理清理由 SQLite 在同一
 *   事务里同步索引，应用层零改动；`deleted_at` 软删不进触发器语义，
 *   查询侧用 JOIN 过滤即可；
 * - **启动按需 rebuild**：触发器只保证「建好之后」的一致性；首次建索引
 *   （或索引与表计数不符）时跑一次 `rebuild`，之后每次启动只对账计数；
 * - **启动完整性自愈**：计数一致 ≠ 索引健康 —— 崩溃 / 断电可能留下
 *   「行数对得上、页结构已损坏」的索引（实测症状：写章节触发 `au` 触发器
 *   报 `database disk image is malformed`）。所以对账通过后再跑一次
 *   `integrity-check`，不过就 rebuild 重建（索引是派生数据，正文是真相源），
 *   仍不过才放弃并回退 instr 全扫。
 *
 * 本文件**不 import better-sqlite3**（只做结构化类型），vitest 可直接单测；
 * better-sqlite3 的 native 是 Electron ABI，node 进程跑不了真实建库。
 */

/** trigram 分词可查询的最短长度：少于 3 字的关键词必须走 instr 回退 */
export const FTS_MIN_CHARS = 3;

/** FTS 索引/触发器的建表 SQL（幂等，启动时执行） */
export const CHAPTER_FTS_DDL = `
  CREATE VIRTUAL TABLE IF NOT EXISTS novel_chapters_fts USING fts5(
    title, content,
    content='novel_chapters',
    content_rowid='rowid',
    tokenize='trigram'
  );
  CREATE TRIGGER IF NOT EXISTS novel_chapters_fts_ai AFTER INSERT ON novel_chapters BEGIN
    INSERT INTO novel_chapters_fts(rowid, title, content)
      VALUES (new.rowid, new.title, new.content);
  END;
  CREATE TRIGGER IF NOT EXISTS novel_chapters_fts_au AFTER UPDATE ON novel_chapters BEGIN
    INSERT INTO novel_chapters_fts(novel_chapters_fts, rowid, title, content)
      VALUES ('delete', old.rowid, old.title, old.content);
    INSERT INTO novel_chapters_fts(rowid, title, content)
      VALUES (new.rowid, new.title, new.content);
  END;
  CREATE TRIGGER IF NOT EXISTS novel_chapters_fts_ad AFTER DELETE ON novel_chapters BEGIN
    INSERT INTO novel_chapters_fts(novel_chapters_fts, rowid, title, content)
      VALUES ('delete', old.rowid, old.title, old.content);
  END;
`;

/** 判断该关键词能否走 FTS 路径（trigram 需 ≥3 字；空串在 handler 已拦） */
export function canUseFts(keyword: string): boolean {
  return keyword.trim().length >= FTS_MIN_CHARS;
}

/**
 * 构造 FTS5 MATCH 短语查询串。
 *
 * 整词包进双引号 = 短语查询 = trigram 下的**全等子串**语义（不做 FTS5
 * 查询语法解析，`AND` / `NEAR` / `*` 等元字符全部按字面量处理）；
 * 内容里的双引号按 FTS5 规则翻倍转义。
 */
export function buildFtsMatchQuery(keyword: string): string {
  return `"${keyword.replace(/"/g, '""')}"`;
}

/** ensureChapterFts 只需要的最小数据库接口（结构化类型，避免运行时 import native 模块） */
export interface FtsDatabaseLike {
  exec(sql: string): unknown;
  prepare(sql: string): { get(): unknown };
}

/**
 * 对 FTS 索引跑一次 `rebuild`（从 external content 全量重算索引）。
 *
 * 索引是派生数据、正文是真相源，rebuild 永远安全；单独导出是为了
 * chapter-save 的 malformed 自愈重试也能复用同一入口。
 */
export function rebuildChapterFts(database: FtsDatabaseLike): void {
  database.exec("INSERT INTO novel_chapters_fts(novel_chapters_fts) VALUES('rebuild')");
}

/** 索引与正文一致性校验命令：不过（索引损坏/漂移）会直接抛 SqliteError */
const FTS_INTEGRITY_CHECK_SQL =
  "INSERT INTO novel_chapters_fts(novel_chapters_fts) VALUES('integrity-check')";

/**
 * 建 FTS 虚表 + 三触发器，并对账 / 自愈索引。
 *
 * 三道闸（任何一道过不去都返回 false，调用方回退 instr 全扫）：
 * 1. DDL 幂等建表；2. 计数对账，不符即 rebuild；
 * 3. integrity-check 深度校验，不过再 rebuild 一次并复验。
 */
export function ensureChapterFts(database: FtsDatabaseLike): boolean {
  try {
    database.exec(CHAPTER_FTS_DDL);
    const ftsCount = (
      database.prepare("SELECT count(*) AS n FROM novel_chapters_fts").get() as {
        n: number;
      }
    ).n;
    const chapterCount = (
      database.prepare("SELECT count(*) AS n FROM novel_chapters").get() as {
        n: number;
      }
    ).n;
    if (ftsCount !== chapterCount) {
      // 触发器只保证「建好之后」的一致性；首次建索引（老库 / 计数漂移）在这里补齐。
      rebuildChapterFts(database);
    }
    try {
      // 计数一致 ≠ 索引健康：崩溃可留下「行数对、页损坏」的索引（实测让章节
      // 保存都报 malformed）。深度校验一次，不过就重建重验 —— 索引损坏在
      // 这里被无声修好，用户永远见不到「保存失败」。
      database.exec(FTS_INTEGRITY_CHECK_SQL);
    } catch {
      rebuildChapterFts(database);
      database.exec(FTS_INTEGRITY_CHECK_SQL);
    }
    return true;
  } catch {
    return false;
  }
}
