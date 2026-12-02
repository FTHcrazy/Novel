import { useCallback, useState } from "react";
import type { RefObject } from "react";
import { tracePerf } from "../../../perf-trace";
import {
  alignParagraphBreaks,
  buildPromptSpec,
  collectBookContext,
  matchEntitiesInText,
  snippetBudget,
  TRANSFORM_INTENT_SUB,
  TRANSFORM_KIND_LABELS,
  type BookSnapshot,
  type TransformKind,
} from "@/shared/ai/context";
import { aiGenerate, logAiEvent } from "@/shared/ai/ai-client";
import type { EditorPaneHandle } from "../components/EditorPane";
import type { NovelPageEditor, NovelPageView } from "./novel-ai-types";

/**
 * AI 润色 / 文本变换（R-AI-03 对比预览形态，R-AI-06）。
 *
 * 从 `useNovelPage` 拆出来的第三块（P2-11 第二刀）。它与续写 / 摘要的区别是
 * **不对正文动手**：只产出预览，确认才按快照偏移回填 —— 所以它不需要 `data`，
 * 只需要选区（`editor`）、提示（`view`）、上下文（`bookSnapshot`）和回填句柄。
 *
 * 六种模式（润色 + 扩写 / 精简 / 改写 / 换语气 / 转视角）走同一条链路，
 * 差别只在模板与日志 intent —— 别为某个变换单独复制一份编排。
 */
export interface NovelAiPolishContext {
  editor: NovelPageEditor;
  view: NovelPageView;
  editorPaneRef: RefObject<EditorPaneHandle | null>;
  bookSnapshot: BookSnapshot;
  chapterSnippetAround: (from: number, to: number, budget: number) => string;
  /** 右键菜单开关：发起后要先把菜单收掉（否则浮层被菜单挡着） */
  setCtxMenu: (next: null) => void;
  /** 上下文预算来源：`aiAvailability.config?.contextLen` */
  contextLen?: number;
}

export function useNovelAiPolish({
  editor,
  view,
  editorPaneRef,
  bookSnapshot,
  chapterSnippetAround,
  setCtxMenu,
  contextLen,
}: NovelAiPolishContext) {
  // ── AI 润色（R-AI-03 对比预览形态）─────────────────────────────
  /** 润色预览浮层状态：open 时持有原选区快照（text + 绝对偏移）与结果 */
  const [polish, setPolish] = useState<{
    text: string;
    from: number;
    to: number;
    /** 当前预览的身份：`"polish"` = 润色，其余 = 某种文本变换（决定 retry / 标题 / 文案） */
    mode: "polish" | TransformKind;
    polished: string | null;
    loading: boolean;
    error: string | null;
  } | null>(null);

  /**
   * 发起一次「选中文本改写」：润色与五种变换共用一条链路。
   *
   * 五个变换 + 润色本质是同一动作的不同意图：选中 → 预览 → 确认替换，
   * 差别只在模板（`polish` / `transform`）与日志 intent。
   *
   * 三条容易漏掉的守卫（2.10.1）：
   * 1. **reject 兜底**：`aiGenerate` 走 IPC，主进程侧异常（如 ai.db 未就绪）
   *    会 reject —— 不接住就是浮层永久 loading、没有一行错误提示；
   * 2. **在途结果不越权**：只有当前面板仍属于本次 mode 才写回，否则用户
   *    换了选段/换了变换时，旧请求回来会把新面板的结果覆盖掉；
   * 3. **章节片段居中**：按选区位置切，不再送章首 800 字（见 `chapterSnippetAround`）。
   */
  const runRewrite = useCallback(
    async (mode: "polish" | TransformKind): Promise<void> => {
      const selection = editor.selection;
      if (!selection) return;
      const text = selection.text.trim();
      if (!text) {
        view.showToast(
          mode === "polish" ? "先选中要润色的文字" : "先选中要变换的文字",
          "warning",
        );
        return;
      }

      // 打开（或重置）预览为加载态，快照原选区（from/to 供确认时精确替换）
      setPolish({
        text,
        from: selection.from,
        to: selection.to,
        mode,
        polished: null,
        loading: true,
        error: null,
      });

      /** 只更新「还是本次请求」的面板 */
      const patch = (next: { polished?: string; loading: boolean; error: string | null }): void =>
        setPolish((prev) => (prev && prev.mode === mode ? { ...prev, ...next } : prev));

      try {
        const aiStart = Date.now();
        // 上下文：书名 / 题材 / 命中的人物卡 / 选区所在章节片段
        const characters = matchEntitiesInText(text, bookSnapshot.entities);
        const snippet = chapterSnippetAround(
          selection.from,
          selection.to,
          snippetBudget(contextLen, text.length),
        );
        const context = collectBookContext(
          { ...bookSnapshot, chapterSnippet: snippet },
          mode === "polish" ? "polish" : "transform",
        );

        const spec =
          mode === "polish"
            ? buildPromptSpec("polish", context, { text, characters })
            : buildPromptSpec("transform", context, { kind: mode, text, characters });

        const result = await aiGenerate({
          system: spec.system,
          prompt: spec.prompt,
          intent: mode === "polish" ? "polish" : `transform:${TRANSFORM_INTENT_SUB[mode]}`,
        });
        tracePerf("ai", mode === "polish" ? "polish" : "transform", {
          durationMs: Date.now() - aiStart,
          status: result.ok ? "ok" : "error",
          extra: { chars: text.length },
        });

        if (!result.ok) {
          // AI 失败：预览浮层内展示错误，不替换原文
          patch({ loading: false, error: result.message });
          return;
        }

        // 段落分隔跟原文对齐：模型爱在段间插空行，整段回填后要作者手删（2.8.1）
        const rewritten = alignParagraphBreaks(result.data.text, text);
        const label = mode === "polish" ? "润色" : TRANSFORM_KIND_LABELS[mode];
        // 模型可能原样返回或返回空串，视为未改写成功
        if (!rewritten || rewritten === text) {
          patch({ loading: false, error: `这次没有产出有效${label}，换个说法再试` });
          return;
        }
        patch({ polished: rewritten, loading: false, error: null });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        patch({ loading: false, error: message || "AI 调用失败，请重试" });
      }
    },
    [editor, view, bookSnapshot, chapterSnippetAround, contextLen],
  );

  /** 润色入口（需求稿 R-AI-03）：语义与「文本变换」并列，便于右键菜单分开调用 */
  const runPolish = useCallback((): Promise<void> => runRewrite("polish"), [runRewrite]);

  /** 文本变换入口：扩写 / 精简 / 改写 / 换语气 / 转视角 */
  const runTransform = useCallback(
    (kind: TransformKind): Promise<void> => runRewrite(kind),
    [runRewrite],
  );

  /** 右键「文本变换」：记录选区并进入预览 */
  const handleCtxTransform = useCallback(
    (kind: TransformKind): void => {
      const selection = editor.selection;
      if (!selection) return;
      // 关闭右键菜单，但**保留选区**（预览要显示原句，确认要按偏移替换）
      setCtxMenu(null);
      void runTransform(kind);
    },
    [editor, runTransform],
  );

  /** 右键「润色这段文字」：记录选区并进入预览 */
  const handleCtxPolish = useCallback((): void => {
    const selection = editor.selection;
    if (!selection) return;
    // 关闭右键菜单，但**保留选区**（预览要显示原句，确认要按偏移替换）
    setCtxMenu(null);
    void runPolish();
  }, [editor, runPolish]);

  /** 确认替换：按快照的绝对偏移回填变换结果 */
  const handlePolishConfirm = useCallback((): void => {
    if (!polish?.polished) return;
    const pane = editorPaneRef.current;
    // 编辑器不在（切到书架 / 章节被关）时不能上报采纳：没发生就是没发生
    if (!pane) {
      view.showToast("编辑器还没就绪，暂时无法替换", "warning");
      return;
    }
    pane.replaceRange(polish.from, polish.to, polish.polished);
    editor.setSelection(null);
    setPolish(null);
    const label =
      polish.mode === "polish" ? "润色" : TRANSFORM_KIND_LABELS[polish.mode];
    view.showToast(`已替换为${label}后的文字`);
    // 采纳上报（M1a）：度量闭环的最后一公里，失败静默不阻塞写作
    void logAiEvent({
      intent: polish.mode === "polish" ? "polish" : `transform:${TRANSFORM_INTENT_SUB[polish.mode]}`,
      step: "adopt",
    });
  }, [polish, editor, view]);

  /** 关闭预览：不替换，清空状态（选区一并清除） */
  const handlePolishClose = useCallback((): void => {
    // 预览浮层关闭即「放弃」（cancel）；生成失败已在主进程落 fallback，此处只补人为关闭
    if (polish?.polished) {
      void logAiEvent({
        intent: polish.mode === "polish" ? "polish" : `transform:${TRANSFORM_INTENT_SUB[polish.mode]}`,
        step: "cancel",
      });
    }
    setPolish(null);
    editor.setSelection(null);
  }, [polish, editor]);

  /** 「换一种 / 重试」：按当前预览身份回退到对应编排（润色或某种变换） */
  const handlePolishRetry = useCallback((): void => {
    if (!polish) return;
    if (polish.mode === "polish") {
      void runPolish();
    } else {
      void runTransform(polish.mode);
    }
  }, [polish, runPolish, runTransform]);

  return {
    polish,
    runPolish,
    runTransform,
    handleCtxTransform,
    handleCtxPolish,
    handlePolishConfirm,
    handlePolishClose,
    handlePolishRetry,
  };
}

export type NovelAiPolish = ReturnType<typeof useNovelAiPolish>;
