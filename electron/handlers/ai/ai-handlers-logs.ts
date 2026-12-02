/**
 * AI 观测通道：ai_log / ai_event 查询与统计、诊断包导出、日志追加工具。
 */

import fsp from "node:fs/promises";
import type { AiLogRow } from "./ai-handlers-shared";
import { BrowserWindow, dialog, ipcMain } from "electron";
import { aiAll, aiGet, aiRun, logAiEvent, trimAiLogs } from "../../ai/ai-db";
import { logAlways } from "../../core/logger";
import { promptVersionOf } from "../../../src/shared/ai/context/prompt/registry";

export const LOG_TEXT_LIMIT = 4000;

export function truncateForLog(text: string | undefined): string {
  if (!text) return "";
  return text.length > LOG_TEXT_LIMIT ? `${text.slice(0, LOG_TEXT_LIMIT)}…` : text;
}

/** 本地日志里的 prompt/output 预览长度（DEBUG 级，够复盘又不至于把文件撑爆） */
export const LOG_PREVIEW_CHARS = 600;

export function preview(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return text.length > LOG_PREVIEW_CHARS ? `${text.slice(0, LOG_PREVIEW_CHARS)}…` : text;
}

/**
 * 落一条 AI 调用日志（成功/失败都记）。
 *
 * 双通道：
 * - `ai_log` 表：结构化、可查询（设置页「调用日志」用）；
 * - **本地日志（DEBUG 级）**：并入所属窗口当天的 `YYYY-MM-DD.log`，
 *   与业务日志同一时间轴，排查「AI 慢 / 失败」时不必再对两个文件。
 *
 * ⚠️ 脱敏铁律：日志绝不含明文 API Key——Key 在请求 header 里，不在 body，
 * 这里的 system/prompt/output 天然不含 Key；只做长度截断。
 */
export function appendAiLog(entry: {
  /** 发起调用的窗口名（由 IPC 事件反查，渲染层不自报） */
  window: string;
  intent: string;
  provider: string;
  model: string;
  systemPrompt?: string;
  userPrompt?: string;
  rawOutput?: string;
  parsedOutput?: string;
  errorCode?: string;
  errorMessage?: string;
  durationMs: number;
}): void {
  const ok = !entry.errorCode;
  const promptVersion = promptVersionOf(entry.intent) || null;

  // 本地 DEBUG 日志：与窗口业务日志同一时间轴。
  // 用 logAlways 而不是 log：默认 info 级别下，AI 调用的提示词与输出会全部消失，
  // 而那正是「模型为什么答歪了」的唯一线索（与 §6.3.1 的 IPC 记录同一口径）。
  logAlways(
    "debug",
    entry.window,
    "ai",
    `${ok ? "ok" : "fail"} ${entry.intent} ${entry.provider}/${entry.model} ${entry.durationMs}ms`,
    {
      ...(ok ? {} : { code: entry.errorCode, message: entry.errorMessage }),
      system: preview(entry.systemPrompt),
      prompt: preview(entry.userPrompt),
      output: preview(entry.rawOutput),
      ...(entry.parsedOutput ? { parsed: preview(entry.parsedOutput) } : {}),
    },
  );
  // 失败额外提一级：调 prompt 时最常看的就是「哪几次挂了、挂在哪」
  if (!ok) {
    logAlways("warn", entry.window, "ai", `调用失败 ${entry.intent}：${entry.errorMessage ?? ""}`, {
      code: entry.errorCode,
    });
  }

  try {
    aiRun(
      `INSERT INTO ai_log
        (intent, provider, model, system_prompt, user_prompt, raw_output,
         parsed_output, error_code, error_message, duration_ms, prompt_version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        entry.intent,
        entry.provider,
        entry.model,
        truncateForLog(entry.systemPrompt),
        truncateForLog(entry.userPrompt),
        truncateForLog(entry.rawOutput),
        truncateForLog(entry.parsedOutput),
        entry.errorCode ?? null,
        entry.errorMessage ?? null,
        entry.durationMs,
        promptVersion,
      ],
    );
    // 保留期（30 天）在写入后顺带兜一次，内部按小时节流，不会每条都扫索引
    trimAiLogs();
  } catch (error) {
    // 日志写入失败不应影响主调用结果，降级成一条 warn（走 logAlways，不受 level 过滤）
    const raw = error instanceof Error ? error.message : String(error);
    logAlways("warn", entry.window, "ai", `ai_log 写入失败: ${raw}`);
  }
}

// ── 内部：核心调用（非流式）──

/**
 * 非流式生成按 intent 分级的超时预算（毫秒）。
 *
 * 为什么不能一刀切 60s：`extract`（实体抽取）/ `summary`（章节摘要）要读整章
 * 正文 + 输出结构化 JSON，慢模型（如 spark-x2.6）在弱网下 60s 内出不来；而
 * 流式路径（rescue/branch/continuation）无总时长硬顶、只看门狗续期，同一模型
 * 实测能跑到 57s / 99s 正常出结果。非流式却因 60s 硬顶被反复掐断，是「同一模型
 * 同一网络，流式能出、非流式被误杀」的不一致。按耗时画像给长上下文 + 结构化
 * 输出的意图更宽裕的预算，其余保持 60s。
 */

export function registerAiLogHandlers(): void {
  // 调用日志：分页查询（倒序），供调优复盘
  ipcMain.handle(
    "ai-log-list",
    async (
      _event,
      payload: { limit?: number; offset?: number; intent?: string } | undefined,
    ): Promise<{ items: AiLogRow[]; total: number }> => {
      const limit = Math.min(Math.max(Number(payload?.limit) || 50, 1), 200);
      const offset = Math.max(Number(payload?.offset) || 0, 0);
      /*
       * 按 intent 过滤在 SQL 里做而不是取回前端再筛：日志是分页的，
       * 前端筛选只能筛「当前这一页」，会得到「筛完只剩 2 条」的假空态。
       */
      const intent = typeof payload?.intent === "string" ? payload.intent.trim() : "";
      const where = intent ? "WHERE intent = ?" : "";
      const filterArgs: unknown[] = intent ? [intent] : [];
      const totalRow = aiGet(`SELECT COUNT(*) AS c FROM ai_log ${where}`, filterArgs) as
        | { c: number }
        | undefined;
      const total = totalRow?.c ?? 0;
      const items = aiAll(
        `SELECT id, intent, provider, model, system_prompt, user_prompt, raw_output, parsed_output, error_code, error_message, duration_ms, prompt_version, created_at FROM ai_log ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
        [...filterArgs, limit, offset],
      ) as AiLogRow[];
      return { items, total };
    },
  );

  // 调用日志：清空
  ipcMain.handle("ai-log-clear", async (): Promise<{ ok: boolean }> => {
    try {
      aiRun("DELETE FROM ai_log");
      return { ok: true };
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      logAlways("warn", "main", "ai", `ai_log 清空失败: ${raw}`);
      return { ok: false };
    }
  });

  // ── M1a / M1b：产品事件落库与看板聚合 ────────────────────────────────

  /**
   * 写一条 AI 产品事件（M1a）。
   *
   * 供渲染层上报**主进程请求出口看不到的事后动作**：`adopt`（采纳）/ `edit`
   * （采纳后编辑）/ `cancel`（放弃）。这些发生在请求返回之后数秒到数分钟，
   * 只能由渲染层主动回传；主进程侧只做白名单校验 + 落库，不信任任意字段。
   */
  ipcMain.handle(
    "ai-event-log",
    async (
      _event,
      payload:
        | {
            intent?: unknown;
            step?: unknown;
            provider?: unknown;
            model?: unknown;
            promptVer?: unknown;
            durationMs?: unknown;
            errorCode?: unknown;
            itemCount?: unknown;
            charCount?: unknown;
            scope?: unknown;
          }
        | undefined,
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!payload || typeof payload !== "object") {
        return { ok: false, error: "参数无效" };
      }
      const intent = typeof payload.intent === "string" ? payload.intent.trim() : "";
      const step = typeof payload.step === "string" ? payload.step.trim() : "";
      if (!intent || !step) return { ok: false, error: "事件意图或步骤缺失" };

      // 只白名单 step，防止渲染层塞入任意枚举值污染聚合
      const STEPS = new Set(["trigger", "success", "fallback", "adopt", "edit", "cancel"]);
      if (!STEPS.has(step)) return { ok: false, error: "未知事件步骤" };

      const asOptionalString = (value: unknown): string | undefined =>
        typeof value === "string" && value.trim() ? value.trim() : undefined;
      const asOptionalNumber = (value: unknown): number | undefined =>
        typeof value === "number" && Number.isFinite(value) ? Math.floor(value) : undefined;

      logAiEvent({
        intent,
        step: step as "trigger" | "success" | "fallback" | "adopt" | "edit" | "cancel",
        provider: asOptionalString(payload.provider),
        model: asOptionalString(payload.model),
        promptVer: asOptionalString(payload.promptVer),
        durationMs: asOptionalNumber(payload.durationMs),
        errorCode: asOptionalString(payload.errorCode),
        itemCount: asOptionalNumber(payload.itemCount),
        charCount: asOptionalNumber(payload.charCount),
        scope: asOptionalString(payload.scope),
      });
      return { ok: true };
    },
  );

  /**
   * 看板聚合查询（M1b）。
   *
   * 回答看板四个问题：本月调用次数、各 intent 分布、采纳率、平均耗时。
   * 全部下推到 SQL（不整表捞回前端算）；时间窗只取 `ai_event`，`trigger`
   * 算「一次调用」，`adopt` 算「一次采纳」。
   *
   * ⚠️ 平均耗时**不能**按 `trigger` 聚合（REQ-064 修的真实缺陷）：
   * `trigger` 是在**发起请求那一刻**落的，`writeEvent("trigger", …)` 从来不传
   * `durationMs`（只有 success / fallback / cancel 这些终态事件带耗时），
   * 于是 `AVG(duration_ms)` 恒等于 0 —— UI 上永远显示「-」。
   * 现在的口径：调用次数仍按 `trigger` 数（一次请求一次），耗时改按终态事件
   * `success` / `fallback` 聚合（cancel 不算，它没有「跑完」的含义）。
   */
  ipcMain.handle(
    "ai-event-stats",
    async (
      _event,
      payload?: { since?: string },
    ): Promise<{
      totalCalls: number;
      adoptCount: number;
      adoptRate: number;
      avgDurationMs: number;
      byIntent: Array<{ intent: string; calls: number; adopts: number }>;
    }> => {
      // 默认最近 30 天；`since` 由看板传时间下界（`datetime('now','-30 days','localtime')`）
      const since = typeof payload?.since === "string" && payload.since.trim()
        ? payload.since.trim()
        : null;
      // 参数绑定（防 SQL 注入）：时间下界一律走 `?`，绝不拼接用户输入
      const sinceArgs = since ? [since] : [];
      const sinceCond = since ? "AND created_at >= ?" : "";

      const callRow = aiGet(
        `SELECT COUNT(*) AS c FROM ai_event WHERE step = 'trigger' ${sinceCond}`,
        sinceArgs,
      ) as { c: number } | undefined;

      const durationRow = aiGet(
        `SELECT COALESCE(AVG(duration_ms), 0) AS avg_dur
         FROM ai_event WHERE step IN ('success', 'fallback') ${sinceCond}`,
        sinceArgs,
      ) as { avg_dur: number } | undefined;

      const adoptRow = aiGet(
        `SELECT COUNT(*) AS c FROM ai_event WHERE step = 'adopt' ${sinceCond}`,
        sinceArgs,
      ) as { c: number } | undefined;

      const totalCalls = callRow?.c ?? 0;
      const adoptCount = adoptRow?.c ?? 0;

      const byIntent = aiAll(
        `SELECT intent,
                SUM(CASE WHEN step = 'trigger' THEN 1 ELSE 0 END) AS calls,
                SUM(CASE WHEN step = 'adopt' THEN 1 ELSE 0 END) AS adopts
         FROM ai_event
         WHERE step IN ('trigger', 'adopt') ${sinceCond}
         GROUP BY intent
         ORDER BY calls DESC`,
        sinceArgs,
      ) as Array<{ intent: string; calls: number; adopts: number }>;

      return {
        totalCalls,
        adoptCount,
        adoptRate: totalCalls > 0 ? adoptCount / totalCalls : 0,
        avgDurationMs: Math.round(durationRow?.avg_dur ?? 0),
        byIntent: byIntent.map((row) => ({
          intent: row.intent,
          calls: Number(row.calls) || 0,
          adopts: Number(row.adopts) || 0,
        })),
      };
    },
  );

  /**
   * 导出 AI 诊断包（M1b）。
   *
   * 只出 `ai_event` + 脱敏的 `ai_log` 元数据（intent / model / duration_ms /
   * error_code），**绝不含正文截断、作品名、邮箱、Key**（字段白名单，见
   * `ai-domain-guard.test.ts`）。这是语义化单通道（只导出 AI 诊断包），不享有
   * §8.7 的网络豁免，也不复用 novel 域的保存通道（域边界）。
   */
  ipcMain.handle(
    "ai-export-diagnostics",
    async (event): Promise<{ path: string } | null> => {
      const events = aiAll(
        `SELECT intent, step, provider, model, prompt_ver, duration_ms,
                error_code, item_count, char_count, scope, created_at
         FROM ai_event ORDER BY id DESC LIMIT 5000`,
      );
      const logs = aiAll(
        `SELECT intent, provider, model, duration_ms, error_code, prompt_version, created_at
         FROM ai_log ORDER BY id DESC LIMIT 2000`,
      );

      const payload = JSON.stringify(
        {
          exported_at: new Date().toISOString(),
          schema: "novel-ai-diagnostics-v1",
          ai_event: events,
          ai_log: logs,
        },
        null,
        2,
      );

      const options = {
        title: "导出 AI 诊断包",
        defaultPath: `ai-diagnostics-${new Date().toISOString().slice(0, 10)}.json`,
        filters: [{ name: "JSON 文件", extensions: ["json"] }],
      };
      const win = BrowserWindow.fromWebContents(event.sender);
      const result =
        win && !win.isDestroyed()
          ? await dialog.showSaveDialog(win, options)
          : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return null;

      await fsp.writeFile(result.filePath, payload, "utf8");
      return { path: result.filePath };
    },
  );
}

