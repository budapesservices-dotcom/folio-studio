import type { BorderSidesConfig, DesignNode } from '../../core/document/types';
import { computeTextVisualBounds } from '../../core/document/typography';
import { scalePathNodeGeometry } from '../../core/document/vector';
import {
  IDENTITY_MATRIX,
  applyCompositionScaleToNodes,
  applyMatrixToPoint,
  composeTransformAroundPivot,
  computeAncestorChainMatrix,
  computeNodeWorldMatrix,
  getReferenceOriginFactors,
  hasPersistentTransformInChain,
  hasPersistentVisualTransform,
  invertMatrix,
  isIdentityMatrix,
  resolveNodePivot,
  resolveOriginPointInBox,
  transformBoxToWorldAABB,
  transformBoxToWorldCorners,
  worldDeltaToParentLocal,
  worldPointToLocal,
  type ReferenceOriginInput,
} from '../../core/transform';
import {
  areSnapGuidesEqual,
  getNodeWorldGeometry,
  getWorldBounds,
  solveResizeSnap,
  solveAffineResizeSnap,
  solveTranslationSnap,
  type NodeWorldGeometry,
  type SnapGuide,
  type SnapLayerKind,
  type SnapLockState,
  type SnapPointMarker,
  type SnapProfile,
  type SnapSpacingSegment,
  type SnapTelemetry,
  type WorldSegment,
} from './snappingEngine';

export {
  areSnapGuidesEqual,
  getNodeWorldGeometry,
  getWorldBounds,
  solveResizeSnap,
  solveAffineResizeSnap,
  solveTranslationSnap,
  type NodeWorldGeometry,
  type SnapGuide,
  type SnapLayerKind,
  type SnapLockState,
  type SnapPointMarker,
  type SnapProfile,
  type SnapSpacingSegment,
  type SnapTelemetry,
  type WorldSegment,
};

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type Alignment =
  | 'left'
  | 'horizontal-center'
  | 'right'
  | 'top'
  | 'vertical-center'
  | 'bottom';

export type ResizeHandle = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';

export interface SnapResult {
  dx: number;
  dy: number;
  guides: SnapGuide[];
}

export function getBounds(nodes: readonly Pick<DesignNode, 'x' | 'y' | 'width' | 'height'>[]): Bounds | null {
  if (nodes.length === 0) return null;
  const left = Math.min(...nodes.map((node) => node.x));
  const top = Math.min(...nodes.map((node) => node.y));
  const right = Math.max(...nodes.map((node) => node.x + node.width));
  const bottom = Math.max(...nodes.map((node) => node.y + node.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/**
 * Returns the visual world-space bounding box enclosing `nodes`, accounting for
 * persistent `scaleX`, `scaleY`, `visualOffset`, and scaled ancestor chains.
 * Falls back to `getBounds` when no persistent transforms are active (zero overhead).
 */
function getLocalSelectionBounds(node: DesignNode): Bounds {
  if (node.type === 'text') {
    const visual = computeTextVisualBounds(node);
    // One-line text has no useful empty wrapping area: let its selection hug the visible text.
    // Multi-line text keeps its layout box so side handles can still change the wrap width.
    if (visual.lineCount === 1) {
      return { x: visual.x, y: visual.y, width: visual.width, height: visual.height };
    }
  }
  return { x: node.x, y: node.y, width: node.width, height: node.height };
}

/** Local-space counterpart to getVisualSelectionBounds for a single selected node. */
export function getVisualSelectionLocalBounds(node: DesignNode): Bounds {
  return getLocalSelectionBounds(node);
}

export function getVisualSelectionBounds(
  nodes: readonly DesignNode[],
  nodeById?: ReadonlyMap<string, DesignNode>,
): Bounds | null {
  if (nodes.length === 0) return null;
  const resolvedMap: ReadonlyMap<string, DesignNode> =
    nodeById ?? new Map(nodes.map((n) => [n.id, n]));
  // A selection AABB must include ordinary node rotation as well as persistent
  // V2.3 transforms and transformed ancestors. The corner overlay uses the same
  // world matrix, so the AABB used by resize snapping/session math must agree.
  const hasWorldTransform = nodes.some((node) =>
    hasPersistentTransformInChain(node, resolvedMap) || Math.abs(node.rotation ?? 0) > 1e-6,
  );
  if (!hasWorldTransform) {
    if (nodes.length === 1) return getLocalSelectionBounds(nodes[0]);
    return getBounds(nodes);
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    const worldMatrix = computeNodeWorldMatrix(node, resolvedMap);
    const localBounds = getLocalSelectionBounds(node);
    const aabb = transformBoxToWorldAABB(
      {x:localBounds.x,y:localBounds.y,width:localBounds.width,height:localBounds.height},
      worldMatrix,
    );
    if (aabb.x < minX) minX = aabb.x;
    if (aabb.y < minY) minY = aabb.y;
    if (aabb.x + aabb.width > maxX) maxX = aabb.x + aabb.width;
    if (aabb.y + aabb.height > maxY) maxY = aabb.y + aabb.height;
  }
  if (!Number.isFinite(minX)) return getBounds(nodes);
  return {
    x: roundGeom(minX),
    y: roundGeom(minY),
    width: roundGeom(Math.max(1, maxX - minX)),
    height: roundGeom(Math.max(1, maxY - minY)),
  };
}

/**
 * Returns the exact world-space quadrilateral for a single selected node.
 * Unlike its AABB, these corners retain the node's orientation and affine
 * parent transform (including non-uniform-scale × rotation shear).
 */
export function getVisualSelectionCorners(
  nodes: readonly DesignNode[],
  nodeById?: ReadonlyMap<string, DesignNode>,
): readonly [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }, { x: number; y: number }] | null {
  if (nodes.length !== 1) return null;
  const node = nodes[0];
  const resolvedMap: ReadonlyMap<string, DesignNode> =
    nodeById ?? new Map([[node.id, node]]);
  const localBounds = getLocalSelectionBounds(node);
  return transformBoxToWorldCorners(
    { x: localBounds.x, y: localBounds.y, width: localBounds.width, height: localBounds.height },
    computeNodeWorldMatrix(node, resolvedMap),
  );
}

export function snapTranslation(
  nodes: readonly DesignNode[],
  dx: number,
  dy: number,
  canvas: Bounds,
  otherNodes: readonly DesignNode[],
  tolerance: number,
): SnapResult {
  const solved = solveTranslationSnap({
    movingNodes: nodes,
    dx,
    dy,
    artboard: canvas,
    otherNodes,
    toleranceOverride: tolerance,
  });
  return { dx: solved.dx, dy: solved.dy, guides: solved.guides };
}

export function snapResizeBounds(
  bounds: Bounds,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  canvas: Bounds,
  otherNodes: readonly DesignNode[],
  tolerance: number,
  options: { lockAspect?: boolean; fromCenter?: boolean } = {},
): SnapResult {
  const solved = solveResizeSnap({
    bounds,
    handle,
    dx,
    dy,
    artboard: canvas,
    otherNodes,
    toleranceOverride: tolerance,
    lockAspect: options.lockAspect,
    fromCenter: options.fromCenter,
  });
  return { dx: solved.dx, dy: solved.dy, guides: solved.guides };
}

function roundGeom(value: number): number {
  return Math.round(value * 100) / 100;
}

export function nodesGeometryChanged(
  before: readonly DesignNode[],
  after: readonly DesignNode[] | undefined | null,
): boolean {
  if (!after || after.length !== before.length) return false;
  for (let i = 0; i < before.length; i++) {
    const a = before[i];
    const b = after[i];
    if (a.id !== b.id) return true;
    if (
      Math.abs(a.x - b.x) > 0.005 ||
      Math.abs(a.y - b.y) > 0.005 ||
      Math.abs(a.width - b.width) > 0.005 ||
      Math.abs(a.height - b.height) > 0.005 ||
      Math.abs((a.rotation || 0) - (b.rotation || 0)) > 0.005 ||
      Math.abs((a.visualOffset?.x ?? 0) - (b.visualOffset?.x ?? 0)) > 0.005 ||
      Math.abs((a.visualOffset?.y ?? 0) - (b.visualOffset?.y ?? 0)) > 0.005 ||
      Math.abs((a.scaleX ?? 1) - (b.scaleX ?? 1)) > 1e-6 ||
      Math.abs((a.scaleY ?? 1) - (b.scaleY ?? 1)) > 1e-6
    ) {
      return true;
    }
    if ((a.type === 'rect' || a.type === 'frame') && (b.type === 'rect' || b.type === 'frame')) {
      if (Math.abs((a.style.radius ?? 0) - (b.style.radius ?? 0)) > 0.005) return true;
      if (Math.abs(a.style.strokeWidth - b.style.strokeWidth) > 0.005) return true;
    }
    if (a.type === 'text' && b.type === 'text') {
      if (Math.abs(a.style.fontSize - b.style.fontSize) > 0.005) return true;
    }
    if (a.type === 'path' && b.type === 'path') {
      if (a.points.length !== b.points.length || a.closed !== b.closed) return true;
      for (let j = 0; j < a.points.length; j++) {
        const pa = a.points[j];
        const pb = b.points[j];
        if (
          Math.abs(pa.x - pb.x) > 0.005 ||
          Math.abs(pa.y - pb.y) > 0.005 ||
          pa.pointType !== pb.pointType ||
          Boolean(pa.handleIn) !== Boolean(pb.handleIn) ||
          Boolean(pa.handleOut) !== Boolean(pb.handleOut) ||
          (pa.handleIn && pb.handleIn && (Math.abs(pa.handleIn.x - pb.handleIn.x) > 0.005 || Math.abs(pa.handleIn.y - pb.handleIn.y) > 0.005)) ||
          (pa.handleOut && pb.handleOut && (Math.abs(pa.handleOut.x - pb.handleOut.x) > 0.005 || Math.abs(pa.handleOut.y - pb.handleOut.y) > 0.005))
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

function solveBoxResize(
  bounds: Bounds,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  options: {
    lockAspect: boolean;
    fromCenter?: boolean;
    explicitPivot?: { x: number; y: number } | null;
    minimum: number;
    /** Reference length for proportional resizing of degenerate line/arrow bounds. */
    aspectScaleBasis?: number;
  },
): {
  left: number;
  right: number;
  top: number;
  bottom: number;
  scaleX: number;
  scaleY: number;
  pivotX: number;
  pivotY: number;
} {
  const { lockAspect, fromCenter, explicitPivot, minimum, aspectScaleBasis } = options;
  const resolvedAspectBasis =
    typeof aspectScaleBasis === 'number' && Number.isFinite(aspectScaleBasis) && aspectScaleBasis > 0
      ? Math.max(minimum, aspectScaleBasis)
      : null;
  const safeBoundsW = Math.max(1, bounds.width);
  const safeBoundsH = Math.max(1, bounds.height);
  const minW = Math.min(minimum, safeBoundsW);
  const minH = Math.min(minimum, safeBoundsH);
  let left = bounds.x;
  let right = bounds.x + bounds.width;
  let top = bounds.y;
  let bottom = bounds.y + bounds.height;
  const centerX = bounds.x + bounds.width / 2;
  const centerY = bounds.y + bounds.height / 2;

  if (explicitPivot && !fromCenter) {
    const handleX = handle.includes('e')
      ? bounds.x + bounds.width
      : handle.includes('w')
        ? bounds.x
        : centerX;
    const handleY = handle.includes('s')
      ? bounds.y + bounds.height
      : handle.includes('n')
        ? bounds.y
        : centerY;
    let effectivePivotX = explicitPivot.x;
    let effectivePivotY = explicitPivot.y;
    if ((handle.includes('e') || handle.includes('w')) && Math.abs(handleX - effectivePivotX) <= 1e-3) {
      effectivePivotX = handle.includes('e') ? bounds.x : bounds.x + bounds.width;
    }
    if ((handle.includes('n') || handle.includes('s')) && Math.abs(handleY - effectivePivotY) <= 1e-3) {
      effectivePivotY = handle.includes('s') ? bounds.y : bounds.y + bounds.height;
    }
    const distX = handleX - effectivePivotX;
    const distY = handleY - effectivePivotY;
    const rawScaleX = resolvedAspectBasis && (handle.includes('e') || handle.includes('w'))
      ? 1 + (handle.includes('e') ? dx : -dx) / resolvedAspectBasis
      : Math.abs(distX) > 1e-3 ? (distX + dx) / distX : 1;
    const rawScaleY = resolvedAspectBasis && (handle.includes('n') || handle.includes('s'))
      ? 1 + (handle.includes('s') ? dy : -dy) / resolvedAspectBasis
      : Math.abs(distY) > 1e-3 ? (distY + dy) / distY : 1;
    const minimumScaleX = resolvedAspectBasis ? minimum / resolvedAspectBasis : minW / safeBoundsW;
    const minimumScaleY = resolvedAspectBasis ? minimum / resolvedAspectBasis : minH / safeBoundsH;
    let sx = handle.includes('e') || handle.includes('w') ? Math.max(minimumScaleX, rawScaleX) : 1;
    let sy = handle.includes('n') || handle.includes('s') ? Math.max(minimumScaleY, rawScaleY) : 1;
    if (lockAspect) {
      const minUniform = resolvedAspectBasis
        ? minimum / resolvedAspectBasis
        : Math.max(minimumScaleX, minimumScaleY);
      const chosen =
        handle === 'n' || handle === 's'
          ? sy
          : handle === 'e' || handle === 'w'
            ? sx
            : Math.abs(sx - 1) >= Math.abs(sy - 1)
              ? sx
              : sy;
      const uniform = Math.max(minUniform, chosen);
      sx = uniform;
      sy = uniform;
    }
    const nextLeft = effectivePivotX + (bounds.x - effectivePivotX) * sx;
    const nextTop = effectivePivotY + (bounds.y - effectivePivotY) * sy;
    return {
      left: nextLeft,
      right: nextLeft + bounds.width * sx,
      top: nextTop,
      bottom: nextTop + bounds.height * sy,
      scaleX: sx,
      scaleY: sy,
      pivotX: effectivePivotX,
      pivotY: effectivePivotY,
    };
  }

  const multiplier = fromCenter ? 2 : 1;
  if (lockAspect) {
    const signedWidthChange =
      ((handle.includes('e') ? dx : handle.includes('w') ? -dx : 0) * multiplier) /
      (resolvedAspectBasis ?? Math.max(minimum, safeBoundsW));
    const signedHeightChange =
      ((handle.includes('s') ? dy : handle.includes('n') ? -dy : 0) * multiplier) /
      (resolvedAspectBasis ?? Math.max(minimum, safeBoundsH));
    const scaleChange =
      Math.abs(signedWidthChange) >= Math.abs(signedHeightChange)
        ? signedWidthChange
        : signedHeightChange;
    const minimumScale = resolvedAspectBasis
      ? minimum / resolvedAspectBasis
      : Math.max(minW / safeBoundsW, minH / safeBoundsH);
    const scale = Math.max(minimumScale, 1 + scaleChange);
    const nextWidth = bounds.width * scale;
    const nextHeight = bounds.height * scale;

    if (fromCenter) {
      left = centerX - nextWidth / 2;
      right = centerX + nextWidth / 2;
      top = centerY - nextHeight / 2;
      bottom = centerY + nextHeight / 2;
    } else {
      if (handle.includes('w')) left = right - nextWidth;
      else if (handle.includes('e')) right = left + nextWidth;
      else {
        left = centerX - nextWidth / 2;
        right = centerX + nextWidth / 2;
      }

      if (handle.includes('n')) top = bottom - nextHeight;
      else if (handle.includes('s')) bottom = top + nextHeight;
      else {
        top = centerY - nextHeight / 2;
        bottom = centerY + nextHeight / 2;
      }
    }
  } else if (fromCenter) {
    if (handle.includes('w') || handle.includes('e')) {
      const signedDx = handle.includes('e') ? dx : -dx;
      const nextWidth = Math.max(minW, bounds.width + signedDx * 2);
      left = centerX - nextWidth / 2;
      right = centerX + nextWidth / 2;
    }
    if (handle.includes('n') || handle.includes('s')) {
      const signedDy = handle.includes('s') ? dy : -dy;
      const nextHeight = Math.max(minH, bounds.height + signedDy * 2);
      top = centerY - nextHeight / 2;
      bottom = centerY + nextHeight / 2;
    }
  } else {
    // Side handles resize on one axis only; the opposite edge stays anchored.
    if (handle.includes('w')) left = Math.min(right - minW, left + dx);
    if (handle.includes('e')) right = Math.max(left + minW, right + dx);
    if (handle.includes('n')) top = Math.min(bottom - minH, top + dy);
    if (handle.includes('s')) bottom = Math.max(top + minH, bottom + dy);
  }

  const scaleX = (right - left) / safeBoundsW;
  const scaleY = (bottom - top) / safeBoundsH;
  const pivotX = fromCenter
    ? centerX
    : Math.abs(scaleX - 1) > 1e-6
      ? (left - bounds.x * scaleX) / (1 - scaleX)
      : centerX;
  const pivotY = fromCenter
    ? centerY
    : Math.abs(scaleY - 1) > 1e-6
      ? (top - bounds.y * scaleY) / (1 - scaleY)
      : centerY;
  return { left, right, top, bottom, scaleX, scaleY, pivotX, pivotY };
}

function scaleResizeEffects(
  node: DesignNode,
  scaleX: number,
  scaleY: number,
): Pick<DesignNode, 'effects'> {
  if (!node.effects) return {};
  const averageScale = Math.sqrt(Math.max(0.000001, scaleX * scaleY));
  return {
    effects: node.effects.map((effect) => {
      if (effect.type === 'drop-shadow' || effect.type === 'inner-shadow') {
        return {
          ...effect,
          x: roundGeom(effect.x * scaleX),
          y: roundGeom(effect.y * scaleY),
          blur: roundGeom(effect.blur * averageScale),
          ...(effect.spread !== undefined ? { spread: roundGeom(effect.spread * averageScale) } : {}),
        };
      }
      return { ...effect, radius: roundGeom(effect.radius * averageScale) };
    }),
  };
}

function scaleBorderSides(sides: BorderSidesConfig | undefined, scale: number): BorderSidesConfig | undefined {
  if (!sides) return sides;
  const next: BorderSidesConfig = { ...sides };
  for (const edge of ['top', 'right', 'bottom', 'left'] as const) {
    const side = sides[edge];
    if (!side || (side.widthUnit && side.widthUnit !== 'px')) continue;
    next[edge] = { ...side, width: roundGeom(side.width * scale) };
  }
  return next;
}

function applySlotGeometryToNode(
  node: DesignNode,
  x: number,
  y: number,
  width: number,
  height: number,
  fontScale: number,
  scaleX = fontScale,
  scaleY = fontScale,
): DesignNode {
  if (node.type === 'text') {
    return {
      ...node, x, y, width, height,
      ...scaleResizeEffects(node, scaleX, scaleY),
      style: {
        ...node.style,
        fontSize: Math.max(8, roundGeom(node.style.fontSize * fontScale)),
        letterSpacing: node.style.letterSpacingUnit === 'em'
          ? node.style.letterSpacing : roundGeom(node.style.letterSpacing * fontScale),
        lineHeight: node.style.lineHeightUnit === 'px'
          ? roundGeom(node.style.lineHeight * fontScale) : node.style.lineHeight,
      },
    };
  }

  if (node.type === 'rect' || node.type === 'frame') {
    return {
      ...node, x, y, width, height,
      ...scaleResizeEffects(node, scaleX, scaleY),
      style: {
        ...node.style,
        radius: node.style.radius === undefined ? undefined : roundGeom(node.style.radius * fontScale),
        cornerRadii: node.style.cornerRadii
          ? {
              topLeft: roundGeom(node.style.cornerRadii.topLeft * fontScale),
              topRight: roundGeom(node.style.cornerRadii.topRight * fontScale),
              bottomRight: roundGeom(node.style.cornerRadii.bottomRight * fontScale),
              bottomLeft: roundGeom(node.style.cornerRadii.bottomLeft * fontScale),
            } : undefined,
        strokeWidth: node.style.strokeWidthUnit && node.style.strokeWidthUnit !== 'px'
          ? node.style.strokeWidth : roundGeom(node.style.strokeWidth * fontScale),
        borderSides: scaleBorderSides(node.style.borderSides, fontScale),
      },
    };
  }

  if (node.type === 'ellipse') {
    return {
      ...node, x, y, width, height,
      ...scaleResizeEffects(node, scaleX, scaleY),
      style: {
        ...node.style,
        strokeWidth: node.style.strokeWidthUnit && node.style.strokeWidthUnit !== 'px'
          ? node.style.strokeWidth : roundGeom(node.style.strokeWidth * fontScale),
        radius: node.style.radius === undefined ? undefined : roundGeom(node.style.radius * fontScale),
        cornerRadii: node.style.cornerRadii
          ? {
              topLeft: roundGeom(node.style.cornerRadii.topLeft * fontScale),
              topRight: roundGeom(node.style.cornerRadii.topRight * fontScale),
              bottomRight: roundGeom(node.style.cornerRadii.bottomRight * fontScale),
              bottomLeft: roundGeom(node.style.cornerRadii.bottomLeft * fontScale),
            } : undefined,
        borderSides: scaleBorderSides(node.style.borderSides, fontScale),
      },
    };
  }

  if (node.type === 'path') {
    const scaled = scalePathNodeGeometry(node, x, y, width, height, undefined);
    return {
      ...scaled,
      ...scaleResizeEffects(node, scaleX, scaleY),
      style: { ...scaled.style, strokeWidth: roundGeom(node.style.strokeWidth * fontScale) },
    };
  }

  if (node.type === 'image') {
    return {
      ...node, x, y, width, height,
      ...scaleResizeEffects(node, scaleX, scaleY),
      style: {
        ...node.style,
        radius: node.style.radius === undefined ? undefined : roundGeom(node.style.radius * fontScale),
        strokeWidth: node.style.strokeWidth === undefined
          ? undefined
          : node.style.strokeWidthUnit && node.style.strokeWidthUnit !== 'px'
            ? node.style.strokeWidth : roundGeom(node.style.strokeWidth * fontScale),
        cornerRadii: node.style.cornerRadii
          ? {
              topLeft: roundGeom(node.style.cornerRadii.topLeft * fontScale),
              topRight: roundGeom(node.style.cornerRadii.topRight * fontScale),
              bottomRight: roundGeom(node.style.cornerRadii.bottomRight * fontScale),
              bottomLeft: roundGeom(node.style.cornerRadii.bottomLeft * fontScale),
            } : undefined,
        borderSides: scaleBorderSides(node.style.borderSides, fontScale),
      },
    };
  }
  return { ...node, x, y, width, height, ...scaleResizeEffects(node, scaleX, scaleY) };
}

export function resizeNodes(
  nodes: readonly DesignNode[],
  bounds: Bounds,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  options: {
    uniformScale?: boolean;
    fromCenter?: boolean;
    constrainAspect?: boolean;
    origin?: ReferenceOriginInput;
    pivot?: { x: number; y: number };
    /** Reference length for proportional resizing of degenerate line/arrow bounds. */
    aspectScaleBasis?: number;
    nodeById?: ReadonlyMap<string, DesignNode>;
    /** Bounds are already expressed in each target's parent-local coordinate space. */
    boundsSpace?: 'world' | 'parent-local';
    /** Pointer delta is already expressed in the target's parent-local coordinate space. */
    deltaSpace?: 'world' | 'parent-local';
    /** Explicit pivot uses the same coordinate space as bounds when set to parent-local. */
    pivotSpace?: 'world' | 'parent-local';
  } = {},
): DesignNode[] {
  const isShapeSelection = nodes.length > 0 && nodes.every((node) =>
    node.type === 'rect' ||
    node.type === 'ellipse' ||
    (node.type === 'path' && node.pathKind !== 'line' && node.pathKind !== 'arrow'),
  );
  const minimum = isShapeSelection ? 1 : 8;
  const isCorner = handle === 'nw' || handle === 'ne' || handle === 'se' || handle === 'sw';
  const lockAspect = isCorner || Boolean(options.uniformScale) || Boolean(options.constrainAspect);
  const explicitPivot =
    options.pivot ??
    (options.origin ? resolveOriginPointInBox(bounds, options.origin) : null);

  // Composition Scale (Scale Tool `K`): updates hierarchical `scaleX`/`scaleY` + pivot-compensated
  // `visualOffset` on top-most roots only; never bakes scale into child geometry or master Components.
  if (options.uniformScale) {
    const solved = solveBoxResize(bounds, handle, dx, dy, {
      lockAspect: true,
      fromCenter: options.fromCenter,
      explicitPivot,
      minimum,
      aspectScaleBasis: options.aspectScaleBasis,
    });
    return applyCompositionScaleToNodes(nodes, bounds, {
      factorX: solved.scaleX,
      factorY: solved.scaleY,
      pivot: { x: solved.pivotX, y: solved.pivotY },
      nodeById: options.nodeById,
    });
  }

  // Frame Resize (Select Tool `V`): updates slot `x`/`y`/`width`/`height` only,
  // preserving `scaleX`/`scaleY`/`visualOffset` and accounting for scaled nodes & ancestor chains.
  const lookupMap: ReadonlyMap<string, DesignNode> =
    options.nodeById ?? new Map(nodes.map((n) => [n.id, n]));
  const hasPersistentInSelection = nodes.some((node) =>
    hasPersistentTransformInChain(node, lookupMap),
  );

  if (hasPersistentInSelection) {
    return nodes.map((node): DesignNode => {
      const ancMatrix = options.nodeById
        ? computeAncestorChainMatrix(node, options.nodeById)
        : IDENTITY_MATRIX;
      const hasAnc = !isIdentityMatrix(ancMatrix);
      const localDelta = options.deltaSpace === 'parent-local'
        ? { x: dx, y: dy }
        : hasAnc
          ? (worldDeltaToParentLocal(ancMatrix, { x: dx, y: dy }) ?? { x: dx, y: dy })
          : { x: dx, y: dy };
      const invAnc = hasAnc ? invertMatrix(ancMatrix) : null;
      const localBounds = options.boundsSpace === 'parent-local'
        ? bounds
        : invAnc
          ? transformBoxToWorldAABB(bounds, invAnc)
          : bounds;
      const localPivot = explicitPivot
        ? options.pivotSpace === 'parent-local'
          ? explicitPivot
          : hasAnc
            ? (worldPointToLocal(ancMatrix, explicitPivot) ?? explicitPivot)
            : explicitPivot
        : null;

      const solved = solveBoxResize(localBounds, handle, localDelta.x, localDelta.y, {
        lockAspect,
        fromCenter: options.fromCenter,
        explicitPivot: localPivot,
        minimum,
        aspectScaleBasis: options.aspectScaleBasis,
      });

      const sxMag = Math.max(1e-4, Math.abs(node.scaleX ?? 1));
      const syMag = Math.max(1e-4, Math.abs(node.scaleY ?? 1));
      const vx = node.visualOffset?.x ?? 0;
      const vy = node.visualOffset?.y ?? 0;
      const pivotFactors = node.customPivot
        ? { fx: node.customPivot.x, fy: node.customPivot.y }
        : getReferenceOriginFactors(node.transformOrigin ?? 'center');

      const visW0 = node.width * sxMag;
      const visH0 = node.height * syMag;
      const visL0 = node.x + vx + node.width * pivotFactors.fx * (1 - sxMag);
      const visT0 = node.y + vy + node.height * pivotFactors.fy * (1 - syMag);

      const nextVisL = solved.left + (visL0 - localBounds.x) * solved.scaleX;
      const nextVisT = solved.top + (visT0 - localBounds.y) * solved.scaleY;
      const nextVisW = visW0 * solved.scaleX;
      const nextVisH = visH0 * solved.scaleY;

      const nodeMinW = Math.min(minimum, Math.max(1, node.width));
      const nodeMinH = Math.min(minimum, Math.max(1, node.height));
      const width = roundGeom(Math.max(nodeMinW, nextVisW / sxMag));
      const height = roundGeom(Math.max(nodeMinH, nextVisH / syMag));
      const x = roundGeom(nextVisL - vx - width * pivotFactors.fx * (1 - sxMag));
      const y = roundGeom(nextVisT - vy - height * pivotFactors.fy * (1 - syMag));

      const fontScale =
        !lockAspect && (handle === 'e' || handle === 'w')
          ? solved.scaleX
          : !lockAspect && (handle === 'n' || handle === 's')
            ? solved.scaleY
            : Math.min(solved.scaleX, solved.scaleY);

      return applySlotGeometryToNode(node, x, y, width, height, fontScale, solved.scaleX, solved.scaleY);
    });
  }

  const solved = solveBoxResize(bounds, handle, dx, dy, {
    lockAspect,
    fromCenter: options.fromCenter,
    explicitPivot,
    minimum,
    aspectScaleBasis: options.aspectScaleBasis,
  });
  const fontScale =
    !lockAspect && (handle === 'e' || handle === 'w')
      ? solved.scaleX
      : !lockAspect && (handle === 'n' || handle === 's')
        ? solved.scaleY
        : Math.min(solved.scaleX, solved.scaleY);

  return nodes.map((node): DesignNode => {
    const nodeMinW = Math.min(minimum, Math.max(1, node.width));
    const nodeMinH = Math.min(minimum, Math.max(1, node.height));
    const x = roundGeom(solved.left + (node.x - bounds.x) * solved.scaleX);
    const y = roundGeom(solved.top + (node.y - bounds.y) * solved.scaleY);
    const width = roundGeom(Math.max(nodeMinW, node.width * solved.scaleX));
    const height = roundGeom(Math.max(nodeMinH, node.height * solved.scaleY));
    return applySlotGeometryToNode(node, x, y, width, height, fontScale, solved.scaleX, solved.scaleY);
  });
}

/**
 * Rotates one or more layers around a shared world pivot point, orbiting each
 * layer's pivot around `pivot` while incrementing its rotation angle cleanly
 * using the Unified Transform Kernel (respecting `scaleX`/`scaleY`/`visualOffset` & ancestor chains).
 */
export function rotateNodesAroundPivot(
  nodes: readonly DesignNode[],
  deltaDeg: number,
  pivot: { x: number; y: number },
  nodeById?: ReadonlyMap<string, DesignNode>,
): DesignNode[] {
  const lookupMap: ReadonlyMap<string, DesignNode> =
    nodeById ?? new Map(nodes.map((n) => [n.id, n]));

  return nodes.map((node) => {
    const nextRotation = Math.round((((node.rotation || 0) + deltaDeg) % 360) * 10) / 10;
    const ancMatrix = nodeById
      ? computeAncestorChainMatrix(node, lookupMap)
      : IDENTITY_MATRIX;
    const localPivot = !isIdentityMatrix(ancMatrix)
      ? (worldPointToLocal(ancMatrix, pivot) ?? pivot)
      : pivot;
    const orbitMatrix = composeTransformAroundPivot({
      pivotX: localPivot.x,
      pivotY: localPivot.y,
      rotationDeg: deltaDeg,
    });
    const nodePivot = resolveNodePivot(node);
    const landedPivot = {
      x: nodePivot.x + (node.visualOffset?.x ?? 0),
      y: nodePivot.y + (node.visualOffset?.y ?? 0),
    };
    const nextLandedPivot = applyMatrixToPoint(orbitMatrix, landedPivot);
    const dpx = nextLandedPivot.x - landedPivot.x;
    const dpy = nextLandedPivot.y - landedPivot.y;

    if (hasPersistentVisualTransform(node) || node.customPivot) {
      const nextVx = Math.round(((node.visualOffset?.x ?? 0) + dpx) * 100) / 100;
      const nextVy = Math.round(((node.visualOffset?.y ?? 0) + dpy) * 100) / 100;
      return {
        ...node,
        rotation: nextRotation,
        visualOffset:
          Math.abs(nextVx) < 1e-4 && Math.abs(nextVy) < 1e-4
            ? undefined
            : { x: nextVx, y: nextVy },
      };
    }

    return {
      ...node,
      x: Math.round((node.x + dpx) * 100) / 100,
      y: Math.round((node.y + dpy) * 100) / 100,
      rotation: nextRotation,
    };
  });
}

export interface SpacingRedlineSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  value: number;
  orientation: 'horizontal' | 'vertical';
}

export interface SpacingExtensionLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface SpacingRedlineResult {
  targetBounds: Bounds;
  segments: SpacingRedlineSegment[];
  extensions: SpacingExtensionLine[];
}

/**
 * Computes Figma-grade Alt-Hover Spacing Redlines between the active selection
 * and a hovered target layer (or artboard boundary when hovering empty canvas).
 */
export function computeSpacingRedlines(
  source: Bounds,
  target: Bounds,
): SpacingRedlineResult {
  const segments: SpacingRedlineSegment[] = [];
  const extensions: SpacingExtensionLine[] = [];

  const sL = source.x;
  const sR = source.x + source.width;
  const sT = source.y;
  const sB = source.y + source.height;
  const sCx = sL + source.width / 2;
  const sCy = sT + source.height / 2;

  const tL = target.x;
  const tR = target.x + target.width;
  const tT = target.y;
  const tB = target.y + target.height;

  const sourceInsideTarget = sL >= tL - 0.5 && sR <= tR + 0.5 && sT >= tT - 0.5 && sB <= tB + 0.5;
  const targetInsideSource = tL >= sL - 0.5 && tR <= sR + 0.5 && tT >= sT - 0.5 && tB <= sB + 0.5;

  if (sourceInsideTarget || targetInsideSource) {
    const inner = sourceInsideTarget ? source : target;
    const outer = sourceInsideTarget ? target : source;
    const iCx = inner.x + inner.width / 2;
    const iCy = inner.y + inner.height / 2;
    const leftGap = Math.round(inner.x - outer.x);
    const rightGap = Math.round(outer.x + outer.width - (inner.x + inner.width));
    const topGap = Math.round(inner.y - outer.y);
    const bottomGap = Math.round(outer.y + outer.height - (inner.y + inner.height));

    if (leftGap > 0) segments.push({ x1: outer.x, y1: iCy, x2: inner.x, y2: iCy, value: leftGap, orientation: 'horizontal' });
    if (rightGap > 0) segments.push({ x1: inner.x + inner.width, y1: iCy, x2: outer.x + outer.width, y2: iCy, value: rightGap, orientation: 'horizontal' });
    if (topGap > 0) segments.push({ x1: iCx, y1: outer.y, x2: iCx, y2: inner.y, value: topGap, orientation: 'vertical' });
    if (bottomGap > 0) segments.push({ x1: iCx, y1: inner.y + inner.height, x2: iCx, y2: outer.y + outer.height, value: bottomGap, orientation: 'vertical' });
    return { targetBounds: target, segments, extensions };
  }

  // Horizontal separation
  const overlapTop = Math.max(sT, tT);
  const overlapBottom = Math.min(sB, tB);
  const hasVerticalOverlap = overlapBottom > overlapTop;
  const hLineY = hasVerticalOverlap ? (overlapTop + overlapBottom) / 2 : sCy;

  if (sR < tL) {
    const gap = Math.round(tL - sR);
    if (gap > 0) {
      segments.push({ x1: sR, y1: hLineY, x2: tL, y2: hLineY, value: gap, orientation: 'horizontal' });
      if (!hasVerticalOverlap) {
        const extY = hLineY < tT ? tT : tB;
        extensions.push({ x1: tL, y1: hLineY, x2: tL, y2: extY });
      }
    }
  } else if (tR < sL) {
    const gap = Math.round(sL - tR);
    if (gap > 0) {
      segments.push({ x1: tR, y1: hLineY, x2: sL, y2: hLineY, value: gap, orientation: 'horizontal' });
      if (!hasVerticalOverlap) {
        const extY = hLineY < tT ? tT : tB;
        extensions.push({ x1: tR, y1: hLineY, x2: tR, y2: extY });
      }
    }
  }

  // Vertical separation
  const overlapLeft = Math.max(sL, tL);
  const overlapRight = Math.min(sR, tR);
  const hasHorizontalOverlap = overlapRight > overlapLeft;
  const vLineX = hasHorizontalOverlap ? (overlapLeft + overlapRight) / 2 : sCx;

  if (sB < tT) {
    const gap = Math.round(tT - sB);
    if (gap > 0) {
      segments.push({ x1: vLineX, y1: sB, x2: vLineX, y2: tT, value: gap, orientation: 'vertical' });
      if (!hasHorizontalOverlap) {
        const extX = vLineX < tL ? tL : tR;
        extensions.push({ x1: vLineX, y1: tT, x2: extX, y2: tT });
      }
    }
  } else if (tB < sT) {
    const gap = Math.round(sT - tB);
    if (gap > 0) {
      segments.push({ x1: vLineX, y1: tB, x2: vLineX, y2: sT, value: gap, orientation: 'vertical' });
      if (!hasHorizontalOverlap) {
        const extX = vLineX < tL ? tL : tR;
        extensions.push({ x1: vLineX, y1: tB, x2: extX, y2: tB });
      }
    }
  }

  // Partial overlap without containment: show top/left alignment offset deltas
  if (segments.length === 0) {
    const dx = Math.round(Math.abs(sL - tL));
    const dy = Math.round(Math.abs(sT - tT));
    if (dx > 0) segments.push({ x1: Math.min(sL, tL), y1: sCy, x2: Math.max(sL, tL), y2: sCy, value: dx, orientation: 'horizontal' });
    if (dy > 0) segments.push({ x1: sCx, y1: Math.min(sT, tT), x2: sCx, y2: Math.max(sT, tT), value: dy, orientation: 'vertical' });
  }

  return { targetBounds: target, segments, extensions };
}

/**
 * Magnetically snaps a canvas point to the nearest 9-point anchor (corners, edge midpoints,
 * or center) of any provided target bounds within `tolerance`.
 */
export function snapPointToTargets(
  point: { x: number; y: number },
  targets: readonly Bounds[],
  tolerance: number,
): { point: { x: number; y: number }; snapped: boolean } {
  let bestDist = tolerance;
  let best: { x: number; y: number } | null = null;

  for (const b of targets) {
    const xs = [b.x, b.x + b.width / 2, b.x + b.width];
    const ys = [b.y, b.y + b.height / 2, b.y + b.height];
    for (const x of xs) {
      for (const y of ys) {
        const d = Math.hypot(point.x - x, point.y - y);
        if (d <= bestDist) {
          bestDist = d;
          best = { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 };
        }
      }
    }
  }

  return best ? { point: best, snapped: true } : { point, snapped: false };
}

export function alignNodes(nodes: readonly DesignNode[], alignment: Alignment): DesignNode[] {
  if (nodes.length < 2) return [...nodes];
  const bounds = getBounds(nodes);
  if (!bounds) return [...nodes];

  return nodes.map((node) => {
    switch (alignment) {
      case 'left':
        return { ...node, x: bounds.x };
      case 'horizontal-center':
        return { ...node, x: bounds.x + (bounds.width - node.width) / 2 };
      case 'right':
        return { ...node, x: bounds.x + bounds.width - node.width };
      case 'top':
        return { ...node, y: bounds.y };
      case 'vertical-center':
        return { ...node, y: bounds.y + (bounds.height - node.height) / 2 };
      case 'bottom':
        return { ...node, y: bounds.y + bounds.height - node.height };
    }
  });
}


export type DistributionAxis = 'horizontal' | 'vertical';

export function distributeNodes(
  nodes: readonly DesignNode[],
  axis: DistributionAxis,
): DesignNode[] {
  if (nodes.length < 3) return [...nodes];

  const positionKey = axis === 'horizontal' ? 'x' : 'y';
  const sizeKey = axis === 'horizontal' ? 'width' : 'height';
  const sorted = [...nodes].sort((a, b) => {
    const positionDifference = a[positionKey] - b[positionKey];
    if (positionDifference !== 0) return positionDifference;
    const secondaryA = axis === 'horizontal' ? a.y : a.x;
    const secondaryB = axis === 'horizontal' ? b.y : b.x;
    return secondaryA - secondaryB || a.id.localeCompare(b.id);
  });

  const start = Math.min(...sorted.map((node) => node[positionKey]));
  const end = Math.max(...sorted.map((node) => node[positionKey] + node[sizeKey]));
  const occupied = sorted.reduce((total, node) => total + node[sizeKey], 0);
  const gap = (end - start - occupied) / (sorted.length - 1);

  const positions = new Map<string, number>();
  let cursor = start;
  for (const node of sorted) {
    positions.set(node.id, cursor);
    cursor += node[sizeKey] + gap;
  }

  return nodes.map((node) => ({
    ...node,
    [positionKey]: positions.get(node.id) ?? node[positionKey],
  }));
}

export interface ProportionalDimensionsInput {
  readonly currentWidth: number;
  readonly currentHeight: number;
  readonly axis: 'width' | 'height';
  readonly nextValue: number;
  readonly lockAspectRatio: boolean;
  /** Optional pinned width/height ratio captured at edit start to prevent rounding drift across keystrokes. */
  readonly anchorRatio?: number | null;
}

export interface ProportionalDimensionsResult {
  readonly width: number;
  readonly height: number;
}

export function computeProportionalDimensions(
  input: ProportionalDimensionsInput,
): ProportionalDimensionsResult {
  const safeCurrentW = Number.isFinite(input.currentWidth) && input.currentWidth > 0 ? input.currentWidth : 1;
  const safeCurrentH = Number.isFinite(input.currentHeight) && input.currentHeight > 0 ? input.currentHeight : 1;
  const safeNext =
    Number.isFinite(input.nextValue) && input.nextValue > 0
      ? input.nextValue
      : input.axis === 'width'
        ? safeCurrentW
        : safeCurrentH;

  if (!input.lockAspectRatio) {
    return input.axis === 'width'
      ? { width: safeNext, height: safeCurrentH }
      : { width: safeCurrentW, height: safeNext };
  }

  const ratio =
    typeof input.anchorRatio === 'number' && Number.isFinite(input.anchorRatio) && input.anchorRatio > 0
      ? input.anchorRatio
      : safeCurrentW / safeCurrentH;

  if (input.axis === 'width') {
    const syncedHeight = Math.max(1, roundGeom(safeNext / ratio));
    return { width: safeNext, height: syncedHeight };
  }

  const syncedWidth = Math.max(1, roundGeom(safeNext * ratio));
  return { width: syncedWidth, height: safeNext };
}

