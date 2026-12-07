/**
 * 弹层遮罩 × 窗口标题栏的守卫（缺陷回归：「一开弹窗，标题栏被灰条压住」）
 *
 * 【为什么要有机器判据】这条规则**错了不报错、删了也不报错**：
 *
 * ① 特异度。antd 的遮罩是 `.ant-modal-root .ant-modal-mask`（(0,2,0)）。写成裸
 *    `.ant-modal-mask`（(0,1,0)）会被它压住 —— 样式表里明明写着 `top: 34px`，
 *    真机上遮罩照旧从 0 铺起，标题栏连按钮一起变灰。CSS 不报错、类型不报错，
 *    只有人眼能发现。所以这里扫「编译后的产出」，而不是搜源码字符串（注释里
 *    引用选择器原文不该算命中）。
 * ② 让开量。登录窗没有 WindowHeader，若直接对所有窗口写死 34px，登录窗弹层
 *    顶部会留一条穿帮的白缝。让开量必须由「窗口里到底有没有标题栏」决定，
 *    这里钉住它只挂在 `:has(.window-header)` 上。
 * ③ 只改 top 不改 height：antd 的 `height: 100%` 会从 34px 处再撑满一屏，
 *    底边多出 34px 溢出。三者（top / bottom / height:auto）缺一不可。
 *
 * 规则统一放在 `window-shell.scss`：七个窗口都 `@use` 同一份，Modal 与 Drawer
 * 一起覆盖。任何窗口级副本都是「修一处漏一处」的隐患，这里也顺手钉住不存在。
 */
import path from "node:path";
import * as sass from "sass";
import { describe, expect, it } from "vitest";

const SHELL = path.resolve(process.cwd(), "src/shared/styles/window-shell.scss");
const css = sass.compile(SHELL, { style: "expanded" }).css;

/** 取出某个选择器对应的声明块（按花括号配平） */
function blockOf(source: string, selector: string): string {
  const from = source.indexOf(selector);
  expect(from, `找不到选择器 ${selector}`).toBeGreaterThan(-1);
  const open = source.indexOf("{", from + selector.length);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  throw new Error(`选择器 ${selector} 的块没有闭合`);
}

describe("弹层让开窗口标题栏（Modal / Drawer 统一）", () => {
  it("遮罩与包裹层都从标题栏底边起，且高度改 auto", () => {
    const block = blockOf(css, "body .ant-modal-root .ant-modal-mask");

    expect(block).toMatch(/top:\s*var\(--window-shell-header-offset/);
    expect(block).toContain("bottom: 0");
    // 只挪 top 不动高度：会从 34px 起再撑满一屏，底边多出 34px
    expect(block).toContain("height: auto");
    // 三个选择器必须并列在同一条规则里：只挪遮罩不动包裹层，弹框本体还贴在顶上
    expect(css).toMatch(
      /body \.ant-modal-root \.ant-modal-mask,\s*body \.ant-modal-root \.ant-modal-wrap,\s*body \.ant-drawer \.ant-drawer-mask\s*\{/,
    );
  });

  it("抽屉遮罩也一起让开（否则抽屉开着标题栏照样被压）", () => {
    expect(css).toContain("body .ant-drawer .ant-drawer-mask");
    const block = blockOf(css, "body .ant-drawer .ant-drawer-mask");
    expect(block).toMatch(/top:\s*var\(--window-shell-header-offset/);
  });

  it("不许退回裸选择器：会被 antd 的 (0,2,0) 压住", () => {
    // 扫所有规则块，凡声明了 top 的遮罩 / 包裹规则都必须带 body 前缀
    const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
    let checked = 0;
    for (const match of css.matchAll(ruleRe)) {
      const selector = match[1].trim();
      const decls = match[2];
      if (!/\.ant-(modal-(mask|wrap)|drawer-mask)\b/.test(selector)) continue;
      if (!/(^|[\s;])top:/.test(decls)) continue;
      checked += 1;
      expect(
        selector,
        "改遮罩位置必须带 body 前缀，否则特异度不够、会被 antd 覆盖",
      ).toMatch(/^body /m);
    }
    // 防止正则写歪后「一条都没扫到」也算绿
    expect(checked).toBeGreaterThan(0);
  });
});

describe("让开量随「有没有标题栏」变（登录窗不留缝）", () => {
  it("偏移量只挂在 :has(.window-header) 上，没标题栏的窗口取 0", () => {
    const block = blockOf(css, "html.has-window-shell:has(.window-header)");
    expect(block).toMatch(
      /--window-shell-header-offset:\s*var\(--app-window-header-height, 34px\)/,
    );
    // 兜底值必须是 0：登录窗没有 WindowHeader，不能被平白让出 34px
    expect(css).toMatch(/top:\s*var\(--window-shell-header-offset,\s*0px?\)/);
  });

  it("定义只有一处，别在窗口级样式里另起一份", () => {
    const defs = css.match(/--window-shell-header-offset:/g) ?? [];
    expect(defs).toHaveLength(1);
  });
});

describe("改动不误伤同文件里的圆角裁剪", () => {
  it("遮罩圆角仍跟着 --window-shell-radius 走", () => {
    const block = blockOf(css, ".ant-modal-mask");
    expect(block).toContain("border-radius: var(--window-shell-radius)");
  });
});
