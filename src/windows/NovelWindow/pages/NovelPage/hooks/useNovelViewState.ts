/**
 * 小说编辑器视图状态（展示层）
 *
 * 状态本体已搬到 `store/useNovelViewStore.ts`（P2-11 第三刀）：这样顶栏 / 抽屉 /
 * 章节树可以直接订阅自己关心的字段，不必由 `NovelPage.tsx` 取出再逐层透传。
 *
 * 本文件保留两个职责：
 * 1. **兼容层** —— 返回形状与原 hook 完全一致（`leftOpen` / `rightDrawer` /
 *    `pageOverlayOpen` 等派生字段照旧），调用方无需改动；
 * 2. **副作用装配** —— 宽度恢复 / 防抖落库 / 小屏自适应挂在页面挂载期
 *    （`bootstrapViewState`），不能写进 store 初始化（测试环境没有 window）。
 */

import { useEffect, useMemo } from "react";
import {
  bootstrapViewState,
  selectEffectiveLeftOpen,
  selectEffectiveRightOpen,
  selectPageOverlayOpen,
  selectRightDrawer,
  useNovelViewStore,
} from "../store/useNovelViewStore";

export type {
  EntityFilter,
  PanelTab,
  RightDrawer,
  ToastTone,
  ToolSub,
} from "../store/useNovelViewStore";
export type { ToastPayload } from "../store/useNovelViewStore";

/**
 * 视图状态 Hook（页面级单例）
 *
 * ⚠️ 新代码不要再从这里取状态往下传 —— 用谁谁自己去
 * `useNovelViewStore((s) => s.xxx)` 订阅。本 hook 只给「确实需要打包整个
 * 视图态参与页面级编排」的地方用（当前只有 NovelPage 的 JSX 编排）。
 */
export function useNovelViewState() {
  const state = useNovelViewStore();

  // 页面挂载期装配 window 级副作用，卸载时补一次宽度落库
  useEffect(() => bootstrapViewState(), []);

  return useMemo(
    () => ({
      ...state,
      // 专注模式下左右栏让位（原 hook 在返回时做的派生，保持同源）
      leftOpen: selectEffectiveLeftOpen(state),
      rightOpen: selectEffectiveRightOpen(state),
      rightDrawer: selectRightDrawer(state),
      pageOverlayOpen: selectPageOverlayOpen(state),
    }),
    [state],
  );
}
