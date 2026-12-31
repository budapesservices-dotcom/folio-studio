import { describe, expect, it, vi } from 'vitest';
import { createFrameNode, createInitialProject, createRectNode } from '../src/core/document/factory';
import { getActiveDocument } from '../src/core/document/project';
import type { DesignNode, EllipseNode, FrameNode, PathNode, RectNode, VectorAnchorPoint } from '../src/core/document/types';
import { doesMarqueeIntersectClippedNode, isPointClippedOutByAncestors } from '../src/engines/canvas/clipIntersection';
import { hitTestVectorHandles } from '../src/engines/canvas/vectorHandleHitTest';
import { VectorAnchorOverlay } from '../src/engines/canvas/CanvasOverlays';
import { directSelectionTool } from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';
import { buildSpatialIndexForNodes } from '../src/engines/canvas/canvasHelpers';

function pt(id: string, x: number, y: number, extra: Partial<VectorAnchorPoint> = {}): VectorAnchorPoint {
  return { id, x, y, pointType: 'corner', ...extra };
}

function makePath(overrides: Partial<PathNode> & { id: string; points: VectorAnchorPoint[] }): PathNode {
  return {
    type: 'path',
    name: 'Path',
    parentId: null,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    closed: true,
    style: { fill: '#3366ff', stroke: '#111111', strokeWidth: 1 },
    ...overrides,
  };
}

function makeContext(
  nodes: DesignNode[],
  selectedNodeIds: string[],
  overrides: Partial<CanvasToolContext> = {},
): CanvasToolContext {
  const project = createInitialProject();
  const doc = { ...getActiveDocument(project), nodes };
  const selectedSet = new Set(selectedNodeIds);
  const selectedNodes = nodes.filter((n) => selectedSet.has(n.id));
  const otherNodes = nodes.filter((n) => !selectedSet.has(n.id));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const first = selectedNodes[0];
  return {
    document: doc,
    canvasNodes: nodes,
    selectableNodes: nodes,
    selectedNodeIds,
    selectedNodes,
    otherNodes,
    selectionBounds: first ? { x: first.x, y: first.y, width: first.width, height: first.height } : null,
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1440,
    session: null,
    staticNodeById: nodeById,
    designTokens: project.designTokens,
    ...overrides,
  };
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
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ctrlKey: false,
    resizeHandle: null,
    ...overrides,
  };
}

describe('P0.3 Clip-Aware Marquee + Ghost/Dimmed Overlay + Pure-TS Hit-Test Handles', () => {
  it('1. marquee clip-aware (Frame rect & nested): ignores overflow outside clip, selects visible region', () => {
    const outer: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'outer',
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      clipContent: true,
    };
    const inner: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'inner',
      parentId: outer.id,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'overflow-child',
      parentId: inner.id,
      x: 50,
      y: 20,
      width: 120,
      height: 60,
    };
    const nodeById = new Map<string, DesignNode>([
      [outer.id, outer],
      [inner.id, inner],
      [child.id, child],
    ]);

    // Marquee only in clipped-out overflow region (x=120..160) -> false
    expect(doesMarqueeIntersectClippedNode({ x: 120, y: 30, width: 40, height: 30 }, child, nodeById)).toBe(false);
    // Marquee touching visible region inside inner clip (x=60..90) -> true
    expect(doesMarqueeIntersectClippedNode({ x: 60, y: 30, width: 30, height: 30 }, child, nodeById)).toBe(true);
  });

  it('2. marquee rotated Frame (SAT): no AABB false positive and no split M∩C≠∅ & N∩C≠∅ false positive', () => {
    const rotatedFrame: FrameNode = {
      ...createFrameNode(100, 100),
      id: 'rot-frame',
      x: 100,
      y: 100,
      width: 100,
      height: 100,
      rotation: 45,
      clipContent: true,
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'rot-child',
      parentId: rotatedFrame.id,
      x: 100,
      y: 100,
      width: 100,
      height: 100,
    };
    const nodeById = new Map<string, DesignNode>([
      [rotatedFrame.id, rotatedFrame],
      [child.id, child],
    ]);

    // Top-left corner of unrotated AABB (82, 82) is outside the 45-deg rotated diamond
    expect(doesMarqueeIntersectClippedNode({ x: 80, y: 80, width: 12, height: 12 }, child, nodeById)).toBe(false);

    // Split case: M ∩ C ≠ ∅ (left half of frame) and N ∩ C ≠ ∅ (right half of frame), but M ∩ N ∩ C = ∅
    const straightFrame: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'split-frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
    };
    const rightChild: RectNode = {
      ...createRectNode(),
      id: 'right-child',
      parentId: straightFrame.id,
      x: 60,
      y: 10,
      width: 30,
      height: 30,
    };
    const splitMap = new Map<string, DesignNode>([
      [straightFrame.id, straightFrame],
      [rightChild.id, rightChild],
    ]);
    expect(doesMarqueeIntersectClippedNode({ x: 10, y: 10, width: 30, height: 30 }, rightChild, splitMap)).toBe(false);
  });

  it('3. marquee Ellipse & Path clip: rejects outside-ellipse corners and outside-polygon regions', () => {
    const ellipseClip: EllipseNode = {
      id: 'ellipse-clip',
      type: 'ellipse',
      name: 'Ellipse',
      parentId: null,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      isContainer: true,
      clipContent: true,
      style: { fill: '#eee', stroke: 'none', strokeWidth: 0 },
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'e-child',
      parentId: ellipseClip.id,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    };
    const eMap = new Map<string, DesignNode>([
      [ellipseClip.id, ellipseClip],
      [child.id, child],
    ]);

    // Corner (0..10, 0..10) is outside circle of radius 50 centered at (50,50)
    expect(doesMarqueeIntersectClippedNode({ x: 0, y: 0, width: 10, height: 10 }, child, eMap)).toBe(false);
    // Center (45..55, 45..55) is inside
    expect(doesMarqueeIntersectClippedNode({ x: 45, y: 45, width: 10, height: 10 }, child, eMap)).toBe(true);

    // Triangle path clip: (0,0)-(100,0)-(0,100)
    const pathClip = makePath({
      id: 'tri-clip',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      isContainer: true,
      clipContent: true,
      points: [pt('t0', 0, 0), pt('t1', 100, 0), pt('t2', 0, 100)],
    });
    const pChild: RectNode = { ...createRectNode(), id: 'p-child', parentId: pathClip.id, x: 0, y: 0, width: 100, height: 100 };
    const pMap = new Map<string, DesignNode>([
      [pathClip.id, pathClip],
      [pChild.id, pChild],
    ]);
    // Bottom-right (80..95, 80..95) is outside triangle
    expect(doesMarqueeIntersectClippedNode({ x: 80, y: 80, width: 15, height: 15 }, pChild, pMap)).toBe(false);
    // Top-left (10..20, 10..20) is inside triangle
    expect(doesMarqueeIntersectClippedNode({ x: 10, y: 10, width: 10, height: 10 }, pChild, pMap)).toBe(true);
  });

  it('4. broad-phase spatialIndex is queried during marquee selection with safe fallback when omitted', () => {
    const r1: RectNode = { ...createRectNode(), id: 'r1', x: 10, y: 10, width: 40, height: 40 };
    const r2: RectNode = { ...createRectNode(), id: 'r2', x: 200, y: 200, width: 40, height: 40 };
    const nodes: DesignNode[] = [r1, r2];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const spatialIndex = buildSpatialIndexForNodes(nodes, nodeById);
    const spy = vi.spyOn(spatialIndex, 'queryRect');

    const downCtx = makeContext(nodes, [], { spatialIndex });
    const down = directSelectionTool.onPointerDown(makePointer({ x: 0, y: 0 }), downCtx);
    const up = directSelectionTool.onPointerUp(
      makePointer({ x: 60, y: 60 }),
      makeContext(nodes, [], { spatialIndex, session: down.session ?? null }),
    );
    expect(spy).toHaveBeenCalledTimes(1);
    expect(up.selection).toEqual(['r1']);

    // Fallback without spatialIndex
    const down2 = directSelectionTool.onPointerDown(makePointer({ x: 0, y: 0 }), makeContext(nodes, []));
    const up2 = directSelectionTool.onPointerUp(
      makePointer({ x: 60, y: 60 }),
      makeContext(nodes, [], { session: down2.session ?? null }),
    );
    expect(up2.selection).toEqual(['r1']);
  });

  it('5. Ghost/Dimmed clip predicate: clipped anchor is flagged isClippedOut=true, stays interactive, and renders opacity=0.45 with pointer-events=all', () => {
    const clipFrame: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'ghost-frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
    };
    const path = makePath({
      id: 'ghost-path',
      parentId: clipFrame.id,
      x: 0,
      y: 0,
      width: 160,
      height: 80,
      points: [pt('a0', 20, 20), pt('a1', 150, 20), pt('a2', 150, 70)],
    });
    const nodeById = new Map<string, DesignNode>([
      [clipFrame.id, clipFrame],
      [path.id, path],
    ]);

    // Hit clipped anchor a1 at (150, 20)
    const hit = hitTestVectorHandles({ x: 150, y: 20 }, [path], { zoom: 1, nodeById });
    expect(hit).not.toBeNull();
    expect(hit?.pointId).toBe('a1');
    expect(hit?.isClippedOut).toBe(true);

    // Verify VectorAnchorOverlay VNode has opacity: 0.45 and pointer-events: 'all' for clipped anchor
    const vnode = VectorAnchorOverlay({
      nodes: [path],
      nodeById,
      interactive: true,
      activeSession: null,
      activeAnchor: null,
      invZoom: 1,
    });
    const serialized = JSON.stringify(vnode);
    expect(serialized).toContain('"opacity":0.45');
    expect(serialized).toContain('"pointer-events":"all"');
    expect(serialized).toContain('is-clipped');
  });

  it('6. pure-TS hitTestVectorHandles is zoom-invariant at 0.25, 1, and 4 including subpaths', () => {
    const path = makePath({
      id: 'zoom-path',
      x: 100,
      y: 100,
      width: 100,
      height: 100,
      points: [pt('m0', 0, 0), pt('m1', 100, 0), pt('m2', 100, 100)],
      subpaths: [
        {
          id: 'sub-1',
          closed: true,
          points: [pt('s0', 40, 40), pt('s1', 200, 40), pt('s2', 200, 200)],
        },
      ],
    });
    const nodeById = new Map<string, DesignNode>([[path.id, path]]);

    for (const zoom of [0.25, 1, 4]) {
      // 6 CSS px away from s0 at (140, 140) -> world offset = 6 / zoom
      const hitInside = hitTestVectorHandles({ x: 140 + 6 / zoom, y: 140 }, [path], { zoom, nodeById });
      expect(hitInside?.contourId).toBe('sub-1');
      expect(hitInside?.pointId).toBe('s0');
      expect(hitInside?.part).toBe('anchor');

      // 12 CSS px away -> outside 8 CSS px radius
      const hitOutside = hitTestVectorHandles({ x: 140 + 12 / zoom, y: 140 }, [path], { zoom, nodeById });
      expect(hitOutside).toBeNull();
    }
  });

  it('7. zero-length handle conflict + Alt 4 CSS px deadzone', () => {
    const zeroHandlePath = makePath({
      id: 'zero-handle-path',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      points: [
        pt('p0', 0, 0, { pointType: 'corner', handleIn: { x: 0, y: 0 }, handleOut: { x: 0, y: 0 } }),
        pt('p1', 100, 0),
        pt('p2', 100, 100),
      ],
    });
    const nodeById = new Map<string, DesignNode>([[zeroHandlePath.id, zeroHandlePath]]);

    // Normal click on zero-length handle stacked on anchor -> part: 'anchor'
    const hit = hitTestVectorHandles({ x: 0, y: 0 }, [zeroHandlePath], { zoom: 1, nodeById });
    expect(hit?.part).toBe('anchor');

    // Alt + pointerdown + move < 4 CSS px + pointerup -> toggles corner -> smooth
    const cornerPath = makePath({
      id: 'alt-path',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      points: [pt('p0', 0, 0, { pointType: 'corner' }), pt('p1', 100, 0), pt('p2', 100, 100)],
    });
    const down1 = directSelectionTool.onPointerDown(
      makePointer({ x: 0, y: 0 }, {
        altKey: true,
        anchorHit: { nodeId: cornerPath.id, contourId: 'main', pointId: 'p0', pointIndex: 0, part: 'anchor' },
      }),
      makeContext([cornerPath], [cornerPath.id]),
    );
    expect(down1.commitNodes).toBeUndefined();
    const moveSmall = directSelectionTool.onPointerMove(
      makePointer({ x: 2, y: 1 }, { altKey: true }),
      makeContext([cornerPath], [cornerPath.id], { session: down1.session ?? null }),
    );
    expect(moveSmall.previewNodes).toBeUndefined();
    const upSmall = directSelectionTool.onPointerUp(
      makePointer({ x: 2, y: 1 }, { altKey: true }),
      makeContext([cornerPath], [cornerPath.id], { session: down1.session ?? null }),
    );
    expect((upSmall.commitNodes?.[0] as PathNode).points[0].pointType).toBe('smooth');

    // Alt + pointerdown + move >= 4 CSS px -> breaks tangent into corner + drags handleOut, no toggle on up
    const smoothPath: PathNode = {
      ...cornerPath,
      points: [
        pt('p0', 0, 0, { pointType: 'smooth', handleIn: { x: -20, y: 0 }, handleOut: { x: 20, y: 0 } }),
        pt('p1', 100, 0),
        pt('p2', 100, 100),
      ],
    };
    const down2 = directSelectionTool.onPointerDown(
      makePointer({ x: 0, y: 0 }, {
        altKey: true,
        anchorHit: { nodeId: smoothPath.id, contourId: 'main', pointId: 'p0', pointIndex: 0, part: 'anchor' },
      }),
      makeContext([smoothPath], [smoothPath.id]),
    );
    const moveBig = directSelectionTool.onPointerMove(
      makePointer({ x: 30, y: 10 }, { altKey: true }),
      makeContext([smoothPath], [smoothPath.id], { session: down2.session ?? null }),
    );
    const previewBig = moveBig.previewNodes?.[0] as PathNode;
    expect(previewBig.points[0].pointType).toBe('corner');
    expect(previewBig.points[0].handleOut).toBeDefined();

    const upBig = directSelectionTool.onPointerUp(
      makePointer({ x: 30, y: 10 }, { altKey: true }),
      makeContext([smoothPath], [smoothPath.id], { session: moveBig.session ?? null }),
    );
    expect((upBig.commitNodes?.[0] as PathNode).points[0].pointType).toBe('corner');
  });

  it('8. near-zero determinant clip ancestor (scaleX = 0) returns false safely without NaN/throw', () => {
    const singularClip: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'singular-clip',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      scaleX: 0,
      clipContent: true,
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'singular-child',
      parentId: singularClip.id,
      x: 10,
      y: 10,
      width: 50,
      height: 50,
    };
    const nodeById = new Map<string, DesignNode>([
      [singularClip.id, singularClip],
      [child.id, child],
    ]);
    expect(() => doesMarqueeIntersectClippedNode({ x: 0, y: 0, width: 100, height: 100 }, child, nodeById)).not.toThrow();
    expect(doesMarqueeIntersectClippedNode({ x: 0, y: 0, width: 100, height: 100 }, child, nodeById)).toBe(false);
  });

  it('9. triple-intersection ellipse clip: marquee touching oval top-left + child in bottom-right corner outside oval returns false', () => {
    const ellipseClip: EllipseNode = {
      id: 'triple-ellipse',
      type: 'ellipse',
      name: 'Ellipse',
      parentId: null,
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      isContainer: true,
      clipContent: true,
      style: { fill: '#eee', stroke: 'none', strokeWidth: 0 },
    };
    // Child sits in the bottom-right corner of the bounding box (90..100, 90..100), completely outside the circle
    const cornerChild: RectNode = {
      ...createRectNode(),
      id: 'corner-child',
      parentId: ellipseClip.id,
      x: 90,
      y: 90,
      width: 10,
      height: 10,
    };
    const nodeById = new Map<string, DesignNode>([
      [ellipseClip.id, ellipseClip],
      [cornerChild.id, cornerChild],
    ]);

    // Marquee covers (20..100, 20..100): touches the oval (M ∩ C ≠ ∅) AND touches cornerChild (M ∩ N ≠ ∅),
    // but M ∩ N ∩ C = ∅ because cornerChild is outside the oval!
    expect(doesMarqueeIntersectClippedNode({ x: 20, y: 20, width: 80, height: 80 }, cornerChild, nodeById)).toBe(false);
  });

  it('10. compound Path clips honour every contour and SVG evenodd/nonzero fill rules for marquee and point hits', () => {
    const evenOddClip = makePath({
      id: 'evenodd-donut-clip',
      isContainer: true,
      clipContent: true,
      points: [pt('o0', 0, 0), pt('o1', 100, 0), pt('o2', 100, 100), pt('o3', 0, 100)],
      subpaths: [
        {
          id: 'hole',
          closed: true,
          points: [pt('h0', 20, 20), pt('h1', 20, 80), pt('h2', 80, 80), pt('h3', 80, 20)],
        },
        {
          id: 'island',
          closed: true,
          points: [pt('i0', 40, 40), pt('i1', 60, 40), pt('i2', 60, 60), pt('i3', 40, 60)],
        },
      ],
      style: { fill: '#3366ff', stroke: '#111111', strokeWidth: 1, fillRule: 'evenodd' },
    });
    const evenOddChild: RectNode = {
      ...createRectNode(), id: 'evenodd-child', parentId: evenOddClip.id,
      x: 0, y: 0, width: 100, height: 100,
    };
    const evenOddMap = new Map<string, DesignNode>([
      [evenOddClip.id, evenOddClip], [evenOddChild.id, evenOddChild],
    ]);

    // The point and marquee in the hole are clipped out; the ring and nested island stay filled.
    expect(isPointClippedOutByAncestors({ x: 30, y: 30 }, evenOddChild, evenOddMap)).toBe(true);
    expect(isPointClippedOutByAncestors({ x: 10, y: 50 }, evenOddChild, evenOddMap)).toBe(false);
    expect(isPointClippedOutByAncestors({ x: 50, y: 50 }, evenOddChild, evenOddMap)).toBe(false);
    expect(doesMarqueeIntersectClippedNode({ x: 25, y: 25, width: 10, height: 10 }, evenOddChild, evenOddMap)).toBe(false);
    expect(doesMarqueeIntersectClippedNode({ x: 5, y: 45, width: 10, height: 10 }, evenOddChild, evenOddMap)).toBe(true);
    expect(doesMarqueeIntersectClippedNode({ x: 45, y: 45, width: 10, height: 10 }, evenOddChild, evenOddMap)).toBe(true);

    const nonzeroClip = makePath({
      ...evenOddClip,
      id: 'nonzero-donut-clip',
      subpaths: [{
        id: 'opposite-winding-hole',
        closed: true,
        points: [pt('n0', 20, 20), pt('n1', 20, 80), pt('n2', 80, 80), pt('n3', 80, 20)],
      }],
      style: { fill: '#3366ff', stroke: '#111111', strokeWidth: 1, fillRule: 'nonzero' },
    });
    const nonzeroChild: RectNode = { ...evenOddChild, id: 'nonzero-child', parentId: nonzeroClip.id };
    const nonzeroMap = new Map<string, DesignNode>([
      [nonzeroClip.id, nonzeroClip], [nonzeroChild.id, nonzeroChild],
    ]);
    expect(isPointClippedOutByAncestors({ x: 30, y: 30 }, nonzeroChild, nonzeroMap)).toBe(true);
    expect(isPointClippedOutByAncestors({ x: 10, y: 50 }, nonzeroChild, nonzeroMap)).toBe(false);
    expect(doesMarqueeIntersectClippedNode({ x: 25, y: 25, width: 10, height: 10 }, nonzeroChild, nonzeroMap)).toBe(false);
    expect(doesMarqueeIntersectClippedNode({ x: 5, y: 45, width: 10, height: 10 }, nonzeroChild, nonzeroMap)).toBe(true);

    // SVG fills an open subpath by implicitly closing it with a straight final edge.
    const openTriangleClip = makePath({
      id: 'open-triangle-clip',
      isContainer: true,
      clipContent: true,
      closed: false,
      points: [pt('ot0', 0, 0), pt('ot1', 100, 0), pt('ot2', 0, 100)],
      style: { fill: '#3366ff', stroke: '#111111', strokeWidth: 1, fillRule: 'nonzero' },
    });
    const openTriangleChild: RectNode = {
      ...createRectNode(), id: 'open-triangle-child', parentId: openTriangleClip.id,
      x: 0, y: 0, width: 100, height: 100,
    };
    const openTriangleMap = new Map<string, DesignNode>([
      [openTriangleClip.id, openTriangleClip], [openTriangleChild.id, openTriangleChild],
    ]);
    expect(isPointClippedOutByAncestors({ x: 10, y: 10 }, openTriangleChild, openTriangleMap)).toBe(false);
    expect(isPointClippedOutByAncestors({ x: 80, y: 80 }, openTriangleChild, openTriangleMap)).toBe(true);
    expect(doesMarqueeIntersectClippedNode({ x: 10, y: 10, width: 10, height: 10 }, openTriangleChild, openTriangleMap)).toBe(true);
    expect(doesMarqueeIntersectClippedNode({ x: 80, y: 80, width: 10, height: 10 }, openTriangleChild, openTriangleMap)).toBe(false);
  });

});
