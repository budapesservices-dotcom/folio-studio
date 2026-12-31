import { describe, expect, it } from 'vitest';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createEditorState, editorReducer } from '../src/app/editorReducer';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { createToolOperationExecutor } from '../src/app/toolOperationExecutor';
import { validateNodeTransformPayload } from '../src/core/commands/validation/nodesAndLayers';
import { createInitialProject, createRectNode } from '../src/core/document/factory';
import type { AnchorRef, DesignNode, FolioProject, PathNode, RectNode, VectorAnchorPoint } from '../src/core/document/types';
import { deleteAnchorByRef } from '../src/core/document/vector';
import { extractToolOperationsFromTransition, validateToolOperationPayload } from '../src/core/tools/operationContract';
import { evaluateToolOperationBatch } from '../src/engines/canvas/geometryEngine';
import {
  buildCanonicalOpSignature,
  commitDeltaCoalesceGroup,
  createDeltaHistoryTimeline,
  pushProjectDelta,
  redoProjectDelta,
  serializeOpCoalesceKey,
  undoProjectDelta,
} from '../src/engines/history';
import {
  createGestureSessionController,
  registerActiveCanvasGestureBridge,
  runAbortFirstUndoRedo,
} from '../src/engines/canvas/gestureSessionGate';
import {
  deriveActiveAnchorFromSelection,
  directSelectionTool,
  selectTool,
} from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolKeyInput } from '../src/engines/canvas/tools/types';

function pt(id: string, x: number, y: number): VectorAnchorPoint {
  return { id, x, y, pointType: 'corner' };
}

function makeCompoundPath(id = 'path-1'): PathNode {
  return {
    id,
    type: 'path',
    name: 'Compound',
    parentId: null,
    x: 100,
    y: 100,
    width: 200,
    height: 200,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    closed: true,
    points: [pt('p0', 0, 0), pt('p1', 200, 0), pt('p2', 200, 200), pt('p3', 0, 200)],
    subpaths: [
      {
        closed: true,
        points: [pt('s0', 40, 40), pt('s1', 120, 40), pt('s2', 120, 120), pt('s3', 40, 120)],
      },
    ],
    style: { fill: '#3366ff', stroke: '#111111', strokeWidth: 1, fillRule: 'evenodd' },
  };
}

function projectWithNodes(base: FolioProject, nodes: DesignNode[], docId?: string): FolioProject {
  return {
    ...base,
    pages: base.pages.map((page, idx) =>
      idx === 0
        ? {
            ...page,
            document: {
              ...page.document,
              ...(docId ? { id: docId } : {}),
              nodes,
            },
          }
        : page,
    ),
  };
}

function makeKey(key: string, shiftKey = false): CanvasToolKeyInput {
  return { key, code: key, shiftKey, altKey: false, ctrlKey: false, metaKey: false };
}

function makeContext(
  project: FolioProject,
  selectedNodeIds: string[],
  selectedAnchors?: readonly AnchorRef[],
): CanvasToolContext {
  const doc = project.pages[0].document;
  const nodes = doc.nodes;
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
    selectedAnchors,
    activeAnchor: deriveActiveAnchorFromSelection(selectedAnchors, nodes),
    designTokens: project.designTokens,
  };
}

describe('P0.4 Canonical OpSignature Coalescer at deltaHistory Boundary', () => {
  it('1. produces deterministic canonical OpSignature & coalesceKey independent of input order', () => {
    const k1 = serializeOpCoalesceKey({ documentId: 'doc-1', kind: 'node-nudge', nodeIds: ['b', 'a', 'a'] });
    const k2 = serializeOpCoalesceKey({ documentId: 'doc-1', kind: 'node-nudge', nodeIds: ['a', 'b'] });
    expect(k1).toBe(k2);

    const refA: AnchorRef = { nodeId: 'p1', contourId: 'main', pointId: 'a2' };
    const refB: AnchorRef = { nodeId: 'p1', contourId: 'subpath-0', pointId: 'a1' };
    const ak1 = serializeOpCoalesceKey({ documentId: 'doc-1', kind: 'anchor-nudge', anchorRefs: [refA, refB] });
    const ak2 = serializeOpCoalesceKey({ documentId: 'doc-1', kind: 'anchor-nudge', anchorRefs: [refB, refA] });
    expect(ak1).toBe(ak2);

    const canonical = buildCanonicalOpSignature({ documentId: 'doc-1', kind: 'node-nudge', nodeIds: ['z', 'a'] });
    expect(canonical.nodeIds).toEqual(['a', 'z']);

    // Distinct keys for distinct dimensions
    const diffDoc = serializeOpCoalesceKey({ documentId: 'doc-2', kind: 'node-nudge', nodeIds: ['a', 'b'] });
    const anchorVsNode = serializeOpCoalesceKey({ documentId: 'doc-1', kind: 'anchor-nudge', anchorRefs: [refA] });
    const diffPoint = serializeOpCoalesceKey({
      documentId: 'doc-1',
      kind: 'anchor-nudge',
      anchorRefs: [{ nodeId: 'p1', contourId: 'main', pointId: 'a3' }],
    });
    const diffContour = serializeOpCoalesceKey({
      documentId: 'doc-1',
      kind: 'anchor-nudge',
      anchorRefs: [{ nodeId: 'p1', contourId: 'subpath-0', pointId: 'a2' }],
    });
    const nonNudge = serializeOpCoalesceKey({ documentId: 'doc-1', kind: 'other', nodeIds: ['a', 'b'] });

    expect(k1).not.toBe(diffDoc);
    expect(k1).not.toBe(anchorVsNode);
    expect(anchorVsNode).not.toBe(diffPoint);
    expect(anchorVsNode).not.toBe(diffContour);
    expect(k1).not.toBe(nonNudge);
  });

  it('2. coalesces 5x ArrowRight node nudges in deltaHistory.ts into 1 Undo entry with exact Undo/Redo', () => {
    const rect: RectNode = { ...createRectNode(), id: 'r1', x: 100, y: 50, width: 80, height: 60 };
    const initial = projectWithNodes(createInitialProject(), [rect], 'doc-node');
    let timeline = createDeltaHistoryTimeline(initial);

    for (let i = 0; i < 5; i += 1) {
      const ctx = makeContext(timeline.current, [rect.id]);
      const tr = selectTool.onKeyDown!(makeKey('ArrowRight'), ctx);
      expect(tr.commitNodes).toHaveLength(1);
      expect(tr.coalesceKey).toBeTruthy();
      const nextProj = projectWithNodes(timeline.current, tr.commitNodes!);
      timeline = pushProjectDelta(timeline, nextProj, { label: 'Nudge', coalesceKey: tr.coalesceKey });
    }

    expect(timeline.past).toHaveLength(1);
    expect(timeline.current.pages[0].document.nodes[0].x).toBe(105);

    // 1x Undo restores exact pre-burst position
    timeline = undoProjectDelta(timeline);
    expect(timeline.current.pages[0].document.nodes[0].x).toBe(100);

    // 1x Redo restores exact post-burst position
    timeline = redoProjectDelta(timeline);
    expect(timeline.current.pages[0].document.nodes[0].x).toBe(105);
  });

  it('3. coalesces 4x anchor nudges on main and 4x on subpath-0 into 1 Undo entry each without drift', () => {
    const path = makeCompoundPath('compound-1');
    const initial = projectWithNodes(createInitialProject(), [path], 'doc-anchor');
    let timeline = createDeltaHistoryTimeline(initial);

    // 4x ArrowLeft on main p0 (shifts bounding box x and width via normalizePathNode)
    const mainRef: AnchorRef = { nodeId: path.id, contourId: 'main', pointId: 'p0' };
    for (let i = 0; i < 4; i += 1) {
      const ctx = makeContext(timeline.current, [path.id], [mainRef]);
      const tr = directSelectionTool.onKeyDown!(makeKey('ArrowLeft'), ctx);
      expect(tr.commitNodes).toHaveLength(1);
      expect(tr.coalesceKey).toContain('anchor-nudge');
      const nextProj = projectWithNodes(timeline.current, tr.commitNodes!);
      timeline = pushProjectDelta(timeline, nextProj, { label: 'Nudge anchor', coalesceKey: tr.coalesceKey });
    }
    expect(timeline.past).toHaveLength(1);
    const afterMain = timeline.current.pages[0].document.nodes[0] as PathNode;
    expect(afterMain.x).toBe(96);
    expect(afterMain.width).toBe(204);

    // 4x ArrowDown on subpath-0 s0 -> separate coalesceKey -> 2nd Undo entry
    const subRef: AnchorRef = { nodeId: path.id, contourId: 'subpath-0', pointId: 's0' };
    for (let i = 0; i < 4; i += 1) {
      const ctx = makeContext(timeline.current, [path.id], [subRef]);
      const tr = directSelectionTool.onKeyDown!(makeKey('ArrowDown'), ctx);
      expect(tr.commitNodes).toHaveLength(1);
      const nextProj = projectWithNodes(timeline.current, tr.commitNodes!);
      timeline = pushProjectDelta(timeline, nextProj, { label: 'Nudge subpath anchor', coalesceKey: tr.coalesceKey });
    }
    expect(timeline.past).toHaveLength(2);

    // 1x Undo reverts only subpath-0 burst
    timeline = undoProjectDelta(timeline);
    expect((timeline.current.pages[0].document.nodes[0] as PathNode).subpaths?.[0].points[0].y).toBe(40);
    expect(timeline.current.pages[0].document.nodes[0].x).toBe(96);

    // 2nd Undo reverts main burst completely to exact initial state
    timeline = undoProjectDelta(timeline);
    expect(timeline.current.pages[0].document.nodes[0]).toEqual(path);
  });

  it('4. breaks coalesce group on anchor switch, anchor->node switch, non-coalescible op, and explicit flush', () => {
    const path = makeCompoundPath('compound-2');
    const initial = projectWithNodes(createInitialProject(), [path], 'doc-break');
    let timeline = createDeltaHistoryTimeline(initial);

    // Anchor p1 nudge
    const refP1: AnchorRef = { nodeId: path.id, contourId: 'main', pointId: 'p1' };
    const tr1 = directSelectionTool.onKeyDown!(makeKey('ArrowRight'), makeContext(timeline.current, [path.id], [refP1]));
    timeline = pushProjectDelta(timeline, projectWithNodes(timeline.current, tr1.commitNodes!), { coalesceKey: tr1.coalesceKey });

    // Anchor p2 nudge -> splits into 2nd entry
    const refP2: AnchorRef = { nodeId: path.id, contourId: 'main', pointId: 'p2' };
    const tr2 = directSelectionTool.onKeyDown!(makeKey('ArrowRight'), makeContext(timeline.current, [path.id], [refP2]));
    timeline = pushProjectDelta(timeline, projectWithNodes(timeline.current, tr2.commitNodes!), { coalesceKey: tr2.coalesceKey });
    expect(timeline.past).toHaveLength(2);

    // Node nudge -> splits into 3rd entry
    const tr3 = selectTool.onKeyDown!(makeKey('ArrowRight'), makeContext(timeline.current, [path.id]));
    timeline = pushProjectDelta(timeline, projectWithNodes(timeline.current, tr3.commitNodes!), { coalesceKey: tr3.coalesceKey });
    expect(timeline.past).toHaveLength(3);

    // Non-coalescible op (Delete anchor) -> coalesceKey: null -> 4th entry
    const curPath = timeline.current.pages[0].document.nodes[0] as PathNode;
    const deleted = deleteAnchorByRef(curPath, { contourId: 'subpath-0', pointId: 's3' })!;
    timeline = pushProjectDelta(timeline, projectWithNodes(timeline.current, [deleted]), { coalesceKey: null });
    expect(timeline.past).toHaveLength(4);

    // Explicit flush via commitDeltaCoalesceGroup -> next same node nudge creates 5th entry
    const tr4 = selectTool.onKeyDown!(makeKey('ArrowRight'), makeContext(timeline.current, [path.id]));
    timeline = pushProjectDelta(timeline, projectWithNodes(timeline.current, tr4.commitNodes!), { coalesceKey: tr4.coalesceKey });
    timeline = commitDeltaCoalesceGroup(timeline);
    const tr5 = selectTool.onKeyDown!(makeKey('ArrowRight'), makeContext(timeline.current, [path.id]));
    timeline = pushProjectDelta(timeline, projectWithNodes(timeline.current, tr5.commitNodes!), { coalesceKey: tr5.coalesceKey });
    expect(timeline.past).toHaveLength(6);
  });

  it('5. isolates identical node IDs across different documents (doc-a vs doc-b)', () => {
    const kA = serializeOpCoalesceKey({ documentId: 'doc-a', kind: 'node-nudge', nodeIds: ['shared-id'] });
    const kB = serializeOpCoalesceKey({ documentId: 'doc-b', kind: 'node-nudge', nodeIds: ['shared-id'] });
    expect(kA).not.toBe(kB);
  });

  it('6. preserves P0.1 Abort-First when gesture is active and 1x Undo after flush when idle', () => {
    const rect: RectNode = { ...createRectNode(), id: 'r-abort', x: 10, y: 10, width: 50, height: 50 };
    let timeline = createDeltaHistoryTimeline(projectWithNodes(createInitialProject(), [rect], 'doc-p01'));

    // Burst of 3 nudges
    for (let i = 0; i < 3; i += 1) {
      const tr = selectTool.onKeyDown!(makeKey('ArrowRight'), makeContext(timeline.current, [rect.id]));
      timeline = pushProjectDelta(timeline, projectWithNodes(timeline.current, tr.commitNodes!), { coalesceKey: tr.coalesceKey });
    }
    timeline = commitDeltaCoalesceGroup(timeline);
    expect(timeline.past).toHaveLength(1);

    // Active pointer gesture + Ctrl/Cmd+Z -> aborts gesture only, does NOT pop nudge history
    const ctrl = createGestureSessionController('doc-p01');
    const unregister = registerActiveCanvasGestureBridge({
      hasActiveGesture: () => ctrl.hasActiveGesture(),
      abortActiveGesture: (reason) => ctrl.abortActiveGesture(reason),
    });
    try {
      ctrl.beginGesture();
      const executed = runAbortFirstUndoRedo('undo', () => {
        timeline = undoProjectDelta(timeline);
      });
      expect(executed).toBe(false);
      expect(timeline.past).toHaveLength(1);
      expect(timeline.current.pages[0].document.nodes[0].x).toBe(13);

      // Next Ctrl/Cmd+Z with no active gesture -> undoes entire nudge burst in 1x Undo
      const executed2 = runAbortFirstUndoRedo('undo', () => {
        timeline = undoProjectDelta(timeline);
      });
      expect(executed2).toBe(true);
      expect(timeline.past).toHaveLength(0);
      expect(timeline.current.pages[0].document.nodes[0].x).toBe(10);
    } finally {
      unregister();
    }
  });

  it('7. zero schema leak: serialized node and document never contain coalesceKey or opSignature', () => {
    const path = makeCompoundPath('leak-check');
    let timeline = createDeltaHistoryTimeline(projectWithNodes(createInitialProject(), [path], 'doc-leak'));
    const ref: AnchorRef = { nodeId: path.id, contourId: 'main', pointId: 'p0' };

    const tr = directSelectionTool.onKeyDown!(makeKey('ArrowRight'), makeContext(timeline.current, [path.id], [ref]));
    timeline = pushProjectDelta(timeline, projectWithNodes(timeline.current, tr.commitNodes!), { coalesceKey: tr.coalesceKey });

    const serializedDoc = JSON.stringify(timeline.current.pages[0].document);
    expect(serializedDoc).not.toContain('coalesceKey');
    expect(serializedDoc).not.toContain('opSignature');
  });

  it('8. editorReducer integration: 4x anchor-nudge (main & subpath-0) via edit-node coalesces into 1 past entry and 1x undo restores pre-burst state', () => {
    const path = makeCompoundPath('reducer-anchor-path');
    const initial = projectWithNodes(createInitialProject(), [path], 'doc-red-anchor');
    let state = createEditorState(initial);

    // 4x ArrowLeft on main p0
    const mainRef: AnchorRef = { nodeId: path.id, contourId: 'main', pointId: 'p0' };
    for (let i = 0; i < 4; i += 1) {
      const tr = directSelectionTool.onKeyDown!(makeKey('ArrowLeft'), makeContext(state.project, [path.id], [mainRef]));
      state = editorReducer(state, {
        type: 'edit-node',
        node: tr.commitNodes![0],
        coalesceKey: tr.coalesceKey!,
      });
    }
    expect(state.past).toHaveLength(1);
    expect(state.historyGroup).toBeTruthy();

    state = editorReducer(state, { type: 'commit-edit' });
    expect(state.historyGroup).toBeNull();
    expect(state.past).toHaveLength(1);

    // 4x ArrowDown on subpath-0 s0
    const subRef: AnchorRef = { nodeId: path.id, contourId: 'subpath-0', pointId: 's0' };
    for (let i = 0; i < 4; i += 1) {
      const tr = directSelectionTool.onKeyDown!(makeKey('ArrowDown'), makeContext(state.project, [path.id], [subRef]));
      state = editorReducer(state, {
        type: 'edit-node',
        node: tr.commitNodes![0],
        coalesceKey: tr.coalesceKey!,
      });
    }
    expect(state.past).toHaveLength(2);
    state = editorReducer(state, { type: 'commit-edit' });

    // 1x Undo reverts subpath-0 burst; 2nd Undo reverts main burst to exact initial state
    state = editorReducer(state, { type: 'undo' });
    expect((state.project.pages[0].document.nodes[0] as PathNode).subpaths?.[0].points[0].y).toBe(40);
    state = editorReducer(state, { type: 'undo' });
    expect(state.project.pages[0].document.nodes[0]).toEqual(path);

    const serialized = JSON.stringify(state.project);
    expect(serialized).not.toContain('coalesceKey');
    expect(serialized).not.toContain('opSignature');
  });

  it('9. editorReducer integration: multi-node node-nudge via replace-nodes with canonical coalesceKey coalesces and splits on commit-edit', () => {
    const r1: RectNode = { ...createRectNode(), id: 'mn-1', x: 10, y: 10, width: 40, height: 40 };
    const r2: RectNode = { ...createRectNode(), id: 'mn-2', x: 80, y: 10, width: 40, height: 40 };
    const initial = projectWithNodes(createInitialProject(), [r1, r2], 'doc-red-multi');
    let state = createEditorState(initial);

    for (let i = 0; i < 3; i += 1) {
      const tr = selectTool.onKeyDown!(makeKey('ArrowRight'), makeContext(state.project, [r1.id, r2.id]));
      state = editorReducer(state, {
        type: 'replace-nodes',
        removeIds: [r1.id, r2.id],
        insertNodes: tr.commitNodes!,
        selectIds: [r1.id, r2.id],
        coalesceKey: tr.coalesceKey ?? undefined,
      });
    }
    expect(state.past).toHaveLength(1);
    expect(state.project.pages[0].document.nodes.find((n) => n.id === 'mn-1')?.x).toBe(13);
    expect(state.project.pages[0].document.nodes.find((n) => n.id === 'mn-2')?.x).toBe(83);

    // commit-edit closes historyGroup -> next nudge becomes 2nd entry
    state = editorReducer(state, { type: 'commit-edit' });
    expect(state.historyGroup).toBeNull();

    const trNext = selectTool.onKeyDown!(makeKey('ArrowRight'), makeContext(state.project, [r1.id, r2.id]));
    state = editorReducer(state, {
      type: 'replace-nodes',
      removeIds: [r1.id, r2.id],
      insertNodes: trNext.commitNodes!,
      selectIds: [r1.id, r2.id],
      coalesceKey: trNext.coalesceKey ?? undefined,
    });
    expect(state.past).toHaveLength(2);
    expect(JSON.stringify(state.project)).not.toContain('coalesceKey');
    expect(JSON.stringify(state.project)).not.toContain('opSignature');
  });

  it('10. full-pipeline round-trip: tool transition -> geometryEngine -> toolOperationExecutor -> command validation -> nativeCommandRegistry -> editorReducer', () => {
    const path = makeCompoundPath('pipe-path');
    const r1: RectNode = { ...createRectNode(), id: 'pipe-r1', x: 10, y: 20, width: 40, height: 30 };
    const r2: RectNode = { ...createRectNode(), id: 'pipe-r2', x: 80, y: 20, width: 40, height: 30 };
    const initial = projectWithNodes(createInitialProject(), [path, r1, r2], 'doc-pipe');

    const store = createCanonicalEditorStore(createEditorState(initial));
    const commandClient = createMainCanvasCommandClient(store);
    const executor = createToolOperationExecutor({
      workspace: 'main',
      commandClient,
      shell: {
        onSelectionChange: () => {},
        onPanChange: () => {},
        onZoomChange: () => {},
      },
    });

    const runTransition = (toolId: 'select' | 'direct-selection', tr: ReturnType<NonNullable<typeof selectTool.onKeyDown>>) => {
      const ops = extractToolOperationsFromTransition(toolId, 'main', tr);
      const evaluated = evaluateToolOperationBatch(ops, {
        document: store.getSnapshot().editorState.project.pages[0].document,
        selectedNodeIds: store.getSnapshot().editorState.selectedNodeIds,
      });
      expect(evaluated.rejected).toHaveLength(0);
      const reports = executor.executeBatch(evaluated.ready);
      expect(reports.every((report) => report.status === 'applied')).toBe(true);
    };

    // 4x anchor-nudge on main p0 through full pipeline (node.replace with coalesceKey)
    const mainRef: AnchorRef = { nodeId: path.id, contourId: 'main', pointId: 'p0' };
    for (let i = 0; i < 4; i += 1) {
      const project = store.getSnapshot().editorState.project;
      const tr = directSelectionTool.onKeyDown!(makeKey('ArrowLeft'), makeContext(project, [path.id], [mainRef]));
      runTransition('direct-selection', tr);
    }
    expect(store.getSnapshot().editorState.past).toHaveLength(1);
    expect(store.getSnapshot().editorState.historyGroup).toBeTruthy();

    commandClient.commitEdit();
    expect(store.getSnapshot().editorState.historyGroup).toBeNull();
    expect(store.getSnapshot().editorState.past).toHaveLength(1);
    const afterMainPath = store.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === path.id) as PathNode;

    // 4x anchor-nudge on subpath-0 s0 through full pipeline
    const subRef: AnchorRef = { nodeId: path.id, contourId: 'subpath-0', pointId: 's0' };
    for (let i = 0; i < 4; i += 1) {
      const project = store.getSnapshot().editorState.project;
      const tr = directSelectionTool.onKeyDown!(makeKey('ArrowDown'), makeContext(project, [path.id], [subRef]));
      runTransition('direct-selection', tr);
    }
    expect(store.getSnapshot().editorState.past).toHaveLength(2);
    commandClient.commitEdit();

    // 1x Undo restores subpath-0 to post-main state; 2nd Undo restores main p0 exact pre-burst box & points
    store.dispatchLegacyAction({ type: 'undo' });
    const afterSubUndo = store.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === path.id) as PathNode;
    expect(afterSubUndo.subpaths?.[0].points[0]).toEqual(afterMainPath.subpaths?.[0].points[0]);

    store.dispatchLegacyAction({ type: 'undo' });
    const afterMainUndo = store.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === path.id) as PathNode;
    expect({ x: afterMainUndo.x, y: afterMainUndo.y, width: afterMainUndo.width, height: afterMainUndo.height }).toEqual({
      x: path.x,
      y: path.y,
      width: path.width,
      height: path.height,
    });
    expect(afterMainUndo.points).toEqual(path.points);
    expect(afterMainUndo.subpaths?.[0].points[0]).toEqual(path.subpaths?.[0].points[0]);
    expect(store.getSnapshot().editorState.past).toHaveLength(0);

    // 4x multi-node node-nudge through full pipeline (node.transform with coalesceKey)
    for (let i = 0; i < 4; i += 1) {
      const project = store.getSnapshot().editorState.project;
      const tr = selectTool.onKeyDown!(makeKey('ArrowRight'), makeContext(project, [r1.id, r2.id]));
      runTransition('select', tr);
    }
    expect(store.getSnapshot().editorState.past).toHaveLength(1);
    expect(store.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === 'pipe-r1')?.x).toBe(14);
    expect(store.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === 'pipe-r2')?.x).toBe(84);

    // 4x multi-node replaceNodes command with coalesceKey -> 1 entry in past
    commandClient.commitEdit();
    const replaceKey = serializeOpCoalesceKey(
      buildCanonicalOpSignature({ documentId: 'doc-pipe', kind: 'node-nudge', nodeIds: ['pipe-r1', 'pipe-r2'] }),
    );
    for (let i = 0; i < 4; i += 1) {
      const docNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
      const cur1 = docNodes.find((n) => n.id === 'pipe-r1')!;
      const cur2 = docNodes.find((n) => n.id === 'pipe-r2')!;
      const res = commandClient.replaceNodes(
        ['pipe-r1', 'pipe-r2'],
        [{ ...cur1, y: cur1.y + 1 }, { ...cur2, y: cur2.y + 1 }],
        'Nudge replace-many',
        ['pipe-r1', 'pipe-r2'],
        replaceKey,
      );
      expect(res.status).toBe('applied');
    }
    expect(store.getSnapshot().editorState.past).toHaveLength(2);
    expect(store.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === 'pipe-r1')?.y).toBe(24);
    expect(store.getSnapshot().editorState.project.pages[0].document.nodes.find((n) => n.id === 'pipe-r2')?.y).toBe(24);

    const serialized = JSON.stringify(store.getSnapshot().editorState.project);
    expect(serialized).not.toContain('coalesceKey');
    expect(serialized).not.toContain('opSignature');
  });

  it('11. compacts >200-char coalesceKey for 25 long-ID nodes into deterministic <=256-char digest passing validators', () => {
    const longNodes: RectNode[] = Array.from({ length: 25 }, (_, i) => ({
      ...createRectNode(),
      id: `long-node-identifier-${String(i).padStart(3, '0')}`,
      x: i * 10,
      y: 20,
      width: 40,
      height: 30,
    }));
    const ids = longNodes.map((n) => n.id);
    const keyForward = serializeOpCoalesceKey(
      buildCanonicalOpSignature({ documentId: 'doc-many-nodes', kind: 'node-nudge', nodeIds: ids }),
    );
    const keyReversed = serializeOpCoalesceKey(
      buildCanonicalOpSignature({ documentId: 'doc-many-nodes', kind: 'node-nudge', nodeIds: [...ids].reverse() }),
    );

    expect(keyForward).toBe(keyReversed);
    expect(keyForward.startsWith('op:h:')).toBe(true);
    expect(keyForward.length).toBeLessThanOrEqual(256);

    // Passes tool operation payload validation
    const opValidation = validateToolOperationPayload(
      { kind: 'transform-nodes', nodes: longNodes, coalesceKey: keyForward },
      'payload',
    );
    expect(opValidation.ok).toBe(true);

    // Passes native command node.transform payload validation
    const cmdValidation = validateNodeTransformPayload({
      nodes: longNodes.map((node) => ({
        ref: {
          document: { projectId: 'proj-1', owner: { kind: 'page', id: 'page-1' }, documentId: 'doc-many-nodes' },
          nodeId: node.id,
        },
        transform: { x: node.x + 1, y: node.y },
      })),
      coalesceKey: keyForward,
    });
    expect(cmdValidation.ok).toBe(true);

    // Changing or adding 1 node produces a distinct key
    const keyWithModifiedNode = serializeOpCoalesceKey(
      buildCanonicalOpSignature({
        documentId: 'doc-many-nodes',
        kind: 'node-nudge',
        nodeIds: [...ids.slice(0, -1), 'long-node-identifier-999'],
      }),
    );
    const keyWithAddedNode = serializeOpCoalesceKey(
      buildCanonicalOpSignature({
        documentId: 'doc-many-nodes',
        kind: 'node-nudge',
        nodeIds: [...ids, 'long-node-identifier-025'],
      }),
    );
    expect(keyWithModifiedNode).not.toBe(keyForward);
    expect(keyWithAddedNode).not.toBe(keyForward);
  });

  it('12. keeps direction and Shift precision separate for anchor and node nudge history groups', () => {
    const path = makeCompoundPath('axis-anchor-path');
    let anchorTimeline = createDeltaHistoryTimeline(
      projectWithNodes(createInitialProject(), [path], 'doc-axis-anchor'),
    );
    const anchorRef: AnchorRef = { nodeId: path.id, contourId: 'main', pointId: 'p0' };

    for (const [key, shiftKey] of [
      ['ArrowLeft', false],
      ['ArrowLeft', false],
      ['ArrowRight', false],
      ['ArrowRight', true],
    ] as const) {
      const transition = directSelectionTool.onKeyDown!(
        makeKey(key, shiftKey),
        makeContext(anchorTimeline.current, [path.id], [anchorRef]),
      );
      expect(transition.coalesceKey).toBeTruthy();
      anchorTimeline = pushProjectDelta(
        anchorTimeline,
        projectWithNodes(anchorTimeline.current, transition.commitNodes!),
        { label: 'Anchor nudge', coalesceKey: transition.coalesceKey },
      );
    }
    expect(anchorTimeline.past).toHaveLength(3);

    const rect: RectNode = {
      ...createRectNode(), id: 'axis-node', x: 10, y: 20, width: 40, height: 30,
    };
    let nodeTimeline = createDeltaHistoryTimeline(
      projectWithNodes(createInitialProject(), [rect], 'doc-axis-node'),
    );
    for (const [key, shiftKey] of [
      ['ArrowLeft', false],
      ['ArrowLeft', false],
      ['ArrowRight', false],
      ['ArrowRight', true],
    ] as const) {
      const transition = selectTool.onKeyDown!(
        makeKey(key, shiftKey),
        makeContext(nodeTimeline.current, [rect.id]),
      );
      expect(transition.coalesceKey).toBeTruthy();
      nodeTimeline = pushProjectDelta(
        nodeTimeline,
        projectWithNodes(nodeTimeline.current, transition.commitNodes!),
        { label: 'Node nudge', coalesceKey: transition.coalesceKey },
      );
    }

    expect(nodeTimeline.past).toHaveLength(3);
    expect(nodeTimeline.current.pages[0].document.nodes[0].x).toBe(19);
    nodeTimeline = undoProjectDelta(nodeTimeline);
    expect(nodeTimeline.current.pages[0].document.nodes[0].x).toBe(9);
    nodeTimeline = undoProjectDelta(nodeTimeline);
    expect(nodeTimeline.current.pages[0].document.nodes[0].x).toBe(8);
    nodeTimeline = undoProjectDelta(nodeTimeline);
    expect(nodeTimeline.current.pages[0].document.nodes[0].x).toBe(10);
  });

});
