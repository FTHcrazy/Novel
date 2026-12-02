/**
 * 大纲项目通道：列表 / 新建 / 重命名 / 软删 / 彻底删除 / 打开装载
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { OutlineProjectRow, OutlineLaneRow, OutlineEventRow, OutlineEntityRow, OutlineCastRow, OutlineZoneRow, OutlineEraRow, OutlineProjectDTO, OutlineBundleDTO } from "./outline-handlers-shared";
import { clampText, mapProject, mapLane, mapEvent, mapEntity, mapCast, mapZone, mapEra, getProjectRow, DEFAULT_LANE_NAME, ensureDefaultLane, purgeOutlineProjectData } from "./outline-handlers-shared";
import { ipcMain } from "electron";
import { randomUUID } from "node:crypto";
import { toOutlineIpcJson } from "./outline-ipc-payload";
import { novelAll as dbAll, novelRun as dbRun, getNovelDb as getDb, isNovelDbReady } from "../../novel/novel-db";
import { log } from "../../core/logger";

export function registerOutlineProjectHandlers(): void {
  /* ── 项目（草稿 / 作品大纲统一宿主）────────────────────────────── */

  // 项目列表（不含回收站里的）：drafts = work_id IS NULL（按最近编辑倒序），
  // works = 已绑定作品的大纲（渲染层只取最近 5 部展示）
  ipcMain.handle("novel-outline-project-list", () => {
    if (!isNovelDbReady()) return { drafts: [], works: [] };
    // 附带每份大纲的事件数：书架「大纲 · N 个事件」快捷入口直接读，不再逐份 load
    const rows = dbAll(
      `SELECT p.*, (SELECT COUNT(*) FROM novel_outline_events e
                    WHERE e.project_id = p.id) AS event_count
       FROM novel_outline_projects p
       WHERE p.deleted_at IS NULL
       ORDER BY p.updated_at DESC`,
    ) as OutlineProjectRow[];
    const all = rows.map(mapProject);
    return {
      drafts: all.filter((p) => p.workId === null),
      works: all.filter((p) => p.workId !== null),
    };
  });

  // 新建草稿：id 由渲染层生成；默认名空串（UI 显示「未命名大纲」）
  ipcMain.handle(
    "novel-outline-project-create",
    (_event, id: string, name: string): OutlineProjectDTO | null => {
      const now = Date.now();
      try {
        const db = getDb();
        // 项目行 + 默认「主线」同一事务：空画布没有轨道行 = 卡片无处可落
        // （拖拽命不中、新建事件只能进待归类），新草稿必须自带一条线。
        const apply = db.transaction((): void => {
          db.prepare(
            "INSERT INTO novel_outline_projects (id, name, work_id, sort, created_at, updated_at) VALUES (?, ?, NULL, 0, ?, ?)",
          ).run(id, clampText(name, 40), now, now);
          db.prepare(
            `INSERT INTO novel_outline_lanes (id, project_id, name, note, sort, created_at, updated_at)
             VALUES (?, ?, ?, '', 0, ?, ?)`,
          ).run(`ol-l-${randomUUID()}`, id, DEFAULT_LANE_NAME, now, now);
        });
        apply();
      } catch (error) {
        log("warn", "main", "outline-handlers", "新建大纲草稿失败", {
          reason: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
      const row = getProjectRow(id);
      return row ? mapProject(row) : null;
    },
  );

  ipcMain.handle("novel-outline-project-rename", (_event, id: string, name: string) => {
    const trimmed = clampText(name, 40).trim();
    if (!trimmed) return false;
    return (
      dbRun(
        "UPDATE novel_outline_projects SET name = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
        [trimmed, Date.now(), id],
      ).changes > 0
    );
  });

  // 软删除草稿（进回收站）：六表原位保留，恢复清标记（novel-trash-restore）
  ipcMain.handle("novel-outline-project-trash", (_event, id: string) => {
    return (
      dbRun(
        "UPDATE novel_outline_projects SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL AND work_id IS NULL",
        [Date.now(), id],
      ).changes > 0
    );
  });

  // 彻底删除（回收站过期 / 手动清除）：六表 + 项目行一个事务物理清空
  ipcMain.handle("novel-outline-purge", (_event, id: string) => {
    const db = getDb();
    const apply = db.transaction((): boolean => {
      purgeOutlineProjectData(db, id);
      db.prepare("DELETE FROM novel_outline_projects WHERE id = ?").run(id);
      return true;
    });
    return apply();
  });

  /* ── 工作台装载 ─────────────────────────────────────────────── */

  ipcMain.handle("novel-outline-load", (_event, projectId: string): string | null => {
    try {
      const bundle = loadBundle(projectId);
      // 无条件 JSON 编码：返回值必须是「三道结构化克隆的公共子集」（字符串）。
      // 详见 outline-ipc-payload.ts 的模块注释——v8.serialize 自检只能证明
      // Node 侧的克隆能过，证明不了 Electron / contextBridge 那两道能过。
      return bundle === null ? null : toOutlineIpcJson(bundle);
    } catch (error) {
      const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      log("error", "main", "outline-handlers", "novel-outline-load 处理异常", {
        reason,
        stack: error instanceof Error ? error.stack : undefined,
        projectId,
      });
      // Electron 序列化抛出的 Error 时会连同 cause / 自有属性一起克隆；
      // 原生 DB 错误里挂着 native 引用时，连错误都克隆失败，渲染层就只剩
      // 一句「An object could not be cloned.」。这里只抛纯字符串字段的新 Error。
      // eslint-disable-next-line preserve-caught-error -- 刻意不挂 cause：native 引用会让 IPC 克隆失败
      throw new Error(reason);
    }
  });

  function loadBundle(projectId: string): OutlineBundleDTO | null {
    if (!isNovelDbReady()) return null;
    const projectRow = getProjectRow(projectId);
    if (!projectRow) return null;
    let lanes = dbAll(
      "SELECT * FROM novel_outline_lanes WHERE project_id = ? ORDER BY sort",
      [projectId],
    ) as OutlineLaneRow[];
    // 老草稿（默认车道机制之前建的）装载时就地补一条「主线」：否则这张
    // 空白画布没有轨道行，卡片拖不进来、新建事件只能进待归类。
    // 补线失败（库只读 / 被锁）不能连带装载失败——退化成旧的空画布即可。
    if (lanes.length === 0) {
      try {
        ensureDefaultLane(projectId);
        lanes = dbAll(
          "SELECT * FROM novel_outline_lanes WHERE project_id = ? ORDER BY sort",
          [projectId],
        ) as OutlineLaneRow[];
      } catch (error) {
        log("warn", "main", "outline-handlers", "补默认时间线失败（按空画布继续）", {
          projectId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    const events = dbAll(
      "SELECT * FROM novel_outline_events WHERE project_id = ? ORDER BY slot, sort",
      [projectId],
    ) as OutlineEventRow[];
    const entities = dbAll(
      "SELECT * FROM novel_outline_entities WHERE project_id = ? ORDER BY created_at",
      [projectId],
    ) as OutlineEntityRow[];
    const casts = dbAll(
      `SELECT c.* FROM novel_outline_casts c
        JOIN novel_outline_events e ON e.id = c.event_id
        WHERE e.project_id = ? ORDER BY c.sort`,
      [projectId],
    ) as OutlineCastRow[];
    const zones = dbAll(
      "SELECT * FROM novel_outline_zones WHERE project_id = ? ORDER BY sort",
      [projectId],
    ) as OutlineZoneRow[];
    const eras = dbAll(
      "SELECT * FROM novel_outline_eras WHERE project_id = ? ORDER BY from_slot",
      [projectId],
    ) as OutlineEraRow[];
    // 已拍章计数（§7.4「已拍 N 章」角标）：按 outline_event_id 聚合在架章节
    const refs = dbAll(
      `SELECT outline_event_id AS event_id, COUNT(*) AS n
         FROM novel_chapters
        WHERE outline_event_id IS NOT NULL AND deleted_at IS NULL
        GROUP BY outline_event_id`,
    ) as Array<{ event_id: string; n: number }>;
    const chapterRefs: Record<string, number> = {};
    for (const ref of refs) chapterRefs[ref.event_id] = Number(ref.n) || 0;
    // 这里保持原始 DTO 组装；跨 IPC 的安全化统一在 handler 出口做一次
    // toOutlineIpcJson，避免两条返回路径（自检通过 / 兜底）行为不一致。
    const bundle: OutlineBundleDTO = {
      project: mapProject(projectRow),
      lanes: lanes.map(mapLane),
      events: events.map(mapEvent),
      entities: entities.map(mapEntity),
      casts: casts.map(mapCast),
      zones: zones.map(mapZone),
      eras: eras.map(mapEra),
      chapterRefs,
    };
    return bundle;
  }

  /* ── 泳道（删线：事件转待归类 + 浮卡收回 + zone 随删，单事务）──── */

}

