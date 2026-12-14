import { describe, expect, it } from 'vitest';
import * as pathMorph from '../src/core/document/pathMorph';
import { createInitialProject } from '../src/core/document/factory';

const RAW_MORPH_FILES = import.meta.glob<string>(
  '../src/core/document/{pathMorph.ts,pathMorph/*.ts}',
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

const EXPECTED_SUBMODULES = [
  'types.ts',
  'contourMath.ts',
  'validation.ts',
  'presetsAndExtraction.ts',
  'prepareAndCache.ts',
  'bufferEvaluation.ts',
  'preparedEvaluation.ts',
  'evaluation.ts',
] as const;

describe('core/document/pathMorph modularization', () => {
  it('keeps pathMorph.ts as a compact barrel and bounds every submodule', () => {
    const entry = RAW_MORPH_FILES['../src/core/document/pathMorph.ts'];
    expect(entry).toBeTypeOf('string');
    expect(entry.split('\n').length).toBeLessThan(100);

    for (const file of EXPECTED_SUBMODULES) {
      const content = RAW_MORPH_FILES[`../src/core/document/pathMorph/${file}`];
      expect(content, `Expected submodule src/core/document/pathMorph/${file}`).toBeTypeOf('string');
      expect(content.split('\n').length, `${file} should stay bounded`).toBeLessThan(530);
    }
  });

  it('keeps all pathMorph submodules framework-independent and strictly acyclic', () => {
    const graph = new Map<string, string[]>();

    for (const file of EXPECTED_SUBMODULES) {
      const content = RAW_MORPH_FILES[`../src/core/document/pathMorph/${file}`];
      expect(content, `${file} must not import preact or react`).not.toMatch(
        /from\s+['"](?:preact|react)(?:\/[^'"]*)?['"]/,
      );
      expect(content, `${file} must not import app/ or engines/`).not.toMatch(
        /from\s+['"][^'"]*(?:app|engines)\//,
      );
      expect(content, `${file} must not import the barrel`).not.toMatch(
        /from\s+['"]\.\.\/pathMorph['"]/,
      );

      const localDeps = [...content.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)].map(
        (m) => `${m[1]}.ts`,
      );
      graph.set(file, localDeps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const hasCycle = (node: string): boolean => {
      if (visiting.has(node)) return true;
      if (visited.has(node)) return false;
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        if (hasCycle(dep)) return true;
      }
      visiting.delete(node);
      visited.add(node);
      return false;
    };

    for (const file of EXPECTED_SUBMODULES) {
      expect(hasCycle(file), `Circular dependency detected at pathMorph/${file}`).toBe(false);
    }
  });

  it('preserves all public exports and core morph pipeline behavior', () => {
    const expectedExports = [
      'MAX_MORPH_POINTS',
      'MAX_MORPH_CONTOURS',
      'MAX_PREPARED_MORPH_CACHE',
      'MORPH_SHAPE_PRESETS',
      'computeContourSignedArea',
      'reverseMorphContour',
      'rotateMorphContour',
      'checkNodeMorphSupport',
      'checkMorphPairCompatibility',
      'serializePathMorphSnapshot',
      'updateMorphSnapshotOptions',
      'parsePathMorphSnapshot',
      'isValidPathMorphSnapshot',
      'createMorphPresetSnapshot',
      'extractMorphSnapshotFromNode',
      'getMorphCacheStats',
      'getMorphCacheEpoch',
      'recordMorphPreparedHit',
      'clearMorphPairCache',
      'prepareMorphPair',
      'evaluatePreparedMorphPairToAnchors',
      'evaluatePreparedMorphPairToGeometry',
      'evaluateMorphSnapshotsToAnchors',
      'interpolatePathMorph',
      'applyPathMorphSnapshotToNode',
      'applyMorphGeometryToDesignNode',
    ] as const;

    for (const symbol of expectedExports) {
      expect(pathMorph[symbol], `Missing export ${symbol}`).toBeDefined();
    }

    pathMorph.clearMorphPairCache();
    const circle = pathMorph.createMorphPresetSnapshot('circle', 120, 120);
    const star = pathMorph.createMorphPresetSnapshot('star', 120, 120);
    const pair = pathMorph.prepareMorphPair(circle, star);
    expect(pair?.compatible).toBe(true);
    expect(pathMorph.getMorphCacheStats().size).toBe(1);

    const midJson = pathMorph.interpolatePathMorph(circle, star, 0.5);
    expect(pathMorph.isValidPathMorphSnapshot(midJson)).toBe(true);

    const midGeom = pathMorph.evaluateMorphSnapshotsToAnchors(circle, star, 0.5);
    expect(midGeom).not.toBeNull();
    expect(midGeom!.points.length).toBeGreaterThanOrEqual(10);

    const project = createInitialProject('Morph Split Smoke');
    const shapeNode = project.pages[0].document.nodes.find(
      (n) => n.type === 'rect' || n.type === 'ellipse' || n.type === 'frame' || n.type === 'path',
    );
    expect(shapeNode).toBeDefined();
    const projected = pathMorph.applyMorphGeometryToDesignNode(shapeNode!, midGeom!);
    expect(projected.id).toBe(shapeNode!.id);
    expect(projected.type).toBe('path');
  });
});
