/**
 * 行囊 / 关系图 / 地图三个独立窗口的桥（P2-11 第三刀：从 `useNovelPage` 拆出）
 *
 * 「打开（loading + 超时兜底）→ 可见回执复位 → 上下文广播」是一条完整协议，
 * 三段必须住在一起：packOpening 的复位依赖回执监听，nonce 参与广播签名。
 * 关系图与地图窗口共用同一套「零作品守卫」口径（地图例外：纯编辑器
 * 暂无 workId 绑定，先画图再绑书是合法路径）。
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { useNovelViewState } from "./useNovelViewState";

export interface NovelPackBridgeDeps {
  activeWorkId: string;
  activeChapterId: string | null;
  view: Pick<ReturnType<typeof useNovelViewState>, "showToast">;
}

export function useNovelPackBridge(deps: NovelPackBridgeDeps) {
  const { activeWorkId, activeChapterId, view } = deps;

  /**
   * 行囊窗口上下文的「代号」：重置模板 / 清库重播后 +1。
   *
   * 为什么需要它：`seedTemplateBook` 是**同 workId**（模板书 id 固定为
   * `tpl-w`）的清库重播种，行囊数据被连库清掉重播。PackWindow 的宿主按
   * `workId#nonce` 做 key，同 workId 不会重挂载 —— 它持重置前内存文档，
   * 下一次保存（手动 / 自动）会把旧文档盖回重播种数据（角色行都已重建，
   * 写回去的还是旧 characterId 的孤儿数据）。代号变化强制重挂载 → 重新装载。
   */
  const [packNonce, setPackNonce] = useState(0);
  /**
   * 「正在打开行囊」态（REQ-054）。
   *
   * 行囊是**独立窗口**：首次创建要等整个 SPA 装载完（dev 下 1–3s），这段时间
   * 屏幕上什么都不会发生 —— 作者会以为点了没反应，于是再点一次；第二次恰好命中
   * 装载完成前后，就成了「要点两次才弹出行囊窗口」。
   *
   * 所以点击即置位（顶栏那颗按钮转 loading），主进程在窗口**真正可见**时回执
   * `pack-window-shown` 复位。另有超时兜底：回执丢了也不要把按钮永久钉住。
   */
  const [packOpening, setPackOpening] = useState(false);
  /** 回执可能永远不来（窗口装载失败且被关掉），兜底时长按 dev 最慢路径留够余量 */
  const PACK_OPENING_TIMEOUT_MS = 8000;
  const packOpeningTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * 唤起行囊窗口（单实例；已开则聚焦）。上下文随打开请求携带。
   *
   * 零作品必须有守卫（P2-5）：空 workId 一路放行的话，主进程会播种
   * `work_id=''` 的垃圾角色行（下次打开还复用它），行囊窗口也只能显示
   * 一份空壳。这里给出明确提示，快捷键（Ctrl+Shift+B）与顶栏按钮都走本入口，
   * 一个口子拦全。
   */
  const openPackWindow = useCallback((): void => {
    if (!activeWorkId) {
      view.showToast("先创建一部作品，再打开行囊", "warning");
      return;
    }
    // 先给反馈再发 IPC：窗口装载期间屏幕上只有这颗按钮能动，
    // 没有它作者只会看到「点了没反应」（见 packOpening 的注释）
    setPackOpening(true);
    if (packOpeningTimerRef.current) clearTimeout(packOpeningTimerRef.current);
    packOpeningTimerRef.current = setTimeout(() => {
      packOpeningTimerRef.current = null;
      setPackOpening(false);
    }, PACK_OPENING_TIMEOUT_MS);
    window.electronAPI?.send("pack-window-open", {
      workId: activeWorkId,
      chapterId: activeChapterId ?? "",
      nonce: packNonce,
    });
  }, [activeWorkId, activeChapterId, packNonce, view]);

  /**
   * 唤起人物关系网络独立窗口（R27，单实例；已开则聚焦）。
   *
   * 零作品同样必须拦：图窗口没有 workId 只能显示空壳，后续写回还会落错书。
   * 与行囊窗口同一条守卫口径（一个口子拦全）。
   */
  const openRelationWindow = useCallback((): void => {
    if (!activeWorkId) {
      view.showToast("先创建一部作品，再打开人物关系网络", "warning");
      return;
    }
    window.electronAPI?.send("relation-window-open", {
      workId: activeWorkId,
    });
  }, [activeWorkId, view]);

  /**
   * 唤起架空地图独立窗口（R28 / MapWindow，单实例；已开则聚焦）。
   *
   * 与 openRelationWindow 不同，这里**不拦零作品**：MapWindow 当前是纯独立
   * 编辑器（数据模型尚无 workId 绑定），先画地图再绑定作品是合法路径。
   * 作品绑定留待数据模型接入 workId 后（Phase 2+）再加守卫。
   */
  const openMapWindow = useCallback((): void => {
    window.electronAPI?.send("map-window-open", null);
  }, []);

  /**
   * 行囊窗口「真的可见」的回执（主进程 `notifyPackShown` → `pack-window-shown`）。
   *
   * 收到即复位 loading；同时清掉兜底定时器 —— 两者谁先到都行，
   * 但都必须保证不残留一个「8 秒后才复位」的幽灵定时器。
   */
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.receive) return undefined;
    const unsubscribe = api.receive("pack-window-shown", () => {
      if (packOpeningTimerRef.current) {
        clearTimeout(packOpeningTimerRef.current);
        packOpeningTimerRef.current = null;
      }
      setPackOpening(false);
    });
    return () => {
      unsubscribe();
      if (packOpeningTimerRef.current) {
        clearTimeout(packOpeningTimerRef.current);
        packOpeningTimerRef.current = null;
      }
    };
  }, []);

  /**
   * 行囊窗口主动跟进：作品 / 章节变化（含编辑器首挂载）即广播新上下文。
   * PackWindow 收到后 flush 旧作品草稿（重挂载兜底）并重新装载 bundle。
   * 签名去重：同一上下文不重复广播，避免数据 hook 的中间态抖动连发。
   *
   * `nonce` 参与签名与依赖：重置后 workId / chapterId 可能都没变，只有它
   * 能区分「真的换了书」与「同一本书被清库重播了」。
   *
   * 空 workId 也广播（作品被删光）：行囊窗口据此退回占位态，而不是一直
   * 显示已删作品的旧文档；App 侧按空串不装载，不会触发建行。
   */
  const workContextRef = useRef("");
  useEffect(() => {
    const chapterId = activeChapterId ?? "";
    const signature = `${activeWorkId}\u0000${chapterId}\u0000${packNonce}`;
    if (workContextRef.current === signature) return;
    workContextRef.current = signature;
    void window.electronAPI?.windowAPI?.broadcast("novel-work-changed", {
      workId: activeWorkId,
      chapterId,
      nonce: packNonce,
    });
  }, [activeWorkId, activeChapterId, packNonce]);

  return { openPackWindow, openRelationWindow, openMapWindow, packOpening, setPackNonce };
}
