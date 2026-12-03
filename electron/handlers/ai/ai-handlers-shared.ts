/**
 * AI 域 handlers 共享层：配置项 key / DTO / 配置读写 / 请求构造 / 错误归一。
 *
 * 由 ai-handlers.ts（P2-14 拆分）按域拆出；api_key 经 safeStorage 加密、Key 不下放
 * 的安全边界见各域文件与 AGENTS.md §8.7 豁免说明。
 */

import { safeStorage } from "electron";
import { aiGet, aiRun } from "../../ai/ai-db";

export const KEY_PROVIDER = "provider"; // "openai" | "ollama"
export const KEY_ENDPOINT = "endpoint"; // OpenAI 兼容地址（含 /v1）或 Ollama 地址
export const KEY_MODEL = "model"; // 模型名
export const KEY_API_KEY_ENC = "api_key_enc"; // safeStorage 加密串，无 Key（Ollama）时为空
export const KEY_CONTEXT_LEN = "context_len"; // 上下文长度（用于截断策略）
export const KEY_L3_ENABLED = "l3_enabled"; // L3 总开关（允许 AI 读取整章内容，M5）

// ── DTO（与 preload / electron.d.ts 保持一致）──

export type AiProvider = "openai" | "ollama";

export interface AiConfig {
  /** 是否已启用 AI（总开关，存 ai_config.enabled） */
  enabled: boolean;
  provider: AiProvider;
  endpoint: string;
  model: string;
  /** 是否已填 API Key（不返回明文；Ollama 无需 Key 恒为 false） */
  hasApiKey: boolean;
  contextLen: number;
  /** L3 总开关（允许 AI 读取整章内容，M5；默认关，首次触发 L3 功能时引导开启） */
  l3Enabled: boolean;
}

/** 统一调用结果：ok=true 带结果；ok=false 带归一化错误 */
export type AiResult<T> =
  | { ok: true; data: T }
  | { ok: false; code: AiErrorCode; message: string };

/** 错误码（R-AI-01 FR-10 错误归一的机器可读形态，渲染层按 code 定文案/交互） */
export type AiErrorCode =
  | "not_configured" // 未配置 AI / 未启用
  | "missing_key" // OpenAI 模式缺 Key
  | "invalid_endpoint" // 地址非法
  | "auth_invalid" // 401 Key 无效
  | "quota_exceeded" // 402 额度不足
  | "rate_limited" // 429 限流
  | "model_not_found" // 404 模型不存在
  | "timeout" // 超时
  | "network" // 网络不可达
  | "ollama_unavailable" // 本地 Ollama 未启动
  | "internal"; // 其它

/**
 * endpoint 协议白名单：只允许 http(s)。
 *
 * `ai-generate` / `ai-config-test` 会带上 `Authorization: Bearer <Key>`，
 * endpoint 若允许任意协议（file: / ftp: / 自定义 scheme），渲染层把保存的
 * endpoint 指到非 http 地址时 Key 会被带到意料之外的地方。保存、列模型、
 * 生成三处统一走这里校验。
 */
export function isValidAiEndpoint(endpoint: string): boolean {
  return /^https?:\/\/\S+/i.test(endpoint);
}

/** 生成请求（首版非流式；起名增强走这条） */
export interface AiGenerateRequest {
  /** 系统提示词（可空，由调用方拼装，主进程不解释业务语义） */
  system?: string;
  /** 用户提示词（必填，描述/上下文） */
  prompt: string;
  /** 期望返回条数（起名用；模型不保证恰好返回该数量，客户端需过滤补齐） */
  count?: number;
  /** 采样温度（可空，用默认） */
  temperature?: number;
  /** 功能意图（naming / polish / test …），仅用于调用日志归类 */
  intent?: string;
  /**
   * L3 授权范围（chapter / selection / recent3），仅 L3 功能传。
   * 与 `src/shared/ai/ai-types.ts` 的 `AiGenerateRequest` 保持一致（两份 DTO 一对一）。
   * 原样落 `ai_event.scope`：范围决定实际发多少正文，不落台账就没法统计。
   */
  scope?: string;
}

export interface AiGenerateData {
  /** 模型原始返回文本 */
  text: string;
  /** 起名场景：解析出的名字列表；非起名场景为空数组 */
  items: string[];
  /** 实际使用的模型名（G8-③：随生成响应回带，省去渲染层二次 getAiConfig 取 model） */
  model: string;
}

/** 一条 AI 调用日志（ai_log 表行，见 ai-context-and-output-spec.md 第八节） */
export interface AiLogRow {
  id: number;
  intent: string;
  provider: string;
  model: string;
  system_prompt: string | null;
  user_prompt: string | null;
  raw_output: string | null;
  parsed_output: string | null;
  error_code: string | null;
  error_message: string | null;
  duration_ms: number;
  prompt_version: string | null;
  created_at: string;
}

// ── 内部：配置读写（Key 加密/解密）──

export function getConfig(key: string): string | null {
  const row = aiGet("SELECT value FROM ai_config WHERE key = ?", [key]) as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

export function setConfig(key: string, value: string): void {
  aiRun(
    "INSERT OR REPLACE INTO ai_config (key, value, updated_at) VALUES (?, ?, datetime('now', 'localtime'))",
    [key, value],
  );
}

/** 读完整 AI 配置；Key 解密为内存明文（仅主进程内部持有，绝不返回渲染层） */
export function readConfigInternal(): {
  enabled: boolean;
  provider: AiProvider;
  endpoint: string;
  model: string;
  apiKey: string;
  contextLen: number;
  l3Enabled: boolean;
} {
  const provider = (getConfig(KEY_PROVIDER) ?? "openai") as AiProvider;
  const endpoint = getConfig(KEY_ENDPOINT) ?? "";
  const model = getConfig(KEY_MODEL) ?? "";
  const apiKeyEnc = getConfig(KEY_API_KEY_ENC) ?? "";
  const contextLen = Number(getConfig(KEY_CONTEXT_LEN) ?? "32000");
  const enabled = getConfig("enabled") === "1";
  const l3Enabled = getConfig(KEY_L3_ENABLED) === "1";
  let apiKey = "";
  if (apiKeyEnc) {
    try {
      apiKey = safeStorage.decryptString(Buffer.from(apiKeyEnc, "base64"));
    } catch {
      // 解密失败（如系统换密钥 / 损坏）：视为无 Key，由上层归一为「密钥已失效」
      apiKey = "";
    }
  }
  return { enabled, provider, endpoint, model, apiKey, contextLen, l3Enabled };
}

/** 把 API Key 加密后落库（调用方保证非空：空串在 ai-config-save 处即被拦截） */
export function persistApiKey(apiKey: string): void {
  if (!apiKey) {
    setConfig(KEY_API_KEY_ENC, "");
    return;
  }
  if (!safeStorage.isEncryptionAvailable()) {
    // 加密不可用：拒绝保存 Key，绝不明文落盘（R-AI-04 预研点 3 的硬边界）
    throw new Error("系统不支持安全存储，无法保存 API Key");
  }
  const enc = safeStorage.encryptString(apiKey).toString("base64");
  setConfig(KEY_API_KEY_ENC, enc);
}

// ── 内部：请求路由 ──

/**
 * OpenAI 兼容地址规范化：**只做必要清理，不替用户补路径**。
 *
 * - 去尾部斜杠；
 * - 若用户直接粘贴了完整请求地址（结尾带 `/chat/completions`），剥掉该尾部
 *   保留 base（否则后续拼 `/chat/completions` 会双重路径）；
 * - **不再自动补 `/v1`**：各家版本路径不一（/v1、/v2、/v4、/compatible-mode/v1），
 *   自动补会篡改用户意图（如讯飞 /v2 被拼成 /v2/v1）。缺版本段时由服务端
 *   报错 + 提示文案引导用户自己补全。
 */
export function normalizeOpenAiEndpoint(endpoint: string): string {
  let url = endpoint.trim().replace(/\/+$/, "");
  if (!url) return "";
  url = url.replace(/\/chat\/completions$/i, "");
  return url;
}

/** 构造 OpenAI 兼容的 /chat/completions 请求 */
export function buildOpenAiRequest(cfg: ReturnType<typeof readConfigInternal>, req: AiGenerateRequest) {
  const endpoint = normalizeOpenAiEndpoint(cfg.endpoint);
  const messages: Array<{ role: string; content: string }> = [];
  if (req.system) messages.push({ role: "system", content: req.system });
  messages.push({ role: "user", content: req.prompt });
  return {
    url: `${endpoint}/chat/completions`,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.apiKey}`,
      "User-Agent": "Novel",
    },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      temperature: req.temperature,
      // 起名要一批：让模型尽量多返回；具体数量由客户端解析后过滤
      n: 1,
      stream: false,
    }),
  };
}

/** 构造 Ollama /api/generate 请求（本地模型，无 Key） */
export function buildOllamaRequest(cfg: ReturnType<typeof readConfigInternal>, req: AiGenerateRequest) {
  const base = cfg.endpoint.trim().replace(/\/+$/, "");
  const prompt = req.system ? `${req.system}\n\n${req.prompt}` : req.prompt;
  return {
    url: `${base}/api/generate`,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: cfg.model,
      prompt,
      stream: false,
      options: req.temperature != null ? { temperature: req.temperature } : undefined,
    }),
  };
}

/**
 * 构造流式请求（M4 / B5）：与 buildOpenAiRequest / buildOllamaRequest 同构，
 * 唯一差别是 `stream: true`（OpenAI 走 SSE；Ollama 走逐行 JSON 流）。
 *
 * 端点 URL 与 body 均不含 Key —— Key 只在 Authorization header（OpenAI）或
 * 根本无需（Ollama），守卫断言钉死「端点 URL 不含 Key」这条不变量。
 */
export function buildStreamRequest(
  cfg: ReturnType<typeof readConfigInternal>,
  req: { system?: string; prompt: string; temperature?: number },
): { url: string; headers: Record<string, string>; body: string; provider: AiProvider } {
  if (cfg.provider === "ollama") {
    const base = cfg.endpoint.trim().replace(/\/+$/, "");
    const prompt = req.system ? `${req.system}\n\n${req.prompt}` : req.prompt;
    return {
      url: `${base}/api/generate`,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: cfg.model,
        prompt,
        stream: true,
        options: req.temperature != null ? { temperature: req.temperature } : undefined,
      }),
      provider: "ollama",
    };
  }
  const endpoint = normalizeOpenAiEndpoint(cfg.endpoint);
  const messages: Array<{ role: string; content: string }> = [];
  if (req.system) messages.push({ role: "system", content: req.system });
  messages.push({ role: "user", content: req.prompt });
  return {
    url: `${endpoint}/chat/completions`,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.apiKey}`,
      "User-Agent": "Novel",
    },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      temperature: req.temperature,
      stream: true,
    }),
    provider: "openai",
  };
}

/** 从 HTTP 状态码归一错误 */
export function httpStatusToError(status: number): AiErrorCode {
  if (status === 401) return "auth_invalid";
  if (status === 402) return "quota_exceeded";
  if (status === 429) return "rate_limited";
  if (status === 404) return "model_not_found";
  return "internal";
}

/** 从网络异常信息归一错误 */
export function networkErrorToCode(raw: string): AiErrorCode {
  if (/timed?\s?out|timeout/i.test(raw)) return "timeout";
  if (/ECONNREFUSED|ENOTFOUND|fetch failed|ERR_|network/i.test(raw)) return "network";
  return "internal";
}

/** 错误码 → 可读文案（渲染层可直接展示；也按 code 走专属交互） */
export function aiErrorMessage(code: AiErrorCode): string {
  switch (code) {
    case "not_configured":
      return "尚未配置 AI，请先在设置里启用并填写模型";
    case "missing_key":
      return "未填写 API Key，请先在设置里配置";
    case "invalid_endpoint":
      return "模型接口地址无效，请检查";
    case "auth_invalid":
      return "API Key 无效（401），请重新填写";
    case "quota_exceeded":
      return "模型额度不足（402），请充值或更换 Key";
    case "rate_limited":
      return "请求过于频繁（429），请稍后再试";
    case "model_not_found":
      return "接口返回 404：请检查模型名是否正确，或接口地址是否为 OpenAI 兼容的 base 地址（如 https://xxx/v1）";
    case "timeout":
      return "请求超时，请检查网络后重试";
    case "network":
      return "网络连接失败，请检查网络或代理设置";
    case "ollama_unavailable":
      return "本地 Ollama 未启动，请先启动 Ollama";
    case "internal":
      return "AI 调用失败，请稍后重试";
  }
}

// ── 内部：调用日志（调优支撑，见 ai-context-and-output-spec.md 第八节）──

/** 日志字段长度上限：避免长章节/长输出撑爆日志表 */
