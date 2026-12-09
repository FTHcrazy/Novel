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
];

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
    id: "trash-delete-restore",
    area: "数据安全",
    priority: "P0",
    why: "软删 → 回收站 → 恢复的级联与事务，jsdom 只能断言调用了 IPC",
  },
  {
    id: "relation-to-main-refresh",
    area: "关系图",
    priority: "P1",
    why: "跨窗口广播 novel-links-changed → 主窗口刷新，窗口间通信没有任何自动化",
  },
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
