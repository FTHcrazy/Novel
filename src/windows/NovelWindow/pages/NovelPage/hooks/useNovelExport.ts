import { useCallback, useMemo, useRef, useState } from "react";
import { tracePerf } from "../../../perf-trace";
import {
  buildBookPlainText,
  buildChapterPlainText,
  buildEntityCardText,
  buildVolumePlainText,
  formatNumberedLabel,
  volumeDisplayName,
} from "../novel-utils";
import { exportTxtFile } from "../services/novel-service";
import { exportDocxFile } from "../services/docx-export";
import {
  buildBookDocxBlocks,
  buildChapterDocxBlocks,
  buildVolumeDocxBlocks,
} from "@/shared/novel/docx-blocks";
import type { DocxBlock } from "@/shared/novel/docx-blocks";
import {
  exportPhaseText,
  IDLE_EXPORT_PROGRESS,
  type ExportProgress,
} from "../../../services/progress-phase";
import type { EditorSettings } from "../types";
import type { useNovelData } from "./useNovelData";
import type { useNovelViewState } from "./useNovelViewState";

/**
 * 导出域（TXT / Word / 设定卡）—— 从 `useNovelPage` 拆出来的第二刀（P2-11）。
 *
 * 这一块是「纯编排」：收集章节 → 交给排版函数 → 落盘，与 AI、编辑器草稿、
 * 浮层状态都不交叉，只有 `data`（卷章与正文）、`settings`（序号样式 / 缩进）
 * 和 `view`（toast）三个依赖，所以整体搬出来最干净。
 *
 * 三条不许动的约定：
 * 1. 三档范围（整本 / 当前卷 / 当前章）导出前**必须** `ensureAllContents` ——
 *    正文懒加载，没打开过的章 content 是空串，会导出「只有标题的空书」且不报错；
 * 2. 同一个编排壳 `runExport` 走四个维度，防连点靠 ref（state 更新是异步的）；
 * 3. 标题序号一律从 `numberingOptions` 派生，TXT 与 Word 共用同一份，
 *    同一本书导两种格式不该得到两套章节编号。
 */
export interface NovelExportContext {
  data: ReturnType<typeof useNovelData>;
  settings: EditorSettings;
  view: ReturnType<typeof useNovelViewState>;
}

export function useNovelExport({ data, settings, view }: NovelExportContext) {
  // ── TXT 导出（R13）：标题序号按 numberStyle + 后缀派生，与界面所见一致 ──

  const numberingOptions = useMemo(
    () => ({
      numberStyle: settings.numberStyle,
      chapterSuffix: settings.chapterSuffix,
      volumeSuffix: settings.volumeSuffix,
      // 段首缩进（1.40.0）：导出跟随「首行缩进」设置 —— 编辑器开着缩进，
      // 导出的 txt 也该每段都缩进（含每章第一段）
      paragraphIndent: settings.indent,
    }),
    [settings.numberStyle, settings.chapterSuffix, settings.volumeSuffix, settings.indent],
  );

  /**
   * D-13：导出进行中态。
   *
   * 三个字段一次订阅即可驱动入口按钮的 loading / 阶段文案 / 百分比，
   * 不需要页面根再包一层 state。与 `setMode` 那类纯显示开关不同，导出是
   * 真异步（弹保存框 + 写盘），所以额外用 ref 做防连点。
   */
  const [exportProgress, setExportProgress] = useState<ExportProgress>(
    IDLE_EXPORT_PROGRESS,
  );
  const exportingRef = useRef(false);

  /** 让出一帧，让 React 先把「loading + 阶段文案」画出来再干重活 */
  const yieldForPaint = useCallback(
    () => new Promise<void>((resolve) => window.setTimeout(resolve, 0)),
    [],
  );

  const finishExport = useCallback(
    (result: { path: string } | null, label: string): void => {
      if (result) {
        view.showToast(`${label}已导出：${result.path}`);
      } else {
        // 用户取消保存对话框：沿用既有「已取消导出」分支，状态在 finally 复位
        view.showToast("已取消导出", "info");
      }
    },
    [view],
  );

  /**
   * 四个导出维度的共用编排壳（D-13）。
   *
   * 顺序固定：收集 → 排版 → 写入 → 完成 / 取消，任一阶段异常都在 finally 复位。
   * 文案只从 `PHASE_TEXT` 取，不在这里内联；防连点走 ref（state 更新是异步的，
   * 两次快速点击可能在 React 重渲染前都通过 `exporting` 检查）。
   */
  const runExport = useCallback(
    async (
      label: string,
      fileName: string,
      build: () => string | DocxBlock[],
      /** 产物形态：txt 走文本通道，docx 走二进制通道（同一个编排壳，两种落盘） */
      format: "txt" | "docx" = "txt",
    ): Promise<void> => {
      if (exportingRef.current) return;
      exportingRef.current = true;
      const exportStart = Date.now();
      setExportProgress({
        exporting: true,
        phase: "collecting",
        ratio: 0,
        label: exportPhaseText("collecting"),
      });
      try {
        await yieldForPaint();
        setExportProgress({
          exporting: true,
          phase: "formatting",
          ratio: 0.3,
          label: exportPhaseText("formatting"),
        });
        await yieldForPaint();
        const payload = build();
        setExportProgress({
          exporting: true,
          phase: "writing",
          ratio: 0.7,
          label: exportPhaseText("writing"),
        });
        await yieldForPaint();
        const result =
          format === "docx"
            ? await exportDocxFile(fileName, payload as DocxBlock[])
            : await exportTxtFile(fileName, payload as string);
        setExportProgress({
          exporting: true,
          phase: result ? "done" : "cancelled",
          ratio: 1,
          label: exportPhaseText(result ? "done" : "cancelled"),
        });
        tracePerf("editor", "export", {
          durationMs: Date.now() - exportStart,
          status: result ? "ok" : "cancel",
          // docx 的 payload 是段落数组（压缩前），记条数比记长度更有诊断价值
          extra:
            typeof payload === "string"
              ? { label, bytes: payload.length }
              : { label, format, blocks: payload.length },
        });
        finishExport(result, label);
      } finally {
        exportingRef.current = false;
        setExportProgress(IDLE_EXPORT_PROGRESS);
      }
    },
    [yieldForPaint, finishExport],
  );

  /** 导出整本：书名 + 逐卷逐章，章节标题带「第一章 xxx」样式序号 */
  const handleExportBook = useCallback(async (): Promise<void> => {
    const work = data.works.find((item) => item.id === data.activeWorkId);
    if (data.chapters.length === 0) {
      view.showToast("当前作品还没有章节", "warning");
      return;
    }
    // 正文懒加载：导出整本遍历全量 content，先把缺失正文回填再拼
    await data.ensureAllContents(data.chapters.map((chapter) => chapter.id));
    const hydrated = data.readChaptersWithContent();
    await runExport(
      "整本",
      `${work?.name ?? "未命名作品"}.txt`,
      () =>
        buildBookPlainText(
          work?.name ?? "",
          data.volumes,
          hydrated,
          numberingOptions,
        ),
    );
  }, [data, numberingOptions, view, runExport]);

  /** 导出当前章所在卷（卷序号 / 章序号与整本一致） */
  const handleExportVolume = useCallback(async (): Promise<void> => {
    const chapter = data.activeChapter;
    if (!chapter) {
      view.showToast("先选中一个章节再导出", "warning");
      return;
    }
    const volume = data.volumes.find((item) => item.id === chapter.volumeId);
    if (!volume) {
      view.showToast("章节未归属任何卷，请先导出整本", "warning");
      return;
    }
    // 正文懒加载：导出当前卷遍历卷内全量 content，先回填再拼
    const volumeChapterIds = data.chapters
      .filter((item) => item.volumeId === volume.id)
      .map((item) => item.id);
    await data.ensureAllContents(volumeChapterIds);
    const hydrated = data.readChaptersWithContent();
    await runExport(
      "当前卷",
      `${volumeDisplayName(volume, settings.numberStyle, settings.volumeSuffix).replace(/[\\/:*?"<>|]/g, "_")}.txt`,
      () =>
        buildVolumePlainText(
          volume,
          hydrated,
          data.chapterNumbers,
          numberingOptions,
        ),
    );
  }, [data, settings.numberStyle, settings.volumeSuffix, numberingOptions, view, runExport]);

  /** 导出当前章（含「第N章 标题」标题行） */
  const handleExportChapter = useCallback(async (): Promise<void> => {
    const chapter = data.activeChapter;
    if (!chapter) {
      view.showToast("先选中一个章节再导出", "warning");
      return;
    }
    const number = data.chapterNumbers.get(chapter.id) ?? 1;
    await runExport(
      "当前章",
      `${chapter.title || formatNumberedLabel(settings.numberStyle, settings.chapterSuffix, number)}.txt`,
      () => buildChapterPlainText(chapter, number, numberingOptions),
    );
  }, [data.activeChapter, data.chapterNumbers, numberingOptions, settings.numberStyle, settings.chapterSuffix, view, runExport]);

  /**
   * 导出 Word（P1-3）：三档范围与 TXT 子菜单一一对应。
   *
   * 与 TXT 的区别只在**产物形态**：段落结构由 shared 的 `docx-blocks` 从同一份
   * 卷 / 章数据派生，标题行也复用 `buildChapterHeading` —— 同一本书导 TXT 与
   * 导 Word 不该得到两套章节编号。
   *
   * 三档都必须先 `ensureAllContents`：正文懒加载，没打开过的章 content 是空串，
   * 直接导会得到一本只有标题的空书（且不报错）。
   */
  const handleExportDocx = useCallback(
    async (scope: "book" | "volume" | "chapter"): Promise<void> => {
      const work = data.works.find((item) => item.id === data.activeWorkId);
      const bookName = work?.name ?? "未命名作品";
      if (scope === "book" && data.chapters.length === 0) {
        view.showToast("当前作品还没有章节", "warning");
        return;
      }
      const chapter = data.activeChapter;
      if (scope !== "book" && !chapter) {
        view.showToast("先选中一个章节再导出", "warning");
        return;
      }
      const volume =
        scope === "volume" && chapter
          ? data.volumes.find((item) => item.id === chapter.volumeId)
          : undefined;
      if (scope === "volume" && !volume) {
        view.showToast("章节未归属任何卷，请改导整本", "warning");
        return;
      }

      const targets =
        scope === "book"
          ? data.chapters.map((item) => item.id)
          : scope === "volume"
            ? data.chapters
                .filter((item) => item.volumeId === volume?.id)
                .map((item) => item.id)
            : [chapter!.id];
      await data.ensureAllContents(targets);
      const hydrated = data.readChaptersWithContent();

      if (scope === "book") {
        await runExport(
          "整本 Word",
          `${bookName.replace(/[\\/:*?"<>|]/g, "_")}.docx`,
          () => buildBookDocxBlocks(bookName, data.volumes, hydrated, numberingOptions),
          "docx",
        );
        return;
      }
      if (scope === "volume" && volume) {
        await runExport(
          "当前卷 Word",
          `${volumeDisplayName(volume, settings.numberStyle, settings.volumeSuffix).replace(/[\\/:*?"<>|]/g, "_")}.docx`,
          () =>
            buildVolumeDocxBlocks(volume, hydrated, data.chapterNumbers, numberingOptions),
          "docx",
        );
        return;
      }
      const current = hydrated.find((item) => item.id === chapter!.id) ?? chapter!;
      await runExport(
        "当前章 Word",
        `${(current.title || "未命名章节").replace(/[\\/:*?"<>|]/g, "_")}.docx`,
        () =>
          buildChapterDocxBlocks(
            current,
            data.chapterNumbers.get(current.id) ?? 1,
            numberingOptions,
          ),
        "docx",
      );
    },
    [data, numberingOptions, settings.numberStyle, settings.volumeSuffix, view, runExport],
  );

  /** 导出设定卡（R13 顺手项）：基础字段 + 关联 + 当前境界 */
  const handleExportCard = useCallback(async (): Promise<void> => {
    const entity = view.detailEntityId
      ? data.getEntityById(view.detailEntityId)
      : null;
    if (!entity) return;
    const relations = data.getEntityRelations(entity.id, entity.type);
    const binding = relations.find(
      (relation) => relation.targetType === "level",
    );
    await runExport(
      `「${entity.name}」设定卡`,
      `${entity.name} 设定卡.txt`,
      () =>
        buildEntityCardText(
          entity,
          relations,
          binding?.targetName,
        ),
    );
  }, [view.detailEntityId, data, view, runExport]);

  return {
    exportProgress,
    handleExportBook,
    handleExportVolume,
    handleExportChapter,
    handleExportDocx,
    handleExportCard,
  };
}
