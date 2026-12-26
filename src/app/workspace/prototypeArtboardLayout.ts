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
    x: graphXSlot < 0 ? graphXSlot - 1 : graphXSlot,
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

  // The canonical Main/Component source artboard is immediately left of State 1.
  occupied.push({ x: -1, y: 0 });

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
