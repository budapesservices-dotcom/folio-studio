/**
 * Unified Transform Kernel — World Hierarchy, Visual Bounds & Viewport Mapping.
 *
 * Provides deterministic 2D affine parent -> child matrix composition for:
 *   - Animation Pose Application (parent translate / rotate / scale / origin inheritance)
 *   - Canvas & Export transform parity
 *   - Exact visual bounding box calculation for Fit Content (rotated, scaled, nested, negative coords)
 *   - Node Logic Set-in-Canvas hit-testing & handle projection
 *   - Document <-> Viewport coordinate mapping
 */

import type { DesignNode } from '../document/types';
import {
  IDENTITY_MATRIX,
  applyMatrixToPoint,
  composeTransformAroundPivot,
  decomposeMatrix2D,
  invertMatrix,
  isIdentityMatrix,
  multiplyMatrices,
  roundTransformNum,
} from './matrix2d';
import {
  DEFAULT_TRANSFORM_ORIGIN,
  normalizeReferenceOrigin,
  resolveOriginPointInBox,
} from './referenceOrigin';
import type {
  Bounds2D,
  Matrix2D,
  Point2D,
  ReferenceOriginInput,
  ViewportTransform,
} from './types';

export interface CssTransformMatrixParams {
  readonly translateX: number;
  readonly translateY: number;
  readonly rotationDeg: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly skewXDeg: number;
  readonly skewYDeg: number;
}

const CSS_FUNC_RE = /([a-zA-Z0-9_-]+)\s*\(([^)]*)\)/g;

function parseCssLen(raw: string, refSize: number): number | null {
  const token = raw.trim();
  if (!token) return null;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|%|em|rem)?$/i.exec(token);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return null;
  const unit = (m[2] ?? '').toLowerCase();
  if (unit === '%') return (num / 100) * refSize;
  if (unit === 'em' || unit === 'rem') return num * 16;
  return num;
}

function parseCssAngle(raw: string): number | null {
  const token = raw.trim();
  if (!token) return null;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i.exec(token);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return null;
  const unit = (m[2] ?? 'deg').toLowerCase();
  if (unit === 'rad') return (num * 180) / Math.PI;
  if (unit === 'grad') return num * 0.9;
  if (unit === 'turn') return num * 360;
  return num;
}

function parseCssScale(raw: string): number | null {
  const token = raw.trim();
  if (!token) return null;
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%)?$/i.exec(token);
  if (!m) return null;
  const num = Number(m[1]);
  if (!Number.isFinite(num)) return null;
  return m[2] === '%' ? num / 100 : num;
}

/**
 * Evaluates a CSS `transform` string around a given `(pivotX, pivotY)` into a
 * single exact 2D affine `Matrix2D` in document space.
 */
export function parseCssTransformToMatrix(
  cssTransform: string | null | undefined,
  pivotX: number,
  pivotY: number,
  width = 0,
  height = 0,
): Matrix2D {
  if (!cssTransform || typeof cssTransform !== 'string') return IDENTITY_MATRIX;
  const trimmed = cssTransform.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return IDENTITY_MATRIX;

  let local: Matrix2D = IDENTITY_MATRIX;
  CSS_FUNC_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CSS_FUNC_RE.exec(trimmed)) !== null) {
    const fn = match[1].toLowerCase();
    const args = match[2].split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    if (args.length === 0) continue;

    let step: Matrix2D | null = null;
    if (fn === 'translate' || fn === 'translate3d') {
      const tx = parseCssLen(args[0], width);
      const ty = args.length >= 2 ? parseCssLen(args[1], height) : 0;
      if (tx !== null && ty !== null) step = [1, 0, 0, 1, tx, ty];
    } else if (fn === 'translatex') {
      const tx = parseCssLen(args[0], width);
      if (tx !== null) step = [1, 0, 0, 1, tx, 0];
    } else if (fn === 'translatey') {
      const ty = parseCssLen(args[0], height);
      if (ty !== null) step = [1, 0, 0, 1, 0, ty];
    } else if (fn === 'rotate' || fn === 'rotatez') {
      const deg = parseCssAngle(args[0]);
      if (deg !== null) {
        const rad = (deg * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        step = [cos, sin, -sin, cos, 0, 0];
      }
    } else if (fn === 'scale' || fn === 'scale3d') {
      const sx = parseCssScale(args[0]);
      const sy = args.length >= 2 ? parseCssScale(args[1]) : sx;
      if (sx !== null && sy !== null) step = [sx, 0, 0, sy, 0, 0];
    } else if (fn === 'scalex') {
      const sx = parseCssScale(args[0]);
      if (sx !== null) step = [sx, 0, 0, 1, 0, 0];
    } else if (fn === 'scaley') {
      const sy = parseCssScale(args[0]);
      if (sy !== null) step = [1, 0, 0, sy, 0, 0];
    } else if (fn === 'skewx') {
      const deg = parseCssAngle(args[0]);
      if (deg !== null) step = [1, 0, Math.tan((deg * Math.PI) / 180), 1, 0, 0];
    } else if (fn === 'skewy') {
      const deg = parseCssAngle(args[0]);
      if (deg !== null) step = [1, Math.tan((deg * Math.PI) / 180), 0, 1, 0, 0];
    } else if (fn === 'matrix' && args.length >= 6) {
      const nums = args.slice(0, 6).map(Number);
      if (nums.every((n) => Number.isFinite(n))) {
        step = [nums[0], nums[1], nums[2], nums[3], nums[4], nums[5]];
      }
    }

    if (step) {
      local = multiplyMatrices(local, step);
    }
  }

  if (isIdentityMatrix(local)) return IDENTITY_MATRIX;
  const toPivot: Matrix2D = [1, 0, 0, 1, pivotX, pivotY];
  const fromPivot: Matrix2D = [1, 0, 0, 1, -pivotX, -pivotY];
  return multiplyMatrices(multiplyMatrices(toPivot, local), fromPivot);
}

/**
 * Returns the 4 world-space corner points of an axis-aligned box after applying `matrix`.
 */
export function transformBoxToWorldCorners(
  bounds: Bounds2D,
  matrix: Matrix2D,
): readonly [Point2D, Point2D, Point2D, Point2D] {
  const x0 = bounds.x;
  const y0 = bounds.y;
  const x1 = bounds.x + bounds.width;
  const y1 = bounds.y + bounds.height;
  return [
    applyMatrixToPoint(matrix, { x: x0, y: y0 }),
    applyMatrixToPoint(matrix, { x: x1, y: y0 }),
    applyMatrixToPoint(matrix, { x: x1, y: y1 }),
    applyMatrixToPoint(matrix, { x: x0, y: y1 }),
  ];
}

/**
 * Computes the tight axis-aligned bounding box (AABB) enclosing `bounds` transformed by `matrix`.
 */
export function transformBoxToWorldAABB(bounds: Bounds2D, matrix: Matrix2D): Bounds2D {
  if (isIdentityMatrix(matrix)) return bounds;
  const corners = transformBoxToWorldCorners(bounds, matrix);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < 4; i += 1) {
    const c = corners[i];
    if (c.x < minX) minX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.x > maxX) maxX = c.x;
    if (c.y > maxY) maxY = c.y;
  }
  return {
    x: roundTransformNum(minX, 2),
    y: roundTransformNum(minY, 2),
    width: roundTransformNum(Math.max(0, maxX - minX), 2),
    height: roundTransformNum(Math.max(0, maxY - minY), 2),
  };
}

/**
 * Tests whether a document/world-space point lies inside `bounds` transformed by `matrix`
 * using the inverse affine transform (exact for rotated & scaled layers).
 */
export function isWorldPointInsideTransformedBox(
  worldPoint: Point2D,
  bounds: Bounds2D,
  matrix: Matrix2D,
  padPx = 0,
): boolean {
  const inv = invertMatrix(matrix);
  if (!inv) return false;
  const local = applyMatrixToPoint(inv, worldPoint);
  return (
    local.x >= bounds.x - padPx &&
    local.x <= bounds.x + bounds.width + padPx &&
    local.y >= bounds.y - padPx &&
    local.y <= bounds.y + bounds.height + padPx
  );
}

/**
 * Builds the 2D affine delta transform matrix for an animated or transformed container
 * transitioning from `baseBounds` (+ `baseRotationDeg`) to an effective pose
 * (`translateX/Y`, `rotationDeltaDeg`, `scaleX/Y`) around its active Reference Origin.
 *
 * When applied to any descendant point `p`, `M_delta * p` computes the exact world
 * position that CSS nested DOM (`transform-origin` + `translate rotate scale`) produces!
 */
export function buildHierarchicalDeltaMatrix(params: {
  readonly baseBounds: Bounds2D;
  readonly translateX?: number;
  readonly translateY?: number;
  readonly rotationDeltaDeg?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly origin?: ReferenceOriginInput | null;
}): Matrix2D {
  const origin = normalizeReferenceOrigin(params.origin, DEFAULT_TRANSFORM_ORIGIN);
  const pivot = resolveOriginPointInBox(params.baseBounds, origin);
  return composeTransformAroundPivot({
    pivotX: pivot.x,
    pivotY: pivot.y,
    translateX: params.translateX ?? 0,
    translateY: params.translateY ?? 0,
    rotationDeg: params.rotationDeltaDeg ?? 0,
    scaleX: params.scaleX ?? 1,
    scaleY: params.scaleY ?? params.scaleX ?? 1,
  });
}

export interface HierarchicalPoseResult {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly effectiveScaleX: number;
  readonly effectiveScaleY: number;
  readonly worldMatrix: Matrix2D;
}

/**
 * Applies a composed ancestor delta matrix (`ancestorDeltaMatrix`, ordered outermost -> parent)
 * together with a node's own local pose (`localWidth`, `localHeight`, `localDx`, `localDy`,
 * `localRotationDeg`, `localScaleX`, `localScaleY`, `origin`) to produce exact world-space
 * `x, y, width, height, rotation` for FOLIO's flat AST rendering pipeline.
 *
 * Handles:
 *   - Parent scale (uniform & non-uniform) inheriting to child positions & sizes
 *   - Parent rotation orbiting child centers and composing rotation angles
 *   - Multi-level nesting (grandparent -> parent -> child) without losing any ancestor
 *   - Simultaneous parent transform + child local transform composition!
 */
export function applyHierarchicalTransformToNodeBounds(params: {
  readonly baseBounds: Bounds2D;
  readonly baseRotationDeg: number;
  readonly ancestorDeltaMatrix: Matrix2D;
  readonly localTranslateX?: number;
  readonly localTranslateY?: number;
  readonly localWidth?: number;
  readonly localHeight?: number;
  readonly localRotationDeg?: number;
  readonly localScaleX?: number;
  readonly localScaleY?: number;
  readonly origin?: ReferenceOriginInput | null;
}): HierarchicalPoseResult {
  const origin = normalizeReferenceOrigin(params.origin, DEFAULT_TRANSFORM_ORIGIN);
  const w0 = Math.max(1, params.localWidth ?? params.baseBounds.width);
  const h0 = Math.max(1, params.localHeight ?? params.baseBounds.height);
  const sxLocal = params.localScaleX ?? 1;
  const syLocal = params.localScaleY ?? sxLocal;
  const txLocal = params.localTranslateX ?? 0;
  const tyLocal = params.localTranslateY ?? 0;
  const rotLocal = params.localRotationDeg ?? params.baseRotationDeg;

  // Compute node box after its own local scale & translation around its Reference Origin
  const localPivot = resolveOriginPointInBox(
    { x: params.baseBounds.x, y: params.baseBounds.y, width: w0, height: h0 },
    origin,
  );
  const scaledW = Math.max(1, w0 * Math.abs(sxLocal));
  const scaledH = Math.max(1, h0 * Math.abs(syLocal));
  const localOriginOffset = resolveOriginPointInBox(
    { x: 0, y: 0, width: scaledW, height: scaledH },
    origin,
  );
  const localBoxX = localPivot.x + txLocal - localOriginOffset.x;
  const localBoxY = localPivot.y + tyLocal - localOriginOffset.y;
  const localCenter: Point2D = {
    x: localBoxX + scaledW / 2,
    y: localBoxY + scaledH / 2,
  };

  if (isIdentityMatrix(params.ancestorDeltaMatrix)) {
    const worldMatrix = composeTransformAroundPivot({
      pivotX: localCenter.x,
      pivotY: localCenter.y,
      rotationDeg: rotLocal,
    });
    return {
      x: roundTransformNum(localBoxX, 2),
      y: roundTransformNum(localBoxY, 2),
      width: roundTransformNum(scaledW, 2),
      height: roundTransformNum(scaledH, 2),
      rotation: roundTransformNum(rotLocal, 2),
      effectiveScaleX: roundTransformNum(sxLocal, 4),
      effectiveScaleY: roundTransformNum(syLocal, 4),
      worldMatrix,
    };
  }

  // Transform the child's local center AND basis vectors through the composed ancestor delta matrix!
  const worldCenter = applyMatrixToPoint(params.ancestorDeltaMatrix, localCenter);
  const localRotMatrix = composeTransformAroundPivot({
    pivotX: 0,
    pivotY: 0,
    rotationDeg: rotLocal,
  });
  const combinedLinear = multiplyMatrices(
    [
      params.ancestorDeltaMatrix[0],
      params.ancestorDeltaMatrix[1],
      params.ancestorDeltaMatrix[2],
      params.ancestorDeltaMatrix[3],
      0,
      0,
    ],
    localRotMatrix,
  );
  const decomposed = decomposeMatrix2D(combinedLinear);
  const ancestorScaleX = Math.abs(decomposed.scaleX);
  const ancestorScaleY = Math.abs(decomposed.scaleY);

  const worldWidth = Math.max(1, scaledW * ancestorScaleX);
  const worldHeight = Math.max(1, scaledH * ancestorScaleY);
  const worldX = worldCenter.x - worldWidth / 2;
  const worldY = worldCenter.y - worldHeight / 2;

  const worldMatrix = composeTransformAroundPivot({
    pivotX: worldCenter.x,
    pivotY: worldCenter.y,
    rotationDeg: decomposed.rotationDeg,
  });

  return {
    x: roundTransformNum(worldX, 2),
    y: roundTransformNum(worldY, 2),
    width: roundTransformNum(worldWidth, 2),
    height: roundTransformNum(worldHeight, 2),
    rotation: roundTransformNum(decomposed.rotationDeg, 2),
    effectiveScaleX: roundTransformNum(sxLocal * ancestorScaleX, 4),
    effectiveScaleY: roundTransformNum(syLocal * ancestorScaleY, 4),
    worldMatrix,
  };
}

export interface VisualBoundsOptions {
  /** Optional runtime CSS transform overrides keyed by nodeId. */
  readonly cssTransformsById?: Readonly<Record<string, string | undefined>>;
  /** Optional explicit transform origins keyed by nodeId. */
  readonly transformOriginsById?: Readonly<Record<string, ReferenceOriginInput | undefined>>;
  /** Include hidden nodes (default false). */
  readonly includeHidden?: boolean;
}

/**
 * Computes the effective world affine matrix of `node`, composing ancestor runtime
 * transforms (outermost -> parent) with the node's own rotation or runtime CSS transform.
 */
export function computeNodeWorldMatrix(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  options: VisualBoundsOptions = {},
): Matrix2D {
  const ancestors: DesignNode[] = [];
  const visited = new Set<string>([node.id]);
  let cur = node.parentId ? nodeById.get(node.parentId) : undefined;
  while (cur && !visited.has(cur.id)) {
    visited.add(cur.id);
    ancestors.push(cur);
    cur = cur.parentId ? nodeById.get(cur.parentId) : undefined;
  }

  let acc: Matrix2D = IDENTITY_MATRIX;
  // Compose ancestor runtime CSS transforms outermost -> nearest parent
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const anc = ancestors[i];
    const ancCss = options.cssTransformsById?.[anc.id];
    if (ancCss) {
      const ancOrigin = options.transformOriginsById?.[anc.id] ?? anc.transformOrigin ?? DEFAULT_TRANSFORM_ORIGIN;
      const ancPivot = resolveOriginPointInBox(anc, ancOrigin);
      const ancMatrix = parseCssTransformToMatrix(ancCss, ancPivot.x, ancPivot.y, anc.width, anc.height);
      acc = multiplyMatrices(acc, ancMatrix);
    }
  }

  // Own transform: runtime CSS override replaces static rotation (matching Canvas & CSS parity)
  const ownCss = options.cssTransformsById?.[node.id];
  const ownOrigin = options.transformOriginsById?.[node.id] ?? node.transformOrigin ?? DEFAULT_TRANSFORM_ORIGIN;
  if (ownCss && ownCss.trim() && ownCss.trim().toLowerCase() !== 'none') {
    const ownPivot = resolveOriginPointInBox(node, ownOrigin);
    const ownMatrix = parseCssTransformToMatrix(ownCss, ownPivot.x, ownPivot.y, node.width, node.height);
    return multiplyMatrices(acc, ownMatrix);
  }

  if (node.type !== 'group' && Math.abs(node.rotation || 0) > 1e-6) {
    const rotPivot = resolveOriginPointInBox(node, 'center');
    const ownRot = composeTransformAroundPivot({
      pivotX: rotPivot.x,
      pivotY: rotPivot.y,
      rotationDeg: node.rotation || 0,
    });
    return multiplyMatrices(acc, ownRot);
  }

  return acc;
}

/**
 * Computes the exact visual world bounding box enclosing all visible `nodes`,
 * accounting for rotation, scale, nested transforms, and off-artboard/negative coordinates.
 *
 * Returns `null` when no visible renderable nodes exist.
 */
export function computeNodesVisualWorldBounds(
  nodes: readonly DesignNode[],
  options: VisualBoundsOptions = {},
): Bounds2D | null {
  if (nodes.length === 0) return null;
  const nodeById = new Map<string, DesignNode>();
  for (let i = 0; i < nodes.length; i += 1) {
    nodeById.set(nodes[i].id, nodes[i]);
  }

  const isEffectivelyVisible = (node: DesignNode): boolean => {
    if (options.includeHidden) return node.onCanvas !== false;
    if (node.onCanvas === false || !node.visible) return false;
    const seen = new Set<string>([node.id]);
    let parentId = node.parentId;
    while (parentId && !seen.has(parentId)) {
      seen.add(parentId);
      const parent = nodeById.get(parentId);
      if (!parent) break;
      if (parent.onCanvas === false || !parent.visible) return false;
      parentId = parent.parentId;
    }
    return true;
  };

  // Track which groups have visible leaf descendants so empty groups don't distort bounds
  const groupHasVisibleDescendant = new Set<string>();
  for (const node of nodes) {
    if (node.type === 'group' || !isEffectivelyVisible(node)) continue;
    let pid = node.parentId;
    const seen = new Set<string>([node.id]);
    while (pid && !seen.has(pid)) {
      seen.add(pid);
      const parent = nodeById.get(pid);
      if (!parent) break;
      if (parent.type === 'group') groupHasVisibleDescendant.add(parent.id);
      pid = parent.parentId;
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let count = 0;

  for (const node of nodes) {
    if (!isEffectivelyVisible(node)) continue;
    // Skip structural group wrappers when their visible children already provide exact transformed bounds
    if (node.type === 'group' && groupHasVisibleDescendant.has(node.id)) continue;

    const worldMatrix = computeNodeWorldMatrix(node, nodeById, options);
    const aabb = transformBoxToWorldAABB(
      { x: node.x, y: node.y, width: Math.max(0, node.width), height: Math.max(0, node.height) },
      worldMatrix,
    );
    if (aabb.x < minX) minX = aabb.x;
    if (aabb.y < minY) minY = aabb.y;
    if (aabb.x + aabb.width > maxX) maxX = aabb.x + aabb.width;
    if (aabb.y + aabb.height > maxY) maxY = aabb.y + aabb.height;
    count += 1;
  }

  if (count === 0 || !Number.isFinite(minX)) return null;
  return {
    x: roundTransformNum(minX, 2),
    y: roundTransformNum(minY, 2),
    width: roundTransformNum(Math.max(1, maxX - minX), 2),
    height: roundTransformNum(Math.max(1, maxY - minY), 2),
  };
}

/** Layer 4 helper: converts document coordinates to viewport pixel offset relative to artboard center. */
export function documentToViewportOffset(
  docPoint: Point2D,
  docCenter: Point2D,
  viewport: ViewportTransform,
): Point2D {
  const pxPerUnit =
    (viewport.zoom * Math.max(1, viewport.viewportContentWidth)) / Math.max(1, viewport.docWidth);
  return {
    x: (docPoint.x - docCenter.x) * pxPerUnit + viewport.panX,
    y: (docPoint.y - docCenter.y) * pxPerUnit + viewport.panY,
  };
}

/** Layer 4 helper: converts viewport pixel offset relative to artboard center back into document coordinates. */
export function viewportOffsetToDocument(
  viewportOffset: Point2D,
  docCenter: Point2D,
  viewport: ViewportTransform,
): Point2D {
  const pxPerUnit =
    (viewport.zoom * Math.max(1, viewport.viewportContentWidth)) / Math.max(1, viewport.docWidth);
  return {
    x: docCenter.x + (viewportOffset.x - viewport.panX) / Math.max(1e-6, pxPerUnit),
    y: docCenter.y + (viewportOffset.y - viewport.panY) / Math.max(1e-6, pxPerUnit),
  };
}
