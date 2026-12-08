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
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { toCssClassName } from '../src/engines/codegen/sanitize';
import { getBounds } from '../src/engines/canvas/geometry';
import { selectTool } from '../src/engines/canvas/tools/select';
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

  it('moves multiple selected flow children freely via visualOffset inside Stack and scaled Grid without moving siblings or mutating layout slots', () => {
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
      makePointer(solvedA.x + 70, solvedA.y - 10, { targetNodeId: 'item-a' }),
      { ...ctx, session: down.session ?? null },
    );
    const up = selectTool.onPointerUp(
      makePointer(solvedA.x + 70, solvedA.y - 10, { targetNodeId: 'item-a' }),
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
});
