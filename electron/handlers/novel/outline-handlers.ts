/**
 * 大纲工作台语义化 IPC handlers（spec：docs/spec/outline-plan-spec.md v7.1）—— 注册外壳
 *
 * P2-14 拆分：本文件只做**域注册汇聚**，实现与 SQL 都在同目录
 * （共享类型 / DTO / 归一化在 `outline-handlers-shared.ts`）：
 * - project ：项目列表 / 新建 / 重命名 / 软删 / 彻底删除 / 打开装载
 * - board   ：泳道 / 事件 / 实体 chip / 出场
 * - world   ：区域 / 时代带
 * - link    ：大纲 ↔ 作品（由此创建 / 绑定 / 角色同步 / 章节拍入 / 批量保存）
 *
 * 位置语义（v7.0 铁律）：事件位置 = (lane_id, slot, sort) 唯一决定，
 * 表里**没有任何坐标列**；浮卡坐标只存在 casts.card_x/card_y 上。
 *
 * 边界：SQL 只出现在本目录各文件与 novel-db.ts；不导入 main.ts；
 * 渲染层通过 preload 的 outline 命名空间调用，禁止裸拼 SQL。
 */
import { registerOutlineBoardHandlers } from "./outline-handlers-board";
import { registerOutlineLinkHandlers } from "./outline-handlers-link";
import { registerOutlineProjectHandlers } from "./outline-handlers-project";
import { registerOutlineWorldHandlers } from "./outline-handlers-world";

export function registerOutlineHandlers(): void {
  registerOutlineProjectHandlers();
  registerOutlineBoardHandlers();
  registerOutlineWorldHandlers();
  registerOutlineLinkHandlers();
}
