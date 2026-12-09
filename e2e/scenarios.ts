/**
 * 场景回归注册表 —— AI 写功能回归时的**唯一入口**。
 *
 * 解决的问题：没有这张表时，AI 改完一个功能只有两种极端做法 ——
 * 「跑一个猜出来的文件」（漏场景）或「反正全量」（20 分钟且没有信号，
 * 与 AGENTS §6.6 铁律 11「只跑改动面」直接冲突）。
 *
 * 用法（AI 与人共用同一套判据）：
 * 1. 看 `git diff` 落在哪个业务面（编辑器 / 数据安全 / 关系图 …）；
 * 2. 在下面查该面登记的 spec，只跑这几条：
 *    `pnpm exec playwright test e2e/specs/<file> --grep <tag>`
 * 3. 若该面**没有**登记项，就是「回归面缺口」，要么补 spec，要么在
 *    交付说明里显式写「该面无 E2E 覆盖」—— 不许当成已覆盖。
 *
 * 纪律：本表只登记**真实存在且能跑通的**用例。计划中的写进
 * `PLANNED_SCENARIOS`，不要混进 `SCENARIOS`（否则等于把计划冒充交付）。
 */

/** 业务面：与 AGENTS §2.2.0 的窗口划分、§8 的功能清单对齐 */
export type ScenarioArea =
  | "启动与登录"
  | "书架"
  | "编辑器"
  | "数据安全"
  | "关系图"
  | "设置"
  | "行囊"
  | "大纲"
  | "地图";

export interface Scenario {
  id: string;
  area: ScenarioArea;
  /** P0 = 主线数据路径；P1 = 常用但非主线；P2 = 边缘 / 展示 */
  priority: "P0" | "P1" | "P2";
  /** 相对仓库根的 spec 路径 */
  spec: string;
  /** 用例标签，配合 `--grep` 精确挑用例 */
  tags: string[];
  /** 这条旅程能证明什么「jsdom 测不到的事」—— 写不出这句就别加 */
  covers: string[];
}

/** 已实现：可以在 CI / 本地真跑 */
export const SCENARIOS: readonly Scenario[] = [
  {
    id: "boot-logged-in",
    area: "启动与登录",
    priority: "P0",
    spec: "e2e/specs/00-smoke.spec.ts",
    tags: ["@smoke", "@area:boot"],
    covers: [
      "主进程启动：四本库建库与迁移不报错",
      "preload contextBridge 装载成功（渲染层能拿到 electronAPI）",
      "user-data 目录隔离生效（不写真实用户数据）",
      "主窗口入口登记与 app:// 协议装载",
    ],
  },
  {
    id: "boot-first-login",
    area: "启动与登录",
    priority: "P0",
    spec: "e2e/specs/00-smoke.spec.ts",
    tags: ["@smoke", "@area:boot"],
    covers: [
      "首次登录：表单校验 → user-login 落 authDb → switchUserDb",
      "登录确认后主窗口按需创建（无缓存用户时延迟创建）",
    ],
  },
  {
    id: "editor-write-save-reopen",
    area: "编辑器",
    priority: "P0",
    spec: "e2e/specs/10-editor.spec.ts",
    tags: ["@journey", "@area:editor"],
    covers: [
      "建书（两步弹框）→ 建章 → CodeMirror 输入的全链路 UI",
      "800ms 防抖保存真的落进 novel.db（经 chapterContent 逐字回读比对）",
      "顶栏保存指示器状态机 pending → saved（失败会停在 failed）",
      "返回书架再重新打开作品，正文从库里读回并重新渲染（读路径反向验证）",
    ],
  },
  {
    id: "backup-export-restore",
    area: "数据安全",
    priority: "P0",
    spec: "e2e/specs/20-backup.spec.ts",
    tags: ["@journey", "@area:backup"],
    covers: [
      "导出：WAL checkpoint 后整库打包并真落盘（zip 存在且非空）",
      "恢复前预览（导出时间 / 作品 / 卷章 / 字数 / 包大小）→ 确认覆盖",
      "主进程关库 → 留底 before-restore → 覆盖 → switchNovelDb 重开（顺序错了 SQLite 会 malformed）",
      "整库覆盖语义：备份之后新建的作品必须消失（是覆盖不是合并）",
      "恢复后正文逐字一致（证明最后一次保存没丢在 WAL 里）",
      "novel-data-replaced → 渲染层自刷新，书架回到备份那一刻",
    ],
  },
  {
    id: "trash-work-soft-delete-restore",
    area: "数据安全",
    priority: "P0",
    spec: "e2e/specs/30-trash.spec.ts",
    tags: ["@journey", "@area:trash"],
    covers: [
      "真按钮走完：书架 → 回收站（独立页）→ 单条恢复 → 回收站清空 → 回书架重开",
      "软删作品只打作品行：回收站必须恰好 1 条 work 条目，卷章不许跟进来",
      "作品条目的章节数取「仍在架」口径（软删不动卷章，规模不该变 0）",
      "回收站分类计数（作品 1 / 卷 0 / 章节 0）= 去重逻辑的可观测结果",
      "恢复只清标记不重建：正文经 IPC 回读与写入逐字一致",
    ],
  },
  {
    id: "trash-volume-batch-semantics",
    area: "数据安全",
    priority: "P0",
    spec: "e2e/specs/30-trash.spec.ts",
    tags: ["@journey", "@area:trash"],
    covers: [
      "删卷是「同批」语义：卷与其内章节写同一个批号（deleted_batch），这是恢复范围的唯一判据",
      "批号是独立 id 而非时间戳：背靠背删章再删卷（同一 IPC 序列、可能同毫秒）也不会串批",
      "随卷删的章节不在回收站里单列（否则同一章出现两次，恢复一条另一条会诡异）",
      "恢复卷只带回同批章节；删卷之前单独删掉的章节不被顺手复活",
      "恢复原位插回：卷回到原 sort，不是被追加到末尾",
    ],
  },
  {
    id: "relation-links-cross-window-broadcast",
    area: "关系图",
    priority: "P0",
    spec: "e2e/specs/40-relation.spec.ts",
    tags: ["@journey", "@area:relation"],
    covers: [
      "关系图窗口真实创建并装载（第二个 BrowserWindow，jsdom 里不存在）",
      "跨窗口上下文投递：**首开一次点击**就拿到作品上下文（装载早期取走队列导致跳转丢失的回归哨兵）",
      "novel-graph-commit 单事务落库（端点归属 + 去重 + 新建 1 条）",
      "broadcastLinksChanged 排除发送者 → 主窗口收到 delta 并打行级补丁",
      "主窗口右栏「N 个要素 · M 条关联」随之刷新（只有 UI 能证明收到了广播）",
    ],
  },
];

/**
 * 已知缺陷（不是「没做」，是「做了但暴露了产品问题，暂用降级路径绕开」）。
 *
 * 与 PLANNED_SCENARIOS 的区别：这里的用例**已经能跑绿**，但跑绿依赖一条
 * 降级路径；缺陷本身仍未被覆盖，修好后应删掉对应条目并补一条正经用例。
 *
 * 当前为空 —— 最后一条（关系图首开收不到上下文）已修掉：
 * 新建窗口的 about:blank 文档里 preload 也会跑一次并把待投递队列取走，回包随
 * 文档销毁丢失；现在主进程只认真实文档、preload 不在一次性文档里拉，渲染层
 * 挂载后再补拉一次，用例改回「点一次」。表留着，下一个缺陷直接往这里登记。
 */
export const KNOWN_ISSUES: readonly {
  id: string;
  area: ScenarioArea;
  symptom: string;
  evidence: string;
  workaround: string;
}[] = [];

/**
 * 计划中、**尚未实现**的场景（不得计入已覆盖）。
 *
 * 这几条是按「当前完全无自动化」的高风险面挑的，落一条就搬到 SCENARIOS。
 */
export const PLANNED_SCENARIOS: readonly {
  id: string;
  area: ScenarioArea;
  priority: "P0" | "P1" | "P2";
  why: string;
}[] = [
  {
    id: "settings-theme-all-windows",
    area: "设置",
    priority: "P1",
    why: "改主题 → CSS 变量在多个窗口生效，纯样式耦合只能靠真实渲染验证",
  },
];

/** 按业务面取回归目标；空数组 = 该面没有 E2E 覆盖，要在交付说明里写明 */
export function specsFor(areas: readonly ScenarioArea[]): string[] {
  const wanted = new Set(areas);
  return [...new Set(SCENARIOS.filter((s) => wanted.has(s.area)).map((s) => s.spec))];
}
