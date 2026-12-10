import type { DesignNode, FolioDocument } from '../../core/document/types';
import {
  IDENTITY_MATRIX,
  buildHierarchicalDeltaMatrix,
  composeTransformAroundPivot,
  computeNodeLocalVisualMatrix,
  decomposeMatrix2D,
  hasPersistentTransformInChain,
  isIdentityMatrix,
  multiplyMatrices,
  resolveNodePivot,
  type DecomposedMatrix2D,
  type Matrix2D,
} from '../../core/transform';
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

export interface AncestorPoseChainResult {
  readonly deltaMatrix: Matrix2D;
  readonly hasScaleOrRot: boolean;
  readonly effectiveScaleX: number;
  readonly effectiveScaleY: number;
  readonly effectiveScale: number;
  readonly inheritedOpacityMul: number;
  readonly hasInheritedTransform: boolean;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Composes ALL animated ancestors (outermost -> direct parent) into a single
 * 2D affine delta matrix (`Matrix2D`) plus aggregate scale and opacity multipliers.
 * Preserves translate, rotate, uniform & non-uniform scale, 9-point Reference Origin,
 * and multi-level nesting across arbitrary depth.
 */
export function composeAncestorPoseChain(
  ancestors: readonly DesignNode[] | undefined,
  poses: Readonly<Record<string, AnimatedNodePose>>,
): AncestorPoseChainResult {
  let deltaMatrix: Matrix2D = IDENTITY_MATRIX;
  let hasScaleOrRot = false;
  let effectiveScaleX = 1;
  let effectiveScaleY = 1;
  let inheritedOpacityMul = 1;

  if (ancestors) {
    for (let a = ancestors.length - 1; a >= 0; a -= 1) {
      const anc = ancestors[a];
      const ancPose = poses[anc.id];
      if (!ancPose) continue;

      const ancW = ancPose.width !== undefined ? Math.max(1, round2(ancPose.width)) : anc.width;
      const ancH = ancPose.height !== undefined ? Math.max(1, round2(ancPose.height)) : anc.height;
      const ancX = ancPose.motionPathCenterX !== undefined
        ? round2(ancPose.motionPathCenterX - ancW / 2)
        : ancPose.x;
      const ancY = ancPose.motionPathCenterY !== undefined
        ? round2(ancPose.motionPathCenterY - ancH / 2)
        : ancPose.y;
      const ancDx = ancX !== undefined ? ancX - anc.x : 0;
      const ancDy = ancY !== undefined ? ancY - anc.y : 0;

      const ancEffectiveRot = ancPose.motionPathAutoOrient && ancPose.motionPathRotationDeg !== undefined
        ? round2(
            ancPose.motionPathRotationDeg +
              (ancPose.rotation !== undefined ? ancPose.rotation - (anc.rotation || 0) : 0),
          )
        : ancPose.rotation;
      const ancRotDelta =
        anc.type !== 'group' && ancEffectiveRot !== undefined
          ? ancEffectiveRot - (anc.rotation || 0)
          : 0;
      const ancScaleX = ancPose.scaleX ?? ancPose.scale ?? 1;
      const ancScaleY = ancPose.scaleY ?? ancPose.scale ?? 1;

      if (
        Math.abs(ancScaleX - 1) > 1e-4 ||
        Math.abs(ancScaleY - 1) > 1e-4 ||
        Math.abs(ancRotDelta) > 1e-3
      ) {
        hasScaleOrRot = true;
      }
      effectiveScaleX *= ancScaleX;
      effectiveScaleY *= ancScaleY;

      const stepMatrix = buildHierarchicalDeltaMatrix({
        baseBounds: { x: anc.x, y: anc.y, width: ancW, height: ancH },
        translateX: ancDx,
        translateY: ancDy,
        rotationDeltaDeg: ancRotDelta,
        scaleX: ancScaleX,
        scaleY: ancScaleY,
        origin: anc.transformOrigin ?? 'center',
        customPivot: anc.customPivot,
      });
      if (!isIdentityMatrix(stepMatrix)) {
        deltaMatrix = multiplyMatrices(deltaMatrix, stepMatrix);
      }

      if (ancPose.opacity !== undefined) {
        const baseAncOp = anc.opacity > 0.001 ? anc.opacity : 1;
        inheritedOpacityMul *= clamp01(ancPose.opacity) / baseAncOp;
      }
    }
  }

  const effectiveScale = Math.sqrt(Math.abs(effectiveScaleX * effectiveScaleY));
  const hasInheritedTransform =
    !isIdentityMatrix(deltaMatrix) || Math.abs(inheritedOpacityMul - 1) > 0.001;

  return {
    deltaMatrix,
    hasScaleOrRot,
    effectiveScaleX,
    effectiveScaleY,
    effectiveScale,
    inheritedOpacityMul,
    hasInheritedTransform,
  };
}

export interface V23PersistentPoseChainResult {
  readonly worldMatrix: Matrix2D;
  readonly decomposed: DecomposedMatrix2D;
  readonly hasShear: boolean;
}

/**
 * Composes an outermost -> node 2D affine world matrix when `node` or any ancestor
 * carries persistent V2.3 transform fields (`scaleX`, `scaleY`, `visualOffset`, `customPivot`).
 * Returns `null` for legacy chains so existing V2.2 pose application stays untouched.
 */
export function evaluateV23PersistentPoseChain(
  node: DesignNode,
  ancestors: readonly DesignNode[] | undefined,
  nodeById: ReadonlyMap<string, DesignNode>,
  poses: Readonly<Record<string, AnimatedNodePose>>,
): V23PersistentPoseChainResult | null {
  const usesV23 =
    hasPersistentTransformInChain(node, nodeById) ||
    Boolean(node.customPivot) ||
    Boolean(ancestors?.some((anc) => Boolean(anc.customPivot)));
  if (!usesV23) return null;

  let accWorld: Matrix2D = IDENTITY_MATRIX;
  const chainLen = (ancestors?.length ?? 0) + 1;
  for (let cIdx = 0; cIdx < chainLen; cIdx += 1) {
    const item =
      ancestors && cIdx < ancestors.length
        ? ancestors[ancestors.length - 1 - cIdx]
        : node;
    const itemPose = poses[item.id];
    let step: Matrix2D;
    if (!itemPose) {
      step = computeNodeLocalVisualMatrix({
        ...item,
        rotation: item.type === 'group' ? 0 : (item.rotation || 0),
      });
    } else {
      const itemW = itemPose.width !== undefined ? Math.max(1, round2(itemPose.width)) : item.width;
      const itemH = itemPose.height !== undefined ? Math.max(1, round2(itemPose.height)) : item.height;
      const itemDx = itemPose.motionPathCenterX !== undefined
        ? round2(itemPose.motionPathCenterX - itemW / 2 - item.x)
        : itemPose.x !== undefined
          ? itemPose.x - item.x
          : 0;
      const itemDy = itemPose.motionPathCenterY !== undefined
        ? round2(itemPose.motionPathCenterY - itemH / 2 - item.y)
        : itemPose.y !== undefined
          ? itemPose.y - item.y
          : 0;
      const itemRot =
        item.type === 'group'
          ? 0
          : itemPose.motionPathAutoOrient && itemPose.motionPathRotationDeg !== undefined
            ? round2(
                itemPose.motionPathRotationDeg +
                  (itemPose.rotation !== undefined ? itemPose.rotation - (item.rotation || 0) : 0),
              )
            : itemPose.rotation !== undefined
              ? itemPose.rotation
              : (item.rotation || 0);
      const itemPoseSx = itemPose.scaleX ?? itemPose.scale ?? 1;
      const itemPoseSy = itemPose.scaleY ?? itemPose.scale ?? 1;
      const itemPivot = resolveNodePivot({ ...item, width: itemW, height: itemH });
      step = composeTransformAroundPivot({
        pivotX: itemPivot.x,
        pivotY: itemPivot.y,
        translateX: (item.visualOffset?.x ?? 0) + itemDx,
        translateY: (item.visualOffset?.y ?? 0) + itemDy,
        rotationDeg: itemRot,
        scaleX: (item.scaleX ?? 1) * itemPoseSx,
        scaleY: (item.scaleY ?? 1) * itemPoseSy,
      });
    }
    if (!isIdentityMatrix(step)) {
      accWorld = multiplyMatrices(accWorld, step);
    }
  }

  const decomposed = decomposeMatrix2D(accWorld);
  return {
    worldMatrix: accWorld,
    decomposed,
    hasShear: Math.abs(decomposed.skewXDeg) > 0.05,
  };
}
