/**
 * 备份服务：自动备份 + 库规模统计（P0 ②）
 *
 * 为什么要有自动备份：手动备份（`novel-backup-export`）要求用户**记得点**。
 * 而真正丢稿的场景是崩溃、断电、误恢复 —— 那一刻没人会先去点「立即备份」。
 * 所以这里按「进一次、出一次」的节奏各留一份，滚动保留
 * `NOVEL_AUTO_BACKUP_KEEP` 份，落在 `user-data/{email-hash}/backups/`。
 *
 * 与手动备份的关系：
 * - **包结构完全一致**（manifest.json + novel.db），所以恢复通道不分叉 ——
 *   自动备份就是 `novel-backup-restore` 的合法输入，用户挑一份点恢复即可；
 * - 只有「落在哪」与「留几份」不同：手动导出走保存框、归用户自己管，
 *   自动备份进固定目录、由这里滚动清理。
 *
 * ⚠️ 三条顺序约束（写错不会报错，只会静默丢数据）：
 * 1. 读库前必须 `wal_checkpoint(TRUNCATE)` —— WAL 里未合并的写入否则不在包内；
 * 2. 先写 `.tmp` 再 rename —— 中途断电不会留下「文件名合法、字节不全」的包；
 * 3. 先写新包、再清理旧包 —— 反过来会在写失败时把唯一的历史一起抹掉。
 *
 * 边界：本模块只被 `handlers/novel/novel-safety-handlers.ts` 与 `main.ts` 调用；
 * 不 import handlers（方向反过来），也不写业务表。
 */
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { app } from "electron";
import { getCurrentUserEmail, getUserDataDir, registerUserDbLifecycle } from "../core/db";
import { getNovelDbPath, isNovelDbReady, novelExec, novelGet } from "./novel-db";
import { log } from "../core/logger";
import {
  buildAutoBackupFilename,
  buildNovelBackupManifest,
  isLikelySqliteFile,
  NOVEL_AUTO_BACKUP_DIR,
  NOVEL_BACKUP_DB_FILE,
  NOVEL_BACKUP_MANIFEST_FILE,
  normalizeNovelCounts,
  parseAutoBackupStamp,
  pickAutoBackupsToPrune,
  shouldAutoBackup,
  sortAutoBackupNames,
  type NovelBackupCounts,
} from "./novel-safety-utils";

/** 自动备份列表项（渲染层直接消费，字段已转驼峰） */
export interface NovelAutoBackupSummary {
  fileName: string;
  /** 绝对路径：恢复时原样回传给 `novel-backup-restore` */
  path: string;
  /** 备份时刻（取自文件名，ms） */
  createdAt: number;
  bytes: number;
}

/**
 * JSZip 的**同步**出包签名。
 *
 * 官方 d.ts 只声明了 `generateAsync`，而退出路径上异步任务不保证跑完
 * （进程可能在 Promise resolve 前就退了）。运行时 `generate` 一直存在
 * （3.x 的 `generateNodeStream` 内部也走它），所以这里只补一条最小签名，
 * 而不是为了类型干净把「退出前必须落盘」的语义改成异步。
 */
interface SyncZipGenerate {
  generate(options: {
    type: "nodebuffer";
    compression: "DEFLATE";
    compressionOptions: { level: number };
  }): Buffer;
}

/**
 * 登录后延迟多久再备份。
 *
 * 备份是同步读库 + 同步压缩，大库上有秒级 CPU。登录瞬间正是窗口首帧与
 * 书架装载最需要响应的时候，挪到 4 秒后（用户已经在看书架）体感无感。
 */
const AUTO_BACKUP_DELAY_MS = 4_000;

/**
 * 统计规模摘要：只数**在架**的作品 / 卷 / 章（回收站里的不算）。
 *
 * 全部走一条 SQL 的标量子查询：五张表各查一次会让备份前的这一下变成 5 次
 * prepare + 全表扫，长篇库上有可感知的卡顿。
 */
export function collectLiveCounts(): NovelBackupCounts {
  const liveWorks = "SELECT id FROM novel_works WHERE deleted_at IS NULL";
  const row = novelGet(
    `SELECT
       (SELECT COUNT(*) FROM novel_works WHERE deleted_at IS NULL) AS works,
       (SELECT COUNT(*) FROM novel_volumes WHERE deleted_at IS NULL AND work_id IN (${liveWorks})) AS volumes,
       (SELECT COUNT(*) FROM novel_chapters WHERE deleted_at IS NULL AND work_id IN (${liveWorks})) AS chapters,
       (SELECT COALESCE(SUM(word_count), 0) FROM novel_chapters WHERE deleted_at IS NULL AND work_id IN (${liveWorks})) AS words,
       (SELECT COUNT(*) FROM novel_entities WHERE work_id IN (${liveWorks})) AS entities,
       (SELECT COUNT(*) FROM novel_setting_categories WHERE work_id IN (${liveWorks})) AS settings,
       (SELECT COUNT(*) FROM novel_pack_characters WHERE work_id IN (${liveWorks})) AS packCharacters`,
  ) as Record<string, unknown> | undefined;
  return normalizeNovelCounts(row ?? {});
}

/** 自动备份目录（与该用户的 novel.db 同级） */
export function getAutoBackupDir(email: string): string {
  return path.join(getUserDataDir(email), NOVEL_AUTO_BACKUP_DIR);
}

/**
 * 列出该用户已有的自动备份（新的在前）。
 *
 * 目录不存在 / 不可读一律当空列表：书架打开时会调它，权限异常不该把
 * 「看备份」变成「打不开数据安全面板」。
 */
export function listAutoBackups(email: string): NovelAutoBackupSummary[] {
  const dir = getAutoBackupDir(email);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const items: NovelAutoBackupSummary[] = [];
  for (const fileName of sortAutoBackupNames(names)) {
    const createdAt = parseAutoBackupStamp(fileName);
    if (createdAt === null) continue; // 不是本模块写的文件，不列也不删
    const fullPath = path.join(dir, fileName);
    try {
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      items.push({ fileName, path: fullPath, createdAt, bytes: stat.size });
    } catch {
      // 并发被删（用户手动清了目录）：跳过这一条，不影响其余
    }
  }
  return items;
}

/** 删掉超出保留份数的旧备份，返回实际删除数（失败只记日志，不向上抛） */
export function pruneAutoBackups(email: string): number {
  const dir = getAutoBackupDir(email);
  const stale = pickAutoBackupsToPrune(listAutoBackups(email).map((item) => item.fileName));
  let removed = 0;
  for (const fileName of stale) {
    try {
      fs.rmSync(path.join(dir, fileName));
      removed += 1;
    } catch (error) {
      log("warn", "novel", "novel-backup", "清理旧自动备份失败", {
        fileName,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return removed;
}

/**
 * 立刻写一份自动备份。
 *
 * 同步实现（含 zip 压缩）：退出路径上异步任务不保证跑完 —— `will-quit` 之后
 * 进程随时退出，`generateAsync` 的 Promise 可能永远不 resolve，那份包就成了
 * 半个文件。代价是这一下会占住主进程，所以只在「确实到期」时调用。
 */
export function createAutoBackup(
  email: string,
  now: Date = new Date(),
): NovelAutoBackupSummary {
  if (!isNovelDbReady()) throw new Error("小说数据尚未就绪（未登录或正在退出）");

  // ⚠️ WAL 模式下最近的写入可能还在 -wal 文件里，直接读 novel.db 会拿到旧镜像
  novelExec("PRAGMA wal_checkpoint(TRUNCATE)");

  const dbPath = getNovelDbPath(email);
  const dbBytes = fs.readFileSync(dbPath);
  if (!isLikelySqliteFile(dbBytes)) {
    throw new Error("本机小说库读取异常，已中止自动备份（请先检查磁盘）");
  }

  const manifest = buildNovelBackupManifest({
    counts: collectLiveCounts(),
    exportedAt: now.toISOString(),
    email,
    appVersion: app.getVersion(),
  });

  const zip = new JSZip();
  zip.file(NOVEL_BACKUP_DB_FILE, dbBytes);
  zip.file(NOVEL_BACKUP_MANIFEST_FILE, JSON.stringify(manifest, null, 2));
  const syncZip = zip as unknown as SyncZipGenerate;
  if (typeof syncZip.generate !== "function") {
    // 打包库换了实现却没人发现的话，自动备份会变成「一直失败且只在日志里」
    throw new Error("当前 JSZip 没有同步出包能力，自动备份已跳过");
  }
  // 压缩级别 1（而不是手动导出的 6）：这里跑在主进程同步栈上，大库上 level 6
  // 要卡住界面数秒。自动备份的价值是「一定有」，体积次要 —— 文本 DEFLATE 在
  // level 1 已有 2~3 倍压缩，十份配额的磁盘代价完全可接受。
  const buffer = syncZip.generate({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 1 },
  });

  const dir = getAutoBackupDir(email);
  fs.mkdirSync(dir, { recursive: true });
  const fileName = buildAutoBackupFilename(now);
  const target = path.join(dir, fileName);
  // 先写 .tmp 再改名：中途断电不会留下「名字是备份、内容是半截」的文件
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, buffer);
  fs.renameSync(temp, target);

  // 新包已落盘才清理旧的：反过来会在写失败时把唯一的历史一并删掉
  pruneAutoBackups(email);

  return {
    fileName,
    path: target,
    createdAt: parseAutoBackupStamp(fileName) ?? now.getTime(),
    bytes: buffer.length,
  };
}

/**
 * 到期才备份：距最新一份不足 `NOVEL_AUTO_BACKUP_INTERVAL_MS` 直接跳过。
 *
 * 任何失败都吞掉并记日志 —— 备份是「顺手多做的一层保险」，它挂了不该
 * 影响登录流程，更不该挡住用户退出应用。
 */
export function maybeAutoBackup(
  email: string,
  reason: "login" | "quit",
): NovelAutoBackupSummary | null {
  if (!email || !isNovelDbReady()) return null;
  const latest = listAutoBackups(email)[0] ?? null;
  if (!shouldAutoBackup(latest ? latest.createdAt : null, Date.now())) return null;
  const startedAt = Date.now();
  try {
    const summary = createAutoBackup(email);
    log("info", "novel", "novel-backup", `自动备份完成（${reason}）`, {
      fileName: summary.fileName,
      bytes: summary.bytes,
      durationMs: Date.now() - startedAt,
    });
    return summary;
  } catch (error) {
    log("warn", "novel", "novel-backup", `自动备份失败（${reason}）`, {
      reason: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - startedAt,
    });
    return null;
  }
}

let loginTimer: NodeJS.Timeout | null = null;

/** 登录后延迟备份：让登录动画与书架首屏先跑完 */
function scheduleLoginBackup(email: string): void {
  if (loginTimer) {
    clearTimeout(loginTimer);
    loginTimer = null;
  }
  loginTimer = setTimeout(() => {
    loginTimer = null;
    // 延迟期间可能已经登出 / 换号：对不上就放弃这一次（退出那次仍会兜底）
    if (getCurrentUserEmail() !== email) return;
    maybeAutoBackup(email, "login");
  }, AUTO_BACKUP_DELAY_MS);
  loginTimer.unref?.();
}

/**
 * 挂上自动备份：切用户（含首次登录）后补一份，应用退出前再补一份。
 *
 * 两个触发点覆盖两条路径：正常退出走 `maybeAutoBackupOnQuit`，长时间不退出
 * 或直接崩溃的用户靠登录那一份 —— 每次打开看到的都是「上次离开时的完整库」。
 */
export function registerNovelAutoBackup(): void {
  registerUserDbLifecycle({
    onSwitched: (email) => scheduleLoginBackup(email),
  });
  // 注册时可能已经有当前用户（带着登录态重启）：补一次，否则要等下次切号
  const email = getCurrentUserEmail();
  if (email) scheduleLoginBackup(email);
}

/** 退出前兜底（`will-quit` 调，必须在关库之前） */
export function maybeAutoBackupOnQuit(): void {
  const email = getCurrentUserEmail();
  if (!email) return;
  if (loginTimer) {
    clearTimeout(loginTimer);
    loginTimer = null;
  }
  maybeAutoBackup(email, "quit");
}
