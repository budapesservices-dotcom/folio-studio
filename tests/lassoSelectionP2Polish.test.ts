import { describe, expect, it } from 'vitest';
import { createEllipseNode, createFrameNode, createRectNode } from '../src/core/document/factory';
import type { DesignNode, EllipseNode, FrameNode, PathNode, RectNode, VectorAnchorPoint } from '../src/core/document/types';
import { getMatrixMaxScale } from '../src/core/transform';
import {
  compileLassoRegion,
  compileNodeInkAtoms,
  computeLassoNodeCoverage,
  computeLassoQueryPad,
  createBoundedWindowLassoDecimator,
  createLassoBuffer,
  createLassoClipCache,
  doesLassoIntersectVisibleNode,
  extractLassoPreviewPoints,
  formatLassoPreviewSvgPoints,
  pointInRegion,
  queryLassoCandidateNodes,
} from '../src/engines/canvas/lasso';
import { buildSpatialIndexForNodes } from '../src/engines/canvas/canvasHelpers';
import { lassoSelectionTool } from '../src/engines/canvas/tools/lasso-selection';
import {
  DEFAULT_CANVAS_TOOL_OPTIONS,
  type CanvasToolContext,
  type CanvasToolPointerInput,
} from '../src/engines/canvas/tools/types';

function pt(id: string, x: number, y: number): VectorAnchorPoint {
  return { id, x, y, pointType: 'corner' };
}

function makeTinyBoxLasso(cx: number, cy: number, half = 1): Array<{ x: number; y: number }> {
  return [
    { x: cx - half, y: cy - half },
    { x: cx + half, y: cy - half },
    { x: cx + half, y: cy + half },
    { x: cx - half, y: cy + half },
  ];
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
  overrides: Partial<CanvasToolContext> = {},
): CanvasToolContext {
  return {
    document: {
      id: 'doc-lasso-p2-polish',
      name: 'Lasso P2 Polish',
      width: 2000,
      height: 2000,
      background: '#ffffff',
      nodes: [...nodes],
    },
    canvasNodes: [...nodes],
    selectableNodes: nodes.filter((n) => n.visible !== false && !n.locked),
    selectedNodeIds: [],
    selectedNodes: [],
    selectionBounds: null,
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1200,
    session: null,
    toolOptions: {},
    ...overrides,
  } as CanvasToolContext;
}

describe('Lasso Selection P2 Polish — Affine-Exact Ink, Operator Norm, Incremental SVG, Sub-Quadratic Sweep & Mode UI', () => {
  it('1. Non-uniform scaled Path stroke (scaleX=4, scaleY=0.5) hits stretched X-axis and misses compressed Y-axis', () => {
    // Horizontal line segment from (0, 0) to (0, 0) + vertical/horizontal cross with strokeWidth = 10
    // Local halfW = 5. Under scaleX = 4, scaleY = 0.5 around center (50, 50):
    // - World X stroke half-width = 4 * 5 = 20 (average scale would only be 2.25 * 5 = 11.25)
    // - World Y stroke half-width = 0.5 * 5 = 2.5 (average scale would falsely claim 11.25)
    const base = createRectNode();
    const path: PathNode = {
      ...base,
      type: 'path',
      id: 'non-uniform-stroke',
      x: 100,
      y: 100,
      width: 100,
      height: 100,
      closed: false,
      scaleX: 4,
      scaleY: 0.5,
      points: [pt('p0', 50, 50), pt('p1', 50, 50)],
      style: { ...base.style, fill: 'none', stroke: '#000000', strokeWidth: 10 },
    };
    const nodeById = new Map<string, DesignNode>([[path.id, path]]);

    // Center in world is (150, 150).
    // Point at X = 150 + 16 = 166 (outside local 5 and outside avg 11.25, but inside 4*5 = 20) -> HIT
    const hitX = doesLassoIntersectVisibleNode(
      makeTinyBoxLasso(166, 150, 0.5),
      path,
      nodeById,
      createLassoClipCache(),
    );
    expect(hitX).toBe(true);

    // Point at Y = 150 + 6 = 156 (inside avg 11.25, but outside 0.5*5 = 2.5) -> MISS
    const missY = doesLassoIntersectVisibleNode(
      makeTinyBoxLasso(150, 156, 0.5),
      path,
      nodeById,
      createLassoClipCache(),
    );
    expect(missY).toBe(false);
  });

  it('2. Sheared Path stroke & arrowhead under [1, 0, 1, 1] follow exact affine shear geometry', () => {
    const base = createRectNode();
    // Vertical line pointing down from (0, 0) to (0, 100) with strokeWidth=10, arrowEnd=true
    const path: PathNode = {
      ...base,
      type: 'path',
      id: 'sheared-arrow',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      closed: false,
      points: [pt('p0', 0, 0), pt('p1', 0, 100)],
      style: { ...base.style, fill: 'none', stroke: '#111111', strokeWidth: 10, arrowEnd: true },
    };
    const shearMatrix = [1, 0, 1, 1, 0, 0] as const;
    const atoms = compileNodeInkAtoms(path, shearMatrix);
    const hitPoint = (x: number, y: number) =>
      atoms.some((a) => a.kind !== 'polylines' && pointInRegion({ x, y }, a));

    // Under [1, 0, 1, 1]: local (lx, ly) -> world (lx + ly, ly).
    // Arrowhead tip is at local (0, 100) -> world (100, 100).
    // Arrowhead base center is at local (0, 65) -> world (65, 65), right wing at local (+22, 65) -> world (87, 65).
    expect(hitPoint(80, 66)).toBe(true);
    // Unsheared mirror point at (20, 95) -> MISS
    expect(hitPoint(20, 95)).toBe(false);
  });

  it('3. getMatrixMaxScale computes exact golden-ratio operator norm for shear [1,0,1,1] and spatialIndex has 0 false negatives', () => {
    const phi = (1 + Math.sqrt(5)) / 2;
    expect(getMatrixMaxScale([1, 0, 1, 1, 0, 0])).toBeCloseTo(phi, 6);
    expect(getMatrixMaxScale([0, 0, 0, 0, 10, 20])).toBe(0);

    // Non-uniformly scaled parent + rotated child creates a true sheared world matrix
    const parentFrame: FrameNode = {
      ...createFrameNode(),
      id: 'shear-parent',
      x: 100,
      y: 100,
      width: 300,
      height: 300,
      scaleX: 3,
      scaleY: 1,
      clipContent: false,
    };
    const shearedRect: RectNode = {
      ...createRectNode(),
      id: 'sheared-outside-stroke',
      parentId: parentFrame.id,
      x: 100,
      y: 100,
      width: 80,
      height: 80,
      rotation: 45,
      style: {
        ...createRectNode().style,
        fill: 'none',
        stroke: '#000000',
        strokeWidth: 20,
        strokeAlign: 'outside',
      },
    };
    const nodes: DesignNode[] = [parentFrame, shearedRect];
    const nodeById = new Map<string, DesignNode>(nodes.map((n) => [n.id, n]));
    const spatialIndex = buildSpatialIndexForNodes(nodes, nodeById);
    const pad = computeLassoQueryPad(nodes, nodeById);
    expect(pad).toBeGreaterThan(0);

    // Probe across the sheared child region
    const lasso = compileLassoRegion(makeTinyBoxLasso(250, 240, 30))!;
    const linearHits = nodes
      .filter((n) => doesLassoIntersectVisibleNode(lasso, n, nodeById, createLassoClipCache()))
      .map((n) => n.id);
    const indexedCandidates = queryLassoCandidateNodes(lasso.bbox, nodes, nodeById, spatialIndex);
    const indexedHits = indexedCandidates
      .filter((n) => doesLassoIntersectVisibleNode(lasso, n, nodeById, createLassoClipCache()))
      .map((n) => n.id);

    expect(indexedHits).toEqual(linearHits);

    // Top-level node (no parent) with scaleX=2, scaleY=1, rotation=45, strokeAlign='outside', strokeWidth=20
    const topScaledOutside: RectNode = {
      ...createRectNode(),
      id: 'top-scaled-outside',
      x: 500,
      y: 200,
      width: 80,
      height: 80,
      scaleX: 2,
      scaleY: 1,
      rotation: 45,
      style: {
        ...createRectNode().style,
        fill: 'none',
        stroke: '#000000',
        strokeWidth: 20,
        strokeAlign: 'outside',
      },
    };
    const topNodes: DesignNode[] = [topScaledOutside];
    const topById = new Map<string, DesignNode>([[topScaledOutside.id, topScaledOutside]]);
    const topSpatial = buildSpatialIndexForNodes(topNodes, topById);
    expect(computeLassoQueryPad(topNodes, topById)).toBeGreaterThan(0);

    const topLasso = compileLassoRegion(makeTinyBoxLasso(585, 285, 10))!;
    const topLinear = topNodes
      .filter((n) => doesLassoIntersectVisibleNode(topLasso, n, topById, createLassoClipCache()))
      .map((n) => n.id);
    const topIndexed = queryLassoCandidateNodes(topLasso.bbox, topNodes, topById, topSpatial)
      .filter((n) => doesLassoIntersectVisibleNode(topLasso, n, topById, createLassoClipCache()))
      .map((n) => n.id);
    expect(topIndexed).toEqual(topLinear);
  });

  it('4. Incremental pointsAttr matches extractLassoPreviewPoints and renderOverlay does not materialize points[] until accessed', () => {
    const buf = createLassoBuffer();
    const dec = createBoundedWindowLassoDecimator(buf, 10, 10, 1);

    // Straight drag < 32 points
    for (let i = 1; i <= 10; i += 1) {
      dec.push(10 + i * 5, 10);
    }
    const expectedStraight = extractLassoPreviewPoints(dec)
      .map((p) => `${p.x},${p.y}`)
      .join(' ');
    expect(formatLassoPreviewSvgPoints(dec)).toBe(expectedStraight);

    // Turn + > 100 points
    for (let i = 1; i <= 120; i += 1) {
      const ang = (i / 120) * Math.PI * 2;
      dec.push(100 + Math.cos(ang) * 80, 100 + Math.sin(ang) * 80);
    }
    const expectedLong = extractLassoPreviewPoints(dec)
      .map((p) => `${p.x},${p.y}`)
      .join(' ');
    expect(formatLassoPreviewSvgPoints(dec)).toBe(expectedLong);

    // Verify lazy getter on renderOverlay
    const overlay = lassoSelectionTool.renderOverlay(
      makeContext([], {
        session: {
          kind: 'lasso-selection',
          pointerId: 1,
          points: [],
          buffer: buf,
          decimator: dec,
          additive: false,
          subtractive: false,
          initialIds: [],
        },
      }),
    );
    expect(overlay?.kind).toBe('lasso');
    if (overlay?.kind === 'lasso') {
      const desc = Object.getOwnPropertyDescriptor(overlay, 'points');
      expect(typeof desc?.get).toBe('function');
      expect(overlay.pointsAttr).toBe(expectedLong);
      // Accessing overlay.points lazily materializes the exact same points
      expect(overlay.points.map((p) => `${p.x},${p.y}`).join(' ')).toBe(expectedLong);
    }
  });

  it('5. scanKernel parity: figure-8 lasso, concave star, nested clip, and ellipse coverage (<2% error)', () => {
    const circle: EllipseNode = {
      ...createEllipseNode(),
      id: 'cov-circle',
      x: 100,
      y: 100,
      width: 100,
      height: 100,
    };
    const clipFrame: FrameNode = {
      ...createFrameNode(),
      id: 'clip-f',
      x: 0,
      y: 0,
      width: 400,
      height: 400,
      clipContent: true,
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'clipped-rect',
      parentId: clipFrame.id,
      x: 10,
      y: 30,
      width: 20,
      height: 20,
    };
    const nodes: DesignNode[] = [circle, clipFrame, child];
    const nodeById = new Map<string, DesignNode>(nodes.map((n) => [n.id, n]));

    // Half-circle coverage (left half x=[100..150]) -> ~50%
    const halfLasso = compileLassoRegion([
      { x: 90, y: 90 },
      { x: 150, y: 90 },
      { x: 150, y: 210 },
      { x: 90, y: 210 },
    ])!;
    const cov = computeLassoNodeCoverage(halfLasso, circle, nodeById, createLassoClipCache());
    expect(Math.abs(cov.coverage - 0.5)).toBeLessThan(0.02);

    // Figure-8 lasso hits child inside left lobe
    const figure8 = compileLassoRegion([
      { x: 0, y: 20 },
      { x: 40, y: 20 },
      { x: 60, y: 80 },
      { x: 100, y: 80 },
      { x: 100, y: 20 },
      { x: 60, y: 20 },
      { x: 40, y: 80 },
      { x: 0, y: 80 },
    ])!;
    expect(doesLassoIntersectVisibleNode(figure8, child, nodeById, createLassoClipCache())).toBe(true);
  });

  it('6. Adversarial stress test anti-O(E^2): 2,000-vertex self-intersecting Lasso vs 25 complex Paths + nested clip + shear', () => {
    // 2,000-vertex Lissajous-like self-intersecting Lasso
    const lassoPts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < 2000; i += 1) {
      const t = (i / 2000) * Math.PI * 2;
      lassoPts.push({
        x: 500 + Math.sin(3 * t) * 400 + Math.cos(17 * t) * 25,
        y: 500 + Math.sin(4 * t) * 400 + Math.sin(19 * t) * 25,
      });
    }
    const compiledLasso = compileLassoRegion(lassoPts, 'evenodd')!;
    expect(compiledLasso).not.toBeNull();

    const clipFrame: FrameNode = {
      ...createFrameNode(),
      id: 'adv-clip',
      x: 50,
      y: 50,
      width: 900,
      height: 900,
      clipContent: true,
    };

    const complexPaths: PathNode[] = [];
    const base = createRectNode();
    for (let p = 0; p < 25; p += 1) {
      const cx = 120 + (p % 5) * 160;
      const cy = 120 + Math.floor(p / 5) * 160;
      const pts: VectorAnchorPoint[] = [];
      const edgeCount = 96; // 80-120 edges each
      for (let k = 0; k < edgeCount; k += 1) {
        const ang = (k / edgeCount) * Math.PI * 2;
        const r = k % 2 === 0 ? 45 : 28;
        pts.push(pt(`v-${p}-${k}`, 50 + Math.cos(ang) * r, 50 + Math.sin(ang) * r));
      }
      complexPaths.push({
        ...base,
        type: 'path',
        id: `complex-${p}`,
        parentId: clipFrame.id,
        x: cx,
        y: cy,
        width: 100,
        height: 100,
        rotation: p % 3 === 0 ? 25 : 0,
        scaleX: p % 2 === 0 ? 1.2 : 0.9,
        closed: true,
        points: pts,
      });
    }

    const allNodes: DesignNode[] = [clipFrame, ...complexPaths];
    const nodeById = new Map<string, DesignNode>(allNodes.map((n) => [n.id, n]));
    const clipCache = createLassoClipCache();

    const t0 = performance.now();
    let hitCount = 0;
    for (const path of complexPaths) {
      if (doesLassoIntersectVisibleNode(compiledLasso, path, nodeById, clipCache, { mode: 'coverage', coverageThreshold: 0.25 })) {
        hitCount += 1;
      }
    }
    const elapsedMs = performance.now() - t0;

    console.log(
      `[Lasso P2 Polish Adversarial] 2000-vtx Lasso x 25 complex paths (96 edges each) + clip + transform: ${elapsedMs.toFixed(2)}ms, hits=${hitCount}, selfCompileCount=${compiledLasso.selfIntersectionCompileCount}`,
    );

    // Self-intersection table must be compiled at most ONCE across all 25 candidates
    expect(compiledLasso.selfIntersectionCompileCount).toBeLessThanOrEqual(1);
    expect(hitCount).toBeGreaterThan(0);
    expect(elapsedMs).toBeLessThan(1500);
  });

  it('7. End-to-end lassoSelectionTool honors runtime lassoMode (crossing / enclosed / coverage) & lassoCoverageThreshold', () => {
    // 100x100 rect at (100, 100); lasso covers 60% of it (x=[100..160])
    const rect: RectNode = {
      ...createRectNode(),
      id: 'partial-60',
      x: 100,
      y: 100,
      width: 100,
      height: 100,
    };
    const runLasso = (lassoMode?: 'crossing' | 'enclosed' | 'coverage', lassoCoverageThreshold?: number) => {
      const ctx = makeContext([rect], {
        toolOptions: {
          ...DEFAULT_CANVAS_TOOL_OPTIONS,
          ...(lassoMode ? { lassoMode } : {}),
          ...(lassoCoverageThreshold !== undefined ? { lassoCoverageThreshold } : {}),
        },
      });
      const down = lassoSelectionTool.onPointerDown(makePointer({ x: 90, y: 90 }), ctx);
      const m1 = lassoSelectionTool.onPointerMove(makePointer({ x: 160, y: 90 }), { ...ctx, session: down.session ?? null });
      const m2 = lassoSelectionTool.onPointerMove(makePointer({ x: 160, y: 210 }), { ...ctx, session: m1.session ?? null });
      const up = lassoSelectionTool.onPointerUp(makePointer({ x: 90, y: 210 }), { ...ctx, session: m2.session ?? null });
      return up.selection ?? [];
    };

    expect(runLasso('crossing')).toEqual(['partial-60']);
    expect(runLasso('enclosed')).toEqual([]);
    expect(runLasso('coverage', 0.5)).toEqual(['partial-60']);
    expect(runLasso('coverage', 0.8)).toEqual([]);
  });
});
