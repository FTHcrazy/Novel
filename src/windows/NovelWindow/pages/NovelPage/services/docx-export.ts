/**
 * Word（.docx）导出的落盘入口
 *
 * 分工：`shared/novel/docx-blocks.ts` 决定「写哪些段落」，
 * `shared/novel/docx-ooxml.ts` 决定「这些段落在 Word 里长什么样」，
 * 这里只做两件事 —— **打包成 zip** 和 **交给主进程写盘**。
 *
 * 为什么不新增一条 IPC：现成的 `novel-export-binary` 就是「只收字节 + 弹保存框
 * + 按字节写盘」，PNG 走的也是它。docx 比 PNG 多出来的只是 zip 容器，而容器
 * 的字节同样是二进制 —— 再开一条通道只会多一份保存框参数与过滤器的维护。
 * ⚠️ 必须走 binary 通道而不是 `exportFile`：后者是 `writeFile(path, text, "utf8")`，
 * 拿它写 docx 会「不报错但文件打不开」（zip 里的非 UTF-8 字节被替换成 U+FFFD）。
 *
 * JSZip 用动态 import：导出是低频动作，没必要让整个编辑器首屏为一个压缩库
 * 多背 ~100KB 的解析成本。
 */
import type { DocxBlock } from "@/shared/novel/docx-blocks";
import { buildDocxParts, DOCX_MIME } from "@/shared/novel/docx-ooxml";

/** 生成 docx 字节（不落盘）：单独拆出来是为了能单测「包里有 5 个部件」 */
export async function buildDocxBytes(blocks: readonly DocxBlock[]): Promise<Uint8Array> {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (const part of buildDocxParts(blocks)) {
    // 文本部件一律压：一份 3000 章的稿子能压到 1/5，保存框卡顿明显少一截
    zip.file(part.path, part.content);
  }
  return zip.generateAsync({
    type: "uint8array",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
    mimeType: DOCX_MIME,
  });
}

/** 导出 docx：生成字节 → 主进程弹保存框并写盘；用户取消返回 null */
export async function exportDocxFile(
  defaultName: string,
  blocks: readonly DocxBlock[],
): Promise<{ path: string } | null> {
  const bytes = await buildDocxBytes(blocks);
  return window.electronAPI!.novel.exportBinary(
    defaultName,
    bytes,
    "docx",
    "Word 文档",
  );
}
