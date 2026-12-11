/**
 * 大纲工作台：project → lane → event 真实落库与工作台装载。
 *
 * 大纲是独立于 novel_* 的另一套七表结构，走 `novel-outline-*` 通道；
 * `novel-outline-load` 刻意返回 **JSON 字符串**（三道结构化克隆的公共子集），
 * 这一点只有真 Electron 能验证 —— jsdom 里 ipcRenderer 是 mock，永远不会
 * 暴露 "An object could not be cloned" 这类真实边界问题。
 *
 * 判定两层：① 从渲染层 load(projectId) 回读 JSON，断言 lane / event 真在库里；
 * ② 从书架进大纲工作台（真实视图切换），断言事件标题渲染出来。
 */
import { expect, test } from "../fixtures/electron-app";

interface OutlineBundle {
  project: { id: string; name: string };
  lanes: { id: string; name: string }[];
  events: { id: string; title: string; laneId: string | null }[];
  entities: unknown[];
  casts: unknown[];
  zones: unknown[];
  eras: unknown[];
  chapterRefs: Record<string, number>;
}

test.describe("大纲工作台（独立七表落库）", () => {
  test("@journey @area:outline 建项目→泳道→事件 → JSON 回读 → 工作台可见", async ({
    novel,
  }) => {
    const stamp = Date.now().toString().slice(-6);
    const projectName = `E2E 大纲 ${stamp}`;
    const eventTitle = `E2E 事件 ${stamp}`;

    await test.step("经 IPC 建项目 / 泳道 / 事件（真实落库）", async () => {
      const result = await novel.evaluate(
        async ({ projectName, eventTitle }) => {
          const api = (window as unknown as {
            electronAPI: { outline: Record<string, (...args: unknown[]) => Promise<unknown>> };
          }).electronAPI.outline;
          const projectId = `e2e-ol-p-${Date.now()}`;
          const laneId = `e2e-ol-l-${Date.now()}`;
          const eventId = `e2e-ol-e-${Date.now()}`;
          const created = {
            project: await api.projectCreate!(projectId, projectName),
            lane: await api.laneSave!({
              id: laneId,
              projectId,
              name: "第一幕",
              sort: 1,
            }),
            event: await api.eventSave!({
              id: eventId,
              projectId,
              laneId,
              title: eventTitle,
              body: "事件正文",
              slot: 1,
              sort: 1,
            }),
          };
          // load 返回 JSON 字符串（真实 IPC 形状）
          const raw = await api.load!(projectId);
          return { projectId, created, raw };
        },
        { projectName, eventTitle },
      );
      expect(result.created.project, "项目创建应成功").not.toBe(false);
      expect(result.created.lane).toBe(true);
      expect(result.created.event).toBe(true);
      expect(typeof result.raw, "outline.load 必须返回字符串而非对象").toBe(
        "string",
      );

      const bundle = JSON.parse(result.raw as string) as OutlineBundle;
      expect(bundle.project.name).toBe(projectName);
      expect(
        bundle.lanes.some((l) => l.name === "第一幕"),
        "泳道应从库里回读出来",
      ).toBe(true);
      expect(
        bundle.events.some((e) => e.title === eventTitle),
        "事件应从库里回读出来",
      ).toBe(true);
    });

    await test.step("书架 → 大纲工作台（真实视图切换）", async () => {
      await novel.locator('[data-tour-target="shelf-outline"]').click();
      // 工作台装载：项目切换器里应能看到刚建的项目名
      await expect(novel.getByText(eventTitle, { exact: true }).first()).toBeVisible({
        timeout: 20_000,
      });
    });
  });
});
