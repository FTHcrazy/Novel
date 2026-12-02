/**
 * 行囊域 handlers 共享层：novel_pack_* 行类型（snake_case，对应表结构）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { PackItemDto } from "./novel-pack-handlers-dto";

export interface PackCharacterRow {
  id: string;
  work_id: string;
  name: string;
  avatar: string | null;
  is_protagonist: number;
  entity_id: string | null;
  realm_at: string | null;
  note: string;
  sort_order: number;
}

/** 属性数值行（角色级实例）；定义在 `novel_pack_attr_defs`，见 novel-db.ts */
export interface PackAttributeRow {
  id: string;
  character_id: string;
  def_id: string;
  base_value: number;
  updated_at: number;
}

/** 属性定义行（作品级预设，1.39.0 refactor 重构） */
export interface PackAttrDefRow {
  id: string;
  work_id: string;
  key: string | null;
  name: string;
  group_name: string;
  unit: string;
  decimals: number;
  default_value: number;
  sort_order: number;
}

export interface PackSlotRow {
  id: string;
  character_id: string;
  name: string;
  capacity: number;
  accepts: string;
  enabled: number;
  note: string;
  sort_order: number;
}

/**
 * 载体分组行（1.39.0 二期）：物品 / 技能的分类维度 + 能力开关。
 *
 * 能力开关决定条目编辑器渲染统一模板的哪几块：
 * can_equip=1 的组内物品才能显示穿戴块；can_enable=0 的组内条目没有载体开关；
 * prof_scheme_id 绑定该组的熟练度体系（可空 = 该组无熟练度，Phase 3 转正）。
 */
export interface PackGroupRow {
  id: string;
  character_id: string;
  name: string;
  icon: string;
  can_equip: number;
  can_enable: number;
  prof_scheme_id: string | null;
  enabled: number;
  sort_order: number;
}

/**
 * 属性映射（1.35.0）：每 1 点 `source_attr_id` → `target_attr_id` 加算 `rate`。
 *
 * 没有 `enabled` 列：关掉一条映射就是把 `rate` 设成 0（见 novel-db.ts 的注释）。
 */
export interface PackMappingRow {
  id: string;
  character_id: string;
  source_attr_id: string;
  target_attr_id: string;
  rate: number;
  note: string;
  sort_order: number;
  updated_at: number;
}

export interface PackItemRow {
  id: string;
  character_id: string;
  name: string;
  category: string;
  qty: number;
  rarity: string;
  icon: string;
  desc: string;
  tags: string;
  equipped_slot_id: string | null;
  slot_index: number | null;
  /** 归属分组（novel_pack_groups.id）；'' = 未分组 */
  group_id: string;
  /** 体系品阶（1.40.0）：novel_setting_levels.id；'' = 未标注 */
  grade_id: string;
  source_chapter_id: string | null;
  updated_at: number;
}

export interface PackSkillRow {
  id: string;
  character_id: string;
  name: string;
  desc: string;
  enabled: number;
  /** 归属分组（novel_pack_groups.id）；'' = 未分组 */
  group_id: string;
  proficiency_raw: number;
  /** 体系品阶（1.40.0）：novel_setting_levels.id；'' = 未标注 */
  grade_id: string;
  tags: string;
  sort_order: number;
  updated_at: number;
}

/** 物品分类管理（1.40.0）：可改名的分类行 + 可绑定的设定体系 */
export interface PackCategoryRow {
  id: string;
  character_id: string;
  name: string;
  system_id: string;
  sort_order: number;
}

export interface PackModifierRow {
  id: string;
  owner_type: string;
  owner_id: string;
  nature: string;
  name: string;
  target_attr_id: string | null;
  op: string;
  value: number;
  value_unit: string | null;
  scale_by_proficiency: number;
  active: number;
  default_on: number;
  cost: string | null;
  cooldown: number | null;
  duration: string | null;
  rounds_left: number | null;
  target: string | null;
  trigger: string | null;
  condition: string | null;
  note: string;
  disabled: number;
  sort_order: number;
}

export interface PackPresetRow {
  id: string;
  character_id: string;
  name: string;
  payload: string;
  note: string;
  sort_order: number;
  updated_at: number;
}

export interface PackUnitSystemRow {
  id: string;
  character_id: string;
  name: string;
  kind: string;
  levels: string;
  config: string;
  is_default: number;
  sort_order: number;
}

export interface PackLayoutRow {
  character_id: string;
  module_key: string;
  enabled: number;
  sort_order: number;
}

export interface PackRecordRow {
  id: string;
  character_id: string;
  chapter_id: string | null;
  taken_at: number;
  reason: string;
  payload: string;
}

export interface PackDraftRow {
  character_id: string;
  payload: string;
  dirty_count: number;
  updated_at: number;
}

/**
 * 草稿 payload 的形状：与渲染层 `PackDoc` 同构。
 *
 * 索引签名是**刻意的**：新增字段（attributes / skills / …）会原样透传，
 * 快速记账不需要跟着改；但 `items` 必须显式声明，否则「往草稿里塞一件物品」
 * 这一步就失去了类型约束。
 */
export interface PackDraftDoc {
  items?: PackItemDto[];
  [key: string]: unknown;
}

export interface NovelSettingLevelRow2 {
  id: string;
  category_id: string;
  name: string;
  rank: number;
  sub_levels: number;
  power: number | null;
  /** 别名（JSON TEXT）：小层别名 chip 取首个别名（1.39.1） */
  aliases?: string;
  /** 本阶专属小层命名模板（1.37.0）；空串 = 沿用分类的 sub_pattern */
  sub_pattern?: string;
  /** 拆分子层级（1.38.1）：非空 = 本行是某个父阶的派生段 */
  parent_id?: string | null;
  seg_from?: number | null;
  seg_to?: number | null;
}

export interface NovelSettingCategoryRow2 {
  id: string;
  work_id: string;
  name: string;
  /** 分类级小层命名模板（1.36.0 建列时默认 '第{n}层'） */
  sub_pattern?: string;
}

export interface NovelLinkRow2 {
  id: string;
  from_type: string;
  from_id: string;
  to_type: string;
  to_id: string;
  relation: string;
  note: string | null;
}
