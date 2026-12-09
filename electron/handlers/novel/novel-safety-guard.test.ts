/**
 * 数据安全（P0）源码守卫
 *
 * 这几条约束都属于「写错了不会报错、只会静默丢数据」的类型，只能在源码级钉死：
 *   1. 装载必须过滤回收站 —— 漏了就是「删掉的书还在书架」
 *   2. 日常删除必须是软删除 —— 退回物理删除就等于取消删除兜底
 *   3. 整库恢复必须先关库再写文件 —— 顺序错了 SQLite 会 malformed
 *   4. 恢复失败必须回滚留底 —— 否则「恢复失败」=「数据没了」
 *   5. 备份必须先 checkpoint 再读文件 —— 否则包里少最后几章
 *
 * 同先例：`novel-write-guard.test.ts`（源码断言，因为 better-sqlite3 的 native
 * 在 vitest 下 require 就抛）。
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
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

const HANDLERS = readHandlerSources("electron/handlers/novel/novel-handlers");
const SAFETY = readFileSync(
  resolve(process.cwd(), "electron/handlers/novel/novel-safety-handlers.ts"),
  "utf8",
);
const DB = readFileSync(resolve(process.cwd(), "electron/novel/novel-db.ts"), "utf8");
const MAIN = readFileSync(resolve(process.cwd(), "electron/main.ts"), "utf8");
const BACKUP_SERVICE = readFileSync(
  resolve(process.cwd(), "electron/novel/novel-backup-service.ts"),
  "utf8",
);
const SHARED = readFileSync(
  resolve(process.cwd(), "electron/handlers/novel/novel-handlers-shared.ts"),
  "utf8",
);
const WORKS = readFileSync(
  resolve(process.cwd(), "electron/handlers/novel/novel-handlers-works.ts"),
  "utf8",
);
const CHAPTERS = readFileSync(
  resolve(process.cwd(), "electron/handlers/novel/novel-handlers-chapters.ts"),
  "utf8",
);

/** 截取某个 ipcMain.handle 通道的回调体（到下一个 `ipcMain.handle` 为止） */
function channelBody(source: string, channel: string): string {
  const start = source.indexOf(`"${channel}"`);
  if (start < 0) throw new Error(`未找到通道 ${channel}`);
  const next = source.indexOf("ipcMain.handle(", start);
  return source.slice(start, next < 0 ? source.length : next);
}

describe("删除兜底：回收站是软删除（守卫）", () => {
  const body = channelBody(SAFETY, "novel-work-trash");

  it("只打 deleted_at 标记，不删任何行", () => {
    expect(body).toContain("UPDATE novel_works SET deleted_at = ?");
    expect(body).toContain("AND deleted_at IS NULL");
    expect(body).not.toContain("DELETE FROM");
  });

  it("恢复只清标记（子数据从未被删，所以恢复不需要重建任何东西）", () => {
    const restore = channelBody(SAFETY, "novel-trash-restore");
    expect(restore).toContain("UPDATE novel_works SET deleted_at = NULL");
    expect(restore).not.toContain("DELETE FROM");
  });

  it("装载层过滤回收站：否则已删作品会照旧出现在书架并参与统计", () => {
    const body = channelBody(HANDLERS, "novel-editor-load");
    expect(body).toContain("FROM novel_works WHERE deleted_at IS NULL");
    expect(body).not.toContain('dbAll("SELECT * FROM novel_works ORDER BY created_at")');
  });

  it("彻底删除仍走既有级联通道（回收站不另写第二份删除顺序）", () => {
    const body = channelBody(HANDLERS, "novel-work-delete");
    expect(body).toContain("DELETE FROM novel_works WHERE id = ?");
    // 安全 handler 里不得出现任何级联 SQL：清除动作一律复用上面那条通道
    expect(SAFETY).not.toContain("DELETE FROM novel_chapters");
    expect(SAFETY).not.toContain("DELETE FROM novel_pack_characters");
  });

  it("老库补 deleted_at 列（增量迁移，可空即「全部在架」）", () => {
    expect(DB).toContain('ALTER TABLE novel_works ADD COLUMN deleted_at INTEGER');
    expect(DB).toContain("idx_novel_works_deleted");
  });
});

describe("卷 / 章的删除兜底（守卫）", () => {
  it("日常删章节是软删除：只打标记，快照也不动（恢复后历史版本要还在）", () => {
    const body = channelBody(HANDLERS, "novel-chapter-delete");
    expect(body).toContain(
      "UPDATE novel_chapters SET deleted_at = ?, deleted_batch = ? WHERE id = ? AND deleted_at IS NULL",
    );
    // 单章删除自成一批：批号必须真的写进去，否则它会被任何同毫秒的卷删除吞掉
    expect(body).toContain('createId("del")');
    expect(body).not.toContain("DELETE FROM");
  });

  it("日常删卷是软删除，卷与其章节写**同一个批号**（这是「同批」的判据）", () => {
    const body = channelBody(HANDLERS, "novel-volume-delete");
    expect(body).not.toContain("DELETE FROM");
    expect(body).toContain(
      "UPDATE novel_chapters SET deleted_at = ?, deleted_batch = ? WHERE volume_id = ? AND deleted_at IS NULL",
    );
    expect(body).toContain(
      "UPDATE novel_volumes SET deleted_at = ?, deleted_batch = ? WHERE id = ? AND deleted_at IS NULL",
    );
    // 批号只能取一次：两处各取一次会得到两个不同 id，恢复卷就带不回章节
    expect(body.match(/createId\("del"\)/g)?.length).toBe(1);
    expect(body).toContain('const batch = createId("del");');
    // 批号不许退回时间戳：两条 UPDATE 都传 now 就等于「同批 = 同毫秒」，
    // 而那正是脚本/批处理里连续删章删卷时会踩到的坑
    expect(body).not.toMatch(/\[\s*now,\s*now\s*,/);
  });

  it("彻底删除仍在自己的通道里做级联（软删除不接管物理销毁）", () => {
    expect(channelBody(HANDLERS, "novel-chapter-purge")).toContain(
      "DELETE FROM novel_chapters WHERE id = ?",
    );
    const volumePurge = channelBody(HANDLERS, "novel-volume-purge");
    expect(volumePurge).toContain("DELETE FROM novel_volumes WHERE id = ?");
    expect(volumePurge).toContain("DELETE FROM novel_outline_entries");
  });

  it("装载层过滤已删卷 / 章，漏一条就是「删掉的章节还在目录里」", () => {
    const body = channelBody(HANDLERS, "novel-editor-load");
    expect(body).toContain(
      "SELECT * FROM novel_volumes WHERE deleted_at IS NULL ORDER BY sort",
    );
    expect(body).toContain("FROM novel_chapters WHERE deleted_at IS NULL");
    // 大纲条目：指向已删卷章的不许出装载层
    expect(body).toContain("liveVolumeIds.has(row.volume_id)");
    expect(body).toContain(
      "row.chapter_id == null || liveChapterIds.has(row.chapter_id)",
    );
  });

  it("回收站的单章分支排除「随卷一起删」的那批，否则同一个东西列两次", () => {
    const body = channelBody(SAFETY, "novel-trash-list");
    expect(body).toContain("NOT EXISTS");
    // 判据必须是批号相等，不能只判「父卷已删」——那会把删卷前单独删的章节也吞掉
    expect(body).toContain("pv.deleted_batch = c.deleted_batch");
    // 卷条目的章节数同样按批号数（时间戳相等会把同毫秒的另一次删除算进来）
    expect(body).toContain(
      "FROM novel_chapters c WHERE c.volume_id = v.id AND c.deleted_batch = v.deleted_batch",
    );
  });

  it("恢复按 kind 分派（三类共用一个通道）", () => {
    const body = channelBody(SAFETY, "novel-trash-restore");
    expect(body).toContain('kind === "work"');
    expect(body).toContain('kind === "volume"');
    expect(body).toContain('kind === "chapter"');
    expect(body).not.toContain("DELETE FROM");
  });

  it("恢复卷只带回同批章节（删卷前单独删的留在回收站）", () => {
    const start = SAFETY.indexOf("function restoreVolume");
    const body = SAFETY.slice(start, SAFETY.indexOf("function restoreChapter"));
    expect(start).toBeGreaterThan(-1);
    expect(body).toContain("WHERE volume_id = ? AND deleted_batch = ?");
    expect(body).toContain("const batch = volume.deleted_batch;");
    expect(body).toContain("[id, batch]");
    // 退化成时间戳判批 = 同毫秒的两次删除会被一起复活
    expect(body).not.toContain("Number(volume.deleted_at)");
  });

  it("恢复原位插回：原位被占时顺延在架条目，不许把恢复项甩到同级末尾（实机教训）", () => {
    // 2026-12-03 实机事故：删卷后渲染层把剩余卷紧凑重排，原 sort 必然被占，
    // 旧实现「被占就排末尾」让恢复的第一卷落到全书最后一卷（sort=9），
    // 用户体感是「恢复了但没效果」。现必须原位插回 + 在架条目整体顺延。
    expect(SAFETY).toContain("function restoreIntoSort");
    const start = SAFETY.indexOf("function restoreIntoSort");
    const end = SAFETY.indexOf("function restoreVolume");
    const body = SAFETY.slice(start, end);
    // 在架集合不含恢复项（恢复项此刻仍软删），按原 sort 升序交错落位
    expect(body).toContain("AND deleted_at IS NULL ORDER BY sort");
    expect(body).toContain("item.sort <= row.sort");
    // 恢复项放出的唯一入口：标记清空与落位同一条 UPDATE；批号一并清掉，
    // 不留残值（否则下次删除前它一直挂着一个「已恢复」的旧批号）
    expect(body).toContain("SET deleted_at = NULL, deleted_batch = NULL, sort = ?");
    // 旧「排末尾」实现不许回来：MAX(sort)+1 兜底就是甩尾
    expect(body).not.toContain("COALESCE(MAX(sort), 0) + 1");
    // 卷与章两条恢复路径都走原位插回
    expect(SAFETY.slice(SAFETY.indexOf("function restoreVolume"))).toContain(
      "restoreIntoSort(\"novel_volumes\"",
    );
    expect(SAFETY.slice(SAFETY.indexOf("function restoreVolume"))).toContain(
      "restoreIntoSort(\"novel_chapters\"",
    );
  });

  it("恢复 / 彻底删除后必须广播：编辑器常驻挂载，不广播则内存还是删前快照（实机教训）", () => {
    // 2026-12-04 实机报障：恢复卷后编辑器里「看不见」——数据已回库，
    // 但 NovelPage 常驻挂载（App.tsx 只隐藏不卸载），重开同一本书不重载
    // bundle。广播出口只此一份（事件名 / 载荷形状唯一产地）。
    expect(SHARED).toContain('windowManager.broadcast("novel-work-changed"');
    expect(SHARED).toContain('reason: "trash-changed"');
    // ⚠️ 载荷不许带 workId：该通道的行囊 / 关系图窗口按 workId 识别
    // 「绑定上下文」，带 workId 会被误绑定到恢复的作品上
    expect(SHARED).not.toMatch(/broadcast\("novel-work-changed",\s*\{[^}]*workId/);
    // 三条恢复分支（作品 / 卷 / 章）都要广播
    const volBody = SAFETY.slice(
      SAFETY.indexOf("function restoreVolume"),
      SAFETY.indexOf("function restoreChapter"),
    );
    expect(volBody).toContain("broadcastTrashChanged()");
    const chBody = SAFETY.slice(SAFETY.indexOf("function restoreChapter"));
    expect(chBody).toContain("broadcastTrashChanged()");
    expect(channelBody(SAFETY, "novel-trash-restore")).toContain(
      "broadcastTrashChanged()",
    );
    // 彻底删除同样要广播（入口在回收站 / 书架侧，编辑器无从感知这次删除）
    expect(WORKS).toContain("broadcastTrashChanged()");
    expect(CHAPTERS).toContain("broadcastTrashChanged()");
  });

  it("老库补卷 / 章的 deleted_at（逐表 pragma 探测后 ALTER）", () => {
    expect(DB).toContain("for (const table of [\"novel_volumes\", \"novel_chapters\"])");
    expect(DB).toContain("ALTER TABLE ${table} ADD COLUMN deleted_at INTEGER");
  });

  it("老库补 deleted_batch 并按旧口径回填（不回填 = 老回收站里的卷章全消失）", () => {
    expect(DB).toContain("ALTER TABLE ${table} ADD COLUMN deleted_batch TEXT");
    // 回填成 'legacy-<deleted_at>'：升级前「同时间戳 = 同批」的分组结果原样保留
    expect(DB).toContain("SET deleted_batch = 'legacy-' || deleted_at");
    expect(DB).toContain("WHERE deleted_at IS NOT NULL AND deleted_batch IS NULL");
    // 建表语句本身也带这一列（新库不该再靠迁移补）
    expect(DB).toMatch(/CREATE TABLE IF NOT EXISTS novel_volumes[\s\S]*?\bdeleted_batch TEXT/);
    expect(DB).toMatch(/CREATE TABLE IF NOT EXISTS novel_chapters[\s\S]*?\bdeleted_batch TEXT/);
  });
});

describe("整库备份 / 恢复的顺序约束（守卫）", () => {
  it("备份前先 checkpoint：WAL 里未合并的写入否则会缺席", () => {
    const body = channelBody(SAFETY, "novel-backup-export");
    const checkpoint = body.indexOf("wal_checkpoint");
    const read = body.indexOf("readFileSync(dbPath)");
    expect(checkpoint).toBeGreaterThan(-1);
    expect(read).toBeGreaterThan(checkpoint);
  });

  it("恢复必须先关库再动文件（better-sqlite3 持着句柄，边写边换会 malformed）", () => {
    const body = channelBody(SAFETY, "novel-backup-restore");
    const close = body.indexOf("closeNovelDb()");
    const write = body.indexOf("writeFileSync(dbPath, bytes)");
    expect(close).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(close);
  });

  it("覆盖前留底 + 失败回滚：留底要早于删除旧文件", () => {
    const body = channelBody(SAFETY, "novel-backup-restore");
    const copy = body.indexOf("copyFileSync(dbPath, safetyCopy)");
    const remove = body.indexOf("fs.rmSync(target)");
    const rollback = body.indexOf("copyFileSync(safetyCopy, dbPath)");
    expect(copy).toBeGreaterThan(-1);
    expect(remove).toBeGreaterThan(copy);
    // 回滚那一次拷贝必须存在，且是把留底写回库路径
    expect(rollback).toBeGreaterThan(-1);
  });

  it("恢复后必须重开库（老备份缺的新列由 initializeNovelDb 补齐）", () => {
    const body = channelBody(SAFETY, "novel-backup-restore");
    expect(body).toContain("switchNovelDb(email)");
    expect(body).toContain("finally");
  });

  it("写入前校验 SQLite 文件头：坏包不能落进真实库路径", () => {
    const body = channelBody(SAFETY, "novel-backup-restore");
    const guard = body.indexOf("isLikelySqliteFile(bytes)");
    const write = body.indexOf("writeFileSync(dbPath, bytes)");
    expect(guard).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(guard);
  });
});

/**
 * 自动备份（P0 ②）
 *
 * 它唯一的承诺是「用户没点任何按钮，数据也还在」。承诺靠三条顺序撑着：
 * 读库前 checkpoint、写完临时文件再改名、先落新包再清旧包 —— 三条都写错不报错。
 */
describe("自动备份的顺序约束（守卫）", () => {
  it("读库前先 checkpoint（与手动备份同口径，否则包里少最后几章）", () => {
    const checkpoint = BACKUP_SERVICE.indexOf("wal_checkpoint");
    const read = BACKUP_SERVICE.indexOf("readFileSync(dbPath)");
    expect(checkpoint).toBeGreaterThan(-1);
    expect(read).toBeGreaterThan(checkpoint);
  });

  it("先写 .tmp 再 rename：中途断电不会留下字节不全的「合法」包", () => {
    const write = BACKUP_SERVICE.indexOf("writeFileSync(temp, buffer)");
    const rename = BACKUP_SERVICE.indexOf("renameSync(temp, target)");
    expect(write).toBeGreaterThan(-1);
    expect(rename).toBeGreaterThan(write);
  });

  it("新包落盘后才清理旧包（反过来会在写失败时删掉唯一的历史）", () => {
    const rename = BACKUP_SERVICE.indexOf("renameSync(temp, target)");
    const prune = BACKUP_SERVICE.indexOf("pruneAutoBackups(email)");
    expect(prune).toBeGreaterThan(rename);
  });

  it("自动备份出包不用 JSZip（3.x 已移除同步 generate，曾是静默失败的根因）", () => {
    // 2026-12-03 事故：JSZip 3.0 移除了同步 `generate()`，而退出路径必须
    // 同步出包（Promise 不保证 resolve），备份从此一直失败且只在日志里。
    // 改为自研 novel-zip-writer（node zlib + 手写容器，vitest 有往返互测）。
    const code = BACKUP_SERVICE.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    expect(code).not.toContain("JSZip");
    expect(BACKUP_SERVICE).toContain("buildZipBuffer(");
    expect(BACKUP_SERVICE).toContain('from "./novel-zip-writer"');
    // 同步语义不许退化成异步：退出路径上的 Promise 等于半个备份文件
    expect(code).not.toContain("generateAsync");
    expect(code).not.toContain("await ");
  });

  it("退出路径先备份再关库（关库后读不到库，备份会静默产空包）", () => {
    // 按「去掉注释的实义行」比对：注释里会提到 closeDb()，按字符下标找会误判
    const quitLines = MAIN.slice(MAIN.indexOf('app.on("will-quit"'))
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("//") && !line.startsWith("*"));
    const backupAt = quitLines.findIndex((line) => line.includes("maybeAutoBackupOnQuit()"));
    const closeAt = quitLines.findIndex((line) => line === "closeDb();");
    expect(backupAt).toBeGreaterThan(-1);
    expect(closeAt).toBeGreaterThan(backupAt);
  });

  it("不另开恢复通道：包结构一致，恢复复用 novel-backup-restore", () => {
    // 多一条恢复通道 = 多一套「关库 / 留底 / 回滚」的实现，迟早两边不一致
    expect(SAFETY).not.toContain('"novel-backup-auto-restore"');
    expect(SAFETY).toContain('"novel-backup-auto-list"');
  });
});

/**
 * 作品题材（2.7.1）
 *
 * 题材是可选的 AI 风格锚点，最容易出的错不是「界面没有输入框」，而是
 * **选了却没落库 / 落库了却没读回**（AI 拿到 undefined，界面看着又是选过的）。
 * 这两处都没有任何报错，只能在源码级钉住。
 */
describe("作品题材：可空字段的全链路（守卫）", () => {
  it("老库补 genre 列，且建表语句本身也带这一列", () => {
    expect(DB).toContain("ALTER TABLE novel_works ADD COLUMN genre TEXT");
    expect(DB).toMatch(/CREATE TABLE IF NOT EXISTS novel_works[\s\S]*?\bgenre TEXT/);
  });

  it("新建作品落 genre、装载读回 genre（中间断一环 = 选了也白选）", () => {
    const add = channelBody(HANDLERS, "novel-work-add");
    expect(add).toContain("INSERT INTO novel_works");
    expect(add).toMatch(/normalizeGenre\(work\.genre\)/);

    const load = channelBody(HANDLERS, "novel-editor-load");
    expect(load).toMatch(/genre:\s*row\.genre/);
  });

  it("空题材归一为 NULL：'' 与「未设置」不能是两种状态", () => {
    expect(HANDLERS).toMatch(/function normalizeGenre\(/);
    expect(channelBody(HANDLERS, "novel-work-set-genre")).toContain(
      "normalizeGenre(genre)",
    );
  });
});

describe("恢复路径来源约束（P0-S2 安全修复守卫）", () => {
  it("novel-backup-restore 只接受对话框选出的包或自动备份目录内的 zip", () => {
    // 「选包」通道必须记账，恢复通道只认账
    expect(SAFETY).toContain("lastPickedRestorePath = filePath");
    // 来源对账：精确匹配 或 自动备份目录前缀 + zip 扩展名，二者必居其一
    expect(SAFETY).toMatch(
      /abs !== lastPickedRestorePath && !fromAuto/,
    );
    expect(SAFETY).toMatch(/abs\.startsWith\(getAutoBackupDir\(email\) \+ path\.sep\)/);
    expect(SAFETY).toMatch(/toLowerCase\(\)\.endsWith\("\.zip"\)/);
    // 恢复成功后清账：同一路径不允许反复触发整库覆盖
    expect(SAFETY).toContain("lastPickedRestorePath = null");
    // 校验必须发生在读包之前（readFileSync(abs) 之前就该拒绝）
    const gate = SAFETY.indexOf("abs !== lastPickedRestorePath && !fromAuto");
    const load = SAFETY.indexOf("JSZip.loadAsync(fs.readFileSync(abs))");
    expect(gate).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(-1);
    expect(gate < load, "来源校验必须先于读包").toBe(true);
  });
});
