/**
 * Pure direct-manipulation handle geometry and drag solvers for Node Logic's
 * "Set in Canvas" Transform Preview.
 *
 * Built strictly on FOLIO's Unified Transform Kernel (`src/core/transform`) so
 * Move, Scale/Resize handles, Rotate handle, 9-point Reference Origin, and
 * inverse-matrix hit-testing share the exact same 2D affine math as Main Canvas,
 * Component Canvas, Animation Engine, and Export.
 */

import type { DesignNode } from '../../core/document/types';
import {
  applyMatrixToPoint,
  composeTransformAroundPivot,
  isWorldPointInsideTransformedBox,
  normalizeReferenceOrigin,
  resolveOriginPointInBox,
  roundTransformNum,
  transformBoxToWorldCorners,
  type Matrix2D,
  type Point2D,
  type ReferenceOrigin,
  type ReferenceOriginInput,
} from '../../core/transform';
import type { TransformVisualValues } from '../../engines/prototype';

export type TransformPreviewScaleHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type TransformPreviewHandleId = TransformPreviewScaleHandle | 'rotate';

export interface TransformPreviewOverlayGeometry {
  readonly matrix: Matrix2D;
  readonly baseOriginPoint: Point2D;
  readonly transformedOriginPoint: Point2D;
  readonly transformedCenter: Point2D;
  readonly corners: readonly [Point2D, Point2D, Point2D, Point2D];
  readonly scaleHandles: ReadonlyArray<{ readonly id: TransformPreviewScaleHandle; readonly point: Point2D }>;
  readonly rotateStemStart: Point2D;
  readonly rotateHandlePoint: Point2D;
}

const SCALE_HANDLE_LOCAL_FACTORS: ReadonlyArray<{
  readonly id: TransformPreviewScaleHandle;
  readonly fx: number;
  readonly fy: number;
}> = Object.freeze([
  { id: 'nw', fx: 0, fy: 0 },
  { id: 'n', fx: 0.5, fy: 0 },
  { id: 'ne', fx: 1, fy: 0 },
  { id: 'e', fx: 1, fy: 0.5 },
  { id: 'se', fx: 1, fy: 1 },
  { id: 's', fx: 0.5, fy: 1 },
  { id: 'sw', fx: 0, fy: 1 },
  { id: 'w', fx: 0, fy: 0.5 },
]);

/**
 * Builds the 2D affine matrix representing a Node Logic `TransformVisualValues`
 * applied to `targetNode` around its 9-point Reference Origin.
 */
export function buildNodeLogicPreviewMatrix(
  targetNode: Pick<DesignNode, 'x' | 'y' | 'width' | 'height'>,
  values: TransformVisualValues,
  origin?: ReferenceOriginInput | null,
): Matrix2D {
  const canonicalOrigin = normalizeReferenceOrigin(origin, 'center');
  const pivot = resolveOriginPointInBox(targetNode, canonicalOrigin);
  return composeTransformAroundPivot({
    pivotX: pivot.x,
    pivotY: pivot.y,
    translateX: values.translateX,
    translateY: values.translateY,
    rotationDeg: values.rotate,
    scaleX: values.scaleX,
    scaleY: values.uniformScale ? values.scaleX : values.scaleY,
  });
}

/**
 * Computes transformed bounding polygon, 8 scale/resize handles, top rotate handle,
 * and Reference Origin pin for Node Logic's Set-in-Canvas overlay.
 */
export function computeTransformPreviewOverlayGeometry(
  targetNode: Pick<DesignNode, 'x' | 'y' | 'width' | 'height'>,
  values: TransformVisualValues,
  origin: ReferenceOriginInput | null | undefined,
  invZoom = 1,
): TransformPreviewOverlayGeometry {
  const canonicalOrigin: ReferenceOrigin = normalizeReferenceOrigin(origin, 'center');
  const baseOriginPoint = resolveOriginPointInBox(targetNode, canonicalOrigin);
  const matrix = buildNodeLogicPreviewMatrix(targetNode, values, canonicalOrigin);
  const corners = transformBoxToWorldCorners(targetNode, matrix);
  const transformedOriginPoint = applyMatrixToPoint(matrix, baseOriginPoint);
  const transformedCenter = applyMatrixToPoint(matrix, {
    x: targetNode.x + targetNode.width / 2,
    y: targetNode.y + targetNode.height / 2,
  });

  const scaleHandles = SCALE_HANDLE_LOCAL_FACTORS.map(({ id, fx, fy }) => ({
    id,
    point: applyMatrixToPoint(matrix, {
      x: targetNode.x + targetNode.width * fx,
      y: targetNode.y + targetNode.height * fy,
    }),
  }));

  const rotateStemStart = scaleHandles[1].point; // 'n' top-center handle
  const rad = (values.rotate * Math.PI) / 180;
  // Outward normal of the top edge in screen/SVG coordinates is (sin(rad), -cos(rad))
  const stemLength = Math.max(14, 24 * invZoom);
  const rotateHandlePoint: Point2D = {
    x: roundTransformNum(rotateStemStart.x + Math.sin(rad) * stemLength, 2),
    y: roundTransformNum(rotateStemStart.y - Math.cos(rad) * stemLength, 2),
  };

  return {
    matrix,
    baseOriginPoint,
    transformedOriginPoint,
    transformedCenter,
    corners,
    scaleHandles,
    rotateStemStart,
    rotateHandlePoint,
  };
}

/**
 * Inverse-matrix hit-test for clicking the transformed target layer directly in
 * Node Logic's Set-in-Canvas preview (accurate under arbitrary rotation & scale).
 */
export function hitTestTransformPreviewTarget(
  worldPoint: Point2D,
  targetNode: Pick<DesignNode, 'x' | 'y' | 'width' | 'height'>,
  values: TransformVisualValues,
  origin?: ReferenceOriginInput | null,
): boolean {
  const matrix = buildNodeLogicPreviewMatrix(targetNode, values, origin);
  return isWorldPointInsideTransformedBox(worldPoint, targetNode, matrix, 2);
}

export interface TransformPreviewScaleDragInput {
  readonly targetNode: Pick<DesignNode, 'x' | 'y' | 'width' | 'height'>;
  readonly startValues: TransformVisualValues;
  readonly origin?: ReferenceOriginInput | null;
  readonly handle: TransformPreviewScaleHandle;
  readonly startWorldPoint: Point2D;
  readonly currentWorldPoint: Point2D;
  readonly shiftKey?: boolean;
}

function clampScaleFactor(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return roundTransformNum(Math.max(0.05, Math.min(20, value)), 3);
}

/**
 * Solves direct Scale/Resize handle dragging around the active 9-point Reference Origin
 * in the target's rotated local space (zero origin drift, deterministic round-trip).
 */
export function solveTransformPreviewScaleDrag(
  input: TransformPreviewScaleDragInput,
): TransformVisualValues {
  const canonicalOrigin = normalizeReferenceOrigin(input.origin, 'center');
  const baseOrigin = resolveOriginPointInBox(input.targetNode, canonicalOrigin);
  const affectsX = input.handle.includes('e') || input.handle.includes('w');
  const affectsY = input.handle.includes('n') || input.handle.includes('s');
  const isCorner = affectsX && affectsY;

  if (isCorner) {
    // Preserve the established corner-handle solver; side-handle changes must
    // not alter uniform scaling around the active transform origin.
    const pivotX = baseOrigin.x + input.startValues.translateX;
    const pivotY = baseOrigin.y + input.startValues.translateY;
    const rad = (-input.startValues.rotate * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    const toLocalRel = (pt: Point2D): Point2D => {
      const dx = pt.x - pivotX;
      const dy = pt.y - pivotY;
      return {
        x: dx * cos - dy * sin,
        y: dx * sin + dy * cos,
      };
    };
    const startRel = toLocalRel(input.startWorldPoint);
    const currRel = toLocalRel(input.currentWorldPoint);
    const minRefX = Math.max(4, input.targetNode.width * 0.05);
    const minRefY = Math.max(4, input.targetNode.height * 0.05);
    const startSx = input.startValues.scaleX;
    const startSy = input.startValues.uniformScale ? input.startValues.scaleX : input.startValues.scaleY;
    let nextSx = startSx;
    let nextSy = startSy;

    if (affectsX) {
      if (Math.abs(startRel.x) >= minRefX) {
        nextSx = clampScaleFactor(startSx * (currRel.x / startRel.x));
      } else {
        const sign = input.handle.includes('e') ? 1 : -1;
        const deltaScale = ((currRel.x - startRel.x) * sign) / Math.max(1, input.targetNode.width);
        nextSx = clampScaleFactor(startSx + deltaScale);
      }
    }
    if (affectsY) {
      if (Math.abs(startRel.y) >= minRefY) {
        nextSy = clampScaleFactor(startSy * (currRel.y / startRel.y));
      } else {
        const sign = input.handle.includes('s') ? 1 : -1;
        const deltaScale = ((currRel.y - startRel.y) * sign) / Math.max(1, input.targetNode.height);
        nextSy = clampScaleFactor(startSy + deltaScale);
      }
    }

    const shouldLockUniform = input.startValues.uniformScale || !input.shiftKey;
    if (shouldLockUniform) {
      const chosen = Math.abs(nextSx - startSx) >= Math.abs(nextSy - startSy) ? nextSx : nextSy;
      return {
        ...input.startValues,
        scaleX: chosen,
        scaleY: chosen,
        uniformScale: true,
      };
    }
    return {
      ...input.startValues,
      scaleX: nextSx,
      scaleY: nextSy,
      uniformScale: Math.abs(nextSx - nextSy) < 0.0005,
    };
  }

  const startSx = input.startValues.scaleX;
  const startSy = input.startValues.uniformScale ? input.startValues.scaleX : input.startValues.scaleY;
  let nextSx = startSx;
  let nextSy = startSy;

  // Anchor the opposite edge/corner so a side drag does not move both sides.
  const anchorLocal: Point2D = {
    x: input.handle.includes('w')
      ? input.targetNode.x + input.targetNode.width
      : input.handle.includes('e')
        ? input.targetNode.x
        : input.targetNode.x + input.targetNode.width / 2,
    y: input.handle.includes('n')
      ? input.targetNode.y + input.targetNode.height
      : input.handle.includes('s')
        ? input.targetNode.y
        : input.targetNode.y + input.targetNode.height / 2,
  };
  const startMatrix = buildNodeLogicPreviewMatrix(input.targetNode, input.startValues, canonicalOrigin);
  const anchorWorld = applyMatrixToPoint(startMatrix, anchorLocal);

  const inverseRotation = (-input.startValues.rotate * Math.PI) / 180;
  const cos = Math.cos(inverseRotation);
  const sin = Math.sin(inverseRotation);
  const toLocalVector = (point: Point2D): Point2D => ({
    x: point.x * cos - point.y * sin,
    y: point.x * sin + point.y * cos,
  });
  const startDelta = toLocalVector({
    x: input.startWorldPoint.x - anchorWorld.x,
    y: input.startWorldPoint.y - anchorWorld.y,
  });
  const currentDelta = toLocalVector({
    x: input.currentWorldPoint.x - anchorWorld.x,
    y: input.currentWorldPoint.y - anchorWorld.y,
  });

  if (affectsX && Math.abs(startDelta.x) > 0.0001) {
    nextSx = clampScaleFactor(startSx * (currentDelta.x / startDelta.x));
  }
  if (affectsY && Math.abs(startDelta.y) > 0.0001) {
    nextSy = clampScaleFactor(startSy * (currentDelta.y / startDelta.y));
  }

  // Edge handles stay single-axis even when the initial scale was uniform.
  const shouldLockUniform = isCorner && (input.startValues.uniformScale || !input.shiftKey);
  if (shouldLockUniform) {
    const chosen = Math.abs(nextSx - startSx) >= Math.abs(nextSy - startSy) ? nextSx : nextSy;
    nextSx = chosen;
    nextSy = chosen;
  }

  // Offset translation so the opposite anchor remains at its original world point.
  const offsetX = anchorLocal.x - baseOrigin.x;
  const offsetY = anchorLocal.y - baseOrigin.y;
  const rotation = (input.startValues.rotate * Math.PI) / 180;
  const rotationCos = Math.cos(rotation);
  const rotationSin = Math.sin(rotation);
  const scaledX = nextSx * offsetX;
  const scaledY = nextSy * offsetY;
  const rotatedX = rotationCos * scaledX - rotationSin * scaledY;
  const rotatedY = rotationSin * scaledX + rotationCos * scaledY;
  const translateX = roundTransformNum(anchorWorld.x - baseOrigin.x - rotatedX, 3);
  const translateY = roundTransformNum(anchorWorld.y - baseOrigin.y - rotatedY, 3);

  return {
    ...input.startValues,
    translateX,
    translateY,
    scaleX: nextSx,
    scaleY: nextSy,
    uniformScale: shouldLockUniform || Math.abs(nextSx - nextSy) < 0.0005,
  };
}

export interface TransformPreviewRotateDragInput {
  readonly targetNode: Pick<DesignNode, 'x' | 'y' | 'width' | 'height'>;
  readonly startValues: TransformVisualValues;
  readonly origin?: ReferenceOriginInput | null;
  readonly startWorldPoint: Point2D;
  readonly currentWorldPoint: Point2D;
  readonly shiftKey?: boolean;
}

/**
 * Solves direct Rotate handle dragging around the active 9-point Reference Origin.
 * Holding Shift snaps rotation to crisp 15° increments.
 */
export function solveTransformPreviewRotateDrag(
  input: TransformPreviewRotateDragInput,
): TransformVisualValues {
  const canonicalOrigin = normalizeReferenceOrigin(input.origin, 'center');
  const baseOrigin = resolveOriginPointInBox(input.targetNode, canonicalOrigin);
  const pivotX = baseOrigin.x + input.startValues.translateX;
  const pivotY = baseOrigin.y + input.startValues.translateY;

  const startAngle = (Math.atan2(input.startWorldPoint.y - pivotY, input.startWorldPoint.x - pivotX) * 180) / Math.PI;
  const currAngle = (Math.atan2(input.currentWorldPoint.y - pivotY, input.currentWorldPoint.x - pivotX) * 180) / Math.PI;
  let delta = currAngle - startAngle;
  while (delta > 180) delta -= 360;
  while (delta < -180) delta += 360;

  let nextRotate = input.startValues.rotate + delta;
  if (input.shiftKey) {
    nextRotate = Math.round(nextRotate / 15) * 15;
  }
  nextRotate = roundTransformNum(nextRotate, 1);

  return {
    ...input.startValues,
    rotate: nextRotate,
  };
}
