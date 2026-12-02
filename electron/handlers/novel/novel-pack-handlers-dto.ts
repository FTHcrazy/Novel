/**
 * 行囊域 handlers 共享层：DTO 线格式类型（camelCase，与渲染层一致）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */



// ── DTO（camelCase，IPC 线格式） ──

export interface PackCharacterDto {
  id: string;
  workId: string;
  name: string;
  /**
   * 展示名 —— **绑定了主角实体时以实体的名字为准**（单一事实源在要素库）。
   *
   * 为什么不让渲染层自己拼：`name` 是播种时写死的 `'主角'`，只有「未绑定」
   * 时才代表什么。绑定后真实名字在 `novel_entities` 里，渲染层没有那条查询，
   * 让它自己拼就得把实体表暴露到窗口侧。
   *
   * 未绑定时 `displayName === name`（即 `'主角'` 或作者在行囊里改的名）。
   */
  displayName: string;
  avatar: string;
  isProtagonist: boolean;
  /** 绑定的 EntityPanel 实体（novel_entities.id）；空串 = 仅行囊内使用 */
  entityId: string;
  /** 未绑定实体时的行囊内境界（JSON 字符串 `{levelId, sub}`） */
  realmAt: string;
  note: string;
  sortOrder: number;
}

/** 主角绑定读数：`entityId` 为空串表示尚未指定主角 */
export interface PackProtagonistDto {
  characterId: string;
  entityId: string;
}

/** 属性数值（角色级实例）。展示字段（name / unit / …）一律从定义读 —— 见 `PackAttrDefDto` */
export interface PackAttributeDto {
  id: string;
  characterId: string;
  /** 指向 `novel_pack_attr_defs.id`；按「一角色一属性至多一行」的约定，id 恒等于 defId */
  defId: string;
  baseValue: number;
  /** 最近一次改动的落点时刻（REQ-028 本章变动角标）；0 = 从无改动记录 */
  updatedAt: number;
}

/** 属性定义（作品级预设）：效果 / 映射 / 其它系统引用这里的 id */
export interface PackAttrDefDto {
  id: string;
  workId: string;
  /** 机器名（可空）：导入导出与跨系统按名解析用 */
  key: string;
  name: string;
  groupName: string;
  unit: string;
  decimals: number;
  /** 新建角色实例时的初始 baseValue */
  defaultValue: number;
  sortOrder: number;
}

/**
 * 属性映射（1.35.0）。
 *
 * `rate` 为 0 视同「这条关着」—— 汇总里不算，也不报警告（用户是主动关的，
 * 不是配错了）。因此没有 `enabled` 字段。
 */
export interface PackMappingDto {
  id: string;
  characterId: string;
  sourceAttrId: string;
  targetAttrId: string;
  /** 每 1 点源属性给目标属性加多少（可小数） */
  rate: number;
  note: string;
  sortOrder: number;
  /** 最近一次改动的落点时刻（REQ-028 本章变动角标）；0 = 从无改动记录 */
  updatedAt: number;
}

export interface PackSlotDto {
  id: string;
  characterId: string;
  name: string;
  capacity: number;
  accepts: string[];
  enabled: boolean;
  note: string;
  sortOrder: number;
}

/** 载体分组（1.39.0 二期）：条目分类维度 + 能力开关；条目行上的 groupId 指向这里的 id */
export interface PackGroupDto {
  id: string;
  characterId: string;
  name: string;
  icon: string;
  /** 组内条目可穿戴（接入 slots；部位 accepts 按组匹配） */
  canEquip: boolean;
  /** 组内条目有载体级启停开关 */
  canEnable: boolean;
  /** 绑定的熟练度体系（novel_pack_unit_systems.id）；'' = 该组无熟练度 */
  profSchemeId: string;
  /** 组停用 = 闸门 0：组内全部条目的效果不计入汇总 */
  enabled: boolean;
  sortOrder: number;
}

export interface PackItemDto {
  id: string;
  characterId: string;
  name: string;
  category: string;
  qty: number;
  rarity: string;
  icon: string;
  desc: string;
  tags: string[];
  equippedSlotId: string;
  slotIndex: number | null;
  /** 归属分组（novel_pack_groups.id）；'' = 未分组 */
  groupId: string;
  /** 体系品阶（1.40.0）：novel_setting_levels.id；'' = 未标注 */
  gradeId: string;
  sourceChapterId: string;
  updatedAt: number;
}

export interface PackSkillDto {
  id: string;
  characterId: string;
  name: string;
  desc: string;
  enabled: boolean;
  /** 归属分组（novel_pack_groups.id）；'' = 未分组 */
  groupId: string;
  proficiencyRaw: number;
  /** 体系品阶（1.40.0）：novel_setting_levels.id；'' = 未标注 */
  gradeId: string;
  tags: string[];
  sortOrder: number;
  /** 最近一次改动的落点时刻（REQ-028 本章变动角标）；0 = 从无改动记录 */
  updatedAt: number;
}

/** 物品分类管理（1.40.0）：物品栏分类行，可绑定小说设定的等级体系 */
export interface PackCategoryDto {
  id: string;
  characterId: string;
  name: string;
  /** 绑定的设定分类（novel_setting_categories.id）；'' = 未绑定 */
  systemId: string;
  sortOrder: number;
}

/** 体系品阶投影（1.40.0）：设定域分类 → 行囊选品阶要的精简视图 */
export interface PackGradeSystemDto {
  id: string;
  name: string;
  /** 只投影根阶（parent_id 为空），按 rank 升序 */
  levels: Array<{ id: string; name: string }>;
}

export type PackNature = "passive" | "sustained" | "cast";
export type PackOp = "add" | "percent" | "mul" | "override";
export type PackOwnerType = "item" | "skill" | "status";

export interface PackModifierDto {
  id: string;
  ownerType: PackOwnerType;
  ownerId: string;
  nature: PackNature;
  name: string;
  /** 空串 = 不指向属性（cast 型） */
  targetAttrId: string;
  op: PackOp;
  value: number;
  valueUnit: string;
  scaleByProficiency: boolean;
  active: boolean;
  defaultOn: boolean;
  cost: string;
  cooldown: number | null;
  duration: string;
  /** 剩余回合数（REQ-025）；null = 不限时 */
  roundsLeft: number | null;
  target: string;
  trigger: string;
  condition: string;
  note: string;
  disabled: boolean;
  sortOrder: number;
}

export interface PackPresetDto {
  id: string;
  characterId: string;
  name: string;
  /** 穿戴映射 JSON `[{itemId, slotId, slotIndex}]`（只搬不解释） */
  payload: string;
  note: string;
  sortOrder: number;
  updatedAt: number;
}

export interface PackUnitSystemDto {
  id: string;
  characterId: string;
  name: string;
  kind: "ladder" | "ratio" | "threshold";
  levels: string;
  config: string;
  isDefault: boolean;
  sortOrder: number;
}

export interface PackLayoutDto {
  characterId: string;
  moduleKey: string;
  enabled: boolean;
  sortOrder: number;
}

/** R25 等级项（含 v1.4 补的 subLevels / power） */
export interface PackLevelRungDto {
  id: string;
  name: string;
  rank: number;
  subLevels: number;
  power: number | null;
  /** 已拆出子层级：父阶是组，小层数由子层级决定（阶设置里不可改） */
  hasChildren: boolean;
  /**
   * 本阶生效的小层命名模板（1.4x）：自己的为空则沿用分类的。
   * `{n}` 模板主进程**不**生成 subLabels（编号不是名字），渲染层据此用
   * 唯一的命名纯函数（number-label）现场渲染「第七层」这类小层名（REQ-051/052）。
   */
  subPattern?: string;
}

export interface PackLevelSystemDto {
  id: string;
  workId: string;
  name: string;
  rungs: PackLevelRungDto[];
}

export interface PackBundleDto {
  character: PackCharacterDto | null;
  /** 属性定义（作品级）：这条 bundle 的「属性模型」 */
  attrDefs: PackAttrDefDto[];
  /** 属性数值（角色级实例，defId 引用 attrDefs） */
  attributes: PackAttributeDto[];
  /** 属性映射（1.35.0） */
  mappings: PackMappingDto[];
  slots: PackSlotDto[];
  /** 载体分组（1.39.0 二期）：条目 groupId 引用这里的 id */
  groups: PackGroupDto[];
  /** 物品分类管理（1.40.0）：item.category 按名字引用这里的行 */
  categories: PackCategoryDto[];
  items: PackItemDto[];
  skills: PackSkillDto[];
  modifiers: PackModifierDto[];
  unitSystems: PackUnitSystemDto[];
  layouts: PackLayoutDto[];
  records: PackRecordDto[];
  draft: PackDraftDto | null;
  /** R25 等级体系（境界模块直接复用，不建副本表 §9.7） */
  levelSystems: PackLevelSystemDto[];
  /** 体系品阶投影（1.40.0）：设定域全部分类的根阶清单，物品 / 技能选品阶用 */
  gradeSystems: PackGradeSystemDto[];
  /** 主角绑定的实体当前的「当前境界」关联行（无则 null） */
  realmLink: PackRealmLinkDto | null;
  /** 换装方案（REQ-032），与其它表一样属于整文档 */
  presets: PackPresetDto[];
  /** 盘点台账区段（1.42.0，spec v1.3）：随整文档装载，旧文档给空台账 */
  quickcard: PackQuickcardDto;
}

/**
 * 盘点台账 DTO（spec：docs/spec/pack-quickcard-spec.md v1.3，FR-07）。
 *
 * 区段整存 JSON（`novel_pack_quickcard.payload`），主进程**只搬不解释**：
 * 余额不变式、流水截断、模板追加等规则全在渲染层 `pack-ledger.ts` 纯函数里，
 * 在 main 里重写一遍就是第二个真相源（与 realmLink 搬数据的先例同一纪律）。
 */
export interface PackQuickcardResourceDto {
  id: string;
  name: string;
  kind: "counter" | "progress";
  count: number;
  cap?: number;
  unit?: string;
  sortOrder: number;
}

export interface PackQuickcardLogDto {
  id: string;
  resourceId: string;
  kind: "init" | "adjust" | "audit" | "void";
  delta: number;
  balance: number;
  chapterId?: string;
  note?: string;
  ts: number;
}

export interface PackQuickcardFieldDto {
  id: string;
  name: string;
  value: string;
  sortOrder: number;
}

export interface PackQuickcardDto {
  resources: PackQuickcardResourceDto[];
  logs: PackQuickcardLogDto[];
  fields: PackQuickcardFieldDto[];
}

export interface PackRecordDto {
  id: string;
  characterId: string;
  chapterId: string;
  takenAt: number;
  reason: string;
  /** 与正式表同构的深拷贝 JSON */
  payload: string;
}

export interface PackDraftDto {
  characterId: string;
  payload: string;
  dirtyCount: number;
  updatedAt: number;
}

export interface PackRealmLinkDto {
  id: string;
  fromType: string;
  fromId: string;
  toType: string;
  toId: string;
  relation: string;
  note: string;
}

/** 保存入参：整文档（草稿同构） */
export interface PackSavePayloadDto {
  character: PackCharacterDto;
  /** 属性定义（作品级）：整文档随草稿走，保存时按 work_id 整体替换 */
  attrDefs: PackAttrDefDto[];
  /** 属性数值（角色级实例） */
  attributes: PackAttributeDto[];
  /** 属性映射（1.35.0）：与属性同属「设定数据」，整文档一起走草稿与盘点 */
  mappings: PackMappingDto[];
  slots: PackSlotDto[];
  /** 载体分组（1.39.0 二期） */
  groups: PackGroupDto[];
  /** 物品分类管理（1.40.0）：与其它表一样属于整文档 */
  categories: PackCategoryDto[];
  items: PackItemDto[];
  skills: PackSkillDto[];
  modifiers: PackModifierDto[];
  unitSystems: PackUnitSystemDto[];
  layouts: PackLayoutDto[];
  presets: PackPresetDto[];
  /**
   * 「当前境界」关联行（随整文档保存一起提交）。
   *
   * ⚠️ 必须与文档写在同一事务里 —— 境界真实值住在跨作品的 `novel_links`，
   * 早期实现是「文档事务提交成功后再单独走 `novel-link-set`」，于是出现半保存态：
   * 文档/物品/属性全部落库了，但此刻写 link 失败 → 渲染层拿到 false 报「保存失败」，
   * 用户以为整单回滚、继续重试或丢弃，实际数据已半提交（右侧栏显示旧境界、
   * 行囊显示新境界，直到下次重载）。
   *
   * `null` = 本次不需要改动关联行（未绑定主角 / 与上次保存态无差异）；
   * 传对象 = 幂等 upsert（同 (from,to_type,relation) 先清后插）。
   */
  realmLink: PackRealmLinkDto | null;
  /** 盘点台账区段（1.42.0）：随整文档同事务整写（区段 JSON 整存） */
  quickcard: PackQuickcardDto;
  /** 盘点记录原因（如「改动前自动存档：手动保存」） */
  reason: string;
  /** 记录归属章节（切换章节 / 退出时说明改动属于哪一章） */
  chapterId: string;
}

/** 盘点记录滚动保留条数（存档滚动保留 20 条，与章节快照口径一致） */
