import { getEffectiveLayerStates } from './layers';
import { createFrameNode } from './factory';
import type { DesignNode, FrameNode } from './types';

export interface FrameNestingBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Tolerance for floating-point containment/equality only. */
export const FRAME_NESTING_EPSILON_PX = 0.1;

function getContentBounds(parent: FrameNode): FrameNestingBounds {
  const padding =
    parent.layout && parent.layout.mode !== 'none'
      ? parent.layout.padding
      : { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    x: parent.x + padding.left,
    y: parent.y + padding.top,
    width: Math.max(0, parent.width - padding.left - padding.right),
    height: Math.max(0, parent.height - padding.top - padding.bottom),
  };
}

/**
 * Auto-nesting currently uses axis-aligned Frame bounds. Skip rotated/scaled parents
 * rather than guessing their transformed interior and nesting a new Frame incorrectly.
 */
function canUseAxisAlignedFrameBounds(
  frame: FrameNode,
  nodeById?: ReadonlyMap<string, DesignNode>,
): boolean {
  let cursor: DesignNode | undefined = frame;
  const visited = new Set<string>();
  while (cursor && !visited.has(cursor.id)) {
    visited.add(cursor.id);
    if (
      Math.abs(cursor.rotation ?? 0) > 0.01 ||
      Math.abs((cursor.scaleX ?? 1) - 1) > 0.001 ||
      Math.abs((cursor.scaleY ?? 1) - 1) > 0.001
    ) {
      return false;
    }
    cursor = cursor.parentId ? nodeById?.get(cursor.parentId) : undefined;
  }
  return true;
}

function getFrameDepth(frame: FrameNode, nodeById: ReadonlyMap<string, DesignNode>): number {
  let depth = 0;
  let parentId = frame.parentId ?? undefined;
  const visited = new Set<string>([frame.id]);
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = nodeById.get(parentId);
    if (!parent) break;
    depth += 1;
    parentId = parent.parentId ?? undefined;
  }
  return depth;
}

function containsBounds(
  parent: FrameNode,
  child: FrameNestingBounds,
  epsilonPx = FRAME_NESTING_EPSILON_PX,
): boolean {
  if (!canUseAxisAlignedFrameBounds(parent)) return false;
  const content = getContentBounds(parent);
  return (
    child.width > 0 &&
    child.height > 0 &&
    content.width >= child.width - epsilonPx &&
    content.height >= child.height - epsilonPx &&
    child.x >= content.x - epsilonPx &&
    child.y >= content.y - epsilonPx &&
    child.x + child.width <= content.x + content.width + epsilonPx &&
    child.y + child.height <= content.y + content.height + epsilonPx
  );
}

/** Returns the innermost visible, unlocked Frame that fully contains the drawn Frame. */
export function findInnermostContainingFrame(
  nodes: readonly DesignNode[],
  childBounds: FrameNestingBounds,
): FrameNode | null {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const effectiveStates = getEffectiveLayerStates(nodes);
  const candidates = nodes.filter(
    (node): node is FrameNode => {
      if (node.type !== 'frame') return false;
      const effective = effectiveStates.get(node.id);
      return (
        effective?.visible === true &&
        effective.locked === false &&
        node.onCanvas !== false &&
        canUseAxisAlignedFrameBounds(node, nodeById) &&
        containsBounds(node, childBounds)
      );
    },
  );
  candidates.sort((a, b) => {
    const areaA = a.width * a.height;
    const areaB = b.width * b.height;
    if (Math.abs(areaA - areaB) > FRAME_NESTING_EPSILON_PX) return areaA - areaB;
    return getFrameDepth(b, nodeById) - getFrameDepth(a, nodeById);
  });
  return candidates[0] ?? null;
}

/** Finds the one selected Frame root, ignoring descendants included by selection expansion. */
export function getSingleSelectedFrameParent(
  nodes: readonly DesignNode[],
  selectedIds: readonly string[],
): FrameNode | null {
  if (selectedIds.length === 0) return null;
  const selected = new Set(selectedIds);
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const effectiveStates = getEffectiveLayerStates(nodes);
  const selectedRoots = nodes.filter((node) => {
    if (!selected.has(node.id)) return false;
    let parentId = node.parentId ?? undefined;
    const visited = new Set<string>([node.id]);
    while (parentId && !visited.has(parentId)) {
      if (selected.has(parentId)) return false;
      visited.add(parentId);
      parentId = nodeById.get(parentId)?.parentId ?? undefined;
    }
    return true;
  });
  if (selectedRoots.length !== 1 || selectedRoots[0].type !== 'frame') return null;
  const parent = selectedRoots[0];
  const effective = effectiveStates.get(parent.id);
  if (effective?.visible !== true || effective.locked !== false) return null;
  return canUseAxisAlignedFrameBounds(parent, nodeById) ? parent : null;
}

/** Attaches a newly-created node to a Frame without changing its drawn geometry. */
export function attachNodeToParent<T extends DesignNode>(
  child: T,
  parent: FrameNode,
): T {
  const parentUsesAutoLayout = Boolean(parent.layout && parent.layout.mode !== 'none');
  return {
    ...child,
    parentId: parent.id,
    ...(parentUsesAutoLayout
      ? {
          layoutChild: {
            ...(child.layoutChild ?? {}),
            position: child.layoutChild?.position ?? 'relative',
            widthMode: 'fixed' as const,
            heightMode: 'fixed' as const,
          },
        }
      : {}),
  } as T;
}

/** Attaches a newly-created Frame to a parent without changing its drawn geometry. */
export function attachFrameToParent(
  child: FrameNode,
  parent: FrameNode,
): FrameNode {
  return attachNodeToParent(child, parent);
}

/** Creates a centered nested Frame for Quick Add, respecting the parent's padding/content area. */
export function createCenteredFrameInsideParent(
  parent: FrameNode,
  requestedWidth: number,
  requestedHeight: number,
  name = 'Frame',
): FrameNode | null {
  if (
    parent.visible === false ||
    parent.locked === true ||
    parent.onCanvas === false ||
    !canUseAxisAlignedFrameBounds(parent)
  ) {
    return null;
  }
  const content = getContentBounds(parent);
  if (content.width < 16 || content.height < 16) return null;
  const width = Math.min(Math.max(16, requestedWidth), content.width);
  const height = Math.min(Math.max(16, requestedHeight), content.height);
  const frame = createFrameNode(
    content.x + (content.width - width) / 2,
    content.y + (content.height - height) / 2,
    width,
    height,
    { name },
  );
  return attachFrameToParent(frame, parent);
}
