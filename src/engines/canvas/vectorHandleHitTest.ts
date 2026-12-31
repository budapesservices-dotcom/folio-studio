import type { DesignNode, PathNode } from '../../core/document/types';
import { getPathContours } from '../../core/document/vector';
import { applyMatrixToPoint, computeNodeWorldMatrix } from '../../core/transform';
import { isPointClippedOutByAncestors } from './clipIntersection';
import type { CanvasPoint2D } from './hitTest';

export interface VectorHandleHitResult {
  readonly nodeId: string;
  readonly contourId: string;
  readonly pointId: string;
  readonly pointIndex: number;
  readonly part: 'anchor' | 'handle-in' | 'handle-out';
  readonly screenDistance: number;
  readonly isClippedOut: boolean;
}

export interface VectorHandleHitOptions {
  readonly zoom: number;
  readonly nodeById: ReadonlyMap<string, DesignNode>;
  readonly anchorRadiusPx?: number;
  readonly handleRadiusPx?: number;
}

const ZERO_LENGTH_HANDLE_THRESHOLD_PX = 0.5;

/**
 * Pure-TS screen-space hit-test for vector anchors and Bezier handles across all
 * contours (`getPathContours`).
 * - Zoom-invariant tolerances in CSS px (default: anchor 8px, handle 7px).
 * - Zero-length / overlapping handles (`<= 0.5 CSS px` from anchor) defer to `part: 'anchor'`.
 * - Separated handles (`> 0.5 CSS px` from anchor) win over anchors within handle radius.
 * - Includes `isClippedOut` while still returning the hit so Ghost/Dimmed handles stay interactive.
 */
export function hitTestVectorHandles(
  worldPoint: CanvasPoint2D,
  selectedPaths: readonly PathNode[],
  options: VectorHandleHitOptions,
): VectorHandleHitResult | null {
  const zoom = Math.max(0.01, options.zoom);
  const anchorRadiusPx = options.anchorRadiusPx ?? 8;
  const handleRadiusPx = options.handleRadiusPx ?? 7;
  const { nodeById } = options;

  let best: VectorHandleHitResult | null = null;

  // Iterate reverse order so topmost path wins ties
  for (let pIdx = selectedPaths.length - 1; pIdx >= 0; pIdx -= 1) {
    const node = selectedPaths[pIdx];
    const worldM = computeNodeWorldMatrix(node, nodeById);
    const contours = getPathContours(node);

    for (let cIdx = contours.length - 1; cIdx >= 0; cIdx -= 1) {
      const contour = contours[cIdx];
      for (let i = contour.points.length - 1; i >= 0; i -= 1) {
        const pt = contour.points[i];
        const anchorWorld = applyMatrixToPoint(worldM, { x: node.x + pt.x, y: node.y + pt.y });
        const anchorScreenDist = Math.hypot(anchorWorld.x - worldPoint.x, anchorWorld.y - worldPoint.y) * zoom;

        // Evaluate separated handles first
        const handleParts: Array<{ part: 'handle-in' | 'handle-out'; h: { x: number; y: number } }> = [];
        if (pt.handleOut) handleParts.push({ part: 'handle-out', h: pt.handleOut });
        if (pt.handleIn) handleParts.push({ part: 'handle-in', h: pt.handleIn });

        for (const { part, h } of handleParts) {
          const handleWorld = applyMatrixToPoint(worldM, { x: node.x + h.x, y: node.y + h.y });
          const handleFromAnchorPx = Math.hypot(handleWorld.x - anchorWorld.x, handleWorld.y - anchorWorld.y) * zoom;
          if (handleFromAnchorPx <= ZERO_LENGTH_HANDLE_THRESHOLD_PX) {
            continue;
          }
          const handleDistPx = Math.hypot(handleWorld.x - worldPoint.x, handleWorld.y - worldPoint.y) * zoom;
          if (handleDistPx <= handleRadiusPx) {
            const candidate: VectorHandleHitResult = {
              nodeId: node.id,
              contourId: contour.contourId,
              pointId: pt.id,
              pointIndex: i,
              part,
              screenDistance: handleDistPx,
              isClippedOut: isPointClippedOutByAncestors(handleWorld, node, nodeById),
            };
            if (
              !best ||
              (best.part === 'anchor' && candidate.screenDistance <= best.screenDistance + 1e-6) ||
              candidate.screenDistance < best.screenDistance
            ) {
              best = candidate;
            }
          }
        }

        if (anchorScreenDist <= anchorRadiusPx) {
          const candidate: VectorHandleHitResult = {
            nodeId: node.id,
            contourId: contour.contourId,
            pointId: pt.id,
            pointIndex: i,
            part: 'anchor',
            screenDistance: anchorScreenDist,
            isClippedOut: isPointClippedOutByAncestors(anchorWorld, node, nodeById),
          };
          if (
            !best ||
            (best.part === 'anchor' && candidate.screenDistance < best.screenDistance) ||
            (best.part !== 'anchor' && candidate.screenDistance < best.screenDistance - 1e-6)
          ) {
            best = candidate;
          }
        }
      }
    }
  }

  return best;
}
