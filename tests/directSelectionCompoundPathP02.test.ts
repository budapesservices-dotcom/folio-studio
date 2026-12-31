import { describe, expect, it } from 'vitest';
import { createFrameNode, createInitialProject } from '../src/core/document/factory';
import { getActiveDocument } from '../src/core/document/project';
import { validateProject } from '../src/core/document/validation';
import type { AnchorRef, DesignNode, FrameNode, PathNode, VectorAnchorPoint } from '../src/core/document/types';
import {
  deleteAnchorByRef,
  findAnchorByRef,
  getPathContours,
  MAIN_CONTOUR_ID,
  normalizePathNode,
  serializePathPointsToSvgD,
} from '../src/core/document/vector';
import { applyMatrixToPoint, computeNodeWorldMatrix } from '../src/core/transform';
import {
  deriveActiveAnchorFromSelection,
  directSelectionTool,
  getNodeWorldToGeometryLocalMatrix,
} from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';

function pt(id: string, x: number, y: number, extra: Partial<VectorAnchorPoint> = {}): VectorAnchorPoint {
  return { id, x, y, pointType: 'corner', ...extra };
}

function createPathNode(
  x: number,
  y: number,
  width: number,
  height: number,
  points: VectorAnchorPoint[],
  closed: boolean,
): PathNode {
  return {
    id: 'path-fixture',
    type: 'path',
    name: 'Path',
    parentId: null,
    x,
    y,
    width,
    height,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points,
    closed,
    style: {
      fill: '#3366ff',
      stroke: '#111111',
      strokeWidth: 1,
    },
  };
}

function makeCompoundPath(withSubpathIds = true): PathNode {
  const base = createPathNode(
    100,
    100,
    200,
    200,
    [pt('m0', 0, 0), pt('m1', 200, 0), pt('m2', 200, 200), pt('m3', 0, 200)],
    true,
  );
  return {
    ...base,
    id: 'compound-path',
    style: { ...base.style, fillRule: 'evenodd' },
    subpaths: [
      {
        ...(withSubpathIds ? { id: 'hole-1' } : {}),
        closed: true,
        points: [pt('h1-0', 20, 20), pt('h1-1', 80, 20), pt('h1-2', 80, 80), pt('h1-3', 20, 80)],
      },
      {
        ...(withSubpathIds ? { id: 'hole-2' } : {}),
        closed: true,
        points: [
          pt('h2-0', 110, 110, {
            pointType: 'smooth',
            handleIn: { x: 100, y: 110 },
            handleOut: { x: 120, y: 110 },
          }),
          pt('h2-1', 170, 110),
          pt('h2-2', 170, 170),
          pt('h2-3', 110, 170),
        ],
      },
    ],
  };
}

function makeContext(
  nodes: DesignNode[],
  selectedNodeIds: string[],
  session: CanvasToolContext['session'] = null,
  selectedAnchors?: readonly AnchorRef[],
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
    session,
    staticNodeById: nodeById,
    selectedAnchors,
    activeAnchor: deriveActiveAnchorFromSelection(selectedAnchors, nodes),
    designTokens: project.designTokens,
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

function createSeededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function worldAnchorPos(node: PathNode, localPt: { x: number; y: number }, nodeById: ReadonlyMap<string, DesignNode>) {
  const m = computeNodeWorldMatrix(node, nodeById);
  return applyMatrixToPoint(m, { x: node.x + localPt.x, y: node.y + localPt.y });
}

describe('P0.2 Contour Adapter + Stable AnchorRef + Affine Normalization', () => {
  it('(a) dragging anchor and handle on 2nd subpath leaves outer contour, 1st subpath, and fillRule untouched', () => {
    const path = makeCompoundPath(true);
    const downCtx = makeContext([path], [path.id]);
    const down = directSelectionTool.onPointerDown(
      makePointer({ x: 210, y: 210 }, {
        anchorHit: { nodeId: path.id, contourId: 'hole-2', pointId: 'h2-0', pointIndex: 0, part: 'anchor' },
      }),
      downCtx,
    );
    expect(down.session?.kind).toBe('anchor-edit');
    expect(down.selectedAnchors).toEqual([{ nodeId: path.id, contourId: 'hole-2', pointId: 'h2-0' }]);

    const moved = directSelectionTool.onPointerMove(
      makePointer({ x: 225, y: 230 }),
      makeContext([path], [path.id], down.session ?? null, down.selectedAnchors),
    );
    const preview = moved.previewNodes?.[0] as PathNode;
    expect(preview.style.fillRule).toBe('evenodd');
    expect(preview.points).toEqual(path.points);
    expect(preview.subpaths?.[0]).toEqual(path.subpaths?.[0]);
    expect(preview.subpaths?.[1].points[0].x).toBeCloseTo(125, 2);
    expect(preview.subpaths?.[1].points[0].y).toBeCloseTo(130, 2);

    // Drag handle-out on 2nd subpath
    const handleDown = directSelectionTool.onPointerDown(
      makePointer({ x: 220, y: 210 }, {
        anchorHit: { nodeId: path.id, contourId: 'hole-2', pointId: 'h2-0', pointIndex: 0, part: 'handle-out' },
      }),
      downCtx,
    );
    const handleMove = directSelectionTool.onPointerMove(
      makePointer({ x: 240, y: 215 }),
      makeContext([path], [path.id], handleDown.session ?? null, handleDown.selectedAnchors),
    );
    const handlePreview = handleMove.previewNodes?.[0] as PathNode;
    expect(handlePreview.points).toEqual(path.points);
    expect(handlePreview.subpaths?.[0]).toEqual(path.subpaths?.[0]);
    expect(handlePreview.subpaths?.[1].points[0].handleOut).toEqual({ x: 140, y: 115 });
  });

  it('(b) deleting an anchor on 2nd subpath enforces per-contour minimum (closed >= 3, open >= 2) and keeps SVG valid', () => {
    const path = makeCompoundPath(true);
    // Delete 1 of 4 points on hole-2 -> succeeds (3 left)
    const afterOne = deleteAnchorByRef(path, { contourId: 'hole-2', pointId: 'h2-3' });
    expect(afterOne).not.toBeNull();
    expect(afterOne!.subpaths?.[1].points).toHaveLength(3);
    expect(afterOne!.points).toHaveLength(4);
    expect(afterOne!.subpaths?.[0].points).toHaveLength(4);

    // Attempt to delete another point on hole-2 (closed min = 3) -> blocked
    const afterTwo = deleteAnchorByRef(afterOne!, { contourId: 'hole-2', pointId: 'h2-2' });
    expect(afterTwo).toBeNull();

    // Open subpath minimum = 2
    const openSubpathPath: PathNode = {
      ...path,
      subpaths: [
        { id: 'open-1', closed: false, points: [pt('o0', 10, 10), pt('o1', 40, 40)] },
      ],
    };
    expect(deleteAnchorByRef(openSubpathPath, { contourId: 'open-1', pointId: 'o0' })).toBeNull();

    const d = serializePathPointsToSvgD(afterOne!.points, afterOne!.closed, afterOne!.subpaths);
    expect(d).toContain('M ');
    expect(d).toContain('Z');
  });

  it('(c) supports legacy .flop v2 subpaths without id via deterministic fallback subpath-0 / subpath-1', () => {
    const legacy = makeCompoundPath(false);
    const contours = getPathContours(legacy);
    expect(contours.map((c) => c.contourId)).toEqual([MAIN_CONTOUR_ID, 'subpath-0', 'subpath-1']);

    const found = findAnchorByRef(legacy, { contourId: 'subpath-1', pointId: 'h2-1' });
    expect(found).not.toBeNull();
    expect(found?.pointIndex).toBe(1);

    const deleted = deleteAnchorByRef(legacy, { contourId: 'subpath-1', pointId: 'h2-1' });
    expect(deleted).not.toBeNull();
    expect(deleted!.subpaths?.[1].points).toHaveLength(3);
    expect(deleted!.subpaths?.[1].id).toBeUndefined();
  });

  it('(d) selectedAnchors is single source of truth for activeAnchor and resets cleanly', () => {
    const path = makeCompoundPath(true);
    const ref: AnchorRef = { nodeId: path.id, contourId: 'hole-2', pointId: 'h2-2' };
    const derived = deriveActiveAnchorFromSelection([ref], [path]);
    expect(derived).toEqual({
      nodeId: path.id,
      contourId: 'hole-2',
      pointId: 'h2-2',
      pointIndex: 2,
    });
    expect(deriveActiveAnchorFromSelection([], [path])).toBeNull();
  });

  it('(e) near-zero determinant guard prevents NaN/Infinity when scaleX is 0 or 1e-12', () => {
    for (const badScale of [0, 1e-12]) {
      const singularPath: PathNode = {
        ...makeCompoundPath(true),
        scaleX: badScale,
      };
      const ctx = makeContext([singularPath], [singularPath.id]);
      expect(getNodeWorldToGeometryLocalMatrix(singularPath, ctx)).toBeNull();

      // Dragging anchor on singular node must safely no-op without NaN
      const down = directSelectionTool.onPointerDown(
        makePointer({ x: 100, y: 100 }, {
          anchorHit: { nodeId: singularPath.id, contourId: 'main', pointId: 'm0', pointIndex: 0, part: 'anchor' },
        }),
        ctx,
      );
      const move = directSelectionTool.onPointerMove(
        makePointer({ x: 140, y: 150 }),
        makeContext([singularPath], [singularPath.id], down.session ?? null),
      );
      expect(move.previewNodes).toBeUndefined();
    }
  });

  it('(f) .flop v2 validation & JSON round-trip succeeds for compound paths with and without subpath.id', () => {
    for (const withIds of [true, false]) {
      const project = createInitialProject();
      const path = makeCompoundPath(withIds);
      const nextProject = {
        ...project,
        pages: project.pages.map((p, idx) =>
          idx === 0 ? { ...p, document: { ...p.document, nodes: [path] } } : p,
        ),
      };
      const roundTripped = JSON.parse(JSON.stringify(nextProject));
      const validation = validateProject(roundTripped);
      expect(validation.ok).toBe(true);
    }
  });

  it('property-based zero-drift affine normalization across 60 randomized transforms (raw <= 1e-9, rounded bounded, 25x bounce-back stable)', () => {
    const rng = createSeededRng(20260402);
    const origins = ['center', 'top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;

    for (let i = 0; i < 60; i += 1) {
      const closed = i % 2 === 0;
      const useParent = i % 3 === 0;
      const parent: FrameNode | null = useParent
        ? {
            ...createFrameNode(rng() * 100 - 50, rng() * 100 - 50),
            id: `parent-${i}`,
            x: rng() * 100 - 50,
            y: rng() * 100 - 50,
            width: 300,
            height: 250,
            rotation: (rng() - 0.5) * 360,
            scaleX: (rng() > 0.5 ? 1 : -1) * (0.5 + rng() * 2),
            scaleY: (rng() > 0.5 ? 1 : -1) * (0.5 + rng() * 2),
          }
        : null;

      const scaleX = (rng() > 0.3 ? 1 : -1) * (0.4 + rng() * 2.2);
      const scaleY = (rng() > 0.3 ? 1 : -1) * (0.4 + rng() * 2.2);
      const useCustomPivot = rng() > 0.4;
      const node: PathNode = {
        ...createPathNode(
          rng() * 200 - 100,
          rng() * 200 - 100,
          120,
          90,
          [pt('p0', 0, 0), pt('p1', 120, 10), pt('p2', 110, 90), pt('p3', 10, 80)],
          closed,
        ),
        id: `rand-path-${i}`,
        parentId: parent ? parent.id : null,
        rotation: (rng() - 0.5) * 360,
        scaleX,
        scaleY,
        transformOrigin: origins[i % origins.length],
        ...(useCustomPivot ? { customPivot: { x: rng() * 1.4 - 0.2, y: rng() * 1.4 - 0.2 } } : {}),
      };

      // Move p0 in local space so bounds shift in both negative and positive directions
      const mutated: PathNode = {
        ...node,
        points: node.points.map((p, idx) =>
          idx === 0 ? { ...p, x: p.x + (rng() - 0.5) * 80, y: p.y + (rng() - 0.5) * 80 } : p,
        ),
      };

      const beforeMap = new Map<string, DesignNode>(parent ? [[parent.id, parent], [mutated.id, mutated]] : [[mutated.id, mutated]]);
      const unmovedBefore = mutated.points.slice(1).map((p) => worldAnchorPos(mutated, p, beforeMap));

      // 1. RAW (round: false) zero-drift <= 1e-9 + 1e-9 * max(|coord|, 1)
      const normalizedRaw = normalizePathNode(mutated, { round: false });
      const rawMap = new Map<string, DesignNode>(parent ? [[parent.id, parent], [normalizedRaw.id, normalizedRaw]] : [[normalizedRaw.id, normalizedRaw]]);
      normalizedRaw.points.slice(1).forEach((p, idx) => {
        const after = worldAnchorPos(normalizedRaw, p, rawMap);
        const before = unmovedBefore[idx];
        const tolX = 1e-9 + 1e-9 * Math.max(Math.abs(before.x), 1);
        const tolY = 1e-9 + 1e-9 * Math.max(Math.abs(before.y), 1);
        expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(tolX);
        expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(tolY);
      });

      // 2. Rounded production normalizePathNode stays within scaled roundCoord bound
      const normalizedRounded = normalizePathNode(mutated);
      const roundedMap = new Map<string, DesignNode>(parent ? [[parent.id, parent], [normalizedRounded.id, normalizedRounded]] : [[normalizedRounded.id, normalizedRounded]]);
      const parentScale = parent ? Math.max(Math.abs(parent.scaleX ?? 1), Math.abs(parent.scaleY ?? 1), 1) : 1;
      const scaleBound = Math.max(Math.abs(scaleX), Math.abs(scaleY), 1) * parentScale;
      const maxRoundErr = 0.08 * scaleBound;
      normalizedRounded.points.slice(1).forEach((p, idx) => {
        const after = worldAnchorPos(normalizedRounded, p, roundedMap);
        const before = unmovedBefore[idx];
        expect(Math.abs(after.x - before.x)).toBeLessThanOrEqual(maxRoundErr);
        expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(maxRoundErr);
      });
    }

    // 3. 25 repeated drag-normalize bounce-back iterations: no cumulative drift blow-up
    let current: PathNode = {
      ...createPathNode(80, 60, 120, 80, [pt('b0', 0, 0), pt('b1', 120, 0), pt('b2', 120, 80), pt('b3', 0, 80)], true),
      id: 'bounce-path',
      rotation: 37,
      scaleX: 1.6,
      scaleY: -0.8,
      customPivot: { x: 0.2, y: 0.85 },
    };
    const initialAnchor2 = worldAnchorPos(current, current.points[2], new Map([[current.id, current]]));
    for (let step = 0; step < 25; step += 1) {
      const sign = step % 2 === 0 ? 1 : -1;
      const moved: PathNode = {
        ...current,
        points: current.points.map((p, idx) => (idx === 0 ? { ...p, x: p.x + sign * 15, y: p.y - sign * 12 } : p)),
      };
      current = normalizePathNode(moved);
    }
    const finalAnchor2 = worldAnchorPos(current, current.points[2], new Map([[current.id, current]]));
    expect(Math.abs(finalAnchor2.x - initialAnchor2.x)).toBeLessThan(0.5);
    expect(Math.abs(finalAnchor2.y - initialAnchor2.y)).toBeLessThan(0.5);
  });
});
