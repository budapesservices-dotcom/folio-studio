/**
 * Unified Transform Kernel — Hierarchy Scaling & Frame Resize Separation.
 *
 * Strictly separates:
 *   1. Frame Resize (Select Tool V): changes container bounds only; children follow
 *      Freeform or Stack/Grid layout rules.
 *   2. Scale Tool (K): scales an entire selected hierarchy (positions, sizes, nested frames,
 *      Stack/Grid gap & padding, typography fontSize, radii, strokeWidth, vector paths)
 *      as one visual unit around the active 9-point Reference Origin or custom pivot.
 */

import type { DesignNode, NodeLayoutConfig } from '../document/types';
import { scalePathNodeGeometry } from '../document/vector';
import { roundTransformNum } from './matrix2d';
import { resolveOriginPointInBox } from './referenceOrigin';
import type { Bounds2D, Point2D, ReferenceOriginInput } from './types';

function roundGeom(value: number): number {
  return roundTransformNum(value, 2);
}

function scaleLayoutSpacing(layout: NodeLayoutConfig, factor: number): NodeLayoutConfig {
  const safeFactor = Math.max(0.01, factor);
  return {
    ...layout,
    gap: Math.max(0, roundGeom(layout.gap * safeFactor)),
    ...(layout.rowGap !== undefined ? { rowGap: Math.max(0, roundGeom(layout.rowGap * safeFactor)) } : {}),
    ...(layout.columnGap !== undefined ? { columnGap: Math.max(0, roundGeom(layout.columnGap * safeFactor)) } : {}),
    padding: {
      top: Math.max(0, roundGeom(layout.padding.top * safeFactor)),
      right: Math.max(0, roundGeom(layout.padding.right * safeFactor)),
      bottom: Math.max(0, roundGeom(layout.padding.bottom * safeFactor)),
      left: Math.max(0, roundGeom(layout.padding.left * safeFactor)),
    },
  };
}

export interface ScaleHierarchyOptions {
  /** Scale factor along X (> 0). */
  readonly scaleX: number;
  /** Scale factor along Y (> 0). Defaults to `scaleX`. */
  readonly scaleY?: number;
  /** Explicit world pivot point. Takes precedence over `origin` when provided. */
  readonly pivot?: Point2D;
  /** 9-point Reference Origin within `bounds` when `pivot` is omitted (default `'center'`). */
  readonly origin?: ReferenceOriginInput;
  /** Scale font sizes, radii, stroke widths, and layout gap/padding proportionally (true for Scale Tool K). */
  readonly scaleVisualProps?: boolean;
  /** Minimum dimension floor per node (default 1 when scaling, 8 when interactive). */
  readonly minDimension?: number;
}

/**
 * Scales `nodes` proportionally around a single authoritative pivot (`pivot` or 9-point `origin`
 * on `bounds`) using the unified affine scale mapping:
 *
 *   x' = pivot.x + (x - pivot.x) * scaleX
 *   y' = pivot.y + (y - pivot.y) * scaleY
 *   w' = w * scaleX
 *   h' = h * scaleY
 *
 * When `scaleVisualProps` is true (Scale Tool `K`), also scales text `fontSize`, border
 * `radius`/`cornerRadii`, `strokeWidth`, vector path points, AND Stack/Grid Frame `gap` & `padding`
 * so the entire hierarchy scales as one cohesive visual unit.
 */
export function scaleNodeHierarchy(
  nodes: readonly DesignNode[],
  bounds: Bounds2D,
  options: ScaleHierarchyOptions,
): DesignNode[] {
  const sx = Math.max(0.01, options.scaleX);
  const sy = Math.max(0.01, options.scaleY ?? options.scaleX);
  const pivot = options.pivot ?? resolveOriginPointInBox(bounds, options.origin ?? 'center');
  const visualScale = Math.min(sx, sy);
  const scaleVisual = options.scaleVisualProps !== false;
  const minDim = options.minDimension ?? 1;

  return nodes.map((node): DesignNode => {
    const nodeMinW = Math.min(minDim, Math.max(1, node.width));
    const nodeMinH = Math.min(minDim, Math.max(1, node.height));
    const x = roundGeom(pivot.x + (node.x - pivot.x) * sx);
    const y = roundGeom(pivot.y + (node.y - pivot.y) * sy);
    const width = roundGeom(Math.max(nodeMinW, node.width * sx));
    const height = roundGeom(Math.max(nodeMinH, node.height * sy));
    const nextLayout =
      scaleVisual && node.layout && node.layout.mode !== 'none'
        ? scaleLayoutSpacing(node.layout, visualScale)
        : node.layout;

    if (node.type === 'text') {
      return {
        ...node,
        x,
        y,
        width,
        height,
        style: scaleVisual
          ? {
              ...node.style,
              fontSize: Math.max(4, roundGeom(node.style.fontSize * visualScale)),
            }
          : node.style,
      };
    }

    if (node.type === 'rect' || node.type === 'frame') {
      const nextCornerRadii =
        scaleVisual && node.style.cornerRadii
          ? {
              topLeft: roundGeom(node.style.cornerRadii.topLeft * visualScale),
              topRight: roundGeom(node.style.cornerRadii.topRight * visualScale),
              bottomRight: roundGeom(node.style.cornerRadii.bottomRight * visualScale),
              bottomLeft: roundGeom(node.style.cornerRadii.bottomLeft * visualScale),
            }
          : node.style.cornerRadii;
      return {
        ...node,
        x,
        y,
        width,
        height,
        ...(nextLayout !== node.layout ? { layout: nextLayout } : {}),
        style: {
          ...node.style,
          radius:
            node.style.radius === undefined
              ? undefined
              : roundGeom(node.style.radius * visualScale),
          ...(nextCornerRadii ? { cornerRadii: nextCornerRadii } : {}),
          strokeWidth: scaleVisual
            ? Math.max(0, roundGeom(node.style.strokeWidth * visualScale))
            : node.style.strokeWidth,
        },
      };
    }

    if (node.type === 'ellipse') {
      return {
        ...node,
        x,
        y,
        width,
        height,
        ...(nextLayout !== node.layout ? { layout: nextLayout } : {}),
        style: scaleVisual
          ? {
              ...node.style,
              strokeWidth: Math.max(0, roundGeom(node.style.strokeWidth * visualScale)),
            }
          : node.style,
      };
    }

    if (node.type === 'path') {
      const scaledPath = scalePathNodeGeometry(
        node,
        x,
        y,
        width,
        height,
        scaleVisual ? visualScale : undefined,
      );
      return nextLayout !== node.layout ? { ...scaledPath, layout: nextLayout } : scaledPath;
    }

    if (node.type === 'image') {
      return {
        ...node,
        x,
        y,
        width,
        height,
        style: scaleVisual
          ? {
              ...node.style,
              radius:
                node.style.radius === undefined
                  ? undefined
                  : roundGeom(node.style.radius * visualScale),
              strokeWidth:
                node.style.strokeWidth === undefined
                  ? undefined
                  : Math.max(0, roundGeom(node.style.strokeWidth * visualScale)),
            }
          : node.style,
      };
    }

    return { ...node, x, y, width, height };
  });
}
