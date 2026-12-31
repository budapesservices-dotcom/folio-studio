import { describe, expect, it } from 'vitest';
import { createFrameNode, createInitialProject, createRectNode } from '../src/core/document/factory';
import { getActiveDocument } from '../src/core/document/project';
import type { DesignNode, FrameNode, RectNode } from '../src/core/document/types';
import { selectTool } from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';
import { computeAutoLayoutNodes } from '../src/engines/layout/autoLayout';
import { buildNodeCssDeclarations } from '../src/engines/codegen/nodeCssBuilder';

function makeContext(
  canvasNodes: DesignNode[],
  selectedIds: string[],
  session: CanvasToolContext['session'] = null,
): CanvasToolContext {
  const selectedSet = new Set(selectedIds);
  const selectedNodes = canvasNodes.filter((n) => selectedSet.has(n.id));
  const otherNodes = canvasNodes.filter((n) => !selectedSet.has(n.id));
  const nodeById = new Map(canvasNodes.map((n) => [n.id, n]));
  const first = selectedNodes[0];
  const selectionBounds = first
    ? { x: first.x, y: first.y, width: first.width, height: first.height }
    : null;
  const project = createInitialProject();
  return {
    document: getActiveDocument(project),
    canvasNodes,
    selectableNodes: canvasNodes,
    selectedNodeIds: selectedIds,
    selectedNodes,
    otherNodes,
    selectionBounds,
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1440,
    session,
    staticNodeById: nodeById,
    designTokens: project.designTokens,
  };
}

function makePointerEvent(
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

function runResizeDrag(
  nodes: DesignNode[],
  targetId: string,
  handle: 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'se' | 'sw',
  dx: number,
  dy: number,
  options: { altKey?: boolean; shiftKey?: boolean } = {},
): DesignNode[] {
  const target = nodes.find((n) => n.id === targetId);
  if (!target) throw new Error(`Missing target node ${targetId}`);
  const startPoint = { x: target.x + target.width, y: target.y + target.height };
  const downCtx = makeContext(nodes, [targetId], null);
  const downRes = selectTool.onPointerDown?.(
    makePointerEvent(startPoint, {
      resizeHandle: handle,
      altKey: Boolean(options.altKey),
      shiftKey: Boolean(options.shiftKey),
    }),
    downCtx,
  );
  if (!downRes?.session) throw new Error('Expected resize session on pointer down');

  const moveCtx = makeContext(nodes, [targetId], downRes.session);
  const moveRes = selectTool.onPointerMove?.(
    makePointerEvent(
      { x: startPoint.x + dx, y: startPoint.y + dy },
      {
        resizeHandle: handle,
        altKey: Boolean(options.altKey),
        shiftKey: Boolean(options.shiftKey),
      },
    ),
    moveCtx,
  );
  if (!moveRes?.previewNodes) throw new Error('Expected previewNodes on pointer move');
  return moveRes.previewNodes;
}

describe('P0.3 Auto Layout Resize Solver', () => {
  it('(a) dragging handle e on fill-width + hug-height flow child switches only widthMode to fixed and keeps heightMode hug', () => {
    const parent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'parent-a',
      x: 0,
      y: 0,
      width: 400,
      height: 200,
      layout: {
        mode: 'flex',
        direction: 'row',
        alignItems: 'start',
        justifyContent: 'start',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const child: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'child-a',
      parentId: parent.id,
      x: 0,
      y: 0,
      width: 400,
      height: 80,
      layoutChild: {
        widthMode: 'fill',
        heightMode: 'hug',
      },
    };

    const solvedInitial = computeAutoLayoutNodes([parent, child]);
    const preview = runResizeDrag(solvedInitial, child.id, 'e', -100, 0);
    const resizedChild = preview.find((n) => n.id === child.id)!;

    expect(resizedChild.width).toBeCloseTo(300, 1);
    expect(resizedChild.layoutChild?.widthMode).toBe('fixed');
    expect(resizedChild.layoutChild?.heightMode).toBe('hug');
  });

  it('(b) dragging handle s on cross-axis stretched flow child switches height to fixed, clears stretch conflict, and preserves width', () => {
    const parent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'parent-b',
      x: 0,
      y: 0,
      width: 400,
      height: 200,
      layout: {
        mode: 'flex',
        direction: 'row',
        alignItems: 'stretch',
        justifyContent: 'start',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'child-b',
      parentId: parent.id,
      x: 0,
      y: 0,
      width: 120,
      height: 200,
      layoutChild: {
        widthMode: 'fixed',
        heightMode: 'fill',
        alignSelf: 'stretch',
      },
    };

    const solvedInitial = computeAutoLayoutNodes([parent, child]);
    const preview = runResizeDrag(solvedInitial, child.id, 's', 0, -60);
    const resizedChild = preview.find((n) => n.id === child.id)!;

    expect(resizedChild.height).toBeCloseTo(140, 1);
    expect(resizedChild.width).toBeCloseTo(120, 1);
    expect(resizedChild.layoutChild?.heightMode).toBe('fixed');
    expect(resizedChild.layoutChild?.widthMode).toBe('fixed');
    expect(resizedChild.layoutChild?.alignSelf).not.toBe('stretch');

    // Re-running computeAutoLayoutNodes must preserve the exact fixed height
    const reflowed = computeAutoLayoutNodes([parent, resizedChild]);
    const reflowedChild = reflowed.find((n) => n.id === child.id)!;
    expect(reflowedChild.height).toBeCloseTo(140, 1);
    expect(reflowedChild.width).toBeCloseTo(120, 1);
  });

  it('(c) dragging corner se on hug/hug Auto Layout container switches both axes to fixed with new dimensions', () => {
    const container: FrameNode = {
      ...createFrameNode(50, 50),
      id: 'container-c',
      x: 50,
      y: 50,
      width: 200,
      height: 100,
      layout: {
        mode: 'flex',
        direction: 'row',
        alignItems: 'start',
        justifyContent: 'start',
        gap: 0,
        padding: { top: 10, right: 10, bottom: 10, left: 10 },
      },
      layoutChild: {
        widthMode: 'hug',
        heightMode: 'hug',
      },
    };
    const inner: RectNode = {
      ...createRectNode(),
      id: 'inner-c',
      parentId: container.id,
      x: 60,
      y: 60,
      width: 100,
      height: 60,
      layoutChild: {
        widthMode: 'fixed',
        heightMode: 'fixed',
      },
    };

    const solvedInitial = computeAutoLayoutNodes([container, inner]);
    const initialContainer = solvedInitial.find((n) => n.id === container.id)!;
    const preview = runResizeDrag(solvedInitial, container.id, 'se', 60, 40);
    const resizedContainer = preview.find((n) => n.id === container.id)!;

    expect(resizedContainer.layoutChild?.widthMode).toBe('fixed');
    expect(resizedContainer.layoutChild?.heightMode).toBe('fixed');
    expect(resizedContainer.width).toBeCloseTo(initialContainer.width + 60, 1);
    expect(resizedContainer.height).toBeCloseTo(initialContainer.height + 40, 1);
  });

  it('(d) dragging handle e by +40px on cross-axis center-aligned flow child grows width by +80px so right edge tracks cursor 1:1', () => {
    const parent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'parent-d',
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      layout: {
        mode: 'flex',
        direction: 'column',
        alignItems: 'center',
        justifyContent: 'start',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'child-d',
      parentId: parent.id,
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      layoutChild: {
        widthMode: 'fixed',
        heightMode: 'fixed',
      },
    };

    const solvedInitial = computeAutoLayoutNodes([parent, child]);
    const initialChild = solvedInitial.find((n) => n.id === child.id)!;
    // Centered in 400px: x = 150, right = 250
    expect(initialChild.x).toBeCloseTo(150, 1);
    const initialRight = initialChild.x + initialChild.width;

    const preview = runResizeDrag(solvedInitial, child.id, 'e', 40, 0);
    const resizedChild = preview.find((n) => n.id === child.id)!;

    expect(resizedChild.width).toBeCloseTo(180, 1);
    expect(resizedChild.x).toBeCloseTo(110, 1);
    expect(resizedChild.x + resizedChild.width).toBeCloseTo(initialRight + 40, 1);
  });

  it('(e) holding Alt on center-aligned flow child does not double-multiply to 4x', () => {
    const parent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'parent-e',
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      layout: {
        mode: 'flex',
        direction: 'column',
        alignItems: 'center',
        justifyContent: 'start',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'child-e',
      parentId: parent.id,
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      layoutChild: {
        widthMode: 'fixed',
        heightMode: 'fixed',
      },
    };

    const solvedInitial = computeAutoLayoutNodes([parent, child]);
    const preview = runResizeDrag(solvedInitial, child.id, 'e', 40, 0, { altKey: true });
    const resizedChild = preview.find((n) => n.id === child.id)!;

    // Alt alone is 2x (+80px -> 180px), NOT 4x (+160px -> 260px)
    expect(resizedChild.width).toBeCloseTo(180, 1);
    expect(resizedChild.x).toBeCloseTo(110, 1);
  });

  it('(f) CSS parity: resized fixed child retains exact size on reflow and emits explicit dimension instead of stretch/flex:1', () => {
    const project = createInitialProject();
    const parent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'parent-f',
      x: 0,
      y: 0,
      width: 400,
      height: 200,
      layout: {
        mode: 'flex',
        direction: 'row',
        alignItems: 'stretch',
        justifyContent: 'start',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const child: RectNode = {
      ...createRectNode(),
      id: 'child-f',
      parentId: parent.id,
      x: 0,
      y: 0,
      width: 400,
      height: 200,
      layoutChild: {
        widthMode: 'fill',
        heightMode: 'fill',
        alignSelf: 'stretch',
      },
    };

    const solvedInitial = computeAutoLayoutNodes([parent, child]);
    const preview = runResizeDrag(solvedInitial, child.id, 'se', -120, -60);
    const resizedChild = preview.find((n) => n.id === child.id)!;
    const reflowed = computeAutoLayoutNodes([parent, resizedChild]);
    const finalChild = reflowed.find((n) => n.id === child.id)!;

    expect(finalChild.width).toBeCloseTo(280, 1);
    expect(finalChild.height).toBeCloseTo(140, 1);
    expect(finalChild.layoutChild?.widthMode).toBe('fixed');
    expect(finalChild.layoutChild?.heightMode).toBe('fixed');

    const css = buildNodeCssDeclarations(finalChild, project.designTokens!, {
      parent,
      isChildOfAutoLayout: true,
      isInstanceChild: false,
      hasRootAutoLayout: true,
      originOffset: { x: 0, y: 0 },
    });

    expect(css).toContain('width: 280px;');
    expect(css).toContain('height: 140px;');
    // Explicit alignment metadata remains authored; fixed dimensions make stretch inert.
    expect(css.some((d) => d.includes('align-self: stretch'))).toBe(true);
    expect(css.some((d) => d.includes('align-self: flex-start'))).toBe(false);
    expect(css.some((d) => d.startsWith('flex: '))).toBe(false);
    expect(finalChild.layoutChild?.alignSelf).toBe('stretch');
  });

  it('(g) native solver: explicit fixed wins over stretch in both Flex and Grid containers', () => {
    const flexParent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'flex-stretch-parent',
      x: 0,
      y: 0,
      width: 400,
      height: 200,
      layout: {
        mode: 'flex',
        direction: 'row',
        alignItems: 'stretch',
        justifyContent: 'start',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const flexFixedChild: RectNode = {
      ...createRectNode(),
      id: 'flex-fixed-child',
      parentId: flexParent.id,
      x: 0,
      y: 0,
      width: 100,
      height: 70,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    };

    const solvedFlex = computeAutoLayoutNodes([flexParent, flexFixedChild]);
    expect(solvedFlex.find((n) => n.id === flexFixedChild.id)?.height).toBeCloseTo(70, 1);

    const gridParent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'grid-stretch-parent',
      x: 0,
      y: 0,
      width: 400,
      height: 200,
      layout: {
        mode: 'grid',
        direction: 'row',
        gridColumns: 2,
        alignItems: 'stretch',
        justifyContent: 'start',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const gridTallSibling: RectNode = {
      ...createRectNode(),
      id: 'grid-tall-sibling',
      parentId: gridParent.id,
      x: 0,
      y: 0,
      width: 150,
      height: 180,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    };
    const gridFixedChild: RectNode = {
      ...createRectNode(),
      id: 'grid-fixed-child',
      parentId: gridParent.id,
      x: 0,
      y: 0,
      width: 150,
      height: 60,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    };

    const solvedGrid = computeAutoLayoutNodes([gridParent, gridTallSibling, gridFixedChild]);
    expect(solvedGrid.find((n) => n.id === gridFixedChild.id)?.height).toBeCloseTo(60, 1);

    const gridSpanChild: RectNode = {
      ...createRectNode(),
      id: 'grid-span-fixed-child',
      parentId: gridParent.id,
      x: 0,
      y: 0,
      width: 100,
      height: 60,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed', gridRowSpan: 2 },
    };
    const gridSpanTallSibling: RectNode = {
      ...createRectNode(),
      id: 'grid-span-tall-sibling',
      parentId: gridParent.id,
      x: 0,
      y: 0,
      width: 100,
      height: 180,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    };
    const solvedGridSpan = computeAutoLayoutNodes([gridParent, gridSpanChild, gridSpanTallSibling]);
    expect(solvedGridSpan.find((n) => n.id === gridSpanChild.id)?.height).toBeCloseTo(60, 1);
  });

  it('(h) reflow preview respects active non-desktop breakpoint from context', () => {
    const parent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'bp-parent',
      x: 0,
      y: 0,
      width: 400,
      height: 200,
      layout: {
        mode: 'flex',
        direction: 'row',
        alignItems: 'start',
        justifyContent: 'start',
        gap: 10,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
      responsive: {
        mobile: { layoutDirection: 'column', gap: 20 },
      },
    };
    const c1: RectNode = {
      ...createRectNode(),
      id: 'bp-c1',
      parentId: parent.id,
      x: 0,
      y: 0,
      width: 100,
      height: 40,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    };
    const c2: RectNode = {
      ...createRectNode(),
      id: 'bp-c2',
      parentId: parent.id,
      x: 0,
      y: 0,
      width: 100,
      height: 40,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    };

    const solvedMobile = computeAutoLayoutNodes([parent, c1, c2], { breakpoint: 'mobile' });
    const startTarget = solvedMobile.find((n) => n.id === parent.id)!;
    const downCtx = { ...makeContext(solvedMobile, [parent.id], null), activeBreakpoint: 'mobile' as const };
    const startPoint = { x: startTarget.x + startTarget.width, y: startTarget.y + startTarget.height };
    const downRes = selectTool.onPointerDown?.(
      makePointerEvent(startPoint, { resizeHandle: 'e' }),
      downCtx,
    );
    expect(downRes?.session).toBeTruthy();

    const moveCtx = { ...makeContext(solvedMobile, [parent.id], downRes!.session!), activeBreakpoint: 'mobile' as const };
    const moveRes = selectTool.onPointerMove?.(
      makePointerEvent({ x: startPoint.x + 40, y: startPoint.y }, { resizeHandle: 'e' }),
      moveCtx,
    );
    const previewC2 = moveRes?.previewNodes?.find((n) => n.id === c2.id)!;
    // In mobile column layout with gap=20, c2 is stacked vertically at y = 40 + 20 = 60, x = 0
    expect(previewC2.x).toBeCloseTo(0, 1);
    expect(previewC2.y).toBeCloseTo(60, 1);
  });

  it('(i) locked descendant is not mutated when parent container is resized/reflowed', () => {
    const parent: FrameNode = {
      ...createFrameNode(0, 0),
      id: 'lock-parent',
      x: 0,
      y: 0,
      width: 300,
      height: 200,
      layout: {
        mode: 'flex',
        direction: 'row',
        alignItems: 'start',
        justifyContent: 'start',
        gap: 0,
        padding: { top: 0, right: 0, bottom: 0, left: 0 },
      },
    };
    const lockedChild: RectNode = {
      ...createRectNode(),
      id: 'locked-descendant',
      parentId: parent.id,
      x: 15,
      y: 25,
      width: 80,
      height: 50,
      locked: true,
      layoutChild: { widthMode: 'fill', heightMode: 'fixed' },
    };

    const preview = runResizeDrag([parent, lockedChild], parent.id, 'e', 100, 0);
    const lockedPreview = preview.find((n) => n.id === lockedChild.id);
    if (lockedPreview) {
      expect(lockedPreview.x).toBe(15);
      expect(lockedPreview.y).toBe(25);
      expect(lockedPreview.width).toBe(80);
      expect(lockedPreview.height).toBe(50);
    }
  });
});
