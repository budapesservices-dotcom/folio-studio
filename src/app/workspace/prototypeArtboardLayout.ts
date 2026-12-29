import type { PrototypeStateDef } from '../../core/document/types';

export type PrototypeArtboardDirection = 'left' | 'right' | 'up' | 'down';

const ARTBOARD_STEP_X = 440;
const ARTBOARD_STEP_Y = 300;
const MAX_POSITION = 100000;

const DIRECTIONS: readonly PrototypeArtboardDirection[] = ['up', 'right', 'down', 'left'];

export interface PrototypeArtboardGridPosition {
  x: number;
  y: number;
}

/** Matches the visual grid; column -1 is reserved for the source Main/Component artboard. */
export function getPrototypeArtboardGridPosition(
  state: Pick<PrototypeStateDef, 'graphPosition'>,
): PrototypeArtboardGridPosition {
  const graphXSlot = state.graphPosition.x / ARTBOARD_STEP_X;
  return {
    x: graphXSlot,
    y: state.graphPosition.y / ARTBOARD_STEP_Y,
  };
}

/** Returns only directions whose immediately adjacent grid cell is empty. */
export function getAvailablePrototypeArtboardDirections(
  states: Readonly<Record<string, PrototypeStateDef>>,
  sourceStateId: string,
): PrototypeArtboardDirection[] {
  const source = states[sourceStateId];
  if (!source) return [];

  const origin = getPrototypeArtboardGridPosition(source);
  const occupied = Object.entries(states)
    .filter(([stateId]) => stateId !== sourceStateId)
    .map(([, state]) => getPrototypeArtboardGridPosition(state));

  const offsets: Record<PrototypeArtboardDirection, PrototypeArtboardGridPosition> = {
    up: { x: 0, y: -1 },
    right: { x: 1, y: 0 },
    down: { x: 0, y: 1 },
    left: { x: -1, y: 0 },
  };

  return DIRECTIONS.filter((direction) => {
    const target = {
      x: origin.x + offsets[direction].x,
      y: origin.y + offsets[direction].y,
    };
    return !occupied.some((position) =>
      Math.abs(position.x - target.x) < 0.01
      && Math.abs(position.y - target.y) < 0.01,
    );
  });
}

/** Screen-space position for a state artboard under the active Canvas shared camera. */
export function getPrototypeArtboardScreenPosition(
  source: { left: number; top: number; width: number; height: number },
  state: Pick<PrototypeStateDef, 'graphPosition'>,
): { left: number; top: number } {
  const graphXSlot = Number.isFinite(state.graphPosition.x)
    ? state.graphPosition.x / ARTBOARD_STEP_X
    : 0;
  const graphYSlot = Number.isFinite(state.graphPosition.y)
    ? state.graphPosition.y / ARTBOARD_STEP_Y
    : 0;
  return {
    left: source.left + graphXSlot * (source.width + 48),
    top: source.top + graphYSlot * (source.height + 48),
  };
}

/**
 * True when a Prototype artboard occupies any part of the source Canvas.
 * Legacy or manually positioned states can partially overlap the source even
 * when their top-left coordinates are not identical. Such a visual duplicate
 * must not intercept the source Canvas's tool hit targets.
 */
export function doesPrototypeArtboardOverlapSourceCanvas(
  source: { left: number; top: number; width: number; height: number },
  artboard: { left: number; top: number; width: number; height: number },
  tolerance = 0.5,
): boolean {
  const safeTolerance = Number.isFinite(tolerance) ? Math.max(0, tolerance) : 0.5;
  return artboard.left < source.left + source.width - safeTolerance
    && artboard.left + artboard.width > source.left + safeTolerance
    && artboard.top < source.top + source.height - safeTolerance
    && artboard.top + artboard.height > source.top + safeTolerance;
}

export function createInitialPrototypeArtboardState(id: string): PrototypeStateDef {
  return {
    id,
    name: 'State 1',
    layer: 'base',
    propertyOverrides: {},
    addedNodeIds: [],
    graphPosition: { x: 0, y: 0 },
  };
}

/**
 * Creates a spatially adjacent state that starts from the exact visual delta of
 * its source artboard. Prototype states remain deltas over the master document;
 * copying the full override map preserves the source artboard without cloning
 * or mutating the canonical document.
 */
export function createAdjacentPrototypeArtboardState(
  states: Readonly<Record<string, PrototypeStateDef>>,
  sourceStateId: string,
  direction: PrototypeArtboardDirection,
  id: string,
): PrototypeStateDef | null {
  const source = states[sourceStateId];
  if (!source) return null;

  const vector = direction === 'left'
    ? { x: -ARTBOARD_STEP_X, y: 0 }
    : direction === 'right'
      ? { x: ARTBOARD_STEP_X, y: 0 }
      : direction === 'up'
        ? { x: 0, y: -ARTBOARD_STEP_Y }
        : { x: 0, y: ARTBOARD_STEP_Y };

  const occupied = Object.values(states);
  let x = source.graphPosition.x + vector.x;
  let y = source.graphPosition.y + vector.y;
  let attempts = 0;
  while (
    occupied.some((state) =>
      Math.abs(state.graphPosition.x - x) < 1
      && Math.abs(state.graphPosition.y - y) < 1,
    )
    && attempts < 1000
  ) {
    x += vector.x;
    y += vector.y;
    attempts += 1;
  }

  if (!Number.isFinite(x) || !Number.isFinite(y)
    || Math.abs(x) > MAX_POSITION || Math.abs(y) > MAX_POSITION) return null;

  return {
    ...source,
    id,
    name: `State ${occupied.length + 1}`,
    layer: 'modifier',
    propertyOverrides: JSON.parse(JSON.stringify(source.propertyOverrides)) as PrototypeStateDef['propertyOverrides'],
    addedNodeIds: [...source.addedNodeIds],
    graphPosition: { x, y },
  };
}


export interface PrototypeArtboardCameraFitOptions {
  source: { left: number; top: number; width: number; height: number };
  prototypeOrigin: { left: number; top: number };
  prototypeGraphPositions: readonly PrototypeArtboardGridPosition[];
  viewport: { x: number; y: number; zoom: number };
  viewportWidth: number;
  viewportHeight: number;
  minZoom: number;
}
export interface PrototypeArtboardCameraFitResult {
  x: number;
  y: number;
  zoom: number;
}

/** Fits source Canvas + all Prototype artboards, including negative X/Y positions. */
export function fitPrototypeArtboardViewport({
  source, prototypeOrigin, prototypeGraphPositions, viewport,
  viewportWidth, viewportHeight, minZoom,
}: PrototypeArtboardCameraFitOptions): PrototypeArtboardCameraFitResult {
  const safeInset = 16;
  const controlBleed = 30;
  const sourceRight = source.left + source.width;
  const prototypeBounds = prototypeGraphPositions.map((position) => {
    const graphXSlot = position.x / ARTBOARD_STEP_X;
    const left = prototypeOrigin.left + graphXSlot * (source.width + 48);
    const top = prototypeOrigin.top + (position.y / ARTBOARD_STEP_Y) * (source.height + 48);
    return {
      left: left - controlBleed,
      top: top - controlBleed,
      right: left + source.width + controlBleed,
      bottom: top + source.height + controlBleed,
    };
  });
  const minLeft = Math.min(source.left - safeInset, ...prototypeBounds.map((b) => b.left));
  const minTop = Math.min(source.top - safeInset, ...prototypeBounds.map((b) => b.top));
  const maxRight = Math.max(sourceRight + safeInset, ...prototypeBounds.map((b) => b.right));
  const maxBottom = Math.max(source.top + source.height + safeInset, ...prototypeBounds.map((b) => b.bottom));
  const requiredWidth = Math.max(1, maxRight - minLeft);
  const requiredHeight = Math.max(1, maxBottom - minTop);
  const availableWidth = Math.max(120, viewportWidth - safeInset * 2);
  const availableHeight = Math.max(120, viewportHeight - safeInset * 2);
  const fitRatio = Math.min(1, availableWidth / requiredWidth, availableHeight / requiredHeight);
  const zoom = Math.max(minZoom, viewport.zoom * fitRatio);
  const ratio = zoom / viewport.zoom;
  const targetSourceLeft = safeInset - (minLeft - source.left) * ratio;
  const targetSourceTop = safeInset - (minTop - source.top) * ratio;
  return {
    x: (viewport.x - source.left) * ratio + targetSourceLeft,
    y: (viewport.y - source.top) * ratio + targetSourceTop,
    zoom,
  };
}
