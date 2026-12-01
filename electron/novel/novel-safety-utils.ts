/**
 * novel 域数据安全纯函数（P0：一键全量备份/恢复 + 回收站保留期）
 *
 * 不依赖 electron / Node API，可在 vitest 中直接测试；实际文件读写、系统弹窗
 * 与 zip 编解码在 `handlers/novel-safety-handlers.ts`（对标 todo/memo 的
 * `backup-utils.ts` + handler 分工）。
 *
 * 备份包结构：
 *   manifest.json  清单（应用标识 / 格式版本 / 类型 / 导出时间 / 数据规模摘要）
 *   novel.db       整库字节（含卷章正文 / 要素 / 设定 / 行囊 / 关系图 / 全局设定引用）
 *
 * 为什么整库字节而不是结构化 JSON：novel 域有 30+ 张表且外键靠 work_id /
 * chapter_id 字符串互指，逐表 JSON 化再还原等于重写一遍导入器，任一张表漏字段
 * 就是静默丢数据。整库复制是唯一「零字段映射」的方案，恢复后由
 * `switchNovelDb()` 重跑增量迁移把老库补齐到当前 schema。
 */

/** 备份包格式版本：结构不兼容变更时 +1，恢复端拒绝更高版本 */
export const NOVEL_BACKUP_FORMAT_VERSION = 1;

/** 包类型标识：本应用的备份包靠 kind 分流 */
export const NOVEL_BACKUP_KIND = "novel-db";

export const NOVEL_BACKUP_MANIFEST_FILE = "manifest.json";
export const NOVEL_BACKUP_DB_FILE = "novel.db";

/** 回收站保留期：删除后 30 天内可恢复，过期由渲染层触发彻底删除 */
export const NOVEL_TRASH_RETENTION_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** 备份规模摘要（导出时统计，恢复前展示给用户确认代价） */
export interface NovelBackupCounts {
  works: number;
  volumes: number;
  chapters: number;
  words: number;
  entities: number;
  settings: number;
  packCharacters: number;
}

export interface NovelBackupManifest {
  app: "novel";
  kind: typeof NOVEL_BACKUP_KIND;
  format: number;
  /** 导出时间（ISO 字符串） */
  exportedAt: string;
  /** 导出时的用户邮箱（仅作提示，不参与校验：本应用数据本就按用户目录隔离） */
  email?: string;
  /** 导出时的应用版本（提示用） */
  appVersion?: string;
  counts: NovelBackupCounts;
}

export type ParsedNovelBackupManifest =
  | { ok: true; manifest: NovelBackupManifest }
  | { ok: false; error: string };

export function emptyNovelCounts(): NovelBackupCounts {
  return {
    works: 0,
    volumes: 0,
    chapters: 0,
    words: 0,
    entities: 0,
    settings: 0,
    packCharacters: 0,
  };
}

/** 计数归一化：非数字 / 负数 / NaN 一律归 0，避免清单里的脏值穿透到 UI */
export function normalizeNovelCounts(input: unknown): NovelBackupCounts {
  const raw = (typeof input === "object" && input !== null ? input : {}) as Record<
    string,
    unknown
  >;
  const read = (key: keyof NovelBackupCounts): number => {
    const value = Number(raw[key]);
    return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
  };
  return {
    works: read("works"),
    volumes: read("volumes"),
    chapters: read("chapters"),
    words: read("words"),
    entities: read("entities"),
    settings: read("settings"),
    packCharacters: read("packCharacters"),
  };
}

export function buildNovelBackupManifest(params: {
  counts: NovelBackupCounts;
  exportedAt: string;
  email?: string;
  appVersion?: string;
}): NovelBackupManifest {
  const manifest: NovelBackupManifest = {
    app: "novel",
    kind: NOVEL_BACKUP_KIND,
    format: NOVEL_BACKUP_FORMAT_VERSION,
    exportedAt: params.exportedAt,
    counts: normalizeNovelCounts(params.counts),
  };
  if (params.email) manifest.email = params.email;
  if (params.appVersion) manifest.appVersion = params.appVersion;
  return manifest;
}

/**
 * 解析并校验清单。
 *
 * 三道闸门缺一不可：`app` 挡别家应用、`kind` 挡「拿别类备份包来恢复小说」、
 * `format` 挡更新版本导出的包被旧版本读（结构可能已不兼容）。
 */
export function parseNovelBackupManifest(text: string): ParsedNovelBackupManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "清单文件不是合法 JSON" };
  }
  if (typeof raw !== "object" || raw === null) {
    return { ok: false, error: "清单文件内容为空" };
  }
  const data = raw as Record<string, unknown>;
  if (data.app !== "novel") {
    return { ok: false, error: "这不是 Novel 的备份包" };
  }
  if (data.kind !== NOVEL_BACKUP_KIND) {
    return { ok: false, error: "这不是小说数据备份包（可能选成了其它类别的包）" };
  }
  const format = typeof data.format === "number" ? data.format : 0;
  if (format < 1) {
    return { ok: false, error: "备份包缺少格式版本" };
  }
  if (format > NOVEL_BACKUP_FORMAT_VERSION) {
    return { ok: false, error: `备份包版本（${format}）高于当前应用支持的版本` };
  }
  return {
    ok: true,
    manifest: {
      app: "novel",
      kind: NOVEL_BACKUP_KIND,
      format,
      exportedAt: typeof data.exportedAt === "string" ? data.exportedAt : "",
      email: typeof data.email === "string" ? data.email : undefined,
      appVersion: typeof data.appVersion === "string" ? data.appVersion : undefined,
      counts: normalizeNovelCounts(data.counts),
    },
  };
}

/** 导出文件名：novel-20261023-101500.zip */
export function buildNovelBackupFilename(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
    now.getHours(),
  )}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `novel-${stamp}.zip`;
}

// ── 自动备份（P0 ②：启动 / 退出各留一份，滚动保留） ──
//
// 与手动导出的区别只有「落在哪」和「留几份」：包结构完全一致，因此恢复通道
// 不必分叉 —— 自动备份同样是 `novel-backup-restore` 的合法输入。

/** 自动备份目录：与该用户的 novel.db 同级，跟着账号走 */
export const NOVEL_AUTO_BACKUP_DIR = "backups";

/** 保留份数：超出后按时间从旧到新删（12 小时一份 ≈ 五天窗口） */
export const NOVEL_AUTO_BACKUP_KEEP = 10;

/**
 * 两次自动备份的最小间隔。
 *
 * 启动与退出都会尝试一次，靠它把「进来一份、出去一份」压到「一天最多两份」；
 * 崩溃频繁的用户也不会把十格配额一天刷完（配额用完就等于最早那份被挤掉）。
 */
export const NOVEL_AUTO_BACKUP_INTERVAL_MS = 12 * 60 * 60 * 1000;

/** 自动备份文件名前缀：与用户手动导出的 novel-*.zip 区分开 */
const AUTO_BACKUP_PREFIX = "auto-";

/** 自动备份文件名：auto-20261201-134500.zip */
export function buildAutoBackupFilename(now: Date): string {
  return `${AUTO_BACKUP_PREFIX}${buildNovelBackupFilename(now).slice("novel-".length)}`;
}

/**
 * 从文件名解析备份时刻；不是自动备份的命名返回 null。
 *
 * 用文件名而不是文件 mtime：复制、网盘同步、杀毒软件都可能改写 mtime，
 * 而「这份备份是哪一刻的数据」只能由写入时的时间戳保证。
 */
export function parseAutoBackupStamp(fileName: string): number | null {
  const matched = /^auto-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})\.zip$/.exec(fileName);
  if (!matched) return null;
  const [, year, month, day, hour, minute, second] = matched;
  const parts = [year, month, day, hour, minute, second].map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part))) return null;
  const [y, mo, d, h, mi, s] = parts;
  const date = new Date(y, mo - 1, d, h, mi, s, 0);
  // Date 会把 13 月 / 32 日「进位」成合法值，回读一遍才能挡住脏文件名
  if (
    date.getFullYear() !== y ||
    date.getMonth() !== mo - 1 ||
    date.getDate() !== d ||
    date.getHours() !== h ||
    date.getMinutes() !== mi ||
    date.getSeconds() !== s
  ) {
    return null;
  }
  return date.getTime();
}

/** 自动备份文件名按时间倒序（新的在前）；无法解析的排到最后 */
export function sortAutoBackupNames(names: readonly string[]): string[] {
  return [...names].sort((a, b) => {
    const left = parseAutoBackupStamp(a) ?? -1;
    const right = parseAutoBackupStamp(b) ?? -1;
    return right - left;
  });
}

/**
 * 是否需要再备份一份。
 *
 * `latestCreatedAt` 为 null（一份都没有）时必须备份 —— 这正是「首次安装后
 * 一直开着一周」这类用户的唯一兜底机会。
 */
export function shouldAutoBackup(
  latestCreatedAt: number | null,
  now: number,
  intervalMs: number = NOVEL_AUTO_BACKUP_INTERVAL_MS,
): boolean {
  if (latestCreatedAt === null || !Number.isFinite(latestCreatedAt)) return true;
  if (!Number.isFinite(now)) return false;
  return now - latestCreatedAt >= intervalMs;
}

/**
 * 超出保留份数、应当删掉的文件名（从旧到新）。
 *
 * 调用方只管删：先把新的一份写成功、再按这份清单清理 —— 反过来会在
 * 「写失败 + 已删旧的」时把用户唯一的历史一起抹掉。
 */
export function pickAutoBackupsToPrune(
  names: readonly string[],
  keep: number = NOVEL_AUTO_BACKUP_KEEP,
): string[] {
  const limit = Math.max(0, Math.trunc(keep));
  const sorted = sortAutoBackupNames(names);
  return sorted.slice(limit).reverse();
}

/**
 * SQLite 文件头校验。
 *
 * 恢复是**覆盖整库**的高危动作，绝不能把「zip 里那个文件其实是空的 / 被截断的」
 * 写进用户的数据库路径 —— 那会把「恢复」变成「清空」。一个可用的 SQLite 库
 * 至少要有 100 字节的文件头（"SQLite format 3\0" + 页大小等元信息）。
 */
export function isLikelySqliteFile(bytes: Uint8Array): boolean {
  if (bytes.length < 100) return false;
  const header = "SQLite format 3";
  for (let i = 0; i < header.length; i += 1) {
    if (bytes[i] !== header.charCodeAt(i)) return false;
  }
  return true;
}

// ── 回收站保留期 ──

/** 删除时刻 → 过期时刻 */
export function novelTrashExpiresAt(deletedAt: number): number {
  return deletedAt + NOVEL_TRASH_RETENTION_DAYS * DAY_MS;
}

/**
 * 剩余可恢复天数（向上取整，最小 0）。
 *
 * 用「剩 0 天」表示不足 24 小时但尚未过期 —— 文案上要写成「今天内可恢复」，
 * 不能因为不足一天就说已过期。
 */
export function novelTrashDaysLeft(deletedAt: number, now: number): number {
  if (!Number.isFinite(deletedAt)) return 0;
  const left = novelTrashExpiresAt(deletedAt) - now;
  if (left <= 0) return 0;
  return Math.ceil(left / DAY_MS);
}

/** 是否已过保留期（可彻底清除） */
export function isNovelTrashExpired(deletedAt: number, now: number): boolean {
  if (!Number.isFinite(deletedAt)) return true;
  return now >= novelTrashExpiresAt(deletedAt);
}
