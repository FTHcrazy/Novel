/**
 * AI 模型调用 IPC handlers（AI 域，独立 ai.db）—— 注册外壳
 *
 * P2-14 拆分：本文件只做**域注册汇聚**，实现与 SQL 都在同目录
 * （共享配置读写 / 请求构造 / 错误归一在 `ai-handlers-shared.ts`）：
 * - generate：非流式 ai-generate / 流式请求器注入 / ai-stream-token
 * - config  ：ai-config-get / save / test / ollama-models / open-key-page
 * - logs    ：ai_log / ai_event 查询与统计、诊断包导出
 *
 * 这是 AI 请求在**主进程**发起的唯一通道，对 AGENTS.md §8.7「主进程不代理
 * HTTP」契约是**刻意豁免**（理由见 R-AI-03 架构决策第五节·A：凭据安全 + 端点
 * 无法枚举）。豁免的边界也在这里守住：
 *
 * - 只新增 `electronAPI.ai` 这一个语义化入口，**不是**通用 HTTP 转发通道；
 * - `api_key` 经 `safeStorage` 加密存 ai.db，解密只在主进程内部，Key 不下放；
 * - 发请求复用 `net.fetch`（Chromium 网络栈，自动跟随系统代理，无 CORS）。
 *
 * 边界：SQL 只出现在本目录各文件与 ai-db.ts；不导入 novel 任何模块。
 */
import { registerAiConfigHandlers } from "./ai-handlers-config";
import { registerAiGenerateHandlers } from "./ai-handlers-generate";
import { registerAiLogHandlers } from "./ai-handlers-logs";

export function registerAiHandlers(): void {
  registerAiGenerateHandlers();
  registerAiConfigHandlers();
  registerAiLogHandlers();
}
