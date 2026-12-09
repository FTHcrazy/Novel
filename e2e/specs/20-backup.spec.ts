/**
 * S2 · 数据安全：一键备份 → 整库恢复（第二条真旅程）
 *
 * 覆盖的是**风险最高、且现有测试完全碰不到**的一段：
 *   备份导出（WAL checkpoint + 整库打包）→ UI 选包预览 → 确认覆盖
 *   → 主进程关库 / 留底 / 覆盖 / 重开库 → 广播 novel-data-replaced
 *   → 渲染层自刷新 → 数据回到备份那一刻
 *
 * 为什么 jsdom 替代不了：`DataSafetyModal` 的单测只能证明「点了按钮调用了 IPC」。
 * 真正会出事的地方全在主进程：`PRAGMA wal_checkpoint(TRUNCATE)` 有没有跑（不跑就
 * 备份到「少最后几章」的旧镜像）、先 `closeNovelDb()` 再换文件（顺序反了 SQLite 会
 * malformed）、失败能否回滚留底、`switchNovelDb()` 有没有把连接换回来（不换则恢复后
 * 每次写入都落在已被删除的旧文件上）。这些只能在真进程 + 真 sqlite 里验。
 *
 * 断言四层，缺一层都不算过：
 *   ① 落盘层：备份 zip 真的写到了磁盘、且非空
 *   ② UI 层：恢复后书架只剩备份里的作品（恢复前新建的那本必须消失）
 *   ③ 数据层：经真实 IPC 回读，正文与备份前的输入**逐字一致**（证明 WAL 中的
 *      最后一次保存也被打进了包，而不是「看起来恢复了但少了最后一段」）
 *   ④ 安全层：覆盖前确实留下了 `novel.db.before-restore-*` 底档
 */
import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, stubFileDialogs, test } from "../fixtures/electron-app";

const SUFFIX = Date.now().toString().slice(-6);
/** 备份样本：导出时存在于库里，恢复后必须还在 */
const KEPT_WORK = `E2E 备份样本 ${SUFFIX}`;
/** 污染标记：备份之后才建，恢复后必须消失（证明是整库覆盖，不是合并） */
const LOST_WORK = `E2E 恢复应消失 ${SUFFIX}`;
/** 正文：含全角标点，顺带盯编码 / 截断 */
const BODY = "雨停之前他把最后一页写完，把它压在镇纸下面，转身吹熄了灯。";

interface ContentProbe {
  found: boolean;
  chapterCount: number;
  exact: boolean;
}

/** 在 user-data 目录里找恢复留底（`novel.db.before-restore-<时间戳>`） */
function findSafetyCopies(root: string): string[] {
  const hits: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (entry.name.includes(".before-restore-")) hits.push(full);
    }
  };
  walk(root);
  return hits;
}

/** 建书（两步弹框）→ 进编辑器。两本都用同一条真实 UI 路径 */
async function createWork(novel: Page, name: string): Promise<void> {
  await novel.locator('[data-tour-target="shelf-new-work"]').click();
  const dialog = novel.getByRole("dialog");
  await dialog.getByPlaceholder("给这本书起个名字").fill(name);
  await dialog.getByRole("button", { name: "下一步" }).click();
  await dialog.getByRole("button", { name: "创建并开写" }).click();
  await expect(dialog).toBeHidden();
}

test.describe("数据安全 · 备份导出与整库恢复", () => {
  test("@journey @area:backup 写正文 → 导出备份 → 建第二本 → 恢复 → 整库回到备份点", async ({
    ctx,
    novel,
  }) => {
    // 备份包落在临时 user-data 目录里：用例结束随目录一起删，不污染本机
    const backupPath = path.join(ctx.userDataDir, "e2e-backup.zip");

    await test.step("准备数据：建书写正文并等落库", async () => {
      await createWork(novel, KEPT_WORK);
      await novel.getByRole("button", { name: "写下第一章" }).click();

      const body = novel.getByTestId("editor-host").locator('[contenteditable="true"]');
      await expect(body).toBeVisible();
      await body.click();
      await novel.keyboard.type(BODY, { delay: 15 });

      // 先确认已落库再备份：否则「备份里没有这段」到底是 WAL 没 checkpoint
      // 还是根本还没保存，分不清
      await expect(novel.getByTestId("editor-save-state")).toHaveAttribute(
        "data-save-state",
        "saved",
        { timeout: 15_000 },
      );
      await novel.getByRole("button", { name: "返回书架" }).click();
    });

    await test.step("导出备份：数据安全面板 → 立即备份 → 落盘校验", async () => {
      // 导出会弹系统保存框（Playwright 点不到），桩成固定路径
      await stubFileDialogs(ctx.app, { savePath: backupPath });

      await novel.getByRole("button", { name: "备份与恢复" }).click();
      const modal = novel.getByRole("dialog");
      await expect(modal).toBeVisible();
      await modal.getByRole("button", { name: "立即备份" }).click();

      // UI 回显规模（作品 / 章 / 包大小），说明主进程真的打了包
      await expect(novel.getByText(/备份完成 ·/)).toBeVisible({ timeout: 30_000 });
      // 面板不会因备份成功自动关闭：手动关掉，避免遮罩拦截后续点击
      await novel.keyboard.press("Escape");
      await expect(modal).toBeHidden();

      // ① 落盘层：文件真的存在且非空（zip 内有 novel.db + manifest）
      expect(fs.existsSync(backupPath), "备份 zip 应已写到磁盘").toBe(true);
      expect(fs.statSync(backupPath).size, "备份 zip 不应为空").toBeGreaterThan(0);
    });

    await test.step("制造差异：备份之后新建一本（恢复后应被覆盖掉）", async () => {
      await createWork(novel, LOST_WORK);
      await novel.getByRole("button", { name: "返回书架" }).click();
      await expect(
        novel.getByRole("button", { name: new RegExp(LOST_WORK) }),
      ).toBeVisible();
    });

    await test.step("恢复：选包预览 → 确认覆盖 → 等待整库重开与自刷新", async () => {
      // 恢复只认「刚经选包对话框选出的那个包」，所以这里必须桩 open 而非直接传路径
      await stubFileDialogs(ctx.app, { openPath: backupPath });

      await novel.getByRole("button", { name: "备份与恢复" }).click();
      const modal = novel.getByRole("dialog");
      await modal.getByRole("button", { name: /选择备份包/ }).click();

      // 预览先让用户看清代价（导出时间 / 作品数 / 卷章 / 字数 / 包大小）
      const confirm = modal.getByRole("button", { name: "确认覆盖恢复" });
      await expect(confirm).toBeVisible({ timeout: 20_000 });

      // 覆盖成功后渲染层会在 1.2s 后 location.reload()：先挂好监听再点，
      // 否则 reload 可能在断言之间发生，导致「执行上下文被销毁」的抖动
      const reloaded = novel
        .waitForEvent("load", { timeout: 40_000 })
        .then(() => "reload" as const)
        .catch(() => "timeout" as const);
      const failed = novel
        .getByText(/^恢复失败/)
        .waitFor({ state: "visible", timeout: 40_000 })
        .then(() => "error" as const)
        .catch(() => "timeout" as const);

      await confirm.click();

      const outcome = await Promise.race([reloaded, failed]);
      if (outcome === "error") {
        const text = await novel.getByText(/^恢复失败/).innerText();
        throw new Error(`恢复通道报错：${text}`);
      }
      expect(
        outcome,
        "恢复成功后主进程会广播 novel-data-replaced，渲染层随之自刷新",
      ).toBe("reload");
    });

    await test.step("② UI 层：书架回到备份那一刻（样本在、污染书消失）", async () => {
      await expect(
        novel.getByRole("button", { name: new RegExp(KEPT_WORK) }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(
        novel.getByRole("button", { name: new RegExp(LOST_WORK) }),
        "恢复是整库覆盖：备份之后新建的作品必须消失（还在 = 变成了合并，不是覆盖）",
      ).toHaveCount(0);
    });

    await test.step("③ 数据层：经真实 IPC 回读正文，逐字一致", async () => {
      const probe = await novel.evaluate(async (text): Promise<ContentProbe> => {
        const scope = window as unknown as {
          electronAPI?: {
            novel?: {
              editorLoad?: (includeContent?: boolean) => Promise<{
                chapters: { id: string; content: string }[];
              }>;
              chapterContent?: (chapterId: string) => Promise<string | null>;
            };
          };
        };
        const api = scope.electronAPI?.novel;
        if (!api?.editorLoad || !api.chapterContent) {
          throw new Error("novel IPC 未暴露，无法回读正文");
        }
        const bundle = await api.editorLoad(true);
        const hit = bundle.chapters.find((chapter) =>
          (chapter.content ?? "").includes(text),
        );
        if (!hit) {
          return { found: false, chapterCount: bundle.chapters.length, exact: false };
        }
        const raw = await api.chapterContent(hit.id);
        return {
          found: true,
          chapterCount: bundle.chapters.length,
          exact: (raw ?? "").trim() === text.trim(),
        };
      }, BODY);

      expect(
        probe.found,
        "恢复后的库里应能找到备份前那段正文（找不到 = 备份包丢正文，常见于 WAL 未 checkpoint）",
      ).toBe(true);
      expect(probe.exact, "恢复出来的正文应与输入逐字一致（不一致 = 截断 / 编码问题）").toBe(
        true,
      );
    });

    await test.step("④ 安全层：覆盖前留下了 before-restore 底档", async () => {
      const copies = findSafetyCopies(ctx.userDataDir);
      expect(
        copies.length,
        "覆盖前必须在库文件旁留一份 novel.db.before-restore-* 底档（选错包时唯一的退路）",
      ).toBeGreaterThan(0);
    });
  });
});
