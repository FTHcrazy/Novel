/**
 * 行囊域 handlers 共享层：行 → DTO 转换与小工具
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { PackCharacterRow, PackAttributeRow, PackAttrDefRow, PackSlotRow, PackGroupRow, PackMappingRow, PackItemRow, PackSkillRow, PackCategoryRow, PackModifierRow, PackPresetRow, PackUnitSystemRow, PackLayoutRow, PackRecordRow, PackDraftRow, PackDraftDoc } from "./novel-pack-handlers-rows";
import type { PackCharacterDto, PackAttributeDto, PackAttrDefDto, PackMappingDto, PackSlotDto, PackGroupDto, PackItemDto, PackSkillDto, PackCategoryDto, PackModifierDto, PackPresetDto, PackUnitSystemDto, PackLayoutDto, PackRecordDto, PackDraftDto, PackQuickcardDto, PackRealmLinkDto, PackNature, PackOp, PackOwnerType } from "./novel-pack-handlers-dto";
import { normalizeRealmRaw } from "./novel-pack-handlers-read";
import { novelGet as dbGet, novelRun as dbRun } from "../../novel/novel-db";

export const RECORD_KEEP = 20;

export function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function parseJsonArray(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((item) => String(item)) : [];
  } catch {
    return [];
  }
}

export function toInt(value: boolean): number {
  return value ? 1 : 0;
}

/**
 * 幂等写入一行 `novel_links`（同一 (from_type, from_id, to_type, relation) 先清后插）。
 *
 * **只搬数据不解释数据**：调用方已把 note 归一化为 `{"sub":N}`。
 * 两个消费方共用本函数，禁各写一份 —— `novel-pack-save`（与文档同事务）与
 * `novel-link-set`（独立通道），实现分叉会让两条路径的幂等语义悄悄不一致。
 *
 * ⚠️ 必须在调用方的事务上下文里跑（`novel-pack-save` 的 `apply` 事务内）：
 * 用全局 `dbRun` 而非 `db.prepare`，才能加入外层事务而不是自开一个。
 */
export function upsertRealmLinkRow(link: PackRealmLinkDto): void {
  dbRun(
    "DELETE FROM novel_links WHERE from_type = ? AND from_id = ? AND to_type = ? AND relation = ?",
    [link.fromType, link.fromId, link.toType, link.relation],
  );
  dbRun(
    "INSERT INTO novel_links (id, from_type, from_id, to_type, to_id, relation, note) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [link.id, link.fromType, link.fromId, link.toType, link.toId, link.relation, link.note ?? null],
  );
}

/**
 * 解析草稿 payload（与 `PackDoc` 同构的 JSON）。
 *
 * 只做「解得出且是对象」这一层校验：草稿是**渲染层自己写进来的中间态**，
 * 字段残缺时不该顺手丢掉整份草稿（里面有作者还没保存的全部改动）——
 * 调用方按需 `Array.isArray` 兜底即可。
 */
export function parseDraftDoc(raw: string): PackDraftDoc | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed as PackDraftDoc;
  } catch {
    return null;
  }
}

// ── 行 → DTO ──

/**
 * 读绑定实体的名字。
 *
 * 绑定的主角是「要素库里的一个实体」，它的名字（如「陆长安」）只存在
 * `novel_entities.name` 里；行囊自己那格 `name` 是播种时的 `'主角'`，
 * 绑定后就不该再用了（否则界面显示「主角」而要素库里是「陆长安」）。
 *
 * 查不到实体（被删了 / entityId 悬空）时返回空串，由调用方回退到行囊内的名字 ——
 * 不抛错：一条悬空绑定不该让整个行囊装载失败。
 */
export function readEntityName(entityId: string): string {
  if (!entityId) return "";
  const row = dbGet("SELECT name FROM novel_entities WHERE id = ?", [entityId]) as
    | { name: string }
    | undefined;
  return row?.name ?? "";
}

export function toCharacterDto(row: PackCharacterRow): PackCharacterDto {
  const entityId = row.entity_id ?? "";
  const entityName = readEntityName(entityId);
  return {
    id: row.id,
    workId: row.work_id,
    name: row.name,
    // 绑定了实体就显示实体名；实体被删 / 名称为空时回退到行囊内的名字
    displayName: entityName || row.name,
    avatar: row.avatar ?? "",
    isProtagonist: row.is_protagonist === 1,
    entityId,
    // 未绑定时的行囊自持境界也换算回父阶口径（旧数据可能记着子层级 id，
    // 阶梯投影后找不到行会静默回落到首阶）
    realmAt: normalizeRealmRaw(row.realm_at ?? ""),
    note: row.note,
    sortOrder: row.sort_order,
  };
}

export function toAttributeDto(row: PackAttributeRow): PackAttributeDto {
  return {
    id: row.id,
    characterId: row.character_id,
    defId: row.def_id,
    baseValue: row.base_value,
    updatedAt: row.updated_at ?? 0,
  };
}

export function toAttrDefDto(row: PackAttrDefRow): PackAttrDefDto {
  return {
    id: row.id,
    workId: row.work_id,
    key: row.key ?? "",
    name: row.name,
    groupName: row.group_name,
    unit: row.unit,
    decimals: row.decimals,
    defaultValue: row.default_value,
    sortOrder: row.sort_order,
  };
}

export function toMappingDto(row: PackMappingRow): PackMappingDto {
  return {
    id: row.id,
    characterId: row.character_id,
    sourceAttrId: row.source_attr_id,
    targetAttrId: row.target_attr_id,
    rate: row.rate ?? 0,
    note: row.note ?? "",
    sortOrder: row.sort_order,
    updatedAt: row.updated_at ?? 0,
  };
}

export function toSlotDto(row: PackSlotRow): PackSlotDto {
  return {
    id: row.id,
    characterId: row.character_id,
    name: row.name,
    capacity: row.capacity,
    accepts: parseJsonArray(row.accepts),
    enabled: row.enabled === 1,
    note: row.note,
    sortOrder: row.sort_order,
  };
}

export function toGroupDto(row: PackGroupRow): PackGroupDto {
  return {
    id: row.id,
    characterId: row.character_id,
    name: row.name,
    icon: row.icon ?? "",
    canEquip: row.can_equip === 1,
    canEnable: row.can_enable === 1,
    profSchemeId: row.prof_scheme_id ?? "",
    enabled: row.enabled === 1,
    sortOrder: row.sort_order,
  };
}

export function toItemDto(row: PackItemRow): PackItemDto {
  return {
    id: row.id,
    characterId: row.character_id,
    name: row.name,
    category: row.category,
    qty: row.qty,
    rarity: row.rarity,
    icon: row.icon,
    desc: row.desc,
    tags: parseJsonArray(row.tags),
    equippedSlotId: row.equipped_slot_id ?? "",
    slotIndex: row.slot_index,
    groupId: row.group_id ?? "",
    gradeId: row.grade_id ?? "",
    sourceChapterId: row.source_chapter_id ?? "",
    updatedAt: row.updated_at,
  };
}

export function toSkillDto(row: PackSkillRow): PackSkillDto {
  return {
    id: row.id,
    characterId: row.character_id,
    name: row.name,
    desc: row.desc,
    enabled: row.enabled === 1,
    groupId: row.group_id ?? "",
    proficiencyRaw: row.proficiency_raw,
    gradeId: row.grade_id ?? "",
    tags: parseJsonArray(row.tags),
    sortOrder: row.sort_order,
    updatedAt: row.updated_at ?? 0,
  };
}

export function toCategoryDto(row: PackCategoryRow): PackCategoryDto {
  return {
    id: row.id,
    characterId: row.character_id,
    name: row.name,
    systemId: row.system_id ?? "",
    sortOrder: row.sort_order,
  };
}

export const NATURES: PackNature[] = ["passive", "sustained", "cast"];
export const OPS: PackOp[] = ["add", "percent", "mul", "override"];
export const OWNER_TYPES: PackOwnerType[] = ["item", "skill", "status"];

export function toModifierDto(row: PackModifierRow): PackModifierDto {
  return {
    id: row.id,
    ownerType: OWNER_TYPES.includes(row.owner_type as PackOwnerType)
      ? (row.owner_type as PackOwnerType)
      : "item",
    ownerId: row.owner_id,
    nature: NATURES.includes(row.nature as PackNature) ? (row.nature as PackNature) : "passive",
    name: row.name,
    targetAttrId: row.target_attr_id ?? "",
    op: OPS.includes(row.op as PackOp) ? (row.op as PackOp) : "add",
    value: row.value,
    valueUnit: row.value_unit ?? "",
    scaleByProficiency: row.scale_by_proficiency === 1,
    active: row.active === 1,
    defaultOn: row.default_on === 1,
    cost: row.cost ?? "",
    cooldown: row.cooldown,
    duration: row.duration ?? "",
    roundsLeft: row.rounds_left ?? null,
    target: row.target ?? "",
    trigger: row.trigger ?? "",
    condition: row.condition ?? "",
    note: row.note,
    disabled: row.disabled === 1,
    sortOrder: row.sort_order,
  };
}

export function toUnitSystemDto(row: PackUnitSystemRow): PackUnitSystemDto {
  return {
    id: row.id,
    characterId: row.character_id,
    name: row.name,
    kind: (["ladder", "ratio", "threshold"] as const).includes(
      row.kind as PackUnitSystemDto["kind"],
    )
      ? (row.kind as PackUnitSystemDto["kind"])
      : "ratio",
    levels: row.levels,
    config: row.config,
    isDefault: row.is_default === 1,
    sortOrder: row.sort_order,
  };
}

export function toLayoutDto(row: PackLayoutRow): PackLayoutDto {
  return {
    characterId: row.character_id,
    moduleKey: row.module_key,
    enabled: row.enabled === 1,
    sortOrder: row.sort_order,
  };
}

export function toRecordDto(row: PackRecordRow): PackRecordDto {
  return {
    id: row.id,
    characterId: row.character_id,
    chapterId: row.chapter_id ?? "",
    takenAt: row.taken_at,
    reason: row.reason,
    payload: row.payload,
  };
}

export function toDraftDto(row: PackDraftRow): PackDraftDto {
  return {
    characterId: row.character_id,
    payload: row.payload,
    dirtyCount: row.dirty_count,
    updatedAt: row.updated_at,
  };
}

// ── 盘点台账（1.42.0，spec v1.3）：JSON 整存，只搬不解释 ──

export const EMPTY_QUICKCARD: PackQuickcardDto = { resources: [], logs: [], fields: [] };

/**
 * 读某角色的台账区段。坏 JSON / 缺区段一律按空台账兜底（spec FR-07 异常 #11）
 * —— 台账是新增区段，任何解析失败都不能让整份 bundle 打不开。
 */
export function readQuickcardDto(characterId: string): PackQuickcardDto {
  const row = dbGet(
    "SELECT payload FROM novel_pack_quickcard WHERE character_id = ?",
    [characterId],
  ) as { payload: string } | undefined;
  if (!row) return EMPTY_QUICKCARD;
  try {
    const parsed = JSON.parse(row.payload) as Partial<PackQuickcardDto> | null;
    if (!parsed || typeof parsed !== "object") return EMPTY_QUICKCARD;
    return {
      resources: Array.isArray(parsed.resources) ? parsed.resources : [],
      logs: Array.isArray(parsed.logs) ? parsed.logs : [],
      fields: Array.isArray(parsed.fields) ? parsed.fields : [],
    };
  } catch {
    return EMPTY_QUICKCARD;
  }
}

export function toPresetDto(row: PackPresetRow): PackPresetDto {
  return {
    id: row.id,
    characterId: row.character_id,
    name: row.name,
    payload: row.payload,
    note: row.note,
    sortOrder: row.sort_order,
    updatedAt: row.updated_at ?? 0,
  };
}

/** 读取某角色当前正式数据（供保存前的回退点快照使用） */
