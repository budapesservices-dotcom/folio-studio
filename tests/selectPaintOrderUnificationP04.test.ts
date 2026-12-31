import { describe, expect, it } from 'vitest';
import { createFrameNode, createRectNode } from '../src/core/document/factory';
import { getEffectiveLayerStates } from '../src/core/document/layers';
import type { DesignNode, FrameNode, RectNode } from '../src/core/document/types';
import { getAuthoritativePaintOrder, hitTestStack } from '../src/engines/canvas/hitTest';
import { orderOverlayRenderNodes } from '../src/engines/canvas/overlayLayer';

function makeRect(overrides: Partial<RectNode> & { id: string }): RectNode {
  const base = createRectNode();
  return {
    ...base,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    style: { ...base.style, fill: '#2563eb', stroke: 'none', strokeWidth: 0, radius: 0 },
    ...overrides,
  };
}

function makeFrame(overrides: Partial<FrameNode> & { id: string }): FrameNode {
  const base = createFrameNode(0, 0);
  return {
    ...base,
    x: 0,
    y: 0,
    width: 200,
    height: 200,
    style: { ...base.style, fill: '#e5e7eb', stroke: 'none', strokeWidth: 0, radius: 0 },
    ...overrides,
  };
}

describe('P0.4 Unified Authoritative Paint-Order & Hit-Test', () => {
  it('aligns scene/overlay render order with getAuthoritativePaintOrder including zIndex and hidden subtree pruning', () => {
    const parent = makeFrame({ id: 'parent', x: 0, y: 0, width: 200, height: 200 });
    const highZChild = makeRect({
      id: 'child-high-z',
      parentId: parent.id,
      x: 10,
      y: 10,
      width: 100,
      height: 100,
      layoutChild: { zIndex: 10 },
    });
    const normalChild = makeRect({
      id: 'child-normal',
      parentId: parent.id,
      x: 10,
      y: 10,
      width: 100,
      height: 100,
    });
    const hiddenParent = makeFrame({
      id: 'hidden-parent',
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      visible: false,
    });
    const hiddenChild = makeRect({
      id: 'hidden-child',
      parentId: hiddenParent.id,
      x: 10,
      y: 10,
      width: 100,
      height: 100,
    });

    const nodes: DesignNode[] = [parent, highZChild, normalChild, hiddenParent, hiddenChild];
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    const authoritative = getAuthoritativePaintOrder(nodes);
    const overlayOrdered = orderOverlayRenderNodes(authoritative, nodeById);

    // normalChild (zIndex 0) renders before highZChild (zIndex 10); hidden subtree is pruned
    expect(authoritative.map((n) => n.id)).toEqual(['parent', 'child-normal', 'child-high-z']);
    expect(overlayOrdered.map((n) => n.id)).toEqual(authoritative.map((n) => n.id));
  });

  it('returns topmost-first hitTestStack consistent with render order under overlap, zIndex, visible: false, clipContent, and candidateIds', () => {
    const clippedFrame = makeFrame({
      id: 'clipped-frame',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
    });
    const clippedHighZ = makeRect({
      id: 'clipped-high-z',
      parentId: clippedFrame.id,
      x: 20,
      y: 20,
      width: 150,
      height: 60,
      layoutChild: { zIndex: 5 },
    });
    const clippedLowZ = makeRect({
      id: 'clipped-low-z',
      parentId: clippedFrame.id,
      x: 20,
      y: 20,
      width: 60,
      height: 60,
      layoutChild: { zIndex: 1 },
    });
    const hiddenTop = makeRect({
      id: 'hidden-top',
      x: 20,
      y: 20,
      width: 150,
      height: 60,
      visible: false,
      layoutChild: { zIndex: 99 },
    });
    const behindOutside = makeRect({
      id: 'behind-outside',
      x: 110,
      y: 20,
      width: 60,
      height: 60,
    });

    const nodes: DesignNode[] = [clippedFrame, clippedHighZ, clippedLowZ, hiddenTop, behindOutside];
    const renderOrder = getAuthoritativePaintOrder(nodes);
    const layerStates = getEffectiveLayerStates(nodes);
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Inside clippedFrame: clippedHighZ is above clippedLowZ, both above clippedFrame; hiddenTop is excluded
    const insideHits = hitTestStack({ x: 40, y: 40 }, renderOrder, {
      layerStates,
      nodeById,
      candidateIds: new Set(['clipped-frame', 'clipped-high-z', 'clipped-low-z', 'hidden-top']),
    });
    expect(insideHits.map((n) => n.id)).toEqual(['clipped-high-z', 'clipped-low-z', 'clipped-frame']);

    // Outside clippedFrame at x=130: clippedHighZ is clipped out, so behindOutside is topmost hit
    const outsideHits = hitTestStack({ x: 130, y: 40 }, renderOrder, {
      layerStates,
      nodeById,
      candidateIds: new Set(['clipped-high-z', 'behind-outside']),
    });
    expect(outsideHits.map((n) => n.id)).toEqual(['behind-outside']);
  });
});
