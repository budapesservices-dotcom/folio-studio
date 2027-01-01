import { describe, expect, it, vi } from 'vitest';
import { createFrameNode, createRectNode } from '../src/core/document/factory';
import type { DesignNode, FrameNode, PathNode, RectNode, VectorAnchorPoint } from '../src/core/document/types';
import { invertMatrixConditionAware } from '../src/core/transform';
import { doesMarqueeIntersectClippedNode } from '../src/engines/canvas/clipIntersection';
import { createGestureSessionController } from '../src/engines/canvas/gestureSessionGate';
import {
  directSelectionTool,
  getNodeWorldToGeometryLocalMatrix,
  selectTool,
} from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';
import { hitTestVectorHandles, shouldHitTestVectorHandles } from '../src/engines/canvas/vectorHandleHitTest';

function pt(id: string, x: number, y: number, extra: Partial<VectorAnchorPoint> = {}): VectorAnchorPoint {
  return { id, x, y, pointType: 'corner', ...extra };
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

function makeContext(
  nodes: readonly DesignNode[],
  selectedNodeIds: readonly string[] = [],
  overrides: Partial<CanvasToolContext> = {},
): CanvasToolContext {
  const selectedSet = new Set(selectedNodeIds);
  return {
    document: {
      id: 'doc-hardening-p1',
      name: 'Hardening P1',
      width: 1200,
      height: 800,
      background: '#ffffff',
      nodes: [...nodes],
    },
    canvasNodes: [...nodes],
    selectableNodes: nodes.filter((n) => n.visible !== false && !n.locked),
    selectedNodeIds: [...selectedNodeIds],
    selectedNodes: nodes.filter((n) => selectedSet.has(n.id)),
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

describe('Selection P1 Hardening — Condition-Aware SVD, Final Pointer-Up Delta & Hot-Path Guards', () => {
  it('1. condition-aware SVD passes uniform scale 1e-6 (|det|=1e-12) and rejects degenerate transforms safely', () => {
    // Orthogonal 1e-6 scale MUST pass (|det| = 1e-12)
    const invSmall = invertMatrixConditionAware([1e-6, 0, 0, 1e-6, 10, 20]);
    expect(invSmall).not.toBeNull();
    expect(invSmall![0]).toBeCloseTo(1e6, 2);
    expect(invSmall![3]).toBeCloseTo(1e6, 2);

    // Degenerate matrices MUST be rejected cleanly
    expect(invertMatrixConditionAware([0, 0, 0, 1, 0, 0])).toBeNull();
    expect(invertMatrixConditionAware([1e-15, 0, 0, 1e15, 0, 0])).toBeNull();
    const theta = 1e-9;
    expect(invertMatrixConditionAware([1, 0, Math.cos(theta), Math.sin(theta), 0, 0])).toBeNull();

    // getNodeWorldToGeometryLocalMatrix passes scale 1e-6 and rejects scaleX = 0
    const tinyFrame: FrameNode = {
      ...createFrameNode(),
      id: 'tiny-frame',
      x: 0,
      y: 0,
      width: 1e6,
      height: 1e6,
      scaleX: 1e-6,
      scaleY: 1e-6,
      clipContent: true,
    };
    const tinyChild: RectNode = {
      ...createRectNode(),
      id: 'tiny-child',
      parentId: tinyFrame.id,
      x: 400000,
      y: 400000,
      width: 200000,
      height: 200000,
    };
    const nodes: DesignNode[] = [tinyFrame, tinyChild];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    expect(getNodeWorldToGeometryLocalMatrix(tinyChild, makeContext(nodes))).not.toBeNull();
    // Marquee around scaled center (500000, 500000) hits tinyChild
    expect(
      doesMarqueeIntersectClippedNode({ x: 499999, y: 499999, width: 2, height: 2 }, tinyChild, nodeById),
    ).toBe(true);

    const zeroFrame: FrameNode = { ...tinyFrame, id: 'zero-frame', scaleX: 0 };
    const zeroChild: RectNode = { ...tinyChild, id: 'zero-child', parentId: zeroFrame.id };
    const zeroNodes: DesignNode[] = [zeroFrame, zeroChild];
    const zeroById = new Map(zeroNodes.map((n) => [n.id, n]));
    expect(getNodeWorldToGeometryLocalMatrix(zeroChild, makeContext(zeroNodes))).toBeNull();
    expect(
      doesMarqueeIntersectClippedNode({ x: 0, y: 0, width: 1000, height: 1000 }, zeroChild, zeroById),
    ).toBe(false);
  });

  it('2. select-transform move commits final pointerup delta (+35, 0) rather than lagging at last pointermove (+20, 0)', () => {
    const rect: RectNode = { ...createRectNode(), id: 'move-r1', x: 100, y: 100, width: 60, height: 40 };
    const nodes: DesignNode[] = [rect];

    const down = selectTool.onPointerDown(
      makePointer({ x: 110, y: 110 }, { targetNodeId: rect.id }),
      makeContext(nodes, [rect.id]),
    );
    expect(down.session?.kind).toBe('select-transform');

    const move = selectTool.onPointerMove(
      makePointer({ x: 130, y: 110 }),
      makeContext(nodes, [rect.id], { session: down.session ?? null }),
    );
    expect(move.previewNodes?.[0].x).toBe(120);

    // Final pointerup lands further right at x=145 (+35 from start x=110)
    const up = selectTool.onPointerUp(
      makePointer({ x: 145, y: 110 }),
      makeContext(nodes, [rect.id], { session: move.session ?? null }),
    );
    expect(up.commitNodes?.[0].x).toBe(135);
    expect(up.commitNodes?.[0].y).toBe(100);
  });

  it('3. select-transform resize & rotate commit final pointerup coordinates', () => {
    const rect: RectNode = { ...createRectNode(), id: 'rr-r1', x: 100, y: 100, width: 100, height: 60 };
    const nodes: DesignNode[] = [rect];
    const bounds = { x: 100, y: 100, width: 100, height: 60 };

    // Resize handle 'e': down(200,130) -> move(220,130) -> up(250,130) => width 150
    const rDown = selectTool.onPointerDown(
      makePointer({ x: 200, y: 130 }, { resizeHandle: 'e' }),
      makeContext(nodes, [rect.id], { selectionBounds: bounds }),
    );
    const rMove = selectTool.onPointerMove(
      makePointer({ x: 220, y: 130 }),
      makeContext(nodes, [rect.id], { selectionBounds: bounds, session: rDown.session ?? null }),
    );
    const rUp = selectTool.onPointerUp(
      makePointer({ x: 250, y: 130 }),
      makeContext(nodes, [rect.id], { selectionBounds: bounds, session: rMove.session ?? null }),
    );
    expect(rUp.commitNodes?.[0].width).toBe(150);

    // Rotate handle: pivot (150, 130); down at (150, 80) (-90 deg) -> move at (180, 100) -> up at (200, 130) (0 deg, +90 deg delta)
    const rotDown = selectTool.onPointerDown(
      makePointer({ x: 150, y: 80 }, { rotateHandle: true }),
      makeContext(nodes, [rect.id], { selectionBounds: bounds }),
    );
    const rotMove = selectTool.onPointerMove(
      makePointer({ x: 180, y: 100 }),
      makeContext(nodes, [rect.id], { selectionBounds: bounds, session: rotDown.session ?? null }),
    );
    const rotUp = selectTool.onPointerUp(
      makePointer({ x: 200, y: 130 }),
      makeContext(nodes, [rect.id], { selectionBounds: bounds, session: rotMove.session ?? null }),
    );
    expect(rotUp.commitNodes?.[0].rotation).toBeCloseTo(90, 0);
  });

  it('4. anti-regression: micro-jitter click on select-transform does NOT emit commitNodes', () => {
    const rect: RectNode = { ...createRectNode(), id: 'jitter-r1', x: 100, y: 100, width: 60, height: 40 };
    const nodes: DesignNode[] = [rect];

    const down = selectTool.onPointerDown(
      makePointer({ x: 110, y: 110 }, { targetNodeId: rect.id }),
      makeContext(nodes, [rect.id]),
    );
    const up = selectTool.onPointerUp(
      makePointer({ x: 110.3, y: 110.2 }),
      makeContext(nodes, [rect.id], { session: down.session ?? null }),
    );
    expect(up.commitNodes).toBeUndefined();
    expect(up.session).toBeNull();
  });

  it('5. anchor-edit commits final pointerup delta and preserves Alt+click 4 CSS px toggle deadzone', () => {
    const base = createRectNode();
    const pathNode: PathNode = {
      ...base,
      type: 'path',
      id: 'ae-path',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      closed: true,
      points: [pt('p0', 0, 0), pt('p1', 100, 0), pt('p2', 100, 100), pt('p3', 0, 100)],
    };
    const nodes: DesignNode[] = [pathNode];
    const hit = {
      nodeId: pathNode.id,
      contourId: 'main',
      pointId: 'p1',
      pointIndex: 1,
      part: 'anchor' as const,
    };

    // Drag p1 from (100, 0) -> move (115, 0) -> up (130, 0) => width becomes 130
    const down = directSelectionTool.onPointerDown(
      makePointer({ x: 100, y: 0 }, { anchorHit: hit }),
      makeContext(nodes, [pathNode.id]),
    );
    const move = directSelectionTool.onPointerMove(
      makePointer({ x: 115, y: 0 }),
      makeContext(nodes, [pathNode.id], { session: down.session ?? null }),
    );
    const up = directSelectionTool.onPointerUp(
      makePointer({ x: 130, y: 0 }),
      makeContext(nodes, [pathNode.id], { session: move.session ?? null }),
    );
    expect((up.commitNodes?.[0] as PathNode).width).toBe(130);

    // Alt+click within 4 CSS px deadzone still toggles pointType corner -> smooth
    const altDown = directSelectionTool.onPointerDown(
      makePointer({ x: 100, y: 0 }, { altKey: true, anchorHit: hit }),
      makeContext(nodes, [pathNode.id]),
    );
    const altUp = directSelectionTool.onPointerUp(
      makePointer({ x: 101.5, y: 1 }, { altKey: true }),
      makeContext(nodes, [pathNode.id], { session: altDown.session ?? null }),
    );
    const toggled = altUp.commitNodes?.[0] as PathNode;
    expect(toggled.points[1].pointType).toBe('smooth');

    // Plain click (no Alt, no pointermove) with 0.25px micro-jitter must NOT emit commitNodes
    const jitterDown = directSelectionTool.onPointerDown(
      makePointer({ x: 100, y: 0 }, { anchorHit: hit }),
      makeContext(nodes, [pathNode.id]),
    );
    const jitterUp = directSelectionTool.onPointerUp(
      makePointer({ x: 100.25, y: 0 }),
      makeContext(nodes, [pathNode.id], { session: jitterDown.session ?? null }),
    );
    expect(jitterUp.commitNodes).toBeUndefined();
    expect(jitterUp.session).toBeNull();
  });

  it('6. smart-handle corner-radius drag commits final pointerup coordinate', () => {
    const base = createRectNode();
    const rect: RectNode = {
      ...base,
      id: 'sh-rect',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      style: { ...base.style, radius: 0 },
    };
    const nodes: DesignNode[] = [rect];

    const down = selectTool.onPointerDown(
      makePointer({ x: 8, y: 8 }, { smartHandleHit: { kind: 'corner-radius', nodeId: rect.id, corner: 'nw' } }),
      makeContext(nodes, [rect.id]),
    );
    const move = selectTool.onPointerMove(
      makePointer({ x: 15, y: 15 }),
      makeContext(nodes, [rect.id], { session: down.session ?? null }),
    );
    const up = selectTool.onPointerUp(
      makePointer({ x: 30, y: 30 }),
      makeContext(nodes, [rect.id], { session: move.session ?? null }),
    );
    const committed = up.commitNodes?.[0] as RectNode;
    expect(committed.style.radius).toBeGreaterThan((move.previewNodes?.[0] as RectNode).style.radius ?? 0);

    // Plain click (no pointermove) with 0.25px micro-jitter must NOT emit commitNodes
    const shJitterDown = selectTool.onPointerDown(
      makePointer({ x: 8, y: 8 }, { smartHandleHit: { kind: 'corner-radius', nodeId: rect.id, corner: 'nw' } }),
      makeContext(nodes, [rect.id]),
    );
    const shJitterUp = selectTool.onPointerUp(
      makePointer({ x: 8.25, y: 8 }),
      makeContext(nodes, [rect.id], { session: shJitterDown.session ?? null }),
    );
    expect(shJitterUp.commitNodes).toBeUndefined();
    expect(shJitterUp.session).toBeNull();
  });

  it('7. lostpointercapture regression for select-transform, marquee-selection, and anchor-edit via gestureSessionGate', () => {
    const ctrl = createGestureSessionController('doc-hardening-p1');
    const releaseSpy = vi.fn();
    const cleanupSpy = vi.fn();

    // Abnormal lostpointercapture during active drag aborts idempotently with 0 commits
    for (const _kind of ['select-transform', 'marquee-selection', 'anchor-edit'] as const) {
      ctrl.beginGesture();
      expect(ctrl.abortActiveGesture('lostpointercapture', releaseSpy, cleanupSpy)).toBe(true);
      expect(ctrl.abortActiveGesture('lostpointercapture', releaseSpy, cleanupSpy)).toBe(false);
      expect(ctrl.hasActiveGesture()).toBe(false);
    }
    expect(releaseSpy).toHaveBeenCalledTimes(3);
    expect(cleanupSpy).toHaveBeenCalledTimes(3);

    // Normal pointerup followed by browser lostpointercapture is a no-op
    ctrl.beginGesture();
    expect(ctrl.canCommitActiveGesture()).toBe(true);
    ctrl.endGesture();
    expect(ctrl.abortActiveGesture('lostpointercapture', releaseSpy, cleanupSpy)).toBe(false);
    expect(releaseSpy).toHaveBeenCalledTimes(3);
  });

  it('8. shouldHitTestVectorHandles is true only when direct-selection is idle with selected paths', () => {
    expect(shouldHitTestVectorHandles('direct-selection', undefined, 1, false)).toBe(true);
    expect(shouldHitTestVectorHandles('direct-selection', 'anchor-edit', 1, false)).toBe(false);
    expect(shouldHitTestVectorHandles('direct-selection', 'select-transform', 1, false)).toBe(false);
    expect(shouldHitTestVectorHandles('direct-selection', 'smart-handle', 1, false)).toBe(false);
    expect(shouldHitTestVectorHandles('direct-selection', 'marquee-selection', 1, false)).toBe(false);
    expect(shouldHitTestVectorHandles('direct-selection', undefined, 0, false)).toBe(false);
    expect(shouldHitTestVectorHandles('direct-selection', undefined, 1, true)).toBe(false);
    expect(shouldHitTestVectorHandles('select', undefined, 1, false)).toBe(false);
  });

  it('9. hitTestVectorHandles stress & parity on 2,000-anchor Path (separated handle vs zero-length handle)', () => {
    const base = createRectNode();
    const points: VectorAnchorPoint[] = Array.from({ length: 2000 }, (_, i) => ({
      id: `pt-${i}`,
      x: (i % 100) * 20,
      y: Math.floor(i / 100) * 20,
      pointType: 'smooth',
      // Give point 1234 a separated handleOut (+12, 0) and point 500 a zero-length handleOut (+0.1, 0)
      ...(i === 1234 ? { handleOut: { x: (i % 100) * 20 + 12, y: Math.floor(i / 100) * 20 } } : {}),
      ...(i === 500 ? { handleOut: { x: (i % 100) * 20 + 0.1, y: Math.floor(i / 100) * 20 } } : {}),
    }));
    const bigPath: PathNode = {
      ...base,
      type: 'path',
      id: 'big-2000-path',
      x: 0,
      y: 0,
      width: 2000,
      height: 400,
      closed: false,
      points,
    };
    const nodeById = new Map<string, DesignNode>([[bigPath.id, bigPath]]);

    const t0 = performance.now();
    // Separated handle on pt-1234 (x = 34*20 + 12 = 692, y = 12*20 = 240)
    const handleHit = hitTestVectorHandles({ x: 692, y: 240 }, [bigPath], { zoom: 1, nodeById });
    // Zero-length handle on pt-500 (x = 0, y = 100) must defer to 'anchor'
    const zeroHit = hitTestVectorHandles({ x: 0, y: 100 }, [bigPath], { zoom: 1, nodeById });
    const elapsedMs = performance.now() - t0;

    expect(handleHit?.pointId).toBe('pt-1234');
    expect(handleHit?.part).toBe('handle-out');
    expect(zeroHit?.pointId).toBe('pt-500');
    expect(zeroHit?.part).toBe('anchor');
    expect(elapsedMs).toBeLessThan(50);
  });

  it('10. select-transform move preserves last pointermove modifiers (ctrlKey snap-disable) on pointerup', () => {
    const moving: RectNode = { ...createRectNode(), id: 'moving', x: 100, y: 100, width: 80, height: 80 };
    // Sibling at x = 200 so dragging moving.x near 200 (e.g. 198) would snap to 200 if ctrlKey were lost
    const target: RectNode = { ...createRectNode(), id: 'target', x: 200, y: 260, width: 80, height: 80 };
    const nodes = [moving, target];

    // Case A: pointerup at the exact same point as last pointermove, but ctrlKey released
    const downA = selectTool.onPointerDown(
      makePointer({ x: 140, y: 140 }, { targetNodeId: moving.id }),
      makeContext(nodes, [moving.id]),
    );
    expect(downA.session?.kind).toBe('select-transform');
    const moveA = selectTool.onPointerMove(
      makePointer({ x: 238, y: 140 }, { ctrlKey: true }),
      makeContext(nodes, [moving.id], { session: downA.session ?? null }),
    );
    const upA = selectTool.onPointerUp(
      makePointer({ x: 238, y: 140 }, { ctrlKey: false }),
      makeContext(nodes, [moving.id], { session: moveA.session ?? null }),
    );
    expect(upA.commitNodes?.[0]?.x).toBeCloseTo(198, 5);

    // Case B: pointerup shifted slightly (+1px) from last pointermove, ctrlKey released on up
    const upB = selectTool.onPointerUp(
      makePointer({ x: 239, y: 140 }, { ctrlKey: false }),
      makeContext(nodes, [moving.id], { session: moveA.session ?? null }),
    );
    // Must still honor ctrlKey: true from lastModifiers (199, NOT snapped to 200)
    expect(upB.commitNodes?.[0]?.x).toBeCloseTo(199, 5);
  });

  it('11. affine resize uses invertMatrixConditionAware and succeeds at uniform scale 1e-5 rotated 30deg', () => {
    const tinyRotated: RectNode = {
      ...createRectNode(),
      id: 'tiny-rot',
      x: 10,
      y: 20,
      width: 100,
      height: 60,
      rotation: 30,
      scaleX: 1e-5,
      scaleY: 1e-5,
    };
    const down = selectTool.onPointerDown(
      makePointer({ x: 10, y: 20 }, { resizeHandle: 'se' }),
      makeContext([tinyRotated], [tinyRotated.id], {
        selectionBounds: { x: 10, y: 20, width: 100, height: 60 },
      }),
    );
    expect(down.session?.kind).toBe('select-transform');
    if (down.session?.kind === 'select-transform') {
      expect(down.session.resizeWorldToLocal).toBeDefined();
      expect(down.session.resizeWorldToLocal?.every(Number.isFinite)).toBe(true);
    }
  });
});


