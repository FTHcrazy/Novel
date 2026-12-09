/**
 * 「大纲手建要素 → 作品要素」推送的源码守卫
 *
 * 这条链路没有 sqlite 集成测试兜底（`electron/` 下的测试一律是源码断言），
 * 而它踩的坑都属于「运行时才炸、且不报错」那一类：
 *
 * ① INSERT 少一列：`novel_entities.work_id` 是 NOT NULL，漏了就是每次保存
 *    都抛约束错 —— 但异常被 catch 吞掉（不阻断保存），作者只会看到「作品里
 *    始终没有这张卡」，没有任何报错可查。
 * ② UPDATE 漏 `work_id` 条件：`novel_entities.id` 是全局主键，同一 id 理论
 *    只属于一本书，但少了这个条件就不是「理论」了 —— 以后若有复制 / 导入
 *    把同 id 带进别的作品，这里会静默改到别人的卡上。
 * ③ UPDATE 漏 `deleted_at IS NULL`：作者在作品侧删过的卡会被一次改名复活，
 *    与产品约定「不替作者复活」冲突。
 *
 * 断言源码文本而非运行，是因为这些语句只存在于主进程、且需要真实 DB 才能执行。
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const PUSH = readFileSync(
  path.resolve(process.cwd(), "electron/handlers/novel/outline-work-push.ts"),
  "utf8",
);
const DB = readFileSync(
  path.resolve(process.cwd(), "electron/novel/novel-db.ts"),
  "utf8",
);

/** 从 DDL 里取出 novel_entities 的列（含 NOT NULL 与默认值信息） */
function entityColumns(): Array<{ name: string; notNull: boolean; hasDefault: boolean }> {
  const from = DB.indexOf("CREATE TABLE IF NOT EXISTS novel_entities");
  expect(from, "找不到 novel_entities 的建表语句").toBeGreaterThan(-1);
  const open = DB.indexOf("(", from);
  const close = DB.indexOf(");", open);
  const body = DB.slice(open + 1, close);
  return body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[a-z_]+\s+[A-Z]/i.test(line) && !/^CREATE|^PRIMARY/i.test(line))
    .map((line) => ({
      name: line.split(/\s+/)[0],
      notNull: /NOT NULL/i.test(line),
      hasDefault: /DEFAULT/i.test(line),
    }));
}

describe("大纲要素推送：写库语句与表结构对齐", () => {
  it("INSERT 覆盖所有 NOT NULL 且无默认值的列（少一列就每次保存都静默失败）", () => {
    const insert = PUSH.slice(PUSH.indexOf("INSERT INTO novel_entities"));
    const columnList = insert.slice(insert.indexOf("(") + 1, insert.indexOf(")"));
    const columns = columnList.split(",").map((item) => item.trim());

    const required = entityColumns()
      .filter((column) => column.notNull && !column.hasDefault)
      .map((column) => column.name);
    expect(required.length).toBeGreaterThan(0);
    for (const column of required) {
      expect(columns, `novel_entities.${column} 是 NOT NULL，INSERT 必须带上`).toContain(
        column,
      );
    }
  });

  it("UPDATE 同时限定 work_id 与未删除，不会跨书改卡、也不复活回收站里的卡", () => {
    const update = PUSH.slice(PUSH.indexOf("UPDATE novel_entities"));
    const statement = update.slice(0, update.indexOf("`", 10));
    expect(statement).toMatch(/WHERE\s+id = \?\s+AND\s+work_id = \?/);
    expect(statement).toContain("deleted_at IS NULL");
  });

  it("只推手建实体：判据引用共享常量，不在主进程重写字面量", () => {
    expect(PUSH).toContain("planOutlineToWorkSync");
    expect(PUSH).not.toContain('"ol-n-"');
    expect(PUSH).not.toContain("'ol-n-'");
  });

  it("推送失败不抛出：异常必须落在 catch 里，不能阻断大纲保存", () => {
    const catchAt = PUSH.indexOf("catch (error)");
    expect(catchAt).toBeGreaterThan(-1);
    const tail = PUSH.slice(catchAt, catchAt + 400);
    expect(tail).toContain("return EMPTY");
  });
});
