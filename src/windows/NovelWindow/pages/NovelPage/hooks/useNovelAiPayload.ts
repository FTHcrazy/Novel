import { useCallback } from "react";
import {
  buildChapterScopePayload,
  inputCharBudget,
  type ChapterScopePayload,
} from "@/shared/ai/context";
import { estimateText } from "@/shared/ai/ai-estimate";
import type { L3Scope } from "@/shared/ai/ai-consent";
import type { NovelPageData, NovelPageEditor } from "./novel-ai-types";

/**
 * L3「按授权范围取正文」的唯一产地（摘要 / 抽取 / 救援 / 将来的一致性校对共用）。
 *
 * 从 `useNovelPage` 拆出来的第二块（P2-11 第二刀）。它原本长在摘要域里，
 * 但抽取与救援一直在跨域引用它 —— 靠的只是「都在同一个函数里」这个巧合。
 * 一旦真正搬走就会变成两个产地，正好应了评审 G4 指控的那种漂移：
 * 弹窗按整章估算、发送按整章、`ai_event.scope` 没人读。
 *
 * 三条路径必须同源：
 * 1. 弹窗里的「本次将发送约 N 字」（`estimateScopePayload`）；
 * 2. 真正拼进 prompt 的正文（`buildL3Payload().chapterText`）；
 * 3. 随请求下发、落进 `ai_event.scope` 的那一档。
 *
 * 所以范围是**入参**不是读最新值：授权弹窗里选的是哪档就发哪档，
 * 用「最新值」会让「弹窗还开着、范围被改过」这类竞态悄悄换内容。
 */
export interface NovelAiPayloadContext {
  data: NovelPageData;
  editor: NovelPageEditor;
  /** 上下文预算来源：`aiAvailability.config?.contextLen`（配小就真的少发） */
  contextLen?: number;
}

export function useNovelAiPayload({ data, editor, contextLen }: NovelAiPayloadContext) {
  /**
   * 按当前 L3 授权范围，算出「真正要发给模型的那段正文」。
   *
   * **所有 L3 功能共用**（摘要 / 实体抽取 / 卡文救援，将来的一致性校对 AI 档也走它）：
   * 弹窗字数估算、实际发送、事件上报必须同源。三条路径各算一遍必然漂移——
   * 评审 G4 的成因就是「估算按整章、发送按整章、范围没人读」。
   */
  const buildL3Payload = useCallback(
    (chapterId: string, scope: L3Scope): ChapterScopePayload | null => {
      // 章节顺序以卷分组为准（与大纲/目录一致），扁平 chapters 不带卷序
      const ordered = data.groups.flatMap((group) => group.chapters);
      const index = ordered.findIndex((item) => item.id === chapterId);
      if (index < 0) return null;
      const chapter = ordered[index];
      // 选区只对「正在编辑的那一章」有效：别的章的选区是上一次编辑留下的
      const selection =
        chapterId === data.activeChapterId ? (editor.selection?.text ?? "") : "";
      return buildChapterScopePayload({
        scope,
        chapter: { title: chapter.title, content: chapter.content },
        previousChapters: ordered
          .slice(Math.max(0, index - 2), index)
          .map((item) => ({ title: item.title, content: item.content })),
        selection,
        // 预算与其余 intent 同源：把「上下文长度」配小，这里就真的少发
        budget: inputCharBudget(contextLen),
      });
    },
    [data.groups, data.activeChapterId, editor.selection, contextLen],
  );

  /**
   * 授权弹窗里的「本次将发送约 N 字」——必须随范围实时重算。
   *
   * 恒按整章算等于骗人：选了「选中段落」却告诉用户「约 3000 字」，
   * 用户会以为自己授权了 3000 字。空范围内显示 0 并给出说明，弹窗据此禁用「同意」。
   * 摘要 / 实体抽取 / 救援共用一个实现：都是「按范围取正文」，估算口径不能各写一份。
   */
  const estimateScopePayload = useCallback(
    (
      payload: ChapterScopePayload | null,
    ): { chars: number; tokens: number; notice: string | null } => {
      if (!payload?.ok) {
        return {
          chars: 0,
          tokens: 0,
          notice:
            payload?.reason === "no-selection"
              ? "当前范围是「选中段落」，请先在正文里选中要发送的内容"
              : null,
        };
      }
      return {
        ...estimateText(`${payload.chapterText}\n${payload.contextText ?? ""}`),
        notice: null,
      };
    },
    [],
  );

  return { buildL3Payload, estimateScopePayload };
}

export type NovelAiPayload = ReturnType<typeof useNovelAiPayload>;
