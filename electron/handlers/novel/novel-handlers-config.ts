/**
 * config 读写与写作统计（novel-config-* / novel-usage-*）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import { setConfig, logUsage, runInChunks } from "./novel-handlers-shared";
import { ipcMain } from "electron";
import { novelAll as dbAll, novelGet as dbGet, isNovelDbReady } from "../../novel/novel-db";
import { log } from "../../core/logger";

export function registerNovelConfigHandlers(): void {
  const requireReady = (): boolean => {
    if (isNovelDbReady()) return true;
    log("warn", "novel", "novel-config", "novel.db 未就绪（未登录或正在退出），本次读写跳过");
    return false;
  };

/** 连续码字天数最多回溯多少天（也是 novel-usage-today 的时间窗宽度） */
const USAGE_ACTIVE_DAY_LIMIT = 400;
/** 本地日期键（YYYY-MM-DD）：连续码字天数按主进程本地时区计算 */
function localDayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * 连续码字天数（书架统计 R32）：从今天（或昨天）起逐日向过去回溯，
 * 统计有 chapter_save 事件的连续天数。今天还没写不判负——从昨天续算。
 */
function computeStreakDays(activeDays: ReadonlySet<string>, today: Date): number {
  const cursor = new Date(today);
  if (!activeDays.has(localDayKey(cursor))) {
    cursor.setDate(cursor.getDate() - 1);
    if (!activeDays.has(localDayKey(cursor))) return 0;
  }
  let streak = 0;
  while (activeDays.has(localDayKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

  ipcMain.handle("novel-config-get", (_event, key: string) => {
    if (!requireReady()) return null;
    const row = dbGet("SELECT value FROM novel_config WHERE key = ?", [key]) as
      | { value?: string }
      | undefined;
    return row?.value ?? null;
  });

  // 批量读取 config（挂载期 8 个 config 键合并为一次 IPC）。用 IN 集合查询而非
  // 逐条 dbGet：每个键一次 prepare 往返，批量后只 prepare 一次。
  // 返回 Record<key, value>，缺键 = 未写过（渲染层按 null/默认值兜底）。
  ipcMain.handle("novel-config-get-many", (_event, keys: string[]) => {
    if (!requireReady()) return {};
    if (!Array.isArray(keys) || keys.length === 0) return {};
    const uniqueKeys = Array.from(new Set(keys.filter((key) => typeof key === "string" && key)));
    if (uniqueKeys.length === 0) return {};
    // 分批跑：键数由渲染层决定，超限直接抛错不如按块摊平（与 chapters-content 同策略）
    const rows = runInChunks(uniqueKeys, (chunk) => {
      const placeholders = chunk.map(() => "?").join(", ");
      return dbAll(
        `SELECT key, value FROM novel_config WHERE key IN (${placeholders})`,
        chunk,
      ) as Array<{ key: string; value: string }>;
    });
    const result: Record<string, string> = {};
    for (const row of rows) result[row.key] = row.value;
    return result;
  });

  ipcMain.handle("novel-config-set", (_event, key: string, value: string) => {
    if (!requireReady()) return false;
    setConfig(key, value);
    return true;
  });


  // 今日写作聚合：今日净增 = 当日 chapter_save 事件 delta 求和（删除字数扣回）
  // streakDays = 连续码字天数（书架统计 R32），按 chapter_save 事件的本地日期回溯
  ipcMain.handle("novel-usage-today", () => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const row = dbGet(
      `SELECT
         COALESCE(SUM(CAST(json_extract(payload, '$.delta') AS INTEGER)), 0) AS today_words,
         COUNT(*) AS save_count
       FROM novel_usage_log
       WHERE event = 'chapter_save' AND created_at >= ?`,
      [start.getTime()],
    ) as { today_words: number; save_count: number };
    /*
     * 必须给时间下界：LIMIT 是在 DISTINCT 之后才生效的，没有下界 SQLite 要
     * 扫完整个 chapter_save 历史再排序去重。而 novel_usage_log 只增不减，
     * 按每天 100 次自动保存算，一年就是 3 万多行 —— 这条查询挂在书架装载上。
     * 连续码字天数最多看 USAGE_ACTIVE_DAY_LIMIT 天，下界与之对齐即可。
     */
    const activeDays = new Set(
      (dbAll(
        `SELECT DISTINCT date(created_at / 1000, 'unixepoch', 'localtime') AS day
         FROM novel_usage_log
         WHERE event = 'chapter_save' AND created_at >= ?
         ORDER BY day DESC
         LIMIT ?`,
        [Date.now() - USAGE_ACTIVE_DAY_LIMIT * 86_400_000, USAGE_ACTIVE_DAY_LIMIT],
      ) as Array<{ day: string }>).map((item) => item.day),
    );
    return {
      todayWords: row.today_words,
      saveCount: row.save_count,
      streakDays: computeStreakDays(activeDays, new Date()),
    };
  });

  // 通用事件上报（goal_reach 等由渲染层显式触发）
  ipcMain.handle("novel-usage-log", (_event, event: string, payload: Record<string, unknown>) => {
    logUsage(event, payload);
    return true;
  });
}

