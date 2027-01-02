import { describe, expect, it } from 'vitest';
import { createRectNode } from '../src/core/document/factory';
import type { AnchorRef, DesignNode, PathNode, VectorAnchorPoint } from '../src/core/document/types';
import { MAIN_CONTOUR_ID } from '../src/core/document/vector';
import { applyMatrixToPoint, computeNodeWorldMatrix } from '../src/core/transform';
import {
  compileLassoRegion,
  selectAnchorsInLasso,
  selectAnchorsInWorldRect,
} from '../src/engines/canvas/lasso';
import { directSelectionTool } from '../src/engines/canvas/tools/select';
import type {
  CanvasToolContext,
  CanvasToolKeyInput,
  CanvasToolPointerInput,
} from '../src/engines/canvas/tools/types';

function pt(id: string, x: number, y: number, extra: Partial<VectorAnchorPoint> = {}): VectorAnchorPoint {
  return { id, x, y, pointType: 'corner', ...extra };
}

function makePathNode(
  id: string,
  points: VectorAnchorPoint[],
  overrides: Partial<PathNode> = {},
): PathNode {
  const base = createRectNode();
  return {
    ...base,
    type: 'path',
    id,
    x: 0,
    y: 0,
    width: 200,
    height: 200,
    closed: true,
    points,
    ...overrides,
  };
}

function makePointer(
  point: { x: number; y: number },
  overrides: Partial<CanvasToolPointerInput> = {},
): CanvasToolPointerInput {
  return {
    point,
    clientX: point.x,
    clientY: point.y,
    viewportAnchor: point,
    targetNodeId: null,
    resizeHandle: null,
    rotateHandle: false,
    button: 0,
    pointerId: 1,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    detail: 1,
    ...overrides,
  } as CanvasToolPointerInput;
}

function makeKey(key: string, overrides: Partial<CanvasToolKeyInput> = {}): CanvasToolKeyInput {
  return {
    key,
    code: key,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
  };
}

function makeContext(
  nodes: readonly DesignNode[],
  selectedNodeIds: readonly string[] = [],
  overrides: Partial<CanvasToolContext> = {},
): CanvasToolContext {
  const selectedSet = new Set(selectedNodeIds);
  return {
    document: {
      id: 'doc-multi-anchor-p1',
      name: 'Multi Anchor P1',
      width: 1200,
      height: 800,
      background: '#ffffff',
      nodes: [...nodes],
    },
    canvasNodes: [...nodes],
    selectableNodes: nodes.filter((n) => n.visible !== false && !n.locked),
    selectedNodeIds: [...selectedNodeIds],
    selectedNodes: nodes.filter((n) => selectedSet.has(n.id)),
    selectionBounds: null,
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1200,
    session: null,
    toolOptions: {},
    ...overrides,
  } as CanvasToolContext;
}

describe('Direct Selection P1 — Multi-Anchor Selection, Atomic Drag, Delete & Anchor Lasso/Marquee', () => {
  it('1. Shift-click toggles an Anchor only on release, while Shift-drag preserves and moves the selected set', () => {
    const path = makePathNode('p1', [
      pt('a', 0, 0),
      pt('b', 100, 0),
      pt('c', 100, 100),
      pt('d', 0, 100),
    ]);
    const anchorA = { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'a' };
    const anchorB = { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'b' };

    // Click A.
    const downA = directSelectionTool.onPointerDown(
      makePointer(
        { x: 0, y: 0 },
        { anchorHit: { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'a', pointIndex: 0, part: 'anchor' } },
      ),
      makeContext([path], ['p1']),
    );
    expect(downA.selectedAnchors).toEqual([anchorA]);

    // Shift-click B -> [A, B].
    const downB = directSelectionTool.onPointerDown(
      makePointer(
        { x: 100, y: 0 },
        {
          shiftKey: true,
          anchorHit: { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'b', pointIndex: 1, part: 'anchor' },
        },
      ),
      makeContext([path], ['p1'], { selectedAnchors: downA.selectedAnchors }),
    );
    expect(downB.selectedAnchors).toEqual([anchorA, anchorB]);
    expect(downB.session?.kind).toBe('anchor-edit');

    // Pressing Shift on selected A preserves [A, B] while pointer movement is still possible.
    const shiftDragDown = directSelectionTool.onPointerDown(
      makePointer(
        { x: 0, y: 0 },
        {
          shiftKey: true,
          anchorHit: { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'a', pointIndex: 0, part: 'anchor' },
        },
      ),
      makeContext([path], ['p1'], { selectedAnchors: downB.selectedAnchors }),
    );
    expect(shiftDragDown.selectedAnchors).toEqual([anchorA, anchorB]);
    expect(shiftDragDown.session?.kind).toBe('anchor-edit');
    expect(shiftDragDown.session?.kind === 'anchor-edit' && shiftDragDown.session.toggleAnchorOnClick).toBe(true);

    const shiftDragMove = directSelectionTool.onPointerMove(
      makePointer({ x: 24, y: 18 }, { shiftKey: true }),
      makeContext([path], ['p1'], {
        session: shiftDragDown.session ?? null,
        selectedAnchors: shiftDragDown.selectedAnchors,
      }),
    );
    const shiftDragUp = directSelectionTool.onPointerUp(
      makePointer({ x: 24, y: 18 }, { shiftKey: true }),
      makeContext([path], ['p1'], {
        session: shiftDragMove.session ?? shiftDragDown.session ?? null,
        selectedAnchors: shiftDragDown.selectedAnchors,
      }),
    );
    expect(shiftDragUp.commitNodes).toHaveLength(1);
    expect(shiftDragDown.selectedAnchors).toEqual([anchorA, anchorB]);

    // A Shift-click with no drag removes A only on pointer-up, preserving B.
    const toggleOffDown = directSelectionTool.onPointerDown(
      makePointer(
        { x: 0, y: 0 },
        {
          shiftKey: true,
          anchorHit: { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'a', pointIndex: 0, part: 'anchor' },
        },
      ),
      makeContext([path], ['p1'], { selectedAnchors: downB.selectedAnchors }),
    );
    expect(toggleOffDown.selectedAnchors).toEqual([anchorA, anchorB]);
    expect(toggleOffDown.session?.kind).toBe('anchor-edit');

    const toggleOffUp = directSelectionTool.onPointerUp(
      makePointer({ x: 0, y: 0 }, { shiftKey: true }),
      makeContext([path], ['p1'], {
        session: toggleOffDown.session ?? null,
        selectedAnchors: toggleOffDown.selectedAnchors,
      }),
    );
    expect(toggleOffUp.selectedAnchors).toEqual([anchorB]);
    expect(toggleOffUp.session).toBeNull();
    expect(toggleOffUp.activeAnchor?.pointId).toBe('b');
  });

  it('2. Shift-click spans compound path subpaths and multiple PathNodes, updating selection union', () => {
    const compound = makePathNode(
      'p-compound',
      [pt('m0', 0, 0), pt('m1', 100, 0), pt('m2', 100, 100)],
      {
        subpaths: [
          {
            id: 'hole-1',
            closed: true,
            points: [pt('h0', 20, 20), pt('h1', 60, 20), pt('h2', 60, 60)],
          },
        ],
      },
    );
    const second = makePathNode('p-second', [pt('s0', 0, 0), pt('s1', 50, 0), pt('s2', 50, 50)], {
      x: 200,
      y: 0,
      width: 50,
      height: 50,
    });
    const nodes = [compound, second];

    const firstSel: AnchorRef[] = [{ nodeId: 'p-compound', contourId: MAIN_CONTOUR_ID, pointId: 'm0' }];

    // Shift-click subpath anchor
    const addHole = directSelectionTool.onPointerDown(
      makePointer(
        { x: 20, y: 20 },
        {
          shiftKey: true,
          anchorHit: { nodeId: 'p-compound', contourId: 'hole-1', pointId: 'h0', pointIndex: 0, part: 'anchor' },
        },
      ),
      makeContext(nodes, ['p-compound'], { selectedAnchors: firstSel }),
    );
    expect(addHole.selectedAnchors).toHaveLength(2);
    expect(addHole.selectedAnchors?.[1]).toEqual({
      nodeId: 'p-compound',
      contourId: 'hole-1',
      pointId: 'h0',
    });

    // Shift-click anchor on second PathNode
    const addSecond = directSelectionTool.onPointerDown(
      makePointer(
        { x: 200, y: 0 },
        {
          shiftKey: true,
          anchorHit: { nodeId: 'p-second', contourId: MAIN_CONTOUR_ID, pointId: 's0', pointIndex: 0, part: 'anchor' },
        },
      ),
      makeContext(nodes, ['p-compound'], { selectedAnchors: addHole.selectedAnchors }),
    );
    expect(addSecond.selectedAnchors).toHaveLength(3);
    expect(addSecond.selection).toEqual(['p-compound', 'p-second']);
  });

  it('3. Multi-anchor drag on 1 rotated PathNode shifts selected anchors + Bezier handles via SVD, leaving unselected C untouched', () => {
    const path = makePathNode(
      'p-rot',
      [
        pt('a', 0, 0, { handleOut: { x: 20, y: 0 } }),
        pt('b', 100, 0, { handleIn: { x: 80, y: 0 }, handleOut: { x: 100, y: 20 } }),
        pt('c', 100, 100, { handleIn: { x: 80, y: 100 } }),
        pt('d', 0, 100),
      ],
      { x: 50, y: 50, width: 100, height: 100, rotation: 90 },
    );
    const selectedAnchors: AnchorRef[] = [
      { nodeId: 'p-rot', contourId: MAIN_CONTOUR_ID, pointId: 'a' },
      { nodeId: 'p-rot', contourId: MAIN_CONTOUR_ID, pointId: 'b' },
    ];
    const nodeByIdBefore = new Map<string, DesignNode>([[path.id, path]]);
    const worldBefore = computeNodeWorldMatrix(path, nodeByIdBefore);
    const toWorld = (m: ReturnType<typeof computeNodeWorldMatrix>, n: PathNode, p: { x: number; y: number }) =>
      applyMatrixToPoint(m, { x: n.x + p.x, y: n.y + p.y });
    const aWorldBefore = toWorld(worldBefore, path, path.points[0]);
    const aOutWorldBefore = toWorld(worldBefore, path, path.points[0].handleOut!);
    const bWorldBefore = toWorld(worldBefore, path, path.points[1]);
    const cWorldBefore = toWorld(worldBefore, path, path.points[2]);

    const down = directSelectionTool.onPointerDown(
      makePointer(aWorldBefore, {
        anchorHit: { nodeId: 'p-rot', contourId: MAIN_CONTOUR_ID, pointId: 'a', pointIndex: 0, part: 'anchor' },
      }),
      makeContext([path], ['p-rot'], { selectedAnchors }),
    );
    const move = directSelectionTool.onPointerMove(
      makePointer({ x: aWorldBefore.x + 30, y: aWorldBefore.y + 10 }),
      makeContext([path], ['p-rot'], { session: down.session ?? null, selectedAnchors }),
    );
    const up = directSelectionTool.onPointerUp(
      makePointer({ x: aWorldBefore.x + 30, y: aWorldBefore.y + 10 }),
      makeContext([path], ['p-rot'], { session: move.session ?? null, selectedAnchors }),
    );

    expect(up.commitNodes).toHaveLength(1);
    const committed = up.commitNodes![0] as PathNode;
    const worldAfter = computeNodeWorldMatrix(committed, new Map([[committed.id, committed]]));
    const aWorldAfter = toWorld(worldAfter, committed, committed.points[0]);
    const aOutWorldAfter = toWorld(worldAfter, committed, committed.points[0].handleOut!);
    const bWorldAfter = toWorld(worldAfter, committed, committed.points[1]);
    const cWorldAfter = toWorld(worldAfter, committed, committed.points[2]);

    expect(aWorldAfter.x - aWorldBefore.x).toBeCloseTo(30, 1);
    expect(aWorldAfter.y - aWorldBefore.y).toBeCloseTo(10, 1);
    expect(aOutWorldAfter.x - aOutWorldBefore.x).toBeCloseTo(30, 1);
    expect(aOutWorldAfter.y - aOutWorldBefore.y).toBeCloseTo(10, 1);
    expect(bWorldAfter.x - bWorldBefore.x).toBeCloseTo(30, 1);
    expect(bWorldAfter.y - bWorldBefore.y).toBeCloseTo(10, 1);
    // Unselected anchor C stays at its exact world position
    expect(cWorldAfter.x - cWorldBefore.x).toBeCloseTo(0, 1);
    expect(cWorldAfter.y - cWorldBefore.y).toBeCloseTo(0, 1);
  });

  it('4. Multi-anchor drag across 2 PathNodes with different transforms commits atomically with final pointerup delta', () => {
    const p1 = makePathNode('p1', [pt('a1', 0, 0), pt('b1', 100, 0), pt('c1', 100, 100)], {
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    const p2 = makePathNode('p2', [pt('a2', 0, 0), pt('b2', 100, 0), pt('c2', 100, 100)], {
      x: 300,
      y: 100,
      width: 100,
      height: 100,
      scaleX: 2,
      scaleY: 2,
    });
    const nodes = [p1, p2];
    const selectedAnchors: AnchorRef[] = [
      { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'a1' },
      { nodeId: 'p2', contourId: MAIN_CONTOUR_ID, pointId: 'a2' },
    ];

    const toWorld = (n: PathNode, p: { x: number; y: number }) =>
      applyMatrixToPoint(computeNodeWorldMatrix(n, new Map([[n.id, n]])), { x: n.x + p.x, y: n.y + p.y });
    const a1WorldBefore = toWorld(p1, p1.points[0]);
    const a2WorldBefore = toWorld(p2, p2.points[0]);

    const down = directSelectionTool.onPointerDown(
      makePointer(a1WorldBefore, {
        anchorHit: { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'a1', pointIndex: 0, part: 'anchor' },
      }),
      makeContext(nodes, ['p1', 'p2'], { selectedAnchors }),
    );
    // pointermove at +20, then pointerup at +40 (final pointerup delta)
    const move = directSelectionTool.onPointerMove(
      makePointer({ x: a1WorldBefore.x + 20, y: a1WorldBefore.y }, { shiftKey: true }),
      makeContext(nodes, ['p1', 'p2'], { session: down.session ?? null, selectedAnchors }),
    );
    const up = directSelectionTool.onPointerUp(
      makePointer({ x: a1WorldBefore.x + 40, y: a1WorldBefore.y + 10 }, { shiftKey: false }),
      makeContext(nodes, ['p1', 'p2'], { session: move.session ?? null, selectedAnchors }),
    );

    expect(up.commitNodes).toHaveLength(2);
    const c1 = up.commitNodes!.find((n) => n.id === 'p1') as PathNode;
    const c2 = up.commitNodes!.find((n) => n.id === 'p2') as PathNode;
    const a1WorldAfter = toWorld(c1, c1.points[0]);
    const a2WorldAfter = toWorld(c2, c2.points[0]);

    expect(a1WorldAfter.x - a1WorldBefore.x).toBeCloseTo(40, 1);
    expect(a1WorldAfter.y - a1WorldBefore.y).toBeCloseTo(10, 1);
    expect(a2WorldAfter.x - a2WorldBefore.x).toBeCloseTo(40, 1);
    expect(a2WorldAfter.y - a2WorldBefore.y).toBeCloseTo(10, 1);
  });

  it('5. Click without drag (0.2px micro-jitter) on multi-anchor selection collapses to [A] without commitNodes', () => {
    const path = makePathNode('p1', [pt('a', 0, 0), pt('b', 100, 0), pt('c', 100, 100)]);
    const selectedAnchors: AnchorRef[] = [
      { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'a' },
      { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'b' },
    ];

    const down = directSelectionTool.onPointerDown(
      makePointer(
        { x: 0, y: 0 },
        { anchorHit: { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'a', pointIndex: 0, part: 'anchor' } },
      ),
      makeContext([path], ['p1'], { selectedAnchors }),
    );
    expect(down.session?.kind).toBe('anchor-edit');
    const up = directSelectionTool.onPointerUp(
      makePointer({ x: 0.2, y: 0 }),
      makeContext([path], ['p1'], { session: down.session ?? null, selectedAnchors }),
    );

    expect(up.commitNodes).toBeUndefined();
    expect(up.selectedAnchors).toEqual([{ nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'a' }]);
    expect(up.activeAnchor?.pointId).toBe('a');
  });

  it('6. Multi-anchor Delete/Backspace removes multiple anchors atomically and respects min 3 points for closed contours', () => {
    const pentagon = makePathNode('p5', [
      pt('p0', 0, 0),
      pt('p1', 50, 0),
      pt('p2', 100, 50),
      pt('p3', 50, 100),
      pt('p4', 0, 50),
    ]);
    const del2 = directSelectionTool.onKeyDown(
      makeKey('Delete'),
      makeContext([pentagon], ['p5'], {
        selectedAnchors: [
          { nodeId: 'p5', contourId: MAIN_CONTOUR_ID, pointId: 'p1' },
          { nodeId: 'p5', contourId: MAIN_CONTOUR_ID, pointId: 'p3' },
        ],
      }),
    );
    expect(del2.commitNodes).toHaveLength(1);
    expect((del2.commitNodes![0] as PathNode).points.map((p) => p.id)).toEqual(['p0', 'p2', 'p4']);
    expect(del2.selectedAnchors).toEqual([]);

    // Closed 4-point quad: deleting 3 anchors must stop at minimum 3 points (only 1 deleted)
    const quad = makePathNode('p4', [
      pt('q0', 0, 0),
      pt('q1', 100, 0),
      pt('q2', 100, 100),
      pt('q3', 0, 100),
    ]);
    const del3 = directSelectionTool.onKeyDown(
      makeKey('Backspace'),
      makeContext([quad], ['p4'], {
        selectedAnchors: [
          { nodeId: 'p4', contourId: MAIN_CONTOUR_ID, pointId: 'q0' },
          { nodeId: 'p4', contourId: MAIN_CONTOUR_ID, pointId: 'q1' },
          { nodeId: 'p4', contourId: MAIN_CONTOUR_ID, pointId: 'q2' },
        ],
      }),
    );
    expect(del3.commitNodes).toHaveLength(1);
    expect((del3.commitNodes![0] as PathNode).points).toHaveLength(3);
  });

  it('7. selectAnchorsInLasso uses CompiledLassoRegion.containsPoint on concave & figure-8 lasso with additive/subtractive', () => {
    const compound = makePathNode(
      'p-lasso',
      [pt('left', 20, 50), pt('mid', 50, 10), pt('right', 80, 50)],
      {
        subpaths: [
          {
            id: 'sub-a',
            closed: false,
            points: [pt('sub-left', 25, 55), pt('sub-right', 75, 55)],
          },
        ],
      },
    );
    const nodeById = new Map<string, DesignNode>([[compound.id, compound]]);

    // Figure-8 lasso with left lobe around x=[0..40], right lobe around x=[60..100], y=[20..80]
    const figure8 = compileLassoRegion([
      { x: 0, y: 20 },
      { x: 40, y: 20 },
      { x: 60, y: 80 },
      { x: 100, y: 80 },
      { x: 100, y: 20 },
      { x: 60, y: 20 },
      { x: 40, y: 80 },
      { x: 0, y: 80 },
    ]);
    expect(figure8).not.toBeNull();

    const hits = selectAnchorsInLasso(figure8!, [compound], nodeById);
    const hitIds = hits.map((h) => `${h.contourId}:${h.pointId}`).sort();
    expect(hitIds).toEqual([
      `${MAIN_CONTOUR_ID}:left`,
      `${MAIN_CONTOUR_ID}:right`,
      'sub-a:sub-left',
      'sub-a:sub-right',
    ]);

    // Additive with existing 'mid'
    const existing: AnchorRef[] = [{ nodeId: 'p-lasso', contourId: MAIN_CONTOUR_ID, pointId: 'mid' }];
    const added = selectAnchorsInLasso(figure8!, [compound], nodeById, { existing, additive: true });
    expect(added).toHaveLength(5);

    // Subtractive removes hits from full set, leaving only 'mid'
    const subtracted = selectAnchorsInLasso(figure8!, [compound], nodeById, {
      existing: added,
      subtractive: true,
    });
    expect(subtracted).toEqual(existing);

    // Boundary epsilon: anchor at minX - 5e-10 on left vertical edge of lasso bbox must still be selected
    const edgeNode = makePathNode('p-edge', [
      pt('on-left-edge', figure8!.bbox.minX - 5e-10, 50),
      pt('far-away', 500, 500),
    ]);
    const edgeHits = selectAnchorsInLasso(figure8!, [edgeNode], new Map([[edgeNode.id, edgeNode]]));
    expect(edgeHits).toEqual([{ nodeId: 'p-edge', contourId: MAIN_CONTOUR_ID, pointId: 'on-left-edge' }]);
  });

  it('8. selectAnchorsInWorldRect selects world-space anchors on a 45deg rotated PathNode', () => {
    const rotated = makePathNode(
      'p-rot45',
      [pt('p0', 0, 0), pt('p1', 100, 0), pt('p2', 100, 100), pt('p3', 0, 100)],
      { x: 100, y: 100, width: 100, height: 100, rotation: 45 },
    );
    const nodeById = new Map<string, DesignNode>([[rotated.id, rotated]]);
    const worldMatrix = computeNodeWorldMatrix(rotated, nodeById);
    const p1World = applyMatrixToPoint(worldMatrix, {
      x: rotated.x + rotated.points[1].x,
      y: rotated.y + rotated.points[1].y,
    });

    const hits = selectAnchorsInWorldRect(
      {
        minX: p1World.x - 5,
        minY: p1World.y - 5,
        maxX: p1World.x + 5,
        maxY: p1World.y + 5,
      },
      [rotated],
      nodeById,
    );
    expect(hits).toEqual([{ nodeId: 'p-rot45', contourId: MAIN_CONTOUR_ID, pointId: 'p1' }]);
  });
});
