import { describe, expect, it } from 'vitest';
import type { PrototypeStateDef } from '../src/core/document/types';
import {
  createAdjacentPrototypeArtboardState,
  createInitialPrototypeArtboardState,
  doesPrototypeArtboardOverlapSourceCanvas,
  getAvailablePrototypeArtboardDirections,
  fitPrototypeArtboardViewport,
  getPrototypeArtboardScreenPosition,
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
    ['same bounds', { left: 100, top: 100, width: 400, height: 300 }, true],
    ['legacy partial offset', { left: 140, top: 140, width: 400, height: 300 }, true],
    ['overlap on one axis only', { left: 140, top: 410, width: 400, height: 300 }, false],
    ['touching horizontal edge', { left: 500, top: 100, width: 400, height: 300 }, false],
    ['separated with intended gutter', { left: 548, top: 100, width: 400, height: 300 }, false],
  ] as const)('detects source Canvas overlap for %s', (_label, artboard, expected) => {
    expect(doesPrototypeArtboardOverlapSourceCanvas(
      { left: 100, top: 100, width: 400, height: 300 },
      artboard,
    )).toBe(expected);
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

  it('keeps all four adjacent directions available around the source-mirroring first artboard', () => {
    const states = { initial: state('initial', 0, 0) };
    expect(getAvailablePrototypeArtboardDirections(states, 'initial')).toEqual(['up', 'right', 'down', 'left']);
  });

  it('does not create an artboard when the source does not exist', () => {
    expect(createAdjacentPrototypeArtboardState({}, 'missing', 'right', 'next')).toBeNull();
  });
});


describe('Prototype artboard shared-camera positions', () => {
  const source = { left: 100, top: 40, width: 400, height: 300 };

  it('places the first artboard directly over its Main/Component source', () => {
    expect(getPrototypeArtboardScreenPosition(source, state('initial', 0, 0))).toEqual({
      left: 100, top: 40,
    });
  });

  it('places adjacent states at one artboard plus a 48px gap in each direction', () => {
    expect(getPrototypeArtboardScreenPosition(source, state('right', 440, 0))).toEqual({
      left: 548, top: 40,
    });
    expect(getPrototypeArtboardScreenPosition(source, state('left', -440, 0))).toEqual({
      left: -348, top: 40,
    });
    expect(getPrototypeArtboardScreenPosition(source, state('down', 0, 300))).toEqual({
      left: 100, top: 388,
    });
    expect(getPrototypeArtboardScreenPosition(source, state('up', 0, -300))).toEqual({
      left: 100, top: -308,
    });
  });
});

describe('Prototype artboard camera fit', () => {
  it('fits source and artboards above, right, below, and left in the visible workspace', () => {
    const viewport = { x: 100, y: 80, zoom: 1 };
    const source = { left: 220, top: 160, width: 440, height: 300 };
    const origin = { left: 220, top: 160 };
    const positions = [{ x: 0, y: 0 }, { x: 440, y: 0 }, { x: 0, y: 300 }, { x: -440, y: -300 }];
    const viewportWidth = 960;
    const viewportHeight = 640;
    const fit = fitPrototypeArtboardViewport({
      source, prototypeOrigin: origin, prototypeGraphPositions: positions,
      viewport, viewportWidth, viewportHeight, minZoom: 0.1,
    });
    const ratio = fit.zoom / viewport.zoom;
    const tx = (value: number) => (value - viewport.x) * ratio + fit.x;
    const ty = (value: number) => (value - viewport.y) * ratio + fit.y;
    const prototypeRects = positions.map((position) => {
      const graphXSlot = position.x / 440;
      const left = origin.left + graphXSlot * (source.width + 48);
      const top = origin.top + (position.y / 300) * (source.height + 48);
      return { left: left - 30, top: top - 30, right: left + source.width + 30, bottom: top + source.height + 30 };
    });
    const rects = [
      { left: source.left - 16, top: source.top - 16, right: source.left + source.width + 16, bottom: source.top + source.height + 16 },
      ...prototypeRects,
    ];
    const fitted = {
      left: Math.min(...rects.map((r) => tx(r.left))),
      top: Math.min(...rects.map((r) => ty(r.top))),
      right: Math.max(...rects.map((r) => tx(r.right))),
      bottom: Math.max(...rects.map((r) => ty(r.bottom))),
    };
    expect(fit.zoom).toBeLessThan(viewport.zoom);
    expect(fitted.left).toBeGreaterThanOrEqual(15.99);
    expect(fitted.top).toBeGreaterThanOrEqual(15.99);
    expect(fitted.right).toBeLessThanOrEqual(viewportWidth - 16 + 0.01);
    expect(fitted.bottom).toBeLessThanOrEqual(viewportHeight - 16 + 0.01);
  });
});
