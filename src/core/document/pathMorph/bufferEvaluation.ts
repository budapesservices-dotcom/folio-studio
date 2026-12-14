import type { VectorAnchorPoint } from '../types';
import {
  FLAG_CR,
  FLAG_HI,
  FLAG_HO,
  STRIDE,
  decodePointType,
  round2,
  type PathMorphPoint,
} from './types';

export function lerpContourBuffersToAnchors(
  fromBuf: Float64Array,
  toBuf: Float64Array,
  flags: Uint8Array,
  fromTypes: ReadonlyArray<'c' | 's' | 'y'>,
  toTypes: ReadonlyArray<'c' | 's' | 'y'>,
  pointCount: number,
  t: number,
  templateAnchors?: readonly VectorAnchorPoint[],
  idPrefix = 'morph',
): VectorAnchorPoint[] {
  const useToType = t >= 0.5;
  const out: VectorAnchorPoint[] = new Array(pointCount);
  for (let i = 0; i < pointCount; i += 1) {
    const base = i * STRIDE;
    const f = flags[i];
    const template = templateAnchors?.[i];
    const pt: VectorAnchorPoint = {
      id: template?.id ?? `${idPrefix}-${i}`,
      x: round2(fromBuf[base] + (toBuf[base] - fromBuf[base]) * t),
      y: round2(fromBuf[base + 1] + (toBuf[base + 1] - fromBuf[base + 1]) * t),
      pointType: decodePointType(useToType ? toTypes[i] : fromTypes[i]),
    };
    if (f & FLAG_HI) {
      pt.handleIn = {
        x: round2(fromBuf[base + 2] + (toBuf[base + 2] - fromBuf[base + 2]) * t),
        y: round2(fromBuf[base + 3] + (toBuf[base + 3] - fromBuf[base + 3]) * t),
      };
    }
    if (f & FLAG_HO) {
      pt.handleOut = {
        x: round2(fromBuf[base + 4] + (toBuf[base + 4] - fromBuf[base + 4]) * t),
        y: round2(fromBuf[base + 5] + (toBuf[base + 5] - fromBuf[base + 5]) * t),
      };
    }
    if (f & FLAG_CR) {
      const cr = Math.max(0, round2(fromBuf[base + 6] + (toBuf[base + 6] - fromBuf[base + 6]) * t));
      if (cr > 0.01) pt.cornerRadius = cr;
    }
    out[i] = pt;
  }
  return out;
}

export function lerpContourBuffersToMorphPoints(
  fromBuf: Float64Array,
  toBuf: Float64Array,
  flags: Uint8Array,
  fromTypes: ReadonlyArray<'c' | 's' | 'y'>,
  toTypes: ReadonlyArray<'c' | 's' | 'y'>,
  pointCount: number,
  t: number,
): PathMorphPoint[] {
  const useToType = t >= 0.5;
  const points: PathMorphPoint[] = new Array(pointCount);
  for (let i = 0; i < pointCount; i += 1) {
    const base = i * STRIDE;
    const f = flags[i];
    const point: PathMorphPoint = {
      x: round2(fromBuf[base] + (toBuf[base] - fromBuf[base]) * t),
      y: round2(fromBuf[base + 1] + (toBuf[base + 1] - fromBuf[base + 1]) * t),
      pt: useToType ? toTypes[i] : fromTypes[i],
    };
    if (f & FLAG_HI) {
      point.hi = [
        round2(fromBuf[base + 2] + (toBuf[base + 2] - fromBuf[base + 2]) * t),
        round2(fromBuf[base + 3] + (toBuf[base + 3] - fromBuf[base + 3]) * t),
      ];
    }
    if (f & FLAG_HO) {
      point.ho = [
        round2(fromBuf[base + 4] + (toBuf[base + 4] - fromBuf[base + 4]) * t),
        round2(fromBuf[base + 5] + (toBuf[base + 5] - fromBuf[base + 5]) * t),
      ];
    }
    if (f & FLAG_CR) {
      const cr = Math.max(0, round2(fromBuf[base + 6] + (toBuf[base + 6] - fromBuf[base + 6]) * t));
      if (cr > 0.01) point.cr = cr;
    }
    points[i] = point;
  }
  return points;
}
