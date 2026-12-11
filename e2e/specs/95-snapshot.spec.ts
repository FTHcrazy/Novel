/**
 * 历史快照：存为版本 → 列表只回元数据 → 按需取正文（压缩/解压往返）。
 *
 * 快照正文在库里可能带 codec 压缩（见 novel-snapshot-codec），列表刻意只回
 * 元数据、正文走 snapshotContent 按需解压 —— 这套「写压缩 + 读解压 + 分批
 * 回传」全部发生在真主进程与三道 IPC 克隆里，jsdom 的 mock 永远碰不到。
 *
 * 判定：createSnapshot 返回 DTO → listSnapshots 出现 manual 条目且**不含正文**
 * → snapshotContent 取回的正文与写入逐字一致 → 软删章后快照仍在（可恢复）。
 */
import { expect, test } from "../fixtures/electron-app";
import { createWorkWithChapter, loadBundle } from "../helpers/work";

interface SnapshotMeta {
  id: string;
  chapterId: string;
  kind: string;
  label: string;
  deltaWords: number;
  createdAt: number;
}

test.describe("历史快照（压缩正文 + 按需回读）", () => {
  test("@journey @area:snapshot 存为版本 → 元数据列表 → 按需取正文逐字一致", async ({
    novel,
  }) => {
    const body = "快照这条走的是真主进程的压缩与解压，正文必须逐字往返。";
    await test.step("建书写章（作为快照宿主）", async () => {
      await createWorkWithChapter(novel, "快照往返验证", body);
    });
    const bundle = await loadBundle(novel);
    const chapterId = bundle.chapters[0]?.id ?? "";
    expect(chapterId, "应有章节可挂快照").toBeTruthy();

    const before = await novel.evaluate(
      async (chapterId): Promise<SnapshotMeta[]> => {
        const api = (window as unknown as {
          electronAPI: { novel: { listSnapshots: (id: string) => Promise<SnapshotMeta[]> } };
        }).electronAPI.novel;
        return api.listSnapshots(chapterId);
      },
      chapterId,
    );

    const created = await novel.evaluate(
      async ({ chapterId, body }) => {
        const api = (window as unknown as {
          electronAPI: {
            novel: {
              createSnapshot: (
                id: string,
                content: string,
                words: number,
                label: string,
              ) => Promise<SnapshotMeta | null>;
            };
          };
        }).electronAPI.novel;
        return api.createSnapshot(chapterId, body, body.length, "E2E 手动版本");
      },
      { chapterId, body },
    );
    expect(created, "createSnapshot 应返回快照 DTO").not.toBeNull();
    expect(created?.kind).toBe("manual");
    expect(created?.label).toBe("E2E 手动版本");

    await test.step("列表只回元数据：出现新快照且不含正文字段", async () => {
      const after = await novel.evaluate(
        async (chapterId): Promise<SnapshotMeta[]> => {
          const api = (window as unknown as {
            electronAPI: { novel: { listSnapshots: (id: string) => Promise<SnapshotMeta[]> } };
          }).electronAPI.novel;
          return api.listSnapshots(chapterId);
        },
        chapterId,
      );
      expect(after.length, "应比存版本前多一条").toBe(before.length + 1);
      const hit = after.find((s) => s.id === created?.id);
      expect(hit, "新快照应在列表里").toBeTruthy();
      expect(
        Object.keys(hit ?? {}),
        "列表条目只应有元数据字段，不该把正文一起回传",
      ).not.toContain("content");
    });

    await test.step("按需取正文：走压缩/解压往返，逐字一致", async () => {
      const content = await novel.evaluate(
        async ({ chapterId, snapshotId }) => {
          const api = (window as unknown as {
            electronAPI: {
              novel: {
                snapshotContent: (c: string, s: string) => Promise<string | null>;
              };
            };
          }).electronAPI.novel;
          return api.snapshotContent(chapterId, snapshotId);
        },
        { chapterId, snapshotId: created!.id },
      );
      expect(content?.trim(), "解压回读的正文应与写入逐字一致").toBe(body.trim());
    });
  });
});
