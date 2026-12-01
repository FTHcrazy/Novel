import { Button } from "antd";
import { WarningFilled } from "@ant-design/icons";
import { formatClock } from "../../novel-utils";
import type { NovelRecovery } from "../../types";
import "./index.scss";

interface RestoreBannerProps {
  recovery: NovelRecovery;
  onAcknowledge: () => void;
  /** 直达出问题的那一章并展开历史快照抽屉 */
  onOpenSnapshots: () => void;
}

/**
 * 崩溃恢复横幅（设计方案 §07 🛡️）
 *
 * ⚠️ 文案只说**检测到的事实**：主进程只做「快照与正文不一致」的判定，并不回写
 * 正文。此前写「已恢复至 X 点的自动快照」会让用户以为稿子已经救回来了，从而
 * 不再核对 —— 而那一秒恰恰最需要他确认。
 *
 * 真正的恢复动作必须由用户发起（快照抽屉里回滚；回滚前会自动把当前正文存一版，
 * 所以回滚本身也可再回滚），因此这里给的是「查看快照」而不是「恢复」。
 *
 * 刻意不提供「放弃恢复」：丢稿风险不该交给用户在一秒内判断；点「知道了」只是
 * 收起横幅，快照仍在抽屉里等他。
 */
export default function RestoreBanner({
  recovery,
  onAcknowledge,
  onOpenSnapshots,
}: RestoreBannerProps) {
  const chapterLabel = recovery.chapterTitle || "当前章";
  return (
    <div className="nv-recbar" role="status">
      <WarningFilled className="nv-recbar__icon" />
      <span className="nv-recbar__text">
        上次未正常退出：{chapterLabel} 有一份 {formatClock(recovery.snapshotTime)}{" "}
        的自动快照与当前正文不一致（相差 {recovery.deltaWords} 字）
      </span>
      <Button className="nv-recbar__act" onClick={onOpenSnapshots}>
        查看快照
      </Button>
      <Button className="nv-recbar__act" onClick={onAcknowledge}>
        知道了
      </Button>
    </div>
  );
}
