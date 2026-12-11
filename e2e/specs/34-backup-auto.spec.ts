/**
 * 自动备份定时触发（S16，`auto-backup-timer`）。
 *
 * 这条用例验的是「**没人在操作**的时候，数据也安全」：
 * `electron/novel/novel-backup-service.ts:237-249` 在登录后 **4 秒**（
 * `AUTO_BACKUP_DELAY_MS`）把整库打一份到 `user-data/<email-hash>/backups/auto-*.zip`。
 * 它是「用户从来不点备份」时的唯一保险，所以既要证明**它真的会自己跑**，
 * 也要证明它**不会刷屏**（`NOVEL_AUTO_BACKUP_INTERVAL_MS = 12h`，两份之间至少隔半天）。
 *
 * 为什么只能 E2E：
 * - 触发点是主进程的 `setTimeout` + 用户库生命周期回调，jsdom 里根本不存在；
 * - 产物是磁盘上的真 zip，里面必须有**真 SQLite 库文件**（"SQLite format 3" 文件头）。
 *   单测能断言「调了 createAutoBackup」，断言不了「打出来的包能不能恢复」——
 *   而自动备份静默失败过一次（JSZip 3.0 移除同步 generate，见服务层注释 145-148），
 *   正是那种「日志一切正常、包里没东西」的故障。
 *
 * 时间口径：不用 sleep，用 `expect.poll` 的**重试窗口**覆盖 4 秒延迟；
 * 「6 秒内不出现第二份」也做成 poll —— 判据里带上 elapsed，满 6 秒且仍只有 1 份才算通过
 * （若中途冒出第二份，poll 会一路失败到超时）。这样既没有 sleep，也没有空洞的等待。
 */
import fs from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { expect, novelUserDataDir, test } from "../fixtures/electron-app";
import { createWorkWithChapter } from "../helpers/work";

/** 自动备份文件名：auto-YYYYMMDD-HHmmss.zip（novel-safety-utils.ts:184-189） */
const AUTO_NAME = /^auto-\d{8}-\d{6}\.zip$/;

/** 列出该账号备份目录里的自动备份文件名（升序 = 旧的在前） */
function listAutoBackups(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((name) => AUTO_NAME.test(name)).sort();
  } catch {
    return [];
  }
}

test.describe("数据安全 · 自动备份", () => {
  test("@journey @area:backup 登录后自动落一份备份 → 包里有真库 → 12h 间隔不会被反复刷", async ({
    ctx,
    novel,
  }) => {
    // 备份目录 = <user-data>/user-data/<安全前缀>-<sha256 前 16 位>/backups
    // 目录名规则只写一次（夹具的 novelUserDataDir），这里直接复用
    const backupDir = path.join(novelUserDataDir(ctx.userDataDir), "backups");

    await test.step("先写点真实数据（让这份备份有内容可打）", async () => {
      await createWorkWithChapter(novel, `自动备份 ${Date.now().toString().slice(-6)}`, "自动备份用例的正文。");
    });

    /** 起始时刻：下面用它判「6 秒内不该出现第二份」 */
    const startedAt = Date.now();

    await test.step("① 登录 4 秒后自动落一份：轮询等 auto-*.zip 出现", async () => {
      await expect
        .poll(() => listAutoBackups(backupDir).length, {
          message: `登录后应自动生成一份 auto-*.zip（目录 ${backupDir}）`,
          timeout: 40_000,
          intervals: [500, 1000, 2000],
        })
        .toBe(1);
    });

    await test.step("② 包结构：novel.db + manifest.json，且 novel.db 是真 SQLite 文件", async () => {
      const [fileName] = listAutoBackups(backupDir);
      expect(fileName, "应恰好有一份自动备份").toBeTruthy();
      const full = path.join(backupDir, fileName);

      const bytes = fs.readFileSync(full);
      expect(bytes.length, "备份包不应为空").toBeGreaterThan(0);

      // 用 JSZip 读包（读路径走 JSZip 3.x 仍然支持的 loadAsync；写路径是自研 zip writer）
      const zip = await JSZip.loadAsync(bytes);
      const dbEntry = zip.file("novel.db");
      const manifestEntry = zip.file("manifest.json");
      expect(dbEntry, "备份包里必须有 novel.db").toBeTruthy();
      expect(manifestEntry, "备份包里必须有 manifest.json").toBeTruthy();

      const db = await dbEntry!.async("nodebuffer");
      // 恢复通道会拿这个文件头做校验（isLikelySqliteFile）：打出来的是空文件 / 半个文件
      // 就是「看起来备份成功、恢复时把库清空」——这里从字节层面钉死
      expect(
        db.subarray(0, 15).toString("latin1"),
        "包里的 novel.db 必须是真 SQLite（文件头 SQLite format 3）",
      ).toBe("SQLite format 3");
      expect(db.length, "包里的 novel.db 不应是小得可疑的文件").toBeGreaterThan(100);

      const manifest = JSON.parse(await manifestEntry!.async("text")) as {
        app?: string;
        kind?: string;
        exportedAt?: string;
        email?: string;
        counts?: { works?: unknown };
      };
      expect(manifest.app, "清单应标明来自 novel").toBe("novel");
      expect(manifest.email, "清单应记下这是谁的库").toBe(ctx.email);
      expect(manifest.exportedAt, "清单应记下导出时刻").toBeTruthy();
      /*
       * 只断「规模摘要是数字」，不断具体作品数：
       * 备份是登录后 4 秒的**定时快照**，它可能落在建书之前也可能之后 ——
       * 对一个快照断言「必须包含我刚建的书」就是在跟定时器抢时序，
       * 那不是被测逻辑（间隔门控与包结构才是）。
       */
      expect(
        typeof manifest.counts?.works,
        "清单里的规模摘要应是一个数字（counts.works）",
      ).toBe("number");
    });

    await test.step("③ 间隔门控：同一轮运行里不出现第二份（12h 间隔）", async () => {
      /*
       * 这条断言要的是「**一段时间内没有发生**」，而 expect.poll 只会「一直重试到成立」。
       * 所以把 elapsed 也做进判据：满 6 秒 且 仍只有 1 份 → true；
       * 中途冒出第二份就永远不成立，最终在 20 秒超时上红。
       * 没有 sleep：轮询本身就是等待，判据同时表达了「等多久」与「等到了什么」。
       */
      await expect
        .poll(
          () => {
            const count = listAutoBackups(backupDir).length;
            const elapsed = Date.now() - startedAt;
            return elapsed >= 6_000 && count === 1;
          },
          {
            message:
              "自动备份间隔是 12 小时：同一轮运行里不该出现第二份（出现 2 份 = 间隔门控失效，会把十格配额很快刷完）",
            timeout: 20_000,
            intervals: [500, 1000, 1500],
          },
        )
        .toBe(true);
    });
  });
});
