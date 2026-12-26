import { describe, expect, it } from 'vitest';
import type { PrototypeStateDef } from '../src/core/document/types';
import {
  createAdjacentPrototypeArtboardState,
  createInitialPrototypeArtboardState,
  getAvailablePrototypeArtboardDirections,
} from '../src/app/workspace/prototypeArtboardLayout';

function state(id: string, x = 0, y = 0): PrototypeStateDef {
  return {
    id,
    name: id,
    layer: id === 'base' ? 'base' : 'modifier',
    propertyOverrides: {},
    addedNodeIds: [],
    graphPosition: { x, y },
  };
}

describe('Prototype artboard layout', () => {
  it('creates the first artboard as an unmodified mirror of the master', () => {
    expect(createInitialPrototypeArtboardState('first')).toEqual({
      id: 'first',
      name: 'State 1',
      layer: 'base',
      propertyOverrides: {},
      addedNodeIds: [],
      graphPosition: { x: 0, y: 0 },
    });
  });

  it.each([
    ['left', -440, 0],
    ['right', 440, 0],
    ['up', 0, -300],
    ['down', 0, 300],
  ] as const)('places a new artboard %s of its source', (direction, x, y) => {
    const source = state('source', 20, 40);
    const next = createAdjacentPrototypeArtboardState(
      { source: source },
      'source',
      direction,
      'next',
    );

    expect(next?.graphPosition).toEqual({ x: 20 + x, y: 40 + y });
    expect(next?.layer).toBe('modifier');
  });

  it('copies the latest visual overrides and added nodes without sharing mutable data', () => {
    const source: PrototypeStateDef = {
      ...state('source', 10, 20),
      propertyOverrides: {
        heading: { text: 'Latest design', x: 112, y: 26, style: { fontSize: 28 } },
      },
      addedNodeIds: ['badge-node'],
      activeTargetNodeId: 'heading',
      linkedClipId: 'motion-clip',
    };

    const next = createAdjacentPrototypeArtboardState({ source }, 'source', 'right', 'next');

    expect(next).toMatchObject({
      name: 'State 2',
      layer: 'modifier',
      propertyOverrides: source.propertyOverrides,
      addedNodeIds: ['badge-node'],
      activeTargetNodeId: 'heading',
      linkedClipId: 'motion-clip',
      graphPosition: { x: 450, y: 20 },
    });
    expect(next?.propertyOverrides).not.toBe(source.propertyOverrides);
    expect(next?.propertyOverrides.heading).not.toBe(source.propertyOverrides.heading);
    expect(next?.propertyOverrides.heading.style).not.toBe(source.propertyOverrides.heading.style);
  });

  it('skips an occupied neighboring position while preserving the selected direction', () => {
    const states = {
      source: state('source', 0, 0),
      occupied: state('occupied', 440, 0),
    };
    const next = createAdjacentPrototypeArtboardState(states, 'source', 'right', 'next');

    expect(next?.graphPosition).toEqual({ x: 880, y: 0 });
  });

  it('shows three controls on each side of a vertical prototype pair', () => {
    const states = {
      upper: state('upper', 440, 0),
      lower: state('lower', 440, 300),
    };

    expect(getAvailablePrototypeArtboardDirections(states, 'upper')).toEqual(['up', 'right', 'left']);
    expect(getAvailablePrototypeArtboardDirections(states, 'lower')).toEqual(['right', 'down', 'left']);
  });

  it('shows three controls on each side of a horizontal prototype pair', () => {
    const states = {
      left: state('left', 440, 0),
      right: state('right', 880, 0),
    };

    expect(getAvailablePrototypeArtboardDirections(states, 'left')).toEqual(['up', 'down', 'left']);
    expect(getAvailablePrototypeArtboardDirections(states, 'right')).toEqual(['up', 'right', 'down']);
  });

  it('hides the control that faces the canonical Main/Component source canvas', () => {
    const states = { initial: state('initial', 0, 0) };
    expect(getAvailablePrototypeArtboardDirections(states, 'initial')).toEqual(['up', 'right', 'down']);
  });

  it('does not create an artboard when the source does not exist', () => {
    expect(createAdjacentPrototypeArtboardState({}, 'missing', 'right', 'next')).toBeNull();
  });
});
