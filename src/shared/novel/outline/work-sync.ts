/**
 * 作品要素 ⇄ 大纲实体的同步计划（纯函数，无 IO）
 *
 * 两个方向：
 * - **作品 → 大纲**（`planCharacterSync`）：作品要素库是事实源，绑定后镜像进
 *   大纲当出场实体；
 * - **大纲 → 作品**（`planOutlineToWorkSync`）：作者常常先在大纲里把人名、别名、
 *   一句话简介写好，绑定时（或之后每次在大纲里新建 / 修改）要把这些手建角色
 *   一并带进作品，转成作品要素卡——否则同一批角色要在两侧各录一遍。
 *
 * 两边是两张独立的表，靠 **大纲实体 id = 作品要素 id** 建立映射，不引入额外
 * 关联表：去重与「右栏删除要素时反查大纲引用」都退化成一次主键查询。
 *
 * 哪些大纲实体需要反向推送，靠 id 前缀区分：
 * - `ol-n-*` = 作者在大纲侧手建 → 推；
 * - 其余 id = 从作品镜像进来的（id 就是作品要素 id）→ **不推**，否则会把
 *   「作品的旧值」写回作品，形成两侧互相覆盖的乒乓。
 *
 * 推送只增不删：大纲里删掉一个手建角色，作品侧保留（删作品要素是破坏性
 * 操作，且可能已被关系图 / 正文引用，交给作者在作品侧确认）。拉取同理：
 * 大纲侧多出来的实体（手建 / 已从作品删除的存档）一律保留——大纲是创作
 * 工作区，静默级联删除会连作者写好的出场一起丢掉。
 */

/** 作品要素库里参与同步的行（novel_entities 的最小投影） */
export interface WorkCharacterSource {
  id: string;
  /** novel_entities.type：'character' | 'location' | ... */
  type: string;
  name: string;
  aliases: string[];
  summary: string;
  content: string;
}

/** 大纲实体（novel_outline_entities 的 DTO 投影，供比对与产出） */
export interface OutlineEntityMirror {
  id: string;
  type: string;
  name: string;
  aliases: string;
  body: string;
  colorSlot: string;
}

/** 一条待写入的同步计划：isNew = 大纲侧还没有这行 */
export interface CharacterUpsert {
  entity: OutlineEntityMirror;
  isNew: boolean;
}

/** 作品要素类型 → 大纲实体类型（内置类型的完整映射，拓展时只补这张表） */
const WORK_TYPE_TO_OUTLINE: Record<string, string> = {
  character: "char",
  location: "place",
  faction: "force",
  item: "item",
};

/** 大纲实体类型 → 作品要素类型（上面的反向表） */
const OUTLINE_TYPE_TO_WORK: Record<string, string> = {
  char: "character",
  place: "location",
  force: "faction",
  item: "item",
};

/**
 * 大纲手建实体的 id 前缀（`addEntity` 生成 `ol-n-<ts>-<rand>`）。
 *
 * 这是「该不该反向推送」的唯一判据：镜像实体的 id 就是作品要素 id，
 * 反过来再推一遍会把作品内容用旧值覆盖（见文件头）。
 */
export const OUTLINE_LOCAL_PREFIX = "ol-n-";

/** 作品侧已有要素的目标投影（推送前的比对基准） */
export interface WorkEntityTarget {
  id: string;
  name: string;
  summary: string;
  /**
   * 作品侧当前别名（已解码）。缺省 = 调用方没查这一列 → 不参与比对
   * （宁多多写一次 UPDATE，也不要漏掉「只改了别名」这种改动）。
   */
  aliases?: string[];
  /** 已进回收站：不复活（作者明确删过） */
  deleted: boolean;
}

/** 一条待推送的作品要素（isNew = 作品侧还没有这张卡） */
export interface OutlinePushRow {
  id: string;
  /** 作品侧类型（character / location / faction / item） */
  type: string;
  name: string;
  /** 作品侧存 JSON 数组，这里先拆好 */
  aliases: string[];
  /** 大纲的 body 落到作品的一句话简介 */
  summary: string;
  isNew: boolean;
}

/** 与 outline-handlers 的 clampText 同口径：写库上限在这里先收敛 */
const clamp = (value: string, max: number): string =>
  typeof value === "string" ? value.slice(0, max) : "";

/**
 * 大纲的逗号串别名 → 作品侧的字符串数组。
 *
 * 作者在两种输入法下都会打：「,」「，」「、」都当分隔符；同一别名重复出现
 * 只留一条；与正名相同的别名丢掉（作品侧编辑框保存时也是这个口径）。
 */
export function splitOutlineAliases(value: string, name: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value.split(/[,，、\n]/)) {
    const alias = raw.trim();
    if (!alias || alias === name || seen.has(alias)) continue;
    seen.add(alias);
    out.push(alias);
    if (out.length >= 20) break; // 与作品侧卡片展示量级一致，防脏数据灌爆
  }
  return out;
}

/**
 * 计算本次同步要写入的实体行（只含新增或有内容变化的行）。
 *
 * 作品是事实源：两边都有时以作品覆写大纲的 name / aliases / body / type，
 * 只保留大纲侧的 colorSlot（作者在大纲里挑的展示色是纯视觉态）；
 * 内容没变的行不产出写入（避免每次装载都制造一次无意义的 UPDATE）。
 *
 * @param existing  大纲侧现有实体（同项目的全量快照）
 * @param sources   作品侧参与同步的要素（调用方先按类型过滤）
 * @returns 按 sources 顺序排列的 upsert 列表；没有变化时为空数组
 */
export function planCharacterSync(
  existing: readonly OutlineEntityMirror[],
  sources: readonly WorkCharacterSource[],
): CharacterUpsert[] {
  const byId = new Map(
    existing
      .filter((entity) => entity.id)
      .map((entity) => [entity.id, entity]),
  );
  const plan: CharacterUpsert[] = [];
  for (const source of sources) {
    if (!source.id || !source.name.trim()) continue;
    const outlineType = WORK_TYPE_TO_OUTLINE[source.type] ?? "char";
    const name = clamp(source.name.trim(), 40);
    const aliases = clamp(source.aliases.join(","), 200);
    // 简介优先：要素卡的 summary 是给 AI / 面板看的一句话；content 是整卡
    // 正文（可能很长），只在 summary 为空时兜底，2000 上限与大纲实体一致
    const body = clamp(source.summary.trim() ? source.summary : source.content, 2000);
    const existed = byId.get(source.id);
    if (existed) {
      if (
        existed.type !== outlineType ||
        existed.name !== name ||
        existed.aliases !== aliases ||
        existed.body !== body
      ) {
        plan.push({
          isNew: false,
          entity: {
            id: source.id,
            type: outlineType,
            name,
            aliases,
            body,
            // 展示色是作者在大纲侧的私改：同步不覆写
            colorSlot: existed.colorSlot,
          },
        });
      }
      continue;
    }
    plan.push({
      isNew: true,
      entity: { id: source.id, type: outlineType, name, aliases, body, colorSlot: "" },
    });
  }
  return plan;
}

/**
 * 计算本次「大纲 → 作品」要写入的作品要素行。
 *
 * 只处理作者在大纲侧手建的实体（id 以 `ol-n-` 开头）：
 * - 类型没有作品侧对应槽位（线索 clue、以及任何未知类型）→ 跳过；
 * - 作品侧已进回收站 → 跳过，不替作者复活；
 * - 作品侧已有同 id 且名字 / 简介 / 别名都一致的卡 → 跳过（零变化零写入，
 *   装载时可放心重跑）；
 * - 其余 → 新建或覆盖 name / type / aliases / summary。
 *
 * 不按「同名」去重：同名可能是作者刻意建的两个人物（同名不同人），静默合并
 * 会把两份资料揉成一张卡，且需要改 casts 的实体引用，代价远大于收益。
 *
 * @param outlineEntities 大纲侧实体全量（含镜像行，函数内部按 id 前缀过滤）
 * @param workEntities    作品侧同 work 的要素全量投影（含已删除行）
 * @returns 按大纲实体顺序排列的推送列表；没有变化时为空数组
 */
export function planOutlineToWorkSync(
  outlineEntities: readonly OutlineEntityMirror[],
  workEntities: readonly WorkEntityTarget[],
): OutlinePushRow[] {
  const byId = new Map(workEntities.map((entity) => [entity.id, entity]));
  const plan: OutlinePushRow[] = [];
  for (const entity of outlineEntities) {
    if (!entity.id.startsWith(OUTLINE_LOCAL_PREFIX)) continue;
    const workType = OUTLINE_TYPE_TO_WORK[entity.type];
    if (!workType) continue; // clue：作品要素库没有对应槽位
    const name = clamp(entity.name.trim(), 40);
    if (!name) continue;
    const summary = clamp(entity.body, 2000);
    const target = byId.get(entity.id);
    if (target?.deleted) continue; // 作者在作品侧删过：不复活
    const aliases = splitOutlineAliases(entity.aliases, name);
    const sameAliases =
      !target?.aliases ||
      (target.aliases.length === aliases.length &&
        target.aliases.every((alias, index) => alias === aliases[index]));
    if (target && target.name === name && target.summary === summary && sameAliases) continue;
    plan.push({
      id: entity.id,
      type: workType,
      name,
      aliases,
      summary,
      isNew: !target,
    });
  }
  return plan;
}
