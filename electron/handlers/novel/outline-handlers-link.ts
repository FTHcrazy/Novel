/**
 * 大纲 ↔ 作品通道：由此创建 / 绑定 / 角色同步 / 章节拍入 / 批量保存
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { OutlineEntityRow, OutlineLaneDTO, OutlineEventDTO, OutlineEntityDTO, OutlineCastDTO, OutlineZoneDTO, OutlineEraDTO } from "./outline-handlers-shared";
import { clampText, clampInt, normalizeEntityType, normalizeZoneShape, mapEntity, getProjectRow, purgeOutlineProjectData } from "./outline-handlers-shared";
import { ipcMain } from "electron";
import { randomUUID } from "node:crypto";
import { planCharacterSync } from "../../../src/shared/novel/outline/work-sync";
import { pushOutlineEntitiesToWork, broadcastPushedEntities } from "./outline-work-push";
import { novelAll as dbAll, novelGet as dbGet, novelRun as dbRun, getNovelDb as getDb, isNovelDbReady } from "../../novel/novel-db";
import { log } from "../../core/logger";

export function registerOutlineLinkHandlers(): void {
  ipcMain.handle(
    "novel-outline-bind-work",
    (_event, projectId: string, name: string, genre: string | null): string | null => {
      const project = getProjectRow(projectId);
      if (!project) return null;
      const trimmed = clampText(name, 60).trim();
      if (!trimmed) return null;
      if (project.work_id) return project.work_id; // 已绑定：幂等返回
      const db = getDb();
      const now = Date.now();
      const workId = `w-${randomUUID()}`;
      try {
        const apply = db.transaction((): void => {
          db.prepare(
            "INSERT INTO novel_works (id, name, created_at, genre) VALUES (?, ?, ?, ?)",
          ).run(workId, trimmed, now, genre && genre.trim() ? clampText(genre, 30) : null);
          db.prepare(
            "UPDATE novel_outline_projects SET work_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL AND work_id IS NULL",
          ).run(workId, now, projectId);
        });
        apply();
        return workId;
      } catch (error) {
        // UNIQUE(project.work_id) 冲突（并发绑定同一作品第二份大纲）→ 整体回滚
        log("warn", "main", "outline-handlers", "大纲绑定作品失败（事务已回滚）", {
          projectId,
          reason: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    },
  );

  /* ── 绑定已有作品（作品先行场景：先建书、后写大纲，缺绑定入口）── */

  /** 绑定候选：还没绑定任何大纲的作品（含未删除过滤，绑定过的不进列表） */
  ipcMain.handle("novel-outline-unbound-works", () => {
    const rows = dbAll(
      `SELECT w.id, w.name FROM novel_works w
         LEFT JOIN novel_outline_projects p
           ON p.work_id = w.id AND p.deleted_at IS NULL
        WHERE w.deleted_at IS NULL AND p.id IS NULL
        ORDER BY w.created_at DESC`,
    ) as Array<{ id: string; name: string }>;
    return rows;
  });

  ipcMain.handle(
    "novel-outline-bind-existing-work",
    (_event, projectId: string, workId: string): boolean => {
      const project = getProjectRow(projectId);
      if (!project) return false;
      if (project.work_id) return true; // 已绑定：幂等成功
      const db = getDb();
      const work = dbGet(
        "SELECT id FROM novel_works WHERE id = ? AND deleted_at IS NULL",
        [workId],
      ) as { id: string } | undefined;
      if (!work) return false;
      const now = Date.now();
      try {
        const apply = db.transaction((): void => {
          db.prepare(
            "UPDATE novel_outline_projects SET work_id = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL AND work_id IS NULL",
          ).run(workId, now, projectId);
        });
        apply();
        return true;
      } catch (error) {
        // UNIQUE(project.work_id) 冲突（该书已被另一份大纲绑定）→ 回滚
        log("warn", "main", "outline-handlers", "大纲绑定已有作品失败（事务已回滚）", {
          projectId,
          workId,
          reason: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
  );

  /* ── 作品要素 → 大纲实体同步（绑定已有作品链路的另一半）────────── */

  /**
   * 参与同步的作品要素类型白名单：内置四类全放行（v10「要素汇总」——
   * 角色 / 地点 / 势力 / 物品都进大纲当出场实体）；境界体系（level_system）
   * 与用户自建类型在大纲实体五槽类型里没有对应槽位，暂不同步。
   * 类型映射见 work-sync.ts 的 WORK_TYPE_TO_OUTLINE。
   */
  const SYNC_WORK_TYPES = new Set(["character", "location", "faction", "item"]);

  /** JSON 字符串数组安全解码（novel_entities.aliases 是 JSON 数组） */
  function parseStringArray(value: string | null): string[] {
    if (!value) return [];
    try {
      const parsed: unknown = JSON.parse(value);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is string => typeof item === "string");
    } catch {
      return [];
    }
  }

  function loadEntityDtos(projectId: string): OutlineEntityDTO[] {
    return (
      dbAll(
        "SELECT * FROM novel_outline_entities WHERE project_id = ? ORDER BY created_at",
        [projectId],
      ) as OutlineEntityRow[]
    ).map(mapEntity);
  }

  /**
   * 把绑定作品的角色要素镜像进大纲实体表（幂等 upsert，判定在共享纯函数
   * planCharacterSync 里）。绑定已有作品成功后、以及每次重新装载已绑定
   * 作品的大纲时由渲染层调用——作品的要素卡是事实源，改名 / 改简介要
   * 流进大纲；大纲侧多出来的实体（手建 / 已删角色的存档）不动。
   *
   * 返回写入计数 + 同步后的实体全量：渲染层直接用它对齐内存，不用再 load。
   */
  ipcMain.handle(
    "novel-outline-sync-work-characters",
    (event, projectId: string): {
      inserted: number;
      updated: number;
      /** 反向推送：本次新写进作品的手建要素数（供渲染层提示） */
      pushed: number;
      entities: OutlineEntityDTO[];
    } | null => {
      if (!isNovelDbReady()) return null;
      const project = getProjectRow(projectId);
      if (!project || !project.work_id) return null;
      const rows = dbAll(
        `SELECT id, type, name, aliases, summary, content FROM novel_entities
          WHERE work_id = ? AND deleted_at IS NULL
          ORDER BY sort`,
        [project.work_id],
      ) as Array<{
        id: string;
        type: string;
        name: string;
        aliases: string;
        summary: string;
        content: string;
      }>;
      const sources = rows
        .filter((row) => SYNC_WORK_TYPES.has(row.type))
        .map((row) => ({
          id: row.id,
          type: row.type,
          name: row.name,
          aliases: parseStringArray(row.aliases),
          summary: row.summary,
          content: row.content,
        }));
      const existing = (
        dbAll(
          "SELECT id, type, name, aliases, body, color_slot FROM novel_outline_entities WHERE project_id = ?",
          [projectId],
        ) as Array<{
          id: string;
          type: string;
          name: string;
          aliases: string;
          body: string;
          color_slot: string;
        }>
      ).map((row) => ({
        id: row.id,
        type: row.type,
        name: row.name,
        aliases: row.aliases,
        body: row.body,
        colorSlot: row.color_slot,
      }));
      const plan = planCharacterSync(existing, sources);
      if (plan.length > 0) {
        const db = getDb();
        const now = Date.now();
        try {
          const apply = db.transaction((): void => {
            for (const { entity, isNew } of plan) {
              if (isNew) {
                db.prepare(
                  `INSERT INTO novel_outline_entities
                    (id, project_id, type, name, aliases, body, color_slot, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                ).run(entity.id, projectId, entity.type, entity.name, entity.aliases, entity.body, entity.colorSlot, now, now);
              } else {
                db.prepare(
                  `UPDATE novel_outline_entities
                      SET type = ?, name = ?, aliases = ?, body = ?, color_slot = ?, updated_at = ?
                    WHERE id = ? AND project_id = ?`,
                ).run(entity.type, entity.name, entity.aliases, entity.body, entity.colorSlot, now, entity.id, projectId);
              }
            }
          });
          apply();
        } catch (error) {
          log("warn", "main", "outline-handlers", "作品角色同步进大纲失败", {
            projectId,
            reason: error instanceof Error ? error.message : String(error),
          });
          return null;
        }
      }
      const inserted = plan.filter((row) => row.isNew).length;
      // 反向补足：把大纲里手建的角色（ol-n-*）一并推进作品，绑定时（作品可能
      // 还是空的）与之后每次装载都跑一遍，幂等、零变化零写入。放在拉取之后：
      // 先让作品内容流进大纲，再把大纲的手建行补出去，避免同一轮里两边抢写。
      const outcome = pushOutlineEntitiesToWork(projectId);
      broadcastPushedEntities(event.sender, project.work_id, outcome);
      const pushed = outcome.created.length;
      return {
        inserted,
        updated: plan.length - inserted,
        pushed,
        entities: loadEntityDtos(projectId),
      };
    },
  );

  /**
   * 反查：某要素 id 在大纲里的引用情况（作品右栏删除确认前的提示数据）。
   * 同步建立的大纲实体与作品要素共用同一个 id，主键直查即可定位；
   * linked = 大纲里还留着一份镜像实体（哪怕还没有任何出场）。
   */
  ipcMain.handle(
    "novel-outline-entity-cast-refs",
    (_event, entityId: string): { events: number; casts: number; linked: boolean } => {
      if (!entityId || !isNovelDbReady()) return { events: 0, casts: 0, linked: false };
      const refs = dbGet(
        `SELECT COUNT(*) AS casts, COUNT(DISTINCT event_id) AS events
           FROM novel_outline_casts WHERE entity_id = ?`,
        [entityId],
      ) as { casts: number; events: number } | undefined;
      const linked =
        dbGet(
          `SELECT 1 AS hit FROM novel_outline_entities e
             JOIN novel_outline_projects p ON p.id = e.project_id
            WHERE e.id = ? AND p.deleted_at IS NULL`,
          [entityId],
        ) !== undefined;
      return {
        events: Number(refs?.events ?? 0),
        casts: Number(refs?.casts ?? 0),
        linked,
      };
    },
  );

  /* ── 章节拍入（§7.4：novel_chapters.outline_event_id）────────── */

  ipcMain.handle("novel-outline-chapter-link", (_event, chapterId: string, eventId: string | null) => {
    if (!chapterId) return false;
    // 取消拍入（eventId null）直接清值；拍入时事件必须真实存在
    if (eventId) {
      // 事件与章节必须属于同一个作品：草稿态大纲（work_id 为空）不能拍章
      const scope = dbGet(
        `SELECT c.work_id AS chapterWork, p.work_id AS projectWork
           FROM novel_chapters c
           JOIN novel_outline_events e ON e.id = ?
           JOIN novel_outline_projects p ON p.id = e.project_id
          WHERE c.id = ? AND c.deleted_at IS NULL AND p.deleted_at IS NULL`,
        [eventId, chapterId],
      ) as { chapterWork: string | null; projectWork: string | null } | undefined;
      if (!scope || !scope.projectWork || scope.chapterWork !== scope.projectWork) {
        return false;
      }
    }
    return (
      dbRun(
        "UPDATE novel_chapters SET outline_event_id = ? WHERE id = ? AND deleted_at IS NULL",
        [eventId, chapterId],
      ).changes > 0
    );
  });

  /* ── 批量整存（撤销栈恢复 / 数据迁移专用）────────────────────── */

  interface BulkPayload {
    lanes?: OutlineLaneDTO[];
    events?: Array<OutlineEventDTO & { projectId?: string }>;
    entities?: OutlineEntityDTO[];
    casts?: OutlineCastDTO[];
    zones?: OutlineZoneDTO[];
    eras?: OutlineEraDTO[];
  }

  // 单事务整体替换项目的六表内容：渲染层撤销栈（50 步深度快照）回放时
  // 一次通道落库，避免逐条 save 在中途失败留下「撤销了一半」的状态。
  ipcMain.handle("novel-outline-bulk-save", (_event, projectId: string, payload: BulkPayload) => {
    const project = getProjectRow(projectId);
    if (!project || !payload) return false;
    const db = getDb();
    const now = Date.now();
    const apply = db.transaction((): boolean => {
      purgeOutlineProjectData(db, projectId);
      const insertLane = db.prepare(
        "INSERT INTO novel_outline_lanes (id, project_id, name, note, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      for (const lane of payload.lanes ?? []) {
        insertLane.run(lane.id, projectId, clampText(lane.name, 20), clampText(lane.note, 120), clampInt(lane.sort, 0), now, now);
      }
      const insertEvent = db.prepare(
        `INSERT INTO novel_outline_events
          (id, project_id, lane_id, slot, sort, break_before, title, body, when_text, starred, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const event of payload.events ?? []) {
        insertEvent.run(
          event.id,
          projectId,
          event.laneId ?? null,
          event.laneId ? clampInt(event.slot, 0) : 0,
          clampInt(event.sort, 0),
          event.breakBefore ? 1 : 0,
          clampText(event.title, 60),
          clampText(event.body, 20000),
          clampText(event.whenText, 60),
          event.starred ? 1 : 0,
          now,
          now,
        );
      }
      const insertEntity = db.prepare(
        `INSERT INTO novel_outline_entities
          (id, project_id, type, name, aliases, body, color_slot, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const entity of payload.entities ?? []) {
        insertEntity.run(
          entity.id,
          projectId,
          normalizeEntityType(entity.type),
          clampText(entity.name, 40),
          clampText(entity.aliases, 200),
          clampText(entity.body, 2000),
          clampText(entity.colorSlot, 20),
          now,
          now,
        );
      }
      const insertCast = db.prepare(
        "INSERT INTO novel_outline_casts (event_id, entity_id, role_label, sort, card_x, card_y) VALUES (?, ?, ?, ?, ?, ?)",
      );
      for (const cast of payload.casts ?? []) {
        insertCast.run(
          cast.eventId,
          cast.entityId,
          clampText(cast.roleLabel, 20),
          clampInt(cast.sort, 0),
          typeof cast.cardX === "number" ? Math.floor(cast.cardX) : null,
          typeof cast.cardY === "number" ? Math.floor(cast.cardY) : null,
        );
      }
      const insertZone = db.prepare(
        `INSERT INTO novel_outline_zones
          (id, project_id, lane_id, name, note, color_slot, shape, solid, filled, from_slot, to_slot, sort, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const zone of payload.zones ?? []) {
        insertZone.run(
          zone.id,
          projectId,
          zone.laneId,
          clampText(zone.name, 30),
          clampText(zone.note, 2000),
          clampText(zone.colorSlot, 20),
          normalizeZoneShape(zone.shape),
          zone.solid ? 1 : 0,
          zone.filled ? 1 : 0,
          clampInt(zone.fromSlot, 0),
          clampInt(zone.toSlot, 0),
          clampInt(zone.sort, 0),
          now,
          now,
        );
      }
      const insertEra = db.prepare(
        `INSERT INTO novel_outline_eras
          (id, project_id, name, note, color_slot, from_slot, to_slot, sort, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const era of payload.eras ?? []) {
        insertEra.run(
          era.id,
          projectId,
          clampText(era.name, 30),
          clampText(era.note, 200),
          clampText(era.colorSlot, 20),
          clampInt(era.fromSlot, 0),
          clampInt(era.toSlot, 0),
          clampInt(era.sort, 0),
          now,
          now,
        );
      }
      db.prepare("UPDATE novel_outline_projects SET updated_at = ? WHERE id = ?").run(now, projectId);
      return true;
    });
    return apply();
  });
}

