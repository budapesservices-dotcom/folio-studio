import { describe, expect, it } from 'vitest';
import { createFrameNode, createInitialProject, createRectNode } from '../src/core/document/factory';
import { applyMatrixToPoint, applyMatrixToVector, computeAncestorChainMatrix, computeNodeWorldMatrix, transformBoxToWorldCorners, worldDeltaToParentLocal } from '../src/core/transform';
import { moveLayer } from '../src/core/document/layers';
import { getActiveDocument, getActivePage } from '../src/core/document/project';
import type { DesignNode, FolioDocument, FrameNode, NodeLayoutConfig, RectNode } from '../src/core/document/types';
import { validateProject } from '../src/core/document/validation';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { createToolOperationExecutor } from '../src/app/toolOperationExecutor';
import { extractToolOperationsFromTransition } from '../src/core/tools/operationContract';
import { evaluateToolOperationBatch } from '../src/engines/canvas/geometryEngine';
import {
  buildAutoLayoutReorderPreviewNodes,
  buildAutoLayoutScrubPreviewNodes,
  computeAutoLayoutHandles,
  computeScrubbedGap,
  computeScrubbedPadding,
  getVisualFlowChildren,
  resolveAutoLayoutKeyboardReorder,
  resolveAutoLayoutReorder,
  resolveNativeMoveForVisualSlot,
} from '../src/engines/canvas/autoLayoutHandles';
import { selectTool } from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolKeyInput, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';
import { computeAutoLayoutNodes } from '../src/engines/layout/autoLayout';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';

function makeFrame(
  id: string,
  x: number,
  y: number,
  width: number,
  height: number,
  layout: NodeLayoutConfig,
  extra: Partial<FrameNode> = {},
): FrameNode {
  return {
    ...createFrameNode(0),
    id,
    name: id,
    x,
    y,
    width,
    height,
    layout,
    ...extra,
  };
}

function makeChild(
  id: string,
  parentId: string,
  width: number,
  height: number,
  extra: Partial<RectNode> = {},
): RectNode {
  return {
    ...createRectNode(0),
    id,
    name: id,
    parentId,
    x: 0,
    y: 0,
    width,
    height,
    ...extra,
  };
}

function makeFlexLayout(overrides: Partial<NodeLayoutConfig> = {}): NodeLayoutConfig {
  return {
    mode: 'flex',
    direction: 'row',
    wrap: 'nowrap',
    justifyContent: 'start',
    alignItems: 'start',
    gap: 16,
    padding: { top: 20, right: 20, bottom: 20, left: 20 },
    paddingMode: 'uniform',
    ...overrides,
  };
}

function makeGridLayout(overrides: Partial<NodeLayoutConfig> = {}): NodeLayoutConfig {
  return {
    mode: 'grid',
    direction: 'row',
    wrap: 'nowrap',
    justifyContent: 'start',
    alignItems: 'start',
    gap: 16,
    columnGap: 16,
    rowGap: 12,
    gridColumns: 2,
    padding: { top: 24, right: 24, bottom: 24, left: 24 },
    paddingMode: 'uniform',
    ...overrides,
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
    smartHandleHit: null,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    detail: 1,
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

function makeToolContext(nodes: DesignNode[], patch: Partial<CanvasToolContext> = {}): CanvasToolContext {
  const document: FolioDocument = { ...getActiveDocument(createInitialProject()), nodes };
  return {
    document,
    canvasNodes: nodes,
    selectableNodes: nodes,
    otherNodes: nodes,
    selectedNodeIds: [],
    selectedNodes: [],
    selectionBounds: null,
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1200,
    session: null,
    ...patch,
  };
}

describe('On-Canvas Auto-Layout Direct Manipulation · Pure Geometry & Math', () => {
  it('computes Padding and Gap handles for Flex Row, Flex Column, Wrapped Flex, and CSS Grid', () => {
    const rowFrame = makeFrame('row-frame', 100, 100, 420, 140, makeFlexLayout({ gap: 20 }));
    const a = makeChild('a', 'row-frame', 100, 60);
    const b = makeChild('b', 'row-frame', 100, 60);
    const c = makeChild('c', 'row-frame', 100, 60);
    const solvedRow = computeAutoLayoutNodes([rowFrame, a, b, c]);
    const solvedRowFrame = solvedRow.find((n) => n.id === 'row-frame')!;

    const rowHandles = computeAutoLayoutHandles(solvedRowFrame, solvedRow, 1);
    expect(rowHandles).not.toBeNull();
    expect(rowHandles!.paddingHandles.map((h) => h.edge)).toEqual(['top', 'bottom', 'left', 'right']);
    expect(rowHandles!.gapHandles).toHaveLength(2);
    expect(rowHandles!.gapHandles.every((h) => h.axis === 'horizontal' && h.barOrientation === 'vertical')).toBe(true);
    expect(rowHandles!.horizontalGapZones).toHaveLength(2);
    expect(rowHandles!.verticalGapZones).toHaveLength(0);

    // Column flex
    const colFrame = makeFrame('col-frame', 0, 0, 200, 320, makeFlexLayout({ direction: 'column', gap: 14 }));
    const ca = makeChild('ca', 'col-frame', 120, 60);
    const cb = makeChild('cb', 'col-frame', 120, 60);
    const solvedCol = computeAutoLayoutNodes([colFrame, ca, cb]);
    const colHandles = computeAutoLayoutHandles(solvedCol[0], solvedCol, 1)!;
    expect(colHandles.gapHandles).toHaveLength(1);
    expect(colHandles.gapHandles[0].axis).toBe('vertical');
    expect(colHandles.gapHandles[0].barOrientation).toBe('horizontal');

    // Wrapped flex exposes both main-axis horizontal gaps and cross-axis vertical row gap
    const wrapFrame = makeFrame('wrap-frame', 0, 0, 260, 240, makeFlexLayout({ wrap: 'wrap', gap: 12, rowGap: 18 }));
    const w1 = makeChild('w1', 'wrap-frame', 100, 60);
    const w2 = makeChild('w2', 'wrap-frame', 100, 60);
    const w3 = makeChild('w3', 'wrap-frame', 100, 60);
    const solvedWrap = computeAutoLayoutNodes([wrapFrame, w1, w2, w3]);
    const wrapHandles = computeAutoLayoutHandles(solvedWrap[0], solvedWrap, 1)!;
    expect(wrapHandles.gapHandles.some((h) => h.axis === 'horizontal')).toBe(true);
    expect(wrapHandles.gapHandles.some((h) => h.axis === 'vertical' && h.value === 18)).toBe(true);

    // CSS Grid 2x2 exposes both horizontal (columnGap) and vertical (rowGap) handles
    const gridFrame = makeFrame('grid-frame', 0, 0, 340, 260, makeGridLayout());
    const g1 = makeChild('g1', 'grid-frame', 100, 80);
    const g2 = makeChild('g2', 'grid-frame', 100, 80);
    const g3 = makeChild('g3', 'grid-frame', 100, 80);
    const g4 = makeChild('g4', 'grid-frame', 100, 80);
    const solvedGrid = computeAutoLayoutNodes([gridFrame, g1, g2, g3, g4]);
    const gridHandles = computeAutoLayoutHandles(solvedGrid[0], solvedGrid, 1)!;
    expect(gridHandles.layoutMode).toBe('grid');
    expect(gridHandles.gapHandles.filter((h) => h.axis === 'horizontal')).toHaveLength(2);
    expect(gridHandles.gapHandles.filter((h) => h.axis === 'vertical')).toHaveLength(1);
    expect(gridHandles.gapHandles.every((h) => h.isGrid)).toBe(true);
  });

  it('suppresses Gap handles on distributed justifyContent, ignores absolute/hidden children, and hides on tiny containers', () => {
    for (const justify of ['space-between', 'space-around', 'space-evenly'] as const) {
      const frame = makeFrame('dist', 0, 0, 360, 120, makeFlexLayout({ justifyContent: justify }));
      const a = makeChild('a', 'dist', 80, 60);
      const b = makeChild('b', 'dist', 80, 60);
      const solved = computeAutoLayoutNodes([frame, a, b]);
      const handles = computeAutoLayoutHandles(solved[0], solved, 1)!;
      expect(handles.paddingHandles).toHaveLength(4);
      expect(handles.gapHandles).toHaveLength(0);
    }

    // Absolute & hidden children are excluded from flow gap calculation
    const frame = makeFrame('mixed', 0, 0, 360, 120, makeFlexLayout({ gap: 16 }));
    const visibleFlow = makeChild('flow-1', 'mixed', 80, 60);
    const absChild = makeChild('abs-1', 'mixed', 40, 40, { layoutChild: { position: 'absolute' } });
    const hiddenChild = makeChild('hid-1', 'mixed', 80, 60, { visible: false });
    const solvedMixed = computeAutoLayoutNodes([frame, visibleFlow, absChild, hiddenChild]);
    const mixedHandles = computeAutoLayoutHandles(solvedMixed[0], solvedMixed, 1)!;
    expect(mixedHandles.gapHandles).toHaveLength(0);

    // Tiny container < 36px suppresses handles to avoid crowding resize handles
    const tiny = makeFrame('tiny', 0, 0, 30, 30, makeFlexLayout());
    expect(computeAutoLayoutHandles(tiny, [tiny], 1)).toBeNull();

    // Zoom-invariant hitboxes scale inversely with zoom
    const normal = makeFrame('zoom-frame', 0, 0, 300, 120, makeFlexLayout());
    const handles1x = computeAutoLayoutHandles(normal, [normal], 1)!;
    const handlesHalfZoom = computeAutoLayoutHandles(normal, [normal], 2)!;
    expect(handlesHalfZoom.paddingHandles[0].hitRect.height).toBeCloseTo(handles1x.paddingHandles[0].hitRect.height * 2, 5);
  });

  it('computes scrubbed Padding accurately with Alt pair, Shift uniform, Ctrl/Cmd 4px snap, clamp >= 0, and double-click reset', () => {
    const base = makeFlexLayout({ padding: { top: 16, right: 16, bottom: 16, left: 16 } });

    // Single edge (top pulls down +14 => 30)
    const single = computeScrubbedPadding(base, 'top', 0, 14);
    expect(single.nextLayout.padding).toEqual({ top: 30, right: 16, bottom: 16, left: 16 });
    expect(single.nextLayout.paddingMode).toBe('per-side');
    expect(single.activeEdges).toEqual(['top']);
    expect(single.hudLabel).toBe('Top: 30px');

    // Bottom pulls UP (-10 => inward +10 => 26) with Alt => top & bottom synced
    const altPair = computeScrubbedPadding(base, 'bottom', 0, -10, { altKey: true });
    expect(altPair.nextLayout.padding).toEqual({ top: 26, right: 16, bottom: 26, left: 16 });
    expect(altPair.activeEdges).toEqual(['top', 'bottom']);
    expect(altPair.hudLabel).toBe('V-Pad: 26px');

    // Right pulls LEFT (-7 => inward +7 => 23) with Shift + 4px snap => 24 uniform
    const shiftSnap = computeScrubbedPadding(base, 'right', -7, 0, { shiftKey: true, snapKey: true });
    expect(shiftSnap.nextLayout.padding).toEqual({ top: 24, right: 24, bottom: 24, left: 24 });
    expect(shiftSnap.nextLayout.paddingMode).toBe('uniform');
    expect(shiftSnap.activeEdges).toEqual(['top', 'right', 'bottom', 'left']);
    expect(shiftSnap.hudLabel).toBe('Padding: 24px');

    // Outward past 0 clamps at 0
    const clamped = computeScrubbedPadding(base, 'left', -999, 0);
    expect(clamped.nextLayout.padding.left).toBe(0);

    // Double-click resetZero
    const reset = computeScrubbedPadding(base, 'left', 0, 0, { resetZero: true, shiftKey: true });
    expect(reset.nextLayout.padding).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it('computes scrubbed Gap for Flex main/cross axis and CSS Grid independent & Shift-linked axes', () => {
    const flex = makeFlexLayout({ direction: 'row', gap: 16, wrap: 'wrap', rowGap: 12 });
    const flexMain = computeScrubbedGap(flex, 'horizontal', 10, 0);
    expect(flexMain.nextLayout.gap).toBe(26);
    expect(flexMain.hudLabel).toBe('Gap: 26px');

    const flexCross = computeScrubbedGap(flex, 'vertical', 0, 9, { snapKey: true });
    expect(flexCross.nextLayout.rowGap).toBe(20); // 12 + 9 = 21 -> snapped to 20
    expect(flexCross.hudLabel).toBe('Row Gap: 20px');

    const grid = makeGridLayout({ gap: 16, columnGap: 16, rowGap: 12 });
    const gridCol = computeScrubbedGap(grid, 'horizontal', 8, 0);
    expect(gridCol.nextLayout.columnGap).toBe(24);
    expect(gridCol.nextLayout.rowGap).toBe(12);
    expect(gridCol.hudLabel).toBe('Col Gap: 24px');

    const gridRow = computeScrubbedGap(grid, 'vertical', 0, -4);
    expect(gridRow.nextLayout.rowGap).toBe(8);
    expect(gridRow.nextLayout.columnGap).toBe(16);
    expect(gridRow.hudLabel).toBe('Row Gap: 8px');

    const gridLinked = computeScrubbedGap(grid, 'horizontal', 12, 0, { shiftKey: true });
    expect(gridLinked.nextLayout.columnGap).toBe(28);
    expect(gridLinked.nextLayout.rowGap).toBe(28);
    expect(gridLinked.nextLayout.gap).toBe(28);
    expect(gridLinked.hudLabel).toBe('Gap: 28px');

    const gridReset = computeScrubbedGap(grid, 'vertical', 0, 0, { resetZero: true });
    expect(gridReset.nextLayout.rowGap).toBe(0);
  });

  it('maps visual Drag-to-Reorder slots to exact Folio moveLayer paint-order calls across Flex Row, Column, Reverse, and CSS Grid', () => {
    const verifyReorderSequence = (
      layout: NodeLayoutConfig,
      frameW: number,
      frameH: number,
      dragId: string,
      targetPointer: { x: number; y: number },
      expectedVisualOrder: string[],
    ) => {
      const container = makeFrame('box', 0, 0, frameW, frameH, layout);
      const n1 = makeChild('n1', 'box', 80, 60);
      const n2 = makeChild('n2', 'box', 80, 60);
      const n3 = makeChild('n3', 'box', 80, 60);
      const n4 = makeChild('n4', 'box', 80, 60);
      const solved = computeAutoLayoutNodes([container, n1, n2, n3, n4]);
      const solvedBox = solved.find((n) => n.id === 'box')!;
      const dragged = solved.find((n) => n.id === dragId)!;

      const slot = resolveAutoLayoutReorder(solvedBox, dragged, targetPointer, solved);
      expect(slot).not.toBeNull();
      expect(slot!.move).not.toBeNull();

      const moved = moveLayer(solved, dragged.id, slot!.move!.targetId, slot!.move!.position);
      const resolvedAfter = computeAutoLayoutNodes(moved);
      const visualAfter = getVisualFlowChildren(
        resolvedAfter.find((n) => n.id === 'box')!,
        resolvedAfter,
      ).map((n) => n.id);
      expect(visualAfter).toEqual(expectedVisualOrder);
    };

    // Flex Row: visual [n1, n2, n3, n4]; drag n1 to far right -> [n2, n3, n4, n1]
    verifyReorderSequence(
      makeFlexLayout({ direction: 'row', gap: 16 }),
      500,
      120,
      'n1',
      { x: 420, y: 50 },
      ['n2', 'n3', 'n4', 'n1'],
    );

    // Flex Row: drag n4 to far left -> [n4, n1, n2, n3]
    verifyReorderSequence(
      makeFlexLayout({ direction: 'row', gap: 16 }),
      500,
      120,
      'n4',
      { x: 25, y: 50 },
      ['n4', 'n1', 'n2', 'n3'],
    );

    // Flex Column: visual [n1, n2, n3, n4]; drag n1 to bottom -> [n2, n3, n4, n1]
    verifyReorderSequence(
      makeFlexLayout({ direction: 'column', gap: 12 }),
      160,
      380,
      'n1',
      { x: 60, y: 310 },
      ['n2', 'n3', 'n4', 'n1'],
    );

    // Flex Row-Reverse: logical [n1, n2, n3, n4] renders visually as [n4, n3, n2, n1]
    // Dragging visually leftmost item (n4) to far right -> visual [n3, n2, n1, n4]
    verifyReorderSequence(
      makeFlexLayout({ direction: 'row-reverse', gap: 16 }),
      500,
      120,
      'n4',
      { x: 420, y: 50 },
      ['n3', 'n2', 'n1', 'n4'],
    );

    // CSS Grid 2x2: [n1, n2 / n3, n4]; drag n1 to right of n4 (bottom-right) -> [n2, n3, n4, n1]
    verifyReorderSequence(
      makeGridLayout({ gridColumns: 2, columnGap: 16, rowGap: 16 }),
      260,
      220,
      'n1',
      { x: 220, y: 150 },
      ['n2', 'n3', 'n4', 'n1'],
    );
  });

  it('keeps Flex drag-to-reorder slots, escape margin, drag preview, and indicator attached to a scaled + rotated Frame', () => {
    const container = makeFrame(
      'transformed-row',
      60,
      60,
      440,
      160,
      makeFlexLayout({ direction: 'row', gap: 16 }),
      { scaleX: 1.75, scaleY: 0.65, rotation: 17, transformOrigin: 'top-left' },
    );
    const card1 = makeChild('transformed-card-1', container.id, 90, 60);
    const card2 = makeChild('transformed-card-2', container.id, 90, 60);
    const card3 = makeChild('transformed-card-3', container.id, 90, 60);
    const nodes = computeAutoLayoutNodes([container, card1, card2, card3]);
    const box = nodes.find((node) => node.id === container.id)!;
    const first = nodes.find((node) => node.id === card1.id)!;
    const third = nodes.find((node) => node.id === card3.id)!;
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const worldMatrix = computeNodeWorldMatrix(box, nodeById);

    // The pointer coordinates are world-space, while the layout solver owns Frame-local slots.
    const localStart = { x: first.x + 20, y: first.y + 20 };
    const localTarget = { x: third.x + third.width - 10, y: third.y + 25 };
    const worldStart = applyMatrixToPoint(worldMatrix, localStart);
    const worldTarget = applyMatrixToPoint(worldMatrix, localTarget);

    const localSlot = resolveAutoLayoutReorder(box, first, localTarget, nodes)!;
    const transformedSlot = resolveAutoLayoutReorder(
      box,
      first,
      worldTarget,
      nodes,
      undefined,
      undefined,
      nodeById,
    )!;
    expect(transformedSlot.visualSlotIndex).toBe(localSlot.visualSlotIndex);
    expect(transformedSlot.hudText).toBe('Move to #3');
    const expectedLineStart = applyMatrixToPoint(worldMatrix, {
      x: localSlot.indicatorLine.x1,
      y: localSlot.indicatorLine.y1,
    });
    const expectedLineEnd = applyMatrixToPoint(worldMatrix, {
      x: localSlot.indicatorLine.x2,
      y: localSlot.indicatorLine.y2,
    });
    expect(transformedSlot.indicatorLine.x1).toBeCloseTo(expectedLineStart.x, 3);
    expect(transformedSlot.indicatorLine.y1).toBeCloseTo(expectedLineStart.y, 3);
    expect(transformedSlot.indicatorLine.x2).toBeCloseTo(expectedLineEnd.x, 3);
    expect(transformedSlot.indicatorLine.y2).toBeCloseTo(expectedLineEnd.y, 3);

    // The 28px world escape threshold must not become 28 unscaled layout units.
    const escapedLocal = { x: box.x + box.width + 35, y: box.y + box.height / 2 };
    const escapedWorld = applyMatrixToPoint(worldMatrix, escapedLocal);
    expect(resolveAutoLayoutReorder(box, first, escapedWorld, nodes, undefined, undefined, nodeById)).toBeNull();

    const ctx = makeToolContext(nodes, {
      selectedNodeIds: [first.id],
      selectedNodes: [first],
      staticNodeById: nodeById,
    });
    const down = selectTool.onPointerDown(
      makePointer(worldStart, { targetNodeId: first.id }),
      ctx,
    );
    expect(down.session?.kind).toBe('select-transform');

    const moved = selectTool.onPointerMove(
      makePointer(worldTarget),
      { ...ctx, session: down.session ?? null },
    );
    const overlay = selectTool.renderOverlay({ ...ctx, session: moved.session ?? null });
    expect(overlay?.kind).toBe('autolayout-reorder');
    if (overlay?.kind === 'autolayout-reorder') {
      expect(overlay.slot.visualSlotIndex).toBe(2);
      expect(overlay.containerCorners).toHaveLength(4);
      const expectedCorners = transformBoxToWorldCorners(
        { x: box.x, y: box.y, width: box.width, height: box.height },
        worldMatrix,
      );
      overlay.containerCorners!.forEach((point, index) => {
        expect(point.x).toBeCloseTo(expectedCorners[index].x, 3);
        expect(point.y).toBeCloseTo(expectedCorners[index].y, 3);
      });
    }

    // Live dragged ghost must use the inverse parent transform, not raw world dx/dy.
    const dx = worldTarget.x - worldStart.x;
    const dy = worldTarget.y - worldStart.y;
    const localDelta = worldDeltaToParentLocal(
      computeAncestorChainMatrix(first, nodeById),
      { x: dx, y: dy },
    )!;
    const previewFirst = moved.previewNodes?.find((node) => node.id === first.id);
    expect(previewFirst?.x).toBeCloseTo(first.x + localDelta.x, 2);
    expect(previewFirst?.y).toBeCloseTo(first.y + localDelta.y, 2);
  });

  it('returns null when Drag-to-Reorder escapes beyond 28px margin, and reports no-op when hovering original slot', () => {
    const container = makeFrame('row', 100, 100, 360, 120, makeFlexLayout({ gap: 16 }));
    const a = makeChild('a', 'row', 80, 60);
    const b = makeChild('b', 'row', 80, 60);
    const c = makeChild('c', 'row', 80, 60);
    const solved = computeAutoLayoutNodes([container, a, b, c]);
    const box = solved[0];
    const nodeA = solved.find((n) => n.id === 'a')!;

    // Staying over slot #1 is a no-op
    const sameSlot = resolveAutoLayoutReorder(box, nodeA, { x: 130, y: 150 }, solved);
    expect(sameSlot).not.toBeNull();
    expect(sameSlot!.isNoOp).toBe(true);
    expect(sameSlot!.move).toBeNull();
    expect(sameSlot!.hudText).toBe('Slot #1');

    // Escaping > 28px below container exits reorder mode
    const escaped = resolveAutoLayoutReorder(box, nodeA, { x: 200, y: 100 + 120 + 35 }, solved);
    expect(escaped).toBeNull();

    // Direct helper check for no-op slot
    expect(resolveNativeMoveForVisualSlot(box, [nodeA, solved[2], solved[3]], 'a', 0)).toBeNull();
  });

  it('resolves keyboard Arrow reordering for Flex Row, Flex Column, Flex Row-Reverse, and CSS Grid', () => {
    const row = makeFrame('row', 0, 0, 400, 100, makeFlexLayout({ direction: 'row' }));
    const a = makeChild('a', 'row', 80, 60);
    const b = makeChild('b', 'row', 80, 60);
    const c = makeChild('c', 'row', 80, 60);
    const solvedRow = computeAutoLayoutNodes([row, a, b, c]);

    // Move 'a' right -> slot #2
    const rightMove = resolveAutoLayoutKeyboardReorder(solvedRow[0], solvedRow[1], 'ArrowRight', solvedRow);
    expect(rightMove).not.toBeNull();
    expect(rightMove!.displaySlotNumber).toBe(2);
    const afterRight = moveLayer(solvedRow, 'a', rightMove!.targetId, rightMove!.position);
    expect(getVisualFlowChildren(afterRight[0], afterRight).map((n) => n.id)).toEqual(['b', 'a', 'c']);

    // Pressing ArrowUp in a horizontal flex row is ignored
    expect(resolveAutoLayoutKeyboardReorder(solvedRow[0], solvedRow[1], 'ArrowUp', solvedRow)).toBeNull();
    // Pressing ArrowLeft on first item is ignored
    expect(resolveAutoLayoutKeyboardReorder(solvedRow[0], solvedRow[1], 'ArrowLeft', solvedRow)).toBeNull();

    // CSS Grid 2x2: pressing ArrowDown on slot 0 jumps by gridColumns (2) to slot 2
    const grid = makeFrame('grid', 0, 0, 300, 240, makeGridLayout({ gridColumns: 2 }));
    const g1 = makeChild('g1', 'grid', 80, 60);
    const g2 = makeChild('g2', 'grid', 80, 60);
    const g3 = makeChild('g3', 'grid', 80, 60);
    const g4 = makeChild('g4', 'grid', 80, 60);
    const solvedGrid = computeAutoLayoutNodes([grid, g1, g2, g3, g4]);

    const gridDown = resolveAutoLayoutKeyboardReorder(solvedGrid[0], solvedGrid[1], 'ArrowDown', solvedGrid);
    expect(gridDown).not.toBeNull();
    expect(gridDown!.displaySlotNumber).toBe(3);
    const afterGridDown = moveLayer(solvedGrid, 'g1', gridDown!.targetId, gridDown!.position);
    expect(getVisualFlowChildren(afterGridDown[0], afterGridDown).map((n) => n.id)).toEqual(['g2', 'g3', 'g1', 'g4']);
  });


  it('resizes a Freeform Frame as one responsive hierarchy, including nested Frame contents and spacing', () => {
    const freeformLayout: NodeLayoutConfig = {
      mode: 'none', direction: 'column', gap: 0,
      padding: { top: 12, right: 16, bottom: 12, left: 16 },
    };
    const parent = makeFrame('parent', 100, 100, 400, 260, freeformLayout);
    const nested = makeFrame('nested', 140, 130, 220, 180,
      makeFlexLayout({ direction: 'row', gap: 20, padding: { top: 12, right: 20, bottom: 12, left: 20 } }),
      { parentId: 'parent', layoutChild: { widthMode: 'fixed', heightMode: 'fixed' } });
    const first = makeChild('first', 'nested', 80, 60, { x: 160, y: 150 });
    const second = makeChild('second', 'nested', 80, 60, { x: 260, y: 150 });
    const initial = computeAutoLayoutNodes([parent, nested, first, second]);
    const initialParent = initial.find((node) => node.id === 'parent')!;
    const ctx = makeToolContext(initial, {
      selectedNodeIds: ['parent'], selectedNodes: [initialParent],
      selectionBounds: { x: 100, y: 100, width: 400, height: 260 },
    });
    const down = selectTool.onPointerDown(makePointer({ x: 500, y: 230 }, { resizeHandle: 'e' }), ctx);
    expect(down.session?.kind).toBe('select-transform');
    const moved = selectTool.onPointerMove(makePointer({ x: 700, y: 230 }, { ctrlKey: true }),
      { ...ctx, session: down.session ?? null });
    const preview = moved.previewNodes ?? [];
    const parentPreview = preview.find((node) => node.id === 'parent')!;
    const nestedPreview = preview.find((node) => node.id === 'nested')!;
    const firstPreview = preview.find((node) => node.id === 'first')!;
    const secondPreview = preview.find((node) => node.id === 'second')!;
    expect(parentPreview.width).toBeCloseTo(600, 3);
    expect(nestedPreview.x).toBeCloseTo(160, 3);
    expect(nestedPreview.width).toBeCloseTo(330, 3);
    expect(nestedPreview.layout?.gap).toBeCloseTo(30, 3);
    expect(nestedPreview.layout?.padding).toEqual({ top: 12, right: 30, bottom: 12, left: 30 });
    expect(firstPreview.width).toBeCloseTo(120, 3);
    expect(firstPreview.x).toBeCloseTo(190, 3);
    expect(secondPreview.width).toBeCloseTo(120, 3);
    expect(secondPreview.x).toBeCloseTo(340, 3);
    const up = selectTool.onPointerUp(makePointer({ x: 700, y: 230 }, { ctrlKey: true }),
      { ...ctx, session: moved.session ?? null });
    expect(up.commitNodes?.map((node) => node.id)).toEqual(['parent', 'nested', 'first', 'second']);
  });

  it('snaps mirrored and 180-degree Frame resize handles through the affine Select path', () => {
    const cases: Array<{
      id: string;
      transform: Partial<FrameNode>;
      handle: 'e' | 's';
      expectedSnapHandle: 'w' | 'n';
      localDelta: { x: number; y: number };
      grows: 'width' | 'height';
    }> = [
      {
        id: 'rotated-180',
        transform: { rotation: 180 },
        handle: 'e',
        expectedSnapHandle: 'w',
        localDelta: { x: 24, y: 0 },
        grows: 'width',
      },
      {
        id: 'mirror-x',
        transform: { scaleX: -1 },
        handle: 'e',
        expectedSnapHandle: 'w',
        localDelta: { x: 24, y: 0 },
        grows: 'width',
      },
      {
        id: 'mirror-y',
        transform: { scaleY: -1 },
        handle: 's',
        expectedSnapHandle: 'n',
        localDelta: { x: 0, y: 24 },
        grows: 'height',
      },
    ];

    for (const scenario of cases) {
      const frame = makeFrame(
        scenario.id,
        180,
        120,
        220,
        140,
        makeFlexLayout(),
        scenario.transform,
      );
      const initialNodeById = new Map<string, DesignNode>([[frame.id, frame]]);
      const worldMatrix = computeNodeWorldMatrix(frame, initialNodeById);
      const corners = transformBoxToWorldCorners(
        { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
        worldMatrix,
      );
      const start = scenario.handle === 'e'
        ? { x: (corners[1].x + corners[2].x) / 2, y: (corners[1].y + corners[2].y) / 2 }
        : { x: (corners[2].x + corners[3].x) / 2, y: (corners[2].y + corners[3].y) / 2 };
      const xs = corners.map((point) => point.x);
      const ys = corners.map((point) => point.y);
      const bounds = {
        x: Math.min(...xs),
        y: Math.min(...ys),
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
      };

      // Put a real target edge 21 units along the 24-unit drag. The active
      // handle must stop on this edge rather than using the opposite AABB side.
      const rawWorldDelta = applyMatrixToVector(worldMatrix, scenario.localDelta);
      const snapAxis = scenario.grows === 'width' ? 'x' : 'y';
      const targetPosition = start[snapAxis] + rawWorldDelta[snapAxis] * (21 / 24);
      const snapTarget = {
        ...createRectNode(0),
        id: `${scenario.id}-snap-target`,
        name: `${scenario.id}-snap-target`,
        x: scenario.grows === 'width' ? targetPosition - 100 : start.x - 80,
        y: scenario.grows === 'height' ? targetPosition - 100 : start.y - 70,
        width: scenario.grows === 'width' ? 100 : 160,
        height: scenario.grows === 'height' ? 100 : 140,
      };
      const sceneNodes: DesignNode[] = [frame, snapTarget];
      const nodeById = new Map(sceneNodes.map((node) => [node.id, node]));
      const ctx = makeToolContext(sceneNodes, {
        selectedNodeIds: [frame.id],
        selectedNodes: [frame],
        selectionBounds: bounds,
        staticNodeById: nodeById,
      });

      const down = selectTool.onPointerDown(
        makePointer(start, { resizeHandle: scenario.handle }),
        ctx,
      );
      expect(down.session?.kind, scenario.id).toBe('select-transform');
      if (down.session?.kind !== 'select-transform') throw new Error('Expected affine resize session');
      expect(down.session.resizeRootId, scenario.id).toBe(frame.id);
      expect(down.session.resizeLocalBounds, scenario.id).toEqual({
        x: frame.x, y: frame.y, width: frame.width, height: frame.height,
      });
      expect(down.session.resizeSnapHandle, scenario.id).toBe(scenario.expectedSnapHandle);

      const pointerTarget = {
        x: start.x + rawWorldDelta.x,
        y: start.y + rawWorldDelta.y,
      };
      const moved = selectTool.onPointerMove(
        makePointer(pointerTarget),
        { ...ctx, session: down.session },
      );
      const preview = moved.previewNodes?.find((node) => node.id === frame.id);
      expect(preview, scenario.id).toBeDefined();
      if (!preview) throw new Error('Expected resized Frame preview');
      expect(preview.width, scenario.id).toBeCloseTo(
        frame.width + (scenario.grows === 'width' ? 21 : 0),
        3,
      );
      expect(preview.height, scenario.id).toBeCloseTo(
        frame.height + (scenario.grows === 'height' ? 21 : 0),
        3,
      );
      expect(
        moved.guides?.some((guide) =>
          guide.axis === snapAxis &&
          guide.kind === 'alignment' &&
          Math.abs(guide.position - targetPosition) < 0.02,
        ) ?? false,
        `${scenario.id}: expected a visible guide at ${targetPosition}, got ${JSON.stringify(moved.guides)}`,
      ).toBe(true);

      // Verify the actual transformed active edge lands on the guide.
      const previewMap = new Map(nodeById);
      previewMap.set(preview.id, preview);
      const previewCorners = transformBoxToWorldCorners(
        { x: preview.x, y: preview.y, width: preview.width, height: preview.height },
        computeNodeWorldMatrix(preview, previewMap),
      );
      const activeEdgePosition = scenario.grows === 'width'
        ? (previewCorners[1].x + previewCorners[2].x) / 2
        : (previewCorners[2].y + previewCorners[3].y) / 2;
      expect(activeEdgePosition, scenario.id).toBeCloseTo(targetPosition, 2);

      // The opposite local edge must stay fixed in world space, even when it
      // appears on the right/top side of the world AABB after reflection.
      const fixedCornerIndices = scenario.grows === 'width' ? [0, 3] : [0, 1];
      for (const cornerIndex of fixedCornerIndices) {
        expect(previewCorners[cornerIndex].x, scenario.id).toBeCloseTo(corners[cornerIndex].x, 2);
        expect(previewCorners[cornerIndex].y, scenario.id).toBeCloseTo(corners[cornerIndex].y, 2);
      }
    }
  });

  it('resizes a nested Frame through its own affine axes under a rotated, non-uniform parent', () => {
    const outer = makeFrame(
      'affine-outer',
      80,
      60,
      520,
      360,
      makeFlexLayout({ gap: 12 }),
      { rotation: 27, scaleX: 1.45, scaleY: 0.72 },
    );
    const frame = makeFrame(
      'affine-frame',
      140,
      110,
      210,
      130,
      makeFlexLayout({ gap: 10, padding: { top: 8, right: 12, bottom: 8, left: 12 } }),
      { parentId: outer.id, rotation: -19 },
    );
    const child = makeChild('affine-child', frame.id, 64, 40, {
      x: 152,
      y: 118,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    });
    const nodes = [outer, frame, child];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const worldMatrix = computeNodeWorldMatrix(frame, nodeById);
    const corners = transformBoxToWorldCorners(
      { x: frame.x, y: frame.y, width: frame.width, height: frame.height },
      worldMatrix,
    );
    const start = {
      x: (corners[1].x + corners[2].x) / 2,
      y: (corners[1].y + corners[2].y) / 2,
    };
    const worldDelta = applyMatrixToVector(worldMatrix, { x: 24, y: 0 });
    const xs = corners.map((point) => point.x);
    const ys = corners.map((point) => point.y);
    const ctx = makeToolContext(nodes, {
      selectedNodeIds: [frame.id],
      selectedNodes: [frame],
      selectionBounds: {
        x: Math.min(...xs),
        y: Math.min(...ys),
        width: Math.max(...xs) - Math.min(...xs),
        height: Math.max(...ys) - Math.min(...ys),
      },
      staticNodeById: nodeById,
    });

    const down = selectTool.onPointerDown(
      makePointer(start, { resizeHandle: 'e' }),
      ctx,
    );
    expect(down.session?.kind).toBe('select-transform');
    if (down.session?.kind !== 'select-transform') throw new Error('Expected resize session');
    expect(down.session.resizeRootId).toBe(frame.id);
    expect(down.session.resizeLocalBounds).toEqual({
      x: frame.x, y: frame.y, width: frame.width, height: frame.height,
    });
    // An oblique/sheared edge is not falsely snapped to a world-axis AABB guide.
    expect(down.session.resizeSnapHandle).toBeNull();

    const target = { x: start.x + worldDelta.x, y: start.y + worldDelta.y };
    const moved = selectTool.onPointerMove(
      makePointer(target),
      { ...ctx, session: down.session },
    );
    const preview = moved.previewNodes ?? [];
    expect(preview).toHaveLength(2);
    expect(preview.find((node) => node.id === frame.id)?.width).toBeCloseTo(frame.width + 24, 3);
    expect(preview.find((node) => node.id === frame.id)?.height).toBeCloseTo(frame.height, 3);
    const framePreview = preview.find((node) => node.id === frame.id)!;
    const childPreview = preview.find((node) => node.id === child.id)!;
    const widthRatio = framePreview.width / frame.width;
    expect(framePreview.layout?.gap).toBeCloseTo((frame.layout?.gap ?? 0) * widthRatio, 2);
    expect(framePreview.layout?.padding.left).toBeCloseTo((frame.layout?.padding.left ?? 0) * widthRatio, 2);
    expect(childPreview.width).toBeCloseTo(child.width * widthRatio, 2);

    // The opposite world-space edge must remain fixed despite the node's
    // center-based transform pivot moving when its width changes.
    const previewMap = new Map<string, DesignNode>(nodeById);
    for (const node of preview) previewMap.set(node.id, node);
    const previewCorners = transformBoxToWorldCorners(
      { x: framePreview.x, y: framePreview.y, width: framePreview.width, height: framePreview.height },
      computeNodeWorldMatrix(framePreview, previewMap),
    );
    expect(previewCorners[0].x).toBeCloseTo(corners[0].x, 2);
    expect(previewCorners[0].y).toBeCloseTo(corners[0].y, 2);
    expect(previewCorners[3].x).toBeCloseTo(corners[3].x, 2);
    expect(previewCorners[3].y).toBeCloseTo(corners[3].y, 2);

    const up = selectTool.onPointerUp(
      makePointer(target),
      { ...ctx, session: moved.session ?? null },
    );
    expect(up.commitNodes?.map((node) => node.id)).toEqual([frame.id, child.id]);
    expect(up.commitNodes?.find((node) => node.id === frame.id)?.width).toBeCloseTo(frame.width + 24, 3);
    expect(up.commitNodes?.find((node) => node.id === child.id)?.width).toBeCloseTo(childPreview.width, 3);
  });

  it('recalculates Grid tracks and nested child layouts together when a Frame width changes', () => {
    const grid = makeFrame('grid-parent', 0, 0, 360, 240, makeGridLayout({
      gridColumns: 2, gap: 16, columnGap: 16, rowGap: 12,
      padding: { top: 20, right: 20, bottom: 20, left: 20 },
    }));
    const cardA = makeFrame('card-a', 20, 20, 150, 90, makeFlexLayout({
      direction: 'column', gap: 10, padding: { top: 8, right: 8, bottom: 8, left: 8 },
    }), { parentId: 'grid-parent', layoutChild: { widthMode: 'fill', heightMode: 'fixed' } });
    const cardB = makeFrame('card-b', 190, 20, 150, 90, makeFlexLayout({
      direction: 'column', gap: 10, padding: { top: 8, right: 8, bottom: 8, left: 8 },
    }), { parentId: 'grid-parent', layoutChild: { widthMode: 'fill', heightMode: 'fixed' } });
    const contentA = makeChild('content-a', 'card-a', 80, 36, { x: 28, y: 28 });
    const contentB = makeChild('content-b', 'card-b', 80, 36, { x: 198, y: 28 });
    const initial = computeAutoLayoutNodes([grid, cardA, cardB, contentA, contentB]);
    const initialGrid = initial.find((node) => node.id === 'grid-parent')!;
    const ctx = makeToolContext(initial, {
      selectedNodeIds: ['grid-parent'], selectedNodes: [initialGrid],
      selectionBounds: { x: 0, y: 0, width: 360, height: 240 },
    });
    const down = selectTool.onPointerDown(makePointer({ x: 360, y: 120 }, { resizeHandle: 'e' }), ctx);
    const moved = selectTool.onPointerMove(makePointer({ x: 540, y: 120 }, { ctrlKey: true }),
      { ...ctx, session: down.session ?? null });
    const preview = moved.previewNodes ?? [];
    const gridPreview = preview.find((node) => node.id === 'grid-parent')!;
    const cardAPreview = preview.find((node) => node.id === 'card-a')!;
    const cardBPreview = preview.find((node) => node.id === 'card-b')!;
    const contentAPreview = preview.find((node) => node.id === 'content-a')!;
    const contentBPreview = preview.find((node) => node.id === 'content-b')!;
    expect(gridPreview.width).toBeCloseTo(540, 3);
    expect(gridPreview.layout?.columnGap).toBeCloseTo(24, 3);
    expect(gridPreview.layout?.rowGap).toBeCloseTo(12, 3);
    expect(cardAPreview.width).toBeGreaterThan(150);
    expect(cardBPreview.x).toBeGreaterThan(cardAPreview.x + cardAPreview.width);
    expect(cardAPreview.layout?.gap).toBeCloseTo(10, 3);
    expect(contentAPreview.width).toBeGreaterThan(80);
    expect(contentBPreview.width).toBeCloseTo(contentAPreview.width, 3);
  });

  it('produces live reflow previews for both spacing scrubs and drag-to-reorder', () => {
    const frame = makeFrame('stack', 0, 0, 400, 120, makeFlexLayout({ gap: 16 }));
    const a = makeChild('a', 'stack', 80, 60);
    const b = makeChild('b', 'stack', 80, 60);
    const solved = computeAutoLayoutNodes([frame, a, b]);
    const container = solved[0];
    const updatedContainer: DesignNode = {
      ...container,
      layout: { ...container.layout!, gap: 40 },
    };

    const scrubPreview = buildAutoLayoutScrubPreviewNodes(solved, updatedContainer);
    const bPreview = scrubPreview.find((n) => n.id === 'b')!;
    expect(bPreview.x).toBe(20 + 80 + 40);

    const ghostA = { ...solved[1], x: 240, y: 25 };
    const slot = resolveAutoLayoutReorder(container, solved[1], { x: 240, y: 50 }, solved)!;
    const reorderPreview = buildAutoLayoutReorderPreviewNodes(solved, ghostA, slot);
    // Sibling 'b' reflows left to slot #1 while dragged ghost stays at pointer position
    expect(reorderPreview.find((n) => n.id === 'b')!.x).toBe(20);
    expect(reorderPreview.find((n) => n.id === 'a')!.x).toBe(240);
  });
});

describe('On-Canvas Auto-Layout Direct Manipulation · End-to-End Native Command Pipeline', () => {
  function setupAutoLayoutStore(layout: NodeLayoutConfig = makeFlexLayout({ gap: 16 })) {
    const project = createInitialProject('AutoLayout E2E');
    const frame = makeFrame('al-box', 60, 60, 440, 160, layout);
    const c1 = makeChild('card-1', 'al-box', 90, 60);
    const c2 = makeChild('card-2', 'al-box', 90, 60);
    const c3 = makeChild('card-3', 'al-box', 90, 60);
    const solved = computeAutoLayoutNodes([frame, c1, c2, c3]);
    getActivePage(project).document.nodes = solved;

    const store = createCanonicalEditorStore(createEditorState(project));
    const commandClient = createMainCanvasCommandClient(store);
    const notices: string[] = [];
    const executor = createToolOperationExecutor({
      workspace: 'main',
      commandClient,
      shell: {
        onSelectionChange: () => {},
        onPanChange: () => {},
        onZoomChange: () => {},
        onNotice: (msg) => notices.push(msg),
      },
    });

    const executeTransition = (transition: ReturnType<typeof selectTool.onPointerUp>) => {
      const doc = getActiveDocument(store.getSnapshot().editorState.project);
      const ops = extractToolOperationsFromTransition('select', 'main', transition);
      if (ops.length === 0) return [];
      const evalResult = evaluateToolOperationBatch(ops, {
        document: doc,
        selectedNodeIds: store.getSnapshot().editorState.selectedNodeIds,
      });
      if (evalResult.status === 'rejected') {
        throw new Error(`Geometry engine rejected operation: ${evalResult.rejected[0]?.reason ?? 'unknown'}`);
      }
      return executor.executeBatch(evalResult.ready);
    };

    return { store, commandClient, executor, executeTransition, notices };
  }

  it('scrubs Padding handle end-to-end, commits 1 atomic Undo step, preserves HTML/CSS & React parity, and supports double-click reset', () => {
    const { store, commandClient, executeTransition } = setupAutoLayoutStore();
    const initialNodes = getActiveDocument(store.getSnapshot().editorState.project).nodes;
    const container = initialNodes.find((n) => n.id === 'al-box')!;

    const ctx = makeToolContext(initialNodes, {
      selectedNodeIds: ['al-box'],
      selectedNodes: [container],
    });

    // Pointer down on top padding handle
    const down = selectTool.onPointerDown(
      makePointer(
        { x: 280, y: 70 },
        { smartHandleHit: { kind: 'autolayout-padding', nodeId: 'al-box', edge: 'top' } },
      ),
      ctx,
    );
    expect(down.session?.kind).toBe('smart-handle');
    expect(selectTool.cursorStyle({ ...ctx, session: down.session ?? null })).toBe('ns-resize');

    // Drag down +24px with Shift (uniform all 4 sides: 20 + 24 = 44)
    const moved = selectTool.onPointerMove(
      makePointer({ x: 280, y: 94 }, { shiftKey: true }),
      { ...ctx, session: down.session ?? null },
    );
    expect(moved.previewNodes?.find((n) => n.id === 'al-box')?.layout?.padding).toEqual({
      top: 44,
      right: 44,
      bottom: 44,
      left: 44,
    });
    const overlay = selectTool.renderOverlay({ ...ctx, session: moved.session ?? null });
    expect(overlay?.kind).toBe('smart-hud');
    if (overlay?.kind === 'smart-hud') {
      expect(overlay.variant).toBe('spacing');
      expect(overlay.text).toBe('Padding: 44px');
    }

    // Pointer up commits through Native Command Engine in 1 atomic Undo step
    const up = selectTool.onPointerUp(
      makePointer({ x: 280, y: 94 }, { shiftKey: true }),
      { ...ctx, session: moved.session ?? null },
    );
    const reports = executeTransition(up);
    expect(reports.every((r) => r.status === 'applied')).toBe(true);
    expect(store.getSnapshot().editorState.past).toHaveLength(1);

    const committedProject = store.getSnapshot().editorState.project;
    expect(validateProject(committedProject).ok).toBe(true);
    const updatedBox = getActiveDocument(committedProject).nodes.find((n) => n.id === 'al-box')!;
    expect(updatedBox.layout?.padding).toEqual({ top: 44, right: 44, bottom: 44, left: 44 });

    // Codegen parity (HTML/CSS + React)
    const page = getActivePage(committedProject);
    const htmlCss = compilePageHtmlCss(committedProject, page);
    expect(htmlCss.cssFile.content).toContain('padding: 44px');
    const reactFiles = compileReactProjectFiles(committedProject);
    const reactCode = reactFiles.map((f) => f.content).join('\n');
    expect(reactCode).toContain('../styles/index.css');
    expect(reactCode).toContain('data-folio-id="al-box"');

    // Double-click left padding handle resets padding to 0px
    const nodesNow = getActiveDocument(store.getSnapshot().editorState.project).nodes;
    const ctxNow = makeToolContext(nodesNow, {
      selectedNodeIds: ['al-box'],
      selectedNodes: [nodesNow.find((n) => n.id === 'al-box')!],
    });
    const dbl = selectTool.onPointerDown(
      makePointer(
        { x: 70, y: 140 },
        {
          detail: 2,
          shiftKey: true,
          smartHandleHit: { kind: 'autolayout-padding', nodeId: 'al-box', edge: 'left' },
        },
      ),
      ctxNow,
    );
    expect(dbl.session ?? null).toBeNull();
    expect(dbl.commitNodes?.[0]?.layout?.padding).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    executeTransition(dbl);
    expect(getActiveDocument(store.getSnapshot().editorState.project).nodes.find((n) => n.id === 'al-box')?.layout?.padding.left).toBe(0);

    // Undo twice returns cleanly to 44px then original 20px
    expect(commandClient.undo().status).toBe('applied');
    expect(getActiveDocument(store.getSnapshot().editorState.project).nodes.find((n) => n.id === 'al-box')?.layout?.padding.top).toBe(44);
    expect(commandClient.undo().status).toBe('applied');
    expect(getActiveDocument(store.getSnapshot().editorState.project).nodes.find((n) => n.id === 'al-box')?.layout?.padding.top).toBe(20);
  });

  it('scrubs CSS Grid columnGap independently and cancels cleanly on Escape without committing', () => {
    const { store, executeTransition } = setupAutoLayoutStore(makeGridLayout({ columnGap: 16, rowGap: 12 }));
    const nodes = getActiveDocument(store.getSnapshot().editorState.project).nodes;
    const container = nodes.find((n) => n.id === 'al-box')!;
    const ctx = makeToolContext(nodes, {
      selectedNodeIds: ['al-box'],
      selectedNodes: [container],
    });

    const down = selectTool.onPointerDown(
      makePointer(
        { x: 200, y: 110 },
        { smartHandleHit: { kind: 'autolayout-gap', nodeId: 'al-box', axis: 'horizontal', gapIndex: 0 } },
      ),
      ctx,
    );
    expect(down.session?.kind).toBe('smart-handle');
    expect(selectTool.cursorStyle({ ...ctx, session: down.session ?? null })).toBe('ew-resize');

    const moved = selectTool.onPointerMove(
      makePointer({ x: 220, y: 110 }),
      { ...ctx, session: down.session ?? null },
    );
    expect(moved.previewNodes?.find((n) => n.id === 'al-box')?.layout?.columnGap).toBe(36);
    expect(moved.previewNodes?.find((n) => n.id === 'al-box')?.layout?.rowGap).toBe(12);

    // Escape cancels cleanly with zero history entry
    const cancelled = selectTool.onKeyDown(makeKey('Escape'), { ...ctx, session: moved.session ?? null });
    expect(cancelled.session).toBeNull();
    expect(cancelled.previewNodes).toBeNull();
    expect(cancelled.commitNodes).toBeUndefined();
    expect(store.getSnapshot().editorState.past).toHaveLength(0);

    // Commit when not cancelled
    const up = selectTool.onPointerUp(
      makePointer({ x: 220, y: 110 }),
      { ...ctx, session: moved.session ?? null },
    );
    executeTransition(up);
    const after = getActiveDocument(store.getSnapshot().editorState.project).nodes.find((n) => n.id === 'al-box')!;
    expect(after.layout?.columnGap).toBe(36);
    expect(after.layout?.rowGap).toBe(12);
  });

  it('reorders a flow child via On-Canvas Drag-to-Reorder and Keyboard Arrow keys with atomic Undo/Redo', () => {
    const { store, commandClient, executeTransition } = setupAutoLayoutStore(makeFlexLayout({ direction: 'row', gap: 16 }));
    const nodes0 = getActiveDocument(store.getSnapshot().editorState.project).nodes;
    const card1 = nodes0.find((n) => n.id === 'card-1')!;
    const card3 = nodes0.find((n) => n.id === 'card-3')!;

    // Single-selected child inside Auto-Layout container
    const ctx = makeToolContext(nodes0, {
      selectedNodeIds: ['card-1'],
      selectedNodes: [card1],
    });

    const down = selectTool.onPointerDown(
      makePointer({ x: card1.x + 20, y: card1.y + 20 }, { targetNodeId: 'card-1' }),
      ctx,
    );
    expect(down.session?.kind).toBe('select-transform');

    // Drag card-1 past the right edge of card-3 -> slot #3
    const moved = selectTool.onPointerMove(
      makePointer({ x: card3.x + card3.width - 10, y: card3.y + 25 }),
      { ...ctx, session: down.session ?? null },
    );
    const overlay = selectTool.renderOverlay({ ...ctx, session: moved.session ?? null });
    expect(overlay?.kind).toBe('autolayout-reorder');
    if (overlay?.kind === 'autolayout-reorder') {
      expect(overlay.slot.hudText).toBe('Move to #3');
      expect(overlay.slot.orientation).toBe('vertical');
    }

    // Release emits moveLayer -> layer.move Native Command
    const up = selectTool.onPointerUp(
      makePointer({ x: card3.x + card3.width - 10, y: card3.y + 25 }),
      { ...ctx, session: moved.session ?? null },
    );
    expect(up.moveLayer).toEqual({
      nodeId: 'card-1',
      targetId: 'card-3',
      position: 'before',
    });

    const reports = executeTransition(up);
    expect(reports.some((r) => r.status === 'applied')).toBe(true);
    expect(store.getSnapshot().editorState.past).toHaveLength(1);

    const nodes1 = getActiveDocument(store.getSnapshot().editorState.project).nodes;
    const box1 = nodes1.find((n) => n.id === 'al-box')!;
    expect(getVisualFlowChildren(box1, nodes1).map((n) => n.id)).toEqual(['card-2', 'card-3', 'card-1']);

    // Now test Keyboard ArrowLeft on card-1 (moves from slot #3 back to slot #2)
    const card1After = nodes1.find((n) => n.id === 'card-1')!;
    const keyTransition = selectTool.onKeyDown(
      makeKey('ArrowLeft'),
      makeToolContext(nodes1, { selectedNodeIds: ['card-1'], selectedNodes: [card1After] }),
    );
    expect(keyTransition.moveLayer).not.toBeNull();
    executeTransition(keyTransition);

    const nodes2 = getActiveDocument(store.getSnapshot().editorState.project).nodes;
    expect(getVisualFlowChildren(nodes2.find((n) => n.id === 'al-box')!, nodes2).map((n) => n.id)).toEqual([
      'card-2',
      'card-1',
      'card-3',
    ]);
    expect(store.getSnapshot().editorState.past).toHaveLength(2);

    // Undo twice restores original order [card-1, card-2, card-3]
    expect(commandClient.undo().status).toBe('applied');
    expect(commandClient.undo().status).toBe('applied');
    const nodesRestored = getActiveDocument(store.getSnapshot().editorState.project).nodes;
    expect(getVisualFlowChildren(nodesRestored.find((n) => n.id === 'al-box')!, nodesRestored).map((n) => n.id)).toEqual([
      'card-1',
      'card-2',
      'card-3',
    ]);
  });
});
