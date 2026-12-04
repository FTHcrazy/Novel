/**
 * FTS5 检索纯函数单测（novel-fts.ts 无 IO、无 native 依赖，可直跑）。
 *
 * 建库/触发器行为无法在 vitest 验证（better-sqlite3 是 Electron ABI），
 * 那部分由 novel-search-guard 的源码断言钉住；这里钉的是纯函数口径。
 */
import { describe, expect, it } from "vitest";
import {
  CHAPTER_FTS_DDL,
  FTS_MIN_CHARS,
  buildFtsMatchQuery,
  canUseFts,
  ensureChapterFts,
  type FtsDatabaseLike,
} from "./novel-fts";

describe("canUseFts：trigram 可查询的最短长度", () => {
  it("≥3 字走 FTS，<3 字必须回退 instr", () => {
    expect(canUseFts("青云宗")).toBe(true);
    expect(canUseFts("abc")).toBe(true);
    expect(canUseFts("宗")).toBe(false);
    expect(canUseFts("青云")).toBe(false);
    expect(canUseFts("ab")).toBe(false);
    expect(FTS_MIN_CHARS).toBe(3);
  });

  it("纯空白按 trim 后计长（handler 已先行 trim，这里是双保险）", () => {
    expect(canUseFts("   ")).toBe(false);
    expect(canUseFts(" 青云宗 ")).toBe(true);
  });
});

describe("buildFtsMatchQuery：短语包引号 = 全等子串语义", () => {
  it("整体包双引号，FTS5 查询语法元字符按字面量处理", () => {
    // 这些串里有 AND / NEAR / * / 括号 —— 不包引号会被当查询语法解析
    expect(buildFtsMatchQuery("宗门 AND 长老")).toBe('"宗门 AND 长老"');
    expect(buildFtsMatchQuery("剑*")).toBe('"剑*"');
    expect(buildFtsMatchQuery("NEAR(a b)")).toBe('"NEAR(a b)"');
  });

  it("内容双引号翻倍转义（FTS5 字符串语法）", () => {
    expect(buildFtsMatchQuery('他说"走"')).toBe('"他说""走"""');
    expect(buildFtsMatchQuery('"""')).toBe('""""""""'); // 3 个引号 ×2 转义 + 外包 2 个 = 8
  });
});

describe("ensureChapterFts：能力探测 + 按需 rebuild + 完整性自愈", () => {
  /**
   * 记录 exec/prepare 调用的假库（只验证交互形状，不验证 SQLite 语义）。
   * integrityFailures：前 N 次 integrity-check 抛错（模拟索引损坏），
   * 之后放行（模拟 rebuild 已把索引修好）。
   */
  function fakeDb(
    options: {
      ftsFail?: boolean;
      ftsCount?: number;
      chapterCount?: number;
      integrityFailures?: number;
    } = {},
  ) {
    const executed: string[] = [];
    let integrityChecks = 0;
    const db: FtsDatabaseLike = {
      exec(sql) {
        executed.push(sql);
        if (options.ftsFail && sql.includes("novel_chapters_fts")) {
          throw new Error("no such module: fts5");
        }
        if (sql.includes("'integrity-check'")) {
          integrityChecks += 1;
          if ((options.integrityFailures ?? 0) >= integrityChecks) {
            throw new Error("database disk image is malformed");
          }
        }
        return undefined;
      },
      prepare(sql) {
        return {
          get: () => {
            if (sql.includes("novel_chapters_fts")) return { n: options.ftsCount ?? 0 };
            return { n: options.chapterCount ?? 0 };
          },
        };
      },
    };
    return { db, executed, integrityChecks: () => integrityChecks };
  }

  it("建表成功且计数不符时触发 rebuild（首启/老库回填）", () => {
    const { db, executed } = fakeDb({ ftsCount: 0, chapterCount: 120 });
    expect(ensureChapterFts(db)).toBe(true);
    expect(executed.some((sql) => sql.includes("VALUES('rebuild')"))).toBe(true);
  });

  it("计数一致不 rebuild（每次启动都重建等于白拆索引）", () => {
    const { db, executed } = fakeDb({ ftsCount: 120, chapterCount: 120 });
    expect(ensureChapterFts(db)).toBe(true);
    expect(executed.some((sql) => sql.includes("rebuild"))).toBe(false);
  });

  it("FTS5 不可用返回 false（能力探测，调用方降级记日志）", () => {
    const { db } = fakeDb({ ftsFail: true });
    expect(ensureChapterFts(db)).toBe(false);
  });

  it("DDL 幂等（IF NOT EXISTS）且 external content / trigram 就位", () => {
    expect(CHAPTER_FTS_DDL).toContain("CREATE VIRTUAL TABLE IF NOT EXISTS novel_chapters_fts");
    expect(CHAPTER_FTS_DDL).toContain("content='novel_chapters'");
    expect(CHAPTER_FTS_DDL).toContain("tokenize='trigram'");
    // 三触发器齐全：插入 / 更新 / 删除都要同步索引，漏一个就索引漂移
    expect(CHAPTER_FTS_DDL).toContain("novel_chapters_fts_ai AFTER INSERT");
    expect(CHAPTER_FTS_DDL).toContain("novel_chapters_fts_au AFTER UPDATE");
    expect(CHAPTER_FTS_DDL).toContain("novel_chapters_fts_ad AFTER DELETE");
  });

  // ── 完整性自愈（2026-12-03 实机事故：计数一致但页损坏，章节保存报 malformed）──

  it("计数一致但索引损坏：integrity-check 失败即 rebuild 重建并复验通过", () => {
    const { db, executed } = fakeDb({
      ftsCount: 120,
      chapterCount: 120,
      integrityFailures: 1,
    });
    expect(ensureChapterFts(db)).toBe(true);
    // 第一次 integrity-check 失败 → rebuild → 第二次 integrity-check 放行
    const firstCheck = executed.findIndex((sql) => sql.includes("'integrity-check'"));
    const lastCheck = executed.reduce(
      (acc, sql, idx) => (sql.includes("'integrity-check'") ? idx : acc),
      -1,
    );
    const rebuildIdx = executed.findIndex((sql) => sql.includes("'rebuild'"));
    expect(executed.filter((sql) => sql.includes("'integrity-check'"))).toHaveLength(2);
    expect(rebuildIdx).toBeGreaterThan(firstCheck);
    expect(rebuildIdx).toBeLessThan(lastCheck);
  });

  it("损坏且 rebuild 也救不回：返回 false，调用方回退 instr 全扫", () => {
    const { db } = fakeDb({
      ftsCount: 120,
      chapterCount: 120,
      integrityFailures: 99, // 永远失败
    });
    expect(ensureChapterFts(db)).toBe(false);
  });

  it("健康索引只校验一次 integrity-check，不触发 rebuild", () => {
    const { db, executed, integrityChecks } = fakeDb({
      ftsCount: 120,
      chapterCount: 120,
    });
    expect(ensureChapterFts(db)).toBe(true);
    expect(integrityChecks()).toBe(1);
    expect(executed.some((sql) => sql.includes("'rebuild'"))).toBe(false);
  });
});
