import { describe, expect, it } from 'vitest';
import { createFrameNode, createRectNode } from '../src/core/document/factory';
import { getEffectiveLayerStates } from '../src/core/document/layers';
import type { DesignNode } from '../src/core/document/types';
import { buildChildrenByParentIndex, buildSpatialIndexForNodes } from '../src/engines/canvas/canvasHelpers';
import { hitTestNodesAtPoint } from '../src/engines/canvas/hitTest';
import { evaluateLayoutFractionalGuidesSnap } from '../src/engines/canvas/snapping/snappingLayoutGuides';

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
});
