/**
 * 关系图窗口 ↔ 主窗口：跨窗口广播（W-15）。
 *
 * 这是全仓**唯一**一条完全没被任何自动化覆盖的链路：两个 BrowserWindow
 * 之间的 IPC 广播。jsdom 里连第二个窗口都不存在，纯函数测试也碰不到
 * 「窗口 A 写库 → 窗口 B 的内存快照跟着变」。
 *
 * 要验证的因果链（缺任一环都会静默失效：库里对、界面旧、零报错）：
 *   关系图窗口发起 commit
 *     → 主进程单事务写入 novel_links
 *     → broadcastLinksChanged(排除发送者) 广播 delta
 *     → 主窗口 useNovelBundleSync 收到并打行级补丁
 *     → 右栏「要素」面板的「N 条关联」随之变化
 *
 * 最后一步是**只有 UI 能证明**的一环：直接调 editorLoad 回读，只能证明库里
 * 有这条边（那本来就是主进程写的），证明不了主窗口收到了广播。所以最终断言
 * 必须落在界面上的计数文本。
 *
 * ── 关于「首开就能绑定」──
 * 曾经这里必须点两次入口：关系图窗口**首次打开**收不到作品上下文，界面停在
 * 「正在等待作品上下文…」且永不恢复。根因是新建窗口的那一版 about:blank 文档里
 * preload 也跑了一次，它把待投递队列取走了，而回包随文档销毁丢失 —— 真正装载
 * app:// 文档后的那次 drain 只能拿到空数组。
 * 现在两层都堵住了（主进程只认真实文档、preload 不在一次性文档里拉，渲染层挂载
 * 后再补拉一次），所以本用例**只点一次**入口。这一条也是该缺陷的回归哨兵：
 * 谁把队列提前取走，池子里就不会出现「沈砚」，这里立刻红。
 *
 * 建边本身不走 React Flow 拖线（自动化里极不稳定），改从关系图窗口的
 * preload 发起 commit：**发送方仍然是关系窗口**，广播仍会排除它、投递给主窗口，
 * 被测的那一环没有任何削弱。
 */
import { expect, test, waitForWindow } from "../fixtures/electron-app";

const WORK_NAME = "关系图广播验证";

interface GraphApi {
  editorLoad: (includeContent?: boolean) => Promise<{
    works: { id: string }[];
    entities: { id: string; name: string }[];
    links: { id: string; relation: string }[];
  }>;
  saveEntity: (entity: unknown) => Promise<boolean>;
  graphCommit: (request: unknown) => Promise<{
    ok: boolean;
    message?: string;
    created?: { id: string }[];
    merged?: string[];
  }>;
}

test.describe("关系图跨窗口广播", () => {
  test("@journey @area:relation 关系图窗口写边 → 主窗口关联数随之刷新", async ({
    novel,
    app,
  }) => {
    await test.step("建书进编辑器，并造两个要素", async () => {
      await novel.locator('[data-tour-target="shelf-new-work"]').click();
      const dialog = novel.getByRole("dialog");
      await dialog.getByPlaceholder("给这本书起个名字").fill(WORK_NAME);
      await dialog.getByRole("button", { name: "下一步" }).click();
      await dialog.getByRole("button", { name: "创建并开写" }).click();
      // 空作品时编辑器铺着 nv-editor__veil（条件就是「没有当前章节」），
      // 它会拦掉右栏面板的点击 —— 必须先建出第一章，遮罩才撤。
      await novel.getByRole("button", { name: "写下第一章" }).click();
      await expect(
        novel.getByTestId("editor-host").locator('[contenteditable="true"]'),
      ).toBeVisible();
    });

    const seeded = await novel.evaluate(async () => {
      const api = (window as unknown as { electronAPI: { novel: GraphApi } })
        .electronAPI.novel;
      const bundle = await api.editorLoad(false);
      const workId = bundle.works[0]?.id ?? "";
      const now = Date.now();
      const from = {
        id: `e2e-entity-a-${now}`,
        workId,
        type: "character",
        name: "沈砚",
        aliases: [],
        summary: "",
        content: "",
        fields: {},
        sort: 1,
      };
      const to = {
        id: `e2e-entity-b-${now}`,
        workId,
        type: "character",
        name: "裴照",
        aliases: [],
        summary: "",
        content: "",
        fields: {},
        sort: 2,
      };
      await api.saveEntity(from);
      await api.saveEntity(to);
      return { workId, fromId: from.id, toId: to.id };
    });
    expect(seeded.workId, "建书后应能拿到 workId").toBeTruthy();

    await test.step("重载渲染层：让主窗口重新装载 bundle", async () => {
      /*
       * `novel-entity-save` 不广播要素变更（它是编辑器内的单次落库），
       * 所以主窗口内存里的 entities 仍是 0。而编辑器是**常驻挂载**的：
       * 「返回书架 → 再打开同一本书」不会重拉 bundle（这也正是恢复流程
       * 必须广播 novel-data-replaced 的原因）。所以这里只能整体 reload。
       *
       * 不重装载的话，主窗口的「N 个要素 · M 条关联」会因为
       * 「关联端点不在本书要素里」被过滤成 0——那种状态下就算广播真的到了，
       * 断言也证明不了什么。
       */
      await novel.reload();
      await novel.waitForLoadState("domcontentloaded");
      const card = novel.getByRole("button", { name: new RegExp(WORK_NAME) });
      await expect(card).toBeVisible({ timeout: 30_000 });
      await card.click();
      await expect(
        novel.getByTestId("editor-host").locator('[contenteditable="true"]'),
      ).toBeVisible();
    });

    await test.step("主窗口：打开工具箱 → 人物关系网络（真实新窗口）", async () => {
      // 右栏默认折叠（.nv-panel.is-collapsed 宽度为 0，header 里的按钮会被
      // 编辑器标题压住而不可点）—— 先展开，否则点击永远「被拦截」。
      const reopen = novel.getByRole("button", { name: /展开面板/ });
      if (await reopen.isVisible().catch(() => false)) await reopen.click();

      await novel.getByRole("button", { name: "工具" }).click();
      await novel.getByRole("button", { name: /人物关系网络/ }).click();
    });

    // 跨窗口链路的第一环：窗口真的被创建并装载完成
    const relation = await waitForWindow(app, "relation");

    await test.step("首开即绑定：池子里直接出现本书要素（点一次就够）", async () => {
      // 绑定成功的硬证据：池子里出现本书要素。首开收不到上下文时这里是
      // 「正在等待作品上下文…」，且没有任何自动恢复的出口。
      await expect(relation.getByText("沈砚", { exact: true })).toBeVisible({
        timeout: 25_000,
      });
      await expect(relation.getByText("裴照", { exact: true })).toBeVisible();
    });

    /*
     * 从**关系图窗口**发起写入。这一步必须在这个 page 上做：
     * handler 广播时会 exclude 发送者，主窗口才会收到；若在主窗口发起，
     * 它自己被排除，就完全测不到广播。
     */
    const committed = await relation.evaluate(
      async ({ workId, fromId, toId }) => {
        const api = (window as unknown as { electronAPI: { novel: GraphApi } })
          .electronAPI.novel;
        return api.graphCommit({
          workId,
          // 不带 doc：本次只验 links 落库与广播，画布文档 rev 是另一条独立链路
          expectedRev: 0,
          addLinks: [
            {
              id: `e2e-link-${Date.now()}`,
              fromType: "entity",
              fromId,
              toType: "entity",
              toId,
              relation: "师徒",
            },
          ],
        });
      },
      seeded,
    );
    expect(committed.ok, `关系图提交应成功：${committed.message ?? ""}`).toBe(true);
    expect(committed.created?.length ?? 0, "应新建 1 条关系（不是被合并）").toBe(1);

    await test.step("主窗口：切到「要素」面板，关联数从 0 变成 1", async () => {
      await novel.bringToFront();
      const panel = novel.locator('[aria-label="右栏面板"]');
      await panel.getByText("要素", { exact: false }).first().click();
      /*
       * 关键断言：这一条只有「主窗口真的收到 novel-links-changed」才会成立。
       * 只看「1 条关联」还不够——要素数 2 是我们自己造的，所以写成完整一句，
       * 同时锁住「要素没被误删」和「关联数已刷新」。
       */
      await expect(novel.getByText(/2 个要素 · 1 条关联/)).toBeVisible({
        timeout: 20_000,
      });
    });
  });
});
