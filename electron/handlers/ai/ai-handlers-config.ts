/**
 * AI 配置通道：ai-config-get / save / test / ollama-models / open-key-page。
 */

import { KEY_PROVIDER, KEY_ENDPOINT, KEY_MODEL, KEY_CONTEXT_LEN, KEY_L3_ENABLED, getConfig, setConfig, readConfigInternal, persistApiKey, normalizeOpenAiEndpoint, httpStatusToError, networkErrorToCode, aiErrorMessage, isValidAiEndpoint } from "./ai-handlers-shared";
import type { AiProvider, AiConfig, AiResult, AiErrorCode } from "./ai-handlers-shared";
import { appendAiLog } from "./ai-handlers-logs";
import { BrowserWindow, ipcMain, net, shell } from "electron";
import { logAlways } from "../../core/logger";
import { windowManager } from "../../core/window/windowManager";
import { resolveWindowName } from "../system/log-handlers";
import { keyPageOf } from "../../../src/shared/ai/ai-providers";

async function testConnectionInternal(windowName: string): Promise<AiResult<{ message: string }>> {
  const startedAt = Date.now();
  const cfg = readConfigInternal();
  const model = cfg.model || "(未设置)";

  /** 测试连接同样落日志（intent=test），便于排查「配置看着对却连不上」 */
  const writeLog = (fields: { errorCode?: AiErrorCode; errorMessage?: string }): void =>
    appendAiLog({
      window: windowName,
      intent: "test",
      provider: cfg.provider,
      model,
      durationMs: Date.now() - startedAt,
      ...fields,
    });

  if (!cfg.endpoint.trim()) {
    const code: AiErrorCode = "invalid_endpoint";
    writeLog({ errorCode: code, errorMessage: aiErrorMessage(code) });
    return { ok: false, code, message: aiErrorMessage(code) };
  }
  if (cfg.provider === "openai" && !cfg.apiKey) {
    const code: AiErrorCode = "missing_key";
    writeLog({ errorCode: code, errorMessage: aiErrorMessage(code) });
    return { ok: false, code, message: aiErrorMessage(code) };
  }

  try {
    if (cfg.provider === "ollama") {
      // Ollama：探测 /api/tags（列出已装模型，2s 短超时）
      const base = cfg.endpoint.trim().replace(/\/+$/, "");
      const response = await net.fetch(`${base}/api/tags`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (!response.ok) {
        writeLog({
          errorCode: "ollama_unavailable",
          errorMessage: aiErrorMessage("ollama_unavailable"),
        });
        return { ok: false, code: "ollama_unavailable", message: aiErrorMessage("ollama_unavailable") };
      }
      writeLog({});
      return { ok: true, data: { message: "已连接到本地 Ollama" } };
    }

    // OpenAI 兼容：发一个最小 chat 请求验证 Key + 模型（1 token 探活）
    const endpoint = normalizeOpenAiEndpoint(cfg.endpoint);
    const response = await net.fetch(`${endpoint}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.apiKey}`,
      },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: "user", content: "ping" }],
        max_tokens: 1,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const code = httpStatusToError(response.status);
      writeLog({ errorCode: code, errorMessage: aiErrorMessage(code) });
      return { ok: false, code, message: aiErrorMessage(code) };
    }
    writeLog({});
    return { ok: true, data: { message: "连接成功" } };
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    const code: AiErrorCode =
      cfg.provider === "ollama" && /ECONNREFUSED|fetch failed/i.test(rawMsg)
        ? "ollama_unavailable"
        : networkErrorToCode(rawMsg);
    writeLog({ errorCode: code, errorMessage: aiErrorMessage(code) });
    return { ok: false, code, message: aiErrorMessage(code) };
  }
}

// ── 注册 ──

/**
 * 配置落库成功 → 告诉所有窗口「AI 配置变了」（REQ-063）。
 *
 * 为什么必须有这条广播：AI 总开关关掉之后，**所有 AI 入口都不再渲染**，
 * 而入口散布在作品窗口的六个位置、以及设置窗口自己的导航里。这些窗口早就
 * 开着了，只在挂载时读一次配置的话，用户改完开关得重开窗口才看得到效果
 * —— 表现就是「开关点了没用」。
 *
 * 为什么不排除发送窗口（与 `global-setting-changed` 的防回声惯例不同）：
 * 设置窗口**本身**也是这条事件的消费者 —— 它要靠重读来收掉「AI 记录 /
 * 用量与效果」两页。监听方只做「重读配置」这一件幂等的事（不写库、不改草稿），
 * 回声不可能形成回环；而排掉发送方，就等于让设置窗口自己停在旧状态。
 *
 * 载荷只带 `enabled`（唯一决定「全量收束与否」的字段），监听方拿它记日志 /
 * 早退即可，其余字段一律以 `ai-config-get` 重读为准 —— 载荷里塞完整配置会
 * 造出「两份配置」的第二事实源。
 */
function notifyConfigChanged(event: Electron.IpcMainInvokeEvent): void {
  const senderWin = BrowserWindow.fromWebContents(event.sender);
  const sender = senderWin ? windowManager.getNameOf(senderWin) : undefined;
  const enabled = getConfig("enabled") === "1";
  windowManager.broadcast("ai-config-changed", { enabled });
  logAlways("debug", sender ?? "main", "ai", `配置已保存，广播 ai-config-changed（enabled=${enabled}）`);
}


export function registerAiConfigHandlers(): void {
  // 读配置（Key 永不返回：只回 hasApiKey 布尔）
  ipcMain.handle("ai-config-get", async (): Promise<AiConfig> => {
    const cfg = readConfigInternal();
    return {
      enabled: cfg.enabled,
      provider: cfg.provider,
      endpoint: cfg.endpoint,
      model: cfg.model,
      hasApiKey: cfg.apiKey.length > 0,
      contextLen: cfg.contextLen,
      l3Enabled: cfg.l3Enabled,
    };
  });

  /*
   * 保存配置。apiKey 的语义是「留空 = 不改 Key」而不是「清空」：
   * 渲染层的 Key 输入框永远从空串起步（明文 Key 不回流渲染层），用户只是
   * 切一下开关、改个模型名再保存，载荷里的 apiKey 必然是空串 —— 若按
   * 「空串 = 清空」处理，任何一次普通保存都会把已存的 Key 抹掉
   * （真机反馈「切换 AI 助手开关后 Key 丢了」正是这个）。当前 UI 没有
   * 「清除 Key」入口，需要清空时由用户在输入框里删到空再……同样做不到 ——
   * 所以空串一律保持原值；将来若要做显式清除，加一个独立的布尔字段。
   */
  ipcMain.handle(
    "ai-config-save",
    async (
      event,
      payload: {
        enabled?: boolean;
        provider?: AiProvider;
        endpoint?: string;
        model?: string;
        apiKey?: string;
        contextLen?: number;
        l3Enabled?: boolean;
      } | undefined,
    ): Promise<{ ok: boolean; error?: string }> => {
      if (!payload || typeof payload !== "object") {
        return { ok: false, error: "参数无效" };
      }
      try {
        if (typeof payload.enabled === "boolean") {
          setConfig("enabled", payload.enabled ? "1" : "0");
        }
        if (typeof payload.provider === "string") {
          if (payload.provider !== "openai" && payload.provider !== "ollama") {
            return { ok: false, error: "未知模型服务类型" };
          }
          setConfig(KEY_PROVIDER, payload.provider);
        }
        if (typeof payload.endpoint === "string") {
          const endpoint = payload.endpoint.trim();
          // 空 = 未配置（由 generate 侧拦截）；非空必须是 http(s)，
          // 防 Key 经 Authorization 头被带去任意协议地址
          if (endpoint && !isValidAiEndpoint(endpoint)) {
            return { ok: false, error: "服务地址必须以 http:// 或 https:// 开头" };
          }
          setConfig(KEY_ENDPOINT, endpoint);
        }
        if (typeof payload.model === "string") {
          setConfig(KEY_MODEL, payload.model.trim());
        }
        // 只有非空才覆盖；空串 = 保持已存的 Key 不变（见上方语义说明）
        if (typeof payload.apiKey === "string" && payload.apiKey.trim()) {
          persistApiKey(payload.apiKey.trim());
        }
        if (typeof payload.contextLen === "number" && payload.contextLen > 0) {
          setConfig(KEY_CONTEXT_LEN, String(Math.floor(payload.contextLen)));
        }
        if (typeof payload.l3Enabled === "boolean") {
          setConfig(KEY_L3_ENABLED, payload.l3Enabled ? "1" : "0");
        }
        notifyConfigChanged(event);
        return { ok: true };
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        return { ok: false, error: raw || "保存失败" };
      }
    },
  );

  // 测试连接
  ipcMain.handle(
    "ai-config-test",
    async (event): Promise<AiResult<{ message: string }>> =>
      testConnectionInternal(resolveWindowName(event.sender)),
  );


  /**
   * 列出本地 Ollama 已下载的模型（R-AI-01 FR-06）。
   *
   * 走 Ollama 原生 `/api/tags`（不是 OpenAI 兼容端点，返回结构不同）。
   * 让用户从列表里选而不是手打模型名：手打错一个字符，要到「测试连接」
   * 才报「模型不存在」，而且很难看出错在哪。
   *
   * 只读探测，不读配置里的 Key、不写 ai_log（它不属于「AI 调用」，
   * 进了日志会污染耗时统计）。
   */
  ipcMain.handle(
    "ai-ollama-models",
    async (
      event,
      payload?: { endpoint?: string },
    ): Promise<{ ok: true; models: string[] } | { ok: false; error: string }> => {
      const endpoint =
        (payload?.endpoint ?? "").trim() ||
        readConfigInternal().endpoint ||
        "http://localhost:11434";
      if (!isValidAiEndpoint(endpoint)) {
        return { ok: false, error: "服务地址必须以 http:// 或 https:// 开头" };
      }
      const url = `${endpoint.replace(/\/+$/, "")}/api/tags`;
      try {
        const response = await net.fetch(url, {
          method: "GET",
          redirect: "follow",
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) {
          return { ok: false, error: `本地服务返回 ${response.status}` };
        }
        const json = (await response.json()) as {
          models?: Array<{ name?: string; model?: string }>;
        };
        const models = (json.models ?? [])
          .map((item) => (item.name ?? item.model ?? "").trim())
          .filter((name) => name.length > 0);
        return { ok: true, models };
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        logAlways("debug", resolveWindowName(event.sender), "ai", `[ollama] 列模型失败: ${raw}`);
        return {
          ok: false,
          error: /ECONNREFUSED|fetch failed/i.test(raw)
            ? "未检测到本地 Ollama 服务，请先启动 Ollama"
            : "读取模型列表超时，请检查服务地址",
        };
      }
    },
  );

  /**
   * 打开服务商的「申请 API Key」页面（R-AI-01 FR-05）。
   *
   * 渲染层只传 endpoint，URL 由主进程用 `keyPageOf` 查表得到 ——
   * `shell.openExternal` 的入参永远来自受控常量，不是调用方给的任意地址。
   * 未收录的服务商返回 `ok:false`，界面据此不显示入口。
   */
  ipcMain.handle(
    "ai-open-key-page",
    async (event, payload?: { endpoint?: string }): Promise<{ ok: boolean }> => {
      const endpoint = (payload?.endpoint ?? "").trim() || readConfigInternal().endpoint;
      const url = keyPageOf(endpoint);
      if (!url) return { ok: false };
      try {
        await shell.openExternal(url);
        return { ok: true };
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error);
        logAlways("warn", resolveWindowName(event.sender), "ai", `[key-page] 打开失败: ${raw}`);
        return { ok: false };
      }
    },
  );
}

