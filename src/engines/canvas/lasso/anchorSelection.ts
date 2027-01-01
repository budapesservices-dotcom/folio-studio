import type { AnchorRef, DesignNode, PathNode } from '../../../core/document/types';
import { getPathContours } from '../../../core/document/vector';
import { applyMatrixToPoint, computeNodeWorldMatrix } from '../../../core/transform';
import type { BBox2D } from './clipChain';
import type { CompiledLassoRegion } from './lassoRegion';

export interface AnchorSelectionMergeOptions {
  readonly existing?: readonly AnchorRef[];
  readonly additive?: boolean;
  readonly subtractive?: boolean;
}

function anchorRefKey(ref: AnchorRef): string {
  return `${ref.nodeId}\0${ref.contourId}\0${ref.pointId}`;
}

function mergeAnchorSelections(
  hits: readonly AnchorRef[],
  options?: AnchorSelectionMergeOptions,
): AnchorRef[] {
  const existing = options?.existing ?? [];
  if (options?.subtractive) {
    if (existing.length === 0) return [];
    const hitKeys = new Set(hits.map(anchorRefKey));
    const result: AnchorRef[] = [];
    const seen = new Set<string>();
    for (const ref of existing) {
      const key = anchorRefKey(ref);
      if (!hitKeys.has(key) && !seen.has(key)) {
        seen.add(key);
        result.push(ref);
      }
    }
    return result;
  }

  if (options?.additive) {
    const result: AnchorRef[] = [];
    const seen = new Set<string>();
    for (const ref of existing) {
      const key = anchorRefKey(ref);
      if (!seen.has(key)) {
        seen.add(key);
        result.push(ref);
      }
    }
    for (const ref of hits) {
      const key = anchorRefKey(ref);
      if (!seen.has(key)) {
        seen.add(key);
        result.push(ref);
      }
    }
    return result;
  }

  const result: AnchorRef[] = [];
  const seen = new Set<string>();
  for (const ref of hits) {
    const key = anchorRefKey(ref);
    if (!seen.has(key)) {
      seen.add(key);
      result.push(ref);
    }
  }
  return result;
}

/**
 * Selects vector anchor points across `targetPaths` whose world-space positions
 * fall inside `compiledLasso` using `CompiledLassoRegion.containsPoint`.
 */
export function selectAnchorsInLasso(
  compiledLasso: CompiledLassoRegion,
  targetPaths: readonly PathNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
  options?: AnchorSelectionMergeOptions,
): AnchorRef[] {
  const hits: AnchorRef[] = [];

  for (const node of targetPaths) {
    if (node.visible === false) continue;
    const worldMatrix = computeNodeWorldMatrix(node, nodeById);
    const contours = getPathContours(node);
    for (const contour of contours) {
      for (const pt of contour.points) {
        const worldPt = applyMatrixToPoint(worldMatrix, {
          x: node.x + pt.x,
          y: node.y + pt.y,
        });
        if (compiledLasso.containsPoint(worldPt.x, worldPt.y)) {
          hits.push({
            nodeId: node.id,
            contourId: contour.contourId,
            pointId: pt.id,
          });
        }
      }
    }
  }

  return mergeAnchorSelections(hits, options);
}

/**
 * Selects vector anchor points across `targetPaths` whose world-space positions
 * fall inside the axis-aligned world-space marquee rectangle `rect`.
 */
export function selectAnchorsInWorldRect(
  rect: BBox2D,
  targetPaths: readonly PathNode[],
  nodeById: ReadonlyMap<string, DesignNode>,
  options?: AnchorSelectionMergeOptions,
): AnchorRef[] {
  const minX = Math.min(rect.minX, rect.maxX);
  const maxX = Math.max(rect.minX, rect.maxX);
  const minY = Math.min(rect.minY, rect.maxY);
  const maxY = Math.max(rect.minY, rect.maxY);
  const hits: AnchorRef[] = [];

  for (const node of targetPaths) {
    if (node.visible === false) continue;
    const worldMatrix = computeNodeWorldMatrix(node, nodeById);
    const contours = getPathContours(node);
    for (const contour of contours) {
      for (const pt of contour.points) {
        const worldPt = applyMatrixToPoint(worldMatrix, {
          x: node.x + pt.x,
          y: node.y + pt.y,
        });
        if (
          worldPt.x >= minX &&
          worldPt.x <= maxX &&
          worldPt.y >= minY &&
          worldPt.y <= maxY
        ) {
          hits.push({
            nodeId: node.id,
            contourId: contour.contourId,
            pointId: pt.id,
          });
        }
      }
    }
  }

  return mergeAnchorSelections(hits, options);
}
