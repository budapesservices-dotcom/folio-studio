import type { DesignNode } from '../../../core/document/types';
import {
  applyMatrixToPoint,
  applyMatrixToVector,
  computeNodeWorldMatrix,
  invertMatrix,
} from '../../../core/transform';
import type { Point2D } from '../../../core/document/vector';
import {
  FRACTION_SPECS,
  PRIORITY_CENTER,
  PRIORITY_FRACTIONAL,
  roundSnapValue,
  type ConsiderCoupledFn,
  type SnapGuide,
} from './snappingTypes';

export interface FrameLocalGuidesSnapParams {
  readonly frame: DesignNode;
  readonly nodeById: ReadonlyMap<string, DesignNode>;
  readonly subjectVertices: readonly Point2D[];
  readonly rawDx: number;
  readonly rawDy: number;
  readonly releaseTol: number;
  readonly allowCoupled: boolean;
  readonly considerCoupled: ConsiderCoupledFn;
}

interface LocalBounds {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
  readonly centerX: number;
  readonly centerY: number;
}

function getLocalBounds(points: readonly Point2D[]): LocalBounds | null {
  if (points.length === 0) return null;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const point of points) {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  return {
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
    centerX: (left + right) * 0.5,
    centerY: (top + bottom) * 0.5,
  };
}

function toWorldSegments(
  matrix: ReturnType<typeof computeNodeWorldMatrix>,
  segments: readonly {
    readonly a: Point2D;
    readonly b: Point2D;
    readonly orientation: 'horizontal' | 'vertical';
    readonly value: number;
  }[],
): NonNullable<SnapGuide['spacingSegments']> {
  return segments.map((segment) => {
    const a = applyMatrixToPoint(matrix, segment.a);
    const b = applyMatrixToPoint(matrix, segment.b);
    return {
      x1: roundSnapValue(a.x),
      y1: roundSnapValue(a.y),
      x2: roundSnapValue(b.x),
      y2: roundSnapValue(b.y),
      value: roundSnapValue(Math.hypot(b.x - a.x, b.y - a.y)),
      orientation: segment.orientation,
    };
  });
}

/**
 * Adds translation snaps in a Frame's own pre-transform coordinate space.
 *
 * Corrections are mapped back through the complete affine matrix, so rotation,
 * non-uniform ancestor scale and shear all preserve the Frame-local axis.
 */
export function evaluateFrameLocalGuidesSnap({
  frame,
  nodeById,
  subjectVertices,
  rawDx,
  rawDy,
  releaseTol,
  allowCoupled,
  considerCoupled,
}: FrameLocalGuidesSnapParams): void {
  if (!allowCoupled || subjectVertices.length === 0 || frame.type !== 'frame') return;

  const worldMatrix = computeNodeWorldMatrix(frame, nodeById);
  const inverseWorldMatrix = invertMatrix(worldMatrix);
  if (!inverseWorldMatrix) return;

  const localRawDelta = applyMatrixToVector(inverseWorldMatrix, { x: rawDx, y: rawDy });
  const localStartPoints = subjectVertices.map((point) => applyMatrixToPoint(inverseWorldMatrix, point));
  const localMovedPoints = localStartPoints.map((point) => ({
    x: point.x + localRawDelta.x,
    y: point.y + localRawDelta.y,
  }));
  const movedBounds = getLocalBounds(localMovedPoints);
  if (!movedBounds) return;

  const padding = frame.layout?.padding;
  const padLeft = Math.max(0, padding?.left ?? 0);
  const padRight = Math.max(0, padding?.right ?? 0);
  const padTop = Math.max(0, padding?.top ?? 0);
  const padBottom = Math.max(0, padding?.bottom ?? 0);
  const outer = {
    left: frame.x,
    top: frame.y,
    right: frame.x + frame.width,
    bottom: frame.y + frame.height,
  };
  const content = {
    left: outer.left + padLeft,
    top: outer.top + padTop,
    right: outer.right - padRight,
    bottom: outer.bottom - padBottom,
  };
  const contentWidth = Math.max(0, content.right - content.left);
  const contentHeight = Math.max(0, content.bottom - content.top);

  // Convert a screen/world-space capture radius into conservative local-axis margins.
  const localXTolerance = releaseTol * Math.hypot(inverseWorldMatrix[0], inverseWorldMatrix[2]);
  const localYTolerance = releaseTol * Math.hypot(inverseWorldMatrix[1], inverseWorldMatrix[3]);

  const emit = (
    id: string,
    kind: 'fractional' | 'mirror-padding',
    priority: number,
    label: string,
    localDx: number,
    localDy: number,
    localA: Point2D,
    localB: Point2D,
    markerLocal?: Point2D,
    segments?: Parameters<typeof toWorldSegments>[1],
  ): void => {
    const worldCorrection = applyMatrixToVector(worldMatrix, { x: localDx, y: localDy });
    const distance = Math.hypot(worldCorrection.x, worldCorrection.y);
    if (distance > releaseTol + 1e-6) return;

    const a = applyMatrixToPoint(worldMatrix, localA);
    const b = applyMatrixToPoint(worldMatrix, localB);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = Math.hypot(dx, dy);
    if (length < 1) return;
    const dir = { x: dx / length, y: dy / length };
    const normal = { x: -dir.y, y: dir.x };
    const marker = markerLocal ? applyMatrixToPoint(worldMatrix, markerLocal) : undefined;

    const guide: SnapGuide = {
      axis: 'diagonal',
      position: roundSnapValue(a.x * normal.x + a.y * normal.y),
      x1: roundSnapValue(a.x),
      y1: roundSnapValue(a.y),
      x2: roundSnapValue(b.x),
      y2: roundSnapValue(b.y),
      kind,
      label,
      ...(marker
        ? {
            marker: {
              x: roundSnapValue(marker.x),
              y: roundSnapValue(marker.y),
              kind: 'edge-point' as const,
            },
          }
        : {}),
      ...(segments?.length ? { spacingSegments: toWorldSegments(worldMatrix, segments) } : {}),
    };

    considerCoupled(
      id,
      kind,
      priority,
      'point',
      rawDx + worldCorrection.x,
      rawDy + worldCorrection.y,
      [guide],
      {},
    );
  };

  // Local 1/4, 1/3, 1/2, 2/3 and 3/4 guides across the Frame's padded content box.
  for (const spec of FRACTION_SPECS) {
    const x = content.left + contentWidth * spec.ratio;
    const y = content.top + contentHeight * spec.ratio;
    for (let index = 0; index < localMovedPoints.length; index += 1) {
      const point = localMovedPoints[index];
      if (
        point.y >= content.top - localYTolerance &&
        point.y <= content.bottom + localYTolerance
      ) {
        emit(
          `frame-local:${frame.id}:x:${spec.label}:vertex-${index}`,
          'fractional',
          PRIORITY_FRACTIONAL,
          `Frame X · ${spec.label}`,
          x - point.x,
          0,
          { x, y: content.top },
          { x, y: content.bottom },
          { x, y: Math.max(content.top, Math.min(content.bottom, point.y)) },
        );
      }
      if (
        point.x >= content.left - localXTolerance &&
        point.x <= content.right + localXTolerance
      ) {
        emit(
          `frame-local:${frame.id}:y:${spec.label}:vertex-${index}`,
          'fractional',
          PRIORITY_FRACTIONAL,
          `Frame Y · ${spec.label}`,
          0,
          y - point.y,
          { x: content.left, y },
          { x: content.right, y },
          { x: Math.max(content.left, Math.min(content.right, point.x)), y },
        );
      }
    }
  }

  const fitsHorizontally =
    movedBounds.width <= contentWidth + 0.5 &&
    movedBounds.top >= content.top - localYTolerance &&
    movedBounds.bottom <= content.bottom + localYTolerance;
  const fitsVertically =
    movedBounds.height <= contentHeight + 0.5 &&
    movedBounds.left >= content.left - localXTolerance &&
    movedBounds.right <= content.right + localXTolerance;

  // Explicit padding edges retain the same semantics as an axis-aligned Frame,
  // but the correction now follows the transformed local axis.
  if (fitsHorizontally && padLeft > 0) {
    emit(
      `frame-local:${frame.id}:padding:left`,
      'mirror-padding',
      PRIORITY_FRACTIONAL + 0.25,
      `Padding ${Math.round(padLeft)}`,
      content.left - movedBounds.left,
      0,
      { x: content.left, y: content.top },
      { x: content.left, y: content.bottom },
      { x: content.left, y: movedBounds.centerY },
      [{
        a: { x: outer.left, y: movedBounds.centerY },
        b: { x: content.left, y: movedBounds.centerY },
        orientation: 'horizontal',
        value: padLeft,
      }],
    );
  }
  if (fitsHorizontally && padRight > 0) {
    emit(
      `frame-local:${frame.id}:padding:right`,
      'mirror-padding',
      PRIORITY_FRACTIONAL + 0.25,
      `Padding ${Math.round(padRight)}`,
      content.right - movedBounds.right,
      0,
      { x: content.right, y: content.top },
      { x: content.right, y: content.bottom },
      { x: content.right, y: movedBounds.centerY },
      [{
        a: { x: content.right, y: movedBounds.centerY },
        b: { x: outer.right, y: movedBounds.centerY },
        orientation: 'horizontal',
        value: padRight,
      }],
    );
  }
  if (fitsVertically && padTop > 0) {
    emit(
      `frame-local:${frame.id}:padding:top`,
      'mirror-padding',
      PRIORITY_FRACTIONAL + 0.25,
      `Padding ${Math.round(padTop)}`,
      0,
      content.top - movedBounds.top,
      { x: content.left, y: content.top },
      { x: content.right, y: content.top },
      { x: movedBounds.centerX, y: content.top },
      [{
        a: { x: movedBounds.centerX, y: outer.top },
        b: { x: movedBounds.centerX, y: content.top },
        orientation: 'vertical',
        value: padTop,
      }],
    );
  }
  if (fitsVertically && padBottom > 0) {
    emit(
      `frame-local:${frame.id}:padding:bottom`,
      'mirror-padding',
      PRIORITY_FRACTIONAL + 0.25,
      `Padding ${Math.round(padBottom)}`,
      0,
      content.bottom - movedBounds.bottom,
      { x: content.left, y: content.bottom },
      { x: content.right, y: content.bottom },
      { x: movedBounds.centerX, y: content.bottom },
      [{
        a: { x: movedBounds.centerX, y: content.bottom },
        b: { x: movedBounds.centerX, y: outer.bottom },
        orientation: 'vertical',
        value: padBottom,
      }],
    );
  }

  // Equal-padding centering (mirror snap) in each Frame-local axis.
  if (fitsHorizontally && (contentWidth - movedBounds.width) * 0.5 >= 0.5) {
    const targetLeft = content.left + (contentWidth - movedBounds.width) * 0.5;
    const centerX = content.left + contentWidth * 0.5;
    const gap = (contentWidth - movedBounds.width) * 0.5;
    emit(
      `frame-local:${frame.id}:mirror:x`,
      'mirror-padding',
      PRIORITY_CENTER,
      `Mirror ${Math.round(gap)}`,
      targetLeft - movedBounds.left,
      0,
      { x: centerX, y: content.top },
      { x: centerX, y: content.bottom },
      { x: centerX, y: movedBounds.centerY },
      [
        {
          a: { x: content.left, y: movedBounds.centerY },
          b: { x: targetLeft, y: movedBounds.centerY },
          orientation: 'horizontal',
          value: gap,
        },
        {
          a: { x: targetLeft + movedBounds.width, y: movedBounds.centerY },
          b: { x: content.right, y: movedBounds.centerY },
          orientation: 'horizontal',
          value: gap,
        },
      ],
    );
  }
  if (fitsVertically && (contentHeight - movedBounds.height) * 0.5 >= 0.5) {
    const targetTop = content.top + (contentHeight - movedBounds.height) * 0.5;
    const centerY = content.top + contentHeight * 0.5;
    const gap = (contentHeight - movedBounds.height) * 0.5;
    emit(
      `frame-local:${frame.id}:mirror:y`,
      'mirror-padding',
      PRIORITY_CENTER,
      `Mirror ${Math.round(gap)}`,
      0,
      targetTop - movedBounds.top,
      { x: content.left, y: centerY },
      { x: content.right, y: centerY },
      { x: movedBounds.centerX, y: centerY },
      [
        {
          a: { x: movedBounds.centerX, y: content.top },
          b: { x: movedBounds.centerX, y: targetTop },
          orientation: 'vertical',
          value: gap,
        },
        {
          a: { x: movedBounds.centerX, y: targetTop + movedBounds.height },
          b: { x: movedBounds.centerX, y: content.bottom },
          orientation: 'vertical',
          value: gap,
        },
      ],
    );
  }
}
