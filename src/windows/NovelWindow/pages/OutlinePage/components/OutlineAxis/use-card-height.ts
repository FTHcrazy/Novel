/**
 * 实测卡高（审阅 P1-5）
 *
 * `.ol-ev` 的 min-height 150 只是下限，标题行 / 时间行 / chip 行把它撑到 ~170；
 * 横向行高、同槽堆叠间距、纵向槽行距都由卡高派生，写死就会「卡底戳出泳道行 +
 * 第二张压住第一张」。
 *
 * 此前的写法是每次数据变动都 `querySelectorAll(N)` + 逐个读 `offsetHeight`
 * （强制同步 layout）+ `new ResizeObserver` + observe(N)：打字防抖、加删一枚
 * chip、浮卡落点全都走一遍。这里改三件事：
 *
 * ① **观察器常驻**：ResizeObserver / MutationObserver 各建一次，只换观察目标；
 * ② **测量合并到一帧**：resize 事件只负责排程，真正的 `offsetHeight` 读取在
 *    rAF 里做一次——不再在 layout 阶段连读 N 次（那才是强制同步排版的来源）；
 * ③ **挂载即接管**：虚拟化滚动会换掉在画的卡，MutationObserver 盯 childList，
 *    新卡进树就补 observe（否则新卡长高了没人报，行高会压住它）。
 *
 * 测量范围是「当前在 DOM 里的卡」——虚拟化之后是可见的几十张，不随事件总数
 * 增长；取最大值，保证最高的那张卡撑开行高。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { CARD_H_FALLBACK } from "./axis-geometry";

const CARD_SELECTOR = ".ol-cellcard .ol-ev";

export function useMeasuredCardHeight(
  canvasRef: RefObject<HTMLElement | null>,
  /** 换 DOM 容器的输入（方向）；变则重绑观察目标 */
  revision: string,
): number {
  const [cardH, setCardH] = useState(CARD_H_FALLBACK);
  const observerRef = useRef<ResizeObserver | null>(null);
  const frameRef = useRef(0);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;

    const measure = (): void => {
      frameRef.current = 0;
      let max = 0;
      canvas.querySelectorAll<HTMLElement>(CARD_SELECTOR).forEach((el) => {
        max = Math.max(max, el.offsetHeight);
      });
      if (max > 0) setCardH((prev) => (Math.abs(prev - max) > 0.5 ? max : prev));
    };
    const schedule = (): void => {
      if (frameRef.current !== 0) return;
      frameRef.current = window.requestAnimationFrame(measure);
    };

    const observer = (observerRef.current ??= new ResizeObserver(schedule));
    /** 观察目标 = 当前在画的卡：滚动换卡时补上新的，已卸载的自动失效 */
    const retarget = (): void => {
      observer.disconnect();
      canvas.querySelectorAll<HTMLElement>(CARD_SELECTOR).forEach((el) => {
        observer.observe(el);
      });
    };

    retarget();
    // 首帧立刻量一次：等 rAF 会让第一屏按兜底高排版，行距肉眼可见地跳一下
    measure();

    const mutations = new MutationObserver(() => {
      retarget();
      schedule();
    });
    mutations.observe(canvas, { childList: true, subtree: true });

    return () => {
      mutations.disconnect();
      if (frameRef.current !== 0) {
        window.cancelAnimationFrame(frameRef.current);
        frameRef.current = 0;
      }
    };
  }, [canvasRef, revision]);

  // 卸载才真正放掉观察器（换目标只是 disconnect，见上）
  useEffect(
    () => () => {
      observerRef.current?.disconnect();
      observerRef.current = null;
    },
    [],
  );

  return cardH;
}
