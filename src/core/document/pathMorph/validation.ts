import type { DesignNode, PathNode } from '../types';
import { computeContourPerimeter } from './contourMath';
import {
  MAX_MORPH_CONTOURS,
  MAX_MORPH_POINTS,
  MIN_CONTOUR_PERIMETER,
  encodeAnchors,
  round2,
  type MorphSupportResult,
  type PathMorphMatchOptions,
  type PathMorphPoint,
  type PathMorphSnapshot,
} from './types';

/**
 * Checks whether a single contour's points are finite and non-degenerate.
 */
export function validateContourPoints(
  points: readonly PathMorphPoint[],
  closed: boolean,
): MorphSupportResult {
  const minPoints = closed ? 3 : 2;
  if (points.length < minPoints) {
    return {
      supported: false,
      reason: 'too-few-points',
      message: closed
        ? 'Shape Morph requires a closed contour with at least 3 anchor points.'
        : 'Shape Morph requires an open path with at least 2 anchor points.',
    };
  }
  if (points.length > MAX_MORPH_POINTS) {
    return {
      supported: false,
      reason: 'exceeds-point-budget',
      message: `Shape Morph supports up to ${MAX_MORPH_POINTS} anchor points per contour (found ${points.length}).`,
    };
  }
  for (const pt of points) {
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) {
      return {
        supported: false,
        reason: 'non-finite-values',
        message: 'Contour contains non-finite coordinates.',
      };
    }
    if (pt.hi && (!Number.isFinite(pt.hi[0]) || !Number.isFinite(pt.hi[1]))) {
      return {
        supported: false,
        reason: 'non-finite-values',
        message: 'Contour contains non-finite Bezier handle coordinates.',
      };
    }
    if (pt.ho && (!Number.isFinite(pt.ho[0]) || !Number.isFinite(pt.ho[1]))) {
      return {
        supported: false,
        reason: 'non-finite-values',
        message: 'Contour contains non-finite Bezier handle coordinates.',
      };
    }
  }
  const perimeter = computeContourPerimeter(points, closed);
  if (!Number.isFinite(perimeter) || perimeter < MIN_CONTOUR_PERIMETER) {
    return {
      supported: false,
      reason: 'degenerate-geometry',
      message: 'Contour geometry is collapsed (zero perimeter) and cannot be morphed.',
    };
  }
  return {
    supported: true,
    reason: 'supported',
    message: closed ? 'Supported single closed contour.' : 'Supported open Bezier path.',
  };
}

/**
 * Classifies whether a FOLIO `DesignNode` supports Native Shape Morph.
 */
export function checkNodeMorphSupport(node: DesignNode | null | undefined): MorphSupportResult {
  if (!node) {
    return {
      supported: false,
      reason: 'unsupported-node-type',
      message: 'Select a closed vector shape (Circle, Rectangle, Frame, or closed Path) to enable Shape Morph.',
    };
  }
  if (!Number.isFinite(node.width) || !Number.isFinite(node.height) || node.width <= 0 || node.height <= 0) {
    return {
      supported: false,
      reason: 'degenerate-geometry',
      message: 'Shape must have positive width and height to enable Shape Morph.',
    };
  }

  if (node.type === 'ellipse' || node.type === 'rect' || node.type === 'frame') {
    return {
      supported: true,
      reason: 'supported',
      message: `Supported (${node.type}). Morphing evaluates smoothly while preserving node ID "${node.id}".`,
    };
  }

  if (node.type === 'path') {
    const primaryCheck = validateContourPoints(encodeAnchors(node.points), Boolean(node.closed));
    if (!primaryCheck.supported) return primaryCheck;
    if (node.subpaths && node.subpaths.length > 0) {
      if (node.subpaths.length + 1 > MAX_MORPH_CONTOURS) {
        return {
          supported: false,
          reason: 'exceeds-point-budget',
          message: `Shape Morph supports up to ${MAX_MORPH_CONTOURS} contours per path (found ${node.subpaths.length + 1}).`,
        };
      }
      for (const sp of node.subpaths) {
        const spCheck = validateContourPoints(encodeAnchors(sp.points), Boolean(sp.closed));
        if (!spCheck.supported) return spCheck;
      }
      return {
        supported: true,
        reason: 'supported',
        message: `Supported multi-contour closed path (${node.subpaths.length + 1} contours).`,
      };
    }
    return primaryCheck;
  }

  return {
    supported: false,
    reason: 'unsupported-node-type',
    message: `Shape Morph is not supported for ${node.type} layers. Select a Circle, Rectangle, Frame, or closed Path.`,
  };
}

/**
 * Classifies whether two `PathMorphSnapshot` keyframes can be cleanly morphed
 * (supports both single closed contours and multi-contour compound paths/holes).
 */
export function checkMorphPairCompatibility(
  from: PathMorphSnapshot | null,
  to: PathMorphSnapshot | null,
): MorphSupportResult {
  if (!from || !to) {
    return {
      supported: false,
      reason: 'degenerate-geometry',
      message: 'One or both morph keyframes contain invalid geometry data.',
    };
  }
  const fromCheck = validateContourPoints(from.points, from.closed);
  if (!fromCheck.supported) return fromCheck;
  const toCheck = validateContourPoints(to.points, to.closed);
  if (!toCheck.supported) return toCheck;

  const fromSubpaths = from.subpaths ?? [];
  const toSubpaths = to.subpaths ?? [];
  if (fromSubpaths.length + 1 > MAX_MORPH_CONTOURS || toSubpaths.length + 1 > MAX_MORPH_CONTOURS) {
    return {
      supported: false,
      reason: 'exceeds-point-budget',
      message: `Shape Morph supports up to ${MAX_MORPH_CONTOURS} contours per shape.`,
    };
  }
  for (const sp of fromSubpaths) {
    const spCheck = validateContourPoints(sp.points, sp.closed);
    if (!spCheck.supported) return spCheck;
  }
  for (const sp of toSubpaths) {
    const spCheck = validateContourPoints(sp.points, sp.closed);
    if (!spCheck.supported) return spCheck;
  }

  const isMulti = fromSubpaths.length > 0 || toSubpaths.length > 0;
  const openClosedBridge = from.closed !== to.closed;
  return {
    supported: true,
    reason: 'supported',
    message: openClosedBridge
      ? 'Compatible open/closed morph pair (bridged closure transition).'
      : !from.closed && !to.closed
        ? isMulti
          ? 'Compatible multi-contour open path morph pair.'
          : 'Compatible open path morph pair.'
        : isMulti
          ? 'Compatible multi-contour closed morph pair.'
          : 'Compatible single closed contour morph pair.',
  };
}

/**
 * Backward-compatible path snapshot serializer for `PathNode`.
 */
export function serializePathMorphSnapshot(
  node: Pick<PathNode, 'points' | 'closed' | 'subpaths'> & { width?: number; height?: number },
  options?: { label?: string; morph?: PathMorphMatchOptions },
): string {
  const snapshot: PathMorphSnapshot = {
    v: 1,
    closed: Boolean(node.closed),
    points: encodeAnchors(node.points),
    ...(node.subpaths && node.subpaths.length > 0
      ? {
          subpaths: node.subpaths.map((sp) => ({
            closed: Boolean(sp.closed),
            points: encodeAnchors(sp.points),
          })),
        }
      : {}),
    ...(options?.label ? { label: options.label } : {}),
    ...(typeof node.width === 'number' && Number.isFinite(node.width) && node.width > 0
      ? { w: round2(node.width) }
      : {}),
    ...(typeof node.height === 'number' && Number.isFinite(node.height) && node.height > 0
      ? { h: round2(node.height) }
      : {}),
    ...(options?.morph ? { morph: options.morph } : {}),
  };
  return JSON.stringify(snapshot);
}

/**
 * Updates Phase 2 correspondence options (`matchMode`, `startOffset`, `reverse`) or `label`
 * on an existing serialized `PathMorphSnapshot` string.
 */
export function updateMorphSnapshotOptions(
  snapshotJson: string,
  patch: Partial<PathMorphMatchOptions> & { label?: string },
): string | null {
  const parsed = parsePathMorphSnapshot(snapshotJson);
  if (!parsed) return null;
  const nextMorph: PathMorphMatchOptions = {
    ...(parsed.morph ?? {}),
    ...(patch.matchMode !== undefined ? { matchMode: patch.matchMode } : {}),
    ...(patch.startOffset !== undefined ? { startOffset: Math.trunc(patch.startOffset) } : {}),
    ...(patch.reverse !== undefined ? { reverse: Boolean(patch.reverse) } : {}),
  };
  if (nextMorph.matchMode === 'auto') delete nextMorph.matchMode;
  if (!nextMorph.startOffset) delete nextMorph.startOffset;
  if (!nextMorph.reverse) delete nextMorph.reverse;

  const hasMorph = Object.keys(nextMorph).length > 0;
  const next: PathMorphSnapshot = {
    v: 1,
    closed: parsed.closed,
    points: parsed.points,
    ...(parsed.subpaths && parsed.subpaths.length > 0 ? { subpaths: parsed.subpaths } : {}),
    ...(patch.label !== undefined
      ? patch.label
        ? { label: patch.label }
        : {}
      : parsed.label
        ? { label: parsed.label }
        : {}),
    ...(parsed.w !== undefined ? { w: parsed.w } : {}),
    ...(parsed.h !== undefined ? { h: parsed.h } : {}),
    ...(hasMorph ? { morph: nextMorph } : {}),
  };
  return JSON.stringify(next);
}

function isValidMorphPoint(raw: unknown): raw is PathMorphPoint {
  if (!raw || typeof raw !== 'object') return false;
  const p = raw as Record<string, unknown>;
  if (typeof p.x !== 'number' || !Number.isFinite(p.x)) return false;
  if (typeof p.y !== 'number' || !Number.isFinite(p.y)) return false;
  if (p.pt !== 'c' && p.pt !== 's' && p.pt !== 'y') return false;
  if (p.hi !== undefined) {
    if (!Array.isArray(p.hi) || p.hi.length !== 2 || !Number.isFinite(p.hi[0]) || !Number.isFinite(p.hi[1])) {
      return false;
    }
  }
  if (p.ho !== undefined) {
    if (!Array.isArray(p.ho) || p.ho.length !== 2 || !Number.isFinite(p.ho[0]) || !Number.isFinite(p.ho[1])) {
      return false;
    }
  }
  if (p.cr !== undefined && (typeof p.cr !== 'number' || !Number.isFinite(p.cr) || p.cr < 0)) {
    return false;
  }
  return true;
}

export function parsePathMorphSnapshot(raw: string): PathMorphSnapshot | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 120_000) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.v !== 1 || typeof obj.closed !== 'boolean') return null;
    if (!Array.isArray(obj.points) || obj.points.length === 0 || obj.points.length > 2048) return null;
    if (!obj.points.every(isValidMorphPoint)) return null;
    if (obj.label !== undefined && (typeof obj.label !== 'string' || obj.label.length > 64)) {
      return null;
    }
    if (obj.w !== undefined && (typeof obj.w !== 'number' || !Number.isFinite(obj.w) || obj.w <= 0)) {
      return null;
    }
    if (obj.h !== undefined && (typeof obj.h !== 'number' || !Number.isFinite(obj.h) || obj.h <= 0)) {
      return null;
    }
    if (obj.morph !== undefined) {
      if (!obj.morph || typeof obj.morph !== 'object') return null;
      const m = obj.morph as Record<string, unknown>;
      if (m.matchMode !== undefined && m.matchMode !== 'auto' && m.matchMode !== 'index') {
        return null;
      }
      if (
        m.startOffset !== undefined &&
        (typeof m.startOffset !== 'number' || !Number.isFinite(m.startOffset) || Math.abs(m.startOffset) > 2048)
      ) {
        return null;
      }
      if (m.reverse !== undefined && typeof m.reverse !== 'boolean') {
        return null;
      }
    }
    if (obj.subpaths !== undefined) {
      if (!Array.isArray(obj.subpaths) || obj.subpaths.length > 64) return null;
      for (const sp of obj.subpaths) {
        if (!sp || typeof sp !== 'object') return null;
        const spObj = sp as Record<string, unknown>;
        if (typeof spObj.closed !== 'boolean' || !Array.isArray(spObj.points) || spObj.points.length === 0) {
          return null;
        }
        if (!spObj.points.every(isValidMorphPoint)) return null;
      }
    }
    return obj as unknown as PathMorphSnapshot;
  } catch {
    return null;
  }
}

export function isValidPathMorphSnapshot(raw: unknown): raw is string {
  return typeof raw === 'string' && parsePathMorphSnapshot(raw) !== null;
}
