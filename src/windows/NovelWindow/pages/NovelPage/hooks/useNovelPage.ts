import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App } from "antd";
import { tracePerf } from "../../../perf-trace";
import {
  applyCustomTypeColors,
  buildBreadcrumb,
  buildEntityTerms,
  buildOutlineTree,
  buildWorkMeta,
  formatClock,
  formatThousands,
} from "../novel-utils";
import { logUsageEvent } from "../services/novel-service";
import { quickAddPackItem } from "@/shared/components/CharacterPack/services/pack-service";
import { notifyQuickAdded } from "@/shared/components/CharacterPack/pack-config";
import { subscribeDualChannel } from "@/shared/novel/dual-channel";
import {
  NOVEL_OPEN_SETTING_CENTER_CHANNEL,
  parseOpenSettingCenterRequest,
} from "@/shared/novel/open-setting-center";
import { buildEntityTypesValue, type EntityTypesContextValue } from "./entity-types-context";
import type { EntityType } from "../types";
import {
  editorActions,
  needsFlushSave,
  useNovelEditorStore,
} from "../store/useNovelEditorStore";
import { dismiss } from "../store/useHoverStore";
import { useEntityHover } from "./useEntityHover";
import { useNovelData } from "./useNovelData";
import { useNovelEditorState } from "./useNovelEditorState";
import { useNovelShortcuts } from "./useNovelShortcuts";
import { useNovelViewState } from "./useNovelViewState";
// 导出域（TXT / Word / 设定卡）从本文件拆出（P2-11），这里只做组合
import { useNovelExport } from "./useNovelExport";
// AI 五域（润色 / 续写 / 摘要 / 抽取 / 救援）与其共用底座从本文件拆出（P2-11 第二刀）
import { useNovelAiGate } from "./useNovelAiGate";
import { useNovelAiPayload } from "./useNovelAiPayload";
import { useNovelAiPolish } from "./useNovelAiPolish";
import { useNovelAiContinuation } from "./useNovelAiContinuation";
import { useNovelAiSummary } from "./useNovelAiSummary";
import { useNovelAiExtract } from "./useNovelAiExtract";
import { useNovelAiRescue } from "./useNovelAiRescue";
import { usePackProtagonist } from "./usePackProtagonist";
// 续写位置记忆（R6 / D-04）从本文件拆出（第三刀）
import { useNovelChapterPositions } from "./useNovelChapterPositions";
// 大纲板 + 灵感速记动作组从本文件拆出（第三刀）
import { useNovelNoteActions } from "./useNovelNoteActions";
// 防误触排序确认状态机从本文件拆出（第三刀）
import { useNovelReorderConfirm } from "./useNovelReorderConfirm";
// 资料卡 / 关联 / 全书替换 / 改名同步 / 起名插入从本文件拆出（第三刀）
import { useNovelEntityPageActions } from "./useNovelEntityPageActions";
// 行囊 / 关系图 / 地图窗口桥从本文件拆出（第三刀）
import { useNovelPackBridge } from "./useNovelPackBridge";
// 自定义要素类型从本文件拆出（第三刀）
import { useNovelCustomTypes } from "./useNovelCustomTypes";
// 作品管理 handlers 从本文件拆出（第三刀）
import { useNovelWorkHandlers } from "./useNovelWorkHandlers";
// 章节批量操作 + 快照回滚 / 存版从本文件拆出（第三刀）
import { useNovelChapterHandlers } from "./useNovelChapterHandlers";

/**
 * 小说编辑器页面组合层
 *
 * 只做三件事：组合三个 Hook、准备跨组件的派生数据、编排页面级交互。
 * 业务数据访问在 useNovelData，输入与保存在 useNovelEditorState，
 * 折叠与浮层在 useNovelViewState，本层不重复实现它们的逻辑。
 */
export function useNovelPage() {
  /**
   * antd 上下文内的确认框（REQ-060）。
   *
   * 不用静态 `Modal.confirm`：那会新建独立 React root，脱离 `ConfigProvider`
   * 主题（暗色下会掉成白底）。`App.useApp()` 拿到的 `modal` 挂在
   * `<AntdApp>`（`src/windows/NovelWindow/App.tsx`）之下，主题与 z-index 都对。
   */
  const { modal } = App.useApp();

  const data = useNovelData();
  const editor = useNovelEditorState(data);
  const view = useNovelViewState();
  // hover 只注册副作用，不返回状态（卡片自己订阅 store，页面不跟着悬停重渲染）
  useEntityHover(data.getEntityById);

  /**
   * 行囊主角绑定（右侧要素栏 ↔ 行囊面板的交叉点）。
   *
   * 放在页面层而不是行囊模块里：它要在行囊面板关闭时依然生效——作者可能
   * 只是在右侧要素栏把某个角色设为主角，行囊面板压根没打开过。
   */
  const {
    protagonistEntityId,
    designate: designateProtagonist,
    refresh: refreshProtagonist,
  } = usePackProtagonist(data.activeWorkId);

  const handleSetProtagonist = useCallback(
    (entityId: string): void => {
      void designateProtagonist(entityId);
    },
    [designateProtagonist],
  );

  // 只取低频切片：正文 / 字数 / 保存态由各自组件订阅 store，
  // 这里一旦订阅，敲一个字就会把整棵树推一遍
  const { settings } = editor;

  // ── 自定义要素类型（R23）搬到独立 hook（第三刀）：整读整写的持久化时机收在域内 ──
  const {
    customTypes,
    handleAddCustomType,
    handleRenameCustomType,
    handleRecolorCustomType,
    handleRemoveCustomType,
  } = useNovelCustomTypes({ migrateEntityType: data.migrateEntityType });

  // 装载失败不能停在无声空态：bundle 为 null 时整页没有内容也没有提示，
  // 用户只会以为「这个功能是空的」。给一次明确告警，reload 入口照常可用。
  useEffect(() => {
    if (!data.loadError) return;
    view.showToast(data.loadError, "warning");
  }, [data.loadError, view]);

  const entityTypesValue = useMemo<EntityTypesContextValue>(
    () => buildEntityTypesValue(customTypes),
    [customTypes],
  );

  /** 标注层词库：随要素保存即时刷新；自建类型词条带注入色（R23） */
  const terms = useMemo(
    () =>
      applyCustomTypeColors(
        buildEntityTerms(data.entities, settings.annotationTypes),
        customTypes,
      ),
    [data.entities, settings.annotationTypes, customTypes],
  );

  const breadcrumb = useMemo(
    () =>
      buildBreadcrumb(data.volumes, data.chapters, data.activeChapterId, {
        numberStyle: settings.numberStyle,
        volumeSuffix: settings.volumeSuffix,
      }),
    [data.volumes, data.chapters, data.activeChapterId, settings],
  );

  /**
   * 大纲树：骨架取自真实卷章（大纲里点章节 = 真跳转），伏笔来自 outlineEntries。
   * 序号标签随「数字样式 + 章节/卷后缀」配置派生，与左栏章节树严格一致。
   *
   * 依赖 data.groups（而非 volumes/chapters 各自重算）：useNovelData 已经为
   * 左栏章节树建好了分组，大纲直接复用同一份，避免同一轮渲染里建两遍。
   */
  const outline = useMemo(
    () =>
      buildOutlineTree(
        data.groups,
        data.chapters,
        data.outlineEntries,
        {
          numberStyle: settings.numberStyle,
          chapterSuffix: settings.chapterSuffix,
          volumeSuffix: settings.volumeSuffix,
        },
      ),
    [data.groups, data.chapters, data.outlineEntries, settings],
  );

  const handleSaveNow = useCallback(async (): Promise<void> => {
    const ok = await editor.flushSave();
    if (ok) {
      view.showToast(`已保存 · ${formatClock(Date.now())}`);
    } else {
      // 草稿还在内存里（调保存也不会丢），30s 兜底会重试；如实告知，别谎报成功
      view.showToast("保存失败，草稿仍在本地，稍后自动重试", "warning");
    }
  }, [editor, view]);

  const handleNewChapter = useCallback((): void => {
    const id = data.createChapter(data.activeChapter?.volumeId);
    if (id) view.showToast("已新建章节", "info");
  }, [data, view]);

  /** 在指定卷末尾新建章节（卷头 + 按钮）：空卷也能直接加章 */
  const handleCreateChapterInVolume = useCallback(
    (volumeId: string): void => {
      const id = data.createChapter(volumeId);
      if (id) view.showToast("已在本卷新建章节", "info");
    },
    [data, view],
  );

  /**
   * 切章 / 切作品：行囊已是独立窗口（PackWindow），由 `novel-work-changed`
   * 广播主动跟进 —— 它会先 flush 旧作品的草稿再重载 bundle，无需页面侧拦截。
   */
  const handleSelectChapter = useCallback(
    (chapterId: string): void => {
      if (chapterId === data.activeChapterId) {
        dismiss();
        return;
      }
      const swStart = Date.now();
      data.selectChapter(chapterId);
      tracePerf("editor", "chapter-select", {
        durationMs: Date.now() - swStart,
        extra: { chapterId },
      });
      dismiss();
    },
    [data, dismiss],
  );

  const handleSelectWork = useCallback(
    (workId: string): void => {
      if (workId === data.activeWorkId) return;
      const swStart = Date.now();
      data.setActiveWorkId(workId);
      tracePerf("editor", "work-select", {
        durationMs: Date.now() - swStart,
        extra: { workId },
      });
    },
    [data],
  );

  // ── 续写位置记忆（R6 / D-04）搬到独立 hook（第三刀）：ref 所有权 + 防抖 + 恢复点三段一体 ──
  const {
    handleCursorChange,
    handleScrollChange,
    chapterSeed,
    savePositionNow,
  } = useNovelChapterPositions({
    activeWorkId: data.activeWorkId,
    activeChapterId: data.activeChapterId,
    lastPosition: data.lastPosition,
  });

  // ── 行囊 / 关系图 / 地图窗口桥搬到独立 hook（第三刀）：打开-回执-广播协议三段一体 ──
  // 声明必须在 handleResetTemplate 之前：重置要 setPackNonce 让行囊窗口重挂载
  const {
    openPackWindow,
    openRelationWindow,
    openMapWindow,
    packOpening,
    setPackNonce,
  } = useNovelPackBridge({
    activeWorkId: data.activeWorkId,
    activeChapterId: data.activeChapterId,
    view,
  });

  // ── 作品管理（R29）：组合层只做编排与提示，数据操作在 useNovelData ──
  const workMeta = useMemo(
    () => buildWorkMeta(data.volumes, data.chapters),
    [data.volumes, data.chapters],
  );

  // 五个作品级 handlers 搬到独立 hook（第三刀）
  const {
    handleCreateWork,
    handleRenameWork,
    handleSetWorkGenre,
    handleDeleteWork,
    handleResetTemplate,
  } = useNovelWorkHandlers({
    data,
    view,
    clearDrafts: editor.clearDrafts,
    refreshProtagonist,
    setPackNonce,
  });

  // 导出域（TXT / Word / 设定卡）搬到独立 hook（P2-11）：它是纯编排，
  // 只依赖 data / settings / view，没必要占着组合层的行数。
  const {
    exportProgress,
    handleExportBook,
    handleExportVolume,
    handleExportChapter,
    handleExportDocx,
    handleExportCard,
  } = useNovelExport({ data, settings, view });

  /** 设定 / 替换 / 取消当前境界（R25）：数据层先摘旧绑定再落新绑定 */
  const handleSetEntityLevel = useCallback(
    (
      entityId: string,
      entityType: EntityType,
      rungId: string | null,
      sub?: number,
    ): void => {
      data.setEntityLevel(entityId, entityType, rungId, sub);
      view.showToast(
        rungId === null ? "已取消当前境界绑定" : "已更新当前境界",
        "info",
      );
    },
    [data, view],
  );

  // ── 章节批量操作 + 快照回滚 / 存版搬到独立 hook（第三刀）：「先撤草稿再动数据」纪律整块钉住 ──
  const {
    handleDeleteChapter,
    handleBatchDeleteChapters,
    handleDuplicateChapters,
    handleMergeChapters,
    handleSplitChapterAt,
    handleRollback,
    handleSaveVersion,
  } = useNovelChapterHandlers({ data, editor, view });

  const handleMark = useCallback(
    (type: EntityType): void => {
      const result = editor.markSelection(type);
      if (!result) return;
      if (result.mode === "created") {
        view.showToast(`已创建${result.entity.name}并加入词库`);
      } else if (result.mode === "linked") {
        view.showToast(`已关联为${result.entity.name}的别名`);
      } else {
        view.showToast(`${result.entity.name}已在设定库中`, "info");
      }
    },
    [editor, view],
  );

  const handleOpenEntity = useCallback(
    (entityId: string): void => {
      dismiss();
      view.openEntityDetail(entityId);
    },
    [view],
  );

  // ── 选区右键菜单（O3 ③右键版）：锚点 + 新建 / 绑定 ────────────────────
  // pos 是右键落点的文档偏移：无选区时的「在此处拆章」按它切
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; pos: number } | null>(
    null,
  );

  /** EditorPane 上报的右键坐标（stage 相对，已 clamp）与落点偏移 */
  const handleEditorContextMenu = useCallback(
    (x: number, y: number, pos: number): void => {
      setCtxMenu({ x, y, pos });
    },
    [],
  );

  const closeCtxMenu = useCallback(() => setCtxMenu(null), []);

  /** 右键「在此处拆章」：先收菜单再拆（拆完编辑器会重灌正文，菜单留着会挡视线） */
  const handleCtxSplit = useCallback(
    (pos: number): void => {
      setCtxMenu(null);
      void handleSplitChapterAt(pos);
    },
    [handleSplitChapterAt],
  );

  /** 物品名长度上限：正文里选中的常常是整句，超过这个长度当物品名没有意义 */
  const QUICK_ADD_NAME_MAX = 40;

  /**
   * 选区右键 → 记入背包（REQ-027）。
   *
   * 面板开着时由面板改它自己的内存文档（脏计数 +1，需保存），没开则落主进程
   * （它会自己判断要不要并进草稿）—— 两边的选择封装在 `quickAddPackItem` 里，
   * 这里只负责取文本、给出反馈。
   *
   * 落主进程那条路**必须广播** `notifyQuickAdded`：行囊窗口是另一个渲染进程，
   * 不通知它，下一次整文档保存就会把刚记的物品连草稿一起清掉。
   */
  const handleCtxToPack = useCallback(async (): Promise<void> => {
    const text = (editor.selection?.text ?? "").trim();
    setCtxMenu(null);
    editor.setSelection(null);
    if (!text) {
      view.showToast("先选中要记入的物品名", "warning");
      return;
    }
    const name = text.slice(0, QUICK_ADD_NAME_MAX);
    const itemId = await quickAddPackItem(data.activeWorkId, {
      name,
      chapterId: data.activeChapterId ?? "",
    });
    if (itemId) {
      notifyQuickAdded(data.activeWorkId, itemId);
      view.showToast(`已记入背包：${name}${text.length > name.length ? "…" : ""}`);
    } else {
      view.showToast("记入背包失败，请重试", "warning");
    }
  }, [data, editor, view]);

  const handleCtxMark = useCallback(
    (type: EntityType): void => {
      setCtxMenu(null);
      handleMark(type);
    },
    [handleMark],
  );

  // ── AI 五域（P2-11 第二刀）：门控与上下文 → 按范围取正文 → 五个功能域 ──
  // 拆成七个 hook 而不是一个大的：每个域只拿到自己真要的那几样，跨域引用必须
  // 显式传参。最典型的是「按范围取正文」——摘要 / 抽取 / 救援三个域都只能用
  // 同一个 `buildL3Payload`，谁都不许自己拼一份整章正文（那正是超发）。
  const {
    aiAvailability,
    editorPaneRef,
    aiConsent,
    bookSnapshot,
    chapterSnippetAround,
    activeOutlineNode,
  } = useNovelAiGate({ data, outline });

  const { buildL3Payload, estimateScopePayload } = useNovelAiPayload({
    data,
    editor,
    contextLen: aiAvailability.config?.contextLen,
  });

  // AI 润色 / 文本变换（R-AI-03 / R-AI-06）
  const {
    polish,
    runPolish,
    handleCtxTransform,
    handleCtxPolish,
    handlePolishConfirm,
    handlePolishClose,
    handlePolishRetry,
  } = useNovelAiPolish({
    editor,
    view,
    editorPaneRef,
    bookSnapshot,
    chapterSnippetAround,
    setCtxMenu,
    contextLen: aiAvailability.config?.contextLen,
  });

  // AI 续写（R-AI-07 / B5 流式）
  const {
    continuation,
    abortContinuation,
    runContinuation,
    handleContinuationConfirm,
    handleContinuationClose,
    handleContinuationRetry,
    requestContinuation,
  } = useNovelAiContinuation({
    data,
    view,
    modal,
    bookSnapshot,
    activeOutlineNode,
    editorPaneRef,
  });

  // AI 章节摘要（R-AI-09）
  const {
    summary,
    summaryPending,
    summaryPendingScope,
    runChapterSummary,
    handleSummaryConsentConfirm,
    handleSummaryConsentCancel,
    handleSummaryClose,
    handleApplySummaryNote,
    handleUndoSummaryBatch,
  } = useNovelAiSummary({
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
  });

  // AI 实体抽取（R-AI-08）
  const {
    extract,
    extractPending,
    extractPendingScope,
    runEntityExtract,
    handleExtractConsentConfirm,
    handleExtractConsentCancel,
    handleExtractToggle,
    handleExtractTypeChange,
    handleExtractConfirm,
    handleExtractClose,
  } = useNovelAiExtract({
    data,
    view,
    modal,
    aiAvailability,
    aiConsent,
    bookSnapshot,
    customTypes,
    buildL3Payload,
    estimateScopePayload,
  });

  // R-AI-11 卡文救援（三入口共用同一浮层）
  const {
    rescueOpen,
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
  } = useNovelAiRescue({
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
  });

  // ── 资料卡 / 关联 / 全书替换 / 改名同步 / 起名插入搬到独立 hook（第三刀）──
  // 共享「当前章走编辑器命令、其余章落库」的同一条链路核，整块同居一个文件
  const {
    handleAddRelation,
    handleRemoveRelation,
    handleReplaceAll,
    handleSaveEntity,
    handleDeleteEntity,
    namingActions,
    namingExclude,
    namingFavorites,
  } = useNovelEntityPageActions({
    data,
    view,
    modal,
    editorPaneRef,
    wordCountMode: editor.settings.wordCountMode,
  });

  const handleNewVolume = useCallback((): void => {
    const id = data.createVolume();
    if (id) view.showToast("已新建一卷，可把章节拖到卷头归入");
  }, [data, view]);
  /** 卷命名：与章节重命名一致静默生效 */
  const handleRenameVolume = useCallback(
    (volumeId: string, name: string): void => {
      data.renameVolume(volumeId, name);
    },
    [data],
  );

  /**
   * 删除卷（卷头悬浮删除，弹层里已二次确认）。
   *
   * 先逐章撤草稿与在途防抖再删（理由同删单章：防抖拿已删 id 落库会把保存态
   * 永久卡在 failed）。逐章 drop 而不是 clearDrafts——后者清空全作品草稿，
   * 删一卷不该连累其他卷里还没存的内容。
   */
  const handleDeleteVolume = useCallback(
    (volumeId: string): void => {
      const group = data.groups.find((item) => item.volume.id === volumeId);
      if (!group) return;
      for (const chapter of group.chapters) {
        editor.dropChapterDraft(chapter.id);
      }
      const count = group.chapters.length;
      data.deleteVolume(volumeId);
      view.showToast(
        count > 0 ? `本卷及其下 ${count} 章已删除` : "空卷已删除",
        "info",
      );
    },
    [data, editor, view],
  );

  /** 添加要素关联（人物关系等）：重复关联给出提示 */

  /** 把名字建为角色卡（type=character，名字带入；复用 markSelectionAsEntity 走查重 + 落库） */

  const handleRestoreRecovery = useCallback((): void => {
    editor.dismissRecovery();
  }, [editor]);

  // ── 大纲板 + 灵感速记动作组搬到独立 hook（第三刀）：单向流 O-12 的编排整块离开组合层 ──
  const {
    outlineActions,
    inspirationActions,
    globalIdeaOpen,
    closeGlobalIdea,
    handleMoveNote,
    handleUpdateNote,
    handleTogglePinNote,
    handleRemoveNote,
  } = useNovelNoteActions({ data, view, requestRescue });

  // ── 防误触排序（R9 增强）搬到独立 hook（第三刀）：request/apply/confirm/cancel 四态一体 ──
  const {
    reorderPreview,
    handleReorderChapter,
    handleMoveChapterToVolume,
    handleReorderVolume,
    confirmReorder,
    cancelReorder,
  } = useNovelReorderConfirm({ data, editor, view });

  /**
   * O-12 全局灵感抽屉的数据与动作。
   *
   * 数据源用 allNotes（全部作品 + 未归属），与书架同一份库行；归属/置顶/
   * 编辑/删除都走页面层同一组回调，保证编辑器和书架动作集完全一致。
   * 抽屉里 showCapture=false，onAdd 不会被调用，但仍透传一份以贴合契约。
   */
  const workOptions = useMemo(
    () => data.works.map((work) => ({ id: work.id, name: work.name })),
    [data.works],
  );
  const workNameOfNullable = useCallback(
    (workId: string): string | null => data.works.find((w) => w.id === workId)?.name ?? null,
    [data.works],
  );
  // 抽屉 showCapture=false，捕捉框不渲染、onAdd 不会被调用；给一个贴合契约的
  // 最小实现（新增到当前作品），避免脆弱的「取 allNotes[0] 再迁移」写法。
  const globalIdeaOnAdd = useCallback(
    (content: string): boolean => {
      if (!content.trim()) return false;
      data.addNote(content);
      return true;
    },
    [data],
  );

  // Esc 关闭链：设置 → 快照 → 专注模式（逐层退出，章节跳转面板自己处理 Esc；
  // 行囊已是独立窗口，本窗口的 Esc 不再越界管它）
  const handleEscape = useCallback((): void => {
    // 设定中心是最上层浮层，先关它：否则 Esc 会穿透去关排版抽屉，
    // 作者以为关的是眼前这个大面板
    if (view.settingCenterOpen) {
      view.closeSettingCenter();
      return;
    }
    if (view.settingsOpen) {
      view.closeSettings();
      return;
    }
    if (view.snapshotOpen) {
      view.closeSnapshot();
      return;
    }
    if (view.focusMode) {
      view.exitFocus();
    }
  }, [view]);

  useNovelShortcuts({
    onSave: () => void handleSaveNow(),
    onJump: () => (view.jumpOpen ? view.closeJump() : view.openJump()),
    onNewChapter: handleNewChapter,
    onToggleFocus: view.toggleFocus,
    /* 阅读模式（O-05）：状态在 store 里，走模块级 action 取值即可 ——
       快捷键回调在 session 内只绑一次，不能依赖会随渲染变化的闭包 */
    onToggleReadMode: () =>
      editorActions.updateSetting(
        "readMode",
        !useNovelEditorStore.getState().settings.readMode,
      ),
    onTogglePack: openPackWindow,
    onOpenSettings: () => view.openSettingCenter(null),
    onEscape: handleEscape,
  });

  // 目标达成只提示一次：跨过目标线的那一刻给轻提示 + 进度条填满（设计方案 §07），
  // 并上报 usage_log（R14：goal_reach 是北极星指标的达成事件）。
  //
  // 这里用 store.subscribe 而不是 useMemo 订阅：今日字数每敲一个字都在变，
  // 若让页面根订阅它，打字又会把整棵树推一遍。subscribe 只跑副作用、不渲染。
  const goalNotifiedRef = useRef(false);
  const showToastRef = useRef(view.showToast);
  useEffect(() => {
    showToastRef.current = view.showToast;
  }, [view.showToast]);

  useEffect(() => {
    const check = (todayTotal: number, dailyGoal: number): void => {
      if (dailyGoal <= 0) return;
      if (todayTotal < dailyGoal) {
        goalNotifiedRef.current = false;
        return;
      }
      if (goalNotifiedRef.current) return;
      goalNotifiedRef.current = true;
      showToastRef.current(`今日目标达成 · ${formatThousands(dailyGoal)} 字`);
      void logUsageEvent("goal_reach", { goal: dailyGoal, words: todayTotal });
    };

    const unsubscribe = useNovelEditorStore.subscribe((state, previous) => {
      if (
        state.todayTotal === previous.todayTotal &&
        state.settings.dailyGoal === previous.settings.dailyGoal
      ) {
        return;
      }
      check(state.todayTotal, state.settings.dailyGoal);
    });
    return unsubscribe;
  }, []);

  // ── 跨窗口导航：行囊窗口 → 本窗口设定中心（UI-03） ──
  // 行囊窗口的空态引导「去设定中心创建等级体系」自己开不了设定中心（它不是
  // NovelWindow 的组件），靠这条频道把请求送过来。主进程已把本窗口拉到前面并
  // 转发负载，这里只负责落地：打开设定中心 + 定位到目标分类。
  //
  // 防串书：行囊窗口可能开着另一本书（多作品场景），负载带 workId，不是当前
  // 作品就忽略 —— 否则会把作者正在写的书拽到别的书的设定中心。
  //
  // 定位失败（分类被删 / 传了 null）回落默认态，不报错：导航失败不该把作者
  // 卡在错误上（见 open-setting-center.ts 的 categoryId 语义）。
  //
  // 依赖 openSettingCenter 这个 useCallback([]) 稳定引用，而非整个 view 对象
  // （view 是每渲染新建的字面量，会白订阅一遍）。
  const openSettingCenter = view.openSettingCenter;
  useEffect(() => {
    const handler = (...args: unknown[]) => {
      const req = parseOpenSettingCenterRequest(args);
      if (!req) return;
      if (req.workId && req.workId !== data.activeWorkId) return;
      openSettingCenter(req.categoryId);
    };
    return subscribeDualChannel(NOVEL_OPEN_SETTING_CENTER_CHANNEL, handler);
  }, [data.activeWorkId, openSettingCenter]);

  // 关窗前的最后一次 flush（需求稿 §2：关窗永不询问，数据由持久化兜底）；
  // 位置记忆同步落库，下次打开原位续写（R6）
  useEffect(() => {
    // failed 也要补一次：这是编辑者能拿到的最后一次落库机会，
    // 只判 pending 会让「上次保存失败的那段正文」在关窗时静默丢失
    const flush = () => {
      if (needsFlushSave()) void editorActions.flushSave();
      savePositionNow();
    };
    window.addEventListener("beforeunload", flush);
    return () => window.removeEventListener("beforeunload", flush);
  }, [savePositionNow]);

  /**
   * AI 入口「待授权」态（O-06）。
   *
   * 判据是「配置齐全、但 L3 总开关没开」：摘要 / 续写会发送整章正文，点下去
   * 第一件事是弹授权，入口要先把这件事说出来（不能一上来就亮成「正常可用」，
   * 也不能灰掉 —— 灰掉会被读成坏了）。缺配置时 `available` 已是 false，
   * 此时走的是「不可用 + 说明」，不进这一态。
   */
  const aiNeedsConsent = aiAvailability.available && !aiConsent.l3Enabled;

  return {
    data,
    editor,
    view,
    terms,
    entityTypesValue,
    breadcrumb,
    outline,
    outlineActions,
    inspirationActions,
    /** O-12：全局灵感抽屉 */
    globalIdeaOpen,
    closeGlobalIdea,
    workOptions,
    workNameOfNullable,
    globalIdeaOnAdd,
    handleMoveNote,
    handleUpdateNote,
    handleTogglePinNote,
    handleRemoveNote,
    workMeta,
    reorderPreview,
    handleReorderChapter,
    handleMoveChapterToVolume,
    handleReorderVolume,
    confirmReorder,
    cancelReorder,
    handleSaveNow,
    handleNewChapter,
    handleCreateChapterInVolume,
    handleSelectChapter,
    handleSelectWork,
    openPackWindow,
    openRelationWindow,
    openMapWindow,
    packOpening,
    handleRollback,
    handleSaveVersion,
    handleReplaceAll,
    handleMark,
    handleOpenEntity,
    handleRestoreRecovery,
    ctxMenu,
    handleEditorContextMenu,
    closeCtxMenu,
    handleCtxSplit,
    handleCtxMark,
    handleCtxToPack,
    // AI 润色 / 文本变换（R-AI-03 / R-AI-06）
    polish,
    handleCtxPolish,
    handleCtxTransform,
    handlePolishConfirm,
    handlePolishClose,
    handlePolishRetry,
    runPolish,
    // AI 续写（R-AI-07 / B5 流式）
    continuation,
    /** 入口：先确认再发起（REQ-060）；重试走 runContinuation，不再二次确认 */
    requestContinuation,
    runContinuation,
    handleContinuationConfirm,
    handleContinuationClose,
    handleContinuationRetry,
    handleContinuationStop: abortContinuation,
    // AI 章节摘要（R-AI-09）
    summary,
    summaryPending,
    /** 弹窗里的「将发送约 N 字」+ 范围提示：随授权范围实时重算，与实际发送同源 */
    summaryPendingScope,
    aiConsent,
    // AI 可用性门控（M8）：六个入口据此禁用并说明 / 走本地兜底
    aiAvailability,
    // O-06：AI 入口三态里的「待授权」（摘要 / 续写会先弹授权）
    aiNeedsConsent,
    runChapterSummary,
    handleSummaryConsentConfirm,
    handleSummaryConsentCancel,
    handleSummaryClose,
    // AI 实体抽取（R-AI-08）
    extract,
    extractPending,
    extractPendingScope,
    runEntityExtract,
    handleExtractConsentConfirm,
    handleExtractConsentCancel,
    handleExtractToggle,
    handleExtractTypeChange,
    handleExtractConfirm,
    handleExtractClose,
    // R-AI-11 卡文救援（三入口共用同一浮层）
    rescueOpen,
    rescueContext,
    rescueSegments: rescueBranch.segments,
    rescuePhase: rescueBranch.phase,
    rescueError: rescueBranch.error,
    rescueUndoCount: rescueBranch.undoCount,
    rescuePending,
    rescuePendingScope,
    rescueScope,
    setRescueScope,
    requestRescue,
    closeRescue,
    handleRescueRequestConsent,
    handleRescueConsentConfirm,
    handleRescueConsentCancel,
    generateRescue: rescueBranch.generate,
    adoptRescue: rescueBranch.adopt,
    undoRescue: rescueBranch.undo,
    handleApplySummaryNote,
    // M6：按批次撤销本次 AI 摘要
    handleUndoSummaryBatch,
    handleNewVolume,
    handleSaveEntity,
    handleDeleteEntity,
    handleRenameVolume,
    handleDeleteVolume,
    handleAddRelation,
    handleRemoveRelation,
    handleCursorChange,
    handleScrollChange,
    /** D-04：切章时的恢复点（渲染期取值，无闪跳）；null 时回落到 lastPosition */
    chapterSeed,
    handleCreateWork,
    handleRenameWork,
    handleSetWorkGenre,
    handleDeleteWork,
    handleResetTemplate,
    handleDeleteChapter,
    handleBatchDeleteChapters,
    handleDuplicateChapters,
    handleMergeChapters,
    handleSplitChapterAt,
    handleExportBook,
    handleExportVolume,
    handleExportChapter,
    handleExportDocx,
    handleExportCard,
    /** D-13：导出进行中态（loading / 阶段文案 / 进度），给工具启动器消费 */
    exportProgress,
    handleSetEntityLevel,
    handleAddCustomType,
    handleRenameCustomType,
    handleRecolorCustomType,
    handleRemoveCustomType,
    // 起名工具（R18 / 步骤三）
    editorPaneRef,
    namingActions,
    namingExclude,
    namingFavorites,
    namingBook: bookSnapshot,
    // 行囊主角绑定（右侧要素栏）
    protagonistEntityId,
    handleSetProtagonist,
  };
}
