import { describe, expect, it } from 'vitest';
import {
  createFrameNode,
  createInitialProject,
  createLineNode,
  createPolygonNode,
  createRectNode,
  createStarNode,
  createVectorPathNode,
} from '../src/core/document/factory';
import {
  applyPathfinderOperation,
  convertShapeToPathNode,
  createPolygonPathPoints,
  createStarPathPoints,
  flipPathNode,
  insertAnchorOnPathSegment,
  normalizePathNode,
  scalePathNodeGeometry,
  serializePathPointsToSvgD,
  simplifyFreehandToPathPoints,
  simplifyPathNode,
  smoothPathAnchors,
  splitPathAtLocalPoint,
  toggleAnchorPointType,
} from '../src/core/document/vector';
import { validateProject } from '../src/core/document/validation';
import type { DesignNode, FolioDocument, PathNode } from '../src/core/document/types';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { canvasToolRegistry } from '../src/engines/canvas/tools/registry';
import {
  COMPONENT_CANVAS_TOOL_GROUPS,
  MAIN_CANVAS_TOOL_GROUPS,
  findStudioToolByShortcut,
  isToolAvailableInWorkspace,
} from '../src/engines/canvas/tools/studioRegistry';
import { getStudioTool, studioToolRegistry } from './support/studioToolRegistry';
import {
  DEFAULT_CANVAS_TOOL_OPTIONS,
  isCanvasToolSessionOwnedByTool,
  type CanvasToolContext,
  type CanvasToolPointerInput,
} from '../src/engines/canvas/tools/types';
import {
  applyMatrixToPoint,
  computeNodeWorldMatrix,
  transformBoxToWorldAABB,
} from '../src/core/transform';
import { getBounds } from '../src/engines/canvas/geometry';

function makeDoc(nodes: DesignNode[]): FolioDocument {
  return {
    id: 'doc-vector-test',
    name: 'Vector Test Artboard',
    width: 800,
    height: 600,
    background: '#ffffff',
    nodes,
  };
}

function makePointer(overrides: Partial<CanvasToolPointerInput> = {}): CanvasToolPointerInput {
  const point = overrides.point ?? { x: 100, y: 100 };
  return {
    pointerId: 1,
    button: 0,
    point,
    clientX: overrides.clientX ?? point.x,
    clientY: overrides.clientY ?? point.y,
    viewportAnchor: { x: 0, y: 0 },
    targetNodeId: null,
    resizeHandle: null,
    rotateHandle: false,
    anchorHit: null,
    detail: 1,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
    // Model the same screen-coordinate movement as the world-coordinate movement
    // unless a test explicitly supplies a different viewport mapping.
    clientX: overrides.clientX ?? point.x,
    clientY: overrides.clientY ?? point.y,
  };
}

function makeContext(
  nodes: DesignNode[],
  selectedIds: string[] = [],
  overrides: Partial<CanvasToolContext> = {},
): CanvasToolContext {
  const doc = makeDoc(nodes);
  const selectedNodes = nodes.filter((node) => selectedIds.includes(node.id));
  return {
    document: doc,
    canvasNodes: nodes,
    selectableNodes: nodes,
    otherNodes: nodes,
    selectedNodeIds: selectedIds,
    selectedNodes,
    selectionBounds: getBounds(selectedNodes),
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 800,
    session: null,
    toolOptions: DEFAULT_CANVAS_TOOL_OPTIONS,
    workspace: 'component',
    ...overrides,
  };
}

describe('Core Vector Math & Illustrator Pathfinder Engine', () => {
  it('serializes straight, cubic Bezier, and compound subpaths into valid SVG d strings', () => {
    const d = serializePathPointsToSvgD(
      [
        { id: 'a', x: 0, y: 0, pointType: 'corner', handleOut: { x: 30, y: 0 } },
        { id: 'b', x: 100, y: 50, pointType: 'smooth', handleIn: { x: 70, y: 50 } },
      ],
      false,
    );
    expect(d).toBe('M 0 0 C 30 0 70 50 100 50');

    const closedD = serializePathPointsToSvgD(createPolygonPathPoints(100, 100, 4), true);
    expect(closedD.startsWith('M ')).toBe(true);
    expect(closedD.endsWith(' Z')).toBe(true);
  });

  it('generates polygon and star path nodes with normalized bounding geometry', () => {
    const poly = createPolygonNode(20, 30, 120, 120, 6);
    expect(poly.type).toBe('path');
    expect(poly.closed).toBe(true);
    expect(poly.points).toHaveLength(6);
    expect(poly.width).toBeGreaterThan(0);

    const star = createStarNode(40, 50, 140, 140, 5, 0.45);
    expect(star.type).toBe('path');
    expect(star.points).toHaveLength(10);
    expect(star.closed).toBe(true);

    const pts = createStarPathPoints(100, 100, 7, 0.4);
    expect(pts).toHaveLength(14);
  });

  it('scales PathNode anchors and handles cleanly without drift', () => {
    const original = createPolygonNode(10, 20, 100, 100, 5);
    const scaled = scalePathNodeGeometry(original, 50, 60, 200, 150);
    expect(scaled.x).toBe(50);
    expect(scaled.y).toBe(60);
    expect(scaled.width).toBe(200);
    expect(scaled.height).toBe(150);
    expect(Math.max(...scaled.points.map((p) => p.x))).toBeCloseTo(200, 1);
  });

  it('converts rectangles, rounded rectangles, and ellipses into cubic Bezier paths', () => {
    const rectNode: DesignNode = {
      id: 'r1',
      type: 'rect',
      name: 'Card',
      x: 50,
      y: 60,
      width: 160,
      height: 100,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#8B7CF6', stroke: '#20212A', strokeWidth: 2, radius: 16 },
    };
    const fromRect = convertShapeToPathNode(rectNode);
    expect(fromRect).not.toBeNull();
    expect(fromRect!.type).toBe('path');
    expect(fromRect!.closed).toBe(true);
    expect(fromRect!.points.length).toBeGreaterThanOrEqual(8);
    expect(fromRect!.points.some((p) => p.handleIn || p.handleOut)).toBe(true);

    const ellipseNode: DesignNode = {
      id: 'e1',
      type: 'ellipse',
      name: 'Badge',
      x: 10,
      y: 10,
      width: 80,
      height: 80,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#4E9AF1', stroke: '#00000000', strokeWidth: 0 },
    };
    const fromEllipse = convertShapeToPathNode(ellipseNode);
    expect(fromEllipse).not.toBeNull();
    expect(fromEllipse!.points).toHaveLength(4);
    expect(fromEllipse!.points.every((p) => p.pointType === 'symmetric')).toBe(true);
  });

  it('supports anchor insertion, corner/smooth toggling, smoothing, simplifying, flipping, and scissors splitting', () => {
    const line = createLineNode(0, 0, 200, 0);
    const inserted = insertAnchorOnPathSegment(line, 0, 0.5);
    expect(inserted.node.points).toHaveLength(3);

    const smoothedCorner = toggleAnchorPointType(inserted.node, 1);
    expect(smoothedCorner.points[1].pointType).toBe('symmetric');
    expect(smoothedCorner.points[1].handleIn).toBeDefined();
    expect(smoothedCorner.points[1].handleOut).toBeDefined();

    let splitSeq = 0;
    const nextSplitId = () => `split-${++splitSeq}`;
    const splitOpen = splitPathAtLocalPoint(inserted.node, { x: 100, y: 0 }, nextSplitId);
    expect(splitOpen).not.toBeNull();
    expect(splitOpen!.length).toBe(2);

    const poly = createPolygonNode(0, 0, 100, 100, 4);
    const splitClosed = splitPathAtLocalPoint(poly, { x: 50, y: 0 }, nextSplitId);
    expect(splitClosed).not.toBeNull();
    expect(splitClosed!.length).toBe(1);
    expect(splitClosed![0].closed).toBe(false);

    const densePoints = Array.from({ length: 24 }, (_, idx) => ({
      x: idx * 8,
      y: Math.sin(idx * 0.25) * 28 + (idx % 2 === 0 ? 1 : -1),
    }));
    const freehand = simplifyFreehandToPathPoints(densePoints, 3.5);
    expect(freehand.points.length).toBeLessThan(densePoints.length);
    const freehandNode = createVectorPathNode(freehand.points, { closed: false });
    const brushed = smoothPathAnchors(freehandNode, [{ x: 60, y: 0 }, { x: 120, y: 0 }], 60);
    expect(brushed.points.length).toBe(freehandNode.points.length);
    const simplified = simplifyPathNode(freehandNode, 4);
    expect(simplified.points.length).toBeLessThanOrEqual(freehandNode.points.length);

    const flipped = flipPathNode(poly, 'horizontal');
    expect(flipped.width).toBeCloseTo(poly.width, 1);
  });

  it('executes Adobe Illustrator Pathfinder boolean operations (Unite, Subtract, Intersect, Exclude)', () => {
    const rectA: DesignNode = {
      id: 'a',
      type: 'rect',
      name: 'Base',
      x: 100,
      y: 100,
      width: 120,
      height: 120,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#8B7CF6', stroke: '#00000000', strokeWidth: 0, radius: 0 },
    };
    const rectB: DesignNode = {
      id: 'b',
      type: 'rect',
      name: 'Cut',
      x: 160,
      y: 140,
      width: 120,
      height: 120,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      style: { fill: '#E59A4C', stroke: '#00000000', strokeWidth: 0, radius: 0 },
    };

    const united = applyPathfinderOperation([rectA, rectB], 'unite', 'pf-unite');
    expect(united).not.toBeNull();
    expect(united!.type).toBe('path');
    expect(united!.width).toBeCloseTo(180, 0);
    expect(united!.height).toBeCloseTo(160, 0);

    const subtracted = applyPathfinderOperation([rectA, rectB], 'subtract', 'pf-subtract');
    expect(subtracted).not.toBeNull();
    expect(subtracted!.points.length).toBeGreaterThanOrEqual(4);

    const intersected = applyPathfinderOperation([rectA, rectB], 'intersect', 'pf-intersect');
    expect(intersected).not.toBeNull();
    expect(intersected!.x).toBeCloseTo(160, 0);
    expect(intersected!.y).toBeCloseTo(140, 0);
    expect(intersected!.width).toBeCloseTo(60, 0);
    expect(intersected!.height).toBeCloseTo(80, 0);

    const excluded = applyPathfinderOperation([rectA, rectB], 'exclude', 'pf-exclude');
    expect(excluded).not.toBeNull();
    expect(excluded!.style.fillRule).toBe('evenodd');
  });
});

describe('Studio Tool Registry & Workspace Scoping', () => {
  it('preserves Wave 1 canvasToolRegistry intact while exposing 30 design tools + 10 animation tools in studioToolRegistry', () => {
    expect(canvasToolRegistry.list().map((t) => t.id)).toEqual([
      'select',
      'direct-selection',
      'lasso-selection',
      'magic-wand',
      'hand',
      'scrubby-zoom',
    ]);
    const studioTools = studioToolRegistry.list();
    const designTools = studioTools.filter((t) => !t.id.startsWith('bone-'));
    const animationTools = studioTools.filter((t) => t.id.startsWith('bone-'));
    expect(designTools.length).toBe(30);
    expect(animationTools.length).toBe(10);
    expect(studioTools.length).toBe(40);
    expect(new Set(studioTools.map((t) => t.id)).size).toBe(40);
  });

  it('scopes layout tools to Main Canvas while shared vector craft tools work in both canvases', () => {
    expect(MAIN_CANVAS_TOOL_GROUPS.map((g) => g.id)).toEqual([
      'selection',
      'layout',
      'shapes',
      'vector',
      'type',
      'inspect',
      'navigation',
    ]);
    expect(COMPONENT_CANVAS_TOOL_GROUPS.map((g) => g.id)).toEqual([
      'selection',
      'vector',
      'shapes',
      'transform',
      'type',
      'inspect',
      'navigation',
    ]);

    expect(isToolAvailableInWorkspace('section', 'main')).toBe(true);
    expect(isToolAvailableInWorkspace('section', 'component')).toBe(false);
    expect(isToolAvailableInWorkspace('curvature', 'component')).toBe(true);
    expect(isToolAvailableInWorkspace('curvature', 'main')).toBe(true);
    expect(MAIN_CANVAS_TOOL_GROUPS.find((group) => group.id === 'vector')?.tools).toContain('curvature');
    expect(isToolAvailableInWorkspace('scissors', 'component')).toBe(true);
    expect(isToolAvailableInWorkspace('smooth', 'component')).toBe(true);
    expect(isToolAvailableInWorkspace('anchor-point', 'component')).toBe(true);
    expect(isToolAvailableInWorkspace('rotate', 'component')).toBe(true);
    expect(isToolAvailableInWorkspace('shape-builder', 'main')).toBe(true);
    expect(isToolAvailableInWorkspace('shape-builder', 'component')).toBe(true);

    expect(findStudioToolByShortcut('f', false, 'main')).toBe('frame');
    expect(findStudioToolByShortcut('s', true, 'main')).toBe('section');
    expect(findStudioToolByShortcut('m', true, 'main')).toBe('shape-builder');
    expect(findStudioToolByShortcut('m', true, 'component')).toBe('shape-builder');
    expect(findStudioToolByShortcut('u', false, 'component')).toBe('curvature');
    expect(findStudioToolByShortcut('u', false, 'main')).toBe('curvature');
    expect(findStudioToolByShortcut('c', false, 'component')).toBe('scissors');
    expect(findStudioToolByShortcut('c', true, 'component')).toBe('anchor-point');
    expect(findStudioToolByShortcut('r', true, 'component')).toBe('rotate');
  });
});

describe('Interactive Figma & Illustrator Tool Handlers', () => {
  it('draws Frame, Star, and Arrow nodes with live previews', () => {
    const frameTool = getStudioTool('frame');
    const down = frameTool.onPointerDown(makePointer({ point: { x: 40, y: 50 } }), makeContext([]));
    const move = frameTool.onPointerMove(
      makePointer({ point: { x: 340, y: 250 } }),
      makeContext([], [], { session: down.session ?? null }),
    );
    const preview = frameTool.renderOverlay(makeContext([], [], { session: move.session ?? null }));
    expect(preview?.kind).toBe('draw-preview');
    const up = frameTool.onPointerUp(
      makePointer({ point: { x: 340, y: 250 } }),
      makeContext([], [], { session: move.session ?? null }),
    );
    expect(up.createNodes).toHaveLength(1);
    expect(up.createNodes![0].type).toBe('frame');
    expect(up.createNodes![0].width).toBe(300);
    expect(up.createNodes![0].height).toBe(200);

    const arrowTool = getStudioTool('draw-arrow');
    const aDown = arrowTool.onPointerDown(makePointer({ point: { x: 10, y: 20 } }), makeContext([]));
    const aUp = arrowTool.onPointerUp(
      makePointer({ point: { x: 150, y: 20 } }),
      makeContext([], [], { session: aDown.session ?? null }),
    );
    expect(aUp.createNodes![0].type).toBe('path');
    expect((aUp.createNodes![0] as PathNode).style.arrowEnd).toBe(true);
  });

  it('draws closed and open cubic Bezier vector paths with Pen (P) and Curvature (U)', () => {
    const pen = getStudioTool('pen');
    let session = pen.onPointerDown(makePointer({ point: { x: 100, y: 100 } }), makeContext([])).session ?? null;
    session = pen.onPointerUp(makePointer({ point: { x: 100, y: 100 } }), makeContext([], [], { session })).session ?? null;
    session = pen.onPointerDown(makePointer({ point: { x: 220, y: 100 } }), makeContext([], [], { session })).session ?? null;
    session = pen.onPointerMove(makePointer({ point: { x: 250, y: 120 } }), makeContext([], [], { session })).session ?? null;
    session = pen.onPointerUp(makePointer({ point: { x: 250, y: 120 } }), makeContext([], [], { session })).session ?? null;
    session = pen.onPointerDown(makePointer({ point: { x: 160, y: 220 } }), makeContext([], [], { session })).session ?? null;
    session = pen.onPointerUp(makePointer({ point: { x: 160, y: 220 } }), makeContext([], [], { session })).session ?? null;

    // Click origin anchor to close
    const closedResult = pen.onPointerDown(makePointer({ point: { x: 102, y: 102 } }), makeContext([], [], { session }));
    expect(closedResult.createNodes).toHaveLength(1);
    const path = closedResult.createNodes![0] as PathNode;
    expect(path.type).toBe('path');
    expect(path.closed).toBe(true);
    expect(path.points).toHaveLength(3);

    // Curvature tool creates smooth auto-curved path on Enter
    const curvature = getStudioTool('curvature');
    let cSess = curvature.onPointerDown(
      makePointer({ point: { x: 40, y: 40 } }),
      makeContext([], [], { workspace: 'main' }),
    ).session ?? null;
    cSess = curvature.onPointerDown(
      makePointer({ point: { x: 120, y: 20 } }),
      makeContext([], [], { workspace: 'main', session: cSess }),
    ).session ?? null;
    cSess = curvature.onPointerDown(
      makePointer({ point: { x: 200, y: 80 } }),
      makeContext([], [], { workspace: 'main', session: cSess }),
    ).session ?? null;
    const finished = curvature.onKeyDown(
      { key: 'Enter', code: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false, altKey: false },
      makeContext([], [], { workspace: 'main', session: cSess }),
    );
    expect(finished.createNodes).toHaveLength(1);
    expect((finished.createNodes![0] as PathNode).points.some((p) => p.handleIn || p.handleOut)).toBe(true);
  });

  it('moves vector anchors through the full nested Frame transform, including ancestor shear', () => {
    const outer = {
      ...createFrameNode(0),
      id: 'vector-outer',
      x: 80,
      y: 60,
      width: 620,
      height: 460,
      scaleX: 1.8,
      scaleY: 0.62,
    };
    const inner = {
      ...createFrameNode(0),
      id: 'vector-inner',
      parentId: outer.id,
      x: 70,
      y: 45,
      width: 420,
      height: 320,
      rotation: 31,
    };
    const path = {
      ...createPolygonNode(35, 28, 120, 90, 4),
      id: 'transformed-anchor-path',
      parentId: inner.id,
    };
    const nodes = [outer, inner, path] as DesignNode[];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const world = computeNodeWorldMatrix(path, nodeById);
    const anchor = path.points[0];
    const start = applyMatrixToPoint(world, {
      x: path.x + anchor.x,
      y: path.y + anchor.y,
    });
    const delta = { x: 27, y: -16 };
    const direct = getStudioTool('direct-selection');
    const down = direct.onPointerDown(
      makePointer({
        point: start,
        anchorHit: { nodeId: path.id, pointIndex: 0, part: 'anchor' },
      }),
      makeContext(nodes, [path.id]),
    );
    const moved = direct.onPointerMove(
      makePointer({ point: { x: start.x + delta.x, y: start.y + delta.y } }),
      makeContext(nodes, [path.id], { session: down.session ?? null }),
    );
    const preview = moved.previewNodes?.[0] as PathNode | undefined;
    expect(preview).toBeDefined();

    const afterNodes = [outer, inner, preview!] as DesignNode[];
    const afterWorld = computeNodeWorldMatrix(preview!, new Map(afterNodes.map((node) => [node.id, node])));
    const movedAnchor = preview!.points[0];
    const movedWorld = applyMatrixToPoint(afterWorld, {
      x: preview!.x + movedAnchor.x,
      y: preview!.y + movedAnchor.y,
    });
    expect(movedWorld.x).toBeCloseTo(start.x + delta.x, 2);
    expect(movedWorld.y).toBeCloseTo(start.y + delta.y, 2);

    const unchangedBefore = applyMatrixToPoint(world, {
      x: path.x + path.points[1].x,
      y: path.y + path.points[1].y,
    });
    const unchangedAfter = applyMatrixToPoint(afterWorld, {
      x: preview!.x + preview!.points[1].x,
      y: preview!.y + preview!.points[1].y,
    });
    expect(unchangedAfter.x).toBeCloseTo(unchangedBefore.x, 2);
    expect(unchangedAfter.y).toBeCloseTo(unchangedBefore.y, 2);
  });

  it('edits Bezier handles at the pointer location through nested rotated and scaled Frames', () => {
    const outer = {
      ...createFrameNode(0),
      id: 'bezier-outer',
      x: 40,
      y: 55,
      width: 600,
      height: 420,
      scaleX: 1.6,
      scaleY: 0.7,
    };
    const inner = {
      ...createFrameNode(0),
      id: 'bezier-inner',
      parentId: outer.id,
      x: 65,
      y: 45,
      width: 400,
      height: 300,
      rotation: -24,
    };
    const path: PathNode = {
      ...createPolygonNode(30, 35, 120, 90, 4),
      id: 'transformed-bezier-path',
      parentId: inner.id,
      closed: false,
      points: [
        { id: 'a', x: 12, y: 18, handleOut: { x: 42, y: 12 }, pointType: 'smooth' },
        { id: 'b', x: 108, y: 72, handleIn: { x: 78, y: 78 }, pointType: 'smooth' },
      ],
    };
    const nodes = [outer, inner, path] as DesignNode[];
    const world = computeNodeWorldMatrix(path, new Map(nodes.map((node) => [node.id, node])));
    const handle = path.points[0].handleOut!;
    const start = applyMatrixToPoint(world, {
      x: path.x + handle.x,
      y: path.y + handle.y,
    });
    const delta = { x: -19, y: 23 };
    const direct = getStudioTool('direct-selection');
    const down = direct.onPointerDown(
      makePointer({
        point: start,
        anchorHit: { nodeId: path.id, pointIndex: 0, part: 'handle-out' },
      }),
      makeContext(nodes, [path.id]),
    );
    const moved = direct.onPointerMove(
      makePointer({ point: { x: start.x + delta.x, y: start.y + delta.y } }),
      makeContext(nodes, [path.id], { session: down.session ?? null }),
    );
    const preview = moved.previewNodes?.[0] as PathNode | undefined;
    expect(preview).toBeDefined();
    const afterWorld = computeNodeWorldMatrix(
      preview!,
      new Map([outer, inner, preview!].map((node) => [node.id, node])),
    );
    const movedHandle = preview!.points[0].handleOut!;
    const movedWorld = applyMatrixToPoint(afterWorld, {
      x: preview!.x + movedHandle.x,
      y: preview!.y + movedHandle.y,
    });
    expect(movedWorld.x).toBeCloseTo(start.x + delta.x, 1);
    expect(movedWorld.y).toBeCloseTo(start.y + delta.y, 1);
  });

  it('maps all shape and vector smart handles through the complete ancestor transform', () => {
    const outer = {
      ...createFrameNode(0),
      id: 'smart-outer',
      x: 40,
      y: 30,
      width: 700,
      height: 500,
      scaleX: 1.7,
      scaleY: 0.6,
    };
    const inner = {
      ...createFrameNode(0),
      id: 'smart-inner',
      parentId: outer.id,
      x: 50,
      y: 40,
      width: 560,
      height: 390,
      rotation: 28,
    };
    const rect = {
      ...createRectNode(0),
      id: 'smart-radius-rect',
      parentId: inner.id,
      x: 20,
      y: 25,
      width: 100,
      height: 80,
    };
    const path = {
      ...createPolygonNode(150, 25, 100, 100, 4),
      id: 'smart-path-corner',
      parentId: inner.id,
    };
    const star = {
      ...createStarNode(320, 25, 100, 100, 5, 0.5),
      id: 'smart-star',
      parentId: inner.id,
    };
    const nodes = [outer, inner, rect, path, star] as DesignNode[];
    const direct = getStudioTool('direct-selection');

    const rectWorld = computeNodeWorldMatrix(rect, new Map(nodes.map((node) => [node.id, node])));
    const rectPointer = applyMatrixToPoint(rectWorld, {
      x: rect.x + rect.width - 10,
      y: rect.y + rect.height - 8,
    });
    const rectDown = direct.onPointerDown(
      makePointer({ point: rectPointer, smartHandleHit: { kind: 'corner-radius', nodeId: rect.id, corner: 'se' } }),
      makeContext(nodes, [rect.id]),
    );
    const rectMove = direct.onPointerMove(
      makePointer({ point: rectPointer }),
      makeContext(nodes, [rect.id], { session: rectDown.session ?? null }),
    );
    expect((rectMove.previewNodes?.[0] as typeof rect).style.radius).toBe(10);

    const pathPoint = path.points[0];
    const pathWorld = computeNodeWorldMatrix(path, new Map(nodes.map((node) => [node.id, node])));
    const pathPointer = applyMatrixToPoint(pathWorld, {
      x: path.x + pathPoint.x + 13,
      y: path.y + pathPoint.y,
    });
    const pathDown = direct.onPointerDown(
      makePointer({ point: pathPointer, smartHandleHit: { kind: 'path-corner-radius', nodeId: path.id, pointIndex: 0 } }),
      makeContext(nodes, [path.id]),
    );
    const pathMove = direct.onPointerMove(
      makePointer({ point: pathPointer }),
      makeContext(nodes, [path.id], { session: pathDown.session ?? null }),
    );
    expect((pathMove.previewNodes?.[0] as PathNode).points[0].cornerRadius).toBe(13);

    const starWorld = computeNodeWorldMatrix(star, new Map(nodes.map((node) => [node.id, node])));
    const starPointer = applyMatrixToPoint(starWorld, {
      x: star.x + star.width / 2 + star.width * 0.2,
      y: star.y + star.height / 2,
    });
    const starDown = direct.onPointerDown(
      makePointer({ point: starPointer, smartHandleHit: { kind: 'star-inner', nodeId: star.id } }),
      makeContext(nodes, [star.id]),
    );
    const starMove = direct.onPointerMove(
      makePointer({ point: starPointer }),
      makeContext(nodes, [star.id], { session: starDown.session ?? null }),
    );
    expect((starMove.previewNodes?.[0] as PathNode).shapeMeta?.kind).toBe('star');
    expect(((starMove.previewNodes?.[0] as PathNode).shapeMeta as { innerRatio: number }).innerRatio).toBeCloseTo(0.4, 2);
  });

  it('edits vector anchor points directly with Direct Selection (A) and scales proportionally with Scale (K)', () => {
    const poly = createPolygonNode(50, 50, 100, 100, 4);
    const direct = getStudioTool('direct-selection');
    const down = direct.onPointerDown(
      makePointer({
        point: { x: poly.x + poly.points[0].x, y: poly.y + poly.points[0].y },
        anchorHit: { nodeId: poly.id, pointIndex: 0, part: 'anchor' },
      }),
      makeContext([poly], [poly.id]),
    );
    const move = direct.onPointerMove(
      makePointer({ point: { x: poly.x + poly.points[0].x + 25, y: poly.y + poly.points[0].y - 10 } }),
      makeContext([poly], [poly.id], { session: down.session ?? null }),
    );
    const up = direct.onPointerUp(
      makePointer({ point: { x: poly.x + poly.points[0].x + 25, y: poly.y + poly.points[0].y - 10 } }),
      makeContext([poly], [poly.id], { session: move.session ?? null }),
    );
    expect(up.commitNodes).toHaveLength(1);
    expect(up.commitNodes![0].type).toBe('path');

    const scale = getStudioTool('scale');
    const sDown = scale.onPointerDown(
      makePointer({ point: { x: 150, y: 150 }, resizeHandle: 'se' }),
      makeContext([poly], [poly.id]),
    );
    const sMove = scale.onPointerMove(
      makePointer({ point: { x: 250, y: 250 } }),
      makeContext([poly], [poly.id], { session: sDown.session ?? null }),
    );
    const sUp = scale.onPointerUp(
      makePointer({ point: { x: 250, y: 250 } }),
      makeContext([poly], [poly.id], { session: sMove.session ?? null }),
    );
    expect(sUp.commitNodes).toHaveLength(1);
    const scaledPoly = sUp.commitNodes![0];
    expect(scaledPoly.scaleX ?? 1).toBeGreaterThan(1);
    expect(scaledPoly.scaleY ?? 1).toBeCloseTo(scaledPoly.scaleX ?? 1, 3);
    const scaledPolyWorld = transformBoxToWorldAABB(
      scaledPoly,
      computeNodeWorldMatrix(scaledPoly, new Map([[scaledPoly.id, scaledPoly]])),
    );
    expect(scaledPolyWorld.width).toBeGreaterThan(poly.width);
    expect(scaledPolyWorld.height).toBeGreaterThan(poly.height);
  });

  it('samples colors with Eyedropper (I), measures with Measure (M), and rotates with Rotate (Shift+R)', () => {
    const frame = createFrameNode(100, 100, 200, 150);
    const eyedropper = getStudioTool('eyedropper');
    const sampled = eyedropper.onPointerDown(
      makePointer({ targetNodeId: frame.id, point: { x: 120, y: 120 } }),
      makeContext([frame]),
    );
    expect(sampled.sampledColor?.color).toBe(frame.style.fill);

    const measure = getStudioTool('measure');
    const mDown = measure.onPointerDown(makePointer({ point: { x: 100, y: 100 } }), makeContext([frame]));
    const mMove = measure.onPointerMove(
      makePointer({ point: { x: 200, y: 100 } }),
      makeContext([frame], [], { session: mDown.session ?? null }),
    );
    const mOverlay = measure.renderOverlay(makeContext([frame], [], { session: mMove.session ?? null }));
    expect(mOverlay?.kind).toBe('measure');
    if (mOverlay?.kind === 'measure') {
      expect(mOverlay.distance).toBe(100);
      expect(mOverlay.dx).toBe(100);
    }

    const rotate = getStudioTool('rotate');
    const rDown = rotate.onPointerDown(makePointer({ point: { x: 300, y: 175 } }), makeContext([frame], [frame.id]));
    const rMove = rotate.onPointerMove(
      makePointer({ point: { x: 200, y: 275 }, shiftKey: true }),
      makeContext([frame], [frame.id], { session: rDown.session ?? null }),
    );
    const rUp = rotate.onPointerUp(
      makePointer({ point: { x: 200, y: 275 }, shiftKey: true }),
      makeContext([frame], [frame.id], { session: rMove.session ?? null }),
    );
    expect(rUp.commitNodes).toHaveLength(1);
    expect(rUp.commitNodes![0].rotation % 15).toBe(0);
  });
});

describe('Document Validation & Native Command v1 Compatibility for Frame & Path Nodes', () => {
  it('validates FrameNode and PathNode in .flop v2 project schemas and executes cleanly through MainCanvasCommandClient', () => {
    const project = createInitialProject();
    const frame = createFrameNode(40, 40, 320, 220);
    const star = normalizePathNode(createStarNode(80, 80, 120, 120, 5, 0.44));

    const store = createCanonicalEditorStore(createEditorState(project));
    const client = createMainCanvasCommandClient(store);

    const createResult = client.createNodes([frame, star], 'Create Frame and Star');
    expect(createResult.status).toBe('applied');

    const snapshotProject = store.getSnapshot().editorState.project;
    expect(validateProject(snapshotProject).ok).toBe(true);

    const scaledStar = scalePathNodeGeometry(star, 90, 90, 180, 180);
    const transformResult = client.transformNodes([scaledStar], 'Scale star path');
    expect(transformResult.status).toBe('applied');

    const activeNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
    const savedStar = activeNodes.find((n) => n.id === star.id) as PathNode | undefined;
    expect(savedStar?.width).toBe(180);
  });
});


describe('Curvature Tool interaction and draft isolation', () => {
  const pen = getStudioTool('pen');
  const curvature = getStudioTool('curvature');
  const key = (value: string) => ({
    key: value,
    code: value === ' ' ? 'Space' : value,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
  });

  function addCurvaturePoint(
    session: CanvasToolContext['session'],
    point: { x: number; y: number },
    overrides: Partial<CanvasToolPointerInput> = {},
    workspace: 'main' | 'component' = 'main',
  ) {
    return curvature.onPointerDown(
      makePointer({ point, ...overrides }),
      makeContext([], [], { workspace, session }),
    );
  }

  it('keeps Alt-clicked anchors sharp while neighboring anchors remain smooth', () => {
    let session = addCurvaturePoint(null, { x: 10, y: 10 }).session ?? null;
    session = addCurvaturePoint(session, { x: 90, y: 20 }, { altKey: true }).session ?? null;
    session = addCurvaturePoint(session, { x: 150, y: 100 }).session ?? null;

    expect(session?.kind).toBe('pen-draft');
    if (!session || session.kind !== 'pen-draft' || session.mode !== 'curvature') {
      throw new Error('Expected an active Curvature draft.');
    }
    expect(session.rawCurvaturePoints?.[1]).toMatchObject({ x: 90, y: 20, corner: true });
    expect(session.points[1].pointType).toBe('corner');
    expect(session.points[1].handleIn).toBeUndefined();
    expect(session.points[1].handleOut).toBeUndefined();
    expect(session.points[2].pointType).toBe('smooth');
  });

  it('snaps clicked points to the nearest 45-degree ray from the previous point', () => {
    let session = addCurvaturePoint(null, { x: 10, y: 10 }).session ?? null;
    const rawTarget = { x: 50, y: 20 };
    const transition = addCurvaturePoint(session, rawTarget, { shiftKey: true });
    session = transition.session ?? null;

    expect(session?.kind).toBe('pen-draft');
    if (!session || session.kind !== 'pen-draft' || session.mode !== 'curvature') {
      throw new Error('Expected an active Curvature draft.');
    }
    const distance = Math.hypot(rawTarget.x - 10, rawTarget.y - 10);
    const angle = Math.round(Math.atan2(10, 40) / (Math.PI / 4)) * (Math.PI / 4);
    expect(session.rawCurvaturePoints?.[1]?.x).toBeCloseTo(Math.round((10 + Math.cos(angle) * distance) * 100) / 100, 2);
    expect(session.rawCurvaturePoints?.[1]?.y).toBeCloseTo(Math.round((10 + Math.sin(angle) * distance) * 100) / 100, 2);
  });

  it('updates live previewPoints to the current pointer target, including Shift snapping', () => {
    let session = addCurvaturePoint(null, { x: 20, y: 20 }, {}, 'component').session ?? null;
    session = addCurvaturePoint(session, { x: 80, y: 20 }, {}, 'component').session ?? null;
    const move = curvature.onPointerMove(
      makePointer({ point: { x: 110, y: 50 }, shiftKey: true }),
      makeContext([], [], { workspace: 'component', session }),
    );
    const nextSession = move.session ?? null;
    const overlay = curvature.renderOverlay(
      makeContext([], [], { workspace: 'component', session: nextSession }),
    );

    expect(overlay?.kind).toBe('pen-draft');
    if (!overlay || overlay.kind !== 'pen-draft') throw new Error('Expected a Curvature preview overlay.');
    expect(overlay.previewPoints).toBeDefined();
    const previewTarget = overlay.previewPoints?.[overlay.previewPoints.length - 1];
    expect(previewTarget?.x).toBeCloseTo(110, 0);
    expect(previewTarget?.y).toBeCloseTo(50, 0);
    expect(overlay.cursor).toEqual({ x: 110, y: 50 });
  });

  it('closes a Curvature path with closed Bezier geometry and the configured fill', () => {
    let session = addCurvaturePoint(null, { x: 20, y: 20 }).session ?? null;
    session = addCurvaturePoint(session, { x: 120, y: 20 }).session ?? null;
    session = addCurvaturePoint(session, { x: 90, y: 120 }).session ?? null;
    const previewMove = curvature.onPointerMove(
      makePointer({ point: { x: 21, y: 21 } }),
      makeContext([], [], { workspace: 'main', session }),
    );
    session = previewMove.session ?? null;
    const overlay = curvature.renderOverlay(makeContext([], [], { workspace: 'main', session }));
    expect(overlay?.kind).toBe('pen-draft');
    if (!overlay || overlay.kind !== 'pen-draft') throw new Error('Expected a closing preview.');
    expect(overlay.closedPreview).toBe(true);
    expect(overlay.previewPoints?.length).toBe(3);

    const closed = addCurvaturePoint(session, { x: 21, y: 21 });
    expect(closed.createNodes).toHaveLength(1);
    const path = closed.createNodes?.[0] as PathNode;
    expect(path.pathKind).toBe('curvature');
    expect(path.closed).toBe(true);
    expect(path.points).toHaveLength(3);
    expect(path.style.fill).toBe(DEFAULT_CANVAS_TOOL_OPTIONS.fillColor);
    expect(path.points.some((point) => point.handleIn || point.handleOut)).toBe(true);
    expect(serializePathPointsToSvgD(path.points, path.closed)).toMatch(/Z$/);
  });

  it('commits a double-clicked open path without appending the double-click target', () => {
    let session = addCurvaturePoint(null, { x: 15, y: 15 }).session ?? null;
    session = addCurvaturePoint(session, { x: 75, y: 35 }).session ?? null;
    const committed = addCurvaturePoint(
      session,
      { x: 140, y: 90 },
      { detail: 2 },
    );

    expect(committed.createNodes).toHaveLength(1);
    const path = committed.createNodes?.[0] as PathNode;
    expect(path.pathKind).toBe('curvature');
    expect(path.closed).toBe(false);
    expect(path.points).toHaveLength(2);
    expect(path.points.some((point) => point.x === 140 && point.y === 90)).toBe(false);
    expect(path.style.fill).toBe('none');
  });

  it.each(['Backspace', 'Delete'])('removes exactly one last Curvature point with %s', (pressedKey) => {
    let session = addCurvaturePoint(null, { x: 10, y: 10 }).session ?? null;
    session = addCurvaturePoint(session, { x: 70, y: 20 }).session ?? null;
    session = addCurvaturePoint(session, { x: 120, y: 90 }).session ?? null;
    const transition = curvature.onKeyDown(key(pressedKey), makeContext([], [], { session }));
    const reduced = transition.session;

    expect(reduced?.kind).toBe('pen-draft');
    if (!reduced || reduced.kind !== 'pen-draft' || reduced.mode !== 'curvature') {
      throw new Error('Expected Curvature to keep its reduced draft.');
    }
    expect(reduced.rawCurvaturePoints).toHaveLength(2);
    expect(reduced.rawCurvaturePoints?.[1]).toMatchObject({ x: 70, y: 20 });
    expect(reduced.points).toHaveLength(2);
    expect(transition.preventDefault).toBe(true);
  });

  it('clears only its own Curvature draft on Escape and pointercancel', () => {
    let session = addCurvaturePoint(null, { x: 10, y: 10 }).session ?? null;
    session = addCurvaturePoint(session, { x: 70, y: 20 }).session ?? null;
    const context = makeContext([], [], { session });
    const escape = curvature.onKeyDown(key('Escape'), context);
    const cancel = curvature.onPointerCancel(makePointer(), context);

    expect(escape.session).toBeNull();
    expect(escape.previewNodes).toBeNull();
    expect(escape.previewCreateNodes).toBeNull();
    expect(cancel.session).toBeNull();
    expect(cancel.previewNodes).toBeNull();
    expect(cancel.previewCreateNodes).toBeNull();
  });

  it('does not replace, mutate, finalize, or cancel a Pen draft from Curvature', () => {
    const penSession = pen.onPointerDown(
      makePointer({ point: { x: 12, y: 18 } }),
      makeContext([]),
    ).session ?? null;
    const foreignContext = makeContext([], [], { session: penSession });

    expect(curvature.onPointerDown(makePointer({ point: { x: 80, y: 90 } }), foreignContext)).toEqual({});
    expect(curvature.onPointerMove(makePointer({ point: { x: 80, y: 90 } }), foreignContext)).toEqual({});
    expect(curvature.onPointerCancel(makePointer(), foreignContext)).toEqual({});
    expect(curvature.onKeyDown(key('Enter'), foreignContext)).toEqual({});
    expect(curvature.onKeyDown(key('Escape'), foreignContext)).toEqual({});
    expect(curvature.onKeyDown(key('Backspace'), foreignContext)).toEqual({});
    expect(curvature.onKeyDown(key('Delete'), foreignContext)).toEqual({});
    expect(curvature.renderOverlay(foreignContext)).toBeNull();
    expect(penSession?.kind).toBe('pen-draft');
    if (!penSession || penSession.kind !== 'pen-draft') throw new Error('Expected Pen draft.');
    expect(penSession.mode).toBe('pen');
    expect(penSession.points).toHaveLength(1);
    expect(isCanvasToolSessionOwnedByTool(penSession, 'pen')).toBe(true);
    expect(isCanvasToolSessionOwnedByTool(penSession, 'curvature')).toBe(false);
  });

  it('does not replace, mutate, finalize, or cancel a Curvature draft from Pen', () => {
    const curvatureSession = addCurvaturePoint(null, { x: 16, y: 22 }).session ?? null;
    const foreignContext = makeContext([], [], { session: curvatureSession });

    expect(pen.onPointerDown(makePointer({ point: { x: 90, y: 110 }, detail: 2 }), foreignContext)).toEqual({});
    expect(pen.onPointerMove(makePointer({ point: { x: 90, y: 110 } }), foreignContext)).toEqual({});
    expect(pen.onPointerUp(makePointer(), foreignContext)).toEqual({});
    expect(pen.onPointerCancel(makePointer(), foreignContext)).toEqual({});
    expect(pen.onKeyDown(key('Enter'), foreignContext)).toEqual({});
    expect(pen.onKeyDown(key('Escape'), foreignContext)).toEqual({});
    expect(pen.onKeyDown(key('Backspace'), foreignContext)).toEqual({});
    expect(pen.onKeyDown(key('Delete'), foreignContext)).toEqual({});
    expect(pen.renderOverlay(foreignContext)).toBeNull();
    expect(curvatureSession?.kind).toBe('pen-draft');
    if (!curvatureSession || curvatureSession.kind !== 'pen-draft') throw new Error('Expected Curvature draft.');
    expect(curvatureSession.mode).toBe('curvature');
    expect(curvatureSession.rawCurvaturePoints).toHaveLength(1);
    expect(isCanvasToolSessionOwnedByTool(curvatureSession, 'curvature')).toBe(true);
    expect(isCanvasToolSessionOwnedByTool(curvatureSession, 'pen')).toBe(false);
  });
});
