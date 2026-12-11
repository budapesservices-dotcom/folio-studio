import { describe, expect, it } from 'vitest';
import { createFrameNode, createRectNode } from '../src/core/document/factory';
import { computeNodeWorldMatrix } from '../src/core/transform';
import { getEffectiveLayerStates } from '../src/core/document/layers';
import type { DesignNode } from '../src/core/document/types';
import { buildChildrenByParentIndex, buildSpatialIndexForNodes } from '../src/engines/canvas/canvasHelpers';
import { hitTestNodesAtPoint } from '../src/engines/canvas/hitTest';
import { evaluateLayoutFractionalGuidesSnap } from '../src/engines/canvas/snapping/snappingLayoutGuides';
import { collectExcludedIds } from '../src/engines/canvas/snapping/snappingCandidates';
import { solveAffineResizeSnap, solveResizeSnap } from '../src/engines/canvas/snappingEngine';

describe('Canvas hot-path spatial candidate traversal', () => {
  it('hit-tests only spatial candidates and preserves paint-order tie breaking', () => {
    const rear: DesignNode = {
      ...createRectNode(),
      id: 'rear',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      style: { fill: '#111111', stroke: 'none', strokeWidth: 0, radius: 0 },
    };
    const front: DesignNode = { ...rear, id: 'front', name: 'front' };
    let renderArrayReads = 0;
    const renderNodes = new Proxy([rear, front], {
      get(target, property, receiver) {
        if (typeof property === 'string' && Number.isInteger(Number(property)) && String(Number(property)) === property) {
          renderArrayReads += 1;
        }
        return Reflect.get(target, property, receiver);
      },
    }) as readonly DesignNode[];
    const nodeById = new Map([[rear.id, rear], [front.id, front]]);
    const renderOrderById = new Map([[rear.id, 0], [front.id, 1]]);

    const hit = hitTestNodesAtPoint(
      renderNodes,
      { x: 50, y: 50 },
      getEffectiveLayerStates([rear, front]),
      { candidateIds: new Set([front.id, rear.id]), nodeById, renderOrderById },
    );

    expect(hit).toBe(front.id);
    expect(renderArrayReads).toBe(0);
  });

  it('expands moved and explicitly excluded subtrees through the cached child index only', () => {
    const movingRoot = { ...createFrameNode(), id: 'moving-root' };
    const nestedFrame = { ...createFrameNode(), id: 'nested-frame', parentId: movingRoot.id };
    const nestedGroup = { ...createFrameNode(), id: 'nested-group', parentId: nestedFrame.id };
    const nestedLeaf: DesignNode = { ...createRectNode(), id: 'nested-leaf', parentId: nestedGroup.id };
    const explicitRoot = { ...createFrameNode(), id: 'explicit-root' };
    const explicitLeaf: DesignNode = { ...createRectNode(), id: 'explicit-leaf', parentId: explicitRoot.id };
    const unrelatedRoot = { ...createFrameNode(), id: 'unrelated-root' };
    const unrelatedLeaf: DesignNode = { ...createRectNode(), id: 'unrelated-leaf', parentId: unrelatedRoot.id };
    const nodes: DesignNode[] = [
      movingRoot, nestedFrame, nestedGroup, nestedLeaf,
      explicitRoot, explicitLeaf, unrelatedRoot, unrelatedLeaf,
    ];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const childIndex = new Map(buildChildrenByParentIndex(nodes));
    const visitedParents: string[] = [];
    const originalGet = childIndex.get.bind(childIndex);
    childIndex.get = ((id: string) => {
      visitedParents.push(id);
      return originalGet(id);
    }) as typeof childIndex.get;

    // Supplying allNodes remains supported by the public API, but the indexed
    // path must not read or iterate it at all during an interactive drag.
    const guardedAllNodes = new Proxy(nodes, {
      get(target, property, receiver) {
        if (
          property === Symbol.iterator ||
          property === 'length' ||
          (typeof property === 'string' && /^\\d+$/.test(property))
        ) {
          throw new Error('indexed exclusion must not scan allNodes');
        }
        return Reflect.get(target, property, receiver);
      },
    }) as readonly DesignNode[];

    const excluded = collectExcludedIds(
      [movingRoot],
      nodeById,
      nodes,
      guardedAllNodes,
      new Set([explicitRoot.id]),
      false,
      childIndex,
    );

    expect([...excluded].sort()).toEqual([
      'explicit-leaf',
      'explicit-root',
      'moving-root',
      'nested-frame',
      'nested-group',
      'nested-leaf',
    ]);
    expect(visitedParents).toContain(movingRoot.id);
    expect(visitedParents).toContain(nestedFrame.id);
    expect(visitedParents).toContain(nestedGroup.id);
    expect(visitedParents).toContain(explicitRoot.id);
    expect(visitedParents).not.toContain(unrelatedRoot.id);
    expect(visitedParents).not.toContain(unrelatedLeaf.id);
  });

  it('handles overlapping moving roots and cyclic child-index data without duplicate traversal', () => {
    const root: DesignNode = { ...createFrameNode(), id: 'cycle-root' };
    const child: DesignNode = { ...createFrameNode(), id: 'cycle-child', parentId: root.id };
    const leaf: DesignNode = { ...createRectNode(), id: 'cycle-leaf', parentId: child.id };
    const nodeById = new Map<string, DesignNode>([[root.id, root], [child.id, child], [leaf.id, leaf]]);
    const childIndex = new Map<string, readonly string[]>([
      [root.id, [child.id]],
      [child.id, [root.id, leaf.id]],
      [leaf.id, [child.id]],
    ]);
    const visitedParents: string[] = [];
    const originalGet = childIndex.get.bind(childIndex);
    childIndex.get = ((id: string) => {
      visitedParents.push(id);
      return originalGet(id);
    }) as typeof childIndex.get;

    const excluded = collectExcludedIds(
      [root, child],
      nodeById,
      undefined,
      undefined,
      undefined,
      false,
      childIndex,
    );

    expect(excluded).toEqual(new Set([root.id, child.id, leaf.id]));
    expect(visitedParents.filter((id) => id === root.id)).toHaveLength(1);
    expect(visitedParents.filter((id) => id === child.id)).toHaveLength(1);
    expect(visitedParents.filter((id) => id === leaf.id)).toHaveLength(1);
  });

  it('preserves the legacy subtree expansion when no child index is supplied', () => {
    const root: DesignNode = { ...createFrameNode(), id: 'legacy-root' };
    const child: DesignNode = { ...createFrameNode(), id: 'legacy-child', parentId: root.id };
    const leaf: DesignNode = { ...createRectNode(), id: 'legacy-leaf', parentId: child.id };
    const outside: DesignNode = { ...createRectNode(), id: 'legacy-outside' };
    const nodes = [root, child, leaf, outside];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));

    const excluded = collectExcludedIds([root], nodeById, nodes, nodes, undefined, false);

    expect(excluded).toEqual(new Set([root.id, child.id, leaf.id]));
  });

  it('uses nearby spatial containers and hydrates only their direct children for Frame-local guides', () => {
    const scope = { ...createFrameNode(0, 0, 900, 700), id: 'active-frame' };
    const grid = {
      ...createFrameNode(100, 100, 300, 220),
      id: 'nested-grid',
      parentId: scope.id,
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 20,
        columnGap: 20,
        rowGap: 16,
        gridColumns: 2,
        padding: { top: 8, right: 8, bottom: 8, left: 8 },
      },
    };
    const subject: DesignNode = {
      ...createRectNode(),
      id: 'moving-subject',
      parentId: scope.id,
      x: 140,
      y: 140,
      width: 24,
      height: 24,
    };
    // This overlapping Grid is spatially close, but belongs to a different
    // hierarchy and must never contribute guides to the active Frame.
    const outsideGrid = {
      ...createFrameNode(110, 110, 280, 200),
      id: 'outside-grid',
      layout: {
        mode: 'grid' as const,
        direction: 'row' as const,
        gap: 12,
        columnGap: 12,
        rowGap: 12,
        gridColumns: 2,
        padding: { top: 8, right: 8, bottom: 8, left: 8 },
      },
    };
    const outsideGridChild: DesignNode = {
      ...createRectNode(),
      id: 'outside-grid-child',
      parentId: outsideGrid.id,
      x: 130,
      y: 130,
      width: 20,
      height: 20,
    };
    const unrelated = Array.from({ length: 2000 }, (_, index) => ({
      ...createRectNode(index),
      id: `outside-${index}`,
      parentId: scope.id,
      x: 2000 + index * 4,
      y: 3000,
      width: 20,
      height: 20,
    }));
    const nodes: DesignNode[] = [scope, grid, subject, outsideGrid, outsideGridChild, ...unrelated];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const spatialIndex = buildSpatialIndexForNodes(nodes, nodeById);
    const childrenByParent = new Map(buildChildrenByParentIndex(nodes));
    const visitedParents: string[] = [];
    const getChildren = childrenByParent.get.bind(childrenByParent);
    childrenByParent.get = ((id: string) => {
      visitedParents.push(id);
      return getChildren(id);
    }) as typeof childrenByParent.get;

    evaluateLayoutFractionalGuidesSnap({
      nodes: [],
      nodeById,
      childrenByParent,
      spatialIndex,
      scopeContainerId: scope.id,
      excludedIds: new Set([subject.id]),
      layerStates: getEffectiveLayerStates(nodes),
      rawBounds: { x: 140, y: 140, width: 24, height: 24 },
      rawDx: 0,
      rawDy: 0,
      releaseTol: 8,
      allowX: true,
      allowY: true,
      subjectXAnchors: [
        { value: 140, name: 'left' },
        { value: 152, name: 'center' },
        { value: 164, name: 'right' },
      ],
      subjectYAnchors: [
        { value: 140, name: 'top' },
        { value: 152, name: 'middle' },
        { value: 164, name: 'bottom' },
      ],
      subjectVertices: [],
      considerAxis: () => {},
    });

    expect(spatialIndex.queryRect({
      minX: 132, minY: 132, maxX: 172, maxY: 172,
    })).toContain(outsideGrid.id);
    expect(visitedParents).toEqual([grid.id]);
    expect(visitedParents).not.toContain(scope.id);
    expect(visitedParents).not.toContain(outsideGrid.id);
    expect(visitedParents.some((id) => id.startsWith('outside-'))).toBe(false);
  });

  it('keeps standard and affine resize on the cached scene indexes without scanning the full scene', () => {
    const frame: DesignNode = {
      ...createFrameNode(0, 0, 800, 600),
      id: 'indexed-resize-frame',
      layout: {
        mode: 'none',
        direction: 'row',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const grid: DesignNode = {
      ...createFrameNode(100, 100, 400, 200),
      id: 'indexed-resize-grid',
      parentId: frame.id,
      layout: {
        mode: 'grid',
        direction: 'row',
        gap: 20,
        columnGap: 20,
        gridColumns: 2,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    // Grid C1 ends at 290, the 20px gap's quarter point is x=295.
    const moving: DesignNode = {
      ...createRectNode(),
      id: 'indexed-resize-subject',
      parentId: frame.id,
      x: 205,
      y: 150,
      width: 90.5,
      height: 40,
    };
    const nodes: DesignNode[] = [frame, grid, moving];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const spatialIndex = buildSpatialIndexForNodes(nodes, nodeById);
    const childrenByParent = buildChildrenByParentIndex(nodes);
    const layerStates = getEffectiveLayerStates(nodes);

    // A full Map enumeration or fallback subtree scan is a regression on the
    // pointer-move path. O(1) Map lookups and the prebuilt child index remain valid.
    const guardedNodeById = new Proxy(nodeById, {
      get(target, property) {
        if (property === 'values') {
          return () => {
            throw new Error('indexed resize must not enumerate the full node map');
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as ReadonlyMap<string, DesignNode>;
    const guardedAllNodes = new Proxy(nodes, {
      get(target, property, receiver) {
        if (
          property === Symbol.iterator ||
          property === 'length' ||
          (typeof property === 'string' && /^\d+$/.test(property))
        ) {
          throw new Error('indexed resize must not scan allNodes');
        }
        return Reflect.get(target, property, receiver);
      },
    }) as readonly DesignNode[];

    const commonInput = {
      bounds: { x: moving.x, y: moving.y, width: moving.width, height: moving.height },
      handle: 'e' as const,
      dx: 0,
      dy: 0,
      artboard: { x: 0, y: 0, width: 1200, height: 900 },
      movingNodes: [moving],
      spatialIndex,
      nodeById: guardedNodeById,
      layerStates,
      otherNodes: nodes,
      allNodes: guardedAllNodes,
      childrenByParent,
      canvasUnitsPerPixel: 1,
    };

    const standard = solveResizeSnap(commonInput);
    expect(standard.guides.some((guide) =>
      guide.kind === 'fractional' && guide.label === 'Grid gap C1 · 1/4',
    )).toBe(true);

    const standardFallback = solveResizeSnap({
      ...commonInput,
      spatialIndex: null,
      childrenByParent: undefined,
      nodeById,
      otherNodes: nodes,
      allNodes: nodes,
    });
    const normalizeOutput = (result: { dx: number; dy: number; guides: Array<{ axis: string; position: number; kind?: string; label?: string; x1?: number; y1?: number; x2?: number; y2?: number; marker?: { x: number; y: number; kind: string } }>; nextLock: unknown }) => ({
      dx: Math.round(result.dx * 100000) / 100000,
      dy: Math.round(result.dy * 100000) / 100000,
      guides: result.guides.map((guide) => ({
        axis: guide.axis,
        position: Math.round(guide.position * 100000) / 100000,
        kind: guide.kind ?? null,
        label: guide.label ?? null,
        x1: guide.x1 === undefined ? null : Math.round(guide.x1 * 100000) / 100000,
        y1: guide.y1 === undefined ? null : Math.round(guide.y1 * 100000) / 100000,
        x2: guide.x2 === undefined ? null : Math.round(guide.x2 * 100000) / 100000,
        y2: guide.y2 === undefined ? null : Math.round(guide.y2 * 100000) / 100000,
        marker: guide.marker ?? null,
      })).sort((a, b) => `${a.axis}:${a.label ?? ''}:${a.position}`.localeCompare(`${b.axis}:${b.label ?? ''}:${b.position}`)),
      nextLock: result.nextLock,
    });
    expect(normalizeOutput(standard)).toEqual(normalizeOutput(standardFallback));

    const outer: DesignNode = {
      ...createFrameNode(0, 0, 1200, 900),
      id: 'indexed-affine-outer',
      rotation: 25,
      scaleX: 1.7,
      scaleY: 0.7,
    };
    const affineGrid: DesignNode = {
      ...createFrameNode(0, 0, 560, 440),
      id: 'indexed-affine-grid',
      parentId: outer.id,
      rotation: 14,
      scaleX: 1.1,
      scaleY: 0.9,
      layout: {
        mode: 'grid',
        direction: 'row',
        gap: 20,
        columnGap: 20,
        rowGap: 16,
        gridColumns: 2,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
    };
    const affineMoving: DesignNode = {
      ...createFrameNode(84.5, 100, 120, 100),
      id: 'indexed-affine-moving',
      parentId: affineGrid.id,
      layoutChild: { position: 'absolute' },
    };
    const affineNodes: DesignNode[] = [outer, affineGrid, affineMoving];
    const affineNodeById = new Map(affineNodes.map((node) => [node.id, node]));
    const affineSpatialIndex = buildSpatialIndexForNodes(affineNodes, affineNodeById);
    const affineChildrenByParent = buildChildrenByParentIndex(affineNodes);
    const guardedAffineNodeById = new Proxy(affineNodeById, {
      get(target, property) {
        if (property === 'values') {
          return () => {
            throw new Error('indexed affine resize must not enumerate the full node map');
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as ReadonlyMap<string, DesignNode>;
    const guardedAffineAllNodes = new Proxy(affineNodes, {
      get(target, property, receiver) {
        if (
          property === Symbol.iterator ||
          property === 'length' ||
          (typeof property === 'string' && /^\\d+$/.test(property))
        ) {
          throw new Error('indexed affine resize must not scan allNodes');
        }
        return Reflect.get(target, property, receiver);
      },
    }) as readonly DesignNode[];

    const affine = solveAffineResizeSnap({
      bounds: {
        x: affineMoving.x,
        y: affineMoving.y,
        width: affineMoving.width,
        height: affineMoving.height,
      },
      handle: 'w',
      dx: 0,
      dy: 0,
      artboard: { x: -1000, y: -1000, width: 4000, height: 3000 },
      resizeRoot: affineMoving,
      worldMatrix: computeNodeWorldMatrix(affineMoving, affineNodeById),
      movingNodes: [affineMoving],
      spatialIndex: affineSpatialIndex,
      nodeById: guardedAffineNodeById,
      layerStates: getEffectiveLayerStates(affineNodes),
      otherNodes: affineNodes,
      allNodes: guardedAffineAllNodes,
      childrenByParent: affineChildrenByParent,
      canvasUnitsPerPixel: 1,
    });
    const affine = solveAffineResizeSnap({
      ...commonInput,
      resizeRoot: affineMoving,
      worldMatrix: computeNodeWorldMatrix(affineMoving, affineNodeById),
    });
    expect(affine.guides.some((guide) =>
      guide.kind === 'fractional' &&
      guide.label === 'Grid C1 · 1/4' &&
      guide.axis === 'diagonal',
    )).toBe(true);

    const affineFallback = solveAffineResizeSnap({
      ...commonInput,
      bounds: {
        x: affineMoving.x,
        y: affineMoving.y,
        width: affineMoving.width,
        height: affineMoving.height,
      },
      handle: 'w',
      resizeRoot: affineMoving,
      worldMatrix: computeNodeWorldMatrix(affineMoving, affineNodeById),
      movingNodes: [affineMoving],
      spatialIndex: null,
      nodeById: affineNodeById,
      layerStates: getEffectiveLayerStates(affineNodes),
      otherNodes: affineNodes,
      allNodes: affineNodes,
      childrenByParent: undefined,
    });
    expect(normalizeOutput(affine)).toEqual(normalizeOutput(affineFallback));
  });

});
