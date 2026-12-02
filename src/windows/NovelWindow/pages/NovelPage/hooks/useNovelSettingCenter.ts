import { useCallback, useState } from "react";
import {
  applySettingTemplate,
  createNovelId,
  exportSetting,
  exportTextFile,
  listSettingTemplates,
  loadGlobalSettingCategories,
  publishCategoryToGlobal,
  referenceGlobalCategory,
  saveSettingTemplate,
} from "../services/novel-service";
import { toSettingCategory } from "@/shared/novel/setting-mappers";
import type { SettingCategory } from "../types";
import type { useNovelData } from "./useNovelData";
import type { useNovelViewState } from "./useNovelViewState";

/**
 * 设定中心联动域（预设模板 / 全局库引用与上架）—— 从 `NovelPage` 拆出来的
 * 第三刀（P2-11）。
 *
 * 页面文件此前混了三件事：视图装配（JSX）、跨组件事件编排、以及这一整块
 * 「设定中心的读写」。第三件是标准的异步编排（拉模板、导设定、建引用、上架），
 * 只依赖 data / view / workNameOf，搬出来页面才能回到「只装配」。
 *
 * 两条口径不变：
 * 1. 模板列表与全局分类都是**按需拉取**（面板打开时才读库），不在装载时就绪；
 * 2. 引用成功后必须 `data.reload()` —— 主进程写的是本书只读镜像，不重载则左栏
 *    看不到新引用的那份分类。
 */
export interface NovelSettingCenterContext {
  data: ReturnType<typeof useNovelData>;
  view: ReturnType<typeof useNovelViewState>;
  /** 作品名（导出文件名用），由页面层提供，避免这里再查一遍 works */
  workNameOf: (workId: string) => string;
  /** 设定卡的导出编排在 `useNovelExport` 里，这里只透传成同步签名 */
  handleExportCard: () => Promise<void>;
}

export function useNovelSettingCenter({
  data,
  view,
  workNameOf,
  handleExportCard,
}: NovelSettingCenterContext) {
  /** 预设模板列表：设定中心的模板库面板按需拉取（打开时才读库） */
  const [settingTemplates, setSettingTemplates] = useState<
    Array<{ id: string; name: string; createdAt: number }>
  >([]);
  const refreshTemplates = useCallback(() => {
    void listSettingTemplates().then((list) =>
      setSettingTemplates(
        list.map((item) => ({
          id: item.id,
          name: item.name,
          createdAt: item.createdAt,
        })),
      ),
    );
  }, []);

  // onExportCard 为同步签名（EntityPanel 透传链），异步导出在此收口
  const triggerExportCard = useCallback(() => {
    void handleExportCard();
  }, [handleExportCard]);

  /**
   * 从角色卡进设定中心：直接落到境界体系那一个分类
   *
   * 传 focusId 而不是让组件自己猜 —— 同一本书可能还有「功法等级」等分类，
   * 作者从「当前境界」点进来想看的就是境界阶梯。还没有境界体系时传 null，
   * 由组件落在空态上（空态里有「新建境界体系」的入口）。
   */
  const openSettingCenterForRealm = useCallback(() => {
    view.openSettingCenter(data.realmCategory?.id ?? null);
  }, [view, data.realmCategory]);

  /** 导出设定：JSON 供再导入，Markdown 供人读 */
  const handleExportSetting = useCallback(
    (categoryId: string, format: "json" | "markdown") => {
      void (async () => {
        const category = data.settings.find((item) => item.id === categoryId);
        if (!category) return;
        const payload = await exportSetting(data.activeWorkId);
        const picked = payload.categories.filter(
          (item) => item.name === category.name,
        );
        const scope = picked.length > 0 ? picked : payload.categories;
        const base = `${workNameOf(data.activeWorkId)}-设定-${category.name}`;
        if (format === "json") {
          await exportTextFile(
            base,
            JSON.stringify({ ...payload, categories: scope }, null, 2),
            "json",
            "JSON 文件",
          );
          return;
        }
        const lines: string[] = [`# ${category.name}`, ""];
        if (category.note) lines.push(category.note, "");
        for (const level of category.levels) {
          const alias =
            level.aliases.length > 0
              ? `（别名：${level.aliases.join("、")}）`
              : "";
          lines.push(
            `- **${level.rank}. ${level.name}**${alias} ${level.note}`,
          );
        }
        await exportTextFile(base, lines.join("\n"), "md", "Markdown 文件");
      })();
    },
    [data.settings, data.activeWorkId, workNameOf],
  );

  const handleSaveSettingTemplate = useCallback(
    (categoryId: string, name: string) => {
      void saveSettingTemplate(createNovelId("st"), name, data.activeWorkId, [
        categoryId,
      ]).then((ok) => {
        if (ok) void refreshTemplates();
      });
    },
    [data.activeWorkId, refreshTemplates],
  );

  const handleApplySettingTemplate = useCallback(
    (templateId: string) => {
      void applySettingTemplate(templateId, data.activeWorkId).then(() => {
        void refreshTemplates();
        void data.reload();
      });
    },
    [data, refreshTemplates],
  );

  // ── 全局设定中心联动（1.4x，REQ-041 / REQ-042）：本书设定中心的引用 / 上架 ──

  /** 全局库分类（「从全局库选择」选择器展示用）；打开选择器时才读，低频 */
  const [globalSettingCategories, setGlobalSettingCategories] = useState<
    SettingCategory[]
  >([]);

  /**
   * 全局库分类（D2 选择器数据源）。
   *
   * 映射统一走 `@/shared/novel/setting-mappers`（N-06）：全局库无作品归属 →
   * `workId: ""`，`refCount` 带上（选择器显示「N 部书引用」），缺字段按同一套
   * 兜底口径回退 —— 此前这里内联了一份**无兜底**的映射，与全局窗口那份各写一遍。
   */
  const refreshGlobalCategories = useCallback(() => {
    void loadGlobalSettingCategories().then((list) =>
      setGlobalSettingCategories(
        list.map((item) =>
          toSettingCategory(item, { workId: "", withRefCount: true }),
        ),
      ),
    );
  }, []);

  /**
   * 建立引用（D2）：主进程写入本书镜像（只读、随全局实时同步）；
   * 成功后重载本书设定 —— 新引用的分类即出现在左栏（带「全局 · 自动同步」徽标）。
   */
  const handleReferenceGlobal = useCallback(
    async (globalCategoryId: string): Promise<boolean> => {
      const ok = await referenceGlobalCategory(
        data.activeWorkId,
        globalCategoryId,
      );
      if (ok) await data.reload();
      return ok;
    },
    [data],
  );

  /**
   * 放置到全局（D3）：`cancel` 先探同名，命中返回 `{ok:false, conflict:true}`
   * 由组件弹冲突确认（默认新建副本）；以 `duplicate` 再调一次即复制快照上架。
   */
  const handlePublishGlobal = useCallback(
    (categoryId: string, conflict: "duplicate" | "cancel") =>
      publishCategoryToGlobal(data.activeWorkId, categoryId, conflict),
    [data.activeWorkId],
  );

  /** 引用 / 上架的轻提示：复用页面既有 toast（引用镜像同步成功等） */
  const handleSettingNotify = useCallback(
    (text: string, tone?: "success" | "info" | "warning" | "error") => {
      view.showToast(text, tone);
    },
    [view],
  );

  return {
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
  };
}
