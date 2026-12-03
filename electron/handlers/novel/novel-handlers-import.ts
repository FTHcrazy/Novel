/**
 * 导入（TXT / DOCX 选文件与解析，novel-import-pick-file）
 *
 * 由 novel-handlers.ts（P2-14 拆分）按域拆出；共享类型与工具在
 * `novel-handlers-shared.ts`。注册入口仍从 `novel-handlers.ts` 汇聚。
 */

import path from "node:path";
import fs from "node:fs";
import fsp from "node:fs/promises";
import mammoth from "mammoth";
import type { NovelWorkDto } from "./novel-handlers-shared";
import { logUsage } from "./novel-handlers-shared";
import { ipcMain, dialog } from "electron";
import { novelRun as dbRun, getNovelDb as getDb } from "../../novel/novel-db";

export function registerNovelImportHandlers(): void {
  ipcMain.handle("novel-import-pick-file", async (): Promise<
    { fileName: string; bytes: ArrayBuffer; size: number } | null
  > => {
    const result = await dialog.showOpenDialog({
      title: "导入书籍",
      properties: ["openFile"],
      filters: [
        { name: "文本书籍", extensions: ["txt", "docx"] },
        { name: "纯文本", extensions: ["txt"] },
        { name: "Word 文档", extensions: ["docx"] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    const filePath = result.filePaths[0];
    const fileName = path.basename(filePath);
    const ext = path.extname(filePath).toLowerCase();

    // 体积上限（P2-15）：正文是纯文本，50MB ≈ 2500 万字，远超任何正常的
    // 单本小说；DOCX 解析（mammoth）在主进程主线程跑，更大的文件会把
    // 主进程冻住，直接拒绝比冻住好。
    const MAX_IMPORT_BYTES = 50 * 1024 * 1024;
    if (fs.statSync(filePath).size > MAX_IMPORT_BYTES) {
      throw new Error("文件过大（上限 50MB），请先拆分后再导入");
    }

    // DOCX：mammoth 抽取正文纯文本后，走与 TXT 完全相同的解析链路。
    // 抽取出的是字符串，转成 UTF-8 字节回传，保持渲染层「字节 → 解码 → 拆章」
    // 的单一路径（与其它格式一致，渲染层无需分支）。
    if (ext === ".docx") {
      const { value } = await mammoth.extractRawText({ path: filePath });
      const bytes = new TextEncoder().encode(value).buffer as ArrayBuffer;
      return { fileName, bytes, size: bytes.byteLength };
    }

    const buffer = await fsp.readFile(filePath);
    // 转成可结构化克隆的 ArrayBuffer：Buffer 底层常带 pool 偏移，
    // 直接 slice 出精确区段再交给渲染层（transfer 后原 buffer 会被 detach）
    const bytes = buffer.buffer.slice(
      buffer.byteOffset,
      buffer.byteOffset + buffer.byteLength,
    ) as ArrayBuffer;
    return { fileName, bytes, size: buffer.byteLength };
  });

  // 导入落库：作品 + 卷 + 章一次事务写入。任何一卷/一章失败整体回滚，
  // 不会在书架上留下半本书。
  ipcMain.handle(
    "novel-import-book",
    (
      _event,
      payload: {
        work: NovelWorkDto;
        volumes: Array<{ id: string; name: string; sort: number }>;
        chapters: Array<{
          id: string;
          volumeId: string;
          title: string;
          content: string;
          wordCount: number;
          sort: number;
        }>;
      },
    ): { ok: boolean; chapterCount: number; wordCount: number } | { ok: false; error: string } => {
      const name = payload?.work?.name?.trim();
      if (!payload?.work?.id || !name) {
        return { ok: false, error: "书名不能为空" };
      }
      if (!Array.isArray(payload.volumes) || !Array.isArray(payload.chapters)) {
        return { ok: false, error: "导入数据格式不正确" };
      }

      const db = getDb();
      const now = Date.now();
      const apply = db.transaction(() => {
        dbRun("INSERT INTO novel_works (id, name, created_at) VALUES (?, ?, ?)", [
          payload.work.id,
          name,
          payload.work.createdAt || now,
        ]);
        const volumeStmt = db.prepare(
          "INSERT INTO novel_volumes (id, work_id, name, sort) VALUES (?, ?, ?, ?)",
        );
        for (const volume of payload.volumes) {
          volumeStmt.run(
            volume.id,
            payload.work.id,
            volume.name || "未命名卷",
            volume.sort,
          );
        }
        const chapterStmt = db.prepare(
          `INSERT INTO novel_chapters
             (id, work_id, volume_id, title, content, word_count, status, sort, outline_note, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, NULL, ?)`,
        );
        for (const chapter of payload.chapters) {
          chapterStmt.run(
            chapter.id,
            payload.work.id,
            chapter.volumeId,
            chapter.title || "未命名",
            chapter.content ?? "",
            chapter.wordCount ?? 0,
            chapter.sort,
            now,
          );
        }
      });
      apply();

      const wordCount = payload.chapters.reduce(
        (sum, chapter) => sum + (chapter.wordCount ?? 0),
        0,
      );
      logUsage("book_import", {
        workId: payload.work.id,
        volumes: payload.volumes.length,
        chapters: payload.chapters.length,
        words: wordCount,
      });
      return { ok: true, chapterCount: payload.chapters.length, wordCount };
    },
  );

  // ── 文件导出：文本组装在渲染层完成，这里只负责弹保存框 + 落盘 ──
  //
  // 从「只导 TXT」泛化成任意文本格式（ext / filterName 可选，缺省即 TXT）：
  // 行囊的 Markdown 导出走同一条通道，避免为「换个扩展名」再抄一份 showSaveDialog。

  ipcMain.handle(
    "novel-export-file",
    async (
      _event,
      defaultName: string,
      content: string,
      ext = "txt",
      filterName = "文本文件",
    ): Promise<{ path: string } | null> => {
      // ext 白名单：只收短字母数字后缀（渲染层传值拼进文件名与 dialog filter，
      // 收紧后 `../../x` 之类脏值直接回退 TXT）
      const raw = ext.replace(/^\./, "") || "txt";
      const suffix = /^[a-z0-9]{1,8}$/i.test(raw) ? raw.toLowerCase() : "txt";
      const safeName = defaultName.replace(/[\\/:*?"<>|]/g, "_").trim() || "导出";
      // 调用方可能已经把扩展名写进 defaultName（「设定卡.txt」），去掉再拼，
      // 否则会存成 `设定卡.txt.txt`
      const stem = safeName.toLowerCase().endsWith(`.${suffix.toLowerCase()}`)
        ? safeName.slice(0, -(suffix.length + 1))
        : safeName;
      const result = await dialog.showSaveDialog({
        title: `导出 ${suffix.toUpperCase()}`,
        defaultPath: `${stem}.${suffix}`,
        filters: [{ name: filterName, extensions: [suffix] }],
      });
      if (result.canceled || !result.filePath) return null;
      await fsp.writeFile(result.filePath, content, "utf8");
      return { path: result.filePath };
    },
  );

  // ── usage_log 埋点（R14）：查询今日聚合 + 通用事件上报 ──────────────

}

