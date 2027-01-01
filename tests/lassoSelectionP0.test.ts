import { describe, expect, it, vi } from 'vitest';
import { createEllipseNode, createFrameNode, createRectNode } from '../src/core/document/factory';
import type { DesignNode, EllipseNode, FrameNode, PathNode, RectNode, VectorAnchorPoint } from '../src/core/document/types';
import {
  createGestureSessionController,
  registerActiveCanvasGestureBridge,
  runAbortFirstUndoRedo,
} from '../src/engines/canvas/gestureSessionGate';
import {
  createLassoClipCache,
  doesLassoIntersectVisibleNode,
  invertMatrixConditionAware,
  type Point2D,
} from '../src/engines/canvas/lasso';
import { lassoSelectionTool } from '../src/engines/canvas/tools/lasso-selection';
import type { CanvasToolContext, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';

function makePointer(
  point: Point2D,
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

function makeContext(
  nodes: readonly DesignNode[],
  selectedNodeIds: readonly string[] = [],
  overrides: Partial<CanvasToolContext> = {},
): CanvasToolContext {
  return {
    document: {
      id: 'doc-lasso-p0',
      name: 'Lasso P0',
      width: 1200,
      height: 800,
      background: '#ffffff',
      nodes: [...nodes],
    },
    canvasNodes: [...nodes],
    selectableNodes: nodes.filter((n) => n.visible !== false && !n.locked),
    selectedNodeIds: [...selectedNodeIds],
    zoom: 1,
    pan: { x: 0, y: 0 },
    snapEnabled: false,
    gridSize: 8,
    toolOptions: {
      brushSize: 4,
      brushColor: '#000000',
      brushOpacity: 1,
      brushPreset: 'round',
      brushCap: 'round',
      brushSmoothing: 0.5,
      eraserSize: 16,
      eraserMode: 'vector',
      eraserTarget: 'all',
      paintBucketTolerance: 'medium',
      paintBucketTarget: 'fill',
      paintBucketColor: '#000000',
    },
    session: null,
    ...overrides,
  } as CanvasToolContext;
}

function runLassoDrag(
  nodes: readonly DesignNode[],
  points: readonly Point2D[],
  options: {
    selectedNodeIds?: readonly string[];
    downMods?: Partial<CanvasToolPointerInput>;
    moveMods?: Partial<CanvasToolPointerInput>;
    upMods?: Partial<CanvasToolPointerInput>;
    zoom?: number;
  } = {},
) {
  const down = lassoSelectionTool.onPointerDown(
    makePointer(points[0], options.downMods),
    makeContext(nodes, options.selectedNodeIds ?? [], { zoom: options.zoom ?? 1 }),
  );
  let session = down.session ?? null;
  for (let i = 1; i < points.length - 1; i += 1) {
    const move = lassoSelectionTool.onPointerMove(
      makePointer(points[i], options.moveMods),
      makeContext(nodes, options.selectedNodeIds ?? [], { session, zoom: options.zoom ?? 1 }),
    );
    if ('session' in move) session = move.session ?? null;
  }
  return lassoSelectionTool.onPointerUp(
    makePointer(points[points.length - 1], options.upMods),
    makeContext(nodes, options.selectedNodeIds ?? [], { session, zoom: options.zoom ?? 1 }),
  );
}

function pt(id: string, x: number, y: number): VectorAnchorPoint {
  return { id, x, y, pointType: 'corner' };
}

function makeCompoundHollowPath(id: string, x = 0, y = 0): PathNode {
  const base = createRectNode();
  return {
    ...base,
    type: 'path',
    id,
    x,
    y,
    width: 100,
    height: 100,
    closed: true,
    style: {
      ...base.style,
      fill: '#3b82f6',
      fillRule: 'evenodd',
    },
    points: [
      pt('o0', 0, 0),
      pt('o1', 100, 0),
      pt('o2', 100, 100),
      pt('o3', 0, 100),
    ],
    subpaths: [
      {
        id: 'hole-0',
        closed: true,
        points: [
          pt('h0', 25, 25),
          pt('h1', 75, 25),
          pt('h2', 75, 75),
          pt('h3', 25, 75),
        ],
      },
    ],
  };
}

describe('Lasso Selection P0 — Correctness, Clip-Awareness & Lifecycle', () => {
  it('1. prevents clip leakage on Frame with clipContent: true', () => {
    const frame: FrameNode = {
      ...createFrameNode(),
      id: 'clip-frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'overflow-child',
      parentId: frame.id,
      x: 50,
      y: 10,
      width: 120, // overflows frame [0..100] out to x=170
      height: 40,
    };
    const nodes = [frame, child];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Lasso ONLY touches clipped overflow region [120..160] x [15..45]
    const clippedOutLasso: Point2D[] = [
      { x: 120, y: 15 },
      { x: 160, y: 15 },
      { x: 160, y: 45 },
      { x: 120, y: 45 },
    ];
    expect(doesLassoIntersectVisibleNode(clippedOutLasso, child, nodeById, createLassoClipCache())).toBe(false);

    // Lasso touches visible region [60..90] x [15..45]
    const visibleLasso: Point2D[] = [
      { x: 60, y: 15 },
      { x: 90, y: 15 },
      { x: 90, y: 45 },
      { x: 60, y: 45 },
    ];
    expect(doesLassoIntersectVisibleNode(visibleLasso, child, nodeById, createLassoClipCache())).toBe(true);
  });

  it('2. respects Frame borderRadius when clipContent: true (no corner leakage)', () => {
    const baseFrame = createFrameNode();
    const frame: FrameNode = {
      ...baseFrame,
      id: 'rounded-frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
      style: { ...baseFrame.style, radius: 50 }, // circular clip of radius 50 centered at (50, 50)
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'corner-child',
      parentId: frame.id,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    };
    const nodes = [frame, child];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Top-left corner triangle [0..10] x [0..10] is outside radius-50 arc
    const cornerLasso: Point2D[] = [
      { x: 1, y: 1 },
      { x: 10, y: 1 },
      { x: 1, y: 10 },
    ];
    expect(doesLassoIntersectVisibleNode(cornerLasso, child, nodeById, createLassoClipCache())).toBe(false);

    // Inside the rounded arc
    const insideLasso: Point2D[] = [
      { x: 40, y: 40 },
      { x: 60, y: 40 },
      { x: 60, y: 60 },
      { x: 40, y: 60 },
    ];
    expect(doesLassoIntersectVisibleNode(insideLasso, child, nodeById, createLassoClipCache())).toBe(true);

    // Per-corner style.cornerRadii: topLeft=50 clipped, bottomRight=0 sharp & selectable
    const perCornerFrame: FrameNode = {
      ...baseFrame,
      id: 'per-corner-frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
      style: {
        ...baseFrame.style,
        radius: 0,
        cornerRadii: { topLeft: 50, topRight: 0, bottomRight: 0, bottomLeft: 0 },
      },
    };
    const perCornerChild: RectNode = {
      ...createRectNode(),
      id: 'per-corner-child',
      parentId: perCornerFrame.id,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    };
    const pcById = new Map<string, DesignNode>([
      [perCornerFrame.id, perCornerFrame],
      [perCornerChild.id, perCornerChild],
    ]);
    // Top-left corner (radius 50) is clipped out
    expect(doesLassoIntersectVisibleNode(cornerLasso, perCornerChild, pcById, createLassoClipCache())).toBe(false);
    // Bottom-right corner (radius 0) is sharp and remains selectable
    const brCornerLasso: Point2D[] = [
      { x: 92, y: 92 },
      { x: 99, y: 92 },
      { x: 99, y: 99 },
      { x: 92, y: 99 },
    ];
    expect(doesLassoIntersectVisibleNode(brCornerLasso, perCornerChild, pcById, createLassoClipCache())).toBe(true);
  });

  it('3. handles 45-degree rotated rect accurately (rejects empty AABB corner, hits OBB)', () => {
    const rect: RectNode = {
      ...createRectNode(),
      id: 'rot-45',
      x: 100,
      y: 100,
      width: 100,
      height: 20,
      rotation: 45,
    };
    const nodeById = new Map<string, DesignNode>([[rect.id, rect]]);

    // Empty AABB corner far from the 45-deg rotated bar
    const emptyCornerLasso: Point2D[] = [
      { x: 175, y: 68 },
      { x: 185, y: 68 },
      { x: 185, y: 78 },
      { x: 175, y: 78 },
    ];
    expect(doesLassoIntersectVisibleNode(emptyCornerLasso, rect, nodeById, createLassoClipCache())).toBe(false);

    // Directly over the rotated center (150, 110)
    const hitObbLasso: Point2D[] = [
      { x: 145, y: 105 },
      { x: 155, y: 105 },
      { x: 155, y: 115 },
      { x: 145, y: 115 },
    ];
    expect(doesLassoIntersectVisibleNode(hitObbLasso, rect, nodeById, createLassoClipCache())).toBe(true);
  });

  it('4. detects narrow arc sliver (~0.022 width) and its 90-degree rotated counterpart', () => {
    // Circle clip centered at (0, 0) with radius 100 -> bbox [-100, 100] x [-100, 100]
    const circleClip: EllipseNode = {
      ...createEllipseNode(),
      id: 'sliver-circle',
      x: -100,
      y: -100,
      width: 200,
      height: 200,
      isContainer: true,
      clipContent: true,
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'sliver-child',
      parentId: circleClip.id,
      x: 60, // document-space [60, 100]
      y: 63, // document-space [63, 100]
      width: 40,
      height: 37,
    };
    const nodes = [circleClip, child];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    const lasso: Point2D[] = [
      { x: 41.4, y: 100 },
      { x: 100, y: 41.4 },
      { x: 100, y: 100 },
    ];
    expect(doesLassoIntersectVisibleNode(lasso, child, nodeById, createLassoClipCache())).toBe(true);

    // 90-degree rotated version: (x, y) -> (-y, x)
    const rot90 = (p: Point2D): Point2D => ({ x: -p.y, y: p.x });
    const childRot90: RectNode = {
      ...createRectNode(),
      id: 'sliver-child-90',
      parentId: circleClip.id,
      x: -100, // document-space [-100, -63]
      y: 60, // document-space [60, 100]
      width: 37,
      height: 40,
    };
    const nodes90 = [circleClip, childRot90];
    const nodeById90 = new Map(nodes90.map((n) => [n.id, n]));
    const lasso90 = lasso.map(rot90);
    expect(doesLassoIntersectVisibleNode(lasso90, childRot90, nodeById90, createLassoClipCache())).toBe(true);
  });

  it('5. respects compound path hole (node own fillRule): misses hole, hits filled ring', () => {
    const hollow = makeCompoundHollowPath('hollow-path', 0, 0);
    const nodeById = new Map<string, DesignNode>([[hollow.id, hollow]]);

    // Entirely inside the hole [25..75] x [25..75]
    const inHoleLasso: Point2D[] = [
      { x: 35, y: 35 },
      { x: 65, y: 35 },
      { x: 65, y: 65 },
      { x: 35, y: 65 },
    ];
    expect(doesLassoIntersectVisibleNode(inHoleLasso, hollow, nodeById, createLassoClipCache())).toBe(false);

    // Touches filled outer ring [5..20] x [5..20]
    const onRingLasso: Point2D[] = [
      { x: 5, y: 5 },
      { x: 20, y: 5 },
      { x: 20, y: 20 },
      { x: 5, y: 20 },
    ];
    expect(doesLassoIntersectVisibleNode(onRingLasso, hollow, nodeById, createLassoClipCache())).toBe(true);
  });

  it('6. handles multi-ellipse nested clips (joint intersection required)', () => {
    // Outer ellipse centered at (50, 50), r=50 -> [0..100] x [0..100]
    const e1: EllipseNode = {
      ...createEllipseNode(),
      id: 'e1',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      isContainer: true,
      clipContent: true,
    };
    // Inner ellipse centered at (110, 50), r=50 -> [60..160] x [0..100]; overlap lens is x in [60..100]
    const e2: EllipseNode = {
      ...createEllipseNode(),
      id: 'e2',
      parentId: e1.id,
      x: 60,
      y: 0,
      width: 100,
      height: 100,
      isContainer: true,
      clipContent: true,
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'dual-ellipse-child',
      parentId: e2.id,
      x: 0, // covers [0..160] x [0..100] in document space
      y: 0,
      width: 160,
      height: 100,
    };
    const nodes = [e1, e2, child];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Inside joint lens around (80, 50)
    const lensLasso: Point2D[] = [
      { x: 75, y: 45 },
      { x: 85, y: 45 },
      { x: 85, y: 55 },
      { x: 75, y: 55 },
    ];
    expect(doesLassoIntersectVisibleNode(lensLasso, child, nodeById, createLassoClipCache())).toBe(true);

    // Touches e1 on the left (x=10..30) and e2 on the right (x=130..150) via a U-shape going above both (y=-20)
    // Never enters the joint lens e1 ∩ e2!
    const disjointLasso: Point2D[] = [
      { x: 10, y: 40 },
      { x: 30, y: 40 },
      { x: 30, y: -10 },
      { x: 130, y: -10 },
      { x: 130, y: 40 },
      { x: 150, y: 40 },
      { x: 150, y: -25 },
      { x: 10, y: -25 },
    ];
    expect(doesLassoIntersectVisibleNode(disjointLasso, child, nodeById, createLassoClipCache())).toBe(false);
  });

  it('7. preserves closely spaced Y-events (< 1e-7) without dropping valid slivers or producing degenerate slabs', () => {
    const rect: RectNode = {
      ...createRectNode(),
      id: 'thin-strip',
      x: 0,
      y: 10,
      width: 100,
      height: 5e-8,
    };
    const nodeById = new Map<string, DesignNode>([[rect.id, rect]]);
    const lasso: Point2D[] = [
      { x: 20, y: 10 - 1e-7 },
      { x: 80, y: 10 - 1e-7 },
      { x: 80, y: 10 + 1e-7 },
      { x: 20, y: 10 + 1e-7 },
    ];
    expect(doesLassoIntersectVisibleNode(lasso, rect, nodeById, createLassoClipCache())).toBe(true);
  });

  it('8. enforces condition-aware 2x2 SVD guard on extreme transforms', () => {
    // Orthogonal 1e-4 scale MUST pass (det = 1e-8)
    expect(invertMatrixConditionAware([1e-4, 0, 0, 1e-4, 10, 20])).not.toBeNull();

    // Flip (scaleX = -1) MUST pass
    expect(invertMatrixConditionAware([-1, 0, 0, 1, 50, 0])).not.toBeNull();

    // Singular scaleX = 0 MUST be rejected
    expect(invertMatrixConditionAware([0, 0, 0, 1, 0, 0])).toBeNull();

    // Extreme anisotropic diag(1e-15, 1e15) MUST be rejected
    expect(invertMatrixConditionAware([1e-15, 0, 0, 1e15, 0, 0])).toBeNull();

    // Near-collinear axes sin(theta) = 1e-9 MUST be rejected
    const theta = 1e-9;
    expect(invertMatrixConditionAware([1, 0, Math.cos(theta), Math.sin(theta), 0, 0])).toBeNull();

    // End-to-end node with scaleX = 0 does not throw or return true
    const degenerateNode: RectNode = {
      ...createRectNode(),
      id: 'deg-node',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      scaleX: 0,
    };
    const nodeById = new Map<string, DesignNode>([[degenerateNode.id, degenerateNode]]);
    const lasso: Point2D[] = [
      { x: -10, y: -10 },
      { x: 110, y: -10 },
      { x: 110, y: 110 },
      { x: -10, y: 110 },
    ];
    expect(() => doesLassoIntersectVisibleNode(lasso, degenerateNode, nodeById, createLassoClipCache())).not.toThrow();
    expect(doesLassoIntersectVisibleNode(lasso, degenerateNode, nodeById, createLassoClipCache())).toBe(false);
  });

  it('9. selects zero-area open unfilled path/line only in visible (unclipped) portion', () => {
    const frame: FrameNode = {
      ...createFrameNode(),
      id: 'line-clip',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
    };
    const basePath = createRectNode();
    const openLine: PathNode = {
      ...basePath,
      type: 'path',
      id: 'open-line',
      parentId: frame.id,
      x: 0,
      y: 50,
      width: 200,
      height: 1,
      closed: false,
      style: { ...basePath.style, fill: 'none', stroke: '#000000' },
      points: [pt('l0', 0, 0), pt('l1', 200, 0)],
    };
    const nodes = [frame, openLine];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Crosses clipped-out portion x in [130..170]
    const clippedLasso: Point2D[] = [
      { x: 130, y: 30 },
      { x: 170, y: 30 },
      { x: 170, y: 70 },
      { x: 130, y: 70 },
    ];
    expect(doesLassoIntersectVisibleNode(clippedLasso, openLine, nodeById, createLassoClipCache())).toBe(false);

    // Crosses visible portion x in [30..70]
    const visibleLasso: Point2D[] = [
      { x: 30, y: 30 },
      { x: 70, y: 30 },
      { x: 70, y: 70 },
      { x: 30, y: 70 },
    ];
    expect(doesLassoIntersectVisibleNode(visibleLasso, openLine, nodeById, createLassoClipCache())).toBe(true);
  });

  it('10. handles lostpointercapture idempotently with pointerup and Rig handler composition', () => {
    const ctrl = createGestureSessionController('doc-cap');
    const releaseSpy = vi.fn();
    const cleanupSpy = vi.fn();
    const rigSpy = vi.fn();

    // Case A: pointerup finishes first -> subsequent lostpointercapture is a no-op
    ctrl.beginGesture();
    expect(ctrl.canCommitActiveGesture()).toBe(true);
    ctrl.endGesture();
    const abortedAfterUp = ctrl.abortActiveGesture('lostpointercapture', releaseSpy, cleanupSpy);
    expect(abortedAfterUp).toBe(false);
    expect(releaseSpy).not.toHaveBeenCalled();
    expect(cleanupSpy).not.toHaveBeenCalled();

    // Case B: lostpointercapture fires mid-drag without pointerup -> aborts cleanly & composes Rig handler
    ctrl.beginGesture();
    const composedLostCapture = () => {
      rigSpy();
      return ctrl.abortActiveGesture('lostpointercapture', releaseSpy, cleanupSpy);
    };
    expect(composedLostCapture()).toBe(true);
    expect(rigSpy).toHaveBeenCalledTimes(1);
    expect(releaseSpy).toHaveBeenCalledTimes(1);
    expect(cleanupSpy).toHaveBeenCalledTimes(1);
    expect(ctrl.hasActiveGesture()).toBe(false);
    // Calling again is idempotent
    expect(composedLostCapture()).toBe(false);
    expect(releaseSpy).toHaveBeenCalledTimes(1);
  });

  it('11. updates modifiers mid-drag/pointerup, prefers subtractive over additive, filters deleted initialIds, and preserves <3 point contract', () => {
    const r1: RectNode = { ...createRectNode(), id: 'r1', x: 10, y: 10, width: 40, height: 40 };
    const r2: RectNode = { ...createRectNode(), id: 'r2', x: 100, y: 10, width: 40, height: 40 };
    const nodes = [r1, r2];

    const loopOverR1: Point2D[] = [
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 60 },
      { x: 0, y: 60 },
    ];

    // Shift + Ctrl held at pointerUp -> subtractive wins; deleted 'ghost-id' filtered out
    const subRes = runLassoDrag(nodes, loopOverR1, {
      selectedNodeIds: ['r1', 'r2', 'ghost-id'],
      upMods: { shiftKey: true, ctrlKey: true },
    });
    expect(subRes.selection).toEqual(['r2']);

    // Shift toggled on mid-drag & at pointerUp -> additive merges with filtered initialIds
    const addRes = runLassoDrag(nodes, loopOverR1, {
      selectedNodeIds: ['r2', 'ghost-id'],
      moveMods: { shiftKey: true },
      upMods: { shiftKey: true },
    });
    expect(addRes.selection).toEqual(['r2', 'r1']);

    // Click (< 3 points) without modifier clears selection; with modifier preserves filtered initialIds
    const clickClear = runLassoDrag(nodes, [{ x: 5, y: 5 }, { x: 5, y: 5 }], {
      selectedNodeIds: ['r1', 'ghost-id'],
    });
    expect(clickClear.selection).toEqual([]);

    const clickKeep = runLassoDrag(nodes, [{ x: 5, y: 5 }, { x: 5, y: 5 }], {
      selectedNodeIds: ['r1', 'ghost-id'],
      upMods: { shiftKey: true },
    });
    expect(clickKeep.selection).toEqual(['r1']);
  });

  it('12. honors P0.1 Abort-First (Escape / blur / Ctrl+Z) during active Lasso drag', () => {
    const r1: RectNode = { ...createRectNode(), id: 'r1', x: 10, y: 10, width: 40, height: 40 };
    const nodes = [r1];

    // Escape clears Lasso session without committing selection
    const down = lassoSelectionTool.onPointerDown(makePointer({ x: 0, y: 0 }), makeContext(nodes));
    const esc = lassoSelectionTool.onKeyDown!(
      { key: 'Escape', code: 'Escape', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false },
      makeContext(nodes, [], { session: down.session ?? null }),
    );
    expect(esc.session).toBeNull();
    expect(esc.selection).toBeUndefined();

    // Ctrl+Z during active Lasso drag aborts gesture first without invoking history undo
    const ctrl = createGestureSessionController('doc-lasso-p0');
    const undoSpy = vi.fn();
    const unregister = registerActiveCanvasGestureBridge({
      hasActiveGesture: () => ctrl.hasActiveGesture(),
      abortActiveGesture: (reason) => ctrl.abortActiveGesture(reason),
    });
    try {
      ctrl.beginGesture();
      expect(runAbortFirstUndoRedo('undo', undoSpy)).toBe(false);
      expect(undoSpy).not.toHaveBeenCalled();
      expect(ctrl.hasActiveGesture()).toBe(false);
    } finally {
      unregister();
    }
  });

  it('13. metamorphic invariance: translation, rotation, reflection, uniform scale (0.01x/100x), and zoom (10%/6400%)', () => {
    const rawFrame = createFrameNode();
    const baseFrame: FrameNode = {
      ...rawFrame,
      id: 'meta-frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
      style: { ...rawFrame.style, radius: 20 },
    };
    const baseChild: RectNode = {
      ...createRectNode(),
      id: 'meta-child',
      parentId: baseFrame.id,
      x: 30,
      y: 30,
      width: 60,
      height: 40,
      rotation: 25,
    };
    const hitLasso: Point2D[] = [
      { x: 45, y: 45 },
      { x: 70, y: 45 },
      { x: 70, y: 65 },
      { x: 45, y: 65 },
    ];
    const missLasso: Point2D[] = [
      { x: 1, y: 1 },
      { x: 5, y: 1 },
      { x: 1, y: 5 },
    ];

    const checkTransform = (
      tx: number,
      ty: number,
      scaleX: number,
      scaleY: number,
      angleDeg: number,
    ) => {
      const rad = (angleDeg * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const xformPt = (p: Point2D): Point2D => {
        // Apply same pivot-around-center transform as Frame node
        const lx = (p.x - 50) * scaleX;
        const ly = (p.y - 50) * scaleY;
        return {
          x: 50 + tx + lx * cos - ly * sin,
          y: 50 + ty + lx * sin + ly * cos,
        };
      };

      const frame: FrameNode = {
        ...baseFrame,
        x: tx,
        y: ty,
        scaleX,
        scaleY,
        rotation: angleDeg,
      };
      const child: RectNode = {
        ...baseChild,
        x: baseChild.x + tx,
        y: baseChild.y + ty,
      };
      const nodes: DesignNode[] = [frame, child];
      const nodeById = new Map(nodes.map((n) => [n.id, n]));

      expect(doesLassoIntersectVisibleNode(hitLasso.map(xformPt), child, nodeById, createLassoClipCache())).toBe(true);
      expect(doesLassoIntersectVisibleNode(missLasso.map(xformPt), child, nodeById, createLassoClipCache())).toBe(false);
    };

    // Baseline
    checkTransform(0, 0, 1, 1, 0);
    // Translation (+10000, -5000)
    checkTransform(10000, -5000, 1, 1, 0);
    // Arbitrary rotation (37 deg)
    checkTransform(0, 0, 1, 1, 37);
    // Reflection / flip (scaleX = -1)
    checkTransform(0, 0, -1, 1, 0);
    // Uniform scale 0.01x and 100x
    checkTransform(0, 0, 0.01, 0.01, 15);
    checkTransform(0, 0, 100, 100, -22);

    // Zoom invariance (10% vs 6400%) through lassoSelectionTool
    const nodes: DesignNode[] = [baseFrame, baseChild];
    const hitZoom10 = runLassoDrag(nodes, hitLasso, { zoom: 0.1 });
    const hitZoom6400 = runLassoDrag(nodes, hitLasso, { zoom: 64 });
    expect(hitZoom10.selection).toEqual(hitZoom6400.selection);
    expect(hitZoom10.selection).toContain(baseFrame.id);
  });

  it('14. accepts symmetric figure-8 Lasso (total signed area = 0) selecting nodes in both lobes', () => {
    const leftNode: RectNode = { ...createRectNode(), id: 'lobe-left', x: 10, y: 35, width: 20, height: 20 };
    const rightNode: RectNode = { ...createRectNode(), id: 'lobe-right', x: 110, y: 35, width: 20, height: 20 };
    const nodes: DesignNode[] = [leftNode, rightNode];

    // Symmetric bowtie / figure-8 crossing at (70, 45): left lobe CCW, right lobe CW -> signed area = 0
    const figure8: Point2D[] = [
      { x: 0, y: 0 },
      { x: 0, y: 90 },
      { x: 140, y: 0 },
      { x: 140, y: 90 },
    ];
    const res = runLassoDrag(nodes, figure8);
    expect(res.selection).toEqual(['lobe-left', 'lobe-right']);
  });
});
