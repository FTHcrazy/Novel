/**
 * 大纲手建要素 → 作品要素：真跑 SQL 的集成测试（内存库）
 *
 * 为什么不用源码断言就够：这条链路真正会出事的是语句本身（列数、NOT NULL、
 * 事务范围、幂等 UPDATE 的命中条件）。纯函数与源码守卫都覆盖不到「写进去之后
 * 再读出来是什么样」。这里用 better-sqlite3 建最小表结构，替掉 novel-db 的
 * 四个入口，直接调用 `pushOutlineEntitiesToWork`。
 *
 * 钉住四条产品语义：
 * ① 草稿（work_id IS NULL）不写；
 * ② **空作品**也写（作者先写大纲、再建书，绑定时角色立刻成卡）；
 * ③ 同一份内容重跑零写入（装载时每次都跑，不能每次造一次 UPDATE）；
 * ④ 作品侧删除过的卡不复活。
 */
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `vi.mock` 会被提升到 import 之前，工厂里不能引用模块作用域的变量。
 * 用 globalThis 做延迟取用：工厂只拿一个 getter，库里真实对象在 beforeEach 建。
 */
type TestDb = InstanceType<typeof Database>;
const holder = globalThis as unknown as { __outlinePushDb?: TestDb };

vi.mock("../../novel/novel-db", () => ({
  isNovelDbReady: () => true,
  getNovelDb: () => holder.__outlinePushDb,
  novelAll: (sql: string, params: unknown[] = []) =>
    holder.__outlinePushDb!.prepare(sql).all(...params),
  novelGet: (sql: string, params: unknown[] = []) =>
    holder.__outlinePushDb!.prepare(sql).get(...params),
}));
vi.mock("../../core/logger", () => ({ log: () => undefined }));
vi.mock("./outline-handlers-shared", () => ({
  getProjectRow: (id: string) =>
    holder.__outlinePushDb!
      .prepare("SELECT * FROM novel_outline_projects WHERE id = ?")
      .get(id),
}));
/** 广播结果单独收集：要断言「不排除发送者」与「带完整本体」两件事 */
const hub = vi.hoisted(() => ({ broadcast: vi.fn() }));
vi.mock("../../novel/novel-links-events", () => ({
  broadcastEntitiesChanged: hub.broadcast,
}));

import { broadcastPushedEntities, pushOutlineEntitiesToWork } from "./outline-work-push";

const PROJECT = "p1";
const WORK = "w1";

beforeEach(() => {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE novel_outline_projects (
      id TEXT PRIMARY KEY, name TEXT, work_id TEXT, deleted_at INTEGER
    );
    CREATE TABLE novel_outline_entities (
      id TEXT PRIMARY KEY, project_id TEXT, type TEXT NOT NULL, name TEXT NOT NULL,
      aliases TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
      color_slot TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE novel_entities (
      id TEXT PRIMARY KEY, work_id TEXT NOT NULL, type TEXT NOT NULL,
      name TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]',
      summary TEXT NOT NULL DEFAULT '', content TEXT NOT NULL DEFAULT '',
      fields TEXT NOT NULL DEFAULT '{}', sort INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
    );
  `);
  holder.__outlinePushDb = db;
  hub.broadcast.mockReset();
});

function bindWork(workId: string | null): void {
  holder.__outlinePushDb!
    .prepare("INSERT INTO novel_outline_projects (id, name, work_id) VALUES (?, '测试', ?)")
    .run(PROJECT, workId);
}

function addOutlineEntity(
  id: string,
  patch: { type?: string; name?: string; aliases?: string; body?: string } = {},
): void {
  holder.__outlinePushDb!
    .prepare(
      `INSERT INTO novel_outline_entities (id, project_id, type, name, aliases, body, color_slot)
       VALUES (?, ?, ?, ?, ?, ?, '')`,
    )
    .run(
      id,
      PROJECT,
      patch.type ?? "char",
      patch.name ?? "林晚",
      patch.aliases ?? "晚晚,阿晚",
      patch.body ?? "主角",
    );
}

function workRows(): Array<Record<string, unknown>> {
  return holder.__outlinePushDb!
    .prepare("SELECT * FROM novel_entities ORDER BY sort")
    .all() as Array<Record<string, unknown>>;
}

describe("pushOutlineEntitiesToWork", () => {
  it("草稿（未绑定作品）：一行都不写", () => {
    bindWork(null);
    addOutlineEntity("ol-n-1");
    expect(pushOutlineEntitiesToWork(PROJECT)).toEqual({ created: 0, updated: 0, changed: [] });
    expect(workRows()).toHaveLength(0);
  });

  it("空作品绑定后：手建角色立刻成卡，字段按要素口径落库", () => {
    bindWork(WORK);
    addOutlineEntity("ol-n-1", { aliases: "晚晚,阿晚", body: "主角" });

    const outcome = pushOutlineEntitiesToWork(PROJECT);

    expect(outcome.created).toBe(1);
    expect(outcome.changed).toHaveLength(1);
    expect(outcome.changed[0]).toMatchObject({
      id: "ol-n-1",
      workId: WORK,
      type: "character",
      name: "林晚",
      aliases: ["晚晚", "阿晚"],
      summary: "主角",
      sort: 1,
    });
    const [row] = workRows();
    expect(row).toMatchObject({
      id: "ol-n-1",
      work_id: WORK,
      // 大纲 char → 作品 character
      type: "character",
      name: "林晚",
      summary: "主角",
      content: "",
      fields: "{}",
      sort: 1,
    });
    // 别名按元素库口径存 JSON 数组
    expect(JSON.parse(String(row.aliases))).toEqual(["晚晚", "阿晚"]);
  });

  it("同一份内容重跑：零写入（装载时每次都跑，不能每次造 UPDATE）", () => {
    bindWork(WORK);
    addOutlineEntity("ol-n-1");
    pushOutlineEntitiesToWork(PROJECT);

    const again = pushOutlineEntitiesToWork(PROJECT);
    expect(again).toEqual({ created: 0, updated: 0, changed: [] });
    expect(workRows()).toHaveLength(1);
  });

  it("大纲改名 / 改简介后单条推送：原地更新，不新建第二张卡", () => {
    bindWork(WORK);
    addOutlineEntity("ol-n-1");
    pushOutlineEntitiesToWork(PROJECT);

    holder.__outlinePushDb!
      .prepare("UPDATE novel_outline_entities SET name = ?, body = ? WHERE id = ?")
      .run("林晚晴", "女主角", "ol-n-1");
    const outcome = pushOutlineEntitiesToWork(PROJECT, "ol-n-1");

    expect(outcome.updated).toBe(1);
    // 覆盖也必须回传完整新本体：作品页靠它把旧名字换掉（只广播新建会让
    // 作品侧永远停在旧名字 —— 实机报障）
    expect(outcome.changed).toHaveLength(1);
    expect(outcome.changed[0]).toMatchObject({
      id: "ol-n-1",
      workId: WORK,
      name: "林晚晴",
      summary: "女主角",
      aliases: ["晚晚", "阿晚"],
      sort: 1,
    });
    expect(workRows()).toHaveLength(1);
    expect(workRows()[0]).toMatchObject({ name: "林晚晴", summary: "女主角" });
  });

  it("作品侧已进回收站的卡不复活：不写也不报错", () => {
    bindWork(WORK);
    addOutlineEntity("ol-n-1");
    pushOutlineEntitiesToWork(PROJECT);
    holder.__outlinePushDb!
      .prepare("UPDATE novel_entities SET deleted_at = 1 WHERE id = ?")
      .run("ol-n-1");

    const outcome = pushOutlineEntitiesToWork(PROJECT);
    expect(outcome).toEqual({ created: 0, updated: 0, changed: [] });
    const [row] = workRows();
    expect(row.name).toBe("林晚"); // 未被大纲内容覆盖
  });

  it("线索类型没有作品槽位：跳过；镜像实体（非 ol-n-*）也不推", () => {
    bindWork(WORK);
    addOutlineEntity("ol-n-clue", { type: "clue", name: "玉佩" });
    addOutlineEntity("e-mirror", { name: "镜像角色" });

    expect(pushOutlineEntitiesToWork(PROJECT)).toEqual({ created: 0, updated: 0, changed: [] });
    expect(workRows()).toHaveLength(0);
  });

  it("多张卡按大纲顺序追加 sort，接在作品现有卡之后", () => {
    bindWork(WORK);
    holder.__outlinePushDb!
      .prepare(
        `INSERT INTO novel_entities (id, work_id, type, name, aliases, summary, content, fields, sort, created_at, updated_at)
         VALUES ('w-old', ?, 'character', '旧角色', '[]', '', '', '{}', 7, 0, 0)`,
      )
      .run(WORK);
    addOutlineEntity("ol-n-a", { name: "甲" });
    addOutlineEntity("ol-n-b", { name: "乙" });

    pushOutlineEntitiesToWork(PROJECT);

    expect(workRows().map((row) => row.sort)).toEqual([7, 8, 9]);
  });
});

describe("broadcastPushedEntities", () => {
  it("不排除发送者：大纲页与作品页同在主窗口，排除等于谁都不通知", () => {
    bindWork(WORK);
    addOutlineEntity("ol-n-1");
    const outcome = pushOutlineEntitiesToWork(PROJECT);

    broadcastPushedEntities(WORK, outcome);

    expect(hub.broadcast).toHaveBeenCalledTimes(1);
    const [sender, delta] = hub.broadcast.mock.calls[0] as [
      unknown,
      { workId?: string; restored?: Array<Record<string, unknown>> },
    ];
    expect(sender, "传 null 才会广播给主窗口自己").toBeNull();
    expect(delta.workId).toBe(WORK);
    expect(delta.restored?.[0]).toMatchObject({
      id: "ol-n-1",
      workId: WORK,
      name: "林晚",
      aliases: ["晚晚", "阿晚"],
      summary: "主角",
    });
  });

  it("零变更不广播（每次装载都会跑一遍，空广播是噪音）", () => {
    bindWork(WORK);
    addOutlineEntity("ol-n-1");
    pushOutlineEntitiesToWork(PROJECT);

    broadcastPushedEntities(WORK, pushOutlineEntitiesToWork(PROJECT));

    expect(hub.broadcast).not.toHaveBeenCalled();
  });

  it("未绑定作品不广播", () => {
    bindWork(null);
    addOutlineEntity("ol-n-1");
    broadcastPushedEntities(null, pushOutlineEntitiesToWork(PROJECT));
    expect(hub.broadcast).not.toHaveBeenCalled();
  });
});
