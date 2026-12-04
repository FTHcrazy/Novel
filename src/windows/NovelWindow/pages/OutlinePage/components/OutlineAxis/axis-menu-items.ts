/**
 * 右键菜单条目（纯函数，无 React）
 *
 * 从 OutlineAxis 拆出（AGENTS §6.2.2）：菜单条目只是「数据 + 动作回调 → 条目
 * 数组」，与渲染、事件系统无关，独立成模块后可以直接断言条目（哪些场景有
 * 「接回」、占位段为何没有「删除」），不必挂载画布。
 */
import type { MenuEntry } from "./axis-parts";

/** 事件菜单：链内非首段才有「断开 / 接回」（首段前面没有连线） */
export function eventMenuItems(
  chainIndex: number,
  breakBefore: boolean,
  handlers: {
    addAfter: () => void;
    toggleBreak: () => void;
    remove: () => void;
  },
): MenuEntry[] {
  const items: MenuEntry[] = [
    { key: "after", label: "＋ 在此事件后新增", run: handlers.addAfter },
  ];
  if (chainIndex > 0) {
    items.push({
      key: "break",
      label: breakBefore ? "＋ 接回与上一段的连线" : "✂ 断开与上一段的连线",
      run: handlers.toggleBreak,
    });
  }
  items.push({ sep: true });
  // 设计稿 removeEvent：直接删 + toast（不弹二次确认），Ctrl+Z 可整段找回
  items.push({
    key: "del",
    label: "✕ 删除此事件",
    danger: true,
    run: handlers.remove,
  });
  return items;
}

/** 时间段菜单：改名 / 改长度 / 前后新增 / 删除（占位段无删除） */
export function eraMenuItems(
  isPlaceholder: boolean,
  handlers: {
    rename: () => void;
    editLength: () => void;
    addBefore: () => void;
    addAfter: () => void;
    remove: () => void;
  },
): MenuEntry[] {
  const items: MenuEntry[] = [
    { key: "rename", label: "✎ 改名", run: handlers.rename },
    { key: "length", label: "⤢ 改长度…", run: handlers.editLength },
    { sep: true },
    { key: "before", label: "＋ 前方新增时间段", run: handlers.addBefore },
    { key: "after", label: "＋ 后方新增时间段", run: handlers.addAfter },
  ];
  if (!isPlaceholder) {
    items.push({ sep: true });
    items.push({
      key: "del",
      label: "✕ 删除时间段",
      danger: true,
      run: handlers.remove,
    });
  }
  return items;
}

/** 泳道菜单：改名 / 删除（至少保留一条时间线，最后一条的文案要说明原因） */
export function laneMenuItems(
  laneCount: number,
  handlers: { rename: () => void; remove: () => void },
): MenuEntry[] {
  const last = laneCount <= 1;
  return [
    { key: "rename", label: "✎ 改名", run: handlers.rename },
    { sep: true },
    {
      key: "del",
      label: last ? "✕ 删除时间线（至少保留一条）" : "✕ 删除时间线",
      danger: true,
      run: handlers.remove,
    },
  ];
}

/** 画布空白菜单：新增事件 / 时间线 /（纵向才有）时间段 / 一键整理 */
export function canvasMenuItems(
  vertical: boolean,
  handlers: {
    addTrayEvent: () => void;
    addLane: () => void;
    addEra: () => void;
    tidy: () => void;
  },
): MenuEntry[] {
  const items: MenuEntry[] = [
    { key: "ev", label: "＋ 新增事件（进待归类）", run: handlers.addTrayEvent },
    { key: "lane", label: "＋ 新增时间线", run: handlers.addLane },
  ];
  if (vertical) {
    items.push({ key: "era", label: "＋ 新增时间段", run: handlers.addEra });
  }
  items.push({ sep: true });
  items.push({ key: "tidy", label: "✳ 一键整理", run: handlers.tidy });
  return items;
}

/** 时间条空白菜单（横向）：按点击列新增时间段 */
export function stripMenuItems(handlers: { addEra: () => void }): MenuEntry[] {
  return [{ key: "era", label: "＋ 新增时间段", run: handlers.addEra }];
}
