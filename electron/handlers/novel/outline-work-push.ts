/**
 * 大纲手建要素 → 作品要素的推送（绑定链路的反向补足）
 *
 * 背景：`novel-outline-sync-work-characters` 只做「作品 → 大纲」的镜像。
 * 作者在大纲里手建的角色（`ol-n-*`）因此永远进不了作品：绑定新建作品时
 * 作品是空的，绑定已有作品时又只有作品单向流进大纲。这里补反向：
 *
 * - 绑定作品后（含新建的空作品）调一次全量推送 → 大纲里已写好的角色立刻成卡；
 * - 之后每次 `novel-outline-entity-save`（新建 / 改名 / 改简介）推这一条
 *   → 作品侧连续保持同步，不必等下次装载；
 * - 每次装载已绑定大纲时再全量跑一遍（幂等）→ 兜住历史数据与失败重试。
 *
 * 幂等与跳过规则全部在 `planOutlineToWorkSync` 里（纯函数、有单测），这里
 * 只负责读写与事务。失败一律吞掉：推送是锦上添花，不能阻断大纲保存。
 */
import type { OutlineEntityMirror } from "../../../src/shared/novel/outline/work-sync";
import type { NovelEntityDTO } from "../../../src/shared/types/electron";
import { planOutlineToWorkSync } from "../../../src/shared/novel/outline/work-sync";
import type { WebContents } from "electron";
import { broadcastEntitiesChanged } from "../../novel/novel-links-events";
import { log } from "../../core/logger";
import {
  getNovelDb,
  isNovelDbReady,
  novelAll,
  novelGet,
} from "../../novel/novel-db";
import { getProjectRow } from "./outline-handlers-shared";

/** 推送结果：新建的卡（完整本体，供广播给作品侧）+ 覆盖了几张 */
export interface OutlinePushOutcome {
  /**
   * 本次新建的作品要素**完整本体**。
   *
   * 为什么带全量而不是只带 id / 名字：作品侧（主窗口）的内存 bundle 里没有
   * 这张卡，精简载荷只能显示一个没有简介的空壳；而重载 bundle 会顶掉正在
   * 编辑的正文。走 `novel-entities-changed` 的 `restored` 通道按 id 幂等合并，
   * 两条都避开。
   */
  created: NovelEntityDTO[];
  updated: number;
}

const EMPTY: OutlinePushOutcome = { created: [], updated: 0 };

/**
 * 把某份大纲的手建要素推进它绑定的作品。
 *
 * @param projectId    大纲项目 id
 * @param onlyEntityId 只推这一条（保存单条时用）；省略 = 全量（绑定时 / 装载时）
 */
export function pushOutlineEntitiesToWork(
  projectId: string,
  onlyEntityId?: string,
): OutlinePushOutcome {
  if (!isNovelDbReady() || !projectId) return EMPTY;
  const project = getProjectRow(projectId);
  const workId = project?.work_id;
  if (!workId) return EMPTY; // 草稿态：没有作品可写

  const outlineRows = novelAll(
    `SELECT id, type, name, aliases, body, color_slot FROM novel_outline_entities
      WHERE project_id = ?${onlyEntityId ? " AND id = ?" : ""}`,
    onlyEntityId ? [projectId, onlyEntityId] : [projectId],
  ) as Array<{
    id: string;
    type: string;
    name: string;
    aliases: string;
    body: string;
    color_slot: string;
  }>;
  if (outlineRows.length === 0) return EMPTY;

  const outlineEntities: OutlineEntityMirror[] = outlineRows.map((row) => ({
    id: row.id,
    type: row.type,
    name: row.name,
    aliases: row.aliases,
    body: row.body,
    colorSlot: row.color_slot,
  }));

  // 已删除的也要读出来：它的存在决定「不复活」，不能当成没有
  const workRows = novelAll(
    "SELECT id, name, summary, deleted_at FROM novel_entities WHERE work_id = ?",
    [workId],
  ) as Array<{
    id: string;
    name: string;
    summary: string;
    deleted_at: number | null;
  }>;

  const plan = planOutlineToWorkSync(
    outlineEntities,
    workRows.map((row) => ({
      id: row.id,
      name: row.name,
      summary: row.summary,
      deleted: row.deleted_at !== null,
    })),
  );
  if (plan.length === 0) return EMPTY;

  const created: NovelEntityDTO[] = [];
  let updated = 0;
  try {
    const db = getNovelDb();
    const now = Date.now();
    const maxRow = novelGet(
      "SELECT COALESCE(MAX(sort), 0) AS maxSort FROM novel_entities WHERE work_id = ?",
      [workId],
    ) as { maxSort?: number } | undefined;
    let nextSort = Number(maxRow?.maxSort ?? 0);

    const apply = db.transaction((): void => {
      for (const row of plan) {
        if (row.isNew) {
          nextSort += 1;
          db.prepare(
            `INSERT INTO novel_entities
              (id, work_id, type, name, aliases, summary, content, fields, sort, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            row.id,
            workId,
            row.type,
            row.name,
            JSON.stringify(row.aliases),
            row.summary,
            "",
            "{}",
            nextSort,
            now,
            now,
          );
          created.push({
            id: row.id,
            workId,
            type: row.type as NovelEntityDTO["type"],
            name: row.name,
            aliases: row.aliases,
            summary: row.summary,
            content: "",
            fields: {},
            sort: nextSort,
          });
          continue;
        }
        const result = db
          .prepare(
            `UPDATE novel_entities
                SET type = ?, name = ?, aliases = ?, summary = ?, updated_at = ?
              WHERE id = ? AND work_id = ? AND deleted_at IS NULL`,
          )
          .run(
            row.type,
            row.name,
            JSON.stringify(row.aliases),
            row.summary,
            now,
            row.id,
            workId,
          );
        if (Number(result.changes) > 0) updated += 1;
      }
    });
    apply();
  } catch (error) {
    log("warn", "main", "outline-handlers", "大纲要素推送作品失败", {
      projectId,
      reason: error instanceof Error ? error.message : String(error),
    });
    return EMPTY;
  }
  return { created, updated };
}

/**
 * 推送成功后把新建的作品要素卡广播给作品侧（主窗口 / 行囊 / 关系图）。
 *
 * 走 `restored` 而不是 `created`：作品侧内存里没有这张卡，而 `created` 只带
 * id / 名字 / 类型，接收方重建不出简介与别名；`restored` 是**完整本体**，
 * 且消费方已有按 id 幂等合并的逻辑（不重载 bundle，不会顶掉正在编辑的正文）。
 *
 * 必须带 `workId`：消费方在 workId 缺省时不做过滤，会把别的书的要素塞进来。
 */
export function broadcastPushedEntities(
  sender: WebContents,
  workId: string | null,
  outcome: OutlinePushOutcome,
): void {
  if (!workId || outcome.created.length === 0) return;
  broadcastEntitiesChanged(sender, { workId, restored: outcome.created });
}
