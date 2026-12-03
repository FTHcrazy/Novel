/**
 * 用户管理 IPC handlers（应用级 authDb）
 *
 * 职责：缓存用户的读取 / 登录写入 / 邮箱更新。
 * 登录/更新成功后切换当前用户数据数据库。
 */
import { ipcMain } from "electron";
import { getAuthDb, switchUserDb } from "../../core/db";

type UserCache = { id: number; email: string };

/** email 基本校验：非空、≤254 字符、无空白、含 @ 与域名点。
 *  目录注入已由 getUserDataDir 的白名单+sha256 防住，这里是数据卫生
 *  （脏 email 会原样进 authDb 与日志，且拼出无意义用户目录）。 */
function assertValidEmail(email: string): void {
  if (!email || email.length > 254 || /\s/.test(email)) {
    throw new Error("邮箱格式无效");
  }
  if (!/^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(email)) {
    throw new Error("邮箱格式无效");
  }
}

/** 读取缓存用户（单一记录，id 固定为 1） */
export function getCachedUser(): UserCache | null {
  const user = getAuthDb()
    .prepare("SELECT id, email FROM user WHERE id = 1 LIMIT 1")
    .get() as UserCache | undefined;
  return user?.email ? user : null;
}

/** 退出登录：清除缓存用户（authDb 单记录）。窗口编排由 main.ts 的 auth-logout 负责 */
export function logoutUser(): void {
  getAuthDb().prepare("DELETE FROM user WHERE id = 1").run();
}

export function registerUserHandlers(): void {
  ipcMain.handle("user-get", () => getCachedUser());

  ipcMain.handle("user-login", (_event, email: string) => {
    const normalizedEmail = typeof email === "string" ? email.trim() : "";
    assertValidEmail(normalizedEmail);
    getAuthDb()
      .prepare(
        "INSERT INTO user (id, email, updated_at) VALUES (1, ?, datetime('now', 'localtime')) ON CONFLICT(id) DO UPDATE SET email = excluded.email, updated_at = datetime('now', 'localtime')",
      )
      .run(normalizedEmail);
    switchUserDb(normalizedEmail);
    return true;
  });

  ipcMain.handle("user-update", (_event, email: string) => {
    const normalizedEmail = typeof email === "string" ? email.trim() : "";
    assertValidEmail(normalizedEmail);
    getAuthDb()
      .prepare(
        "UPDATE user SET email = ?, updated_at = datetime('now', 'localtime') WHERE id = 1",
      )
      .run(normalizedEmail);
    switchUserDb(normalizedEmail);
    return true;
  });
}
