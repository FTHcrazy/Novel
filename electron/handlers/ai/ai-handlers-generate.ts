/**
 * AI 生成通道：非流式 ai-generate / 流式请求器注入 / ai-stream-token。
 *
 * Key 解密只在 readConfigInternal（共享层）内完成，绝不随流下发。
 */

import type { AiResult, AiErrorCode, AiGenerateRequest, AiGenerateData } from "./ai-handlers-shared";
import { readConfigInternal, buildOpenAiRequest, buildOllamaRequest, buildStreamRequest, httpStatusToError, networkErrorToCode, aiErrorMessage, isValidAiEndpoint } from "./ai-handlers-shared";
import { appendAiLog } from "./ai-handlers-logs";
import { ipcMain, net } from "electron";
import { logAiEvent } from "../../ai/ai-db";
import { resolveWindowName } from "../system/log-handlers";
import { promptVersionOf } from "../../../src/shared/ai/context/prompt/registry";
import { AiStreamError, setAiStreamRequester } from "./ai-stream";
import { issueAiStreamToken } from "../../ai/ai-stream-token";

const GENERATE_TIMEOUT_MS: Readonly<Record<string, number>> = {
  extract: 120_000,
  summary: 120_000,
  naming: 90_000,
};
const GENERATE_TIMEOUT_DEFAULT_MS = 60_000;

function timeoutForIntent(intent: string): number {
  return GENERATE_TIMEOUT_MS[intent] ?? GENERATE_TIMEOUT_DEFAULT_MS;
}

async function generateInternal(
  req: AiGenerateRequest,
  windowName: string,
): Promise<AiResult<AiGenerateData>> {
  const startedAt = Date.now();
  const intent = req.intent?.trim() || "generate";
  const cfg = readConfigInternal();

  /** 统一的落日志入口：成功/失败都记，字段按需覆盖 */
  const writeLog = (fields: {
    rawOutput?: string;
    parsedOutput?: string;
    errorCode?: AiErrorCode;
    errorMessage?: string;
  }): void =>
    appendAiLog({
      window: windowName,
      intent,
      provider: cfg.provider,
      model: cfg.model || "(未设置)",
      systemPrompt: req.system,
      userPrompt: req.prompt,
      durationMs: Date.now() - startedAt,
      ...fields,
    });

  /** 统一的落产品事件入口（M1a）：trigger 一次 + 终态一次，均只记元数据 */
  const writeEvent = (step: "trigger" | "success" | "fallback", fields?: {
    durationMs?: number;
    errorCode?: string;
    itemCount?: number;
    charCount?: number;
    scope?: string;
  }): void =>
    logAiEvent({
      intent,
      step,
      provider: cfg.provider || undefined,
      model: cfg.model?.trim() || undefined,
      promptVer: promptVersionOf(intent) || undefined,
      durationMs: fields?.durationMs,
      errorCode: fields?.errorCode,
      itemCount: fields?.itemCount,
      charCount: fields?.charCount,
      scope: fields?.scope,
    });

  // L3 授权范围由调用方给（仅 L3 功能有值），原样落 ai_event.scope
  const scope = req.scope?.trim() || undefined;

  writeEvent("trigger", {
    // 只记字数不记正文（合规白名单，见 ai-domain-guard.test.ts）。
    // 口径 = 实际送模型的全部输入字数：用户提示词 + 装着书本上下文的 system 提示词。
    charCount: (req.prompt?.length ?? 0) + (req.system?.length ?? 0),
    scope,
  });

  if (!cfg.enabled) {
    const code: AiErrorCode = "not_configured";
    writeLog({ errorCode: code, errorMessage: aiErrorMessage(code) });
    writeEvent("fallback", { durationMs: Date.now() - startedAt, errorCode: code });
    return { ok: false, code, message: aiErrorMessage(code) };
  }
  if (!isValidAiEndpoint(cfg.endpoint)) {
    const code: AiErrorCode = "invalid_endpoint";
    writeLog({ errorCode: code, errorMessage: aiErrorMessage(code) });
    writeEvent("fallback", { durationMs: Date.now() - startedAt, errorCode: code });
    return { ok: false, code, message: aiErrorMessage(code) };
  }
  if (cfg.provider === "openai" && !cfg.apiKey) {
    const code: AiErrorCode = "missing_key";
    writeLog({ errorCode: code, errorMessage: aiErrorMessage(code) });
    writeEvent("fallback", { durationMs: Date.now() - startedAt, errorCode: code });
    return { ok: false, code, message: aiErrorMessage(code) };
  }
  if (!cfg.model.trim()) {
    const code: AiErrorCode = "model_not_found";
    const message = "未指定模型名，请先在设置里配置";
    writeLog({ errorCode: code, errorMessage: message });
    writeEvent("fallback", { durationMs: Date.now() - startedAt, errorCode: code });
    return { ok: false, code, message };
  }

  const reqSpec =
    cfg.provider === "ollama"
      ? buildOllamaRequest(cfg, req)
      : buildOpenAiRequest(cfg, req);

  try {
    const response = await net.fetch(reqSpec.url, {
      method: "POST",
      headers: reqSpec.headers,
      body: reqSpec.body,
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutForIntent(intent)),
    });

    if (!response.ok) {
      const code = httpStatusToError(response.status);
      writeLog({ errorCode: code, errorMessage: aiErrorMessage(code) });
      writeEvent("fallback", { durationMs: Date.now() - startedAt, errorCode: code });
      return { ok: false, code, message: aiErrorMessage(code) };
    }

    const raw = await response.text();
    const text = cfg.provider === "ollama" ? parseOllamaResponse(raw) : parseOpenAiResponse(raw);
    // item_count 只对起名（json-array 语义）有意义：润色/变换/续写/摘要都是 text
    // 输出，用 splitNameItems 去切会产生无意义噪声（评审 G6）。结构化条数应由
    // 渲染层 aiGenerateStructured 回传，主进程不该替 text 输出猜「条数」。
    const isNaming = intent === "naming";
    const items = isNaming ? splitNameItems(text) : [];
    writeLog({ rawOutput: text, parsedOutput: isNaming ? JSON.stringify(items) : undefined });
    writeEvent("success", {
      durationMs: Date.now() - startedAt,
      ...(isNaming ? { itemCount: items.length } : {}),
      scope,
    });
    return { ok: true, data: { text, items, model: cfg.model } };
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    const code: AiErrorCode =
      cfg.provider === "ollama" && /ECONNREFUSED|fetch failed/i.test(rawMsg)
        ? "ollama_unavailable"
        : networkErrorToCode(rawMsg);
    writeLog({ errorCode: code, errorMessage: aiErrorMessage(code) });
    writeEvent("fallback", { durationMs: Date.now() - startedAt, errorCode: code });
    return { ok: false, code, message: aiErrorMessage(code) };
  }
}

/** OpenAI 兼容响应：choices[0].message.content */
function parseOpenAiResponse(raw: string): string {
  try {
    const json = JSON.parse(raw) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return json.choices?.[0]?.message?.content ?? "";
  } catch {
    return "";
  }
}

/** Ollama 响应：response 字段 */
function parseOllamaResponse(raw: string): string {
  try {
    const json = JSON.parse(raw) as { response?: string };
    return json.response ?? "";
  } catch {
    return "";
  }
}

/** 把模型返回的文本拆成名字列表（按换行 / 顿号 / 逗号 / 序号前缀切） */
function splitNameItems(text: string): string[] {
  if (!text) return [];
  const cleaned = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.replace(/^(\d+[.、)）]|[-*·•])\s*/, "").trim())
    .filter(Boolean);
  // 若模型返回单行多个名字（顿号/逗号分隔），再切一次
  const out: string[] = [];
  for (const line of cleaned) {
    for (const part of line.split(/[、,，;；]/)) {
      const p = part.trim();
      if (p) out.push(p);
    }
  }
  return out;
}

// ── 内部：测试连接 ──


export function registerAiGenerateHandlers(): void {
  // ── 流式端点的一次性令牌（需求稿红线 C）──────────────────────────────
  // 渲染层每次发起流式请求前领一张，`ai-stream.ts` 的 protocol.handle
  // 核销即失效。**不要**改成「读配置时顺带下发」—— 令牌必须现领现用。
  ipcMain.handle("ai-stream-token", () => issueAiStreamToken());

  // ── 注入流式请求器（M4 / B5）：ai-stream.ts 的 protocol.handle 端点
  // 通过这里拿到「读配置 + 发流式请求」的能力，Key 解密全程在本文件内。
  // 复用 readConfigInternal + buildStreamRequest，与主进程非流式通道同源。
  //
  // 观测（2.10.1 补）：流式与非流式必须落同一套 `ai_log` / `ai_event`，
  // 否则「AI 记录」页看不到续写、看板上 continuation 只有 adopt/cancel
  // 没有 trigger → 采纳率的分母凭空消失。这里负责 trigger 与失败；
  // 「流什么时候读完 / 被中断」只有 ai-stream 知道，经 `onStreamEnd` 回传。
  setAiStreamRequester(async (body) => {
    const intent = body.intent?.trim() || "continuation";
    const startedAt = Date.now();
    // L3 授权范围（extract / summary 等整章授权场景），原样落 ai_event.scope
    const scope = body.scope?.trim() || undefined;

    let cfg: ReturnType<typeof readConfigInternal>;
    try {
      cfg = readConfigInternal();
    } catch {
      // ai.db 未就绪（未登录 / 正在退出）：此时 logAiEvent 也是 no-op，直接归一
      throw new AiStreamError("not_configured", aiErrorMessage("not_configured"), 503);
    }

    /** 统一的落日志入口（与 generateInternal 的 writeLog 同字段口径） */
    const writeLog = (fields: {
      rawOutput?: string;
      errorCode?: string;
      errorMessage?: string;
    }): void =>
      appendAiLog({
        window: body.windowName,
        intent,
        provider: cfg.provider,
        model: cfg.model || "(未设置)",
        systemPrompt: body.system,
        userPrompt: body.prompt,
        durationMs: Date.now() - startedAt,
        ...fields,
      });

    /** 统一的落事件入口（只记元数据） */
    const writeEvent = (
      step: "trigger" | "success" | "fallback" | "cancel",
      fields?: { durationMs?: number; errorCode?: string; charCount?: number },
    ): void =>
      logAiEvent({
        intent,
        step,
        provider: cfg.provider || undefined,
        model: cfg.model?.trim() || undefined,
        promptVer: promptVersionOf(intent) || undefined,
        durationMs: fields?.durationMs,
        errorCode: fields?.errorCode,
        charCount: fields?.charCount,
        scope,
      });

    /** 归一失败：记日志 + 记 fallback，再把「带 code 的中文错误」抛给 ai-stream */
    const fail = (code: AiErrorCode, message = aiErrorMessage(code)): never => {
      writeLog({ errorCode: code, errorMessage: message });
      writeEvent("fallback", { durationMs: Date.now() - startedAt, errorCode: code });
      throw new AiStreamError(code, message, code === "not_configured" ? 400 : 502);
    };

    writeEvent("trigger", {
      // 与非流式同口径：送模型的总输入字数（用户提示词 + system 上下文）
      charCount: (body.prompt?.length ?? 0) + (body.system?.length ?? 0),
    });

    if (!cfg.enabled) fail("not_configured");
    if (!isValidAiEndpoint(cfg.endpoint)) fail("invalid_endpoint");
    if (cfg.provider === "openai" && !cfg.apiKey) fail("missing_key");
    if (!cfg.model.trim()) fail("model_not_found", "未指定模型名，请先在设置里配置");

    const spec = buildStreamRequest(cfg, body);
    let response: Response;
    try {
      // 复用 net.fetch（Chromium 网络栈，自动跟随系统代理）。不设
      // AbortSignal.timeout：模型逐字输出期间不能按总时长截断；中断由渲染层
      // AbortController 经 protocol.handle 请求生命周期联动释放连接。
      response = await net.fetch(spec.url, {
        method: "POST",
        headers: spec.headers,
        body: spec.body,
        redirect: "follow",
      });
    } catch (error) {
      const rawMsg = error instanceof Error ? error.message : String(error);
      const code: AiErrorCode =
        cfg.provider === "ollama" && /ECONNREFUSED|fetch failed/i.test(rawMsg)
          ? "ollama_unavailable"
          : networkErrorToCode(rawMsg);
      return fail(code);
    }

    if (!response.ok) {
      fail(httpStatusToError(response.status));
    }

    return {
      response,
      provider: spec.provider,
      onStreamEnd: (outcome, output) => {
        const durationMs = Date.now() - startedAt;
        if (outcome === "ok") {
          writeLog({ rawOutput: output });
          writeEvent("success", { durationMs });
          return;
        }
        // 中断（用户关浮层 / 渲染层 abort / 30s 超时）**同样落 ai_log**：
        // 此前这一支只写 ai_event，于是「AI 记录」页里一次救援都看不到 ——
        // 卡文救援的 prompt 大、生成慢，用户提前关掉浮层是常态（真机反馈：
        // 「失败和成功都找不到记录」）。有输出的按正常调用留档，空输出记一条
        // cancelled，让作者至少能确认「这次请求确实发出去了」。
        const produced = output.trim().length > 0;
        writeLog(
          produced
            ? { rawOutput: output }
            : { errorCode: "cancelled", errorMessage: "已中断，未收到模型输出" },
        );
        writeEvent(produced ? "success" : "cancel", {
          durationMs,
          ...(produced ? { charCount: output.length } : {}),
        });
      },
    };
  });

  // 非流式生成（起名增强）
  ipcMain.handle(
    "ai-generate",
    async (event, payload: AiGenerateRequest | undefined): Promise<AiResult<AiGenerateData>> => {
      const windowName = resolveWindowName(event.sender);
      if (!payload || typeof payload.prompt !== "string" || payload.prompt.trim().length === 0) {
        return { ok: false, code: "internal", message: "生成描述不能为空" };
      }
      return generateInternal(
        {
          system: typeof payload.system === "string" ? payload.system : undefined,
          prompt: payload.prompt,
          count: typeof payload.count === "number" ? payload.count : undefined,
          temperature: typeof payload.temperature === "number" ? payload.temperature : undefined,
          intent: typeof payload.intent === "string" ? payload.intent : undefined,
        },
        windowName,
      );
    },
  );

}

