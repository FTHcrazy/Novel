import { Button, Input } from "antd";
import { useEffect, useRef, useState } from "react";
import { CloseOutlined, DiffOutlined, SaveOutlined } from "@ant-design/icons";
import { diffLines, countDiff, type DiffLine } from "@/shared/novel/text-diff";
import { formatClock, formatThousands } from "../../novel-utils";
import type { NovelSnapshot } from "../../types";
import { fetchSnapshotContent } from "../../services/novel-service";
import {
  selectRightDrawer,
  useNovelViewStore,
} from "../../store/useNovelViewStore";
import "./index.scss";

interface SnapshotDrawerProps {
  snapshots: NovelSnapshot[];
  activeChapterId: string | null;
  /** 当前正文：手动版本「与当前对比」的右侧 */
  currentContent: string;
  onRollback: (snapshotId: string, snapshotTime: number) => void;
  /** 存为版本：备注由抽屉收集（空串 = 不写备注） */
  onSaveVersion: (label: string) => void;
}

/**
 * 抽屉里最多渲染多少行 diff。
 *
 * `diffLines` 本身不截断（行数是「改了多少」的依据），但 300px 宽的抽屉里
 * 渲染上千行只会卡住滚动 —— 展示取舍放在这里，结论仍取自完整结果。
 */
const DIFF_RENDER_LIMIT = 120;

/**
 * 历史快照抽屉（D1 / R3 + P1-6 手动版本）
 *
 * 右侧滑入 300px 的时间线：预览差异后一键回滚。
 * 回滚前可先看内容，回滚后当前正文自动存为新快照——回滚本身也可再回滚。
 *
 * 3.0.0 起时间线里混着两类条目：
 * - 自动快照（保存链路留的，环形 20 版）——「+512 字」；
 * - 手动版本（作者点「存为版本」）——带备注，**永不回收**，用「版本」标出来。
 * 两类共用一张表与同一套回滚路径，区别只在展示与回收策略。
 */
export default function SnapshotDrawer({
  snapshots,
  activeChapterId,
  currentContent,
  onRollback,
  onSaveVersion,
}: SnapshotDrawerProps) {
  /**
   * 开合从视图 store 读（P2-11 第三刀）：抽屉只有这一处用 open / onClose，
   * 原来由 `NovelPage.tsx` 传 `view.rightDrawer === "snapshot"` + `view.closeRightDrawer`。
   * 读派生值而不是 `snapshotOpen` 布尔 —— 与「右栏只有一格位置」的真相同源。
   */
  const open = useNovelViewStore(
    (state) => selectRightDrawer(state) === "snapshot",
  );
  const onClose = useNovelViewStore((state) => state.closeRightDrawer);
  const rootRef = useRef<HTMLElement>(null);
  /** 备注输入是否展开（null = 收起）：不常写备注的人不该先看到一排输入框 */
  const [labelDraft, setLabelDraft] = useState<string | null>(null);
  /** 当前展开对比的快照 id（同一时刻只展开一个，避免抽屉变成一屏绿红） */
  const [diffId, setDiffId] = useState<string | null>(null);

  /**
   * 点抽屉外部关闭 —— 与 SettingsDrawer 同一套战术（文档级 `mousedown` 分流，
   * 绝不 preventDefault，让同一次点击继续派发）。
   *
   * 此前快照抽屉只有 ✕ 与 Esc 两条关闭路径，点正文空白毫无反应，真机反馈成
   * 「这个抽屉关不掉」。触发它的是顶栏「⋯ → 历史快照」，菜单浮层渲染在 body 上
   * 不经过顶栏，所以「⋯」按钮与菜单项都要带 `data-drawer-keep-open="snapshot"`：
   * 否则 mousedown 先把抽屉关掉、同一次 click 又把它 toggle 回来（点了没反应）。
   */
  useEffect(() => {
    if (!open) return undefined;
    const handleMouseDown = (event: MouseEvent): void => {
      const node = rootRef.current;
      if (!node) return;
      const target = event.target;
      if (target instanceof Node && node.contains(target)) return;
      if (
        target instanceof Element &&
        target.closest('[data-drawer-keep-open="snapshot"]')
      ) {
        return;
      }
      onClose();
    };
    document.addEventListener("mousedown", handleMouseDown);
    return () => document.removeEventListener("mousedown", handleMouseDown);
  }, [open, onClose]);

  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) onClose();
    };
    if (!open) return undefined;
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [open, onClose]);

  /** 切章 / 关抽屉时收起输入与对比：留着会把上一章的 diff 显示在新章下面 */
  useEffect(() => {
    setLabelDraft(null);
    setDiffId(null);
  }, [activeChapterId, open]);

  // 对比内容按需取（P2-15：列表只回元数据）。请求序号防并发后到：
  // 连点两条快照的「对比」，慢的后到会覆盖先到的结果
  const [openDiff, setOpenDiff] = useState<{
    lines: DiffLine[];
    added: number;
    removed: number;
  } | null>(null);
  useEffect(() => {
    if (!diffId) {
      setOpenDiff(null);
      return;
    }
    const target = snapshots.find((snapshot) => snapshot.id === diffId);
    if (!target) {
      setOpenDiff(null);
      return;
    }
    let cancelled = false;
    fetchSnapshotContent(target.chapterId, target.id)
      .then((snapshotContent) => {
        if (cancelled || snapshotContent === null) return;
        const lines = diffLines(snapshotContent, currentContent);
        setOpenDiff({ lines, ...countDiff(lines) });
      })
      .catch(() => {
        /* 取正文失败：保持上一次 diff 或空态，好过凭空白屏 */
      });
    return () => {
      cancelled = true;
    };
  }, [diffId, snapshots, currentContent]);

  const manualCount = snapshots.filter((snapshot) => snapshot.kind === "manual").length;

  const submitLabel = (): void => {
    onSaveVersion((labelDraft ?? "").trim());
    setLabelDraft(null);
  };

  const renderDiffLine = (line: DiffLine, index: number) => (
    <span
      key={`${index}-${line.kind}`}
      className={`nv-snap__diff-line is-${line.kind}`}
    >
      {line.kind === "add" ? "+ " : line.kind === "del" ? "− " : "  "}
      {line.text || " "}
    </span>
  );

  return (
    <aside ref={rootRef} className={`nv-snap${open ? " is-open" : ""}`}>
      <header className="nv-snap__head">
        <b>历史快照</b>
        <span className="nv-snap__sub">
          · 自动 20 版{manualCount > 0 ? ` · 版本 ${manualCount} 个` : ""}
        </span>
        <Button aria-label="关闭" onClick={onClose}>
          <CloseOutlined />
        </Button>
      </header>

      <div className="nv-snap__body">
        {!activeChapterId ? (
          <p className="nv-snap__empty">选择章节后查看它的快照</p>
        ) : (
          <>
            {/* 存为版本：备注可空（不写就是「某时刻的版本」），回车即存 */}
            {labelDraft === null ? (
              <Button
                className="nv-snap__save"
                icon={<SaveOutlined />}
                onClick={() => setLabelDraft("")}
              >
                存为版本
              </Button>
            ) : (
              <div className="nv-snap__save-row">
                <Input
                  autoFocus
                  size="small"
                  maxLength={40}
                  value={labelDraft}
                  placeholder="给这一版起个名字（可空）"
                  aria-label="版本备注"
                  onChange={(event) => setLabelDraft(event.target.value)}
                  onPressEnter={submitLabel}
                />
                <Button size="small" type="primary" onClick={submitLabel}>
                  存下
                </Button>
                <Button size="small" onClick={() => setLabelDraft(null)}>
                  取消
                </Button>
              </div>
            )}

            {snapshots.length === 0 ? (
              <p className="nv-snap__empty">本章还没有快照</p>
            ) : (
              snapshots.map((snapshot, index) => (
                <section key={snapshot.id} className="nv-snap__item">
                  <span className="nv-snap__time">{formatClock(snapshot.createdAt)}</span>
                  {snapshot.kind === "manual" ? (
                    <span className="nv-snap__tag" title="手动存的版本，不参与自动回收">
                      {snapshot.label || "版本"}
                    </span>
                  ) : (
                    <span className="nv-snap__delta">
                      {snapshot.deltaWords > 0
                        ? `+${formatThousands(snapshot.deltaWords)} 字`
                        : "本章创建"}
                      {index === 0 && " · 当前"}
                    </span>
                  )}
                  <span className="nv-snap__actions">
                    <Button
                      size="small"
                      icon={<DiffOutlined />}
                      aria-label={`对比 ${formatClock(snapshot.createdAt)} 这一版`}
                      onClick={() =>
                        setDiffId((current) =>
                          current === snapshot.id ? null : snapshot.id,
                        )
                      }
                    >
                      对比
                    </Button>
                    {index !== 0 && (
                      <Button
                        size="small"
                        onClick={() => onRollback(snapshot.id, snapshot.createdAt)}
                      >
                        回滚
                      </Button>
                    )}
                  </span>
                  {diffId === snapshot.id && openDiff && (
                    <div className="nv-snap__diff">
                      <span className="nv-snap__diff-head">
                        相对当前正文：
                        <b className="is-add">+{openDiff.added}</b>{" "}
                        <b className="is-del">−{openDiff.removed}</b> 行
                      </span>
                      <div className="nv-snap__diff-body">
                        {openDiff.lines
                          .slice(0, DIFF_RENDER_LIMIT)
                          .map(renderDiffLine)}
                        {openDiff.lines.length > DIFF_RENDER_LIMIT && (
                          <span className="nv-snap__diff-more">
                            …还有 {openDiff.lines.length - DIFF_RENDER_LIMIT} 行，
                            回滚前可在正文里看全文
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </section>
              ))
            )}
          </>
        )}
      </div>
    </aside>
  );
}
