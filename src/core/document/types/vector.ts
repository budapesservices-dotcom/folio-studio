export interface VectorPointHandle {
  x: number;
  y: number;
}

export type VectorPointType = 'corner' | 'smooth' | 'symmetric';

export interface VectorAnchorPoint {
  id: string;
  /** Local X coordinate relative to the PathNode's x origin. */
  x: number;
  /** Local Y coordinate relative to the PathNode's y origin. */
  y: number;
  /** Incoming cubic Bezier control handle in local coordinates. */
  handleIn?: VectorPointHandle;
  /** Outgoing cubic Bezier control handle in local coordinates. */
  handleOut?: VectorPointHandle;
  pointType: VectorPointType;
  /** Optional per-vertex corner rounding radius (px) applied non-destructively to corner vertices. */
  cornerRadius?: number;
}

export interface VectorSubpath {
  points: VectorAnchorPoint[];
  closed: boolean;
}

export type VectorPathKind =
  | 'pen'
  | 'curvature'
  | 'pencil'
  | 'line'
  | 'arrow'
  | 'triangle'
  | 'polygon'
  | 'star'
  | 'boolean'
  | 'outline';

export type VectorShapeMeta =
  | { kind: 'triangle' }
  | { kind: 'polygon'; sides: number }
  | { kind: 'star'; spikes: number; innerRatio: number };
