/**
 * 自定义要素类型（R23，P2-11 第三刀：从 `useNovelPage` 拆出）
 *
 * 六个内置类型之外用户自建的类型卡：config 整读整写、内存为唯一工作副本。
 * 「删除类型 → 该类型要素迁回 custom 兜底」要跨到数据层，其他读写都是
 * 本地 state —— 一个小而自洽的域，独立后组合层不再关心持久化时机。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { CustomEntityTypeDef } from "../types";
import { createNovelId, fetchCustomEntityTypes, saveCustomEntityTypes } from "../services/novel-service";
import { parseJsonOrNull, sanitizeCustomTypes } from "../novel-utils";

export interface NovelCustomTypesDeps {
  /** 删除类型时把该类型要素迁回 custom 兜底（数据层动作） */
  migrateEntityType: (fromType: string, toType: string) => number;
}

export function useNovelCustomTypes(deps: NovelCustomTypesDeps) {
  const { migrateEntityType } = deps;

  const [customTypes, setCustomTypes] = useState<CustomEntityTypeDef[]>([]);
  const customTypesLoadedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void fetchCustomEntityTypes()
      .then((raw) => {
        if (cancelled) return;
        setCustomTypes(sanitizeCustomTypes(parseJsonOrNull(raw)));
      })
      .catch(() => {
        // 读取失败按空处理：内置六类照常可用
      })
      .finally(() => {
        if (!cancelled) customTypesLoadedRef.current = true;
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!customTypesLoadedRef.current) return;
    void saveCustomEntityTypes(customTypes);
  }, [customTypes]);

  /** 新建自建类型：名称去重、非法输入返回 null 由弹框提示 */
  const handleAddCustomType = useCallback(
    (name: string, color: string): CustomEntityTypeDef | null => {
      const trimmed = name.trim();
      if (!trimmed || !color) return null;
      if (customTypes.some((def) => def.name === trimmed)) return null;
      const def: CustomEntityTypeDef = {
        id: createNovelId("ct"),
        name: trimmed,
        color,
      };
      setCustomTypes((current) => [...current, def]);
      return def;
    },
    [customTypes],
  );

  /** 自建类型重命名：空名 / 与其他类型重名时失败 */
  const handleRenameCustomType = useCallback(
    (typeId: string, name: string): boolean => {
      const trimmed = name.trim();
      if (!trimmed) return false;
      if (customTypes.some((def) => def.id !== typeId && def.name === trimmed)) {
        return false;
      }
      setCustomTypes((current) =>
        current.map((def) => (def.id === typeId ? { ...def, name: trimmed } : def)),
      );
      return true;
    },
    [customTypes],
  );

  /**
   * 自建类型改色：正文高亮、chip、圆点共用 `def.color` 这一份，
   * 改完经 terms 的 useMemo 自动重算词条色，标注层热更新即可换色。
   */
  const handleRecolorCustomType = useCallback(
    (typeId: string, color: string): void => {
      const next = color.trim();
      if (!next) return;
      setCustomTypes((current) =>
        current.map((def) => (def.id === typeId ? { ...def, color: next } : def)),
      );
    },
    [],
  );

  /**
   * 删除自建类型：该类型要素卡先全部迁回 custom 兜底（数据不丢），返回
   * 迁移数量供 toast 汇报；未删除任何实体时返回 0。
   */
  const handleRemoveCustomType = useCallback(
    (typeId: string): number => {
      const migrated = migrateEntityType(typeId, "custom");
      setCustomTypes((current) => current.filter((def) => def.id !== typeId));
      return migrated;
    },
    [migrateEntityType],
  );

  return {
    customTypes,
    handleAddCustomType,
    handleRenameCustomType,
    handleRecolorCustomType,
    handleRemoveCustomType,
  };
}
