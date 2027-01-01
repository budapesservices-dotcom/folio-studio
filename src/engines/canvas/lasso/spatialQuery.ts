import type { DesignNode } from '../../../core/document/types';
import { computeNodeWorldMatrix, getMatrixMaxScale } from '../../../core/transform';
import type { BBox2D } from './clipChain';

export interface LassoSpatialIndex {
  queryRect(rect: {
    readonly minX: number;
    readonly minY: number;
    readonly maxX: number;
    readonly maxY: number;
  }): readonly string[];
}

/**
 * Computes the maximum extra ink outset margin (beyond `buildSpatialIndexForNodes`'s
 * baseline `strokePad`) needed to guarantee that `spatialIndex.queryRect(expandedLassoRect)`
 * is a 100% superset of every node whose stroke or arrowhead could intersect the Lasso
 * (zero false negatives), including under extreme shear via `getMatrixMaxScale`.
 */
export function computeLassoQueryPad(
  selectableNodes: readonly DesignNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
): number {
  let maxExtraPad = 0;
  const parentScaleCache = new Map<string, number>();

  const getNodeWorldScale = (node: DesignNode): number => {
    const skewNode = node as { readonly skewX?: number; readonly skewY?: number };
    if ((skewNode.skewX ?? 0) !== 0 || (skewNode.skewY ?? 0) !== 0) {
      return Math.max(getMatrixMaxScale(computeNodeWorldMatrix(node, nodeById)), 1);
    }
    const localScale = Math.max(Math.abs(node.scaleX ?? 1), Math.abs(node.scaleY ?? 1), 1);
    if (!node.parentId) return localScale;
    let parentScale = parentScaleCache.get(node.parentId);
    if (parentScale === undefined) {
      const parent = nodeById.get(node.parentId);
      if (parent) {
        const pm = computeNodeWorldMatrix(parent, nodeById);
        parentScale = Math.max(getMatrixMaxScale(pm), 1);
      } else {
        parentScale = 1;
      }
      parentScaleCache.set(node.parentId, parentScale);
    }
    return localScale * parentScale;
  };

  for (let i = 0; i < selectableNodes.length; i += 1) {
    const node = selectableNodes[i];
    if (
      node.type !== 'rect' &&
      node.type !== 'frame' &&
      node.type !== 'ellipse' &&
      node.type !== 'path'
    ) {
      continue;
    }
    const sw = node.style.strokeWidth ?? 0;
    const hasArrow =
      node.type === 'path' && (node.style.arrowStart === true || node.style.arrowEnd === true);
    if (sw <= 0 && !hasArrow) continue;

    const basePad = Math.max(4, sw * 1.5);
    const worldScale = getNodeWorldScale(node);
    const worldStroke = sw * worldScale;
    let inkOutset = worldStroke * 1.5;
    if (hasArrow) {
      const arrowLen = Math.max(8 * worldScale, worldStroke * 3.5);
      const arrowHalfW = Math.max(5 * worldScale, worldStroke * 2.2);
      inkOutset = Math.max(inkOutset, Math.hypot(arrowLen, arrowHalfW));
    }
    const extraPad = Math.max(0, inkOutset - basePad);
    if (extraPad > maxExtraPad) {
      maxExtraPad = extraPad;
    }
  }
  return maxExtraPad;
}

/**
 * Broad-phase spatial query for Lasso Selection.
 *
 * SUPERSET CONTRACT:
 * - When `spatialIndex` is provided, queries `spatialIndex.queryRect(expandedLassoBBox)`
 *   using `computeLassoQueryPad` so strokes (including `outside` alignment) and arrowheads
 *   never suffer false negatives.
 * - Preserves `selectableNodes` ordering.
 * - Falls back to full `selectableNodes` when `spatialIndex` is absent.
 */
export function queryLassoCandidateNodes(
  lassoBBox: BBox2D,
  selectableNodes: readonly DesignNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
  spatialIndex?: LassoSpatialIndex | null,
): readonly DesignNode[] {
  if (!spatialIndex || selectableNodes.length === 0) {
    return selectableNodes;
  }
  const pad = computeLassoQueryPad(selectableNodes, nodeById);
  const hitIds = spatialIndex.queryRect({
    minX: lassoBBox.minX - pad,
    minY: lassoBBox.minY - pad,
    maxX: lassoBBox.maxX + pad,
    maxY: lassoBBox.maxY + pad,
  });
  if (hitIds.length === 0) return [];
  const candidateSet = new Set(hitIds);
  return selectableNodes.filter((node) => candidateSet.has(node.id));
}
