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
import { broadcastEntitiesChanged } from "../../novel/novel-links-events";
import { log } from "../../core/logger";
import {
  getNovelDb,
  isNovelDbReady,
  novelAll,
  novelGet,
} from "../../novel/novel-db";
import { getProjectRow } from "./outline-handlers-shared";

/** 推送结果：新建几张、覆盖几张、以及被写过的卡（完整本体，供广播） */
export interface OutlinePushOutcome {
  /** 本次新建的卡数 */
  created: number;
  /** 本次覆盖的既有卡数 */
  updated: number;
  /**
   * 本次写入的全部作品要素**完整本体**（新建 + 覆盖）。
   *
   * 为什么新建与覆盖都要带、且要带全量：作品侧内存里这两种情况分别是
   * 「没有这张卡」与「还是旧名字 / 旧简介」，只给 id / 名字都重建不出来；
   * 而重载整个 bundle 会顶掉正在编辑的正文。走 `novel-entities-changed`
   * 按 id 覆盖合并，两条都避开。
   *
   * 只广播新建是上一版的漏洞：在大纲里改角色名走的是 UPDATE，作品侧
   * 永远收不到，切回写作页还是旧名字（实机报障）。
   */
  changed: NovelEntityDTO[];
}

const EMPTY: OutlinePushOutcome = { created: 0, updated: 0, changed: [] };

/** novel_entities 的最小投影（广播用的完整本体来源） */
interface EntityRow {
  id: string;
  work_id: string;
  type: string;
  name: string;
  aliases: string;
  summary: string;
  content: string;
  fields: string;
  sort: number;
}

function parseJson<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

/** JSON 数组文本 → 字符串数组（aliases 列） */
function toStringArray(value: string): string[] {
  const parsed = parseJson<unknown>(value ?? "[]", []);
  return Array.isArray(parsed)
    ? parsed.filter((item): item is string => typeof item === "string")
    : [];
}

/** 库行 → 渲染层要素 DTO（aliases / fields 都是 JSON 文本） */
function rowToDto(row: EntityRow): NovelEntityDTO {
  const fields = parseJson<unknown>(row.fields ?? "{}", {});
  return {
    id: row.id,
    workId: row.work_id,
    type: row.type as NovelEntityDTO["type"],
    name: row.name,
    aliases: toStringArray(row.aliases),
    summary: row.summary,
    content: row.content,
    fields:
      fields && typeof fields === "object" && !Array.isArray(fields)
        ? (fields as Record<string, string>)
        : {},
    sort: Number(row.sort) || 0,
  };
}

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

  // 已删除的也要读出来：它的存在决定「不复活」，不能当成没有；
  // 别名要带上：只改别名的改动同样要推（否则作品侧永远停在旧别名）
  const workRows = novelAll(
    "SELECT id, name, aliases, summary, deleted_at FROM novel_entities WHERE work_id = ?",
    [workId],
  ) as Array<{
    id: string;
    name: string;
    aliases: string;
    summary: string;
    deleted_at: number | null;
  }>;

  const plan = planOutlineToWorkSync(
    outlineEntities,
    workRows.map((row) => ({
      id: row.id,
      name: row.name,
      summary: row.summary,
      aliases: toStringArray(row.aliases),
      deleted: row.deleted_at !== null,
    })),
  );
  if (plan.length === 0) return EMPTY;

  const changed: NovelEntityDTO[] = [];
  let created = 0;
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
          created += 1;
          changed.push({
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
        if (Number(result.changes) > 0) {
          updated += 1;
          // 覆盖也要把新值告诉作品侧：改名 / 改简介走的就是这条分支，
          // 不广播的话作品页会一直显示旧名字（实机报障）。
          const fresh = novelGet(
            `SELECT id, work_id, type, name, aliases, summary, content, fields, sort
               FROM novel_entities WHERE id = ?`,
            [row.id],
          ) as EntityRow | undefined;
          if (fresh) changed.push(rowToDto(fresh));
        }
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
  return { created, updated, changed };
}

/**
 * 把推送写过的作品要素广播给作品侧（主窗口 / 行囊 / 关系图）。
 *
 * **不排除发送者**：大纲页与作品页同属主窗口（同一个 WebContents），
 * `broadcastEntitiesChanged` 一排除就等于「谁都不通知」——正文里表现成
 * 「库里已经有卡了，切回作品还是看不到」。其它窗口收到后按 workId 过滤，
 * 不会串书。
 *
 * 走 `restored` 通道（完整本体）：新建时作品侧内存里没有这张卡，改名时
 * 内存里还是旧值，两种情况都得靠本体覆盖；消费方按 id upsert，不重载
 * bundle，不会顶掉正在编辑的正文。
 */
export function broadcastPushedEntities(
  workId: string | null,
  outcome: OutlinePushOutcome,
): void {
  if (!workId || outcome.changed.length === 0) return;
  broadcastEntitiesChanged(null, { workId, restored: outcome.changed });
}
