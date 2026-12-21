import type { DesignNode } from '../../core/document/types';
import { isContainerNode } from '../../core/document/layers';
import {
  IDENTITY_MATRIX,
  composeNodePersistentAndRuntimeMatrix,
  composeTransformAroundPivot,
  createTranslationMatrix,
  computeAncestorChainMatrix,
  computeNodeStaticMatrix,
  computeNodeWorldMatrix,
  getNodeVisualTransform,
  hasPersistentTransformInChain,
  hasPersistentVisualTransform,
  isIdentityMatrix,
  matrixToSvgAttribute,
  multiplyMatrices,
  resolveCssOrReferenceOriginPoint,
  type Matrix2D,
  resolveNodePivot,
  resolveNodeStaticTransformPivot,
} from '../../core/transform';
import { computeCanvasTiltTransformProps } from '../effects3d';
import type { PrototypeNodeOverride } from '../prototype/runtime';
import type { TransformVisualValues } from '../prototype/transformValue';

const TRANSFORM_FUNC_RE = /([a-zA-Z0-9_-]+)\s*\(([^)]*)\)/g;

function roundSvgNum(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function hasActiveTransformChannels(channels: TransformVisualValues | undefined): boolean {
  if (!channels) return false;
  return Math.abs(channels.translateX) > 1e-6 ||
    Math.abs(channels.translateY) > 1e-6 ||
    Math.abs(channels.rotate) > 1e-6 ||
    Math.abs(channels.scaleX - 1) > 1e-6 ||
    Math.abs(channels.scaleY - 1) > 1e-6;
}

function transformChannelsToSvgTransform(
  node: Pick<DesignNode, 'x' | 'y' | 'width' | 'height' | 'transformOrigin'> &
    Partial<Pick<DesignNode, 'visualOffset' | 'customPivot'>>,
  channels: TransformVisualValues,
  overrideOrigin?: string | null,
): string | undefined {
  const pivot =
    typeof overrideOrigin === 'string' && overrideOrigin.trim().length > 0
      ? resolveCssOrReferenceOriginPoint(node, overrideOrigin, node.customPivot)
      : resolveNodePivot(node);
  const cx = pivot.x + (node.visualOffset?.x ?? 0);
  const cy = pivot.y + (node.visualOffset?.y ?? 0);
  const tx = roundSvgNum(channels.translateX);
  const ty = roundSvgNum(channels.translateY);
  const rotation = roundSvgNum(channels.rotate);
  const sx = roundSvgNum(channels.scaleX);
  const sy = roundSvgNum(channels.scaleY);
  // Numeric channel frames are serialized directly; avoid a per-frame
  // operations array and join allocation in the hot Canvas DOM patch path.
  let operations = '';
  if (Math.abs(tx) > 1e-6 && Math.abs(ty) > 1e-6) {
    operations = `translate(${tx} ${ty})`;
  } else if (Math.abs(tx) > 1e-6) {
    operations = `translate(${tx} 0)`;
  } else if (Math.abs(ty) > 1e-6) {
    operations = `translate(0 ${ty})`;
  }
  if (Math.abs(rotation) > 1e-6) {
    const rotate = `rotate(${rotation})`;
    operations = operations ? `${operations} ${rotate}` : rotate;
  }
  if (Math.abs(sx - 1) > 1e-6 || Math.abs(sy - 1) > 1e-6) {
    const scale = `scale(${sx} ${sy})`;
    operations = operations ? `${operations} ${scale}` : scale;
  }
  if (!operations) return undefined;

  const onlyPureTranslates = Math.abs(rotation) <= 1e-6 &&
    Math.abs(sx - 1) <= 1e-6 && Math.abs(sy - 1) <= 1e-6;
  if (onlyPureTranslates) return operations;
  return `translate(${roundSvgNum(cx)} ${roundSvgNum(cy)}) ${operations} translate(${roundSvgNum(-cx)} ${roundSvgNum(-cy)})`;
}

function composeRuntimeTransformChannelsMatrix(
  node: Pick<DesignNode, 'x' | 'y' | 'width' | 'height' | 'transformOrigin'> &
    Partial<Pick<DesignNode, 'customPivot'>>,
  channels: TransformVisualValues,
  overrideOrigin?: string | null,
): Matrix2D {
  const pivot =
    typeof overrideOrigin === 'string' && overrideOrigin.trim().length > 0
      ? resolveCssOrReferenceOriginPoint(node, overrideOrigin, node.customPivot)
      : resolveNodePivot(node);
  return composeTransformAroundPivot({
    pivotX: pivot.x,
    pivotY: pivot.y,
    translateX: channels.translateX,
    translateY: channels.translateY,
    rotationDeg: channels.rotate,
    scaleX: channels.scaleX,
    scaleY: channels.scaleY,
  });
}

function composeNodePersistentAndRuntimeChannelsMatrix(
  node: Pick<DesignNode, 'type' | 'x' | 'y' | 'width' | 'height' | 'rotation' | 'transformOrigin'> &
    Partial<Pick<DesignNode, 'scaleX' | 'scaleY' | 'visualOffset' | 'customPivot'>>,
  channels: TransformVisualValues,
  overrideOrigin?: string | null,
): Matrix2D {
  const runtimeMatrix = composeRuntimeTransformChannelsMatrix(node, channels, overrideOrigin);
  if (!hasPersistentVisualTransform(node)) return runtimeMatrix;
  const basePivot = resolveNodePivot(node);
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

function parseLengthPx(raw: string, referenceSize: number): number | null {
  const token = raw.trim();
  if (!token) return null;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|%|em|rem|vw|vh)?$/i.exec(token);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return null;
  const unit = (match[2] ?? '').toLowerCase();
  if (unit === '%') {
    return (num / 100) * referenceSize;
  }
  if (unit === 'em' || unit === 'rem') {
    return num * 16;
  }
  return num;
}

function parseAngleDeg(raw: string): number | null {
  const token = raw.trim();
  if (!token) return null;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i.exec(token);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return null;
  const unit = (match[2] ?? 'deg').toLowerCase();
  if (unit === 'rad') return (num * 180) / Math.PI;
  if (unit === 'grad') return num * 0.9;
  if (unit === 'turn') return num * 360;
  return num;
}

function parseScaleFactor(raw: string): number | null {
  const token = raw.trim();
  if (!token) return null;
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%)?$/i.exec(token);
  if (!match) return null;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return null;
  return match[2] === '%' ? num / 100 : num;
}

function splitTransformArgs(rawArgs: string): string[] {
  return rawArgs
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Converts a CSS `transform` string (evaluated around CSS `transform-origin: 50% 50%`,
 * i.e. pivot `(cx, cy)`) into an equivalent SVG `transform` attribute string.
 *
 * Returns `undefined` for empty or `"none"` values so callers cleanly remove or
 * revert transforms without leaving stale SVG attributes behind.
 */
export function cssTransformToSvgTransform(
  cssTransform: string | undefined | null,
  cx: number,
  cy: number,
  width = 0,
  height = 0,
): string | undefined {
  if (typeof cssTransform !== 'string') return undefined;
  const trimmed = cssTransform.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none') return undefined;

  const ops: string[] = [];
  let onlyPureTranslates = true;
  TRANSFORM_FUNC_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TRANSFORM_FUNC_RE.exec(trimmed)) !== null) {
    const fn = match[1].toLowerCase();
    const args = splitTransformArgs(match[2]);
    if (args.length === 0) continue;

    if (fn === 'translate' || fn === 'translate3d') {
      const tx = parseLengthPx(args[0], width);
      const ty = args.length >= 2 ? parseLengthPx(args[1], height) : 0;
      if (tx !== null && ty !== null) {
        ops.push(`translate(${roundSvgNum(tx)} ${roundSvgNum(ty)})`);
      }
    } else if (fn === 'translatex') {
      const tx = parseLengthPx(args[0], width);
      if (tx !== null) {
        ops.push(`translate(${roundSvgNum(tx)} 0)`);
      }
    } else if (fn === 'translatey') {
      const ty = parseLengthPx(args[0], height);
      if (ty !== null) {
        ops.push(`translate(0 ${roundSvgNum(ty)})`);
      }
    } else if (fn === 'rotate' || fn === 'rotatez') {
      const deg = parseAngleDeg(args[0]);
      if (deg !== null) {
        onlyPureTranslates = false;
        ops.push(`rotate(${roundSvgNum(deg)})`);
      }
    } else if (fn === 'scale' || fn === 'scale3d') {
      const sx = parseScaleFactor(args[0]);
      const sy = args.length >= 2 ? parseScaleFactor(args[1]) : sx;
      if (sx !== null && sy !== null) {
        onlyPureTranslates = false;
        ops.push(`scale(${roundSvgNum(sx)} ${roundSvgNum(sy)})`);
      }
    } else if (fn === 'scalex') {
      const sx = parseScaleFactor(args[0]);
      if (sx !== null) {
        onlyPureTranslates = false;
        ops.push(`scale(${roundSvgNum(sx)} 1)`);
      }
    } else if (fn === 'scaley') {
      const sy = parseScaleFactor(args[0]);
      if (sy !== null) {
        onlyPureTranslates = false;
        ops.push(`scale(1 ${roundSvgNum(sy)})`);
      }
    } else if (fn === 'skewx') {
      const deg = parseAngleDeg(args[0]);
      if (deg !== null) {
        onlyPureTranslates = false;
        ops.push(`skewX(${roundSvgNum(deg)})`);
      }
    } else if (fn === 'skewy') {
      const deg = parseAngleDeg(args[0]);
      if (deg !== null) {
        onlyPureTranslates = false;
        ops.push(`skewY(${roundSvgNum(deg)})`);
      }
    } else if (fn === 'skew') {
      const ax = parseAngleDeg(args[0]);
      const ay = args.length >= 2 ? parseAngleDeg(args[1]) : 0;
      if (ax !== null && ay !== null) {
        onlyPureTranslates = false;
        const tanX = Math.tan((ax * Math.PI) / 180);
        const tanY = Math.tan((ay * Math.PI) / 180);
        ops.push(`matrix(1 ${roundSvgNum(tanY)} ${roundSvgNum(tanX)} 1 0 0)`);
      }
    } else if (fn === 'matrix' && args.length >= 6) {
      const nums = args.slice(0, 6).map((token) => Number(token));
      if (nums.every((n) => Number.isFinite(n))) {
        onlyPureTranslates = false;
        ops.push(`matrix(${nums.map(roundSvgNum).join(' ')})`);
      }
    }
  }

  if (ops.length === 0) return undefined;

  if (onlyPureTranslates) {
    return ops.join(' ');
  }

  const rcx = roundSvgNum(cx);
  const rcy = roundSvgNum(cy);
  const negCx = roundSvgNum(-cx);
  const negCy = roundSvgNum(-cy);
  if (rcx === 0 && rcy === 0) {
    return ops.join(' ');
  }
  return `translate(${rcx} ${rcy}) ${ops.join(' ')} translate(${negCx} ${negCy})`;
}

/**
 * Returns the runtime SVG transform override for a single node (without static rotation).
 * When an override is explicitly cleared (`""` or `"none"`), returns `undefined`.
 */
export function resolveNodeRuntimeSvgTransform(
  node: Pick<DesignNode, 'id' | 'x' | 'y' | 'width' | 'height' | 'transformOrigin'> &
    Partial<Pick<DesignNode, 'scaleX' | 'scaleY' | 'visualOffset' | 'customPivot'>>,
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
  overrideIdPrefix = '',
): string | undefined {
  if (!nodeOverrides) return undefined;
  const key = overrideIdPrefix ? `${overrideIdPrefix}${node.id}` : node.id;
  const override = nodeOverrides[key];
  // Presence of canonical channels is authoritative, including identity channels
  // that intentionally clear a previous transform string.
  if (override?.transformChannels !== undefined) {
    return transformChannelsToSvgTransform(
      node,
      override.transformChannels,
      override.transformOrigin,
    );
  }
  const raw = override?.transform;
  if (!raw) return undefined;
  const basePivot =
    typeof override?.transformOrigin === 'string' && override.transformOrigin.trim().length > 0
      ? resolveCssOrReferenceOriginPoint(node, override.transformOrigin, node.customPivot)
      : resolveNodePivot(node);
  const vx = node.visualOffset?.x ?? 0;
  const vy = node.visualOffset?.y ?? 0;
  return cssTransformToSvgTransform(
    raw,
    basePivot.x + vx,
    basePivot.y + vy,
    node.width,
    node.height,
  );
}

/**
 * Computes the effective SVG transform for a node (visual artwork or clip-mask silhouette).
 * Matches CSS inline `style.transform` semantics used in Live Preview and React export:
 * - When a non-empty runtime `transform` override is active on a persistent V2.3 node or
 *   descendant of a scaled/offset ancestor, composes full 2D affine matrices cleanly.
 * - On legacy nodes without persistent V2.3 transforms, replaces static rotation cleanly.
 * - When cleared back to `""` / `"none"`, cleanly falls back to static / V2.3 transform.
 */
export function resolveNodeEffectiveSvgTransform(
  node: Pick<DesignNode, 'id' | 'type' | 'x' | 'y' | 'width' | 'height' | 'rotation' | 'transformOrigin'> &
    Partial<Pick<DesignNode, 'scaleX' | 'scaleY' | 'visualOffset' | 'customPivot' | 'parentId'>>,
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
  overrideIdPrefix = '',
  nodeById?: ReadonlyMap<string, DesignNode>,
): { readonly svgTransform: string | undefined; readonly hasOverrideTransform: boolean } {
  const key = overrideIdPrefix ? `${overrideIdPrefix}${node.id}` : node.id;
  const override = nodeOverrides?.[key];
  const hasNumericTransformChannels = override?.transformChannels !== undefined;
  const rawOverrideTransform = !hasNumericTransformChannels && typeof override?.transform === 'string'
    ? override.transform.trim()
    : '';
  const hasNumericRuntimeOverride = hasActiveTransformChannels(override?.transformChannels);
  const hasActiveRuntimeOverride =
    hasNumericRuntimeOverride ||
    (rawOverrideTransform.length > 0 && rawOverrideTransform.toLowerCase() !== 'none');

  if (hasActiveRuntimeOverride) {
    const hasChainPersistent = Boolean(
      nodeById && hasPersistentTransformInChain(node as DesignNode, nodeById),
    );
    if (hasPersistentVisualTransform(node) || hasChainPersistent || node.customPivot) {
      const ownMatrix = hasNumericRuntimeOverride
        ? composeNodePersistentAndRuntimeChannelsMatrix(node, override!.transformChannels!, override?.transformOrigin)
        : composeNodePersistentAndRuntimeMatrix(
            node,
            rawOverrideTransform,
            override?.transformOrigin,
          );
      const ancMatrix = nodeById
        ? computeAncestorChainMatrix(node as DesignNode, nodeById)
        : IDENTITY_MATRIX;
      const fullMatrix = isIdentityMatrix(ancMatrix)
        ? ownMatrix
        : multiplyMatrices(ancMatrix, ownMatrix);
      return {
        svgTransform: matrixToSvgAttribute(fullMatrix),
        hasOverrideTransform: true,
      };
    }
    const runtimeTransform = resolveNodeRuntimeSvgTransform(node, nodeOverrides, overrideIdPrefix);
    if (runtimeTransform) {
      return { svgTransform: runtimeTransform, hasOverrideTransform: true };
    }
  }
  const visualTransform = getNodeVisualTransform(node as DesignNode);
  if (visualTransform) {
    return {
      svgTransform: matrixToSvgAttribute(visualTransform.worldMatrix),
      hasOverrideTransform: false,
    };
  }
  // V2.3: persistent scale / visual offset (own or inherited) renders the FULL affine matrix (keeps shear).
  if (nodeById && hasPersistentTransformInChain(node as DesignNode, nodeById)) {
    return {
      svgTransform: matrixToSvgAttribute(computeNodeWorldMatrix(node as DesignNode, nodeById)),
      hasOverrideTransform: false,
    };
  }
  if (hasPersistentVisualTransform(node)) {
    return { svgTransform: matrixToSvgAttribute(computeNodeStaticMatrix(node)), hasOverrideTransform: false };
  }
  if (node.type !== 'group' && node.rotation) {
    const pivot = resolveNodeStaticTransformPivot(node);
    return {
      svgTransform: `rotate(${node.rotation} ${roundSvgNum(pivot.x)} ${roundSvgNum(pivot.y)})`,
      hasOverrideTransform: false,
    };
  }
  return { svgTransform: undefined, hasOverrideTransform: false };
}

/**
 * Collects effective SVG transforms from ancestor `group` nodes (outermost first).
 * Used so flat SVG Canvas rendering AND `DocumentMaskDefs` apply ancestor group transforms
 * identically and strictly ONCE (never double-transforming group descendants).
 */
export interface AncestorGroupSvgTransformEntry {
  readonly id: string;
  readonly part: 'runtime' | 'tilt';
  readonly transform: string;
}
export function getAncestorGroupSvgTransformEntries(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
  overrideIdPrefix = '',
  stopAtAncestorId?: string,
): AncestorGroupSvgTransformEntry[] {
  if (!node.parentId) return [];
  const chain: DesignNode[] = [];
  const visited = new Set<string>([node.id]);
  let current = nodeById.get(node.parentId);
  while (current && !visited.has(current.id)) {
    if (stopAtAncestorId && current.id === stopAtAncestorId) break;
    visited.add(current.id);
    if (isContainerNode(current)) chain.push(current);
    current = current.parentId ? nodeById.get(current.parentId) : undefined;
  }
  const entries: AncestorGroupSvgTransformEntry[] = [];
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const containerNode = chain[index];
    const scopedId = overrideIdPrefix ? `${overrideIdPrefix}${containerNode.id}` : containerNode.id;
    const runtimeTransform = resolveNodeRuntimeSvgTransform(containerNode, nodeOverrides, overrideIdPrefix);
    if (runtimeTransform) entries.push({ id: scopedId, part: 'runtime', transform: runtimeTransform });
    if (containerNode.type === 'group' && containerNode.surface3d) {
      const tiltTransform = computeCanvasTiltTransformProps(
        containerNode.surface3d,
        containerNode.x + containerNode.width / 2,
        containerNode.y + containerNode.height / 2,
      )?.svgTransform;
      if (tiltTransform) entries.push({ id: scopedId, part: 'tilt', transform: tiltTransform });
    }
  }
  return entries;
}
export function getAncestorGroupSvgTransforms(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
  overrideIdPrefix = '',
  stopAtAncestorId?: string,
): string[] {
  return getAncestorGroupSvgTransformEntries(node,nodeById,nodeOverrides,overrideIdPrefix,stopAtAncestorId)
    .map((entry) => entry.transform);
}

export function hasActiveTransformOverrides(
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
): boolean {
  if (!nodeOverrides) return false;
  for (const override of Object.values(nodeOverrides)) {
    if (typeof override?.transform === 'string' && override.transform.trim().length > 0) {
      return true;
    }
  }
  return false;
}

export { hasActiveNodeOverrides } from '../prototype/overrideResolution';

export function hasActiveVariantOverrides(
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
): boolean {
  if (!nodeOverrides) return false;
  for (const override of Object.values(nodeOverrides)) {
    if (override?.variantSelection && Object.keys(override.variantSelection).length > 0) {
      return true;
    }
  }
  return false;
}

