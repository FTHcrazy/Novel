/**
 * AI 各域 hook 共用的类型别名（P2-11 第二刀）。
 *
 * 为什么集中定义：五个域（润色 / 续写 / 摘要 / 抽取 / 救援）都要 `data` /
 * `editor` / `view` / `modal`，而这三者的类型都是「组合 hook 的返回值」——
 * 逐个文件手写一份 `ReturnType<typeof ...>` 等于把同一份形状抄五遍，
 * 哪天 `useNovelData` 改了返回，五个文件里只要漏一个就是类型漂移。
 *
 * ⚠️ 一律用 `import type`：这里只是类型别名，不存在运行时依赖，
 * 也不该把 `useNovelData` 的模块求值顺序拉进来（AI 域是它的下游）。
 */
import type { App } from "antd";
import type { useAiAvailability } from "@/shared/ai/hooks/useAiAvailability";
import type { useAiConsent } from "@/shared/hooks/useAiConsent";
import type { buildOutlineTree } from "../novel-utils";
import type { useNovelData } from "./useNovelData";
import type { useNovelEditorState } from "./useNovelEditorState";
import type { useNovelViewState } from "./useNovelViewState";

/** 数据层（卷 / 章 / 要素 / 设定 / 灵感…），AI 域只读多数、少量写摘要与实体 */
export type NovelPageData = ReturnType<typeof useNovelData>;

/** 编辑器状态：选区、设置、草稿都在这里（AI 域读选区与字数口径） */
export type NovelPageEditor = ReturnType<typeof useNovelEditorState>;

/** 视图层：toast 与各类浮层开关 */
export type NovelPageView = ReturnType<typeof useNovelViewState>;

/** 大纲树（卷 → 章 → 伏笔），摘要 / 续写 / 救援都要按章取节点标题 */
export type NovelPageOutline = ReturnType<typeof buildOutlineTree>;

/** AI 可用性门控（provider 是否配好、上下文预算多少） */
export type NovelAiAvailability = ReturnType<typeof useAiAvailability>;

/** L3 授权状态（总开关 + 本次范围） */
export type NovelAiConsent = ReturnType<typeof useAiConsent>;

/**
 * antd 上下文内的 `modal`（`App.useApp()` 拿到的那一个）。
 *
 * 不能用静态 `Modal.confirm`：它新建独立 React root，脱离 `ConfigProvider`
 * 主题（暗色下掉成白底）——见 `useNovelPage` 顶部的说明。
 */
export type NovelModal = ReturnType<typeof App.useApp>["modal"];
