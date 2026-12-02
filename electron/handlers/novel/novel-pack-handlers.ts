/**
 * 「行囊」（CharacterPack）语义化 IPC handlers —— 注册外壳
 *
 * P2-14 拆分：本文件只做**域注册汇聚**，实现与 SQL 都在同目录：
 * - load ：面板装载与轻量写（novel-pack-load / protagonist-* / rename / quick-add）
 * - save ：整文档事务保存 + 草稿 / 盘点（novel-pack-save / draft-* / record-list）
 * 共享层：rows（行类型）/ dto（线格式）/ mappers（行→DTO）/ read（快照与兜底播种）。
 *
 * 需求来源：行囊需求稿 v1.5（设计文档已归档；规则以本目录与
 * `shared/components/CharacterPack` 为准）。
 * 边界：SQL 只出现在本目录各文件与 db.ts；不导入 main.ts。
 *
 * 存储：全部落在 **novel.db**（`electron/novel/novel-db.ts`），与宿主库分离。
 * 各域文件的 `dbAll / dbGet / dbRun / getDb` 都是 novel.db 的封装别名 ——
 * 改动时不要从 `core/db.ts` 导入写通道，那会把数据写回宿主库里去。
 */
import { registerNovelPackLoadHandlers } from "./novel-pack-handlers-load";
import { registerNovelPackSaveHandlers } from "./novel-pack-handlers-save";

export function registerNovelPackHandlers(): void {
  registerNovelPackLoadHandlers();
  registerNovelPackSaveHandlers();
}
