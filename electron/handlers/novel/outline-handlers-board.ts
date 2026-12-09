/**
 * 大纲看板通道：泳道 / 事件 / 实体 chip / 出场（novel-outline-lane|event|entity|cast-*）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { OutlineCastRow, LaneInput, EventInput, EntityInput, CastPatchInput } from "./outline-handlers-shared";
import { clampText, clampInt, normalizeEntityType, getProjectRow, castScopeOk } from "./outline-handlers-shared";
import { ipcMain } from "electron";
import { novelGet as dbGet, novelRun as dbRun, getNovelDb as getDb } from "../../novel/novel-db";
import { OUTLINE_LOCAL_PREFIX } from "../../../src/shared/novel/outline/work-sync";
import {
  broadcastPushedEntities,
  pushOutlineEntitiesToWork,
} from "./outline-work-push";

export function registerOutlineBoardHandlers(): void {
  ipcMain.handle("novel-outline-lane-save", (_event, lane: LaneInput) => {
    if (!lane?.id) return false;
    const existing = dbGet(
      `SELECT l.id FROM novel_outline_lanes l
        JOIN novel_outline_projects p ON p.id = l.project_id
        WHERE l.id = ? AND p.deleted_at IS NULL`,
      [lane.id],
    );
    const now = Date.now();
    if (existing) {
      return (
        dbRun(
          "UPDATE novel_outline_lanes SET name = ?, note = ?, sort = ?, updated_at = ? WHERE id = ?",
          [
            clampText(lane.name, 20),
            clampText(lane.note, 120),
            clampInt(lane.sort, 0),
            now,
            lane.id,
          ],
        ).changes > 0
      );
    }
    // 新建：project_id 必须是渲染层传入的合法项目——单带 lane.id 无法推导，
    // 约定渲染层把 projectId 一起放进入参（lane.projectId）
    const projectId = (lane as LaneInput & { projectId?: string }).projectId ?? "";
    if (!getProjectRow(projectId)) return false;
    // 服务端兜底：单项目 ≤12 条时间线（FR-13），渲染层上限不能是唯一防线
    const laneCount = dbGet(
      "SELECT COUNT(*) AS n FROM novel_outline_lanes WHERE project_id = ?",
      [projectId],
    ) as { n: number } | undefined;
    if ((laneCount?.n ?? 0) >= 12) return false;
    dbRun(
      "INSERT INTO novel_outline_lanes (id, project_id, name, note, sort, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      [lane.id, projectId, clampText(lane.name, 20), clampText(lane.note, 120), clampInt(lane.sort, 0), now, now],
    );
    return true;
  });

  ipcMain.handle("novel-outline-lane-delete", (_event, laneId: string) => {
    const lane = dbGet(
      "SELECT id, project_id FROM novel_outline_lanes WHERE id = ?",
      [laneId],
    ) as { id: string; project_id: string } | undefined;
    if (!lane) return false;
    const db = getDb();
    const apply = db.transaction((): boolean => {
      // 线内事件转待归类：lane_id 置 NULL（槽号保留，作者重新归置时参考）
      db.prepare(
        "UPDATE novel_outline_events SET lane_id = NULL, updated_at = ? WHERE lane_id = ? AND project_id = ?",
      ).run(Date.now(), laneId, lane.project_id);
      // 浮卡宿主不在格里了：全部收回卡内（card_x/y 置 NULL，虚线不连托盘）
      db.prepare(
        `UPDATE novel_outline_casts SET card_x = NULL, card_y = NULL
           WHERE event_id IN (SELECT id FROM novel_outline_events WHERE project_id = ? AND lane_id IS NULL)`,
      ).run(lane.project_id);
      // 线上的区域随删；时代带跨线，不动
      db.prepare("DELETE FROM novel_outline_zones WHERE lane_id = ?").run(laneId);
      db.prepare("DELETE FROM novel_outline_lanes WHERE id = ?").run(laneId);
      return true;
    });
    return apply();
  });

  /* ── 事件 ───────────────────────────────────────────────────── */

  ipcMain.handle("novel-outline-event-save", (_event, event: EventInput) => {
    if (!event?.id) return false;
    const existing = dbGet(
      `SELECT e.id, e.project_id FROM novel_outline_events e
        JOIN novel_outline_projects p ON p.id = e.project_id
        WHERE e.id = ? AND p.deleted_at IS NULL`,
      [event.id],
    ) as { id: string; project_id: string } | undefined;
    const now = Date.now();
    const laneId = typeof event.laneId === "string" && event.laneId ? event.laneId : null;
    const slot = laneId ? clampInt(event.slot, 0) : 0;
    if (existing) {
      dbRun(
        `UPDATE novel_outline_events
            SET lane_id = ?, slot = ?, sort = ?, break_before = ?, title = ?, body = ?, when_text = ?, starred = ?, updated_at = ?
          WHERE id = ?`,
        [
          laneId,
          slot,
          clampInt(event.sort, 0),
          event.breakBefore ? 1 : 0,
          clampText(event.title, 60),
          clampText(event.body, 20000),
          clampText(event.whenText, 60),
          event.starred ? 1 : 0,
          now,
          event.id,
        ],
      );
      // 入线事件若原来是待归类宿主，浮卡保持；转**待归类**时浮卡收回
      if (!laneId) {
        dbRun(
          "UPDATE novel_outline_casts SET card_x = NULL, card_y = NULL WHERE event_id = ?",
          [event.id],
        );
      }
      return true;
    }
    const projectId = (event as EventInput & { projectId?: string }).projectId ?? "";
    if (!getProjectRow(projectId)) return false;
    dbRun(
      `INSERT INTO novel_outline_events
        (id, project_id, lane_id, slot, sort, break_before, title, body, when_text, starred, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        event.id,
        projectId,
        laneId,
        slot,
        clampInt(event.sort, 0),
        event.breakBefore ? 1 : 0,
        clampText(event.title, 60),
        clampText(event.body, 20000),
        clampText(event.whenText, 60),
        event.starred ? 1 : 0,
        now,
        now,
      ],
    );
    return true;
  });

  ipcMain.handle("novel-outline-event-delete", (_event, eventId: string) => {
    const db = getDb();
    const apply = db.transaction((): boolean => {
      db.prepare("DELETE FROM novel_outline_casts WHERE event_id = ?").run(eventId);
      // 悬挂引用零容忍：删事件同事务清掉章节侧的拍入引用
      db.prepare(
        "UPDATE novel_chapters SET outline_event_id = NULL WHERE outline_event_id = ?",
      ).run(eventId);
      db.prepare("DELETE FROM novel_outline_events WHERE id = ?").run(eventId);
      return true;
    });
    return apply();
  });

  /* ── 实体（删实体 = 全部出场一起消失，单事务）────────────────── */

  ipcMain.handle("novel-outline-entity-save", (_event, entity: EntityInput) => {
    if (!entity?.id) return false;
    const existing = dbGet(
      `SELECT e.id, e.project_id, p.work_id AS work_id FROM novel_outline_entities e
        JOIN novel_outline_projects p ON p.id = e.project_id
        WHERE e.id = ? AND p.deleted_at IS NULL`,
      [entity.id],
    ) as { id: string; project_id: string; work_id: string | null } | undefined;
    const now = Date.now();
    const type = normalizeEntityType(entity.type);
    const name = clampText(entity.name, 40);
    const aliases = clampText(entity.aliases, 200);
    const body = clampText(entity.body, 2000);
    const colorSlot = clampText(entity.colorSlot, 20);
    if (existing) {
      dbRun(
        "UPDATE novel_outline_entities SET type = ?, name = ?, aliases = ?, body = ?, color_slot = ?, updated_at = ? WHERE id = ?",
        [type, name, aliases, body, colorSlot, now, entity.id],
      );
      // 手建要素的每次改写都镜像进作品（改名 / 改简介要立刻可见，不能等下次装载）。
      // 只处理 ol-n-*：镜像实体的 id 就是作品 id，反过来推会把作品旧值写回去。
      if (entity.id.startsWith(OUTLINE_LOCAL_PREFIX)) {
        broadcastPushedEntities(
          existing.work_id,
          pushOutlineEntitiesToWork(existing.project_id, entity.id),
        );
      }
      return true;
    }
    const projectId = (entity as EntityInput & { projectId?: string }).projectId ?? "";
    const projectRow = getProjectRow(projectId);
    if (!projectRow) return false;
    dbRun(
      `INSERT INTO novel_outline_entities
        (id, project_id, type, name, aliases, body, color_slot, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [entity.id, projectId, type, name, aliases, body, colorSlot, now, now],
    );
    // 新建同样即时镜像（作品为空时也照写：绑定新书后第一个角色就能落进作品）
    if (entity.id.startsWith(OUTLINE_LOCAL_PREFIX)) {
      broadcastPushedEntities(projectRow.work_id, pushOutlineEntitiesToWork(projectId, entity.id));
    }
    return true;
  });

  ipcMain.handle("novel-outline-entity-delete", (_event, entityId: string) => {
    const db = getDb();
    const apply = db.transaction((): boolean => {
      db.prepare("DELETE FROM novel_outline_casts WHERE entity_id = ?").run(entityId);
      db.prepare("DELETE FROM novel_outline_entities WHERE id = ?").run(entityId);
      return true;
    });
    return apply();
  });

  /* ── 出场（chip 幂等 upsert / 移除 / 改挂 / 浮卡落位）──────────── */

  ipcMain.handle("novel-outline-cast-set", (_event, patch: CastPatchInput) => {
    if (!patch?.eventId || !patch?.entityId) return false;
    // 事件存在 + 实体与事件同项目（casts 无 project_id / 无外键）
    if (!castScopeOk(patch.eventId, patch.entityId)) return false;
    // 幂等 upsert：同一事件同一实体只一枚 chip（主键兜底 + ON CONFLICT 更新）
    dbRun(
      `INSERT INTO novel_outline_casts (event_id, entity_id, role_label, sort, card_x, card_y)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(event_id, entity_id) DO UPDATE SET
         role_label = excluded.role_label,
         sort = excluded.sort,
         card_x = excluded.card_x,
         card_y = excluded.card_y`,
      [
        patch.eventId,
        patch.entityId,
        clampText(patch.roleLabel, 20),
        clampInt(patch.sort, 0),
        typeof patch.cardX === "number" ? Math.floor(patch.cardX) : null,
        typeof patch.cardY === "number" ? Math.floor(patch.cardY) : null,
      ],
    );
    return true;
  });

  ipcMain.handle("novel-outline-cast-remove", (_event, eventId: string, entityId: string) => {
    return (
      dbRun("DELETE FROM novel_outline_casts WHERE event_id = ? AND entity_id = ?", [
        eventId,
        entityId,
      ]).changes > 0
    );
  });

  // 改挂：把某事件的出场挪到另一事件（浮卡拖到别的卡上）。
  // 目标已有同实体 chip → 拒绝（UI 提示「这个事件里已经有一张了」并复位）。
  ipcMain.handle(
    "novel-outline-cast-move",
    (_event, eventId: string, entityId: string, toEventId: string) => {
      if (!eventId || !toEventId || eventId === toEventId) return false;
      if (!castScopeOk(eventId, entityId, toEventId)) return false;
      const dup = dbGet(
        "SELECT 1 AS hit FROM novel_outline_casts WHERE event_id = ? AND entity_id = ?",
        [toEventId, entityId],
      );
      if (dup) return false;
      const db = getDb();
      const apply = db.transaction((): boolean => {
        const row = db
          .prepare(
            "SELECT role_label, sort, card_x, card_y FROM novel_outline_casts WHERE event_id = ? AND entity_id = ?",
          )
          .get(eventId, entityId) as OutlineCastRow | undefined;
        if (!row) return false;
        db.prepare("DELETE FROM novel_outline_casts WHERE event_id = ? AND entity_id = ?").run(
          eventId,
          entityId,
        );
        db.prepare(
          "INSERT INTO novel_outline_casts (event_id, entity_id, role_label, sort, card_x, card_y) VALUES (?, ?, ?, ?, NULL, NULL)",
        ).run(toEventId, entityId, row.role_label, row.sort);
        return true;
      });
      return apply();
    },
  );

  /* ── 区域 / 时代带（自适应在渲染层纯函数，这里只存槽号区间）────── */

}

