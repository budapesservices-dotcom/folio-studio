import { describe, expect, it, vi } from 'vitest';
import { createRef } from 'preact';
import {
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import {
  getCanvasClickSelectionIds,
  getLayerPanelRows,
} from '../src/core/document/layers';
import { getActiveDocument } from '../src/core/document/project';
import { createDefaultDesignTokens } from '../src/core/document/tokens';
import type { DesignNode, FolioDocument, FrameNode, RectNode, TextNode } from '../src/core/document/types';
import { createEditorState, editorReducer, type EditorState } from '../src/app/editorReducer';
import { InspectorPanel, type InspectorPanelProps } from '../src/app/InspectorPanel';
import { computeLayerSelection } from '../src/app/workspace/layerOperations';
import { DEFAULT_TOOLBAR_HINT } from '../src/app/ToolbarHintBar';
import { STUDIO_KEYBOARD_SHORTCUTS } from '../src/app/keyboardShortcuts';
import { computeNodeWorldMatrix, transformBoxToWorldAABB } from '../src/core/transform';
import { getBounds } from '../src/engines/canvas/geometry';
import { selectTool, directSelectionTool, scaleTool } from '../src/engines/canvas/tools/select';
import { lassoSelectionTool } from '../src/engines/canvas/tools/lasso-selection';
import type {
  CanvasToolContext,
  CanvasToolKeyInput,
  CanvasToolPointerInput,
  CanvasToolTransition,
} from '../src/engines/canvas/tools/types';

function makeFrameWithThreeChildren() {
  const frame: FrameNode = {
    ...createFrameNode(0),
    id: 'frame-card',
    name: 'Card Frame',
    x: 100,
    y: 100,
    width: 320,
    height: 240,
    style: { fill: '#ffffff', stroke: '#cbd5e1', strokeWidth: 1, radius: 12 },
  };
  const child1: RectNode = {
    ...createRectNode(1),
    id: 'child-bg',
    name: 'Child Header',
    parentId: frame.id,
    x: 120,
    y: 120,
    width: 280,
    height: 50,
    style: { fill: '#2563eb', stroke: 'none', strokeWidth: 0, radius: 6 },
  };
  const child2: TextNode = {
    ...createTextNode(2),
    id: 'child-title',
    name: 'Child Title',
    parentId: frame.id,
    x: 120,
    y: 185,
    width: 200,
    height: 28,
    text: 'Card Heading',
    style: {
      fill: '#0f172a',
      fontSize: 18,
      fontWeight: 600,
      fontFamily: 'Inter, sans-serif',
      lineHeight: 1.3,
      letterSpacing: 0,
      textAlign: 'left',
    },
  };
  const child3: RectNode = {
    ...createRectNode(3),
    id: 'child-cta',
    name: 'Child CTA',
    parentId: frame.id,
    x: 120,
    y: 230,
    width: 110,
    height: 36,
    style: { fill: '#10b981', stroke: 'none', strokeWidth: 0, radius: 8 },
  };
  const sibling: RectNode = {
    ...createRectNode(4),
    id: 'sibling-outside',
    name: 'Outside Rect',
    x: 500,
    y: 100,
    width: 90,
    height: 90,
    style: { fill: '#f59e0b', stroke: 'none', strokeWidth: 0, radius: 4 },
  };
  return { frame, child1, child2, child3, sibling, nodes: [frame, child1, child2, child3, sibling] as DesignNode[] };
}

function makeState(nodes: DesignNode[], selectedNodeIds: string[] = []): EditorState {
  const project = createInitialProject();
  const nextProject = {
    ...project,
    pages: project.pages.map((page, index) =>
      index === 0 ? { ...page, document: { ...page.document, nodes } } : page,
    ),
  };
  const base = createEditorState(nextProject);
  return editorReducer(base, { type: 'select-nodes', nodeIds: selectedNodeIds });
}

function makeContext(
  nodes: DesignNode[],
  selectedNodeIds: string[] = [],
  patch: Partial<CanvasToolContext> = {},
): CanvasToolContext {
  const project = createInitialProject();
  const document: FolioDocument = { ...getActiveDocument(project), nodes };
  const selectedSet = new Set(selectedNodeIds);
  const selectedNodes = nodes.filter((node) => selectedSet.has(node.id));
  const selectionBounds = getBounds(selectedNodes);
  return {
    document,
    canvasNodes: nodes,
    selectableNodes: nodes,
    otherNodes: nodes.filter((node) => !selectedSet.has(node.id)),
    selectedNodeIds,
    selectedNodes,
    selectionBounds,
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1280,
    session: null,
    ...patch,
  };
}

function makePointer(
  point: { x: number; y: number },
  extras: Partial<CanvasToolPointerInput> = {},
): CanvasToolPointerInput {
  return {
    pointerId: 1,
    button: 0,
    point,
    clientX: point.x,
    clientY: point.y,
    viewportAnchor: { x: 0, y: 0 },
    targetNodeId: null,
    resizeHandle: null,
    rotateHandle: false,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...extras,
  };
}

function makeKey(key: string, extras: Partial<CanvasToolKeyInput> = {}): CanvasToolKeyInput {
  return {
    key,
    code: key,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...extras,
  };
}

function applyTransition(state: EditorState, transition: CanvasToolTransition): EditorState {
  let next = state;
  if (transition.createNodes && transition.createNodes.length > 0) {
    next = editorReducer(next, { type: 'add-nodes', nodes: transition.createNodes });
  }
  if (transition.commitNodes && transition.commitNodes.length > 0) {
    next = editorReducer(next, { type: 'transform-nodes', nodes: transition.commitNodes });
  }
  if (transition.selection) {
    next = editorReducer(next, { type: 'select-nodes', nodeIds: transition.selection });
  }
  return next;
}

function collectTreeStrings(vnode: unknown, out: string[] = []): string[] {
  if (vnode === null || vnode === undefined || typeof vnode === 'boolean') return out;
  if (typeof vnode === 'string' || typeof vnode === 'number') {
    out.push(String(vnode));
    return out;
  }
  if (Array.isArray(vnode)) {
    for (const item of vnode) collectTreeStrings(item, out);
    return out;
  }
  if (typeof vnode === 'object') {
    const obj = vnode as { type?: unknown; props?: { children?: unknown; [k: string]: unknown } };
    if (typeof obj.type === 'function' && obj.type.name) {
      out.push(`[Component:${obj.type.name}]`);
    }
    if (obj.props) {
      if (typeof obj.props['data-testid'] === 'string') {
        out.push(`[testid:${obj.props['data-testid']}]`);
      }
      if (obj.props.children !== undefined) {
        collectTreeStrings(obj.props.children, out);
      }
    }
  }
  return out;
}

function renderInspectorForState(state: EditorState) {
  const nodes = getActiveDocument(state.project).nodes;
  const selectedSet = new Set(state.selectedNodeIds);
  const selectedNodes = nodes.filter((node) => selectedSet.has(node.id));
  const selectedNode = state.selectedNodeIds.length === 1 ? (selectedNodes[0] ?? null) : null;
  const props: InspectorPanelProps = {
    visible: true,
    width: 292,
    isResizing: false,
    resizeHandleRef: createRef<HTMLDivElement>(),
    activeEditorId: 'main',
    selectedNode,
    selectedNodes,
    selectedCount: state.selectedNodeIds.length,
    scopedNodes: nodes,
    canRemoveFromCanvas: selectedNode !== null,
    selectedInstanceComponent: null,
    editingMasterComponent: null,
    instanceOverrideTargets: null,
    activeBreakpoint: 'desktop',
    designTokens: createDefaultDesignTokens(),
    assets: [],
    defaultFillColor: '#00E5FF',
    renderIcon: () => <span />,
    onStartResize: vi.fn(),
    onResizeDoubleClick: vi.fn(),
    onResizeKeyDown: vi.fn(),
    onCommitEdit: vi.fn(),
    onHoverHint: vi.fn(),
    onRemoveFromCanvas: vi.fn(),
    onUpdateSelected: vi.fn(),
    onUpdateSelectedStyle: vi.fn(),
    onApplyAutoLayout: vi.fn(),
    onUpdateInstanceOverride: vi.fn(),
    onUpdateInstanceVariant: vi.fn(),
    onUpdateInstanceSlot: vi.fn(),
    onUpdateMasterContract: vi.fn(),
    onResetInstanceOverrides: vi.fn(),
    onDetachInstance: vi.fn(),
    onConvertToPath: vi.fn(),
    onTogglePathClosed: vi.fn(),
    onSimplifyPath: vi.fn(),
    onChooseTool: vi.fn(),
    onQuickAdd: vi.fn(),
    onDuplicateSelection: vi.fn(),
    onCopySelection: vi.fn(),
  };
  return InspectorPanel(props);
}

describe('Parent & Child Layer Selection vs Transform Scope Separation', () => {
  it('selects only the Frame on Canvas click, renders single Frame Inspector (not MULTI), and edits Frame fill without altering children', () => {
    const { frame, child1, child2, child3, nodes } = makeFrameWithThreeChildren();
    let state = makeState(nodes);

    // Click the Frame directly on Canvas
    const down = selectTool.onPointerDown(
      makePointer({ x: 110, y: 110 }, { targetNodeId: frame.id }),
      makeContext(nodes),
    );
    expect(down.selection).toEqual([frame.id]);
    state = applyTransition(state, down);

    expect(state.selectedNodeId).toBe(frame.id);
    expect(state.selectedNodeIds).toEqual([frame.id]);

    // Inspector renders single-node editor for the Frame, NOT Multi Selection
    const frameTree = collectTreeStrings(renderInspectorForState(state));
    expect(frameTree).toContain('[Component:InspectorSelectedNodeBody]');
    expect(frameTree.join(' ')).not.toContain('MULTI');
    expect(frameTree.join(' ')).not.toContain('Multi-Selection');

    // Editing Frame fill only updates the Frame; all 3 children retain their original fills
    const editedFrame: FrameNode = {
      ...frame,
      style: { ...frame.style, fill: '#111827' },
    };
    state = editorReducer(state, { type: 'edit-node', node: editedFrame, coalesceKey: 'inspector:fill' });
    const afterNodes = getActiveDocument(state.project).nodes;
    expect((afterNodes.find((n) => n.id === frame.id) as FrameNode).style.fill).toBe('#111827');
    expect((afterNodes.find((n) => n.id === child1.id) as RectNode).style.fill).toBe('#2563eb');
    expect((afterNodes.find((n) => n.id === child2.id) as TextNode).style.fill).toBe('#0f172a');
    expect((afterNodes.find((n) => n.id === child3.id) as RectNode).style.fill).toBe('#10b981');
  });

  it('selects a Frame child directly on click so the user can edit only that child, and enters MULTI only on intentional multi-select', () => {
    const { frame, child1, child2, sibling, nodes } = makeFrameWithThreeChildren();

    // Direct click on child1 selects child1 alone
    const clickChild1 = selectTool.onPointerDown(
      makePointer({ x: 150, y: 140 }, { targetNodeId: child1.id }),
      makeContext(nodes, [frame.id]),
    );
    expect(clickChild1.selection).toEqual([child1.id]);

    const childState = makeState(nodes, clickChild1.selection);
    const childTree = collectTreeStrings(renderInspectorForState(childState));
    expect(childTree).toContain('[Component:InspectorSelectedNodeBody]');
    expect(childTree.join(' ')).not.toContain('MULTI');

    // Shift+Click and Ctrl/Cmd+Click consistently add to multi-selection
    const shiftAddChild2 = selectTool.onPointerDown(
      makePointer({ x: 150, y: 195 }, { targetNodeId: child2.id, shiftKey: true }),
      makeContext(nodes, [child1.id]),
    );
    expect(shiftAddChild2.selection).toEqual([child1.id, child2.id]);

    const ctrlAddSibling = selectTool.onPointerDown(
      makePointer({ x: 520, y: 120 }, { targetNodeId: sibling.id, ctrlKey: true }),
      makeContext(nodes, shiftAddChild2.selection!),
    );
    expect(ctrlAddSibling.selection).toEqual([child1.id, child2.id, sibling.id]);

    // Meta+Click toggles sibling back off cleanly
    const metaRemoveSibling = selectTool.onPointerDown(
      makePointer({ x: 520, y: 120 }, { targetNodeId: sibling.id, metaKey: true }),
      makeContext(nodes, ctrlAddSibling.selection!),
    );
    expect(metaRemoveSibling.selection).toEqual([child1.id, child2.id]);

    // Intentional multi-selection shows MULTI in Inspector
    const multiState = makeState(nodes, [child1.id, child2.id]);
    const multiTree = collectTreeStrings(renderInspectorForState(multiState));
    expect(multiTree).not.toContain('[Component:InspectorSelectedNodeBody]');
    expect(multiTree.join(' ')).toContain('MULTI');
  });

  it('keeps Frame selection single while moving, nudging, rotating, and Alt+cloning all 3 children as the transform scope', () => {
    const { frame, child1, child2, child3, nodes } = makeFrameWithThreeChildren();
    let state = makeState(nodes, [frame.id]);

    // 1. Drag-move selected Frame by (+40, +30)
    const down = selectTool.onPointerDown(
      makePointer({ x: 110, y: 110 }, { targetNodeId: frame.id }),
      makeContext(nodes, [frame.id]),
    );
    expect(down.selection).toEqual([frame.id]);
    const moved = selectTool.onPointerMove(
      makePointer({ x: 150, y: 140 }, { altKey: false }),
      makeContext(nodes, [frame.id], { session: down.session ?? null }),
    );
    const up = selectTool.onPointerUp(
      makePointer({ x: 150, y: 140 }),
      makeContext(nodes, [frame.id], { session: moved.session ?? down.session ?? null }),
    );
    state = applyTransition(state, up);
    expect(state.selectedNodeIds).toEqual([frame.id]);

    let afterNodes = getActiveDocument(state.project).nodes;
    expect(afterNodes.find((n) => n.id === frame.id)).toMatchObject({ x: 140, y: 130 });
    expect(afterNodes.find((n) => n.id === child1.id)).toMatchObject({ x: 160, y: 150, parentId: frame.id });
    expect(afterNodes.find((n) => n.id === child2.id)).toMatchObject({ x: 160, y: 215, parentId: frame.id });
    expect(afterNodes.find((n) => n.id === child3.id)).toMatchObject({ x: 160, y: 260, parentId: frame.id });

    // 2. Arrow-key nudge (+10px right via Shift+ArrowRight) moves Frame + all 3 children together
    const nudge = selectTool.onKeyDown(
      makeKey('ArrowRight', { shiftKey: true }),
      makeContext(afterNodes, [frame.id]),
    );
    state = applyTransition(state, nudge);
    expect(state.selectedNodeIds).toEqual([frame.id]);

    afterNodes = getActiveDocument(state.project).nodes;
    expect(afterNodes.find((n) => n.id === frame.id)?.x).toBe(150);
    expect(afterNodes.find((n) => n.id === child1.id)?.x).toBe(170);
    expect(afterNodes.find((n) => n.id === child2.id)?.x).toBe(170);
    expect(afterNodes.find((n) => n.id === child3.id)?.x).toBe(170);

    // 3. Rotate handle rotates Frame + all 3 children around Frame pivot while keeping selection [frame.id]
    const rotDown = selectTool.onPointerDown(
      makePointer({ x: 310, y: 130 }, { rotateHandle: true }),
      makeContext(afterNodes, [frame.id]),
    );
    expect(rotDown.session?.kind).toBe('select-transform');
    if (rotDown.session?.kind === 'select-transform') {
      expect(rotDown.session.ids).toEqual([frame.id, child1.id, child2.id, child3.id]);
    }
    const rotMove = selectTool.onPointerMove(
      makePointer({ x: 430, y: 250 }),
      makeContext(afterNodes, [frame.id], { session: rotDown.session ?? null }),
    );
    const rotUp = selectTool.onPointerUp(
      makePointer({ x: 430, y: 250 }),
      makeContext(afterNodes, [frame.id], { session: rotMove.session ?? null }),
    );
    expect(rotUp.commitNodes?.map((n) => n.id)).toEqual([frame.id, child1.id, child2.id, child3.id]);
    expect(rotUp.commitNodes?.every((n) => Math.abs((n.rotation || 0) - 0) > 1)).toBe(true);

    // 4. Alt+Drag clone duplicates Frame + all 3 children, remaps parentIds, and selects ONLY cloned Frame (not MULTI)
    const cloneDown = selectTool.onPointerDown(
      makePointer({ x: 160, y: 140 }, { targetNodeId: frame.id, altKey: true }),
      makeContext(afterNodes, [frame.id]),
    );
    const cloneMove = selectTool.onPointerMove(
      makePointer({ x: 260, y: 140 }, { altKey: true }),
      makeContext(afterNodes, [frame.id], { session: cloneDown.session ?? null }),
    );
    const cloneUp = selectTool.onPointerUp(
      makePointer({ x: 260, y: 140 }, { altKey: true }),
      makeContext(afterNodes, [frame.id], { session: cloneMove.session ?? null }),
    );
    expect(cloneUp.createNodes).toHaveLength(4);
    expect(cloneUp.selection).toHaveLength(1);
    const clonedFrame = cloneUp.createNodes!.find((n) => n.id === cloneUp.selection![0]);
    expect(clonedFrame?.type).toBe('frame');
    const clonedChildren = cloneUp.createNodes!.filter((n) => n.id !== clonedFrame?.id);
    expect(clonedChildren).toHaveLength(3);
    expect(clonedChildren.every((child) => child.parentId === clonedFrame?.id)).toBe(true);
  });

  it('resizes a complete Frame composition with Select tool, while Scale tool retains persistent hierarchical transforms', () => {
    const { frame, child1, child2, child3, nodes } = makeFrameWithThreeChildren();

    // Select tool (V) recalculates the full Frame composition, including child geometry and typography.
    const resizeDown = selectTool.onPointerDown(
      makePointer({ x: 420, y: 220 }, { resizeHandle: 'e' }),
      makeContext(nodes, [frame.id]),
    );
    expect(resizeDown.session?.kind).toBe('select-transform');
    if (resizeDown.session?.kind === 'select-transform') {
      expect(resizeDown.session.ids).toEqual([frame.id, child1.id, child2.id, child3.id]);
    }
    const resizeMove = selectTool.onPointerMove(
      makePointer({ x: 500, y: 220 }),
      makeContext(nodes, [frame.id], { session: resizeDown.session ?? null }),
    );
    const resizeUp = selectTool.onPointerUp(
      makePointer({ x: 500, y: 220 }),
      makeContext(nodes, [frame.id], { session: resizeMove.session ?? null }),
    );
    const stateAfterResize = applyTransition(makeState(nodes, [frame.id]), resizeUp);
    const resizedNodes = getActiveDocument(stateAfterResize.project).nodes;
    expect(resizedNodes.find((n) => n.id === frame.id)?.width).toBe(400);
    expect(resizedNodes.find((n) => n.id === child1.id)).toMatchObject({ x: 125, width: 350, parentId: frame.id });
    expect((resizedNodes.find((n) => n.id === child2.id) as TextNode).style.fontSize).toBe(22.5);
    expect(resizedNodes.find((n) => n.id === child3.id)).toMatchObject({ x: 125, width: 137.5, parentId: frame.id });

    // V2.3 Scale tool (K) applies persistent hierarchical Composition Scale on root [frame.id]
    // so all 3 children inherit visual scale via world matrices without mutating child slots/fontSize
    const scaleDown = scaleTool.onPointerDown(
      makePointer({ x: 420, y: 340 }, { resizeHandle: 'se' }),
      makeContext(nodes, [frame.id]),
    );
    expect(scaleDown.session?.kind).toBe('select-transform');
    if (scaleDown.session?.kind === 'select-transform') {
      expect(scaleDown.session.ids).toEqual([frame.id]);
    }
    const scaleMove = scaleTool.onPointerMove(
      makePointer({ x: 580, y: 460 }),
      makeContext(nodes, [frame.id], { session: scaleDown.session ?? null }),
    );
    const scaledFrame = scaleMove.previewNodes?.find((n) => n.id === frame.id);
    expect(scaledFrame).toBeDefined();
    expect(scaledFrame!.scaleX ?? 1).toBeGreaterThan(1);
    expect(scaledFrame!.scaleY ?? 1).toBeCloseTo(scaledFrame!.scaleX ?? 1, 3);
    expect(scaledFrame!.width).toBe(frame.width);
    expect(scaleMove.previewNodes).toHaveLength(1);

    const scaledMap = new Map<string, DesignNode>([
      [scaledFrame!.id, scaledFrame!],
      [child1.id, child1],
      [child2.id, child2],
      [child3.id, child3],
    ]);
    expect(transformBoxToWorldAABB(child1, computeNodeWorldMatrix(child1, scaledMap)).width).toBeGreaterThan(child1.width);
    expect(transformBoxToWorldAABB(child2, computeNodeWorldMatrix(child2, scaledMap)).width).toBeGreaterThan(child2.width);
    expect(transformBoxToWorldAABB(child3, computeNodeWorldMatrix(child3, scaledMap)).width).toBeGreaterThan(child3.width);
  });

  it('handles Layers Panel single click, child click, Shift-range, and Ctrl/Cmd toggle without subtree expansion', () => {
    const { frame, child1, child2, child3, sibling, nodes } = makeFrameWithThreeChildren();
    const rows = getLayerPanelRows(nodes, []);

    // Single click Frame row in Layers Panel selects [frame.id] ONLY
    const clickFrameRow = computeLayerSelection({
      nodeId: frame.id,
      modifiers: {},
      nodes,
      rows,
      selectedNodeIds: [],
      currentAnchorId: null,
    });
    expect(clickFrameRow.action).toBe('select');
    expect(clickFrameRow.nodeIds).toEqual([frame.id]);

    // Single click child row selects [child2.id] ONLY
    const clickChildRow = computeLayerSelection({
      nodeId: child2.id,
      modifiers: {},
      nodes,
      rows,
      selectedNodeIds: [frame.id],
      currentAnchorId: frame.id,
    });
    expect(clickChildRow.action).toBe('select');
    expect(clickChildRow.nodeIds).toEqual([child2.id]);

    // Ctrl+Click adds child3 to child2 -> [child2.id, child3.id]
    const toggleChild3 = computeLayerSelection({
      nodeId: child3.id,
      modifiers: { ctrlKey: true },
      nodes,
      rows,
      selectedNodeIds: [child2.id],
      currentAnchorId: child2.id,
    });
    expect(toggleChild3.action).toBe('select');
    expect(toggleChild3.nodeIds).toEqual([child2.id, child3.id]);

    // Ctrl+Click frame adds ONLY frame.id (does NOT implicitly add child1!)
    const toggleFrame = computeLayerSelection({
      nodeId: frame.id,
      modifiers: { metaKey: true },
      nodes,
      rows,
      selectedNodeIds: [sibling.id],
      currentAnchorId: sibling.id,
    });
    expect(toggleFrame.nodeIds).toEqual([frame.id, sibling.id]);
    expect(toggleFrame.nodeIds).not.toContain(child1.id);
  });

  it('handles nested Frames, Groups, Auto Layout, marquee/lasso, grouping/ungrouping, and undo/redo cleanly', () => {
    const outerFrame: FrameNode = {
      ...createFrameNode(0),
      id: 'outer-frame',
      name: 'Outer Frame',
      x: 20,
      y: 20,
      width: 400,
      height: 300,
      layout: {
        mode: 'flex',
        direction: 'column',
        gap: 12,
        padding: { top: 16, right: 16, bottom: 16, left: 16 },
        justifyContent: 'start',
        alignItems: 'stretch',
      },
    };
    const innerFrame: FrameNode = {
      ...createFrameNode(1),
      id: 'inner-frame',
      name: 'Inner Frame',
      parentId: outerFrame.id,
      x: 36,
      y: 36,
      width: 240,
      height: 120,
    };
    const leaf: RectNode = {
      ...createRectNode(2),
      id: 'nested-leaf',
      name: 'Nested Leaf',
      parentId: innerFrame.id,
      x: 50,
      y: 50,
      width: 80,
      height: 40,
    };
    const freeA: RectNode = { ...createRectNode(3), id: 'free-a', name: 'Free A', x: 500, y: 40, width: 60, height: 60 };
    const freeB: RectNode = { ...createRectNode(4), id: 'free-b', name: 'Free B', x: 580, y: 40, width: 60, height: 60 };
    const initialNodes: DesignNode[] = [outerFrame, innerFrame, leaf, freeA, freeB];

    // Nested Frames: clicking each layer selects ONLY that layer
    expect(getCanvasClickSelectionIds(initialNodes, outerFrame.id)).toEqual([outerFrame.id]);
    expect(getCanvasClickSelectionIds(initialNodes, innerFrame.id)).toEqual([innerFrame.id]);
    expect(getCanvasClickSelectionIds(initialNodes, leaf.id)).toEqual([leaf.id]);

    // Grouping freeA + freeB selects ONLY the newly created Group (not MULTI)
    let state = makeState(initialNodes, [freeA.id, freeB.id]);
    state = editorReducer(state, { type: 'group-layers', nodeIds: [freeA.id, freeB.id] });
    const groupedNodes = getActiveDocument(state.project).nodes;
    const createdGroup = groupedNodes.find((n) => n.type === 'group');
    expect(createdGroup).toBeTruthy();
    expect(state.selectedNodeIds).toEqual([createdGroup!.id]);
    expect(state.selectedNodeId).toBe(createdGroup!.id);

    // Clicking a child inside the Group selects ONLY [createdGroup.id]; double-click & Direct Selection select [freeA.id]
    expect(getCanvasClickSelectionIds(groupedNodes, freeA.id)).toEqual([createdGroup!.id]);
    const dblGroupChild = selectTool.onPointerDown(
      makePointer({ x: 520, y: 60 }, { targetNodeId: freeA.id, detail: 2 }),
      makeContext(groupedNodes, [createdGroup!.id]),
    );
    expect(dblGroupChild.selection).toEqual([freeA.id]);
    const directGroupChild = directSelectionTool.onPointerDown(
      makePointer({ x: 520, y: 60 }, { targetNodeId: freeA.id }),
      makeContext(groupedNodes),
    );
    expect(directGroupChild.selection).toEqual([freeA.id]);

    // Resizing the Group scales its children together while keeping selection [createdGroup.id]
    const groupResize = selectTool.onPointerDown(
      makePointer({ x: 640, y: 100 }, { resizeHandle: 'se' }),
      makeContext(groupedNodes, [createdGroup!.id]),
    );
    expect(groupResize.session?.kind).toBe('select-transform');
    if (groupResize.session?.kind === 'select-transform') {
      expect(groupResize.session.ids).toEqual([createdGroup!.id, freeA.id, freeB.id]);
    }

    // Lasso over outerFrame's corner (without touching leaf) does NOT expand untouched descendants
    const lDown = lassoSelectionTool.onPointerDown(makePointer({ x: 15, y: 15 }), makeContext(groupedNodes));
    const lMove1 = lassoSelectionTool.onPointerMove(makePointer({ x: 30, y: 15 }), makeContext(groupedNodes, [], { session: lDown.session ?? null }));
    const lMove2 = lassoSelectionTool.onPointerMove(makePointer({ x: 30, y: 30 }), makeContext(groupedNodes, [], { session: lMove1.session ?? null }));
    const lUp = lassoSelectionTool.onPointerUp(makePointer({ x: 15, y: 30 }), makeContext(groupedNodes, [], { session: lMove2.session ?? null }));
    expect(lUp.selection).toEqual([outerFrame.id]);

    // Ungrouping restores freeA and freeB to root, and Undo/Redo restores Group & selection cleanly
    state = editorReducer(state, { type: 'ungroup-layers', nodeIds: [createdGroup!.id] });
    expect(getActiveDocument(state.project).nodes.some((n) => n.type === 'group')).toBe(false);
    expect(state.selectedNodeIds).toEqual([freeA.id, freeB.id]);

    state = editorReducer(state, { type: 'undo' });
    expect(getActiveDocument(state.project).nodes.some((n) => n.id === createdGroup!.id)).toBe(true);
    state = editorReducer(state, { type: 'redo' });
    expect(getActiveDocument(state.project).nodes.some((n) => n.id === createdGroup!.id)).toBe(false);

    // UI hint bar and keyboard shortcut cheat sheet reflect consistent Shift & Ctrl/Cmd multi-select
    expect(DEFAULT_TOOLBAR_HINT.description).toContain('only that layer');
    expect(DEFAULT_TOOLBAR_HINT.shortcuts.join(' ')).toContain('MULTI-SELECT');
    const shiftShortcut = STUDIO_KEYBOARD_SHORTCUTS.find((s) => s.id === 'layers-exact-select');
    expect(shiftShortcut?.description).toContain('multi-selection');
  });
});
