/**
 * 回收站：软删 → 恢复（级联 + 事务）。
 *
 * 为什么这条值得有 E2E：软删的实现里藏着三处「写错了也不报错」的级联语义，
 * 全部落在真实 sqlite 上，jsdom 一条都碰不到：
 *
 * 1. **删作品只打作品行**：`novel-work-trash` 只 UPDATE works.deleted_at，
 *    卷章仍是在架状态（`deleted_at IS NULL`）。若哪天「顺手」把卷章也打标，
 *    回收站列表会多出一堆本不该存在的条目——用户会看到同一个东西出现好几次。
 * 2. **删卷是「同批」语义**：卷与其内章节打**同一个批号**（`deleted_batch`），
 *    这个相同值就是「同一批」的判据。恢复卷时只带回这一批，删卷之前单独删掉的
 *    章节不会被顺手复活。批号是独立 id，**不是时间戳** —— 否则同毫秒内的两次
 *    删除会被并成一批（脚本/批处理连点两下就会踩到）。
 * 3. **恢复只清标记、不重建**：正文 / 快照原样留在库里。所以恢复后正文必须逐字一致，
 *    一旦有人把它改成「重建」，这里会立刻红。
 *
 * 造数据允许走 IPC（AGENTS §6.10：真实 IPC + 真实落库，只是跳过点击），
 * 但所有**判定**都落在 UI 呈现或数据库回读上，不在造数据的那一侧。
 */
import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures/electron-app";

const WORK_TRASH = "回收站级联验证";
const WORK_VOLUME = "卷批语义验证";

/** preload 里 novel 域的最小可用面（只声明本 spec 用到的，避免和 shared 类型耦合） */
interface NovelApi {
  editorLoad: (includeContent?: boolean) => Promise<{
    works: { id: string; name: string }[];
    volumes: { id: string; workId: string; sort: number; name: string }[];
    chapters: { id: string; workId: string; volumeId: string | null; sort: number }[];
  }>;
  trashWork: (id: string) => Promise<boolean>;
  listTrash: () => Promise<{
    items: { kind: string; id: string; name: string; chapters: number; volumes: number }[];
  }>;
  chapterContent: (id: string) => Promise<string | null>;
  deleteVolume: (id: string) => Promise<boolean>;
  deleteChapter: (id: string) => Promise<boolean>;
  addChapter: (chapter: unknown) => Promise<boolean>;
  restoreTrash: (kind: string, id: string) => Promise<boolean>;
}

/** 建书（两步弹框）→ 写下第一章 → 写入正文 → 等落库 */
async function createWorkWithChapter(
  page: Page,
  name: string,
  body: string,
): Promise<void> {
  await page.locator('[data-tour-target="shelf-new-work"]').click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder("给这本书起个名字").fill(name);
  await dialog.getByRole("button", { name: "下一步" }).click();
  await dialog.getByRole("button", { name: "创建并开写" }).click();
  await page.getByRole("button", { name: "写下第一章" }).click();

  const editor = page.getByTestId("editor-host").locator('[contenteditable="true"]');
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type(body, { delay: 12 });

  await expect(page.getByTestId("editor-save-state")).toHaveAttribute(
    "data-save-state",
    "saved",
    { timeout: 15_000 },
  );
}

test.describe("回收站（软删 → 恢复）", () => {
  test("@journey @area:trash 作品软删只打作品行 → 回收站 → 恢复 → 正文完好", async ({
    novel,
  }) => {
    const BODY = "软删只给作品行打标记，正文与章节一个字节都不该被搬走。";

    await test.step("建书并写入第一章", async () => {
      await createWorkWithChapter(novel, WORK_TRASH, BODY);
    });

    const ids = await novel.evaluate(async () => {
      const api = (window as unknown as { electronAPI: { novel: NovelApi } })
        .electronAPI.novel;
      const bundle = await api.editorLoad(false);
      return {
        workId: bundle.works[0]?.id ?? "",
        chapterId: bundle.chapters[0]?.id ?? "",
      };
    });
    expect(ids.workId, "建书后应能拿到 workId").toBeTruthy();
    expect(ids.chapterId, "写下第一章后应能拿到 chapterId").toBeTruthy();

    const trashed = await novel.evaluate(async (workId) => {
      const api = (window as unknown as { electronAPI: { novel: NovelApi } })
        .electronAPI.novel;
      return api.trashWork(workId);
    }, ids.workId);
    expect(trashed, "trashWork 应返回 true").toBe(true);

    /*
     * 级联断言（本旅程的核心）：软删作品之后，回收站里必须**恰好一条** work 条目。
     * 若实现把卷章也一起打了标，章节会冒出独立条目（父卷未同批，去重拦不住），
     * 这里立刻红；若规模统计取错了「在架」口径，chapters 会变成 0。
     */
    const afterTrash = await novel.evaluate(async () => {
      const api = (window as unknown as { electronAPI: { novel: NovelApi } })
        .electronAPI.novel;
      const trash = await api.listTrash();
      return {
        count: trash.items.length,
        kinds: trash.items.map((item) => item.kind),
        workItem: trash.items[0] ?? null,
      };
    });
    expect(
      afterTrash.count,
      `软删作品只应产生 1 条回收站条目，实际 ${afterTrash.count} 条（${afterTrash.kinds.join(",")}）—— 卷章不该跟着进回收站`,
    ).toBe(1);
    expect(afterTrash.kinds[0]).toBe("work");
    expect(
      afterTrash.workItem?.chapters ?? 0,
      "作品条目的章节数应统计「仍在架」的章节（软删不删卷章，规模不该变 0）",
    ).toBeGreaterThanOrEqual(1);

    await test.step("书架 → 回收站：条目与分类计数正确", async () => {
      await novel.getByRole("button", { name: "返回书架" }).click();
      await novel.getByRole("button", { name: /回收站/ }).click();
      await expect(novel.getByRole("heading", { name: "回收站" })).toBeVisible();
      // 分类计数是去重逻辑的直接可观测结果：作品 1 / 卷 0 / 章节 0
      await expect(novel.getByText(/作品\s*1\s*\/\s*卷\s*0\s*\/\s*章节\s*0/)).toBeVisible({
        timeout: 15_000,
      });
    });

    await test.step("单条恢复 → 回收站清空", async () => {
      await novel.getByRole("button", { name: "恢复" }).click();
      await expect(novel.getByText("回收站是空的")).toBeVisible({ timeout: 20_000 });
    });

    const restored = await novel.evaluate(
      async ({ workId, chapterId }) => {
        const api = (window as unknown as { electronAPI: { novel: NovelApi } })
          .electronAPI.novel;
        const bundle = await api.editorLoad(false);
        const raw = await api.chapterContent(chapterId);
        const trash = await api.listTrash();
        return {
          workBack: bundle.works.some((work) => work.id === workId),
          chapterBack: bundle.chapters.some((chapter) => chapter.id === chapterId),
          content: (raw ?? "").trim(),
          trashCount: trash.items.length,
        };
      },
      ids,
    );

    expect(restored.workBack, "恢复后作品应回到在架列表").toBe(true);
    expect(
      restored.chapterBack,
      "恢复后章节应回原卷（软删没动它，恢复也不该重建）",
    ).toBe(true);
    expect(restored.trashCount, "恢复后回收站应为空").toBe(0);
    expect(
      restored.content,
      "恢复后的正文必须与写入逐字一致（恢复只清标记，任何「重建」都会丢内容）",
    ).toBe(BODY.trim());

    await test.step("回到书架重开作品：正文回显", async () => {
      await novel.getByRole("button", { name: "回到书架" }).click();
      const card = novel.getByRole("button", { name: new RegExp(WORK_TRASH) });
      await expect(card).toBeVisible({ timeout: 15_000 });
      await card.click();
      await expect(
        novel.getByTestId("editor-host").locator('[contenteditable="true"]'),
      ).toContainText(BODY);
    });
  });

  test("@journey @area:trash 删卷同批打标 → 随卷章节不单列 → 恢复只带回同一批", async ({
    novel,
  }) => {
    const BODY_A = "第一卷里随卷一起删掉的那一章。";

    await test.step("建书（得到第一卷 + 第一章）", async () => {
      await createWorkWithChapter(novel, WORK_VOLUME, BODY_A);
    });

    /*
     * 再造两章塞进第一卷，然后**背靠背**单独删掉它们，紧接着删整卷。
     *
     * 这个顺序就是本用例的核心：旧实现拿 `deleted_at` 相等当「同批」，而这三次
     * 删除在同一个 IPC 序列里（脚本 / 批处理的真实形态）常常落在同一毫秒 ——
     * 先单独删的两章会被算成「随卷删的」，回收站里凭空少两条可恢复条目。
     * 现在同批判据是独立批号，背靠背删也不会串批，所以**不需要**再等毫秒边界。
     */
    const seeded = await novel.evaluate(async () => {
      const api = (window as unknown as { electronAPI: { novel: NovelApi } })
        .electronAPI.novel;
      const before = await api.editorLoad(false);
      const workId = before.works[0]?.id ?? "";
      const volumeId = before.volumes[0]?.id ?? "";
      const now = Date.now();
      const extras = [`c-e2e-${now}-a`, `c-e2e-${now}-b`];

      for (const [index, id] of extras.entries()) {
        await api.addChapter({
          id,
          workId,
          volumeId,
          title: `单独删掉的一章 ${index + 1}`,
          content: "",
          wordCount: 0,
          status: "draft",
          sort: 90 + index,
          updatedAt: now,
        });
      }
      // 先逐章单独删（两次调用之间不插任何等待）
      for (const id of extras) await api.deleteChapter(id);
      // 紧接着删整卷：卷与「剩下那章」同批
      await api.deleteVolume(volumeId);

      const trash = await api.listTrash();
      return {
        volumeId,
        extras,
        items: trash.items.map((item) => ({
          kind: item.kind,
          id: item.id,
          chapters: item.chapters,
        })),
      };
    });

    const volumeItem = seeded.items.find((item) => item.kind === "volume");
    const chapterItems = seeded.items.filter((item) => item.kind === "chapter");

    expect(volumeItem, "删卷后回收站应有 1 条卷条目").toBeTruthy();
    expect(
      volumeItem?.chapters ?? 0,
      "卷条目的章节数只数「与本卷同批」的章节（随卷走的只有 1 条）",
    ).toBe(1);
    expect(
      chapterItems.length,
      `随卷一起删的章节不该在回收站里单列，而先单独删的那两章必须各自成条（实际 ${chapterItems.length} 条）`,
    ).toBe(2);
    expect(
      chapterItems.map((item) => item.id).sort(),
      "单列的条目应恰好是背靠背删掉的那两章 —— 同毫秒不等于同批",
    ).toEqual([...seeded.extras].sort());

    await test.step("恢复卷：只带回同批章节，另外两章仍留在回收站", async () => {
      const restored = await novel.evaluate(async (volumeId) => {
        const api = (window as unknown as { electronAPI: { novel: NovelApi } })
          .electronAPI.novel;
        await api.restoreTrash("volume", volumeId);
        const trash = await api.listTrash();
        const bundle = await api.editorLoad(false);
        const volume = bundle.volumes.find((item) => item.id === volumeId);
        return {
          remaining: trash.items.map((item) => ({ kind: item.kind, id: item.id })),
          // 原位插回：卷回到它原来的 sort，而不是被追加到末尾
          volumeSort: volume?.sort ?? -1,
          volumeBack: Boolean(volume),
        };
      }, seeded.volumeId);

      expect(restored.volumeBack, "恢复后卷应回到在架列表").toBe(true);
      expect(restored.volumeSort, "卷应回到原来的位置（sort=1），而不是被排到末尾").toBe(1);
      expect(restored.remaining.length, "只应剩下「不同批」的那两章").toBe(2);
      expect(
        restored.remaining.every((item) => item.kind === "chapter"),
        "留下的两条都该是章节条目",
      ).toBe(true);
      expect(
        restored.remaining.map((item) => item.id).sort(),
        "留下的应是删卷之前就单独删掉的章节——不同批的不许被顺手复活",
      ).toEqual([...seeded.extras].sort());
    });
  });
});
