/**
 * 时间段「改长度…」弹框（右键时间段 → ⤢）
 *
 * 从 OutlineAxis 拆出（AGENTS §6.2.2）：只读写自己那一份草稿值，落库走
 * store 的 patchEra，与画布几何 / 渲染无关。起点不动，只改跨几格。
 */
import { InputNumber, Modal } from "antd";
import { useOutlineStore } from "../../store/useOutlineStore";

export interface EraLengthDraft {
  id: string;
  from: number;
  /** 跨几格（≥ 1） */
  len: number;
}

export default function EraLengthModal({
  value,
  onChange,
  onClose,
}: {
  value: EraLengthDraft | null;
  onChange: (next: EraLengthDraft) => void;
  onClose: () => void;
}) {
  const events = useOutlineStore((s) => s.events);
  const patchEra = useOutlineStore((s) => s.patchEra);
  return (
    <Modal
      title="改时间段长度"
      open={value !== null}
      okText="保存"
      cancelText="取消"
      onCancel={onClose}
      onOk={() => {
        if (!value) return;
        const len = Math.max(1, Math.round(value.len));
        void patchEra(value.id, {
          fromSlot: value.from,
          toSlot: value.from + len - 1,
        });
        onClose();
      }}
    >
      {value && (
        <div className="ol-erarange">
          <div className="ol-erarange__row">
            <span>第</span>
            <InputNumber
              min={1}
              value={value.from + 1}
              onChange={(next) =>
                onChange({ ...value, from: Math.max(0, (next ?? 1) - 1) })
              }
            />
            <span>格起，共</span>
            <InputNumber
              min={1}
              value={value.len}
              onChange={(next) =>
                onChange({ ...value, len: Math.max(1, next ?? 1) })
              }
            />
            <span>格</span>
          </div>
          {(() => {
            // 段内的卡不能被框甩出去：给出该段实际需要的最短长度
            const slots = events
              .filter(
                (event) =>
                  event.laneId !== null &&
                  event.slot >= value.from &&
                  event.slot <= value.from + Math.max(1, value.len) - 1,
              )
              .map((event) => event.slot);
            if (slots.length === 0) return null;
            const span = Math.max(...slots) - value.from + 1;
            if (span <= Math.max(1, value.len)) return null;
            return (
              <div className="ol-erarange__hint">
                这段里已有卡片，最短 {span} 格（框不会把自己的事件甩到外面）
              </div>
            );
          })()}
        </div>
      )}
    </Modal>
  );
}
