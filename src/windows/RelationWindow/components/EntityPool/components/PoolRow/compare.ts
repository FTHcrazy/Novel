/**
 * 池子行的重渲染判据（审阅 P1-15）
 *
 * 单独成文件而不是写在组件里：组件文件只能导出组件（react-refresh 规则），
 * 而这份判据是纯函数、要被单测直接钉住。
 *
 * 判据只认「行上真正影响像素的字段」：`doc` 每次重建都会换出一批新的节点对象，
 * 默认的引用比较根本拦不住——拖一次节点，池子里几百行全部重渲染。别名与简介
 * 只参与池子的检索（在父层算），行内不显示，故意不进比较。
 */
import type { KeyboardEvent } from "react";
import type { RelationGraphNode } from "@/shared/novel/relation-graph";

export interface PoolRowProps {
  node: RelationGraphNode;
  /** 类型显示名，用于 title（「角色 · 林晚」） */
  typeLabel: string;
  selected: boolean;
  onSelect: (nodeId: string) => void;
  onAdd: (nodeId: string) => void;
  onRemove: (nodeId: string) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>, node: RelationGraphNode) => void;
}

export function samePoolRow(prev: PoolRowProps, next: PoolRowProps): boolean {
  const a = prev.node;
  const b = next.node;
  return (
    prev.selected === next.selected &&
    prev.typeLabel === next.typeLabel &&
    prev.onSelect === next.onSelect &&
    prev.onAdd === next.onAdd &&
    prev.onRemove === next.onRemove &&
    prev.onKeyDown === next.onKeyDown &&
    a.id === b.id &&
    a.name === b.name &&
    a.linked === b.linked &&
    a.relationCount === b.relationCount
  );
}
