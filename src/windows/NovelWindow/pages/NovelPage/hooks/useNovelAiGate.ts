import { useCallback, useMemo, useRef } from "react";
import { useAiAvailability } from "@/shared/ai/hooks/useAiAvailability";
import { useAiConsent } from "@/shared/hooks/useAiConsent";
import type { BookSnapshot } from "@/shared/ai/context";
import type { EditorPaneHandle } from "../components/EditorPane";
import type { NovelPageData, NovelPageOutline } from "./novel-ai-types";

/**
 * AI 共用底座：可用性门控 + L3 授权 + 本书上下文快照 + 章节片段切片。
 *
 * 从 `useNovelPage` 拆出来的第一块（P2-11 第二刀）。它本身**不发请求**，
 * 只是把「AI 能不能用、这次允许多大范围、要带哪些上下文」这三件事统一定义，
 * 是润色 / 续写 / 摘要 / 抽取 / 救援五个域的共同上游。
 *
 * 为什么必须只有一个产地：
 * 1. `aiAvailability` 的 `contextLen` 决定「配小就真的少发」，五个域各读一次
 *    各算一遍，改配置时必然有一处还是老预算；
 * 2. `bookSnapshot` 是同一次组装、多处复用，两套取数口径会让同一本书在不同
 *    功能里呈现出不同的人物表；
 * 3. `chapterSnippetAround` 解决「章末润色拿到章首上下文」——片段位置只有
 *    调用方知道（选区 / 光标），所以快照里**不含** chapterSnippet，由这里现切。
 */
export interface NovelAiGateContext {
  data: NovelPageData;
  outline: NovelPageOutline;
}

export function useNovelAiGate({ data, outline }: NovelAiGateContext) {
  // ── AI 可用性门控（M8）─────────────────────────────
  // 统一口径：AI 不可用时，各入口据此决定「禁用并说明 / 走本地兜底」，杜绝
  // 「点了没反应」。声明在上下文与编排之前：contextLen 预算与入口禁用都从它取。
  const aiAvailability = useAiAvailability();

  /** EditorPane 命令式 ref：起名插入 / 润色回填 / 续写确认共用 */
  const editorPaneRef = useRef<EditorPaneHandle>(null);

  // ── AI 上下文快照（R-AI-05）：起名与润色共用一份，由采集层按 intent 裁剪 ──
  /**
   * 本书上下文快照：页面层负责「取数」，AI 层负责「裁剪 + 拼 prompt」。
   * 一次组装、多处复用，避免两套取数口径漂移。
   *
   * ⚠️ 不含 `chapterSnippet`（2.10.1）：章节片段的**位置**只有调用方知道
   * （选区在哪、光标在哪），整章塞进快照再被前向截断，会让章末润色拿到章首上下文。
   * 需要片段的调用方用下面的 `chapterSnippetAround` 现场切片。
   */
  const bookSnapshot = useMemo<BookSnapshot>(() => {
    const work = data.works.find((item) => item.id === data.activeWorkId);
    const levels = data.realmCategory?.levels
      ? [...data.realmCategory.levels]
          .sort((a, b) => a.rank - b.rank)
          .map((level) => level.name)
          .filter((name) => name.trim().length > 0)
      : [];

    return {
      workName: work?.name ?? "",
      // 题材（2.7.1）：建书时可选，未设置时由 AI 层按书名 + 要素弱兜底
      workGenre: work?.genre,
      entities: data.entities
        .filter((entity) => entity.workId === data.activeWorkId)
        .map((entity) => ({
          type: entity.type,
          name: entity.name,
          aliases: entity.aliases,
          summary: entity.summary,
        })),
      realmLevels: levels,
    };
  }, [data.works, data.activeWorkId, data.entities, data.realmCategory]);

  /**
   * 取「以选区为中心」的章节片段（前后各半，按预算裁）。
   *
   * 为什么不是整章前向截断：润色第 5000 字处的段落时，前向截断送上去的是
   * 章首 800 字 —— 标注写着「本段所在章节」，实际与选区毫无关系，既烧 token
   * 又误导模型。预算由 `snippetBudget(contextLen, 正文长度)` 算出。
   */
  const chapterSnippetAround = useCallback(
    (from: number, to: number, budget: number): string => {
      const content = data.activeChapter?.content ?? "";
      if (!content || budget <= 0) return "";
      const half = Math.max(200, Math.floor(budget / 2));
      const start = Math.max(0, from - half);
      const end = Math.min(content.length, Math.max(to, from) + half);
      return content.slice(start, end);
    },
    [data.activeChapter],
  );

  /** 当前活动章对应的大纲节点标题（续写 / 摘要共用，锚定剧情走向） */
  const activeOutlineNode = useMemo(
    () =>
      outline.find(
        (node) => node.kind === "chapter" && node.chapterId === data.activeChapterId,
      )?.title,
    [outline, data.activeChapterId],
  );

  /**
   * L3 授权状态（M5）：摘要 / 抽取 / 救援都是「整章正文出境」= L3 级，
   * 必须走统一授权。声明在这里而不是各自域内，是为了让三个域的
   * 「需不需要先授权」判断天然同源（同一份 `l3Enabled` / `scope`）。
   */
  const aiConsent = useAiConsent();

  return {
    aiAvailability,
    /** EditorPane 命令式 ref：起名插入 / 润色回填 / 续写确认共用 */
    editorPaneRef,
    aiConsent,
    bookSnapshot,
    chapterSnippetAround,
    activeOutlineNode,
  };
}

/** 供 `useNovelPage` 透传时取类型（避免它再写一遍 ReturnType） */
export type NovelAiGate = ReturnType<typeof useNovelAiGate>;
