/**
 * novel 域 handlers 共享层：行类型 / DTO / 常量 / 纯函数工具
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import { novelGet as dbGet, novelRun as dbRun, NOVEL_SESSION_KEY } from "../../novel/novel-db";
import { windowManager } from "../../core/window/windowManager";

/**
 * 回收站级别的变更广播（恢复 / 彻底删除共用）。
 *
 * 为什么必须广播：编辑器页面常驻挂载（App.tsx 只隐藏不卸载），重开同一本书
 * 不会重新装载 bundle —— 不广播的话，恢复出来的卷 / 章在编辑器里「看不见」
 * （数据已回库，内存还是删除前的快照）。恢复与彻底删除同走一条通道，避免
 * 「恢复广播了、彻底删除没广播」的半边失效。
 *
 * 走 `novel-work-changed`，载荷只带 `reason: "trash-changed"`：该通道的其它
 * 消费方（行囊 / 关系图窗口）按 `workId` 识别「绑定上下文」，带 workId 会让
 * 它们被误绑定到恢复的作品上；编辑器的重载监听只认 reason，重载本来就是
 * 全量 bundle，不需要知道是哪本书。
 */
export function broadcastTrashChanged(): void {
  windowManager.broadcast("novel-work-changed", { reason: "trash-changed" });
}

// ── 行类型（snake_case，对应表结构） ──

export interface NovelWorkRow {
  id: string;
  name: string;
  created_at: number;
  /** 题材（2.7.1 起）：可空，作者建书时可选可跳过 */
  genre: string | null;
  /** 封面（2.56.0 起）：`data:image/jpeg;base64,...`；NULL = 未设置，用渐变封面 */
  cover: string | null;
}

export interface NovelVolumeRow {
  id: string;
  work_id: string;
  name: string;
  sort: number;
}

export interface NovelChapterRow {
  id: string;
  work_id: string;
  volume_id: string;
  title: string;
  content: string;
  word_count: number;
  status: string;
  sort: number;
  outline_note: string | null;
  updated_at: number;
  ai_summary: string | null;
  ai_summary_at: number | null;
  ai_summary_model: string | null;
  ai_summary_batch: string | null;
}

export interface NovelSnapshotRow {
  id: string;
  chapter_id: string;
  /** plain 时是 TEXT，deflate 时是 BLOB —— 一律经 decodeSnapshotContent 读取 */
  content: string | Buffer;
  codec?: string | null;
  word_count: number;
  delta_words: number;
  /** 'auto' = 保存链路自动留的；'manual' = 作者「存为版本」 */
  kind: string | null;
  label: string | null;
  created_at: number;
}

export interface NovelNoteRow {
  id: string;
  work_id: string;
  content: string;
  created_at: number;
  pinned: number;
  foreshadow_id: string | null;
}

export interface NovelOutlineEntryRow {
  id: string;
  work_id: string;
  kind: string;
  volume_id: string;
  chapter_id: string | null;
  title: string;
  note: string;
  status: string;
  created_at: number;
}

export interface NovelEntityRow {
  id: string;
  work_id: string;
  type: string;
  name: string;
  aliases: string;
  summary: string;
  content: string;
  fields: string;
  sort: number;
  created_at: number;
  updated_at: number;
}

export interface NovelLinkRow {
  id: string;
  from_type: string;
  from_id: string;
  to_type: string;
  to_id: string;
  relation: string;
  note: string | null;
}

export interface NovelSettingCategoryRow {
  id: string;
  work_id: string;
  name: string;
  color: string;
  kind: string;
  sort_order: number;
  note: string;
  sub_levels: number;
  carry_dir: string;
  sub_pattern: string;
  /** 1.4x 增量迁移列：非空 = 本分类引用（镜像）自某个全局分类 */
  source_global_id: string | null;
  /** 1.4x 增量迁移列：非空 = 原全局项已删除，已固化为本书副本 */
  detached_from_name: string | null;
}

export interface NovelSettingLevelRow {
  id: string;
  category_id: string;
  name: string;
  rank: number;
  aliases: string;
  note: string;
  sub_levels: number;
  power: number | null;
  parent_id: string | null;
  seg_from: number | null;
  seg_to: number | null;
  /** 1.37.0：本阶专属小层命名模板；空串 = 沿用分类 */
  sub_pattern: string;
}

/** 等级项 DTO：一次取回全部等级项后按体系分组时用得到（避免 N+1 查询） */
// ── DTO 类型（camelCase，IPC 线格式，与渲染层领域模型结构一致） ──

/** 要素类型（与渲染层 types.ts 的 EntityType 保持一致，用户自建类型归 custom） */
export type NovelEntityTypeDto =
  | "character"
  | "location"
  | "faction"
  | "item"
  | "level_system"
  | "custom";

export interface NovelWorkDto {
  id: string;
  name: string;
  createdAt: number;
  /** 题材（可选）：空 = 未设置，AI 层按书名 + 要素弱兜底 */
  genre?: string | null;
  /** 封面的 data URL（可选）：空 = 未设置，书架用程序化渐变封面兜底 */
  cover?: string;
}

/**
 * 题材归一：压空格 + 截断 + 空串归一为 `NULL`。
 *
 * 为什么空串要变 NULL：`''` 与「未设置」在 SQL 里是两回事（`IS NULL` 查不到
 * 空串），AI 层判断「有没有题材」只想要一个判据。存 NULL，读出来就是 undefined。
 */
export function normalizeGenre(value?: string | null): string | null {
  const trimmed = (value ?? "").replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.slice(0, 30);
}

export interface NovelVolumeDto {
  id: string;
  workId: string;
  name: string;
  sort: number;
}

export interface NovelChapterDto {
  id: string;
  workId: string;
  volumeId: string;
  title: string;
  content: string;
  wordCount: number;
  status: "draft" | "done";
  sort: number;
  updatedAt: number;
  outlineNote?: string;
}

export interface NovelSnapshotDto {
  id: string;
  chapterId: string;
  content: string;
  deltaWords: number;
  createdAt: number;
}

export interface NovelNoteDto {
  id: string;
  workId: string;
  content: string;
  createdAt: number;
  pinned: boolean;
  foreshadowId?: string;
}

export interface NovelOutlineEntryDto {
  id: string;
  workId: string;
  kind: "foreshadow";
  volumeId: string;
  chapterId?: string;
  title: string;
  note: string;
  status: "open" | "resolved";
  createdAt: number;
}

export interface NovelEntityDto {
  id: string;
  workId: string;
  type: string;
  name: string;
  aliases: string[];
  summary: string;
  content: string;
  fields: Record<string, string>;
  sort: number;
}

export interface NovelLinkDto {
  id: string;
  fromType: string;
  fromId: string;
  toType: string;
  toId: string;
  relation: string;
  note?: string;
}

/** 设定分类下的一条等级项（DTO，渲染层直接用） */
export interface NovelSettingLevelDto {
  id: string;
  categoryId: string;
  name: string;
  rank: number;
  aliases: string[];
  note: string;
  /** 本阶小层数（行囊境界换算按它展开） */
  subLevels: number;
  power: number | null;
  /** 拆分层级：非空表示派生自 parentId，占据 [segFrom, segTo] 小层段 */
  parentId: string | null;
  segFrom: number | null;
  segTo: number | null;
  /** 本阶专属小层命名模板；空串 = 沿用分类的 subPattern（1.37.0） */
  subPattern: string;
}

/** 设定分类（DTO）：kind='realm' 的那一条即「境界体系」 */
export interface NovelSettingCategoryDto {
  id: string;
  workId: string;
  name: string;
  color: string;
  kind: "realm" | "custom";
  sortOrder: number;
  note: string;
  /** 进位规则 */
  subLevels: number;
  carryDir: "asc" | "desc";
  subPattern: string;
  levels: NovelSettingLevelDto[];
  /** 非空 = 引用自全局中心（只读镜像；实时同步） */
  sourceGlobalId: string | null;
  /** 非空 = 原全局项已删除，已固化为本书副本（徽标文案用） */
  detachedFromName: string | null;
}

export interface NovelRecoveryDto {
  snapshotTime: number;
  deltaWords: number;
  /** 出现「快照与正文不一致」的那一章（横幅据此直达该章快照，见 RestoreBanner） */
  chapterId: string;
  /** 章标题（空串 = 未命名，横幅回退成「当前章」） */
  chapterTitle: string;
}

export interface NovelBundleDto {
  works: NovelWorkDto[];
  volumes: NovelVolumeDto[];
  chapters: NovelChapterDto[];
  entities: NovelEntityDto[];
  links: NovelLinkDto[];
  /** 小说设定：分类 + 其下的等级序列（取代原 levelSystems） */
  settings: NovelSettingCategoryDto[];
  notes: NovelNoteDto[];
  outlineEntries: NovelOutlineEntryDto[];
  recovery: NovelRecoveryDto | null;
}

/** 渲染层传入的章节排序补丁（重排 / 跨卷移动后批量落库） */
export interface ChapterOrderUpdate {
  id: string;
  sort: number;
  volumeId: string;
}

/** 渲染层传入的卷排序补丁 */
export interface VolumeOrderUpdate {
  id: string;
  sort: number;
}

// ── 快照策略（与渲染层 novel-config.ts 的 SAVE 保持同步） ──

export const SNAPSHOT_KEEP = 20;
/** 手动「存为版本」的保留上限：不参与自动回收，但没有上限会让表无界膨胀；
 *  50 版对一章的里程碑密度已经非常宽裕，超出后最老的先出（FIFO）。 */
export const MANUAL_SNAPSHOT_KEEP = 50;
export const SNAPSHOT_DELTA_WORDS = 500;
export const SNAPSHOT_INTERVAL_MS = 300_000;

// ── 全书搜索（novel-search-book） ──
/** 结果上限：instr 全扫本身就在主进程同步跑，命中章过多时返回体与渲染层
 *  列表都会失控；200 章对「全书找一段话」远超实际需要，超出部分截断。 */
export const SEARCH_MAX_HITS = 200;
/** 关键词长度上限：超长词的 instr 扫描成本线性放大且没有业务意义 */
export const SEARCH_KEYWORD_MAX = 100;

// ── 封面压缩（novel-work-cover） ──
/** 封面入库宽度上限：书架网格最大 ~160px 宽，320 够 2x 屏，一张 ≈ 20KB */
export const COVER_MAX_WIDTH = 320;
/** JPEG 质量：82 是这个尺寸下「看不出压过」与「体积够小」的交点 */
export const COVER_JPEG_QUALITY = 82;

/** 编辑器会话标记键：running = 会话进行中；非 running = 上次已正常关闭 */
export const SESSION_KEY = NOVEL_SESSION_KEY;

/**
 * 模板书籍的自动播种已**整条移除**（连同 `novel_seeded` 标记）。
 *
 * 原判据「works 为空且从未播种过」有两个绕不开的毛病：
 * 1. `seedTemplateBook` 是**清库重播种** —— 判据一旦误触发，用户的灵感
 *    （`work_id = ''` 的全局池）与行囊草稿会被一起抹掉；
 * 2. 判据依赖 config 里的 `novel_seeded`，而**老版本升级的用户没有这个键**，
 *    删光作品后立刻触发一次清库，表现为「删掉的书全回来了，还多一本模板书」。
 *
 * 现在的口径：**新用户默认空书架**，模板书只能经「重置为模板书籍」显式获取
 * （见 `novel-editor-reset-template`）。旧的 `novel_seeded` 键留在 config 里
 * 无副作用（没人再读它），不必清理。
 */

/**
 * 行囊里按 `character_id` 挂载的子表（十张，不含宿主表 `novel_pack_characters`
 * 与多态表 `novel_pack_modifiers`）。
 *
 * ⚠️ 这张清单必须覆盖 `readCharacterSnapshot` 会读到的**每一张**按 character_id
 * 挂载的表：漏一张，删作品后那张表的行就永远查不到、也删不掉（没有 UI 入口，
 * 也没有级联），只能靠清库。`novel_pack_presets` 就漏过一次（1.33.0 修复）。
 *
 * 删作品级联时必须**先删 modifiers 再删这里的 items / skills**：modifiers
 * 的归属是从宿主表反查的，宿主先没了子查询就变成空集，一条都删不掉。
 */
export const PACK_CHILD_TABLES = [
  // 载体分组（1.39.0 二期）：挂在 character_id 上
  "novel_pack_groups",
  // 物品分类管理（1.40.0）：挂在 character_id 上
  "novel_pack_categories",
  "novel_pack_items",
  "novel_pack_skills",
  "novel_pack_attributes",
  // 属性映射（1.35.0）：挂在 character_id 上（不是 owner_id），漏了它删作品后
  // 映射行会一直留在库里，下次同一部书重建时按固定 id 撞主键
  "novel_pack_mappings",
  "novel_pack_slots",
  "novel_pack_presets",
  "novel_pack_unit_systems",
  "novel_pack_layouts",
  "novel_pack_records",
  "novel_pack_drafts",
] as const;

/**
 * 作品级表：挂在 `work_id` 上而不是 character_id（1.39.0 属性字典）。
 *
 * ⚠️ 不能并入 `PACK_CHILD_TABLES`：那张清单的删除语句按 character_id 过滤，
 * 属性定义行上没有这一列，套同一句 SQL 一行都删不到。
 */
export const PACK_WORK_TABLES = ["novel_pack_attr_defs"] as const;

/** 生成带随机后缀的行 ID，避免同毫秒并发创建时碰撞 */
export function createId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** JSON 列安全解析：string[] */
export function parseAliases(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/** JSON 列安全解析：Record<string, string> */
export function parseFields(raw: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string") result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

export function isChapterStatus(value: string): value is "draft" | "done" {
  return value === "draft" || value === "done";
}

export function isEntryStatus(value: string): value is "open" | "resolved" {
  return value === "open" || value === "resolved";
}

/** 设定分类的默认小层命名（{n} 为层号占位符） */
export const DEFAULT_SUB_PATTERN = "第{n}层";

/** 设定分类的默认色点 */
export const DEFAULT_CATEGORY_COLOR = "#5B8DEF";

export function isSettingKind(value: string): value is "realm" | "custom" {
  return value === "realm" || value === "custom";
}

export function isCarryDir(value: string): value is "asc" | "desc" {
  return value === "asc" || value === "desc";
}

export function setConfig(key: string, value: string): void {
  dbRun(
    `INSERT INTO novel_config (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now', 'localtime')`,
    [key, value],
  );
}

/** 写入 usage_log 埋点（R14）：payload 序列化失败不影响主流程 */
/** 埋点 payload 序列化上限：渲染层可经 novel-usage-log 直传任意 payload，
 *  不设上限的话一条超大 payload 会永久留在 usage_log 里（该表无清理机制） */
const USAGE_PAYLOAD_MAX = 2048;

/** IN 集合分批大小：SQLite 变量上限历来按 999 计，超大数组（全书 2000 章的
 *  批量正文回填）一把梭会直接撞 `Too many SQL variables` 抛错 */
export const SQL_IN_CHUNK = 500;

/** 把 ids 按 SQL_IN_CHUNK 分批逐段执行，摊平结果（保序不保跨批去重） */
export function runInChunks<T>(
  ids: string[],
  run: (chunk: string[]) => T[],
): T[] {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += SQL_IN_CHUNK) {
    out.push(...run(ids.slice(i, i + SQL_IN_CHUNK)));
  }
  return out;
}

export function logUsage(event: string, payload: Record<string, unknown>): void {
  try {
    let serialized = JSON.stringify(payload);
    if (serialized.length > USAGE_PAYLOAD_MAX) {
      // 截断而不是丢弃：事件名与时间戳保留，尾部标记让排查时知道被剪过
      serialized = `${serialized.slice(0, USAGE_PAYLOAD_MAX)}…(truncated)`;
    }
    dbRun("INSERT INTO novel_usage_log (event, payload, created_at) VALUES (?, ?, ?)", [
      event,
      serialized,
      Date.now(),
    ]);
  } catch {
    // 埋点失败静默：绝不能影响编辑器主链路
  }
}

/**
 * `includeContent = false` 用于只要元数据的调用方（书架）——
 * 那时 SQL 根本不取 content 列，这里填空串占位。
 */
export function toChapterDto(row: NovelChapterRow, includeContent = true): NovelChapterDto {
  return {
    id: row.id,
    workId: row.work_id,
    volumeId: row.volume_id,
    title: row.title,
    content: includeContent ? row.content : "",
    wordCount: row.word_count,
    status: isChapterStatus(row.status) ? row.status : "draft",
    sort: row.sort,
    updatedAt: row.updated_at,
    ...(row.outline_note !== null ? { outlineNote: row.outline_note } : {}),
    ...(row.ai_summary !== null ? { aiSummary: row.ai_summary } : {}),
    ...(row.ai_summary_at !== null ? { aiSummaryAt: row.ai_summary_at } : {}),
    ...(row.ai_summary_model !== null ? { aiSummaryModel: row.ai_summary_model } : {}),
    ...(row.ai_summary_batch !== null ? { aiSummaryBatch: row.ai_summary_batch } : {}),
  };
}

export function toEntityDto(row: NovelEntityRow): NovelEntityDto {
  return {
    id: row.id,
    workId: row.work_id,
    type: row.type,
    name: row.name,
    aliases: parseAliases(row.aliases),
    summary: row.summary,
    content: row.content,
    fields: parseFields(row.fields),
    sort: row.sort,
  };
}

export function toLinkDto(row: NovelLinkRow): NovelLinkDto {
  return {
    id: row.id,
    fromType: row.from_type,
    fromId: row.from_id,
    toType: row.to_type,
    toId: row.to_id,
    relation: row.relation,
    ...(row.note !== null ? { note: row.note } : {}),
  };
}


/** 读单个 novel_config 值（缺键返回 null） */
export function getConfigValue(key: string): string | null {
  const row = dbGet("SELECT value FROM novel_config WHERE key = ?", [key]) as
    | { value?: string }
    | undefined;
  return row?.value ?? null;
}


/**
 * 标记编辑器会话正常关闭。
 * 由主进程在 NovelWindow closed 事件与应用退出前调用；
 * 用户库未初始化（未登录）时静默忽略。
 */
export function markNovelSessionClosed(): void {
  try {
    setConfig(SESSION_KEY, "closed");
  } catch {
    // db 未初始化时 getDb 抛错：从未进入编辑器会话，无需标记
  }
}
