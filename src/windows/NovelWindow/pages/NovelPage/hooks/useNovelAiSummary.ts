import { useCallback, useMemo, useState } from "react";
import { tracePerf } from "../../../perf-trace";
import { formatThousands } from "../novel-utils";
import { undoSummaryBatch } from "../services/novel-service";
import {
  buildPromptSpec,
  collectBookContext,
  parseSummaryReply,
  type BookSnapshot,
  type ChapterScopePayload,
} from "@/shared/ai/context";
import { estimateText } from "@/shared/ai/ai-estimate";
import { aiGenerateStreamToText, logAiEvent } from "@/shared/ai/ai-client";
import { makeAiProvenance, newBatchId } from "@/shared/ai/ai-provenance";
import type { L3Scope } from "@/shared/ai/ai-consent";
import type {
  NovelAiAvailability,
  NovelAiConsent,
  NovelModal,
  NovelPageData,
  NovelPageOutline,
  NovelPageView,
} from "./novel-ai-types";

/**
 * AI 章节摘要（R-AI-09）。
 *
 * 从 `useNovelPage` 拆出来的第五块（P2-11 第二刀）。它是 AI 五域里唯一
 * **生成即落库**的一条（续写要确认、抽取要勾选），所以三条约束格外硬：
 *
 * 1. **每次生成前都确认**（REQ-060）：授权弹窗回答「允不允许」，确认框回答
 *    「这一次要不要」。旧行为是授权过一次之后此后每章点图标就直接生成并落库，
 *    作者以为只是「看看」，实际已在扣额度、也在发整章正文；
 * 2. **确认之前不打开面板**：`loading: true` 只能在 `start` 里产生，否则弹窗
 *    背后会浮着一块「正在生成摘要…」，既像已经发了请求，又挡住正文；
 * 3. **一句话梗概不擅自覆盖**：本章已有手写梗概时只放进 `noteConflict` 等
 *    作者亲手点「覆盖为这句」——覆盖抹掉的是他自己写的字。
 */
export interface NovelAiSummaryContext {
  data: NovelPageData;
  view: NovelPageView;
  modal: NovelModal;
  outline: NovelPageOutline;
  aiAvailability: NovelAiAvailability;
  aiConsent: NovelAiConsent;
  bookSnapshot: BookSnapshot;
  activeOutlineNode: string | undefined;
  buildL3Payload: (chapterId: string, scope: L3Scope) => ChapterScopePayload | null;
  estimateScopePayload: (payload: ChapterScopePayload | null) => {
    chars: number;
    tokens: number;
    notice: string | null;
  };
}

export function useNovelAiSummary({
  data,
  view,
  modal,
  outline,
  aiAvailability,
  aiConsent,
  bookSnapshot,
  activeOutlineNode,
  buildL3Payload,
  estimateScopePayload,
}: NovelAiSummaryContext) {
  /** 摘要生成状态：open 时持有目标章 id（授权前 / 生成中 / 结果） */
  const [summary, setSummary] = useState<{
    chapterId: string;
    loading: boolean;
    error: string | null;
    /** 生成出的摘要正文（成功后直接落库，这里仅作瞬时展示） */
    result: string | null;
    /** 模型给的「一句话梗概」（用于回填大纲）；空 = 本次没产出，不动大纲 */
    oneLiner: string;
    /** 本章已有手写梗概：非空 = 待用户确认覆盖，此时**未写入** */
    noteConflict: string;
    /** 一句话已写进大纲梗概（自动填 / 确认覆盖 / 原本就一致） */
    noteApplied: boolean;
    /**
     * 本次摘要的来源批次（M6）。非空 = 可「撤销本批次」，撤的是这一批 AI 写下的摘要。
     * 查看历史摘要时取库里那一行自己的批次；手工编辑过的章节此值为空（无批次可撤）。
     */
    batch: string;
  } | null>(null);

  /** 待授权确认的摘要请求：授权弹窗点「同意」后真正发起生成 */
  const [summaryPending, setSummaryPending] = useState<{
    chapterId: string;
    chapterTitle: string;
  } | null>(null);

  const summaryPendingScope = useMemo(
    () =>
      estimateScopePayload(
        summaryPending ? buildL3Payload(summaryPending.chapterId, aiConsent.scope) : null,
      ),
    [summaryPending, aiConsent.scope, buildL3Payload, estimateScopePayload],
  );

  /**
   * 真正发起摘要生成（授权已通过后调用）。
   *
   * `scope` 是**入参**而不是读 hook 里的最新值：授权弹窗点「同意」时用户选的是哪档，
   * 就按哪档发——用最新值会让「弹窗还开着、范围被改过」这类竞态悄悄换内容。
   */
  const doGenerateSummary = useCallback(
    async (chapterId: string, chapterTitle: string, scope: L3Scope): Promise<void> => {
      const chapter = data.chapters.find((item) => item.id === chapterId);
      // 走到这里时面板已经是加载态：任一「发不出去」的早退都必须把面板收掉，
      // 否则会留一个永远转圈的浮层（该章刚被删 / 换了作品）
      if (!chapter) {
        setSummary(null);
        return;
      }

      // 先按范围取「真实要发的正文」：范围不是埋点字段，它决定发送内容（G4）
      const payload = buildL3Payload(chapterId, scope);
      if (!payload) {
        setSummary(null); // 章节已被删除 / 换作品
        return;
      }
      if (!payload.ok) {
        // 选了「选中段落」却什么都没选：必须明说并停手，不能悄悄退回整章
        const message = "当前范围是「选中段落」，请先在正文里选中要发送的内容";
        setSummary((prev) =>
          prev && prev.chapterId === chapterId
            ? { ...prev, loading: false, error: message }
            : prev,
        );
        view.showToast(message, "warning");
        return;
      }

      const context = collectBookContext(bookSnapshot, "summary");
      const outlineNode =
        activeOutlineNode && chapterId === data.activeChapterId
          ? activeOutlineNode
          : outline.find(
              (node) => node.kind === "chapter" && node.chapterId === chapterId,
            )?.title;
      // 「整章」不等于「无上限」：导入的书单章可能几十万字，直接塞进 prompt 会撞
      // 上下文上限并静默失败。裁剪已在 buildL3Payload 按 contextLen 做完
      // （首尾拼接、中间标注省略），这里不再二次截断。
      const spec = buildPromptSpec("summary", context, {
        chapter: payload.chapterText,
        chapterTitle,
        outlineNode,
        scope,
        ...(payload.contextText ? { contextText: payload.contextText } : {}),
      });

      const summaryStart = Date.now();
      // 流式（2.73.0）：summary 读整章正文、慢模型弱网下会撞非流式 60s 硬超时，
      // 改走流式通道无总时长硬顶。返回 {text, model}，解析逻辑与原来一致。
      const result = await aiGenerateStreamToText({
        system: spec.system,
        prompt: spec.prompt,
        intent: "summary",
        // 范围随请求下发：主进程写 trigger / success 事件时落 ai_event.scope
        scope,
      }).catch((error: unknown) => {
        // IPC 侧异常（主进程 ai.db 未就绪等）不能让面板永久 loading
        const message = error instanceof Error ? error.message : String(error);
        tracePerf("ai", "summary", {
          durationMs: Date.now() - summaryStart,
          status: "error",
          extra: { chapterId, reason: message },
        });
        return null;
      });
      tracePerf("ai", "summary", {
        durationMs: Date.now() - summaryStart,
        status: result ? "ok" : "error",
        extra: { chapterId, scope },
      });

      if (result) {
        const text = result.text.trim();
        if (!text) {
          setSummary((prev) =>
            prev && prev.chapterId === chapterId
              ? { ...prev, loading: false, error: "这次没有产出有效摘要，重试一次" }
              : prev,
          );
          return;
        }
        // 拆「一句话」与「长摘要」：一句话回填大纲梗概（大纲回流），长摘要落库。
        // 模型没按标记返回时 oneLiner 为空——此时只落摘要，绝不动作者的大纲。
        const reply = parseSummaryReply(text);
        const bodyText = reply.summary || text;
        // 落库 + 本地乐观更新，带来源标记（M6 溯源：模型名 + 时间戳 + 批次）。
        // 模型名随生成响应回带（G8-③），省去一次 getAiConfig 的二次 IPC 往返。
        const model = result.model;
        const provenance = makeAiProvenance(model, Date.now(), newBatchId());
        data.updateChapterSummary(
          chapterId,
          bodyText,
          provenance?.model ?? model,
          provenance?.batchId,
        );

        // 大纲回流：无手写梗概就直接填；已有手写先不写，等用户在浮层确认覆盖
        // （覆盖会抹掉作者自己写的字，不能由 AI 单方面决定）
        const existingNote = (
          data.chapters.find((item) => item.id === chapterId)?.outlineNote ?? ""
        ).trim();
        let noteConflict = "";
        let noteApplied = false;
        if (reply.oneLiner) {
          if (!existingNote || existingNote === reply.oneLiner) {
            data.updateChapterOutlineNote(chapterId, reply.oneLiner);
            noteApplied = true;
          } else {
            noteConflict = existingNote;
          }
        }

        setSummary({
          chapterId,
          loading: false,
          error: null,
          result: bodyText,
          oneLiner: reply.oneLiner,
          noteConflict,
          noteApplied,
          batch: provenance?.batchId ?? "",
        });
        // 采纳上报（M1a）：摘要生成成功即「采纳」（text 输出无确认步骤，生成即落库）
        void logAiEvent({
          intent: "summary",
          step: "adopt",
          itemCount: 1,
          scope,
          ...(provenance ? { model: provenance.model } : {}),
        });
        return;
      }

      // AI 失败：浮层报错，不写任何摘要
      setSummary((prev) =>
        prev && prev.chapterId === chapterId
          ? { ...prev, loading: false, error: "AI 调用失败，请重试" }
          : prev,
      );
    },
    [
      data,
      bookSnapshot,
      outline,
      activeOutlineNode,
      buildL3Payload,
      view,
    ],
  );

  /**
   * 发起一次章节摘要（首次触发会先弹 L3 授权，确认后生成）。
   *
   * 摘要是 text 输出（非 json-array），落库到 `novel_chapters.ai_summary`，
   * 带来源标记（模型名 + 时间戳，M6 溯源）。失败不动原文，浮层报错。
   *
   * `force = false`（默认）时，已有摘要**只展示不重生成**；浮层里的「重新生成」
   * 走 `force = true`，那是唯一会再次调用模型的入口。
   */
  const runChapterSummary = useCallback(
    (chapterId: string, force = false): void => {
      const chapter = data.chapters.find((item) => item.id === chapterId);

      // 「查看」不等于「重新生成」：已存摘要直接展示，不调模型。
      // 章节行图标写的是「查看 AI 摘要」（实心 = 已有），点一下就扣一次 token
      // 是最伤信任的那种不一致；这里也刻意不看 AI 可用性——本地读库不该被门控拦。
      if (!force && chapter?.aiSummary) {
        setSummary({
          chapterId,
          loading: false,
          error: null,
          result: chapter.aiSummary,
          // 老数据没有「一句话」，区块整体不渲染，别冒充 AI 填过大纲
          oneLiner: "",
          noteConflict: "",
          noteApplied: false,
          // 库里那一行自己的批次：查看历史摘要时同样能撤（手写过的为空 → 不给入口）
          batch: chapter.aiSummaryBatch ?? "",
        });
        return;
      }

      // AI 不可用：直接说明原因，不弹空面板（M8 门控，B1 判据③「入口可消失」）
      if (!aiAvailability.available) {
        view.showToast(aiAvailability.reasonText || "AI 功能当前不可用", "warning");
        return;
      }
      if (!chapter || !chapter.content.trim()) {
        view.showToast("这一章还没有正文，写点内容再生成摘要", "warning");
        return;
      }

      /**
       * 真正开始生成时才打开摘要面板，并置为加载态。
       *
       * ⚠️ 不能像旧实现那样「一点图标就先把面板摆出来」：确认框 / 授权弹窗还
       * 悬在上面时，背后已经浮着一个「正在生成摘要…」的面板（作者会以为已经
       * 在发请求了，也遮住了正文）。此刻给反馈的是确认框本身，面板登场时机
       * 应当是「用户按下开始生成」之后。
       */
      const start = (): void => {
        setSummary({
          chapterId,
          loading: true,
          error: null,
          result: null,
          oneLiner: "",
          noteConflict: "",
          noteApplied: false,
          batch: "",
        });
        void doGenerateSummary(chapterId, chapter.title, aiConsent.scope);
      };

      // 未开 L3 总开关 → 先弹授权弹窗（M5 强制），确认后再真正生成。
      // 弹窗里同时选「本次范围」：范围决定发送内容，不只是埋点字段。
      if (!aiConsent.l3Enabled) {
        setSummaryPending({ chapterId, chapterTitle: chapter.title });
        return;
      }

      // 浮层里的「重新生成」（force = true）不再确认：作者看着这一章的摘要
      // 亲手点的「重新生成」，本身就是这一次知情同意，再问一遍只是多一次回车。
      // 与续写「浮层里的重试不重复确认」同一口径。
      if (force) {
        start();
        return;
      }

      // 已授权也**每次**确认（REQ-060）。
      // 旧行为是「授权过一次之后，此后每章点图标就直接生成并落库」——
      // 作者以为只是「看看」，实际已经在扣额度、也在发整章正文。
      // 授权弹窗回答的是「允不允许」，这里回答的是「这一次要不要」。
      modal.confirm({
        title: "生成这一章的 AI 摘要？",
        content: `将把「${chapter.title}」全章约 ${formatThousands(
          estimateText(chapter.content).chars,
        )} 字发送给你配置的模型服务，生成后直接保存到本章。`,
        okText: "开始生成",
        cancelText: "取消",
        onOk: start,
      });
    },
    [
      data.chapters,
      view,
      aiConsent.l3Enabled,
      aiConsent.scope,
      doGenerateSummary,
      aiAvailability,
      modal,
    ],
  );

  /** 授权弹窗「同意并继续」：开总开关 + 真正生成（按弹窗里选定的范围发） */
  const handleSummaryConsentConfirm = useCallback(async (): Promise<void> => {
    if (!summaryPending) return;
    const { chapterId, chapterTitle } = summaryPending;
    const scope = aiConsent.scope;
    setSummaryPending(null);

    // 用户已经在授权弹窗里点头，此刻才让摘要面板登场（弹窗期间不摆面板）。
    // 放在 await 之前：授权写入是一次 IPC，等它回来再开面板会有一段「点了没反应」。
    setSummary({
      chapterId,
      loading: true,
      error: null,
      result: null,
      oneLiner: "",
      noteConflict: "",
      noteApplied: false,
      batch: "",
    });

    const ok = await aiConsent.enableL3();
    if (!ok) {
      // 授权没开成：这次没有生成，把面板收掉，别留一个永远转圈的浮层
      setSummary(null);
      view.showToast("授权开启失败，请稍后重试", "warning");
      return;
    }
    void doGenerateSummary(chapterId, chapterTitle, scope);
  }, [summaryPending, aiConsent, doGenerateSummary, view]);

  /** 关闭摘要面板 */
  const handleSummaryClose = useCallback((): void => {
    // 生成中关闭 = 主动放弃（cancel）；空态关闭无意义不上报。
    // 带 scope：授权拒绝率 / 中断率要能按「用户敢发多大范围」切片
    if (summary?.loading) {
      void logAiEvent({ intent: "summary", step: "cancel", scope: aiConsent.scope });
    }
    setSummary(null);
    setSummaryPending(null);
  }, [summary, aiConsent.scope]);

  /**
   * 浮层「覆盖为这句」：把 AI 一句话写进本章的大纲梗概。
   *
   * 只有「本章已有手写梗概」时才走到这里（无手写时生成完就已自动填入）。
   * 按钮本身就是这一次确认，不再弹第二次窗——覆盖的对象是作者自己写的字，
   * 让他亲手点一下就够了，多一层「确定要覆盖吗」只会变成无脑回车。
   */
  const handleApplySummaryNote = useCallback((): void => {
    if (!summary || !summary.oneLiner) return;
    data.updateChapterOutlineNote(summary.chapterId, summary.oneLiner);
    setSummary((prev) =>
      prev ? { ...prev, noteConflict: "", noteApplied: true } : prev,
    );
    view.showToast("已用 AI 一句话替换大纲梗概", "info");
  }, [summary, data, view]);

  /**
   * 浮层「撤销本批次」（M6）：把这一批 AI 写下的摘要整体清掉。
   *
   * 粒度按批次而不是按单章（Q3 裁决）：AI 摘要可能一次生成多章，逐章点
   * 撤不干净；而手写摘要根本没有批次（batch 为空），自然不在撤销范围内。
   * 主进程先落库、再跟内存，两步顺序不能反——反了会出现「界面已清空、
   * 重启又冒出来」的假撤销。
   */
  const handleUndoSummaryBatch = useCallback((): void => {
    const batch = summary?.batch ?? "";
    if (!batch) return;
    void (async () => {
      const removed = await undoSummaryBatch(batch).catch(() => 0);
      if (!removed) {
        view.showToast("撤销失败，摘要未改动", "warning");
        return;
      }
      data.clearSummaryBatch(batch);
      setSummary(null);
      view.showToast(`已撤销本批次 ${removed} 章 AI 摘要`, "info");
    })();
  }, [summary, data, view]);

  /** 授权弹窗取消（= 拒绝本次 L3 授权）：拒绝本身是最需要被计数的信号 */
  const handleSummaryConsentCancel = useCallback((): void => {
    void logAiEvent({ intent: "summary", step: "cancel", scope: aiConsent.scope });
    setSummaryPending(null);
    // 授权被拒时还没有开始生成，把面板整个收起（而不是留一个空壳）
    setSummary(null);
  }, [aiConsent.scope]);

  return {
    summary,
    summaryPending,
    /** 弹窗里的「将发送约 N 字」：随授权范围实时重算，与实际发送同源 */
    summaryPendingScope,
    runChapterSummary,
    handleSummaryConsentConfirm,
    handleSummaryConsentCancel,
    handleSummaryClose,
    handleApplySummaryNote,
    handleUndoSummaryBatch,
  };
}

export type NovelAiSummary = ReturnType<typeof useNovelAiSummary>;
