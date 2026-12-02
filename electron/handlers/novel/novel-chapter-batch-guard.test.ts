/**
 * 章节三件套（复制 / 拆章 / 合并）的源码级守卫
 *
 * 为什么只能断言源码：better-sqlite3 的 native 按 Electron ABI 编译，vitest
 * （node）下 `require` 直接抛，碰不到真实库。同先例 `novel-write-guard.test.ts`。
 *
 * 这三条通道共同的风险是「一半写成了、一半没写」：
 * 正文改完但新章没建、sort 挪了但行没插进去 —— 用户看到的结果是「章少了半截」，
 * 而且没有任何报错。所以下面钉的都是**顺序**与**原子性**，不是文案。
 */
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** P2-14 拆分配套：读取某个 handler 模块按域拆出的全部源文件（拼接文本，CRLF 归一） */
function readHandlerSources(base: string): string {
  const cut = Math.max(base.lastIndexOf("/"), base.lastIndexOf("\\"));
  const dir = base.slice(0, cut);
  const prefix = base.slice(cut + 1);
  const absDir = `${process.cwd()}/${dir}`;
  return readdirSync(absDir)
    .filter(
      (name) =>
        name.startsWith(prefix) && name.endsWith(".ts") && !name.endsWith(".test.ts"),
    )
    .sort()
    .map((name) => readFileSync(`${absDir}/${name}`, "utf8").replace(/\r\n/g, "\n"))
    .join("\n");
}

// ⚠️ vitest 下 `import.meta.url` 不是 `file:` scheme，必须用 cwd 拼绝对路径
const HANDLERS = readHandlerSources("electron/handlers/novel/novel-handlers");

/** 截取某个 ipcMain.handle 通道的回调体（到下一个 `ipcMain.handle` 为止） */
function channelBody(channel: string): string {
  const start = HANDLERS.indexOf(`"${channel}"`);
  if (start < 0) throw new Error(`未找到通道 ${channel}`);
  const next = HANDLERS.indexOf("ipcMain.handle(", start);
  return HANDLERS.slice(start, next < 0 ? HANDLERS.length : next);
}

/** 去掉注释行：注释里出现 SQL 片段不算数（同 novel-safety-guard 的做法） */
function codeOnly(source: string): string {
  return source
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("//") && !line.startsWith("*") && !line.startsWith("/*"))
    .join("\n");
}

const SPLIT = channelBody("novel-chapter-split");
const DUPLICATE = channelBody("novel-chapter-duplicate");
const MERGE = channelBody("novel-chapter-merge");

describe("三条通道都登记了（preload 与 d.ts 断一条就整块不可用）", () => {
  it("novel-handlers 里确实注册了 split / duplicate / merge", () => {
    expect(SPLIT).toContain("novel-chapter-split");
    expect(DUPLICATE).toContain("novel-chapter-duplicate");
    expect(MERGE).toContain("novel-chapter-merge");
  });
});

describe("原子性：一次点击的多次写入必须在同一个事务里", () => {
  for (const [name, body] of [
    ["split", SPLIT],
    ["duplicate", DUPLICATE],
    ["merge", MERGE],
  ] as const) {
    it(`${name} 用 db.transaction 包住全部写入`, () => {
      expect(body).toContain("db.transaction(");
      expect(body).toContain("apply()");
    });
  }
});

describe("插章顺序：先给新章腾位，再插进去", () => {
  it("insertChapterAfter 先挪 sort 再 INSERT", () => {
    const start = HANDLERS.indexOf("const insertChapterAfter");
    expect(start).toBeGreaterThan(-1);
    const body = HANDLERS.slice(start, start + 900);
    const shiftAt = body.indexOf("shiftSortsAfter(");
    const insertAt = body.indexOf("INSERT INTO novel_chapters");
    expect(shiftAt).toBeGreaterThan(-1);
    expect(insertAt).toBeGreaterThan(shiftAt);
  });

  it("挪位只挪同卷、且只挪排在原章之后的（含已软删的不动）", () => {
    const start = HANDLERS.indexOf("const shiftSortsAfter");
    const body = codeOnly(HANDLERS.slice(start, start + 400));
    expect(body).toContain("SET sort = sort + 1");
    expect(body).toContain("WHERE volume_id = ?");
    expect(body).toContain("sort > ?");
    expect(body).toContain("deleted_at IS NULL");
  });
});

describe("拆章：切哪一刀由渲染层说了算", () => {
  it("正文与字数直接用传进来的 head / tail，不在主进程重算", () => {
    // 主进程自己读库来切会切到「防抖还没落库」的旧稿；重算字数则会让
    // 拆前拆后的字数口径不一致（主进程那份是按码元数的）。
    expect(SPLIT).not.toContain("SELECT content");
    expect(SPLIT).toContain("const head = payload?.head");
    expect(SPLIT).toContain("head.content");
    expect(SPLIT).toContain("head.wordCount");
  });

  it("新章 id 必须由调用方给，且不能等于原章 id", () => {
    expect(SPLIT).toContain("tail.id === payload.chapterId");
  });

  it("原章已进回收站时不写半截（readChapterSlot 返回 null 即早退）", () => {
    expect(SPLIT).toContain("readChapterSlot(");
    expect(SPLIT).toContain("if (!slot) return false;");
  });
});

describe("合并：软删除而不是物理删", () => {
  it("被并掉的章只打 deleted_at 标记（回收站可捞回）", () => {
    expect(MERGE).toContain("SET deleted_at = ?");
    expect(MERGE).not.toContain("DELETE FROM novel_chapters");
  });

  it("保留章命中 0 行（已被删）时整笔回退，不谎报成功", () => {
    expect(MERGE).toContain("WHERE id = ? AND deleted_at IS NULL");
    expect(MERGE).toContain("if (hit === 0) return false;");
    // 事务返回值必须透出去：`apply(); return true;` 会把失败当成功
    expect(MERGE).not.toMatch(/apply\(\);\s*return true;/);
  });

  it("removedIds 里混进 keptId 时自己剔掉（否则刚合并的章立刻进回收站）", () => {
    expect(MERGE).toContain("id !== payload.keptId");
  });

  it("合并后不压缩 sort：空洞不影响顺序，却能省掉整卷重写", () => {
    expect(MERGE).not.toContain("SET sort =");
  });
});

describe("复制：副本跟着各自原章", () => {
  it("逐条现读原章落位（不信任调用方传来的 sort）", () => {
    expect(DUPLICATE).toContain("readChapterSlot(item.afterId)");
    expect(DUPLICATE).not.toContain("item.sort");
  });

  it("空列表直接返回 false，不开事务白跑", () => {
    expect(DUPLICATE).toContain("items.length === 0");
  });
});
