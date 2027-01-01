import type { DesignNode, PathNode, StrokeAlign } from '../../../core/document/types';
import { getPathContours } from '../../../core/document/vector';
import { applyMatrixToPoint, type Matrix2D } from '../../../core/transform';
import {
  compileEllipseRegion,
  computeBBoxSpan,
  computeContoursBBox,
  computePointsBBox,
  flattenPathContoursLocal,
  flattenRoundedRectWorld,
  type CompiledEllipseRegion,
  type CompiledPolygonRegion,
  type CompiledRegion,
  type CornerRadiiLike,
  type Point2D,
} from './clipChain';

export type InkAtom =
  | CompiledRegion
  | { readonly kind: 'polylines'; readonly lines: readonly (readonly Point2D[])[] };

function isVisiblePaint(paint: string | undefined): boolean {
  if (!paint) return false;
  const trimmed = paint.trim().toLowerCase();
  return trimmed.length > 0 && trimmed !== 'none' && trimmed !== 'transparent';
}

export function hasVisibleNodeFill(node: DesignNode): boolean {
  if (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse' || node.type === 'path') {
    return isVisiblePaint(node.style.fill);
  }
  return true;
}

export function hasVisibleNodeStroke(node: DesignNode): boolean {
  if (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse' || node.type === 'path') {
    return isVisiblePaint(node.style.stroke) && (node.style.strokeWidth ?? 0) > 0;
  }
  return false;
}

function getStrokePads(strokeWidth: number, strokeAlign: StrokeAlign | undefined): {
  readonly outPad: number;
  readonly inPad: number;
} {
  if (strokeWidth <= 0) return { outPad: 0, inPad: 0 };
  if (strokeAlign === 'outside') return { outPad: strokeWidth, inPad: 0 };
  if (strokeAlign === 'inside') return { outPad: 0, inPad: strokeWidth };
  return { outPad: strokeWidth * 0.5, inPad: strokeWidth * 0.5 };
}

function adjustCornerRadii(
  cornerRadii: CornerRadiiLike | undefined,
  delta: number,
): CornerRadiiLike | undefined {
  if (!cornerRadii) return undefined;
  return {
    topLeft: Math.max(0, cornerRadii.topLeft + delta),
    topRight: Math.max(0, cornerRadii.topRight + delta),
    bottomRight: Math.max(0, cornerRadii.bottomRight + delta),
    bottomLeft: Math.max(0, cornerRadii.bottomLeft + delta),
  };
}

function flattenEllipseWorld(ellipse: CompiledEllipseRegion): Point2D[] {
  const [u0, u1, u2, u3, cx, cy] = ellipse.unitToWorld;
  const span = Math.max(1e-6, computeBBoxSpan(ellipse.bbox));
  const flatTol = Math.max(1e-9, span * 1e-3);
  const rMax = Math.max(Math.hypot(u0, u1), Math.hypot(u2, u3), 1e-6);
  const cosHalf = Math.max(-1, Math.min(1, 1 - flatTol / rMax));
  const dTheta = Math.acos(cosHalf) * 2;
  const steps = Math.max(
    16,
    Math.min(256, Number.isFinite(dTheta) && dTheta > 1e-6 ? Math.ceil((Math.PI * 2) / dTheta) : 64),
  );
  const pts: Point2D[] = [];
  for (let i = 0; i < steps; i += 1) {
    const theta = (i / steps) * Math.PI * 2;
    const ct = Math.cos(theta);
    const st = Math.sin(theta);
    pts.push({
      x: u0 * ct + u2 * st + cx,
      y: u1 * ct + u3 * st + cy,
    });
  }
  return pts;
}

/**
 * Builds an affine-exact capsule polygon around local-space segment `a -> b`
 * with local half-width `radius`, then transforms every vertex to world space
 * via `worldMatrix` (preserving non-uniform scale and shear 100% identically to SVG).
 */
function buildSegmentCapsuleLocalToWorld(
  a: Point2D,
  b: Point2D,
  radius: number,
  worldMatrix: Matrix2D,
): CompiledPolygonRegion {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  const capSteps = 4; // 4 segments per semicircle -> clean convex 10-gon capsule
  const pts: Point2D[] = [];

  if (len <= 1e-12) {
    for (let i = 0; i < 8; i += 1) {
      const ang = (i / 8) * Math.PI * 2;
      pts.push(
        applyMatrixToPoint(worldMatrix, {
          x: a.x + Math.cos(ang) * radius,
          y: a.y + Math.sin(ang) * radius,
        }),
      );
    }
  } else {
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    // End-cap around B from +normal to -normal
    for (let i = 0; i <= capSteps; i += 1) {
      const ang = (i / capSteps) * Math.PI;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      pts.push(
        applyMatrixToPoint(worldMatrix, {
          x: b.x + (nx * ca + ux * sa) * radius,
          y: b.y + (ny * ca + uy * sa) * radius,
        }),
      );
    }
    // End-cap around A from -normal to +normal
    for (let i = 0; i <= capSteps; i += 1) {
      const ang = (i / capSteps) * Math.PI;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      pts.push(
        applyMatrixToPoint(worldMatrix, {
          x: a.x + (-nx * ca - ux * sa) * radius,
          y: a.y + (-ny * ca - uy * sa) * radius,
        }),
      );
    }
  }

  return {
    kind: 'polygon',
    contours: [pts],
    fillRule: 'nonzero',
    bbox: computePointsBBox(pts),
  };
}

/**
 * Builds a triangular arrowhead polygon in local space at `tip` pointing along
 * local unit direction `(ux, uy)`, then transforms all 3 vertices by `worldMatrix`.
 */
function buildArrowheadLocalToWorld(
  tip: Point2D,
  ux: number,
  uy: number,
  localStrokeWidth: number,
  worldMatrix: Matrix2D,
): CompiledPolygonRegion {
  const arrowLen = Math.max(8, localStrokeWidth * 3.5);
  const arrowHalfW = Math.max(5, localStrokeWidth * 2.2);
  const nx = -uy;
  const ny = ux;
  const baseCenterX = tip.x - ux * arrowLen;
  const baseCenterY = tip.y - uy * arrowLen;
  const pts: Point2D[] = [
    applyMatrixToPoint(worldMatrix, tip),
    applyMatrixToPoint(worldMatrix, {
      x: baseCenterX + nx * arrowHalfW,
      y: baseCenterY + ny * arrowHalfW,
    }),
    applyMatrixToPoint(worldMatrix, {
      x: baseCenterX - nx * arrowHalfW,
      y: baseCenterY - ny * arrowHalfW,
    }),
  ];
  return {
    kind: 'polygon',
    contours: [pts],
    fillRule: 'nonzero',
    bbox: computePointsBBox(pts),
  };
}

function compilePathInkAtoms(node: PathNode, worldMatrix: Matrix2D): InkAtom[] {
  const localLines = flattenPathContoursLocal(node, worldMatrix);
  if (localLines.length === 0) return [];

  const contoursMeta = getPathContours(node);
  const filled = hasVisibleNodeFill(node);
  const stroked = hasVisibleNodeStroke(node);
  const atoms: InkAtom[] = [];

  if (filled) {
    const worldLines = localLines
      .filter((c) => c.length >= 3)
      .map((c) => c.map((p) => applyMatrixToPoint(worldMatrix, p)));
    if (worldLines.length > 0) {
      atoms.push({
        kind: 'polygon',
        contours: worldLines,
        fillRule: node.style.fillRule ?? 'nonzero',
        bbox: computeContoursBBox(worldLines),
      });
    }
  }

  if (stroked) {
    const localStrokeWidth = node.style.strokeWidth;
    const halfW = Math.max(localStrokeWidth * 0.5, 1e-6);

    for (let cIdx = 0; cIdx < localLines.length; cIdx += 1) {
      const poly = localLines[cIdx];
      const isClosed = contoursMeta[cIdx]?.closed ?? node.closed;
      if (poly.length < 2) continue;
      const segCount = isClosed ? poly.length : poly.length - 1;
      for (let i = 0; i < segCount; i += 1) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        atoms.push(buildSegmentCapsuleLocalToWorld(a, b, halfW, worldMatrix));
      }

      // Arrowheads on open contours (built in local space, transformed by worldMatrix)
      if (!isClosed && poly.length >= 2) {
        if (node.style.arrowEnd) {
          const prev = poly[poly.length - 2];
          const tip = poly[poly.length - 1];
          const len = Math.hypot(tip.x - prev.x, tip.y - prev.y);
          if (len > 1e-9) {
            atoms.push(
              buildArrowheadLocalToWorld(
                tip,
                (tip.x - prev.x) / len,
                (tip.y - prev.y) / len,
                localStrokeWidth,
                worldMatrix,
              ),
            );
          }
        }
        if (node.style.arrowStart) {
          const tip = poly[0];
          const next = poly[1];
          const len = Math.hypot(tip.x - next.x, tip.y - next.y);
          if (len > 1e-9) {
            atoms.push(
              buildArrowheadLocalToWorld(
                tip,
                (tip.x - next.x) / len,
                (tip.y - next.y) / len,
                localStrokeWidth,
                worldMatrix,
              ),
            );
          }
        }
      }
    }
  }

  // Fallback for open path with neither fill nor stroke (zero-area hairline)
  if (atoms.length === 0) {
    const pt = (lx: number, ly: number): Point2D =>
      applyMatrixToPoint(worldMatrix, { x: node.x + lx, y: node.y + ly });
    const fallbackLines = localLines.length > 0
      ? localLines.map((c) => c.map((p) => applyMatrixToPoint(worldMatrix, p)))
      : contoursMeta.map((c) => c.points.map((p) => pt(p.x, p.y))).filter((l) => l.length >= 2);
    if (fallbackLines.length > 0) {
      atoms.push({ kind: 'polylines', lines: fallbackLines });
    }
  }

  return atoms;
}

/**
 * Compiles a `DesignNode` into one or more world-space `InkAtom`s aligned with
 * FOLIO's visual rendering and `hitTest.ts` semantics:
 * - Filled shapes -> filled region (expanded by outward stroke pad).
 * - Stroke-only shapes (`fill: 'none'` / transparent + `strokeWidth > 0`) ->
 *   hollow stroke bands (`evenodd` outer+inner) for rect/frame/ellipse, or
 *   stroke capsule atoms (+ arrowheads) for paths.
 * - Text / Image / ComponentInstance / Group -> transformed layout OBB.
 */
export function compileNodeInkAtoms(
  node: DesignNode,
  worldMatrix: Matrix2D,
): InkAtom[] {
  if (node.type === 'path') {
    return compilePathInkAtoms(node, worldMatrix);
  }

  if (node.width <= 0 || node.height <= 0) return [];

  if (node.type === 'ellipse') {
    const filled = hasVisibleNodeFill(node);
    const stroked = hasVisibleNodeStroke(node);
    const { outPad, inPad } = stroked
      ? getStrokePads(node.style.strokeWidth, node.style.strokeAlign)
      : { outPad: 0, inPad: 0 };

    if (!filled && stroked) {
      const outer = compileEllipseRegion(
        node.x - outPad,
        node.y - outPad,
        node.width + outPad * 2,
        node.height + outPad * 2,
        worldMatrix,
      );
      if (!outer) return [];
      const innerW = node.width - inPad * 2;
      const innerH = node.height - inPad * 2;
      if (innerW <= 1e-6 || innerH <= 1e-6) {
        return [outer];
      }
      const inner = compileEllipseRegion(
        node.x + inPad,
        node.y + inPad,
        innerW,
        innerH,
        worldMatrix,
      );
      if (!inner) return [outer];
      const contours = [flattenEllipseWorld(outer), flattenEllipseWorld(inner)];
      return [{
        kind: 'polygon',
        contours,
        fillRule: 'evenodd',
        bbox: outer.bbox,
      }];
    }

    const region = compileEllipseRegion(
      node.x - outPad,
      node.y - outPad,
      node.width + outPad * 2,
      node.height + outPad * 2,
      worldMatrix,
    );
    return region ? [region] : [];
  }

  if (node.type === 'rect' || node.type === 'frame') {
    const filled = hasVisibleNodeFill(node);
    const stroked = hasVisibleNodeStroke(node);
    const { outPad, inPad } = stroked
      ? getStrokePads(node.style.strokeWidth, node.style.strokeAlign)
      : { outPad: 0, inPad: 0 };
    const baseRadius = node.style.radius ?? 0;
    const outerRadius = baseRadius > 0 ? Math.max(0, baseRadius + outPad) : 0;
    const outerCornerRadii = adjustCornerRadii(node.style.cornerRadii, outPad);

    const outerPoly = flattenRoundedRectWorld(
      node.x - outPad,
      node.y - outPad,
      node.width + outPad * 2,
      node.height + outPad * 2,
      outerRadius,
      worldMatrix,
      outerCornerRadii,
    );

    if (!filled && stroked) {
      const innerW = node.width - inPad * 2;
      const innerH = node.height - inPad * 2;
      if (innerW > 1e-6 && innerH > 1e-6) {
        const innerRadius = Math.max(0, baseRadius - inPad);
        const innerCornerRadii = adjustCornerRadii(node.style.cornerRadii, -inPad);
        const innerPoly = flattenRoundedRectWorld(
          node.x + inPad,
          node.y + inPad,
          innerW,
          innerH,
          innerRadius,
          worldMatrix,
          innerCornerRadii,
        );
        return [{
          kind: 'polygon',
          contours: [outerPoly, innerPoly],
          fillRule: 'evenodd',
          bbox: computePointsBBox(outerPoly),
        }];
      }
    }

    return [{
      kind: 'polygon',
      contours: [outerPoly],
      fillRule: 'nonzero',
      bbox: computePointsBBox(outerPoly),
    }];
  }

  // text, image, component-instance, group -> transformed layout OBB
  const poly = flattenRoundedRectWorld(
    node.x,
    node.y,
    node.width,
    node.height,
    0,
    worldMatrix,
  );
  return [{
    kind: 'polygon',
    contours: [poly],
    fillRule: 'nonzero',
    bbox: computePointsBBox(poly),
  }];
}
