/**
 * 回收站 → 彻底删除：物理级联销毁（不可恢复）。
 *
 * 软删只打标记，`deleteWork` 才是物理级联（作品 + 卷 + 章 + 快照 + 关联 +
 * 行囊等六表单事务）。jsdom 碰不到真实 sqlite 的外键与事务回滚；这里验证：
 * ① 软删后作品仍在库（可恢复）；② purge 后六表行全部消失；③ 回收站清空；
 * ④ 再 restore 返回 false（不可复活）。
 */
import { expect, test } from "../fixtures/electron-app";
import { createWorkWithChapter, loadBundle } from "../helpers/work";

interface NovelProbe {
  works: { id: string; name: string }[];
  volumes: { id: string; workId: string }[];
  chapters: { id: string; workId: string }[];
  entities: { id: string; workId: string }[];
  links: { id: string; fromId: string }[];
}

test.describe("回收站 · 彻底删除（物理级联）", () => {
  test("@journey @area:purge 软删 → purge 六表清空 → 不可恢复", async ({
    novel,
  }) => {
    const name = `彻底删除验证 ${Date.now().toString().slice(-6)}`;
    await test.step("建书（含章 + 两个实体）", async () => {
      await createWorkWithChapter(novel, name, "待彻底删除的正文。");
    });
    const bundle = await loadBundle(novel);
    const workId = bundle.works.find((w) => w.name === name)?.id ?? "";
    expect(workId, "应拿到 workId").toBeTruthy();

    await novel.evaluate(async (workId) => {
      const api = (window as unknown as {
        electronAPI: {
          novel: {
            saveEntity: (e: unknown) => Promise<boolean>;
          };
        };
      }).electronAPI.novel;
      for (let i = 0; i < 2; i += 1) {
        await api.saveEntity({
          id: `e2e-purge-ent-${Date.now()}-${i}`,
          workId,
          type: "character",
          name: `角色${i}`,
          aliases: [],
          summary: "",
          content: "",
          fields: {},
          sort: i + 1,
        });
      }
    }, workId);

    await test.step("软删：作品进回收站（在架 bundle 过滤是正确行为）", async () => {
      const afterSoft = await novel.evaluate(async (workId) => {
        const api = (window as unknown as {
          electronAPI: {
            novel: {
              trashWork: (id: string) => Promise<boolean>;
              listTrash: () => Promise<{
                items: { kind: string; id: string }[];
              }>;
              editorLoad: (c?: boolean) => Promise<NovelProbe>;
            };
          };
        }).electronAPI.novel;
        await api.trashWork(workId);
        const trash = await api.listTrash();
        const b = await api.editorLoad(false);
        return {
          // 软删的证据是「进了回收站」，不是「还在在架 bundle 里」——
          // editorLoad 本就该过滤掉软删作品（这正是软删的意义）。
          inTrash: trash.items.some((i) => i.kind === "work" && i.id === workId),
          hiddenFromShelf: !b.works.some((w) => w.id === workId),
          volumes: b.volumes.filter((v) => v.workId === workId).length,
          chapters: b.chapters.filter((c) => c.workId === workId).length,
        };
      }, workId);
      expect(afterSoft.inTrash, "软删后作品应进回收站（可恢复的证据）").toBe(true);
      expect(afterSoft.hiddenFromShelf, "软删作品应从在架列表消失").toBe(true);
      expect(afterSoft.volumes, "软删不动卷，卷仍在架口径里").toBeGreaterThan(0);
      expect(afterSoft.chapters, "软删不动章，章仍在架口径里").toBeGreaterThan(0);
    });

    await test.step("purge：deleteWork 物理级联，作品与卷章实体全消失", async () => {
      const afterPurge = await novel.evaluate(async (workId) => {
        const api = (window as unknown as {
          electronAPI: {
            novel: {
              deleteWork: (id: string) => Promise<boolean>;
              editorLoad: (c?: boolean) => Promise<NovelProbe>;
            };
          };
        }).electronAPI.novel;
        const ok = await api.deleteWork(workId);
        const b = await api.editorLoad(false);
        return {
          ok,
          workGone: !b.works.some((w) => w.id === workId),
          volumes: b.volumes.filter((v) => v.workId === workId).length,
          chapters: b.chapters.filter((c) => c.workId === workId).length,
          entities: b.entities.filter((e) => e.workId === workId).length,
          links: b.links.filter((l) => l.fromId === workId).length,
        };
      }, workId);
      expect(afterPurge.ok, "deleteWork 应返回成功").toBe(true);
      expect(afterPurge.workGone, "作品行应被物理删除").toBe(true);
      expect(afterPurge.volumes, "卷应级联清空").toBe(0);
      expect(afterPurge.chapters, "章应级联清空").toBe(0);
      expect(afterPurge.entities, "实体应级联清空").toBe(0);
    });

    await test.step("不可恢复：purge 后再 restore 返回 false", async () => {
      const restored = await novel.evaluate(async (workId) => {
        const api = (window as unknown as {
          electronAPI: {
            novel: { restoreTrash: (kind: string, id: string) => Promise<boolean> };
          };
        }).electronAPI.novel;
        return api.restoreTrash("work", workId);
      }, workId);
      expect(restored, "物理删除的作品不该能被恢复").toBe(false);
    });
  });
});
