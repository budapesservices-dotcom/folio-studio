import { describe, expect, it } from 'vitest';
import { createRectNode } from '../src/core/document/factory';
import { getEffectiveLayerStates } from '../src/core/document/layers';
import type { DesignNode } from '../src/core/document/types';
import {
  buildChildrenByParentIndex,
  buildSpatialIndexForNodes,
} from '../src/engines/canvas/canvasHelpers';
import { solveTranslationSnap } from '../src/engines/canvas/snappingEngine';

const ARTBOARD = { x: 0, y: 0, width: 20000, height: 16000 };
const FRAME_COUNT = 30;

function buildTranslationScene(totalObjects: number) {
  if (!Number.isInteger(totalObjects) || totalObjects < 2) {
    throw new Error('Translation benchmark requires at least two scene objects.');
  }

  const moving: DesignNode = {
    ...createRectNode(10001),
    id: 'translation-benchmark-moving',
    x: 100,
    y: 100,
    width: 80,
    height: 60,
  } as DesignNode;
  const target: DesignNode = {
    ...createRectNode(10002),
    id: 'translation-benchmark-target',
    x: 300,
    y: 100,
    width: 80,
    height: 60,
  } as DesignNode;

  // Keep the unrelated scene dense but far from the active drag corridor.
  // This measures spatial-index candidate selection rather than a lucky tiny scene.
  const unrelated: DesignNode[] = new Array(totalObjects - 2);
  for (let i = 0; i < unrelated.length; i += 1) {
    unrelated[i] = {
      ...createRectNode(i),
      id: `translation-benchmark-unrelated-${i}`,
      x: 5000 + (i % 100) * 32,
      y: 5000 + Math.floor(i / 100) * 32,
      width: 20,
      height: 20,
    } as DesignNode;
  }

  const nodes = [moving, target, ...unrelated];
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const buildStart = performance.now();
  const spatialIndex = buildSpatialIndexForNodes(nodes, nodeById);
  const childrenByParent = buildChildrenByParentIndex(nodes);
  const layerStates = getEffectiveLayerStates(nodes);
  const sceneIndexBuildMs = performance.now() - buildStart;

  return {
    nodes,
    moving,
    nodeById,
    spatialIndex,
    childrenByParent,
    layerStates,
    sceneIndexBuildMs,
  };
}

function benchmarkTranslation(totalObjects: number) {
  const scene = buildTranslationScene(totalObjects);
  let lock: ReturnType<typeof solveTranslationSnap>['nextLock'] = null;
  let totalPointerMs = 0;
  let totalSpatialQueryMs = 0;
  let totalSnapCalculationMs = 0;
  let totalCandidates = 0;
  let maxCandidates = 0;
  let maxGuides = 0;
  let last: ReturnType<typeof solveTranslationSnap> | null = null;

  for (let frame = 0; frame < FRAME_COUNT; frame += 1) {
    const start = performance.now();
    last = solveTranslationSnap({
      movingNodes: [scene.moving],
      dx: 115,
      dy: 0,
      artboard: ARTBOARD,
      spatialIndex: scene.spatialIndex,
      nodeById: scene.nodeById,
      layerStates: scene.layerStates,
      otherNodes: scene.nodes,
      allNodes: scene.nodes,
      childrenByParent: scene.childrenByParent,
      previousLock: lock,
      canvasUnitsPerPixel: 1,
      collectMetrics: true,
    });
    totalPointerMs += performance.now() - start;

    const metrics = last.metrics;
    expect(metrics?.usedSpatialIndex).toBe(true);
    expect(metrics?.candidatesInspected).toBeLessThan(100);
    totalSpatialQueryMs += metrics?.spatialQueryMs ?? 0;
    totalSnapCalculationMs += metrics?.snapCalcMs ?? 0;
    totalCandidates += metrics?.candidatesInspected ?? 0;
    maxCandidates = Math.max(maxCandidates, metrics?.candidatesInspected ?? 0);
    maxGuides = Math.max(maxGuides, metrics?.guideCount ?? 0);
    lock = last.nextLock;
  }

  // The moving rectangle's right edge approaches x=295 and must snap to
  // the target's left edge at x=300 on every benchmark scene size.
  expect(last?.dx).toBeCloseTo(120, 2);
  expect(last?.guides.some((guide) => guide.axis === 'x')).toBe(true);

  const report = {
    sceneObjects: scene.nodes.length,
    sceneIndexBuildMs: scene.sceneIndexBuildMs,
    frames: FRAME_COUNT,
    averagePointerMs: totalPointerMs / FRAME_COUNT,
    averageSpatialQueryMs: totalSpatialQueryMs / FRAME_COUNT,
    averageSnapCalculationMs: totalSnapCalculationMs / FRAME_COUNT,
    averageCandidates: totalCandidates / FRAME_COUNT,
    maxCandidates,
    maxGuides,
  };
  console.info(`[TranslationSnappingBenchmark] ${JSON.stringify(report)}`);
  return report;
}

describe('Translation snapping performance telemetry', () => {
  it('keeps real drag-solver work bounded at 1,500, 5,000, and 10,000 scene objects', () => {
    const reports = [1500, 5000, 10000].map(benchmarkTranslation);
    expect(reports).toHaveLength(3);
    for (const report of reports) {
      expect(report.maxCandidates).toBeLessThan(100);
      expect(report.maxGuides).toBeLessThanOrEqual(6);
    }
  });
});
