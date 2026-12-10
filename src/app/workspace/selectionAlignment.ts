import { isShapeContainerNode } from '../../core/document/layers';
import type { DesignNode } from '../../core/document/types';
import type { Alignment, DistributionAxis } from '../../engines/canvas/geometry';
import { alignNodes, distributeNodes } from '../../engines/canvas/geometry';

type AlignmentBounds = { x: number; y: number; width: number; height: number };

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isFrameContainer(node: DesignNode): boolean {
  return node.type === 'frame' || isShapeContainerNode(node);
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

function getFrameAncestorChain(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): DesignNode[] {
  const frames: DesignNode[] = [];
  const visited = new Set<string>([node.id]);
  let parentId = node.parentId;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = nodeById.get(parentId);
    if (!parent) break;
    if (isFrameContainer(parent)) frames.push(parent);
    parentId = parent.parentId;
  }
  return frames;
}

/** Returns the nearest enclosing Frame, even when the selected layer is nested in Groups. */
export function findNearestFrameAncestor(
  node: DesignNode,
  allNodes: readonly DesignNode[],
): DesignNode | null {
  const nodeById = new Map(allNodes.map((candidate) => [candidate.id, candidate]));
  return getFrameAncestorChain(node, nodeById)[0] ?? null;
}

/** Returns the closest Frame that contains every selected layer. */
export function findSharedFrameAncestor(
  nodes: readonly DesignNode[],
  allNodes: readonly DesignNode[],
): DesignNode | null {
  if (nodes.length === 0) return null;
  const nodeById = new Map(allNodes.map((node) => [node.id, node]));
  const candidates = getFrameAncestorChain(nodes[0], nodeById);
  for (const frame of candidates) {
    const containsEveryNode = nodes.every((node) =>
      getFrameAncestorChain(node, nodeById).some((ancestor) => ancestor.id === frame.id),
    );
    if (containsEveryNode) return frame;
  }
  return null;
}

/** Align one selected child to a parent container's content box. */
export function alignNodeToParentContainer(
  node: DesignNode,
  parent: DesignNode,
  alignment: Alignment,
  allNodes: readonly DesignNode[] = [parent, node],
): DesignNode {
  const current = getVisualPosition(node);
  const currentBounds = { x: current.x, y: current.y, width: node.width, height: node.height };
  const delta = getAlignmentDelta(currentBounds, getParentContentBounds(parent), alignment);
  const nodeById = new Map(allNodes.map((candidate) => [candidate.id, candidate]));
  nodeById.set(parent.id, parent);
  return translateForAlignment(node, delta.dx, delta.dy, nodeById);
}

/** Align every selected item to one shared Frame's content box, not to the selection bounds. */
export function alignSelectionToFrame(
  nodes: readonly DesignNode[],
  allNodes: readonly DesignNode[],
  frame: DesignNode,
  alignment: Alignment,
): DesignNode[] {
  const nodeById = new Map(allNodes.map((node) => [node.id, node]));
  const targetBounds = getParentContentBounds(frame);
  return nodes.map((node) => {
    const visual = getVisualPosition(node);
    const currentBounds = { x: visual.x, y: visual.y, width: node.width, height: node.height };
    const delta = getAlignmentDelta(currentBounds, targetBounds, alignment);
    return translateForAlignment(node, delta.dx, delta.dy, nodeById);
  });
}

/** Distribute Frame children evenly from the Frame content start to its content end. */
export function distributeSelectionWithinFrame(
  nodes: readonly DesignNode[],
  allNodes: readonly DesignNode[],
  frame: DesignNode,
  axis: DistributionAxis,
): DesignNode[] {
  if (nodes.length < 3) return [...nodes];
  const nodeById = new Map(allNodes.map((node) => [node.id, node]));
  const bounds = getParentContentBounds(frame);
  const positionKey = axis === 'horizontal' ? 'x' : 'y';
  const sizeKey = axis === 'horizontal' ? 'width' : 'height';
  const start = axis === 'horizontal' ? bounds.x : bounds.y;
  const length = axis === 'horizontal' ? bounds.width : bounds.height;
  const sorted = [...nodes].sort((a, b) => {
    const visualA = getVisualPosition(a);
    const visualB = getVisualPosition(b);
    const primaryDifference = visualA[positionKey] - visualB[positionKey];
    if (primaryDifference !== 0) return primaryDifference;
    const secondaryKey = axis === 'horizontal' ? 'y' : 'x';
    return visualA[secondaryKey] - visualB[secondaryKey] || a.id.localeCompare(b.id);
  });
  const occupied = sorted.reduce((total, node) => total + node[sizeKey], 0);
  const gap = (length - occupied) / (sorted.length - 1);
  const targetPositions = new Map<string, number>();
  let cursor = start;
  for (const node of sorted) {
    targetPositions.set(node.id, round2(cursor));
    cursor += node[sizeKey] + gap;
  }
  return nodes.map((node) => {
    const current = getVisualPosition(node);
    const target = targetPositions.get(node.id);
    if (target === undefined) return node;
    const delta = target - current[positionKey];
    return translateForAlignment(
      node,
      axis === 'horizontal' ? delta : 0,
      axis === 'vertical' ? delta : 0,
      nodeById,
    );
  });
}

/** Original Canvas behavior: align selected layers to their combined selection bounds. */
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

/** Original Canvas behavior: distribute selected layers across the selection's own bounds. */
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
