/**
 * 卷 / 章增改删与排序（novel-chapter-* / novel-volume-*）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import type { NovelVolumeDto, NovelChapterDto, ChapterOrderUpdate, VolumeOrderUpdate } from "./novel-handlers-shared";
import { isChapterStatus, broadcastTrashChanged, createId } from "./novel-handlers-shared";
import { ipcMain } from "electron";
import { novelGet as dbGet, novelRun as dbRun, getNovelDb as getDb, isNovelDbReady } from "../../novel/novel-db";
import { log } from "../../core/logger";

export function registerNovelChapterHandlers(): void {
  const requireReady = (): boolean => {
    if (isNovelDbReady()) return true;
    log("warn", "novel", "novel-chapter", "novel.db 未就绪（未登录或正在退出），本次读写跳过");
    return false;
  };

  ipcMain.handle("novel-chapter-add", (_event, chapter: NovelChapterDto) => {
    dbRun(
      `INSERT INTO novel_chapters (id, work_id, volume_id, title, content, word_count, status, sort, outline_note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      [
        chapter.id,
        chapter.workId,
        chapter.volumeId,
        chapter.title,
        chapter.content,
        chapter.wordCount,
        chapter.status,
        chapter.sort,
        chapter.updatedAt,
      ],
    );
    return true;
  });

  // 章节重命名
  ipcMain.handle("novel-chapter-rename", (_event, id: string, title: string) => {
    return dbRun("UPDATE novel_chapters SET title = ? WHERE id = ?", [title, id]).changes > 0;
  });

  // 章节状态切换（草稿 / 完稿）
  ipcMain.handle("novel-chapter-status", (_event, id: string, status: string) => {
    if (!isChapterStatus(status)) return false;
    return dbRun("UPDATE novel_chapters SET status = ? WHERE id = ?", [status, id]).changes > 0;
  });

  // 章节大纲梗概保存（空串清除 → NULL）
  ipcMain.handle("novel-chapter-outline", (_event, id: string, note: string) => {
    return (
      dbRun("UPDATE novel_chapters SET outline_note = ? WHERE id = ?", [
        note.trim() ? note : null,
        id,
      ]).changes > 0
    );
  });

  // R-AI-09：章节 AI 摘要落库。四列同写（正文 / 生成时间 / 来源模型 / 批次），
  // 来源标记（model + batch）是 M6 溯源的一部分——手工编辑摘要时上层传空 model
  // 以清空来源标记，区分「AI 生成」与「自己写的」。
  ipcMain.handle(
    "novel-chapter-summary-save",
    (
      _event,
      id: string,
      payload: {
        summary: string;
        /** 来源模型名；空串 = 手工编辑，清空来源标记 */
        model?: string;
        /** 来源批次 id（M6 溯源，供「按批次撤销」）；空串 = 手工编辑 */
        batch?: string;
      },
    ): boolean => {
      const summary = typeof payload?.summary === "string" ? payload.summary.trim() : "";
      const model = typeof payload?.model === "string" && payload.model.trim()
        ? payload.model.trim()
        : null;
      const batch = typeof payload?.batch === "string" && payload.batch.trim()
        ? payload.batch.trim()
        : null;
      // 清空摘要（summary 为空）时四列一并置空，不留半截来源标记
      if (!summary) {
        return (
          dbRun(
            "UPDATE novel_chapters SET ai_summary = NULL, ai_summary_at = NULL, ai_summary_model = NULL, ai_summary_batch = NULL WHERE id = ?",
            [id],
          ).changes > 0
        );
      }
      const now = Date.now();
      return (
        dbRun(
          "UPDATE novel_chapters SET ai_summary = ?, ai_summary_at = ?, ai_summary_model = ?, ai_summary_batch = ? WHERE id = ?",
          [summary, now, model, batch, id],
        ).changes > 0
      );
    },
  );

  /**
   * AI 摘要按批次一键撤销（M6）。
   *
   * 粒度裁决（Q3）：**按批次删，不做通用 undo**。`ai_summary_batch` 是生成时
   * 写下的来源批次，撤销就是把这批章节的 `ai_summary*` 四列一并置空 ——
   * 正文一个字都不碰（摘要是独立列，不是正文的一部分）。
   *
   * 空批次直接返回 0：手工编辑摘要时 batch 为 NULL，若把「空串」当成一个批次，
   * 一次撤销就会清掉全书所有手写摘要。返回受影响章数，由渲染层如实告知。
   */
  ipcMain.handle("novel-ai-summary-batch-undo", (_event, batch: string) => {
    const key = typeof batch === "string" ? batch.trim() : "";
    if (!key) return 0;
    return dbRun(
      "UPDATE novel_chapters SET ai_summary = NULL, ai_summary_at = NULL, ai_summary_model = NULL, ai_summary_batch = NULL WHERE ai_summary_batch = ?",
      [key],
    ).changes;
  });

  // 章节批量重排 / 跨卷移动（单事务落库）
  ipcMain.handle("novel-chapter-order", (_event, updates: ChapterOrderUpdate[]) => {
    const db = getDb();
    const apply = db.transaction(() => {
      const stmt = db.prepare(
        "UPDATE novel_chapters SET sort = ?, volume_id = ? WHERE id = ?",
      );
      for (const update of updates) stmt.run(update.sort, update.volumeId, update.id);
    });
    apply();
    return true;
  });

  /*
   * ── 章节写操作三件套：复制 / 拆章 / 合并（P1）────────────────────────
   *
   * 三条通道的共同点：**一次点击要动好几行**（改正文 + 插新章 + 挪 sort，
   * 或者改正文 + 软删若干章）。分几次 IPC 落库，中途失败就留下「正文改了、
   * 新章没建」这种半截状态，作者既看不出发生了什么，也没法自己收拾。
   * 所以一律单事务。
   *
   * 正文字数与正文内容**由渲染层算好传进来**，主进程不重算：
   * 字数的唯一口径在 `src/shared/novel/word-count.ts`（按码点），主进程这边
   * 只有一份「按码元」的老实现（novel-template 里的），两边算出来的数会差
   * 星平面字符那 1 个字。拆章前后同一个章的字数不该因为过了趟主进程就变。
   *
   * 插入位置用「落在哪个原章之后」表达（afterId），不传 sort：
   * 渲染层手里的 sort 可能已经过期（另一端刚重排过），主进程现读现算才准。
   */
  type InsertAfterInput = {
    /** 原章 id：新章插到它后面 */
    afterId: string;
    id: string;
    title: string;
    content: string;
    wordCount: number;
  };

  /** 把 from 之后（不含）的同卷章节整体后挪一位，给新章让位 */
  const shiftSortsAfter = (volumeId: string, sort: number): void => {
    dbRun(
      "UPDATE novel_chapters SET sort = sort + 1 WHERE volume_id = ? AND sort > ? AND deleted_at IS NULL",
      [volumeId, sort],
    );
  };

  /** 读原章的落位信息；不存在 / 已进回收站返回 null（调用方负责报错） */
  const readChapterSlot = (
    id: string,
  ): { workId: string; volumeId: string; sort: number; status: string } | null => {
    const row = dbGet(
      "SELECT work_id, volume_id, sort, status FROM novel_chapters WHERE id = ? AND deleted_at IS NULL",
      [id],
    ) as
      | { work_id: string; volume_id: string; sort: number; status: string }
      | undefined;
    return row
      ? {
          workId: row.work_id,
          volumeId: row.volume_id,
          sort: row.sort,
          status: row.status,
        }
      : null;
  };

  const insertChapterAfter = (slot: { workId: string; volumeId: string; sort: number }, item: {
    id: string;
    title: string;
    content: string;
    wordCount: number;
  }): void => {
    shiftSortsAfter(slot.volumeId, slot.sort);
    dbRun(
      `INSERT INTO novel_chapters (id, work_id, volume_id, title, content, word_count, status, sort, outline_note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, NULL, ?)`,
      [
        item.id,
        slot.workId,
        slot.volumeId,
        item.title,
        item.content,
        item.wordCount,
        slot.sort + 1,
        Date.now(),
      ],
    );
  };

  /**
   * 拆章：把一章按偏移切成两章（光标前留原章，光标后另起新章）。
   *
   * 前段 / 后段都由渲染层切好传进来（它手里才有编辑器里的**最新草稿**，
   * 库里的正文可能还差最后几个字）。这里只负责「两段同时落库 + 新章插到
   * 原章之后」这一件事的原子性。
   */
  ipcMain.handle(
    "novel-chapter-split",
    (
      _event,
      payload: {
        chapterId: string;
        head: { content: string; wordCount: number };
        tail: { id: string; title: string; content: string; wordCount: number };
      },
    ): boolean => {
      if (!requireReady()) return false;
      const slot = readChapterSlot(payload?.chapterId ?? "");
      if (!slot) return false;
      const tail = payload?.tail;
      const head = payload?.head;
      if (!tail?.id || tail.id === payload.chapterId) return false;
      if (typeof head?.content !== "string") return false;

      const db = getDb();
      const apply = db.transaction(() => {
        insertChapterAfter(slot, tail);
        dbRun(
          "UPDATE novel_chapters SET content = ?, word_count = ?, updated_at = ? WHERE id = ?",
          [head.content, head.wordCount, Date.now(), payload.chapterId],
        );
      });
      apply();
      return true;
    },
  );

  /**
   * 复制章节：每份副本紧跟自己的原章之后。
   *
   * 事务内**逐条现读**原章 sort 再挪位，所以调用方传进来的顺序无关紧要；
   * 多条复制也不会互相踩（前一条插入只影响 sort 比它大的行，后一条的原章
   * 会重新读到挪过之后的 sort）。
   */
  ipcMain.handle(
    "novel-chapter-duplicate",
    (_event, items: InsertAfterInput[]): boolean => {
      if (!requireReady()) return false;
      if (!Array.isArray(items) || items.length === 0) return false;
      const db = getDb();
      const apply = db.transaction(() => {
        for (const item of items) {
          if (!item?.id || !item.afterId || item.id === item.afterId) continue;
          const slot = readChapterSlot(item.afterId);
          if (!slot) continue;
          insertChapterAfter(slot, item);
        }
      });
      apply();
      return true;
    },
  );

  /**
   * 合并章节：保留第一章并写入拼好的正文，其余章移入回收站。
   *
   * 走软删除而不是物理删：合并拆错了还能在回收站里把被并掉的章捞回来
   * （正文原样保留）。sort 不压缩 —— 排序只按 sort 大小，空洞不影响顺序，
   * 却能省掉一次「把整卷几百行全部重写」。
   */
  ipcMain.handle(
    "novel-chapter-merge",
    (
      _event,
      payload: {
        keptId: string;
        content: string;
        wordCount: number;
        removedIds: string[];
      },
    ): boolean => {
      if (!requireReady()) return false;
      const removed = (payload?.removedIds ?? []).filter(
        (id) => typeof id === "string" && id && id !== payload.keptId,
      );
      const db = getDb();
      const apply = db.transaction(() => {
        const hit = dbRun(
          "UPDATE novel_chapters SET content = ?, word_count = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL",
          [payload.content, payload.wordCount, Date.now(), payload.keptId],
        ).changes;
        if (hit === 0) return false;
        const now = Date.now();
        // 被并掉的章节是同一批（同一次合并动作），共用批号便于整批恢复
        const batch = createId("del");
        for (const id of removed) {
          dbRun(
            "UPDATE novel_chapters SET deleted_at = ?, deleted_batch = ? WHERE id = ? AND deleted_at IS NULL",
            [now, batch, id],
          );
        }
        return true;
      });
      return apply() === true;
    },
  );

  // 新建卷
  ipcMain.handle("novel-volume-add", (_event, volume: NovelVolumeDto) => {
    dbRun("INSERT INTO novel_volumes (id, work_id, name, sort) VALUES (?, ?, ?, ?)", [
      volume.id,
      volume.workId,
      volume.name,
      volume.sort,
    ]);
    return true;
  });

  // 卷命名
  ipcMain.handle("novel-volume-rename", (_event, id: string, name: string) => {
    return dbRun("UPDATE novel_volumes SET name = ? WHERE id = ?", [name, id]).changes > 0;
  });

  // 卷批量重排（单事务落库）
  ipcMain.handle("novel-volume-order", (_event, updates: VolumeOrderUpdate[]) => {
    const db = getDb();
    const apply = db.transaction(() => {
      const stmt = db.prepare("UPDATE novel_volumes SET sort = ? WHERE id = ?");
      for (const update of updates) stmt.run(update.sort, update.id);
    });
    apply();
    return true;
  });

  /*
   * 删除卷 = 移入回收站（软删除，2.4.0）。
   *
   * 卷与其内章节打**同一个批号**（用 deleted_batch，不再拿时间戳当批号）：
   * 恢复卷时只带回这一批，删卷之前单独删掉的章节仍留在回收站里单独一条，不会
   * 被顺手复活。时间戳只用于「回收站按删除时间排序 / 算保留期」，不参与分组。
   *
   * 大纲条目 / 快照一概不动 —— 恢复后它们还挂在原来的卷章上。
   */
  ipcMain.handle("novel-volume-delete", (_event, id: string) => {
    const db = getDb();
    const now = Date.now();
    // 一次删除动作 = 一个批号：两处各取一次会得到两个不同 id，恢复卷就带不回章节
    const batch = createId("del");
    const apply = db.transaction(() => {
      dbRun(
        "UPDATE novel_chapters SET deleted_at = ?, deleted_batch = ? WHERE volume_id = ? AND deleted_at IS NULL",
        [now, batch, id],
      );
      return dbRun(
        "UPDATE novel_volumes SET deleted_at = ?, deleted_batch = ? WHERE id = ? AND deleted_at IS NULL",
        [now, batch, id],
      ).changes;
    });
    return Number(apply()) > 0;
  });

  // 删除卷（彻底）：章节 / 快照 / 大纲条目级联清理，单事务（叶 → 根，仿 novel-work-delete）
  ipcMain.handle("novel-volume-purge", (_event, id: string) => {
    const db = getDb();
    const apply = db.transaction(() => {
      // 大纲条目必须先行：它的 chapter_id 子查询依赖 novel_chapters，
      // 等章删光了子查询就是空集，一条都删不掉（孤儿行会永远留在库里）
      dbRun(
        `DELETE FROM novel_outline_entries
          WHERE volume_id = ?
             OR chapter_id IN (SELECT id FROM novel_chapters WHERE volume_id = ?)`,
        [id, id],
      );
      dbRun(
        `DELETE FROM novel_snapshots
          WHERE chapter_id IN (SELECT id FROM novel_chapters WHERE volume_id = ?)`,
        [id],
      );
      dbRun("DELETE FROM novel_chapters WHERE volume_id = ?", [id]);
      dbRun("DELETE FROM novel_volumes WHERE id = ?", [id]);
    });
    apply();
    // 编辑器常驻挂载，不广播则内存里还挂着这卷（见 broadcastTrashChanged）
    broadcastTrashChanged();
    return true;
  });

  // 要素保存（upsert：新建 / 编辑 / 别名关联共用，保留 created_at）
}

