import { describe, expect, it } from 'vitest';
import { createFrameNode, createInitialProject, createRectNode } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import type { VNode } from 'preact';
import { DocumentArtworkContent, MaskedNodeArtwork } from '../src/engines/canvas/artwork';
import { computeNodeWorldMatrix, transformBoxToWorldCorners } from '../src/core/transform';
import { getActiveDocument } from '../src/core/document/project';
import { createEditorState, editorReducer } from '../src/app/editorReducer';
import type { DesignNode } from '../src/core/document/types';
import {
  alignNodes,
  distributeNodes,
  getBounds,
  getVisualSelectionBounds,
  getVisualSelectionCorners,
  resizeNodes,
  snapTranslation,
} from '../src/engines/canvas/geometry';


describe('Canvas editor pasteboard rendering', () => {
  it('renders off-artboard layers in editor mode while preserving Web Preview filtering by default', () => {
    const base = createInitialProject('Pasteboard Visibility');
    const page = getActivePage(base);
    const pasteboardNode = {
      ...createRectNode(0),
      id: 'pasteboard-layer',
      name: 'Pasteboard Layer',
      x: -120,
      y: 40,
      width: 80,
      height: 60,
      onCanvas: false,
    };
    const document = {
      ...page.document,
      nodes: [pasteboardNode],
    };

    const webPreviewTree = DocumentArtworkContent({
      document,
      components: [],
      maskPrefix: 'pasteboard-web-preview',
    });
    const editorTree = DocumentArtworkContent({
      document,
      components: [],
      maskPrefix: 'pasteboard-editor',
      includeOffCanvasNodes: true,
    });

    const webPreviewNodes = collectVNodes(webPreviewTree)
      .filter((vnode) => vnode.type === MaskedNodeArtwork)
      .map((vnode) => (vnode.props.node as DesignNode).id);
    const editorNodes = collectVNodes(editorTree)
      .filter((vnode) => vnode.type === MaskedNodeArtwork)
      .map((vnode) => (vnode.props.node as DesignNode).id);

    expect(webPreviewNodes).toEqual([]);
    expect(editorNodes).toEqual(['pasteboard-layer']);
  });
});


function collectVNodes(input: unknown, output: VNode<Record<string, unknown>>[] = []) {
  if (!input || typeof input !== 'object') return output;
  if (Array.isArray(input)) {
    input.forEach((item) => collectVNodes(item, output));
    return output;
  }
  const vnode = input as VNode<Record<string, unknown>>;
  if (!('type' in vnode)) return output;
  output.push(vnode);
  collectVNodes(vnode.props?.children, output);
  return output;
}

describe('Canvas geometry engine', () => {
  it('calculates the shared bounds of a multi-selection', () => {
    const first = { ...createRectNode(), x: 10, y: 20, width: 100, height: 80 };
    const second = { ...createRectNode(), x: 160, y: 120, width: 40, height: 30 };

    expect(getBounds([first, second])).toEqual({
      x: 10,
      y: 20,
      width: 190,
      height: 130,
    });
  });

  it('preserves the exact four selection corners through nested rotation, non-uniform scale, and shear', () => {
    const parent = {
      ...createFrameNode(0),
      id: 'affine-parent',
      x: 80,
      y: 60,
      width: 480,
      height: 320,
      rotation: 27,
      scaleX: 1.45,
      scaleY: 0.72,
    };
    const child = {
      ...createFrameNode(1),
      id: 'affine-child',
      parentId: parent.id,
      x: 140,
      y: 110,
      width: 210,
      height: 130,
      rotation: -19,
    };
    const nodes = [parent, child];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    const actual = getVisualSelectionCorners([child], nodeById)!;
    const expected = transformBoxToWorldCorners(
      { x: child.x, y: child.y, width: child.width, height: child.height },
      computeNodeWorldMatrix(child, nodeById),
    );

    expect(actual).toHaveLength(4);
    actual.forEach((point, index) => {
      expect(point.x).toBeCloseTo(expected[index].x, 4);
      expect(point.y).toBeCloseTo(expected[index].y, 4);
    });
    // The transformed edge directions are no longer parallel to the world axes.
    expect(Math.abs(actual[1].y - actual[0].y)).toBeGreaterThan(1);
    expect(Math.abs(actual[3].x - actual[0].x)).toBeGreaterThan(1);
    expect(getVisualSelectionCorners([parent, child], nodeById)).toBeNull();
  });

  it('computes world AABBs for ordinary rotated nodes so resize snapping shares the affine overlay bounds', () => {
    const node = {
      ...createFrameNode(0),
      id: 'rotated-selection',
      x: 20,
      y: 30,
      width: 100,
      height: 50,
      rotation: 90,
    };
    expect(getVisualSelectionBounds([node])).toEqual({
      x: 45,
      y: 5,
      width: 50,
      height: 100,
    });
  });

  it('resizes in parent-local coordinates without re-applying the transformed ancestor inverse', () => {
    const parent = {
      ...createFrameNode(0),
      id: 'local-resize-parent',
      x: 80,
      y: 60,
      width: 480,
      height: 320,
      rotation: 27,
      scaleX: 1.45,
      scaleY: 0.72,
    };
    const child = {
      ...createFrameNode(1),
      id: 'local-resize-child',
      parentId: parent.id,
      x: 140,
      y: 110,
      width: 210,
      height: 130,
      rotation: -19,
    };
    const nodeById = new Map<string, DesignNode>([[parent.id, parent], [child.id, child]]);
    const resized = resizeNodes(
      [child],
      { x: child.x, y: child.y, width: child.width, height: child.height },
      'e',
      24,
      0,
      {
        nodeById,
        boundsSpace: 'parent-local',
        deltaSpace: 'parent-local',
      },
    );

    expect(resized[0].x).toBeCloseTo(child.x, 4);
    expect(resized[0].y).toBeCloseTo(child.y, 4);
    expect(resized[0].width).toBeCloseTo(child.width + 24, 4);
    expect(resized[0].height).toBeCloseTo(child.height, 4);
  });

  it('snaps a moving selection to a nearby object edge', () => {
    const moving = { ...createRectNode(), x: 0, y: 0, width: 100, height: 100 };
    const target = { ...createRectNode(), x: 200, y: 200, width: 100, height: 100 };
    const result = snapTranslation(
      [moving],
      95,
      0,
      { x: 0, y: 0, width: 600, height: 600 },
      [target],
      8,
    );

    expect(result.dx).toBe(100);
    expect(result.guides.some((guide) => guide.axis === 'x' && guide.position === 200)).toBe(true);
  });

  it('resizes a selected object from its east handle', () => {
    const node = { ...createRectNode(), x: 10, y: 20, width: 100, height: 80 };
    const bounds = getBounds([node]);

    expect(bounds).not.toBeNull();
    const resized = resizeNodes([node], bounds!, 'e', 25, 0);
    expect(resized[0].x).toBe(10);
    expect(resized[0].width).toBe(125);
    expect(resized[0].height).toBe(80);
  });

  it('keeps the aspect ratio when resizing from a corner', () => {
    const node = { ...createRectNode(), x: 10, y: 20, width: 100, height: 50 };
    const bounds = getBounds([node]);

    expect(bounds).not.toBeNull();
    const resized = resizeNodes([node], bounds!, 'se', 40, 0);

    expect(resized[0].x).toBe(10);
    expect(resized[0].y).toBe(20);
    expect(resized[0].width).toBe(140);
    expect(resized[0].height).toBe(70);
    expect(resized[0].width / resized[0].height).toBe(2);
  });

  it('keeps the opposite corner anchored when resizing from the north-west handle', () => {
    const node = { ...createRectNode(), x: 10, y: 20, width: 100, height: 50 };
    const bounds = getBounds([node]);

    expect(bounds).not.toBeNull();
    const resized = resizeNodes([node], bounds!, 'nw', -20, -10);

    expect(resized[0].x).toBe(-10);
    expect(resized[0].y).toBe(10);
    expect(resized[0].width).toBe(120);
    expect(resized[0].height).toBe(60);
    expect(resized[0].x + resized[0].width).toBe(110);
    expect(resized[0].y + resized[0].height).toBe(70);
  });

  it('aligns a group to the left edge without changing its dimensions', () => {
    const first = { ...createRectNode(), x: 25, y: 10, width: 80, height: 60 };
    const second = { ...createRectNode(), x: 180, y: 90, width: 40, height: 30 };
    const aligned = alignNodes([first, second], 'left');

    expect(aligned.map((node) => node.x)).toEqual([25, 25]);
    expect(aligned.map((node) => node.width)).toEqual([80, 40]);
  });
  it('commits a group transform as one undoable history step', () => {
    const project = createInitialProject();
    const selected = getActiveDocument(project).nodes.slice(0, 2);
    const state = editorReducer(createEditorState(project), {
      type: 'select-nodes',
      nodeIds: selected.map((node) => node.id),
    });
    const moved = editorReducer(state, {
      type: 'transform-nodes',
      nodes: selected.map((node) => ({ ...node, x: node.x + 24 })),
    });

    expect(moved.selectedNodeIds).toEqual(selected.map((node) => node.id));
    expect(moved.selectedNodeId).toBeNull();
    expect(moved.past).toHaveLength(1);
    expect(getActiveDocument(moved.project).nodes[0].x).toBe(selected[0].x + 24);

    const undone = editorReducer(moved, { type: 'undo' });
    expect(getActiveDocument(undone.project).nodes[0].x).toBe(selected[0].x);
    const redone = editorReducer(undone, { type: 'redo' });
    expect(getActiveDocument(redone.project).nodes[0].x).toBe(selected[0].x + 24);
  });

  it('distributes objects horizontally with equal gaps and fixed outer edges', () => {
    const first = { ...createRectNode(), x: 10, y: 0, width: 20, height: 20 };
    const middle = { ...createRectNode(), x: 120, y: 0, width: 40, height: 20 };
    const last = { ...createRectNode(), x: 260, y: 0, width: 60, height: 20 };

    const distributed = distributeNodes([middle, last, first], 'horizontal');
    const byId = new Map(distributed.map((node) => [node.id, node]));

    expect(byId.get(first.id)?.x).toBe(10);
    expect(byId.get(middle.id)?.x).toBe(125);
    expect(byId.get(last.id)?.x).toBe(260);
  });

  it('distributes objects vertically without changing their dimensions', () => {
    const first = { ...createRectNode(), x: 0, y: 10, width: 20, height: 20 };
    const middle = { ...createRectNode(), x: 0, y: 120, width: 20, height: 40 };
    const last = { ...createRectNode(), x: 0, y: 260, width: 20, height: 60 };

    const distributed = distributeNodes([first, middle, last], 'vertical');

    expect(distributed.map((node) => node.y)).toEqual([10, 125, 260]);
    expect(distributed.map((node) => node.height)).toEqual([20, 40, 60]);
  });

});