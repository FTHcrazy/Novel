/**
 * novel 域数据安全 IPC（P0：一键全量备份 / 恢复 + 删除兜底回收站）
 *
 * 为什么整库字节打包而不是逐表 JSON，差异在**载荷**：
 * - 逐行 JSON 只适合结构简单、且需要合并导入的单表业务；
 * - novel 域有 30+ 张表、靠 work_id / chapter_id 字符串互指，逐表 JSON 化等于
 *   重写一遍导入器，任一张表漏字段就是静默丢数据 —— 所以整库字节打包，
 *   恢复后由 `switchNovelDb()` 重跑增量迁移把老库补齐到当前 schema。
 *
 * 通道清单：
 *   novel-backup-export   打包 novel.db + manifest，弹保存框写盘
 *   novel-backup-pick     选包 + 校验清单，返回规模摘要（恢复前让用户看清代价）
 *   novel-backup-restore  覆盖整库（先留底 .before-restore-*，失败自动回滚）
 *   novel-backup-auto-list    已落盘的自动备份（启动 / 退出各留一份，滚动保留）
 *   novel-backup-auto-create  立刻补一份自动备份（「现在存一份」按钮）
 *   novel-work-trash      删除兜底：作品移入回收站（软删除，只打 deleted_at）
 *   novel-trash-list      回收站列表（作品 / 卷 / 章三类，含规模与剩余天数）
 *   novel-trash-restore   从回收站恢复（按 kind 分派，子数据从未被删）
 *
 * 自动备份**不单开恢复通道**：包结构与手动导出一致，恢复仍走
 * `novel-backup-restore`（列表项把绝对路径回传即可），少一条高危通道少一份
 * 「两套恢复逻辑不一致」的风险。
 *
 * ⚠️ 卷 / 章的「移入回收站」不在这两个通道里：它们的日常删除入口
 * （`novel-chapter-delete` / `novel-volume-delete`）本身就实现成了软删除，
 * 见 `novel-handlers.ts`。
 *
 * ⚠️ 「彻底删除」也不在这里：作品的清除复用既有 `novel-work-delete` 通道，
 * 卷 / 章走 `novel-volume-purge` / `novel-chapter-purge`（都在 novel-handlers，
 * 与各自的删除顺序放在一起）。本文件因此**不含任何 DELETE 级联 SQL**，
 * 这条约束由 `novel-safety-guard.test.ts` 钉住。
 */
import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from "electron";
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { getCurrentUserEmail } from "../../core/db";
import {
  closeNovelDb,
  getNovelDb,
  getNovelDbPath,
  isNovelDbReady,
  novelAll,
  novelExec,
  novelGet,
  novelRun,
  switchNovelDb,
} from "../../novel/novel-db";
import { windowManager } from "../../core/window/windowManager";
import {
  collectLiveCounts,
  createAutoBackup,
  getAutoBackupDir,
  listAutoBackups,
  registerNovelAutoBackup,
} from "../../novel/novel-backup-service";
import {
  buildNovelBackupFilename,
  buildNovelBackupManifest,
  isLikelySqliteFile,
  isNovelTrashExpired,
  NOVEL_AUTO_BACKUP_KEEP,
  NOVEL_BACKUP_DB_FILE,
  NOVEL_BACKUP_MANIFEST_FILE,
  NOVEL_TRASH_RETENTION_DAYS,
  parseNovelBackupManifest,
  novelTrashDaysLeft,
  type NovelBackupManifest,
} from "../../novel/novel-safety-utils";
import { log } from "../../core/logger";
import { broadcastTrashChanged } from "./novel-handlers-shared";

/** 恢复成功后广播：各 novel 域窗口据此丢弃内存态（正文 / 行囊 / 关系图） */
export const NOVEL_DATA_REPLACED_EVENT = "novel-data-replaced";

const ZIP_FILTERS = [{ name: "小说数据备份包", extensions: ["zip"] }];

/**
 * 「选包」通道最近一次放行的备份包绝对路径（P0-S2 安全修复）。
 *
 * `novel-backup-restore` 的 filePath 来自渲染层。若不设来源约束，被注入的
 * 渲染层可以把**文件系统上任意路径**的 zip 喂进来覆盖整库。这里与
 * 「选包」通道对账：只有刚经主进程对话框选出的那一个包才允许回传恢复；
 * 自动备份列表项另有目录前缀校验（见 restore handler 内的 fromAuto）。
 */
let lastPickedRestorePath: string | null = null;

function pickWindow(event: IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender);
}

/**
 * 回收站条目类型（渲染层据此决定展示与恢复提示）。
 * - work：整部作品（软删只标作品行，卷章仍在库里；其大纲 project 同批打标）
 * - volume：整个卷（内含章节与卷同批打标，不单独成条）
 * - chapter：单章（含「删卷之前就单独删掉」的那部分）
 * - entity：要素单条（O-13b）
 * - outline：大纲草稿单条（outline-plan-spec v7.1：草稿删除进回收站；
 *   已绑定作品的大纲由作品条目代表，不单独成条）
 */
type NovelTrashKind = "work" | "volume" | "chapter" | "entity" | "outline";

/** 回收站列表行（渲染层直接消费，字段已转驼峰） */
interface NovelTrashItemDto {
  kind: NovelTrashKind;
  id: string;
  name: string;
  deletedAt: number;
  /** 所属作品名（卷 / 章用；作品本身为空串） */
  workName: string;
  /** 所属卷名（仅章用） */
  volumeName: string;
  volumes: number;
  chapters: number;
  words: number;
  /** 剩余可恢复天数（0 = 今天内到期） */
  daysLeft: number;
  /** 是否已过保留期（渲染层据此自动彻底删除） */
  expired: boolean;
}

interface NovelTrashListResult {
  items: NovelTrashItemDto[];
  retentionDays: number;
}

/**
 * 统计规模摘要：实现在 `novel/novel-backup-service.ts`（自动备份也要用同一份，
 * 两边各写一条 SQL 迟早会一边漏改）。这里只保留调用点。
 */

/**
 * 恢复时的落位：**原位插回**，同级在架条目整体顺延。
 *
 * 软删除期间渲染层会把剩余卷 / 章重排成紧凑序号（删「第一卷」，「第二卷」
 * 补到 sort=1），恢复项的原 sort 几乎必然被占。旧实现遇占位就把恢复项排到
 * 同级末尾 —— 实测「恢复第一卷」落到全书最后一卷（sort=9），用户的体感是
 * 「恢复了但没效果」。
 *
 * 现改为一次性交错落位（P2-15 同范式：读一轮、内存算好、批量写回）：
 * - 恢复项按**原 sort** 回原位（同批多条按原相对顺序依次插空）；
 * - 在架条目原 sort ≥ 恢复项原 sort 的，按插入数顺延，相对顺序不变；
 * - 全程无同号：恢复项落 `原sort + 前面插了几条同批`，在架行落
 *   `原sort + ≤它的恢复项条数`（恢复项自身占位让它在恢复项之后一位）。
 *
 * 调用方保证 `restored` 行此刻仍是软删状态（deleted_at 非空），本函数
 * 顺手把它们放出（deleted_at / deleted_batch 一并清空）——在架集合的统计
 * 因此天然不含恢复项；批号不留残值，下次删除才会写入新的 id。
 */
function restoreIntoSort(
  table: "novel_chapters" | "novel_volumes",
  scope: { column: "work_id" | "volume_id"; value: string },
  restored: Array<{ id: string; sort: number }>,
): void {
  if (restored.length === 0) return;
  const ordered = [...restored].sort((a, b) => a.sort - b.sort);
  const live = novelAll(
    `SELECT id, sort FROM ${table} WHERE ${scope.column} = ? AND deleted_at IS NULL ORDER BY sort`,
    [scope.value],
  ) as Array<{ id: string; sort: number }>;
  for (const row of live) {
    const shift = ordered.filter((item) => item.sort <= row.sort).length;
    if (shift > 0) {
      novelRun(`UPDATE ${table} SET sort = ? WHERE id = ?`, [row.sort + shift, row.id]);
    }
  }
  for (let index = 0; index < ordered.length; index += 1) {
    const item = ordered[index]!;
    novelRun(`UPDATE ${table} SET deleted_at = NULL, deleted_batch = NULL, sort = ? WHERE id = ?`, [
      item.sort + index,
      item.id,
    ]);
  }
}

/**
 * 恢复一个卷：卷本身 + **与它同批删掉**的章节。
 *
 * 判据是 `deleted_batch` 相等（删卷时卷与其内章节写同一个批号，见
 * novel-handlers-chapters）。删除这个卷之前用户单独删过的章节批号不同，
 * 不会被顺手复活 —— 它们仍以独立条目留在回收站里，恢复哪一个由用户决定。
 *
 * ⚠️ 不许退回去用 `deleted_at` 相等判批：两次 IPC 连续调用会落在同一毫秒，
 * 那一刻「先单独删的章」会被当成「随卷删的」。
 */
function restoreVolume(id: string): boolean {
  const db = getNovelDb();
  const apply = db.transaction((): boolean => {
    const volume = novelGet(
      "SELECT work_id, sort, deleted_batch FROM novel_volumes WHERE id = ? AND deleted_at IS NOT NULL",
      [id],
    ) as { work_id: string; sort: number; deleted_batch: string | null } | undefined;
    if (!volume) return false;
    const batch = volume.deleted_batch;
    // 卷本体原位插回（在架卷整体顺延），同批章节随后同样原位插回
    restoreIntoSort("novel_volumes", { column: "work_id", value: volume.work_id }, [
      { id, sort: volume.sort },
    ]);
    const children = batch
      ? (novelAll(
          "SELECT id, sort FROM novel_chapters WHERE volume_id = ? AND deleted_batch = ? ORDER BY sort",
          [id, batch],
        ) as Array<{ id: string; sort: number }>)
      : [];
    restoreIntoSort("novel_chapters", { column: "volume_id", value: id }, children);
    // 卷回到编辑器可见的内存里靠广播：编辑器 bundle 不重载就还是删卷后的快照
    broadcastTrashChanged();
    return true;
  });
  return apply() === true;
}

/** 恢复单个章节（父卷若也在回收站，先把卷本身放出来，见函数内注释） */
function restoreChapter(id: string): boolean {
  const db = getNovelDb();
  const apply = db.transaction((): boolean => {
    const chapter = novelGet(
      "SELECT volume_id, sort FROM novel_chapters WHERE id = ? AND deleted_at IS NOT NULL",
      [id],
    ) as { volume_id: string; sort: number } | undefined;
    if (!chapter) return false;

    /*
     * 父卷也在回收站：这是「先单独删了这一章、随后又删了整个卷」的场景。
     * 不先放出卷，恢复出来的章会挂在一个不存在的卷上 —— 章节目录按卷分组，
     * 找不到父卷的章节根本无处安放（等于「恢复了但看不见」）。
     *
     * 只放卷行本身，不动它同批删掉的章节：那些会以独立条目的形式出现在
     * 回收站里，用户能自己挑要哪一个。
     */
    const parent = novelGet(
      "SELECT work_id, sort FROM novel_volumes WHERE id = ? AND deleted_at IS NOT NULL",
      [chapter.volume_id],
    ) as { work_id: string; sort: number } | undefined;
    if (parent) {
      restoreIntoSort("novel_volumes", { column: "work_id", value: parent.work_id }, [
        { id: chapter.volume_id, sort: parent.sort },
      ]);
    }

    restoreIntoSort("novel_chapters", { column: "volume_id", value: chapter.volume_id }, [
      { id, sort: chapter.sort },
    ]);
    broadcastTrashChanged();
    return true;
  });
  return apply() === true;
}

/** 读 zip 里的清单；缺文件 / 不是小说包时抛出可直接展示给用户的中文错误 */async function readManifestFromZip(zip: JSZip): Promise<NovelBackupManifest> {
  const manifestFile = zip.file(NOVEL_BACKUP_MANIFEST_FILE);
  if (!manifestFile) throw new Error("压缩包内缺少清单文件 manifest.json");
  const parsed = parseNovelBackupManifest(await manifestFile.async("string"));
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.manifest;
}

function timestampSuffix(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

export function registerNovelSafetyHandlers(): void {
  // ── 一键全量备份 ──
  ipcMain.handle("novel-backup-export", async (event) => {
    if (!isNovelDbReady()) throw new Error("小说数据尚未就绪（未登录或正在退出）");
    const email = getCurrentUserEmail();
    if (!email) throw new Error("尚未登录，无法备份");

    // ⚠️ WAL 模式下最近的写入可能还在 -wal 文件里，直接读 novel.db 会拿到
    // 「少了最后几章」的旧镜像。TRUNCATE checkpoint 把它们合并回主文件并清空 WAL。
    novelExec("PRAGMA wal_checkpoint(TRUNCATE)");

    const dbPath = getNovelDbPath(email);
    const dbBytes = fs.readFileSync(dbPath);
    if (!isLikelySqliteFile(dbBytes)) {
      throw new Error("本机小说库读取异常，已中止备份（请先检查磁盘）");
    }

    const counts = collectLiveCounts();
    const zip = new JSZip();
    zip.file(NOVEL_BACKUP_DB_FILE, dbBytes);
    zip.file(
      NOVEL_BACKUP_MANIFEST_FILE,
      JSON.stringify(
        buildNovelBackupManifest({
          counts,
          exportedAt: new Date().toISOString(),
          email,
          appVersion: app.getVersion(),
        }),
        null,
        2,
      ),
    );
    const buffer = await zip.generateAsync({
      type: "nodebuffer",
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    });

    const win = pickWindow(event);
    const options = {
      defaultPath: buildNovelBackupFilename(new Date()),
      filters: ZIP_FILTERS,
    };
    const result = win
      ? await dialog.showSaveDialog(win, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) {
      return { canceled: true as const, filePath: null, counts };
    }

    const target = result.filePath.toLowerCase().endsWith(".zip")
      ? result.filePath
      : `${result.filePath}.zip`;
    fs.writeFileSync(target, buffer);
    return {
      canceled: false as const,
      filePath: target,
      counts,
      bytes: buffer.length,
    };
  });

  // ── 选包：只读清单做「恢复前预览」，不动任何数据 ──
  ipcMain.handle("novel-backup-pick", async (event) => {
    const win = pickWindow(event);
    const openOptions = {
      properties: ["openFile"] as Array<"openFile">,
      filters: ZIP_FILTERS,
    };
    const picked = win
      ? await dialog.showOpenDialog(win, openOptions)
      : await dialog.showOpenDialog(openOptions);
    if (picked.canceled || picked.filePaths.length === 0) {
      return { canceled: true as const, filePath: null, manifest: null };
    }

    const filePath = picked.filePaths[0];
    // 记下「主进程亲手选出来的包」：恢复通道只认它（来源对账，见 restore handler）
    lastPickedRestorePath = filePath;
    const zip = await JSZip.loadAsync(fs.readFileSync(filePath));
    const manifest = await readManifestFromZip(zip);
    // 清单合法但缺库文件 / 库文件不是 SQLite，都在这里提前拦掉，
    // 不让用户点了「确认恢复」才发现包是坏的
    const dbEntry = zip.file(NOVEL_BACKUP_DB_FILE);
    if (!dbEntry) throw new Error("压缩包内缺少正文数据文件 novel.db");
    const bytes = await dbEntry.async("uint8array");
    if (!isLikelySqliteFile(bytes)) {
      throw new Error("备份包内的数据文件已损坏，无法恢复");
    }
    return { canceled: false as const, filePath, manifest, bytes: bytes.byteLength };
  });

  // ── 恢复：覆盖整库（先留底，失败回滚） ──
  ipcMain.handle("novel-backup-restore", async (_event, filePath: string) => {
    if (!isNovelDbReady()) throw new Error("小说数据尚未就绪（未登录或正在退出）");
    const email = getCurrentUserEmail();
    if (!email) throw new Error("尚未登录，无法恢复");

    const abs = path.resolve(String(filePath ?? ""));
    if (!abs || !fs.existsSync(abs)) throw new Error("备份包已不存在，请重新选择");

    // 体积上限（P2-15）：旧实现把整个 zip 一次 readFileSync 进内存，没有
    // 上限 —— 一个异常巨大的文件就能把主进程内存顶爆。正常整库备份（含
    // deflate 压缩后的正文）远小于 512MB。
    const MAX_RESTORE_ZIP_BYTES = 512 * 1024 * 1024;
    if (fs.statSync(abs).size > MAX_RESTORE_ZIP_BYTES) {
      throw new Error("备份包过大（上限 512MB），请确认选择的是本应用导出的备份");
    }

    // 【P0-S2 安全修复】filePath 来自渲染层，必须先对账来源再动库：
    // ① 刚经「选包」对话框选出的那一个包（lastPickedRestorePath 精确匹配）；
    // ② 自动备份目录内的 .zip（auto-list 回传的列表项，目录前缀 + 扩展名双校验）。
    // 其余路径一律拒绝 —— 否则任意路径的 zip 都能触发整库覆盖。
    const fromAuto =
      abs.startsWith(getAutoBackupDir(email) + path.sep) &&
      abs.toLowerCase().endsWith(".zip");
    if (abs !== lastPickedRestorePath && !fromAuto) {
      throw new Error("备份包路径无效：请从「选择备份文件」对话框或自动备份列表中选择");
    }

    const zip = await JSZip.loadAsync(fs.readFileSync(abs));
    const manifest = await readManifestFromZip(zip);
    const dbEntry = zip.file(NOVEL_BACKUP_DB_FILE);
    if (!dbEntry) throw new Error("压缩包内缺少正文数据文件 novel.db");
    const bytes = await dbEntry.async("nodebuffer");
    if (!isLikelySqliteFile(bytes)) throw new Error("备份包内的数据文件已损坏，无法恢复");

    const dbPath = getNovelDbPath(email);
    const safetyCopy = `${dbPath}.before-restore-${timestampSuffix(new Date())}`;

    // ⚠️ 顺序不可换：必须先关库再动文件。better-sqlite3 持有文件句柄与
    // WAL 映射，边写边替换会让 SQLite 在下次打开时报 malformed。
    closeNovelDb();
    try {
      // 覆盖前留一份底：恢复本身也是「删除现有数据」，
      // 用户如果选错包，还能从这一份把现场捞回来
      if (fs.existsSync(dbPath)) fs.copyFileSync(dbPath, safetyCopy);
      for (const suffix of ["", "-wal", "-shm"]) {
        const target = `${dbPath}${suffix}`;
        if (fs.existsSync(target)) fs.rmSync(target);
      }
      fs.writeFileSync(dbPath, bytes);
    } catch (error) {
      // 写失败：把留底拷回去，保证「恢复失败」不等于「数据没了」
      try {
        if (fs.existsSync(safetyCopy)) fs.copyFileSync(safetyCopy, dbPath);
      } catch (rollbackError) {
        log("error", "novel", "novel-backup", "回滚留底失败", {
          reason: rollbackError instanceof Error ? rollbackError.message : String(rollbackError),
        });
      }
      throw error;
    } finally {
      // 无论成败都重新打开：switchNovelDb 会重跑 initializeNovelDb，
      // 老版本备份缺的新列 / 新表在这里补齐
      switchNovelDb(email);
    }

    windowManager.broadcast(NOVEL_DATA_REPLACED_EVENT, {
      restoredAt: Date.now(),
    });
    // 一次性对账：这个包已经恢复完了，不允许拿同一路径反复触发恢复
    lastPickedRestorePath = null;
    return {
      ok: true as const,
      counts: manifest.counts,
      exportedAt: manifest.exportedAt,
      safetyCopy,
    };
  });

  // ── 自动备份：列表 + 立刻补一份（恢复复用上面的 novel-backup-restore） ──
  // 列表在未登录 / 正在退出时给空数组而不是抛错：数据安全面板会在书架打开时
  // 拉一次，抛错会变成「面板一打开就报错」，而此刻用户本来也看不到备份。
  ipcMain.handle("novel-backup-auto-list", () => {
    const email = getCurrentUserEmail();
    if (!email || !isNovelDbReady()) {
      return { items: [], keep: NOVEL_AUTO_BACKUP_KEEP, dir: "" };
    }
    return {
      items: listAutoBackups(email),
      keep: NOVEL_AUTO_BACKUP_KEEP,
      dir: getAutoBackupDir(email),
    };
  });

  ipcMain.handle("novel-backup-auto-create", () => {
    const email = getCurrentUserEmail();
    if (!email) throw new Error("尚未登录，无法备份");
    if (!isNovelDbReady()) throw new Error("小说数据尚未就绪（未登录或正在退出）");
    return createAutoBackup(email);
  });

  // 挂在用户库生命周期上：切号 / 首次登录补一份，退出前再补一份
  registerNovelAutoBackup();

  // ── 删除兜底：作品移入回收站 ──
  // 删作品 = 软删除（回收站）。其大纲 project 行**同批打标**（同一个时间戳，
  // outline-plan-spec v7.1：作品条目代表整套大纲，恢复作品时同批恢复）。
  ipcMain.handle("novel-work-trash", (_event, id: string) => {
    const db = getNovelDb();
    const apply = db.transaction((): boolean => {
      const deletedAt = Date.now();
      const changed =
        novelRun(
          "UPDATE novel_works SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL",
          [deletedAt, id],
        ).changes > 0;
      if (!changed) return false;
      novelRun(
        "UPDATE novel_outline_projects SET deleted_at = ? WHERE work_id = ? AND deleted_at IS NULL",
        [deletedAt, id],
      );
      return true;
    });
    return apply();
  });

  // ── 回收站列表（作品 / 卷 / 章三类合并，按删除时间倒序） ──
  ipcMain.handle("novel-trash-list", (): NovelTrashListResult => {
    if (!isNovelDbReady()) {
      return { items: [], retentionDays: NOVEL_TRASH_RETENTION_DAYS };
    }
    /*
     * 三条分支 UNION 成一张表：
     * - work：整部作品。软删只标作品行，卷章仍在架（deleted_at 为 NULL），
     *   所以这里的卷/章计数取「在架」那部分就是这部书的真实规模。
     * - volume：整卷。章数 / 字数只数**与本卷同批**删掉的那些（= 随卷一起走的）。
     *   批号相等才是同批 —— 时间戳相等不算（同毫秒的两次删除是两件事）。
     * - chapter：单章。⚠️ 必须排除「随卷一起删」的那批 —— 它们已经由上面那条
     *   卷条目代表了，再列一遍就是同一个东西在回收站里出现两次，而且恢复其中
     *   一条时另一条会变得莫名其妙。
     */
    const rows = novelAll(
      `SELECT 'work' AS kind, w.id AS id, w.name AS name, w.deleted_at AS deleted_at,
              '' AS work_name, '' AS volume_name,
              (SELECT COUNT(*) FROM novel_volumes v WHERE v.work_id = w.id AND v.deleted_at IS NULL) AS volumes,
              (SELECT COUNT(*) FROM novel_chapters c WHERE c.work_id = w.id AND c.deleted_at IS NULL) AS chapters,
              (SELECT COALESCE(SUM(c.word_count), 0) FROM novel_chapters c WHERE c.work_id = w.id AND c.deleted_at IS NULL) AS words
         FROM novel_works w
        WHERE w.deleted_at IS NOT NULL
       UNION ALL
       SELECT 'volume', v.id, v.name, v.deleted_at,
              w.name, '',
              0,
              (SELECT COUNT(*) FROM novel_chapters c WHERE c.volume_id = v.id AND c.deleted_batch = v.deleted_batch),
              (SELECT COALESCE(SUM(c.word_count), 0) FROM novel_chapters c WHERE c.volume_id = v.id AND c.deleted_batch = v.deleted_batch)
         FROM novel_volumes v
         JOIN novel_works w ON w.id = v.work_id
        WHERE v.deleted_at IS NOT NULL
       UNION ALL
       SELECT 'chapter', c.id, c.title, c.deleted_at,
              w.name, COALESCE(v.name, ''),
              0, 0, c.word_count
         FROM novel_chapters c
         JOIN novel_works w ON w.id = c.work_id
         LEFT JOIN novel_volumes v ON v.id = c.volume_id
        WHERE c.deleted_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM novel_volumes pv
             WHERE pv.id = c.volume_id
               AND pv.deleted_at IS NOT NULL
               AND pv.deleted_batch = c.deleted_batch
          )
       UNION ALL
       -- O-13b（2.71.0）：要素单条进回收站。作品整本在回收站时不再单列它的
       -- 要素 —— 那批东西已经由作品条目代表，再列一遍就是同一件事出现两次。
       SELECT 'entity', e.id, e.name, e.deleted_at,
              w.name, '',
              0, 0, 0
         FROM novel_entities e
         JOIN novel_works w ON w.id = e.work_id
        WHERE e.deleted_at IS NOT NULL
          AND w.deleted_at IS NULL
       UNION ALL
       -- 大纲草稿（outline-plan-spec v7.1）：草稿单条进回收站。
       -- 已绑定作品的大纲（work_id 非空）由作品条目代表，不单列 —— 即使
       -- 那部作品也在回收站里（同批打标），避免同一套大纲出现两条。
       -- work_id 指向的作品已不存在（曾被彻底删除）的悬挂草稿同样列出。
       SELECT 'outline', p.id, CASE WHEN p.name = '' THEN '未命名大纲' ELSE p.name END, p.deleted_at,
              '', '',
              0,
              (SELECT COUNT(*) FROM novel_outline_events ev WHERE ev.project_id = p.id),
              0
         FROM novel_outline_projects p
        WHERE p.deleted_at IS NOT NULL
          AND (p.work_id IS NULL OR NOT EXISTS (
            SELECT 1 FROM novel_works pw
             WHERE pw.id = p.work_id AND pw.deleted_at IS NOT NULL
          ))
        ORDER BY deleted_at DESC`,
    ) as Array<{
      kind: string;
      id: string;
      name: string;
      deleted_at: number;
      work_name: string;
      volume_name: string;
      volumes: number;
      chapters: number;
      words: number;
    }>;
    const now = Date.now();
    const items: NovelTrashItemDto[] = rows.map((row) => {
      const deletedAt = Number(row.deleted_at) || 0;
      return {
        kind: (row.kind as NovelTrashKind) ?? "work",
        id: row.id,
        name: row.name,
        deletedAt,
        workName: row.work_name ?? "",
        volumeName: row.volume_name ?? "",
        volumes: Number(row.volumes) || 0,
        chapters: Number(row.chapters) || 0,
        words: Number(row.words) || 0,
        daysLeft: novelTrashDaysLeft(deletedAt, now),
        expired: isNovelTrashExpired(deletedAt, now),
      };
    });
    return { items, retentionDays: NOVEL_TRASH_RETENTION_DAYS };
  });

  /*
   * ── 从回收站恢复 ──
   *
   * 各类共用一个通道，按 kind 分派（`novel-trash-restore(kind, id)`）。
   * 作品只清标记（其大纲 project 同批恢复）；卷 / 章恢复后**原位插回**
   * （见 restoreIntoSort），并广播 trash-changed 让常驻挂载的编辑器重载
   * bundle。任何一类都**不重建数据**：正文、快照、大纲六表全都还在库里 ——
   * 恢复只是清掉 deleted_at。
   */
  ipcMain.handle("novel-trash-restore", (_event, kind: string, id: string) => {
    if (kind === "work") {
      // 作品恢复：同批打标的大纲 project 一并放出（deleted_at 相同 = 同批）
      const db = getNovelDb();
      const apply = db.transaction((): boolean => {
        const work = novelGet(
          "SELECT deleted_at FROM novel_works WHERE id = ? AND deleted_at IS NOT NULL",
          [id],
        ) as { deleted_at: number } | undefined;
        if (!work) return false;
        novelRun("UPDATE novel_works SET deleted_at = NULL WHERE id = ?", [id]);
        novelRun(
          "UPDATE novel_outline_projects SET deleted_at = NULL WHERE work_id = ? AND deleted_at = ?",
          [id, work.deleted_at],
        );
        return true;
      });
      const ok = apply();
      // 恢复成功必须广播：编辑器常驻挂载，重开同一本书不重载 bundle，
      // 不广播则恢复出来的作品在编辑器里「看不见」（见 broadcastTrashChanged）
      if (ok) broadcastTrashChanged();
      return ok;
    }
    if (kind === "volume") return restoreVolume(id);
    if (kind === "chapter") return restoreChapter(id);
    // 大纲草稿恢复（v7.1）：只清标记；恢复后 work_id 仍为 NULL（草稿不自动
    // 绑回任何作品），六表数据原位未动、完整性对拍由渲染层装载自证。
    if (kind === "outline") {
      return (
        novelRun(
          "UPDATE novel_outline_projects SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL",
          [id],
        ).changes > 0
      );
    }
    return false;
  });
}
