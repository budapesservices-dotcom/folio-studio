import { describe, expect, it, vi } from 'vitest';
import type { ComponentChildren, VNode } from 'preact';

vi.mock('preact/hooks', () => ({
  useState: <T,>(init: T | (() => T)) => [typeof init === 'function' ? (init as () => T)() : init, () => {}],
  useRef: <T,>(init: T) => ({ current: init }),
  useEffect: () => {},
  useLayoutEffect: () => {},
  useMemo: <T,>(fn: () => T) => fn(),
  useCallback: <T,>(fn: T) => fn,
}));
import { createEditorState, editorReducer } from '../src/app/editorReducer';
import { ToolOptionsBar } from '../src/app/ToolOptionsBar';
import { createFrameNode, createInitialProject, createRectNode } from '../src/core/document/factory';
import type {
  AnchorRef,
  DesignNode,
  FolioProject,
  FrameNode,
  PathNode,
  VectorAnchorPoint,
} from '../src/core/document/types';
import { MAIN_CONTOUR_ID } from '../src/core/document/vector';
import { applyMatrixToPoint, computeNodeWorldMatrix } from '../src/core/transform';
import { selectAnchorsInWorldRect } from '../src/engines/canvas/lasso';
import { CanvasInteractiveOverlays } from '../src/engines/canvas/CanvasOverlays';
import { lassoSelectionTool } from '../src/engines/canvas/tools/lasso-selection';
import { deriveActiveAnchorFromSelection, directSelectionTool, reconcileSelectedAnchorsForSelection } from '../src/engines/canvas/tools/select';
import {
  DEFAULT_CANVAS_TOOL_OPTIONS,
  type CanvasToolContext,
  type CanvasToolKeyInput,
  type CanvasToolPointerInput,
} from '../src/engines/canvas/tools/types';

function pt(id: string, x: number, y: number): VectorAnchorPoint {
  return { id, x, y, pointType: 'corner' };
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
    width: 100,
    height: 100,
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

function makeKey(key: string): CanvasToolKeyInput {
  return { key, code: key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false };
}

function makeContext(
  nodes: readonly DesignNode[],
  selectedNodeIds: readonly string[] = [],
  overrides: Partial<CanvasToolContext> = {},
): CanvasToolContext {
  const selectedSet = new Set(selectedNodeIds);
  return {
    document: {
      id: 'doc-anchor-workflow-p1',
      name: 'Anchor Workflow P1',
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
    toolOptions: { ...DEFAULT_CANVAS_TOOL_OPTIONS },
    ...overrides,
  } as CanvasToolContext;
}

function projectWithNodes(base: FolioProject, nodes: DesignNode[]): FolioProject {
  return {
    ...base,
    pages: base.pages.map((page, idx) =>
      idx === 0 ? { ...page, document: { ...page.document, nodes } } : page,
    ),
  };
}

// Pure VNode tree walker (expands functional components so tests run cleanly in Node Vitest)
function collectVNodes(node: ComponentChildren, out: Array<VNode<Record<string, unknown>>> = []): Array<VNode<Record<string, unknown>>> {
  if (!node || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectVNodes(child, out);
    return out;
  }
  const vnode = node as VNode<Record<string, unknown>>;
  if (typeof vnode.type === 'function') {
    const rendered = (vnode.type as (props: Record<string, unknown>) => ComponentChildren)(vnode.props ?? {});
    collectVNodes(rendered, out);
    return out;
  }
  out.push(vnode);
  if (vnode.props && 'children' in vnode.props) {
    collectVNodes(vnode.props.children as ComponentChildren, out);
  }
  return out;
}

describe('Direct Selection P1 — Anchor Marquee, Anchor Lasso, Overlay Sync, Lock/Clip & Atomic Undo/Redo', () => {
  it('0. Anchor Lasso selection survives owner-selection reconciliation and remains editable after switching to Direct Selection', () => {
    const p1 = makePathNode('p1', [pt('a1', 10, 10), pt('b1', 20, 20), pt('c1', 30, 30)]);
    const p2 = makePathNode('p2', [pt('a2', 40, 40), pt('b2', 50, 50), pt('c2', 60, 60)]);
    const selected: AnchorRef[] = [
      { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'a1' },
      { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'b1' },
      { nodeId: 'p2', contourId: MAIN_CONTOUR_ID, pointId: 'a2' },
    ];

    // Anchor Lasso changes object selection to the PathNodes owning the selected anchors.
    const afterLassoSelection = reconcileSelectedAnchorsForSelection(selected, [p1, p2]);
    expect(afterLassoSelection).toEqual(selected);

    // Switching to a narrower object selection keeps anchors owned by the still-selected PathNode.
    const afterSelectionChange = reconcileSelectedAnchorsForSelection(afterLassoSelection, [p1]);
    expect(afterSelectionChange).toEqual(selected.slice(0, 2));

    // Re-selecting both PathNodes retains both sets, while removed point IDs are pruned.
    const p1WithoutA1: PathNode = { ...p1, points: p1.points.filter((point) => point.id !== 'a1') };
    expect(reconcileSelectedAnchorsForSelection(selected, [p1WithoutA1, p2])).toEqual(selected.slice(1));

    // The retained multi-anchor selection is accepted by Direct Selection after the handoff.
    const directDown = directSelectionTool.onPointerDown(
      makePointer(
        { x: 20, y: 20 },
        {
          anchorHit: {
            nodeId: 'p1',
            contourId: MAIN_CONTOUR_ID,
            pointId: 'b1',
            pointIndex: 1,
            part: 'anchor',
          },
        },
      ),
      makeContext([p1, p2], ['p1', 'p2'], { selectedAnchors: afterLassoSelection }),
    );
    expect(directDown.selectedAnchors).toEqual(afterLassoSelection);
    expect(directDown.session?.kind).toBe('anchor-edit');

    // A document/object context with no selected owner must not retain stale anchors.
    expect(reconcileSelectedAnchorsForSelection(selected, [])).toEqual([]);
  });

  it('1. Direct Selection Anchor Marquee selects world-space anchors across 2 PathNodes with Shift/Ctrl and falls back to object marquee', () => {
    const p1 = makePathNode('p1', [pt('a1', 0, 0), pt('b1', 100, 0), pt('c1', 100, 100)], {
      x: 50,
      y: 50,
    });
    const p2 = makePathNode('p2', [pt('a2', 0, 0), pt('b2', 100, 0), pt('c2', 100, 100)], {
      x: 200,
      y: 50,
      rotation: 45,
    });
    const nodes = [p1, p2];
    const nodeById = new Map<string, DesignNode>(nodes.map((n) => [n.id, n]));
    const p2a2World = applyMatrixToPoint(computeNodeWorldMatrix(p2, nodeById), { x: p2.x, y: p2.y });

    // Drag marquee over p1.b1 (150, 50) and p2.a2
    const minX = Math.min(140, p2a2World.x - 10);
    const minY = Math.min(40, p2a2World.y - 10);
    const maxX = Math.max(160, p2a2World.x + 10);
    const maxY = Math.max(60, p2a2World.y + 10);

    const ctx = makeContext(nodes, ['p1', 'p2']);
    const down = directSelectionTool.onPointerDown(makePointer({ x: minX, y: minY }), ctx);
    expect(down.session?.kind).toBe('marquee-selection');
    const up = directSelectionTool.onPointerUp(
      makePointer({ x: maxX, y: maxY }),
      makeContext(nodes, ['p1', 'p2'], { session: down.session ?? null }),
    );
    expect(up.selectedAnchors?.map((r) => `${r.nodeId}:${r.pointId}`).sort()).toEqual(['p1:b1', 'p2:a2']);
    expect(up.selection).toEqual(['p1', 'p2']);

    // Shift-marquee adds p1.a1 (50, 50)
    const downShift = directSelectionTool.onPointerDown(
      makePointer({ x: 40, y: 40 }, { shiftKey: true }),
      makeContext(nodes, ['p1', 'p2'], { selectedAnchors: up.selectedAnchors }),
    );
    const upShift = directSelectionTool.onPointerUp(
      makePointer({ x: 60, y: 60 }, { shiftKey: true }),
      makeContext(nodes, ['p1', 'p2'], { session: downShift.session ?? null, selectedAnchors: up.selectedAnchors }),
    );
    expect(upShift.selectedAnchors?.map((r) => `${r.nodeId}:${r.pointId}`).sort()).toEqual([
      'p1:a1',
      'p1:b1',
      'p2:a2',
    ]);

    // Ctrl-marquee removes p1.b1 (150, 50)
    const downCtrl = directSelectionTool.onPointerDown(
      makePointer({ x: 140, y: 40 }, { ctrlKey: true }),
      makeContext(nodes, ['p1', 'p2'], { selectedAnchors: upShift.selectedAnchors }),
    );
    const upCtrl = directSelectionTool.onPointerUp(
      makePointer({ x: 160, y: 60 }, { ctrlKey: true }),
      makeContext(nodes, ['p1', 'p2'], { session: downCtrl.session ?? null, selectedAnchors: upShift.selectedAnchors }),
    );
    expect(upCtrl.selectedAnchors?.map((r) => `${r.nodeId}:${r.pointId}`).sort()).toEqual(['p1:a1', 'p2:a2']);

    // Direct Selection can target Anchors on Paths before their owners are selected.
    const unselectedPathRect = { minX: 40, minY: 40, maxX: 160, maxY: 160 };
    const expectedUnselectedAnchors = selectAnchorsInWorldRect(unselectedPathRect, nodes, nodeById);
    const downObj = directSelectionTool.onPointerDown(makePointer({ x: 40, y: 40 }), makeContext(nodes, []));
    const upObj = directSelectionTool.onPointerUp(
      makePointer({ x: 160, y: 160 }),
      makeContext(nodes, [], { session: downObj.session ?? null }),
    );
    expect(upObj.selectedAnchors).toEqual(expectedUnselectedAnchors);
    expect(upObj.selection).toEqual([...new Set(expectedUnselectedAnchors.map((anchor) => anchor.nodeId))]);
  });

  it('2. Anchor Lasso (lassoTarget: anchors) selects anchors across 2 PathNodes with Shift/Ctrl while default objects mode selects objects', () => {
    const p1 = makePathNode('p1', [pt('a1', 20, 50), pt('b1', 50, 10), pt('c1', 80, 50)]);
    const p2 = makePathNode('p2', [pt('a2', 25, 55), pt('b2', 75, 55), pt('c2', 50, 95)]);
    const nodes = [p1, p2];

    const runLasso = (
      pts: Array<{ x: number; y: number }>,
      opts: { lassoTarget?: 'objects' | 'anchors'; shiftKey?: boolean; ctrlKey?: boolean; selectedAnchors?: readonly AnchorRef[] } = {},
    ) => {
      const ctx = makeContext(nodes, [], {
        selectedAnchors: opts.selectedAnchors,
        toolOptions: { ...DEFAULT_CANVAS_TOOL_OPTIONS, lassoTarget: opts.lassoTarget ?? 'objects' },
      });
      let session = lassoSelectionTool.onPointerDown(
        makePointer(pts[0], { shiftKey: opts.shiftKey, ctrlKey: opts.ctrlKey }),
        ctx,
      ).session ?? null;
      for (let i = 1; i < pts.length - 1; i += 1) {
        session = lassoSelectionTool.onPointerMove(
          makePointer(pts[i], { shiftKey: opts.shiftKey, ctrlKey: opts.ctrlKey }),
          { ...ctx, session },
        ).session ?? session;
      }
      return lassoSelectionTool.onPointerUp(
        makePointer(pts[pts.length - 1], { shiftKey: opts.shiftKey, ctrlKey: opts.ctrlKey }),
        { ...ctx, session },
      );
    };

    const figure8 = [
      { x: 0, y: 20 },
      { x: 40, y: 20 },
      { x: 60, y: 80 },
      { x: 100, y: 80 },
      { x: 100, y: 20 },
      { x: 60, y: 20 },
      { x: 40, y: 80 },
      { x: 0, y: 80 },
    ];

    const anchorRes = runLasso(figure8, { lassoTarget: 'anchors' });
    expect(anchorRes.selectedAnchors?.map((r) => `${r.nodeId}:${r.pointId}`).sort()).toEqual([
      'p1:a1',
      'p1:c1',
      'p2:a2',
      'p2:b2',
    ]);
    expect(anchorRes.selection).toEqual(['p1', 'p2']);

    // Additive Shift-lasso adds p1:b1 (50, 10)
    const addBox = [
      { x: 40, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 20 },
      { x: 40, y: 20 },
    ];
    const added = runLasso(addBox, {
      lassoTarget: 'anchors',
      shiftKey: true,
      selectedAnchors: anchorRes.selectedAnchors,
    });
    expect(added.selectedAnchors).toHaveLength(5);

    // Subtractive Ctrl-lasso removes p1:b1
    const sub = runLasso(addBox, {
      lassoTarget: 'anchors',
      ctrlKey: true,
      selectedAnchors: added.selectedAnchors,
    });
    expect(sub.selectedAnchors).toHaveLength(4);

    // Default 'objects' mode selects objects without selectedAnchors
    const objRes = runLasso(figure8, { lassoTarget: 'objects' });
    expect(objRes.selection).toEqual(['p1', 'p2']);
    expect(objRes.selectedAnchors).toBeUndefined();
  });

  it('3. End-to-end Anchor Workflow: Anchor Marquee -> Atomic Multi-Anchor Drag -> Atomic Multi-Anchor Delete', () => {
    const p1 = makePathNode('p1', [pt('a1', 0, 0), pt('b1', 100, 0), pt('c1', 100, 100), pt('d1', 0, 100)]);
    const p2 = makePathNode('p2', [pt('a2', 0, 0), pt('b2', 100, 0), pt('c2', 100, 100), pt('d2', 0, 100)], {
      x: 200,
      y: 0,
    });
    const nodes = [p1, p2];

    // Step 1: Anchor Marquee selects p1:b1 (100,0) and p2:a2 (200,0)
    const mDown = directSelectionTool.onPointerDown(makePointer({ x: 90, y: -10 }), makeContext(nodes, ['p1', 'p2']));
    const mUp = directSelectionTool.onPointerUp(
      makePointer({ x: 210, y: 10 }),
      makeContext(nodes, ['p1', 'p2'], { session: mDown.session ?? null }),
    );
    const anchors = mUp.selectedAnchors!;
    expect(anchors).toHaveLength(2);

    // Step 2: Drag p1:b1 by (+15, +20) -> moves both p1:b1 and p2:a2 atomically
    const dDown = directSelectionTool.onPointerDown(
      makePointer(
        { x: 100, y: 0 },
        { anchorHit: { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'b1', pointIndex: 1, part: 'anchor' } },
      ),
      makeContext(nodes, ['p1', 'p2'], { selectedAnchors: anchors }),
    );
    const dMove = directSelectionTool.onPointerMove(
      makePointer({ x: 115, y: 20 }),
      makeContext(nodes, ['p1', 'p2'], { session: dDown.session ?? null, selectedAnchors: anchors }),
    );
    const dUp = directSelectionTool.onPointerUp(
      makePointer({ x: 115, y: 20 }),
      makeContext(nodes, ['p1', 'p2'], { session: dMove.session ?? null, selectedAnchors: anchors }),
    );
    expect(dUp.commitNodes).toHaveLength(2);

    // Step 3: Delete both selected anchors atomically -> each 4-point closed quad becomes 3-point triangle
    const draggedNodes = dUp.commitNodes as PathNode[];
    const delRes = directSelectionTool.onKeyDown(
      makeKey('Delete'),
      makeContext(draggedNodes, ['p1', 'p2'], { selectedAnchors: anchors }),
    );
    expect(delRes.commitNodes).toHaveLength(2);
    expect((delRes.commitNodes![0] as PathNode).points).toHaveLength(3);
    expect((delRes.commitNodes![1] as PathNode).points).toHaveLength(3);
  });

  it('4. Effective-lock parent protection: PathNode inside locked Frame is immune to Anchor Marquee, Anchor Lasso, drag, and delete', () => {
    const lockedFrame: FrameNode = {
      ...createFrameNode(),
      id: 'locked-frame',
      x: 0,
      y: 0,
      width: 300,
      height: 300,
      locked: true,
    };
    const childPath = makePathNode('child-path', [pt('a', 10, 10), pt('b', 90, 10), pt('c', 90, 90), pt('d', 10, 90)], {
      parentId: lockedFrame.id,
      locked: false,
    });
    const nodes: DesignNode[] = [lockedFrame, childPath];

    // Anchor Marquee ignores effectively locked childPath
    const mDown = directSelectionTool.onPointerDown(makePointer({ x: 0, y: 0 }), makeContext(nodes, ['child-path']));
    const mUp = directSelectionTool.onPointerUp(
      makePointer({ x: 100, y: 100 }),
      makeContext(nodes, ['child-path'], { session: mDown.session ?? null }),
    );
    expect(mUp.selectedAnchors).toEqual([]);

    // Anchor Lasso ignores effectively locked childPath
    const lCtx = makeContext(nodes, [], {
      toolOptions: { ...DEFAULT_CANVAS_TOOL_OPTIONS, lassoTarget: 'anchors' },
    });
    const lDown = lassoSelectionTool.onPointerDown(makePointer({ x: 0, y: 0 }), lCtx);
    const lM1 = lassoSelectionTool.onPointerMove(makePointer({ x: 100, y: 0 }), { ...lCtx, session: lDown.session ?? null });
    const lM2 = lassoSelectionTool.onPointerMove(makePointer({ x: 100, y: 100 }), { ...lCtx, session: lM1.session ?? null });
    const lUp = lassoSelectionTool.onPointerUp(makePointer({ x: 0, y: 100 }), { ...lCtx, session: lM2.session ?? null });
    expect(lUp.selectedAnchors).toEqual([]);

    // Multi-anchor Delete ignores effectively locked childPath
    const delRes = directSelectionTool.onKeyDown(
      makeKey('Delete'),
      makeContext(nodes, ['child-path'], {
        selectedAnchors: [
          { nodeId: 'child-path', contourId: MAIN_CONTOUR_ID, pointId: 'a' },
          { nodeId: 'child-path', contourId: MAIN_CONTOUR_ID, pointId: 'b' },
        ],
      }),
    );
    expect(delRes.commitNodes).toBeUndefined();
  });

  it('5. Clipping ancestor & ghost anchor parity: clipped anchor is selectable via Anchor Marquee and renders selected + ghost opacity 0.45', () => {
    const clipFrame: FrameNode = {
      ...createFrameNode(),
      id: 'clip-frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
    };
    const path = makePathNode('clipped-path', [pt('inside', 20, 20), pt('outside', 150, 50), pt('bot', 20, 80)], {
      parentId: clipFrame.id,
    });
    const nodes: DesignNode[] = [clipFrame, path];

    // Anchor Marquee over clipped anchor 'outside' at (150, 50)
    const mDown = directSelectionTool.onPointerDown(makePointer({ x: 140, y: 40 }), makeContext(nodes, ['clipped-path']));
    const mUp = directSelectionTool.onPointerUp(
      makePointer({ x: 160, y: 60 }),
      makeContext(nodes, ['clipped-path'], { session: mDown.session ?? null }),
    );
    expect(mUp.selectedAnchors).toEqual([
      { nodeId: 'clipped-path', contourId: MAIN_CONTOUR_ID, pointId: 'outside' },
    ]);

    // Render CanvasInteractiveOverlays and verify clipped anchor has data-anchor-selected="true", opacity=0.45, pointer-events="all"
    const vnodes = collectVNodes(
      <CanvasInteractiveOverlays
        docWidth={1200}
        docHeight={800}
        invZoom={1}
        toolId="direct-selection"
        toolOptions={DEFAULT_CANVAS_TOOL_OPTIONS}
        toolSession={null}
        toolOverlay={null}
        selectedNodes={[path]}
        selectedPathNodes={[path]}
        selectionBounds={null}
        showSelectionBox={false}
        canResize={false}
        showVectorAnchors={true}
        vectorAnchorsInteractive={true}
        selectedAnchors={mUp.selectedAnchors}
        activeAnchor={mUp.activeAnchor ?? null}
        previewCreateNodes={null}
        canvasNodes={nodes}
        components={[]}
        maskPrefix="test"
        clipMaskMap={new Map()}
        frameClipMap={new Map()}
        componentById={new Map()}
        shapeBuilderHoverArrangement={null}
        shapeBuilderHoveredFace={null}
        altHeld={false}
        smartHandleNode={null}
        pivotPoint={null}
        spacingRedlines={null}
        pathSnapWorldPoint={null}
        hoverPoint={null}
        eyedropperLoupe={null}
        guides={[]}
      />,
    );
    const outsideEl = vnodes.find(
      (v) => v.props?.['data-anchor-point-id'] === 'outside' && v.props?.['data-anchor-part'] === 'anchor',
    );
    expect(outsideEl).toBeDefined();
    expect(outsideEl?.props?.['data-anchor-selected']).toBe('true');
    expect(outsideEl?.props?.opacity).toBe(0.45);
    expect(outsideEl?.props?.['pointer-events']).toBe('all');
  });

  it('uses canonical Path geometry for Anchor clicks and never commits a click-only projection normalization', () => {
    const canonical = makePathNode('canonical-path', [
      pt('a', 0, 0),
      pt('b', 160, 0),
      pt('c', 160, 160),
      pt('d', 0, 160),
    ], { x: 300, y: 300, width: 160, height: 160 });
    const resolvedProjection: PathNode = {
      ...canonical,
      y: 258.51,
      height: 201.49,
      points: [
        pt('a', 0, 0),
        pt('b', 160, 41.49),
        pt('c', 160, 201.49),
        pt('d', 0, 201.49),
      ],
    };
    const canonicalDocument = {
      id: 'canonical-anchor-document',
      name: 'Canonical Anchor Document',
      width: 1200,
      height: 800,
      background: '#ffffff',
      nodes: [canonical],
    };
    const context = makeContext([resolvedProjection], [], { canonicalDocument });
    const down = directSelectionTool.onPointerDown(
      makePointer(
        { x: 300, y: 300 },
        {
          clientX: 500,
          clientY: 400,
          anchorHit: {
            nodeId: canonical.id,
            contourId: MAIN_CONTOUR_ID,
            pointId: 'a',
            pointIndex: 0,
            part: 'anchor',
          },
        },
      ),
      context,
    );

    expect(down.session?.kind).toBe('anchor-edit');
    expect(down.session?.kind === 'anchor-edit' ? down.session.node : null).toEqual(canonical);
    expect(down.selectedAnchors).toEqual([
      { nodeId: canonical.id, contourId: MAIN_CONTOUR_ID, pointId: 'a' },
    ]);

    // A re-render may change the Canvas-to-world transform after pointer-down.
    // The physical cursor has not moved, so this must remain a click, not a drag preview.
    const clickMove = directSelectionTool.onPointerMove(
      makePointer({ x: 300, y: 258.51 }, { clientX: 500, clientY: 400 }),
      { ...context, session: down.session ?? null },
    );
    expect(clickMove.previewNodes).toBeUndefined();
    expect(clickMove.session?.kind).toBe('anchor-edit');

    const clickUp = directSelectionTool.onPointerUp(
      makePointer({ x: 300, y: 258.51 }, { clientX: 500, clientY: 400 }),
      { ...context, session: clickMove.session ?? down.session ?? null },
    );
    expect(clickUp.commitNodes).toBeUndefined();
    expect(clickUp.session).toBeNull();

    const dragMove = directSelectionTool.onPointerMove(
      makePointer({ x: 320, y: 314 }, { clientX: 520, clientY: 414 }),
      { ...context, session: down.session ?? null },
    );
    expect(dragMove.previewNodes).toHaveLength(1);
    const preview = dragMove.previewNodes?.[0] as PathNode;
    expect(preview.y).toBe(canonical.y);
    expect(preview.points[0].x).toBeCloseTo(20, 2);
    expect(preview.points[0].y).toBeCloseTo(14, 2);
  });

  it('6. Atomic Undo/Redo across 2 PathNodes via editorReducer: 1 history entry restores and reapplies both PathNodes', () => {
    const p1 = makePathNode('p1', [pt('a1', 0, 0), pt('b1', 100, 0), pt('c1', 100, 100)]);
    const p2 = makePathNode('p2', [pt('a2', 0, 0), pt('b2', 100, 0), pt('c2', 100, 100)], { x: 200, y: 0 });
    const baseProject = projectWithNodes(createInitialProject(), [p1, p2]);
    let state = createEditorState(baseProject);

    const anchors: AnchorRef[] = [
      { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'b1' },
      { nodeId: 'p2', contourId: MAIN_CONTOUR_ID, pointId: 'a2' },
    ];
    const nodes = state.project.pages[0].document.nodes;
    const dDown = directSelectionTool.onPointerDown(
      makePointer(
        { x: 100, y: 0 },
        { anchorHit: { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'b1', pointIndex: 1, part: 'anchor' } },
      ),
      makeContext(nodes, ['p1', 'p2'], { selectedAnchors: anchors }),
    );
    const dMove = directSelectionTool.onPointerMove(
      makePointer({ x: 125, y: 0 }),
      makeContext(nodes, ['p1', 'p2'], { session: dDown.session ?? null, selectedAnchors: anchors }),
    );
    const dUp = directSelectionTool.onPointerUp(
      makePointer({ x: 125, y: 0 }),
      makeContext(nodes, ['p1', 'p2'], { session: dMove.session ?? null, selectedAnchors: anchors }),
    );
    expect(dUp.commitNodes).toHaveLength(2);

    // Dispatch single atomic replace-nodes action
    state = editorReducer(state, {
      type: 'replace-nodes',
      removeIds: dUp.commitNodes!.map((n) => n.id),
      insertNodes: dUp.commitNodes!,
    });
    expect(state.past).toHaveLength(1);
    const afterP1 = state.project.pages[0].document.nodes.find((n) => n.id === 'p1') as PathNode;
    const afterP2 = state.project.pages[0].document.nodes.find((n) => n.id === 'p2') as PathNode;
    expect(afterP1.points[1].x).toBeCloseTo(125, 1);
    expect(afterP2.x).toBeCloseTo(225, 1);

    // 1x undo restores both PathNodes
    state = editorReducer(state, { type: 'undo' });
    const undoneP1 = state.project.pages[0].document.nodes.find((n) => n.id === 'p1') as PathNode;
    const undoneP2 = state.project.pages[0].document.nodes.find((n) => n.id === 'p2') as PathNode;
    expect(undoneP1.points[1].x).toBeCloseTo(100, 1);
    expect(undoneP2.x).toBeCloseTo(200, 1);

    // 1x redo reapplies both PathNodes
    state = editorReducer(state, { type: 'redo' });
    const redoneP1 = state.project.pages[0].document.nodes.find((n) => n.id === 'p1') as PathNode;
    const redoneP2 = state.project.pages[0].document.nodes.find((n) => n.id === 'p2') as PathNode;
    expect(redoneP1.points[1].x).toBeCloseTo(125, 1);
    expect(redoneP2.x).toBeCloseTo(225, 1);
  });

  it('7. UI ToolOptionsBar Lasso Target switch & CanvasInteractiveOverlays multi-anchor highlight (3 selectedAnchors across 2 PathNodes)', () => {
    const onChangeOptions = vi.fn();
    const baseBarProps = {
      workspace: 'main' as const,
      toolId: 'lasso-selection' as const,
      toolOptions: { ...DEFAULT_CANVAS_TOOL_OPTIONS, lassoTarget: 'objects' as const },
      selectedNodes: [],
      onChangeOptions,
      onPathfinder: vi.fn(),
      onCombine: vi.fn(),
      onConvertToPath: vi.fn(),
      onFlip: vi.fn(),
      onRotate90: vi.fn(),
      onTogglePathClosed: vi.fn(),
      onReversePath: vi.fn(),
      onSimplifyPath: vi.fn(),
      onRoundPathCorners: vi.fn(),
      onResetPathCorners: vi.fn(),
      onEnterComponentMaster: vi.fn(),
      onExitComponentMaster: vi.fn(),
      onBackToDesign: vi.fn(),
    };

    // When lassoTarget === 'objects': both Target and Mode selects are rendered
    const barObjectsNodes = collectVNodes(<ToolOptionsBar {...baseBarProps} />);
    const targetSelect = barObjectsNodes.find((v) => v.type === 'select' && v.props?.['aria-label'] === 'Lasso selection target');
    const modeSelectObjects = barObjectsNodes.find((v) => v.type === 'select' && v.props?.['aria-label'] === 'Lasso selection mode');
    expect(targetSelect).toBeDefined();
    expect(modeSelectObjects).toBeDefined();

    // Switching Target to 'anchors' invokes onChangeOptions({ lassoTarget: 'anchors' })
    (targetSelect?.props?.onChange as (e: { target: { value: string } }) => void)({ target: { value: 'anchors' } });
    expect(onChangeOptions).toHaveBeenCalledWith({ lassoTarget: 'anchors' });

    // When lassoTarget === 'anchors': Mode select is hidden
    const barAnchorsNodes = collectVNodes(
      <ToolOptionsBar
        {...baseBarProps}
        toolOptions={{ ...DEFAULT_CANVAS_TOOL_OPTIONS, lassoTarget: 'anchors' }}
      />,
    );
    const modeSelectAnchors = barAnchorsNodes.find((v) => v.type === 'select' && v.props?.['aria-label'] === 'Lasso selection mode');
    expect(modeSelectAnchors).toBeUndefined();

    // CanvasInteractiveOverlays with 3 selectedAnchors across 2 PathNodes marks all 3 with data-anchor-selected="true"
    const p1 = makePathNode('p1', [pt('a1', 0, 0), pt('b1', 100, 0), pt('c1', 100, 100)]);
    const p2 = makePathNode('p2', [pt('a2', 0, 0), pt('b2', 100, 0), pt('c2', 100, 100)], { x: 200, y: 0 });
    const selectedAnchors: AnchorRef[] = [
      { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'a1' },
      { nodeId: 'p1', contourId: MAIN_CONTOUR_ID, pointId: 'b1' },
      { nodeId: 'p2', contourId: MAIN_CONTOUR_ID, pointId: 'a2' },
    ];
    const overlayNodes = collectVNodes(
      <CanvasInteractiveOverlays
        docWidth={1200}
        docHeight={800}
        invZoom={1}
        toolId="lasso-selection"
        toolOptions={{ ...DEFAULT_CANVAS_TOOL_OPTIONS, lassoTarget: 'anchors' }}
        toolSession={null}
        toolOverlay={null}
        selectedNodes={[p1, p2]}
        selectedPathNodes={[p1, p2]}
        selectionBounds={null}
        showSelectionBox={false}
        canResize={false}
        showVectorAnchors={false}
        vectorAnchorsInteractive={false}
        selectedAnchors={selectedAnchors}
        activeAnchor={deriveActiveAnchorFromSelection(selectedAnchors, [p1, p2])}
        previewCreateNodes={null}
        canvasNodes={[p1, p2]}
        components={[]}
        maskPrefix="test"
        clipMaskMap={new Map()}
        frameClipMap={new Map()}
        componentById={new Map()}
        shapeBuilderHoverArrangement={null}
        shapeBuilderHoveredFace={null}
        altHeld={false}
        smartHandleNode={null}
        pivotPoint={null}
        spacingRedlines={null}
        pathSnapWorldPoint={null}
        hoverPoint={null}
        eyedropperLoupe={null}
        guides={[]}
      />,
    );
    const selectedAnchorEls = overlayNodes.filter((v) => v.props?.['data-anchor-selected'] === 'true');
    expect(selectedAnchorEls).toHaveLength(3);
  });
});
