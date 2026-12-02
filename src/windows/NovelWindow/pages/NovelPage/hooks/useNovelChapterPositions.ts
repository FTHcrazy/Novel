/**
 * 续写位置记忆（R6 / D-04，P2-11 第三刀：从 `useNovelPage` 拆出）
 *
 * 光标 / 滚动变化防抖落库 + 每章位置表 + 切章时的恢复点。整块搬走的原因：
 * 位置表的 ref 所有权、防抖定时器与「渲染期读 ref 的恢复点」是同一条纪律的
 * 三段 —— 拆成两处就会出现「ref 在 A、恢复点在 B」的所有权裂缝。
 *
 * 为什么恢复点允许在渲染期读 ref：位置表是**打开即定**的只读快照（装载一次，
 * 之后只在 effect 里写），本就不该触发重渲染；改成 state 反而会多一次
 * 「先画在顶部、再跳回去」的闪跳 —— 正是 D-04 要消掉的那个观感。
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import { POSITION } from "../novel-config";
import type { ChapterPositionMap, RestorePosition } from "../novel-utils";
import {
  chapterRestorePosition,
  parseChapterPositions,
  parseJsonOrNull,
  putChapterPosition,
} from "../novel-utils";
import {
  fetchChapterPositions,
  saveChapterPositions,
  saveLastPosition,
} from "../services/novel-service";

export interface NovelChapterPositionsDeps {
  activeWorkId: string;
  activeChapterId: string | null;
  /** 上次关闭窗口时的位置（R6）：仅启动恢复用，消费一次后即被置空 */
  lastPosition: RestorePosition | null;
}

export function useNovelChapterPositions(deps: NovelChapterPositionsDeps) {
  const { activeWorkId, activeChapterId, lastPosition } = deps;

  const positionRef = useRef({ cursor: 0, scrollTop: 0 });
  const positionTimerRef = useRef(0);
  /**
   * 每章位置表（D-04）：`chapterId → {cursor, scrollTop, savedAt}`。
   *
   * 放 ref 不放 state：它只在切章 / 卸载时读写，进渲染会白白多一轮重渲染；
   * 「切到哪一章读哪一条」由 `chapterSeed` 这个 memo 在渲染期取值（见下）。
   */
  const chapterPositionsRef = useRef<ChapterPositionMap>({});
  /** `positionRef` 当前记录的是哪一章：切章时据此把它写进表，否则会记到新章名下 */
  const positionChapterRef = useRef<string>("");
  /** 位置表只装载一次（lastPosition 消费后置空会触发依赖变化，不能跟着重读） */
  const positionsLoadedRef = useRef(false);

  // 装载位置表，并把 lastPosition 合并进来
  useEffect(() => {
    if (positionsLoadedRef.current) return undefined;
    positionsLoadedRef.current = true;
    let cancelled = false;
    void fetchChapterPositions()
      .then((raw) => {
        if (cancelled) return;
        const parsed = parseChapterPositions(parseJsonOrNull(raw));
        // 关窗时来不及落表：最后那一章的位置只存在于 position 键里，
        // 不合并的话「刚关掉重开」这一章会回到章顶 —— 恰好是最需要记住的那章
        const last = lastPosition;
        chapterPositionsRef.current = last
          ? putChapterPosition(
              parsed,
              last.chapterId,
              last.cursor,
              last.scrollTop,
              Date.now(),
            )
          : parsed;
      })
      .catch(() => {
        // 读不到就当空表：位置只是「下次落哪」的提示，不是数据，不打断装载
      });
    return () => {
      cancelled = true;
    };
    // 只看挂载那一刻的 lastPosition：它随后会被消费置空，跟着重读会丢掉刚合并的条目
  }, []);

  const savePositionNow = useCallback((): void => {
    window.clearTimeout(positionTimerRef.current);
    if (!activeWorkId || !activeChapterId) return;
    void saveLastPosition({
      workId: activeWorkId,
      chapterId: activeChapterId,
      cursor: positionRef.current.cursor,
      scrollTop: positionRef.current.scrollTop,
      savedAt: Date.now(),
    });
  }, [activeWorkId, activeChapterId]);

  const schedulePositionSave = useCallback((): void => {
    window.clearTimeout(positionTimerRef.current);
    positionTimerRef.current = window.setTimeout(savePositionNow, POSITION.debounceMs);
  }, [savePositionNow]);

  const handleCursorChange = useCallback(
    (head: number): void => {
      positionRef.current.cursor = head;
      schedulePositionSave();
    },
    [schedulePositionSave],
  );

  const handleScrollChange = useCallback(
    (scrollTop: number): void => {
      positionRef.current.scrollTop = scrollTop;
      schedulePositionSave();
    },
    [schedulePositionSave],
  );

  /**
   * 切章时的恢复点（D-04）。
   *
   * 在**渲染期**取而不是先 setState 再下发：EditorPane 的恢复 effect 以
   * `restore` 的身份为信号，晚一拍就会先按「新章从第一行开始」滚到顶、
   * 下一帧再跳到记录位置 —— 用户看到的是一次可见的闪跳。
   *
   * 依赖只放章节 id：自动保存会不断产生新的 chapter 对象，跟着它重算会让
   * `restore` 每次都是新对象，EditorPane 的 effect 随之每渲染一次就重滚一遍。
   */
  const chapterSeed = useMemo(
    () =>
      activeChapterId && activeWorkId
        ? chapterRestorePosition(
            // eslint-disable-next-line react-hooks/refs -- 见上：这是**有意的**渲染期快照
            chapterPositionsRef.current,
            activeWorkId,
            activeChapterId,
          )
        : null,
    [activeChapterId, activeWorkId],
  );

  // 换章 / 换作品：先把上一章的最终位置写进表，再把新章的记录装进 positionRef
  useEffect(() => {
    const previousId = positionChapterRef.current;
    if (previousId && previousId !== activeChapterId) {
      chapterPositionsRef.current = putChapterPosition(
        chapterPositionsRef.current,
        previousId,
        positionRef.current.cursor,
        positionRef.current.scrollTop,
        Date.now(),
      );
      void saveChapterPositions(chapterPositionsRef.current);
    }
    positionChapterRef.current = activeChapterId ?? "";
    const seed =
      activeChapterId && activeWorkId
        ? chapterPositionsRef.current[activeChapterId]
        : undefined;
    positionRef.current = seed
      ? { cursor: seed.cursor, scrollTop: seed.scrollTop }
      : { cursor: 0, scrollTop: 0 };
    schedulePositionSave();
  }, [activeChapterId, activeWorkId, schedulePositionSave]);

  // 卸载：清定时器，并把当前章的位置落表（关窗时 lastPosition 已写过，这里补表）
  useEffect(
    () => () => {
      window.clearTimeout(positionTimerRef.current);
      const chapterId = positionChapterRef.current;
      if (!chapterId) return;
      const next = putChapterPosition(
        chapterPositionsRef.current,
        chapterId,
        positionRef.current.cursor,
        positionRef.current.scrollTop,
        Date.now(),
      );
      void saveChapterPositions(next);
    },
    [],
  );

  return { handleCursorChange, handleScrollChange, chapterSeed, savePositionNow };
}
