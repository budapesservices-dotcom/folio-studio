import { describe, expect, it } from 'vitest';
import { createEllipseNode, createFrameNode, createRectNode } from '../src/core/document/factory';
import type { DesignNode, EllipseNode, FrameNode, PathNode, RectNode, VectorAnchorPoint } from '../src/core/document/types';
import {
  createBoundedWindowLassoDecimator,
  createLassoBuffer,
  createLassoClipCache,
  doesLassoIntersectVisibleNode,
  extractLassoPoints,
  resolveCoalescedPointerEvents,
  shouldSkipShapeAwareHitTest,
  type Point2D,
} from '../src/engines/canvas/lasso';
import { lassoSelectionTool } from '../src/engines/canvas/tools/lasso-selection';
import type { CanvasToolContext, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';

function distToPolyline(p: Point2D, poly: readonly Point2D[]): number {
  if (poly.length === 0) return Infinity;
  if (poly.length === 1) return Math.hypot(p.x - poly[0].x, p.y - poly[0].y);
  let best = Infinity;
  for (let i = 0; i + 1 < poly.length; i += 1) {
    const a = poly[i];
    const b = poly[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq <= 1e-24 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const d = Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
    if (d < best) best = d;
  }
  return best;
}

function pt(id: string, x: number, y: number): VectorAnchorPoint {
  return { id, x, y, pointType: 'corner' };
}

function makePointer(point: Point2D, overrides: Partial<CanvasToolPointerInput> = {}): CanvasToolPointerInput {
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
      id: 'doc-lasso-p1',
      name: 'Lasso P1',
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

describe('Lasso Selection P1 — Input Pipeline (Float64Array + Bounded-Window Decimator) & Ink Geometry', () => {
  it('1. deadband zigzag 0.49*eps followed by large jump keeps max deviation < 1.5*eps', () => {
    const buffer = createLassoBuffer();
    const dec = createBoundedWindowLassoDecimator(buffer, 0, 0, 1);
    const eps = dec.eps;
    const raw: Point2D[] = [{ x: 0, y: 0 }];

    for (let i = 1; i <= 40; i += 1) {
      const x = i * 0.49 * eps;
      const y = (i % 2 === 0 ? 1 : -1) * 0.49 * eps;
      raw.push({ x, y });
      dec.push(x, y);
    }
    const jump: Point2D = { x: 200, y: 150 };
    raw.push(jump);
    dec.push(jump.x, jump.y);
    dec.finish(jump.x, jump.y);

    const poly = extractLassoPoints(buffer);
    let maxDev = 0;
    for (const p of raw) {
      const d = distToPolyline(p, poly);
      if (d > maxDev) maxDev = d;
    }
    expect(maxDev).toBeLessThan(1.5 * eps);
  });

  it('2. monotonic sub-deadband steps 0.49*i*eps have zero cumulative drift and bounded deviation < 1.5*eps', () => {
    const buffer = createLassoBuffer();
    const dec = createBoundedWindowLassoDecimator(buffer, 0, 0, 1);
    const eps = dec.eps;
    const raw: Point2D[] = [{ x: 0, y: 0 }];

    for (let i = 1; i <= 100; i += 1) {
      const x = 0.49 * i * eps;
      raw.push({ x, y: 0 });
      dec.push(x, 0);
    }
    const endX = 0.49 * 100 * eps;
    dec.finish(endX, 0);

    const poly = extractLassoPoints(buffer);
    expect(poly[poly.length - 1].x).toBeCloseTo(endX, 9);
    expect(buffer.count).toBeGreaterThanOrEqual(2);
    expect(buffer.count).toBeLessThan(40);
    for (const p of raw) {
      expect(distToPolyline(p, poly)).toBeLessThan(1.5 * eps);
    }
  });

  it('3. 180-degree reversal (0,0)->(100,0)->(1,0) preserves turnaround apex (100,0)', () => {
    const buffer = createLassoBuffer();
    const dec = createBoundedWindowLassoDecimator(buffer, 0, 0, 1);
    dec.push(100, 0);
    dec.push(1, 0);
    dec.finish(1, 0);

    const poly = extractLassoPoints(buffer);
    const hasApex = poly.some((p) => Math.hypot(p.x - 100, p.y - 0) < 1e-9);
    expect(hasApex).toBe(true);
    expect(poly[poly.length - 1]).toEqual({ x: 1, y: 0 });
  });

  it('4. window overflow (> 32 points) and capacity doubling (> 64 points) preserve exact coordinates and pointerup', () => {
    const buffer = createLassoBuffer(16);
    const dec = createBoundedWindowLassoDecimator(buffer, 0, 0, 1);
    // Walk along a circle with 120 samples -> forces both 32-pt window flushes and buffer capacity doubling
    for (let i = 1; i <= 120; i += 1) {
      const theta = (i / 120) * Math.PI * 2;
      dec.push(Math.cos(theta) * 100, Math.sin(theta) * 100);
    }
    dec.finish(100.25, -0.5);

    expect(buffer.count).toBeGreaterThan(16);
    expect(buffer.capacity).toBeGreaterThanOrEqual(buffer.count);
    expect(buffer.revision).toBe(buffer.count);
    const poly = extractLassoPoints(buffer);
    expect(poly[poly.length - 1]).toEqual({ x: 100.25, y: -0.5 });
  });

  it('5. stroke-only rect/frame (fill: none + strokeWidth > 0) misses hollow center and hits stroke band', () => {
    const base = createRectNode();
    const hollowRect: RectNode = {
      ...base,
      id: 'stroke-rect',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      style: {
        ...base.style,
        fill: 'none',
        stroke: '#111111',
        strokeWidth: 8,
        strokeAlign: 'center',
      },
    };
    const nodeById = new Map<string, DesignNode>([[hollowRect.id, hollowRect]]);

    // Entirely inside hollow center [20..80] x [20..80]
    const centerLasso: Point2D[] = [
      { x: 25, y: 25 },
      { x: 75, y: 25 },
      { x: 75, y: 75 },
      { x: 25, y: 75 },
    ];
    expect(doesLassoIntersectVisibleNode(centerLasso, hollowRect, nodeById, createLassoClipCache())).toBe(false);

    // Crosses top stroke band around y=0
    const strokeLasso: Point2D[] = [
      { x: 40, y: -10 },
      { x: 60, y: -10 },
      { x: 60, y: 10 },
      { x: 40, y: 10 },
    ];
    expect(doesLassoIntersectVisibleNode(strokeLasso, hollowRect, nodeById, createLassoClipCache())).toBe(true);
  });

  it('6. stroke-only ellipse (fill: none + strokeWidth > 0) misses hollow center and hits stroke ring', () => {
    const base = createEllipseNode();
    const hollowEllipse: EllipseNode = {
      ...base,
      id: 'stroke-ellipse',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      style: {
        ...base.style,
        fill: 'none',
        stroke: '#111111',
        strokeWidth: 6,
        strokeAlign: 'center',
      },
    };
    const nodeById = new Map<string, DesignNode>([[hollowEllipse.id, hollowEllipse]]);

    const centerLasso: Point2D[] = [
      { x: 35, y: 35 },
      { x: 65, y: 35 },
      { x: 65, y: 65 },
      { x: 35, y: 65 },
    ];
    expect(doesLassoIntersectVisibleNode(centerLasso, hollowEllipse, nodeById, createLassoClipCache())).toBe(false);

    const ringLasso: Point2D[] = [
      { x: 45, y: -6 },
      { x: 55, y: -6 },
      { x: 55, y: 6 },
      { x: 45, y: 6 },
    ];
    expect(doesLassoIntersectVisibleNode(ringLasso, hollowEllipse, nodeById, createLassoClipCache())).toBe(true);
  });

  it('7. closed path with fill: none + strokeWidth > 0 misses hollow interior and hits stroke capsule', () => {
    const base = createRectNode();
    const strokePath: PathNode = {
      ...base,
      type: 'path',
      id: 'closed-stroke-path',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      closed: true,
      style: {
        ...base.style,
        fill: 'none',
        stroke: '#000000',
        strokeWidth: 8,
      },
      points: [pt('p0', 0, 0), pt('p1', 100, 0), pt('p2', 100, 100), pt('p3', 0, 100)],
    };
    const nodeById = new Map<string, DesignNode>([[strokePath.id, strokePath]]);

    const centerLasso: Point2D[] = [
      { x: 30, y: 30 },
      { x: 70, y: 30 },
      { x: 70, y: 70 },
      { x: 30, y: 70 },
    ];
    expect(doesLassoIntersectVisibleNode(centerLasso, strokePath, nodeById, createLassoClipCache())).toBe(false);

    const edgeLasso: Point2D[] = [
      { x: 45, y: -8 },
      { x: 55, y: -8 },
      { x: 55, y: 8 },
      { x: 45, y: 8 },
    ];
    expect(doesLassoIntersectVisibleNode(edgeLasso, strokePath, nodeById, createLassoClipCache())).toBe(true);
  });

  it('8. open arrow path selects on stem capsule & arrowhead and respects ancestor clip', () => {
    const frame: FrameNode = {
      ...createFrameNode(),
      id: 'arrow-clip-frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
    };
    const base = createRectNode();
    const arrowPath: PathNode = {
      ...base,
      type: 'path',
      id: 'arrow-path',
      parentId: frame.id,
      x: 10,
      y: 50,
      width: 140, // extends to x=150 (clipped past x=100)
      height: 1,
      closed: false,
      style: {
        ...base.style,
        fill: 'none',
        stroke: '#000000',
        strokeWidth: 4,
        arrowEnd: true,
      },
      points: [pt('a0', 0, 0), pt('a1', 140, 0)],
    };
    const nodes: DesignNode[] = [frame, arrowPath];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Clipped-out arrowhead at x=150 must NOT be selected
    const clippedArrowLasso: Point2D[] = [
      { x: 130, y: 35 },
      { x: 160, y: 35 },
      { x: 160, y: 65 },
      { x: 130, y: 65 },
    ];
    expect(doesLassoIntersectVisibleNode(clippedArrowLasso, arrowPath, nodeById, createLassoClipCache())).toBe(false);

    // Visible stem at x=40..60 IS selected
    const visibleStemLasso: Point2D[] = [
      { x: 40, y: 40 },
      { x: 60, y: 40 },
      { x: 60, y: 60 },
      { x: 40, y: 60 },
    ];
    expect(doesLassoIntersectVisibleNode(visibleStemLasso, arrowPath, nodeById, createLassoClipCache())).toBe(true);
  });

  it('9. end-to-end lassoSelectionTool uses LassoBuffer + decimator on drag and commits exact selection', () => {
    const r1: RectNode = { ...createRectNode(), id: 'r1', x: 10, y: 10, width: 30, height: 30 };
    const r2: RectNode = { ...createRectNode(), id: 'r2', x: 200, y: 200, width: 30, height: 30 };
    const nodes: DesignNode[] = [r1, r2];

    const down = lassoSelectionTool.onPointerDown(makePointer({ x: 0, y: 0 }), makeContext(nodes));
    expect(down.session?.kind).toBe('lasso-selection');
    if (down.session?.kind === 'lasso-selection') {
      expect(down.session.buffer).toBeDefined();
      expect(down.session.decimator).toBeDefined();
    }

    let session = down.session ?? null;
    for (const p of [{ x: 50, y: 0 }, { x: 50, y: 50 }, { x: 0, y: 50 }]) {
      const mv = lassoSelectionTool.onPointerMove(makePointer(p), makeContext(nodes, [], { session }));
      if ('session' in mv) session = mv.session ?? null;
    }
    const up = lassoSelectionTool.onPointerUp(makePointer({ x: 0, y: 0 }), makeContext(nodes, [], { session }));
    expect(up.selection).toEqual(['r1']);
    expect(up.session).toBeNull();
  });

  it('10. resolveCoalescedPointerEvents handles non-empty, undefined, and empty arrays; shouldSkipShapeAwareHitTest skips Lasso only', () => {
    interface MockPointerEvent {
      id: number;
      getCoalescedEvents?: () => MockPointerEvent[];
    }
    const e1: MockPointerEvent = { id: 1 };
    const e2: MockPointerEvent = { id: 2 };
    const withCoalesced: MockPointerEvent = { id: 0, getCoalescedEvents: () => [e1, e2] };
    expect(resolveCoalescedPointerEvents(withCoalesced)).toEqual([e1, e2]);

    const withoutFn: MockPointerEvent = { id: 3 };
    expect(resolveCoalescedPointerEvents(withoutFn)).toEqual([withoutFn]);

    const emptyFn: MockPointerEvent = { id: 4, getCoalescedEvents: () => [] };
    expect(resolveCoalescedPointerEvents(emptyFn)).toEqual([emptyFn]);

    expect(shouldSkipShapeAwareHitTest('lasso-selection', undefined)).toBe(true);
    expect(shouldSkipShapeAwareHitTest('select', 'lasso-selection')).toBe(true);
    expect(shouldSkipShapeAwareHitTest('select', undefined)).toBe(false);
    expect(shouldSkipShapeAwareHitTest('direct-selection', 'select-transform')).toBe(false);
  });

  it('11. open path with visible fill selects implicit interior while open path with fill: none misses empty interior', () => {
    const base = createRectNode();
    // V-shaped open path: (0, 0) -> (50, 100) -> (100, 0)
    const filledOpenPath: PathNode = {
      ...base,
      type: 'path',
      id: 'open-filled-v',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      closed: false,
      style: { ...base.style, fill: '#3b82f6', stroke: '#111111', strokeWidth: 4 },
      points: [pt('v0', 0, 0), pt('v1', 50, 100), pt('v2', 100, 0)],
    };
    const unfilledOpenPath: PathNode = {
      ...filledOpenPath,
      id: 'open-unfilled-v',
      style: { ...base.style, fill: 'none', stroke: '#111111', strokeWidth: 4 },
    };

    // Lasso sits in the open gap between the two endpoints (50, 20)
    const interiorLasso: Point2D[] = [
      { x: 45, y: 15 },
      { x: 55, y: 15 },
      { x: 55, y: 25 },
      { x: 45, y: 25 },
    ];
    expect(
      doesLassoIntersectVisibleNode(
        interiorLasso,
        filledOpenPath,
        new Map<string, DesignNode>([[filledOpenPath.id, filledOpenPath]]),
        createLassoClipCache(),
      ),
    ).toBe(true);
    expect(
      doesLassoIntersectVisibleNode(
        interiorLasso,
        unfilledOpenPath,
        new Map<string, DesignNode>([[unfilledOpenPath.id, unfilledOpenPath]]),
        createLassoClipCache(),
      ),
    ).toBe(false);
  });

  it('12. renderOverlay shows live rubber-band cursor tip on straight drag < 32 points without waiting for window flush', () => {
    const nodes: DesignNode[] = [{ ...createRectNode(), id: 'r1', x: 10, y: 10, width: 30, height: 30 }];
    const down = lassoSelectionTool.onPointerDown(makePointer({ x: 0, y: 0 }), makeContext(nodes));
    let session = down.session ?? null;

    // 5 collinear steps along y=0 (well below 32-pt window flush)
    for (let i = 1; i <= 5; i += 1) {
      const mv = lassoSelectionTool.onPointerMove(
        makePointer({ x: i * 10, y: 0 }),
        makeContext(nodes, [], { session }),
      );
      if ('session' in mv) session = mv.session ?? null;
    }

    const overlay = lassoSelectionTool.renderOverlay(makeContext(nodes, [], { session }));
    expect(overlay?.kind).toBe('lasso');
    if (overlay?.kind === 'lasso') {
      expect(overlay.points[0]).toEqual({ x: 0, y: 0 });
      expect(overlay.points[overlay.points.length - 1]).toEqual({ x: 50, y: 0 });
    }
  });
});
