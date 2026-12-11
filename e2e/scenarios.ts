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
  | "地图"
  | "全局设定"
  | "导入"
  | "快照"
  | "彻底删除";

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
    id: "editor-container-query-at-min-window",
    area: "编辑器",
    priority: "P0",
    spec: "e2e/specs/45-squeeze.spec.ts",
    tags: ["@journey", "@area:editor", "@squeeze"],
    covers: [
      "真实 win.setSize 到主窗下限 960×640（jsdom / setViewportSize 都到不了这里）",
      "容器查询 ≤760 档命中：纸面通栏（--nv-paper-width:100%），gutter 按实测宽度对表（520 分界）",
      "挤到最窄也能写：输入 → 防抖落库 → chapterContent 逐字回读",
      "布局不撑破：文档无横向滚动条",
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
    id: "shelf-topbar-squeeze-at-min-window",
    area: "书架",
    priority: "P0",
    spec: "e2e/specs/45-squeeze.spec.ts",
    tags: ["@journey", "@area:shelf", "@squeeze"],
    covers: [
      "顶栏 1240/1080 两档降级（真实缩窗触发媒体查询）：状态语让位、搜索框收到 156px",
      "最窄档三个主入口（全局设定 / 大纲 / 导入）全部可见可点",
      "布局不撑破：书架无横向滚动条",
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

  // ── 第二批：补齐此前完全无实机覆盖的业务面（多窗口 / 独立表体系 / 原生对话框）──

  {
    id: "settings-theme-all-windows",
    area: "设置",
    priority: "P1",
    spec: "e2e/specs/50-settings.spec.ts",
    tags: ["@journey", "@area:settings"],
    covers: [
      "设置窗口真实创建（独立 BrowserWindow）并默认落在外观页",
      "点主题 → setTheme 写 localStorage + windowAPI.broadcast('theme-changed')",
      "主进程 window-broadcast 排除发送者 → 主窗口 ThemeProvider 收到并改 <html data-theme>（变异验证：关广播即红）",
      "刷新主窗口后主题从 localStorage 恢复（持久化闭环）",
    ],
  },
  {
    id: "pack-window-context-and-follow",
    area: "行囊",
    priority: "P0",
    spec: "e2e/specs/60-pack.spec.ts",
    tags: ["@journey", "@area:pack"],
    covers: [
      "渲染层发 pack-window-open → 主进程建行囊窗口并下发 workId 上下文",
      "行囊窗口独立装载本书文档（novel.pack.load 从窗口自己的 IPC 句柄回读）",
      "主窗切作品后广播 novel-work-changed → 行囊窗口跟进新书",
    ],
  },
  {
    id: "pack-band-three-tiers-at-min-window",
    area: "行囊",
    priority: "P0",
    spec: "e2e/specs/45-squeeze.spec.ts",
    tags: ["@journey", "@area:pack", "@squeeze"],
    covers: [
      "条幅 380–880 三档临界切换（wide≥760 / narrow<600，真实缩窗触发 ResizeObserver）",
      "窄档次要工具收进「更多」且菜单可达；宽档平铺工具消失",
      "核心模块（总属性汇总等 CORE 三块）窄档不折叠",
      "「保存」这条底线在最窄档 380 仍可见可点",
    ],
  },
  {
    id: "global-setting-cross-window",
    area: "全局设定",
    priority: "P0",
    spec: "e2e/specs/70-global-setting.spec.ts",
    tags: ["@journey", "@area:global-setting"],
    covers: [
      "书架 → 全局设定中心独立窗口创建并装载主进程数据",
      "窗口侧 globalCategoryAdd 落主进程共享库 → 主窗口 globalSettingLoad 回读到同一分类",
      "global-setting-changed 广播 → 窗口 reload 列表刷新（跨窗口共享语义）",
    ],
  },
  {
    id: "outline-seven-tables-journey",
    area: "大纲",
    priority: "P1",
    spec: "e2e/specs/80-outline.spec.ts",
    tags: ["@journey", "@area:outline"],
    covers: [
      "project → lane → event 经 novel-outline-* 通道落独立七表（与 novel_* 无关）",
      "novel-outline-load 返回 JSON 字符串（三道结构化克隆的公共子集，jsdom 的 mock 碰不到）",
      "回读断言泳道与事件真在库里 → 书架进大纲工作台 UI 可见事件标题",
    ],
  },
  {
    id: "import-txt-transaction",
    area: "导入",
    priority: "P0",
    spec: "e2e/specs/90-import.spec.ts",
    tags: ["@journey", "@area:import"],
    covers: [
      "原生 showOpenDialog 打桩到真实 TXT → 主进程 fs.readFile 读盘（真文件，非 mock 字节）",
      "ArrayBuffer 过 IPC 克隆 → 渲染层解码拆章 → importBook 单事务写作品+卷+章",
      "回读断言作品与 ≥2 章真落库 → 书架 UI 可见导入作品",
    ],
  },
  {
    id: "snapshot-compress-roundtrip",
    area: "快照",
    priority: "P1",
    spec: "e2e/specs/95-snapshot.spec.ts",
    tags: ["@journey", "@area:snapshot"],
    covers: [
      "createSnapshot 存为版本（正文可能带 codec 压缩，发生在真主进程）",
      "listSnapshots 只回元数据、不含 content（分批回传契约）",
      "snapshotContent 按需取并解压，正文与写入逐字一致",
    ],
  },
  {
    id: "purge-physical-cascade",
    area: "彻底删除",
    priority: "P0",
    spec: "e2e/specs/98-purge.spec.ts",
    tags: ["@journey", "@area:purge"],
    covers: [
      "软删进回收站、从在架列表隐藏（可恢复），与彻底删除是两条不同通道",
      "deleteWork 物理级联：作品/卷/章/实体从库里全消失（变异验证：关实体级联即红）",
      "purge 后再 restoreTrash 返回 false（不可复活）",
    ],
  },

  // ── 第三批：编辑器 8 条（原 PLANNED_SCENARIOS 的 A 批，逐条落绿后搬入）──

  {
    id: "editor-settings-drawer",
    area: "编辑器",
    priority: "P0",
    spec: "e2e/specs/12-editor-typography.spec.ts",
    tags: ["@journey", "@area:editor"],
    covers: [
      "滑块改值 → 真 CSS 落到 CodeMirror 主题与 --nv-* 变量（jsdom 无布局、无 computed style）",
      "novel_editor_settings 真写进 user.db 的 config 表（真 IPC + 真 sqlite，另用 better-sqlite3 直读做双证据）",
      "关进程重开同一 user-data 目录后设置仍生效（持久化闭环，jsdom 无「重启」）",
    ],
  },
  {
    id: "shortcut-matrix",
    area: "编辑器",
    priority: "P0",
    spec: "e2e/specs/14-editor-shortcuts.spec.ts",
    tags: ["@journey", "@area:editor"],
    covers: [
      "Ctrl+S 打出的「已保存」toast 是防抖路径不会产生的信号 → 证明真键盘路由命中了 registry",
      "Esc 分层关闭链按 设定中心 → 排版 → 快照 → 专注 逐层退（真事件冒泡与 defaultPrevented 协同）",
      "F11 专注 / F12 阅读的真实键位与只读语义（contenteditable=false 且整库正文不变）",
    ],
  },
  {
    id: "focus-mode-enter-exit",
    area: "编辑器",
    priority: "P1",
    spec: "e2e/specs/14-editor-shortcuts.spec.ts",
    tags: ["@journey", "@area:editor"],
    covers: [
      "F11 进专注 → 顶栏/状态条 display:none + 左右栏按派生值折叠（编辑器根真实宽度变化）",
      "专注态仍能写并落库",
      "Esc 先关快照再退专注的分层语义（一次只退一层）",
    ],
  },
  {
    id: "chapter-jump-palette",
    area: "编辑器",
    priority: "P1",
    spec: "e2e/specs/15-editor-jump.spec.ts",
    tags: ["@journey", "@area:editor"],
    covers: [
      "Ctrl+P 真键盘开浮层 → 模糊过滤 → Enter 跳章（虚拟列表 + 真 keydown）",
      "跳转后章节树 activeChapterId 驱动的 scrollIntoView 真实滚动（目标行进视口）",
      "跳转章正文经 IPC 回读与 UI 渲染逐字一致",
    ],
  },
  {
    id: "find-replace-panel",
    area: "编辑器",
    priority: "P1",
    spec: "e2e/specs/16-editor-find-replace.spec.ts",
    tags: ["@journey", "@area:editor"],
    covers: [
      "Ctrl+F / Ctrl+H 打开 CodeMirror 原生 DOM 面板（React 树之外，jsdom 里根本不存在）",
      "命中计数与「当前第几处」随光标走的真实口径",
      "替换 / 全部替换后正文经 IPC 逐字回读；Esc 关面板不顺带退专注",
    ],
  },
  {
    id: "sensitive-detection-journey",
    area: "编辑器",
    priority: "P1",
    spec: "e2e/specs/17-editor-sensitive.spec.ts",
    tags: ["@journey", "@area:editor"],
    covers: [
      "手动模式「未扫描=零标注」的口径（装饰层随扫描结果挂载，jsdom 测不到 CodeMirror decoration）",
      "正文红字 / 面板统计 / 状态条角标三处同源",
      "点结果跳正文后命中真在视口内（真实滚动定位），且扫描不改正文与配置",
    ],
  },
  {
    id: "word-count-and-daily-goal",
    area: "编辑器",
    priority: "P1",
    spec: "e2e/specs/18-editor-stats.spec.ts",
    tags: ["@journey", "@area:editor"],
    covers: [
      "键入 → 本章 / 今日新增 / 目标进度条三处同帧更新（真 store 订阅链）",
      "今日净增与主进程 novel-usage-today 的 usage_log 聚合逐字对齐",
      "今日目标改值真落 user.db config",
    ],
  },
  {
    id: "chapter-tree-200-scroll",
    area: "编辑器",
    priority: "P2",
    spec: "e2e/specs/19-editor-tree.spec.ts",
    tags: ["@journey", "@area:editor"],
    covers: [
      "200 章下 Virtuoso 虚拟化只挂可视区（真滚动容器与滚动事件，jsdom 里 Virtuoso 不渲染）",
      "跳章后 scrollIntoView 真把目标行滚进视口",
      "搜索过滤后行数收敛；超长章名被省略号收口不撑宽章节栏",
    ],
  },
  {
    id: "drag-sort-kanban",
    area: "编辑器",
    priority: "P2",
    spec: "e2e/specs/19-editor-tree.spec.ts",
    tags: ["@journey", "@area:editor", "@drag"],
    covers: [
      "dnd-kit PointerSensor（distance:6，无 KeyboardSensor）的真指针手势：分步 pointermove 才拿得到 over",
      "防误触排序确认框先出预览（影响 N 处序号）；点「取消」库里的 sort 一个都不动",
      "确认后 saveChapterOrder 真落库（moveItemBefore 语义），UI 行序随之变化且正文不串行",
    ],
  },

  // ── 第四批：挤压 / 窗口生命周期 / 单本导出 / 自动备份（原 PLANNED_SCENARIOS 的 B 批，逐条落绿后搬入）──

  {
    id: "outline-toolbar-five-tiers",
    area: "大纲",
    priority: "P1",
    spec: "e2e/specs/46-squeeze-other-windows.spec.ts",
    tags: ["@journey", "@area:outline", "@squeeze"],
    covers: [
      "大纲工具栏 1280/1120/1000 三档真实命中（统计文案让位 → 标题 260→160→120px）",
      "960（主窗下限）时 920/860 两档不命中：缩放百分比与分隔线仍可见（档位没被误判）",
      "每档四个动作（搜索 / 事件线轨道 / 一键整理 / 新事件）都可见可用，文档无横向滚动条",
    ],
  },
  {
    id: "relation-window-min-720-squeeze",
    area: "关系图",
    priority: "P1",
    spec: "e2e/specs/46-squeeze-other-windows.spec.ts",
    tags: ["@journey", "@area:relation", "@squeeze"],
    covers: [
      "关系图窗口真缩到 720×600（软件栈的 minWidth/minHeight）：回读真实生效尺寸",
      "≤820 档池子收到 184px 且标题行改竖排；≤960 档画布工具栏的池子提示让位",
      "≤800 档详情卡 236px 且可读；三块都不撑出视口",
      "挤压状态下 graphCommit 仍能写 novel_links（画布没被挤坏）",
    ],
  },
  {
    id: "long-text-squeeze",
    area: "书架",
    priority: "P1",
    spec: "e2e/specs/48-squeeze-longtext.spec.ts",
    tags: ["@journey", "@area:shelf", "@squeeze"],
    covers: [
      "书名 50 字 / 章名 60 字（都是产品上限）在四个宿主全部省略号收口：书架卡 / 编辑器顶栏面包屑 / 章节树行 / 回收站行",
      "收口不等于数据被截断：库里仍是 50/60 字，正文逐字未变",
      "长名行仍可操作：行内删除 → 移入回收站 → 恢复，全链路可点",
    ],
  },
  {
    id: "recycle-bin-row-squeeze",
    area: "数据安全",
    priority: "P2",
    spec: "e2e/specs/48-squeeze-longtext.spec.ts",
    tags: ["@journey", "@area:trash", "@squeeze"],
    covers: [
      "960 宽同时落进 1080 与 980 两个断点：筛选栏换行、搜索框 260→200px",
      "行内动作区改跨整行（grid-column: 1 / -1），按钮不被挤成第二列换行",
      "最窄档下「恢复」仍真的生效：回收站归零、作品回架、正文逐字未变",
    ],
  },
  {
    id: "shelf-work-export",
    area: "书架",
    priority: "P1",
    spec: "e2e/specs/24-shelf-export.spec.ts",
    tags: ["@journey", "@area:shelf"],
    covers: [
      "右键书卡 → 作品操作菜单 → 导出当前作品（真实右键 + 定点浮层）",
      "系统保存框打桩到固定路径：novel-export-file 的 .txt 补全与 utf8 写盘照常执行",
      "落盘内容断言：首行《书名》+ 卷标题 + 章序号 + 正文逐字（buildBookPlainText 那条产线）",
    ],
  },
  {
    id: "ui-path-delete-chapter-volume",
    area: "数据安全",
    priority: "P2",
    spec: "e2e/specs/32-trash-ui-path.spec.ts",
    tags: ["@journey", "@area:trash"],
    covers: [
      "行内「删除章节 X」（常态宽度 0、靠行悬浮展开）与卷头「删除第N卷」（opacity 0）的真实可点性",
      "Popconfirm 描述点名「及其下 N 章」，N 取仍在架口径（已单独删的章不算）",
      "回收站分类计数 作品0/卷1/章节1 与同批语义；恢复后正文逐字完好",
    ],
  },
  {
    id: "tray-hide-restore",
    area: "启动与登录",
    priority: "P2",
    spec: "e2e/specs/05-window-lifecycle.spec.ts",
    tags: ["@journey", "@area:boot"],
    covers: [
      "主窗 close 被拦成 hide()：isVisible()=false 且 isDestroyed()=false（写成 destroy 即红）",
      "隐藏全程进程 pid 不变（不是被重启出来的新进程）",
      "activate（托盘「显示窗口」/ dock 点击的同一条 showPrimaryWindow）后窗口恢复可见，正文逐字未变",
    ],
  },
  {
    id: "auto-backup-timer",
    area: "数据安全",
    priority: "P2",
    spec: "e2e/specs/34-backup-auto.spec.ts",
    tags: ["@journey", "@area:backup"],
    covers: [
      "登录后 4 秒自动落一份 auto-*.zip（真主进程定时器 + user-data 目录里的真文件）",
      "包内 novel.db 是真的 SQLite（文件头校验）+ manifest.json 记下 email/exportedAt/规模",
      "12h 间隔门控：同一轮运行内不出现第二份（若无门控会把十格配额很快刷完）",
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
 * 当前为空 —— 2026-12-10 那次缺口盘点里的 18 条已全部落绿并搬进 `SCENARIOS`
 *（两条挤压面 P0 在 45-squeeze，编辑器 8 条在 12–19，本批 9 条在 46/48/24/32/05/34）。
 * 其中「地图窗口挤压」那一条由需求方剔除：地图功能尚未开发完，不为半个功能写回归。
 *
 * 纪律：新发现的缺口往这里登记，落一条就搬到 `SCENARIOS`。
 * 标记 @squeeze 的是布局挤压面，实现时一律走 resizeWindow 真缩窗（e2e/helpers/window.ts）。
 */
export const PLANNED_SCENARIOS: readonly {
  id: string;
  area: ScenarioArea;
  priority: "P0" | "P1" | "P2";
  why: string;
}[] = [];

/** 按业务面取回归目标；空数组 = 该面没有 E2E 覆盖，要在交付说明里写明 */
export function specsFor(areas: readonly ScenarioArea[]): string[] {
  const wanted = new Set(areas);
  return [...new Set(SCENARIOS.filter((s) => wanted.has(s.area)).map((s) => s.spec))];
}
