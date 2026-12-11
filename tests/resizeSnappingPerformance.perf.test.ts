import { describe, expect, it } from 'vitest';
import { createFrameNode, createRectNode } from '../src/core/document/factory';
import { getEffectiveLayerStates } from '../src/core/document/layers';
import type { DesignNode } from '../src/core/document/types';
import { computeNodeWorldMatrix } from '../src/core/transform';
import { buildChildrenByParentIndex, buildSpatialIndexForNodes } from '../src/engines/canvas/canvasHelpers';
import { solveAffineResizeSnap, solveResizeSnap } from '../src/engines/canvas/snappingEngine';

const ZERO_PADDING = { top: 0, right: 0, bottom: 0, left: 0 } as const;
const ARTBOARD = { x: -1000, y: -1000, width: 20000, height: 14000 };

function makeGrid(id: string, parentId: string): DesignNode {
  return {
    ...createFrameNode(120, 110, 360, 220),
    id,
    parentId,
    layoutChild: { position: 'absolute' },
    layout: {
      mode: 'grid',
      direction: 'row',
      gap: 20,
      columnGap: 20,
      rowGap: 20,
      gridColumns: 2,
      padding: ZERO_PADDING,
    },
  } as DesignNode;
}

function buildBenchmarkScene(totalObjects: number) {
  const standardScope: DesignNode = {
    ...createFrameNode(80, 80, 600, 420),
    id: 'bench-standard-scope',
    layout: { mode: 'none', direction: 'row', gap: 0, padding: ZERO_PADDING },
  } as DesignNode;
  const standardGrid = makeGrid('bench-standard-grid', standardScope.id);
  const standardMoving: DesignNode = {
    ...createFrameNode(220, 150, 74, 50),
    id: 'bench-standard-moving',
    parentId: standardScope.id,
    layoutChild: { position: 'absolute' },
  } as DesignNode;

  const affineScope: DesignNode = {
    ...createFrameNode(800, 80, 600, 420),
    id: 'bench-affine-scope',
    rotation: 14,
    scaleX: 1.2,
    scaleY: 0.9,
    layout: { mode: 'none', direction: 'row', gap: 0, padding: ZERO_PADDING },
  } as DesignNode;
  const affineGrid = makeGrid('bench-affine-grid', affineScope.id);
  const affineMoving: DesignNode = {
    ...createFrameNode(220, 150, 74, 50),
    id: 'bench-affine-moving',
    parentId: affineScope.id,
    layoutChild: { position: 'absolute' },
  } as DesignNode;

  const unrelatedCount = Math.max(0, totalObjects - 6);
  const unrelated: DesignNode[] = new Array(unrelatedCount);
  for (let i = 0; i < unrelatedCount; i += 1) {
    unrelated[i] = {
      ...createRectNode(i),
      id: `bench-unrelated-${i}`,
      x: 5000 + (i % 100) * 32,
      y: 5000 + Math.floor(i / 100) * 32,
      width: 20,
      height: 20,
    } as DesignNode;
  }

  const nodes: DesignNode[] = [
    standardScope,
    standardGrid,
    standardMoving,
    affineScope,
    affineGrid,
    affineMoving,
    ...unrelated,
  ];
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const buildStart = performance.now();
  const spatialIndex = buildSpatialIndexForNodes(nodes, nodeById);
  const childrenByParent = buildChildrenByParentIndex(nodes);
  const layerStates = getEffectiveLayerStates(nodes);
  const sceneBuildMs = performance.now() - buildStart;
  return {
    nodes,
    nodeById,
    spatialIndex,
    childrenByParent,
    layerStates,
    standardMoving,
    affineMoving,
    sceneBuildMs,
  };
}

function benchmarkSolver(
  solve: (previousLock: ReturnType<typeof solveResizeSnap>['nextLock']) => ReturnType<typeof solveResizeSnap>,
) {
  let lock: ReturnType<typeof solveResizeSnap>['nextLock'] = null;
  let totalPointerMs = 0;
  let totalSpatialMs = 0;
  let totalSnapCalcMs = 0;
  let totalCandidates = 0;
  let maxCandidates = 0;
  let maxGuides = 0;
  const frames = 30;
  let last: ReturnType<typeof solveResizeSnap> | null = null;

  for (let frame = 0; frame < frames; frame += 1) {
    const start = performance.now();
    last = solve(lock);
    totalPointerMs += performance.now() - start;
    const metrics = last.metrics;
    expect(metrics?.usedSpatialIndex).toBe(true);
    expect(metrics?.candidatesInspected).toBeLessThan(100);
    totalSpatialMs += metrics?.spatialQueryMs ?? 0;
    totalSnapCalcMs += metrics?.snapCalcMs ?? 0;
    totalCandidates += metrics?.candidatesInspected ?? 0;
    maxCandidates = Math.max(maxCandidates, metrics?.candidatesInspected ?? 0);
    maxGuides = Math.max(maxGuides, metrics?.guideCount ?? 0);
    lock = last.nextLock;
  }

  expect(last?.guides.some((guide) =>
    guide.kind === 'fractional' && guide.label === 'Grid gap C1 · 1/4',
  )).toBe(true);
  return {
    frames,
    averagePointerMs: totalPointerMs / frames,
    averageSpatialQueryMs: totalSpatialMs / frames,
    averageSnapCalculationMs: totalSnapCalcMs / frames,
    averageCandidates: totalCandidates / frames,
    maxCandidates,
    maxGuides,
  };
}

describe('Resize and Affine Resize snapping performance telemetry', () => {
  it('keeps pointer-move work bounded at 1,500, 5,000, and 10,000 scene objects', () => {
    const reports: Array<Record<string, unknown>> = [];
    for (const objectCount of [1500, 5000, 10000]) {
      const scene = buildBenchmarkScene(objectCount);
      const standard = benchmarkSolver((previousLock) => solveResizeSnap({
        bounds: {
          x: scene.standardMoving.x,
          y: scene.standardMoving.y,
          width: scene.standardMoving.width,
          height: scene.standardMoving.height,
        },
        handle: 'e',
        dx: 1.1,
        dy: 0,
        artboard: ARTBOARD,
        movingNodes: [scene.standardMoving],
        spatialIndex: scene.spatialIndex,
        nodeById: scene.nodeById,
        layerStates: scene.layerStates,
        otherNodes: scene.nodes,
        allNodes: scene.nodes,
        childrenByParent: scene.childrenByParent,
        previousLock,
        canvasUnitsPerPixel: 1,
        collectMetrics: true,
      }));
      const affine = benchmarkSolver((previousLock) => solveAffineResizeSnap({
        bounds: {
          x: scene.affineMoving.x,
          y: scene.affineMoving.y,
          width: scene.affineMoving.width,
          height: scene.affineMoving.height,
        },
        handle: 'e',
        dx: 1.1,
        dy: 0,
        artboard: ARTBOARD,
        resizeRoot: scene.affineMoving,
        worldMatrix: computeNodeWorldMatrix(scene.affineMoving, scene.nodeById),
        movingNodes: [scene.affineMoving],
        spatialIndex: scene.spatialIndex,
        nodeById: scene.nodeById,
        layerStates: scene.layerStates,
        otherNodes: scene.nodes,
        allNodes: scene.nodes,
        childrenByParent: scene.childrenByParent,
        previousLock,
        canvasUnitsPerPixel: 1,
        collectMetrics: true,
      }));
      const report = {
        sceneObjects: scene.nodes.length,
        sceneIndexBuildMs: scene.sceneBuildMs,
        standardResize: standard,
        affineResize: affine,
      };
      reports.push(report);
      console.info(`[ResizeSnappingBenchmark] ${JSON.stringify(report)}`);
    }
    expect(reports).toHaveLength(3);
  });
});
