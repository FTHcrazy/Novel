/**
 * map-doc-purge 源码守卫（P0-S1 安全修复）
 *
 * 「彻底删除」会把 docId 拼进资源目录路径做 `rmSync(recursive)`，而 id 来自
 * 渲染层 —— 拆除顺序必须是：格式白名单（mp_<uuid>）→ 库里存在性校验 → 动库
 * → 删目录。任何一步被「顺手」挪到 rmSync 之后，穿越删除任意目录的口子就
 * 又开了，所以这里钉死顺序而不是只钉「有没有调用」。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const HANDLERS = readFileSync(
  resolve(process.cwd(), "electron/handlers/map/map-handlers.ts"),
  "utf8",
).replace(/\r\n/g, "\n");
const UTILS = readFileSync(
  resolve(process.cwd(), "electron/map/map-utils.ts"),
  "utf8",
).replace(/\r\n/g, "\n");

describe("map-doc-purge 路径安全（守卫）", () => {
  it("isValidMapDocId 白名单存在且钉死 mp_<uuid> 形态", () => {
    expect(UTILS).toContain("export function isValidMapDocId");
    expect(UTILS).toMatch(/MAP_DOC_ID_RE = \/\^mp_\[0-9a-f\]/i);
  });

  it("purge 先过白名单与存在性校验，才允许拼资源目录路径", () => {
    const from = HANDLERS.indexOf('"map-doc-purge"');
    expect(from, "找不到 map-doc-purge 通道").toBeGreaterThan(-1);
    const body = HANDLERS.slice(from);

    const whitelist = body.indexOf("if (!isValidMapDocId(id)) return");
    const exists = body.indexOf("if (!docRow(id, true)) return");
    const rm = body.indexOf("fs.rmSync(getMapAssetsDir(id)");
    expect(whitelist, "purge 缺少 docId 格式白名单").toBeGreaterThan(-1);
    expect(exists, "purge 缺少库内存在性校验").toBeGreaterThan(-1);
    expect(rm, "purge 缺少资源目录清理").toBeGreaterThan(-1);
    expect(
      whitelist < exists && exists < rm,
      "校验必须先于 rmSync(getMapAssetsDir(id)) —— 顺序被挪动即视为回退",
    ).toBe(true);
  });
});
