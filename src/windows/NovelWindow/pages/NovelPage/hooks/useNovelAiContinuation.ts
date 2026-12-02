import { useCallback, useRef, useState } from "react";
import type { RefObject } from "react";
import { tracePerf } from "../../../perf-trace";
import { formatThousands } from "../novel-utils";
import {
  assembleContinuationStreamSpec,
  collectBookContext,
  matchEntitiesInText,
  normalizeContinuationText,
  type BookSnapshot,
} from "@/shared/ai/context";
import {
  aiGenerateStream,
  getAiConfig,
  logAiEvent,
  type AiStreamHandle,
} from "@/shared/ai/ai-client";
import {
  createOllamaAccumulator,
  createOpenAiSseAccumulator,
} from "@/shared/ai/ai-stream-parse";
import type { EditorPaneHandle } from "../components/EditorPane";
import type { NovelModal, NovelPageData, NovelPageView } from "./novel-ai-types";

/**
 * AI 续写（R-AI-07 / B5 流式）。
 *
 * 从 `useNovelPage` 拆出来的第四块（P2-11 第二刀）。它比润色多两件事：
 * 1. **流式**：逐段 append 到浮层（打字机），作者可随时中断保留已生成部分；
 * 2. **多流重入**：靠 `continuationSeqRef` 序号作废旧流的后续写入 ——
 *    单靠一个 stream ref，重试时旧流的 catch 会把新流的 `streaming` 置 false，
 *    旧流收尾还会把 ref 清空，让新流再也 abort 不掉。
 *
 * 三个不许退化的点：
 * - `loading` 在首字到达前必须为 true（否则先闪一句「本次没有产出」）；
 * - provider 必须在建立流**之前**取到（放在之后，首块会攒成一大段，像非流式）；
 * - 确认插入用**快照光标**而不是当前选区（流式期间作者可能选中了别处）。
 */
export interface NovelAiContinuationContext {
  data: NovelPageData;
  view: NovelPageView;
  modal: NovelModal;
  bookSnapshot: BookSnapshot;
  activeOutlineNode: string | undefined;
  editorPaneRef: RefObject<EditorPaneHandle | null>;
}

export function useNovelAiContinuation({
  data,
  view,
  modal,
  bookSnapshot,
  activeOutlineNode,
  editorPaneRef,
}: NovelAiContinuationContext) {
  /** 续写浮层状态（R-AI-07 / B5 流式）：null = 未打开 */
  const [continuation, setContinuation] = useState<{
    /** 光标绝对偏移（确认插入时用它定位） */
    cursor: number;
    /** 已流式生成的正文；空 = 尚未产出或生成中 */
    text: string;
    /** 是否正在流式生成（逐字输出中） */
    streaming: boolean;
    loading: boolean;
    error: string | null;
  } | null>(null);

  /** 当前流式句柄（用于中断）：切换 / 关闭 / 重试时 abort 上一个 */
  const continuationStreamRef = useRef<AiStreamHandle | null>(null);

  /** 前文截断上限（字）：续写只带光标前一段，不把整章塞进 prompt */
  const CONTINUATION_BEFORE_CHARS = 1000;

  /**
   * 流序号：每次发起 / 中断自增。
   *
   * 为什么需要它：单 `continuationStreamRef` + 单状态在多流重入时会串味 ——
   * 重试时旧流的 catch 会把**新流**的 `streaming` 置 false；旧流收尾还会把
   * ref 清空，让新流再也 abort 不掉。序号让「旧流的后续写入」整体作废。
   */
  const continuationSeqRef = useRef(0);

  /** 中断当前续写流（B5）：释放连接，保留已生成部分 */
  const abortContinuation = useCallback((): void => {
    continuationStreamRef.current?.abort();
    continuationStreamRef.current = null;
    continuationSeqRef.current += 1;
  }, []);

  /**
   * 发起一次续写请求（B5 流式版）。
   *
   * 光标停在卡住的地方（无选区），取光标前 N 字作前文，AI 顺着往下写一段，
   * **逐字流式输出**（打字机），作者可随时中断保留已生成部分。确认后才
   * `insertText`（可 Ctrl+Z 撤销）。
   */
  const runContinuation = useCallback(async (): Promise<void> => {
    const before = editorPaneRef.current?.getTextBeforeCursor(CONTINUATION_BEFORE_CHARS);
    if (!before || !before.text.trim()) {
      view.showToast("先到正文里点一下要续写的位置", "warning");
      return;
    }

    // 中断上一个在途流（重试 / 换一批时先断开旧的），并作废旧流的后续写入
    abortContinuation();
    const seq = continuationSeqRef.current;
    /** 本次流的句柄：catch 里据此区分「主动中断」与「真失败」 */
    let streamed: AiStreamHandle | null = null;

    // 打开（或重置）浮层为流式态，快照光标偏移（确认时用它精确定位）。
    // `loading` 必须为 true：首字到达前浮层要显示「正在续写…」，
    // 否则会先闪一句「（本次没有产出续写内容）」，看着像没在生成。
    setContinuation({
      cursor: before.cursor,
      text: "",
      streaming: true,
      loading: true,
      error: null,
    });

    /** 只接受「本次流」的状态写入：旧的 catch / 旧块回来时一律丢弃 */
    const patch = (
      next: Partial<{
        text: string;
        streaming: boolean;
        loading: boolean;
        error: string | null;
      }>,
    ): void => {
      if (continuationSeqRef.current !== seq) return;
      setContinuation((prev) => (prev ? { ...prev, ...next } : prev));
    };

    // 前文命中的人物卡（续写必须知道「接着写的是谁的戏」）
    const characters = matchEntitiesInText(before.text, bookSnapshot.entities);
    // 上一章的 AI 摘要（R-AI-09 的第二消费方）：章节顺序以卷分组为准，
    // 与摘要 / 目录同源。这里只负责「取」，是否真注入由模板层按前文长度决定
    // （`CONTINUATION_SUMMARY_MIN_BEFORE_CHARS`）——阈值只能有一个产地。
    const orderedChapters = data.groups.flatMap((group) => group.chapters);
    const activeIndex = orderedChapters.findIndex((item) => item.id === data.activeChapterId);
    const previousSummary =
      activeIndex > 0 ? orderedChapters[activeIndex - 1]?.aiSummary?.trim() : undefined;
    const context = collectBookContext(bookSnapshot, "continuation");
    const spec = assembleContinuationStreamSpec(context, {
      before: before.text,
      characters,
      // 大纲节点（2.10.1 接线）：模板早就支持，此前调用方没传，等于白写
      ...(activeOutlineNode ? { outlineNode: activeOutlineNode } : {}),
      ...(previousSummary ? { previousSummary } : {}),
    });

    const contStart = Date.now();
    try {
      // ⚠️ provider 必须在建立流**之前**取到：放在流建立之后会让首块在
      // 等待这次 IPC 的时间里攒起来，第一个 delta 一次吐出好几句，
      // 观感就是「不是流式，一段一段蹦」。
      const provider = (await getAiConfig()).provider;
      const handle = await aiGenerateStream({
        system: spec.system,
        prompt: spec.prompt,
        intent: "continuation",
      });
      streamed = handle;
      if (continuationSeqRef.current !== seq) {
        // 等首个响应期间已被新一次续写/关闭取代：立刻释放这条连接
        handle.abort();
        return;
      }
      continuationStreamRef.current = handle;

      // 按 provider 选解析器：OpenAI SSE / Ollama 逐行 JSON
      const accumulator =
        provider === "ollama"
          ? createOllamaAccumulator()
          : createOpenAiSseAccumulator();

      let accText = "";
      // 逐段读流，把增量 append 到浮层（打字机）。展示的是**规整后**的文本：
      // 行首缩进空格剥掉、空行口径跟前文对齐，避免预览与插入结果不一致
      const push = (delta: string): void => {
        accText += delta;
        patch({
          text: normalizeContinuationText(accText, before.text),
          streaming: true,
          loading: false,
        });
      };
      for (;;) {
        if (continuationSeqRef.current !== seq) return;
        const chunk = await handle.readChunk();
        if (chunk === null) break;
        const delta = accumulator.push(chunk);
        if (delta) push(delta);
      }
      // 冲刷残留缓冲
      const tail = accumulator.flush();
      if (tail) push(tail);
      if (continuationSeqRef.current !== seq) return;

      continuationStreamRef.current = null;

      const finalText = normalizeContinuationText(accText, before.text);
      tracePerf("ai", "continuation", {
        durationMs: Date.now() - contStart,
        status: "ok",
        extra: { chars: finalText.length },
      });
      if (!finalText.trim() || finalText.trim() === before.text.trim()) {
        patch({
          text: finalText,
          streaming: false,
          loading: false,
          error: "这次没有产出有效续写，换个位置或重试",
        });
        return;
      }
      patch({ text: finalText, streaming: false, loading: false, error: null });
    } catch (error) {
      // 被新一次续写 / 关闭取代：本次结果整体作废，不要碰当前浮层
      if (continuationSeqRef.current !== seq) return;
      continuationStreamRef.current = null;
      tracePerf("ai", "continuation", {
        durationMs: Date.now() - contStart,
        status: streamed?.done ? "cancel" : "error",
      });
      // 主动中断（abort）不算错误：已生成部分保留，浮层进入「可确认」态
      if (streamed?.done) {
        patch({ streaming: false, loading: false });
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      patch({ streaming: false, loading: false, error: message || "续写失败，请重试" });
    }
  }, [view, bookSnapshot, abortContinuation, activeOutlineNode, data.groups, data.activeChapterId]);

  /** 确认流式续写结果：插到**快照光标**处，光标落到插入末尾 */
  const handleContinuationConfirm = useCallback(
    (text: string): void => {
      if (!continuation || !text) return;
      const pane = editorPaneRef.current;
      if (!pane) {
        view.showToast("编辑器还没就绪，暂时无法插入", "warning");
        return;
      }
      // 用快照光标而不是「当前选区」：流式期间作者可能随手选中别的段落，
      // 走 insertText 会命中 replaceSelection 分支，把那一段覆盖掉（2.10.1）。
      pane.replaceRange(continuation.cursor, continuation.cursor, text);
      setContinuation(null);
      view.showToast("已插入续写，可直接修改或继续");
      // 采纳上报（M1a）：续写确认插入即采纳
      void logAiEvent({ intent: "continuation", step: "adopt" });
    },
    [continuation, view],
  );

  /** 关闭续写浮层：不写入，清空状态 */
  const handleContinuationClose = useCallback((): void => {
    // 有产出而关闭 = 放弃（cancel）
    if (continuation && continuation.text.trim()) {
      void logAiEvent({ intent: "continuation", step: "cancel" });
    }
    abortContinuation();
    setContinuation(null);
  }, [continuation, abortContinuation]);

  /** 「重新生成」：中断当前流，重新发起续写（沿用光标处） */
  const handleContinuationRetry = useCallback((): void => {
    // 浮层里的「重新生成 / 重试」不再二次确认：作者刚刚已经确认过一次
    void runContinuation();
  }, [runContinuation]);

  /**
   * 续写入口（顶栏 / 悬浮按钮）：**先确认再发起**（REQ-060）。
   *
   * 之前点一下就直接发请求：误触即烧额度、正文前文也会立刻发到模型服务，
   * 而作者连「这一次要发多少字、模型是谁」都没看见。确认框里写清这三件事，
   * 一次点击换一次知情。
   */
  const requestContinuation = useCallback((): void => {
    const before = editorPaneRef.current?.getTextBeforeCursor(CONTINUATION_BEFORE_CHARS);
    if (!before || !before.text.trim()) {
      view.showToast("先到正文里点一下要续写的位置", "warning");
      return;
    }
    modal.confirm({
      title: "开始 AI 续写？",
      content: `将把光标前的约 ${formatThousands(before.text.length)} 字发送给你配置的模型服务；生成结果先预览，确认后才插入正文。`,
      okText: "开始续写",
      cancelText: "取消",
      onOk: () => {
        void runContinuation();
      },
    });
  }, [modal, runContinuation, view]);

  return {
    continuation,
    /** 中断当前流（页面层暴露为「停止生成」） */
    abortContinuation,
    runContinuation,
    handleContinuationConfirm,
    handleContinuationClose,
    handleContinuationRetry,
    requestContinuation,
  };
}

export type NovelAiContinuation = ReturnType<typeof useNovelAiContinuation>;
