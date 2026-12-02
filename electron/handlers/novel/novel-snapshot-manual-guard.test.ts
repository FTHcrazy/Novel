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

/**
 * 手动版本（P1-6）的两条**静默退化**守卫。
 *
 * 这类错误不会抛异常、不会类型报错，只在特定时机才显形：
 * 1. 环形回收没排除手动版本 —— 作者存了 3 个里程碑，第 21 次自动保存把它们
 *    一起清掉；下一次点开抽屉才发现「存的版本没了」。
 * 2. 老库迁移把 kind 的默认值写成空串 —— 历史快照不计入 `kind = 'auto'`，
 *    永远不被回收，库越用越大且没有任何提示。
 *
 * 两条都只写在 SQL 里，所以按源码实义行断言（注释不参与）。
 */
const HANDLERS = readHandlerSources("electron/handlers/novel/novel-handlers");
const DB = readFileSync(
  path.resolve(process.cwd(), "electron/novel/novel-db.ts"),
  "utf8",
);

/** 去掉行注释与块注释：说明文字里会引用 `kind = 'auto'`，不该算命中 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

const HANDLERS_CODE = stripComments(HANDLERS);
const DB_CODE = stripComments(DB);

describe("手动版本：回收策略", () => {
  it("环形回收只删自动快照（两种语句都要带 kind 过滤）", () => {
    // 定位环形回收那一条（文件里还有其他「按章级联删快照」的 DELETE，
    // 那些本来就该把手动版本一起带走，不在本条守卫范围内）
    const start = HANDLERS_CODE.indexOf(
      "DELETE FROM novel_snapshots WHERE chapter_id = ? AND kind = 'auto'",
    );
    expect(start).toBeGreaterThan(-1);
    const statement = HANDLERS_CODE.slice(start, start + 400);
    // 外层 WHERE 与子查询各一处，漏一处就会出现「删了手动版本」
    expect(statement).toContain("kind = 'auto'");
    expect(statement.match(/kind = 'auto'/g)?.length).toBe(2);
  });

  it("自动快照的基数只跟自动快照比，手动版本不推迟下一次快照", () => {
    const start = HANDLERS_CODE.indexOf("SELECT word_count, created_at FROM novel_snapshots");
    expect(start).toBeGreaterThan(-1);
    const statement = HANDLERS_CODE.slice(start, start + 200);
    expect(statement).toContain("kind = 'auto'");
  });

  it("手动版本落库固定写 kind='manual'（否则会被当成自动快照一起回收）", () => {
    const start = HANDLERS_CODE.indexOf("novel-snapshot-create");
    expect(start).toBeGreaterThan(-1);
    const section = HANDLERS_CODE.slice(start, start + 1600);
    expect(section).toContain("'manual'");
  });
});

describe("手动版本：老库迁移", () => {
  it("kind 补列的默认值是 'auto'（老库快照全是自动快照）", () => {
    expect(DB_CODE).toContain(
      "ADD COLUMN kind TEXT NOT NULL DEFAULT 'auto'",
    );
  });

  it("label 补列可空（默认空串），老数据不需要回填", () => {
    expect(DB_CODE).toContain(
      "ADD COLUMN label TEXT NOT NULL DEFAULT ''",
    );
  });

  it("补列前先 pragma 探测（CREATE TABLE IF NOT EXISTS 对老表是空操作）", () => {
    const start = DB_CODE.indexOf("table_info(novel_snapshots)");
    expect(start).toBeGreaterThan(-1);
    const after = DB_CODE.slice(start, start + 600);
    expect(after).toContain("ALTER TABLE novel_snapshots ADD COLUMN kind");
    expect(after).toContain("ALTER TABLE novel_snapshots ADD COLUMN label");
  });
});
