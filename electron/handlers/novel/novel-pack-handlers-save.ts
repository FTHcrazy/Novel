/**
 * 行囊整文档事务保存与草稿 / 盘点（novel-pack-save / draft-* / record-list）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { PackRecordRow } from "./novel-pack-handlers-rows";
import type { PackRecordDto, PackSavePayloadDto } from "./novel-pack-handlers-dto";
import { RECORD_KEEP, createId, toInt, upsertRealmLinkRow, toRecordDto } from "./novel-pack-handlers-mappers";
import { readCharacterSnapshot, readRealmLink } from "./novel-pack-handlers-read";
import { ipcMain } from "electron";
import { novelAll as dbAll, novelRun as dbRun, getNovelDb as getDb, isNovelDbReady } from "../../novel/novel-db";
import { log } from "../../core/logger";

export function registerNovelPackSaveHandlers(): void {
  // ── 整文档事务保存（写前先落回退点，成功后清草稿） ──
  ipcMain.handle("novel-pack-save", (_event, payload: PackSavePayloadDto): boolean => {
    const characterId = payload.character.id;
    if (!characterId) return false;
    // 库未就绪（未登录 / 正在退出 / 已关闭）必须**优雅拒绝**而不是抛错：
    // getDb() 在 try 块外抛「尚未初始化 novel 数据」会变成渲染层无法理解的
    // 异常（退出瞬间曾因此刷屏）。返回 false 让渲染层走它自己的失败分支
    // —— 草稿还在主进程表里，数据不会丢。
    if (!isNovelDbReady()) {
      log("warn", "novel", "novel-pack-save", "novel.db 未就绪（未登录或正在退出），拒绝保存");
      return false;
    }
    const db = getDb();
    const now = Date.now();

    // ① 写前快照：这是「撤销到上次保存」的回退点（REQ-042）。
    // P2-15：挪到写事务**外** —— 它是约 13 条 SELECT 的纯读，放在事务里
    // 会拉长持锁时间（事务内的写全部排在它后面）；它本来就是事务内
    // 第一条语句，之前没有任何写，挪出去语义完全等价。
    const before = readCharacterSnapshot(characterId);

    const apply = db.transaction(() => {
      const hasData =
        before.attrDefs.length > 0 ||
        before.attributes.length > 0 ||
        before.mappings.length > 0 ||
        before.slots.length > 0 ||
        before.groups.length > 0 ||
        before.items.length > 0 ||
        before.skills.length > 0 ||
        before.unitSystems.length > 0;
      if (hasData) {
        /**
         * 额外把**当时的境界关联行**一并存进 payload（REQ-029）。
         *
         * 境界的真实值住在 `novel_links`（主角绑定了实体时），而它不随行囊文档走，
         * 记录里的 `character.realm_at` 在绑定状态下是空的 —— 不存这一格，
         * 「本章初」的境界就永久丢了，「与本章初对比」会永远少掉
         * 「境界 筑基六层 → 筑基七层」这一行。
         *
         * 这里只**搬数据**、不解释数据：关联行原样存，解析与小层换算仍归渲染层的
         * `pack-realm.ts`（在 main 里重写一遍就是第二个真相源）。
         */
        const beforeRealmLink = before.character
          ? readRealmLink(before.character.entityId)
          : null;
        dbRun(
          `INSERT INTO novel_pack_records (id, character_id, chapter_id, taken_at, reason, payload)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [
            createId("pr"),
            characterId,
            payload.chapterId || null,
            now,
            payload.reason || "改动前自动存档",
            JSON.stringify({ ...before, realmLink: beforeRealmLink }),
          ],
        );
        dbRun(
          `DELETE FROM novel_pack_records WHERE character_id = ? AND id IN (
             SELECT id FROM novel_pack_records WHERE character_id = ?
             ORDER BY taken_at DESC LIMIT -1 OFFSET ?
           )`,
          [characterId, characterId, RECORD_KEEP],
        );
      }

      // ② 整体替换（任一语句抛错 → better-sqlite3 自动回滚整事务，不留中间态）

      // ⚠️ 顺序是硬约束：**加成必须先于它的宿主删**。
      // `novel_pack_modifiers` 是多态表（只有 owner_type/owner_id，没有 character_id），
      // 只能靠子查询从 items/skills 反查归属。若先把 items/skills 删掉，反查子查询
      // 立刻变成空集 → 一条加成也删不掉 → 紧接着重新插入同 id 就撞主键：
      //   `UNIQUE constraint failed: novel_pack_modifiers.id`
      // 而整个保存是一个事务，抛错即整体回滚 → 用户侧表现为「行囊存不上」。
      // 用模板行囊（固定 id `tpl-pm-*`）时必现，因为 id 每次保存都完全一样。
      dbRun(
        `DELETE FROM novel_pack_modifiers
          WHERE (owner_type = 'item'   AND owner_id IN (SELECT id FROM novel_pack_items  WHERE character_id = ?))
             OR (owner_type = 'skill'  AND owner_id IN (SELECT id FROM novel_pack_skills WHERE character_id = ?))
             OR (owner_type = 'status' AND owner_id = ?)`,
        [characterId, characterId, characterId],
      );
      // 顺手清孤儿：宿主已经不存在的加成。历史上正因为上面那段顺序写反而残留下来，
      // 它们既不显示也不参与汇总，只会越攒越多、并在将来某次 id 复用时突然报主键冲突。
      // 限定 item / skill 两类（status 的 owner_id 就是 character_id，不参与本清理）。
      dbRun(
        `DELETE FROM novel_pack_modifiers
          WHERE (owner_type = 'item'  AND owner_id NOT IN (SELECT id FROM novel_pack_items))
             OR (owner_type = 'skill' AND owner_id NOT IN (SELECT id FROM novel_pack_skills))`,
      );

      // 属性定义按作品整体替换（v1 一书一主角；多角色时需改为「以 payload 里的
      // defs 为准做增量」，当前结构下整体替换最直白也最少出错的路径）
      dbRun("DELETE FROM novel_pack_attr_defs WHERE work_id = ?", [payload.character.workId]);
      for (const table of [
        "novel_pack_attributes",
        "novel_pack_mappings",
        "novel_pack_slots",
        "novel_pack_groups",
        "novel_pack_categories",
        "novel_pack_items",
        "novel_pack_skills",
        "novel_pack_unit_systems",
        "novel_pack_layouts",
        "novel_pack_presets",
      ]) {
        dbRun(`DELETE FROM ${table} WHERE character_id = ?`, [characterId]);
      }

      const c = payload.character;
      // ⚠️ 保存**不回写 `entity_id`**：主角绑定是跨模块共享的一格数据，写入口
      // 唯一（`novel-pack-protagonist-set`）。若让整文档保存也参与写它，草稿里
      // 那份可能已经过期的快照就会在保存时把右侧栏刚设的主角覆盖掉——
      // 「行囊里显示未指定、右侧卡上却戴着皇冠」正是这么来的。
      dbRun(
        `INSERT INTO novel_pack_characters
           (id, work_id, name, avatar, is_protagonist, entity_id, realm_at, note, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           work_id = excluded.work_id, name = excluded.name, avatar = excluded.avatar,
           is_protagonist = excluded.is_protagonist,
           realm_at = excluded.realm_at, note = excluded.note,
           sort_order = excluded.sort_order`,
        [
          c.id,
          c.workId,
          c.name ?? "主角",
          c.avatar || null,
          toInt(c.isProtagonist),
          c.entityId || null,
          c.realmAt || null,
          c.note ?? "",
          c.sortOrder ?? 1,
        ],
      );

      const attrDefStmt = db.prepare(
        `INSERT INTO novel_pack_attr_defs
           (id, work_id, key, name, group_name, unit, decimals, default_value, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const d of payload.attrDefs) {
        // 每一格都兜底：better-sqlite3 对 undefined 绑定直接抛错 → 整事务回滚，
        // 用户侧只有一句「保存失败」。草稿是跨版本 JSON，任何一个字段缺省
        // 都不该让整份文档存不进去（历史报障「使用属性模板后保存失败」）。
        attrDefStmt.run(
          d.id,
          payload.character.workId,
          d.key || null,
          d.name ?? "",
          d.groupName ?? "基础属性",
          d.unit ?? "",
          d.decimals ?? 0,
          d.defaultValue ?? 0,
          d.sortOrder ?? 0,
        );
      }

      // 数值行 id 恒等于 defId（一角色一属性至多一行）—— 渲染层组合视图时
      // 直接以 defId 为行身份，效果 / 映射引用的也是 defId，三方同键不分叉
      const attrStmt = db.prepare(
        `INSERT INTO novel_pack_attributes
           (id, character_id, def_id, base_value, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const a of payload.attributes) {
        attrStmt.run(a.id, characterId, a.defId, a.baseValue ?? 0, a.updatedAt || 0);
      }

      const mappingStmt = db.prepare(
        `INSERT INTO novel_pack_mappings
           (id, character_id, source_attr_id, target_attr_id, rate, note, sort_order, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const m of payload.mappings ?? []) {
        mappingStmt.run(
          m.id,
          characterId,
          m.sourceAttrId ?? "",
          m.targetAttrId ?? "",
          m.rate || 0,
          m.note ?? "",
          m.sortOrder ?? 0,
          m.updatedAt || 0,
        );
      }

      const slotStmt = db.prepare(
        `INSERT INTO novel_pack_slots
           (id, character_id, name, capacity, accepts, enabled, note, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const s of payload.slots) {
        slotStmt.run(
          s.id,
          characterId,
          s.name ?? "",
          s.capacity ?? 1,
          JSON.stringify(s.accepts ?? []),
          toInt(s.enabled),
          s.note ?? "",
          s.sortOrder ?? 0,
        );
      }

      const groupStmt = db.prepare(
        `INSERT INTO novel_pack_groups
           (id, character_id, name, icon, can_equip, can_enable, prof_scheme_id, enabled, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const g of payload.groups ?? []) {
        groupStmt.run(
          g.id,
          characterId,
          g.name ?? "",
          g.icon ?? "",
          toInt(g.canEquip),
          toInt(g.canEnable),
          g.profSchemeId || null,
          toInt(g.enabled),
          g.sortOrder ?? 0,
        );
      }

      const categoryStmt = db.prepare(
        `INSERT INTO novel_pack_categories
           (id, character_id, name, system_id, sort_order)
         VALUES (?, ?, ?, ?, ?)`,
      );
      for (const cat of payload.categories ?? []) {
        categoryStmt.run(
          cat.id,
          characterId,
          cat.name ?? "",
          cat.systemId ?? "",
          cat.sortOrder ?? 0,
        );
      }

      const itemStmt = db.prepare(
        `INSERT INTO novel_pack_items
           (id, character_id, name, category, qty, rarity, icon, desc, tags,
            equipped_slot_id, slot_index, group_id, grade_id, source_chapter_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const i of payload.items) {
        itemStmt.run(
          i.id,
          characterId,
          i.name ?? "",
          i.category ?? "misc",
          i.qty ?? 1,
          i.rarity ?? "common",
          i.icon ?? "",
          i.desc ?? "",
          JSON.stringify(i.tags ?? []),
          i.equippedSlotId || null,
          i.slotIndex ?? null,
          i.groupId || "",
          i.gradeId || "",
          i.sourceChapterId || null,
          i.updatedAt || now,
        );
      }

      const skillStmt = db.prepare(
        `INSERT INTO novel_pack_skills
           (id, character_id, name, desc, enabled, group_id, proficiency_raw, grade_id, tags, sort_order, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const s of payload.skills) {
        skillStmt.run(
          s.id,
          characterId,
          s.name ?? "",
          s.desc ?? "",
          toInt(s.enabled),
          s.groupId || "",
          s.proficiencyRaw ?? 0,
          s.gradeId || "",
          JSON.stringify(s.tags ?? []),
          s.sortOrder ?? 0,
          s.updatedAt || 0,
        );
      }

      const modStmt = db.prepare(
        `INSERT INTO novel_pack_modifiers
           (id, owner_type, owner_id, nature, name, target_attr_id, op, value, value_unit,
            scale_by_proficiency, active, default_on, cost, cooldown, duration, rounds_left,
            target, trigger, condition, note, disabled, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const m of payload.modifiers) {
        modStmt.run(
          m.id,
          m.ownerType,
          m.ownerId,
          m.nature,
          m.name ?? "",
          m.targetAttrId || null,
          m.op,
          m.value ?? 0,
          m.valueUnit || null,
          toInt(m.scaleByProficiency),
          toInt(m.active),
          toInt(m.defaultOn),
          m.cost || null,
          m.cooldown ?? null,
          m.duration || null,
          m.roundsLeft ?? null,
          m.target || null,
          m.trigger || null,
          m.condition || null,
          m.note ?? "",
          toInt(m.disabled),
          m.sortOrder ?? 0,
        );
      }

      const unitStmt = db.prepare(
        `INSERT INTO novel_pack_unit_systems
           (id, character_id, name, kind, levels, config, is_default, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const u of payload.unitSystems) {
        unitStmt.run(
          u.id,
          characterId,
          u.name ?? "",
          u.kind,
          u.levels ?? "[]",
          u.config ?? "{}",
          toInt(u.isDefault),
          u.sortOrder ?? 0,
        );
      }

      const layoutStmt = db.prepare(
        `INSERT INTO novel_pack_layouts (character_id, module_key, enabled, sort_order)
         VALUES (?, ?, ?, ?)`,
      );
      for (const l of payload.layouts) {
        layoutStmt.run(characterId, l.moduleKey, toInt(l.enabled), l.sortOrder ?? 0);
      }

      const presetStmt = db.prepare(
        `INSERT INTO novel_pack_presets
           (id, character_id, name, payload, note, sort_order, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const p of payload.presets ?? []) {
        presetStmt.run(
          p.id,
          characterId,
          p.name ?? "",
          p.payload ?? "[]",
          p.note ?? "",
          p.sortOrder ?? 0,
          p.updatedAt || 0,
        );
      }

      // ③ 境界关联行（novel_links）—— 与文档同事务写入。
      // ⚠️ 顺序与原子性是硬要求：境界真实值住在 novel_links，早期实现把它拆成
      // 「文档事务提交后再单独 novel-link-set」，两步之间失败即半保存态。
      // 放在同一事务里，任一语句抛错 → better-sqlite3 整体回滚，渲染层拿到的
      // false 才是真的「什么都没写」。
      if (payload.realmLink) {
        upsertRealmLinkRow(payload.realmLink);
      }

      // ③' 盘点台账区段整写（1.42.0，spec v1.3）：一角色一行、JSON 整存。
      // 空段也重整（先删后插）—— 保存的语义是「以当前文档为准」，作者清空台账
      // 后保存，库里就不该残留旧区段。
      dbRun("DELETE FROM novel_pack_quickcard WHERE character_id = ?", [characterId]);
      const qc = payload.quickcard;
      if (qc && (qc.resources.length > 0 || qc.logs.length > 0 || qc.fields.length > 0)) {
        dbRun(
          "INSERT INTO novel_pack_quickcard (character_id, payload) VALUES (?, ?)",
          [
            characterId,
            JSON.stringify({
              resources: qc.resources ?? [],
              logs: qc.logs ?? [],
              fields: qc.fields ?? [],
            }),
          ],
        );
      }

      // ④ 提交成功 → 清空草稿（草稿只承载未提交中间态）
      dbRun("DELETE FROM novel_pack_drafts WHERE character_id = ?", [characterId]);
    });

    try {
      apply();
      return true;
    } catch (error) {
      log("error", "novel", "novel-pack-save", "事务失败，已整体回滚", {
        reason: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  });

  // ── 草稿（跨窗口一份；编辑防抖写入，崩溃不丢 §8.6.2） ──
  ipcMain.handle(
    "novel-pack-draft-set",
    (_event, characterId: string, payload: string, dirtyCount: number): boolean => {
      if (!characterId) return false;
      dbRun(
        `INSERT INTO novel_pack_drafts (character_id, payload, dirty_count, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(character_id) DO UPDATE SET
           payload = excluded.payload, dirty_count = excluded.dirty_count,
           updated_at = excluded.updated_at`,
        [characterId, payload, dirtyCount, Date.now()],
      );
      return true;
    },
  );

  ipcMain.handle("novel-pack-draft-clear", (_event, characterId: string): boolean => {
    dbRun("DELETE FROM novel_pack_drafts WHERE character_id = ?", [characterId]);
    return true;
  });

  ipcMain.handle(
    "novel-pack-record-list",
    (_event, characterId: string, limit = RECORD_KEEP): PackRecordDto[] =>
      (
        dbAll(
          "SELECT * FROM novel_pack_records WHERE character_id = ? ORDER BY taken_at DESC LIMIT ?",
          [characterId, limit],
        ) as PackRecordRow[]
      ).map(toRecordDto),
  );

  // ── 境界幂等写入（§9.7.3：避免前端自行判断 add 还是 remove） ──
  ipcMain.handle(
    "novel-link-set",
    (
      _event,
      link: {
        id: string;
        fromType: string;
        fromId: string;
        toType: string;
        toId: string;
        relation: string;
        note?: string;
      },
    ): boolean => {
      if (!link.fromId || !link.toId || !link.relation) return false;
      const db = getDb();
      const apply = db.transaction(() => {
        // 同一 (来源, 目标类型, 关系) 只保留一行：先清后插即幂等
        // （与 `novel-pack-save` 内联写入共用同一实现，禁各写一份）
        upsertRealmLinkRow({
          id: link.id,
          fromType: link.fromType,
          fromId: link.fromId,
          toType: link.toType,
          toId: link.toId,
          relation: link.relation,
          note: link.note ?? "",
        });
      });
      try {
        apply();
        return true;
      } catch (error) {
        log("error", "novel", "novel-link-set", "失败", {
          reason: error instanceof Error ? error.message : String(error),
        });
        return false;
      }
    },
  );
}

