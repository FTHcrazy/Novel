/**
 * 作品管理（新建 / 重命名 / 题材 / 封面 / 软删与级联 / 正文与元数据批量读取）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { NovelVolumeRow, NovelChapterRow, NovelWorkDto } from "./novel-handlers-shared";
import { normalizeGenre, COVER_MAX_WIDTH, COVER_JPEG_QUALITY, PACK_CHILD_TABLES, PACK_WORK_TABLES, toChapterDto, runInChunks, broadcastTrashChanged, createId } from "./novel-handlers-shared";
import { ipcMain, dialog, nativeImage } from "electron";
import { novelAll as dbAll, novelGet as dbGet, novelRun as dbRun, getNovelDb as getDb, isNovelDbReady } from "../../novel/novel-db";
import { log } from "../../core/logger";

export function registerNovelWorkHandlers(): void {
  const requireReady = (): boolean => {
    if (isNovelDbReady()) return true;
    log("warn", "novel", "novel-work", "novel.db 未就绪（未登录或正在退出），本次读写跳过");
    return false;
  };

  // ── 作品管理（R29） ──

  // 新建作品（id 由渲染层生成，与卷 / 章一致）
  ipcMain.handle("novel-work-add", (_event, work: NovelWorkDto) => {
    const name = work.name.trim();
    if (!name) return false;
    dbRun(
      "INSERT INTO novel_works (id, name, created_at, genre) VALUES (?, ?, ?, ?)",
      [work.id, name, work.createdAt, normalizeGenre(work.genre)],
    );
    return true;
  });

  // 作品重命名（空名不落）
  ipcMain.handle("novel-work-rename", (_event, id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return false;
    return dbRun("UPDATE novel_works SET name = ? WHERE id = ?", [trimmed, id]).changes > 0;
  });

  // 设置作品题材（传空即清空）：建书时允许跳过，之后随时可补
  ipcMain.handle("novel-work-set-genre", (_event, id: string, genre: string | null) => {
    if (!id) return false;
    return (
      dbRun("UPDATE novel_works SET genre = ? WHERE id = ?", [
        normalizeGenre(genre),
        id,
      ]).changes > 0
    );
  });

  /**
   * 导入作品封面（2.56.0）：选图 → 压缩 → 落库，返回可直接塞进 `<img src>` 的 data URL。
   *
   * 三个决定，改之前先看：
   * ① **压缩放主进程**：原图动辄 2~5MB，整份过 IPC 到渲染层再 canvas 缩放，等于
   *    为了变小先把它变大一次；`nativeImage` 在进程内解码 → `resize` → `toJPEG`，
   *    只把 20KB 左右的成品交出去。
   * ② **存 data URL 而不是文件路径**：封面图原本散落在用户任何目录里，只存路径的话
   *    换机器 / 删原图 / 备份恢复到另一台，书架上就只剩裂图。整串存进 novel_works.cover
   *    后，一键备份（整库文件拷贝）天然把它带走。
   * ③ **只缩不放**：宽高都不足 320 的小图保持原样，放大只会糊。
   *
   * 取消选图返回 null（调用方据此不提示「导入失败」）；图片解不出像素时抛错，
   * 由渲染层提示重选 —— 静默成功会让作者以为封面已经改好了。
   */
  ipcMain.handle("novel-work-cover", async (_event, id: string): Promise<string | null> => {
    if (!id) throw new Error("缺少作品 id");
    const result = await dialog.showOpenDialog({
      title: "选择图书封面",
      properties: ["openFile"],
      filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }],
    });
    if (result.canceled || result.filePaths.length === 0) return null;

    const image = nativeImage.createFromPath(result.filePaths[0]);
    if (image.isEmpty()) throw new Error("这张图片读不出来，换一张试试");

    // 等比缩到封面档：书架网格里的封面最大也就 ~160px 宽，320 足够 2x 屏
    const { width } = image.getSize();
    const scaled = width > COVER_MAX_WIDTH
      ? image.resize({ width: COVER_MAX_WIDTH, quality: "good" })
      : image;
    const dataUrl = `data:image/jpeg;base64,${scaled.toJPEG(COVER_JPEG_QUALITY).toString("base64")}`;

    dbRun("UPDATE novel_works SET cover = ? WHERE id = ?", [dataUrl, id]);
    return dataUrl;
  });

  /**
   * 单部作品的卷章正文（2.56.0：书架「导出当前作品」用）。
   *
   * 为什么不复用 `novel-editor-load(true)`：那条通道会连带把要素 / 设定 / 行囊 /
   * 灵感一起拉过来，只为导出一本书要多走几 MB 的无用数据。这里只给导出真正需要的
   * 「卷 + 章（含正文）」两列。
   *
   * 回收站里的卷章同样过滤掉 —— 已删的章节不该出现在导出稿里。
   */
  ipcMain.handle("novel-work-content", (_event, workId: string) => {
    const volumes = (
      dbAll(
        "SELECT * FROM novel_volumes WHERE work_id = ? AND deleted_at IS NULL ORDER BY sort",
        [workId],
      ) as NovelVolumeRow[]
    ).map((row) => ({ id: row.id, workId: row.work_id, name: row.name, sort: row.sort }));
    const chapters = (
      dbAll(
        "SELECT * FROM novel_chapters WHERE work_id = ? AND deleted_at IS NULL",
        [workId],
      ) as NovelChapterRow[]
    ).map((row) => toChapterDto(row, true));
    return { volumes, chapters };
  });

  // 单章正文（正文懒加载：当前章 / 相邻章预取用）。只取 content 一列，避免
  // SELECT * 白读元数据。章节不存在或已进回收站返回 null（渲染层按「无正文」处理）。
  ipcMain.handle("novel-chapter-content", (_event, chapterId: string) => {
    if (!requireReady()) return null;
    const row = dbGet(
      "SELECT content FROM novel_chapters WHERE id = ? AND deleted_at IS NULL",
      [chapterId],
    ) as { content?: string } | undefined;
    return row?.content ?? null;
  });

  // 批量章节正文（正文懒加载：搜索 / 导出 / 全书扫描等低频功能触发时一次性回填）。
  // 用 IN 集合查询而非逐条 prepare：长篇上千章时逐条查询要 prepare 上千次。
  // 返回 Record<chapterId, content>，缺的键 = 章节不存在或已删除（渲染层跳过即可）。
  ipcMain.handle("novel-chapters-content", (_event, chapterIds: string[]) => {
    if (!requireReady()) return {};
    if (!Array.isArray(chapterIds) || chapterIds.length === 0) return {};
    const ids = chapterIds.filter((id) => typeof id === "string" && id);
    if (ids.length === 0) return {};
    // 分批跑：全书 2000 章一次回填时占位符会撞 SQLite 变量上限直接抛错
    const rows = runInChunks(ids, (chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      return dbAll(
        `SELECT id, content FROM novel_chapters WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
        chunk,
      ) as Array<{ id: string; content: string }>;
    });
    const result: Record<string, string> = {};
    for (const row of rows) result[row.id] = row.content;
    return result;
  });

  // 批量章节元数据（行囊流水章节列用）：id → 标题 + 全书序号，不碰正文。
  // 序号口径与章节树一致：卷按 sort 升序、卷内章按 sort 升序，全书累加编号。
  // workId 从首个请求章节反查（行囊一次请求只会来自同一部作品）；已删章节
  // 不出现在结果里，渲染层以「缺键 = 已删 / 不存在」处理。
  ipcMain.handle("novel-chapters-meta", (_event, chapterIds: string[]) => {
    if (!requireReady()) return {};
    if (!Array.isArray(chapterIds) || chapterIds.length === 0) return {};
    const ids = [...new Set(chapterIds.filter((id) => typeof id === "string" && id))];
    if (ids.length === 0) return {};
    const first = dbGet("SELECT work_id FROM novel_chapters WHERE id = ?", [
      ids[0],
    ]) as { work_id?: string } | undefined;
    if (!first?.work_id) return {};
    const volumes = dbAll(
      "SELECT id FROM novel_volumes WHERE work_id = ? AND deleted_at IS NULL ORDER BY sort",
      [first.work_id],
    ) as Array<{ id: string }>;
    const volumeOrder = new Map(volumes.map((volume, index) => [volume.id, index]));
    const chapters = dbAll(
      "SELECT id, title, volume_id, sort FROM novel_chapters WHERE work_id = ? AND deleted_at IS NULL",
      [first.work_id],
    ) as Array<{ id: string; title: string; volume_id: string; sort: number }>;
    chapters.sort(
      (a, b) =>
        (volumeOrder.get(a.volume_id) ?? 0) - (volumeOrder.get(b.volume_id) ?? 0) ||
        a.sort - b.sort,
    );
    const wanted = new Set(ids);
    const result: Record<string, { title: string; number: number }> = {};
    chapters.forEach((row, index) => {
      if (wanted.has(row.id)) result[row.id] = { title: row.title, number: index + 1 };
    });
    return result;
  });


  // 删除作品：卷章快照 / 要素关联 / 灵感伏笔 / 等级体系 / 行囊级联清理，单事务
  ipcMain.handle("novel-work-delete", (_event, id: string) => {
    const db = getDb();
    const apply = db.transaction(() => {
      // ⚠️ 全部走集合删除（子查询 IN），不要在 JS 里逐行循环：
      // 长篇上千章 / 上百要素时逐条 DELETE 要重新 prepare 上千次，
      // 实测是「删一部书卡几秒」的来源。级联顺序仍然是从叶到根。
      dbRun(
        `DELETE FROM novel_snapshots
          WHERE chapter_id IN (SELECT id FROM novel_chapters WHERE work_id = ?)`,
        [id],
      );
      dbRun("DELETE FROM novel_chapters WHERE work_id = ?", [id]);
      dbRun("DELETE FROM novel_volumes WHERE work_id = ?", [id]);
      dbRun("DELETE FROM novel_notes WHERE work_id = ?", [id]);
      dbRun("DELETE FROM novel_outline_entries WHERE work_id = ?", [id]);

      // links 的两端都可能指向要素：先删关联，再删要素本身
      dbRun(
        `DELETE FROM novel_links
          WHERE from_id IN (SELECT id FROM novel_entities WHERE work_id = ?)
             OR to_id IN (SELECT id FROM novel_entities WHERE work_id = ?)`,
        [id, id],
      );
      dbRun("DELETE FROM novel_entities WHERE work_id = ?", [id]);

      // 设定：先摘「当前境界」关联，再删等级项，最后删分类。
      // to_type='level' 现在指向 novel_setting_levels.id，级联口径与旧等级表一致。
      dbRun(
        `DELETE FROM novel_links
          WHERE to_type = 'level'
            AND to_id IN (
              SELECT id FROM novel_setting_levels
               WHERE category_id IN (SELECT id FROM novel_setting_categories WHERE work_id = ?)
            )`,
        [id],
      );
      dbRun(
        `DELETE FROM novel_setting_levels
          WHERE category_id IN (SELECT id FROM novel_setting_categories WHERE work_id = ?)`,
        [id],
      );
      dbRun("DELETE FROM novel_setting_categories WHERE work_id = ?", [id]);

      // 行囊（CharacterPack）：漏掉这一整棵会留下永远查不到也删不掉的孤儿 ——
      // pack 角色只按作品内部拖拽 narrative 访问，作品没了就再无任何入口。
      // 顺序同 pack-save：多态表 modifiers 靠子查询从宿主反查归属，
      // 必须先于 items / skills 删除，否则子查询变空集、一条都删不掉。
      // 多态加成表的三条删除（status 直挂角色、item / skill 反查宿主）
      // 必须整体先于 items / skills 删除：子查询一旦变空集就一条都删不掉
      dbRun(
        `DELETE FROM novel_pack_modifiers
          WHERE owner_type = 'status'
            AND owner_id IN (SELECT id FROM novel_pack_characters WHERE work_id = ?)`,
        [id],
      );
      dbRun(
        `DELETE FROM novel_pack_modifiers
          WHERE owner_type = 'item'
            AND owner_id IN (
              SELECT id FROM novel_pack_items
               WHERE character_id IN (SELECT id FROM novel_pack_characters WHERE work_id = ?)
            )`,
        [id],
      );
      dbRun(
        `DELETE FROM novel_pack_modifiers
          WHERE owner_type = 'skill'
            AND owner_id IN (
              SELECT id FROM novel_pack_skills
               WHERE character_id IN (SELECT id FROM novel_pack_characters WHERE work_id = ?)
            )`,
        [id],
      );
      for (const table of PACK_CHILD_TABLES) {
        dbRun(
          `DELETE FROM ${table}
            WHERE character_id IN (SELECT id FROM novel_pack_characters WHERE work_id = ?)`,
          [id],
        );
      }
      // 作品级表按 work_id 删（见 PACK_WORK_TABLES 的注释）
      for (const table of PACK_WORK_TABLES) {
        dbRun(`DELETE FROM ${table} WHERE work_id = ?`, [id]);
      }
      dbRun("DELETE FROM novel_pack_characters WHERE work_id = ?", [id]);

      // 关系图画布记忆（R27 / S2）：键 = `novel_rel_graph_v1:<workId>:<graphId>`。
      // 按前缀删，一本书一张图（将来多视图也不用改这里）。位置固定在行囊级联
      // 之后、作品行之前 —— 此时 work_id 仍可用，且不与 pack 的多态子查询抢顺序。
      dbRun("DELETE FROM novel_config WHERE key LIKE ?", [`novel_rel_graph_v1:${id}:%`]);

      // 大纲工作台（outline-plan-spec v7.1）：该作品的大纲整套物理删除。
      // casts 先于 events（引用 event_id，子查询反查 project 归属）；
      // 与上面 pack 多态表同一口径：子查询变空集就一条都删不掉。
      dbRun(
        `DELETE FROM novel_outline_casts
          WHERE event_id IN (SELECT id FROM novel_outline_events WHERE project_id IN (
            SELECT id FROM novel_outline_projects WHERE work_id = ?))`,
        [id],
      );
      dbRun(
        `DELETE FROM novel_outline_events
          WHERE project_id IN (SELECT id FROM novel_outline_projects WHERE work_id = ?)`,
        [id],
      );
      dbRun(
        `DELETE FROM novel_outline_lanes
          WHERE project_id IN (SELECT id FROM novel_outline_projects WHERE work_id = ?)`,
        [id],
      );
      dbRun(
        `DELETE FROM novel_outline_entities
          WHERE project_id IN (SELECT id FROM novel_outline_projects WHERE work_id = ?)`,
        [id],
      );
      dbRun(
        `DELETE FROM novel_outline_zones
          WHERE project_id IN (SELECT id FROM novel_outline_projects WHERE work_id = ?)`,
        [id],
      );
      dbRun(
        `DELETE FROM novel_outline_eras
          WHERE project_id IN (SELECT id FROM novel_outline_projects WHERE work_id = ?)`,
        [id],
      );
      dbRun("DELETE FROM novel_outline_projects WHERE work_id = ?", [id]);

      // 作品行本身也要删：漏掉会导致「删光后 reload 复活全部作品名」
      dbRun("DELETE FROM novel_works WHERE id = ?", [id]);
    });
    apply();
    // 编辑器常驻挂载，重开同书不重载 bundle：广播让内存态跟库对齐
    // （回收站「彻底删除」入口在书架侧，编辑器无从感知这次删除）
    broadcastTrashChanged();
    return true;
  });

  /*
   * 删除章节 = 移入回收站（软删除，2.4.0）。
   *
   * 只打 deleted_at / deleted_batch 标记：正文 / 历史快照 / 大纲条目全都留在
   * 原处，恢复就是把标记清空，不需要任何重建。物理销毁走 `novel-chapter-purge`。
   *
   * ⚠️ 批号用独立 id，不用时间戳：单章删除自成一批，但「先单独删这章、
   * 紧接着删整卷」在脚本里常常落在同一毫秒 —— 那一刻它会被当成「随卷删的」，
   * 回收站里少一条本该单列的条目、恢复卷时又被顺手复活。
   *
   * ⚠️ 快照这里**不删**（旧实现是 `DELETE FROM novel_snapshots`）：软删除期
   * 用户随时可能恢复，删了快照就等于「恢复回来的章节没有历史版本」。
   */
  ipcMain.handle(
    "novel-chapter-delete",
    (_event, id: string) =>
      dbRun(
        "UPDATE novel_chapters SET deleted_at = ?, deleted_batch = ? WHERE id = ? AND deleted_at IS NULL",
        [Date.now(), createId("del"), id],
      ).changes > 0,
  );

  // 删除章节（彻底）：历史快照同事务清理，不可恢复
  ipcMain.handle("novel-chapter-purge", (_event, id: string) => {
    const db = getDb();
    const apply = db.transaction(() => {
      dbRun("DELETE FROM novel_snapshots WHERE chapter_id = ?", [id]);
      dbRun("DELETE FROM novel_chapters WHERE id = ?", [id]);
    });
    apply();
    // 编辑器常驻挂载，不广播则内存里还挂着这章（见 broadcastTrashChanged）
    broadcastTrashChanged();
    return true;
  });
}

