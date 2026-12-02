import type { DesignNode, FolioDocument } from '../../core/document/types';
import type { AnimatedNodePose } from './runtimeContracts';

/**
 * Precomputed, immutable-safe parent-child hierarchy index for a `FolioDocument.nodes`
 * array. Eliminates per-frame `new Map(...)`, ancestor Set/Array allocations, and
 * full-document scans during `applyAnimatedPosesToDocument`.
 *
 * Cache Lifetime & Invalidation Contract:
 *   - Stored in a `WeakMap<readonly DesignNode[], PreparedTransformHierarchy>`, so entries
 *     are automatically garbage-collected when a document/project is closed or replaced.
 *   - Primary invalidation guarantee is FOLIO's immutable AST invariant: edits through Native
 *     Command Engine, Undo/Redo, and document switches always allocate a new `nodes` array
 *     reference, causing an instant O(1) cache miss.
 *   - Boundary stamps (`length`, first/last node reference & `parentId`) are an O(1) sanity
 *     guard for head/tail mutations only; they do NOT scan or hash middle nodes in place,
 *     so unsupported in-place mutation of middle array elements is intentionally not scanned.
 */
export interface PreparedTransformHierarchy {
  readonly nodesRef: readonly DesignNode[];
  readonly length: number;
  readonly firstNode: DesignNode | undefined;
  readonly lastNode: DesignNode | undefined;
  readonly firstParentId: string | null | undefined;
  readonly lastParentId: string | null | undefined;
  readonly nodeById: ReadonlyMap<string, DesignNode>;
  readonly indexById: ReadonlyMap<string, number>;
  /** Ordered nearest-parent -> root ancestor chain per node ID (cycle-safe). */
  readonly ancestorsByNodeId: ReadonlyMap<string, readonly DesignNode[]>;
  /** All descendant node IDs per container/parent node ID (cycle-safe). */
  readonly descendantsByNodeId: ReadonlyMap<string, readonly string[]>;
  /** Pre-resolved numeric indices of all descendants per parent node ID (zero Map lookup per frame). */
  readonly descendantIndicesByNodeId: ReadonlyMap<string, Int32Array>;
}

const hierarchyCache = new WeakMap<readonly DesignNode[], PreparedTransformHierarchy>();

function isHierarchyStampValid(
  cached: PreparedTransformHierarchy,
  nodes: readonly DesignNode[],
): boolean {
  const len = nodes.length;
  if (cached.length !== len) return false;
  if (len === 0) return true;
  const first = nodes[0];
  const last = nodes[len - 1];
  return (
    cached.firstNode === first &&
    cached.lastNode === last &&
    cached.firstParentId === first.parentId &&
    cached.lastParentId === last.parentId
  );
}

function buildPreparedTransformHierarchy(
  nodes: readonly DesignNode[],
): PreparedTransformHierarchy {
  const nodeById = new Map<string, DesignNode>();
  const indexById = new Map<string, number>();
  const directChildrenById = new Map<string, string[]>();

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    nodeById.set(node.id, node);
    indexById.set(node.id, i);
    if (node.parentId) {
      let bucket = directChildrenById.get(node.parentId);
      if (!bucket) {
        bucket = [];
        directChildrenById.set(node.parentId, bucket);
      }
      bucket.push(node.id);
    }
  }

  const ancestorsByNodeId = new Map<string, readonly DesignNode[]>();
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node.parentId) continue;
    const chain: DesignNode[] = [];
    let curParentId: string | null | undefined = node.parentId;
    const visited = new Set<string>();
    visited.add(node.id);
    while (curParentId && !visited.has(curParentId)) {
      visited.add(curParentId);
      const anc = nodeById.get(curParentId);
      if (!anc) break;
      chain.push(anc);
      curParentId = anc.parentId;
    }
    if (chain.length > 0) {
      ancestorsByNodeId.set(node.id, chain);
    }
  }

  const descendantsByNodeId = new Map<string, readonly string[]>();
  const descendantIndicesByNodeId = new Map<string, Int32Array>();
  const collectDescendants = (parentId: string, out: string[], visited: Set<string>) => {
    const direct = directChildrenById.get(parentId);
    if (!direct) return;
    for (let i = 0; i < direct.length; i += 1) {
      const childId = direct[i];
      if (visited.has(childId)) continue;
      visited.add(childId);
      out.push(childId);
      collectDescendants(childId, out, visited);
    }
  };

  for (const parentId of directChildrenById.keys()) {
    const out: string[] = [];
    const visited = new Set<string>();
    visited.add(parentId);
    collectDescendants(parentId, out, visited);
    if (out.length > 0) {
      descendantsByNodeId.set(parentId, out);
      const idxBuf = new Int32Array(out.length);
      for (let i = 0; i < out.length; i += 1) {
        idxBuf[i] = indexById.get(out[i]) ?? -1;
      }
      descendantIndicesByNodeId.set(parentId, idxBuf);
    }
  }

  const first = nodes[0];
  const last = nodes.length > 0 ? nodes[nodes.length - 1] : undefined;

  return {
    nodesRef: nodes,
    length: nodes.length,
    firstNode: first,
    lastNode: last,
    firstParentId: first?.parentId,
    lastParentId: last?.parentId,
    nodeById,
    indexById,
    ancestorsByNodeId,
    descendantsByNodeId,
    descendantIndicesByNodeId,
  };
}

/**
 * Returns a cached `PreparedTransformHierarchy` for a `FolioDocument` or `DesignNode[]`.
 */
export function getPreparedTransformHierarchy(
  docOrNodes: Pick<FolioDocument, 'nodes'> | readonly DesignNode[],
): PreparedTransformHierarchy {
  const nodes = Array.isArray(docOrNodes) ? docOrNodes : (docOrNodes as Pick<FolioDocument, 'nodes'>).nodes;
  const cached = hierarchyCache.get(nodes);
  if (cached && isHierarchyStampValid(cached, nodes)) {
    return cached;
  }
  const prepared = buildPreparedTransformHierarchy(nodes);
  hierarchyCache.set(nodes, prepared);
  return prepared;
}

/**
 * Computes the deduplicated list of document node indices that can possibly be affected
 * by `poses` (every directly posed node PLUS all of its descendants).
 * Static subtrees are skipped in O(1) without touching them.
 */
export function collectAffectedNodeIndices(
  hierarchy: PreparedTransformHierarchy,
  poses: Readonly<Record<string, AnimatedNodePose>>,
): number[] {
  const seen = new Uint8Array(hierarchy.length);
  const indices: number[] = [];

  for (const nodeId in poses) {
    const idx = hierarchy.indexById.get(nodeId);
    if (idx !== undefined && seen[idx] === 0) {
      seen[idx] = 1;
      indices.push(idx);
    }
    const descIndices = hierarchy.descendantIndicesByNodeId.get(nodeId);
    if (descIndices) {
      for (let i = 0; i < descIndices.length; i += 1) {
        const descIdx = descIndices[i];
        if (descIdx >= 0 && seen[descIdx] === 0) {
          seen[descIdx] = 1;
          indices.push(descIdx);
        }
      }
    }
  }

  return indices;
}
