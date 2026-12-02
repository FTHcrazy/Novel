/**
 * 小说编辑器语义化 IPC handlers（需求稿 v0.4 §7 数据层落点）—— 注册外壳
 *
 * P2-14 拆分：本文件只做**域注册汇聚**，各域的 handler 实现与 SQL 都在
 * 同目录的 `novel-handlers-<域>.ts` 里（共享类型与工具在 `novel-handlers-shared.ts`）：
 * - config   ：config 读写 + 写作统计（novel-config-* / novel-usage-*）
 * - editor   ：编辑器全量装载 / 崩溃恢复 / 会话标记 / 快照 / 书内检索
 * - works    ：作品管理（新建 / 封面 / 软删级联 / 正文批量读取）
 * - seed     ：模板书籍播种（一键重置，唯一破坏性清库入口）
 * - chapters ：卷 / 章增改删与排序
 * - entities ：要素 / 关联 / 灵感 / 速记大纲
 * - import   ：TXT / DOCX 导入
 *
 * 边界：SQL 只出现在各域文件与 db.ts；不导入 main.ts；
 * 渲染层通过 preload 暴露的 novel 命名空间调用，禁止裸拼 SQL。
 *
 * 存储：全部落在 **novel.db**（`electron/novel/novel-db.ts`），与宿主库分离。
 */
import { registerNovelChapterHandlers } from "./novel-handlers-chapters";
import { registerNovelConfigHandlers } from "./novel-handlers-config";
import { registerNovelEditorHandlers } from "./novel-handlers-editor";
import { registerNovelEntityHandlers } from "./novel-handlers-entities";
import { registerNovelImportHandlers } from "./novel-handlers-import";
import { registerNovelSeedHandlers } from "./novel-handlers-seed";
import { registerNovelWorkHandlers } from "./novel-handlers-works";

// 设定中心两处直接从这里拿默认常量；会话关闭由 main.ts 调用
export {
  DEFAULT_CATEGORY_COLOR,
  DEFAULT_SUB_PATTERN,
  markNovelSessionClosed,
} from "./novel-handlers-shared";

export function registerNovelHandlers(): void {
  registerNovelConfigHandlers();
  registerNovelEditorHandlers();
  registerNovelWorkHandlers();
  registerNovelSeedHandlers();
  registerNovelChapterHandlers();
  registerNovelEntityHandlers();
  registerNovelImportHandlers();
}
