import { describe, expect, it } from 'vitest';
import type { DesignNode, FolioDocument, PrototypeStateDef } from '../src/core/document/types';
import {
  createPrototypeScopeAnimationTracks,
  samplePrototypeScopeAnimationTracks,
} from '../src/engines/prototype/scopeTransitionAnimation';

function node(): DesignNode {
  return {
    id: 'drawer',
    type: 'rect',
    x: 10,
    y: 20,
    width: 100,
    height: 80,
    rotation: 0,
    opacity: 1,
    transformOrigin: 'center',
    style: { fill: '#000000', stroke: '#ffffff', strokeWidth: 1 },
  } as unknown as DesignNode;
}

function state(id: string, propertyOverrides: Record<string, Record<string, unknown>>): PrototypeStateDef {
  return {
    id,
    name: id,
    layer: 'base',
    propertyOverrides,
    addedNodeIds: [],
    graphPosition: { x: 0, y: 0 },
  };
}

describe('Prototype Scope imperative transition samples', () => {
  it('builds numeric movement, resize and rotation tracks relative to the master node', () => {
    const document = { id: 'doc', width: 400, height: 300, nodes: [node()] } as FolioDocument;
    const tracks = createPrototypeScopeAnimationTracks(
      document,
      state('closed', {}),
      state('open', {
        drawer: { x: 40, y: 35, width: 150, height: 100, rotation: 20 },
      }),
    );
    expect(tracks).toHaveLength(1);
    const sample = samplePrototypeScopeAnimationTracks(tracks, 0.5, 0.5).drawer;
    expect(sample.transformChannels?.translateX).toBeCloseTo(27.5);
    expect(sample.transformChannels?.translateY).toBeCloseTo(12.5);
    expect(sample.transformChannels?.rotate).toBeCloseTo(10);
    expect(sample.transformChannels?.scaleX).toBeCloseTo(1.25);
    expect(sample.transformChannels?.scaleY).toBeCloseTo(1.125);
  });

  it('interpolates opacity and color while leaving discrete visibility/text to the state commit', () => {
    const document = { id: 'doc', width: 400, height: 300, nodes: [node()] } as FolioDocument;
    const tracks = createPrototypeScopeAnimationTracks(
      document,
      state('closed', {}),
      state('open', {
        drawer: { opacity: 0.2, fill: '#ff0000', stroke: '#00ff00', visible: true, text: 'Open' },
      }),
    );
    const sample = samplePrototypeScopeAnimationTracks(tracks, 0.5, 0.5).drawer;
    expect(sample.opacity).toBeCloseTo(0.6);
    expect(sample.fill).toBe('#800000');
    expect(sample.stroke).toBe('#80ff80');
    expect(sample.visible).toBeUndefined();
    expect(sample.text).toBeUndefined();
  });

  it('does not allocate override entries for unchanged nodes', () => {
    const a = node();
    const b = { ...node(), id: 'untouched', x: 200 };
    const document = { id: 'doc', width: 400, height: 300, nodes: [a, b] } as FolioDocument;
    const tracks = createPrototypeScopeAnimationTracks(
      document,
      state('closed', {}),
      state('open', { drawer: { opacity: 0.5 } }),
    );
    expect(tracks.map((track) => track.nodeId)).toEqual(['drawer']);
  });
});


describe('Prototype Scope multi-node active item animation', () => {
  it('animates the old and new active items in the same sampled frame', () => {
    const home = { ...node(), id: 'nav-home' };
    const search = { ...node(), id: 'nav-search' };
    const document = { id: 'doc', width: 400, height: 300, nodes: [home, search] } as FolioDocument;
    const from = state('home', {
      'nav-home': { visualOffset: { x: 0, y: -8 }, fill: '#ff0000' },
      'nav-search': { visualOffset: { x: 0, y: 0 }, fill: '#000000' },
    });
    const to = state('search', {
      'nav-home': { visualOffset: { x: 0, y: 0 }, fill: '#000000' },
      'nav-search': { visualOffset: { x: 0, y: -8 }, fill: '#ff0000' },
    });
    const tracks = createPrototypeScopeAnimationTracks(document, from, to);
    expect(tracks.map((track) => track.nodeId).sort()).toEqual(['nav-home', 'nav-search']);
    const sample = samplePrototypeScopeAnimationTracks(tracks, 0.5, 0.5);
    expect(sample['nav-home'].transformChannels?.translateY).toBeCloseTo(-4);
    expect(sample['nav-search'].transformChannels?.translateY).toBeCloseTo(-4);
    expect(sample['nav-home'].fill).toBe('#800000');
    expect(sample['nav-search'].fill).toBe('#800000');
  });
});
