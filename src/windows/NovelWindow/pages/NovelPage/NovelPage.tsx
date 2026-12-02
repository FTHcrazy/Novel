import { useCallback, useEffect, useState } from "react";
import { Modal } from "antd";
import ChapterJumpPalette from "./components/ChapterJumpPalette";
import ChapterTree from "./components/ChapterTree";
import EditorPane from "./components/EditorPane";
import EntityContextMenu from "./components/EntityContextMenu";
import EntityTypeManager from "./components/EntityTypeManager";
import PolishPreview from "./components/PolishPreview";
import ContinuationPreview from "./components/ContinuationPreview";
import SummaryPreview from "./components/SummaryPreview";
import AiConsentDialog from "@/shared/components/AiConsentDialog";
import { L3_SCOPE_LABELS } from "@/shared/ai/ai-consent";
import HoverEntityCard from "./components/HoverEntityCard";
import NovelGuideTour from "../../components/NovelGuideTour";
import type { GuideView } from "@/shared/novel/guide-copy";
// T03：设定中心整棵树在 src/shared（GlobalSettingWindow 要跨窗口复用同一份），
// 这里直接引 shared，不再经 NovelPage 本地垫片。
import SettingCenter from "@/shared/components/SettingCenter";
import { SETTING_PRESETS } from "./utils/setting-presets";
import AiRescueDrawer from "./components/AiRescueDrawer";
import AiFabGroup from "./components/AiFabGroup";
import { AI_ENTRY_CONSENT_HINT } from "@/shared/ai/ai-entry-state";
import NovelToast from "./components/NovelToast";
import NovelTopBar from "./components/NovelTopBar";
import ReorderConfirmModal from "./components/ReorderConfirmModal";
import RestoreBanner from "./components/RestoreBanner";
import SettingsDrawer from "./components/SettingsDrawer";
import SnapshotDrawer from "./components/SnapshotDrawer";
import GlobalInspirationDrawer from "./components/GlobalInspirationDrawer";
import StatusBar from "./components/StatusBar";
import SupportPanel from "./components/SupportPanel";
import { EntityTypesProvider } from "./hooks/useEntityTypes";
import { useNovelPage } from "./hooks/useNovelPage";
// 设定中心联动（模板 / 全局库）从本文件拆出（P2-11）
import { useNovelSettingCenter } from "./hooks/useNovelSettingCenter";
import { usePaperFonts } from "./hooks/usePaperFonts";
import { useSensitiveDetection } from "./hooks/useSensitiveDetection";
// 页面壳逻辑（跨窗口导航 / 阅读加载 / 出场索引 / 能力桥）从本文件拆出（第三刀）
import { useNovelPageShell } from "./hooks/useNovelPageShell";
import { hoverActions } from "./store/useHoverStore";
import { useConsistencyStore } from "./store/useConsistencyStore";
import { removeSettingTemplate } from "./services/novel-service";
import {
  type EntityOpenPayload,
  type NovelEditorBridge,
} from "../../utils/entity-jump";
import "./index.scss";

/** 书架 → 编辑器的打开请求：幂等 token 防止 StrictMode 下 effect 双消费 */
export interface OpenWorkRequest {
  workId: string;
  chapterId?: string;
  /** 关系图窗口带过来的要素：切完作品后把这张资料卡打开（R27 / S6） */
  entityId?: string;
  token: number;
}

interface NovelPageProps {
  /** 书架派发的打开请求；未挂载期间请求会被暂存，挂载后由 effect 消费 */
  openRequest?: OpenWorkRequest | null;
  /** 请求处理完成后回调（窗口根组件据此置空请求） */
  onOpenRequestConsumed?: () => void;
  /** 顶栏「返回书架」回调；未传则不渲染返回按钮 */
  onBackToShelf?: () => void;
  /**
   * 空书架空态「导入书籍」的回调（经窗口根转交书架发起导入）。
   * 之前这里误接 onBackToShelf：点了按钮只回书架、不出选文件框，
   * 现在一步直达 —— 由窗口根切回书架并派发导入请求。
   */
  onImportBook?: () => void;
  /**
   * 本页是否可见（App 层用 display 在两个视图间切换，页面常驻不卸载）。
   * 新手引导靠它决定何时探测目标：不可见时收摊暂停，重新可见再续播。
   */
  visible?: boolean;
  /**
   * 引导「下一步」跨视图回书架时的切视图请求（第 5 → 第 6 步，1.4x）。
   * 由窗口根注入并转交 Tour —— 只有窗口根同时持有两个视图的显隐开关。
   */
  onGoToView?: (view: GuideView) => void;
  /**
   * 把「编辑器能力句柄」交给窗口根（`NovelEditorBridge`）。
   * 关系图的消息只由窗口根监听一次，保存 / 切书 / 开卡都通过这个句柄下发；
   * 卸载时传 null，窗口根据此退回「直接打开」的兜底路径。
   */
  onEditorBridge?: (bridge: NovelEditorBridge | null) => void;
  /** 关系图要求打开另一本书的要素：非空即弹确认框（由窗口根判定，本页不自己拦消息） */
  entityJump?: EntityOpenPayload | null;
  /** 确认框「保存后跳转」进行中（防连点） */
  entityJumpSaving?: boolean;
  onConfirmEntityJump?: () => void;
  onCancelEntityJump?: () => void;
}

/**
 * 小说编辑器主页面（W1）
 *
 * 只负责编排：把三个 Hook 暴露的状态接到对应的私有组件上。
 * 容器管辖范围对应设计方案 §03 的 W1 / D1 / D2 / O1 / O2 / O3 / P1。
 */
export default function NovelPage({
  openRequest = null,
  onOpenRequestConsumed,
  onBackToShelf,
  onImportBook,
  visible = true,
  onGoToView,
  onEditorBridge,
  entityJump = null,
  entityJumpSaving = false,
  onConfirmEntityJump,
  onCancelEntityJump,
}: NovelPageProps = {}) {
  const {
    data,
    editor,
    view,
    terms,
    breadcrumb,
    outline,
    outlineActions,
    inspirationActions,
    // O-12 全局灵感抽屉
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
    handleNewChapter,
    handleCreateChapterInVolume,
    handleSelectChapter,
    handleSelectWork,
    handleRollback,
    handleSaveVersion,
    handleReplaceAll,
    handleOpenEntity,
    handleRestoreRecovery,
    handleBatchDeleteChapters,
    handleDuplicateChapters,
    handleMergeChapters,
    ctxMenu,
    handleEditorContextMenu,
    closeCtxMenu,
    handleCtxSplit,
    handleCtxMark,
    handleCtxToPack,
    polish,
    handleCtxPolish,
    handleCtxTransform,
    handlePolishConfirm,
    handlePolishClose,
    handlePolishRetry,
    // AI 续写（R-AI-07）
    continuation,
    requestContinuation,
    handleContinuationConfirm,
    handleContinuationClose,
    handleContinuationRetry,
    handleContinuationStop,
    // AI 章节摘要（R-AI-09）
    summary,
    summaryPending,
    summaryPendingScope,
    aiConsent,
    aiAvailability,
    aiNeedsConsent,
    runChapterSummary,
    handleSummaryConsentConfirm,
    handleSummaryConsentCancel,
    handleSummaryClose,
    handleApplySummaryNote,
    handleUndoSummaryBatch,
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
    rescueSegments,
    rescuePhase,
    rescueError,
    rescueUndoCount,
    rescuePending,
    rescuePendingScope,
    rescueScope,
    setRescueScope,
    requestRescue,
    closeRescue,
    handleRescueRequestConsent,
    handleRescueConsentConfirm,
    handleRescueConsentCancel,
    generateRescue,
    adoptRescue,
    undoRescue,
    handleNewVolume,
    handleSaveEntity,
    handleDeleteEntity,
    handleRenameVolume,
    handleDeleteVolume,
    handleAddRelation,
    handleRemoveRelation,
    handleCursorChange,
    chapterSeed,
    handleScrollChange,
    handleCreateWork,
    handleRenameWork,
    handleSetWorkGenre,
    handleDeleteWork,
    handleResetTemplate,
    handleDeleteChapter,
    handleExportBook,
    handleExportVolume,
    handleExportChapter,
    handleExportDocx,
    handleExportCard,
    handleSetEntityLevel,
    handleAddCustomType,
    handleRenameCustomType,
    handleRecolorCustomType,
    handleRemoveCustomType,
    entityTypesValue,
    editorPaneRef,
    namingActions,
    namingExclude,
    namingFavorites,
    namingBook,
    protagonistEntityId,
    handleSetProtagonist,
    openPackWindow,
    openRelationWindow,
    openMapWindow,
    packOpening,
  } = useNovelPage();

  // ── 页面壳逻辑（跨窗口导航 / 阅读加载 / 出场索引 / 资料详情 / 能力桥）
  // 搬到独立 hook（P2-11 第三刀），页面根只剩「取值 → 渲染」一条线
  const {
    handleToggleChapterStatus,
    openAnchor,
    handleOpenAnchorApplied,
    handleLoadPrevChapter,
    handleLoadNextChapter,
    workMenuRef,
    handleOpenRecoverySnapshots,
    searchVolumes,
    getAppearances,
    detailHighlighted,
    handleToggleHighlight,
    handleSearch,
    workNameOf,
    activeWorkGenre,
  } = useNovelPageShell({
    data,
    editor,
    view,
    terms,
    openRequest,
    onOpenRequestConsumed,
    onEditorBridge,
    handleSelectChapter,
    handleRestoreRecovery,
  });

  const { activeChapterId, works } = data;

  /**
   * 正文区右下角 AI 动作组的收纳态（2.72.1）。
   *
   * 两颗胶囊常驻时，正文右下角长期被「续写 / 救援」占掉一块，写长段落时
   * 挡字（真机反馈）。改为默认只露一颗圆形 AI 按钮，点开才展开两颗胶囊 +
   * 一枚收起键；续写进行中强制保持展开 —— 否则收起来就看不到进度与「正在续写」。
   */
  const [aiFabOpen, setAiFabOpen] = useState(false);



  /**
   * AI 入口是否该**出现**（REQ-063）。
   *
   * 与 `aiAvailability.available` 是两个问题：`available=false` 但原因是
   * 「开关开着、只是没配全模型 / Key」时，入口要留着（禁用 + 说明原因），
   * 否则用户不知道该去补配置；只有总开关被关掉、或通道还没就绪
   * （未登录）才整块收掉，连灰按钮和提示文案都不留。
   * 判据的推导在 `useAiAvailability` 的 `isAiHidden` 里（纯函数，有单测）。
   */
  const aiVisible = !aiAvailability.hidden;

  /**
   * 卡文救援入口的三态文案（O-06）。
   *
   * `aiNeedsConsent`：救援会发送当前正文（哪怕只是一段选区也算 L3），
   * 所以未授权时必须是「待授权」而不是「可直接点」——入口要先把这件事说出来。
   */
  const rescueEntryHint = !aiAvailability.available
    ? aiAvailability.reasonText
    : aiNeedsConsent
      ? AI_ENTRY_CONSENT_HINT
      : "卡文救援（给几个互不相同的后续走向）";

  /**
   * 「只生效一次」门闩，用户手动切过之后本 effect 即使再跑也不会改状态。
   */

  /**
   * 正文字体：下载 / 列表 / @font-face 挂载 / 预览，都由这个 hook 持有。
   * activeFamily 直接绑定 settings.paperFont，select 回写 updateSetting。
   */
  const paperFonts = usePaperFonts({
    activeFamily: editor.settings.paperFont,
    onSelect: (family) => editor.updateSetting("paperFont", family),
  });

  /**
   * 敏感词检测：持久化登记 / 读盘 / 跳转消费都在这个 hook 里，
   * 页面只把它暴露的两件事接给编辑器——词库与定位偏移。
   */
  const sensitive = useSensitiveDetection({
    activeWorkId: data.activeWorkId,
    currentChapterId: activeChapterId,
    onSelectChapter: handleSelectChapter,
  });

  /**
   * 一致性校对（R-AI-10a）的跳转：与敏感词走**同一条** focusPos 通道。
   *
   * 编辑器只有一个 `focusPos` prop（一次性、应用后回收），所以两处跳转共用它：
   * `onFocusPosApplied` 里把两个来源一起清掉，避免「上一个面板的旧偏移」被
   * 下一次切章误用。
   */
  const consistencyJump = useConsistencyStore((state) => state.jumpTarget);
  const consumeConsistencyJump = useConsistencyStore((state) => state.consumeJump);
  const [consistencyFocusPos, setConsistencyFocusPos] = useState<number | null>(null);

  useEffect(() => {
    if (!consistencyJump) return;
    // 顺序不能反：先切章，偏移交给编辑器在新章正文灌入后消费
    handleSelectChapter(consistencyJump.chapterId);
    setConsistencyFocusPos(consistencyJump.from);
    consumeConsistencyJump();
  }, [consistencyJump, handleSelectChapter, consumeConsistencyJump]);

  // 设定中心联动（预设模板 / 全局库引用与上架）搬到独立 hook（P2-11）：
  // 这一整块是异步编排，只依赖 data / view / workNameOf，页面只做装配。
  const {
    settingTemplates,
    refreshTemplates,
    triggerExportCard,
    openSettingCenterForRealm,
    handleExportSetting,
    handleSaveSettingTemplate,
    handleApplySettingTemplate,
    globalSettingCategories,
    refreshGlobalCategories,
    handleReferenceGlobal,
    handlePublishGlobal,
    handleSettingNotify,
  } = useNovelSettingCenter({ data, view, workNameOf, handleExportCard });

  /** 删除类型弹框用：该自建类型下现有多少张要素卡（当前作品口径） */
  const usageCountOf = useCallback(
    (typeId: string) =>
      data.entities.filter((entity) => entity.type === typeId).length,
    [data.entities],
  );

  /** AI 动作组是否展开：用户点开过，或正在续写（进度态不能收起来） */
  const aiFabExpanded = aiFabOpen || Boolean(continuation?.streaming);

  return (
    <EntityTypesProvider value={entityTypesValue}>
      <div
        className={`nv-page${view.focusMode ? " is-focus" : ""}${
          view.pageOverlayOpen ? " is-overlay" : ""
        }`}
      >
        <div className="nv-page__head">
          {editor.recoveryVisible && data.recovery && (
            <RestoreBanner
              recovery={data.recovery}
              onAcknowledge={handleRestoreRecovery}
              onOpenSnapshots={handleOpenRecoverySnapshots}
            />
          )}
          {/* 视图开关（左右栏 / 抽屉 / 设定中心 / 阅读模式）由顶栏自己订阅
              useNovelViewStore —— 这里不再透传 11 个 props，见组件文件头 */}
          <NovelTopBar
            works={data.works}
            activeWorkId={data.activeWorkId}
            workMeta={workMeta}
            onBackToShelf={onBackToShelf}
            menuRef={workMenuRef}
            volumeName={breadcrumb.volumeName}
            chapterName={breadcrumb.chapterName}
            onSelectWork={(workId) => void handleSelectWork(workId)}
            onCreateWork={handleCreateWork}
            onRenameWork={handleRenameWork}
            onSetWorkGenre={handleSetWorkGenre}
            aiVisible={aiVisible}
            onDeleteWork={handleDeleteWork}
            onResetTemplate={() => void handleResetTemplate()}
            onExportBook={() => void handleExportBook()}
            onExportVolume={() => void handleExportVolume()}
            onExportChapter={() => void handleExportChapter()}
            onExportDocx={(scope) => void handleExportDocx(scope)}
            onOpenPack={openPackWindow}
            packOpening={packOpening}
            /* REQ-061：AI 续写已搬到正文区右下角的悬浮按钮，顶栏不再放这颗闪电 */
          />
        </div>

        <div className="nv-page__body">
          <ChapterTree
            groups={data.groups}
            chapterNumbers={data.chapterNumbers}
            numberStyle={editor.settings.numberStyle}
            volumeSuffix={editor.settings.volumeSuffix}
            activeChapterId={data.activeChapterId}
            onSelect={handleSelectChapter}
            onToggleStatus={handleToggleChapterStatus}
            onCreate={handleNewChapter}
            onCreateChapterInVolume={handleCreateChapterInVolume}
            onCreateVolume={handleNewVolume}
            onRenameChapter={data.renameChapter}
            onDeleteChapter={handleDeleteChapter}
            onBatchDuplicate={(ids) => void handleDuplicateChapters(ids)}
            onBatchMerge={(ids) => void handleMergeChapters(ids)}
            onBatchDelete={handleBatchDeleteChapters}
            onReorderChapter={handleReorderChapter}
            onMoveChapterToVolume={handleMoveChapterToVolume}
            onReorderVolume={handleReorderVolume}
            onRenameVolume={handleRenameVolume}
            onDeleteVolume={handleDeleteVolume}
            onOpenSummary={runChapterSummary}
            showSummary={aiVisible}
            aiNeedsConsent={aiNeedsConsent}
          />

          <div className="nv-page__stage">
            <EditorPane
              ref={editorPaneRef}
              chapter={data.activeChapter}
              chapterNumber={
                data.activeChapterId
                  ? (data.chapterNumbers.get(data.activeChapterId) ?? 0)
                  : 0
              }
              settings={editor.settings}
              terms={terms}
              annotationOn={view.annotationOn}
              onSelectionChange={editor.setSelection}
              onContextMenu={handleEditorContextMenu}
              onTermHover={hoverActions.enter}
              onTermLeave={hoverActions.leave}
              onTermClick={handleOpenEntity}
              onCreateChapter={handleNewChapter}
              emptyKind={works.length === 0 ? "no-work" : "no-chapter"}
              /* O-07：装载失败常驻在正文区，重试直接重读本书数据 */
              loadError={data.loadError}
              onRetryLoad={() => void data.reload()}
              onCreateWork={() => workMenuRef.current?.openCreate()}
              onImportBook={onImportBook}
              onRenameChapter={data.renameChapter}
              restore={chapterSeed ?? data.lastPosition}
              onRestoreDone={data.consumeLastPosition}
              onCursorChange={handleCursorChange}
              onScrollChange={handleScrollChange}
              sensitiveWords={sensitive.words}
              sensitiveOn={sensitive.enabled}
              sensitiveRanges={sensitive.ranges}
              focusPos={sensitive.focusPos ?? consistencyFocusPos}
              onFocusPosApplied={() => {
                sensitive.clearFocusPos();
                setConsistencyFocusPos(null);
              }}
              onDraftPulse={sensitive.handleDraftPulse}
              onSensitiveRangesMapped={sensitive.handleRangesMapped}
              onLoadPrevChapter={handleLoadPrevChapter}
              onLoadNextChapter={handleLoadNextChapter}
              openAnchor={openAnchor}
              onOpenAnchorApplied={handleOpenAnchorApplied}
            />

            <StatusBar
              annotationOn={view.annotationOn}
              onToggleAnnotation={view.toggleAnnotation}
              onOpenSensitive={() => view.openToolSub("sensitive")}
            />

            {/* AI 动作组（REQ-061 续写 + R-AI-11 卡文救援）：正文区右下角的
                收纳入口。2.72.2 起用组件库 FloatButton.Group 承载——
                收纳 / 展开的显隐与入场动效全在组件库里，触发键即开关
                （点开变关闭图标、点外部也能收），不再自绘条件渲染。
                点击只是入口，真正发起前还有一次确认（useNovelPage.requestContinuation）。
                阅读模式 / 还没有章节时整组不出现：这两种情况下没有「光标前的前文」，
                浮一颗点了只会提示「先到正文里点一下」的按钮，属于噪音。
                REQ-063：AI 总开关关掉时整组不渲染（`aiAvailability.hidden`）——
                留一颗灰按钮等于告诉用户「这里本来有 AI」。
                救援刻意不塞进 EditorPane 内部：编辑器不该知道 AI 的存在
                （AGENTS §2.2.2.1），入口贴在正文区即可。 */}
            {!aiAvailability.hidden &&
              !editor.settings.readMode &&
              data.activeChapter && (
                <AiFabGroup
                  open={aiFabExpanded}
                  onOpenChange={(next) => {
                    /* 续写进行中不许收：收起来就看不到进度与「正在续写」 */
                    if (!next && continuation?.streaming) return;
                    setAiFabOpen(next);
                  }}
                  onContinue={requestContinuation}
                  aiAvailable={aiAvailability.available}
                  aiUnavailableText={aiAvailability.reasonText}
                  aiNeedsConsent={aiNeedsConsent}
                  busy={continuation?.streaming ?? false}
                  rescueHint={rescueEntryHint}
                  onRescue={() => requestRescue("editor")}
                />
              )}

            {/* 正文右键菜单：章节操作（拆章）+ 选区类操作（润色 / 行囊 / 建卡）。
                没有选区时也弹 —— 「在此处拆章」正是那时才用得上。 */}
            {/* 阅读模式 + 没选区 → 整个菜单没有可做的事（唯一的拆章项也会被藏掉），
                索性不弹，免得弹出一个只剩提示语的空壳 */}
            {ctxMenu && (editor.selection || !editor.settings.readMode) && (
              <EntityContextMenu
                x={ctxMenu.x}
                y={ctxMenu.y}
                text={editor.selection?.text ?? ""}
                pos={ctxMenu.pos}
                onSplit={handleCtxSplit}
                readOnly={editor.settings.readMode}
                onAddToPack={() => void handleCtxToPack()}
                onMark={handleCtxMark}
                onPolish={handleCtxPolish}
                onTransform={handleCtxTransform}
                aiVisible={aiVisible}
                aiAvailable={aiAvailability.available}
                aiUnavailableText={aiAvailability.reasonText}
                onClose={closeCtxMenu}
              />
            )}

            {/* AI 润色 / 文本变换预览：划词右键后弹出，确认才替换 */}
            {polish && (
              <PolishPreview
                original={polish.text}
                polished={polish.polished}
                loading={polish.loading}
                error={polish.error}
                mode={polish.mode}
                onConfirm={handlePolishConfirm}
                onRetry={handlePolishRetry}
                onClose={handlePolishClose}
              />
            )}

            {/* AI 续写候选：光标处触发，逐字流式输出，点「插入」写入光标处 */}
            {continuation && (
              <ContinuationPreview
                text={continuation.text}
                streaming={continuation.streaming}
                loading={continuation.loading}
                error={continuation.error}
                onConfirm={handleContinuationConfirm}
                onStop={handleContinuationStop}
                onRetry={handleContinuationRetry}
                onClose={handleContinuationClose}
              />
            )}

            {/* AI 章节摘要浮层（R-AI-09）：生成后已落库，这里只展示 + 告知来源 */}
            {summary && (
              <SummaryPreview
                result={summary.result}
                loading={summary.loading}
                error={summary.error}
                model={data.chapters.find((c) => c.id === summary.chapterId)?.aiSummaryModel}
                scopeLabel={L3_SCOPE_LABELS[aiConsent.scope]}
                oneLiner={summary.oneLiner}
                noteConflict={summary.noteConflict}
                noteApplied={summary.noteApplied}
                onApplyNote={handleApplySummaryNote}
                batch={summary.batch}
                onUndoBatch={handleUndoSummaryBatch}
                onRegenerate={() => runChapterSummary(summary.chapterId, true)}
                onClose={handleSummaryClose}
              />
            )}

            {/* L3 授权弹窗（M5）：摘要 / 实体抽取 / 卡文救援共用同一份授权状态与
                范围选择（G4：范围与发送量必须同源，各入口各写一套必然漂移）。
                `open` 看三个 pending，确认 / 取消按「谁在等」分派。
                R-AI-11 的范围走它自己的 `rescueScope`（默认「有选区就只发选区」），
                不与摘要那一路互相覆盖。 */}
            <AiConsentDialog
              open={
                summaryPending !== null ||
                extractPending !== null ||
                rescuePending !== null
              }
              estimate={
                extractPending
                  ? extractPendingScope
                  : rescuePending
                    ? rescuePendingScope
                    : summaryPendingScope
              }
              scope={rescuePending !== null ? rescueScope : aiConsent.scope}
              onScopeChange={rescuePending !== null ? setRescueScope : aiConsent.setScope}
              notice={
                (
                  extractPending
                    ? extractPendingScope
                    : rescuePending
                      ? rescuePendingScope
                      : summaryPendingScope
                ).notice
              }
              confirmDisabled={
                (
                  extractPending
                    ? extractPendingScope
                    : rescuePending
                      ? rescuePendingScope
                      : summaryPendingScope
                ).chars === 0
              }
              provider={aiConsent.provider}
              onConfirm={() => {
                if (extractPending) void handleExtractConsentConfirm();
                else if (rescuePending) void handleRescueConsentConfirm();
                else void handleSummaryConsentConfirm();
              }}
              onCancel={() => {
                if (extractPending) handleExtractConsentCancel();
                else if (rescuePending) handleRescueConsentCancel();
                else handleSummaryConsentCancel();
              }}
            />

            {/* 悬浮卡自己订阅 hover store：指针扫过正文不再推整棵树 */}
            <HoverEntityCard onOpenDetail={handleOpenEntity} />

            {/* 开合由浮层自己订阅 store：Ctrl+P 的开关语义不进页面根 */}
            <ChapterJumpPalette
              chapters={data.chapters}
              onSelect={handleSelectChapter}
            />

            {/* 右侧只有一格抽屉位：两个浮层读同一个派生值 `rightDrawer`，
                渲染与顶栏高亮同源（见 useNovelViewState 的注释）。
                关闭统一走 closeRightDrawer —— 一次关干净，不会「关掉排版露出快照」。 */}
            <SnapshotDrawer
              snapshots={data.snapshots}
              activeChapterId={data.activeChapterId}
              currentContent={
                data.activeChapter ? data.liveContentOf(data.activeChapter) : ""
              }
              onRollback={(snapshotId, snapshotTime) =>
                void handleRollback(snapshotId, snapshotTime)
              }
              onSaveVersion={(label) => void handleSaveVersion(label)}
            />

            {/* 开合与排版设置由抽屉自己订阅 store（P2-11 第三刀），只剩字体状态要传 */}
            <SettingsDrawer paperFonts={paperFonts} />

            {/*
              全局灵感抽屉（O-12）：「查看全部 →」的落点。复用窗口级
              IdeaLibraryContent 与书架共用一套筛选/动作词，焦点走 O-17 共享 hook。
            */}
            <GlobalInspirationDrawer
              open={globalIdeaOpen}
              onClose={closeGlobalIdea}
              notes={data.allNotes}
              workOptions={workOptions}
              workNameOf={workNameOfNullable}
              onAdd={globalIdeaOnAdd}
              onMove={handleMoveNote}
              onTogglePin={handleTogglePinNote}
              onUpdate={handleUpdateNote}
              onRemove={handleRemoveNote}
            />

            <NovelToast toast={view.toast} />

            {/* R-AI-11 卡文救援浮层：**全页唯一挂载点**（三入口共用同一个
                Drawer，入口只决定 context）。源码守卫可查本文件只有一处
                <AiRescueDrawer />，防「三套浮层」回潮 */}
            <AiRescueDrawer
              open={rescueOpen}
              context={rescueContext}
              segments={rescueSegments}
              phase={rescuePhase}
              error={rescueError}
              undoCount={rescueUndoCount}
              unavailableText={aiAvailability.reasonText}
              onRequestConsent={handleRescueRequestConsent}
              onGenerate={({ style, count }) => generateRescue({ style, count })}
              onAdopt={({ segments, landing }) => void adoptRescue({ segments, landing })}
              onUndo={() => void undoRescue()}
              onClose={closeRescue}
            />

            <ReorderConfirmModal
              open={reorderPreview !== null}
              title={reorderPreview?.title ?? ""}
              changes={reorderPreview?.changes ?? []}
              onConfirm={confirmReorder}
              onCancel={cancelReorder}
            />
          </div>

          <SupportPanel
            open={view.rightOpen}
            activeTab={view.panelTab}
            onTabChange={view.selectPanelTab}
            width={view.rightWidth}
            onWidthChange={view.setRightWidth}
            onCollapse={view.toggleRight}
            outline={outline}
            activeChapterId={data.activeChapterId}
            outlineActions={outlineActions}
            entities={data.entities}
            linkCount={data.entityLinkCount}
            filter={view.entityFilter}
            onFilterChange={view.setEntityFilter}
            searchVolumes={searchVolumes}
            onReplaceAll={handleReplaceAll}
            detailEntityId={view.detailEntityId}
            onOpenEntity={handleOpenEntity}
            onCloseEntity={view.closeEntityDetail}
            getEntityRelations={data.getEntityRelations}
            getAppearances={getAppearances}
            settings={data.settings}
            notes={data.notes}
            globalNotes={data.allNotes}
            activeWorkId={data.activeWorkId}
            workNameOf={workNameOf}
            workOptions={workOptions}
            inspirationActions={inspirationActions}
            onSearch={handleSearch}
            onSelectChapter={handleSelectChapter}
            highlighted={detailHighlighted}
            onToggleHighlight={handleToggleHighlight}
            onExportCard={triggerExportCard}
            onSaveEntity={handleSaveEntity}
            onDeleteEntity={handleDeleteEntity}
            onAddRelation={handleAddRelation}
            onRemoveRelation={handleRemoveRelation}
            onSetEntityLevel={(entityId, levelId, sub) => {
              const target = data.getEntityById(entityId);
              if (target)
                handleSetEntityLevel(entityId, target.type, levelId, sub);
            }}
            onOpenSettings={openSettingCenterForRealm}
            onOpenTypeManager={view.openTypeManager}
            protagonistEntityId={protagonistEntityId}
            onSetProtagonist={handleSetProtagonist}
            namingActions={namingActions}
            namingExclude={namingExclude}
            namingFavorites={namingFavorites}
            namingBook={namingBook}
            aiVisible={aiVisible}
            aiAvailable={aiAvailability.available}
            aiUnavailableText={aiAvailability.reasonText}
            aiNeedsConsent={aiNeedsConsent}
            onNotify={view.showToast}
            chapters={data.chapters}
            toolSub={view.toolSub}
            onToolSubChange={view.setToolSub}
            onOpenRelation={openRelationWindow}
            onOpenMap={openMapWindow}
            onRescueChapter={(chapterId) => requestRescue("outline", chapterId)}
            extractActions={{
              session: extract,
              onRun: runEntityExtract,
              onToggle: handleExtractToggle,
              onTypeChange: handleExtractTypeChange,
              onConfirm: handleExtractConfirm,
              onClose: handleExtractClose,
            }}
          />

          {/*
          行囊已迁独立窗口（PackWindow）：顶栏按钮 / Ctrl+Shift+B 唤起，
          本页面不再内嵌渲染面板。作品 / 章节变化经 `novel-work-changed`
          广播由行囊窗口主动跟进（见 useNovelPage）。
        */}
        </div>

        {/* 设定中心（1.36.0 取代原「等级体系管理」弹框）/ 自定义类型管理（R23） */}
        <SettingCenter
          open={view.settingCenterOpen}
          workName={workNameOf(data.activeWorkId)}
          workGenre={activeWorkGenre}
          settings={data.settings}
          focusCategoryId={view.settingFocusId}
          source="book"
          onClose={view.closeSettingCenter}
          onCreateCategory={(name) =>
            data.createSettingCategory(name, "custom")
          }
          onPatchCategory={data.patchSettingCategory}
          onDeleteCategory={data.deleteSettingCategory}
          onReorderCategories={data.reorderSettingCategories}
          onAddLevel={(categoryId, name, index) =>
            data.addSettingLevel(categoryId, name, index)
          }
          onBatchAddLevels={(categoryId, items) => {
            data.batchAddSettingLevels(
              categoryId,
              items.map((item) => ({
                name: item.name,
                ...(item.note ? { note: item.note } : {}),
              })),
            );
          }}
          onPatchLevel={data.patchSettingLevel}
          onDeleteLevel={data.deleteSettingLevel}
          onReorderLevels={data.reorderSettingLevels}
          onSplitLevel={data.splitSettingLevel}
          onMergeLevel={data.mergeSettingLevel}
          onExport={handleExportSetting}
          onSaveTemplate={handleSaveSettingTemplate}
          templates={settingTemplates}
          onRefreshTemplates={refreshTemplates}
          onApplyTemplate={handleApplySettingTemplate}
          onDeleteTemplate={(templateId) => {
            void removeSettingTemplate(templateId).then(
              () => void refreshTemplates(),
            );
          }}
          onApplyPreset={(presetId) => {
            const preset = SETTING_PRESETS.find((item) => item.id === presetId);
            if (!preset) return;
            // 一次性建分类 + 灌入等级（含分类级进位规则）。此前拆成
            // createSettingCategory + batchAddSettingLevels 两连调：batchAdd 从
            // 当前闭包的 bundle 里找刚建的分类，而 setBundle 是异步的，同一事件
            // 循环里它还不在里面 → 静默返回 0，表现为「应用模板后只有分类壳、
            // 等级序列永远是空的」。
            data.createSettingCategoryWithLevels(
              preset.name,
              preset.kind,
              preset.levels,
              {
                note: preset.note,
                subLevels: preset.subLevels,
                carryDir: preset.carryDir,
                subPattern: preset.subPattern,
              },
            );
          }}
          // ── 全局设定中心联动（1.4x，REQ-041 / REQ-042）：本书域引用 / 上架 ──
          globalCategories={globalSettingCategories}
          onRefreshGlobalCategories={refreshGlobalCategories}
          onReferenceGlobal={handleReferenceGlobal}
          onPublishGlobal={handlePublishGlobal}
          onNotify={handleSettingNotify}
        />
        <EntityTypeManager
          open={view.typeManagerOpen}
          customTypes={entityTypesValue.customTypes}
          usageCountOf={usageCountOf}
          onClose={view.closeTypeManager}
          onAdd={handleAddCustomType}
          onRename={handleRenameCustomType}
          onRecolor={handleRecolorCustomType}
          onRemove={handleRemoveCustomType}
        />

        {/* L1 漫游引导：第 2-5 步属编辑器页（第 1 步在书架页由那里的实例接管） */}
        <NovelGuideTour
          view="editor"
          visible={visible}
          onGoToView={onGoToView}
        />

        {/*
        关系图要求「在主窗口打开另一本书的资料卡」：只抬窗口，不替他做决定。
        两个动作就是用户能理解的两条路：取消（继续写当前这本）/ 保存后跳转。
        判定在窗口根（监听只此一处），本页只渲染这张确认框 —— 所以不可能出现
        「先切了书，再问要不要切」。
      */}
        <Modal
          open={entityJump !== null}
          title="要跳转到另一部作品吗？"
          okText="保存后跳转"
          cancelText="取消"
          confirmLoading={entityJumpSaving}
          mask={{ closable: false }}
          destroyOnHidden
          onOk={onConfirmEntityJump}
          onCancel={onCancelEntityJump}
        >
          <p className="nv-jump__text">
            关系图要在《{workNameOf(entityJump?.workId ?? "")}
            》里打开这条要素的资料卡。
          </p>
          <p className="nv-jump__text">
            当前作品的正文还有没落库的修改，跳转前会先保存；保存失败就留在原处，不会丢字。
          </p>
        </Modal>
      </div>
    </EntityTypesProvider>
  );
}
