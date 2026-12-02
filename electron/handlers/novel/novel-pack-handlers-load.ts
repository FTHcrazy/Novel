/**
 * 行囊面板通道：全量装载 / 主角绑定 / 改名 / 轻量记账（novel-pack-load 等）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { PackRecordRow, PackDraftRow } from "./novel-pack-handlers-rows";
import type { PackItemDto, PackBundleDto, PackProtagonistDto } from "./novel-pack-handlers-dto";
import { RECORD_KEEP, createId, parseDraftDoc, readEntityName, toCharacterDto, toRecordDto, toDraftDto } from "./novel-pack-handlers-mappers";
import { readCharacterSnapshot, readLevelSystems, readGradeSystems, readRealmLink, ensureDefaultCategories, ensurePackCharacterRow } from "./novel-pack-handlers-read";
import { ipcMain } from "electron";
import { novelAll as dbAll, novelGet as dbGet, novelRun as dbRun } from "../../novel/novel-db";
import { log } from "../../core/logger";

export function registerNovelPackLoadHandlers(): void {
  // ── 全量装载 ──
  ipcMain.handle("novel-pack-load", (_event, workId: string): PackBundleDto => {
    const characterRow = ensurePackCharacterRow(workId);
    // 老角色（1.40.0 之前建的）没有分类行：装载时兜底播种一次
    ensureDefaultCategories(characterRow.id);

    const character = toCharacterDto(characterRow);
    const snapshot = readCharacterSnapshot(character.id);
    const records = (
      dbAll(
        "SELECT * FROM novel_pack_records WHERE character_id = ? ORDER BY taken_at DESC LIMIT ?",
        [character.id, RECORD_KEEP],
      ) as PackRecordRow[]
    ).map(toRecordDto);
    const draftRow = dbGet("SELECT * FROM novel_pack_drafts WHERE character_id = ?", [
      character.id,
    ]) as PackDraftRow | undefined;

    return {
      ...snapshot,
      records,
      draft: draftRow ? toDraftDto(draftRow) : null,
      levelSystems: readLevelSystems(workId),
      gradeSystems: readGradeSystems(workId),
      realmLink: readRealmLink(character.entityId),
    };
  });

  // ── 主角绑定（右侧要素栏「设为主角」与行囊面板「绑定实体」共用同一条通道） ──
  //
  // 「谁是主角」的唯一事实源就是 `novel_pack_characters.entity_id`：不另建表、
  // 不另加列（v1 行囊只承载一条主角，`is_protagonist` 已按多角色预留）。
  // 设为主角 = 把该角色实体绑成行囊主角；换一个即改写同一格；
  // 传空串即解除绑定（境界退回「仅在本面板内使用」）。
  ipcMain.handle("novel-pack-protagonist-get", (_event, workId: string): PackProtagonistDto | null => {
    // 读取不建行：作者可能压根没打开过行囊，此时右侧要素栏就不该有主角角标
    const row = dbGet(
      "SELECT id, entity_id FROM novel_pack_characters WHERE work_id = ? ORDER BY sort_order LIMIT 1",
      [workId],
    ) as { id: string; entity_id: string | null } | undefined;
    if (!row) return null;
    return { characterId: row.id, entityId: row.entity_id ?? "" };
  });

  ipcMain.handle(
    "novel-pack-protagonist-set",
    (_event, workId: string, entityId: string): boolean => {
      try {
        const row = ensurePackCharacterRow(workId);
        dbRun("UPDATE novel_pack_characters SET entity_id = ? WHERE id = ?", [
          entityId || null,
          row.id,
        ]);
        return true;
      } catch {
        return false;
      }
    },
  );

  /**
   * 改主角名（行囊头部的「改名」入口）。
   *
   * 名字的单一事实源是**要素库的实体**（见 `toCharacterDto` 的 displayName）：
   * 绑定了实体就改实体名，未绑定才改行囊自己那格。于是在行囊里改名 =
   * 在要素库改名，两处永远是同一个名字 —— 这正是用户要的「改任一处两边都变」。
   *
   * 为什么单开一条通道而不用现成的 `novel-entity-save`：那条要整份 DTO
   * （type / summary / content / fields / aliases…），行囊只拿得到名字，
   * 传个残缺 DTO 过去会把其余字段一起覆盖成空。窄通道只动 name 一列。
   *
   * 返回真实落点（实体名 / 行囊名），让调用方据此渲染，不靠本地猜测。
   */
  ipcMain.handle(
    "novel-pack-rename",
    (
      _event,
      workId: string,
      name: string,
    ): { ok: boolean; displayName: string; target: "entity" | "character" } => {
      const trimmed = name.trim();
      try {
        const row = ensurePackCharacterRow(workId);
        if (!trimmed) {
          const fallback = readEntityName(row.entity_id ?? "") || row.name;
          return { ok: false, displayName: fallback, target: "character" };
        }
        const entityId = row.entity_id ?? "";
        if (entityId) {
          // 绑定了实体：改实体名（行囊那格不动，它已经不再被显示了）
          dbRun("UPDATE novel_entities SET name = ?, updated_at = ? WHERE id = ?", [
            trimmed,
            Date.now(),
            entityId,
          ]);
          return { ok: true, displayName: trimmed, target: "entity" };
        }
        dbRun("UPDATE novel_pack_characters SET name = ? WHERE id = ?", [trimmed, row.id]);
        return { ok: true, displayName: trimmed, target: "character" };
      } catch {
        return { ok: false, displayName: "", target: "character" };
      }
    },
  );

  // ── 快速记账（REQ-027）：正文选区 → 记入背包 ──
  //
  // 这是**面板没挂载时**的落库路径（面板开着时由渲染层直接改内存文档，见
  // `registerPackQuickAdd`）。两件事必须一起做，否则是纯静默的数据丢失：
  //
  // ① 草稿优先于正式行（`applyBundle` 的合并顺序），所以**有草稿就并入草稿**。
  //    若只往正式表插一行而草稿里还留着改动前那份快照，下次打开面板时草稿整个
  //    盖上来 —— 刚记下的物品凭空消失，没有任何报错。
  // ② 草稿不存在时才直插正式表，并把 `source_chapter_id` 带上（记账的价值有一半
  //    在「这东西是哪一章捡的」）。
  ipcMain.handle(
    "novel-pack-quick-add",
    (
      _event,
      workId: string,
      name: string,
      chapterId: string,
      category: string,
    ): { id: string; characterId: string } | null => {
      const trimmed = (name ?? "").trim();
      if (!workId || !trimmed) return null;
      try {
        const character = ensurePackCharacterRow(workId);
        const now = Date.now();
        const item: PackItemDto = {
          id: createId("pi"),
          characterId: character.id,
          name: trimmed,
          category: category || "杂物",
          qty: 1,
          rarity: "common",
          icon: "",
          desc: "",
          tags: [],
          equippedSlotId: "",
          slotIndex: null,
          groupId: "",
          gradeId: "",
          sourceChapterId: chapterId || "",
          updatedAt: now,
        };

        const draftRow = dbGet(
          "SELECT * FROM novel_pack_drafts WHERE character_id = ?",
          [character.id],
        ) as PackDraftRow | undefined;
        const draft = draftRow ? parseDraftDoc(draftRow.payload) : null;

        if (draft) {
          draft.items = Array.isArray(draft.items) ? draft.items : [];
          draft.items.push(item);
          dbRun(
            `UPDATE novel_pack_drafts
               SET payload = ?, dirty_count = dirty_count + 1, updated_at = ?
             WHERE character_id = ?`,
            [JSON.stringify(draft), now, character.id],
          );
        } else {
          dbRun(
            `INSERT INTO novel_pack_items
               (id, character_id, name, category, qty, rarity, icon, desc, tags,
                equipped_slot_id, slot_index, source_chapter_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              item.id,
              item.characterId,
              item.name,
              item.category,
              item.qty,
              item.rarity,
              item.icon,
              item.desc,
              JSON.stringify(item.tags),
              null,
              null,
              item.sourceChapterId || null,
              item.updatedAt,
            ],
          );
        }
        return { id: item.id, characterId: character.id };
      } catch (error) {
        log("error", "novel", "novel-pack-quick-add", "记账失败", {
          reason: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    },
  );

}

