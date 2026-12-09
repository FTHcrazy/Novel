// Electron API 类型声明

// ── 小说编辑器 DTO（与 electron/handlers/novel/novel-handlers.ts 的 Dto 定义保持一致） ──
// 本文件因 export interface ElectronAPI 已是模块环境：DTO 必须显式 export，
// 渲染进程各页面（NovelPage / BookshelfPage 等）才能 import type 共用同一契约。

/** 已下载正文字体条目（应用级资源，novel-font-list 返回） */
export interface NovelFontEntry {
  family: string
  fileName: string
  size: number
  /** file:// URL，渲染层 @font-face 挂载用 */
  fileUrl: string
}

export interface NovelWorkDTO {
  id: string
  name: string
  createdAt: number
  /** 题材（可选）：空 = 未设置，AI 起名 / 润色按书名 + 要素弱兜底 */
  genre?: string
  /** 封面（可选）：`data:image/jpeg;base64,...`；空 = 用程序化渐变封面 */
  cover?: string
}

export interface NovelVolumeDTO {
  id: string
  workId: string
  name: string
  sort: number
}

export interface NovelChapterDTO {
  id: string
  workId: string
  volumeId: string
  title: string
  content: string
  wordCount: number
  status: "draft" | "done"
  sort: number
  updatedAt: number
  outlineNote?: string
  /** AI 摘要正文（R-AI-09；无则未生成） */
  aiSummary?: string
  /** AI 摘要生成时间戳（无则未生成） */
  aiSummaryAt?: number
  /** AI 摘要来源模型（手工编辑后为空 → 区分来源） */
  aiSummaryModel?: string
  /** AI 摘要来源批次（M6 溯源；手工编辑后为空） */
  aiSummaryBatch?: string
}

export interface NovelSnapshotDTO {
  id: string
  chapterId: string
  deltaWords: number
  /** 'auto' = 保存链路自动留的（环形 20 版）；'manual' = 作者「存为版本」，超 50 版 FIFO 回收 */
  kind: 'auto' | 'manual'
  /** 手动版本的备注（自动快照为空串） */
  label: string
  createdAt: number
}
// 注意：快照列表只回元数据（P2-15 性能修复），正文经 snapshotContent 按需取
// 一条 —— 20~70 条逐条解压 + 全文过 IPC 的旧做法已移除。

/** 全书检索的一条命中（P2-12）：一章一条，已按处数倒序 */
export interface NovelSearchHitDTO {
  chapterId: string
  chapterTitle: string
  /** 该章命中处数（区分大小写，与编辑器内查找口径一致） */
  count: number
  /** 首处命中前后各 24 字的片段（空白已折叠） */
  snippet: string
}

export interface NovelNoteDTO {
  id: string
  workId: string
  content: string
  createdAt: number
  pinned: boolean
  foreshadowId?: string
}

export interface NovelOutlineEntryDTO {
  id: string
  workId: string
  kind: "foreshadow"
  volumeId: string
  chapterId?: string
  title: string
  note: string
  status: "open" | "resolved"
  createdAt: number
}

export interface NovelEntityDTO {
  id: string
  workId: string
  type: NovelEntityTypeDTO
  name: string
  aliases: string[]
  summary: string
  content: string
  fields: Record<string, string>
  sort: number
}

export interface NovelLinkDTO {
  id: string
  fromType: NovelEntityTypeDTO
  fromId: string
  toType: NovelEntityTypeDTO
  toId: string
  relation: string
  note?: string
}

/**
 * 关系图提交（R27 / S3）：一次连线、一次备注修改都走 `novel-graph-commit`
 * 单事务。**不要**复用 `novel-link-add`（无事务、无 rev、无去重）或
 * `novel-link-set`（按四元组先删后插，会误删平行边）。
 */
export interface NovelGraphCommitLink {
  id: string
  fromType: NovelEntityTypeDTO
  fromId: string
  toType: NovelEntityTypeDTO
  toId: string
  relation: string
}

export interface NovelGraphCommitNote {
  id: string
  /** null = 清空备注 */
  note: string | null
  /** 打开边详情时看到的备注；与库里不一致 → 归入 rejected（不覆盖主窗口刚改的值） */
  expectedNote?: string | null
}

export interface NovelGraphCommitRequest {
  workId: string
  /** 客户端装载时的 rev；与库里不一致 → `stale`，整体回滚 */
  expectedRev: number
  /** 序列化后的画布文档（成员 + 坐标 + 视口）。null = 本次不改画布 */
  doc?: string | null
  addLinks?: NovelGraphCommitLink[]
  noteUpdates?: NovelGraphCommitNote[]
}

export type NovelGraphCommitResult =
  | {
      ok: true
      /** 提交后的新 rev（= expectedRev + 1） */
      rev: number
      created: NovelLinkDTO[]
      /** 已存在同一四元组 / 同一 id 已存在（重试幂等）→ 未新增 */
      merged: string[]
      notes: Array<{ id: string; note: string | null }>
      rejected: Array<{ id: string; reason: "missing" | "note-changed"; note?: string | null }>
    }
  | {
      ok: false
      code: "stale" | "invalid-target" | "invalid-link" | "db"
      message?: string
      /** code=invalid-target：不在本书 / 已被删除的端点 id */
      invalid?: string[]
      /** code=stale：库里的当前 rev */
      rev?: number
    }

/**
 * `novel-links-changed` 的载荷（R27：S3 写回 / S4 反向同步共用）。
 *
 * 三个数组都是**增量**：接收方按 id 幂等合并，不重载 bundle。
 * `workId` 可能缺省（`novel_links` 没有 work_id，境界绑定的 from 端点反查不到
 * 本书）——此时接收方按 id 合并即可，id 全局唯一。
 */
export interface NovelLinksDelta {
  workId?: string
  /** 画布文档 rev（只有 `novel-graph-commit` 会带） */
  rev?: number
  created?: NovelLinkDTO[]
  /** 已存在同一四元组 / 同一 id（重试幂等）→ 未新增 */
  merged?: string[]
  notes?: Array<{ id: string; note: string | null }>
  /** 被删掉的行 id（主窗口「解除关联」→ 图窗口那条边消失） */
  removed?: string[]
  /** 关系名被改的行（主窗口当前无改名入口，契约先留好） */
  relations?: Array<{ id: string; relation: string }>
}

/**
 * `novel-entities-changed` 广播载荷（批量建卡 / 要素进回收站 / 从回收站恢复共用）。
 *
 * 与 `NovelLinksDelta` 同一约定：只填增量，接收方按 id 幂等合并，不重载 bundle。
 */
export interface NovelEntitiesDelta {
  workId?: string
  /** 新建的卡（只带 id / 名字 / 类型，接收方用于显示 chip） */
  created?: Array<{ id: string; name: string; type: string }>
  /** 被删掉（进回收站或彻底删除）的要素 id */
  deleted?: string[]
  /**
   * 要素完整本体：从回收站恢复、或大纲把手建角色写进本书（新建与改名）。
   * 接收方按 id upsert（内存里没有则追加，已有则以库为准覆盖）——
   * 新建时内存里没有这张卡，改名时内存里还是旧值，只给 id 都无从修。
   */
  restored?: NovelEntityDTO[]
  /** 随恢复一起回来的关联（两端任一方是恢复的那张卡） */
  links?: NovelLinkDTO[]
}

/**
 * 导出 PNG 的取景矩形（R27 / S5）：`capturePage(rect)` 的单位是 DIP（= CSS px），
 * 不是设备像素 —— 像素尺寸由主进程从 PNG 头回读（= CSS × DPR）。
 */
export interface RelationCaptureRect {
  x: number
  y: number
  width: number
  height: number
}

export type RelationCaptureResult =
  | { ok: true; png: Uint8Array; width: number; height: number }
  | { ok: false; code: "empty" | "invalid" | "unavailable" | "db"; message: string }

/** 设定分类下的一条等级项 */
export interface NovelSettingLevelDTO {
  id: string
  categoryId: string
  name: string
  rank: number
  /** 别名：正文里同一阶的其它叫法，一致性检查靠它归并 */
  aliases: string[]
  note: string
  /** 本阶小层数 */
  subLevels: number
  /** 战力当量（可空） */
  power: number | null
  /** 拆分层级：非空表示派生自 parentId，占据 [segFrom, segTo] 小层段 */
  parentId: string | null
  segFrom: number | null
  segTo: number | null
  /** 本阶专属小层命名模板；空串 = 沿用分类的 subPattern（1.37.0） */
  subPattern: string
}

/** 设定分类：kind='realm' 的那一条即「境界体系」 */
export interface NovelSettingCategoryDTO {
  id: string
  workId: string
  name: string
  color: string
  kind: 'realm' | 'custom'
  sortOrder: number
  note: string
  /** 进位规则 */
  subLevels: number
  /** asc 由低到高；desc 由高到低（承载「九品 → 一品」这类倒序序列） */
  carryDir: 'asc' | 'desc'
  subPattern: string
  levels: NovelSettingLevelDTO[]
  /** 非空 = 引用自全局中心（只读镜像，实时同步；1.4x） */
  sourceGlobalId: string | null
  /** 非空 = 原全局项已删除，已固化为本书副本（徽标文案用；1.4x） */
  detachedFromName: string | null
}

export interface NovelSettingCategoryPatch {
  name?: string
  color?: string
  note?: string
  subLevels?: number
  carryDir?: 'asc' | 'desc'
  subPattern?: string
  /** 切换分类种类。设为 realm 时主进程保证唯一：同作品原境界体系自动降级为 custom */
  kind?: 'realm' | 'custom'
}

export interface NovelSettingLevelPatch {
  name?: string
  aliases?: string[]
  note?: string
  subLevels?: number
  power?: number | null
  /** 本阶专属小层命名模板；空串 = 沿用分类（1.37.0） */
  subPattern?: string
}

/** 导入导出的分类快照（去掉 workId，便于跨作品搬运） */
export interface NovelSettingSnapshot {
  name: string
  color: string
  kind: 'realm' | 'custom'
  sortOrder: number
  note: string
  subLevels: number
  carryDir: 'asc' | 'desc'
  subPattern: string
  levels: Array<{
    name: string
    rank: number
    aliases: string[]
    note: string
    subLevels: number
    power: number | null
    /** 本阶专属小层命名模板；空串 = 沿用分类。旧版快照缺省按空串处理 */
    subPattern: string
  }>
}

export interface NovelSettingExportPayload {
  version: number
  exportedAt: string
  categories: NovelSettingSnapshot[]
}

export interface NovelSettingTemplateDTO {
  id: string
  name: string
  createdAt: number
  categories: NovelSettingSnapshot[]
}

// ── 全局设定中心 DTO（1.4x，与 electron/handlers/novel/novel-global-setting-handlers.ts 一致） ──

/** 全局设定等级项（结构对齐 NovelSettingLevelDTO） */
export interface NovelGlobalSettingLevelDTO {
  id: string
  categoryId: string
  name: string
  rank: number
  aliases: string[]
  note: string
  subLevels: number
  power: number | null
  parentId: string | null
  segFrom: number | null
  segTo: number | null
  subPattern: string
}

/** 全局设定分类：无 workId；带引用计数（列表徽标） */
export interface NovelGlobalSettingCategoryDTO {
  id: string
  name: string
  color: string
  kind: 'realm' | 'custom'
  sortOrder: number
  note: string
  subLevels: number
  carryDir: 'asc' | 'desc'
  subPattern: string
  levels: NovelGlobalSettingLevelDTO[]
  /** 有多少部书正在引用它（0 = 暂无引用） */
  refCount: number
}

export interface NovelGlobalSettingCategoryPatch {
  name?: string
  color?: string
  note?: string
  subLevels?: number
  carryDir?: 'asc' | 'desc'
  subPattern?: string
  /** 切换分类种类：设为 realm 时全局原境界体系自动降级为 custom（全库至多一个） */
  kind?: 'realm' | 'custom'
}

export interface NovelGlobalSettingLevelPatch {
  name?: string
  aliases?: string[]
  note?: string
  subLevels?: number
  power?: number | null
  subPattern?: string
}

/** D4 删除的返回载荷 */
export interface GlobalCategoryDeleteResult {
  ok: boolean
  /** confirm=false 时回传，供渲染层弹二次确认 */
  refCount: number
}

/** R12 引用方名单的一行：哪部书在引用某全局分类 */
export interface GlobalCategoryRef {
  workId: string
  workName: string
}

/** D3 上架的返回载荷 */
export interface PublishToGlobalResult {
  ok: boolean
  globalCategoryId?: string
  /** 命中同名分类：渲染层据此弹「新建副本 / 取消」 */
  conflict?: boolean
}

export interface NovelBundleDTO {
  works: NovelWorkDTO[]
  volumes: NovelVolumeDTO[]
  chapters: NovelChapterDTO[]
  entities: NovelEntityDTO[]
  links: NovelLinkDTO[]
  /** 小说设定：分类 + 其下的等级序列（kind='realm' 即境界体系） */
  settings: NovelSettingCategoryDTO[]
  notes: NovelNoteDTO[]
  outlineEntries: NovelOutlineEntryDTO[]
  recovery: {
    snapshotTime: number
    deltaWords: number
    /** 快照与正文不一致的那一章：横幅「查看快照」据此直达 */
    chapterId: string
    chapterTitle: string
  } | null
}

// ── 行囊 CharacterPack DTO（与 electron/handlers/novel/novel-pack-handlers.ts 保持一致） ──

export type PackNatureDTO = "passive" | "sustained" | "cast"
export type PackOpDTO = "add" | "percent" | "mul" | "override"
export type PackOwnerTypeDTO = "item" | "skill" | "status"

export interface PackCharacterDTO {
  id: string
  workId: string
  name: string
  /**
   * 展示名 —— 绑定了主角实体时以实体的名字为准（单一事实源在要素库）。
   *
   * `name` 是播种时写死的 `'主角'`，只有「未绑定」时才代表什么。绑定后真实
   * 名字在 `novel_entities.name` 里，由主进程解析好下发，窗口侧直接用
   * `displayName` 渲染即可 —— 不必自己查实体表，也不会两边不一致。
   */
  displayName: string
  avatar: string
  isProtagonist: boolean
  /** 绑定的 EntityPanel 实体 id；空串 = 仅行囊内使用（不写 novel_links） */
  entityId: string
  /** 未绑定实体时的行囊内境界 JSON `{levelId, sub}` */
  realmAt: string
  note: string
  sortOrder: number
}

/**
 * 主角绑定读数。
 *
 * 「谁是主角」的唯一事实源就是 `novel_pack_characters.entity_id`：右侧要素栏的
 * 「设为主角」与行囊面板的「绑定实体」是两个入口，写的是同一格。
 */
export interface PackProtagonistDTO {
  characterId: string
  /** 空串表示尚未指定主角 */
  entityId: string
}

/** 属性定义（作品级预设，1.39.0 refactor 重构）：效果 / 映射 / 其它系统引用这里的 id */
export interface PackAttrDefDTO {
  id: string
  workId: string
  /** 机器名（空串 = 未设）：导入导出与跨系统按名解析用 */
  key: string
  name: string
  groupName: string
  unit: string
  decimals: number
  /** 新建角色实例时的初始 baseValue */
  defaultValue: number
  sortOrder: number
}

/** 属性数值（角色级实例）：展示字段一律从 `PackAttrDefDTO` 读 */
export interface PackAttributeDTO {
  id: string
  characterId: string
  /** 指向 `PackAttrDefDTO.id`；按「一角色一属性至多一行」的约定，id 恒等于 defId */
  defId: string
  baseValue: number
  /** 最近一次改动的落点时刻（REQ-028 本章变动角标）；0 = 从无改动记录 */
  updatedAt: number
}

/**
 * 属性映射（1.35.0）：每 1 点源属性 → 目标属性加算 `rate`
 * （「加 1 点力量，血量 +100」这类成长换算）。
 *
 * `rate` 为 0 视同「这条关着」—— 汇总里不算，也不报警告。因此**没有 enabled**：
 * 两种「关」（开关 + 系数 0）会让脏计数与「与本章初对比」都说不清哪个才是作者的意思。
 */
export interface PackMappingDTO {
  id: string
  characterId: string
  sourceAttrId: string
  targetAttrId: string
  /** 每 1 点源属性给目标属性加多少（可小数，如 0.5） */
  rate: number
  note: string
  sortOrder: number
  /** 最近一次改动的落点时刻（REQ-028 本章变动角标）；0 = 从无改动记录 */
  updatedAt: number
}

export interface PackSlotDTO {
  id: string
  characterId: string
  name: string
  capacity: number
  accepts: string[]
  enabled: boolean
  note: string
  sortOrder: number
}

/** 载体分组（1.39.0 二期）：条目分类维度 + 能力开关；条目 groupId 引用这里的 id */
export interface PackGroupDTO {
  id: string
  characterId: string
  name: string
  icon: string
  /** 组内条目可穿戴（接入 slots；部位 accepts 按组匹配） */
  canEquip: boolean
  /** 组内条目有载体级启停开关 */
  canEnable: boolean
  /** 绑定的熟练度体系（novel_pack_unit_systems.id）；'' = 该组无熟练度 */
  profSchemeId: string
  /** 组停用 = 闸门 0：组内全部条目的效果不计入汇总 */
  enabled: boolean
  sortOrder: number
}

export interface PackItemDTO {
  id: string
  characterId: string
  name: string
  category: string
  qty: number
  rarity: string
  icon: string
  desc: string
  tags: string[]
  equippedSlotId: string
  slotIndex: number | null
  /** 归属分组（PackGroupDTO.id）；'' = 未分组 */
  groupId: string
  /** 体系品阶（1.40.0）：novel_setting_levels.id；'' = 未标注 */
  gradeId: string
  sourceChapterId: string
  updatedAt: number
}

export interface PackSkillDTO {
  id: string
  characterId: string
  name: string
  desc: string
  enabled: boolean
  /** 归属分组（PackGroupDTO.id）；'' = 未分组 */
  groupId: string
  proficiencyRaw: number
  /** 体系品阶（1.40.0）：novel_setting_levels.id；'' = 未标注 */
  gradeId: string
  tags: string[]
  sortOrder: number
  /** 最近一次改动的落点时刻（REQ-028 本章变动角标）；0 = 从无改动记录 */
  updatedAt: number
}

/** 物品分类管理（1.40.0）：物品栏分类行，可绑定小说设定的等级体系 */
export interface PackCategoryDTO {
  id: string
  characterId: string
  name: string
  /** 绑定的设定分类（novel_setting_categories.id）；'' = 未绑定 */
  systemId: string
  sortOrder: number
}

/** 体系品阶投影（1.40.0）：设定域分类 → 行囊选品阶要的精简视图 */
export interface PackGradeSystemDTO {
  id: string
  name: string
  /** 只投影根阶（parent_id 为空），按 rank 升序 */
  levels: Array<{ id: string; name: string }>
}

export interface PackModifierDTO {
  id: string
  ownerType: PackOwnerTypeDTO
  ownerId: string
  nature: PackNatureDTO
  name: string
  /** 空串 = 不指向属性（cast 型） */
  targetAttrId: string
  op: PackOpDTO
  value: number
  valueUnit: string
  scaleByProficiency: boolean
  active: boolean
  defaultOn: boolean
  cost: string
  cooldown: number | null
  duration: string
  /** 剩余回合数（REQ-025 状态时效）；null = 不限时。到 0 即不再计入汇总 */
  roundsLeft: number | null
  target: string
  trigger: string
  condition: string
  note: string
  disabled: boolean
  sortOrder: number
}

/**
 * 换装方案（REQ-032）。
 *
 * `payload` 是 JSON 字符串，内容为穿戴映射
 * `[{ itemId, slotId, slotIndex }]` —— **只记「谁穿在哪个部位的哪一格」**，
 * 不挂物品快照：物品被删或改名之后方案仍然可读，套用时跳过错失的那几件并如实报数。
 * 保持字符串（而不是在这一层解析成对象数组）的理由同 `realmLink`：主进程只搬数据、
 * 不解释数据，条目结构将来要长字段时不必回来改两处。
 */
export interface PackPresetDTO {
  id: string
  characterId: string
  name: string
  payload: string
  note: string
  sortOrder: number
  updatedAt: number
}

export interface PackUnitSystemDTO {
  id: string
  characterId: string
  name: string
  kind: "ladder" | "ratio" | "threshold"
  /** JSON 字符串：三种模型各自的 level 列表 */
  levels: string
  config: string
  isDefault: boolean
  sortOrder: number
}

export interface PackLayoutDTO {
  characterId: string
  moduleKey: string
  enabled: boolean
  sortOrder: number
}

export interface PackRecordDTO {
  id: string
  characterId: string
  chapterId: string
  takenAt: number
  reason: string
  payload: string
}

/** 盘点台账资源行（spec：docs/spec/pack-quickcard-spec.md v1.3，FR-07） */
export interface PackQuickcardResourceDTO {
  id: string
  name: string
  /** counter＝余额型（纯数量）；progress＝进度型（当前值 / 可选上限） */
  kind: "counter" | "progress"
  count: number
  /** 仅 progress 型可设；undefined＝无上限（只显示当前值） */
  cap?: number
  unit?: string
  sortOrder: number
}

/** 盘点台账流水：每次增减 / 盘点 / 撤销一条；`balance` 冗余存变动后余额 */
export interface PackQuickcardLogDTO {
  id: string
  resourceId: string
  /** init＝建档；adjust＝手动记账；audit＝盘点修正；void＝撤销作废（不计入余额） */
  kind: "init" | "adjust" | "audit" | "void"
  delta: number
  balance: number
  chapterId?: string
  note?: string
  ts: number
}

/** 备注与规则备忘（FR-05：无预设的自由字段行，承接「系统规则承诺清单」） */
export interface PackQuickcardFieldDTO {
  id: string
  name: string
  value: string
  sortOrder: number
}

/** 盘点台账区段（行囊文档的 quickcard 数据区，随整文档走草稿与保存） */
export interface PackQuickcardDTO {
  resources: PackQuickcardResourceDTO[]
  logs: PackQuickcardLogDTO[]
  fields: PackQuickcardFieldDTO[]
}

export interface PackDraftDTO {
  characterId: string
  payload: string
  dirtyCount: number
  updatedAt: number
}

export interface PackRealmLinkDTO {
  id: string
  fromType: string
  fromId: string
  toType: string
  toId: string
  relation: string
  note: string
}

/** R25 等级项（含 v1.4 补的 subLevels / power，需求稿 §9.7.2） */
export interface PackLevelRungDTO {
  id: string
  name: string
  rank: number
  subLevels: number
  power: number | null
  /** 已拆出子层级：父阶是组，小层数由子层级决定（阶设置里不可改） */
  hasChildren?: boolean
  /**
   * 小层别名表（1.39.1）：下标 = 阶内层号 - 1，取子层级的首个别名（缺省回落段名）。
   * 仅拆出子层级的阶才有；空串表示该层没有可显示的别名。
   */
  subLabels?: string[]
  /**
   * 本阶生效的小层命名模板（1.4x）：自己的为空则沿用分类的。主进程对 `{n}` 模板
   * **不**生成 subLabels（编号不是名字），渲染层据此现场渲染「第七层」这类小层名。
   */
  subPattern?: string
}

export interface PackLevelSystemDTO {
  id: string
  workId: string
  name: string
  rungs: PackLevelRungDTO[]
}

export interface PackBundleDTO {
  character: PackCharacterDTO | null
  /** 属性定义（作品级）：这条 bundle 的「属性模型」 */
  attrDefs: PackAttrDefDTO[]
  /** 属性数值（角色级实例，defId 引用 attrDefs） */
  attributes: PackAttributeDTO[]
  /** 属性映射（1.35.0） */
  mappings: PackMappingDTO[]
  slots: PackSlotDTO[]
  /** 载体分组（1.39.0 二期）：条目 groupId 引用这里的 id */
  groups: PackGroupDTO[]
  /** 物品分类管理（1.40.0）：item.category 按名字引用这里的行 */
  categories: PackCategoryDTO[]
  items: PackItemDTO[]
  skills: PackSkillDTO[]
  modifiers: PackModifierDTO[]
  unitSystems: PackUnitSystemDTO[]
  layouts: PackLayoutDTO[]
  presets: PackPresetDTO[]
  records: PackRecordDTO[]
  draft: PackDraftDTO | null
  levelSystems: PackLevelSystemDTO[]
  /** 体系品阶投影（1.40.0）：设定域全部分类的根阶清单，物品 / 技能选品阶用 */
  gradeSystems: PackGradeSystemDTO[]
  realmLink: PackRealmLinkDTO | null
  /** 盘点台账区段（v1.3）：随整文档装载；旧文档无此区段时为空台账 */
  quickcard: PackQuickcardDTO
}

export interface PackSavePayloadDTO {
  character: PackCharacterDTO
  /** 属性定义（作品级）：整文档随草稿走，保存时按 workId 整体替换 */
  attrDefs: PackAttrDefDTO[]
  /** 属性数值（角色级实例） */
  attributes: PackAttributeDTO[]
  /** 属性映射（1.35.0）：与属性同属「设定数据」，整文档一起走草稿与盘点 */
  mappings: PackMappingDTO[]
  slots: PackSlotDTO[]
  /** 载体分组（1.39.0 二期） */
  groups: PackGroupDTO[]
  /** 物品分类管理（1.40.0）：与其它表一样属于整文档 */
  categories: PackCategoryDTO[]
  items: PackItemDTO[]
  skills: PackSkillDTO[]
  modifiers: PackModifierDTO[]
  unitSystems: PackUnitSystemDTO[]
  layouts: PackLayoutDTO[]
  presets: PackPresetDTO[]
  /**
   * 「当前境界」关联行，随整文档保存同事务写入（避免半保存态）。
   * `null` = 本次不改动关联行（未绑定主角 / 与上次保存态无差异）。
   */
  realmLink: PackRealmLinkDTO | null
  /** 盘点台账区段（v1.3）：随整文档同事务整写 */
  quickcard: PackQuickcardDTO
  reason: string
  chapterId: string
}

// ── 小说数据安全 DTO（P0：一键全量备份 / 恢复 + 回收站，与 electron/novel/novel-safety-utils.ts 一致） ──

/** 备份包规模摘要（导出时统计，恢复前展示） */
export interface NovelBackupCountsDTO {
  works: number
  volumes: number
  chapters: number
  words: number
  entities: number
  settings: number
  packCharacters: number
}

export interface NovelBackupManifestDTO {
  app: "novel"
  kind: "novel-db"
  format: number
  exportedAt: string
  email?: string
  appVersion?: string
  counts: NovelBackupCountsDTO
}

/** 一键备份结果：canceled=true 时 filePath 为 null */
export interface NovelBackupExportResult {
  canceled: boolean
  filePath: string | null
  counts: NovelBackupCountsDTO
  /** 备份包字节数（仅成功时返回，用于提示） */
  bytes?: number
}

/** 选包预览结果：只读清单，不动数据 */
export interface NovelBackupPickResult {
  canceled: boolean
  filePath: string | null
  manifest: NovelBackupManifestDTO | null
  /** 包内 novel.db 的字节数 */
  bytes?: number
}

export interface NovelBackupRestoreResult {
  ok: boolean
  /** 备份包内的规模摘要（恢复后的数据规模） */
  counts: NovelBackupCountsDTO
  exportedAt: string
  /** 覆盖前自动留底的库文件路径（恢复错了可以从这里捞回） */
  safetyCopy: string
}

/** 自动备份文件（启动 / 退出各留一份，滚动保留） */
export interface NovelAutoBackupSummaryDTO {
  fileName: string
  /** 绝对路径：恢复时原样回传给 restoreBackup */
  path: string
  /** 备份时刻（取自文件名，ms；不用 mtime —— 复制 / 同步会改写它） */
  createdAt: number
  bytes: number
}

export interface NovelAutoBackupListResult {
  items: NovelAutoBackupSummaryDTO[]
  /** 保留份数（UI 文案用） */
  keep: number
  /** 备份目录；未登录 / 库未就绪时为空串 */
  dir: string
}

/** 回收站条目类型（2026-11 起含要素：O-13b；大纲草稿：outline-plan-spec v7.1） */
export type NovelTrashKind = "work" | "volume" | "chapter" | "entity" | "outline"

// ── 大纲工作台 DTO（与 electron/handlers/novel/outline-handlers.ts 保持一致） ──

export interface OutlineProjectDTO {
  id: string
  /** 空串 = UI 显示「未命名大纲」 */
  name: string
  /** null = 草稿态（大纲先行）；非空 = 已绑定作品（一作品一份大纲） */
  workId: string | null
  updatedAt: number
  /** 事件数（project-list 附带，书架快捷入口用；其余装载路径为 0） */
  eventCount: number
}

export interface OutlineLaneDTO {
  id: string
  name: string
  note: string
  sort: number
}

export interface OutlineEventDTO {
  id: string
  /** null = 待归类（托盘） */
  laneId: string | null
  /** 时间槽号（≥0）：槽号即时间序，同槽 = 同刻堆叠 */
  slot: number
  /** 同槽内次序；顺序真相 = (slot 升序, sort 升序) */
  sort: number
  breakBefore: boolean
  title: string
  body: string
  whenText: string
  starred: boolean
}

export interface OutlineEntityDTO {
  id: string
  type: "char" | "force" | "item" | "place" | "clue"
  name: string
  /** 逗号分隔别名（搜索用） */
  aliases: string
  body: string
  colorSlot: string
}

export interface OutlineCastDTO {
  eventId: string
  entityId: string
  /** 本场身份（≤20 字） */
  roleLabel: string
  sort: number
  /** null = 收在事件卡内的 chip；有值 = 浮卡画布坐标 */
  cardX: number | null
  cardY: number | null
}

export interface OutlineZoneDTO {
  id: string
  laneId: string
  name: string
  note: string
  colorSlot: string
  shape: "brace" | "box" | "pill"
  solid: boolean
  filled: boolean
  fromSlot: number
  toSlot: number
  /** 显式成员事件 id：非空时按成员收包渲染（同槽堆叠多卡只包选中几张）；
   *  空数组 = 旧数据，退回槽号区间收包 */
  memberIds: string[]
  sort: number
}

export interface OutlineEraDTO {
  id: string
  name: string
  note: string
  colorSlot: string
  fromSlot: number
  toSlot: number
  sort: number
}

/** 工作台整包装载（一次 IPC 拉齐七表 + 已拍章计数） */
export interface OutlineBundleDTO {
  project: OutlineProjectDTO
  lanes: OutlineLaneDTO[]
  events: OutlineEventDTO[]
  entities: OutlineEntityDTO[]
  casts: OutlineCastDTO[]
  zones: OutlineZoneDTO[]
  eras: OutlineEraDTO[]
  /** 已拍章计数：eventId → 引用章数（「已拍 N 章」角标） */
  chapterRefs: Record<string, number>
}

/** 大纲项目列表（草稿按最近编辑倒序；works 渲染层只取前 5 部展示） */
export interface OutlineProjectListResult {
  drafts: OutlineProjectDTO[]
  works: OutlineProjectDTO[]
}

/** 作品角色 ⇄ 大纲实体的同步结果（syncWorkCharacters 返回） */
export interface OutlineCharacterSyncResultDTO {
  /** 本次新建的大纲实体数（作品 → 大纲） */
  inserted: number
  /** 本次覆写的既有实体数（内容无变化的行不产出写入） */
  updated: number
  /** 本次新写进作品的要素数（大纲 → 作品，手建的 ol-n-* 行） */
  pushed: number
  /** 同步后的实体全量：渲染层直接对齐内存，不再 load 一次 */
  entities: OutlineEntityDTO[]
}

/** 回收站条目 */
export interface NovelTrashItemDTO {
  kind: NovelTrashKind
  id: string
  name: string
  /** 移入回收站的时间戳（ms） */
  deletedAt: number
  /** 所属作品名（卷 / 章用；作品本身为空串） */
  workName: string
  /** 所属卷名（仅章用） */
  volumeName: string
  volumes: number
  chapters: number
  words: number
  /** 剩余可恢复天数（0 = 今天内到期） */
  daysLeft: number
  /** 是否已过保留期（渲染层打开面板时自动彻底删除） */
  expired: boolean
}

export interface NovelTrashListResult {
  items: NovelTrashItemDTO[]
  retentionDays: number
}

// ── AI 助手 DTO（与 electron/handlers/ai/ai-handlers.ts 保持一致） ──

/** 模型服务类型：openai = 任意 OpenAI 兼容接口；ollama = 本地 Ollama */
export type AiProvider = 'openai' | 'ollama'

/** 归一化错误码（主进程错误归一后下发，渲染层按 code 走专属交互） */
export type AiErrorCode =
  | 'not_configured'
  | 'missing_key'
  | 'invalid_endpoint'
  | 'auth_invalid'
  | 'quota_exceeded'
  | 'rate_limited'
  | 'model_not_found'
  | 'timeout'
  | 'network'
  | 'ollama_unavailable'
  | 'internal'

/** AI 配置（渲染层可见；不含明文 Key） */
export interface AiConfigDTO {
  enabled: boolean
  provider: AiProvider
  endpoint: string
  model: string
  /** 是否已填 API Key（不返回明文） */
  hasApiKey: boolean
  contextLen: number
  /** L3 总开关（允许 AI 读取整章内容，M5） */
  l3Enabled: boolean
}

/** 保存配置载荷；apiKey 传空串 = 保持已存 Key 不变，传非空 = 覆盖 */
export interface AiConfigSavePayloadDTO {
  enabled?: boolean
  provider?: AiProvider
  endpoint?: string
  model?: string
  apiKey?: string
  contextLen?: number
  /** L3 总开关（M5） */
  l3Enabled?: boolean
}

/** 统一结果：ok=true 带 data；ok=false 带归一化错误 */
export type AiResultDTO<T> =
  | { ok: true; data: T }
  | { ok: false; code: AiErrorCode; message: string }

/** 生成请求（首版非流式） */
export interface AiGenerateRequestDTO {
  system?: string
  prompt: string
  count?: number
  temperature?: number
  /** 功能意图（仅用于调用日志归类，服务层不解释） */
  intent?: string
}

/** 生成结果 */
export interface AiGenerateDataDTO {
  text: string
  items: string[]
  /** 实际使用的模型名（随生成响应回带，供溯源/采纳上报，无需二次取配置） */
  model: string
}

/** 测试连接结果 */
export interface AiTestResultDTO {
  message: string
}

/** 一条 AI 调用日志（与 ai-handlers.ts 的 AiLogRow 保持一致） */
export interface AiLogRowDTO {
  id: number
  intent: string
  provider: string
  model: string
  system_prompt: string | null
  user_prompt: string | null
  raw_output: string | null
  parsed_output: string | null
  error_code: string | null
  error_message: string | null
  duration_ms: number
  prompt_version: string | null
  created_at: string
}

/** AI 产品事件上报载荷（M1a） */
export interface AiEventLogDTO {
  intent?: string
  step?: string
  provider?: string
  model?: string
  promptVer?: string
  durationMs?: number
  errorCode?: string
  itemCount?: number
  charCount?: number
  scope?: string
}

/** 看板聚合结果（M1b） */
export interface AiEventStatsDTO {
  totalCalls: number
  adoptCount: number
  adoptRate: number
  avgDurationMs: number
  byIntent: Array<{ intent: string; calls: number; adopts: number }>
}

export interface ElectronAPI {
  /** 网络会话配置（一次性）：写入认证 Cookie 到 session jar */
  httpSession: {
    setCookie: (url: string, cookie: string) => Promise<boolean>
  }

  /**
   * 外部链接。
   *
   * 渲染层不自己做导航（会把当前窗口带走），统一交给主进程：
   * 主进程只放行 http/https，其余协议返回 false。
   */
  shell: {
    openExternal: (url: string) => Promise<boolean>
  }

  // ── AI 助手（数据存独立 ai.db，仅 full/novel 版注册） ──
  ai: {
    /** 读当前 AI 配置（不含明文 Key） */
    getConfig: () => Promise<AiConfigDTO>
    /**
     * 领取一张 AI 流式端点的一次性令牌（需求稿红线 C）。
     *
     * 每次发起流式请求前调用一次；主进程端点核销即失效（重放无效）。
     * 缺失令牌的请求一律 403，因此**不要**缓存复用同一个令牌。
     */
    streamToken: () => Promise<string>
    /** 保存配置；apiKey 传空串 = 保持已存 Key 不变 */
    saveConfig: (payload: AiConfigSavePayloadDTO) => Promise<{ ok: boolean; error?: string }>
    /** 测试连接 */
    test: () => Promise<AiResultDTO<AiTestResultDTO>>
    /** 非流式生成（起名增强） */
    generate: (payload: AiGenerateRequestDTO) => Promise<AiResultDTO<AiGenerateDataDTO>>
    /** 分页查询调用日志（倒序） */
    listLogs: (payload?: {
      limit?: number
      offset?: number
      /** 按意图过滤（naming / polish / test …）；为空表示全部 */
      intent?: string
    }) => Promise<{ items: AiLogRowDTO[]; total: number }>
    /** 清空调用日志 */
    clearLogs: () => Promise<{ ok: boolean }>
    /** 写一条 AI 产品事件（M1a：采纳/编辑/放弃等事后动作） */
    logEvent: (payload: AiEventLogDTO) => Promise<{ ok: boolean; error?: string }>
    /** 看板聚合查询（M1b） */
    stats: (payload?: { since?: string }) => Promise<AiEventStatsDTO>
    /** 导出 AI 诊断包（M1b：只出脱敏元数据，不含正文/作品名/Key） */
    exportDiagnostics: () => Promise<{ path: string } | null>
    /** 列出本地 Ollama 已下载的模型（FR-06） */
    listOllamaModels: (payload?: { endpoint?: string }) => Promise<
      { ok: true; models: string[] } | { ok: false; error: string }
    >
    /** 打开服务商 Key 申请页（FR-05）；未收录的服务商返回 ok:false，界面据此不显示入口 */
    openKeyPage: (payload?: { endpoint?: string }) => Promise<{ ok: boolean }>
  }

  user: {
    get: () => Promise<{ id: number; email: string } | null>
    login: (email: string) => Promise<boolean>
    update: (email: string) => Promise<boolean>
  }

  // ── 小说编辑器（数据存 userDb 的 novel_* 表） ──
  novel: {
    /** includeContent=false 时不返回章节正文（书架只要元数据，避免拉全书正文过 IPC） */
    editorLoad: (includeContent?: boolean) => Promise<NovelBundleDTO>
    /** 开启编辑器会话：崩溃恢复标记的唯一写入口（只有真正进入编辑器才调） */
    sessionOpen: () => Promise<boolean>
    /** 读取 userDb config（R5 设置持久化 / R6 位置记忆共用；键不存在返回 null） */
    configGet: (key: string) => Promise<string | null>
    /** 批量读取 config（挂载期多个键合并为一次 IPC；缺键 = 未写过） */
    configGetMany: (keys: string[]) => Promise<Record<string, string>>
    configSet: (key: string, value: string) => Promise<boolean>
    addWork: (work: NovelWorkDTO) => Promise<boolean>
    renameWork: (id: string, name: string) => Promise<boolean>
    /** 设置作品题材（传 null / 空串即清空）；建书时可跳过，之后随时可补 */
    setWorkGenre: (id: string, genre: string | null) => Promise<boolean>
    /**
     * 导入作品封面：弹选图框 → 主进程压到 320px 宽 JPEG → 落库。
     * 返回新封面的 data URL；用户取消选图返回 null（不是失败）。
     */
    pickWorkCover: (id: string) => Promise<string | null>
    /** 单部作品的卷章正文（书架「导出当前作品」用，不拉与其无关的表） */
    workContent: (workId: string) => Promise<{
      volumes: NovelVolumeDTO[]
      chapters: NovelChapterDTO[]
    }>
    /** 单章正文（正文懒加载：当前章 / 相邻章预取；章节不存在或已删除返回 null） */
    chapterContent: (chapterId: string) => Promise<string | null>
    /** 批量章节正文（正文懒加载：搜索 / 导出 / 全书扫描等触发时回填，缺键 = 章节已删除） */
    chaptersContent: (chapterIds: string[]) => Promise<Record<string, string>>
    /** 批量章节元数据（行囊流水章节列）：id → 标题 + 全书序号；缺键 = 章节已删除 */
    chaptersMeta: (chapterIds: string[]) => Promise<Record<string, { title: string; number: number }>>
    deleteWork: (id: string) => Promise<boolean>
    /** 删除兜底：作品移入回收站（软删除，子数据保留，可恢复） */
    trashWork: (id: string) => Promise<boolean>
    /** 回收站列表（作品 / 卷 / 章三类，含规模与剩余可恢复天数） */
    listTrash: () => Promise<NovelTrashListResult>
    /** 从回收站恢复（清掉删除标记；卷 / 章会处理原位置被占的情况） */
    restoreTrash: (kind: NovelTrashKind, id: string) => Promise<boolean>
    /** 一键全量备份：打包 novel.db + manifest，弹保存框 */
    exportBackup: () => Promise<NovelBackupExportResult>
    /** 选备份包并校验清单，返回规模摘要（不落盘） */
    pickBackup: () => Promise<NovelBackupPickResult>
    /** 用备份包覆盖整库（先自动留底，失败回滚） */
    restoreBackup: (filePath: string) => Promise<NovelBackupRestoreResult>
    /** 已落盘的自动备份（启动 / 退出各留一份，滚动保留；新的在前） */
    listAutoBackups: () => Promise<NovelAutoBackupListResult>
    /** 立刻补一份自动备份（数据安全面板的「现在存一份」） */
    createAutoBackup: () => Promise<NovelAutoBackupSummaryDTO>
    /** 一键重置为模板书籍（调试）：清空全部 novel_* 表并重新播种，返回摘要 */
    resetTemplate: () => Promise<{ volumes: number; chapters: number; words: number; entities: number }>
    saveChapter: (id: string, content: string, wordCount: number) => Promise<boolean>
    /**
     * 全书正文检索（P2-12）：主进程按 SQL 定位命中的章，处数与片段在这里算，
     * 渲染层不再为了搜索把整本正文拉进内存。结果按处数倒序。
     */
    searchBook: (workId: string, keyword: string) => Promise<NovelSearchHitDTO[]>
    listSnapshots: (chapterId: string) => Promise<NovelSnapshotDTO[]>
    /** 按需取单条快照正文（对比 / 回滚用；列表只回元数据） */
    snapshotContent: (chapterId: string, snapshotId: string) => Promise<string | null>
    /** 手动「存为版本」：正文由渲染层传入（库里的可能落后于 800ms 防抖） */
    createSnapshot: (
      chapterId: string,
      content: string,
      wordCount: number,
      label: string,
    ) => Promise<NovelSnapshotDTO | null>
    addChapter: (chapter: NovelChapterDTO) => Promise<boolean>
    renameChapter: (id: string, title: string) => Promise<boolean>
    /** 删除章节 = 移入回收站（软删除，正文与快照都保留，可恢复） */
    deleteChapter: (id: string) => Promise<boolean>
    /** 彻底删除章节（级联清理历史快照，不可恢复） */
    purgeChapter: (id: string) => Promise<boolean>
    setChapterStatus: (id: string, status: "draft" | "done") => Promise<boolean>
    saveChapterOutline: (id: string, note: string) => Promise<boolean>
    saveChapterSummary: (id: string, payload: { summary: string; model?: string; batch?: string }) => Promise<boolean>
    saveChapterOrder: (updates: Array<{ id: string; sort: number; volumeId: string }>) => Promise<boolean>
    /**
     * 拆章（单事务）：光标前的正文留在原章，光标后的另起一章插到它后面。
     *
     * 前段 / 后段由渲染层切好传入（编辑器里的草稿才是最新正文，库里可能还差
     * 最后几个字）；主进程只保证两段同时落库、新章插在原章之后。
     */
    splitChapter: (payload: {
      chapterId: string
      head: { content: string; wordCount: number }
      tail: { id: string; title: string; content: string; wordCount: number }
    }) => Promise<boolean>
    /** 复制章节（单事务）：每份副本紧跟自己的原章之后 */
    duplicateChapters: (
      items: Array<{
        afterId: string
        id: string
        title: string
        content: string
        wordCount: number
      }>,
    ) => Promise<boolean>
    /**
     * 合并章节（单事务）：保留第一章并写入拼好的正文，其余章移入回收站。
     *
     * 走软删除：合错了还能在回收站里把被并掉的章捞回来。
     */
    mergeChapters: (payload: {
      keptId: string
      content: string
      wordCount: number
      removedIds: string[]
    }) => Promise<boolean>
    addVolume: (volume: NovelVolumeDTO) => Promise<boolean>
    renameVolume: (id: string, name: string) => Promise<boolean>
    saveVolumeOrder: (updates: Array<{ id: string; sort: number }>) => Promise<boolean>
    /** 删除卷 = 移入回收站（卷与卷内章节同批打标，可恢复） */
    deleteVolume: (id: string) => Promise<boolean>
    /** 彻底删除卷（级联清理章节 / 快照 / 大纲条目，不可恢复） */
    purgeVolume: (id: string) => Promise<boolean>
    saveEntity: (entity: NovelEntityDTO) => Promise<boolean>
    /** 删除要素 = 移入回收站（软删除，别名 / 关联 / 境界绑定都保留，可恢复） */
    deleteEntity: (id: string) => Promise<boolean>
    /** 彻底删除要素（连带两端关联，不可恢复） */
    purgeEntity: (id: string) => Promise<boolean>
    /**
     * 从回收站恢复要素（O-13b）：清标记后主进程广播 `novel-entities-changed`，
     * 载荷带完整要素本体与它的关联，渲染层按 id 幂等合并。
     */
    restoreEntity: (id: string) => Promise<boolean>
    /**
     * AI 摘要按批次撤销（M6）：把该批次写入的 `ai_summary*` 四列一并清空。
     * 返回受影响章数；batch 为空串直接返回 0（不做「清空全部摘要」这种通用 undo）。
     */
    undoSummaryBatch: (batch: string) => Promise<number>
    /**
     * 批量建卡（R-AI-08）：整批**单事务**写入，写完广播 `novel-entities-changed`。
     * 返回 false = 事务失败，此时一张都没写入（不存在「建了一半」）。
     */
    saveEntitiesBatch: (entities: NovelEntityDTO[]) => Promise<boolean>
    addLink: (link: NovelLinkDTO) => Promise<boolean>
    removeLink: (id: string) => Promise<boolean>
    /**
     * 关系图提交（R27 / S3）：新建关系 + 改备注 + 画布文档，**单事务**。
     * 任一步失败整体回滚，返回 `ok:false` 与失败码（stale / invalid-target / db）。
     */
    graphCommit: (request: NovelGraphCommitRequest) => Promise<NovelGraphCommitResult>
    /**
     * 取景：把当前窗口的某一块截成 PNG（R27 / S5）。
     * rect 单位是 DIP（= CSS px），像素尺寸由主进程从 PNG 头回读（= CSS × DPR）。
     */
    captureWindow: (rect: RelationCaptureRect) => Promise<RelationCaptureResult>
    /**
     * 二进制落盘：只收字节（PNG 等），取消返回 null。
     * ⚠️ 不要换成 `exportFile` —— 那条按 utf8 写，写 PNG 会损坏且不报错。
     */
    exportBinary: (
      defaultName: string,
      data: Uint8Array,
      ext?: string,
      filterName?: string,
    ) => Promise<{ path: string } | null>
    saveNote: (note: NovelNoteDTO) => Promise<boolean>
    removeNote: (id: string) => Promise<boolean>
    /** 灵感归属迁移（书架全局灵感库）：归档到作品；workId 传 '' 退回未归属池 */
    moveNote: (id: string, workId: string) => Promise<boolean>
    saveOutlineEntry: (entry: NovelOutlineEntryDTO) => Promise<boolean>
    removeOutlineEntry: (id: string) => Promise<boolean>
    // ── 小说设定（1.36.0：统一取代原等级体系管理） ──
    /** 新建分类。作品已有境界体系时 kind='realm' 会被降级为 'custom'（每书至多一个） */
    settingCategoryAdd: (workId: string, id: string, name: string, kind: 'realm' | 'custom', color?: string) =>
      Promise<{ id: string; kind: 'realm' | 'custom' } | null>
    settingCategoryUpdate: (id: string, patch: NovelSettingCategoryPatch) => Promise<boolean>
    settingCategoryDelete: (id: string) => Promise<boolean>
    settingCategoryOrder: (updates: Array<{ id: string; sortOrder: number }>) => Promise<boolean>
    /** index 为插入位置（0-based）；-1 追加到末尾。原位置及之后的 rank 自动 +1 */
    settingLevelAdd: (categoryId: string, id: string, name: string, index: number) =>
      Promise<{ id: string; rank: number } | null>
    /** 批量新增等级项：全部追加到末尾，返回实际插入条数（1.37.0） */
    settingLevelBatchAdd: (categoryId: string, items: Array<{ id: string; name: string; note?: string; subLevels?: number; subPattern?: string }>) =>
      Promise<number>
    settingLevelUpdate: (id: string, patch: NovelSettingLevelPatch) => Promise<boolean>
    settingLevelDelete: (id: string) => Promise<boolean>
    settingLevelOrder: (updates: Array<{ id: string; rank: number }>) => Promise<boolean>
    /** 拆分层级：第一段复用原 id（绑定不失效），其余新建并挂 parent_id */
    settingLevelSplit: (levelId: string, segments: Array<{ name: string; from: number; to: number }>) => Promise<boolean>
    /** 合并：拆分的逆操作，删掉全部派生段、层段还给本体 */
    settingLevelMerge: (levelId: string) => Promise<boolean>
    settingExport: (workId: string) => Promise<NovelSettingExportPayload>
    settingImport: (workId: string, payload: unknown, mode: 'merge' | 'replace') =>
      Promise<{ imported: number; skipped: number }>
    settingTemplateList: () => Promise<NovelSettingTemplateDTO[]>
    settingTemplateSave: (id: string, name: string, workId: string, categoryIds: string[]) => Promise<boolean>
    settingTemplateApply: (templateId: string, workId: string) => Promise<number>
    settingTemplateDelete: (id: string) => Promise<boolean>
    // ── 全局设定中心（1.4x）：全局库 CRUD + 导出 ──
    globalSettingLoad: () => Promise<{ categories: NovelGlobalSettingCategoryDTO[] }>
    globalCategoryAdd: (id: string, name: string, kind: 'realm' | 'custom', color?: string) =>
      Promise<{ id: string; kind: 'realm' | 'custom' } | null>
    globalCategoryUpdate: (id: string, patch: NovelGlobalSettingCategoryPatch) => Promise<boolean>
    /** confirm 缺省 / 非 true 时只回传 refCount 供二次确认，不删除（D4） */
    globalCategoryDelete: (id: string, confirm?: boolean) => Promise<GlobalCategoryDeleteResult>
    globalCategoryOrder: (updates: Array<{ id: string; sortOrder: number }>) => Promise<boolean>
    globalLevelAdd: (categoryId: string, id: string, name: string, index: number) =>
      Promise<{ id: string; rank: number } | null>
    globalLevelBatchAdd: (categoryId: string, items: Array<{ id: string; name: string; note?: string; subLevels?: number; subPattern?: string }>) =>
      Promise<number>
    globalLevelUpdate: (id: string, patch: NovelGlobalSettingLevelPatch) => Promise<boolean>
    globalLevelDelete: (id: string) => Promise<boolean>
    globalLevelOrder: (updates: Array<{ id: string; rank: number }>) => Promise<boolean>
    globalLevelSplit: (levelId: string, segments: Array<{ name: string; from: number; to: number }>) => Promise<boolean>
    globalLevelMerge: (levelId: string) => Promise<boolean>
    globalSettingExport: () => Promise<NovelSettingExportPayload>
    /** 某全局分类被哪几部书引用（只读；preload 缺通道时渲染层要按空名单兜底） */
    globalCategoryRefs: (categoryId: string) => Promise<GlobalCategoryRef[]>
    // ── 全局设定中心：本书「引用 / 上架」 ──
    /** 本书引用一个全局分类（建立镜像，实时同步）；已引用幂等返回 true */
    referenceGlobal: (workId: string, globalCategoryId: string) => Promise<boolean>
    /** 本书分类上架到全局（复制快照）；同名冲突由 conflict 决定 */
    publishGlobal: (workId: string, categoryId: string, conflict: 'duplicate' | 'cancel') =>
      Promise<PublishToGlobalResult>
    // ── 书籍导入（TXT）：主进程只负责选文件 + 读字节 / 批量落库 ──
    /** 弹文件选择框并读回字节；用户取消返回 null */
    importPickFile: () => Promise<{ fileName: string; bytes: ArrayBuffer; size: number } | null>
    /** 解析结果单事务落库（作品 + 卷 + 章）；失败返回 { ok: false, error } */
    importBook: (payload: {
      work: NovelWorkDTO
      volumes: Array<{ id: string; name: string; sort: number }>
      chapters: Array<{
        id: string
        volumeId: string
        title: string
        content: string
        wordCount: number
        sort: number
      }>
    }) => Promise<{ ok: boolean; chapterCount: number; wordCount: number } | { ok: false; error: string }>
    // ── 导出（R13 / 行囊 REQ-030）：主进程弹保存框 + 写盘；用户取消返回 null ──
    /** ext 缺省为 txt；传 "md" + 「Markdown」即导出 .md（同一通道，不再另开一条） */
    exportFile: (
      defaultName: string,
      content: string,
      ext?: string,
      filterName?: string,
    ) => Promise<{ path: string } | null>
    // ── 使用埋点（R14） ──
    /** 今日新增字数（chapter_save 事件 delta 净增）、保存次数与连续码字天数，0 点按主进程本地时间 */
    usageToday: () => Promise<{ todayWords: number; saveCount: number; streakDays: number }>
    usageLog: (event: string, payload: Record<string, unknown>) => Promise<boolean>
    // ── 行囊 CharacterPack（需求稿 v1.5，文档已归档） ──
    pack: {
      load: (workId: string) => Promise<PackBundleDTO>
      /** 整文档事务保存：写前先落回退点、成功后清空草稿；false 表示已整体回滚 */
      save: (payload: PackSavePayloadDTO) => Promise<boolean>
      draftSet: (characterId: string, payload: string, dirtyCount: number) => Promise<boolean>
      draftClear: (characterId: string) => Promise<boolean>
      recordList: (characterId: string, limit?: number) => Promise<PackRecordDTO[]>
      /** 境界幂等写入（同一来源+关系只保留一行） */
      linkSet: (link: {
        id: string
        fromType: string
        fromId: string
        toType: string
        toId: string
        relation: string
        note?: string
      }) => Promise<boolean>
      /** 主角绑定读数：null 表示该作品还没建过行囊角色 */
      protagonistGet: (workId: string) => Promise<PackProtagonistDTO | null>
      /** 设为主角 / 解除主角：entityId 传空串即解绑 */
      protagonistSet: (workId: string, entityId: string) => Promise<boolean>
      /**
       * 改主角名 —— 绑定了实体就改实体名，未绑定才改行囊内那格。
       * 返回真实落点，调用方据此渲染（不靠本地猜测）。
       */
      rename: (
        workId: string,
        name: string,
      ) => Promise<{ ok: boolean; displayName: string; target: "entity" | "character" }>
      /**
       * 快速记账（REQ-027）：正文选区 → 记入背包，供**面板未挂载**时使用。
       * 主进程按「有草稿并入草稿、没有才直插正式表」落库（草稿优先于正式行）。
       */
      quickAdd: (
        workId: string,
        name: string,
        chapterId: string,
        category: string,
      ) => Promise<{ id: string; characterId: string } | null>
    }
    /** 正文字体（应用级资源；下载 → @font-face 挂载，不装系统字体） */
    font: {
      download: (
        url: string,
        family: string,
      ) => Promise<
        | { ok: true; entry: NovelFontEntry }
        | { ok: false; error: string }
      >
      list: () => Promise<NovelFontEntry[]>
      delete: (fileName: string) => Promise<boolean>
    }
  }

  // ── 大纲工作台（outline-plan-spec v7.1，数据存 novel.db 的七张 outline 表）──
  outline: {
    projectList: () => Promise<OutlineProjectListResult>
    projectCreate: (id: string, name: string) => Promise<OutlineProjectDTO | null>
    projectRename: (id: string, name: string) => Promise<boolean>
    /** 草稿软删除（进回收站，30 天可恢复；恢复走 restoreTrash('outline', id)） */
    projectTrash: (id: string) => Promise<boolean>
    /** 彻底删除（六表 + 项目行单事务物理清空，不可恢复） */
    projectPurge: (id: string) => Promise<boolean>
    /** 主进程返回纯 JSON 字符串（跨 IPC 三道克隆的公共子集），渲染层负责 parse */
    load: (projectId: string) => Promise<string | null>
    laneSave: (lane: { id: string; projectId?: string; name?: string; note?: string; sort?: number }) => Promise<boolean>
    laneDelete: (laneId: string) => Promise<boolean>
    eventSave: (event: { id: string; projectId?: string; laneId?: string | null; slot?: number; sort?: number; breakBefore?: boolean; title?: string; body?: string; whenText?: string; starred?: boolean }) => Promise<boolean>
    eventDelete: (eventId: string) => Promise<boolean>
    entitySave: (entity: { id: string; projectId?: string; type?: string; name?: string; aliases?: string; body?: string; colorSlot?: string }) => Promise<boolean>
    entityDelete: (entityId: string) => Promise<boolean>
    castSet: (patch: { eventId: string; entityId: string; roleLabel?: string; sort?: number; cardX?: number | null; cardY?: number | null }) => Promise<boolean>
    castRemove: (eventId: string, entityId: string) => Promise<boolean>
    /** 改挂：目标事件已有同实体 chip 时返回 false */
    castMove: (eventId: string, entityId: string, toEventId: string) => Promise<boolean>
    zoneSave: (zone: { id: string; projectId?: string; laneId: string; name?: string; note?: string; colorSlot?: string; shape?: string; solid?: boolean; filled?: boolean; fromSlot: number; toSlot: number; sort?: number }) => Promise<boolean>
    zoneDelete: (zoneId: string) => Promise<boolean>
    eraSave: (era: { id: string; projectId?: string; name?: string; note?: string; colorSlot?: string; fromSlot: number; toSlot: number; sort?: number }) => Promise<boolean>
    eraDelete: (eraId: string) => Promise<boolean>
    /** 批量写时间段（删泳道后收缩区间）：单事务，一次往返 */
    erasSave: (eras: Array<{ id: string; projectId?: string; name?: string; note?: string; colorSlot?: string; fromSlot: number; toSlot: number; sort?: number }>) => Promise<boolean>
    /** 「由此大纲创建作品」：单事务建书 + 绑定；失败（UNIQUE 冲突）返回 null */
    bindWork: (projectId: string, name: string, genre: string | null) => Promise<string | null>
    /** 作品先行：还没绑定任何大纲的作品（绑定已有作品的候选列表） */
    unboundWorks: () => Promise<Array<{ id: string; name: string }>>
    /** 草稿大纲绑定已有作品；失败（该书已被另一份大纲绑定）返回 false */
    bindExistingWork: (projectId: string, workId: string) => Promise<boolean>
    /**
     * 作品角色要素镜像进大纲实体表（幂等 upsert；大纲实体 id = 作品要素 id）。
     * 绑定已有作品成功后与每次装载已绑定大纲时调用。
     */
    syncWorkCharacters: (projectId: string) => Promise<OutlineCharacterSyncResultDTO | null>
    /** 要素 id 在大纲里的引用反查（作品右栏删除确认前的提示数据） */
    entityCastRefs: (entityId: string) => Promise<{ events: number; casts: number; linked: boolean }>
    /** 章节拍入 / 取消拍入（eventId null = 取消） */
    chapterLink: (chapterId: string, eventId: string | null) => Promise<boolean>
    /** 批量整存（撤销栈回放 / 数据迁移专用）：单事务整体替换六表内容 */
    bulkSave: (projectId: string, payload: unknown) => Promise<boolean>
  }

  send: (channel: string, data: unknown) => void
  /** 返回取消订阅函数，用于组件卸载时移除监听 */
  receive: (channel: string, func: (...args: unknown[]) => void) => () => void

  // ── 跨窗口通信 ──
  windowAPI: {
    broadcast: (event: string, data?: unknown) => Promise<void>
    /**
     * 向指定窗口投递消息。目标窗口不存在时可 `create`（先拉起）或 `queue`
     * （入队，窗口起来后由 preload 补投）。`delivered=false` = 既送不到也拉不起来。
     */
    sendTo: (
      target: string,
      event: string,
      data?: unknown,
      raise?: boolean,
      options?: { create?: boolean; queue?: boolean },
    ) => Promise<{ delivered: boolean; queued: boolean }>
    on: (event: string, handler: (...args: unknown[]) => void) => void
    off: (event: string, handler: (...args: unknown[]) => void) => void
    /**
     * 再向主进程要一次本窗口的待投递消息（自愈入口）。
     *
     * 装载早期那次拉取可能白跑（回包随一次性文档销毁丢失）：等不到消息的一方
     * 挂载后主动要一次即可补上，不必让用户「再点一次入口」。
     */
    requestPending: () => void
    /** 关闭守卫：有未保存改动时武装本窗口（`electron/core/window/close-guard.ts`） */
    setCloseGuard: (enabled: boolean) => void
    /** 答复主进程的关闭询问（true = 放行，可以关闭 / 退出） */
    respondClose: (allow: boolean) => void
  }

  /** 行囊条幅窗（spec v1.3 FR-11）：禁最大化，两档宽度联动 */
  packWindow: {
    /**
     * 请求把行囊窗口调到指定宽度（高度保持）。主进程 clamp：
     * 宽度上限 = min(880, 工作区宽 × 0.5)、下限 380；越界静默收敛。
     */
    setBand: (payload: { width: number }) => Promise<boolean>
  }
  findInPage: (value?: string) => Promise<boolean>

  // ── 本地日志（渲染层上报 → 主进程按「用户 × 窗口」落盘） ──
  log: {
    /** 写一条日志；窗口名由主进程从 webContents 反查，渲染层不传 */
    write: (entry: {
      level: "debug" | "info" | "warn" | "error"
      module: string
      message: string
      meta?: unknown
    }) => Promise<boolean>
    getConfig: () => Promise<LogSettingsDTO>
    setConfig: (patch: Partial<LogSettingsDTO>) => Promise<LogSettingsDTO>
    /** 用系统文件管理器打开日志目录（传窗口名则打开该窗口的子目录） */
    openDir: (windowName?: string) => Promise<boolean>
    /** 身份变化后重算目录（登录 / 改邮箱 / 登出），返回新的根目录 */
    switchUser: (reason: string) => Promise<string>
  }

  // ── 快捷键（配置存 userDb config 表；应用级键由主进程 globalShortcut 注册） ──
  shortcut: {
    get: () => Promise<ShortcutConfigDTO>
    set: (config: ShortcutConfigDTO) => Promise<{
      config: ShortcutConfigDTO
      /** 注册失败（被系统或其他应用占用）的应用级快捷键 id */
      globalFailures: string[]
    }>
  }

  // ── 地图（map.db 独立库：存档 / 列表 / 版本 / 作品绑定） ──
  map: {
    /** 列表：不含 doc_json，只给元信息 + 缩略图 data URL（null = 尚无缩略图） */
    docsList: (workId?: string | null, includeDeleted?: boolean) => Promise<MapDocSummaryDTO[]>
    /** 打开一张图：返回完整文档（未知结构，由渲染层 migrateDoc 归一） */
    get: (id: string) => Promise<MapDocPayloadDTO | null>
    /** 新建：失败只会是作品绑定被拒（工作副本在回收站 / 不存在） */
    create: (payload: {
      title?: string
      workId?: string | null
      doc?: unknown
    }) => Promise<{ id: string; rev: number } | MapBindFailDTO | null>
    save: (payload: {
      id: string
      doc: unknown
      baseRev: number
      viewport?: unknown
    }) => Promise<MapSaveResultDTO>
    /** 关窗 flush：忽略乐观锁强写（唯一的强写口） */
    flush: (payload: {
      id: string
      doc: unknown
      baseRev: number
      viewport?: unknown
    }) => Promise<MapSaveResultDTO>
    rename: (id: string, title: string) => Promise<{ ok: boolean; title: string }>
    /** 软删（进回收站，可 restore） */
    remove: (id: string) => Promise<{ ok: boolean }>
    restore: (id: string) => Promise<{ ok: boolean }>
    /** 彻底删除（含历史版本与资源目录，不可恢复） */
    purge: (id: string) => Promise<{ ok: boolean }>
    /** 绑定 / 解绑作品（null = 解绑，不删图） */
    bind: (id: string, workId: string | null) => Promise<{ ok: true } | MapBindFailDTO>
    thumb: (id: string, png: Uint8Array) => Promise<{ ok: boolean }>
    revisions: (id: string) => Promise<Array<{ rev: number; createdAt: number }>>
    restoreRev: (id: string, rev: number) => Promise<{ ok: boolean; rev?: number }>
    /** 可绑定作品（只读 novel.db 的 id + name） */
    workOptions: () => Promise<Array<{ id: string; name: string }>>
  }
}

/** 地图列表项（不含文档正文） */
export interface MapDocSummaryDTO {
  id: string
  title: string
  /** NULL = 独立地图（未绑定作品） */
  workId: string | null
  rev: number
  /** PNG data URL；null = 还没有缩略图，列表用占位图 */
  thumb: string | null
  createdAt: number
  updatedAt: number
  openedAt: number | null
  /** 非空 = 在回收站（只有 includeDeleted 查询才会带出这种行） */
  deletedAt: number | null
}

/** 打开地图返回的完整载荷 */
export interface MapDocPayloadDTO {
  id: string
  title: string
  workId: string | null
  /** 文档结构（旧版/坏档都可能是残缺的，一律过 migrateDoc） */
  doc: unknown
  rev: number
  schemaVersion: number
  /** 上次视口；null = 从未保存或数据非法（回落「适应窗口」） */
  viewport: { x: number; y: number; scale: number } | null
  /** doc_json 解析失败（按空文档打开，界面应提示） */
  corrupt: boolean
}

/** 保存结果：冲突时回传最新 rev，由界面在「载入最新 / 覆盖保存」之间选 */
export type MapSaveResultDTO =
  | { ok: true; rev: number }
  | { ok: false; conflict: true; rev: number }
  | { ok: false; conflict: false; reason: 'not_found' | 'unserializable' }

/** 作品绑定失败原因（枚举；文案归渲染层） */
export interface MapBindFailDTO {
  ok: false
  reason: 'work_not_found' | 'work_deleted' | 'doc_not_found'
}
/** 快捷键持久化载荷（键 novel_shortcuts） */
export interface ShortcutConfigDTO {
  /** 快捷键 id → 平台中立键位（`Mod+Shift+B`） */
  bindings: Record<string, string>
  /** 已启用「应用外也生效」的 id 列表 */
  globals: string[]
}

/** 日志配置（存 userDb 的 config 表，键 log_settings） */
export interface LogSettingsDTO {
  /** 主日志文件的最低级别；IPC / AI 调用记录按 DEBUG 级写入，不受它限制 */
  level: "debug" | "info" | "warn" | "error"
  /** 是否记录 IPC 失败 / 慢调用（并入所属窗口当天日志） */
  ipc: boolean
  /** 日志保留天数（1–90） */
  retentionDays: number
}

declare global {
  interface Window {
    electronAPI?: ElectronAPI
  }
}
