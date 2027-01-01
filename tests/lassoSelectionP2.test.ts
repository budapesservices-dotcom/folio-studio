import { describe, expect, it } from 'vitest';
import { createEllipseNode, createFrameNode, createRectNode } from '../src/core/document/factory';
import type { DesignNode, EllipseNode, FrameNode, PathNode, RectNode, VectorAnchorPoint } from '../src/core/document/types';
import { getPathContours } from '../src/core/document/vector';
import { buildSpatialIndexForNodes } from '../src/engines/canvas/canvasHelpers';
import {
  compileLassoRegion,
  computeLassoNodeCoverage,
  createLassoClipCache,
  doesLassoIntersectVisibleNode,
  pointInRegion,
  queryLassoCandidateNodes,
  type CompiledPolygonRegion,
  type Point2D,
} from '../src/engines/canvas/lasso';

function pt(id: string, x: number, y: number): VectorAnchorPoint {
  return { id, x, y, pointType: 'corner' };
}

function makeStarLasso(cx: number, cy: number, rOuter: number, rInner: number, spikes: number): Point2D[] {
  const pts: Point2D[] = [];
  const total = spikes * 2;
  for (let i = 0; i < total; i += 1) {
    const ang = (i / total) * Math.PI * 2;
    const r = i % 2 === 0 ? rOuter : rInner;
    pts.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r });
  }
  return pts;
}

describe('Lasso Selection P2 — Spatial Index, Y-Bucket Region, Coverage/Enclosed & Benchmarks', () => {
  it('1. spatialIndex superset parity: 100% identical results vs linear scan including outside stroke, arrowhead, and clipped Frame', () => {
    const baseRect = createRectNode();
    const outsideStrokeRect: RectNode = {
      ...baseRect,
      id: 'outside-stroke',
      x: 100,
      y: 100,
      width: 60,
      height: 60,
      style: { ...baseRect.style, fill: 'none', stroke: '#000', strokeWidth: 24, strokeAlign: 'outside' },
    };
    const ellipse: EllipseNode = {
      ...createEllipseNode(),
      id: 'el-1',
      x: 240,
      y: 100,
      width: 80,
      height: 60,
    };
    const arrowPath: PathNode = {
      ...baseRect,
      type: 'path',
      id: 'arrow-1',
      x: 400,
      y: 120,
      width: 100,
      height: 1,
      closed: false,
      style: { ...baseRect.style, fill: 'none', stroke: '#000', strokeWidth: 6, arrowEnd: true },
      points: [pt('a0', 0, 0), pt('a1', 100, 0)],
    };
    const clipFrame: FrameNode = {
      ...createFrameNode(),
      id: 'clip-f',
      x: 600,
      y: 100,
      width: 80,
      height: 80,
      clipContent: true,
    };
    const clippedChild: RectNode = {
      ...createRectNode(),
      id: 'clipped-c',
      parentId: clipFrame.id,
      x: 640,
      y: 110,
      width: 120,
      height: 40,
    };
    const farRect: RectNode = {
      ...createRectNode(),
      id: 'far-rect',
      x: 3000,
      y: 3000,
      width: 50,
      height: 50,
    };

    const nodes: DesignNode[] = [outsideStrokeRect, ellipse, arrowPath, clipFrame, clippedChild, farRect];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const spatialIndex = buildSpatialIndexForNodes(nodes, nodeById);

    // Lasso touches outside stroke at x=80..95, arrowhead tip at x=505, and clipped-out child area at x=730
    const lassos: Point2D[][] = [
      [{ x: 78, y: 110 }, { x: 92, y: 110 }, { x: 92, y: 140 }, { x: 78, y: 140 }],
      [{ x: 485, y: 105 }, { x: 510, y: 105 }, { x: 510, y: 135 }, { x: 485, y: 135 }],
      [{ x: 710, y: 115 }, { x: 750, y: 115 }, { x: 750, y: 145 }, { x: 710, y: 145 }],
      [{ x: 50, y: 50 }, { x: 700, y: 50 }, { x: 700, y: 220 }, { x: 50, y: 220 }],
    ];

    for (const pts of lassos) {
      const compiled = compileLassoRegion(pts, 'evenodd')!;
      const linearHits = nodes
        .filter((n) => doesLassoIntersectVisibleNode(compiled, n, nodeById, createLassoClipCache()))
        .map((n) => n.id);
      const indexedCandidates = queryLassoCandidateNodes(compiled.bbox, nodes, nodeById, spatialIndex);
      const indexedHits = indexedCandidates
        .filter((n) => doesLassoIntersectVisibleNode(compiled, n, nodeById, createLassoClipCache()))
        .map((n) => n.id);
      expect(indexedHits).toEqual(linearHits);
    }
  });

  it('2. CompiledLassoRegion Y-bucket containsPoint & windowed scanline parity vs naive on 64-pt concave star & figure-8 (evenodd & nonzero)', () => {
    const star = makeStarLasso(100, 100, 90, 35, 32); // 64 vertices
    const figure8: Point2D[] = [
      { x: 0, y: 0 },
      { x: 0, y: 100 },
      { x: 200, y: 0 },
      { x: 200, y: 100 },
    ];

    for (const poly of [star, figure8]) {
      for (const fillRule of ['evenodd', 'nonzero'] as const) {
        const compiled = compileLassoRegion(poly, fillRule)!;
        const naiveRegion: CompiledPolygonRegion = {
          kind: 'polygon',
          contours: [poly],
          fillRule,
          bbox: compiled.bbox,
        };

        // Test grid of points for containsPoint parity
        for (let gx = -10; gx <= 210; gx += 17) {
          for (let gy = -10; gy <= 210; gy += 19) {
            expect(compiled.containsPoint(gx, gy)).toBe(pointInRegion({ x: gx, y: gy }, naiveRegion));
          }
        }

        // Test windowed scanline intervals at multiple Ys & X windows (verifying Left-Edge baseWinding)
        for (const y of [25.3, 50.7, 99.1, 140.4]) {
          const full = compiled.scanlineIntervalsWindowed(y, -50, 250);
          const sub = compiled.scanlineIntervalsWindowed(y, 60, 140);
          // Every point inside `sub` must be inside `full` and within [60, 140]
          for (const iv of sub) {
            expect(iv.start).toBeGreaterThanOrEqual(60 - 1e-9);
            expect(iv.end).toBeLessThanOrEqual(140 + 1e-9);
            const mid = (iv.start + iv.end) * 0.5;
            expect(full.some((f) => mid >= f.start - 1e-9 && mid <= f.end + 1e-9)).toBe(true);
            expect(compiled.containsPoint(mid, y)).toBe(true);
          }
        }
      }
    }
  });

  it('3. Anchor Lasso hook (containsPoint) on 20 path contour anchors (inside, outside, on-edge, figure-8)', () => {
    const figure8: Point2D[] = [
      { x: 0, y: 0 },
      { x: 0, y: 100 },
      { x: 200, y: 0 },
      { x: 200, y: 100 },
    ];
    const compiled = compileLassoRegion(figure8, 'evenodd')!;

    const base = createRectNode();
    const pathNode: PathNode = {
      ...base,
      type: 'path',
      id: 'anchor-test-path',
      x: 0,
      y: 0,
      width: 220,
      height: 120,
      closed: false,
      points: Array.from({ length: 20 }, (_, i) => pt(`p${i}`, i * 11, (i % 5) * 24)),
    };

    const contours = getPathContours(pathNode);
    const anchors = contours.flatMap((c) => c.points);
    expect(anchors).toHaveLength(20);

    const naiveRegion: CompiledPolygonRegion = {
      kind: 'polygon',
      contours: [figure8],
      fillRule: 'evenodd',
      bbox: compiled.bbox,
    };
    for (const a of anchors) {
      expect(compiled.containsPoint(a.x, a.y)).toBe(pointInRegion({ x: a.x, y: a.y }, naiveRegion));
    }
    // Explicit sanity checks: left lobe interior, right lobe interior, outside top-center gap
    expect(compiled.containsPoint(20, 50)).toBe(true);
    expect(compiled.containsPoint(180, 50)).toBe(true);
    expect(compiled.containsPoint(100, 10)).toBe(false);
  });

  it('4. mode enclosed: rejects partially touched node, selects node whose visible clipped footprint is fully inside Lasso', () => {
    const clipFrame: FrameNode = {
      ...createFrameNode(),
      id: 'enc-frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
    };
    // Child overflows out to x=200, but visible footprint is ONLY [50..100] x [20..80]
    const clippedChild: RectNode = {
      ...createRectNode(),
      id: 'enc-child',
      parentId: clipFrame.id,
      x: 50,
      y: 20,
      width: 150,
      height: 60,
    };
    const nodes: DesignNode[] = [clipFrame, clippedChild];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Partially covers visible footprint [50..75]
    const partialLasso: Point2D[] = [
      { x: 40, y: 10 },
      { x: 75, y: 10 },
      { x: 75, y: 90 },
      { x: 40, y: 90 },
    ];
    expect(
      doesLassoIntersectVisibleNode(partialLasso, clippedChild, nodeById, createLassoClipCache(), {
        mode: 'enclosed',
      }),
    ).toBe(false);

    // Encloses entire visible footprint [50..100] x [20..80] (even though clipped-out [100..200] is outside Lasso)
    const enclosingVisibleLasso: Point2D[] = [
      { x: 45, y: 15 },
      { x: 105, y: 15 },
      { x: 105, y: 85 },
      { x: 45, y: 85 },
    ];
    expect(
      doesLassoIntersectVisibleNode(enclosingVisibleLasso, clippedChild, nodeById, createLassoClipCache(), {
        mode: 'enclosed',
      }),
    ).toBe(true);
  });

  it('5. mode coverage: 100x100 rect covered 50% gives coverage ~0.50 (< 0.01 error), passes 0.45 and fails 0.55', () => {
    const base = createRectNode();
    const rect: RectNode = {
      ...base,
      id: 'cov-rect',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      style: { ...base.style, radius: 0, stroke: 'none', strokeWidth: 0 },
    };
    const nodeById = new Map<string, DesignNode>([[rect.id, rect]]);
    const halfLasso: Point2D[] = [
      { x: 0, y: 0 },
      { x: 50, y: 0 },
      { x: 50, y: 100 },
      { x: 0, y: 100 },
    ];

    const cov = computeLassoNodeCoverage(halfLasso, rect, nodeById, createLassoClipCache());
    expect(cov.visibleArea).toBeCloseTo(10000, 1);
    expect(cov.intersectionArea).toBeCloseTo(5000, 1);
    expect(Math.abs(cov.coverage - 0.5)).toBeLessThan(0.01);

    expect(
      doesLassoIntersectVisibleNode(halfLasso, rect, nodeById, createLassoClipCache(), {
        mode: 'coverage',
        coverageThreshold: 0.45,
      }),
    ).toBe(true);
    expect(
      doesLassoIntersectVisibleNode(halfLasso, rect, nodeById, createLassoClipCache(), {
        mode: 'coverage',
        coverageThreshold: 0.55,
      }),
    ).toBe(false);
  });

  it('6. Simpson rule area accuracy on node + 2 overlapping ellipse clips (< 2% relative error vs 200x200 grid)', () => {
    const e1: EllipseNode = {
      ...createEllipseNode(),
      id: 'sim-e1',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      isContainer: true,
      clipContent: true,
    };
    const e2: EllipseNode = {
      ...createEllipseNode(),
      id: 'sim-e2',
      parentId: e1.id,
      x: 40,
      y: 0,
      width: 100,
      height: 100,
      isContainer: true,
      clipContent: true,
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'sim-child',
      parentId: e2.id,
      x: 0,
      y: 0,
      width: 140,
      height: 100,
    };
    const nodes: DesignNode[] = [e1, e2, child];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    const lasso: Point2D[] = [
      { x: 40, y: 10 },
      { x: 100, y: 10 },
      { x: 100, y: 90 },
      { x: 40, y: 90 },
    ];
    const cov = computeLassoNodeCoverage(lasso, child, nodeById, createLassoClipCache());

    // Deterministic 200x200 grid integration over [40..100] x [0..100]
    const N = 200;
    const dx = 60 / N;
    const dy = 100 / N;
    let refHit = 0;
    for (let ix = 0; ix < N; ix += 1) {
      const x = 40 + (ix + 0.5) * dx;
      for (let iy = 0; iy < N; iy += 1) {
        const y = (iy + 0.5) * dy;
        const inE1 = (x - 50) * (x - 50) + (y - 50) * (y - 50) <= 2500;
        const inE2 = (x - 90) * (x - 90) + (y - 50) * (y - 50) <= 2500;
        const inLasso = y >= 10 && y <= 90;
        if (inE1 && inE2 && inLasso) refHit += dx * dy;
      }
    }

    const relError = Math.abs(cov.intersectionArea - refHit) / refHit;
    expect(relError).toBeLessThan(0.02);
  });

  it('7. multi-atom union never double-counts visibleArea (coverage <= 1.0 for filled + stroked path)', () => {
    const base = createRectNode();
    const filledStrokedPath: PathNode = {
      ...base,
      type: 'path',
      id: 'multi-atom-path',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      closed: true,
      style: { ...base.style, fill: '#3b82f6', stroke: '#000000', strokeWidth: 16 },
      points: [pt('p0', 0, 0), pt('p1', 100, 0), pt('p2', 100, 100), pt('p3', 0, 100)],
    };
    const nodeById = new Map<string, DesignNode>([[filledStrokedPath.id, filledStrokedPath]]);
    const hugeLasso: Point2D[] = [
      { x: -50, y: -50 },
      { x: 150, y: -50 },
      { x: 150, y: 150 },
      { x: -50, y: 150 },
    ];

    const cov = computeLassoNodeCoverage(hugeLasso, filledStrokedPath, nodeById, createLassoClipCache());
    expect(cov.visibleArea).toBeGreaterThan(10000); // includes outer stroke margin
    expect(cov.coverage).toBeLessThanOrEqual(1.0);
    expect(cov.coverage).toBeGreaterThan(0.999);
  });

  it('8. deterministic benchmark M=50, M=500, M=5000: spatialIndex + CompiledLassoRegion matches linear scan 100% and is faster at M=5000', () => {
    const lasso80 = makeStarLasso(250, 250, 120, 80, 40); // 80 vertices
    const results: Array<{ M: number; indexedMs: number; linearMs: number; hits: number }> = [];

    for (const M of [50, 500, 5000]) {
      const nodes: DesignNode[] = Array.from({ length: M }, (_, i) => {
        const col = i % 100;
        const row = Math.floor(i / 100);
        return {
          ...createRectNode(),
          id: `bench-${i}`,
          x: col * 80,
          y: row * 80,
          width: 50,
          height: 50,
        };
      });
      const nodeById = new Map(nodes.map((n) => [n.id, n]));
      const spatialIndex = buildSpatialIndexForNodes(nodes, nodeById);

      const t0 = performance.now();
      const compiled = compileLassoRegion(lasso80, 'evenodd')!;
      const candidates = queryLassoCandidateNodes(compiled.bbox, nodes, nodeById, spatialIndex);
      const indexedHits = candidates
        .filter((n) => doesLassoIntersectVisibleNode(compiled, n, nodeById, createLassoClipCache()))
        .map((n) => n.id);
      const indexedMs = performance.now() - t0;

      const t1 = performance.now();
      const linearHits = nodes
        .filter((n) => doesLassoIntersectVisibleNode(lasso80, n, nodeById, createLassoClipCache()))
        .map((n) => n.id);
      const linearMs = performance.now() - t1;

      expect(indexedHits).toEqual(linearHits);
      results.push({ M, indexedMs, linearMs, hits: indexedHits.length });
    }

    console.log(
      '[Lasso P2 Benchmark]',
      results
        .map((r) => `M=${r.M}: indexed=${r.indexedMs.toFixed(2)}ms linear=${r.linearMs.toFixed(2)}ms hits=${r.hits}`)
        .join(' | '),
    );
    const bench5000 = results.find((r) => r.M === 5000)!;
    expect(bench5000.indexedMs).toBeLessThan(bench5000.linearMs);
  });

  it('9. handles Y-bucket boundary 5e-10 horizontal edge and isolates computeLassoNodeCoverage from poisoned OUTSIDE clipCache', () => {
    // Polygon with horizontal edge right on bucket boundary y = minY + spanY / 24 = 0 + 240 / 24 = 10
    const stepped: Point2D[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 10 },
      { x: 200, y: 10 }, // horizontal edge at y = 10 (exact bucket boundary)
      { x: 200, y: 240 },
      { x: 0, y: 240 },
    ];
    const compiled = compileLassoRegion(stepped, 'evenodd')!;
    // Point 5e-10 above horizontal edge y = 10 (just inside previous bucket, within BOUNDARY_EPS = 1e-9)
    expect(compiled.containsPoint(150, 10 - 5e-10)).toBe(true);
    expect(compiled.containsPoint(150, 10 + 5e-10)).toBe(true);

    // Pre-poison shared clipCache with 'OUTSIDE' via an outside Crossing query
    const clipFrame: FrameNode = {
      ...createFrameNode(),
      id: 'poison-frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'poison-child',
      parentId: clipFrame.id,
      x: 10,
      y: 10,
      width: 50,
      height: 50,
    };
    const nodes: DesignNode[] = [clipFrame, child];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const sharedCache = createLassoClipCache();
    const farLasso: Point2D[] = [
      { x: 500, y: 500 },
      { x: 600, y: 500 },
      { x: 600, y: 600 },
      { x: 500, y: 600 },
    ];
    expect(doesLassoIntersectVisibleNode(farLasso, child, nodeById, sharedCache)).toBe(false);
    expect(sharedCache.get(clipFrame.id)).toBe('OUTSIDE');

    // computeLassoNodeCoverage MUST still report visibleArea > 0 and intersectionArea === 0
    const cov = computeLassoNodeCoverage(farLasso, child, nodeById, sharedCache);
    expect(cov.visibleArea).toBeGreaterThan(0);
    expect(cov.intersectionArea).toBe(0);
    expect(cov.coverage).toBe(0);
  });
});
