import type { DesignNode } from '../../core/document/types';

const EMPTY_NODE_IDS: readonly string[] = Object.freeze([]);

export function findOverlayRootId(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): string | null {
  const visited = new Set<string>();
  let current: DesignNode | undefined = node;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (current.overlay === true) return current.id;
    current = current.parentId ? nodeById.get(current.parentId) : undefined;
  }
  return null;
}

/** Preserve source order within normal and floating groups; paint every overlay subtree last. */
export function orderOverlayRenderNodes(
  renderNodes: readonly DesignNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
): readonly DesignNode[] {
  const regular: DesignNode[] = [];
  const floating: DesignNode[] = [];
  for (const node of renderNodes) {
    if (findOverlayRootId(node, nodeById)) floating.push(node);
    else regular.push(node);
  }
  return floating.length === 0 ? renderNodes : [...regular, ...floating];
}

export function getOverlaySafeFrameClipIds(
  node: DesignNode,
  overlayRootId: string,
  nodeById: ReadonlyMap<string, DesignNode>,
  frameClipIds: readonly string[],
): readonly string[] {
  if (node.id === overlayRootId) return EMPTY_NODE_IDS;
  const allowedAncestors = new Set<string>([overlayRootId]);
  const visited = new Set<string>([node.id]);
  let current = node.parentId ? nodeById.get(node.parentId) : undefined;
  let reachedOverlayRoot = false;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    allowedAncestors.add(current.id);
    if (current.id === overlayRootId) {
      reachedOverlayRoot = true;
      break;
    }
    current = current.parentId ? nodeById.get(current.parentId) : undefined;
  }
  if (!reachedOverlayRoot) return EMPTY_NODE_IDS;
  const clipped = frameClipIds.filter((id) => allowedAncestors.has(id));
  return clipped.length > 0 ? clipped : EMPTY_NODE_IDS;
}
