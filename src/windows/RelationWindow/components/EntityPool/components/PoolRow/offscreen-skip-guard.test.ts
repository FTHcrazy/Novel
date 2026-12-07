/**
 * 要素池「视口外行跳过渲染」的守卫（P1-10 的免费那一半）
 *
 * 【为什么需要它】`content-visibility: auto` 是**一条看起来可以随手删掉的装饰**：
 * 它不改任何像素（跳过的行按 `contain-intrinsic-size` 占位，滚回来照常渲染），
 * 所以谁重构样式时删掉它、或把行高从 32px 改成 34px 而忘了同步占位值，
 * 界面上都不会立刻炸——等到长篇 500+ 要素时才发现拖动卡顿回来了 / 滚动条范围漂了。
 * 这类「删了不报错、错了不报错」的优化必须有机器判据。
 *
 * 【钉三件事】
 *   ① 行上确实有 `content-visibility: auto`（被删就红）；
 *   ② `contain-intrinsic-size` 的值 == 行真高（同一个 32px，不许两处各写一份）；
 *   ③ 这条**只能加在行上，不能加在折叠容器上**——容器的高度必须仍由内容撑出。
 *
 * ③ 不是假想风险：Electron 真 Chromium 实测（10 组 × 80 行，第 3 组折叠）
 *   把同一条加到 `.rel-pool__rows` 后，整池 `scrollHeight` 从 23330 塌到 3106，
 *   每个展开组只剩 1 行可见（`.rows` 被 size 隔离后 32px 封顶，`grid 1fr` 拉不开）。
 *   行级则与基线逐项相等：scrollHeight 23330、展开组行区 2560、折叠组 26。
 *
 * 【断言编译后的 CSS，不是源码字符串】注释里写着的值不算数。
 */
import path from "node:path";
import * as sass from "sass";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const FILES = {
  row: "src/windows/RelationWindow/components/EntityPool/components/PoolRow/index.scss",
  pool: "src/windows/RelationWindow/components/EntityPool/index.scss",
};

function compile(rel: string): string {
  return sass.compile(path.resolve(ROOT, rel), { style: "expanded" }).css;
}

/** 取出某个选择器对应的声明块（按花括号配平；选择器必须出现在块尾） */
function blockOf(css: string, selector: string): string {
  const from = css.indexOf(selector);
  expect(from, `找不到选择器 ${selector}`).toBeGreaterThan(-1);
  const open = css.indexOf("{", from + selector.length);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open, i + 1);
    }
  }
  throw new Error(`选择器 ${selector} 的块没有闭合`);
}

describe("要素池：视口外的行跳过渲染", () => {
  it("行声明 content-visibility: auto", () => {
    const row = blockOf(compile(FILES.row), ".rel-pool__row");
    expect(row).toContain("content-visibility: auto");
  });

  it("占位高度与行真高是同一个 32px，不是各写一份", () => {
    const row = blockOf(compile(FILES.row), ".rel-pool__row");
    const declared = row.match(/contain-intrinsic-size:\s*auto\s+(\d+)px/);
    expect(declared, "contain-intrinsic-size 必须是 `auto <n>px`（auto 记住实测高度）").not.toBeNull();

    // 行真是 32px 高：由内层 Button 撑出（li 是 flex 容器、align-items: center）
    const item = blockOf(compile(FILES.row), ".rel-pool__item.ant-btn");
    const real = item.match(/height:\s*(\d+)px/);
    expect(real).not.toBeNull();
    expect(declared?.[1]).toBe(real?.[1]);

    // 反向自证：行自身不许再写死一个 height 去「对齐」占位值——
    // 行高只有一个出处（按钮），否则 hover 环 / 选中背景会和占位错位
    expect(row).not.toMatch(/(^|\n)\s*height:\s*\d+px/);
  });

  it("折叠容器不许加同一条：它的高度必须仍由行撑出", () => {
    const pool = compile(FILES.pool);
    const rows = blockOf(pool, ".rel-pool__rows");
    expect(rows).not.toContain("content-visibility");
    // contain 的 size 分支同样会封顶高度（实测展开组从 2560px 塌到 32px）
    expect(rows).not.toMatch(/contain:\s*[^;]*\bsize\b/);
    expect(rows).not.toMatch(/contain-intrinsic-size/);

    // 折叠动画走 grid 0fr→1fr，靠的就是容器高度由内容决定：这条不能一起被改掉
    const body = blockOf(pool, ".rel-pool__group-body");
    expect(body).toContain("grid-template-rows: 0fr");
    expect(body).toContain("transition: grid-template-rows");
  });
});
