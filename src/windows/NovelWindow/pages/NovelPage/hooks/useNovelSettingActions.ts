import { useCallback, type Dispatch, type SetStateAction } from "react";
import {
  addSettingCategory as addSettingCategoryRemote,
  addSettingLevel as addSettingLevelRemote,
  batchAddSettingLevels as batchAddSettingLevelsRemote,
  createNovelId,
  mergeSettingLevel as mergeSettingLevelRemote,
  patchSettingCategory as patchSettingCategoryRemote,
  patchSettingLevel as patchSettingLevelRemote,
  removeSettingCategory as removeSettingCategoryRemote,
  removeSettingLevel as removeSettingLevelRemote,
  saveSettingCategoryOrder as saveSettingCategoryOrderRemote,
  saveSettingLevelOrder as saveSettingLevelOrderRemote,
  splitSettingLevel as splitSettingLevelRemote,
} from "../services/novel-service";
import {
  applyMerge,
  applySplit,
  insertLevel,
  moveLevel,
  previewSplit,
  removeLevels,
} from "../utils/setting-utils";
import {
  DEFAULT_CATEGORY_COLOR,
  DEFAULT_SUB_LEVELS,
  DEFAULT_SUB_PATTERN,
} from "../novel-config";
import type {
  CarryDirection,
  NovelBundle,
  SettingCategory,
  SettingCategoryKind,
  SettingLevel,
} from "../types";
import type {
  NovelSettingCategoryPatch,
  NovelSettingLevelPatch,
} from "@/shared/types/electron";

/**
 * 小说设定域（分类 / 等级项 CRUD）—— 从 `useNovelData` 拆出来的第一刀（P2-11）。
 *
 * 为什么单独成文件：设定域是 `useNovelData` 里最大的一块自洽逻辑（分类增删改、
 * 等级项的插入 / 批量追加 / 重排 / 拆分 / 合并），与卷章、要素、灵感这些域没有
 * 交叉调用，只有「读 bundle / 写 bundle」这一个共享面 —— 搬到一起只会把
 * 三千行的数据层拖得更长。这里靠**传参**拿 `bundle / setBundle / activeWorkId /
 * settings`，不反向依赖 `useNovelData`。
 *
 * 口径不变：所有写操作都是「先本地乐观改写，再异步落库」；主进程是唯一裁判
 * （例如 `kind='realm'` 被降级时要采信远端返回值）。
 */
export interface NovelSettingActionsContext {
  bundle: NovelBundle | null;
  setBundle: Dispatch<SetStateAction<NovelBundle | null>>;
  activeWorkId: string;
  /** 当前作品的设定分类（`bundle.settings` 按 workId 过滤后的派生切片） */
  settings: SettingCategory[];
}

export function useNovelSettingActions({
  bundle,
  setBundle,
  activeWorkId,
  settings,
}: NovelSettingActionsContext) {
  // ── 小说设定：分类 / 等级项 CRUD（1.36.0 起取代「等级体系管理」） ──────────
  //
  // 境界体系不再是独立实体，而是 `kind='realm'` 的设定分类。角色卡「当前境界」
  // 仍绑在 `novel_setting_levels.id` 上，语义不变 —— 只是换了个容器。

  /** 本地改写某个分类（乐观更新 + 远端回写共用的补丁口） */
  const patchCategoryLocal = useCallback(
    (
      categoryId: string,
      patch: (category: SettingCategory) => SettingCategory,
    ): void => {
      setBundle((current) =>
        current
          ? {
              ...current,
              settings: current.settings.map((category) =>
                category.id === categoryId ? patch(category) : category,
              ),
            }
          : current,
      );
    },
    [],
  );

  /**
   * 新建设定分类
   *
   * `kind='realm'` 时主进程可能降级为 custom（境界体系全书唯一），所以本地
   * 要以**远端返回值**修正 kind —— 直接采信入参会造出第二个境界体系。
   */
  const createSettingCategory = useCallback(
    (
      name: string,
      kind: SettingCategoryKind = "custom",
      color?: string,
    ): SettingCategory | null => {
      const trimmed = name.trim();
      if (!trimmed || !bundle) return null;
      const id = createNovelId("sc");
      const draft: SettingCategory = {
        id,
        workId: activeWorkId,
        name: trimmed,
        color: color ?? DEFAULT_CATEGORY_COLOR,
        kind,
        sortOrder: settings.length + 1,
        note: "",
        subLevels: DEFAULT_SUB_LEVELS,
        carryDir: "asc",
        subPattern: DEFAULT_SUB_PATTERN,
        levels: [],
      };
      setBundle((current) =>
        current
          ? { ...current, settings: [...current.settings, draft] }
          : current,
      );
      void addSettingCategoryRemote(
        activeWorkId,
        id,
        trimmed,
        kind,
        color,
      ).then((saved) => {
        // 主进程是唯一裁判：它说降级了就是降级了
        if (saved && saved.kind !== kind) {
          patchCategoryLocal(id, (category) => ({
            ...category,
            kind: saved.kind,
          }));
        }
      });
      return draft;
    },
    [bundle, activeWorkId, settings.length, patchCategoryLocal],
  );

  /**
   * 一次性新建分类并灌入等级（预设套用专用）。
   *
   * 为什么不让调用方「createSettingCategory + batchAddSettingLevels」两连调：
   * batchAdd 从**当前闭包的 bundle** 里 find 目标分类，而 setBundle 是异步的，
   * 同一次点击里刚建好的分类还不在里面 → find 失败、静默返回 0，
   * 表现为「预设应用成功、等级序列却永远是空的」（分类壳 0 级）。
   * 这里把分类与等级放进**同一次** setBundle，远端也各发一条
   * （category-add 后对该新分类 batch level-add，顺序天然安全）。
   */
  const createSettingCategoryWithLevels = useCallback(
    (
      name: string,
      kind: SettingCategoryKind,
      drafts: Array<{ name: string; subLevels?: number; subPattern?: string }>,
      meta?: {
        note?: string;
        subLevels?: number;
        carryDir?: CarryDirection;
        subPattern?: string;
      },
    ): SettingCategory | null => {
      const trimmed = name.trim();
      if (!trimmed || !bundle) return null;
      const id = createNovelId("sc");
      const cleaned = drafts
        .map((draft) => ({
          name: draft.name.trim().slice(0, 60),
          subLevels:
            draft.subLevels !== undefined && draft.subLevels >= 1
              ? Math.floor(draft.subLevels)
              : DEFAULT_SUB_LEVELS,
          subPattern: (draft.subPattern ?? "").trim().slice(0, 60),
        }))
        .filter((draft) => draft.name)
        .slice(0, 99);
      const items = cleaned.map((draft) => ({ ...draft, id: createNovelId("sl") }));
      const category: SettingCategory = {
        id,
        workId: activeWorkId,
        name: trimmed,
        color: DEFAULT_CATEGORY_COLOR,
        kind,
        sortOrder: settings.length + 1,
        note: meta?.note ?? "",
        subLevels:
          meta?.subLevels !== undefined && meta.subLevels >= 1
            ? Math.floor(meta.subLevels)
            : DEFAULT_SUB_LEVELS,
        carryDir: meta?.carryDir ?? "asc",
        subPattern: meta?.subPattern ?? DEFAULT_SUB_PATTERN,
        levels: items.map((item, index) => ({
          id: item.id,
          categoryId: id,
          name: item.name,
          aliases: [],
          note: "",
          subLevels: item.subLevels,
          subPattern: item.subPattern,
          power: null,
          parentId: null,
          segFrom: null,
          segTo: null,
          rank: index + 1,
        })),
      };
      setBundle((current) =>
        current
          ? { ...current, settings: [...current.settings, category] }
          : current,
      );
      void addSettingCategoryRemote(activeWorkId, id, trimmed, kind).then((saved) => {
        // 主进程是唯一裁判：它说降级了就是降级了
        if (saved && saved.kind !== kind) {
          patchCategoryLocal(id, (current) => ({ ...current, kind: saved.kind }));
        }
      });
      // 等级名单清洗后为空（全空名）就不发 batch：主进程对空数组纯属白跑
      if (items.length > 0) {
        void batchAddSettingLevelsRemote(id, items);
      }
      return category;
    },
    [bundle, activeWorkId, settings.length, patchCategoryLocal],
  );

  /** 改分类：重命名 / 改色 / 说明 / 进位规则。空名不落 */
  const patchSettingCategory = useCallback(
    (categoryId: string, patch: NovelSettingCategoryPatch): void => {
      if (patch.name !== undefined && !patch.name.trim()) return;
      patchCategoryLocal(categoryId, (category) => ({ ...category, ...patch }));
      void patchSettingCategoryRemote(categoryId, patch);
    },
    [patchCategoryLocal],
  );

  /** 删除分类：本地级联摘除该分类全部等级项的当前境界绑定（主进程同事务级联） */
  const deleteSettingCategory = useCallback((categoryId: string): void => {
    setBundle((current) => {
      if (!current) return current;
      const category = current.settings.find((item) => item.id === categoryId);
      const levelIds = new Set(category?.levels.map((level) => level.id) ?? []);
      return {
        ...current,
        settings: current.settings.filter((item) => item.id !== categoryId),
        links: current.links.filter((link) => !levelIds.has(link.toId)),
      };
    });
    void removeSettingCategoryRemote(categoryId);
  }, []);

  /** 分类重排：orderedIds 为目标顺序（sortOrder 从 1 起） */
  const reorderSettingCategories = useCallback((orderedIds: string[]): void => {
    const orderOf = new Map(orderedIds.map((id, index) => [id, index + 1]));
    setBundle((current) =>
      current
        ? {
            ...current,
            settings: current.settings
              .map((category) => ({
                ...category,
                sortOrder: orderOf.get(category.id) ?? category.sortOrder,
              }))
              .sort((a, b) => a.sortOrder - b.sortOrder),
          }
        : current,
    );
    void saveSettingCategoryOrderRemote(
      orderedIds.map((id, index) => ({ id, sortOrder: index + 1 })),
    );
  }, []);

  /**
   * 新增 / 插入等级项
   *
   * `index` 为行序落点（0 = 最前，省略 = 追加到末尾）。重排用 `insertLevel`
   * 的口径，与主进程保持一致 —— 两边各算一套必然错位。
   *
   * 小层数 / 小层命名继承分类：新阶立刻带上该体系的常规小层。此前硬编码
   * `subLevels: category.subLevels` 而 `subPattern: ""` 本身是对的（空 = 沿用
   * 分类模板），但阶梯里**看不出来**小层到底有哪些 —— 所以 1.38.0 在行内补了
   * 小层清单（见 SettingCenter 的 `nv-sc__sub`）。
   */
  const addSettingLevel = useCallback(
    (categoryId: string, name: string, index?: number): SettingLevel | null => {
      const trimmed = name.trim();
      if (!trimmed || !bundle) return null;
      const category = bundle.settings.find((item) => item.id === categoryId);
      if (!category) return null;
      const id = createNovelId("sl");
      const at = index ?? category.levels.length;
      const draft: Omit<SettingLevel, "rank"> = {
        id,
        categoryId,
        name: trimmed,
        aliases: [],
        note: "",
        subLevels: category.subLevels,
        subPattern: "",
        power: null,
        parentId: null,
        segFrom: null,
        segTo: null,
      };
      const next = insertLevel(category.levels, at, draft, category.carryDir);
      patchCategoryLocal(categoryId, (item) => ({ ...item, levels: next }));
      void addSettingLevelRemote(categoryId, id, trimmed, at);
      return next.find((level) => level.id === id) ?? null;
    },
    [bundle, patchCategoryLocal],
  );

  /**
   * 批量新增等级项（1.37.0）：模板生成 / 逐行粘贴 / 预设套用共用。
   *
   * 全部追加到末尾；小层数缺省继承分类，小层命名缺省为空（沿用分类模板）。
   * 本地一次 patch、远端一次事务 —— 与单条新增「本地 insertLevel + 远端重排」
   * 的口径一致，序号两头各算但规则相同。
   */
  const batchAddSettingLevels = useCallback(
    (
      categoryId: string,
      drafts: Array<{ name: string; note?: string; subLevels?: number; subPattern?: string }>,
    ): number => {
      if (!bundle) return 0;
      const category = bundle.settings.find((item) => item.id === categoryId);
      if (!category) return 0;
      const cleaned = drafts
        .map((draft) => ({
          name: draft.name.trim().slice(0, 60),
          // 等级说明随条目走（AI 排阶梯会给出每级说明，丢掉它等于白生成）
          note: (draft.note ?? "").trim().slice(0, 200),
          subLevels:
            draft.subLevels !== undefined && draft.subLevels >= 1
              ? Math.floor(draft.subLevels)
              : category.subLevels,
          // 小层命名同样回落到分类默认，与主进程 batch-add 同口径
          subPattern: (draft.subPattern ?? "").trim().slice(0, 60) || category.subPattern,
        }))
        .filter((draft) => draft.name)
        .slice(0, 99);
      if (cleaned.length === 0) return 0;
      const items = cleaned.map((draft) => ({
        ...draft,
        id: createNovelId("sl"),
      }));
      patchCategoryLocal(categoryId, (item) => {
        /**
         * 追加落点随进位方向走（与主进程 batch-add 同口径，2.17.1）：
         * `asc` 接在 max(rank) 之后；`desc` 的显示末尾是 rank **最小**的一端 ——
         * 现有整体上移、新条目占住低端。两端算错一个方向，刷新前后就会跳位。
         */
        const isDesc = category.carryDir === "desc";
        const ordered = [...item.levels].sort((a, b) => a.rank - b.rank);
        const hasExisting = ordered.length > 0;
        const base = !hasExisting
          ? 1
          : isDesc
            ? ordered[0].rank
            : ordered[ordered.length - 1].rank + 1;
        const shifted =
          isDesc && hasExisting
            ? ordered.map((level) => ({ ...level, rank: level.rank + items.length }))
            : ordered;
        // 传入顺序 = 从现有末端往外的显示顺序；desc 有现有行时整块反转（与主进程同口径）
        const list = isDesc && hasExisting ? [...items].reverse() : items;
        const added = list.map((draft, index) => ({
          id: draft.id,
          categoryId,
          name: draft.name,
          aliases: [],
          note: draft.note,
          subLevels: draft.subLevels,
          subPattern: draft.subPattern,
          power: null,
          parentId: null,
          segFrom: null,
          segTo: null,
          rank: base + index,
        }));
        return {
          ...item,
          levels: [...shifted, ...added].sort((a, b) => a.rank - b.rank),
        };
      });
      void batchAddSettingLevelsRemote(categoryId, items);
      return items.length;
    },
    [bundle, patchCategoryLocal],
  );

  /** 改等级项：重命名 / 别名 / 说明 / 小层数 / 小层命名 / 战力当量。空名不落 */
  const patchSettingLevel = useCallback(
    (levelId: string, patch: NovelSettingLevelPatch): void => {
      if (patch.name !== undefined && !patch.name.trim()) return;
      setBundle((current) =>
        current
          ? {
              ...current,
              settings: current.settings.map((category) => ({
                ...category,
                levels: category.levels.map((level) =>
                  level.id === levelId ? { ...level, ...patch } : level,
                ),
              })),
            }
          : current,
      );
      void patchSettingLevelRemote(levelId, patch);
    },
    [],
  );

  /** 删除等级项：连同它的派生分段一起删，并摘掉指向它们的境界绑定 */
  const deleteSettingLevel = useCallback((levelId: string): void => {
    setBundle((current) => {
      if (!current) return current;
      // 派生段的 id 由「父 id + __segN」派生，按前缀收口
      const doomed = new Set<string>([levelId]);
      return {
        ...current,
        settings: current.settings.map((category) => {
          for (const level of category.levels) {
            if (level.parentId === levelId) doomed.add(level.id);
          }
          return {
            ...category,
            levels: removeLevels(category.levels, [...doomed]),
          };
        }),
        links: current.links.filter((link) => !doomed.has(link.toId)),
      };
    });
    void removeSettingLevelRemote(levelId);
  }, []);

  /** 等级项重排：按拖拽落点重算 rank 后全量回写 */
  const reorderSettingLevels = useCallback(
    (categoryId: string, fromId: string, toIndex: number): void => {
      if (!bundle) return;
      const category = bundle.settings.find((item) => item.id === categoryId);
      if (!category) return;
      const next = moveLevel(category.levels, fromId, toIndex);
      patchCategoryLocal(categoryId, (item) => ({ ...item, levels: next }));
      void saveSettingLevelOrderRemote(
        next.map((level) => ({ id: level.id, rank: level.rank })),
      );
    },
    [bundle, patchCategoryLocal],
  );

  /**
   * 拆分层级：原阶降级为分组（不占段），全部子层级从第 1 段起挂在它下面
   *
   * `namePattern` 为段名模板（{name} 原名 / {n} 段号 / 固定名单），缺省沿用
   * 「原名 · 第N段」。主进程是唯一裁判（它要写 parent_id / 层段），本地只做
   * 同一口径的乐观更新，落库失败时下次装载会被纠正回来。
   */
  const splitSettingLevel = useCallback(
    (levelId: string, parts: number, namePattern?: string): void => {
      if (!bundle) return;
      const owner = bundle.settings.find((category) =>
        category.levels.some((level) => level.id === levelId),
      );
      const target = owner?.levels.find((level) => level.id === levelId);
      if (!owner || !target) return;
      // 等级序列只支持两个层级（1.39.1）：子层级不允许再拆，否则会出现
      // 「初级·第1段·第1段」式的三层嵌套，境界 chip 与层级下拉都表达不了。
      if (target.parentId) return;
      const segments = previewSplit(
        target,
        parts,
        target.subLevels * 1,
        namePattern,
      );
      const next = applySplit(owner.levels, levelId, segments);
      patchCategoryLocal(owner.id, (category) => ({
        ...category,
        levels: next,
      }));
      void splitSettingLevelRemote(
        levelId,
        segments.map((segment) => ({
          name: segment.name,
          from: segment.segFrom,
          to: segment.segTo,
        })),
      );
    },
    [bundle, patchCategoryLocal],
  );

  /** 合并层级：摘掉派生段、还原小层总数并前移后续 rank */
  const mergeSettingLevel = useCallback(
    (levelId: string): void => {
      if (!bundle) return;
      const owner = bundle.settings.find((category) =>
        category.levels.some((level) => level.id === levelId),
      );
      if (!owner) return;
      const next = applyMerge(owner.levels, levelId);
      const removed = new Set(
        owner.levels
          .filter((level) => level.parentId === levelId)
          .map((level) => level.id),
      );
      patchCategoryLocal(owner.id, (category) => ({
        ...category,
        levels: next,
      }));
      setBundle((current) =>
        current
          ? {
              ...current,
              links: current.links.filter((link) => !removed.has(link.toId)),
            }
          : current,
      );
      void mergeSettingLevelRemote(levelId);
    },
    [bundle, patchCategoryLocal],
  );

  return {
    createSettingCategory,
    createSettingCategoryWithLevels,
    patchSettingCategory,
    deleteSettingCategory,
    reorderSettingCategories,
    addSettingLevel,
    batchAddSettingLevels,
    patchSettingLevel,
    deleteSettingLevel,
    reorderSettingLevels,
    splitSettingLevel,
    mergeSettingLevel,
  };
}
