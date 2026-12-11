# 计划中 E2E 场景（17 条）实现设计

> 状态：**设计稿（可驱动实现）**。本文件只描述"怎么测"，不含 spec 代码、不含产品代码改动。
> 唯一事实源：`e2e/scenarios.ts` 的 `PLANNED_SCENARIOS`（原 18 条，剔除地图 1 条后为 17 条）。落一条就搬到 `SCENARIOS`。
> 日期：2026-12-10 缺口盘点的落地设计；2026-12-11 按用户决定剔除 `map-window-squeeze`。
>
> **范围变更（2026-12-11）**：`map-window-squeeze` 因地图功能尚未完全开发，经用户确认**不纳入本次实现**，已从 `PLANNED_SCENARIOS` 删除。本文相关段落仅留档，不执行。

---

## 1. 目标与范围

### 1.1 目标

把 `e2e/scenarios.ts` 里登记为「计划中」的场景（原 18 条，剔除地图 1 条后 **17 条**），逐条设计成**能在当前产品代码上真跑通**的 Playwright（`_electron`）用例：

- 每条都必须有 **≥1 层 UI 断言** + **≥1 层真库 / 真文件系统断言**；
- 每条都必须写清「这条旅程证明了什么 jsdom 测不到的事」（`covers`）；
- 每条都必须判定可达性：能跑通的写实现方案，跑不通的写**等价证据**，**禁止用 `test.skip` / `test.fixme` 冒充实现**。

### 1.2 范围

| 在范围内 | 不在范围内 |
|---|---|
| `e2e/specs/*.spec.ts` 新增用例 | 产品代码（`src/**`、`electron/**`）任何改动 |
| `e2e/helpers/*.ts` 扩展 | 现有 17 条已实现用例的重写 |
| `e2e/fixtures/electron-app.ts` 最小扩展（见 §4） | `vitest` 单测 |
| `e2e/scenarios.ts` 的登记搬移（PLANNED → SCENARIOS） | `playwright.config.ts`（`workers:1` 等约束保持不变） |

### 1.3 为什么本任务跳过 PRD

需求已由 `PLANNED_SCENARIOS` 逐条枚举（id / area / priority / why 四要素齐全），**没有待拍板的产品决策**：

- 交互路径、文案、断点值、持久化键全部由现有源码给定，测试只做**观测**，不做发明；
- 唯一需要"产品表态"的一处（拖拽是否接受不稳定用例）已由 `PLANNED_SCENARIOS` 的 `why` 与 AGENTS §6.9 给定口径，本文件在 §6 里落成**等价证据方案**而不是新需求；
- 地图窗口原有一条，因功能未完全开发，2026-12-11 经用户确认整体剔除（见文首范围变更）。

因此跳过 PRD 阶段，直接进设计与任务分解。

---

## 2. 文件计划

### 2.1 新增 spec 文件（13 个）

编号延续现有风格（`00 / 10 / 20 / 30 / 40 / 45 / 50 / 60 / 70 / 80 / 90 / 95 / 98`），按业务面就近插号，**不改动任何现有 spec 文件**（现有文件已按 P0 主线收敛，混入 P1/P2 会让「只跑改动面」的 `--grep` 变得不精确）。

| 新文件 | 承载场景 id | 条数 | 批次 |
|---|---|---|---|
| `e2e/specs/05-window-lifecycle.spec.ts` | `tray-hide-restore` | 1 | B |
| `e2e/specs/12-editor-typography.spec.ts` | `editor-settings-drawer` | 1 | A |
| `e2e/specs/14-editor-shortcuts.spec.ts` | `shortcut-matrix`、`focus-mode-enter-exit` | 2 | A |
| `e2e/specs/15-editor-jump.spec.ts` | `chapter-jump-palette` | 1 | A |
| `e2e/specs/16-editor-find-replace.spec.ts` | `find-replace-panel` | 1 | A |
| `e2e/specs/17-editor-sensitive.spec.ts` | `sensitive-detection-journey` | 1 | A |
| `e2e/specs/18-editor-stats.spec.ts` | `word-count-and-daily-goal` | 1 | A |
| `e2e/specs/19-editor-tree.spec.ts` | `chapter-tree-200-scroll`、`drag-sort-kanban` | 2 | A / B |
| `e2e/specs/24-shelf-export.spec.ts` | `shelf-work-export` | 1 | B |
| `e2e/specs/32-trash-ui-path.spec.ts` | `ui-path-delete-chapter-volume` | 1 | B |
| `e2e/specs/34-backup-auto.spec.ts` | `auto-backup-timer` | 1 | B |
| `e2e/specs/46-squeeze-other-windows.spec.ts` | `outline-toolbar-five-tiers`、`relation-window-min-720-squeeze` | 2 | B |
| `e2e/specs/48-squeeze-longtext.spec.ts` | `long-text-squeeze`、`recycle-bin-row-squeeze` | 2 | B |

合计 **17 条**（地图 1 条已剔除），与剔除后的 `PLANNED_SCENARIOS` 一一对应，无遗漏、无重复。

`19-editor-tree.spec.ts` 横跨两批：`chapter-tree-200-scroll`（A 批第 8 条）与 `drag-sort-kanban`（B 批）。两批都动这个文件，所以**先落 A 批的滚动用例，B 批再追加拖拽用例**（同文件追加不冲突，因为 B 批开工时 A 批已合并）。

### 2.2 helper 扩展（2 个新文件 + 2 处扩展）

| 文件 | 动作 | 内容 |
|---|---|---|
| `e2e/fixtures/electron-app.ts` | **扩展**（唯一被改的既有基础设施） | `LaunchOptions.userDataDir?`（复用目录启动）、`LaunchOptions.signals?`（信号归并）、`relaunchApp(ctx)`（关进程不删目录再重开）、导出 `novelUserDataDir(userDataDir, email)` |
| `e2e/helpers/work.ts` | **扩展** | `addChapters`、`openWorkFromShelf`、`reloadAndOpenWork`、`configGet`、`usageToday`、`chapterContentOf` |
| `e2e/helpers/editor.ts` | **新增** | `openSettingsDrawer`、`sliderSetExtreme`、`readTypography`、`typeInEditor`、`waitSaved`、`openFindPanel`、`readStatusBar` |
| `e2e/helpers/layout.ts` | **新增** | `expectClippedText`、`expectNoBlowout`（超长文本 / 不撑破的统一口径） |
| `e2e/helpers/window.ts` | 不改 | `resizeWindow` / `noHorizontalOverflow` 已够用 |

详细签名见 §4。**不新增 `launch` 实现**：所有 spec 一律 `import { test, expect } from "../fixtures/electron-app"`。

### 2.3 场景注册表变更

`e2e/scenarios.ts`：17 条从 `PLANNED_SCENARIOS` 删除、按 §5 的文案写入 `SCENARIOS`（现有 17 项 → 34 项）。`KNOWN_ISSUES` 预计仍为空（本批没有「已跑绿但靠降级路径」的用例；§6 列的不可达点都是**用等价证据正面断言**，不是绕道）。

---

## 3. 逐场景设计

### 3.0 选择器分级（全批统一口径，先读这一节）

AGENTS §6.10（`AGENTS.md:752`）原文只允许 `getByRole` / `getByTestId` / `getByPlaceholder`，禁止 `.ant-*` / `nth-child` / `text=`。但**现有 14 条已实现用例**已经大量使用应用自有 class（`45-squeeze.spec.ts:136` 的 `.bs-topbar__meta`、`:144` 的 `.bs-topbar__search`、`:157` 的 `.bs-topbar__global-setting`、`:221` 的 `.cpk-dropdown`），说明契约的真实意图是**避开组件库内部结构与位置索引**，而不是禁止一切 class。

本批统一按四级优先，**级别越高越优先，跨级必须在代码注释里写理由**：

| 级别 | 形态 | 说明 |
|---|---|---|
| **T1** | `getByRole` / `getByTestId` / `getByPlaceholder` / `getByLabel` | 默认。可访问名/占位符由产品语义给定，重构不易碎 |
| **T2** | 应用自有数据属性：`[data-tour-target]`、`[data-drawer-keep-open]`、`[data-sensitive-word]`、`[data-save-state]` | 应用为自动化/引导显式挂的锚点，语义稳定 |
| **T3** | 应用自有 class：`.nv-*` / `.bs-*` / `.rb-*` / `.ol-*` / `.rel-*` / `.map-*` / `.cpk-*` | 仅在 T1/T2 取不到时用；**必须**在注释里写 `文件:行` 出处 |
| **T4** | 第三方 class（`.cm-*` / `.ant-*`） | **默认禁止**。唯一例外：`.cm-editor` / `.cm-content` 由 CodeMirror 稳定导出，但本批**也不需要**——一律用 `[contenteditable="true"]` 取正文宿主 |
| **禁止** | `nth-child`、`:nth()`、`text=` 引擎、`locator("div")` 之类的结构选择 | 零容忍 |

`getByText(正则)` 归 **T2 的弱形态**：只允许用于**没有任何 role 的纯文本节点**（状态条文案、面板统计文案），且必须是**唯一匹配**。现有先例：`30-trash.spec.ts:128`、`45-squeeze.spec.ts:201`。

> 三条容易踩的坑（已核对源码）：
> 1. **同名 aria-label 冲突**：章节树的搜索框与跳章面板的搜索框都叫 `aria-label="搜索章节"`（`ChapterTree/index.tsx:652`、`ChapterJumpPalette/index.tsx:91`）。取跳章面板的输入框必须 `dialog.getByRole("textbox", { name: "搜索章节" })` 作用域化。
> 2. **antd 两字按钮的间距是 CSS `letter-spacing` 不是文本空格**（antd 6.x），所以 `getByRole("button", { name: "恢复" })` / `"关闭"` 都能精确命中；但**四字以上**按钮（"移入回收站"、"确认调整"）同样正常。
> 3. **antd `Slider` 的手柄没有 `aria-label`**（`SettingsDrawer/index.tsx:126-162` 只给了 `<label>字号</label>` 兄弟节点，没有 `aria-labelledby`），所以四个滑块无法用可访问名区分 —— 必须用 T3 行容器 `.nv-setting__row` 作用域 + `getByRole("slider")`。

---

### S01 · `editor-settings-drawer`（编辑器 · P0）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/12-editor-typography.spec.ts` |
| **用例标题** | `@journey @area:editor 排版抽屉：滑块改字号/行距/段间距/缩进 → 正文 CSS 立即生效 → 重启后仍生效` |
| **造数据** | 纯 UI：`createWorkWithChapter(novel, \`排版验证 ${stamp}\`, "排版正文。")` |
| **前置** | 进入编辑器（建书后即在此） |

**操作步骤**

1. `openSettingsDrawer(novel)`：点顶栏 `getByRole("button", { name: "排版与偏好" })`（`NovelTopBar/index.tsx:417`，带 `data-drawer-keep-open="settings"`），等抽屉可见。
   - 抽屉根是 `<aside class="nv-setting">`，收起态 `visibility: hidden`（`SettingsDrawer/index.scss:19-33`），所以 `toBeVisible()` 就是可靠的「已打开」判据；定位：`getByRole("complementary").filter({ hasText: "排版与偏好" })`（T1 + 文本过滤，页面上另一个 `<aside>` 是右栏 `.nv-panel`，靠标题文案区分）。
2. 字号：`sliderIn(drawer, "字号").press("End")` → 直接到 `SETTINGS_RANGE.fontSize.max = 32`（`novel-config.ts:133`；键盘语义见 `@rc-component/slider/es/Handles/Handle.js:58-98`，`End` = max、`ArrowRight` = +1 step）。
3. 行距：`sliderIn(drawer, "行距").press("End")` → 2.4（`novel-config.ts:134`）。
4. 段间距：`sliderIn(drawer, "段间距").press("End")` → 1.6（`:135`）。
5. 首行缩进：`drawer.getByRole("switch")` 第一颗（`SettingsDrawer/index.tsx:166` 的 `Switch`，`checked={settings.indent}`，默认 `true` → `DEFAULT_SETTINGS.indent`，`novel-config.ts:102`）点一下 → 关闭。

**UI 断言（3 层，逐层都是"真 CSS 应用"）**

- 正文宿主字号：`getComputedStyle(editorContentEditable).fontSize === "32px"`。
  > 依据：`buildTheme()` 把 `fontSize` 写进 `EditorView.theme` 的 `&` 选择器（`EditorPane/index.tsx:228-236`），`.cm-editor` 上的 `font-size` 由 `.cm-content`（即 `[contenteditable="true"]`）继承。**不用** `.cm-editor` 选择器（T4），用已有的 `[contenteditable="true"]`。
- 行距：`parseFloat(getComputedStyle(el).lineHeight)` ≈ `32 * 2.4`（容差 ±2px）。依据 `.cm-content { lineHeight: String(settings.lineHeight) }`（`EditorPane/index.tsx:240-243`）。
- 段落间距 / 缩进：`.nv-editor` 根的内联自定义属性 —— `--nv-paragraph-spacing: "1.6em"`、`--nv-indent: "0"`（`EditorPane/index.tsx:1183-1192`）。定位：`editor-host` 的祖先 `.nv-editor`（T3，出处同上）。
- 滑块自身的值文案同步：`drawer.locator(".nv-setting__value")` 里出现 `32px` / `2.4` / `1.6em`（`SettingsDrawer/index.tsx:133/145-147/159-161`）。

**落库断言**

- `configGet("novel_editor_settings")`（真实 IPC，`novel-service.ts:104-106` → `novel-config-set` → user.db 的 `config` 表，键名见 `src/shared/novel/constants.ts:14`）解析后：`fontSize === 32`、`lineHeight === 2.4`、`paragraphSpacing === 1.6`、`indent === false`。
- 再用 `better-sqlite3` 直读 `user.db`（路径由新 helper `novelUserDataDir()` 给出，`electron/core/db.ts:79`）核对同一行 —— 双证据，防止「IPC 回读走了缓存」。

**重启后持久化（本场景的核心，必须做）**

6. `const { app, novel: novel2 } = await relaunchApp(ctx)`：`app.exit(0)`（不删 `--user-data-dir`）→ 同目录重新 `launch` → 等 `login` 窗 → `confirmCachedUserLogin` → 等 `novel` 窗。
7. `openWorkFromShelf(novel2, workName)` → 重新进编辑器。
8. 断言字号仍是 `32px`、`--nv-indent` 仍是 `"0"`、抽屉里滑块 `aria-valuenow` 仍是 `32`。
   > 依据：`useNovelEditorState` 挂载时 `fetchEditorSettings()` 恢复（`useNovelEditorState.ts:130-140`），`settingsLoadedRef` 门禁保证默认值不会覆盖已存值（`useNovelEditorState.ts:65-72`）。

**清理**：无（每条用例独立 `mkdtemp` user-data，夹具失败时保留、成功时删除）。重启产生的第二个进程由 `relaunchApp` 把 `ctx.app` 指向新句柄，夹具 teardown 的 `disposeApp` 收的正是新进程。

**已知风险**

- `End` 键要求滑块手柄真的拿到焦点；若 antd 在 `visibility` 过渡期间吞掉焦点，退化为 `slider.focus()` + `press("ArrowRight")` × N。**不接受**用鼠标点轨道（几何位置随窗口宽度漂移）。
- 行距容差断言依赖字体度量，用 ±2px 而不是精确值。

---

### S02 · `shortcut-matrix`（编辑器 · P0）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/14-editor-shortcuts.spec.ts` |
| **用例标题** | `@journey @area:editor 快捷键矩阵：Ctrl+S 立即落盘 / Ctrl+P 开跳章 / Esc 逐层关闭 / F11 专注 / F12 阅读` |
| **造数据** | `createWorkWithChapter`（建书 + 第一章 + 正文），再 `addChapters` 造 3 章备用 |
| **前置** | 焦点在 CodeMirror 正文内（`editor.click()`） |

**操作步骤与断言**

1. **Ctrl+S 立即落盘（最锋利的一条）**
   - 键入一段新文字（**不要**等 `saved`），立刻 `novel.keyboard.press("Control+s")`。
   - UI 断言：轻提示出现 —— `getByRole("status").filter({ hasText: /已保存 · \d{2}:\d{2}/ })` 可见。
     > 依据：`handleSaveNow` 成功后 `showToast("已保存 · HH:MM")`（`useNovelPage.ts:170-178`）；`NovelToast` 根节点 `role="status"`（`components/NovelToast/index.tsx:33`）。**这条 toast 只有 Ctrl+S 会产生**（防抖保存不打 toast），所以它是"快捷键真的被按下并执行"的唯一正面证据。
   - 落库断言：`chapterContent(id)` 立即含刚敲的文字（不等防抖）。
   - **变异验证**：把 `registry.ts` 里 `save` 的 `defaultKeys` 改成 `Mod+Shift+S`（或注释掉 `useNovelShortcuts` 的 `onSave`），本用例必须红在 toast 那一步。
2. **Ctrl+P 开跳章面板 / 再按关闭**
   - `press("Control+p")` → `getByRole("dialog", { name: "章节快速跳转" })` 可见（`ChapterJumpPalette/index.tsx:74`）。
   - 再 `press("Control+p")` → 面板隐藏（`useNovelPage.ts:671` 是 toggle 语义）。
3. **Esc 分层关闭链**
   - 打开「排版与偏好」抽屉（S01 步骤 1）。
   - 打开「更多入口」→ 设定中心：`getByRole("button", { name: "更多入口" })`（`NovelTopBar/index.tsx:435`）→ `getByRole("menuitem", { name: /设定中心/ })`。
   - `press("Escape")` → 设定中心关闭、抽屉**仍开着**（顺序：设定中心 → 排版，`useNovelPage.ts:649-667`）。
   - 再 `press("Escape")` → 抽屉关闭。
4. **F11 专注模式**（详细断言见 S05，此处只验证键位通）
   - `press("F11")` → `.nv-page.is-focus`（T3，`NovelPage.tsx:391`）出现，`.nv-page__head` 与 `.nv-status` `toBeHidden()`（`NovelPage/index.scss:59-64`）。
   - `press("F11")` → 恢复。
5. **F12 阅读模式**
   - `press("F12")` → `.nv-editor.is-readmode`（`EditorPane/index.tsx:1175-1177`）出现，且正文宿主 `contenteditable` 变为 `"false"`（`buildReadMode` → `EditorView.editable.of(false)`，`EditorPane/index.tsx:221-228`）。
   - 断言此时键入不改变正文（`chapterContent` 不变）——这是"只读真的只读"的数据级证据。
   - `press("F12")` 复原。

**落库断言**：步骤 1 的 `chapterContent`；步骤 5 的前后内容一致。

**清理**：无。**已知风险**

- `Control+s` 在 CodeMirror 内不会被 `defaultKeymap` 吞掉（未绑定），但**焦点必须在窗口内**；若焦点跑到抽屉/面板，`window` 级 keydown 仍会收到（监听在 `window` 上，`useNovelShortcuts.ts:94`），所以不必强求焦点在正文。
- F11 在 Electron 里没有默认全屏菜单项（`novelWin.removeMenu()`，`electron/main.ts:466`），不会被系统吞掉。
- Esc 链第三层（快照）与第四层（专注）已在 S05 覆盖，本用例只做两层，避免同一条用例被两个断言点绑死。

---

### S03 · `chapter-jump-palette`（编辑器 · P1）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/15-editor-jump.spec.ts` |
| **用例标题** | `@journey @area:editor Ctrl+P 模糊搜索章节 → ↑↓ 选中 → Enter 跳转 → 正文与章节树同步定位` |
| **造数据** | `createWorkWithChapter` + `addChapters(novel, workId, volumeId, [{title:"雾港来客"},{title:"夜航船"},{title:"雪线之上"}])`（每章带唯一正文，用于反向证明"真的换了章"），然后 `reloadAndOpenWork(novel, workName)` |
| **前置** | 章节树可见（左栏默认展开；若被自动收起，点 `getByRole("button", { name: "章节栏" })` 展开，`NovelTopBar/index.tsx:376`） |

**操作步骤**

1. `novel.keyboard.press("Control+p")` → 面板出现。
2. `dialog.getByRole("textbox", { name: "搜索章节" }).fill("夜航")` —— **必须**在 `dialog` 作用域内（同名 aria-label 冲突，见 §3.0 坑 1）。
3. `press("ArrowDown")`（可选）→ `press("Enter")`。输入过滤后只剩 1 条时 `Enter` 直接命中（`ChapterJumpPalette/index.tsx:96-110` 的 keydown 分支）。
4. 断言面板关闭。

**UI 断言**

- 编辑器标题按钮的文案含「夜航船」：`getByRole("button", { name: /夜航船/ })`（`EditorPane/index.tsx:1207-1226`，标题是 Button，`title="点击修改章节名称"`）。
- 正文渲染出该章独有正文：`[contenteditable="true"]` `toContainText("夜航船的独有正文")`。
- 章节树定位：`getByRole("treeitem", { selected: true })` 存在且 `toBeInViewport()`。
  > 依据：`ChapterTreeItem` 的 `aria-selected={active}`（`ChapterTreeItem/index.tsx:168/193`），列表滚动由 `activeChapterId` 统一驱动（`ChapterTree/index.tsx:112-118` 的注释与实现）。
- 面板内的结果行也证明过滤生效：`dialog.getByRole("button", { name: /夜航船/ })` 可见（Virtuoso 渲染的行是 `Button`，`ChapterJumpPalette/index.tsx:134-149`）。

**落库断言**

- `configGet("novel_editor_position")`（`STORAGE_KEYS.position`，`constants.ts:16`）在切章防抖后写入 `chapterId`，断言等于「夜航船」的 id。
  > 若该键在跳转路径上不写（源码只在滚动/光标变化时防抖写，`POSITION.debounceMs = 500`，`novel-config.ts:74`），退化为：`editorLoad(false)` 回读 + `chapterContent(targetId)` 逐字比对，并**在注释里说明**为何不用 position 键。**不允许**为此改产品代码。

**清理**：无。**已知风险**：`fill()` 会先清空再输入，面板 `onChange` 里 `setCursor(0)`，`Enter` 命中第 1 条 —— 若模糊匹配把「夜航船」排到第 2 位，`ArrowDown` 一次兜住；用「输入唯一前缀」保证只有 1 条命中（本设计已用「夜航」）。

---

### S04 · `find-replace-panel`（编辑器 · P1）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/16-editor-find-replace.spec.ts` |
| **用例标题** | `@journey @area:editor Ctrl+F 打开查找 → 命中计数 → 下一个 → Ctrl+H 替换 / 全部替换 → 正文落库` |
| **造数据** | `createWorkWithChapter(novel, name, "月光落在檐上，月光也落在井里。")`（「月光」恰好 2 处，含全角标点） |
| **前置** | 焦点在正文（`editor.click()`）——`Mod-f` 绑在 CodeMirror 的 keymap 上（`EditorPane/index.tsx:628`），不在窗口级 |

**选择器（本场景是唯一需要 T3 的地方，理由必须写进注释）**

- 面板根：`getByRole("search", { name: "查找与替换" })`（`find-panel.ts:131-132` 显式设了 `role="search"` + `aria-label`）。
- 查找框：`getByRole("textbox", { name: "查找内容" })`（`find-panel.ts:70`）。
- 替换框：`getByRole("textbox", { name: "替换为" })`（`find-panel.ts:94`）。
- 上一个/下一个/关闭：`getByRole("button", { name: "上一个" / "下一个" / "关闭查找" })`（`:83-88`）。
- 选项开关：`getByRole("button", { name: "区分大小写" / "全字匹配" / "正则表达式" })`（`:74-79`）。
- **计数节点**：`.nv-find__count`（T3，`find-panel.ts:72`）—— 这是唯一没有 role / testid 的节点，且它在 CodeMirror 的 panel 容器里（React 树之外，不能加 testid）。文案格式为 `${当前} / ${总数}` 或 `无结果` / `表达式无效`（`find-panel.ts:503-527`）。

**操作步骤与断言**

1. `press("Control+f")` → 面板可见。
2. `查找内容.fill("月光")` → 计数 `"1 / 2"`（**UI 断言**：命中总数与"当前处"口径同时成立）。
3. 点「下一个」→ 计数 `"2 / 2"`（`activeIndex` 跟着光标走，`find-panel.ts:307-360`）。
4. `press("Control+h")` → 替换行展开（`aria-expanded="true"`，`find-panel.ts:185`），「替换为」可见。
5. `替换为.fill("星光")` → 点「替换」→ 计数变 `"1 / 1"` 或 `"1 / 2"`（只替当前处）；再点「全部替换」→ 计数 `"无结果"`。
6. **落库断言**：等 `editor-save-state = saved`，`chapterContent(id)` 里「月光」出现 0 次、「星光」出现 2 次（逐字比对整段）。
7. 关闭面板：`press("Escape")` → 面板消失（`runScopeHandlers` 语义），且**专注模式未被顺带退出**（`event.defaultPrevented` 保护，`useNovelShortcuts.ts:52/72`）——断言 `.nv-page.is-focus` 不存在。

**清理**：无。**已知风险**

- 「替换当前命中」的目标处依赖光标位置，`"1 / 2"` 时的当前处是第 1 处还是第 2 处由 `activeIndex` 决定；断言只断「总数 -1」这类**不变量**（替换后总数从 2 → 1），不断具体序号。
- `chapterContent` 读取前必须等 `saved`，否则读到防抖前的旧正文。

---

### S05 · `focus-mode-enter-exit`（编辑器 · P1）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/14-editor-shortcuts.spec.ts`（与 S02 同文件，独立 `test()`） |
| **用例标题** | `@journey @area:editor 专注模式：F11 进 → 三栏收拢、正文可写 → Esc 逐层退（先关快照再退专注）` |
| **造数据** | `createWorkWithChapter` |

**操作步骤与断言**

1. `press("F11")` → 进专注。
   - UI：`.nv-page.is-focus` 存在；`.nv-page__head`、`.nv-status` `toBeHidden()`（`NovelPage/index.scss:59-64`）。
   - UI：左栏收拢 —— `.nv-tree` 带 `nv-tree--collapsed`（`ChapterTree/index.tsx:644` 的根 class 由 `collapsed` 派生），右栏 `.nv-panel` 带 `is-collapsed`（`SupportPanel/index.tsx:581`）。
     > 依据：`selectEffectiveLeftOpen/RightOpen` 在 `focusMode` 时返回 false（`useNovelViewStore.ts:292-298`），组件按派生值加折叠 class。
   - **布局证据**：正文宿主 `clientWidth` 明显大于专注前的值（先记录一次基线），证明"左右两栏真的让位"，而不是只换了个 class。
2. 专注态仍可写：键入一段文字 → `data-save-state = saved` → `chapterContent` 含该文字。
3. **Esc 逐层退（关键：不能一步退到底）**
   - 先在专注态下打开历史快照：`press("F11")` 之外没有顶栏入口，所以顺序改为：先退出专注 → 打开快照 → 再进专注 → Esc。
     > 更贴近产品语义的做法：进入专注前打开快照抽屉（顶栏「更多入口」→「历史快照」，`NovelTopBar/index.tsx:245`），再 `F11` 进专注，然后 `press("Escape")` → **只关快照**，`.nv-page.is-focus` 仍在；再 `press("Escape")` → 退出专注。
   - 断言点：第一次 Esc 后 `.nv-snap`（T3，`SnapshotDrawer` 根）隐藏 + `is-focus` 仍在；第二次 Esc 后 `is-focus` 消失 + 顶栏回到可见。
4. 退出后三栏恢复：`.nv-tree` 不再带 `--collapsed`，正文宽度回到基线附近（容差 ±8px）。

**落库断言**：步骤 2 的 `chapterContent`。

**清理**：无。**已知风险**：`F11` 与快照抽屉的 `useDrawerFocusReturn` 有焦点交互；若 Esc 被抽屉内部消费（`defaultPrevented`），`useNovelShortcuts` 会跳过（`useNovelShortcuts.ts:72`），此时第一次 Esc 只关抽屉、第二次才退专注 —— 与设计一致，但**断言次数要按实际链路**，若实测第一次 Esc 就退出专注，说明快照抽屉没吃 Esc，此时把用例改成"两层链"（快照 → 专注）并注明。**以实测链路为准，不硬编码预期**。

---

### S06 · `sensitive-detection-journey`（编辑器 · P1）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/17-editor-sensitive.spec.ts` |
| **用例标题** | `@journey @area:editor 敏感词：手动扫描本章 → 正文红字 + 面板计数 + 状态条角标三处同源 → 点结果跳正文定位` |
| **造数据** | `createWorkWithChapter`，然后用 `addChapters` 造一章正文较长（≥30 行）且**末行**含内置词「色情」的章节，`reloadAndOpenWork` 后点该章进编辑器（**不靠键入**，避免 30 行文本键入耗时） |
| **前置** | 检测机制默认 `manual`（`sensitive/types.ts:138-143`：`DEFAULT_SENSITIVE_CONFIG.mode = "manual"`）—— 这正是本用例要验的口径："没扫描就一个字不标" |

**操作步骤与断言**

1. **扫描前**：正文里**没有**任何 `[data-sensitive-word]` 节点（`expect(host.locator("[data-sensitive-word]")).toHaveCount(0)`）。
   > 依据：手动模式的标注源是"最近一次扫描结果"，无结果时 `ranges = NO_RANGES`（`useSensitiveDetection.ts:140-146`），装饰层不产出（`sensitive-editor.ts:332-336`）。
2. 打开面板：点状态条角标 `getByRole("button", { name: /^敏感/ })`（`StatusBar/index.tsx:131-144`）。
   > 角标点击走 `view.openToolSub("sensitive")`（`NovelPage.tsx:505`），该 action 同时 `rightOpen: true`（`useNovelViewStore.ts:193`），所以右栏会自动展开 —— **不需要**先点「展开面板」。
3. 面板就绪：`getByRole("radiogroup", { name: "检测机制" })` 存在且选中「手动」（`SensitivePanel/index.tsx:271-276` + `NvSegmented` 传 `aria-label`，`NvSegmented/index.tsx:70`；antd Segmented 根 `role="radiogroup"`，`@rc-component/segmented/es/index.js:196`）。
4. 点 `getByRole("button", { name: "扫描本章" })`（`SensitivePanel/index.tsx:279-287`）。
5. **三处同源断言**
   - 正文：`host.locator("[data-sensitive-word='色情']")` count ≥ 1（装饰属性，`sensitive-editor.ts:126-131`）。
   - 面板统计：`.nv-sm__stat` 文案匹配 `/1 处 · 1 词 · 1 章/`（`SensitivePanel/index.tsx:371-377`；T3 + `getByText` 正则，唯一匹配）。
   - 状态条角标：`getByRole("button", { name: /^敏感 1$/ })`（`StatusBar/index.tsx:142`）。
6. 点结果行跳转：`panel.locator(".nv-sm-hit").first().click()`（T3，`SensitivePanel/index.tsx:239-256`，`title="跳到正文中的第一处"`）。
7. **跳转定位断言**：`[data-sensitive-word='色情']` `toBeInViewport()` —— 词在长文末行，能进视口就证明真的滚动定位了（`handleHitJump` → `requestJump({chapterId, from})`，`:224-243`）。

**落库断言**：`configGet("novel_sensitive_config")`（`constants.ts:44`）在 500ms 防抖后仍为 `mode: "manual"`（证明面板没有偷偷改配置）；**并且** `chapterContent(id)` 含「色情」原文（扫描只读，不改正文 —— 这是一条"只读性"证据：若有人把扫描实现成改写正文，这里会红）。

**清理**：无。**已知风险**

- 若把模式改成「自动」：500ms 防抖 + `auto` 的实时高亮（`AUTO_SCAN_DEBOUNCE_MS = 500`，`useSensitiveStore.ts:61`），断言要用 `expect.poll` 吸收，且"扫描前无标注"这条前置不再成立。**本用例固定走手动模式**，自动模式留给后续（不在本次 17 条内）。
- 内置词库是常量（`sensitive/builtin-words.ts`），「色情」在其中（`:18`）；**不要**用用户自建词（会引入额外 IPC 依赖）。

---

### S07 · `word-count-and-daily-goal`（编辑器 · P1）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/18-editor-stats.spec.ts` |
| **用例标题** | `@journey @area:editor 输入 → 本章字数/今日新增实时更新 → 目标进度条 → 与 usage_log 聚合逐字对齐` |
| **造数据** | `createWorkWithChapter`（第一章空正文），目标改成 500（`SETTINGS_RANGE.dailyGoal.min`，`novel-config.ts:136`）后再键入 |
| **前置** | 字数口径默认 `withPunctuation`（`DEFAULT_SETTINGS.wordCountMode`，`novel-config.ts:104`）→ 计数 = **非空白字符数**（`src/shared/novel/word-count.ts:45-53`） |

**操作步骤**

1. 打开排版抽屉 → 今日目标滑块 `press("Home")` → 500（`SETTINGS_RANGE.dailyGoal.min`）。
2. 关闭抽屉（点抽屉「关闭」按钮 `getByRole("button", { name: "关闭" })`，`SettingsDrawer/index.tsx:115`；**注意**：此时页面上「关闭」唯一，因为 WindowHeader 的关闭按钮在 `window-header` 内，也是 `aria-label="关闭"`（`WindowHeader/index.tsx:119`）—— **会撞 strict mode**，必须作用域到抽屉：`drawer.getByRole("button", { name: "关闭" })`）。
3. 键入 `TEXT = "码".repeat(100)`（无空白，期望 100 字）。

**UI 断言**

- 本章：`.nv-status__item` 里含「本章」的那一项文本匹配 `/本章\s*100\s*字/`（T3 + `getByText` 正则；出处 `StatusBar/index.tsx:63-65`）。
- 今日新增：另一项匹配 `/今日新增\s*100\s*字/`（`:71-74`；标签常量 `TODAY_ADDED_LABEL = "今日新增"`，`today-stats.ts:29`）。
- 今日目标：`/今日目标\s*500\s*字/`（`:77-79`）。
- 进度条：`getByRole("progressbar")` 的 `aria-valuenow === 20`（100/500，`calcGoalProgress` = `Math.min(100, Math.round(...))`，`novel-utils.ts:203-206`；`aria-valuenow` 在 `StatusBar/index.tsx:80-86`）。
- 进度条宽度真的变了：`.nv-status__fill` 的 `transform: scaleX(0.2)`（`:87-90`，T3）。

**落库断言**

- 等 `saved`，`usageToday()`（`novel-usage-today`，`electron/handlers/novel/novel-handlers-config.ts:85`）返回 `todayWords === 100`。
  > 这是**净增聚合**：主进程按 `chapter_save` 事件的 `delta` 求和（`novel-handlers-config.ts:85-95`），与状态条同源（`today-stats.ts` 文件头即为此而写）。若渲染层与库不一致，这里立刻红。
- `configGet("novel_editor_settings")` 的 `dailyGoal === 500`。

**清理**：无。**已知风险**：`keyboard.type` 100 个 CJK 字符耗时约 1–2s（`delay: 0`）；CodeMirror 可能把连续输入合并成少数事务，但 `delta` 是按字数差算的（`useNovelEditorStore.ts:305-320`），合并不影响总数。

---

### S08 · `chapter-tree-200-scroll`（编辑器 · P2）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/19-editor-tree.spec.ts` |
| **用例标题** | `@journey @area:editor 200 章：章节树虚拟滚动可用 → 跳章后当前章 scrollIntoView 定位` |
| **造数据** | `createWorkWithChapter` → `addChapters(novel, workId, volumeId, 199 章, title = \`批量章节 ${String(i).padStart(3,"0")}\`)`（走真实 `addChapter` IPC，`30-trash.spec.ts:194-215` 同款）→ `reloadAndOpenWork` |
| **前置** | 左栏展开 |

**操作步骤与断言**

1. **虚拟化生效**：`getByRole("treeitem")` 的 count **远小于 200**（> 0 且 < 60）。依据：`Virtuoso` 只挂可视区 + `overscan={12}`（`ChapterTree/index.tsx:668-720`）。
2. **滚动可用**：在列表上 `hover()` 后 `mouse.wheel(0, 20000)`（滚到底），`expect.poll` 直到出现含「批量章节 199」的行：
   `getByRole("treeitem").filter({ hasText: "批量章节 199" })` 可见且 `toBeInViewport()`。
3. **跳章定位**：`press("Control+p")` → 输入「批量章节 150」→ `Enter`。
   - 断言编辑器标题含「批量章节 150」。
   - 断言 `getByRole("treeitem", { selected: true })` 的文案含「批量章节 150」且 `toBeInViewport()` —— 这就是 `scrollIntoView` 的硬证据（列表滚动由 `activeChapterId` 统一驱动，`ChapterTree/index.tsx:112-118`）。
4. **搜索仍可用**：`getByRole("textbox", { name: "搜索章节" })`（章节树那颗，T1；**不**与跳章面板冲突，因为面板已关）填「批量章节 19」→ 列表只剩 11 行（190–199），断言 count ≤ 11。

**落库断言**：`editorLoad(false)` 回读 `chapters.length === 200`（含初始章），且 `sort` 单调；`chapterContent(第 150 章 id)` 非空（证明正文真的可读，不是空壳行）。

**清理**：无。**已知风险**：`mouse.wheel` 需要指针在列表上（`hover()` 后立即 `wheel`）；Virtuoso 的 `onScroll` 是异步的，全部用 `expect.poll` 吸收，**不 sleep**。

---

### S09 · `drag-sort-kanban`（编辑器 · P2）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/19-editor-tree.spec.ts`（第二个 `test()`） |
| **用例标题** | `@journey @area:editor @drag 章节树鼠标拖拽重排 → 防误触预览 → 确认后 sort 落库` |
| **造数据** | `createWorkWithChapter` + `addChapters` 再造 2 章（同一卷，标题 A/B/C），`reloadAndOpenWork` |
| **前置** | `confirmReorder` 默认 `true`（`novel-config.ts:109`）→ 拖完必然弹「确认调整章节顺序」 |

**为什么只能走鼠标**：`ChapterTree` 只挂了 `PointerSensor`（`activationConstraint.distance = 6`），**没有 `KeyboardSensor`**（`ChapterTree/index.tsx:581-583`）。dnd-kit 的键盘拖拽路径在本组件不存在，所以键盘方案不可行，只能模拟指针。

**操作步骤**

1. 取三行：`rowA = getByRole("treeitem").filter({ hasText: "拖拽章 A" })` 等。
2. 拖拽（显式两步，dnd-kit 需要越过 6px 激活阈值）：
   ```
   await rowA.hover();
   const from = await rowA.boundingBox(); const to = await rowC.boundingBox();
   await mouse.move(from.x + 40, from.y + from.height / 2);
   await mouse.down();
   await mouse.move(from.x + 40, from.y + from.height / 2 + 10, { steps: 4 });   // 越过 6px
   await mouse.move(to.x + 40, to.y + to.height / 2, { steps: 12 });             // 分步到目标
   await mouse.up();
   ```
3. 断言「确认调整章节顺序」弹框出现：`getByRole("dialog")` 内文本匹配 `/确认调整章节顺序/`（`useNovelReorderConfirm.ts:118-121` 给 title；`ReorderConfirmModal/index.tsx:37-56`）。
4. 点 `getByRole("button", { name: "确认调整" })`（`okText`，`:55`）。
5. **落库断言**：`editorLoad(false)` 回读，A 的 `sort` 从 1 变成 3（或按实现语义变化），且三章的 `sort` 仍互不相同；UI 上三行顺序变化（比较 `treeitem` 的 `allTextContents()` 顺序）。
6. **取消路径**（顺带覆盖）：再拖一次，点 `getByRole("button", { name: "取消" })` → `sort` 不变。

**清理**：无。**已知风险（本批最高）**

- Playwright 的指针拖拽对 dnd-kit 不保证一次成功。设计上允许**显式重试**：把步骤 2–3 包成一个 `dragOnce()`，最多尝试 3 次（每次之间用 `expect.poll` 等弹框，超时 3s 再重试），**不允许** `test.skip` 或 `test.fixme`。若 3 次都失败，用例红并输出「拖拽未激活」的明确 message。
- `DragOverlay` 会挂一个跟手浮层（`ChapterTree/index.tsx:721-723`），不参与命中测试，不影响落点。
- 若产品后续给 `ChapterTree` 加 `KeyboardSensor`，本用例应改成键盘路径（更稳），届时删掉重试逻辑。

---

### S10 · `outline-toolbar-five-tiers`（大纲 · P1）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/46-squeeze-other-windows.spec.ts` |
| **用例标题** | `@journey @area:outline @squeeze 大纲工具栏：主窗 960 时 1280/1120/1000 三档全命中、动作仍可达；920/860 不可达（主窗下限 960）` |
| **造数据** | `createWorkWithChapter`（保证有作品）→ 返回书架 → 点 `getByRole("button", { name: "大纲工作台" })`（`ShelfTopBar/index.tsx:118`） |
| **前置** | 进入 outline 视图（`view === "outline"`，`NovelWindow/App.tsx:255-258` 的 badge 可作辅助判据） |

**断点事实（`OutlineToolbar/index.scss:117-150`）**

| 媒体查询 | 生效元素 | 效果 |
|---|---|---|
| `max-width: 1280px` | `.ol-toolbar__meta` | `display: none` |
| `max-width: 1120px` | `.ol-toolbar__title` | `max-width: 160px` |
| `max-width: 1000px` | `.ol-toolbar__title` | `max-width: 120px` |
| `max-width: 920px` | `.ol-toolbar__zoom-reset` | `display: none` |
| `max-width: 860px` | `.ol-toolbar__sep`、`.ol-toolbar__title` | 隐藏 / `max-width: 96px` |

基准值：`.ol-toolbar__title` 的 `max-width: 260px`（`:32-33`）。

**操作步骤与断言**

1. 默认窗 1200×760：断言 `.ol-toolbar__meta` **已隐藏**（1200 ≤ 1280 命中）、`.ol-toolbar__title` 的 computed `max-width` 仍是 `260px`（1120 未命中）。
   > 这已经推翻了 `why` 里"五档"的表述的一半：**默认窗口就已经吃到 1280 档**，1280 与 1120 之间不存在"未降档"的可观测状态（1200 是默认窗，且主窗最小 960 —— 没有 1120–1280 之间的可达窗口）。诚实口径见 §6 第 1 条。
2. `resizeWindow(app, novel, 1120, 700)`：断言 title `max-width === "160px"`、meta 仍隐藏。
3. `resizeWindow(app, novel, 960, 640)`（**主窗下限**，`electron/main.ts:457-458`）：
   - title `max-width === "120px"`（1000 档）；
   - `.ol-toolbar__meta` 仍隐藏（1280 档）；
   - `.ol-toolbar__zoom-reset` **仍可见**（920 档未命中）——`getByRole("button", { name: "重置缩放" })`（`OutlineToolbar/index.tsx:294-296`）；
   - `.ol-toolbar__sep` **仍可见**（860 档未命中）——T3，`:248`；
   - 三个动作仍可达：`返回书架`（`:208`）、`切换大纲`（`:220`）、`缩小画布`/`放大画布`（`:289/306`）全部 `toBeVisible()` + `toBeEnabled()`。
4. 布局不撑破：`noHorizontalOverflow(novel)` 为 `true`。
   > 注意 `.ol-toolbar` 自带 `overflow-x: auto`（`index.scss:112-114`），所以**工具条自己可以横滚**，文档级探针仍应通过；断言口径是"页面不出现横向滚动条"，与 AGENTS §6.10 一致。

**落库断言**：本场景纯布局，落库断言取「大纲页仍可用」的最弱但真实的一条：`window.electronAPI.outline.projectList()`（或 `novel-outline-load` 同源通道）返回的数组长度 ≥ 0 且不抛错 —— 证明窗口缩到下限后 IPC 仍通。**更硬的一条**：在 960 下点「新增大纲」走完建项目 → `projectList()` 里出现该项目名。若该入口在 960 下不可达（需实测），退化为"点击返回书架成功 + 再进大纲仍能看到工具栏"，并在注释里写明。

**清理**：无。**已知风险**

- **920 / 860 两档在当前产品里不可达**（主窗 `minWidth: 960`，`setSize` 会被主进程夹紧，`resizeWindow` 回读 `getSize()` 得到的就是 960）。设计选择：**不假装命中**，而是断言"这两档没有命中"（`zoom-reset` / `sep` 仍可见），把边界写死在注释里。若未来主窗下限下调，这条用例会**自动变成**覆盖 920/860 的前置哨兵（届时断言需要跟着改，会在 review 里被发现）。
- 媒体查询吃的是**视口宽度**，`BrowserWindow.setSize` 会连带改变视口（AGENTS §6.10 已确认 `setViewportSize` 对 Electron 无效，只有 `win.setSize` 能触发降档）。

---

### S11 · `relation-window-min-720-squeeze`（关系图 · P1）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/46-squeeze-other-windows.spec.ts` |
| **用例标题** | `@journey @area:relation @squeeze 关系图窗缩到下限 720×600：要素池降档、画布工具栏收提示、画布与动作仍可用` |
| **造数据** | `createWorkWithChapter` + `seedEntities(novel, workId, ["沈砚","裴照"])`（`helpers/work.ts:71`）→ `novel.reload()` → 重开作品（同 `40-relation.spec.ts:96-118` 的理由：`novel-entity-save` 不广播） |
| **前置** | 右栏可能折叠 → 先 `getByRole("button", { name: /展开面板/ })`；再 `getByRole("button", { name: "工具" })` → `getByRole("button", { name: /人物关系网络/ })`（`40-relation.spec.ts:124-131` 同款） |

**断点事实**

| 媒体查询 | 元素 | 效果 |
|---|---|---|
| `max-width: 1000px` | `.rel-pool` | `width: 220px`（`EntityPool/index.scss:161-164`） |
| `max-width: 820px` | `.rel-pool` | `width: 184px`（`:167-171`），标题改竖排 |
| `max-width: 960px` | `.rel-canvas__pool-hint` | `display: none`（`RelationCanvas/index.scss:72-90`） |

窗口下限 `minWidth: 720 / minHeight: 600`（`electron/main.ts:963-964`）。

**操作步骤与断言**

1. `const relation = await waitForWindow(app, "relation")`；等池子里出现「沈砚」（首开即绑定，回归哨兵同 40-relation）。
2. 基线（默认宽 ~1000+）：`.rel-pool` 的 computed `width` 是 `268px`（基础值）。
3. `resizeWindow(app, relation, 720, 600)` → 回读 `width === 720`。
4. 降档断言：
   - `.rel-pool` computed `width === "184px"`（820 档，因为 720 ≤ 820）；
   - `.rel-canvas__pool-hint` `toBeHidden()`（960 档）；
   - 池子标题竖排：`.rel-pool__title` 的 `flex-direction === "column"`（T3，`EntityPool/index.scss:170-176`）。
5. 画布仍可用：`.rel-canvas`（T3）可见，`boundingBox().width > 400`；缩放/适应/导出按钮可见可点（`RelationCanvas` 动作区，`rel-canvas__actions`）。
6. 布局不撑破：`noHorizontalOverflow(relation)` 为 `true`。

**落库断言**：在 720 下从关系窗口发一次真实 `graphCommit`（同 `40-relation.spec.ts:150-190` 的通道），断言主进程返回 `ok === true` 且 `editorLoad(false).links` 增加 1 —— 证明"挤到下限仍能写库"。

**清理**：无（关系窗口随 `app.exit(0)` 一起退出）。

**已知风险**：`.rel-pool` 的基线宽度 268px 需要在用例里先实测（若被 `maxWidth` 或 flex 收缩影响，改成断言"缩窗后比缩窗前窄 ≥ 60px + 命中 184px"）。

---

### S12 · `long-text-squeeze`（书架 · P1）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/48-squeeze-longtext.spec.ts` |
| **用例标题** | `@journey @area:shelf @squeeze 超长书名/章名在书架卡、编辑器顶栏、章节树、回收站行不撑破且仍可点` |
| **造数据** | 书名 = 50 个 CJK 字符（`maxLength={50}`，`BookshelfPage.tsx:651`）；章名 = 60 字符（`maxLength={60}`，`ChapterTreeItem/index.tsx:181` / `EditorPane/index.tsx:1197`）。造法：`createWorkWithChapter(novel, LONG_NAME, "正文。")` 建书 → 用 `addChapters` 造一条长章名 → `reloadAndOpenWork` |
| **前置** | 主窗缩到 960×640（`resizeWindow`），因为"超长"要在最窄档才可能撑破 |

**断言口径（统一 helper `expectClippedText`）**

对每个文本宿主断言三件事：

1. **被截断而不是撑开**：`el.scrollWidth > el.clientWidth` **且** computed `text-overflow === "ellipsis"`；
2. **不出视口**：`boundingBox().x + width <= innerWidth + 1`；
3. **文档不横滚**：`noHorizontalOverflow(page) === true`。

四个宿主（全部有 `overflow:hidden; text-overflow:ellipsis; white-space:nowrap`，已核对）：

| 宿主 | 选择器 | 出处 |
|---|---|---|
| 书架卡书名 | `.bs-card__name` | `BookCard/index.scss:210-217` |
| 编辑器顶栏作品名 | `.nv-topbar__work`（antd Select 根） | `NovelTopBar/index.tsx:290` |
| 章节树行标题 | `.nv-chapter__title` | `ChapterTreeItem/index.scss:201-207` |
| 回收站行名 | `.rb-row__name` | `TrashRow/index.scss:61-68` |

**"仍可点"断言（逐处）**

- 书架卡：`getByRole("button", { name: new RegExp(LONG_NAME) })` `toBeVisible()` 且点击后进入编辑器（标题含长章名）。
- 顶栏作品名：点 `.nv-topbar__work` → 下拉 `getByRole("option")` 可见（T1 的 option role），按 Escape 收起。
- 章节树行：`getByRole("treeitem").filter({ hasText: LONG_CHAPTER })` 的 `.nv-chapter__hit` 可点 → 编辑器标题切换。
- 回收站行：先 `trashWork(workId)` 造一条回收站条目 → 书架 → `getByRole("button", { name: /回收站/ })` → `getByRole("button", { name: "恢复" })` `toBeVisible()` + `toBeInViewport()`（**不点**，避免改状态；"可达"由前两条断言 + `toBeEnabled()` 证明）。

**落库断言**：`editorLoad(false).works[0].name.length === 50`、章节 `title.length === 60`（证明测试造的数据真是产品允许的最长值，不是被截断后的 20 字）；`listTrash().items[0].name === LONG_NAME`。

**清理**：无。**已知风险**：`resizeWindow` 到 960 后书架卡片数量与网格列数变化，`.bs-card__name` 的 `clientWidth` 会变小 —— 这正是想要的；但若书架只剩一张卡（单卡撑满一行），`scrollWidth > clientWidth` 可能不成立。对策：造 2 本书（一本长名、一本短名），保证网格多列。

---

### S13 · `recycle-bin-row-squeeze`（数据安全 · P2）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/48-squeeze-longtext.spec.ts`（第二个 `test()`） |
| **用例标题** | `@journey @area:trash @squeeze 回收站 1080/980 两档降级：筛选栏换行、搜索框 200px、行操作区换行且按钮仍可达` |
| **造数据** | `createWorkWithChapter` → 取 workId → `trashWork(workId)`（真实 IPC 造数据，判定在 UI）→ 书架 → 回收站 |
| **前置** | 回收站页（`getByRole("heading", { name: "回收站" })`） |

**断点事实**

| 媒体查询 | 元素 | 效果 |
|---|---|---|
| `max-width: 1080px` | `.rb-page__bar` | `flex-wrap: wrap`；`.rb-page__search` 宽 260 → **200px**（`RecycleBinPage/index.scss:415-431`） |
| `max-width: 980px` | `.rb-row` | 网格列改 `auto auto minmax(0,1fr) auto`；`.rb-row__actions` 跨整行（`grid-column: 1 / -1`）+ 右对齐（`TrashRow/index.scss:154-163`） |

**操作步骤与断言**

1. 默认 1200：`.rb-page__search` computed `width === "260px"`（`RecycleBinPage/index.scss:190-193`）；`.rb-row__actions` 与 `.rb-row__name` **同一行**（actions 的 `top` 与 name 的 `top` 差 < 8px）。
2. `resizeWindow(app, novel, 1080, 700)`：`.rb-page__search` `width === "200px"`。
3. `resizeWindow(app, novel, 960, 640)`（两档同时命中）：
   - `.rb-page__search` 仍 `200px`；
   - `.rb-row__actions` **换到下一行**：`actions.boundingBox().y >= name.boundingBox().y + name.boundingBox().height - 2`；
   - 两颗按钮仍可达：`getByRole("button", { name: "恢复" })` 与 `getByRole("button", { name: "彻底删除" })` 均 `toBeVisible()` + `toBeInViewport()` + `toBeEnabled()`。
4. 布局不撑破：`noHorizontalOverflow(novel) === true`。

**落库断言**：`listTrash()` 仍返回 1 条 work 条目（缩窗不改数据）；点「恢复」后 `listTrash().items.length === 0` 且 `editorLoad(false).works` 里回来 —— 证明最窄档下按钮不只是"看着在"，动作真的通。

**清理**：无。**已知风险**：`.rb-page__search` 是 antd `Input` 的 affix wrapper（className 落在 `<span class="ant-input-affix-wrapper rb-page__search">` 上），与 `45-squeeze.spec.ts:144` 断言 `.bs-topbar__search` 宽 156px 完全同构，口径已验证可行。

---

### S14 · `shelf-work-export`（书架 · P1）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/24-shelf-export.spec.ts` |
| **用例标题** | `@journey @area:shelf 书卡右键 → 导出当前作品 → 原生保存框打桩 → 落盘 TXT 内容含书名/章名/正文` |
| **造数据** | `createWorkWithChapter(novel, \`导出验证 ${stamp}\`, BODY)` → 返回书架 |
| **前置** | `stubFileDialogs(app, { savePath })`，`savePath` 放在 `ctx.userDataDir` 之外的临时目录（`fs.mkdtempSync(path.join(os.tmpdir(), "novel-e2e-export-"))`），避免与夹具清理耦合 |

**操作步骤**

1. 右键书卡：`getByRole("button", { name: new RegExp(workName) }).click({ button: "right" })`
   > 依据：`BookCard` 的 `onContextMenu` 上报坐标（`BookCard/index.tsx:52/130/154`），菜单按坐标定位（`BookWorkMenu/index.tsx:68-72`）。
2. 菜单出现：`getByRole("menu", { name: /作品操作/ })`（`BookWorkMenu/index.tsx:98-101`，`aria-label=《${name}》作品操作`）。
3. 点 `getByRole("menuitem", { name: "导出当前作品" })`（`:141-148`）。
4. 等 toast：`getByRole("status").filter({ hasText: /已导出/ })`（`useShelfWorkActions.ts:196`）。

**UI 断言**：上述菜单 + toast；并断言菜单已收起（`getByRole("menu")` count 0）。

**文件系统断言（本场景的核心）**

- `fs.existsSync(savePath)` 为 true、`statSync(savePath).size > 0`；
- `fs.readFileSync(savePath, "utf8")` 同时含：书名、章标题（按本书序号规则渲染，默认「第一章」+ 章名，`applyWorkNumbering` + `buildBookPlainText`，`useShelfWorkActions.ts:184-191`）、正文 `BODY` 逐字；
- 首行缩进：默认 `paragraphIndent !== false`，正文段落前应有全角空格（`buildBookPlainText` 的 `paragraphIndent` 分支）—— 只断"含 BODY"，缩进断不断都可（避免与排版规则耦合）。

**落库断言**：`editorLoad(false)` 里作品名与章标题仍与文件内容一致（证明导出没有改动库，只是读）。

**清理**：`fs.rmSync(exportDir, { recursive: true, force: true })`（放 `test.afterEach` 或 `finally`）。

**已知风险**

- `stubFileDialogs` 打桩的是主进程 `dialog` 单例（`fixtures/electron-app.ts:404-426`），对 `novel-export-file` 完全有效（handler 用的就是 `dialog.showSaveDialog`，`novel-handlers-import.ts:168-172`）。
- 若文件名含 `:`/`/` 等非法字符会被主进程消毒（`novel-handlers-import.ts:158`）；本用例书名用中文 + 数字，不触发。
- `savePath` 的扩展名必须是 `.txt`（handler 会按 `ext` 拼默认名，但最终以 `filePath` 为准写盘，`novel-handlers-import.ts:173`）。

---

### S15 · `ui-path-delete-chapter-volume`（数据安全 · P2）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/32-trash-ui-path.spec.ts` |
| **用例标题** | `@journey @area:trash 真实 UI 删章 / 删卷：行内删除按钮 → 确认浮层 → 移入回收站 → 回收站条目与库里 deleted_at 一致` |
| **造数据** | `createWorkWithChapter` + `addChapters` 再造 2 章（同卷） |
| **前置** | 编辑器 + 左栏章节树展开 |

**操作步骤（全部真实 UI，不用 IPC 造删除）**

1. **删章**：`getByRole("button", { name: \`删除章节 ${title}\` }).click()`（`ChapterTreeItem/index.tsx:286`，`aria-label=删除章节 ${chapter.title}`）。
2. 确认浮层：`getByRole("tooltip")`（antd Popconfirm 浮层）内 `getByRole("button", { name: "移入回收站" })`（`okText`，`ChapterTree/index.tsx:405`）；文案断言：浮层含「将移入回收站，可在书架「回收站」里恢复」（`:404`）。
3. **删卷**：`getByRole("button", { name: /^删除第一卷$/ }).click()`（`VolumeNode/index.tsx:192`，`aria-label=删除${displayName}`，默认 displayName「第一卷」）。
4. 浮层断言含「及其下 N 章将移入回收站」（`ChapterTree/index.tsx:388-396`）→ 点「移入回收站」。

**UI 断言**：两步的确认浮层文案（级联章数写进 description 是本产品的一个易碎点，值得钉住）；删完后章节树里那两章消失、卷消失。

**落库断言**

- `listTrash().items`：恰好 1 条 `kind === "chapter"`（先单独删的那一章）+ 1 条 `kind === "volume"`（卷条目），且**卷条目的 `chapters` 计数 = 随卷走的章数**（同批语义，与 `30-trash.spec.ts:236-244` 同口径）；
- `editorLoad(false)`：被删章不在架、卷不在架；
- **回归价值**：这条用例证明"UI 路径与 IPC 路径落到同一套软删语义"，而 `30-trash` 只证明了 IPC 侧。

**清理**：无。**已知风险**

- 章节树是虚拟列表，行内删除按钮只在**可视行**存在；用 `getByRole("treeitem").filter({ hasText: title })` 先定位行再找按钮，避免行未挂载。
- 「删除第一卷」的卷名取决于序号规则（默认 `numberStyle: "chinese"` + `volumeSuffix: "卷"` → 「第一卷」）。若改名/改后缀，正则要跟着；用 `/^删除第.卷$/` 更稳。
- Popconfirm 的 `role`：antd 浮层根节点带 `role="tooltip"`（`ChapterTree/index.test.tsx:290` 对 `nv-tree__title-tip` 的断言是另一处，但 antd Popconfirm 用的是 rc-tooltip，同样 `role="tooltip"`）。**实现时先实测**：若取不到 `role="tooltip"`，退化为"直接按 okText 按钮名定位"（页面上此时只有一个「移入回收站」按钮），并在注释里写明。

---

### S16 · `tray-hide-restore`（启动与登录 · P2）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/05-window-lifecycle.spec.ts` |
| **用例标题** | `@journey @area:boot 主窗关闭 = 隐藏到托盘（进程不退）→ 托盘恢复显示 → 数据仍在` |
| **造数据** | `createWorkWithChapter` → 点 `getByRole("button", { name: "返回书架" })`（**必须在书架**：编辑器有未保存草稿时会触发关窗守卫，见风险） |

**操作步骤与断言**

1. 记录 `const before = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => ({ url: w.webContents.getURL(), visible: w.isVisible(), destroyed: w.isDestroyed() })))`。
2. 点自绘标题栏的关闭按钮：`getByRole("button", { name: "关闭" })`（`WindowHeader/index.tsx:119`）。
   > 该按钮发 `window-control` → 主进程 `win.close()`（`electron/main.ts:1510-1535`），与操作系统标题栏关闭走**同一个 `BrowserWindow` 'close' 事件**。
3. 断言"隐藏而非销毁"：
   - `app.evaluate` 回读：novel 窗口 `visible === false` **且** `destroyed === false`；
   - `app.windows()` 里仍能按 `RENDERER_PATH.novel` 找到该 page（窗口没销毁）；
   - `app.evaluate(({app}) => app.getVersion())` 仍能返回 → 主进程存活（**进程未退**，这是托盘语义的核心）。
   > 依据：`novelWin.on("close")` 里 `preventDefault()` + `hide()`（`electron/main.ts:500-505`）。
4. 托盘恢复：`app.evaluate(({ app }) => app.emit("activate"))` → 断言 `visible === true`。
   > 依据：`app.on("activate")` 调 `showPrimaryWindow()`（`electron/main.ts:1615-1622`），而托盘 `tray.on("click")` 也调 `showPrimaryWindow()`（`:1603-1610`）。**两条入口共用同一个函数**，所以"窗口能回到可见"这件事被真实验证；托盘图标本身是原生 UI（不在 Chromium 内），Playwright 无法点击 —— 见 §6 第 3 条。
5. UI 恢复断言：书架标题 `getByRole("heading", { name: "书架" })` 可见；书卡仍在。

**落库断言**：`editorLoad(false)` 里作品仍在、`chapterContent` 与关闭前逐字一致（证明隐藏/恢复没有触发任何数据路径）。

**清理**：无。**已知风险**

- 若关闭时编辑器有未保存草稿，`attachCloseGuard` 会武装，`before-quit` 询问分支可能弹窗（`electron/main.ts:1630-1645`）。**本用例从书架关闭**，草稿已 flush（`createWorkWithChapter` 结束时 `saved`），不触发。
- `app.emit("activate")` 是 Electron 的真实生命周期事件（macOS dock / Windows 任务栏点击都会触发），不是测试后门；但**必须在注释里写清"托盘图标点击无法自动化，这里走共用 showPrimaryWindow 的等价入口"**。
- 隐藏期间 Playwright 的点击会等元素可见；`page.evaluate` 不受影响。恢复后再做 UI 断言。

---

### S17 · `auto-backup-timer`（数据安全 · P2）

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/34-backup-auto.spec.ts` |
| **用例标题** | `@journey @area:backup 登录后 4s 自动备份：auto-*.zip 真落盘 → zip 内含 novel.db → 间隔 12h 内不重复` |
| **造数据** | 不需要建书（自动备份在登录时就跑；造书反而会让断言变复杂，见风险） |
| **前置** | 夹具启动后即完成 `login-confirm`（`fixtures/electron-app.ts:477-479`），`switchUserDb` → `onSwitched` → `scheduleLoginBackup`（`electron/novel/novel-backup-service.ts:239-250`），4s 后 `maybeAutoBackup` |

**操作步骤与断言**

1. **等备份出现（轮询，不 sleep）**：
   ```
   await expect.poll(() => autoBackupList(novel), { timeout: 40_000, intervals: [500, 1000, 2000] })
     .toSatisfy((r) => r.items.length >= 1);
   ```
   `autoBackupList` = `novel.evaluate(() => window.electronAPI.novel.backupAutoList())`（通道 `novel-backup-auto-list`，`novel-safety-handlers.ts:440-450`）。
   > 依据：`AUTO_BACKUP_DELAY_MS = 4_000`（`novel-backup-service.ts:61`）。
2. 断言命名与大小：`items[0].fileName` 匹配 `/^auto-\d{8}-\d{6}\.zip$/`（`novel-safety-utils.ts:186-198`）、`bytes > 0`、`path` 指向 `.../backups/` 目录下（`getAutoBackupDir`，`novel-backup-service.ts:91-93`）。
3. **文件系统断言**：`fs.statSync(item.path).size === item.bytes`；读前 4 字节 === `"PK\x03\x04"`（真 zip，不是空文件）。
4. **内容断言**：用 `jszip`（已在 dependencies，`package.json:40`）打开 zip，断言条目里含 `novel.db`，且 `novel.db` 解压后大小 > 0。
5. **间隔不重复**：再等 6s，断言 `items.length` 仍为 1（`shouldAutoBackup` 的 12h 间隔，`novel-safety-utils.ts:234-242`）。
6. **UI 层证据**（把"用户看得见"接上）：书架 → 数据安全面板 → 自动备份列表里出现同名文件（`DataSafetyModal`）。
   > 若面板里自动备份列表的渲染节点没有 role/testid，退化为断言面板打开成功 + `getByText(fileName)`（唯一匹配，T2 弱形态）。实现时以实测为准，并在注释里标注选择器级别。

**清理**：无（备份落在临时 user-data 目录，随夹具删除）。

**已知风险（必须在交付说明里写清）**

- 只能验**第一份**自动备份：第二份要等 12h（`NOVEL_AUTO_BACKUP_INTERVAL_MS`），E2E 不可等。所以"定时器真的按间隔去重"用步骤 5 的**反向断言**（6s 内不产生第二份）证明。
- 这份备份是在"库里还没有作品"时产生的（4s < 建书耗时），所以**不能**断言备份里含测试作品。若想验"备份包含数据"，只能走 `novel-backup-auto-create`（手动补一份）—— 但那验的是另一条通道，20-backup 已覆盖同类语义，本用例不重复。
- 若 CI 机器极慢导致 4s 定时器与窗口首屏抢资源，40s 轮询窗口足够；失败时报告里能看到 `items.length === 0` 的明确 message。

---

### S18 · `map-window-squeeze`（已剔除，2026-12-11）

> **不纳入本次实现**：地图功能尚未完全开发，经用户确认从 `PLANNED_SCENARIOS` 删除。以下内容仅作留档，工程师不要实现、不要创建地图相关用例。

| 项 | 内容 |
|---|---|
| **目标 spec** | `e2e/specs/46-squeeze-other-windows.spec.ts` |
| **用例标题** | `@journey @area:map @squeeze 地图窗缩到下限 760×520：工具栏/左栏/画布仍可达，无横向溢出` |
| **造数据** | 无需作品（`openMapWindow` 不拦零作品，`useNovelPackBridge.ts:96-100`） |
| **前置（硬性，用例内断言，不 skip）** | ① `dist/src/windows/MapWindow/index.html` 存在（当前产物已确认存在）；② 构建未设 `NOVEL_WITH_MAP=0`（`src/shared/feature-registry.ts:38-43` 默认 `true`）。用例开头 `expect(fs.existsSync(...)).toBe(true)` 并给出 message「需 `pnpm build`（不带 NOVEL_WITH_MAP=0）；本用例依赖地图窗口产物」—— **这是 fail-fast 前置断言，不是 skip** |

**操作步骤**

1. 展开右栏 → `getByRole("button", { name: "工具" })` → `getByRole("button", { name: /架空地图/ })`（`ToolLauncher/index.tsx:150-158`，卡名「架空地图」；被构建裁掉时整张卡不存在，`FEATURES.mapWindow` 分支 `:144-160`）。
2. `const map = await waitForWindow(app, "map")`（`RENDERER_PATH.map`，`fixtures/electron-app.ts:73`）。
3. 等地图壳就绪：`getByRole("button", { name: "选择" })` 可见（`MapToolbar/index.tsx:204`）。
4. `resizeWindow(app, map, 760, 520)` → 回读 `width === 760`（下限，`electron/main.ts:634-635`）。

**UI 断言（下限档仍可用）**

- 三个工具按钮：`选择` / `画区` / `折线`（`MapToolbar/index.tsx:204/214/224`）均 `toBeVisible()` + `toBeEnabled()`；
- 保存状态节点：`getByRole("status")`（`MapToolbar/index.tsx:145-146`，`role="status"` + `aria-label`）存在且 `aria-label` 非空 —— 证明自动保存链路在工作；
- 左栏（素材库 + 图层）可见：`.map-editor__left`（T3，`MapEditorPage/index.tsx:1176`）`toBeVisible()`；
- 画布：`.map-canvas`（T3，`MapCanvas/index.tsx:2509`）`toBeVisible()` 且 `boundingBox().width > 300 && height > 200`；
- 布局不撑破：`noHorizontalOverflow(map) === true`。

**落库 / 文件系统断言**

- 点 `getByRole("button", { name: "导出" })`（`MapToolbar` 的导出动作）配合 `stubFileDialogs(app, { savePath })` → 断言 PNG 落盘且前 8 字节是 PNG 魔数 `\x89PNG\r\n\x1a\n`。
  > 依据：地图导出走**二进制**通道（`MapWindow/pages/MapEditorPage/export.ts` 文件头明确说不能复用文本通道），所以这条同时验证了"缩到下限还能导出"和"二进制通道没坏"。
  > 若 760 宽下导出按钮被收进下拉（需实测），退化为：断言 `map.db` 里文档行存在（`map-doc-*` 通道回读），并在注释里写明为何换了口径。

**清理**：`fs.rmSync(exportPath)`。

**已知风险**

- 地图画布是 pixi.js + WebGL；夹具默认 `--disable-gpu`（`fixtures/electron-app.ts:244`）。`--disable-gpu` 下 Chromium 仍提供软件 WebGL，画布应能初始化；若 `texturesReady` 一直为 false（`.map-canvas__loading` 常驻），**不影响**上述断言（都不断贴图就绪）。
- `why` 里"及其降档"在产品里**不存在**：`src/windows/MapWindow/**` 全文无 `@media` / `@container`（已 grep 确认，只有两处 `max-width` 是元素自身宽度限制）。所以本用例**不假装降档**，只验"下限可用性"。见 §6 第 2 条。
- 该面用户在 `why` 里标注"暂缓"。设计上仍给出可跑方案（P2、排在最后），若主理人决定本批不做，直接不实现即可，不影响其余 17 条。

---

## 4. 共享 helper 扩展设计

### 4.1 `e2e/fixtures/electron-app.ts`（唯一被改的既有基础设施）

```ts
export interface LaunchOptions {
  seedUser?: boolean;
  email?: string;
  software?: boolean;
  /** 复用已有 user-data 目录（重启验证用）：传了就跳过 mkdtemp 与引导预置的重复创建 */
  userDataDir?: string;
  /** 把新进程的渲染层信号并入既有集合（重启后仍能收集 pageerror） */
  signals?: RendererSignals;
}

/** 重启：退出当前进程（不删目录）→ 同目录重开 → 走完登录确认 → 返回新句柄 */
export async function relaunchApp(
  ctx: LaunchContext,
): Promise<{ app: ElectronApplication; novel: Page; signals: RendererSignals }>;

/** 该用户的库目录（user.db / novel.db / backups/ 都在这层） */
export function novelUserDataDir(userDataDir: string, email?: string): string;
```

- `launchApp` 内部把 `const userDataDir = options.userDataDir ?? fs.mkdtempSync(...)`，`markGuideDone` 保持幂等 upsert（`seedNovelConfig` 已是 `ON CONFLICT DO UPDATE`，`fixtures/electron-app.ts:365-369`），**不新增任何测试后门**。
- `relaunchApp` 必须**把 `ctx.app` 改指新进程**（`LaunchContext` 的字段可写），这样夹具 teardown 的 `disposeApp(context, failed)` 收的是最后一个进程 —— 否则会留下孤儿进程 + 提前删目录。
- `novelUserDataDir` 复用现有 `seedNovelConfig` 里的 email 消毒 + sha256 前 16 位规则（`fixtures/electron-app.ts:339-352`），**两处必须共用同一个函数**，避免规则漂移（该函数当前是私有实现，抽出来即可）。

### 4.2 `e2e/helpers/work.ts` 扩展

```ts
export interface SeedChapter { title: string; content?: string; volumeId?: string }

/** 批量造章（真实 addChapter IPC）；返回 id 数组。title 必须唯一（调用方带时间戳/序号） */
export function addChapters(page: Page, workId: string, volumeId: string, items: SeedChapter[]): Promise<string[]>;

/** 从书架点开指定作品并等正文宿主就绪（不负责 reload） */
export function openWorkFromShelf(page: Page, workName: string): Promise<void>;

/** 造完数据后必须整体 reload 才能让主窗口看见（编辑器常驻挂载，不重拉 bundle） */
export function reloadAndOpenWork(page: Page, workName: string): Promise<void>;

/** config 表回读（novel_editor_settings / novel_sensitive_config …） */
export function configGet(page: Page, key: string): Promise<string | null>;

/** 今日聚合（novel-usage-today） */
export function usageToday(page: Page): Promise<{ todayWords: number; saveCount: number; streakDays: number }>;

/** 单章正文回读 */
export function chapterContentOf(page: Page, chapterId: string): Promise<string | null>;
```

`reloadAndOpenWork` 的语义抄 `40-relation.spec.ts:96-118`（reload → 等书卡 → 点开 → 等正文宿主），**必须**在注释里保留"为什么必须 reload"的理由（`novel-entity-save` / `addChapter` 不广播）。

### 4.3 `e2e/helpers/editor.ts`（新）

```ts
export function openSettingsDrawer(page: Page): Promise<Locator>;      // 返回抽屉根，调用方作用域化
export function sliderIn(scope: Locator, label: string): Locator;      // .nv-setting__row[hasText=label] + role=slider
export function setSliderExtreme(slider: Locator, at: "min" | "max"): Promise<void>; // Home / End
export function readTypography(page: Page): Promise<{ fontSize: string; lineHeight: string; indentVar: string; paragraphVar: string }>;
export function typeInEditor(page: Page, text: string, delay?: number): Promise<void>;
export function waitSaved(page: Page): Promise<void>;                  // data-save-state = saved
export function openFindPanel(page: Page, mode: "find" | "replace"): Promise<Locator>; // 需先 click 正文
export function readStatusBar(page: Page): Promise<{ chapter: string; today: string; goal: string; progress: number }>;
```

`readTypography` 的关键实现（避免 T4 选择器）：

```ts
const el = page.getByTestId("editor-host").locator('[contenteditable="true"]');
const root = page.getByTestId("editor-host").locator("xpath=ancestor::*[contains(@class,'nv-editor')][1]");
// fontSize / lineHeight 从 el 的 computed style 取；两个 CSS 变量从 root 的内联 style 取
```

> `xpath=ancestor::*` 属于结构定位，但它是"向上找最近的语义祖先"而不是 nth-child，且**目标 class 是应用自有的 `.nv-editor`**。若评审不接受，替代方案：`page.locator(".nv-editor").filter({ has: page.getByTestId("editor-host") })` —— 同为 T3，但无 xpath。**优先用后者**。

`readStatusBar` 用 `.nv-status__item`（T3，`StatusBar/index.tsx:63/71`）+ `getByRole("progressbar")` 的 `aria-valuenow`。

### 4.4 `e2e/helpers/layout.ts`（新）

```ts
/** 断言文本节点被省略号收口、不出视口、且文档无横向滚动条 */
export function expectClippedText(page: Page, target: Locator, note: string): Promise<void>;

/** 断言一组元素都不出视口 + 文档无横向滚动条（超长文本场景的批量版） */
export function expectNoBlowout(page: Page, targets: Locator[]): Promise<void>;
```

`expectClippedText` 的三条判据见 §3 S12。**不要**在 helper 里 sleep；全部用 `expect.poll`。

---

## 5. 场景注册表变更清单

把下列 17 条从 `PLANNED_SCENARIOS` 删除，逐条按此表写入 `SCENARIOS`（`covers` 只写「jsdom 测不到的证据」，不写"验证了功能正常"这类空话）。

| id | area | priority | spec | tags | covers |
|---|---|---|---|---|---|
| `editor-settings-drawer` | 编辑器 | P0 | `e2e/specs/12-editor-typography.spec.ts` | `@journey @area:editor` | `滑块改值 → 真 CSS 落到 CodeMirror 主题与 --nv-* 变量（jsdom 无布局、无 computed style）`；`novel_editor_settings 真写进 user.db 的 config 表（真 IPC + 真 sqlite）`；`关进程重开同一 user-data 目录后设置仍生效（持久化闭环，jsdom 无"重启"）` |
| `shortcut-matrix` | 编辑器 | P0 | `e2e/specs/14-editor-shortcuts.spec.ts` | `@journey @area:editor` | `Ctrl+S 打出的「已保存」toast 是防抖路径不会产生的信号 → 证明真键盘路由命中了 registry`；`Esc 分层关闭链按 设定中心→排版→快照→专注 逐层退（真事件冒泡与 defaultPrevented 协同）`；`F11 专注 / F12 阅读的真实键位与只读语义（contenteditable=false 且库内容不变）` |
| `chapter-jump-palette` | 编辑器 | P1 | `e2e/specs/15-editor-jump.spec.ts` | `@journey @area:editor` | `Ctrl+P 真键盘开浮层 → 模糊过滤 → Enter 跳章（虚拟列表 + 真 keydown）`；`跳转后章节树 activeChapterId 驱动的 scrollIntoView 真实滚动`；`跳转章正文经 IPC 回读与 UI 渲染一致` |
| `find-replace-panel` | 编辑器 | P1 | `e2e/specs/16-editor-find-replace.spec.ts` | `@journey @area:editor` | `Ctrl+F/Ctrl+H 打开 CodeMirror 原生 DOM 面板（React 树之外，jsdom 里根本不存在）`；`命中计数与"当前第几处"随光标走的真实口径`；`替换/全部替换后正文经 IPC 逐字回读` |
| `focus-mode-enter-exit` | 编辑器 | P1 | `e2e/specs/14-editor-shortcuts.spec.ts` | `@journey @area:editor` | `F11 进专注 → 顶栏/状态条 display:none + 左右栏按派生值折叠（真布局宽度变化）`；`专注态仍能写并落库`；`Esc 先关快照再退专注的分层语义` |
| `sensitive-detection-journey` | 编辑器 | P1 | `e2e/specs/17-editor-sensitive.spec.ts` | `@journey @area:editor` | `手动模式「未扫描=零标注」的口径（装饰层随扫描结果挂载/卸载，jsdom 测不到 CodeMirror decoration）`；`正文红字 / 面板统计 / 状态条角标三处同源`；`点结果跳正文后命中真在视口内（真实滚动定位）` |
| `word-count-and-daily-goal` | 编辑器 | P1 | `e2e/specs/18-editor-stats.spec.ts` | `@journey @area:editor` | `键入 → 本章/今日新增/目标进度条三处同帧更新（真 store 订阅链）`；`今日净增与主进程 novel-usage-today 的 usage_log 聚合逐字对齐`；`今日目标改值真落 user.db config` |
| `chapter-tree-200-scroll` | 编辑器 | P2 | `e2e/specs/19-editor-tree.spec.ts` | `@journey @area:editor` | `200 章下 Virtuoso 虚拟化只挂可视区（真滚动容器高度/滚动事件，jsdom 里 Virtuoso 不渲染）`；`跳章后 scrollIntoView 真把目标行滚进视口`；`搜索过滤后行数收敛` |
| `drag-sort-kanban` | 编辑器 | P2 | `e2e/specs/19-editor-tree.spec.ts` | `@journey @area:editor @drag` | `dnd-kit PointerSensor（distance 6）的真实指针拖拽激活（无 KeyboardSensor，键盘路径不存在）`；`防误触预览弹框的序号 diff 文案`；`确认后 sort 真落库、取消后不变` |
| `outline-toolbar-five-tiers` | 大纲 | P1 | `e2e/specs/46-squeeze-other-windows.spec.ts` | `@journey @area:outline @squeeze` | `真 win.setSize 触发媒体查询降档（jsdom 永远同一档、setViewportSize 对 Electron 无效）`；`960 下限档 title 收到 120px、meta 隐藏，且 920/860 档未命中`；`降档后四个工具条动作仍可达` |
| `relation-window-min-720-squeeze` | 关系图 | P1 | `e2e/specs/46-squeeze-other-windows.spec.ts` | `@journey @area:relation @squeeze` | `第二个 BrowserWindow 缩到 720 下限后要素池 184px / 画布提示隐藏（真布局宽度）`；`下限档仍能 graphCommit 落库并回读` |
| `long-text-squeeze` | 书架 | P1 | `e2e/specs/48-squeeze-longtext.spec.ts` | `@journey @area:shelf @squeeze` | `产品允许的最长书名(50)/章名(60) 在 960 下限档被省略号收口而不是撑开布局（真 text-overflow 与 scrollWidth）`；`四个宿主仍可点/可展开`；`库里的名字长度未被截断` |
| `recycle-bin-row-squeeze` | 数据安全 | P2 | `e2e/specs/48-squeeze-longtext.spec.ts` | `@journey @area:trash @squeeze` | `1080 档搜索框 260→200px、980 档行操作区跨整行（真网格换行几何）`；`最窄档恢复按钮仍可达且动作真的通（listTrash 归零）` |
| `shelf-work-export` | 书架 | P1 | `e2e/specs/24-shelf-export.spec.ts` | `@journey @area:shelf` | `原生 showSaveDialog 打桩 → 主进程真 writeFile 落盘（Playwright 看不到原生对话框）`；`落盘 TXT 内容与库里的卷章正文逐字一致`；`右键菜单坐标定位浮层可点` |
| `ui-path-delete-chapter-volume` | 数据安全 | P2 | `e2e/specs/32-trash-ui-path.spec.ts` | `@journey @area:trash` | `行内删除按钮 → 共享 Popconfirm → 软删的真实 UI 触发路径（30-trash 只走 IPC）`；`卷条目同批语义与级联章数文案`；`UI 路径与 IPC 路径落到同一套 deleted_at/deleted_batch` |
| `tray-hide-restore` | 启动与登录 | P2 | `e2e/specs/05-window-lifecycle.spec.ts` | `@journey @area:boot` | `主窗 close 被 preventDefault 改为 hide（窗口未销毁、进程存活），这是托盘语义的核心`；`恢复显示走与托盘点击同一个 showPrimaryWindow`；`隐藏/恢复全程数据不变` |
| `auto-backup-timer` | 数据安全 | P2 | `e2e/specs/34-backup-auto.spec.ts` | `@journey @area:backup` | `登录后 4s 定时器真的产出一份 auto-*.zip（真定时器 + 真同步压缩 + 真落盘）`；`zip 内含 novel.db（真压缩包结构）`；`12h 间隔内不重复产出` |

> `map-window-squeeze` 已于 2026-12-11 剔除（地图功能未完全开发），不写入 `SCENARIOS`，也不保留在 `PLANNED_SCENARIOS`。

---

## 6. 不可达 / 降级点清单（逐条，禁止 skip）

| # | 场景 | `why` 里做不到 100% 的部分 | 事实（已核对） | 等价证据方案 |
|---|---|---|---|---|
| 1 | `outline-toolbar-five-tiers` | "五档全命中" | 主窗 `minWidth: 960`（`electron/main.ts:457`）；`920` / `860` 两档的媒体查询在 **≤920 / ≤860** 才命中，产品可达状态永远 ≥960 → **这两档不可达** | 断言 960 下 1280/1120/1000 三档**全命中** + 920/860 **未命中**（`重置缩放` / 分隔符仍可见）。另加一条：默认窗 1200 已吃 1280 档（说明"1280 与 1120 之间"没有可观测状态）。边界写进注释 |
| 2 | ~~`map-window-squeeze`~~ | — | **已剔除（2026-12-11）**：地图功能未完全开发，经用户确认不纳入实现 | 不实现、不登记、不 skip；`PLANNED_SCENARIOS` 删除该条 |
| 3 | `tray-hide-restore` | "托盘恢复" | 托盘图标是**原生** UI（`new Tray(...)`，`electron/main.ts:1586`），不在 Chromium 内，Playwright 既看不到也点不到；`tray` 实例在 `main.ts` 模块作用域，`app.evaluate` 取不到（Electron 无 Tray 枚举 API） | 断言"close → hide（未销毁、进程存活）"（这是托盘语义真正容易坏的一半），恢复走 `app.emit("activate")` → `showPrimaryWindow()`，与 `tray.on("click")` **共用同一个函数**（`:1603-1610` vs `:1615-1622`）。注释写清等价关系 |
| 4 | `auto-backup-timer` | "定时触发等待不现实" | 4s 首份可等；第二份要 12h（`NOVEL_AUTO_BACKUP_INTERVAL_MS`）→ 不可等 | 首份用 `expect.poll`（40s 上限）等出；"间隔去重"用**反向断言**（再等 6s 仍只有 1 份）。不要求备份含测试作品（备份发生在建书之前） |
| 5 | `drag-sort-kanban` | "Playwright 拖拽极不稳定，倾向登记不实现或走键盘路径" | `ChapterTree` **只有** `PointerSensor(distance:6)`，**没有** `KeyboardSensor`（`ChapterTree/index.tsx:581-583`）→ 键盘路径**不存在**；`OutlinePage` 与 `RelationWindow` 里**没有**任何 `DndContext`（已 grep：只有 `CharacterPack/QuickLedger`、`SettingCenter`、`GlobalSettingWindow` 三处）→ "泳道拖拽 / 实体拖拽" 在产品里不存在 | 只实现**章节树鼠标拖拽**（分步 `mouse.move` + 越过 6px 阈值 + 显式最多 3 次重试），断言落到"防误触预览弹框出现 → 确认后 sort 落库"。范围收窄写进 `covers`（不提泳道/实体）。**不允许** skip |
| 6 | `editor-settings-drawer` | "重启后持久化" | 夹具每条用例 `mkdtemp` 一个 user-data（`fixtures/electron-app.ts:216`），**没有**"重开同一目录"的能力 | 扩展夹具：`launchApp({ userDataDir })` + `relaunchApp(ctx)`（§4.1）。这是**新增能力**而不是降级；不做这层就只能退化成"读 config 键"，那证明不了"重启后仍生效" |
| 7 | `find-replace-panel` | "选择器要从该文件核对" | 面板 DOM 在 CodeMirror 的 panel 容器里（React 树之外），**不能**加 `data-testid`；计数节点 `.nv-find__count` 无 role | 面板根 `role="search"` + `aria-label` 已足够（`find-panel.ts:131-132`）；只有计数节点用 T3 `.nv-find__count`，注释写明"该节点在 React 树外，无法加 testid" |
| 8 | `editor-settings-drawer` | 滑块定位 | 四个 `Slider` 无 `aria-label` / `aria-labelledby`（`SettingsDrawer/index.tsx:126-162`） | T3 行容器 `.nv-setting__row`（`hasText` 过滤）+ `getByRole("slider")`；注释写清"产品未给滑块可访问名，无法用 T1" |
| 9 | `long-text-squeeze` | "超长文本" | 书名 `maxLength=50`（`BookshelfPage.tsx:651`）、章名 `maxLength=60`（`ChapterTreeItem/index.tsx:181`）→ "超长" = **产品允许的最长**，不是无限长 | 用 50/60 字造数据，并断言库里长度确实是 50/60（证明没被输入框截断），再断言布局不撑破 |
| 10 | `chapter-jump-palette` | "CodeMirror 滚动定位" | 跳章本身只切 `activeChapterId`，**不写**光标/滚动位置（`POSITION` 键由滚动/光标变化防抖写） | 主证据用"章节树 activeChapterId 驱动的 scrollIntoView + 正文渲染出目标章独有内容"；`novel_editor_position` 只作为**可选**附加断言，取不到就在注释里说明，不改产品代码 |
| 11 | `sensitive-detection-journey` | — | 默认 `mode: "manual"`（`sensitive/types.ts:141`） | 不是降级：手动模式正是"没扫就一个字不标"这条口径的唯一可验形态；自动模式（500ms 防抖）留给后续，不在本次 17 条内 |
| 12 | `ui-path-delete-chapter-volume` | 浮层 role 不确定 | antd Popconfirm 用 rc-tooltip，浮层根一般带 `role="tooltip"`，但本仓没有现成 E2E 先例 | 实现时先实测：能取到 `role="tooltip"` 就作用域化；取不到就直接按 `okText` 按钮名定位（此时页面唯一），注释写明实测结论 |

**结论**：17 条里 **0 条**需要 skip。其余"做不到 100%"的点全部有正面等价证据；其中 2 处（#6 重启、#3 托盘恢复）需要新增夹具能力而不是绕过。地图 1 条已按用户决定剔除。

---

## 7. 实现顺序与依赖（5 个实现单元）

> 批次划分沿用主理人口径：**A = 编辑器 8 条**；**B = 挤压 4 条 + 其余 5 条**（地图 1 条已剔除）。
> 每个单元结束时必须：`pnpm typecheck:e2e` 通过 + 该单元新增用例全绿 + 已实现用例不回归。

### U1 · 基础设施（必须先做，A/B 都依赖）

- **文件**：`e2e/fixtures/electron-app.ts`（扩展）、`e2e/helpers/work.ts`（扩展）、`e2e/helpers/editor.ts`（新）、`e2e/helpers/layout.ts`（新）
- **依赖**：无
- **验收**：
  - `pnpm typecheck:e2e` 0 error；
  - `pnpm build`（E2E 跑 dist 产物）后 `pnpm exec playwright test e2e/specs/00-smoke.spec.ts e2e/specs/10-editor.spec.ts` → **3 passed**（00-smoke 2 条 + 10-editor 1 条；证明夹具扩展没有破坏既有链路）；
  - 新增 helper 各自被至少 1 条 U2/U3/U4 用例真实调用（不留死代码）。

### U2 · A 批：编辑器 8 条

- **文件**：`12-editor-typography`、`14-editor-shortcuts`（2 条）、`15-editor-jump`、`16-editor-find-replace`、`17-editor-sensitive`、`18-editor-stats`、`19-editor-tree`（仅 `chapter-tree-200-scroll`）
- **依赖**：U1
- **验收**：
  - `pnpm exec playwright test e2e/specs/12-editor-typography.spec.ts e2e/specs/14-editor-shortcuts.spec.ts e2e/specs/15-editor-jump.spec.ts e2e/specs/16-editor-find-replace.spec.ts e2e/specs/17-editor-sensitive.spec.ts e2e/specs/18-editor-stats.spec.ts e2e/specs/19-editor-tree.spec.ts --grep-invert @drag` → **8 passed**；
  - 每条用例的"落库断言"在报告里可见（失败时能直接定位到 IPC 回读那一步）；
  - 至少 2 条做过变异验证并在 PR 描述里写结论（建议：`shortcut-matrix` 改 `registry.ts` 的 `save` 键位；`sensitive-detection-journey` 把 `resolveHighlightSource` 的 `manual` 分支改成 `live`）。

### U3 · B 批：挤压 4 条

- **文件**：`46-squeeze-other-windows`（2 条）、`48-squeeze-longtext`（2 条）
- **依赖**：U1（与 U2 无文件冲突，可并行；但 `workers:1`，**跑的时候串行**）
- **验收**：
  - `pnpm exec playwright test e2e/specs/46-squeeze-other-windows.spec.ts e2e/specs/48-squeeze-longtext.spec.ts --grep @squeeze` → **4 passed**；
  - 每条都断言了 `noHorizontalOverflow === true`；
  - 变异验证 1 条：把 `OutlineToolbar/index.scss` 的 `max-width: 1000px` 档删掉，`outline-toolbar-five-tiers` 必须红在 `max-width === "120px"`。
  - 地图窗口相关断言一条都不写（功能未完全开发，已剔除）。

### U4 · B 批：其余 5 条

- **文件**：`05-window-lifecycle`（1）、`24-shelf-export`（1）、`32-trash-ui-path`（1）、`34-backup-auto`（1）、`19-editor-tree`（追加 `drag-sort-kanban`）
- **依赖**：U1（`19-editor-tree` 追加用例依赖 U2 已创建该文件）
- **验收**：
  - 两条命令合计 **5 passed**（`--grep` 是全局过滤，跨文件一起跑会把其它文件里不带该 tag 的用例也滤掉，所以分两次）：
    ```
    pnpm exec playwright test e2e/specs/05-window-lifecycle.spec.ts e2e/specs/24-shelf-export.spec.ts \
      e2e/specs/32-trash-ui-path.spec.ts e2e/specs/34-backup-auto.spec.ts        # 4 passed
    pnpm exec playwright test e2e/specs/19-editor-tree.spec.ts --grep @drag      # 1 passed
    ```
  - `24-shelf-export` 必须真读到文件内容（不是只断 exists）；
  - `34-backup-auto` 必须用 `jszip` 打开包并断言含 `novel.db`；
  - 变异验证 1 条：把 `novelWin.on("close")` 里的 `preventDefault()+hide()` 换成直接 `destroy()`，`tray-hide-restore` 必须红在"destroyed === false"。

### U5 · 注册表搬移 + 全量

- **文件**：`e2e/scenarios.ts`（17 条从 `PLANNED_SCENARIOS` 删除 → 按 §5 写入 `SCENARIOS`）
- **依赖**：U2、U3、U4 全部完成
- **验收**：
  - `pnpm typecheck:e2e` 0 error；
  - `pnpm e2e` → **34 passed**（现有 17 + 新增 17），0 failed、0 skipped；
  - `e2e/.artifacts/last-run.json` 里 `stats.skipped === 0`（**硬性**：不允许 skip 混进交付）；
  - `PLANNED_SCENARIOS` 长度为 0（地图条目已删除，不留"永不实现"的陈旧计划）。

### 依赖图

```
U1 ──┬── U2 ──┐
     ├── U3 ──┼── U5
     └── U4 ──┘        (U4 的 19-editor-tree 追加用例依赖 U2 建过该文件)
```

---

## 8. 给工程师的硬约束

1. **复用夹具，不新写 launch**。所有 spec 只 `import { test, expect, waitForWindow, stubFileDialogs } from "../fixtures/electron-app"`。任何"自己 `_electron.launch`"的写法一律打回（AGENTS §6.10 的十三个坑全部踩过一遍）。
2. **不 sleep**。等待一律 `expect` / `expect.poll`；`await new Promise(r => setTimeout(r, ...))` 出现在 spec 里即打回（唯一的例外是夹具已有的 `disposeApp` 5s 兜底）。
3. **只用 §3.0 的 T1–T4 选择器**。T3 必须带 `文件:行` 注释；`.ant-*` 与 `nth-child` 零容忍；`text=` 引擎零容忍。
4. **每条用例至少一个「真库 / 真文件」断言**：`chapterContent` / `editorLoad` / `listTrash` / `configGet` / `usageToday` / `backupAutoList` 回读，或 `fs.statSync` / `fs.readFileSync` / `jszip` 读包。只断 UI 的用例不算完成。
5. **不许 `test.skip` / `test.fixme` / 占位断言**（`expect(true).toBe(true)`、`expect(x).toBeDefined()` 当主断言）。不可达点按 §6 写等价证据，写不出就**报阻塞**而不是降级。
6. **测试数据必须唯一化**：书名 / 章名 / 项目名带 `Date.now().toString().slice(-6)` 后缀（沿用 `10-editor.spec.ts:21` 的写法）。跨用例共用固定名字会在 `workers:1` 下掩盖污染问题、在将来并行时炸掉。
7. **失败时保留 user-data 由夹具负责**（`fixtures/electron-app.ts:483-485`），spec 里**不要**自己 `fs.rmSync(userDataDir)`；只有用例自己造的导出文件（`savePath`）才由用例清理。
8. **不改产品代码**。本批 17 条全部应在现有产品代码上跑通；若某条必须改产品才能跑，**停下报阻塞**（那意味着发现了一个真实缺陷或设计缺口，需要单独决策，不是偷偷改一行让测试变绿）。
9. **`@squeeze` 用例一律走 `resizeWindow`**（真 `win.setSize`），禁止 `page.setViewportSize`（对 Electron 无效，会静默恒真）。
10. **每个 `test()` 用 `test.step()` 分段**，段名写"用户在做什么"（沿用 `10-editor.spec.ts` / `45-squeeze.spec.ts` 的写法），失败时报告能直接指出卡在哪一步。
11. **变异验证至少 2 条**（U2 一条、U3 或 U4 一条），PR 描述里写：改坏了哪一行、红在哪条断言、改回来之后绿。
12. **落地即搬表**：每实现一条就把它从 `PLANNED_SCENARIOS` 搬到 `SCENARIOS`（不要攒到 U5 一次搬），避免"计划冒充交付"（`scenarios.ts:15-16` 的纪律）。
