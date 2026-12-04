/**
 * 回收站变更 → 编辑器重载的源码守卫
 *
 * 2026-12-04 实机报障：删除卷 → 回收站恢复后，编辑器里「看不见」恢复的卷。
 * 根因是 NovelPage 常驻挂载（App.tsx 只隐藏不卸载），重开同一本书不重载
 * bundle —— 数据在库里是对的，内存还是删除前的快照。这类「不报错、只是旧」
 * 的断线只能在源码级钉死：主进程广播 + 渲染层监听缺一边，bug 复现。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const HOOK = readFileSync(
  resolve(process.cwd(), "src/windows/NovelWindow/pages/NovelPage/hooks/useTrashBundleReload.ts"),
  "utf8",
)
  .replace(/\r\n/g, "\n");
const SHELL = readFileSync(
  resolve(process.cwd(), "src/windows/NovelWindow/pages/NovelPage/hooks/useNovelPageShell.ts"),
  "utf8",
)
  .replace(/\r\n/g, "\n");

describe("回收站变更 → 编辑器 bundle 重载（守卫）", () => {
  it("监听 trash-changed 与 novel-data-replaced 两种载荷并重载", () => {
    // 回收站恢复 / 彻底删除：主进程广播 novel-work-changed + reason
    expect(HOOK).toContain('api.on("novel-work-changed", handler)');
    expect(HOOK).toContain('payload.reason === "trash-changed"');
    // 整库备份恢复：主进程一直在广播 novel-data-replaced，渲染层必须消费
    // （此前无人监听 —— 整库恢复后编辑器同样是旧的，同一类过期）
    expect(HOOK).toContain('api.on("novel-data-replaced", handler)');
    expect(HOOK).toContain("payload.restoredAt !== undefined");
    // 必须实际接线到页面壳（挂了监听没人用等于没修）
    expect(SHELL).toContain("useTrashBundleReload(reload)");
  });

  it("卸载必须摘干净监听与定时器（preload 的 on/off 按引用配对）", () => {
    expect(HOOK).toContain('api.off("novel-work-changed", handler)');
    expect(HOOK).toContain('api.off("novel-data-replaced", handler)');
    expect(HOOK).toContain("clearTimeout(trashReloadTimerRef.current)");
  });

  it("重载必须走整体 load()，不许做增量补丁", () => {
    // 恢复 / 彻底删除同时动卷表、章表（含 sort 重排）与作品表，
    // 逐表合并等于重写一遍装载；load 的序号守卫防旧响应覆盖新响应
    expect(HOOK).toContain("setTimeout(() => void load(), 150)");
  });
});
