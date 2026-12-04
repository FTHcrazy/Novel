/**
 * 池子里的单行要素（S2 / S4）
 *
 * 单独成组件而不是内联在 `EntityPool` 的 map 里：行内需要「点选 / 拖出 / 上图或移出」
 * 三种意图，键盘导航的回调要一路透传；内联写法会让池子组件同时承担列表渲染与
 * 行级交互，且 `onKeyDown` 里读容器的 ref 会被 React 编译器的 ref 规则判为
 * 「渲染期读 ref」。
 *
 * 行本身仍是 antd `Button`（键盘可达 / focus 环 / 禁用语义），外观在
 * `index.scss` 里用清零点 mixin 重绘。
 *
 * **memo + 自定义比较（审阅 P1-15）**：`doc` 每次重建都会换出一批新的节点对象，
 * 默认的引用比较根本拦不住 —— 拖一次节点，池子里几百行全部重渲染。行上真正
 * 影响像素的只有 id / 名称 / 是否上图 / 关联数 / 类型名 / 是否选中，判据见
 * `compare.ts`（纯函数，单测直接钉住）。
 */
import { memo } from "react";
import { Button, Tooltip } from "antd";
import { MinusCircleOutlined, PlusCircleOutlined } from "@ant-design/icons";
import { REL_NODE_DND_TYPE } from "../../dnd";
import { samePoolRow, type PoolRowProps } from "./compare";
import "./index.scss";

function PoolRow({
  node,
  typeLabel,
  selected,
  onSelect,
  onAdd,
  onRemove,
  onKeyDown,
}: PoolRowProps) {
  return (
    <li className={`rel-pool__row${selected ? " is-selected" : ""}`}>
      <Button
        type="text"
        block
        draggable
        className={`rel-pool__item${node.linked ? "" : " is-off"}`}
        // 方向键导航只认这一个锚点（行尾按钮保持原生行为，不进循环）
        data-pool-row={node.id}
        onClick={() => onSelect(node.id)}
        onKeyDown={(event) => onKeyDown(event, node)}
        onDragStart={(event) => {
          event.dataTransfer.setData(REL_NODE_DND_TYPE, node.id);
          event.dataTransfer.effectAllowed = "move";
        }}
        title={`${typeLabel} · ${node.name}`}
      >
        <span className="rel-pool__name">{node.name}</span>
        {node.linked ? (
          <span className="rel-pool__state is-on">图上</span>
        ) : node.relationCount > 0 ? (
          <span className="rel-pool__state is-related">有关联</span>
        ) : (
          <span className="rel-pool__state">未上图</span>
        )}
      </Button>

      {node.linked ? (
        <Tooltip title="从画布移出（关系不会删）">
          <Button
            type="text"
            size="small"
            className="rel-pool__act"
            aria-label={`把「${node.name}」从画布移出`}
            icon={<MinusCircleOutlined />}
            onClick={() => onRemove(node.id)}
          />
        </Tooltip>
      ) : (
        <Tooltip title="放到画布上">
          <Button
            type="text"
            size="small"
            className="rel-pool__act"
            aria-label={`把「${node.name}」放到画布上`}
            icon={<PlusCircleOutlined />}
            onClick={() => onAdd(node.id)}
          />
        </Tooltip>
      )}
    </li>
  );
}

export default memo(PoolRow, samePoolRow);
