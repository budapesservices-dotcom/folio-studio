import type { PrototypeStateDef } from '../../core/document/types';

export type PrototypeArtboardDirection = 'left' | 'right' | 'up' | 'down';

const ARTBOARD_STEP_X = 440;
const ARTBOARD_STEP_Y = 300;
const MAX_POSITION = 100000;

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
