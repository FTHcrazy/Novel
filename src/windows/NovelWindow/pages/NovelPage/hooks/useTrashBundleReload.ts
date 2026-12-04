/**
 * 回收站变更 → 编辑器 bundle 全量重载
 *
 * 2026-12-04 实机报障：删除卷 → 回收站恢复后，编辑器里「看不见」恢复的卷。
 * 根因：NovelPage 常驻挂载（App.tsx 只隐藏不卸载），重开同一本书不重载
 * bundle —— 数据在库里是对的，内存还是删除前的快照。主进程在恢复 /
 * 彻底删除成功后广播 `novel-work-changed`（reason="trash-changed"，见
 * novel-handlers-shared#broadcastTrashChanged），本监听负责接住并重载。
 *
 * 为什么整体 `load()` 而不是增量补丁：恢复 / 彻底删除同时动卷表、章表
 * （含 sort 重排）与作品表，逐表合并等于重写一遍装载；编辑器此刻在回收站
 * 视图后面（hidden），没有正在进行的编辑会话，重载代价与切作品同级。
 *
 * `novel-data-replaced`（整库备份恢复）一并接上：主进程一直在广播它，
 * 渲染层此前无人消费 —— 整库恢复后编辑器同样是旧的，同一类过期。
 *
 * 批量恢复逐条 IPC、每条都会广播 → 用尾随定时器合并成一次重载；
 * `load` 的序号守卫（loadSeqRef）保证旧响应不会覆盖新响应。
 */
import { useEffect, useRef } from "react";

export function useTrashBundleReload(load: () => Promise<void>): void {
  const trashReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const api = window.electronAPI?.windowAPI;
    if (!api) return undefined;
    const handler = (...args: unknown[]): void => {
      const payload = args[0] as
        | { reason?: unknown; restoredAt?: unknown }
        | undefined;
      if (!payload || typeof payload !== "object") return;
      // 只认两种载荷：回收站变更带 `reason: "trash-changed"`；整库恢复带
      // `restoredAt`。links / entities 增量（无这两个字段）在各自的监听里
      // 按字段处理，这里不重载 —— 误重载会顶掉正在编辑的正文基线。
      const isTrashChanged = payload.reason === "trash-changed";
      const isDataReplaced = payload.restoredAt !== undefined;
      if (!isTrashChanged && !isDataReplaced) return;
      if (trashReloadTimerRef.current) clearTimeout(trashReloadTimerRef.current);
      trashReloadTimerRef.current = setTimeout(() => void load(), 150);
    };
    api.on("novel-work-changed", handler);
    api.on("novel-data-replaced", handler);
    return () => {
      api.off("novel-work-changed", handler);
      api.off("novel-data-replaced", handler);
      if (trashReloadTimerRef.current) clearTimeout(trashReloadTimerRef.current);
      trashReloadTimerRef.current = null;
    };
  }, [load]);
}
