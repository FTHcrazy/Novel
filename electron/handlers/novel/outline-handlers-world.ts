/**
 * 大纲世界通道：区域 / 时代带（novel-outline-zone-* / novel-outline-era-*）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { ZoneInput, EraInput } from "./outline-handlers-shared";
import { clampText, clampInt, normalizeZoneShape, clampMemberIds, getProjectRow } from "./outline-handlers-shared";
import { ipcMain } from "electron";
import { novelGet as dbGet, novelRun as dbRun, getNovelDb as getDb } from "../../novel/novel-db";

export function registerOutlineWorldHandlers(): void {
  ipcMain.handle("novel-outline-zone-save", (_event, zone: ZoneInput) => {
    if (!zone?.id || !zone.laneId) return false;
    if (zone.toSlot < zone.fromSlot) return false;
    const existing = dbGet(
      `SELECT z.id FROM novel_outline_zones z
        JOIN novel_outline_projects p ON p.id = z.project_id
        WHERE z.id = ? AND p.deleted_at IS NULL`,
      [zone.id],
    );
    const now = Date.now();
    const from = clampInt(zone.fromSlot, 0);
    const to = clampInt(zone.toSlot, 0);
    if (existing) {
      dbRun(
        `UPDATE novel_outline_zones
            SET lane_id = ?, name = ?, note = ?, color_slot = ?, shape = ?, solid = ?, filled = ?, from_slot = ?, to_slot = ?, member_ids = ?, sort = ?, updated_at = ?
          WHERE id = ?`,
        [
          zone.laneId,
          clampText(zone.name, 30),
          clampText(zone.note, 2000),
          clampText(zone.colorSlot, 20),
          normalizeZoneShape(zone.shape),
          zone.solid ? 1 : 0,
          zone.filled ? 1 : 0,
          from,
          to,
          clampMemberIds(zone.memberIds),
          clampInt(zone.sort, 0),
          now,
          zone.id,
        ],
      );
      return true;
    }
    const projectId = (zone as ZoneInput & { projectId?: string }).projectId ?? "";
    if (!getProjectRow(projectId)) return false;
    dbRun(
      `INSERT INTO novel_outline_zones
        (id, project_id, lane_id, name, note, color_slot, shape, solid, filled, from_slot, to_slot, member_ids, sort, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        zone.id,
        projectId,
        zone.laneId,
        clampText(zone.name, 30),
        clampText(zone.note, 2000),
        clampText(zone.colorSlot, 20),
        normalizeZoneShape(zone.shape),
        zone.solid ? 1 : 0,
        zone.filled ? 1 : 0,
        from,
        to,
        clampMemberIds(zone.memberIds),
        clampInt(zone.sort, 0),
        now,
        now,
      ],
    );
    return true;
  });

  ipcMain.handle("novel-outline-zone-delete", (_event, zoneId: string) => {
    return dbRun("DELETE FROM novel_outline_zones WHERE id = ?", [zoneId]).changes > 0;
  });

  /**
   * 写一条时间段（存在则更新、不存在则插入）。
   *
   * 抽成函数是为了给下面的批量通道复用：删泳道后 era 区间要按剩余成员收缩，
   * 一条线可能同时改动几十个时间段 —— 逐个 `eraSave` 就是几十次 IPC + 几十次
   * fsync（评审 P2-14）。单条与批量必须走同一份写入逻辑，否则两边口径会漂。
   */
  const applyEra = (era: EraInput & { projectId?: string }, now: number): boolean => {
    if (!era?.id) return false;
    if (era.toSlot < era.fromSlot) return false;
    const from = clampInt(era.fromSlot, 0);
    const to = clampInt(era.toSlot, 0);
    const existing = dbGet(
      `SELECT e.id FROM novel_outline_eras e
        JOIN novel_outline_projects p ON p.id = e.project_id
        WHERE e.id = ? AND p.deleted_at IS NULL`,
      [era.id],
    );
    if (existing) {
      dbRun(
        `UPDATE novel_outline_eras
            SET name = ?, note = ?, color_slot = ?, from_slot = ?, to_slot = ?, sort = ?, updated_at = ?
          WHERE id = ?`,
        [
          clampText(era.name, 30),
          clampText(era.note, 200),
          clampText(era.colorSlot, 20),
          from,
          to,
          clampInt(era.sort, 0),
          now,
          era.id,
        ],
      );
      return true;
    }
    const projectId = era.projectId ?? "";
    if (!getProjectRow(projectId)) return false;
    dbRun(
      `INSERT INTO novel_outline_eras
        (id, project_id, name, note, color_slot, from_slot, to_slot, sort, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        era.id,
        projectId,
        clampText(era.name, 30),
        clampText(era.note, 200),
        clampText(era.colorSlot, 20),
        from,
        to,
        clampInt(era.sort, 0),
        now,
        now,
      ],
    );
    return true;
  };

  ipcMain.handle("novel-outline-era-save", (_event, era: EraInput) =>
    applyEra(era, Date.now()),
  );

  /** 批量写时间段：单事务内逐条 upsert，任一条失败整体回滚（删泳道收缩用） */
  ipcMain.handle("novel-outline-eras-save", (_event, eras: EraInput[]) => {
    if (!Array.isArray(eras) || eras.length === 0) return false;
    const db = getDb();
    const now = Date.now();
    const apply = db.transaction((): boolean => {
      for (const era of eras) {
        if (!applyEra(era, now)) return false;
      }
      return true;
    });
    return apply();
  });

  ipcMain.handle("novel-outline-era-delete", (_event, eraId: string) => {
    return dbRun("DELETE FROM novel_outline_eras WHERE id = ?", [eraId]).changes > 0;
  });

  /* ── 「由此大纲创建作品」绑定（v7.1 FR-28，单事务 + UNIQUE 硬守）── */

}

