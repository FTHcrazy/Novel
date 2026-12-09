/**
 * 待投递消息的出队通道（`window-pending-drain`）
 *
 * preload 装载完成后调用它，把「窗口还不存在时攒下的消息」取走。队列本身在
 * `window-pending.ts`（纯内存、可在 vitest 里直接测），这里只做三件必须接触
 * 真窗口的事：反查窗口名、判断这次请求来自哪个文档、按窗口名取队列。
 *
 * 从 `main.ts` 拆出来的原因只有一个：文件体量天花板（`source-size-guard`）
 * 只降不升 —— 新增的「一次性文档」判据塞回 main 会顶破既有上限。
 *
 * ⚠️ **一次性文档发来的 drain 只回空数组、不许取队列**（2026-12-09 关系图首开
 * 缺陷的根因）：BrowserWindow 新建时会先跑一版 about:blank，preload 在那个空
 * 文档里也会执行一次。那一版请求确实能到主进程 —— 它把队列取走了，但回包随
 * 文档销毁一起丢失，真正装载 `app://` 文档后的那次 drain 只能拿到空数组，
 * 于是界面永远停在「正在等待作品上下文…」，用户得再点一次入口（走 sendTo 直发）
 * 才恢复。判据用 `getURL()`：一次性文档没有地址（空串 / about:）。
 */
import { BrowserWindow, ipcMain } from "electron";
import { log } from "../logger";
import { takePendingMessages, type PendingWindowMessage } from "./window-pending";
import { windowManager } from "./windowManager";

/** 该文档是不是「一次性文档」（新建窗口时的 about:blank） */
export function isTransientDocumentUrl(url: string): boolean {
  return url === "" || url.startsWith("about:");
}

/**
 * 注册出队通道。
 *
 * 返回值给 preload 三种语义，别混：
 * - `null`：主进程还不认识这个窗口（注册晚于 preload 执行）→ preload 稍后重试；
 * - `[]`：认识窗口，但没有可投递的消息（含「这是一次性文档，队列先留着」）；
 * - 非空数组：取走的待投递消息（队列已清）。
 */
export function registerWindowPendingDrainHandler(): void {
  ipcMain.handle(
    "window-pending-drain",
    (event): PendingWindowMessage[] | null => {
      const sender = BrowserWindow.fromWebContents(event.sender);
      const name = sender ? windowManager.getNameOf(sender) : undefined;
      if (!name) return null;

      const url = sender?.webContents.getURL() ?? "";
      if (isTransientDocumentUrl(url)) {
        // 队列必须留着：真正装载的那个文档还要靠它拿到上下文
        log(
          "info",
          "main",
          "window",
          `${name} 窗口的 drain 来自一次性文档（${url || "<空>"}），已忽略并保留队列`,
        );
        return [];
      }

      const list = takePendingMessages(name);
      if (list.length > 0) {
        log("info", "main", "window", `${name} 窗口补投 ${list.length} 条待处理消息`);
      }
      return list;
    },
  );
}
