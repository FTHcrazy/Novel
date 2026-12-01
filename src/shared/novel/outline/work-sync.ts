/**
 * 作品要素 → 大纲实体的同步计划（纯函数，无 IO）
 *
 * 「一作品一份大纲」绑定后，作品要素库的角色要进大纲当出场实体。两边是
 * 两张独立的表，靠 **大纲实体 id = 作品要素 id** 建立映射——不引入额外
 * 关联表，去重与「右栏删除要素时反查大纲引用」都退化成一次主键查询。
 *
 * 同步语义（镜像式 upsert，幂等）：
 * - 作品侧有、大纲侧没有 → 新建（colorSlot 留空走默认色）；
 * - 两边都有 → 以**作品为事实源**覆写 name / aliases / body / type，
 *   只保留大纲侧的 colorSlot（作者在大纲里挑的展示色是纯视觉态）；
 * - 内容没变的行不产出写入（避免每次装载都制造一次无意义的 UPDATE）；
 * - 大纲侧多出来的（作者手建的 ol-n-* 实体、或已从作品删除的角色）**不删**：
 *   大纲是创作工作区，删角色要经作者确认（右栏删除时的引用提示），不做静默级联。
 *
 * 「分组同步展示书籍的要素」：内置四类全部放行（character→char、
 * location→place、faction→force、item→item），映射表集中在这里，
 * 主进程白名单（SYNC_WORK_TYPES）与它保持同一批类型即可。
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

/** 与 outline-handlers 的 clampText 同口径：写库上限在这里先收敛 */
const clamp = (value: string, max: number): string =>
  typeof value === "string" ? value.slice(0, max) : "";

/**
 * 计算本次同步要写入的实体行（只含新增或有内容变化的行）。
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
