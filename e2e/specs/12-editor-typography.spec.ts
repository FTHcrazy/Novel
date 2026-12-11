/**
 * S01 · 排版抽屉 → 正文真 CSS → 关进程重开仍生效（`editor-settings-drawer`）。
 *
 * 这条旅程证明的是 jsdom 测不到的三件事：
 * ① 四颗滑块真的把值送进了 `EditorView.theme` 与 `--nv-*` 自定义属性，
 *    `getComputedStyle` 上量得出来（jsdom 没有布局，computed style 恒为空）；
 * ② `novel_editor_settings` 真的写进 `user.db` 的 `config` 表（真 IPC + 真 sqlite，
 *    并且用 better-sqlite3 直读一次，防止「IPC 回读命中渲染层缓存」的假绿）；
 * ③ **关掉进程、同一 user-data 目录重开**之后设置还在 —— 这是持久化闭环，
 *    jsdom 里没有「重启」这个概念。第 ③ 条靠夹具新增的 `relaunchApp` 做到。
 */
import path from "node:path";
import Database from "better-sqlite3";
import type { Locator } from "@playwright/test";
import {
  E2E_EMAIL,
  expect,
  novelUserDataDir,
  relaunchApp,
  test,
} from "../fixtures/electron-app";
import {
  openSettingsDrawer,
  readTypography,
  setSliderExtreme,
  sliderIn,
} from "../helpers/editor";
import { expectNoBlowout } from "../helpers/layout";
import {
  configGet,
  createWorkWithChapter,
  openWorkFromShelf,
} from "../helpers/work";

/** 书名带时间戳后缀：用例可重复执行，不与上次残留重名 */
const WORK_NAME = `排版验证 ${Date.now().toString().slice(-6)}`;

const BODY = "排版正文，用来观察字号与行距是否真的落到了正文上。";

/** 抽屉里某一行的值文案（`.nv-setting__value`，SettingsDrawer/index.tsx:133/145/159） */
function rowValue(drawer: Locator, label: string): Locator {
  return drawer
    .locator(".nv-setting__row")
    .filter({ hasText: label })
    .locator(".nv-setting__value");
}

test.describe("编辑器 · 排版抽屉", () => {
  test("@journey @area:editor 排版抽屉：滑块改字号/行距/段间距/缩进 → 正文 CSS 立即生效 → 重启后仍生效", async ({
    ctx,
    novel,
  }) => {
    await test.step("建书并写下第一章（默认排版）", async () => {
      await createWorkWithChapter(novel, WORK_NAME, BODY);
    });

    const drawer = await test.step("打开顶栏「排版与偏好」抽屉", async () =>
      openSettingsDrawer(novel),
    );

    await test.step("三颗滑块推到上限、关掉首行缩进", async () => {
      // 键盘 Home/End 的语义由 rc-slider 提供（@rc-component/slider/es/Handles/Handle.js:80-100）
      await setSliderExtreme(sliderIn(drawer, "字号"), "max");
      await setSliderExtreme(sliderIn(drawer, "行距"), "max");
      await setSliderExtreme(sliderIn(drawer, "段间距"), "max");
      // T3 行容器：首行缩进那颗 Switch 没有可访问名（SettingsDrawer/index.tsx:164-171），
      // 只能按「行容器 + 行内文案」定位
      await drawer
        .locator(".nv-setting__row")
        .filter({ hasText: "首行缩进" })
        .getByRole("switch")
        .click();
    });

    await test.step("正文真的吃到 32px / 2.4 倍行距 / --nv-indent:0 / 段间距 1.6em", async () => {
      // 一次改四颗滑块，样式重算有先后顺序 —— 先等三处可枚举的值稳定下来
      await expect
        .poll(
          async () => {
            const typography = await readTypography(novel);
            return [typography.fontSize, typography.indentVar, typography.paragraphVar].join("|");
          },
          { message: "正文宿主字号 / 缩进变量 / 段间距变量应同步到滑块上限" },
        )
        .toBe("32px|0|1.6em");

      const typography = await readTypography(novel);
      // 主题里 line-height 是无单位倍数（EditorPane/index.tsx:236），Chromium 折算成 px。
      // 容差 ±2px：字体度量会带小数，断死值等于给自己埋 flaky
      expect(
        Math.abs(parseFloat(typography.lineHeight) - 32 * 2.4),
        `行距应为 32px × 2.4 ≈ 76.8px，实际 ${typography.lineHeight}`,
      ).toBeLessThanOrEqual(2);

      // 滑块自己的值文案也要同步（用户看到的那一层）
      await expect(rowValue(drawer, "字号")).toHaveText("32px");
      await expect(rowValue(drawer, "行距")).toHaveText("2.4");
      await expect(rowValue(drawer, "段间距")).toHaveText("1.6em");
    });

    await test.step("32px 正文没有把主战场撑出横向边界", async () => {
      await expectNoBlowout(novel, [
        ["正文宿主", novel.getByTestId("editor-host")],
        // T3 `.nv-status`：底部状态条根（StatusBar/index.tsx:62），没有 role 可取
        ["底部状态条", novel.locator(".nv-status")],
      ]);
    });

    await test.step("回读 config：novel_editor_settings 真落库", async () => {
      await expect
        .poll(
          async () => {
            const raw = await configGet(novel, "novel_editor_settings");
            if (!raw) return null;
            const parsed = JSON.parse(raw) as {
              fontSize: number;
              lineHeight: number;
              paragraphSpacing: number;
              indent: boolean;
            };
            return [parsed.fontSize, parsed.lineHeight, parsed.paragraphSpacing, parsed.indent].join("|");
          },
          { message: "novel_editor_settings 应写进 user.db 的 config 表" },
        )
        .toBe("32|2.4|1.6|false");
    });

    await test.step("直读 user.db 核对同一行（双证据）", async () => {
      // IPC 回读有可能命中渲染层/store 缓存；直接开库才证明「盘上那一行」是对的。
      // 目录规则与夹具共用 novelUserDataDir（见 fixtures 里的说明）
      const dbPath = path.join(
        novelUserDataDir(ctx.userDataDir, E2E_EMAIL),
        "novel.db",
      );
      const db = new Database(dbPath);
      try {
        // 主进程此刻正开着这个库（WAL 多连接读是安全的），给一次等待窗口
        db.pragma("busy_timeout = 3000");
        const row = db
          .prepare("SELECT value FROM novel_config WHERE key = ?")
          .get("novel_editor_settings") as { value: string } | undefined;
        if (!row) throw new Error("user.db 的 config 表里没有 novel_editor_settings 行");
        const parsed = JSON.parse(row.value) as {
          fontSize: number;
          lineHeight: number;
          paragraphSpacing: number;
          indent: boolean;
        };
        expect(parsed.fontSize, "盘上字号应为 32").toBe(32);
        expect(parsed.lineHeight, "盘上行距应为 2.4").toBe(2.4);
        expect(parsed.paragraphSpacing, "盘上段间距应为 1.6").toBe(1.6);
        expect(parsed.indent, "盘上首行缩进应为 false").toBe(false);
      } finally {
        db.close();
      }
    });

    const relaunched = await test.step("重启：退出进程但不删 user-data 目录，同目录重开", async () =>
      relaunchApp(ctx),
    );

    await test.step("重启后重新打开作品：排版仍然生效", async () => {
      await openWorkFromShelf(relaunched.novel, WORK_NAME);

      // 依据 useNovelEditorState.ts:130-147：挂载时 fetchEditorSettings 恢复，
      // settingsLoadedRef 门禁保证默认值不会先覆盖掉已存值
      await expect
        .poll(async () => (await readTypography(relaunched.novel)).fontSize, {
          message: "重启后正文宿主字号应仍是 32px",
        })
        .toBe("32px");

      const typography = await readTypography(relaunched.novel);
      expect(typography.indentVar, "重启后首行缩进仍应是关闭态").toBe("0");
      expect(typography.paragraphVar, "重启后段间距仍应是 1.6em").toBe("1.6em");

      const drawerAfter = await openSettingsDrawer(relaunched.novel);
      await expect(sliderIn(drawerAfter, "字号")).toHaveAttribute("aria-valuenow", "32");
    });
  });
});
