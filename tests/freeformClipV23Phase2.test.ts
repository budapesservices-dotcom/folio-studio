import { describe, expect, it } from 'vitest';
import { createFrameNode, createInitialProject, createLineNode, createRectNode } from '../src/core/document/factory';
import { getEffectiveLayerStates } from '../src/core/document/layers';
import { getActiveDocument, getActivePage } from '../src/core/document/project';
import type { DesignNode, FolioDocument, FrameNode, NodeLayoutConfig } from '../src/core/document/types';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { createToolOperationExecutor } from '../src/app/toolOperationExecutor';
import { extractToolOperationsFromTransition } from '../src/core/tools/operationContract';
import { evaluateToolOperationBatch } from '../src/engines/canvas/geometryEngine';
import { selectTool } from '../src/engines/canvas/tools/select';
import { hitTestNodesAtPoint } from '../src/engines/canvas/hitTest';
import { resolveNodeEffectiveSvgTransform } from '../src/engines/canvas/transformUtils';
import type { CanvasToolContext, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';
import { applyAutoLayoutToNodes, computeAutoLayoutNodes } from '../src/engines/layout/autoLayout';
import { applyMatrixToPoint, computeNodeWorldMatrix, matrixToSvgAttribute } from '../src/core/transform';

const flex = (o: Partial<NodeLayoutConfig> = {}): NodeLayoutConfig => ({
  mode: 'flex',
  direction: 'row',
  wrap: 'nowrap',
  justifyContent: 'start',
  alignItems: 'start',
  gap: 16,
  padding: { top: 20, right: 20, bottom: 20, left: 20 },
  paddingMode: 'uniform',
  ...o,
});

const frame = (id: string, x: number, y: number, w: number, h: number, extra: Partial<FrameNode> = {}): FrameNode =>
  ({ ...createFrameNode(0), id, name: id, x, y, width: w, height: h, ...extra }) as FrameNode;

const rect = (id: string, parentId: string | null, w: number, h: number, extra: Record<string, unknown> = {}) =>
  ({ ...createRectNode(0), id, name: id, parentId, x: 0, y: 0, width: w, height: h, ...extra }) as DesignNode;

function pointer(point: { x: number; y: number }, extras: Partial<CanvasToolPointerInput> = {}): CanvasToolPointerInput {
  return {
    pointerId: 1, button: 0, point, clientX: point.x, clientY: point.y,
    viewportAnchor: { x: 0, y: 0 }, targetNodeId: null, resizeHandle: null, smartHandleHit: null,
    shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, detail: 1, ...extras,
  };
}

function toolContext(nodes: DesignNode[], patch: Partial<CanvasToolContext> = {}): CanvasToolContext {
  const document: FolioDocument = { ...getActiveDocument(createInitialProject()), nodes };
  return {
    document, canvasNodes: nodes, selectableNodes: nodes, otherNodes: nodes,
    selectedNodeIds: [], selectedNodes: [], selectionBounds: null,
    zoom: 1, pan: { x: 0, y: 0 }, viewportWidth: 1200, session: null, ...patch,
  };
}

function setup(nodes: DesignNode[]) {
  const project = createInitialProject('Phase2');
  getActivePage(project).document.nodes = computeAutoLayoutNodes(nodes);
  const store = createCanonicalEditorStore(createEditorState(project));
  const commandClient = createMainCanvasCommandClient(store);
  const executor = createToolOperationExecutor({
    workspace: 'main',
    commandClient,
    shell: { onSelectionChange: () => {}, onPanChange: () => {}, onZoomChange: () => {}, onNotice: () => {} },
  });
  const nodesNow = () => getActiveDocument(store.getSnapshot().editorState.project).nodes;

  /** Drags `id` from its center by world (dx, dy) through the real Select tool + Native Command pipeline. */
  const drag = (id: string, dx: number, dy: number) => {
    const before = nodesNow();
    const n = before.find((x) => x.id === id)!;
    const nodeById = new Map(before.map((node) => [node.id, node]));
    const worldMatrix = computeNodeWorldMatrix(n, nodeById);
    const start = applyMatrixToPoint(worldMatrix, {
      x: n.x + n.width / 2,
      y: n.y + n.height / 2,
    });
    const end = { x: start.x + dx, y: start.y + dy };
    const ctx = toolContext(before);
    const down = selectTool.onPointerDown(pointer(start, { targetNodeId: id }), ctx);
    const parent = n.parentId ? before.find((node) => node.id === n.parentId) : undefined;
    const isStackOrGridChild = parent?.layout?.mode === 'flex' || parent?.layout?.mode === 'grid';
    const moved = selectTool.onPointerMove(
      pointer(end, isStackOrGridChild ? { ctrlKey: true, altKey: true } : { ctrlKey: true }),
      { ...ctx, session: down.session ?? null },
    );
    const up = selectTool.onPointerUp(pointer(end), { ...ctx, session: moved.session ?? down.session ?? null });
    const doc = getActiveDocument(store.getSnapshot().editorState.project);
    const ops = extractToolOperationsFromTransition('select', 'main', up);
    const evalResult = evaluateToolOperationBatch(ops, { document: doc, selectedNodeIds: [] });
    if (evalResult.status === 'rejected') throw new Error(evalResult.rejected[0]?.reason);
    executor.executeBatch(evalResult.ready);
  };
  return { store, commandClient, nodesNow, drag };
}

describe('V2.3 Phase 2 — freeform visual drag inside Stack/Grid', () => {
  const build = () => [
    frame('stack', 0, 0, 600, 200, { layout: flex() } as Partial<FrameNode>),
    createLineNodeIn('line', 'stack'),
    rect('shape', 'stack', 80, 60),
    frame('inner', 0, 0, 90, 60) as DesignNode,
    rect('last', 'stack', 50, 50),
  ].map((n) => (n.id === 'inner' ? { ...n, parentId: 'stack' } : n)) as DesignNode[];

  function createLineNodeIn(id: string, parentId: string): DesignNode {
    return { ...createLineNode(0, 0, 70, 30), id, parentId, name: id } as DesignNode;
  }

  for (const id of ['line', 'shape', 'inner']) {
    it(`dragging "${id}" writes visualOffset only; slot, siblings, gap/padding preserved; survives re-layout; undo/redo`, () => {
      const t = setup(build());
      const before = t.nodesNow();
      t.drag(id, 30, 12);
      const after = t.nodesNow();
      const moved = after.find((n) => n.id === id)!;
      const was = before.find((n) => n.id === id)!;

      expect(moved.visualOffset).toEqual({ x: 30, y: 12 });
      expect([moved.x, moved.y, moved.width, moved.height]).toEqual([was.x, was.y, was.width, was.height]);
      expect(moved.layoutChild?.position).toBe(was.layoutChild?.position);
      for (const sib of before.filter((n) => n.id !== id)) {
        const now = after.find((n) => n.id === sib.id)!;
        expect([now.x, now.y, now.width, now.height]).toEqual([sib.x, sib.y, sib.width, sib.height]);
      }
      const container = after.find((n) => n.id === 'stack')!;
      expect(container.layout).toEqual(before.find((n) => n.id === 'stack')!.layout);
      expect(container.layout?.mode).toBe('flex');

      // Auto Layout re-evaluation never zeroes the offset nor changes the slot.
      for (const relaid of [computeAutoLayoutNodes(after), applyAutoLayoutToNodes(after)]) {
        const r = relaid.find((n) => n.id === id)!;
        expect(r.visualOffset).toEqual({ x: 30, y: 12 });
        expect([r.x, r.y]).toEqual([was.x, was.y]);
      }

      expect(t.commandClient.undo().status).toBe('applied');
      expect(t.nodesNow().find((n) => n.id === id)!.visualOffset).toBeUndefined();
      expect(t.commandClient.redo().status).toBe('applied');
      expect(t.nodesNow().find((n) => n.id === id)!.visualOffset).toEqual({ x: 30, y: 12 });
    });
  }

  it('under a scaled parent, world pointer delta converts through the inverse chain matrix', () => {
    const t = setup([
      frame('stack', 0, 0, 600, 200, { layout: flex(), scaleX: 2, scaleY: 0.5 } as Partial<FrameNode>),
      rect('a', 'stack', 80, 60),
      rect('b', 'stack', 80, 60),
    ]);
    t.drag('a', 40, 10);
    const a = t.nodesNow().find((n) => n.id === 'a')!;
    expect(a.visualOffset!.x).toBeCloseTo(20, 2); // 40 / scaleX(2)
    expect(a.visualOffset!.y).toBeCloseTo(20, 2); // 10 / scaleY(0.5)
  });
});


describe('P1 — direct freeform interaction inside regular Frames', () => {
  const freeform = {
    mode: 'none' as const,
    direction: 'row' as const,
    gap: 0,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
  };

  for (const id of ['line', 'shape']) {
    it(`drags a ${id} child in a regular clipped Frame through the Native Command pipeline`, () => {
      const parent = frame('freeform-frame', 0, 0, 500, 320, {
        clipContent: true,
        layout: freeform,
      });
      const line = {
        ...createLineNode(0, 0, 90, 30),
        id: 'line',
        name: 'Freeform Line',
        parentId: parent.id,
        x: 60,
        y: 70,
      } as DesignNode;
      const shape = rect('shape', parent.id, 80, 60, { x: 220, y: 90 });
      const sibling = rect('sibling', parent.id, 40, 30, { x: 360, y: 180 });
      const t = setup([parent, line, shape, sibling]);
      const before = t.nodesNow();
      const was = before.find((node) => node.id === id)!;

      t.drag(id, 32, 18);

      const after = t.nodesNow();
      const moved = after.find((node) => node.id === id)!;
      expect(moved.x).toBeCloseTo(was.x + 32, 2);
      expect(moved.y).toBeCloseTo(was.y + 18, 2);
      expect(moved.visualOffset).toBeUndefined();
      expect(after.find((node) => node.id === parent.id)).toEqual(before.find((node) => node.id === parent.id));
      expect(after.find((node) => node.id === sibling.id)).toEqual(before.find((node) => node.id === sibling.id));

      expect(t.commandClient.undo().status).toBe('applied');
      expect(t.nodesNow().find((node) => node.id === id)).toMatchObject({ x: was.x, y: was.y });
      expect(t.commandClient.redo().status).toBe('applied');
      expect(t.nodesNow().find((node) => node.id === id)).toMatchObject({
        x: was.x + 32,
        y: was.y + 18,
      });
    });
  }

  it('Alt+Drag duplicates a freeform child using world delta converted through its scaled parent', () => {
    const parent = frame('alt-drag-parent', 0, 0, 600, 400, {
      scaleX: 2,
      scaleY: 0.5,
      layout: freeform,
    });
    const child = rect('alt-drag-child', parent.id, 80, 50, { x: 120, y: 100 });
    const nodes = [parent, child] as DesignNode[];
    const ctx = toolContext(nodes);
    const start = { x: child.x + child.width / 2, y: child.y + child.height / 2 };

    const down = selectTool.onPointerDown(
      pointer(start, { targetNodeId: child.id, altKey: true }),
      ctx,
    );
    const moved = selectTool.onPointerMove(
      pointer({ x: start.x + 40, y: start.y + 10 }, { altKey: true, ctrlKey: true }),
      { ...ctx, session: down.session ?? null },
    );
    const duplicate = moved.previewCreateNodes?.find((node) => node.id !== child.id);

    expect(duplicate).toBeDefined();
    // Inverse parent scale: 40 world px -> 20 local px; 10 world px -> 20 local px.
    expect(duplicate?.x).toBeCloseTo(child.x + 20, 2);
    expect(duplicate?.y).toBeCloseTo(child.y + 20, 2);
    expect(duplicate?.parentId).toBe(parent.id);
    expect(nodes[0]).toEqual(parent);
    expect(nodes[1]).toEqual(child);
  });

  it('converts world pointer movement through a scaled nested Frame ancestor without moving either Frame', () => {
    const outer = frame('outer', 0, 0, 600, 400, {
      scaleX: 2,
      scaleY: 0.5,
      clipContent: true,
      layout: freeform,
    });
    const inner = frame('inner', 100, 80, 300, 220, {
      parentId: outer.id,
      clipContent: true,
      layout: freeform,
    });
    const child = rect('nested-child', inner.id, 80, 50, { x: 160, y: 120 });
    const t = setup([outer, inner, child]);
    const before = t.nodesNow();
    const outerBefore = before.find((node) => node.id === outer.id)!;
    const innerBefore = before.find((node) => node.id === inner.id)!;
    const childBefore = before.find((node) => node.id === child.id)!;

    // A 40×10 world-space drag is 20×20 in the nested Frame's parent-local space.
    t.drag(child.id, 40, 10);

    const after = t.nodesNow();
    expect(after.find((node) => node.id === outer.id)).toEqual(outerBefore);
    expect(after.find((node) => node.id === inner.id)).toEqual(innerBefore);
    expect(after.find((node) => node.id === child.id)).toMatchObject({
      x: childBefore.x + 20,
      y: childBefore.y + 20,
    });
  });

  it('keeps a partially clipped freeform child draggable and never snaps its geometry back on re-layout', () => {
    const parent = frame('clip-frame', 0, 0, 100, 100, {
      clipContent: true,
      layout: freeform,
    });
    const child = rect('partly-outside', parent.id, 60, 40, { x: 60, y: 30 });
    const nodes = [parent, child] as DesignNode[];
    const t = setup(nodes);
    const initial = t.nodesNow();
    expect(hitTestNodesAtPoint(initial, { x: 95, y: 50 }, getEffectiveLayerStates(initial))).toBe(child.id);
    expect(hitTestNodesAtPoint(initial, { x: 125, y: 50 }, getEffectiveLayerStates(initial))).toBeNull();

    t.drag(child.id, 30, 0);

    const after = t.nodesNow();
    const moved = after.find((node) => node.id === child.id)!;
    expect(moved.x).toBe(90);
    expect(computeAutoLayoutNodes(after).find((node) => node.id === child.id)?.x).toBe(90);
    expect(hitTestNodesAtPoint(after, { x: 95, y: 50 }, getEffectiveLayerStates(after))).toBe(child.id);
    expect(hitTestNodesAtPoint(after, { x: 125, y: 50 }, getEffectiveLayerStates(after))).toBeNull();
  });
});

describe('V2.3 Phase 2 — visual-only clipping, rendering & clipped hit-testing', () => {
  const states = (nodes: DesignNode[]) => getEffectiveLayerStates(nodes);

  it('child pushed past a clipping frame keeps its offset (no snap-back) and clipped region fails hit-test', () => {
    const f = frame('f', 0, 0, 100, 100);
    const c = rect('c', 'f', 40, 40, { x: 10, y: 10, visualOffset: { x: 80, y: 0 } });
    const nodes = [f, c] as DesignNode[];
    expect(computeAutoLayoutNodes(nodes).find((n) => n.id === 'c')!.visualOffset).toEqual({ x: 80, y: 0 });
    // Child world box is x:90..130. Inside the frame -> hit; beyond the frame edge -> clipped, no hit.
    expect(hitTestNodesAtPoint(nodes, { x: 95, y: 30 }, states(nodes))).toBe('c');
    expect(hitTestNodesAtPoint(nodes, { x: 120, y: 30 }, states(nodes))).toBeNull();
    // Fully outside: never hittable, geometry untouched.
    const out = [f, { ...c, visualOffset: { x: 300, y: 0 } }] as DesignNode[];
    expect(hitTestNodesAtPoint(out, { x: 330, y: 30 }, states(out))).toBeNull();
    expect((out[1] as DesignNode).x).toBe(10);
  });

  it('rounded clipping ancestor clips the corner region', () => {
    const f = frame('f', 0, 0, 100, 100, { style: { ...createFrameNode(0).style, radius: 40 } } as Partial<FrameNode>);
    const c = rect('c', 'f', 100, 100, { x: 0, y: 0, visualOffset: { x: 0, y: 0 } });
    const nodes = [f, c] as DesignNode[];
    expect(hitTestNodesAtPoint(nodes, { x: 2, y: 2 }, states(nodes))).toBeNull();
    expect(hitTestNodesAtPoint(nodes, { x: 50, y: 50 }, states(nodes))).toBe('c');
  });

  it('scaled + rotated parent: hit-testing inverts the full ancestor matrix; rendering keeps shear', () => {
    const p = frame('p', 0, 0, 100, 100, { scaleX: 2, scaleY: 1 } as Partial<FrameNode>) as DesignNode;
    const c = rect('c', 'p', 40, 20, { x: 10, y: 10, rotation: 30 });
    const nodes = [p, c];
    const byId = new Map(nodes.map((n) => [n.id, n]));

    // Own transform space: parent scales x2 about its center (50,50); child doc x=10 renders at world x=-30.
    expect(hitTestNodesAtPoint(nodes, { x: -20, y: 20 }, states(nodes))).toBe('c');
    expect(hitTestNodesAtPoint(nodes, { x: 140, y: 90 }, states(nodes))).not.toBe('c');

    const { svgTransform } = resolveNodeEffectiveSvgTransform(c, undefined, '', byId);
    expect(svgTransform).toBe(matrixToSvgAttribute(computeNodeWorldMatrix(c, byId)));
    expect(svgTransform!.startsWith('matrix(')).toBe(true);

    // Legacy node (no persistent transform anywhere) still renders the legacy rotate().
    const legacy = rect('l', null, 40, 20, { rotation: 30 });
    expect(resolveNodeEffectiveSvgTransform(legacy, undefined, '', new Map([[legacy.id, legacy]])).svgTransform).toMatch(
      /^rotate\(30/,
    );
  });
});
