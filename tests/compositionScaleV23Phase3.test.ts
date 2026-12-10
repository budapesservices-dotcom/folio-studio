import { describe, expect, it } from 'vitest';
function renderToString(node: unknown): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(renderToString).join('');
  if (typeof node === 'object' && 'type' in node) {
    const { type, props = {} } = node as { type: unknown; props?: Record<string, unknown> };
    if (typeof type === 'function') return renderToString((type as (p: Record<string, unknown>) => unknown)(props));
    const { children, ...rest } = props;
    const attrs = Object.entries(rest)
      .filter(([, v]) => v != null && v !== false && typeof v !== 'function')
      .map(([k, v]) => `${k}="${String(v)}"`)
      .join(' ');
    const inner = renderToString(children);
    return typeof type === 'string' ? `<${type}${attrs ? ' ' + attrs : ''}>${inner}</${type}>` : inner;
  }
  return '';
}
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  FolioDocument,
  FrameNode,
  PathNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import {
  applyCompositionScaleToNodes,
  applyMatrixToPoint,
  computeNodeWorldMatrix,
  computeNodesVisualWorldBounds,
  transformBoxToWorldAABB,
} from '../src/core/transform';
import {
  getVisualSelectionBounds,
  resizeNodes,
  rotateNodesAroundPivot,
} from '../src/engines/canvas/geometry';
import { scaleTool, selectTool } from '../src/engines/canvas/tools/select';
import type { CanvasToolContext, CanvasToolPointerInput } from '../src/engines/canvas/tools/types';
import { DocumentArtworkContent } from '../src/engines/canvas/artwork';
import {
  computeCompositionScalePatch,
  computeCustomPivotPatch,
  computeOriginSwitchPatch,
  computeResizePatchForOrigin,
  computeVisualOffsetPatch,
} from '../src/app/workspace/inspectorVectorHelpers';

function makeFrame(id: string, overrides: Partial<FrameNode> = {}): FrameNode {
  return {
    id,
    name: id,
    type: 'frame',
    x: 100,
    y: 100,
    width: 400,
    height: 200,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: {
      fill: '#1e293b',
      stroke: '#38bdf8',
      strokeWidth: 2,
      radius: 12,
    },
    ...overrides,
  };
}

function makeRect(id: string, overrides: Partial<RectNode> = {}): RectNode {
  return {
    id,
    name: id,
    type: 'rect',
    x: 120,
    y: 120,
    width: 100,
    height: 60,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: {
      fill: '#6366f1',
      stroke: '#ffffff',
      strokeWidth: 2,
      radius: 8,
    },
    ...overrides,
  };
}

function makeText(id: string, overrides: Partial<TextNode> = {}): TextNode {
  return {
    id,
    name: id,
    type: 'text',
    x: 140,
    y: 140,
    width: 160,
    height: 32,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    text: 'Studio Title',
    style: {
      fill: '#ffffff',
      fontSize: 24,
      fontFamily: 'Inter',
      fontWeight: 600,
      letterSpacing: 0,
      lineHeight: 1.2,
    },
    ...overrides,
  };
}

function makePath(id: string, overrides: Partial<PathNode> = {}): PathNode {
  return {
    id,
    name: id,
    type: 'path',
    x: 160,
    y: 180,
    width: 120,
    height: 40,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    closed: false,
    points: [
      { id: 'p0', x: 0, y: 20, pointType: 'corner' },
      { id: 'p1', x: 120, y: 20, pointType: 'corner' },
    ],
    style: {
      fill: 'none',
      stroke: '#38bdf8',
      strokeWidth: 4,
    },
    ...overrides,
  };
}

function makeInstance(
  id: string,
  componentId: string,
  overrides: Partial<ComponentInstanceNode> = {},
): ComponentInstanceNode {
  return {
    id,
    name: id,
    type: 'component-instance',
    componentId,
    overrides: {},
    x: 260,
    y: 130,
    width: 120,
    height: 80,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    ...overrides,
  };
}

function makeToolContext(
  nodes: DesignNode[],
  selectedIds: string[],
  overrides: Partial<CanvasToolContext> = {},
): CanvasToolContext {
  const selectedSet = new Set(selectedIds);
  const selectedNodes = nodes.filter((n) => selectedSet.has(n.id));
  const otherNodes = nodes.filter((n) => !selectedSet.has(n.id));
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const doc: FolioDocument = {
    id: 'doc-1',
    name: 'Test Doc',
    width: 1280,
    height: 800,
    background: '#0f172a',
    nodes,
  };
  return {
    document: doc,
    canvasNodes: nodes,
    selectableNodes: nodes,
    otherNodes,
    selectedNodeIds: selectedIds,
    selectedNodes,
    selectionBounds: getVisualSelectionBounds(selectedNodes, nodeById),
    staticNodeById: nodeById,
    zoom: 1,
    pan: { x: 0, y: 0 },
    viewportWidth: 1280,
    session: null,
    ...overrides,
  };
}

function makePointerEvent(overrides: Partial<CanvasToolPointerInput>): CanvasToolPointerInput {
  return {
    pointerId: 1,
    button: 0,
    point: { x: 0, y: 0 },
    clientX: 0,
    clientY: 0,
    viewportAnchor: { x: 0, y: 0 },
    targetNodeId: null,
    resizeHandle: null,
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
  };
}

describe('V2.3 Phase 3 — Composition Scale vs Frame Resize', () => {
  it('roundtrips composition scale 100% -> 50% -> 25% -> 200% -> 100% without mutating child slots, typography, or master Component', () => {
    const masterRect = makeRect('master-rect', { x: 10, y: 10, width: 100, height: 60 });
    const masterComponent: ComponentDefinition = {
      id: 'comp-card',
      name: 'Card',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      document: {
        id: 'comp-doc',
        name: 'Card Doc',
        width: 120,
        height: 80,
        background: 'transparent',
        nodes: [masterRect],
      },
    };
    const masterSnapshot = JSON.stringify(masterComponent);

    const rootFrame = makeFrame('root-frame', {
      x: 100,
      y: 100,
      width: 400,
      height: 200,
      layout: {
        mode: 'flex',
        direction: 'row',
        gap: 16,
        padding: { top: 12, right: 12, bottom: 12, left: 12 },
        alignItems: 'center',
        justifyContent: 'start',
        wrap: 'nowrap',
      },
    });
    const nestedFrame = makeFrame('nested-frame', {
      parentId: 'root-frame',
      x: 120,
      y: 120,
      width: 140,
      height: 100,
    });
    const childText = makeText('child-text', {
      parentId: 'nested-frame',
      x: 130,
      y: 135,
      width: 120,
      height: 30,
    });
    const childLine = makePath('child-line', {
      parentId: 'root-frame',
      x: 120,
      y: 240,
      width: 120,
      height: 40,
    });
    const childInstance = makeInstance('child-inst', 'comp-card', {
      parentId: 'root-frame',
      x: 280,
      y: 130,
      width: 120,
      height: 80,
    });

    let allNodes: DesignNode[] = [rootFrame, nestedFrame, childText, childLine, childInstance];
    const baseChildSnapshot = JSON.stringify([nestedFrame, childText, childLine, childInstance]);
    const baseWorldBounds = computeNodesVisualWorldBounds(allNodes, { components: [masterComponent] })!;
    expect(baseWorldBounds.width).toBeCloseTo(400, 1);
    expect(baseWorldBounds.height).toBeCloseTo(200, 1);

    const stepScales = [
      { factor: 0.5, expectedScale: 0.5, expectedW: 200, expectedH: 100 },
      { factor: 0.5, expectedScale: 0.25, expectedW: 100, expectedH: 50 },
      { factor: 8, expectedScale: 2, expectedW: 800, expectedH: 400 },
      { factor: 0.5, expectedScale: 1, expectedW: 400, expectedH: 200 },
    ];

    for (const step of stepScales) {
      const nodeById = new Map(allNodes.map((n) => [n.id, n]));
      const root = nodeById.get('root-frame')!;
      const curBounds = getVisualSelectionBounds([root], nodeById)!;
      const [scaledRoot] = applyCompositionScaleToNodes([root], curBounds, {
        factorX: step.factor,
        factorY: step.factor,
        origin: 'center',
        nodeById,
      });
      allNodes = allNodes.map((n) => (n.id === scaledRoot.id ? scaledRoot : n));

      // Root slot dimensions remain immutable
      expect(scaledRoot.width).toBe(400);
      expect(scaledRoot.height).toBe(200);
      expect(scaledRoot.x).toBe(100);
      expect(scaledRoot.y).toBe(100);
      expect(scaledRoot.scaleX ?? 1).toBeCloseTo(step.expectedScale, 3);
      expect(scaledRoot.scaleY ?? 1).toBeCloseTo(step.expectedScale, 3);

      // Visual world bounds scale proportionally
      const nextMap = new Map(allNodes.map((n) => [n.id, n]));
      const rootVisual = getVisualSelectionBounds([scaledRoot], nextMap)!;
      expect(rootVisual.width).toBeCloseTo(step.expectedW, 1);
      expect(rootVisual.height).toBeCloseTo(step.expectedH, 1);

      // Descendant visual bounds scale proportionally via world matrix (no double scaling)
      const textWorld = transformBoxToWorldAABB(
        { x: childText.x, y: childText.y, width: childText.width, height: childText.height },
        computeNodeWorldMatrix(childText, nextMap),
      );
      expect(textWorld.width).toBeCloseTo(childText.width * step.expectedScale, 1);
      expect(textWorld.height).toBeCloseTo(childText.height * step.expectedScale, 1);

      // Children and master Component are NEVER mutated
      const childrenNow = allNodes.filter((n) => n.id !== 'root-frame');
      expect(JSON.stringify(childrenNow)).toBe(baseChildSnapshot);
      expect(JSON.stringify(masterComponent)).toBe(masterSnapshot);
    }

    // Back at 100%, neutral fields are cleanly cleared
    const finalRoot = allNodes.find((n) => n.id === 'root-frame')!;
    expect(finalRoot.scaleX).toBeUndefined();
    expect(finalRoot.scaleY).toBeUndefined();
    expect(finalRoot.visualOffset).toBeUndefined();
  });

  it('strictly separates Frame Resize (Select V) from Composition Scale (Scale Tool K)', () => {
    const parentFrame = makeFrame('parent-frame', { x: 100, y: 100, width: 300, height: 150 });
    const childText = makeText('child-text', { parentId: 'parent-frame', x: 120, y: 120, width: 100, height: 24 });
    const nodes: DesignNode[] = [parentFrame, childText];

    // 1) Frame Resize via Select Tool (V) east handle recalculates the Frame and its child composition; persistent scale stays untouched.
    const selectCtx = makeToolContext(nodes, ['parent-frame']);
    const downV = selectTool.onPointerDown(
      makePointerEvent({ point: { x: 400, y: 175 }, resizeHandle: 'e' }),
      selectCtx,
    );
    const moveV = selectTool.onPointerMove(
      makePointerEvent({ point: { x: 500, y: 175 }, ctrlKey: true }),
      { ...selectCtx, session: downV.session ?? null },
    );
    expect(moveV.previewNodes).toHaveLength(2);
    const resizedFrame = moveV.previewNodes!.find((node) => node.id === 'parent-frame')!;
    const resizedText = moveV.previewNodes!.find((node) => node.id === 'child-text') as TextNode;
    expect(resizedFrame.width).toBe(400);
    expect(resizedFrame.height).toBe(150);
    expect(resizedFrame.scaleX).toBeUndefined();
    expect(resizedFrame.scaleY).toBeUndefined();
    expect(resizedText.x).toBeCloseTo(126.6667, 3);
    expect(resizedText.width).toBeCloseTo(133.3333, 3);
    expect(resizedText.style.fontSize).toBeCloseTo(32, 3);

    // 2) Composition Scale via Scale Tool (K) se handle: mutates scaleX/scaleY only; slot width/height & child untouched
    const scaleCtx = makeToolContext(nodes, ['parent-frame']);
    const downK = scaleTool.onPointerDown(
      makePointerEvent({ point: { x: 400, y: 250 }, resizeHandle: 'se' }),
      scaleCtx,
    );
    // Session only targets top-most root, NOT descendant childText
    expect(downK.session?.kind).toBe('select-transform');
    if (downK.session?.kind === 'select-transform') {
      expect(downK.session.ids).toEqual(['parent-frame']);
    }
    const moveK = scaleTool.onPointerMove(
      makePointerEvent({ point: { x: 550, y: 325 }, ctrlKey: true }),
      { ...scaleCtx, session: downK.session ?? null },
    );
    expect(moveK.previewNodes).toHaveLength(1);
    const scaledFrame = moveK.previewNodes![0];
    expect(scaledFrame.width).toBe(300);
    expect(scaledFrame.height).toBe(150);
    expect(scaledFrame.scaleX).toBeCloseTo(2, 2);
    expect(scaledFrame.scaleY).toBeCloseTo(2, 2);
  });

  it('keeps handles, Frame Resize, drag Move, and Rotate accurate on scaled/offset nodes and children of scaled parents', () => {
    // Scaled node (2x around center) with visualOffset
    const scaledBox = makeRect('scaled-box', {
      x: 100,
      y: 100,
      width: 100,
      height: 50,
      scaleX: 2,
      scaleY: 2,
      visualOffset: { x: 20, y: 10 },
      transformOrigin: 'center',
    });
    const map1 = new Map<string, DesignNode>([[scaledBox.id, scaledBox]]);
    // Visual box: center = (150 + 20, 125 + 10) = (170, 135), size = (200, 100) -> [70..270, 85..185]
    const visBounds1 = getVisualSelectionBounds([scaledBox], map1)!;
    expect(visBounds1).toEqual({ x: 70, y: 85, width: 200, height: 100 });

    // Frame Resize east handle by +40px world -> visual right edge moves 270 -> 310, left stays pinned at 70!
    const [afterResize] = resizeNodes([scaledBox], visBounds1, 'e', 40, 0, {
      uniformScale: false,
      nodeById: map1,
    });
    expect(afterResize.scaleX).toBe(2);
    expect(afterResize.scaleY).toBe(2);
    expect(afterResize.visualOffset).toEqual({ x: 20, y: 10 });
    expect(afterResize.width).toBeCloseTo(120, 1);
    const afterVis = getVisualSelectionBounds([afterResize], new Map([[afterResize.id, afterResize]]))!;
    expect(afterVis.x).toBeCloseTo(70, 1);
    expect(afterVis.width).toBeCloseTo(240, 1);

    // Child inside a 2x scaled parent: Frame Resize & Move track world pointer 1:1 without double-scaling
    const parentScaled = makeFrame('p-scaled', {
      x: 0,
      y: 0,
      width: 400,
      height: 400,
      scaleX: 2,
      scaleY: 2,
      transformOrigin: 'top-left',
    });
    const childInScaled = makeRect('c-in-scaled', {
      parentId: 'p-scaled',
      x: 50,
      y: 50,
      width: 60,
      height: 40,
    });
    const pairNodes: DesignNode[] = [parentScaled, childInScaled];
    const pairMap = new Map(pairNodes.map((n) => [n.id, n]));
    const childVisBounds = getVisualSelectionBounds([childInScaled], pairMap)!;
    // In world space: [100..220, 100..180] (width 120, height 80)
    expect(childVisBounds).toEqual({ x: 100, y: 100, width: 120, height: 80 });

    // Dragging east handle by +40 world px should add +20 slot px (+40 world px visually)
    const [resizedChild] = resizeNodes([childInScaled], childVisBounds, 'e', 40, 0, {
      uniformScale: false,
      nodeById: pairMap,
    });
    expect(resizedChild.width).toBeCloseTo(80, 1);
    expect(resizedChild.x).toBeCloseTo(50, 1);
    expect(resizedChild.scaleX).toBeUndefined();

    // Dragging child via Select Tool by +40 world px moves slot x by +20 (+40 world px visually)
    const moveCtx = makeToolContext(pairNodes, ['c-in-scaled']);
    const moveDown = selectTool.onPointerDown(
      makePointerEvent({ point: { x: 150, y: 140 }, targetNodeId: 'c-in-scaled' }),
      moveCtx,
    );
    const moveDrag = selectTool.onPointerMove(
      makePointerEvent({ point: { x: 190, y: 160 }, ctrlKey: true }),
      { ...moveCtx, session: moveDown.session ?? null },
    );
    expect(moveDrag.previewNodes![0].x).toBeCloseTo(70, 1);
    expect(moveDrag.previewNodes![0].y).toBeCloseTo(60, 1);

    // Rotating scaledBox around its own world pivot keeps its world pivot pinned
    const worldPivotBefore = applyMatrixToPoint(
      computeNodeWorldMatrix(scaledBox, map1),
      { x: 150, y: 125 },
    );
    const [rotatedBox] = rotateNodesAroundPivot([scaledBox], 45, worldPivotBefore, map1);
    expect(rotatedBox.rotation).toBe(45);
    const worldPivotAfter = applyMatrixToPoint(
      computeNodeWorldMatrix(rotatedBox, new Map([[rotatedBox.id, rotatedBox]])),
      { x: 150, y: 125 },
    );
    expect(worldPivotAfter.x).toBeCloseTo(worldPivotBefore.x, 2);
    expect(worldPivotAfter.y).toBeCloseTo(worldPivotBefore.y, 2);
  });

  it('supports Inspector V2.3 Composition Scale, Visual Offset, and zero-jump Origin/CustomPivot helpers', () => {
    const node = makeRect('insp-node', {
      x: 100,
      y: 100,
      width: 200,
      height: 100,
      rotation: 30,
      transformOrigin: 'center',
    });

    // Uniform scale 50%
    const s50 = computeCompositionScalePatch(node, 'x', 50, true);
    expect(s50).toEqual({ scaleX: 0.5, scaleY: 0.5 });

    // Non-uniform scale Y -> 150% while X stays 50%
    const scaledNode: RectNode = { ...node, ...s50 };
    const sNonUniform = computeCompositionScalePatch(scaledNode, 'y', 150, false);
    expect(sNonUniform).toEqual({ scaleX: 0.5, scaleY: 1.5 });

    // Reset back to 100% cleans to undefined
    const sReset = computeCompositionScalePatch({ scaleX: 0.5, scaleY: 0.5 }, 'x', 100, true);
    expect(sReset).toEqual({ scaleX: undefined, scaleY: undefined });

    // Visual offset edit & reset
    const off1 = computeVisualOffsetPatch(node, 'x', 24);
    expect(off1).toEqual({ visualOffset: { x: 24, y: 0 } });
    const offZero = computeVisualOffsetPatch({ visualOffset: { x: 24, y: 0 } }, 'x', 0);
    expect(offZero).toEqual({ visualOffset: undefined });

    // Zero-jump origin switch & custom pivot switch on scaled + rotated node
    const transformed: RectNode = { ...node, scaleX: 1.5, scaleY: 0.75, visualOffset: { x: 12, y: -8 } };
    const beforeM = computeNodeWorldMatrix(transformed, new Map([[transformed.id, transformed]]));
    const beforeCorner = applyMatrixToPoint(beforeM, { x: transformed.x, y: transformed.y });

    const customPatch = computeCustomPivotPatch(transformed, { x: 0.25, y: 0.75 });
    const withCustom: RectNode = { ...transformed, ...customPatch };
    const afterCustomM = computeNodeWorldMatrix(withCustom, new Map([[withCustom.id, withCustom]]));
    const afterCustomCorner = applyMatrixToPoint(afterCustomM, { x: withCustom.x, y: withCustom.y });
    expect(afterCustomCorner.x).toBeCloseTo(beforeCorner.x, 2);
    expect(afterCustomCorner.y).toBeCloseTo(beforeCorner.y, 2);

    const originPatch = computeOriginSwitchPatch(withCustom, 'tl');
    const withOrigin: RectNode = { ...withCustom, ...originPatch };
    expect(withOrigin.customPivot).toBeUndefined();
    expect(withOrigin.transformOrigin).toBe('top-left');
    const afterOriginM = computeNodeWorldMatrix(withOrigin, new Map([[withOrigin.id, withOrigin]]));
    const afterOriginCorner = applyMatrixToPoint(afterOriginM, { x: withOrigin.x, y: withOrigin.y });
    expect(afterOriginCorner.x).toBeCloseTo(beforeCorner.x, 2);
    expect(afterOriginCorner.y).toBeCloseTo(beforeCorner.y, 2);

    // W/H Frame Resize helper preserves scaleX/scaleY
    const whPatch = computeResizePatchForOrigin(transformed, 'c', 260, 120);
    expect(whPatch.width).toBe(260);
    expect(whPatch.height).toBe(120);
  });

  it('propagates nodeById cleanly into nested component instances so persistent transforms compose without ID collision or double-scaling', () => {
    const innerComp: ComponentDefinition = {
      id: 'comp-inner',
      name: 'Inner',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      document: {
        id: 'inner-doc',
        name: 'Inner Doc',
        width: 80,
        height: 40,
        background: 'transparent',
        nodes: [
          makeFrame('shared-id', { x: 0, y: 0, width: 80, height: 40, scaleX: 1.5, scaleY: 1.5 }),
          makeRect('inner-leaf', { parentId: 'shared-id', x: 10, y: 10, width: 40, height: 20 }),
        ],
      },
    };
    const outerComp: ComponentDefinition = {
      id: 'comp-outer',
      name: 'Outer',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      document: {
        id: 'outer-doc',
        name: 'Outer Doc',
        width: 200,
        height: 120,
        background: 'transparent',
        nodes: [
          makeFrame('shared-id', { x: 0, y: 0, width: 200, height: 120, scaleX: 0.5, scaleY: 0.5 }),
          makeInstance('nested-inst', 'comp-inner', {
            parentId: 'shared-id',
            x: 20,
            y: 20,
            width: 80,
            height: 40,
          }),
        ],
      },
    };
    const doc: FolioDocument = {
      id: 'page-doc',
      name: 'Page',
      width: 800,
      height: 600,
      background: '#0f172a',
      nodes: [
        makeFrame('shared-id', { x: 40, y: 40, width: 300, height: 200, scaleX: 2, scaleY: 2 }),
        makeInstance('page-inst', 'comp-outer', {
          parentId: 'shared-id',
          x: 60,
          y: 60,
          width: 200,
          height: 120,
        }),
      ],
    };

    const svg = renderToString(
      DocumentArtworkContent({
        document: doc,
        components: [innerComp, outerComp],
        maskPrefix: 'test-nested',
      }),
    );

    // Outer instance composes page frame's 2x scale
    expect(svg).toContain('data-node-id="page-inst"');
    expect(svg).toContain('matrix(2 0 0 2');
    // Nested instance inside outerComp composes outerComp's 0.5x frame scale
    expect(svg).toContain('matrix(0.5 0 0 0.5');
    // Inner leaf inside innerComp composes innerComp's 1.5x frame scale
    expect(svg).toContain('matrix(1.5 0 0 1.5');
  });
});
