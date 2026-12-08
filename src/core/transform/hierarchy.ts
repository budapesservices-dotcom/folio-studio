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

import type { ComponentDefinition, DesignNode } from '../document/types';
import { doesNodeClipChildren } from '../document/layers';
import {
  IDENTITY_MATRIX,
  applyMatrixToPoint,
  applyMatrixToVector,
  composeTransformAroundPivot,
  createTranslationMatrix,
  decomposeMatrix2D,
  invertMatrix,
  isIdentityMatrix,
  multiplyMatrices,
  roundTransformNum,
} from './matrix2d';
import { computeNodeLocalVisualMatrix, hasPersistentVisualTransform, resolveNodePivot } from './nodeVisualTransform';
import {
  DEFAULT_TRANSFORM_ORIGIN,
  normalizeReferenceOrigin,
  resolveCssOrReferenceOriginPoint,
  resolveOriginPointInBox,
  resolveOriginPointLocal,
} from './referenceOrigin';
import type {
  Bounds2D,
  DecomposedMatrix2D,
  Matrix2D,
  Point2D,
  ReferenceOriginInput,
  ViewportTransform,
} from './types';
import { getNodeVisualTransform } from './visualTransform';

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
 * Returns the canonical static transform pivot point for `node` in document coordinates.
 * Static rotation, Canvas SVG, Hit-Test, Overlays, Clip-Masks, and CSS/React Export ALL
 * evaluate around `node.transformOrigin ?? 'center'` so Canvas and Export agree to < 0.01px.
 */
export function resolveNodeStaticTransformPivot(
  node: Pick<DesignNode, 'x' | 'y' | 'width' | 'height' | 'transformOrigin' | 'customPivot'>,
): Point2D {
  return resolveNodePivot(node);
}

/**
 * Computes the canonical static 2D affine matrix of `node` in document space
 * (rotation around `node.transformOrigin ?? 'center'`, identity for `group` or 0°).
 */
export function computeNodeStaticMatrix(
  node: Pick<DesignNode, 'type' | 'x' | 'y' | 'width' | 'height' | 'rotation' | 'transformOrigin'> &
    Partial<Pick<DesignNode, 'scaleX' | 'scaleY' | 'visualOffset' | 'customPivot'>>,
): Matrix2D {
  if (hasPersistentVisualTransform(node)) {
    return computeNodeLocalVisualMatrix({ ...node, rotation: node.type === 'group' ? 0 : node.rotation });
  }
  if (node.type === 'group' || Math.abs(node.rotation || 0) <= 1e-6) {
    return IDENTITY_MATRIX;
  }
  const pivot = resolveNodeStaticTransformPivot(node);
  return composeTransformAroundPivot({
    pivotX: pivot.x,
    pivotY: pivot.y,
    rotationDeg: node.rotation || 0,
  });
}

/**
 * Computes exact CSS child `{ left, top, localRotationDeg }` relative to `parent` so
 * nested DOM elements (HTML/CSS Export & React Export) reproduce the EXACT world-space
 * position and orientation rendered on FOLIO's SVG Canvas across ALL 9 Reference Origins
 * and arbitrary nested Frame/Shape Container depths.
 */
export function computeChildCssRelativePlacement(params: {
  readonly node: Pick<DesignNode, 'type' | 'x' | 'y' | 'width' | 'height' | 'rotation' | 'transformOrigin'> &
    Partial<Pick<DesignNode, 'scaleX' | 'scaleY' | 'visualOffset' | 'customPivot'>>;
  readonly parent: (Pick<DesignNode, 'type' | 'x' | 'y' | 'width' | 'height' | 'rotation' | 'transformOrigin'> &
    Partial<Pick<DesignNode, 'scaleX' | 'scaleY' | 'visualOffset' | 'customPivot'>>) | null;
  readonly originOffset: Point2D;
  readonly borderInset: { readonly left: number; readonly top: number };
  readonly isChildOfAutoLayout: boolean;
}): {
  readonly left: number;
  readonly top: number;
  readonly localRotationDeg: number;
  readonly localVisualOffset?: Point2D;
} {
  const { node, parent, originOffset, borderInset, isChildOfAutoLayout } = params;
  const nodeWorldRot = node.type === 'group' ? 0 : (node.rotation || 0);

  // V2.3 Persistent Transform Parent: `computeNodeWorldMatrix` composes M_parent * M_child
  // directly (keeping child x/y/rotation/scale/offset in parent-local pre-transform space),
  // which matches nested DOM CSS transform inheritance 1:1 (including full affine shear!).
  if (parent && hasPersistentVisualTransform(parent)) {
    return {
      left: roundTransformNum(node.x - originOffset.x, 2),
      top: roundTransformNum(node.y - originOffset.y, 2),
      localRotationDeg: roundTransformNum(nodeWorldRot, 2),
      ...(node.visualOffset ? { localVisualOffset: node.visualOffset } : {}),
    };
  }

  const parentWorldRot =
    parent && parent.type !== 'group' && parent.type !== 'component-instance' && !isChildOfAutoLayout
      ? (parent.rotation || 0)
      : 0;
  const localRotationDeg = roundTransformNum(nodeWorldRot - parentWorldRot, 2);

  if (!parent || Math.abs(parentWorldRot) <= 0.01) {
    return {
      left: roundTransformNum(node.x - originOffset.x, 2),
      top: roundTransformNum(node.y - originOffset.y, 2),
      localRotationDeg,
      ...(node.visualOffset ? { localVisualOffset: node.visualOffset } : {}),
    };
  }

  // Legacy rotated-only parent: invert pure parent rotation so
  // M_parent * T(left, top) * T(localOffset) * R(localRot) * S === M_childWorld.
  const parentMatrix = computeNodeStaticMatrix(parent);
  const invParent = invertMatrix(parentMatrix);
  if (!invParent) {
    return {
      left: roundTransformNum(node.x - originOffset.x, 2),
      top: roundTransformNum(node.y - originOffset.y, 2),
      localRotationDeg,
      ...(node.visualOffset ? { localVisualOffset: node.visualOffset } : {}),
    };
  }

  const childWorldPivot = resolveNodeStaticTransformPivot(node);
  const childPivotInParentDoc = applyMatrixToPoint(invParent, childWorldPivot);
  const childLocalOrigin = node.customPivot
    ? { x: node.width * node.customPivot.x, y: node.height * node.customPivot.y }
    : resolveOriginPointLocal(
        node.width,
        node.height,
        node.transformOrigin ?? DEFAULT_TRANSFORM_ORIGIN,
      );
  const left = childPivotInParentDoc.x - (parent.x + borderInset.left) - childLocalOrigin.x;
  const top = childPivotInParentDoc.y - (parent.y + borderInset.top) - childLocalOrigin.y;
  const localVisualOffset = node.visualOffset
    ? (() => {
        const mapped = applyMatrixToVector(invParent, node.visualOffset);
        return {
          x: roundTransformNum(mapped.x, 2),
          y: roundTransformNum(mapped.y, 2),
        };
      })()
    : undefined;

  return {
    left: roundTransformNum(left, 2),
    top: roundTransformNum(top, 2),
    localRotationDeg,
    ...(localVisualOffset ? { localVisualOffset } : {}),
  };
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
 * using the inverse affine transform (exact for rotated, scaled, and sheared layers).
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
  readonly customPivot?: Point2D | null;
}): Matrix2D {
  const origin = normalizeReferenceOrigin(params.origin, DEFAULT_TRANSFORM_ORIGIN);
  const pivot = params.customPivot
    ? {
        x: params.baseBounds.x + params.baseBounds.width * params.customPivot.x,
        y: params.baseBounds.y + params.baseBounds.height * params.customPivot.y,
      }
    : resolveOriginPointInBox(params.baseBounds, origin);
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
  readonly skewXDeg: number;
  readonly hasShear: boolean;
  readonly decomposed: DecomposedMatrix2D;
  /** Exact 2D affine matrix mapping the node's local base box `[baseBounds]` into world space (including shear!). */
  readonly worldMatrix: Matrix2D;
}

/**
 * Applies a composed ancestor delta matrix (`ancestorDeltaMatrix`, ordered outermost -> parent)
 * together with a node's own local pose (`localWidth`, `localHeight`, `localDx`, `localDy`,
 * `localRotationDeg`, `localScaleX`, `localScaleY`, `origin`) to produce BOTH:
 *   1. Exact flat-AST `{ x, y, width, height, rotation }` for non-sheared transforms, AND
 *   2. Exact 2D affine `worldMatrix` + `hasShear` flag so non-uniform parent scale × rotated child
 *      preserves true mathematical shear without loss!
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
  readonly customPivot?: Point2D | null;
}): HierarchicalPoseResult {
  const origin = normalizeReferenceOrigin(params.origin, DEFAULT_TRANSFORM_ORIGIN);
  const w0 = Math.max(1, params.localWidth ?? params.baseBounds.width);
  const h0 = Math.max(1, params.localHeight ?? params.baseBounds.height);
  const sxLocal = params.localScaleX ?? 1;
  const syLocal = params.localScaleY ?? sxLocal;
  const txLocal = params.localTranslateX ?? 0;
  const tyLocal = params.localTranslateY ?? 0;
  const rotLocal = params.localRotationDeg ?? params.baseRotationDeg;

  const localBaseBox: Bounds2D = { x: params.baseBounds.x, y: params.baseBounds.y, width: w0, height: h0 };
  const localPivot = params.customPivot
    ? {
        x: localBaseBox.x + localBaseBox.width * params.customPivot.x,
        y: localBaseBox.y + localBaseBox.height * params.customPivot.y,
      }
    : resolveOriginPointInBox(localBaseBox, origin);

  // Exact local affine matrix transforming `localBaseBox` around `localPivot`:
  // T(pivot + tx, ty) * R(rotLocal) * S(sxLocal, syLocal) * T(-pivot)
  const localMatrix = composeTransformAroundPivot({
    pivotX: localPivot.x,
    pivotY: localPivot.y,
    translateX: txLocal,
    translateY: tyLocal,
    rotationDeg: rotLocal,
    scaleX: sxLocal,
    scaleY: syLocal,
  });

  // Exact world affine matrix mapping `localBaseBox` -> world space (preserves ALL shear/scale/rotation!)
  const exactWorldMatrix = isIdentityMatrix(params.ancestorDeltaMatrix)
    ? localMatrix
    : multiplyMatrices(params.ancestorDeltaMatrix, localMatrix);

  const decomposed = decomposeMatrix2D(exactWorldMatrix);
  const hasShear = Math.abs(decomposed.skewXDeg) > 0.05;

  // Flat-AST projection (exact when `hasShear === false`!):
  // Position the scaled box so its canonical Reference Origin lands at `exactWorldMatrix(localPivot)`.
  const scaledW = Math.max(1, w0 * Math.abs(sxLocal));
  const scaledH = Math.max(1, h0 * Math.abs(syLocal));

  if (isIdentityMatrix(params.ancestorDeltaMatrix)) {
    const localOriginOffset = params.customPivot
      ? { x: scaledW * params.customPivot.x, y: scaledH * params.customPivot.y }
      : resolveOriginPointLocal(scaledW, scaledH, origin);
    const localBoxX = localPivot.x + txLocal - localOriginOffset.x;
    const localBoxY = localPivot.y + tyLocal - localOriginOffset.y;
    return {
      x: roundTransformNum(localBoxX, 2),
      y: roundTransformNum(localBoxY, 2),
      width: roundTransformNum(scaledW, 2),
      height: roundTransformNum(scaledH, 2),
      rotation: roundTransformNum(rotLocal, 2),
      effectiveScaleX: roundTransformNum(sxLocal, 4),
      effectiveScaleY: roundTransformNum(syLocal, 4),
      skewXDeg: 0,
      hasShear: false,
      decomposed,
      worldMatrix: exactWorldMatrix,
    };
  }

  // Ancestor transform active: compute decomposed world width/height and pin canonical Reference Origin
  const worldPivot = applyMatrixToPoint(exactWorldMatrix, localPivot);
  const worldWidth = Math.max(1, w0 * Math.abs(decomposed.scaleX));
  const worldHeight = Math.max(1, h0 * Math.abs(decomposed.scaleY));
  const worldOriginOffset = params.customPivot
    ? { x: worldWidth * params.customPivot.x, y: worldHeight * params.customPivot.y }
    : resolveOriginPointLocal(worldWidth, worldHeight, origin);
  const worldX = worldPivot.x - worldOriginOffset.x;
  const worldY = worldPivot.y - worldOriginOffset.y;

  return {
    x: roundTransformNum(worldX, 2),
    y: roundTransformNum(worldY, 2),
    width: roundTransformNum(worldWidth, 2),
    height: roundTransformNum(worldHeight, 2),
    rotation: roundTransformNum(decomposed.rotationDeg, 2),
    effectiveScaleX: roundTransformNum(decomposed.scaleX, 4),
    effectiveScaleY: roundTransformNum(decomposed.scaleY, 4),
    skewXDeg: roundTransformNum(decomposed.skewXDeg, 3),
    hasShear,
    decomposed,
    worldMatrix: exactWorldMatrix,
  };
}

export interface VisualBoundsOptions {
  /** Optional runtime CSS transform overrides keyed by nodeId. */
  readonly cssTransformsById?: Readonly<Record<string, string | undefined>>;
  /** Optional explicit transform origins keyed by nodeId. */
  readonly transformOriginsById?: Readonly<Record<string, ReferenceOriginInput | undefined>>;
  /** Optional component definitions for resolving ComponentInstance internal visual bounds. */
  readonly components?: readonly ComponentDefinition[];
  /** Include hidden nodes (default false). */
  readonly includeHidden?: boolean;
  /** Respect container clipping bounds (default true). */
  readonly respectClipping?: boolean;
}

/**
 * Computes the effective world affine matrix of `node`, composing:
 *   1. Ancestor runtime CSS overrides (outermost -> nearest parent)
 *   2. Transient non-destructive playback visual affine matrix (if attached via WeakMap)
 *   3. Node's own runtime CSS override OR canonical static rotation around `node.transformOrigin ?? 'center'`
 */
/**
 * Composes a node's persistent V2.3 visual transform (`scaleX`, `scaleY`, `visualOffset`,
 * `rotation`, `customPivot`/`transformOrigin`) with an active runtime CSS `transform` override.
 *
 * - Legacy nodes without persistent `scaleX`/`scaleY`/`visualOffset` preserve exact V2.2.1
 *   replacement semantics (while honoring `customPivot` when no override origin is supplied).
 * - Persistent V2.3 nodes compose cleanly: `visualOffset` adds to runtime translation,
 *   runtime scale multiplies persistent scale, and affine shear is preserved losslessly.
 */
export function composeNodePersistentAndRuntimeMatrix(
  node: Pick<DesignNode, 'type' | 'x' | 'y' | 'width' | 'height' | 'rotation' | 'transformOrigin'> &
    Partial<Pick<DesignNode, 'scaleX' | 'scaleY' | 'visualOffset' | 'customPivot'>>,
  cssTransform: string | null | undefined,
  overrideOrigin?: string | null,
): Matrix2D {
  const basePivot = resolveNodePivot(node);
  const runtimePivot =
    typeof overrideOrigin === 'string' && overrideOrigin.trim().length > 0
      ? resolveCssOrReferenceOriginPoint(node, overrideOrigin, node.customPivot)
      : basePivot;
  const runtimeMatrix = parseCssTransformToMatrix(
    cssTransform,
    runtimePivot.x,
    runtimePivot.y,
    node.width,
    node.height,
  );
  if (!hasPersistentVisualTransform(node)) {
    return runtimeMatrix;
  }
  const persistentNoOffset = composeTransformAroundPivot({
    pivotX: basePivot.x,
    pivotY: basePivot.y,
    rotationDeg: node.type === 'group' ? 0 : (node.rotation ?? 0),
    scaleX: node.scaleX ?? 1,
    scaleY: node.scaleY ?? 1,
  });
  const vx = node.visualOffset?.x ?? 0;
  const vy = node.visualOffset?.y ?? 0;
  const offsetMatrix =
    Math.abs(vx) > 1e-9 || Math.abs(vy) > 1e-9
      ? createTranslationMatrix(vx, vy)
      : IDENTITY_MATRIX;
  return multiplyMatrices(offsetMatrix, multiplyMatrices(runtimeMatrix, persistentNoOffset));
}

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
  let accRuntimeCss: Matrix2D = IDENTITY_MATRIX;
  // Compose ancestor runtime CSS & persistent V2.3 transforms outermost -> nearest parent
  for (let i = ancestors.length - 1; i >= 0; i -= 1) {
    const anc = ancestors[i];
    const ancCss = options.cssTransformsById?.[anc.id];
    const ancOverrideOrigin = options.transformOriginsById?.[anc.id];
    if (ancCss && ancCss.trim() && ancCss.trim().toLowerCase() !== 'none') {
      const ancMatrix = composeNodePersistentAndRuntimeMatrix(anc, ancCss, ancOverrideOrigin);
      acc = multiplyMatrices(acc, ancMatrix);
      const ancRtPivot =
        typeof ancOverrideOrigin === 'string' && ancOverrideOrigin.trim().length > 0
          ? resolveCssOrReferenceOriginPoint(anc, ancOverrideOrigin, anc.customPivot)
          : resolveNodePivot(anc);
      const ancLandedPivot = hasPersistentVisualTransform(anc)
        ? { x: ancRtPivot.x + (anc.visualOffset?.x ?? 0), y: ancRtPivot.y + (anc.visualOffset?.y ?? 0) }
        : ancRtPivot;
      const ancRtOnly = parseCssTransformToMatrix(
        ancCss,
        ancLandedPivot.x,
        ancLandedPivot.y,
        anc.width,
        anc.height,
      );
      accRuntimeCss = multiplyMatrices(accRuntimeCss, ancRtOnly);
    } else if (hasPersistentVisualTransform(anc)) {
      // V2.3: persistent scale / visual offset on ancestors composes down the chain (legacy ancestors unchanged).
      acc = multiplyMatrices(acc, computeNodeStaticMatrix(anc));
    }
  }

  // Own transform:
  // 1) Runtime CSS override (composes over persistent V2.3 transforms; replaces static rotation on legacy nodes)
  const ownCss = options.cssTransformsById?.[node.id];
  const ownOverrideOrigin = options.transformOriginsById?.[node.id];
  if (ownCss && ownCss.trim() && ownCss.trim().toLowerCase() !== 'none') {
    const ownMatrix = composeNodePersistentAndRuntimeMatrix(node, ownCss, ownOverrideOrigin);
    return multiplyMatrices(acc, ownMatrix);
  }

  // 2) Transient playback affine matrix (exact shear + multi-level ancestor composition!)
  // Already includes persistent & animated ancestor chains, so only layer ancestor runtime CSS overrides on top.
  const visualTransform = getNodeVisualTransform(node);
  if (visualTransform) {
    return multiplyMatrices(accRuntimeCss, visualTransform.worldMatrix);
  }

  // 3) Canonical static transform around `customPivot > transformOrigin > 'center'`
  if (hasPersistentVisualTransform(node) || (node.type !== 'group' && Math.abs(node.rotation || 0) > 1e-6)) {
    return multiplyMatrices(acc, computeNodeStaticMatrix(node));
  }

  return acc;
}

/**
 * Matrix mapping `node`'s parent-local space into document space: the composed persistent
 * scale / visual-offset chain of its ancestors (identity when none). Used to convert world
 * pointer deltas / points into parent-local space via the inverse.
 */
export function computeAncestorChainMatrix(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): Matrix2D {
  const neutral: DesignNode = {
    ...node,
    rotation: 0,
    scaleX: undefined,
    scaleY: undefined,
    visualOffset: undefined,
    customPivot: undefined,
  };
  return computeNodeWorldMatrix(neutral, nodeById);
}

function intersectBounds2D(a: Bounds2D, b: Bounds2D): Bounds2D | null {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width);
  const y1 = Math.min(a.y + a.height, b.y + b.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/**
 * Computes the exact visual world bounding box enclosing all visible `nodes`,
 * accounting for rotation, uniform & non-uniform scale, shear, nested Frames,
 * Shape Containers, Component Instances, runtime CSS transforms, active playhead poses,
 * container clipping, visibility, and off-artboard / negative coordinates.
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
  const componentsById = options.components
    ? new Map<string, ComponentDefinition>(options.components.map((c) => [c.id, c]))
    : null;
  const respectClipping = options.respectClipping !== false;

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

  // Cache computed world AABB per node for clipping intersection without duplicate matrix work
  const worldAabbById = new Map<string, Bounds2D>();
  const getRawWorldAabb = (node: DesignNode): Bounds2D => {
    const cached = worldAabbById.get(node.id);
    if (cached) return cached;
    const visual = getNodeVisualTransform(node);
    const sourceBounds: Bounds2D = visual
      ? visual.sourceBounds
      : { x: node.x, y: node.y, width: Math.max(0, node.width), height: Math.max(0, node.height) };
    const worldMatrix = computeNodeWorldMatrix(node, nodeById, options);
    let aabb = transformBoxToWorldAABB(sourceBounds, worldMatrix);

    // For ComponentInstance nodes, include non-clipped master content bounds transformed into instance world space
    if (node.type === 'component-instance' && componentsById) {
      const comp = componentsById.get(node.componentId);
      if (comp && comp.document.nodes.length > 0) {
        const remainingComponents = options.components?.filter((c) => c.id !== comp.id);
        const innerBounds = computeNodesVisualWorldBounds(comp.document.nodes, {
          includeHidden: options.includeHidden,
          respectClipping: options.respectClipping,
          components: remainingComponents,
        });
        if (innerBounds) {
          const sx = node.width / Math.max(1, comp.document.width);
          const sy = node.height / Math.max(1, comp.document.height);
          const instLocalMatrix: Matrix2D = [sx, 0, 0, sy, node.x, node.y];
          const instWorldMatrix = multiplyMatrices(worldMatrix, instLocalMatrix);
          const innerWorldAabb = transformBoxToWorldAABB(innerBounds, instWorldMatrix);
          const minX = Math.min(aabb.x, innerWorldAabb.x);
          const minY = Math.min(aabb.y, innerWorldAabb.y);
          const maxX = Math.max(aabb.x + aabb.width, innerWorldAabb.x + innerWorldAabb.width);
          const maxY = Math.max(aabb.y + aabb.height, innerWorldAabb.y + innerWorldAabb.height);
          aabb = { x: minX, y: minY, width: Math.max(0, maxX - minX), height: Math.max(0, maxY - minY) };
        }
      }
    }

    worldAabbById.set(node.id, aabb);
    return aabb;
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
    if (node.type === 'group' && groupHasVisibleDescendant.has(node.id)) continue;

    let aabb: Bounds2D | null = getRawWorldAabb(node);

    // Intersect with any clipping ancestors (Frames / Shape Containers with clipContent/overflow:hidden)
    if (respectClipping && node.parentId) {
      let pid: string | null | undefined = node.parentId;
      const seen = new Set<string>([node.id]);
      while (pid && !seen.has(pid) && aabb) {
        seen.add(pid);
        const anc = nodeById.get(pid);
        if (!anc) break;
        if (doesNodeClipChildren(anc)) {
          aabb = intersectBounds2D(aabb, getRawWorldAabb(anc));
        }
        pid = anc.parentId;
      }
    }

    if (!aabb) continue;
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
