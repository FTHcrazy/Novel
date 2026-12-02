/**
 * 资料卡 / 关联 / 改名同步 / 全书替换 / 起名插入（P2-11 第三刀：从 `useNovelPage` 拆出）
 *
 * 这些动作共享同一个链路核：**当前章走编辑器命令（Ctrl+Z 可撤回），其余章改
 * 内存镜像 + updateChapterContent 落库**。全书替换（P1-4）与改名同步（P-11）
 * 是这条链路的两个入口，offerRenameSync 先统计处数再弹确认；资料卡保存 /
 * 删除、关系增删、起名插入都长在它周围。整块同居一个文件，改替换语义时
 * 不会漏掉同步那条路。
 */

import { useCallback, useEffect, useMemo } from "react";
import type { RefObject } from "react";
import { App } from "antd";
import type { EntitySavePatch, EntityType } from "../types";
import type { EditorPaneHandle } from "../components/EditorPane";
import type { NamingActions } from "../components/NameGeneratorPanel";
import type { WordCountMode } from "@/shared/novel/word-count";
import {
  countTextOccurrences,
  countWords,
  formatThousands,
  replaceTextOccurrences,
} from "../novel-utils";
import { fetchOutlineEntityCastRefs } from "../services/outline-service";
import { logAiEvent } from "@/shared/ai/ai-client";
import type { useNovelData } from "./useNovelData";
import type { useNovelViewState } from "./useNovelViewState";

export interface NovelEntityPageActionsDeps {
  data: ReturnType<typeof useNovelData>;
  view: ReturnType<typeof useNovelViewState>;
  modal: ReturnType<typeof App.useApp>["modal"];
  /** EditorPane 命令式 ref：替换 / 插入 / 追加都走它的命令 */
  editorPaneRef: RefObject<EditorPaneHandle | null>;
  /** 字数口径跟用户设置走（含标点 / 只算汉字），与编辑器保存同源 */
  wordCountMode: WordCountMode;
}

export function useNovelEntityPageActions(deps: NovelEntityPageActionsDeps) {
  const { data, view, modal, editorPaneRef, wordCountMode } = deps;

  const handleAddRelation = useCallback(
    (
      entityId: string,
      entityType: EntityType,
      targetId: string,
      relation: string,
    ): void => {
      const target = data.getEntityById(targetId);
      if (!target) return;
      const ok = data.addLink(
        entityId,
        entityType,
        target.id,
        target.type,
        relation,
      );
      view.showToast(
        ok ? `已关联「${target.name}」` : `与「${target.name}」的该关联已存在`,
        ok ? "info" : "warning",
      );
    },
    [data, view],
  );

  const handleRemoveRelation = useCallback(
    (linkId: string, targetName: string): void => {
      data.removeLink(linkId);
      view.showToast(`已解除与「${targetName}」的关联`, "info");
    },
    [data, view],
  );

  /**
   * 全书 / 本章替换（P1-4）。
   *
   * 走的是与「改名同步正文」同一条链路，原因也一样：
   * - 当前章必须经编辑器命令（`replaceAll`），否则非受控的 CodeMirror 屏上不变，
   *   而且这样整次替换还能 Ctrl+Z 撤回；
   * - 其余章改内存镜像 + `updateChapterContent` 落库 —— 不落库的话下次切进去
   *   编辑器会把旧正文重新读上来，替换等于白做。
   *
   * 替换**不做正则**：一次改掉几十章的正则替换，一旦模式写错（`.` 忘了转义）
   * 就是不可逆的大面积破坏，而作者能用眼睛核对的前提是「找什么就是换什么」。
   */
  const handleReplaceAll = useCallback(
    async (
      keyword: string,
      replacement: string,
      chapterIds: string[],
    ): Promise<void> => {
      const needle = keyword.trim();
      if (!needle || chapterIds.length === 0) return;
      const ids = new Set(chapterIds);
      // 正文懒加载：未加载的章 content 是空串，直接换会「0 处」但显示成功
      await data.ensureAllContents(chapterIds);
      const scoped = data
        .readChaptersWithContent()
        .filter((chapter) => ids.has(chapter.id));
      const activeId = data.activeChapterId;
      const pane = editorPaneRef.current;
      let changed = 0;
      let touched = 0;
      for (const chapter of scoped) {
        if (chapter.id === activeId && pane) {
          const replaced = pane.replaceAll(needle, replacement);
          if (replaced > 0) {
            changed += replaced;
            touched += 1;
          }
          continue;
        }
        const { text, count } = replaceTextOccurrences(
          chapter.content,
          needle,
          replacement,
        );
        if (count === 0) continue;
        // 字数口径跟着用户设置走（含标点 / 只算汉字），与编辑器保存同源
        const wordCount = countWords(text, wordCountMode);
        void data.updateChapterContent(chapter.id, text, wordCount);
        changed += count;
        touched += 1;
      }
      view.showToast(
        changed > 0
          ? `已替换 ${formatThousands(changed)} 处（${formatThousands(touched)} 章）`
          : "没有找到可替换的内容",
        "info",
      );
    },
    [data, wordCountMode, view],
  );

  /**
   * 执行改名同步。
   *
   * 当前章走编辑器命令（`replaceAll` → dispatch → 防抖保存）：编辑器是非受控的
   * CodeMirror 实例，直接改 prop 屏上不会变，还能 Ctrl+Z 撤销整次替换。
   * 其余章改内存镜像 + `updateChapterContent` 落库 —— 不落库的话下次切进去
   * 编辑器会把旧文本重新读上来，等于替换白做。
   */
  const applyRenameSync = useCallback(
    async (
      chapters: ReadonlyArray<{ id: string; content: string }>,
      oldName: string,
      newName: string,
    ): Promise<void> => {
      const activeId = data.activeChapterId;
      const pane = editorPaneRef.current;
      let changed = 0;
      let chapterCount = 0;
      for (const chapter of chapters) {
        if (chapter.id === activeId && pane) {
          const replaced = pane.replaceAll(oldName, newName);
          if (replaced > 0) {
            changed += replaced;
            chapterCount += 1;
          }
          continue;
        }
        const { text, count } = replaceTextOccurrences(
          chapter.content,
          oldName,
          newName,
        );
        if (count === 0) continue;
        // 字数口径跟着用户的设置走（含标点 / 只算汉字），与编辑器保存同源
        const wordCount = countWords(text, wordCountMode);
        void data.updateChapterContent(chapter.id, text, wordCount);
        changed += count;
        chapterCount += 1;
      }
      view.showToast(
        changed > 0
          ? `已同步 ${formatThousands(changed)} 处（${formatThousands(chapterCount)} 章）`
          : "正文里已经没有旧名了",
        "info",
      );
    },
    [data, wordCountMode, view],
  );

  /**
   * 改名后把正文里的旧名一起换掉（P-11）。
   *
   * 只在**名字真的变了**时问：编辑摘要 / 别名 / 性格都走同一个保存口，
   * 每次都弹一次确认会把「保存」变成两步操作，最后用户全点「否」。
   *
   * 先统计再问：处数与章数必须在确认框里说清。作者关心的是「要改多少处」，
   * 一句「是否同步正文」他没法判断代价。
   */
  const offerRenameSync = useCallback(
    async (entity: { workId: string; name: string }, nextName: string): Promise<void> => {
      const oldName = entity.name;
      const scoped = data.chapters.filter(
        (chapter) => chapter.workId === entity.workId,
      );
      // 正文懒加载：统计与替换遍历全量 content，先把本书正文回填再算
      await data.ensureAllContents(scoped.map((chapter) => chapter.id));
      const hydrated = data
        .readChaptersWithContent()
        .filter((chapter) => chapter.workId === entity.workId);
      let total = 0;
      let touched = 0;
      for (const chapter of hydrated) {
        const count = countTextOccurrences(chapter.content, oldName);
        if (count === 0) continue;
        total += count;
        touched += 1;
      }
      // 正文里一处都没有：改名就只是改名，不打扰
      if (total === 0) return;
      modal.confirm({
        title: `正文里还有 ${formatThousands(total)} 处「${oldName}」`,
        content: `分布在 ${formatThousands(touched)} 章。要把它们一并改成「${nextName}」吗？只改正文文字，标注与检索都会跟着新名走。`,
        okText: "一并替换",
        cancelText: "保持原文",
        onOk: () => {
          void applyRenameSync(hydrated, oldName, nextName);
        },
      });
    },
    [applyRenameSync, data, modal],
  );

  /** 资料卡编辑保存（R23）：详情页编辑名称 / 类型 / 别名 / 一句话 / 性格 */
  const handleSaveEntity = useCallback(
    (entityId: string, patch: EntitySavePatch): void => {
      const target = data.entities.find((entity) => entity.id === entityId);
      data.updateEntity(entityId, patch);
      view.showToast("资料卡已保存");
      const nextName = typeof patch.name === "string" ? patch.name.trim() : "";
      if (target && nextName && nextName !== target.name) {
        void offerRenameSync(target, nextName);
      }
    },
    [data, offerRenameSync, view],
  );

  /**
   * 删除资料卡（O-18）：移入回收站，30 天内可恢复（O-13b）。
   *
   * 文案必须写清「可恢复」——回收站不收要素曾是这张卡的缺口，用户按下去
   * 只能靠猜。删除后立即收起详情：继续停在已删除的卡上，下一次编辑会把它
   * 当作在架数据重新写回（`saveEntity` 是 upsert，会把 deleted_at 留着但内容已改）。
   *
   * 大纲联动提示：绑定过大纲的作品，其角色要素会镜像进大纲实体表（同一 id）。
   * 确认框弹出前反查一次大纲引用：被大纲事件引用 / 大纲里还有镜像实体时，
   * 在确认文案里点明「大纲那份不会跟着删」，避免作者误以为会级联清理。
   * 反查失败静默降级为普通确认——删除本身不该被一次查询卡死。
   */
  const handleDeleteEntity = useCallback(
    async (entityId: string): Promise<void> => {
      const target = data.entities.find((entity) => entity.id === entityId);
      if (!target) return;
      let refs: { events: number; casts: number; linked: boolean } = {
        events: 0,
        casts: 0,
        linked: false,
      };
      try {
        refs = await fetchOutlineEntityCastRefs(entityId);
      } catch {
        // 查询失败只少一条提示，不阻塞删除
      }
      const outlineNote =
        refs.events > 0
          ? `注意：这个要素已同步到大纲，被 ${refs.events} 个大纲事件引用；删除后大纲中的角色卡与出场记录会保留，但不再与作品同步。`
          : refs.linked
            ? "注意：这个要素已同步到大纲，大纲里还留有一份角色卡；删除后大纲那份会保留，但不再与作品同步。"
            : "";
      modal.confirm({
        title: `删除「${target.name}」？`,
        content: outlineNote
          ? `卡片会移入回收站，30 天内可恢复；别名、关联与境界绑定都会保留。\n${outlineNote}`
          : "卡片会移入回收站，30 天内可恢复；别名、关联与境界绑定都会保留。",
        okText: "删除",
        okButtonProps: { danger: true },
        cancelText: "取消",
        onOk: () => {
          data.removeEntity(entityId);
          view.closeEntityDetail();
          view.showToast("已移入回收站", "info");
        },
      });
    },
    [data, modal, view],
  );

  // ── 起名工具（R18 / 步骤三）：双出口 + 收藏夹编排 ──────────────────────────
  // (editorPaneRef 已在 AI 上下文段上方声明，供润色 / 续写共用)

  /**
   * 把名字插入正文光标处（不依赖选区；选区非空则替换）。
   *
   * ⚠️ 只有真的插进去才上报 adopt：编辑器未挂载（书架视图 / 章节还没起来）时
   * 上报会把「采纳率」抬高成假数据 —— 度量必须跟着真实副作用走。
   */
  const handleInsertName = useCallback(
    (name: string): void => {
      const pane = editorPaneRef.current;
      if (!pane) {
        view.showToast("编辑器还没就绪，先把光标放到正文里", "warning");
        return;
      }
      pane.insertText(name);
      // 起名采纳上报（M1a）：B1 判据②「起名 → 插入正文 落一条 adopt」
      void logAiEvent({ intent: "naming", step: "adopt" });
    },
    [view],
  );

  /**
   * 起名结果「寓意」插入正文（2.8.1）
   *
   * 寓意本身就是一句命名释义，作者常直接写进人物出场段或设定清单。
   * 拼成 `名字：寓意` 而不是只丢寓意：单看一句话读者不知道说的是谁，
   * 而插入后就地编辑的成本远低于重新补名字。
   */
  const handleInsertMeaning = useCallback(
    (name: string, meaning: string): void => {
      const text = meaning.trim();
      if (!text) return;
      const pane = editorPaneRef.current;
      if (!pane) {
        view.showToast("编辑器还没就绪，先把光标放到正文里", "warning");
        return;
      }
      pane.insertText(`${name}：${text}`);
      // 寓意插入正文同样算「采纳」
      void logAiEvent({ intent: "naming", step: "adopt" });
    },
    [view],
  );

  /**
   * 行囊表格「插入本章末尾」（REQ-034）：跨窗口桥。
   *
   * 行囊已迁独立窗口（PackWindow），它把 Markdown 文本经
   * `pack-insert-into-chapter` 广播发过来，本窗口订阅后写入当前章末尾。
   * 广播会送达所有窗口，但只有本窗口注册了写入能力，其余窗口忽略。
   *
   * 不在这里调 flushSave：`appendText` 走的是 CodeMirror 的 dispatch，
   * 会经 updateListener → `setContent` → 编辑器自己的防抖保存落库。
   */
  useEffect(() => {
    const api = window.electronAPI?.windowAPI;
    if (!api) return undefined;
    const handler = (...args: unknown[]): void => {
      const text = args[0];
      if (typeof text !== "string" || !text) return;
      editorPaneRef.current?.appendText(text);
    };
    api.on("pack-insert-into-chapter", handler);
    return () => api.off("pack-insert-into-chapter", handler);
  }, []);
  const handleCreateEntityFromName = useCallback(
    (name: string): void => {
      const trimmed = name.trim();
      if (!trimmed || !data.activeWorkId) return;
      const result = data.markSelectionAsEntity(trimmed, "character");
      if (!result) {
        view.showToast("建卡失败，请重试", "warning");
        return;
      }
      if (result.mode === "created") {
        view.showToast(`已创建角色「${result.entity.name}」`);
      } else if (result.mode === "linked") {
        view.showToast(`已关联为「${result.entity.name}」的别名`);
      } else {
        view.showToast(`「${result.entity.name}」已在设定库中`, "info");
      }
      // 起名 → 建角色卡同样算「采纳」（M1a）
      void logAiEvent({ intent: "naming", step: "adopt" });
    },
    [data, view],
  );

  /** 起名工具动作组（透传给 NameGeneratorPanel） */
  const namingActions = useMemo<NamingActions>(
    () => ({
      onInsertToEditor: handleInsertName,
      onInsertMeaning: handleInsertMeaning,
      onCreateCharacter: handleCreateEntityFromName,
      onAddFavorite: (name, kind, style, source) =>
        data.addNameFavorite(data.activeWorkId, name, kind, style, source),
      onRemoveFavorite: data.removeNameFavorite,
      // 「去设置」：面板不碰窗口层，由这里发跨窗口消息。用 sendTo 而不是
      // settings-window-open 是为了带 section —— 只把设置窗口拉到首页，
      // 用户还要自己再找「AI 配置」，等于把「去配置」的摩擦推后一步。
      // `create` + `queue`：窗口没开会先拉起、消息入队，preload 挂载后补投。
      onOpenAiSettings: () => {
        void window.electronAPI?.windowAPI.sendTo(
          "settings",
          "settings-section-jump",
          { section: "ai" },
          true,
          { create: true, queue: true },
        );
      },
    }),
    [handleInsertName, handleInsertMeaning, handleCreateEntityFromName, data],
  );

  /** 起名工具避开已用名：当前作品的要素 name + aliases 去重 */
  const namingExclude = useMemo(() => {
    const owned = data.entities.filter(
      (entity) => entity.workId === data.activeWorkId,
    );
    const set = new Set<string>();
    for (const entity of owned) {
      if (entity.name) set.add(entity.name);
      for (const alias of entity.aliases) {
        if (alias) set.add(alias);
      }
    }
    return Array.from(set);
  }, [data.entities, data.activeWorkId]);

  /** 当前作品收藏夹（按 createdAt 倒序，已由 useNovelData 排好） */
  const namingFavorites = useMemo(
    () => data.nameFavoritesOf(data.activeWorkId),
    [data],
  );

  return {
    handleAddRelation,
    handleRemoveRelation,
    handleReplaceAll,
    handleSaveEntity,
    handleDeleteEntity,
    handleInsertName,
    handleInsertMeaning,
    handleCreateEntityFromName,
    namingActions,
    namingExclude,
    namingFavorites,
  };
}
