import type { VectorAnchorPoint, VectorSubpath } from '../types';

export const MAX_MORPH_POINTS = 256;
export const MAX_MORPH_CONTOURS = 32;
export const MAX_PREPARED_MORPH_CACHE = 128;

export const KAPPA = 0.5522847498307936;
export const MIN_CONTOUR_PERIMETER = 0.5;

export const STRIDE = 7;
export const FLAG_HI = 1;
export const FLAG_HO = 2;
export const FLAG_CR = 4;

export interface PathMorphPoint {
  x: number;
  y: number;
  hi?: [number, number];
  ho?: [number, number];
  pt: 'c' | 's' | 'y';
  cr?: number;
}

export interface PathMorphSubpath {
  points: PathMorphPoint[];
  closed: boolean;
}

export type MorphMatchMode = 'auto' | 'index';

export interface PathMorphMatchOptions {
  /** 'auto' aligns winding + cyclic start anchor; 'index' preserves exact vertex index order. */
  matchMode?: MorphMatchMode;
  /** Manual cyclic start-anchor offset applied to this target keyframe. */
  startOffset?: number;
  /** Manual contour direction reversal applied to this target keyframe. */
  reverse?: boolean;
}

export interface PathMorphSnapshot {
  v: 1;
  closed: boolean;
  points: PathMorphPoint[];
  subpaths?: PathMorphSubpath[];
  /** Human-readable shape/state label (e.g. 'Circle', 'Rounded Square', 'Triangle'). */
  label?: string;
  /** Reference local bounding width when captured. */
  w?: number;
  /** Reference local bounding height when captured. */
  h?: number;
  /** Optional correspondence controls for Phase 2 manual twist/direction fixes. */
  morph?: PathMorphMatchOptions;
}

export type MorphTopologyReason =
  | 'supported'
  | 'unsupported-node-type'
  | 'open-path'
  | 'multi-contour'
  | 'too-few-points'
  | 'degenerate-geometry'
  | 'non-finite-values'
  | 'exceeds-point-budget';

export interface MorphSupportResult {
  supported: boolean;
  reason: MorphTopologyReason;
  message: string;
}

export type MorphShapePresetId =
  | 'circle'
  | 'rounded-rect'
  | 'square'
  | 'triangle'
  | 'arrow'
  | 'pentagon'
  | 'hexagon'
  | 'star';

export interface MorphShapePresetDescriptor {
  id: MorphShapePresetId;
  label: string;
  shortLabel: string;
}

export const MORPH_SHAPE_PRESETS: readonly MorphShapePresetDescriptor[] = [
  { id: 'circle', label: 'Circle', shortLabel: 'Circle' },
  { id: 'rounded-rect', label: 'Rounded Square', shortLabel: 'Rounded' },
  { id: 'square', label: 'Square', shortLabel: 'Square' },
  { id: 'triangle', label: 'Triangle', shortLabel: 'Triangle' },
  { id: 'arrow', label: 'Arrow', shortLabel: 'Arrow' },
  { id: 'pentagon', label: 'Pentagon', shortLabel: 'Pentagon' },
  { id: 'hexagon', label: 'Hexagon', shortLabel: 'Hexagon' },
  { id: 'star', label: '5-Point Star', shortLabel: 'Star' },
];

export interface MorphCacheStats {
  size: number;
  maxSize: number;
  hits: number;
  misses: number;
}

/**
 * Pre-normalized contour pair stored as flat `Float64Array` buffers for
 * zero-allocation, zero-JSON-parse per-frame playback evaluation.
 *
 * Buffer layout per anchor `i` (stride = 7):
 *   [i*7 + 0] = x
 *   [i*7 + 1] = y
 *   [i*7 + 2] = handleIn.x
 *   [i*7 + 3] = handleIn.y
 *   [i*7 + 4] = handleOut.x
 *   [i*7 + 5] = handleOut.y
 *   [i*7 + 6] = cornerRadius
 */
export interface PreparedMorphContourPair {
  /** Source PathNode subpath index this contour was matched from; null means a newly emerging contour. */
  sourceSubpathIndex?: number | null;
  /** Target snapshot subpath index this contour was matched to; null means a disappearing contour. */
  targetSubpathIndex?: number | null;
  pointCount: number;
  closed: boolean;
  cyclicShift: number;
  reversed: boolean;
  flags: Uint8Array;
  fromTypes: ReadonlyArray<'c' | 's' | 'y'>;
  toTypes: ReadonlyArray<'c' | 's' | 'y'>;
  fromBuf: Float64Array;
  toBuf: Float64Array;
  fromPoints: readonly PathMorphPoint[];
  toPoints: readonly PathMorphPoint[];
}

export interface EvaluatedMorphGeometry {
  points: VectorAnchorPoint[];
  closed: boolean;
  subpaths?: VectorSubpath[];
  /** True only when the evaluated main contour still maps one-to-one onto source anchors. */
  preservePointIds?: boolean;
  /** For raw target endpoints, maps each target anchor index back to its source anchor index. */
  pointSourceIndices?: readonly number[];
  /** Transient source-contour correspondence used to preserve stable PathNode anchor IDs. */
  subpathSourceIndices?: readonly (number | null)[];
  /** Optional per-target-subpath anchor correspondence; null means topology cannot be preserved. */
  subpathPointSourceIndices?: readonly (readonly number[] | null)[];
}

export type MorphTopologyTransition =
  | 'closed-to-closed'
  | 'open-to-open'
  | 'open-to-closed'
  | 'closed-to-open';

export interface PreparedMorphPair {
  compatible: boolean;
  reason: MorphTopologyReason;
  message: string;
  /** Deterministic topology transition mode applied to this morph pair. */
  topologyTransition?: MorphTopologyTransition;
  pointCount: number;
  closed: boolean;
  /** Optimal cyclic shift applied to `to` contour during preparation. */
  cyclicShift: number;
  /** Whether `to` contour direction was reversed during preparation. */
  reversed: boolean;
  /** Bitmask flags per point: bit 0 = hasHi, bit 1 = hasHo, bit 2 = hasCr. */
  flags: Uint8Array;
  fromTypes: ReadonlyArray<'c' | 's' | 'y'>;
  toTypes: ReadonlyArray<'c' | 's' | 'y'>;
  fromBuf: Float64Array;
  toBuf: Float64Array;
  /** Matched subpath / hole contour pairs (Phase 3 multi-contour morph). */
  subpathPairs?: readonly PreparedMorphContourPair[];
  fromSnapshot: PathMorphSnapshot;
  toSnapshot: PathMorphSnapshot;
}

export function round2(n: number): number {
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

export function encodePointType(pt: VectorAnchorPoint['pointType']): 'c' | 's' | 'y' {
  if (pt === 'smooth') return 's';
  if (pt === 'symmetric') return 'y';
  return 'c';
}

export function decodePointType(pt: 'c' | 's' | 'y'): VectorAnchorPoint['pointType'] {
  if (pt === 's') return 'smooth';
  if (pt === 'y') return 'symmetric';
  return 'corner';
}

export function encodeAnchors(anchors: readonly VectorAnchorPoint[]): PathMorphPoint[] {
  return anchors.map((pt) => {
    const out: PathMorphPoint = {
      x: round2(pt.x),
      y: round2(pt.y),
      pt: encodePointType(pt.pointType),
    };
    if (pt.handleIn) {
      out.hi = [round2(pt.handleIn.x), round2(pt.handleIn.y)];
    }
    if (pt.handleOut) {
      out.ho = [round2(pt.handleOut.x), round2(pt.handleOut.y)];
    }
    if (typeof pt.cornerRadius === 'number' && Number.isFinite(pt.cornerRadius) && pt.cornerRadius > 0) {
      out.cr = round2(pt.cornerRadius);
    }
    return out;
  });
}

export function decodeAnchors(
  points: readonly PathMorphPoint[],
  templateAnchors?: readonly VectorAnchorPoint[],
  idPrefix = 'morph',
): VectorAnchorPoint[] {
  return points.map((pt, index) => {
    const template = templateAnchors?.[index];
    const out: VectorAnchorPoint = {
      id: template?.id ?? `${idPrefix}-${index}`,
      x: round2(pt.x),
      y: round2(pt.y),
      pointType: decodePointType(pt.pt),
    };
    if (pt.hi) {
      out.handleIn = { x: round2(pt.hi[0]), y: round2(pt.hi[1]) };
    }
    if (pt.ho) {
      out.handleOut = { x: round2(pt.ho[0]), y: round2(pt.ho[1]) };
    }
    if (typeof pt.cr === 'number' && Number.isFinite(pt.cr) && pt.cr > 0.01) {
      out.cornerRadius = round2(pt.cr);
    }
    return out;
  });
}
