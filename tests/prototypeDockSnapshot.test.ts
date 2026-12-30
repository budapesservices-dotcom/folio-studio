import type { FolioDocument, PrototypeStateDef } from '../src/core/document/types';
import { describe, expect, it } from 'vitest';
import { estimatePrototypeDockSnapshotBytes, trimPrototypeDockSnapshotCache } from '../src/app/workspace/prototypeDockSnapshot';
import {
  classifyPrototypeDockSnapshot,
  createPrototypeDockSnapshotCacheKey,
  getPrototypeDockSnapshotGeometry,
  getPrototypeDockStateFocusBounds,
} from '../src/app/workspace/prototypeDockSnapshot';

describe('Prototype Dock fixed-frame snapshot geometry', () => {
  it('classifies normal, tall-page, and wide-thin-strip canvases', () => {
    expect(classifyPrototypeDockSnapshot(160, 44, 900)).toBe('normal');
    expect(classifyPrototypeDockSnapshot(1440, 4000, 900)).toBe('tall-page');
    expect(classifyPrototypeDockSnapshot(1440, 64, 900)).toBe('wide-thin-strip');
  });

  it('does not stretch a normal snapshot and preserves its source viewBox', () => {
    const geometry = getPrototypeDockSnapshotGeometry({ width: 320, height: 400, viewportHeight: 900 });
    expect(geometry).toEqual({
      mode: 'normal',
      viewBox: { x: 0, y: 0, width: 320, height: 400 },
      fadeBottom: false,
      letterboxGrid: false,
    });
  });

  it('crops tall pages to one viewport and marks the continuation edge', () => {
    const geometry = getPrototypeDockSnapshotGeometry({ width: 1440, height: 4000, viewportHeight: 800 });
    expect(geometry.mode).toBe('tall-page');
    expect(geometry.viewBox).toEqual({ x: 0, y: 0, width: 1440, height: 800 });
    expect(geometry.fadeBottom).toBe(true);
  });

  it('moves a tall-page snapshot toward the changed node bounds when supplied', () => {
    const geometry = getPrototypeDockSnapshotGeometry({
      width: 390,
      height: 3200,
      viewportHeight: 800,
      focusBounds: { x: 12, y: 1700, width: 300, height: 180 },
    });
    expect(geometry.viewBox.y).toBe(1390);
    expect(geometry.viewBox.height).toBe(800);
  });

  it('uses effective overridden geometry for diff-aware tall-page focus bounds', () => {
    const document = {
      nodes: [{ id: 'cta', x: 16, y: 120, width: 100, height: 40 }],
    } as unknown as FolioDocument;
    const state = {
      propertyOverrides: {
        cta: { x: 210, y: 1720, width: 140, height: 56 },
      },
    } as unknown as PrototypeStateDef;

    expect(getPrototypeDockStateFocusBounds(document, state)).toEqual({
      x: 210,
      y: 1720,
      width: 140,
      height: 56,
    });
  });

  it('uses full-width composition for thin strips and exposes a subtle grid cue', () => {
    const geometry = getPrototypeDockSnapshotGeometry({ width: 1200, height: 48, viewportHeight: 800 });
    expect(geometry.mode).toBe('wide-thin-strip');
    expect(geometry.viewBox).toEqual({ x: 0, y: 0, width: 1200, height: 48 });
    expect(geometry.letterboxGrid).toBe(true);
  });

  it('changes snapshot cache identity when AST revision or viewport changes', () => {
    const first = createPrototypeDockSnapshotCacheKey('page:home', 'hover', { revision: 1 }, 800);
    expect(createPrototypeDockSnapshotCacheKey('page:home', 'hover', { revision: 2 }, 800)).not.toBe(first);
    expect(createPrototypeDockSnapshotCacheKey('page:home', 'hover', { revision: 1 }, 900)).not.toBe(first);
  });
});


describe('Prototype Dock snapshot cache budget', () => {
  const entry = (dataUrl: string, artboardDataUrl = '') => ({
    cacheKey: dataUrl, dataUrl, artboardDataUrl, mode: 'normal' as const,
  });
  it('evicts least-recently-used entries when the count limit is reached', () => {
    const records = { first: entry('a'), second: entry('b'), third: entry('c') };
    expect(Object.keys(trimPrototypeDockSnapshotCache(records, { maxEntries: 2, maxBytes: 10000 }))).toEqual(['second', 'third']);
  });
  it('accounts for both SVG strings using UTF-8 byte length and evicts to the byte budget', () => {
    const large = entry('é'.repeat(900));
    const small = entry('svg');
    expect(estimatePrototypeDockSnapshotBytes(large)).toBeGreaterThan(1000);
    const trimmed = trimPrototypeDockSnapshotCache({ large, small }, { maxEntries: 8, maxBytes: 1200 });
    expect(trimmed).toEqual({ small });
  });
  it('drops one snapshot that exceeds the entire cache budget rather than retaining unbounded memory', () => {
    expect(trimPrototypeDockSnapshotCache({ huge: entry('x'.repeat(5000)) }, { maxEntries: 4, maxBytes: 1024 })).toEqual({});
  });
});
