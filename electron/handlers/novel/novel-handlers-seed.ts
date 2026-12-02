/**
 * 模板书籍播种（一键重置为模板书籍，唯一破坏性清库入口）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import { SESSION_KEY, PACK_CHILD_TABLES, PACK_WORK_TABLES, DEFAULT_SUB_PATTERN, DEFAULT_CATEGORY_COLOR } from "./novel-handlers-shared";
import { ipcMain } from "electron";
import { novelRun as dbRun, getNovelDb as getDb } from "../../novel/novel-db";
import { buildNovelTemplateBook } from "../../novel/novel-template";

/**
 * 模板书籍播种（单事务）：清空 novel_* 业务表后写入模板数据。
 *
 * **唯一的调用方**是「一键重置为模板书籍」入口（UI 层已有二次确认）。
 * 它曾经还被「确凿的首次使用」自动调用，但那让「删光作品」与「升级用户」
 * 都可能撞上这次清库 —— 现已整条移除（见上方 SEEDED 段注释）。
 *
 * 注意：即便只有手动一条路径，它依然是**破坏性操作** —— 会清空当前用户的
 * 全部作品 / 灵感 / 行囊。唯一的例外是灵感：只清 `work_id <> ''` 的行，
 * 未归属的全局灵感池保留。
 *
 * 模板由 electron/novel/novel-template.ts 实时构建，改模板定义后重置即生效。
 * 排版设置（novel_editor_settings）保留，续写位置（novel_editor_position）
 * 一并清除，避免指向已不存在的章节。
 */
function seedTemplateBook(): {
  volumes: number;
  chapters: number;
  words: number;
  entities: number;
} {
  const db = getDb();
  const template = buildNovelTemplateBook();
  const now = Date.now();

  const apply = db.transaction(() => {
    // 清库：快照先行（与章节删除同一顺序），其余表无外键约束可任意序
    dbRun("DELETE FROM novel_snapshots");
    dbRun("DELETE FROM novel_chapters");
    dbRun("DELETE FROM novel_volumes");
    dbRun("DELETE FROM novel_works");
    // ⚠️ 灵感只清归属作品的行：work_id = '' 是 novel-note-move(id, '') 的合法目标
    // （「退回未归属」的全局灵感池），与任何作品都无关，清库不该动它
    dbRun("DELETE FROM novel_notes WHERE work_id <> ''");
    dbRun("DELETE FROM novel_outline_entries");
    dbRun("DELETE FROM novel_links");
    dbRun("DELETE FROM novel_entities");
    dbRun("DELETE FROM novel_setting_levels");
    dbRun("DELETE FROM novel_setting_categories");
    // 设定模板刻意**不清**：它不按作品隔离，存在的意义就是换书复用
    // 行囊（CharacterPack）随作品一起清空：作品 id 会重建，行囊角色留着会成孤儿
    // 清单与 PACK_CHILD_TABLES 同源，避免「清库漏一张、级联漏一张」各自漂移
    dbRun("DELETE FROM novel_pack_modifiers");
    for (const table of PACK_CHILD_TABLES) dbRun(`DELETE FROM ${table}`);
    for (const table of PACK_WORK_TABLES) dbRun(`DELETE FROM ${table}`);
    dbRun("DELETE FROM novel_pack_characters");
    // 埋点与会话标记也一并清：它们是「这本小说的写作记录」，
    // 留着会让「今日新增字数 / 连续码字天数」在重置后仍算旧账
    dbRun("DELETE FROM novel_usage_log");
    dbRun("DELETE FROM novel_config WHERE key = ?", [SESSION_KEY]);
    // 位置记忆指向的章节即将不存在，直接清除（每章位置表同理）
    dbRun("DELETE FROM novel_config WHERE key = 'novel_editor_position'");
    dbRun("DELETE FROM novel_config WHERE key = 'novel_editor_positions'");

    dbRun("INSERT INTO novel_works (id, name, created_at) VALUES (?, ?, ?)", [
      template.workId,
      template.workName,
      now,
    ]);
    for (const volume of template.volumes) {
      dbRun("INSERT INTO novel_volumes (id, work_id, name, sort) VALUES (?, ?, ?, ?)", [
        volume.id,
        template.workId,
        volume.name,
        volume.sort,
      ]);
    }
    for (const chapter of template.chapters) {
      dbRun(
        `INSERT INTO novel_chapters (id, work_id, volume_id, title, content, word_count, status, sort, outline_note, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          chapter.id,
          template.workId,
          chapter.volumeId,
          chapter.title,
          chapter.content,
          chapter.wordCount,
          chapter.status,
          chapter.sort,
          chapter.outlineNote,
          now,
        ],
      );
    }
    for (const entity of template.entities) {
      dbRun(
        `INSERT INTO novel_entities (id, work_id, type, name, aliases, summary, content, fields, sort, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entity.id,
          template.workId,
          entity.type,
          entity.name,
          JSON.stringify(entity.aliases),
          entity.summary,
          entity.content,
          JSON.stringify(entity.fields),
          entity.sort,
          now,
          now,
        ],
      );
    }
    for (const link of template.links) {
      dbRun(
        `INSERT INTO novel_links (id, from_type, from_id, to_type, to_id, relation, note)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [link.id, link.fromType, link.fromId, link.toType, link.toId, link.relation, null],
      );
    }
    for (const category of template.settings) {
      dbRun(
        `INSERT INTO novel_setting_categories
           (id, work_id, name, color, kind, sort_order, note, sub_levels, carry_dir, sub_pattern)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          category.id,
          template.workId,
          category.name,
          category.color ?? DEFAULT_CATEGORY_COLOR,
          category.kind ?? "custom",
          category.sortOrder ?? 1,
          category.note ?? "",
          category.subLevels ?? 1,
          category.carryDir ?? "asc",
          category.subPattern ?? DEFAULT_SUB_PATTERN,
        ],
      );
      for (const level of category.levels) {
        dbRun(
          `INSERT INTO novel_setting_levels
             (id, category_id, name, rank, aliases, note, sub_levels, power,
              parent_id, seg_from, seg_to, sub_pattern)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
          [
            level.id,
            category.id,
            level.name,
            level.rank,
            JSON.stringify(level.aliases ?? []),
            level.note ?? "",
            level.subLevels ?? 1,
            level.power ?? null,
            typeof level.subPattern === "string" ? level.subPattern : "",
          ],
        );
      }
    }
    for (const note of template.notes) {
      dbRun(
        `INSERT INTO novel_notes (id, work_id, content, created_at, pinned, foreshadow_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [note.id, template.workId, note.content, now, note.pinned ? 1 : 0, note.foreshadowId],
      );
    }
    for (const entry of template.outlineEntries) {
      dbRun(
        `INSERT INTO novel_outline_entries (id, work_id, kind, volume_id, chapter_id, title, note, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.id,
          template.workId,
          entry.kind,
          entry.volumeId,
          entry.chapterId,
          entry.title,
          entry.note,
          entry.status,
          now,
        ],
      );
    }

    // ── 模板行囊（CharacterPack）：一份填满的范例，而不是空壳 ──
    // 主角直接绑到模板里的沈青梧，而模板第 9 条关联已把她的「当前境界」落在凝丹，
    // 所以打开行囊就能看到「行囊 ↔ 实体面板同源」这条链路是通的
    const pack = template.pack;
    dbRun(
      `INSERT INTO novel_pack_characters
         (id, work_id, name, avatar, is_protagonist, entity_id, realm_at, note, sort_order)
       VALUES (?, ?, ?, NULL, 1, ?, NULL, ?, 1)`,
      [pack.character.id, template.workId, pack.character.name, pack.character.entityId, pack.character.note],
    );
    for (const def of pack.attrDefs) {
      dbRun(
        `INSERT INTO novel_pack_attr_defs
           (id, work_id, key, name, group_name, unit, decimals, default_value, sort_order)
         VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
        [
          def.id,
          template.workId,
          def.name,
          def.groupName,
          def.unit,
          def.decimals,
          def.defaultValue,
          def.sortOrder,
        ],
      );
    }
    for (const value of pack.attrValues) {
      dbRun(
        `INSERT INTO novel_pack_attributes
           (id, character_id, def_id, base_value)
         VALUES (?, ?, ?, ?)`,
        [value.id, pack.character.id, value.defId, value.baseValue],
      );
    }
    for (const mapping of pack.mappings) {
      dbRun(
        `INSERT INTO novel_pack_mappings
           (id, character_id, source_attr_id, target_attr_id, rate, note, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          mapping.id,
          pack.character.id,
          mapping.sourceAttrId,
          mapping.targetAttrId,
          mapping.rate,
          mapping.note,
          mapping.sortOrder,
        ],
      );
    }
    for (const slot of pack.slots) {
      dbRun(
        `INSERT INTO novel_pack_slots
           (id, character_id, name, capacity, accepts, enabled, note, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          slot.id,
          pack.character.id,
          slot.name,
          slot.capacity,
          JSON.stringify(slot.accepts),
          slot.enabled ? 1 : 0,
          slot.note,
          slot.sortOrder,
        ],
      );
    }
    for (const group of pack.groups) {
      dbRun(
        `INSERT INTO novel_pack_groups
           (id, character_id, name, icon, can_equip, can_enable, prof_scheme_id, enabled, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          group.id,
          pack.character.id,
          group.name,
          group.icon,
          group.canEquip ? 1 : 0,
          group.canEnable ? 1 : 0,
          group.profSchemeId || null,
          group.enabled ? 1 : 0,
          group.sortOrder,
        ],
      );
    }
    for (const item of pack.items) {
      dbRun(
        `INSERT INTO novel_pack_items
           (id, character_id, name, category, qty, rarity, icon, desc, tags,
            equipped_slot_id, slot_index, group_id, source_chapter_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', ?, '[]', ?, ?, ?, NULL, ?)`,
        [
          item.id,
          pack.character.id,
          item.name,
          item.category,
          item.qty,
          item.rarity,
          item.desc,
          item.equippedSlotId || null,
          item.slotIndex,
          item.groupId || "",
          now,
        ],
      );
    }
    for (const skill of pack.skills) {
      dbRun(
        `INSERT INTO novel_pack_skills
           (id, character_id, name, desc, enabled, group_id, proficiency_raw, tags, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?)`,
        [
          skill.id,
          pack.character.id,
          skill.name,
          skill.desc,
          skill.enabled ? 1 : 0,
          skill.groupId || "",
          skill.proficiencyRaw,
          skill.sortOrder,
        ],
      );
    }
    for (const modifier of pack.modifiers) {
      dbRun(
        `INSERT INTO novel_pack_modifiers
           (id, owner_type, owner_id, nature, name, target_attr_id, op, value, value_unit,
            scale_by_proficiency, active, default_on, cost, cooldown, duration, target,
            trigger, condition, note, disabled, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          modifier.id,
          modifier.ownerType,
          modifier.ownerId,
          modifier.nature,
          modifier.name,
          modifier.targetAttrId || null,
          modifier.op,
          modifier.value,
          modifier.valueUnit || null,
          modifier.scaleByProficiency ? 1 : 0,
          modifier.active ? 1 : 0,
          modifier.defaultOn ? 1 : 0,
          modifier.cost || null,
          modifier.cooldown,
          modifier.duration || null,
          modifier.target || null,
          modifier.trigger || null,
          modifier.condition || null,
          modifier.note,
          modifier.disabled ? 1 : 0,
          modifier.sortOrder,
        ],
      );
    }
    for (const system of pack.unitSystems) {
      dbRun(
        `INSERT INTO novel_pack_unit_systems
           (id, character_id, name, kind, levels, config, is_default, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          system.id,
          pack.character.id,
          system.name,
          system.kind,
          JSON.stringify(system.levels),
          JSON.stringify(system.config),
          system.isDefault ? 1 : 0,
          system.sortOrder,
        ],
      );
    }
    for (const layout of pack.layouts) {
      dbRun(
        `INSERT INTO novel_pack_layouts (character_id, module_key, enabled, sort_order)
         VALUES (?, ?, ?, ?)`,
        [pack.character.id, layout.moduleKey, layout.enabled ? 1 : 0, layout.sortOrder],
      );
    }
  });
  apply();

  return {
    volumes: template.volumes.length,
    chapters: template.chapters.length,
    words: template.chapters.reduce((sum, chapter) => sum + chapter.wordCount, 0),
    entities: template.entities.length,
  };
}

// ── 一键重置为模板书籍（调试功能）：清库重播种，返回重置摘要 ──────────
export function registerNovelSeedHandlers(): void {
  ipcMain.handle("novel-editor-reset-template", () => seedTemplateBook());
}

