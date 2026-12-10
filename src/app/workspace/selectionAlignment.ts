import type { DesignNode } from '../../core/document/types';
import type { Alignment, DistributionAxis } from '../../engines/canvas/geometry';
import { alignNodes, distributeNodes } from '../../engines/canvas/geometry';

type AlignmentBounds = { x: number; y: number; width: number; height: number };

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function getVisualPosition(node: DesignNode): { x: number; y: number } {
  return {
    x: node.x + (node.visualOffset?.x ?? 0),
    y: node.y + (node.visualOffset?.y ?? 0),
  };
}

function isInFlowChild(node: DesignNode, nodeById: ReadonlyMap<string, DesignNode>): boolean {
  if (!node.parentId) return false;
  const parent = nodeById.get(node.parentId);
  if (!parent?.layout || parent.layout.mode === 'none') return false;
  const position = node.layoutChild?.position;
  return position !== 'absolute' && position !== 'fixed' && position !== 'sticky';
}

function translateForAlignment(
  node: DesignNode,
  dx: number,
  dy: number,
  nodeById: ReadonlyMap<string, DesignNode>,
): DesignNode {
  if (Math.abs(dx) < 0.005 && Math.abs(dy) < 0.005) return node;
  if (isInFlowChild(node, nodeById)) {
    return {
      ...node,
      visualOffset: {
        x: round2((node.visualOffset?.x ?? 0) + dx),
        y: round2((node.visualOffset?.y ?? 0) + dy),
      },
    };
  }
  return {
    ...node,
    x: round2(node.x + dx),
    y: round2(node.y + dy),
  };
}

function getAlignmentDelta(
  node: AlignmentBounds,
  bounds: AlignmentBounds,
  alignment: Alignment,
): { dx: number; dy: number } {
  switch (alignment) {
    case 'left':
      return { dx: bounds.x - node.x, dy: 0 };
    case 'horizontal-center':
      return { dx: bounds.x + (bounds.width - node.width) / 2 - node.x, dy: 0 };
    case 'right':
      return { dx: bounds.x + bounds.width - node.width - node.x, dy: 0 };
    case 'top':
      return { dx: 0, dy: bounds.y - node.y };
    case 'vertical-center':
      return { dx: 0, dy: bounds.y + (bounds.height - node.height) / 2 - node.y };
    case 'bottom':
      return { dx: 0, dy: bounds.y + bounds.height - node.height - node.y };
  }
}

function getParentContentBounds(parent: DesignNode): AlignmentBounds {
  const padding = parent.layout && parent.layout.mode !== 'none'
    ? parent.layout.padding
    : { top: 0, right: 0, bottom: 0, left: 0 };
  const left = padding.left ?? 0;
  const right = padding.right ?? 0;
  const top = padding.top ?? 0;
  const bottom = padding.bottom ?? 0;
  return {
    x: parent.x + left,
    y: parent.y + top,
    width: Math.max(0, parent.width - left - right),
    height: Math.max(0, parent.height - top - bottom),
  };
}

/**
 * Align one selected child to its immediate parent container's content box.
 * In Stack/Grid the item stays in its solver-owned slot; only its visualOffset changes.
 */
export function alignNodeToParentContainer(
  node: DesignNode,
  parent: DesignNode,
  alignment: Alignment,
): DesignNode {
  const current = getVisualPosition(node);
  const currentBounds = { x: current.x, y: current.y, width: node.width, height: node.height };
  const delta = getAlignmentDelta(currentBounds, getParentContentBounds(parent), alignment);
  const nodeById = new Map<string, DesignNode>([[parent.id, parent]]);
  return translateForAlignment(node, delta.dx, delta.dy, nodeById);
}

/**
 * Align multiple selected nodes to the selection bounds, just like the Canvas toolbar.
 * For Stack/Grid flow children, preserve the solver-owned slot and apply only the visual delta.
 */
export function alignSelectionWithoutBreakingLayout(
  nodes: readonly DesignNode[],
  allNodes: readonly DesignNode[],
  alignment: Alignment,
): DesignNode[] {
  if (nodes.length < 2) return [...nodes];
  const nodeById = new Map(allNodes.map((node) => [node.id, node]));
  const visualNodes = nodes.map((node) => {
    const visual = getVisualPosition(node);
    return { ...node, x: visual.x, y: visual.y };
  });
  const aligned = alignNodes(visualNodes, alignment);
  const alignedById = new Map(aligned.map((node) => [node.id, node]));
  return nodes.map((node) => {
    const target = alignedById.get(node.id);
    if (!target) return node;
    const visual = getVisualPosition(node);
    return translateForAlignment(node, target.x - visual.x, target.y - visual.y, nodeById);
  });
}

/** Distribute selected nodes without writing over Stack/Grid solver-owned x/y slots. */
export function distributeSelectionWithoutBreakingLayout(
  nodes: readonly DesignNode[],
  allNodes: readonly DesignNode[],
  axis: DistributionAxis,
): DesignNode[] {
  if (nodes.length < 3) return [...nodes];
  const nodeById = new Map(allNodes.map((node) => [node.id, node]));
  const visualNodes = nodes.map((node) => {
    const visual = getVisualPosition(node);
    return { ...node, x: visual.x, y: visual.y };
  });
  const distributed = distributeNodes(visualNodes, axis);
  const distributedById = new Map(distributed.map((node) => [node.id, node]));
  return nodes.map((node) => {
    const target = distributedById.get(node.id);
    if (!target) return node;
    const visual = getVisualPosition(node);
    return translateForAlignment(node, target.x - visual.x, target.y - visual.y, nodeById);
  });
}
