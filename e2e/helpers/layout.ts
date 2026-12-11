/**
 * 布局挤压的共用判据（超长文本 / 不撑破）。
 *
 * 为什么单独成文件：这类断言会散落在书架、编辑器、回收站多个 spec 里，
 * 三处各写一遍必然出现「一处断 scrollWidth、一处断 text-overflow、一处只断
 * 可见」的口径漂移 —— 那种用例看着绿，其实什么也没钉住。
 *
 * 全部用 `expect.poll`：布局收敛受 ResizeObserver / 样式重算 / 字体度量影响，
 * 固定 sleep 既慢又不可靠（AGENTS §6.10 明令禁止）。
 */
import type { Locator, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { noHorizontalOverflow } from "./window";

/** 单个文本宿主的几何 + 溢出探针（一次 evaluate 里取全，避免多轮往返带来假阴性） */
export interface ClipProbe {
  scrollWidth: number;
  clientWidth: number;
  textOverflow: string;
  /** 元素右缘相对视口的位置 */
  right: number;
  /** 视口宽度（同一帧取，避免「先量元素再量视口」的抖动） */
  viewport: number;
}

function readClipProbe(target: Locator): Promise<ClipProbe> {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return {
      scrollWidth: element.scrollWidth,
      clientWidth: element.clientWidth,
      textOverflow: style.textOverflow,
      right: rect.right,
      viewport: window.innerWidth,
    };
  });
}

/**
 * 断言文本节点被省略号收口、不出视口、且文档没有横向滚动条。
 *
 * 三条判据（设计稿 S12）：
 * 1. `scrollWidth > clientWidth` **且** `text-overflow: ellipsis` —— 证明它被截断
 *    而不是把父容器撑开（只看 `visible` 是看不出「撑开了」的）；
 * 2. `右缘 <= 视口宽 + 1`（+1 吸掉亚像素取整）；
 * 3. 文档级探针无横向滚动条 —— 与 AGENTS §6.10 的挤压口径一致。
 *
 * @param note 出现在失败信息里的人类可读说明（「书架卡书名」「章节树行标题」…）
 */
export async function expectClippedText(
  page: Page,
  target: Locator,
  note: string,
): Promise<void> {
  await expect(target, `${note}：元素应存在且可见`).toBeVisible();

  await expect
    .poll(
      async () => {
        const probe = await readClipProbe(target);
        return (
          probe.scrollWidth > probe.clientWidth &&
          probe.textOverflow === "ellipsis" &&
          probe.right <= probe.viewport + 1
        );
      },
      {
        message: `${note}：文本应被省略号收口且不出视口（scrollWidth > clientWidth + text-overflow: ellipsis）`,
        timeout: 10_000,
      },
    )
    .toBe(true);

  await expect
    .poll(() => noHorizontalOverflow(page), {
      message: `${note}：文档不应出现横向滚动条`,
      timeout: 10_000,
    })
    .toBe(true);
}

/**
 * 断言一组元素都完整落在视口内，并且文档没有横向滚动条。
 *
 * 用于「字体/字号改到极限后主战场不能让位」这类场景：逐个元素判断，
 * 失败信息里带着它自己的名字，不用去猜是哪一格撑破了。
 *
 * @param targets `[说明, locator]` 成对传入，说明只用于失败信息
 */
export async function expectNoBlowout(
  page: Page,
  targets: readonly (readonly [string, Locator])[],
): Promise<void> {
  for (const [note, target] of targets) {
    await expect
      .poll(
        async () => {
          const box = await target.boundingBox();
          if (!box) return false;
          const viewport = await page.evaluate(() => window.innerWidth);
          return box.x >= -1 && box.x + box.width <= viewport + 1;
        },
        { message: `${note}：应完整落在视口内（不撑出横向边界）`, timeout: 10_000 },
      )
      .toBe(true);
  }

  await expect
    .poll(() => noHorizontalOverflow(page), {
      message: "文档不应出现横向滚动条",
      timeout: 10_000,
    })
    .toBe(true);
}
