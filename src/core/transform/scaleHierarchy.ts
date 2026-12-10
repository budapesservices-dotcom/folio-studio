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
import { computeAncestorChainMatrix } from './hierarchy';
import { roundTransformNum } from './matrix2d';
import { resolveNodePivot, worldPointToLocal } from './nodeVisualTransform';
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

export interface CompositionScaleOptions {
  /** Multiplicative scale factor along X (> 0). */
  readonly factorX: number;
  /** Multiplicative scale factor along Y (> 0). Defaults to `factorX`. */
  readonly factorY?: number;
  /** Explicit world pivot point. Takes precedence over `origin` when provided. */
  readonly pivot?: Point2D;
  /** 9-point Reference Origin within `bounds` when `pivot` is omitted (default `'center'`). */
  readonly origin?: ReferenceOriginInput;
  /** Optional document node map so scaled ancestor chains are inverted cleanly. */
  readonly nodeById?: ReadonlyMap<string, DesignNode>;
  /** Minimum absolute scale factor floor (default 0.05). */
  readonly minScale?: number;
  /** Maximum absolute scale factor ceiling (default 100). */
  readonly maxScale?: number;
}

const COMP_SCALE_EPS = 1e-4;

function hasAncestorInSet(
  node: DesignNode,
  idSet: ReadonlySet<string>,
  nodeById?: ReadonlyMap<string, DesignNode>,
): boolean {
  let pid = node.parentId;
  const seen = new Set<string>([node.id]);
  while (pid && !seen.has(pid)) {
    if (idSet.has(pid)) return true;
    seen.add(pid);
    pid = nodeById?.get(pid)?.parentId ?? null;
  }
  return false;
}

/**
 * V2.3 Composition Scale (Scale Tool `K`):
 * Updates hierarchical `scaleX`/`scaleY` (and `visualOffset` for zero-jump pivot compensation)
 * on top-most selected roots ONLY. Never bakes scale into child `x`/`y`/`width`/`height`,
 * typography `fontSize`, radii, strokes, Stack/Grid gap/padding, or master Components.
 */
export function applyCompositionScaleToNodes(
  nodes: readonly DesignNode[],
  bounds: Bounds2D,
  options: CompositionScaleOptions,
): DesignNode[] {
  if (nodes.length === 0) return [];
  const rawFx = Math.max(0.001, options.factorX);
  const rawFy = Math.max(0.001, options.factorY ?? options.factorX);
  const minScale = options.minScale ?? 0.05;
  const maxScale = options.maxScale ?? 100;
  const worldPivot = options.pivot ?? resolveOriginPointInBox(bounds, options.origin ?? 'center');

  const inputIdSet = new Set<string>(nodes.map((n) => n.id));
  const lookupMap: ReadonlyMap<string, DesignNode> =
    options.nodeById ?? new Map(nodes.map((n) => [n.id, n]));

  return nodes.map((node): DesignNode => {
    // Guard against double-scaling: if an ancestor is also being composition-scaled,
    // leave descendants untouched so hierarchical world matrices compose strictly once.
    if (hasAncestorInSet(node, inputIdSet, lookupMap)) {
      return node;
    }

    const oldSx = node.scaleX ?? 1;
    const oldSy = node.scaleY ?? 1;
    const signX = oldSx < 0 ? -1 : 1;
    const signY = oldSy < 0 ? -1 : 1;
    const clampedMagX = Math.max(minScale, Math.min(maxScale, Math.abs(oldSx) * rawFx));
    const clampedMagY = Math.max(minScale, Math.min(maxScale, Math.abs(oldSy) * rawFy));
    const nextSx = roundTransformNum(clampedMagX * signX, 4);
    const nextSy = roundTransformNum(clampedMagY * signY, 4);

    const effFx = nextSx / oldSx;
    const effFy = nextSy / oldSy;

    const ancMatrix = options.nodeById
      ? computeAncestorChainMatrix(node, options.nodeById)
      : null;
    const localPivot = ancMatrix
      ? (worldPointToLocal(ancMatrix, worldPivot) ?? worldPivot)
      : worldPivot;

    const nodePivot = resolveNodePivot(node);
    const oldLandedX = nodePivot.x + (node.visualOffset?.x ?? 0);
    const oldLandedY = nodePivot.y + (node.visualOffset?.y ?? 0);
    const newLandedX = localPivot.x + (oldLandedX - localPivot.x) * effFx;
    const newLandedY = localPivot.y + (oldLandedY - localPivot.y) * effFy;
    const nextVx = roundTransformNum(newLandedX - nodePivot.x, 4);
    const nextVy = roundTransformNum(newLandedY - nodePivot.y, 4);

    const cleanScaleX = Math.abs(nextSx - 1) < COMP_SCALE_EPS ? undefined : nextSx;
    const cleanScaleY = Math.abs(nextSy - 1) < COMP_SCALE_EPS ? undefined : nextSy;
    const cleanVisualOffset =
      Math.abs(nextVx) < COMP_SCALE_EPS && Math.abs(nextVy) < COMP_SCALE_EPS
        ? undefined
        : { x: nextVx, y: nextVy };

    return {
      ...node,
      scaleX: cleanScaleX,
      scaleY: cleanScaleY,
      visualOffset: cleanVisualOffset,
    };
  });
}
