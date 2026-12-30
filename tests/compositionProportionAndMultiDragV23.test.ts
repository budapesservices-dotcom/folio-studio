import { describe, expect, it } from 'vitest';
import {
  createFrameNode,
  createInitialProject,
  createPolygonNode,
  createRectNode,
  createTextNode,
} from '../src/core/document/factory';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  FolioDocument,
  FolioPage,
  FolioProject,
  FrameNode,
  PathNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import {
  applyCompositionScaleToNodes,
  computeNodeWorldMatrix,
  computeNodesVisualWorldBounds,
  decomposeMatrix2D,
  transformBoxToWorldAABB,
} from '../src/core/transform';
import { applyAutoLayoutToNodes } from '../src/engines/layout/autoLayout';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import { compileFolioProject } from '../src/engines/codegen';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { toCssClassName } from '../src/engines/codegen/sanitize';
import { getBounds } from '../src/engines/canvas/geometry';
import { scaleTool, selectTool } from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';

function makePointer(
  x: number,
  y: number,
  overrides: Partial<CanvasToolPointerInput> = {},
): CanvasToolPointerInput {
  return {
    pointerId: 1,
    button: 0,
    point: { x, y },
    clientX: x,
    clientY: y,
    viewportAnchor: { x: 0, y: 0 },
    targetNodeId: null,
    resizeHandle: null,
    rotateHandle: false,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
  };
}

function makeContext(nodes: DesignNode[], selectedNodeIds: string[]): CanvasToolContext {
  const project = createInitialProject();
  const document: FolioDocument = {
    ...project.pages[0].document,
    width: 1200,
    height: 900,
    nodes,
  };
  const selectedSet = new Set(selectedNodeIds);
  const selectedNodes = nodes.filter((n) => selectedSet.has(n.id));
  return {
    document,
    canvasNodes: nodes,
    selectableNodes: nodes,
    otherNodes: nodes.filter((n) => !selectedSet.has(n.id)),
    selectedNodeIds,
    selectedNodes,
    selectionBounds: getBounds(selectedNodes),
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1200,
    session: null,
  };
}

describe('V2.3 Audit Verification — 1:4 Composition Proportions & Multi-Child Stack/Grid Freeform Drag', () => {
  it('preserves exact 1:4 (0.25x) visual proportions across gap, padding, typography, stroke, nested layout, and component instances without mutating base slots or masters', () => {
    const masterComp: ComponentDefinition = {
      id: 'comp-chip',
      name: 'Chip',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      document: {
        id: 'comp-chip-doc',
        name: 'Chip Doc',
        width: 120,
        height: 40,
        background: 'transparent',
        nodes: [
          {
            ...createRectNode(0),
            id: 'chip-bg',
            x: 0,
            y: 0,
            width: 120,
            height: 40,
            style: { fill: '#22c55e', stroke: '#0f172a', strokeWidth: 4, radius: 20 },
          },
        ],
      },
    };
    const masterSnapshot = JSON.stringify(masterComp);

    const outerStack: FrameNode = {
      ...createFrameNode(0),
      id: 'outer-stack',
      name: 'Outer Stack',
      x: 100,
      y: 100,
      width: 800,
      height: 400,
      transformOrigin: 'top-left',
      style: { fill: '#0f172a', stroke: '#38bdf8', strokeWidth: 4, radius: 16 },
      layout: {
        mode: 'flex',
        direction: 'column',
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: 'start',
        gap: 32,
        padding: { top: 40, right: 40, bottom: 40, left: 40 },
      },
    };

    const innerRow: FrameNode = {
      ...createFrameNode(1),
      id: 'inner-row',
      name: 'Inner Row',
      parentId: 'outer-stack',
      x: 0,
      y: 0,
      width: 600,
      height: 120,
      style: { fill: '#1e293b', stroke: '#64748b', strokeWidth: 4, radius: 12 },
      layout: {
        mode: 'flex',
        direction: 'row',
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: 'center',
        gap: 16,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
    };

    const title: TextNode = {
      ...createTextNode(2),
      id: 'hero-title',
      name: 'Title',
      parentId: 'inner-row',
      x: 0,
      y: 0,
      width: 200,
      height: 40,
      text: 'FOLIO 1:4',
      style: {
        ...createTextNode(2).style,
        fontSize: 32,
      },
    };

    const iconPath: PathNode = {
      ...createPolygonNode(0, 0, 80, 80, 6),
      id: 'hex-icon',
      name: 'Hex Icon',
      parentId: 'inner-row',
      style: {
        fill: '#6366f1',
        stroke: '#ffffff',
        strokeWidth: 4,
      },
    };

    const chipInstance: ComponentInstanceNode = {
      id: 'chip-inst',
      name: 'Chip Instance',
      type: 'component-instance',
      componentId: 'comp-chip',
      parentId: 'outer-stack',
      overrides: {},
      x: 0,
      y: 0,
      width: 120,
      height: 40,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
    };

    const solvedBase = applyAutoLayoutToNodes([outerStack, innerRow, title, iconPath, chipInstance]);
    const baseOuter = solvedBase.find((n) => n.id === 'outer-stack') as FrameNode;

    // Apply exact 1:4 (0.25x) Composition Scale around top-left pivot (100, 100)
    const [scaledOuter] = applyCompositionScaleToNodes(
      [baseOuter],
      { x: baseOuter.x, y: baseOuter.y, width: baseOuter.width, height: baseOuter.height },
      {
        factorX: 0.25,
        factorY: 0.25,
        pivot: { x: 100, y: 100 },
      },
    );

    const scaledNodes = solvedBase.map((n) => (n.id === scaledOuter.id ? scaledOuter : n));
    const nodeById = new Map(scaledNodes.map((n) => [n.id, n]));

    const worldBox = (id: string) => {
      const node = nodeById.get(id)!;
      return transformBoxToWorldAABB(node, computeNodeWorldMatrix(node, nodeById));
    };

    const outerBox = worldBox('outer-stack');
    const innerBox = worldBox('inner-row');
    const titleBox = worldBox('hero-title');
    const iconBox = worldBox('hex-icon');
    const chipBox = worldBox('chip-inst');

    // 1. Outer frame shrinks to exact 1:4 (800x400 -> 200x100) pinned at (100, 100)
    expect(outerBox).toEqual({ x: 100, y: 100, width: 200, height: 100 });

    // 2. Outer padding (40px -> 10px) and outer gap (32px -> 8px) shrink to exact 1:4
    expect(innerBox.x - outerBox.x).toBeCloseTo(10, 2);
    expect(innerBox.y - outerBox.y).toBeCloseTo(10, 2);
    expect(chipBox.y - (innerBox.y + innerBox.height)).toBeCloseTo(8, 2);

    // 3. Nested inner padding (20px -> 5px) and inner gap (16px -> 4px) shrink to exact 1:4
    expect(titleBox.x - innerBox.x).toBeCloseTo(5, 2);
    expect(iconBox.x - (titleBox.x + titleBox.width)).toBeCloseTo(4, 2);

    // 4. Typography (32px) & vector stroke (4px) inherit exact 0.25x world scale while base AST stays unbaked
    const titleScale = decomposeMatrix2D(computeNodeWorldMatrix(nodeById.get('hero-title')!, nodeById));
    const iconScale = decomposeMatrix2D(computeNodeWorldMatrix(nodeById.get('hex-icon')!, nodeById));
    expect(titleScale.scaleX).toBeCloseTo(0.25, 3);
    expect(titleScale.scaleY).toBeCloseTo(0.25, 3);
    expect((nodeById.get('hero-title') as TextNode).style.fontSize).toBe(32);
    expect(iconScale.scaleX).toBeCloseTo(0.25, 3);
    expect((nodeById.get('hex-icon') as PathNode).style.strokeWidth).toBe(4);
    expect((scaledOuter as FrameNode).layout?.gap).toBe(32);
    expect((scaledOuter as FrameNode).layout?.padding.left).toBe(40);

    // 5. Component instance shrinks to exact 1:4 (120x40 -> 30x10) and master component is untouched
    expect(chipBox.width).toBeCloseTo(30, 2);
    expect(chipBox.height).toBeCloseTo(10, 2);
    const totalVisualBounds = computeNodesVisualWorldBounds(scaledNodes, { components: [masterComp] })!;
    expect(totalVisualBounds).toEqual({ x: 100, y: 100, width: 200, height: 100 });
    expect(JSON.stringify(masterComp)).toBe(masterSnapshot);

    // 6. HTML/CSS export preserves exact base Flex gap/padding + root scale(0.25)
    const baseProj = createInitialProject();
    const page: FolioPage = {
      ...baseProj.pages[0],
      document: { ...baseProj.pages[0].document, nodes: scaledNodes },
    };
    const project: FolioProject = {
      ...baseProj,
      pages: [page],
      components: [masterComp],
    };
    const compiled = compilePageHtmlCss(project, page);
    const outerCls = toCssClassName('f', scaledOuter.name, scaledOuter.id);
    expect(compiled.pageCssContent).toContain(`.${outerCls}`);
    expect(compiled.pageCssContent).toContain('gap: 32px;');
    expect(compiled.pageCssContent).toContain('padding: 40px;');
    expect(compiled.pageCssContent).toContain('transform: scale(0.25);');
    expect(compiled.pageCssContent).toContain('transform-origin: 0% 0%;');
  });

  it('moves multiple selected flow children freely via visualOffset inside a scaled Stack (Flex) without moving siblings or mutating layout slots', () => {
    const stack: FrameNode = {
      ...createFrameNode(0),
      id: 'scaled-stack',
      name: 'Scaled Stack',
      x: 100,
      y: 100,
      width: 400,
      height: 120,
      scaleX: 2,
      scaleY: 0.5,
      transformOrigin: 'top-left',
      layout: {
        mode: 'flex',
        direction: 'row',
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: 'center',
        gap: 16,
        padding: { top: 12, right: 12, bottom: 12, left: 12 },
      },
    };
    const itemA: RectNode = { ...createRectNode(1), id: 'item-a', name: 'Item A', parentId: 'scaled-stack', x: 0, y: 0, width: 80, height: 40 };
    const itemB: RectNode = { ...createRectNode(2), id: 'item-b', name: 'Item B', parentId: 'scaled-stack', x: 0, y: 0, width: 80, height: 40 };
    const itemC: RectNode = { ...createRectNode(3), id: 'item-c', name: 'Item C', parentId: 'scaled-stack', x: 0, y: 0, width: 80, height: 40 };

    const solved = applyAutoLayoutToNodes([stack, itemA, itemB, itemC]);
    const solvedA = solved.find((n) => n.id === 'item-a')!;
    const solvedB = solved.find((n) => n.id === 'item-b')!;
    const solvedC = solved.find((n) => n.id === 'item-c')!;

    // Multi-select itemA + itemC (skipping middle sibling itemB) and drag by (+60, -20) in world space
    const ctx = makeContext(solved, ['item-a', 'item-c']);
    const down = selectTool.onPointerDown(makePointer(solvedA.x + 10, solvedA.y + 10, { targetNodeId: 'item-a' }), ctx);
    const move = selectTool.onPointerMove(
      makePointer(solvedA.x + 70, solvedA.y - 10, { targetNodeId: 'item-a', ctrlKey: true, altKey: true }),
      { ...ctx, session: down.session ?? null },
    );
    const up = selectTool.onPointerUp(
      makePointer(solvedA.x + 70, solvedA.y - 10, { targetNodeId: 'item-a', ctrlKey: true, altKey: true }),
      { ...ctx, session: move.session ?? null },
    );

    expect(up.commitNodes).toBeDefined();
    expect(up.commitNodes!.map((n) => n.id)).toEqual(['item-a', 'item-c']);

    const movedA = up.commitNodes!.find((n) => n.id === 'item-a')!;
    const movedC = up.commitNodes!.find((n) => n.id === 'item-c')!;

    // World delta (+60, -20) divided by parent scale (2, 0.5) => parent-local visualOffset (+30, -40)
    expect(movedA.visualOffset).toEqual({ x: 30, y: -40 });
    expect(movedC.visualOffset).toEqual({ x: 30, y: -40 });
    // Layout slots x/y stay strictly owned by Auto-Layout; unselected sibling itemB is untouched
    expect(movedA.x).toBe(solvedA.x);
    expect(movedA.y).toBe(solvedA.y);
    expect(movedC.x).toBe(solvedC.x);
    expect(movedC.y).toBe(solvedC.y);
    expect(up.commitNodes!.find((n) => n.id === 'item-b')).toBeUndefined();
    expect(solvedB.visualOffset).toBeUndefined();

    // HTML/CSS export keeps all 3 children in normal flex flow with CSS transform on movedA & movedC only
    const afterNodes = solved.map((n) => (n.id === 'item-a' ? movedA : n.id === 'item-c' ? movedC : n));
    const baseProj = createInitialProject();
    const page: FolioPage = {
      ...baseProj.pages[0],
      document: { ...baseProj.pages[0].document, nodes: afterNodes },
    };
    const compiled = compilePageHtmlCss({ ...baseProj, pages: [page] }, page);
    expect(compiled.pageCssContent).toContain('transform: translate(30px, -40px);');
    expect(compiled.pageCssContent).toContain('position: relative;');
  });
  it('Priority 2: moves multiple selected flow children freely via visualOffset inside a real scaled Grid through selectTool + command path without disturbing unselected cells', () => {
    const scaledGrid: FrameNode = {
      ...createFrameNode(0),
      id: 'scaled-grid',
      name: 'Scaled Grid',
      x: 80,
      y: 80,
      width: 440,
      height: 240,
      scaleX: 2,
      scaleY: 0.5,
      transformOrigin: 'top-left',
      layout: {
        mode: 'grid',
        direction: 'row',
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: 'stretch',
        gap: 16,
        gridColumns: 2,
        columnGap: 20,
        rowGap: 16,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
    };
    const cellA: RectNode = { ...createRectNode(1), id: 'grid-a', name: 'Cell A', parentId: 'scaled-grid', x: 0, y: 0, width: 100, height: 60 };
    const cellB: RectNode = { ...createRectNode(2), id: 'grid-b', name: 'Cell B', parentId: 'scaled-grid', x: 0, y: 0, width: 100, height: 60 };
    const cellC: RectNode = { ...createRectNode(3), id: 'grid-c', name: 'Cell C', parentId: 'scaled-grid', x: 0, y: 0, width: 100, height: 60 };
    const cellD: RectNode = { ...createRectNode(4), id: 'grid-d', name: 'Cell D', parentId: 'scaled-grid', x: 0, y: 0, width: 100, height: 60 };

    const solved = applyAutoLayoutToNodes([scaledGrid, cellA, cellB, cellC, cellD]);
    const baseProj = createInitialProject('Scaled Grid Multi-Drag');
    baseProj.pages[0].document.nodes = solved;
    const store = createCanonicalEditorStore(createEditorState(baseProj));
    const client = createMainCanvasCommandClient(store);

    const solvedA = solved.find((n) => n.id === 'grid-a')!;
    const solvedB = solved.find((n) => n.id === 'grid-b')!;
    const solvedC = solved.find((n) => n.id === 'grid-c')!;
    const solvedD = solved.find((n) => n.id === 'grid-d')!;

    // Confirm real 2x2 Grid placement (A=col0/row0, B=col1/row0, C=col0/row1, D=col1/row1)
    expect(solvedB.x).toBeGreaterThan(solvedA.x + solvedA.width);
    expect(solvedC.y).toBeGreaterThan(solvedA.y + solvedA.height);
    expect(solvedD.x).toBeCloseTo(solvedB.x, 1);
    expect(solvedD.y).toBeCloseTo(solvedC.y, 1);

    // Multi-select diagonally opposite cells grid-a and grid-d and drag by world delta (+60, -20)
    const ctx = makeContext(solved, ['grid-a', 'grid-d']);
    const down = selectTool.onPointerDown(
      makePointer(solvedA.x + 12, solvedA.y + 12, { targetNodeId: 'grid-a' }),
      ctx,
    );
    const move = selectTool.onPointerMove(
      makePointer(solvedA.x + 72, solvedA.y - 8, { targetNodeId: 'grid-a', ctrlKey: true, altKey: true }),
      { ...ctx, session: down.session ?? null },
    );
    const up = selectTool.onPointerUp(
      makePointer(solvedA.x + 72, solvedA.y - 8, { targetNodeId: 'grid-a', ctrlKey: true, altKey: true }),
      { ...ctx, session: move.session ?? null },
    );

    expect(up.commitNodes).toBeDefined();
    expect(up.commitNodes!.map((n) => n.id)).toEqual(['grid-a', 'grid-d']);

    // Commit through MainCanvasCommandClient (exact production command path)
    const cmdRes = client.transformNodes(up.commitNodes!, 'Multi-child Grid visual drag');
    expect(cmdRes.status).toBe('applied');

    const committedNodes = store.getSnapshot().editorState.project.pages[0].document.nodes;
    const afterReflow = applyAutoLayoutToNodes(committedNodes);
    const movedA = afterReflow.find((n) => n.id === 'grid-a')!;
    const keptB = afterReflow.find((n) => n.id === 'grid-b')!;
    const keptC = afterReflow.find((n) => n.id === 'grid-c')!;
    const movedD = afterReflow.find((n) => n.id === 'grid-d')!;

    // World (+60, -20) / parent scale (2, 0.5) => parent-local visualOffset (+30, -40)
    expect(movedA.visualOffset).toEqual({ x: 30, y: -40 });
    expect(movedD.visualOffset).toEqual({ x: 30, y: -40 });
    expect(keptB.visualOffset).toBeUndefined();
    expect(keptC.visualOffset).toBeUndefined();

    // Grid cell slots stay intact across Auto-Layout reflow
    expect(movedA.x).toBe(solvedA.x);
    expect(movedA.y).toBe(solvedA.y);
    expect(keptB.x).toBe(solvedB.x);
    expect(keptB.y).toBe(solvedB.y);
    expect(keptC.x).toBe(solvedC.x);
    expect(keptC.y).toBe(solvedC.y);
    expect(movedD.x).toBe(solvedD.x);
    expect(movedD.y).toBe(solvedD.y);

    // Exported HTML/CSS preserves display: grid and emits translate(30px, -40px) only on moved cells
    const page: FolioPage = {
      ...baseProj.pages[0],
      document: { ...baseProj.pages[0].document, nodes: afterReflow },
    };
    const compiled = compilePageHtmlCss({ ...baseProj, pages: [page] }, page);
    expect(compiled.pageCssContent).toContain('display: grid;');
    expect(compiled.pageCssContent).toContain('transform: translate(30px, -40px);');
    expect(compiled.pageCssContent).toContain('transform: scale(2, 0.5);');
  });

  it('Priority 3: supports atomic Undo and Redo through MainCanvasCommandClient for Composition Scale (K) and multi-child Stack/Grid drag with Auto-Layout reflow stability', () => {
    const stack: FrameNode = {
      ...createFrameNode(0),
      id: 'ur-stack',
      name: 'UR Stack',
      x: 100,
      y: 100,
      width: 400,
      height: 160,
      transformOrigin: 'top-left',
      layout: {
        mode: 'flex',
        direction: 'row',
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: 'center',
        gap: 16,
        padding: { top: 16, right: 16, bottom: 16, left: 16 },
      },
    };
    const s1: RectNode = { ...createRectNode(1), id: 'ur-s1', name: 'S1', parentId: 'ur-stack', x: 0, y: 0, width: 80, height: 40 };
    const s2: RectNode = { ...createRectNode(2), id: 'ur-s2', name: 'S2', parentId: 'ur-stack', x: 0, y: 0, width: 80, height: 40 };
    const s3: RectNode = { ...createRectNode(3), id: 'ur-s3', name: 'S3', parentId: 'ur-stack', x: 0, y: 0, width: 80, height: 40 };

    const grid: FrameNode = {
      ...createFrameNode(4),
      id: 'ur-grid',
      name: 'UR Grid',
      x: 100,
      y: 320,
      width: 360,
      height: 180,
      transformOrigin: 'top-left',
      layout: {
        mode: 'grid',
        direction: 'row',
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: 'stretch',
        gap: 12,
        gridColumns: 2,
        columnGap: 12,
        rowGap: 12,
        padding: { top: 12, right: 12, bottom: 12, left: 12 },
      },
    };
    const g1: RectNode = { ...createRectNode(5), id: 'ur-g1', name: 'G1', parentId: 'ur-grid', x: 0, y: 0, width: 80, height: 50 };
    const g2: RectNode = { ...createRectNode(6), id: 'ur-g2', name: 'G2', parentId: 'ur-grid', x: 0, y: 0, width: 80, height: 50 };
    const g3: RectNode = { ...createRectNode(7), id: 'ur-g3', name: 'G3', parentId: 'ur-grid', x: 0, y: 0, width: 80, height: 50 };

    const initialNodes = applyAutoLayoutToNodes([stack, s1, s2, s3, grid, g1, g2, g3]);
    const proj = createInitialProject('V2.3 Undo Redo');
    proj.pages[0].document.nodes = initialNodes;
    const store = createCanonicalEditorStore(createEditorState(proj));
    const client = createMainCanvasCommandClient(store);
    const getNodes = () => store.getSnapshot().editorState.project.pages[0].document.nodes;

    // --- Part A: Composition Scale via scaleTool (K) -> Commit -> Reflow -> Undo -> Redo ---
    const stackBefore = getNodes().find((n) => n.id === 'ur-stack')!;
    const scaleCtx = makeContext(getNodes(), ['ur-stack']);
    const sDown = scaleTool.onPointerDown(
      makePointer(stackBefore.x + stackBefore.width, stackBefore.y + stackBefore.height, {
        targetNodeId: 'ur-stack',
        resizeHandle: 'se',
      }),
      scaleCtx,
    );
    const sMove = scaleTool.onPointerMove(
      makePointer(stackBefore.x + stackBefore.width * 0.5, stackBefore.y + stackBefore.height * 0.5, {
        targetNodeId: 'ur-stack',
        resizeHandle: 'se',
      }),
      { ...scaleCtx, session: sDown.session ?? null },
    );
    const sUp = scaleTool.onPointerUp(
      makePointer(stackBefore.x + stackBefore.width * 0.5, stackBefore.y + stackBefore.height * 0.5, {
        targetNodeId: 'ur-stack',
        resizeHandle: 'se',
      }),
      { ...scaleCtx, session: sMove.session ?? null },
    );
    expect(sUp.commitNodes).toBeDefined();
    expect(client.transformNodes(sUp.commitNodes!, 'Composition Scale stack').status).toBe('applied');

    const scaledStack = applyAutoLayoutToNodes(getNodes()).find((n) => n.id === 'ur-stack')!;
    expect(scaledStack.scaleX).toBeCloseTo(0.5, 2);
    expect(scaledStack.scaleY).toBeCloseTo(0.5, 2);
    expect(scaledStack.width).toBe(400);
    expect(scaledStack.height).toBe(160);

    // Undo Composition Scale -> restores scaleX/scaleY to undefined (1) and exact layout after reflow
    expect(client.undo().status).toBe('applied');
    const afterUndoScale = applyAutoLayoutToNodes(getNodes());
    const restoredStack = afterUndoScale.find((n) => n.id === 'ur-stack')!;
    expect(restoredStack.scaleX ?? 1).toBe(1);
    expect(restoredStack.scaleY ?? 1).toBe(1);
    expect(restoredStack.visualOffset).toBeUndefined();
    expect(restoredStack.x).toBe(100);
    expect(restoredStack.y).toBe(100);

    // Redo Composition Scale -> restores exact scaled state & survives reflow
    expect(client.redo().status).toBe('applied');
    const afterRedoScale = applyAutoLayoutToNodes(getNodes());
    const redoneStack = afterRedoScale.find((n) => n.id === 'ur-stack')!;
    expect(redoneStack.scaleX).toBeCloseTo(0.5, 2);
    expect(redoneStack.scaleY).toBeCloseTo(0.5, 2);

    // --- Part B: Multi-Child Stack Drag -> Commit -> Undo -> Redo ---
    const nodesBeforeStackDrag = getNodes();
    const s1Base = nodesBeforeStackDrag.find((n) => n.id === 'ur-s1')!;
    const stackDragCtx = makeContext(nodesBeforeStackDrag, ['ur-s1', 'ur-s3']);
    const sdDown = selectTool.onPointerDown(makePointer(s1Base.x + 5, s1Base.y + 5, { targetNodeId: 'ur-s1' }), stackDragCtx);
    const sdMove = selectTool.onPointerMove(makePointer(s1Base.x + 25, s1Base.y - 10, { targetNodeId: 'ur-s1', ctrlKey: true, altKey: true }), { ...stackDragCtx, session: sdDown.session ?? null });
    const sdUp = selectTool.onPointerUp(makePointer(s1Base.x + 25, s1Base.y - 10, { targetNodeId: 'ur-s1' }), { ...stackDragCtx, session: sdMove.session ?? null });
    expect(client.transformNodes(sdUp.commitNodes!, 'Multi-child stack drag').status).toBe('applied');

    const afterStackDrag = applyAutoLayoutToNodes(getNodes());
    // Parent stack is scaled 0.5x, so world (+20, -15) => local (+40, -30)
    expect(afterStackDrag.find((n) => n.id === 'ur-s1')!.visualOffset).toEqual({ x: 40, y: -30 });
    expect(afterStackDrag.find((n) => n.id === 'ur-s3')!.visualOffset).toEqual({ x: 40, y: -30 });
    expect(afterStackDrag.find((n) => n.id === 'ur-s2')!.visualOffset).toBeUndefined();

    expect(client.undo().status).toBe('applied');
    const afterUndoStackDrag = applyAutoLayoutToNodes(getNodes());
    expect(afterUndoStackDrag.find((n) => n.id === 'ur-s1')!.visualOffset).toBeUndefined();
    expect(afterUndoStackDrag.find((n) => n.id === 'ur-s3')!.visualOffset).toBeUndefined();
    expect(afterUndoStackDrag.find((n) => n.id === 'ur-s1')!.x).toBe(s1Base.x);

    expect(client.redo().status).toBe('applied');
    const afterRedoStackDrag = applyAutoLayoutToNodes(getNodes());
    expect(afterRedoStackDrag.find((n) => n.id === 'ur-s1')!.visualOffset).toEqual({ x: 40, y: -30 });
    expect(afterRedoStackDrag.find((n) => n.id === 'ur-s3')!.visualOffset).toEqual({ x: 40, y: -30 });

    // --- Part C: Multi-Child Grid Drag -> Commit -> Undo -> Redo ---
    const nodesBeforeGridDrag = getNodes();
    const g1Base = nodesBeforeGridDrag.find((n) => n.id === 'ur-g1')!;
    const gridDragCtx = makeContext(nodesBeforeGridDrag, ['ur-g1', 'ur-g3']);
    const gdDown = selectTool.onPointerDown(makePointer(g1Base.x + 5, g1Base.y + 5, { targetNodeId: 'ur-g1' }), gridDragCtx);
    const gdMove = selectTool.onPointerMove(makePointer(g1Base.x + 35, g1Base.y + 20, { targetNodeId: 'ur-g1', ctrlKey: true, altKey: true }), { ...gridDragCtx, session: gdDown.session ?? null });
    const gdUp = selectTool.onPointerUp(makePointer(g1Base.x + 35, g1Base.y + 20, { targetNodeId: 'ur-g1' }), { ...gridDragCtx, session: gdMove.session ?? null });
    expect(client.transformNodes(gdUp.commitNodes!, 'Multi-child grid drag').status).toBe('applied');

    const afterGridDrag = applyAutoLayoutToNodes(getNodes());
    expect(afterGridDrag.find((n) => n.id === 'ur-g1')!.visualOffset).toEqual({ x: 30, y: 15 });
    expect(afterGridDrag.find((n) => n.id === 'ur-g3')!.visualOffset).toEqual({ x: 30, y: 15 });
    expect(afterGridDrag.find((n) => n.id === 'ur-g2')!.visualOffset).toBeUndefined();

    expect(client.undo().status).toBe('applied');
    const afterUndoGridDrag = applyAutoLayoutToNodes(getNodes());
    expect(afterUndoGridDrag.find((n) => n.id === 'ur-g1')!.visualOffset).toBeUndefined();
    expect(afterUndoGridDrag.find((n) => n.id === 'ur-g3')!.visualOffset).toBeUndefined();
    expect(afterUndoGridDrag.find((n) => n.id === 'ur-g1')!.x).toBe(g1Base.x);

    expect(client.redo().status).toBe('applied');
    const afterRedoGridDrag = applyAutoLayoutToNodes(getNodes());
    expect(afterRedoGridDrag.find((n) => n.id === 'ur-g1')!.visualOffset).toEqual({ x: 30, y: 15 });
    expect(afterRedoGridDrag.find((n) => n.id === 'ur-g3')!.visualOffset).toEqual({ x: 30, y: 15 });
  });

  it('Priority 4 Contract (Option A — CSS-Native Visual Transform): scaled children inside parent Stack/Grid reserve base width/height layout slots identically across Auto-Layout, HTML/CSS, and React TSX', () => {
    // 1. Horizontal Flex Stack containing an 800x400 child visually scaled to 25% (200x100) + a sibling card
    const outerFlex: FrameNode = {
      ...createFrameNode(0),
      id: 'slot-outer-flex',
      name: 'Slot Outer Flex',
      x: 40,
      y: 40,
      width: 1100,
      height: 460,
      layout: {
        mode: 'flex',
        direction: 'row',
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: 'start',
        gap: 24,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
    };
    const scaledChild: FrameNode = {
      ...createFrameNode(1),
      id: 'slot-scaled-child',
      name: 'Scaled Child Frame',
      parentId: 'slot-outer-flex',
      x: 0,
      y: 0,
      width: 800,
      height: 400,
      scaleX: 0.25,
      scaleY: 0.25,
      transformOrigin: 'top-left',
    };
    const siblingAfter: RectNode = {
      ...createRectNode(2),
      id: 'slot-sibling-after',
      name: 'Sibling After',
      parentId: 'slot-outer-flex',
      x: 0,
      y: 0,
      width: 120,
      height: 80,
    };

    // 2. 2-column Grid containing a 0.5x scaled cell + sibling cell in column 2
    const outerGrid: FrameNode = {
      ...createFrameNode(3),
      id: 'slot-outer-grid',
      name: 'Slot Outer Grid',
      x: 40,
      y: 540,
      width: 460,
      height: 200,
      layout: {
        mode: 'grid',
        direction: 'row',
        wrap: 'nowrap',
        justifyContent: 'start',
        alignItems: 'start',
        gap: 20,
        gridColumns: 2,
        columnGap: 20,
        rowGap: 20,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
      },
    };
    const gridScaled: RectNode = {
      ...createRectNode(4),
      id: 'slot-grid-scaled',
      name: 'Grid Scaled',
      parentId: 'slot-outer-grid',
      x: 0,
      y: 0,
      width: 200,
      height: 120,
      scaleX: 0.5,
      scaleY: 0.5,
      transformOrigin: 'top-left',
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    };
    const gridSibling: RectNode = {
      ...createRectNode(5),
      id: 'slot-grid-sibling',
      name: 'Grid Sibling',
      parentId: 'slot-outer-grid',
      x: 0,
      y: 0,
      width: 200,
      height: 120,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    };

    const solved = applyAutoLayoutToNodes([
      outerFlex,
      scaledChild,
      siblingAfter,
      outerGrid,
      gridScaled,
      gridSibling,
    ]);
    const byId = new Map(solved.map((n) => [n.id, n]));

    // Flex slot contract: scaledChild occupies base 800px slot (x=60..860), so siblingAfter sits at 60 + 800 + 24 = 884
    const solvedScaled = byId.get('slot-scaled-child')!;
    const solvedSibling = byId.get('slot-sibling-after')!;
    expect(solvedScaled.x).toBe(60);
    expect(solvedScaled.width).toBe(800);
    expect(solvedScaled.height).toBe(400);
    expect(solvedSibling.x).toBe(884);
    expect(solvedSibling.y).toBe(60);

    // Visual world box of scaledChild IS 200x100 while its normal-flow slot stays 800x400
    const scaledWorldBox = transformBoxToWorldAABB(solvedScaled, computeNodeWorldMatrix(solvedScaled, byId));
    expect(scaledWorldBox).toEqual({ x: 60, y: 60, width: 200, height: 100 });

    // Grid slot contract: column 2 starts at pad.left(20) + track1(200) + colGap(20) + grid.x(40) = 280
    const solvedGridScaled = byId.get('slot-grid-scaled')!;
    const solvedGridSibling = byId.get('slot-grid-sibling')!;
    expect(solvedGridScaled.x).toBe(60);
    expect(solvedGridSibling.x).toBe(280);
    const gridScaledWorldBox = transformBoxToWorldAABB(
      solvedGridScaled,
      computeNodeWorldMatrix(solvedGridScaled, byId),
    );
    expect(gridScaledWorldBox).toEqual({ x: 60, y: 560, width: 100, height: 60 });

    // HTML/CSS & React TSX export emit base width/height + transform: scale() with zero wrapper hacks
    const proj = createInitialProject('Slot Contract Export');
    proj.pages[0].document.width = 1200;
    proj.pages[0].document.height = 800;
    proj.pages[0].document.nodes = solved;
    const htmlCss = compilePageHtmlCss(proj, proj.pages[0]);
    const childCls = toCssClassName('f', solvedScaled.name, solvedScaled.id);
    expect(htmlCss.pageCssContent).toContain(`.${childCls}`);
    expect(htmlCss.pageCssContent).toContain('width: 800px;');
    expect(htmlCss.pageCssContent).toContain('height: 400px;');
    expect(htmlCss.pageCssContent).toContain('transform: scale(0.25);');

    const bundle = compileFolioProject(proj);
    const cssFiles = bundle.files.filter((f) => f.path.endsWith('.css')).map((f) => f.content).join('\n');
    expect(cssFiles).toContain('transform: scale(0.25);');
    expect(cssFiles).toContain('transform: scale(0.5);');
  });

});
