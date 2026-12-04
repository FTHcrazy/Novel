/**
 * 输入框本地回显 + 防抖落库（审阅 P1-6）
 *
 * 为什么不直接在 `onChange` 里写 store：搜索框每敲一个字都会写 `query`，
 * 而 `query` 是三个视图（画布 / 托盘 / 列表）的检索输入 —— 一次击键触发三处
 * 全量扫描 + 整画布重渲染。输入框自己的值是即时的（不能卡手），落库那一步
 * 等 120ms 静默再说。
 *
 * 外部值优先：切换项目、点「清空」等外部动作改了 `external`，本地草稿立刻
 * 跟随（否则框里会留着上一个项目的关键词）。
 */
import { useCallback, useEffect, useRef, useState } from "react";

export function useDebouncedSync<T>(
  external: T,
  commit: (value: T) => void,
  delay = 120,
): [T, (next: T) => void, () => void] {
  const [draft, setDraft] = useState<T>(external);
  /** 草稿的即时值：`flush` 要拿最新的，不能等 setState 落地 */
  const draftRef = useRef<T>(external);
  const timerRef = useRef<number | null>(null);

  const cancel = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const update = useCallback(
    (next: T) => {
      draftRef.current = next;
      setDraft(next);
      cancel();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        commit(next);
      }, delay);
    },
    [cancel, commit, delay],
  );

  /** 立即生效（回车 / 点清空）：跳过等待，避免「按了回车还得再等 120ms」 */
  const flush = useCallback(() => {
    if (timerRef.current === null) return;
    cancel();
    commit(draftRef.current);
  }, [cancel, commit]);

  // 外部值变了就覆盖草稿（含「切项目清空搜索」这类非本输入框发起的变更）
  useEffect(() => {
    draftRef.current = external;
    setDraft(external);
  }, [external]);

  useEffect(() => cancel, [cancel]);

  return [draft, update, flush];
}
