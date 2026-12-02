/**
 * 大纲域 handlers 共享层：行类型 / DTO / 输入类型 / 归一化与映射
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import { novelGet as dbGet, novelRun as dbRun, getNovelDb as getDb } from "../../novel/novel-db";
import { randomUUID } from "node:crypto";

export interface OutlineProjectRow {
  id: string;
  name: string;
  work_id: string | null;
  sort: number;
  deleted_at: number | null;
  created_at: number;
  updated_at: number;
  /** project-list 的 JOIN 附加列；其余查询无此列 → mapProject 兜底 0 */
  event_count?: number;
}

export interface OutlineLaneRow {
  id: string;
  project_id: string;
  name: string;
  note: string;
  sort: number;
  created_at: number;
  updated_at: number;
}

export interface OutlineEventRow {
  id: string;
  project_id: string;
  lane_id: string | null;
  slot: number;
  sort: number;
  break_before: number;
  title: string;
  body: string;
  when_text: string;
  starred: number;
  created_at: number;
  updated_at: number;
}

export interface OutlineEntityRow {
  id: string;
  project_id: string;
  type: string;
  name: string;
  aliases: string;
  body: string;
  color_slot: string;
  created_at: number;
  updated_at: number;
}

export interface OutlineCastRow {
  event_id: string;
  entity_id: string;
  role_label: string;
  sort: number;
  card_x: number | null;
  card_y: number | null;
}

export interface OutlineZoneRow {
  id: string;
  project_id: string;
  lane_id: string;
  name: string;
  note: string;
  color_slot: string;
  shape: string;
  solid: number;
  filled: number;
  from_slot: number;
  to_slot: number;
  member_ids: string | null;
  sort: number;
  created_at: number;
  updated_at: number;
}

export interface OutlineEraRow {
  id: string;
  project_id: string;
  name: string;
  note: string;
  color_slot: string;
  from_slot: number;
  to_slot: number;
  sort: number;
  created_at: number;
  updated_at: number;
}

// ── DTO（camelCase，渲染层契约） ──

export interface OutlineProjectDTO {
  id: string;
  name: string;
  workId: string | null;
  updatedAt: number;
  /** 事件数（project-list 附带；其余装载路径为 0） */
  eventCount: number;
}

export interface OutlineLaneDTO {
  id: string;
  name: string;
  note: string;
  sort: number;
}

export interface OutlineEventDTO {
  id: string;
  laneId: string | null;
  slot: number;
  sort: number;
  breakBefore: boolean;
  title: string;
  body: string;
  whenText: string;
  starred: boolean;
}

export interface OutlineEntityDTO {
  id: string;
  type: "char" | "force" | "item" | "place" | "clue" | string;
  name: string;
  aliases: string;
  body: string;
  colorSlot: string;
}

export interface OutlineCastDTO {
  eventId: string;
  entityId: string;
  roleLabel: string;
  sort: number;
  cardX: number | null;
  cardY: number | null;
}

export interface OutlineZoneDTO {
  id: string;
  laneId: string;
  name: string;
  note: string;
  colorSlot: string;
  shape: "brace" | "box" | "pill" | string;
  solid: boolean;
  filled: boolean;
  fromSlot: number;
  toSlot: number;
  /** 显式成员事件 id：非空时渲染按成员收包（同槽堆叠多卡只包选中几张） */
  memberIds: string[];
  sort: number;
}

export interface OutlineEraDTO {
  id: string;
  name: string;
  note: string;
  colorSlot: string;
  fromSlot: number;
  toSlot: number;
  sort: number;
}

/** 工作台整包装载（一次 IPC 拉齐七表 + 已拍章计数） */
export interface OutlineBundleDTO {
  project: OutlineProjectDTO;
  lanes: OutlineLaneDTO[];
  events: OutlineEventDTO[];
  entities: OutlineEntityDTO[];
  casts: OutlineCastDTO[];
  zones: OutlineZoneDTO[];
  eras: OutlineEraDTO[];
  /** 已拍章计数：eventId → 引用章数（「已拍 N 章」角标） */
  chapterRefs: Record<string, number>;
}

// ── 入参（渲染层传来的半信任数据：先收窄再进业务） ──

export interface LaneInput {
  id: string;
  name?: string;
  note?: string;
  sort?: number;
}

export interface EventInput {
  id: string;
  laneId?: string | null;
  slot?: number;
  sort?: number;
  breakBefore?: boolean;
  title?: string;
  body?: string;
  whenText?: string;
  starred?: boolean;
}

export interface EntityInput {
  id: string;
  type?: string;
  name?: string;
  aliases?: string;
  body?: string;
  colorSlot?: string;
}

export interface CastPatchInput {
  eventId: string;
  entityId: string;
  roleLabel?: string;
  sort?: number;
  cardX?: number | null;
  cardY?: number | null;
}

export interface ZoneInput {
  id: string;
  laneId: string;
  name?: string;
  note?: string;
  colorSlot?: string;
  shape?: string;
  solid?: boolean;
  filled?: boolean;
  fromSlot: number;
  toSlot: number;
  /** 显式成员事件 id：非空时渲染按成员收包（同槽堆叠多卡只包选中几张） */
  memberIds?: string[];
  sort?: number;
}

export interface EraInput {
  id: string;
  name?: string;
  note?: string;
  colorSlot?: string;
  fromSlot: number;
  toSlot: number;
  sort?: number;
}

// ── 归一化工具 ──

export const clampText = (value: unknown, max: number): string => {
  if (typeof value !== "string") return "";
  return value.slice(0, max);
};

export const clampInt = (value: unknown, min: number, fallback = 0): number => {
  const num = typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.max(min, num);
};

export const ENTITY_TYPES = new Set(["char", "force", "item", "place", "clue"]);
export const ZONE_SHAPES = new Set(["brace", "box", "pill"]);

export function normalizeEntityType(value: unknown): string {
  return typeof value === "string" && ENTITY_TYPES.has(value) ? value : "char";
}

export function normalizeZoneShape(value: unknown): string {
  return typeof value === "string" && ZONE_SHAPES.has(value) ? value : "brace";
}

// ── 行 → DTO 映射 ──

export const mapProject = (row: OutlineProjectRow): OutlineProjectDTO => ({
  id: row.id,
  name: row.name,
  workId: row.work_id,
  updatedAt: row.updated_at,
  eventCount: row.event_count ?? 0,
});

export const mapLane = (row: OutlineLaneRow): OutlineLaneDTO => ({
  id: row.id,
  name: row.name,
  note: row.note,
  sort: row.sort,
});

export const mapEvent = (row: OutlineEventRow): OutlineEventDTO => ({
  id: row.id,
  laneId: row.lane_id,
  slot: row.slot,
  sort: row.sort,
  breakBefore: row.break_before === 1,
  title: row.title,
  body: row.body,
  whenText: row.when_text,
  starred: row.starred === 1,
});

export const mapEntity = (row: OutlineEntityRow): OutlineEntityDTO => ({
  id: row.id,
  type: row.type,
  name: row.name,
  aliases: row.aliases,
  body: row.body,
  colorSlot: row.color_slot,
});

export const mapCast = (row: OutlineCastRow): OutlineCastDTO => ({
  eventId: row.event_id,
  entityId: row.entity_id,
  roleLabel: row.role_label,
  sort: row.sort,
  cardX: row.card_x,
  cardY: row.card_y,
});

/** 成员 id 列表落库口径：字符串数组 JSON，去重、限量、单条限长 */
export const clampMemberIds = (value: unknown): string => {
  if (!Array.isArray(value)) return "[]";
  const ids = value
    .filter((id): id is string => typeof id === "string" && id.length > 0)
    .slice(0, 200)
    .map((id) => id.slice(0, 64));
  return JSON.stringify([...new Set(ids)]);
};

/** 读库反向：坏数据一律归空数组（渲染退回槽号区间收包） */
export const parseMemberIds = (value: string | null): string[] => {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((id): id is string => typeof id === "string");
  } catch {
    return [];
  }
};

export const mapZone = (row: OutlineZoneRow): OutlineZoneDTO => ({
  id: row.id,
  laneId: row.lane_id,
  name: row.name,
  note: row.note,
  colorSlot: row.color_slot,
  shape: row.shape,
  solid: row.solid === 1,
  filled: row.filled === 1,
  fromSlot: row.from_slot,
  toSlot: row.to_slot,
  memberIds: parseMemberIds(row.member_ids),
  sort: row.sort,
});

export const mapEra = (row: OutlineEraRow): OutlineEraDTO => ({
  id: row.id,
  name: row.name,
  note: row.note,
  colorSlot: row.color_slot,
  fromSlot: row.from_slot,
  toSlot: row.to_slot,
  sort: row.sort,
});

// ── 内部工具 ──

export function getProjectRow(id: string): OutlineProjectRow | undefined {
  return dbGet(
    "SELECT * FROM novel_outline_projects WHERE id = ? AND deleted_at IS NULL",
    [id],
  ) as OutlineProjectRow | undefined;
}

/** 空白大纲的默认车道名：画布必须至少有一条轨道行，卡片才有落点 */
export const DEFAULT_LANE_NAME = "主线";

/**
 * 给「一条车道都没有」的大纲补一条默认线（主线），已有线时原样返回首条 id。
 *
 * 为什么必须有：事件的落格坐标是 (lane_id, slot, sort)，画布的可放置区域
 * 完全由车道行决定。零车道的画布没有任何命中区——托盘 / 搜索 / 幽灵卡片
 * 拖进来都命不中目标，新建事件也只会进待归类，用户看到就是「空白画布
 * 拖不进东西」。新草稿在 projectCreate 里与项目行同事务建线；这里兜的是
 * 默认车道机制之前建好的既有草稿（以及历史数据被异常清空的情况）。
 */
export function ensureDefaultLane(projectId: string, now = Date.now()): string | null {
  const existing = dbGet(
    "SELECT id FROM novel_outline_lanes WHERE project_id = ? ORDER BY sort LIMIT 1",
    [projectId],
  ) as { id: string } | undefined;
  if (existing) return existing.id;
  const laneId = `ol-l-${randomUUID()}`;
  const inserted = dbRun(
    `INSERT INTO novel_outline_lanes (id, project_id, name, note, sort, created_at, updated_at)
     VALUES (?, ?, ?, '', 0, ?, ?)`,
    [laneId, projectId, DEFAULT_LANE_NAME, now, now],
  );
  return inserted.changes > 0 ? laneId : null;
}

/**
 * 彻底删除一个大纲项目的六表数据（项目行由调用方决定是否一并删）。
 * 软删除的回收站清理与「删作品级联清大纲」共用这一个收口。
 */
export function purgeOutlineProjectData(db: ReturnType<typeof getDb>, projectId: string): void {
  db.prepare("DELETE FROM novel_outline_casts WHERE event_id IN (SELECT id FROM novel_outline_events WHERE project_id = ?)").run(projectId);
  db.prepare("DELETE FROM novel_outline_events WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM novel_outline_lanes WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM novel_outline_entities WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM novel_outline_zones WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM novel_outline_eras WHERE project_id = ?").run(projectId);
}

// ── 注册 ──

/**
 * 出场写入的归属校验：事件 / 目标事件 / 实体必须同属一个项目。
 * casts 表既无 project_id 也无外键，跨项目挂接只能在这里堵（服务端兜底）。
 */
export function castScopeOk(eventId: string, entityId: string, toEventId?: string): boolean {
  const eventOwner = (id: string): { project_id: string } | undefined =>
    dbGet(
      `SELECT e.project_id FROM novel_outline_events e
         JOIN novel_outline_projects p ON p.id = e.project_id
        WHERE e.id = ? AND p.deleted_at IS NULL`,
      [id],
    ) as { project_id: string } | undefined;
  const from = eventOwner(eventId);
  if (!from) return false;
  if (toEventId) {
    const to = eventOwner(toEventId);
    if (!to || to.project_id !== from.project_id) return false;
  }
  return (
    dbGet(
      "SELECT 1 AS hit FROM novel_outline_entities WHERE id = ? AND project_id = ?",
      [entityId, from.project_id],
    ) !== undefined
  );
}

