/**
 * 要素 / 关联 / 灵感 / 速记大纲（novel-entity-* / novel-link-* / novel-note-* / novel-outline-entry-*）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { NovelEntityRow, NovelLinkRow, NovelNoteDto, NovelOutlineEntryDto, NovelEntityDto, NovelLinkDto } from "./novel-handlers-shared";
import { toEntityDto, toLinkDto } from "./novel-handlers-shared";
import { ipcMain } from "electron";
import { novelAll as dbAll, novelGet as dbGet, novelRun as dbRun, getNovelDb as getDb } from "../../novel/novel-db";
import { broadcastEntitiesChanged, broadcastLinksChanged, workIdOfEntity } from "../../novel/novel-links-events";

export function registerNovelEntityHandlers(): void {
  ipcMain.handle("novel-entity-save", (_event, entity: NovelEntityDto) => {
    const now = Date.now();
    dbRun(
      `INSERT INTO novel_entities (id, work_id, type, name, aliases, summary, content, fields, sort, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         type = excluded.type, name = excluded.name, aliases = excluded.aliases,
         summary = excluded.summary, content = excluded.content,
         fields = excluded.fields, sort = excluded.sort, updated_at = excluded.updated_at`,
      [
        entity.id,
        entity.workId,
        entity.type,
        entity.name,
        JSON.stringify(entity.aliases),
        entity.summary,
        entity.content,
        JSON.stringify(entity.fields),
        entity.sort,
        now,
        now,
      ],
    );
    return true;
  });

  /**
   * 批量建卡（R-AI-08 判据③：单事务 + 广播）
   *
   * 为什么不能循环调 `novel-entity-save`：AI 抽取一次给 10~20 张卡，逐个 IPC
   * 会写成 20 个事务、20 条广播；中途失败就留下「建了一半」的设定库，
   * 作者无法判断该重来哪些。这里整批一个事务，要么全在、要么全不在。
   *
   * 广播载荷只带 id 与名字：接收方（行囊 / 关系窗口）按 id 幂等合并即可，
   * 不需要整份 bundle（重载会把主窗口正在编辑的正文基线顶掉）。
   */
  ipcMain.handle("novel-entity-batch-save", (event, entities: NovelEntityDto[]) => {
    if (!Array.isArray(entities) || entities.length === 0) return true;
    const now = Date.now();
    const db = getDb();
    const apply = db.transaction(() => {
      const stmt = db.prepare(
        `INSERT INTO novel_entities (id, work_id, type, name, aliases, summary, content, fields, sort, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           type = excluded.type, name = excluded.name, aliases = excluded.aliases,
           summary = excluded.summary, content = excluded.content,
           fields = excluded.fields, sort = excluded.sort, updated_at = excluded.updated_at`,
      );
      for (const entity of entities) {
        stmt.run(
          entity.id,
          entity.workId,
          entity.type,
          entity.name,
          JSON.stringify(entity.aliases ?? []),
          entity.summary ?? "",
          entity.content ?? "",
          JSON.stringify(entity.fields ?? {}),
          entity.sort,
          now,
          now,
        );
      }
    });
    apply();

    // 排除发送者：它已经乐观更新过，再收一次会重复插入（与 links 广播同口径）
    broadcastEntitiesChanged(event.sender, {
      workId: entities[0]?.workId,
      created: entities.map((entity) => ({
        id: entity.id,
        name: entity.name,
        type: entity.type,
      })),
    });
    return true;
  });

  /**
   * 要素删除 = 移入回收站（O-18 / O-13b，软删除）。
   *
   * 只打 `deleted_at` 标记：别名 / 简介 / 自定义字段 / 关联 / 境界绑定全都留在
   * 原处，恢复就是把这一列清空，不需要任何重建 —— 与卷 / 章同一口径。
   * 物理销毁走 `novel-entity-purge`（回收站的「彻底删除 / 清空」）。
   *
   * 删除后广播 `novel-entities-changed` 的 `deleted` 列表：关系图 / 行囊两个
   * 独立窗口都可能正开着，它们必须当场把这张卡与它的关联摘掉。
   */
  ipcMain.handle("novel-entity-delete", (event, id: string) => {
    if (typeof id !== "string" || !id) return false;
    const row = dbGet("SELECT work_id FROM novel_entities WHERE id = ?", [id]) as
      | { work_id: string }
      | undefined;
    const ok =
      dbRun(
        "UPDATE novel_entities SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
        [Date.now(), id],
      ).changes > 0;
    if (ok) {
      broadcastEntitiesChanged(event.sender, {
        workId: row?.work_id ?? "",
        deleted: [id],
      });
    }
    return ok;
  });

  /**
   * 要素彻底删除（回收站专用）：关联先行，再删本体。
   *
   * 关联按两端一起删：它既可能是这张卡指向别人（from_id），也可能是别人指向
   * 它（to_id）。留下任一侧就是一条指向已不存在要素的悬空关联。
   */
  ipcMain.handle("novel-entity-purge", (event, id: string) => {
    if (typeof id !== "string" || !id) return false;
    const row = dbGet("SELECT work_id FROM novel_entities WHERE id = ?", [id]) as
      | { work_id: string }
      | undefined;
    const db = getDb();
    const apply = db.transaction(() => {
      dbRun("DELETE FROM novel_links WHERE from_id = ? OR to_id = ?", [id, id]);
      dbRun("DELETE FROM novel_entities WHERE id = ?", [id]);
    });
    apply();
    broadcastEntitiesChanged(event.sender, {
      workId: row?.work_id ?? "",
      deleted: [id],
    });
    return true;
  });

  /**
   * 从回收站恢复要素（O-13b）：清标记后把完整要素与它的关联一起回传。
   *
   * 为什么要回传本体：主窗口的 bundle 在删除时已把这张卡和它的关联摘掉，
   * 只广播一个 id 渲染层无从重建（没有「按 id 取要素」的通道）。渲染层按 id
   * 幂等合并即可，不需要重载整包 —— 重载会把正在编辑的正文基线顶掉。
   */
  ipcMain.handle("novel-entity-restore", (event, id: string) => {
    if (typeof id !== "string" || !id) return false;
    const ok =
      dbRun(
        "UPDATE novel_entities SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL",
        [id],
      ).changes > 0;
    if (!ok) return false;
    const row = dbGet("SELECT * FROM novel_entities WHERE id = ?", [id]) as
      | NovelEntityRow
      | undefined;
    if (!row) return false;
    const links = (
      dbAll("SELECT * FROM novel_links WHERE from_id = ? OR to_id = ?", [id, id]) as NovelLinkRow[]
    ).map(toLinkDto);
    broadcastEntitiesChanged(event.sender, {
      workId: row.work_id,
      restored: [toEntityDto(row)],
      links,
    });
    return true;
  });

  // 新增要素关联（多态关联表）
  ipcMain.handle("novel-link-add", (event, link: NovelLinkDto) => {
    dbRun(
      `INSERT INTO novel_links (id, from_type, from_id, to_type, to_id, relation, note)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [link.id, link.fromType, link.fromId, link.toType, link.toId, link.relation, link.note ?? null],
    );
    // R27 / S4 反向同步：主窗口建的关系要让图窗口立刻看见（按 id 合并，不重载）
    broadcastLinksChanged(event.sender, {
      workId: link.fromType === "entity" ? workIdOfEntity(link.fromId) ?? undefined : undefined,
      created: [
        {
          id: link.id,
          fromType: link.fromType,
          fromId: link.fromId,
          toType: link.toType,
          toId: link.toId,
          relation: link.relation,
          note: link.note ?? null,
        },
      ],
    });
    return true;
  });

  // 解除要素关联
  ipcMain.handle("novel-link-remove", (event, id: string) => {
    // 先读端点：删完就查不到这本书了（novel_links 没有 work_id）
    const row = dbGet("SELECT from_type, from_id FROM novel_links WHERE id = ?", [id]) as
      | { from_type?: string; from_id?: string }
      | undefined;
    dbRun("DELETE FROM novel_links WHERE id = ?", [id]);
    broadcastLinksChanged(event.sender, {
      workId:
        row?.from_type === "entity" && row.from_id
          ? workIdOfEntity(row.from_id) ?? undefined
          : undefined,
      removed: [id],
    });
    return true;
  });

  // 灵感速记保存（upsert）
  ipcMain.handle("novel-note-save", (_event, note: NovelNoteDto) => {
    dbRun(
      `INSERT INTO novel_notes (id, work_id, content, created_at, pinned, foreshadow_id)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         content = excluded.content, pinned = excluded.pinned,
         foreshadow_id = excluded.foreshadow_id`,
      [
        note.id,
        note.workId,
        note.content,
        note.createdAt,
        note.pinned ? 1 : 0,
        note.foreshadowId ?? null,
      ],
    );
    return true;
  });

  // 删除灵感速记
  ipcMain.handle("novel-note-remove", (_event, id: string) => {
    dbRun("DELETE FROM novel_notes WHERE id = ?", [id]);
    return true;
  });

  // 灵感归属迁移（书架全局灵感库 R32）：归档到作品；workId 传 '' 退回未归属池
  ipcMain.handle("novel-note-move", (_event, id: string, workId: string) => {
    return dbRun("UPDATE novel_notes SET work_id = ? WHERE id = ?", [workId, id]).changes > 0;
  });

  // 伏笔条目保存（upsert）
  ipcMain.handle("novel-outline-entry-save", (_event, entry: NovelOutlineEntryDto) => {
    dbRun(
      `INSERT INTO novel_outline_entries (id, work_id, kind, volume_id, chapter_id, title, note, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         volume_id = excluded.volume_id, chapter_id = excluded.chapter_id,
         title = excluded.title, note = excluded.note, status = excluded.status`,
      [
        entry.id,
        entry.workId,
        entry.kind,
        entry.volumeId,
        entry.chapterId ?? null,
        entry.title,
        entry.note,
        entry.status,
        entry.createdAt,
      ],
    );
    return true;
  });

  // 删除伏笔条目
  ipcMain.handle("novel-outline-entry-remove", (_event, id: string) => {
    dbRun("DELETE FROM novel_outline_entries WHERE id = ?", [id]);
    return true;
  });

  // ── 书籍导入（TXT／DOCX）：选文件 + 读字节 / 解析结果单事务落库 ──────
  //
  // 分工：主进程只做「选文件 + 读盘成字节」与「批量入库」；
  // 编码探测与章节/卷拆分在渲染层 web worker 完成（不占主界面，也不占主进程）。
  // 阅读器（参考 Ftiehan）走的是「按需读盘 + 字节偏移」，这里是一次性全量入库，
  // 故把整份字节交给渲染层解析、再整份写回。

}

