import { useCallback, useEffect, useMemo, useState } from "react";
import type { RefObject } from "react";
import { countWords } from "../novel-utils";
import {
  buildPromptSpec,
  collectBookContext,
  type BookSnapshot,
  type BranchOutlineNode,
  type ChapterScopePayload,
  type RescueStyle,
} from "@/shared/ai/context";
import { logAiEvent } from "@/shared/ai/ai-client";
import type { L3Scope } from "@/shared/ai/ai-consent";
import type { AiRescueContext } from "../components/AiRescueDrawer";
import { composeSegmentsText } from "../utils/rescue";
import type { RescueEdit, RescueLanding, RescueSegment } from "../utils/rescue";
import { useRescueBranch } from "./useRescueBranch";
import { editorActions } from "../store/useNovelEditorStore";
import type { EditorPaneHandle } from "../components/EditorPane";
import type {
  NovelAiAvailability,
  NovelAiConsent,
  NovelModal,
  NovelPageData,
  NovelPageEditor,
  NovelPageOutline,
  NovelPageView,
} from "./novel-ai-types";

/**
 * R-AI-11 卡文救援（三入口共用同一浮层）。
 *
 * 从 `useNovelPage` 拆出来的第七块（P2-11 第二刀）。它在 AI 五域里唯一同时
 * 碰「AI 产出」和「正文写入」，因此三处硬约束都落在本文件里：
 *
 * 1. **落点只在渲染层执行**：走 `EditorPaneHandle.replaceRange`（与正常打字
 *    同一条 dispatch 链路，可 Ctrl+Z），不新增 IPC、不新增表；
 * 2. **禁止跨章插入**：正文落点必须还停在生成时那一章 —— 记录的偏移是上一章
 *    的坐标，插错章比不插更糟；切章即刻清空结果并折叠；
 * 3. **正文只能从 `buildL3Payload` 取**：它同时决定弹窗估算、实发内容、
 *    `ai_event.scope` 三处口径。这里绝不再拼一份「整章正文」，那正是超发。
 */
export interface NovelAiRescueContext {
  data: NovelPageData;
  view: NovelPageView;
  modal: NovelModal;
  outline: NovelPageOutline;
  aiAvailability: NovelAiAvailability;
  aiConsent: NovelAiConsent;
  bookSnapshot: BookSnapshot;
  editor: NovelPageEditor;
  editorPaneRef: RefObject<EditorPaneHandle | null>;
  buildL3Payload: (chapterId: string, scope: L3Scope) => ChapterScopePayload | null;
  estimateScopePayload: (payload: ChapterScopePayload | null) => {
    chars: number;
    tokens: number;
    notice: string | null;
  };
}

export function useNovelAiRescue({
  data,
  view,
  modal,
  outline,
  aiAvailability,
  aiConsent,
  bookSnapshot,
  editor,
  editorPaneRef,
  buildL3Payload,
  estimateScopePayload,
}: NovelAiRescueContext) {
  // ── R-AI-11 卡文救援（三入口共用同一浮层）─────────────────────────
  /** 浮层锚点：谁打开的 / 对哪一章 / 光标还是大纲节点 */
  const [rescueAnchor, setRescueAnchor] = useState<{
    chapterId: string;
    source: "editor" | "outline" | "inspiration";
    cursorOrNodeId: string;
    outlineNode?: BranchOutlineNode;
  } | null>(null);
  /** 待授权的救援请求：授权弹窗点「同意」后浮层自己发起生成（取消 = 一个请求都不发） */
  const [rescuePending, setRescuePending] = useState<{ chapterId: string } | null>(null);
  /** 救援的 L3 范围：打开时按「有选区 → selection」定，弹窗里可改 */
  const [rescueScope, setRescueScope] = useState<L3Scope>("chapter");

  /**
   * 组装一次救援的 prompt。
   *
   * 正文**只能**从 `buildL3Payload` 取（§3.1）：它同时决定弹窗估算、实发内容、
   * `ai_event.scope` 三处口径。这里绝不再拼一份「整章正文」——
   * 那正是 G4 指控的超发。
   */
  const buildRescueSpec = useCallback(
    (params: {
      style: RescueStyle;
      count: number;
      outlineNode?: BranchOutlineNode;
    }): { system: string; prompt: string } | null => {
      const anchor = rescueAnchor;
      if (!anchor) return null;
      const payload = buildL3Payload(anchor.chapterId, rescueScope);
      if (!payload || !payload.ok) return null;

      // 上一章摘要（R-AI-09 的第二消费方）：只负责「取」，
      // 是否真注入由模板按前文长度决定（阈值只能有一个产地）
      const ordered = data.groups.flatMap((group) => group.chapters);
      const index = ordered.findIndex((item) => item.id === anchor.chapterId);
      const previousSummary =
        index > 0 ? ordered[index - 1]?.aiSummary?.trim() : undefined;

      const outlineNode = params.outlineNode ?? anchor.outlineNode;
      const spec = buildPromptSpec("branch", collectBookContext(bookSnapshot, "branch"), {
        // 选区档只发那一段：把整章塞上去等于绕过用户选的隐私范围
        ...(rescueScope === "selection"
          ? { chapter: "", selection: payload.chapterText }
          : {
              chapter: payload.chapterText,
              ...(payload.contextText ? { contextText: payload.contextText } : {}),
            }),
        ...(outlineNode ? { outlineNode } : {}),
        ...(previousSummary ? { summary: previousSummary } : {}),
        style: params.style,
        count: params.count,
      });
      return { system: spec.system, prompt: spec.prompt };
    },
    [rescueAnchor, rescueScope, buildL3Payload, data.groups, bookSnapshot],
  );

  /**
   * 落点执行者（正文 / 新章 / 灵感）。
   *
   * 只在**渲染层**动手：不新增 IPC、不新增表（团队裁定⑦），编辑器也不感知 AI
   * ——这里走的是 `EditorPaneHandle.replaceRange`（与正常打字同一条 dispatch 链路，
   * 可 Ctrl+Z）。返回可撤销记录，供「撤销本批次」逆序回滚（§3.2）。
   */
  const applyRescueAdopt = useCallback(
    async (params: {
      batchId: string;
      segments: RescueSegment[];
      landing: RescueLanding;
    }): Promise<RescueEdit[]> => {
      const text = composeSegmentsText(params.segments);
      if (!text) return [];
      const chapterId = rescueAnchor?.chapterId ?? data.activeChapterId ?? "";
      if (!chapterId) return [];

      // 沉淀类落点：写灵感速记。「存为大纲候选」按裁定**退化**到这里
      // （OutlinePanel 没有候选态数据模型，本期不为它加字段）
      if (params.landing === "inspiration" || params.landing === "outlineCandidate") {
        const asCandidate = params.landing === "outlineCandidate";
        const noteId = data.addNote(
          asCandidate ? `${text}\n\n（卡文救援候选，可在大纲手动建节点）` : text,
        );
        if (!noteId) return [];
        view.showToast(
          asCandidate ? "已存为灵感，可在大纲手动建节点" : "已存为灵感速记",
          "success",
        );
        return [
          {
            batchId: params.batchId,
            chapterId,
            kind: "note",
            from: 0,
            to: 0,
            originalText: text,
            noteId,
          },
        ];
      }

      // 新章：先建章再写内容 —— 绝不往「生成时那一章」的末尾追写
      if (params.landing === "newChapter") {
        const newChapterId = data.createChapter();
        if (!newChapterId) {
          view.showToast("新建章节失败，暂时无法插入", "warning");
          return [];
        }
        void data.updateChapterContent(
          newChapterId,
          text,
          countWords(text, editor.settings.wordCountMode),
        );
        data.selectChapter(newChapterId);
        view.showToast("已新建一章并写入走向，可从这一章接着写", "success");
        return [
          {
            batchId: params.batchId,
            chapterId: newChapterId,
            kind: "text",
            from: 0,
            to: text.length,
            originalText: text,
          },
        ];
      }

      // 正文落点：必须还停在生成时那一章（§6.6 禁止跨章插入 ——
      // 记录的偏移是上一章的坐标，插错章比不插更糟）
      if (chapterId !== data.activeChapterId) {
        view.showToast("已经切到别的章了，这次救援作废，请重新发起", "warning");
        return [];
      }
      const pane = editorPaneRef.current;
      if (!pane) {
        view.showToast("编辑器还没就绪，暂时无法插入", "warning");
        return [];
      }

      if (params.landing === "replaceSelection") {
        const selection = editor.selection;
        if (!selection) {
          view.showToast("先选中要替换的段落", "warning");
          return [];
        }
        pane.replaceRange(selection.from, selection.to, text);
        void editorActions.flushSave();
        view.showToast("已用走向替换选中段落", "success");
        return [
          {
            batchId: params.batchId,
            chapterId,
            kind: "text",
            from: selection.from,
            to: selection.from + text.length,
            originalText: text,
          },
        ];
      }

      // 「插入光标处」必须有明确的落点：作者没在正文里放下过光标时，
      // CodeMirror 的 head 是一个没人放过的坐标（多半是 0），插进去内容
      // 就埋在文档开头——宁可拒插让作者点一下光标，也不要「找不到插哪了」
      if (!pane.hasCursor()) {
        view.showToast("先把正文里的光标点到要续写的位置，再插入", "warning");
        return [];
      }
      // 优先用发起救援那一刻快照的光标（cursorOrNodeId = `cursor:偏移`）：
      // 浮层期间编辑器失焦、head 不动，两者本就一致；快照还能表达
      // 「插到发起时正对着的那句话后面」这个作者预期。快照缺省回退实时光标。
      const anchorCursor = Number.parseInt(
        (rescueAnchor?.cursorOrNodeId ?? "").slice("cursor:".length),
        10,
      );
      const { cursor } = pane.getTextBeforeCursor(0);
      const insertAt =
        Number.isFinite(anchorCursor) && anchorCursor >= 0 ? anchorCursor : cursor;
      pane.replaceRange(insertAt, insertAt, text);
      void editorActions.flushSave();
      view.showToast("已插入走向提纲，可直接改写", "success");
      return [
        {
          batchId: params.batchId,
          chapterId,
          kind: "text",
          from: insertAt,
          to: insertAt + text.length,
          originalText: text,
        },
      ];
    },
    [rescueAnchor, data, editor.selection, editor.settings.wordCountMode, view],
  );

  /**
   * 撤销执行者：**逆序**回滚（§3.2）。
   *
   * 顺序撤会让后面的区间整体错位（先撤前面那段，后面记录的偏移就都对不上了）。
   * 灵感落点没有偏移，只能按 noteId 删。
   */
  const applyRescueUndo = useCallback(
    async (edits: RescueEdit[]): Promise<void> => {
      for (const edit of [...edits].reverse()) {
        if (edit.kind === "note") {
          if (edit.noteId) data.removeNote(edit.noteId);
          continue;
        }
        const chapter = data.chapters.find((item) => item.id === edit.chapterId);
        if (!chapter) continue;
        if (edit.chapterId === data.activeChapterId && editorPaneRef.current) {
          editorPaneRef.current.replaceRange(edit.from, edit.to, "");
          continue;
        }
        // 不在当前章（新章落点切走过 / 作者切了章）：直接改章节内容，
        // 走 updateChapterContent 保证落库与内存一致
        const next = `${chapter.content.slice(0, edit.from)}${chapter.content.slice(edit.to)}`;
        void data.updateChapterContent(
          edit.chapterId,
          next,
          countWords(next, editor.settings.wordCountMode),
        );
      }
      void editorActions.flushSave();
    },
    [data, editor.settings.wordCountMode],
  );

  /** 找出「采纳后又被作者改过」的区间：整批撤销会连他的修改一起抹掉，得先问 */
  const findRescueStaleEdits = useCallback(
    (edits: RescueEdit[]): RescueEdit[] =>
      edits.filter((edit) => {
        if (edit.kind === "note") return false;
        const chapter = data.chapters.find((item) => item.id === edit.chapterId);
        if (!chapter) return false;
        return chapter.content.slice(edit.from, edit.to) !== edit.originalText;
      }),
    [data.chapters],
  );

  /**
   * 二次编辑确认。
   *
   * 用 `modal.confirm` 而不是 `Popconfirm`：**这段改过没有**要拿点击那一刻的
   * 正文才算得准（弹窗开着时作者可能还在打删），Popconfirm 必须在点击前渲染，
   * 那时算出来的是旧结论。同一份文案与语义，只是换成「点了才算」。
   */
  const confirmRescueStale = useCallback(
    (count: number): Promise<boolean> =>
      new Promise<boolean>((resolve) => {
        modal.confirm({
          title: "这几段已经改过了",
          content: `撤销会一并回滚你后来改动的 ${count} 处内容，仍要撤销整批吗？`,
          okText: "仍要撤销",
          cancelText: "保留",
          onOk: () => resolve(true),
          onCancel: () => resolve(false),
        });
      }),
    [modal],
  );

  const rescueBranch = useRescueBranch({
    buildSpec: buildRescueSpec,
    applyAdopt: applyRescueAdopt,
    applyUndo: applyRescueUndo,
    findStaleEdits: findRescueStaleEdits,
    confirmStale: confirmRescueStale,
    notify: (text, tone) => view.showToast(text, tone ?? "info"),
  });
  const resetRescue = rescueBranch.reset;

  /** 打开救援浮层（三入口共用）：范围默认「有选区就只发选区」 */
  const requestRescue = useCallback(
    (source: "editor" | "outline" | "inspiration", chapterId?: string): void => {
      const targetId = chapterId ?? data.activeChapterId;
      if (!targetId) {
        view.showToast("先建一章再救援", "warning");
        return;
      }
      const target = data.chapters.find((item) => item.id === targetId);
      if (!target) return;
      const sameChapter = targetId === data.activeChapterId;
      const hasSelection = sameChapter && Boolean(editor.selection?.text.trim());
      setRescueScope(hasSelection ? "selection" : "chapter");

      const nodeTitle = outline.find(
        (node) => node.kind === "chapter" && node.chapterId === targetId,
      )?.title;
      setRescueAnchor({
        chapterId: targetId,
        source,
        cursorOrNodeId:
          source === "outline"
            ? `node:${targetId}`
            : `cursor:${editorPaneRef.current?.getTextBeforeCursor(0).cursor ?? 0}`,
        ...(source === "outline" && nodeTitle
          ? { outlineNode: { title: nodeTitle, gist: target.outlineNote?.trim() ?? "" } }
          : {}),
      });
    },
    [data.activeChapterId, data.chapters, editor.selection, outline, view],
  );

  /** 关闭浮层：结果一起清掉（§6.7 一次救援一个批次，不跨次复用） */
  const closeRescue = useCallback((): void => {
    setRescueAnchor(null);
    setRescuePending(null);
    resetRescue();
  }, [resetRescue]);

  // 切章 / 切作品：清空结果并折叠（§6.6）。留着上一章的结果等于给作者一个
  // 「插进去会串章」的按钮，宁可让他重来一次
  useEffect(() => {
    if (!rescueAnchor) return;
    if (rescueAnchor.chapterId !== data.activeChapterId) closeRescue();
  }, [data.activeChapterId, rescueAnchor, closeRescue]);

  /** 浮层上下文（页面层组装，浮层不直接读 store） */
  const rescueContext = useMemo<AiRescueContext | null>(() => {
    if (!rescueAnchor) return null;
    const sameChapter = rescueAnchor.chapterId === data.activeChapterId;
    const selection = sameChapter ? (editor.selection?.text ?? "") : "";
    const estimate = estimateScopePayload(
      buildL3Payload(rescueAnchor.chapterId, rescueScope),
    );
    // 「插入光标处」只在作者真的在正文里放下过光标时可选：
    // 从大纲 / 灵感入口打开、或从没点过正文时，「光标」无从谈起。
    // 这里读 ref 是**有意的**：`hasCursor()` 是编辑器的即时事实，不是可订阅的
    // 状态；而浮层每次随 anchor / scope 变化重算，取到的就是当前这一刻的值。
    // 改成 state 需要编辑器在每次光标移动时上报，为一个布尔开关不值当。
    const cursorKnown =
      rescueAnchor.source !== "outline" &&
      sameChapter &&
      // eslint-disable-next-line react-hooks/refs -- 见上：渲染期取编辑器即时事实
      Boolean(editorPaneRef.current?.hasCursor());
    return {
      anchor: {
        workId: data.activeWorkId,
        chapterId: rescueAnchor.chapterId,
        cursorOrNodeId: rescueAnchor.cursorOrNodeId,
      },
      ...(selection.trim() ? { selection } : {}),
      ...(rescueAnchor.outlineNode ? { outlineNode: rescueAnchor.outlineNode } : {}),
      scope: rescueScope,
      estimatedChars: estimate.chars,
      cursorKnown,
      availability: !aiAvailability.available
        ? "unavailable"
        : aiConsent.l3Enabled
          ? "ready"
          : "needsConsent",
    };
  }, [
    rescueAnchor,
    rescueScope,
    data.activeChapterId,
    data.activeWorkId,
    editor.selection,
    buildL3Payload,
    estimateScopePayload,
    aiAvailability.available,
    aiConsent.l3Enabled,
  ]);

  /** 授权弹窗里的「本次将发送约 N 字」：与实发同源，随范围实时重算 */
  const rescuePendingScope = useMemo(
    () =>
      estimateScopePayload(
        rescuePending ? buildL3Payload(rescuePending.chapterId, rescueScope) : null,
      ),
    [rescuePending, rescueScope, buildL3Payload, estimateScopePayload],
  );

  const handleRescueRequestConsent = useCallback((): void => {
    if (!rescueAnchor) return;
    setRescuePending({ chapterId: rescueAnchor.chapterId });
  }, [rescueAnchor]);

  /** 授权弹窗「同意并继续」：开总开关；浮层随后自己发起生成 */
  const handleRescueConsentConfirm = useCallback(async (): Promise<void> => {
    if (!rescuePending) return;
    setRescuePending(null);
    const ok = await aiConsent.enableL3();
    if (!ok) {
      view.showToast("授权开启失败，请稍后重试", "warning");
      return;
    }
    // 授权到位 → `rescueContext.availability` 变 ready → 浮层 effect 发起生成。
    // 这里再发一次就会双发（一次扣两次额度）
  }, [rescuePending, aiConsent, view]);

  const handleRescueConsentCancel = useCallback((): void => {
    void logAiEvent({ intent: "branch", step: "cancel", scope: rescueScope });
    setRescuePending(null);
  }, [rescueScope]);

  return {
    /** 浮层是否展开（页面层只需要布尔，锚点本身不外泄） */
    rescueOpen: rescueAnchor !== null,
    rescueContext,
    rescueBranch,
    rescuePending,
    rescuePendingScope,
    rescueScope,
    setRescueScope,
    requestRescue,
    closeRescue,
    handleRescueRequestConsent,
    handleRescueConsentConfirm,
    handleRescueConsentCancel,
  };
}

export type NovelAiRescue = ReturnType<typeof useNovelAiRescue>;
