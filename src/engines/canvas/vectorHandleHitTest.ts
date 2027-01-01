import type { DesignNode, PathNode } from '../../core/document/types';
import { getPathContours } from '../../core/document/vector';
import { computeNodeWorldMatrix } from '../../core/transform';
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
 * Pure gate: only run `hitTestVectorHandles` when Direct Selection is idle,
 * at least one path is selected, and no other handle (resize/rotate/smart) was hit.
 */
export function shouldHitTestVectorHandles(
  toolId: string,
  activeSessionKind: string | undefined,
  selectedPathCount: number,
  hasOtherHandleHit: boolean,
): boolean {
  return (
    toolId === 'direct-selection' &&
    !activeSessionKind &&
    selectedPathCount > 0 &&
    !hasOtherHandleHit
  );
}

/**
 * Pure-TS screen-space hit-test for vector anchors and Bezier handles across all
 * contours (`getPathContours`).
 * - Zoom-invariant tolerances in CSS px (default: anchor 8px, handle 7px).
 * - Zero-length / overlapping handles (`<= 0.5 CSS px` from anchor) defer to `part: 'anchor'`.
 * - Separated handles (`> 0.5 CSS px` from anchor) win over anchors within handle radius.
 * - 0 object allocations per anchor/handle during scanning; allocates 1 result object only on hit.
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
  const wpx = worldPoint.x;
  const wpy = worldPoint.y;

  let hasBest = false;
  let bestNode: PathNode | null = null;
  let bestContourId = '';
  let bestPointId = '';
  let bestPointIndex = -1;
  let bestPart: 'anchor' | 'handle-in' | 'handle-out' = 'anchor';
  let bestDistPx = Infinity;
  let bestWorldX = 0;
  let bestWorldY = 0;

  // Iterate reverse order so topmost path wins ties
  for (let pIdx = selectedPaths.length - 1; pIdx >= 0; pIdx -= 1) {
    const node = selectedPaths[pIdx];
    const worldM = computeNodeWorldMatrix(node, nodeById);
    const m0 = worldM[0];
    const m1 = worldM[1];
    const m2 = worldM[2];
    const m3 = worldM[3];
    const tx = worldM[4];
    const ty = worldM[5];
    const nx = node.x;
    const ny = node.y;
    const contours = getPathContours(node);

    for (let cIdx = contours.length - 1; cIdx >= 0; cIdx -= 1) {
      const contour = contours[cIdx];
      const points = contour.points;
      const contourId = contour.contourId;

      for (let i = points.length - 1; i >= 0; i -= 1) {
        const pt = points[i];
        const alx = nx + pt.x;
        const aly = ny + pt.y;
        const awx = m0 * alx + m2 * aly + tx;
        const awy = m1 * alx + m3 * aly + ty;

        // Evaluate separated handleOut directly (0 allocations)
        const hOut = pt.handleOut;
        if (hOut) {
          const hlx = nx + hOut.x;
          const hly = ny + hOut.y;
          const hwx = m0 * hlx + m2 * hly + tx;
          const hwy = m1 * hlx + m3 * hly + ty;
          if (Math.hypot(hwx - awx, hwy - awy) * zoom > ZERO_LENGTH_HANDLE_THRESHOLD_PX) {
            const distPx = Math.hypot(hwx - wpx, hwy - wpy) * zoom;
            if (
              distPx <= handleRadiusPx &&
              (!hasBest ||
                (bestPart === 'anchor' && distPx <= bestDistPx + 1e-6) ||
                distPx < bestDistPx)
            ) {
              hasBest = true;
              bestNode = node;
              bestContourId = contourId;
              bestPointId = pt.id;
              bestPointIndex = i;
              bestPart = 'handle-out';
              bestDistPx = distPx;
              bestWorldX = hwx;
              bestWorldY = hwy;
            }
          }
        }

        // Evaluate separated handleIn directly (0 allocations)
        const hIn = pt.handleIn;
        if (hIn) {
          const hlx = nx + hIn.x;
          const hly = ny + hIn.y;
          const hwx = m0 * hlx + m2 * hly + tx;
          const hwy = m1 * hlx + m3 * hly + ty;
          if (Math.hypot(hwx - awx, hwy - awy) * zoom > ZERO_LENGTH_HANDLE_THRESHOLD_PX) {
            const distPx = Math.hypot(hwx - wpx, hwy - wpy) * zoom;
            if (
              distPx <= handleRadiusPx &&
              (!hasBest ||
                (bestPart === 'anchor' && distPx <= bestDistPx + 1e-6) ||
                distPx < bestDistPx)
            ) {
              hasBest = true;
              bestNode = node;
              bestContourId = contourId;
              bestPointId = pt.id;
              bestPointIndex = i;
              bestPart = 'handle-in';
              bestDistPx = distPx;
              bestWorldX = hwx;
              bestWorldY = hwy;
            }
          }
        }

        // Evaluate anchor
        const anchorDistPx = Math.hypot(awx - wpx, awy - wpy) * zoom;
        if (
          anchorDistPx <= anchorRadiusPx &&
          (!hasBest ||
            (bestPart === 'anchor' && anchorDistPx < bestDistPx) ||
            (bestPart !== 'anchor' && anchorDistPx < bestDistPx - 1e-6))
        ) {
          hasBest = true;
          bestNode = node;
          bestContourId = contourId;
          bestPointId = pt.id;
          bestPointIndex = i;
          bestPart = 'anchor';
          bestDistPx = anchorDistPx;
          bestWorldX = awx;
          bestWorldY = awy;
        }
      }
    }
  }

  if (!hasBest || !bestNode) return null;
  return {
    nodeId: bestNode.id,
    contourId: bestContourId,
    pointId: bestPointId,
    pointIndex: bestPointIndex,
    part: bestPart,
    screenDistance: bestDistPx,
    isClippedOut: isPointClippedOutByAncestors({ x: bestWorldX, y: bestWorldY }, bestNode, nodeById),
  };
}
