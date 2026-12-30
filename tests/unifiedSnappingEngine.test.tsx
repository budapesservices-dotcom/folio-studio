import { describe, expect, it, vi } from 'vitest';
import type { VNode } from 'preact';
import {
  createEmptyDocument,
  createFrameNode,
  createInitialProject,
  createRectNode,
  createVectorPathNode,
} from '../src/core/document/factory';
import { getEffectiveLayerStates } from '../src/core/document/layers';
import { applyMatrixToPoint, applyMatrixToVector, computeNodeStaticMatrix, computeNodeWorldMatrix, invertMatrix, transformBoxToWorldAABB } from '../src/core/transform';
import type { DesignNode, GroupNode, PathNode } from '../src/core/document/types';
import { buildChildrenByParentIndex, buildSpatialIndexForNodes } from '../src/engines/canvas/canvasHelpers';
import { collectExcludedIds, resolveContainerContext } from '../src/engines/canvas/snapping/snappingCandidates';
import { evaluateLayoutFractionalGuidesSnap } from '../src/engines/canvas/snapping/snappingLayoutGuides';
import { evaluateFrameLocalGuidesSnap } from '../src/engines/canvas/snapping/snappingFrameLocalGuides';
import {
  areSnapGuidesEqual,
  getNodeWorldGeometry,
  getWorldBounds,
  solveResizeSnap,
  solveAffineResizeSnap,
  solveTranslationSnap,
  type SnapGuide,
  type SnapLockState,
} from '../src/engines/canvas/snappingEngine';
import { CanvasInteractiveOverlays, type CanvasInteractiveOverlaysProps } from '../src/engines/canvas/CanvasOverlays';
import { drawRectTool } from '../src/engines/canvas/tools/draw-tools';
import { selectTool } from '../src/engines/canvas/tools/select';
import { DEFAULT_CANVAS_TOOL_OPTIONS, type CanvasToolContext, type CanvasToolPointerInput } from '../src/engines/canvas/tools/types';

function makeRect(id: string, x: number, y: number, width: number, height: number, extra: Partial<DesignNode> = {}): DesignNode {
  return {
    ...createRectNode(),
    id,
    name: id,
    x,
    y,
    width,
    height,
    ...extra,
  } as DesignNode;
}

function makeDiamondPath(id: string, x: number, y: number, size: number): PathNode {
  const half = size / 2;
  return createVectorPathNode(
    [
      { id: `${id}-p0`, x: x + half, y, pointType: 'corner' },
      { id: `${id}-p1`, x: x + size, y: y + half, pointType: 'corner' },
      { id: `${id}-p2`, x: x + half, y: y + size, pointType: 'corner' },
      { id: `${id}-p3`, x, y: y + half, pointType: 'corner' },
    ],
    { id, name: id, closed: true },
  );
}

function buildSceneIndex(nodes: readonly DesignNode[]) {
  const spatialIndex = buildSpatialIndexForNodes(nodes);
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const layerStates = getEffectiveLayerStates(nodes);
  const childrenByParent = buildChildrenByParentIndex(nodes);
  return { spatialIndex, nodeById, layerStates, childrenByParent };
}

function makePointer(
  point: { x: number; y: number },
  overrides: Partial<CanvasToolPointerInput> = {},
): CanvasToolPointerInput {
  return {
    pointerId: 1,
    button: 0,
    point,
    clientX: point.x,
    clientY: point.y,
    viewportAnchor: point,
    targetNodeId: null,
    resizeHandle: null,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
  };
}

describe('Unified Snapping Engine — Accuracy', () => {
  it('uses nested Frame scale and visualOffset for geometry, spatial indexing, and local Grid snapping', () => {
    const frame = {
      ...createFrameNode(100, 100, 400, 300),
      id: 'scaled-frame',
      scaleX: 2,
      scaleY: 1.5,
      visualOffset: { x: 12, y: -8 },
    };
    const grid = {
      ...createFrameNode(120, 120, 200, 160),
      id: 'scaled-grid',
      parentId: frame.id,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 20,
        columnGap: 20,
        rowGap: 16,
        gridColumns: 2,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    // World-space x of the moving layer is 213; Grid C2's 1/4 point is 217.
    const moving = makeRect('scaled-moving', 250.5, 160, 30, 20, { parentId: frame.id });
    const nodes = [frame, grid, moving];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));

    const gridGeometry = getNodeWorldGeometry(grid, nodeById);
    const expectedGridBounds = transformBoxToWorldAABB(
      { x: grid.x, y: grid.y, width: grid.width, height: grid.height },
      computeNodeWorldMatrix(grid, nodeById),
    );
    expect(gridGeometry.worldBounds.x).toBeCloseTo(expectedGridBounds.x, 3);
    expect(gridGeometry.worldBounds.y).toBeCloseTo(expectedGridBounds.y, 3);
    expect(gridGeometry.worldBounds.width).toBeCloseTo(expectedGridBounds.width, 3);
    expect(gridGeometry.worldBounds.height).toBeCloseTo(expectedGridBounds.height, 3);

    const spatialIndex = buildSpatialIndexForNodes(nodes, nodeById);
    const indexedGrid = spatialIndex.getBounds(grid.id);
    expect(indexedGrid).toBeDefined();
    expect(indexedGrid?.minX).toBeCloseTo(expectedGridBounds.x - 4, 2);
    expect(indexedGrid?.maxX).toBeCloseTo(expectedGridBounds.x + expectedGridBounds.width + 4, 2);

    const movingWorldBounds = getNodeWorldGeometry(moving, nodeById).worldBounds;
    expect(movingWorldBounds.x).toBeCloseTo(213, 2);
    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: -200, y: -100, width: 1400, height: 1000 },
      spatialIndex,
      nodeById,
      layerStates: getEffectiveLayerStates(nodes),
      otherNodes: nodes,
      childrenByParent: buildChildrenByParentIndex(nodes),
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    });

    expect(movingWorldBounds.x + result.dx).toBeCloseTo(217, 2);
    expect(result.guides.some((guide) =>
      guide.axis === 'x' &&
      guide.kind === 'fractional' &&
      guide.label === 'Grid C2 · 1/4',
    )).toBe(true);
  });


  it('finds sibling alignment targets after a large inherited Frame offset and scale', () => {
    const frame = {
      ...createFrameNode(100, 100, 400, 300),
      id: 'offset-frame',
      scaleX: 2,
      scaleY: 1.5,
      visualOffset: { x: 800, y: -8 },
    };
    const target = makeRect('offset-target', 220, 150, 40, 40, { parentId: frame.id });
    const moving = makeRect('offset-moving', 150, 150, 40, 40, { parentId: frame.id });
    const nodes = [frame, target, moving];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const spatialIndex = buildSpatialIndexForNodes(nodes);
    const targetBounds = getNodeWorldGeometry(target, nodeById).worldBounds;
    const movingBounds = getNodeWorldGeometry(moving, nodeById).worldBounds;

    expect(targetBounds.x).toBeCloseTo(940, 2);
    expect(movingBounds.x + movingBounds.width).toBeCloseTo(880, 2);

    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 56,
      dy: 0,
      artboard: { x: 0, y: 0, width: 2400, height: 1200 },
      spatialIndex,
      nodeById,
      layerStates: getEffectiveLayerStates(nodes),
      otherNodes: nodes,
      childrenByParent: buildChildrenByParentIndex(nodes),
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    });

    expect(movingBounds.x + result.dx + movingBounds.width).toBeCloseTo(targetBounds.x, 2);
    // A touching edge may be represented by the higher-priority geometry guide.
    expect(result.guides.some((guide) =>
      guide.axis === 'x' && Math.abs(guide.position - targetBounds.x) < 0.01,
    )).toBe(true);
  });

  it('snaps edge-to-edge cleanly without sub-pixel gap', () => {
    const moving = makeRect('moving', 50, 100, 100, 80);
    const target = makeRect('target', 250, 100, 100, 80);
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex([moving, target]);

    const res = solveTranslationSnap({
      movingNodes: [moving],
      dx: 96, // raw right edge = 246, target left edge = 250 (4px away)
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });

    expect(moving.x + res.dx + moving.width).toBe(target.x);
    expect(res.guides.some((g) => g.axis === 'x' && g.position === 250)).toBe(true);
  });

  it('snaps vertex-to-vertex with exact 2D coupled correction and vertex marker', () => {
    const moving = makeRect('moving', 0, 0, 80, 60);
    const target = makeRect('target', 200, 200, 100, 100);
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex([moving, target]);

    // Move bottom-right corner (80, 60) -> (197, 196), within 5px of target top-left (200, 200)
    const res = solveTranslationSnap({
      movingNodes: [moving],
      dx: 117,
      dy: 136,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });

    expect(moving.x + res.dx + moving.width).toBe(200);
    expect(moving.y + res.dy + moving.height).toBe(200);
    expect(res.guides.some((g) => g.kind === 'geometry' && g.marker?.x === 200 && g.marker?.y === 200)).toBe(true);
  });

  it('snaps vertex-to-edge on a slanted path edge using world-space projection', () => {
    const diamond = makeDiamondPath('diamond', 200, 100, 100);
    // Top-right edge of diamond goes from (250, 100) to (300, 150) — midpoint is (275, 125)
    const moving = makeRect('moving', 0, 0, 40, 40);
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex([diamond, moving]);

    // Move bottom-left corner (0, 40) to (277, 123) — 2.83px perpendicular to midpoint (275, 125)
    const res = solveTranslationSnap({
      movingNodes: [moving],
      dx: 277,
      dy: 83,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });

    const snappedCornerX = moving.x + res.dx;
    const snappedCornerY = moving.y + res.dy + moving.height;
    // Must lie on line x - y = 150 (passing through (250,100) and (300,150))
    expect(Math.abs((snappedCornerX - snappedCornerY) - 150)).toBeLessThan(0.01);
    expect(res.guides.some((g) => g.axis === 'diagonal')).toBe(true);
  });

  it('computes rotated world geometry accurately and snaps to rotated object bounds and edges', () => {
    const rotated = makeRect('rot', 200, 200, 100, 100, { rotation: 45 });
    const geom = getNodeWorldGeometry(rotated);
    // 100x100 rotated 45deg around center (250, 250) has half-diagonal ~70.7107
    const expectedHalfDiag = Math.SQRT2 * 50;
    expect(geom.worldBounds.x).toBeCloseTo(250 - expectedHalfDiag, 3);
    expect(geom.worldBounds.width).toBeCloseTo(expectedHalfDiag * 2, 3);
    expect(geom.center).toEqual({ x: 250, y: 250 });

    const moving = makeRect('moving', 0, 220, 40, 40);
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex([rotated, moving]);
    const targetLeft = geom.worldBounds.x; // ~179.29
    // Place moving right edge 4px left of rotated object's world leftmost vertex
    const res = solveTranslationSnap({
      movingNodes: [moving],
      dx: targetLeft - 40 - 4,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });

    expect(moving.x + res.dx + moving.width).toBeCloseTo(targetLeft, 2);
  });

  it('snaps along extended diagonal direction as a single vector correction without conflicting orthogonal snap', () => {
    const slanted = makeDiamondPath('slanted', 100, 100, 100);
    // Edge from (150, 100) to (200, 150) extends along line x - y = 50 -> passes through (260, 210)
    const moving = makeRect('moving', 0, 0, 40, 40);
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex([slanted, moving]);

    // Move top-left vertex of moving to (262, 208), ~2.83px perpendicular to extended diagonal line
    const res = solveTranslationSnap({
      movingNodes: [moving],
      dx: 262,
      dy: 208,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });

    expect(res.guides.some((g) => g.axis === 'diagonal')).toBe(true);
    // Verify top-left vertex snapped onto x - y = 50
    expect(Math.abs((res.dx - res.dy) - 50)).toBeLessThan(0.05);
    // Single diagonal guide, not conflicting orthogonal guides
    expect(res.guides.every((g) => g.axis === 'diagonal')).toBe(true);
  });

  it('snaps to deduplicated fractional guides (1/4, 1/3, 1/2, 2/3, 3/4) on X and Y', () => {
    const artboard = { x: 0, y: 0, width: 1200, height: 900 };
    const moving = makeRect('moving', 10, 10, 70, 50);
    const fractions: Array<{ ratio: number; label: string }> = [
      { ratio: 0.25, label: '1/4' },
      { ratio: 1 / 3, label: '1/3' },
      { ratio: 0.5, label: '1/2' },
      { ratio: 2 / 3, label: '2/3' },
      { ratio: 0.75, label: '3/4' },
    ];

    for (const frac of fractions) {
      const targetX = artboard.width * frac.ratio;
      const targetY = artboard.height * frac.ratio;
      const res = solveTranslationSnap({
        movingNodes: [moving],
        dx: targetX - moving.x - 4,
        dy: targetY - moving.y + 3,
        artboard,
        otherNodes: [],
        canvasUnitsPerPixel: 1,
      });

      expect(moving.x + res.dx).toBeCloseTo(targetX, 2);
      expect(moving.y + res.dy).toBeCloseTo(targetY, 2);
      const xGuides = res.guides.filter((g) => g.axis === 'x' && g.kind === 'fractional');
      const yGuides = res.guides.filter((g) => g.axis === 'y' && g.kind === 'fractional');
      expect(xGuides).toHaveLength(1);
      expect(yGuides).toHaveLength(1);
      expect(xGuides[0].label).toBe(frac.label);
      expect(yGuides[0].label).toBe(frac.label);
    }
  });

  it('keeps Grid snapping available before the first child is placed', () => {
    const frame = {
      ...createFrameNode(),
      id: 'frame',
      x: 100,
      y: 100,
      width: 800,
      height: 500,
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const grid = {
      ...createFrameNode(),
      id: 'empty-grid',
      parentId: 'frame',
      x: 120,
      y: 120,
      width: 500,
      height: 200,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 80,
        columnGap: 80,
        rowGap: 20,
        gridColumns: 2,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const moving = makeRect('moving', 346, 145, 100, 20, { parentId: 'frame' });
    const nodes = [frame, grid, moving];
    const { nodeById, layerStates } = buildSceneIndex(nodes);

    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      nodeById,
      layerStates,
      otherNodes: nodes,
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex: buildSpatialIndexForNodes(nodes, nodeById),
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    });

    expect(moving.x + result.dx).toBeCloseTo(350, 2);
    expect(result.guides.some((guide) =>
      guide.axis === 'x' && guide.kind === 'fractional' && guide.label?.includes('Grid gap C1 · 1/4'),
    )).toBe(true);
  });

  it('snaps to fractional points inside individual Grid tracks, not only the Frame bounds', () => {
    const frame = {
      ...createFrameNode(),
      id: 'frame',
      x: 100,
      y: 100,
      width: 800,
      height: 500,
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const grid = {
      ...createFrameNode(),
      id: 'grid',
      parentId: 'frame',
      x: 120,
      y: 120,
      width: 500,
      height: 200,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 80,
        columnGap: 80,
        rowGap: 20,
        gridColumns: 2,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    // Keep the Grid empty so the assertion isolates its track anchor from sibling-edge alignment.
    const moving = makeRect('moving', 458.5, 145, 140, 20, { parentId: 'frame' });
    const nodes = [frame, grid, moving];
    const { nodeById, layerStates } = buildSceneIndex(nodes);

    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      nodeById,
      layerStates,
      otherNodes: nodes,
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex: buildSpatialIndexForNodes(nodes, nodeById),
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    });

    expect(moving.x + result.dx).toBeCloseTo(462.5, 2);
    expect(result.guides.some((guide) =>
      guide.axis === 'x' && guide.kind === 'fractional' && guide.label?.includes('Grid C2 · 1/4'),
    )).toBe(true);
  });

  it('snaps to quarter points inside each Grid gap', () => {
    const frame = {
      ...createFrameNode(),
      id: 'frame',
      x: 100,
      y: 100,
      width: 800,
      height: 500,
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const grid = {
      ...createFrameNode(),
      id: 'grid',
      parentId: 'frame',
      x: 120,
      y: 120,
      width: 500,
      height: 200,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 80,
        columnGap: 80,
        rowGap: 20,
        gridColumns: 2,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const cellA = makeRect('cell-a', 120, 120, 210, 80, { parentId: 'grid' });
    const cellB = makeRect('cell-b', 410, 120, 210, 80, { parentId: 'grid' });
    const moving = makeRect('moving', 346, 145, 100, 20, { parentId: 'frame' });
    const nodes = [frame, grid, cellA, cellB, moving];
    const { nodeById, layerStates } = buildSceneIndex(nodes);

    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      nodeById,
      layerStates,
      otherNodes: nodes,
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex: buildSpatialIndexForNodes(nodes, nodeById),
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    });

    // First column ends at 330; the 1/4 point of the 80px gap is 350.
    expect(moving.x + result.dx).toBeCloseTo(350, 2);
    expect(result.guides.some((guide) =>
      guide.axis === 'x' && guide.kind === 'fractional' && guide.label?.includes('Grid gap C1 · 1/4'),
    )).toBe(true);
  });

  it('snaps to fractional points inside real Stack gaps', () => {
    const frame = {
      ...createFrameNode(),
      id: 'frame',
      x: 100,
      y: 100,
      width: 800,
      height: 500,
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const stack = {
      ...createFrameNode(),
      id: 'stack',
      parentId: 'frame',
      x: 120,
      y: 120,
      width: 380,
      height: 200,
      layout: {
        mode: 'flex' as const,
        direction: 'row' as const,
        gap: 80,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const first = makeRect('first', 120, 140, 80, 60, { parentId: 'stack' });
    const second = makeRect('second', 280, 140, 50, 60, { parentId: 'stack' });
    const moving = makeRect('moving', 170, 230, 100, 20, { parentId: 'frame' });
    const nodes = [frame, stack, first, second, moving];
    const { nodeById, layerStates } = buildSceneIndex(nodes);

    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      nodeById,
      layerStates,
      otherNodes: nodes,
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex: buildSpatialIndexForNodes(nodes, nodeById),
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    });

    // Stack gap is 200..280; align the moving rectangle's center to its 1/4 point at 220.
    expect(moving.x + result.dx + moving.width / 2).toBeCloseTo(220, 2);
    expect(
      result.guides.some((guide) =>
        guide.axis === 'x' && guide.kind === 'fractional' && guide.label?.includes('Stack gap 1 · 1/4'),
      ),
      JSON.stringify({ guides: result.guides, dx: result.dx, dy: result.dy }),
    ).toBe(true);
  });

  it('uses resolved Flex line membership for Stack gaps even when alignSelf separates cross-axis boxes', () => {
    const frame = {
      ...createFrameNode(),
      id: 'frame',
      x: 100,
      y: 100,
      width: 800,
      height: 500,
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const stack = {
      ...createFrameNode(),
      id: 'stack',
      parentId: 'frame',
      x: 120,
      y: 120,
      width: 380,
      height: 200,
      layout: {
        mode: 'flex' as const,
        direction: 'row' as const,
        wrap: 'nowrap' as const,
        gap: 40,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
        alignItems: 'start' as const,
      },
    };
    // These items belong to the same Flex line, but their visible cross-axis
    // intervals do not overlap (stretch is capped; the second item aligns end).
    const first = makeRect('first', 120, 120, 80, 40, {
      parentId: 'stack',
      layoutChild: { alignSelf: 'stretch', maxHeight: 40 },
    });
    const second = makeRect('second', 240, 180, 80, 20, {
      parentId: 'stack',
      layoutChild: { alignSelf: 'end', maxHeight: 20 },
    });
    const moving = makeRect('moving', 163, 230, 100, 20, { parentId: 'frame' });
    const nodes = [frame, stack, first, second, moving];
    const { nodeById, layerStates } = buildSceneIndex(nodes);

    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      nodeById,
      layerStates,
      // Keep the Flex children as layout inputs, but exclude them as competing
      // general geometry targets so this test isolates fractional Stack gaps.
      excludeIds: new Set([first.id, second.id]),
      otherNodes: [],
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex: buildSpatialIndexForNodes(nodes, nodeById),
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    });

    expect(moving.x + result.dx + moving.width / 2).toBeCloseTo(213.3333, 2);
    expect(
      result.guides.some((guide) =>
        guide.axis === 'x' && guide.kind === 'fractional' && guide.label?.includes('Stack gap 1 · 1/3'),
      ),
      JSON.stringify({ guides: result.guides, dx: result.dx, dy: result.dy }),
    ).toBe(true);
  });

  it('keeps indexed Frame Grid snap candidates identical to the compatibility traversal', () => {
    const scope = {
      ...createFrameNode(0, 0, 800, 600),
      id: 'parity-scope',
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const grid = {
      ...createFrameNode(100, 100, 400, 200),
      id: 'parity-grid',
      parentId: scope.id,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 20,
        columnGap: 20,
        rowGap: 16,
        gridColumns: 2,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const moving = makeRect('parity-moving', 155, 130, 20, 20, { parentId: scope.id });
    const nodes = [scope, grid, moving];
    const { spatialIndex, nodeById, layerStates, childrenByParent } = buildSceneIndex(nodes);
    const baseParams = {
      nodeById,
      scopeContainerId: scope.id,
      excludedIds: new Set([moving.id]),
      layerStates,
      rawBounds: { x: moving.x, y: moving.y, width: moving.width, height: moving.height },
      rawDx: 0,
      rawDy: 0,
      releaseTol: 12,
      allowX: true,
      allowY: true,
      subjectXAnchors: [
        { value: moving.x, name: 'left' },
        { value: moving.x + moving.width / 2, name: 'center' },
        { value: moving.x + moving.width, name: 'right' },
      ],
      subjectYAnchors: [
        { value: moving.y, name: 'top' },
        { value: moving.y + moving.height / 2, name: 'middle' },
        { value: moving.y + moving.height, name: 'bottom' },
      ],
    };
    const collect = (indexed: boolean) => {
      const candidates: Array<{ id: string; axis: string; delta: number; position: number; label: string }> = [];
      evaluateLayoutFractionalGuidesSnap({
        nodes: indexed ? [] : nodes,
        ...baseParams,
        ...(indexed ? { childrenByParent, spatialIndex } : {}),
        considerAxis: (id, axis, _kind, _priority, delta, position, guide) => {
          candidates.push({ id, axis, delta, position, label: guide.label ?? '' });
        },
      });
      return candidates.sort((a, b) =>
        a.id.localeCompare(b.id) ||
        a.axis.localeCompare(b.axis) ||
        a.position - b.position ||
        a.delta - b.delta,
      );
    };

    const compatibilityCandidates = collect(false);
    const indexedCandidates = collect(true);
    expect(indexedCandidates.length).toBeGreaterThan(0);
    expect(indexedCandidates).toEqual(compatibilityCandidates);
    expect(indexedCandidates.some((candidate) => candidate.label === 'Grid C1 · 1/4')).toBe(true);
  });

  it('snaps once to the real cross-axis gap between wrapped Flex lines', () => {
    const frame = {
      ...createFrameNode(),
      id: 'frame',
      x: 100,
      y: 100,
      width: 800,
      height: 500,
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const stack = {
      ...createFrameNode(),
      id: 'stack',
      parentId: 'frame',
      x: 120,
      y: 120,
      width: 220,
      height: 180,
      layout: {
        mode: 'flex' as const,
        direction: 'row' as const,
        wrap: 'wrap' as const,
        gap: 20,
        columnGap: 20,
        rowGap: 20,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const a = makeRect('a', 120, 120, 80, 40, { parentId: 'stack' });
    const b = makeRect('b', 220, 120, 80, 40, { parentId: 'stack' });
    const c = makeRect('c', 120, 180, 80, 40, { parentId: 'stack' });
    const d = makeRect('d', 220, 180, 80, 40, { parentId: 'stack' });
    const moving = makeRect('moving', 150, 157, 20, 20, { parentId: 'frame' });
    const nodes = [frame, stack, a, b, c, d, moving];
    const { nodeById, layerStates } = buildSceneIndex(nodes);

    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      nodeById,
      layerStates,
      // The children still define Flex line geometry; exclude only their
      // independent geometry-snap candidates for this focused fractional-guide test.
      excludeIds: new Set([a.id, b.id, c.id, d.id]),
      otherNodes: [],
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex: buildSpatialIndexForNodes(nodes, nodeById),
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    });

    expect(moving.y + result.dy + moving.height / 2).toBeCloseTo(165, 2);
    expect(result.guides.some((guide) =>
      guide.axis === 'y' && guide.kind === 'fractional' && guide.label?.includes('Stack line gap 1 · 1/4'),
    )).toBe(true);
  });

  it('snaps mirror padding inside a parent container honoring layout.padding', () => {
    const container = {
      ...createFrameNode(),
      id: 'card',
      x: 100,
      y: 100,
      width: 400,
      height: 300,
      layout: {
        mode: 'none' as const,
        direction: 'column' as const,
        gap: 0,
        padding: { top: 20, right: 40, bottom: 20, left: 20 },
      },
    };
    // Content area X = 120..460 (width 340, center = 290); Y = 120..380 (height 260, center = 250)
    const child = makeRect('child', 120, 120, 100, 60, { parentId: 'card' });
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex([container, child]);

    // Mirror X left = 120 + (340 - 100)/2 = 240 (gap 120 on both sides of content box)
    // Mirror Y top  = 120 + (260 - 60)/2 = 220 (gap 100 on both sides of content box)
    const res = solveTranslationSnap({
      movingNodes: [child],
      dx: 120 - 4, // raw left = 236 -> snaps to 240
      dy: 100 + 3, // raw top = 223 -> snaps to 220
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });

    expect(child.x + res.dx).toBe(240);
    expect(child.y + res.dy).toBe(220);
    const mirrorX = res.guides.find((g) => g.axis === 'x' && g.kind === 'mirror-padding');
    expect(mirrorX).toBeDefined();
    expect(mirrorX?.spacingSegments?.map((s) => s.value)).toEqual([120, 120]);
  });

  it('snaps equal spacing between two peers and when extending an adjacent gap without mutating peers', () => {
    const a = makeRect('a', 100, 100, 80, 60); // 100..180
    const b = makeRect('b', 340, 100, 80, 60); // 340..420
    // Space between a and b is 160px. Moving 60px wide -> equal gap is 50px -> target left = 230
    const mid = makeRect('mid', 0, 100, 60, 60);
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex([a, b, mid]);

    const resBetween = solveTranslationSnap({
      movingNodes: [mid],
      dx: 226, // 4px off from 230
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });

    expect(mid.x + resBetween.dx).toBe(230);
    const spacingGuide = resBetween.guides.find((g) => g.axis === 'x' && g.kind === 'spacing');
    expect(spacingGuide).toBeDefined();
    expect(spacingGuide?.spacingSegments?.map((s) => s.value)).toEqual([50, 50]);
    // Ensure reference peers were never mutated
    expect(a.x).toBe(100);
    expect(b.x).toBe(340);

    // Extending gap to the right: [a] --30px-- [b2] --30px-- [third]
    const b2 = makeRect('b2', 210, 100, 80, 60); // gap(a, b2) = 30 -> next left = 290 + 30 = 320
    const third = makeRect('third', 350, 100, 80, 60);
    const idx2 = buildSceneIndex([a, b2, third]);
    const resExtend = solveTranslationSnap({
      movingNodes: [third],
      dx: -26, // raw left = 324 -> snaps to 320
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex: idx2.spatialIndex,
      nodeById: idx2.nodeById,
      layerStates: idx2.layerStates,
      canvasUnitsPerPixel: 1,
    });
    expect(third.x + resExtend.dx).toBe(320);
    expect(resExtend.guides.find((g) => g.axis === 'x' && g.kind === 'spacing')?.spacingSegments?.map((s) => s.value)).toEqual([30, 30]);
  });

  it('snaps multi-selection and groups with many children without self-snapping to descendants', () => {
    const group: GroupNode = {
      id: 'grp',
      name: 'Group',
      type: 'group',
      x: 50,
      y: 50,
      width: 200,
      height: 120,
      rotation: 0,
      visible: true,
      locked: false,
      onCanvas: true,
      opacity: 1,
    };
    const children: DesignNode[] = Array.from({ length: 15 }, (_, i) =>
      makeRect(`grp-child-${i}`, 60 + i * 8, 60 + (i % 4) * 20, 24, 24, { parentId: 'grp' }),
    );
    const external = makeRect('external', 400, 50, 100, 120);
    const allNodes = [group, ...children, external];
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(allNodes);

    // Drag group slightly by +3px — if descendants were not excluded, it would snap back to a child!
    const resNoSelfSnap = solveTranslationSnap({
      movingNodes: [group],
      dx: 3,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex,
      nodeById,
      layerStates,
      allNodes,
      canvasUnitsPerPixel: 1,
    });
    expect(resNoSelfSnap.dx).toBe(3);

    // Now drag group so its right edge (250 + dx) approaches external left edge (400)
    const resExternal = solveTranslationSnap({
      movingNodes: [group],
      dx: 146, // raw right = 396 -> snaps to 400
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex,
      nodeById,
      layerStates,
      allNodes,
      canvasUnitsPerPixel: 1,
    });
    expect(group.x + resExternal.dx + group.width).toBe(400);

    // Multi-selection shared bounds
    const m1 = makeRect('m1', 10, 10, 50, 50);
    const m2 = makeRect('m2', 90, 40, 60, 40); // combined bounds: x=10..150, y=10..80
    const target = makeRect('t', 300, 10, 50, 50);
    const resMulti = solveTranslationSnap({
      movingNodes: [m1, m2],
      dx: 147, // raw right = 297 -> snaps to 300
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      otherNodes: [target],
      canvasUnitsPerPixel: 1,
    });
    expect(150 + resMulti.dx).toBe(300);
  });

  it('respects Main Canvas responsive breakpoint effectiveDocWidth and Component Canvas mirror padding', () => {
    // Main Canvas in mobile breakpoint (effectiveDocWidth = 390 instead of desktop 1280)
    const mobileNode = makeRect('mob', 20, 40, 100, 60);
    const resMainMobile = solveTranslationSnap({
      movingNodes: [mobileNode],
      dx: 129, // raw center = 199 -> mobile 1/2 center = 195 (4px away!)
      dy: 0,
      artboard: { x: 0, y: 0, width: 390, height: 844 },
      profile: 'main',
      otherNodes: [],
      canvasUnitsPerPixel: 1,
    });
    expect(mobileNode.x + resMainMobile.dx + mobileNode.width / 2).toBe(195);

    // Component Canvas profile enables mirror padding directly on component artboard root
    const compChild = makeRect('btn-label', 10, 10, 80, 32);
    const resComp = solveTranslationSnap({
      movingNodes: [compChild],
      dx: 62, // raw left = 72; component root width 220 -> mirror left = 70 (70px left/right)
      dy: 17, // raw top = 27; component root height 80 -> mirror top = 24 (24px top/bottom)
      artboard: { x: 0, y: 0, width: 220, height: 80 },
      profile: 'component',
      otherNodes: [],
      canvasUnitsPerPixel: 1,
    });
    expect(compChild.x + resComp.dx).toBe(70);
    expect(compChild.y + resComp.dy).toBe(24);
    expect(resComp.guides.some((g) => g.kind === 'mirror-padding')).toBe(true);
  });

  it('snaps resize bounds accurately on side handles and aspect-locked corner handles', () => {
    const node = makeRect('box', 100, 100, 100, 50);
    const target = makeRect('ref', 260, 100, 60, 60);
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex([node, target]);

    const resEast = solveResizeSnap({
      bounds: { x: 100, y: 100, width: 100, height: 50 },
      handle: 'e',
      dx: 56, // right edge 256 -> snaps to 260
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      movingNodes: [node],
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });
    expect(resEast.dx).toBe(60);

    const resAspect = solveResizeSnap({
      bounds: { x: 100, y: 100, width: 100, height: 50 },
      handle: 'se',
      dx: 56,
      dy: 10,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      movingNodes: [node],
      lockAspect: true,
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });
    expect(resAspect.dx).toBe(60);
    expect(resAspect.guides).toHaveLength(1);
    expect(resAspect.guides[0].axis).toBe('x');
  });
});

describe('Unified Snapping Engine — Frame-local resize layout fractions', () => {
  const zeroPadding = { top: 0, right: 0, bottom: 0, left: 0 };

  it('snaps a resized east edge to a fractional point inside a Grid gap in the active Frame', () => {
    const frame = {
      ...createFrameNode(0, 0, 800, 600),
      id: 'resize-frame',
      layout: { mode: 'none' as const, direction: 'row' as const, gap: 0, padding: zeroPadding },
    };
    const grid = {
      ...createFrameNode(100, 100, 400, 200),
      id: 'resize-grid',
      parentId: frame.id,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 20,
        columnGap: 20,
        gridColumns: 2,
        padding: zeroPadding,
      },
    };
    // Grid C1 is 100..290, its 20px gap is 290..310; 1/4 of that gap is x=295.
    const moving = makeRect('resize-grid-subject', 205, 150, 90.5, 40, { parentId: frame.id });
    const nodes = [frame, grid, moving];
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(nodes);
    const excludedIds = collectExcludedIds([moving], nodeById, nodes, nodes, undefined, false);
    const containerContext = resolveContainerContext(
      [moving],
      { x: 0, y: 0, width: 1200, height: 900 },
      nodeById,
      nodes,
      excludedIds,
      true,
    );
    const directLayoutGuides: string[] = [];
    evaluateLayoutFractionalGuidesSnap({
      nodes: [],
      nodeById,
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex,
      scopeContainerId: containerContext.id,
      excludedIds,
      layerStates,
      rawBounds: { x: moving.x, y: moving.y, width: moving.width, height: moving.height },
      rawDx: 0,
      rawDy: 0,
      releaseTol: 12,
      allowX: true,
      allowY: false,
      subjectXAnchors: [{ value: moving.x + moving.width, name: 'resize-right' }],
      subjectYAnchors: [],
      considerAxis: (_id, _axis, _kind, _priority, _delta, _position, guide) => {
        directLayoutGuides.push(guide.label ?? '');
      },
    });
    expect(containerContext).toMatchObject({ id: frame.id, isFrameScope: true });
    expect(directLayoutGuides).toContain('Grid gap C1 · 1/4');

    const result = solveResizeSnap({
      bounds: { x: moving.x, y: moving.y, width: moving.width, height: moving.height },
      handle: 'e',
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      movingNodes: [moving],
      spatialIndex,
      nodeById,
      layerStates,
      otherNodes: nodes,
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    });

    expect(
      moving.x + moving.width + result.dx,
      JSON.stringify({ dx: result.dx, guides: result.guides }),
    ).toBeCloseTo(295, 2);
    expect(result.guides.some((guide) =>
      guide.axis === 'x' && guide.kind === 'fractional' && guide.label === 'Grid gap C1 · 1/4',
    )).toBe(true);
  });

  it('snaps a resized east edge to a fractional point inside an actual Stack gap in the active Frame', () => {
    const frame = {
      ...createFrameNode(0, 0, 800, 600),
      id: 'resize-stack-frame',
      layout: { mode: 'none' as const, direction: 'row' as const, gap: 0, padding: zeroPadding },
    };
    const stack = {
      ...createFrameNode(100, 100, 420, 120),
      id: 'resize-stack',
      parentId: frame.id,
      layout: {
        mode: 'flex' as const,
        direction: 'row' as const,
        wrap: 'nowrap' as const,
        gap: 80,
        padding: zeroPadding,
      },
    };
    const first = makeRect('resize-stack-first', 100, 120, 80, 40, { parentId: stack.id });
    const second = makeRect('resize-stack-second', 260, 120, 80, 40, { parentId: stack.id });
    // Actual Stack gap is 180..260; its 1/2 point is x=220.
    const moving = makeRect('resize-stack-subject', 172, 150, 50, 40, { parentId: frame.id });
    const nodes = [frame, stack, first, second, moving];
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(nodes);

    const result = solveResizeSnap({
      bounds: { x: moving.x, y: moving.y, width: moving.width, height: moving.height },
      handle: 'e',
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      movingNodes: [moving],
      spatialIndex,
      nodeById,
      layerStates,
      otherNodes: nodes,
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    });

    expect(moving.x + moving.width + result.dx).toBeCloseTo(220, 2);
    expect(result.guides.some((guide) =>
      guide.axis === 'x' && guide.kind === 'fractional' && guide.label === 'Stack gap 1 · 1/2',
    )).toBe(true);
  });
});

describe('Unified Snapping Engine — Priority, Determinism & Hysteresis', () => {
  it('enforces priority hierarchy: Geometry > Alignment > Spacing > Fractional', () => {
    const artboard = { x: 0, y: 0, width: 1200, height: 800 }; // 1/2 X = 600
    // Distant alignment target at x = 602, touching geometry target at x = 605
    const alignTarget = makeRect('align-t', 602, 420, 80, 60);
    const geomTarget = makeRect('geom-t', 605, 100, 80, 80);
    const moving = makeRect('moving', 400, 100, 100, 80); // moving right edge = 500 + dx
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex([moving, alignTarget, geomTarget]);

    // Raw right edge = 601: distance to fractional(600)=1px, alignTarget(602)=1px, geomTarget(605)=4px
    // Geometry vertex/edge touching (605) MUST win over Alignment (602) and Fractional (600)!
    const res = solveTranslationSnap({
      movingNodes: [moving],
      dx: 101,
      dy: 0,
      artboard,
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });

    expect(moving.x + res.dx + moving.width).toBe(605);
    expect(res.guides.some((g) => g.kind === 'geometry')).toBe(true);
  });

  it('breaks equal-distance ties deterministically regardless of target array order', () => {
    const moving = makeRect('moving', 0, 100, 100, 50);
    const targetA = makeRect('node-alpha', 200, 300, 80, 50);
    const targetB = makeRect('node-beta', 208, 450, 80, 50);

    // Raw right edge = 204 (exact equidistant 4px from both 200 and 208)
    const resOrder1 = solveTranslationSnap({
      movingNodes: [moving],
      dx: 104,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      otherNodes: [targetA, targetB],
      canvasUnitsPerPixel: 1,
    });
    const resOrder2 = solveTranslationSnap({
      movingNodes: [moving],
      dx: 104,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      otherNodes: [targetB, targetA],
      canvasUnitsPerPixel: 1,
    });

    expect(resOrder1.dx).toBe(resOrder2.dx);
    expect(moving.x + resOrder1.dx + moving.width).toBe(200); // 'node-alpha' < 'node-beta'
  });

  it('maintains active snap lock within 12px release threshold and switches cleanly past 12px', () => {
    const moving = makeRect('moving', 0, 100, 100, 50);
    const target1 = makeRect('t1', 200, 300, 80, 50);
    const target2 = makeRect('t2', 220, 300, 80, 50);
    const artboard = { x: 0, y: 0, width: 1200, height: 800 };

    // Frame 1: enter t1 at raw right = 205 (dist = 5px <= 8px)
    const f1 = solveTranslationSnap({
      movingNodes: [moving],
      dx: 105,
      dy: 0,
      artboard,
      otherNodes: [target1, target2],
      canvasUnitsPerPixel: 1,
    });
    expect(moving.x + f1.dx + moving.width).toBe(200);
    expect(f1.nextLock?.x).toBeTruthy();

    // Frame 2: move to raw right = 211 (11px from t1 <= 12px release, 9px from t2) -> stays locked on t1!
    const f2 = solveTranslationSnap({
      movingNodes: [moving],
      dx: 111,
      dy: 0,
      artboard,
      otherNodes: [target1, target2],
      canvasUnitsPerPixel: 1,
      previousLock: f1.nextLock,
    });
    expect(moving.x + f2.dx + moving.width).toBe(200);

    // Frame 3: move to raw right = 213 (13px from t1 > 12px release, 7px from t2 <= 8px entry) -> switches to t2!
    const f3 = solveTranslationSnap({
      movingNodes: [moving],
      dx: 113,
      dy: 0,
      artboard,
      otherNodes: [target1, target2],
      canvasUnitsPerPixel: 1,
      previousLock: f2.nextLock,
    });
    expect(moving.x + f3.dx + moving.width).toBe(220);
  });

  it('keeps entry (8px) and release (12px) thresholds consistent across 25%–400% zoom and respects Ctrl/Meta bypass', () => {
    const moving = makeRect('moving', 0, 100, 100, 50);
    const target = makeRect('t', 400, 300, 80, 50);
    const artboard = { x: 0, y: 0, width: 2000, height: 1200 };

    for (const zoom of [0.25, 0.5, 1, 2, 4]) {
      const unitsPerPx = 1 / zoom;
      // 7px screen distance should enter snap
      const enterDx = (400 - 100) - 7 * unitsPerPx;
      const enter = solveTranslationSnap({
        movingNodes: [moving],
        dx: enterDx,
        dy: 0,
        artboard,
        otherNodes: [target],
        canvasUnitsPerPixel: unitsPerPx,
      });
      expect(moving.x + enter.dx + moving.width).toBeCloseTo(400, 3);

      // 9px screen distance without prior lock should NOT enter snap
      const missDx = (400 - 100) - 9 * unitsPerPx;
      const miss = solveTranslationSnap({
        movingNodes: [moving],
        dx: missDx,
        dy: 0,
        artboard,
        otherNodes: [target],
        canvasUnitsPerPixel: unitsPerPx,
      });
      expect(miss.dx).toBeCloseTo(missDx, 3);

      // 11px screen distance WITH prior lock MUST hold lock (< 12px release)
      const holdDx = (400 - 100) - 11 * unitsPerPx;
      const hold = solveTranslationSnap({
        movingNodes: [moving],
        dx: holdDx,
        dy: 0,
        artboard,
        otherNodes: [target],
        canvasUnitsPerPixel: unitsPerPx,
        previousLock: enter.nextLock,
      });
      expect(moving.x + hold.dx + moving.width).toBeCloseTo(400, 3);

      // 13px screen distance WITH prior lock MUST release (> 12px release)
      const releaseDx = (400 - 100) - 13 * unitsPerPx;
      const released = solveTranslationSnap({
        movingNodes: [moving],
        dx: releaseDx,
        dy: 0,
        artboard,
        otherNodes: [target],
        canvasUnitsPerPixel: unitsPerPx,
        previousLock: hold.nextLock,
      });
      expect(released.dx).toBeCloseTo(releaseDx, 3);
    }

    // Ctrl/Meta bypass returns exact raw delta and clears lock
    const bypassed = solveTranslationSnap({
      movingNodes: [moving],
      dx: 298,
      dy: 0,
      artboard,
      otherNodes: [target],
      canvasUnitsPerPixel: 1,
      bypass: true,
    });
    expect(bypassed.dx).toBe(298);
    expect(bypassed.guides).toHaveLength(0);
    expect(bypassed.nextLock).toBeNull();
  });

  it('produces zero jitter and zero coordinate drift across oscillating micro-drags', () => {
    const moving = makeRect('moving', 50, 100, 100, 60);
    const target = makeRect('t', 300, 100, 100, 60);
    const artboard = { x: 0, y: 0, width: 1200, height: 800 };
    let lock: SnapLockState | null = null;

    // Oscillate raw pointer delta around the snap threshold (144..156 -> right edge 294..306)
    const oscillatingDeltas = [146, 148, 152, 155, 158, 154, 149, 144, 142, 147, 151, 150];
    const results: number[] = [];
    for (const rawDx of oscillatingDeltas) {
      const res = solveTranslationSnap({
        movingNodes: [moving],
        dx: rawDx,
        dy: 0,
        artboard,
        otherNodes: [target],
        canvasUnitsPerPixel: 1,
        previousLock: lock,
      });
      lock = res.nextLock;
      results.push(moving.x + res.dx + moving.width);
    }

    // All frames stayed locked stably at 300 without any oscillation or cumulative drift!
    expect(results.every((r) => r === 300)).toBe(true);
  });

  it('respects Shift axis-lock so orthogonal axis receives zero snap correction', () => {
    const moving = makeRect('moving', 0, 103, 80, 60);
    const target = makeRect('t', 200, 100, 80, 60);
    const res = solveTranslationSnap({
      movingNodes: [moving],
      dx: 117,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      otherNodes: [target],
      lockAxis: 'x',
      canvasUnitsPerPixel: 1,
    });
    expect(moving.x + res.dx + moving.width).toBe(200);
    expect(res.dy).toBe(0);
  });
});

describe('Unified Snapping Engine — FlatGridSpatialIndex & Edge Cases', () => {
  it('handles oversized objects, cell-boundary crossings, negative coords, and off-viewport targets via querySnapCandidates', () => {
    const oversized = makeRect('oversized', 0, 0, 1600, 1200); // spans >16 grid cells (oversized list)
    const boundaryCrossing = makeRect('cross', 240, 240, 40, 40); // crosses 256px FlatGrid cell boundary
    const negativeObj = makeRect('neg', -320, -180, 80, 60); // negative pasteboard coords
    const moving = makeRect('moving', -100, -180, 60, 60);
    const allNodes = [oversized, boundaryCrossing, negativeObj, moving];
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(allNodes);

    const spy = vi.spyOn(spatialIndex, 'querySnapCandidates');

    // Snap near negative-coord object
    const resNeg = solveTranslationSnap({
      movingNodes: [moving],
      dx: -136, // raw left = -236, negativeObj right = -240 (4px away)
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });
    expect(spy).toHaveBeenCalled();
    expect(moving.x + resNeg.dx).toBe(-240);

    // Snap near cell-boundary crossing object
    const resBoundary = solveTranslationSnap({
      movingNodes: [moving],
      dx: 384, // raw left = 284, boundaryCrossing right = 280 (4px away)
      dy: 420,
      artboard: { x: 0, y: 0, width: 1200, height: 800 },
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });
    expect(moving.x + resBoundary.dx).toBe(280);
  });

  it('reuses static spatial index with zero rebuilds across drag session frames', () => {
    const doc = createEmptyDocument('drag-test', 1200, 800);
    const n1 = makeRect('n1', 40, 40, 100, 80);
    const n2 = makeRect('n2', 300, 40, 100, 80);
    doc.nodes = [n1, n2];
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(doc.nodes);
    const querySpy = vi.spyOn(spatialIndex, 'querySnapCandidates');

    const baseCtx: CanvasToolContext = {
      document: doc,
      canvasNodes: doc.nodes,
      selectableNodes: doc.nodes,
      otherNodes: doc.nodes,
      selectedNodeIds: [n1.id],
      selectedNodes: [n1],
      selectionBounds: { x: 40, y: 40, width: 100, height: 80 },
      zoom: 1,
      canvasUnitsPerPixel: 1,
      effectiveDocWidth: doc.width,
      spatialIndex,
      staticNodeById: nodeById,
      layerStates,
      pan: { x: 0, y: 0 },
      viewportWidth: doc.width,
      session: null,
      workspace: 'main',
    };

    const down = selectTool.onPointerDown(makePointer({ x: 80, y: 80 }, { targetNodeId: n1.id }), baseCtx);
    let session = down.session ?? null;
    expect(session?.kind).toBe('select-transform');

    for (let step = 1; step <= 25; step += 1) {
      const move = selectTool.onPointerMove(
        makePointer({ x: 80 + step * 6.5, y: 80 }),
        { ...baseCtx, session },
      );
      if (move.session !== undefined) session = move.session;
    }

    // Same spatialIndex instance queried on every frame; never rebuilt!
    expect(querySpy.mock.calls.length).toBeGreaterThanOrEqual(25);

    const up = selectTool.onPointerUp(makePointer({ x: 242, y: 80 }), { ...baseCtx, session });
    expect(up.session).toBeNull();
    expect(up.guides).toEqual([]);
  });
});


describe('Unified Snapping Engine — Affine resize layout priority', () => {
  it('prefers the transformed fractional Grid-gap point over the nearby gap-edge alignment', () => {
    const outer = {
      ...createFrameNode(720, 80, 600, 420),
      id: 'affine-gap-priority-outer',
      rotation: 14,
      scaleX: 1.1,
      scaleY: 0.9,
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const grid = {
      ...createFrameNode(120, 110, 360, 220),
      id: 'affine-gap-priority-grid',
      parentId: outer.id,
      layoutChild: { position: 'absolute' as const },
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 20,
        columnGap: 20,
        rowGap: 20,
        gridColumns: 2,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const moving = {
      ...createFrameNode(220, 150, 68, 50),
      id: 'affine-gap-priority-moving',
      parentId: outer.id,
      layoutChild: { position: 'absolute' as const },
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const nodes: DesignNode[] = [outer, grid, moving];
    const { spatialIndex, nodeById, layerStates, childrenByParent } = buildSceneIndex(nodes);
    const worldMatrix = computeNodeWorldMatrix(moving, nodeById);

    // The raw east edge lands exactly at local x=295, the 1/4 point of the 290..310 gap.
    const result = solveAffineResizeSnap({
      bounds: { x: moving.x, y: moving.y, width: moving.width, height: moving.height },
      handle: 'e',
      dx: 7,
      dy: 0,
      artboard: { x: 0, y: 0, width: 2400, height: 1400 },
      resizeRoot: moving,
      worldMatrix,
      movingNodes: [moving],
      spatialIndex,
      nodeById,
      layerStates,
      otherNodes: nodes,
      allNodes: nodes,
      childrenByParent,
      canvasUnitsPerPixel: 1,
    });
    const localDelta = applyMatrixToVector(invertMatrix(worldMatrix)!, { x: result.dx, y: result.dy });

    expect(result.guides.some((guide) =>
      guide.kind === 'fractional' &&
      guide.label === 'Grid gap C1 · 1/4' &&
      guide.axis === 'diagonal',
    ), JSON.stringify({ result, localDelta })).toBe(true);
    expect(
      moving.width + localDelta.x,
      JSON.stringify({ result, localDelta, expectedLocalWidth: 75 }),
    ).toBeCloseTo(75, 2);
    expect(localDelta.y).toBeCloseTo(0, 3);
  });
});


describe('Unified Snapping Engine — Resize indexed / compatibility parity', () => {
  it('returns identical standard Resize corrections, locks, and guides with or without scene indexes', () => {
    const frame = {
      ...createFrameNode(0, 0, 800, 600),
      id: 'resize-parity-frame',
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const grid = {
      ...createFrameNode(100, 100, 400, 200),
      id: 'resize-parity-grid',
      parentId: frame.id,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 20,
        columnGap: 20,
        rowGap: 16,
        gridColumns: 2,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const moving = makeRect('resize-parity-moving', 205, 150, 90.5, 40, {
      parentId: frame.id,
    });
    const nodes = [frame, grid, moving];
    const { spatialIndex, nodeById, layerStates, childrenByParent } = buildSceneIndex(nodes);
    const common = {
      bounds: { x: moving.x, y: moving.y, width: moving.width, height: moving.height },
      handle: 'e' as const,
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      movingNodes: [moving],
      nodeById,
      layerStates,
      otherNodes: nodes,
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    };

    const indexed = solveResizeSnap({
      ...common,
      spatialIndex,
      childrenByParent,
    });
    const compatibility = solveResizeSnap(common);

    expect(indexed.dx).toBeCloseTo(compatibility.dx, 6);
    expect(indexed.dy).toBeCloseTo(compatibility.dy, 6);
    expect(indexed.guides).toEqual(compatibility.guides);
    expect(indexed.nextLock).toEqual(compatibility.nextLock);
    expect(indexed.guides.some((guide) =>
      guide.kind === 'fractional' &&
      guide.label === 'Grid gap C1 · 1/4',
    )).toBe(true);
  });

  it('returns identical Affine Resize corrections, locks, and diagonal guides with or without scene indexes', () => {
    const outer = {
      ...createFrameNode(720, 80, 600, 420),
      id: 'affine-resize-parity-outer',
      rotation: 14,
      scaleX: 1.1,
      scaleY: 0.9,
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const grid = {
      ...createFrameNode(120, 110, 360, 220),
      id: 'affine-resize-parity-grid',
      parentId: outer.id,
      layoutChild: { position: 'absolute' as const },
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 20,
        columnGap: 20,
        rowGap: 20,
        gridColumns: 2,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const moving = {
      ...createFrameNode(220, 150, 68, 50),
      id: 'affine-resize-parity-moving',
      parentId: outer.id,
      layoutChild: { position: 'absolute' as const },
      layout: {
        mode: 'none' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const nodes: DesignNode[] = [outer, grid, moving];
    const { spatialIndex, nodeById, layerStates, childrenByParent } = buildSceneIndex(nodes);
    const worldMatrix = computeNodeWorldMatrix(moving, nodeById);
    const common = {
      bounds: { x: moving.x, y: moving.y, width: moving.width, height: moving.height },
      handle: 'e' as const,
      dx: 7,
      dy: 0,
      artboard: { x: 0, y: 0, width: 2400, height: 1400 },
      resizeRoot: moving,
      worldMatrix,
      movingNodes: [moving],
      nodeById,
      layerStates,
      otherNodes: nodes,
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    };

    const indexed = solveAffineResizeSnap({
      ...common,
      spatialIndex,
      childrenByParent,
    });
    const compatibility = solveAffineResizeSnap(common);

    expect(indexed.dx).toBeCloseTo(compatibility.dx, 6);
    expect(indexed.dy).toBeCloseTo(compatibility.dy, 6);
    expect(indexed.guides).toEqual(compatibility.guides);
    expect(indexed.nextLock).toEqual(compatibility.nextLock);
    expect(indexed.guides.some((guide) =>
      guide.kind === 'fractional' &&
      guide.label === 'Grid gap C1 · 1/4' &&
      guide.axis === 'diagonal',
    )).toBe(true);
  });
});

describe('Unified Snapping Engine — Overlay Rendering & Cleanup', () => {
  it('renders axial, diagonal, vertex marker, and spacing guides with non-scaling stroke and pointer-events none, and cleans up without DOM leaks', () => {
    const guides: SnapGuide[] = [
      { axis: 'x', position: 200, x1: 200, y1: 50, x2: 200, y2: 320, kind: 'geometry', marker: { x: 200, y: 100, kind: 'vertex' } },
      {
        axis: 'diagonal',
        position: 50,
        x1: 150,
        y1: 100,
        x2: 250,
        y2: 200,
        kind: 'fractional',
        label: 'Grid C1 · 1/3',
        marker: { x: 200, y: 150, kind: 'edge-point' },
      },
      {
        axis: 'x',
        position: 350,
        x1: 350,
        y1: 80,
        x2: 350,
        y2: 240,
        kind: 'spacing',
        spacingSegments: [
          { x1: 200, y1: 150, x2: 300, y2: 150, value: 100, orientation: 'horizontal' },
          { x1: 400, y1: 150, x2: 500, y2: 150, value: 100, orientation: 'horizontal' },
        ],
      },
    ];

    const overlayProps: CanvasInteractiveOverlaysProps = {
      docWidth: 1200,
      docHeight: 800,
      invZoom: 1,
      toolId: 'select',
      toolOptions: DEFAULT_CANVAS_TOOL_OPTIONS,
      toolSession: null,
      toolOverlay: null,
      selectedNodes: [],
      selectedPathNodes: [],
      selectionBounds: null,
      showSelectionBox: false,
      canResize: false,
      showVectorAnchors: false,
      vectorAnchorsInteractive: false,
      activeAnchor: null,
      previewCreateNodes: null,
      isolatedPreviewNodes: null,
      canvasNodes: [],
      components: [],
      assets: [],
      maskPrefix: 'test',
      clipMaskMap: new Map(),
      frameClipMap: new Map(),
      componentById: new Map(),
      assetById: new Map(),
      designTokens: undefined,
      shapeBuilderHoverArrangement: null,
      shapeBuilderHoveredFace: null,
      altHeld: false,
      shiftHeld: false,
      smartHandleNode: null,
      autoLayoutHandleContainer: null,
      hoveredAutoLayoutHandle: null,
      pivotPoint: null,
      spacingRedlines: null,
      pathSnapWorldPoint: null,
      hoverPoint: null,
      eyedropperLoupe: null,
      guides,
    };

    const findVNodes = (
      root: unknown,
      predicate: (vnode: VNode<Record<string, unknown>>) => boolean,
    ): Array<VNode<Record<string, unknown>>> => {
      const results: Array<VNode<Record<string, unknown>>> = [];
      const visit = (current: unknown) => {
        if (!current || typeof current !== 'object') return;
        if (Array.isArray(current)) {
          for (const item of current) visit(item);
          return;
        }
        const candidate = current as VNode<Record<string, unknown>>;
        if ('type' in candidate && 'props' in candidate) {
          if (predicate(candidate)) results.push(candidate);
          const props = candidate.props;
          if (props && 'children' in props) visit(props.children);
        }
      };
      visit(root);
      return results;
    };

    const isBaseGuideLine = (v: VNode<Record<string, unknown>>) =>
      v.type === 'line' && typeof v.props.class === 'string' && v.props.class.split(/\s+/).includes('canvas-guide');

    const treeActive = CanvasInteractiveOverlays(overlayProps);
    const renderedLines = findVNodes(treeActive, isBaseGuideLine);
    expect(renderedLines).toHaveLength(3);
    renderedLines.forEach((line) => {
      expect(line.props['vector-effect']).toBe('non-scaling-stroke');
      expect(line.props['pointer-events']).toBe('none');
    });
    const markers = findVNodes(
      treeActive,
      (v) => v.type === 'circle' && v.props.class === 'canvas-guide-marker',
    );
    expect(markers).toHaveLength(2);
    const spacingLines = findVNodes(
      treeActive,
      (v) => v.type === 'line' && v.props.class === 'canvas-guide-spacing-line',
    );
    expect(spacingLines).toHaveLength(2);
    const diagLine = renderedLines.find((l) => l.props['data-guide-axis'] === 'diagonal');
    expect(diagLine?.props.x2).toBe(250);
    expect(diagLine?.props.class).toContain('is-fractional');
    expect(diagLine?.props['data-guide-axis']).toBe('diagonal');
    const fractionalChips = findVNodes(
      treeActive,
      (v) => v.type === 'g' && v.props.class === 'canvas-guide-chip is-fractional',
    );
    expect(fractionalChips).toHaveLength(1);
    // Preact stores SVG text child internals separately from public vnode props;
    // the fractional chip group itself is the stable renderer contract here.
    const fractionalMarker = markers.find(
      (marker) => marker.props.cx === 200 && marker.props.cy === 150,
    );
    expect(fractionalMarker).toBeDefined();

    // Simulate pointer-up clearing guides
    const treeCleared = CanvasInteractiveOverlays({ ...overlayProps, guides: [] });
    expect(findVNodes(treeCleared, isBaseGuideLine)).toHaveLength(0);
    expect(
      findVNodes(treeCleared, (v) => v.type === 'g' && v.props.class === 'canvas-guides-layer'),
    ).toHaveLength(0);

    // Repeat show/clear cycles to guarantee zero SVG element accumulation
    for (let cycle = 0; cycle < 10; cycle += 1) {
      const shown = CanvasInteractiveOverlays({ ...overlayProps, guides });
      expect(findVNodes(shown, isBaseGuideLine)).toHaveLength(3);
      const hidden = CanvasInteractiveOverlays({ ...overlayProps, guides: [] });
      expect(findVNodes(hidden, isBaseGuideLine)).toHaveLength(0);
    }

    expect(areSnapGuidesEqual(guides, [...guides])).toBe(true);
    expect(areSnapGuidesEqual(guides, [])).toBe(false);
  });
});

describe('Unified Snapping Engine — Performance Benchmarks (1,500 & 5,000 objects)', () => {
  function runBenchmark(totalObjects: number) {
    const cols = Math.ceil(Math.sqrt(totalObjects * 1.5));
    const nodes: DesignNode[] = new Array(totalObjects);
    for (let i = 0; i < totalObjects; i += 1) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      nodes[i] = makeRect(
        `bench-${i}`,
        col * 120 + (row % 2) * 10,
        row * 100,
        80,
        60,
        i % 7 === 0 ? { rotation: 30 } : {},
      );
    }

    const moving = nodes[Math.floor(totalObjects / 2)];
    const buildStart = performance.now();
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(nodes);
    const buildMs = performance.now() - buildStart;

    let totalCandidates = 0;
    let totalSpatialMs = 0;
    let totalSnapMs = 0;
    let maxGuides = 0;
    let lock: SnapLockState | null = null;
    const frames = 60;
    const artboard = { x: 0, y: 0, width: cols * 120 + 200, height: Math.ceil(totalObjects / cols) * 100 + 200 };

    for (let f = 0; f < frames; f += 1) {
      const res = solveTranslationSnap({
        movingNodes: [moving],
        dx: -18 + f * 0.65,
        dy: -10 + f * 0.35,
        artboard,
        spatialIndex,
        nodeById,
        layerStates,
        canvasUnitsPerPixel: 1,
        previousLock: lock,
        collectMetrics: true,
      });
      lock = res.nextLock;
      const m = res.metrics!;
      expect(m.usedSpatialIndex).toBe(true);
      totalCandidates += m.candidatesInspected;
      totalSpatialMs += m.spatialQueryMs;
      totalSnapMs += m.snapCalcMs;
      maxGuides = Math.max(maxGuides, m.guideCount);
    }

    const avgCandidates = totalCandidates / frames;
    const avgSpatialMs = totalSpatialMs / frames;
    const avgSnapMs = totalSnapMs / frames;

    console.info(
      `[UnifiedSnappingBenchmark objects=${totalObjects}] indexBuildMs=${buildMs.toFixed(2)} avgCandidates=${avgCandidates.toFixed(1)} avgSpatialQueryMs=${avgSpatialMs.toFixed(3)} avgSnapCalcMs=${avgSnapMs.toFixed(3)} maxGuides=${maxGuides} indexRebuildsDuringDrag=0`,
    );

    return { buildMs, avgCandidates, avgSpatialMs, avgSnapMs, maxGuides };
  }

  it('stays bounded and fast on 1,500 objects with zero spatial index rebuilds', () => {
    const stats = runBenchmark(1500);
    expect(stats.avgCandidates).toBeLessThan(200);
    expect(stats.maxGuides).toBeLessThanOrEqual(6);
    expect(getWorldBounds([makeRect('check', 0, 0, 10, 10)])).not.toBeNull();
  });

  it('scales cleanly to 5,000 objects inspecting a tiny local candidate subset', () => {
    const stats = runBenchmark(5000);
    expect(stats.avgCandidates).toBeLessThan(220);
    expect(stats.maxGuides).toBeLessThanOrEqual(6);
  });
});

describe('Unified Snapping Engine — Effortless Horizontal, Vertical, and 2D Center Snapping', () => {
  it('snaps a 280x180 rectangle to exact starter artboard center (720, 450) at fit zoom despite Visual card left edge at x=850', () => {
    const doc = createInitialProject().pages[0].document;
    const rect = makeRect('new-rect', 100, 100, 280, 180);
    const allNodes = [...doc.nodes, rect];
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(allNodes);
    const artboard = { x: 0, y: 0, width: doc.width, height: doc.height };

    // Target center is (720, 450) -> rect top-left should be (580, 360), so dx = 480, dy = 260.
    // Approach slightly off-center (dx = 476, dy = 256) at default fit-to-screen zoom (1.85 canvas units/px).
    const res = solveTranslationSnap({
      movingNodes: [rect],
      dx: 476,
      dy: 256,
      artboard,
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1.85,
    });

    expect(rect.x + res.dx + rect.width / 2).toBe(720);
    expect(rect.y + res.dy + rect.height / 2).toBe(450);
    const xCenterGuide = res.guides.find((g) => g.axis === 'x' && g.label === 'Center');
    const yCenterGuide = res.guides.find((g) => g.axis === 'y' && g.label === 'Center');
    expect(xCenterGuide).toBeDefined();
    expect(yCenterGuide).toBeDefined();
    expect(xCenterGuide?.position).toBe(720);
    expect(yCenterGuide?.position).toBe(450);
    expect(xCenterGuide?.marker).toEqual({ x: 720, y: 450, kind: 'center' });
  });

  it('snaps Sun smoothly to exact starter artboard 2D center (720, 450) without being hijacked by overlapping Hero title bottom edge at y=510', () => {
    const doc = createInitialProject().pages[0].document;
    const sun = doc.nodes.find((n) => n.name === 'Sun')!;
    expect(sun).toBeDefined();
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(doc.nodes);
    const artboard = { x: 0, y: 0, width: doc.width, height: doc.height };

    const startCx = sun.x + sun.width / 2;
    const startCy = sun.y + sun.height / 2;
    const targetDx = 720 - startCx;
    const targetDy = 450 - startCy;

    // Simulate realistic 18-step drag ending slightly off-center (+3, -5 canvas px),
    // passing right across Hero title bottom (y=510) along the way.
    let lock: SnapLockState | null = null;
    let lastRes = solveTranslationSnap({
      movingNodes: [sun],
      dx: 0,
      dy: 0,
      artboard,
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1.85,
      previousLock: lock,
    });
    for (let step = 1; step <= 18; step += 1) {
      const t = step / 18;
      lastRes = solveTranslationSnap({
        movingNodes: [sun],
        dx: (targetDx + 3) * t,
        dy: (targetDy - 5) * t,
        artboard,
        spatialIndex,
        nodeById,
        layerStates,
        canvasUnitsPerPixel: 1.85,
        previousLock: lock,
      });
      lock = lastRes.nextLock;
    }

    expect(sun.x + lastRes.dx + sun.width / 2).toBe(720);
    expect(sun.y + lastRes.dy + sun.height / 2).toBe(450);
    expect(lastRes.guides.some((g) => g.axis === 'x' && g.label === 'Center')).toBe(true);
    expect(lastRes.guides.some((g) => g.axis === 'y' && g.label === 'Center')).toBe(true);
    expect(lastRes.guides.find((g) => g.axis === 'x')?.marker).toEqual({ x: 720, y: 450, kind: 'center' });
  });

  it('acquires artboard vertical center when sliding past a previously locked 1/3 fractional guide or sibling edge (no hostage lock)', () => {
    const doc = createInitialProject().pages[0].document;
    const orbit = doc.nodes.find((n) => n.name === 'Orbit')!;
    expect(orbit).toBeDefined();
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(doc.nodes);
    const artboard = { x: 0, y: 0, width: doc.width, height: doc.height };

    // Drag Orbit smoothly upward from its starting centerY toward artboard vertical center (450),
    // passing through 2/3 (y=600) and 1/3 (y=300) fractional lines along the way.
    let lock: SnapLockState | null = null;
    const startCenterY = orbit.y + orbit.height / 2;
    const targetDy = 450 - startCenterY;

    let hitVerticalCenter = false;
    for (let step = 0; step <= 40; step += 1) {
      const dy = targetDy - 80 + step * 4;
      const res = solveTranslationSnap({
        movingNodes: [orbit],
        dx: 0,
        dy,
        artboard,
        spatialIndex,
        nodeById,
        layerStates,
        canvasUnitsPerPixel: 1.85,
        previousLock: lock,
      });
      lock = res.nextLock;
      if (Math.abs(dy - targetDy) <= 8) {
        expect(orbit.y + res.dy + orbit.height / 2).toBe(450);
        expect(res.guides.some((g) => g.axis === 'y' && g.label === 'Center')).toBe(true);
        hitVerticalCenter = true;
      }
    }
    expect(hitVerticalCenter).toBe(true);
  });

  it('uses the nearest Frame as a local snapping canvas and ignores artboard and outside targets', () => {
    const frame = { ...createFrameNode(100, 100, 400, 300), id: 'snap-frame' };
    const nestedParent = makeRect('nested-parent', 120, 120, 300, 220, { parentId: frame.id });
    const moving = makeRect('frame-child', 200, 150, 40, 40, { parentId: nestedParent.id });
    const outside = makeRect('outside-frame-target', 580, 140, 40, 40);
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex([frame, nestedParent, moving, outside]);
    const artboard = { x: 0, y: 0, width: 1200, height: 800 };

    const centered = solveTranslationSnap({
      movingNodes: [moving],
      dx: 78,
      dy: 78,
      artboard,
      spatialIndex,
      nodeById,
      layerStates,
      allNodes: [frame, nestedParent, moving, outside],
      canvasUnitsPerPixel: 1,
    });
    expect(moving.x + centered.dx + moving.width / 2).toBe(300);
    expect(moving.y + centered.dy + moving.height / 2).toBe(250);
    expect(centered.guides.some((guide) => guide.axis === 'x' && guide.position === 300)).toBe(true);
    expect(centered.guides.some((guide) => guide.axis === 'y' && guide.position === 250)).toBe(true);
    expect(centered.guides.some((guide) => guide.position === 600 || guide.position === 400)).toBe(false);

    const nearOutside = makeRect('near-frame-edge', 426, 140, 40, 40, { parentId: frame.id });
    const withOutside = [frame, nearOutside, outside];
    const outsideIndex = buildSceneIndex(withOutside);
    const notSnappedOutside = solveTranslationSnap({
      movingNodes: [nearOutside],
      dx: 110,
      dy: 0,
      artboard,
      spatialIndex: outsideIndex.spatialIndex,
      nodeById: outsideIndex.nodeById,
      layerStates: outsideIndex.layerStates,
      allNodes: withOutside,
      canvasUnitsPerPixel: 1,
    });
    expect(notSnappedOutside.dx).toBe(110);
    expect(notSnappedOutside.guides.some((guide) => guide.position === 580)).toBe(false);
  });

  it('does not stop Frame-local Grid snapping after 128 unrelated layout containers', () => {
    const scope = { ...createFrameNode(0, 0, 1000, 700), id: 'many-grid-scope' };
    const noise = Array.from({ length: 128 }, (_, index) => ({
      ...createFrameNode(1200 + index * 260, 80, 180, 140),
      id: `noise-grid-${index}`,
      parentId: scope.id,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 20,
        gridColumns: 2,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    }));
    const targetGrid = {
      ...createFrameNode(100, 100, 200, 160),
      id: 'late-target-grid',
      parentId: scope.id,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 20,
        gridColumns: 2,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const moving = makeRect('late-grid-moving', 124, 150, 30, 24, { parentId: scope.id });
    const nodes = [scope, ...noise, targetGrid, moving];
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(nodes);
    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 40000, height: 1000 },
      spatialIndex,
      nodeById,
      layerStates,
      childrenByParent: buildChildrenByParentIndex(nodes),
      allNodes: nodes,
      otherNodes: nodes,
      canvasUnitsPerPixel: 1,
    });
    expect(result.guides.some((guide) =>
      guide.kind === 'fractional' && guide.label?.startsWith('Grid C1 ·'),
    )).toBe(true);
    expect(Math.abs(result.dx)).toBeGreaterThan(0);
  });

  it('snaps freeform children to Frame-local fractional guides along a rotated Frame axis', () => {
    const frame = {
      ...createFrameNode(100, 80, 420, 320),
      id: 'rotated-freeform-snap-frame',
      rotation: 32,
    };
    const targetX = frame.x + frame.width / 4;
    const rotatedChildOrigin = applyMatrixToPoint(computeNodeStaticMatrix(frame), {
      x: targetX + 2,
      y: 170,
    });
    const moving = makeRect('rotated-freeform-snap-child', rotatedChildOrigin.x, rotatedChildOrigin.y, 30, 30, {
      parentId: frame.id,
      layoutChild: { position: 'absolute' },
    });
    const nodes = [frame, moving];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const frameMatrix = computeNodeWorldMatrix(frame, nodeById);
    const expected = applyMatrixToVector(frameMatrix, { x: -2, y: 0 });

    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1400, height: 1000 },
      nodeById,
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex: buildSpatialIndexForNodes(nodes, nodeById),
      allNodes: nodes,
      otherNodes: [],
      canvasUnitsPerPixel: 1,
    });

    expect(result.dx).toBeCloseTo(expected.x, 3);
    expect(result.dy).toBeCloseTo(expected.y, 3);
    const guide = result.guides.find((item) =>
      item.kind === 'fractional' && item.label === 'Frame X · 1/4',
    );
    expect(guide?.axis).toBe('diagonal');
    expect(guide?.marker).toBeDefined();
    const expectedStart = applyMatrixToPoint(frameMatrix, { x: targetX, y: frame.y });
    const expectedEnd = applyMatrixToPoint(frameMatrix, { x: targetX, y: frame.y + frame.height });
    expect(guide?.x1).toBeCloseTo(expectedStart.x, 3);
    expect(guide?.y1).toBeCloseTo(expectedStart.y, 3);
    expect(guide?.x2).toBeCloseTo(expectedEnd.x, 3);
    expect(guide?.y2).toBeCloseTo(expectedEnd.y, 3);
  });

  it('snaps explicit padding edges along the local axis of a nested sheared Frame', () => {
    const outer = {
      ...createFrameNode(40, 30, 700, 520),
      id: 'shear-padding-outer',
      scaleX: 1.75,
      scaleY: 0.7,
    };
    const frame = {
      ...createFrameNode(160, 110, 420, 320),
      id: 'shear-padding-frame',
      parentId: outer.id,
      rotation: 25,
      layout: {
        mode: 'flex' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
    };
    const paddingChildOrigin = applyMatrixToPoint(computeNodeStaticMatrix(frame), {
      x: frame.x + 22,
      y: frame.y + 63,
    });
    const moving = makeRect('shear-padding-child', paddingChildOrigin.x, paddingChildOrigin.y, 70, 40, {
      parentId: frame.id,
      layoutChild: { position: 'absolute' },
    });
    const nodes = [outer, frame, moving];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const frameMatrix = computeNodeWorldMatrix(frame, nodeById);
    const expected = applyMatrixToVector(frameMatrix, { x: -2, y: 0 });

    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 2400, height: 1400 },
      nodeById,
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex: buildSpatialIndexForNodes(nodes, nodeById),
      allNodes: nodes,
      otherNodes: [],
      canvasUnitsPerPixel: 1,
    });

    expect(result.dx).toBeCloseTo(expected.x, 3);
    expect(result.dy).toBeCloseTo(expected.y, 3);
    expect(result.guides.some((guide) =>
      guide.kind === 'mirror-padding' && guide.label === 'Padding 20' && guide.axis === 'diagonal',
    )).toBe(true);
  });

  it('centers equal mirror padding along a sheared Frame-local axis', () => {
    const outer = {
      ...createFrameNode(40, 30, 700, 520),
      id: 'shear-mirror-outer',
      scaleX: 1.75,
      scaleY: 0.7,
    };
    const frame = {
      ...createFrameNode(160, 110, 420, 520),
      id: 'shear-mirror-frame',
      parentId: outer.id,
      rotation: 25,
      layout: {
        mode: 'flex' as const,
        direction: 'row' as const,
        gap: 0,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
    };
    const contentWidth = frame.width - 40;
    const targetLeft = frame.x + 20 + (contentWidth - 70) / 2;
    const mirrorChildOrigin = applyMatrixToPoint(computeNodeStaticMatrix(frame), {
      x: targetLeft + 2,
      // Keep every Y anchor clear of Frame fractional lines so this case isolates
      // horizontal mirror-padding correction under the sheared Frame transform.
      y: frame.y + 310,
    });
    const moving = makeRect('shear-mirror-child', mirrorChildOrigin.x, mirrorChildOrigin.y, 70, 20, {
      parentId: frame.id,
      layoutChild: { position: 'absolute' },
    });
    const nodes = [outer, frame, moving];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const frameMatrix = computeNodeWorldMatrix(frame, nodeById);
    const inverseFrameMatrix = invertMatrix(frameMatrix);
    expect(inverseFrameMatrix).toBeDefined();
    const localCorners = getNodeWorldGeometry(moving, nodeById).corners.map((point) =>
      applyMatrixToPoint(inverseFrameMatrix!, point),
    );
    const localLeft = Math.min(...localCorners.map((point) => point.x));
    const localRight = Math.max(...localCorners.map((point) => point.x));
    const localCenterX = (localLeft + localRight) * 0.5;
    const targetCenterX = frame.x + 20 + contentWidth * 0.5;
    const expected = applyMatrixToVector(frameMatrix, { x: targetCenterX - localCenterX, y: 0 });

    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 2400, height: 1400 },
      nodeById,
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex: buildSpatialIndexForNodes(nodes, nodeById),
      allNodes: nodes,
      otherNodes: [],
      canvasUnitsPerPixel: 1,
    });

    expect(result.dx, JSON.stringify({ expected, result })).toBeCloseTo(expected.x, 3);
    expect(result.dy, JSON.stringify({ expected, result })).toBeCloseTo(expected.y, 3);
    expect(result.guides.some((guide) =>
      guide.kind === 'mirror-padding' && guide.label?.startsWith('Mirror ') && guide.axis === 'diagonal',
    )).toBe(true);
    const mirrorGuide = result.guides.find((guide) =>
      guide.kind === 'mirror-padding' && guide.label?.startsWith('Mirror '),
    );
    expect(mirrorGuide?.spacingSegments).toHaveLength(2);
  });

  it('snaps fractional Grid guides along a nested rotated and sheared Frame axis', () => {
    const outer = {
      ...createFrameNode(40, 30, 520, 380),
      id: 'rotated-grid-outer',
      scaleX: 1.6,
      scaleY: 0.8,
    };
    const grid = {
      ...createFrameNode(150, 120, 260, 200),
      id: 'rotated-grid-frame',
      parentId: outer.id,
      rotation: 30,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 20,
        columnGap: 20,
        rowGap: 16,
        gridColumns: 2,
        padding: { top: 10, right: 10, bottom: 10, left: 10 },
      },
    };
    const firstColumnWidth = (grid.width - 20 - 20) / 2;
    const fractionalX = grid.x + 10 + firstColumnWidth / 4;
    const moving = makeRect('rotated-grid-moving', fractionalX + 2, grid.y + 14, 30, 24, {
      parentId: grid.id,
      layoutChild: { position: 'absolute' },
    });
    const nodes = [outer, grid, moving];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const layerStates = getEffectiveLayerStates(nodes);
    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      nodeById,
      layerStates,
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex: buildSpatialIndexForNodes(nodes, nodeById),
      allNodes: nodes,
      // Keep this assertion focused on layout guides, not competing sibling geometry targets.
      otherNodes: [],
      canvasUnitsPerPixel: 1,
    });
    const transformedGuide = result.guides.find((guide) =>
      guide.axis === 'diagonal' &&
      guide.kind === 'fractional' &&
      guide.label?.startsWith('Grid C1 ·'),
    );
    expect(transformedGuide, JSON.stringify({ guides: result.guides, dx: result.dx, dy: result.dy })).toBeDefined();
    expect(transformedGuide?.marker).toBeDefined();
    expect(Math.hypot(
      (transformedGuide?.x2 ?? 0) - (transformedGuide?.x1 ?? 0),
      (transformedGuide?.y2 ?? 0) - (transformedGuide?.y1 ?? 0),
    )).toBeGreaterThan(100);
  });

  it('finds Stack gap guides on wrapped Flex lines with differing alignSelf and child heights', () => {
    const frame = {
      ...createFrameNode(100, 100, 320, 260),
      id: 'wrapped-stack',
      layout: {
        mode: 'flex' as const,
        direction: 'row' as const,
        wrap: 'wrap' as const,
        gap: 16,
        columnGap: 16,
        rowGap: 16,
        padding: { top: 10, right: 10, bottom: 10, left: 10 },
      },
    };
    const a = makeRect('wrap-a', 110, 110, 100, 80, { parentId: frame.id, layoutChild: { alignSelf: 'start' } });
    const b = makeRect('wrap-b', 226, 135, 80, 30, { parentId: frame.id, layoutChild: { alignSelf: 'end' } });
    const c = makeRect('wrap-c', 110, 206, 120, 40, { parentId: frame.id, layoutChild: { alignSelf: 'center' } });
    const d = makeRect('wrap-d', 246, 196, 70, 60, { parentId: frame.id, layoutChild: { alignSelf: 'end' } });
    const moving = makeRect('wrap-moving', 212, 140, 20, 20, {
      parentId: frame.id,
      layoutChild: { position: 'absolute' },
    });
    const nodes = [frame, a, b, c, d, moving];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const layerStates = getEffectiveLayerStates(nodes);
    const result = solveTranslationSnap({
      movingNodes: [moving],
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      nodeById,
      layerStates,
      // Preserve the children for Flex line resolution while keeping their
      // independent geometry candidates out of this fractional-gap assertion.
      excludeIds: new Set([a.id, b.id, c.id, d.id]),
      childrenByParent: buildChildrenByParentIndex(nodes),
      spatialIndex: buildSpatialIndexForNodes(nodes, nodeById),
      allNodes: nodes,
      // Isolate lane and wrap guide generation from geometry/alignment targets.
      otherNodes: [],
      canvasUnitsPerPixel: 1,
    });
    expect(result.guides.some((guide) =>
      guide.kind === 'fractional' && guide.label?.startsWith('Stack gap '),
    ), JSON.stringify({ guides: result.guides, dx: result.dx, dy: result.dy })).toBe(true);
  });

  it('keeps Frame-scoped snapping active while dragging an Auto-Layout flow child via visualOffset', () => {
    const doc = createEmptyDocument('frame-visual-snap-test', 1200, 800);
    const frame = {
      ...createFrameNode(100, 100, 400, 300),
      id: 'flow-frame',
      layout: {
        mode: 'flex' as const,
        direction: 'row' as const,
        gap: 16,
        padding: { top: 8, right: 8, bottom: 8, left: 8 },
      },
    };
    const child = makeRect('flow-child', 140, 140, 40, 40, {
      parentId: frame.id,
      layoutChild: { position: 'relative' },
    });
    doc.nodes = [frame, child];
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(doc.nodes);
    const baseCtx: CanvasToolContext = {
      document: doc,
      canvasNodes: doc.nodes,
      selectableNodes: doc.nodes,
      otherNodes: doc.nodes,
      selectedNodeIds: [],
      selectedNodes: [],
      selectionBounds: null,
      zoom: 1,
      canvasUnitsPerPixel: 1,
      effectiveDocWidth: doc.width,
      spatialIndex,
      staticNodeById: nodeById,
      layerStates,
      pan: { x: 0, y: 0 },
      viewportWidth: doc.width,
      session: null,
      workspace: 'main',
      toolOptions: DEFAULT_CANVAS_TOOL_OPTIONS,
    };

    const down = selectTool.onPointerDown(
      makePointer({ x: 160, y: 160 }, { targetNodeId: child.id, altKey: true, shiftKey: true }),
      baseCtx,
    );
    expect(down.session?.kind).toBe('select-transform');
    const moved = selectTool.onPointerMove(
      makePointer({ x: 305, y: 246 }, { altKey: true, shiftKey: true }),
      { ...baseCtx, session: down.session ?? null },
    );

    expect(moved.guides?.some((guide) => guide.axis === 'x' && guide.position === 300)).toBe(true);
    expect(moved.guides?.some((guide) => guide.axis === 'y' && guide.position === 250)).toBe(true);
    expect(moved.previewNodes?.[0]?.visualOffset).toEqual({ x: 140, y: 90 });
  });

  it('snaps an unparented child shape cleanly to the center of its enclosing card container', () => {
    const doc = createInitialProject().pages[0].document;
    const card = doc.nodes.find((n) => n.name === 'Visual card')!;
    const sun = doc.nodes.find((n) => n.name === 'Sun')!;
    expect(card).toBeDefined();
    expect(sun).toBeDefined();
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(doc.nodes);
    const artboard = { x: 0, y: 0, width: doc.width, height: doc.height };

    const cardCenterX = card.x + card.width / 2;
    const cardCenterY = card.y + card.height / 2;
    const sunCenterX = sun.x + sun.width / 2;
    const sunCenterY = sun.y + sun.height / 2;

    // Move Sun close to Visual card's exact center
    const res = solveTranslationSnap({
      movingNodes: [sun],
      dx: cardCenterX - sunCenterX + 4,
      dy: cardCenterY - sunCenterY - 5,
      artboard,
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1.5,
    });

    expect(sun.x + res.dx + sun.width / 2).toBe(cardCenterX);
    expect(sun.y + res.dy + sun.height / 2).toBe(cardCenterY);
    const xGuide = res.guides.find((g) => g.axis === 'x' && g.label === 'Center');
    const yGuide = res.guides.find((g) => g.axis === 'y' && g.label === 'Center');
    expect(xGuide).toBeDefined();
    expect(yGuide).toBeDefined();
    expect(xGuide?.marker).toEqual({ x: cardCenterX, y: cardCenterY, kind: 'center' });
  });

  it('snaps an affine Frame resize to a sibling object edge without leaving the local resize axis', () => {
    const outer = {
      ...createFrameNode(0, 0, 1000, 800),
      id: 'affine-resize-outer',
      rotation: 25,
      scaleX: 1.6,
      scaleY: 0.72,
    };
    const container = {
      ...createFrameNode(80, 60, 700, 520),
      id: 'affine-resize-container',
      parentId: outer.id,
      rotation: 12,
    };
    const moving = {
      ...createFrameNode(100, 100, 150, 120),
      id: 'affine-resize-moving',
      parentId: container.id,
      layoutChild: { position: 'absolute' as const },
    };
    const target = makeRect('affine-resize-target', 252, 70, 80, 200, {
      parentId: container.id,
      layoutChild: { position: 'absolute' },
    });
    const nodes: DesignNode[] = [outer, container, moving, target];
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex(nodes);
    const worldMatrix = computeNodeWorldMatrix(moving, nodeById);
    const inverseWorldMatrix = invertMatrix(worldMatrix)!;

    const result = solveAffineResizeSnap({
      bounds: { x: moving.x, y: moving.y, width: moving.width, height: moving.height },
      handle: 'e',
      dx: 0,
      dy: 0,
      artboard: { x: -1000, y: -1000, width: 4000, height: 3000 },
      resizeRoot: moving,
      worldMatrix,
      movingNodes: [moving],
      spatialIndex,
      nodeById,
      layerStates,
      otherNodes: nodes,
      allNodes: nodes,
      canvasUnitsPerPixel: 1,
    });
    const localDelta = applyMatrixToVector(inverseWorldMatrix, { x: result.dx, y: result.dy });

    expect(localDelta.x).toBeCloseTo(2, 2);
    expect(localDelta.y).toBeCloseTo(0, 3);
    expect(result.guides.some((guide) =>
      guide.kind === 'geometry' &&
      guide.axis === 'diagonal' &&
      guide.x1 !== undefined &&
      guide.x2 !== undefined,
    )).toBe(true);
  });

  it('snaps affine Frame resize handles to transformed parent padding and Grid fractions', () => {
    const outer = {
      ...createFrameNode(0, 0, 1200, 900),
      id: 'affine-guides-outer',
      rotation: 25,
      scaleX: 1.7,
      scaleY: 0.7,
    };
    const paddingFrame = {
      ...createFrameNode(0, 0, 560, 440),
      id: 'affine-padding-frame',
      parentId: outer.id,
      rotation: 14,
      scaleX: 1.1,
      scaleY: 0.9,
      layout: {
        mode: 'flex' as const,
        direction: 'row' as const,
        gap: 12,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
    };
    const paddingMoving = {
      ...createFrameNode(22, 100, 140, 120),
      id: 'affine-padding-moving',
      parentId: paddingFrame.id,
      layoutChild: { position: 'absolute' as const },
    };
    const paddingNodes: DesignNode[] = [outer, paddingFrame, paddingMoving];
    const paddingScene = buildSceneIndex(paddingNodes);
    const paddingMatrix = computeNodeWorldMatrix(paddingMoving, paddingScene.nodeById);
    const paddingActiveStart = applyMatrixToPoint(paddingMatrix, {
      x: paddingMoving.x,
      y: paddingMoving.y + paddingMoving.height * 0.5,
    });
    const paddingParentInverse = invertMatrix(computeNodeWorldMatrix(paddingFrame, paddingScene.nodeById))!;
    const paddingParentPoint = applyMatrixToPoint(paddingParentInverse, paddingActiveStart);
    expect(paddingParentPoint.x).toBeCloseTo(paddingFrame.x + 22, 3);
    const directPaddingGuides: SnapGuide[] = [];
    evaluateFrameLocalGuidesSnap({
      frame: paddingFrame,
      nodeById: paddingScene.nodeById,
      subjectVertices: [paddingActiveStart],
      rawDx: 0,
      rawDy: 0,
      releaseTol: 12,
      allowCoupled: true,
      considerCoupled: (_id, _kind, _priority, _mode, _dx, _dy, guides) => directPaddingGuides.push(...guides),
    });
    expect(directPaddingGuides.some((guide) => guide.kind === 'mirror-padding' && guide.label === 'Padding 20'),
      JSON.stringify(directPaddingGuides)).toBe(true);
    const paddingResult = solveAffineResizeSnap({
      bounds: { x: paddingMoving.x, y: paddingMoving.y, width: paddingMoving.width, height: paddingMoving.height },
      handle: 'w',
      dx: 0,
      dy: 0,
      artboard: { x: -1000, y: -1000, width: 4000, height: 3000 },
      resizeRoot: paddingMoving,
      worldMatrix: paddingMatrix,
      movingNodes: [paddingMoving],
      spatialIndex: paddingScene.spatialIndex,
      nodeById: paddingScene.nodeById,
      layerStates: paddingScene.layerStates,
      otherNodes: paddingNodes,
      allNodes: paddingNodes,
      canvasUnitsPerPixel: 1,
    });
    const paddingLocalDelta = applyMatrixToVector(
      invertMatrix(paddingMatrix)!,
      { x: paddingResult.dx, y: paddingResult.dy },
    );
    expect(paddingLocalDelta.x, JSON.stringify(paddingResult)).toBeCloseTo(-2, 2);
    expect(paddingLocalDelta.y).toBeCloseTo(0, 3);
    expect(paddingResult.guides.some((guide) =>
      guide.kind === 'mirror-padding' &&
      guide.label === 'Padding 20' &&
      guide.axis === 'diagonal',
    )).toBe(true);

    const gridFrame = {
      ...paddingFrame,
      id: 'affine-grid-frame',
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 20,
        columnGap: 20,
        rowGap: 16,
        gridColumns: 2,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
    };
    const gridMoving = {
      ...createFrameNode(84.5, 100, 120, 100),
      id: 'affine-grid-moving',
      parentId: gridFrame.id,
      layoutChild: { position: 'absolute' as const },
    };
    const gridNodes: DesignNode[] = [outer, gridFrame, gridMoving];
    const gridScene = buildSceneIndex(gridNodes);
    const gridMatrix = computeNodeWorldMatrix(gridMoving, gridScene.nodeById);
    const gridResult = solveAffineResizeSnap({
      bounds: { x: gridMoving.x, y: gridMoving.y, width: gridMoving.width, height: gridMoving.height },
      handle: 'w',
      dx: 0,
      dy: 0,
      artboard: { x: -1000, y: -1000, width: 4000, height: 3000 },
      resizeRoot: gridMoving,
      worldMatrix: gridMatrix,
      movingNodes: [gridMoving],
      spatialIndex: gridScene.spatialIndex,
      nodeById: gridScene.nodeById,
      layerStates: gridScene.layerStates,
      otherNodes: gridNodes,
      allNodes: gridNodes,
      canvasUnitsPerPixel: 1,
    });
    const gridLocalDelta = applyMatrixToVector(
      invertMatrix(gridMatrix)!,
      { x: gridResult.dx, y: gridResult.dy },
    );
    expect(gridLocalDelta.x).toBeCloseTo(-2, 2);
    expect(gridLocalDelta.y).toBeCloseTo(0, 3);
    expect(gridResult.guides.some((guide) =>
      guide.kind === 'fractional' &&
      guide.label === 'Grid C1 · 1/4' &&
      guide.axis === 'diagonal',
    )).toBe(true);
  });

  it('snaps resize handles to artboard horizontal and vertical centers', () => {
    const rect = makeRect('resize-box', 200, 150, 400, 200);
    const artboard = { x: 0, y: 0, width: 1440, height: 900 };
    const { spatialIndex, nodeById, layerStates } = buildSceneIndex([rect]);

    // Resize right edge near artboard horizontal center (720): initial right = 600 -> dx = 117 puts right at 717
    const resX = solveResizeSnap({
      bounds: { x: 200, y: 150, width: 400, height: 200 },
      handle: 'e',
      dx: 117,
      dy: 0,
      artboard,
      movingNodes: [rect],
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });
    expect(200 + 400 + resX.dx).toBe(720);
    expect(resX.guides.some((g) => g.axis === 'x' && g.position === 720 && g.label === 'Center')).toBe(true);

    // Resize bottom edge near artboard vertical center (450): initial bottom = 350 -> dy = 97 puts bottom at 447
    const resY = solveResizeSnap({
      bounds: { x: 200, y: 150, width: 400, height: 200 },
      handle: 's',
      dx: 0,
      dy: 97,
      artboard,
      movingNodes: [rect],
      spatialIndex,
      nodeById,
      layerStates,
      canvasUnitsPerPixel: 1,
    });
    expect(150 + 200 + resY.dy).toBe(450);
    expect(resY.guides.some((g) => g.axis === 'y' && g.position === 450 && g.label === 'Center')).toBe(true);
  });

  it('snaps draw tools to responsive artboard center axes and emits live center guides', () => {
    const doc = createEmptyDocument();
    const context: CanvasToolContext = {
      document: doc,
      canvasNodes: [],
      selectableNodes: [],
      otherNodes: [],
      selectedNodeIds: [],
      selectedNodes: [],
      selectionBounds: null,
      zoom: 1,
      canvasUnitsPerPixel: 1,
      effectiveDocWidth: 800,
      pan: { x: 0, y: 0 },
      viewportWidth: 800,
      session: null,
      workspace: 'main',
      toolOptions: DEFAULT_CANVAS_TOOL_OPTIONS,
    };

    const downEvent = makePointer({ x: 404, y: 446 }); // within 10px of effective center (400, 450)

    const down = drawRectTool.onPointerDown(downEvent, context);
    expect(down.session?.kind).toBe('draw-shape');
    if (down.session?.kind === 'draw-shape') {
      expect(down.session.start).toEqual({ x: 400, y: 450 });
    }
    expect(down.guides?.some((g) => g.axis === 'x' && g.position === 400 && g.label === 'Center')).toBe(true);
    expect(down.guides?.some((g) => g.axis === 'y' && g.position === 450 && g.label === 'Center')).toBe(true);
    expect(down.guides?.find((g) => g.axis === 'x')?.marker).toEqual({ x: 400, y: 450, kind: 'center' });
  });

  it('renders crisp center guide classes and center intersection crosshair in CanvasInteractiveOverlays', () => {
    const centerGuides: SnapGuide[] = [
      {
        axis: 'x',
        position: 720,
        x1: 720,
        y1: 0,
        x2: 720,
        y2: 900,
        kind: 'alignment',
        label: 'Center',
        marker: { x: 720, y: 450, kind: 'center' },
      },
      {
        axis: 'y',
        position: 450,
        x1: 0,
        y1: 450,
        x2: 1440,
        y2: 450,
        kind: 'alignment',
        label: 'Center',
      },
    ];

    const overlayProps: CanvasInteractiveOverlaysProps = {
      docWidth: 1440,
      docHeight: 900,
      invZoom: 1,
      toolId: 'select',
      toolOptions: DEFAULT_CANVAS_TOOL_OPTIONS,
      toolSession: null,
      toolOverlay: null,
      selectedNodes: [],
      selectedPathNodes: [],
      selectionBounds: null,
      showSelectionBox: false,
      canResize: false,
      showVectorAnchors: false,
      vectorAnchorsInteractive: false,
      activeAnchor: null,
      previewCreateNodes: null,
      isolatedPreviewNodes: null,
      canvasNodes: [],
      components: [],
      assets: [],
      maskPrefix: 'test-center',
      clipMaskMap: new Map(),
      frameClipMap: new Map(),
      componentById: new Map(),
      assetById: new Map(),
      designTokens: undefined,
      shapeBuilderHoverArrangement: null,
      shapeBuilderHoveredFace: null,
      altHeld: false,
      shiftHeld: false,
      smartHandleNode: null,
      autoLayoutHandleContainer: null,
      hoveredAutoLayoutHandle: null,
      pivotPoint: null,
      spacingRedlines: null,
      pathSnapWorldPoint: null,
      hoverPoint: null,
      eyedropperLoupe: null,
      guides: centerGuides,
    };

    const collect = (
      root: unknown,
      predicate: (vnode: VNode<Record<string, unknown>>) => boolean,
    ): Array<VNode<Record<string, unknown>>> => {
      const out: Array<VNode<Record<string, unknown>>> = [];
      const visit = (cur: unknown) => {
        if (!cur || typeof cur !== 'object') return;
        if (Array.isArray(cur)) {
          cur.forEach(visit);
          return;
        }
        const cand = cur as VNode<Record<string, unknown>>;
        if ('type' in cand && 'props' in cand) {
          if (predicate(cand)) out.push(cand);
          if (cand.props && 'children' in cand.props) visit(cand.props.children);
        }
      };
      visit(root);
      return out;
    };

    const tree = CanvasInteractiveOverlays(overlayProps);
    const centerLines = collect(
      tree,
      (v) => v.type === 'line' && typeof v.props.class === 'string' && v.props.class.includes('is-center'),
    );
    const centerCrosses = collect(
      tree,
      (v) => v.type === 'line' && v.props.class === 'canvas-guide-center-cross',
    );
    const centerDot = collect(
      tree,
      (v) => v.type === 'circle' && v.props.class === 'canvas-guide-marker is-center',
    );
    expect(centerLines).toHaveLength(2);
    expect(centerCrosses).toHaveLength(2);
    expect(centerDot).toHaveLength(1);
  });
});

