/**
 * 行囊域 handlers 共享层：快照读取 / 等级体系 / 兜底播种
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { PackCharacterRow, PackAttributeRow, PackAttrDefRow, PackSlotRow, PackGroupRow, PackMappingRow, PackItemRow, PackSkillRow, PackCategoryRow, PackModifierRow, PackPresetRow, PackUnitSystemRow, PackLayoutRow, NovelSettingLevelRow2, NovelSettingCategoryRow2, NovelLinkRow2 } from "./novel-pack-handlers-rows";
import type { PackBundleDto, PackLevelSystemDto, PackGradeSystemDto, PackRealmLinkDto } from "./novel-pack-handlers-dto";
import { createId, toCharacterDto, toAttributeDto, toAttrDefDto, toMappingDto, toSlotDto, toGroupDto, toItemDto, toSkillDto, toCategoryDto, toModifierDto, toUnitSystemDto, toLayoutDto, readQuickcardDto, toPresetDto } from "./novel-pack-handlers-mappers";
import { novelAll as dbAll, novelGet as dbGet, novelRun as dbRun, getNovelDb as getDb } from "../../novel/novel-db";

export function readCharacterSnapshot(characterId: string): PackBundleDto {
  // 查一次就够：此前为了判空先 `dbGet` 一遍、再为转 DTO 查第二遍，
  // 同一行被读了两次（SQL 是同步的，等于白跑一趟 prepare + 查询）
  const characterRow = dbGet("SELECT * FROM novel_pack_characters WHERE id = ?", [
    characterId,
  ]) as PackCharacterRow | undefined;
  return {
    character: characterRow ? toCharacterDto(characterRow) : null,
    // 属性定义是作品级的：角色行不在时无从取 work_id，只能给空（调用方不会
    // 在没有角色行的情况下消费 defs —— 快照只服务于「已有角色」的保存 / 对比）
    attrDefs: characterRow
      ? (
          dbAll("SELECT * FROM novel_pack_attr_defs WHERE work_id = ? ORDER BY sort_order", [
            characterRow.work_id,
          ]) as PackAttrDefRow[]
        ).map(toAttrDefDto)
      : [],
    attributes: (
      dbAll("SELECT * FROM novel_pack_attributes WHERE character_id = ? ORDER BY rowid", [
        characterId,
      ]) as PackAttributeRow[]
    ).map(toAttributeDto),
    mappings: (
      dbAll("SELECT * FROM novel_pack_mappings WHERE character_id = ? ORDER BY sort_order", [
        characterId,
      ]) as PackMappingRow[]
    ).map(toMappingDto),
    slots: (
      dbAll("SELECT * FROM novel_pack_slots WHERE character_id = ? ORDER BY sort_order", [
        characterId,
      ]) as PackSlotRow[]
    ).map(toSlotDto),
    groups: (
      dbAll("SELECT * FROM novel_pack_groups WHERE character_id = ? ORDER BY sort_order", [
        characterId,
      ]) as PackGroupRow[]
    ).map(toGroupDto),
    categories: (
      dbAll("SELECT * FROM novel_pack_categories WHERE character_id = ? ORDER BY sort_order", [
        characterId,
      ]) as PackCategoryRow[]
    ).map(toCategoryDto),
    items: (
      dbAll("SELECT * FROM novel_pack_items WHERE character_id = ?", [
        characterId,
      ]) as PackItemRow[]
    ).map(toItemDto),
    skills: (
      dbAll("SELECT * FROM novel_pack_skills WHERE character_id = ? ORDER BY sort_order", [
        characterId,
      ]) as PackSkillRow[]
    ).map(toSkillDto),
    modifiers: (
      dbAll(
        `SELECT * FROM novel_pack_modifiers
          WHERE (owner_type = 'item'   AND owner_id IN (SELECT id FROM novel_pack_items  WHERE character_id = ?))
             OR (owner_type = 'skill'  AND owner_id IN (SELECT id FROM novel_pack_skills WHERE character_id = ?))
             OR (owner_type = 'status' AND owner_id = ?)`,
        [characterId, characterId, characterId],
      ) as PackModifierRow[]
    ).map(toModifierDto),
    unitSystems: (
      dbAll("SELECT * FROM novel_pack_unit_systems WHERE character_id = ? ORDER BY sort_order", [
        characterId,
      ]) as PackUnitSystemRow[]
    ).map(toUnitSystemDto),
    layouts: (
      dbAll("SELECT * FROM novel_pack_layouts WHERE character_id = ? ORDER BY sort_order", [
        characterId,
      ]) as PackLayoutRow[]
    ).map(toLayoutDto),
    records: [],
    presets: (
      dbAll("SELECT * FROM novel_pack_presets WHERE character_id = ? ORDER BY sort_order", [
        characterId,
      ]) as PackPresetRow[]
    ).map(toPresetDto),
    draft: null,
    levelSystems: [],
    // 快照只服务于「保存前的回退点」：gradeSystems 是设定域的只读投影，
    // 不随文档走（真正的投影只在 novel-pack-load 里算）
    gradeSystems: [],
    realmLink: null,
    // 台账区段随快照走：回退点 payload 里带上它，「恢复到上次保存」才能还原台账
    quickcard: readQuickcardDto(characterId),
  };
}

/**
 * 把作品的**境界阶梯**投影成行囊要的形状（含 sub_levels / power）。
 *
 * 数据源是统一设定域里 `kind='realm'` 的那一条分类（1.36.0 起）。
 * 行囊只消费「一部作品的境界阶梯」这一个视图，不关心设定中心还有多少别的
 * 分类 —— 所以这里做投影而不是把 `novel_setting_categories` 整张搬过来。
 *
 * **只投影根阶（1.38.1）**：拆分出的子层级（parent_id 非空）是「父阶内的层」，
 * 不是独立的新阶 —— 平铺进阶梯会让行囊的台阶行出现「练气、第1层…第9层」
 * 同一层的假象。父阶 = 组，子层级折算成它的阶内层数（subLevels）。
 *
 * 两处必须这么写：
 * - **带 `workId`**：`novel_setting_categories.work_id` 是 NOT NULL，设定按作品
 *   私有。不带过滤时两部作品都建过境界体系就会把另一部小说的阶梯返回过来，
 *   再经 `novel-link-set` 写出跨作品的 `novel_links`，界面上看不出来。
 * - **等级项一次取回后分组**：每个分类一条 SQL 就是 N+1。
 */
export function readLevelSystems(workId: string): PackLevelSystemDto[] {
  const categories = dbAll(
    "SELECT * FROM novel_setting_categories WHERE work_id = ? AND kind = 'realm' ORDER BY sort_order",
    [workId],
  ) as NovelSettingCategoryRow2[];
  if (categories.length === 0) return [];

  const categoryIds = categories.map((category) => category.id);
  const levels = dbAll(
    `SELECT * FROM novel_setting_levels
      WHERE category_id IN (${categoryIds.map(() => "?").join(", ")})
      ORDER BY category_id, rank`,
    categoryIds,
  ) as NovelSettingLevelRow2[];

  // 先归组子层级，再投影根阶 —— 子层级不占阶梯位，只贡献阶内层数
  const childrenByParent = new Map<string, NovelSettingLevelRow2[]>();
  for (const level of levels) {
    if (!level.parent_id) continue;
    const list = childrenByParent.get(level.parent_id) ?? [];
    list.push(level);
    childrenByParent.set(level.parent_id, list);
  }
  const categoryById = new Map(categories.map((category) => [category.id, category]));

  const rungsByCategory = new Map<string, PackLevelSystemDto["rungs"]>();
  for (const level of levels) {
    if (level.parent_id) continue;
    const children = (childrenByParent.get(level.id) ?? []).sort(
      (a, b) => (a.seg_from ?? 0) - (b.seg_from ?? 0),
    );
    // 小层总数取 max 兜底两代数据：新模型父阶 sub_levels 即整阶总数（拆分时写入）；
    // 旧模型父阶只留第一段的层数 —— 用「子段小层和 / 子段最大层号」找回真实总数。
    const childSum = children.reduce((sum, child) => sum + (child.sub_levels ?? 1), 0);
    const childMaxSeg = children.reduce(
      (max, child) => Math.max(max, child.seg_to ?? 0),
      0,
    );
    const total = Math.max(level.sub_levels ?? 1, childSum, childMaxSeg);
    // 本阶生效的小层命名模板：自己的为空沿用分类的（与渲染层
    // setting-utils.effectiveSubPattern 同一口径；两端各写一份是因为
    // 主进程不能 import 渲染层模块）
    const pattern =
      (level.sub_pattern ?? "").trim() ||
      (categoryById.get(level.category_id)?.sub_pattern ?? "").trim();
    const list = rungsByCategory.get(level.category_id) ?? [];
    list.push({
      id: level.id,
      name: level.name,
      rank: level.rank,
      subLevels: total,
      power: level.power,
      hasChildren: children.length > 0,
      // 本阶生效的小层命名模板（1.4x）：渲染层拿它现场渲染 {n} 模板小层名
      subPattern: pattern,
      // 小层别名表（1.39.1，1.40.0 扩）：下标 = 阶内层号 - 1。两个来源——
      // ① 拆出子层级的阶：段内各层共用该段的显示名（首个别名优先，回落段名）；
      // ② 未拆分但配了**固定名单**命名模板的阶（「初期,中期,后期,圆满」）：
      //    按名单逐层取名。{n} 模板（「第{n}层」）只是编号不是名字，不生成。
      ...((children.length > 0 || fixedNameList(pattern).length > 0)
        ? { subLabels: buildSubLabels(children, total, pattern) }
        : {}),
    });
    rungsByCategory.set(level.category_id, list);
  }

  return categories.map((category) => ({
    id: category.id,
    workId: category.work_id,
    name: category.name,
    rungs: rungsByCategory.get(category.id) ?? [],
  }));
}

/**
 * 体系品阶投影（1.40.0）：设定域**全部分类**（境界 + 功法品阶 + 丹药品阶…）
 * → 行囊「选品阶」要的精简视图。只投影根阶（parent_id 为空）—— 派生段是
 * 境界阶内的进度，不是可标注的品阶名。
 */
export function readGradeSystems(workId: string): PackGradeSystemDto[] {
  const categories = dbAll(
    "SELECT * FROM novel_setting_categories WHERE work_id = ? ORDER BY sort_order",
    [workId],
  ) as NovelSettingCategoryRow2[];
  if (categories.length === 0) return [];
  const categoryIds = categories.map((category) => category.id);
  const levels = dbAll(
    `SELECT id, category_id, name, rank, parent_id FROM novel_setting_levels
      WHERE category_id IN (${categoryIds.map(() => "?").join(", ")})
      ORDER BY category_id, rank`,
    categoryIds,
  ) as Array<Pick<NovelSettingLevelRow2, "id" | "category_id" | "name" | "rank" | "parent_id">>;
  const levelsByCategory = new Map<string, Array<{ id: string; name: string }>>();
  for (const level of levels) {
    if (level.parent_id) continue;
    const list = levelsByCategory.get(level.category_id) ?? [];
    list.push({ id: level.id, name: level.name });
    levelsByCategory.set(level.category_id, list);
  }
  return categories.map((category) => ({
    id: category.id,
    name: category.name,
    levels: levelsByCategory.get(category.id) ?? [],
  }));
}

/**
 * 小层别名表（1.39.1，1.40.0 扩）：阶内层号 → 该层的显示别名。
 *
 * 两个来源，拆出子层级的优先：
 * - 子层级行占据 `[seg_from, seg_to]` 层段，段内每一小层都显示该段的名字
 *   （别名的第一条优先 —— 别名是「正文里怎么叫它」，比结构名更像人称；
 *   没写别名就回落段名）；
 * - 没拆子层级时看**固定名单**命名模板（「初期,中期,后期,圆满」）逐层取名；
 *   `{n}` 编号模板不算名字，返回全空表（调用方据此不生成 subLabels）。
 * 空段填空串，渲染层据此不显示 chip 而不是显示空白。
 */
export function buildSubLabels(
  children: NovelSettingLevelRow2[],
  total: number,
  pattern: string,
): string[] {
  const labels: string[] = new Array(total).fill("");
  if (children.length === 0) {
    const names = fixedNameList(pattern);
    for (let sub = 1; sub <= total; sub += 1) {
      labels[sub - 1] = names[sub - 1] ?? "";
    }
    return labels;
  }
  for (const child of children) {
    const from = Math.max(1, child.seg_from ?? 1);
    const to = Math.min(total, Math.max(from, child.seg_to ?? from));
    const label = subLabelOf(child);
    for (let sub = from; sub <= to; sub += 1) {
      labels[sub - 1] = label;
    }
  }
  return labels;
}

/** 固定名单命名模板（含顿号 / 中英文逗号才算名单）：拆成逐层名字 */
export function fixedNameList(pattern: string): string[] {
  const trimmed = pattern.trim();
  if (!trimmed || !/[、,，]/.test(trimmed)) return [];
  return trimmed
    .split(/[、,，]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

/** 子层级的显示名：首个别名优先（脏 JSON 静默回落段名，别让它炸投影） */
export function subLabelOf(row: NovelSettingLevelRow2): string {
  try {
    const aliases = JSON.parse(row.aliases ?? "[]") as unknown;
    if (Array.isArray(aliases) && typeof aliases[0] === "string" && aliases[0]) {
      return aliases[0];
    }
  } catch {
    // 别名列是脏数据时回落段名 —— 投影不能因为展示层信息中断
  }
  return row.name;
}

/**
 * 子层级绑定换算回父阶口径（1.38.1）。
 *
 * 阶梯投影只出根阶后，行囊的坐标系里没有子层级 id —— 绑定若落在拆分产物上
 * （实体面板点选某个子层），原样返回会让 `toPosition` 找不到行而回落到首阶
 * （「明明绑在第 4 层，行囊却显示第一阶」）。这里统一换算：
 * toId → 父阶 id，sub → 该段在父阶内的起始层号（新模型每段 1 层，二者相等）。
 */
export function normalizeRealmTarget(
  levelId: string,
  sub: number,
): { levelId: string; sub: number } {
  const level = dbGet(
    "SELECT parent_id, seg_from FROM novel_setting_levels WHERE id = ?",
    [levelId],
  ) as { parent_id: string | null; seg_from: number | null } | undefined;
  if (!level || !level.parent_id) return { levelId, sub };
  return {
    levelId: level.parent_id,
    sub: Math.max(1, level.seg_from ?? sub),
  };
}

/** 读取主角实体当前境界关联行（§9.7.3 唯一事实源） */
export function readRealmLink(entityId: string): PackRealmLinkDto | null {
  if (!entityId) return null;
  const row = dbGet(
    `SELECT * FROM novel_links
      WHERE from_type = 'character' AND from_id = ? AND to_type = 'level' AND relation = '当前境界'
      LIMIT 1`,
    [entityId],
  ) as NovelLinkRow2 | undefined;
  if (!row) return null;
  // note 只写 {sub}（等级由 to_id 承载）—— 绑定落在子层级上时先换算回父阶
  const fallbackSub = parseSubFromNote(row.note);
  const target = normalizeRealmTarget(row.to_id, fallbackSub);
  return {
    id: row.id,
    fromType: row.from_type,
    fromId: row.from_id,
    toType: row.to_type,
    toId: target.levelId,
    relation: row.relation,
    note: JSON.stringify({ sub: target.sub }),
  };
}

/** 从 novel_links.note / realm_at JSON 里读 sub（读不到回落 1） */
export function parseSubFromNote(raw: string | null): number {
  if (!raw) return 1;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return 1;
    const sub = Number((parsed as { sub?: unknown }).sub);
    return Number.isFinite(sub) && sub >= 1 ? Math.floor(sub) : 1;
  } catch {
    return 1;
  }
}

/** 行囊自持境界 JSON（{levelId, sub}）里的子层级 id 换算回父阶；原样不合法时原样返回 */
export function normalizeRealmRaw(raw: string): string {
  if (!raw) return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return raw;
    const record = parsed as { levelId?: unknown; sub?: unknown };
    if (typeof record.levelId !== "string") return raw;
    const sub = Number(record.sub);
    const target = normalizeRealmTarget(
      record.levelId,
      Number.isFinite(sub) && sub >= 1 ? Math.floor(sub) : 1,
    );
    if (target.levelId === record.levelId) return raw;
    return JSON.stringify({ levelId: target.levelId, sub: target.sub });
  } catch {
    return raw;
  }
}

/** 首次使用的默认物品分类（与渲染层 ITEM_CATEGORIES 同一套产品口径） */
export const DEFAULT_PACK_CATEGORIES = ["装备", "丹药", "材料", "消耗品", "杂物"] as const;

/**
 * 给角色播种默认物品分类（1.40.0），幂等：已有一律不补 ——
 * 「一条都没有」才算没初始化过，作者删光的分类不该被悄悄长回来。
 *
 * 两个调用时机：新建角色行（ensurePackCharacterRow）与每次装载
 * （novel-pack-load，兜住 1.40.0 之前就存在的老角色）。
 */
export function ensureDefaultCategories(characterId: string): void {
  const row = dbGet(
    "SELECT COUNT(*) AS count FROM novel_pack_categories WHERE character_id = ?",
    [characterId],
  ) as { count: number };
  if (row.count > 0) return;
  DEFAULT_PACK_CATEGORIES.forEach((name, index) => {
    dbRun(
      `INSERT INTO novel_pack_categories (id, character_id, name, system_id, sort_order)
       VALUES (?, ?, ?, '', ?)`,
      [createId("pcat"), characterId, name, index + 1],
    );
  });
}

/**
 * 取该作品的行囊主角行；不存在则播种一条并套上通用部位预设（需求稿附录 A）。
 *
 * 抽成公共函数是因为「首次使用」有两个入口：打开行囊面板，以及在右侧要素栏
 * 把某个角色设为主角。两个入口都必须能建出同一条骨架，否则从要素栏设主角
 * 会写到一个不存在的 character_id 上（静默丢绑定）。
 */
export function ensurePackCharacterRow(workId: string): PackCharacterRow {
  // 空 workId 直接拒绝（P2-5）：放行的话会种出 work_id='' 的角色行，
  // 行囊窗口关掉重开仍复用这份空壳，且没有 UI 入口能删掉它。
  // 调用方（protagonist-set / rename / quick-add）各自有 try/catch 兜底，
  // novel-pack-load 的渲染层也有 loadError 分支，抛错不会变成未处理异常。
  if (!workId) throw new Error("[novel-pack] workId 不能为空，拒绝播种角色行");
  const existing = dbGet(
    "SELECT * FROM novel_pack_characters WHERE work_id = ? ORDER BY sort_order LIMIT 1",
    [workId],
  ) as PackCharacterRow | undefined;
  if (existing) return existing;

  /**
   * 播种走 `immediate` 事务，且**进入事务后再查一次**。
   *
   * 两个入口（打开行囊面板 / 右侧要素栏设主角）可能并发首次触发，而表里没有
   * `work_id` 的唯一约束 —— 默认事务是 deferred（BEGIN），写锁要到第一条
   * INSERT 才拿，两个调用会各自查到「没有」然后各插一条，同一部书出现两个主角。
   * `immediate` 让写锁在事务开始就拿，配合事务内的第二次查询即可收敛成一条。
   */
  const create = getDb().transaction((): PackCharacterRow => {
    const again = dbGet(
      "SELECT * FROM novel_pack_characters WHERE work_id = ? ORDER BY sort_order LIMIT 1",
      [workId],
    ) as PackCharacterRow | undefined;
    if (again) return again;

    const id = createId("pc");
    dbRun(
      `INSERT INTO novel_pack_characters
         (id, work_id, name, is_protagonist, entity_id, realm_at, note, sort_order)
       VALUES (?, ?, '主角', 1, NULL, NULL, '', 1)`,
      [id, workId],
    );
    seedDefaultSlots(id);
    ensureDefaultCategories(id);
    return dbGet("SELECT * FROM novel_pack_characters WHERE id = ?", [
      id,
    ]) as PackCharacterRow;
  });
  return create.immediate();
}


/** 首次使用播种通用装备部位（需求稿附录 A） */
export function seedDefaultSlots(characterId: string): void {
  const presets: Array<{ name: string; capacity: number }> = [
    { name: "武器", capacity: 1 },
    { name: "头盔", capacity: 1 },
    { name: "上衣", capacity: 1 },
    { name: "护腕", capacity: 1 },
    { name: "手套", capacity: 1 },
    { name: "腰带", capacity: 1 },
    { name: "下装", capacity: 1 },
    { name: "靴子", capacity: 1 },
    { name: "项链", capacity: 1 },
    { name: "戒指", capacity: 2 },
    { name: "饰品", capacity: 1 },
    { name: "坐骑", capacity: 1 },
  ];
  presets.forEach((preset, index) => {
    dbRun(
      `INSERT INTO novel_pack_slots (id, character_id, name, capacity, accepts, enabled, note, sort_order)
       VALUES (?, ?, ?, ?, '[]', 1, '', ?)`,
      [createId("ps"), characterId, preset.name, preset.capacity, index + 1],
    );
  });
}
