/**
 * 要素 / 关联 / 起名收藏夹的写操作（P2-11 第三刀：从 `useNovelData` 拆出）
 *
 * 这一域的共性是「都要在内存里维护要素与关联的一致性」：改名字要同步关联视图、
 * 改境界要摘旧绑定、删要素要连带摘掉挂在它身上的关联。它们共享同一份
 * `bundle` 与同一个 `levelRungIndex`（等级 id → 可读名），所以放在一个文件里
 * 才不会出现「两个地方各算一遍索引」的漂移。
 */

import { useCallback, useEffect } from "react";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { LEVEL_RELATION } from "../novel-config";
import type {
  EntityRelationView,
  EntityType,
  NameFavorite,
  NamingKind,
  NamingSource,
  NameStyle,
  NovelBundle,
  NovelEntity,
  NovelLink,
} from "../types";
import { parseRealmNoteSub } from "../utils/setting-utils";
import {
  addLink as addLinkRemote,
  createNovelId,
  removeEntity as removeEntityRemote,
  removeLink as removeLinkRemote,
  saveEntitiesBatch,
  saveEntity,
  saveNameFavorites,
} from "../services/novel-service";
import {
  notifyNameChanged,
  notifyRealmLinkChanged,
} from "@/shared/components/CharacterPack/pack-config";

/** 等级项索引：id → 可读名（关联视图与当前境界绑定都要翻译它） */
export type LevelRungIndex = Map<string, { name: string; systemName: string }>;

/** 选区标记的结果：新建要素 / 关联为别名 / 已存在 */
export type MarkResult = {
  entity: NovelEntity;
  mode: "created" | "linked" | "existing";
};

export interface NovelEntityActionsDeps {
  setBundle: Dispatch<SetStateAction<NovelBundle | null>>;
  bundle: NovelBundle | null;
  activeWorkId: string;
  /** 当前作品的要素 / 关联（已按作品过滤） */
  entities: NovelEntity[];
  links: NovelLink[];
  levelRungIndex: LevelRungIndex;
  nameFavorites: NameFavorite[];
  setNameFavorites: Dispatch<SetStateAction<NameFavorite[]>>;
  /** 已落库的收藏夹快照：区分「刚从库里读出来」与「用户真的改过」 */
  favoritesSavedRef: RefObject<NameFavorite[] | null>;
}

export function useNovelEntityActions(deps: NovelEntityActionsDeps) {
  const {
    setBundle,
    bundle,
    activeWorkId,
    entities,
    links,
    levelRungIndex,
    nameFavorites,
    setNameFavorites,
    favoritesSavedRef,
  } = deps;

  /** 选区 → 要素：无卡秒建、有卡关联别名（需求稿 R20 ③） */
  const markSelectionAsEntity = useCallback(
    (text: string, type: EntityType): MarkResult | null => {
      const name = text.trim();
      if (!name || !bundle) return null;

      const existed = bundle.entities.find(
        (entity) =>
          entity.workId === activeWorkId &&
          (entity.name === name || entity.aliases.includes(name)),
      );

      if (existed) {
        if (existed.name === name) return { entity: existed, mode: "existing" };
        const linked: NovelEntity = {
          ...existed,
          aliases: [...existed.aliases, name],
        };
        setBundle((current) =>
          current
            ? {
                ...current,
                entities: current.entities.map((entity) =>
                  entity.id === existed.id ? linked : entity,
                ),
              }
            : current,
        );
        void saveEntity(linked);
        return { entity: linked, mode: "linked" };
      }

      const created: NovelEntity = {
        id: createNovelId("e"),
        workId: activeWorkId,
        type,
        name,
        aliases: [],
        summary: "",
        content: "",
        fields: {},
        sort: bundle.entities.length + 1,
      };
      setBundle((current) =>
        current
          ? { ...current, entities: [...current.entities, created] }
          : current,
      );
      void saveEntity(created);
      return { entity: created, mode: "created" };
    },
    [bundle, activeWorkId],
  );

  /**
   * 批量建卡（R-AI-08）：AI 抽取确认后一次写入。
   *
   * 乐观更新 + 单事务落库：先本地插进 bundle（面板立刻能看到「已建 N 张」），
   * 再交给主进程整批写；主进程失败时返回 false，调用方负责提示，
   * 下次 reload 会把乐观插入的假数据纠正回来（不做本地回滚：那会让作者
   * 看到列表里的条目「闪现又消失」，比等一次刷新更吓人）。
   */
  const addEntitiesBatch = useCallback(
    (items: Array<{ name: string; type: EntityType; summary: string }>): number => {
      if (!bundle || items.length === 0) return 0;
      const baseSort = bundle.entities.length;
      const created: NovelEntity[] = items.map((item, index) => ({
        id: createNovelId("e"),
        workId: activeWorkId,
        type: item.type,
        name: item.name,
        aliases: [],
        summary: item.summary,
        content: "",
        fields: {},
        sort: baseSort + index + 1,
      }));
      setBundle((current) =>
        current ? { ...current, entities: [...current.entities, ...created] } : current,
      );
      void saveEntitiesBatch(created);
      return created.length;
    },
    [bundle, activeWorkId],
  );

  const getEntityById = useCallback(
    (entityId: string): NovelEntity | null =>
      entities.find((entity) => entity.id === entityId) ?? null,
    [entities],
  );

  /** 资料卡编辑（R23）：合并保存名称 / 类型 / 别名 / 简介等字段 */
  const updateEntity = useCallback(
    (
      entityId: string,
      patch: Partial<Omit<NovelEntity, "id" | "workId">>,
    ): void => {
      const target = entities.find((entity) => entity.id === entityId);
      if (!target) return;
      const merged: NovelEntity = { ...target, ...patch };
      setBundle((current) =>
        current
          ? {
              ...current,
              entities: current.entities.map((entity) =>
                entity.id === entityId ? merged : entity,
              ),
            }
          : current,
      );
      void saveEntity(merged);
      /**
       * 改名要通知行囊 —— 名字的单一事实源是实体，行囊头部显示的正是它。
       *
       * 不通知的话：在要素库把「陆长安」改成别的名字，行囊头部仍是「陆长安」，
       * 直到下次重载（同屏两个名字打架）。
       *
       * 只有**名字真的变了**才广播：updateEntity 也承载摘要 / 正文等编辑，
       * 那些改动跑一遍广播纯属噪音（行囊会平白 mutate 一次）。
       */
      if (merged.name !== target.name) {
        notifyNameChanged(merged.workId, merged.name, "panel", merged.id);
      }
    },
    [entities],
  );

  /**
   * 删除要素 = 移入回收站（O-18 / O-13b）。
   *
   * 本地要同时摘掉这张卡**与它的关联**：关联是派生视图的唯一来源，留着就会出现
   * 「别的卡上有一条指向已删除要素的关系」。库里的关联不动（恢复时随本体回来），
   * 只摘内存镜像。
   */
  const removeEntity = useCallback((entityId: string): void => {
    setBundle((current) => {
      if (!current) return current;
      const entities = current.entities.filter((entity) => entity.id !== entityId);
      const links = current.links.filter(
        (link) =>
          !(link.fromType === "entity" && link.fromId === entityId) &&
          !(link.toType === "entity" && link.toId === entityId),
      );
      if (entities.length === current.entities.length && links.length === current.links.length) {
        return current;
      }
      return { ...current, entities, links };
    });
    void removeEntityRemote(entityId);
  }, []);

  /**
   * 添加要素关联（R24）：人物关系等任意两要素互相关联。
   * 同对要素 + 同关系名不重复建；NovelLink 多态表天然支撑后期关系网络图。
   */
  const addLink = useCallback(
    (
      fromId: string,
      fromType: EntityType,
      toId: string,
      toType: EntityType,
      relation: string,
    ): boolean => {
      if (!bundle) return false;
      const trimmed = relation.trim() || "相关";
      const duplicated = bundle.links.some(
        (link) =>
          ((link.fromId === fromId && link.toId === toId) ||
            (link.fromId === toId && link.toId === fromId)) &&
          link.relation === trimmed,
      );
      if (duplicated) return false;
      const link: NovelLink = {
        id: createNovelId("l"),
        fromType,
        fromId,
        toType,
        toId,
        relation: trimmed,
      };
      setBundle((current) =>
        current ? { ...current, links: [link, ...current.links] } : current,
      );
      void addLinkRemote(link);
      return true;
    },
    [bundle],
  );

  /** 解除要素关联 */
  const removeLink = useCallback((linkId: string): void => {
    setBundle((current) =>
      current
        ? {
            ...current,
            links: current.links.filter((link) => link.id !== linkId),
          }
        : current,
    );
    void removeLinkRemote(linkId);
  }, []);

  /**
   * 设定 / 替换 / 取消要素的「当前境界」（R25）。
   * 绑定存 novel_links：toType='level'、toId=根阶 id、relation 固定
   * 「当前境界」、note 写 {sub}（阶内第几层）—— 父阶是「组」（1.38.1），
   * 面板与行囊共用同一坐标：行囊读 note.sub 就是进度条位置，无需换算。
   * 一个要素同时只持有一条——先摘旧绑定再落新绑定。
   * rungId 传 null 即取消绑定。
   */
  const setEntityLevel = useCallback(
    (
      entityId: string,
      entityType: EntityType,
      rungId: string | null,
      sub?: number,
    ): void => {
      if (!bundle) return;
      const binding = bundle.links.find(
        (link) =>
          link.fromId === entityId &&
          link.fromType === entityType &&
          link.toType === "level",
      );
      const samePosition =
        rungId !== null &&
        binding?.toId === rungId &&
        parseRealmNoteSub(binding.note) ===
          Math.max(1, Math.floor(sub ?? 1) || 1);
      const created: NovelLink | null =
        rungId === null || samePosition
          ? null
          : {
              id: createNovelId("l"),
              fromType: entityType,
              fromId: entityId,
              toType: "level",
              toId: rungId,
              relation: LEVEL_RELATION,
              // 阶内小层进度：行囊与实体卡都从这格读（缺省第 1 层不写）
              note:
                sub && sub > 1 ? JSON.stringify({ sub: Math.floor(sub) }) : "",
            };
      setBundle((current) => {
        if (!current) return current;
        const links = binding
          ? current.links.filter((link) => link.id !== binding.id)
          : current.links;
        return { ...current, links: created ? [created, ...links] : links };
      });
      if (binding) void removeLinkRemote(binding.id);
      if (created) void addLinkRemote(created);
      // 行囊面板开着时要立刻跟上：不发这一枪，那边会继续显示旧境界，
      // 表现为「右侧改了境界、行囊还写着原来那阶」
      notifyRealmLinkChanged(activeWorkId, created, "panel");
    },
    [bundle, activeWorkId],
  );

  /**
   * 自建类型删除时的实体迁移（R23）：该类型全部要素卡回退到 toType
   * （通常是 custom 兜底），返回迁移数量供 toast 汇报。
   */
  const migrateEntityType = useCallback(
    (fromType: EntityType, toType: EntityType): number => {
      if (!bundle) return 0;
      const affected = bundle.entities.filter(
        (entity) => entity.type === fromType,
      );
      if (affected.length === 0) return 0;
      setBundle((current) =>
        current
          ? {
              ...current,
              entities: current.entities.map((entity) =>
                entity.type === fromType ? { ...entity, type: toType } : entity,
              ),
            }
          : current,
      );
      for (const entity of affected) {
        void saveEntity({ ...entity, type: toType });
      }
      return affected.length;
    },
    [bundle],
  );

  // ── 起名工具收藏夹（R18 ④）：跨作品单键存储，按 workId 过滤 ────────────

  /**
   * 收藏夹落库（唯一的写入口）。
   *
   * ⚠️ 这份副作用原先写在 `setNameFavorites` 的 **updater 里** —— state updater
   * 必须是纯函数，本窗口启用了 StrictMode，开发态会双调用，等于每次收藏都
   * 发两次 `saveNameFavorites` IPC（config 整读整写，第二次纯属浪费）。
   * 移到 effect 后，写入次数由数据本身决定，与渲染次数无关。
   */
  useEffect(() => {
    if (favoritesSavedRef.current === nameFavorites) return;
    favoritesSavedRef.current = nameFavorites;
    void saveNameFavorites(nameFavorites);
  }, [nameFavorites]);

  /** 加入收藏夹（防抖落库；同作品同名不重复入） */
  const addNameFavorite = useCallback(
    (
      workId: string,
      name: string,
      kind: NamingKind,
      style: NameStyle,
      source?: NamingSource,
    ): void => {
      const trimmed = name.trim();
      if (!workId || !trimmed) return;
      setNameFavorites((current) => {
        if (current.some((f) => f.workId === workId && f.name === trimmed)) {
          return current;
        }
        const favorite: NameFavorite = {
          id: `nf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
          workId,
          name: trimmed,
          kind,
          style,
          createdAt: Date.now(),
        };
        // 仅 AI 来源显式落 source；本地起名不写（缺省即 local，与 sanitize 口径一致）
        if (source === "ai") favorite.source = "ai";
        const next: NameFavorite[] = [favorite, ...current];
        // 落库交给上面的 effect：updater 只做纯计算
        return next;
      });
    },
    [],
  );

  /** 移除收藏夹 */
  const removeNameFavorite = useCallback((favoriteId: string): void => {
    setNameFavorites((current) => {
      const next = current.filter((f) => f.id !== favoriteId);
      if (next.length === current.length) return current;
      return next;
    });
  }, []);

  /** 当前作品收藏夹（按 workId 过滤；useNovelPage 透传给 SupportPanel） */
  const nameFavoritesOf = useCallback(
    (workId: string): NameFavorite[] =>
      nameFavorites.filter((f) => f.workId === workId),
    [nameFavorites],
  );

  /** 要素关联的双向视图（需求稿 R24；R25 起目标可为等级项 toType='level'） */
  const getEntityRelations = useCallback(
    (entityId: string, entityType: EntityType): EntityRelationView[] => {
      const nameOf = (
        id: string,
        type: EntityType,
      ): { name: string; type: EntityType } => {
        // 当前境界绑定的目标是 novel_levels.id，不在要素表里，查等级项索引
        if (type === "level") {
          const rung = levelRungIndex.get(id);
          return {
            name: rung ? `${rung.name}（${rung.systemName}）` : "未知等级",
            type,
          };
        }
        const target = entities.find((entity) => entity.id === id);
        return {
          name: target?.name ?? "未知要素",
          type: target?.type ?? "custom",
        };
      };

      return links
        .filter(
          (link) =>
            (link.fromId === entityId && link.fromType === entityType) ||
            (link.toId === entityId && link.toType === entityType),
        )
        .map<EntityRelationView>((link) => {
          const outgoing = link.fromId === entityId;
          const targetId = outgoing ? link.toId : link.fromId;
          const targetType = outgoing ? link.toType : link.fromType;
          const target = nameOf(targetId, targetType);
          return {
            id: link.id,
            direction: outgoing ? "out" : "in",
            targetId,
            targetName: target.name,
            targetType: target.type,
            relation: link.relation,
            note: link.note,
          };
        });
    },
    [entities, links, levelRungIndex],
  );

  return {
    markSelectionAsEntity,
    addEntitiesBatch,
    getEntityById,
    updateEntity,
    removeEntity,
    addLink,
    removeLink,
    setEntityLevel,
    migrateEntityType,
    getEntityRelations,
    addNameFavorite,
    removeNameFavorite,
    nameFavoritesOf,
  };
}
