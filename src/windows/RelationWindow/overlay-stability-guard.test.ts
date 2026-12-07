/**
 * 关系窗「几何稳定」守卫：hover 不掉描边
 *
 * 【为什么需要机器判据】这条是**删了不报错、错了也不报错**的规则：
 *
 * hover 描边靠的是**还原 `--ant-line-width`**。antd 6 的 hover 分支重设整条
 * border 简写、宽度取自它，而 `ant-button-reset` 把该变量归零：不还原就是
 * hover 时 1px 描边变 0、按钮两侧各缩 1px（「整排按钮抖一下」）。
 *
 * 弹层避让标题栏那条已收口到 `shared/styles/window-shell.scss`，
 * 守卫见 `src/shared/styles/overlay-header-offset.test.ts`。
 *
 * 【断言编译后的 CSS，不是源码字符串】注释里写着的值不算数。
 */
import path from "node:path";
import * as sass from "sass";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const FILES = {
  canvas: "src/windows/RelationWindow/components/RelationCanvas/index.scss",
  poolRow: "src/windows/RelationWindow/components/EntityPool/components/PoolRow/index.scss",
};

function compile(rel: string): string {
  return sass.compile(path.resolve(ROOT, rel), { style: "expanded" }).css;
}

/** 取出某个选择器对应的声明块（按花括号配平） */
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

describe("关系窗：hover 不掉描边（不抖动）", () => {
  it("画布工具栏按钮把 --ant-line-width 还原成 1px，与常态描边同宽", () => {
    const css = compile(FILES.canvas);
    const block = blockOf(css, ".rel-canvas__btn.ant-btn");
    // 清零 mixin 先写 0px，组件再还原 1px：两处都存在，但要以后者为准
    expect(block).toContain("--ant-line-width: 0px");
    expect(block).toContain("--ant-line-width: 1px");
    expect(block.lastIndexOf("--ant-line-width: 1px")).toBeGreaterThan(
      block.indexOf("--ant-line-width: 0px"),
    );
    expect(block).toContain("border: 1px solid var(--app-border)");
    // hover 的描边色也要钉成常态色，否则宽度一致、颜色一变还是「闪」
    expect(block).toMatch(/--ant-btn-border-color-hover:\s*var\(--app-border\)/);
  });

  it("要素池整行按钮同样还原宽度，且 hover 描边保持透明", () => {
    const block = blockOf(compile(FILES.poolRow), ".rel-pool__item.ant-btn");
    expect(block).toContain("border: 1px solid transparent");
    expect(block).toContain("--ant-line-width: 1px");
    // 透明描边必须连 hover 颜色一起钉住：只还原宽度的话 hover 会冒出一圈灰边
    expect(block).toMatch(/--ant-btn-border-color-hover:\s*transparent/);
  });
});
