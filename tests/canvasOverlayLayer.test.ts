import { describe, expect, it } from 'vitest';
import { createRectNode } from '../src/core/document/factory';
import { findOverlayRootId, getOverlaySafeFrameClipIds, orderOverlayRenderNodes } from '../src/engines/canvas/overlayLayer';

describe('Canvas Overlay / Floating layer order', () => {
  it('paints an overlay root and all descendants after regular page layers without changing layout nodes', () => {
    const normal = { ...createRectNode(), id: 'normal' };
    const navbar = { ...createRectNode(), id: 'navbar', clipContent: true };
    const overlay = { ...createRectNode(), id: 'drawer', parentId: 'navbar', overlay: true, clipContent: true };
    const overlayText = { ...createRectNode(), id: 'drawer-text', parentId: 'drawer' };
    const nodeById = new Map([normal, navbar, overlay, overlayText].map((node) => [node.id, node]));
    const sourceOrder = [navbar, normal, overlay, overlayText];

    expect(findOverlayRootId(overlayText, nodeById)).toBe('drawer');
    expect(orderOverlayRenderNodes(sourceOrder, nodeById).map((node) => node.id)).toEqual([
      'navbar', 'normal', 'drawer', 'drawer-text',
    ]);
    expect(sourceOrder.map((node) => node.id)).toEqual(['navbar', 'normal', 'drawer', 'drawer-text']);
    expect(overlay.x).toBe(navbar.x);
  });

  it('filters clips above the overlay root but retains clips inside its own subtree', () => {
    const outerFrame = { ...createRectNode(), id: 'outer', clipContent: true };
    const navbar = { ...createRectNode(), id: 'navbar', parentId: 'outer', clipContent: true };
    const overlay = { ...createRectNode(), id: 'drawer', parentId: 'navbar', overlay: true, clipContent: true };
    const innerFrame = { ...createRectNode(), id: 'inner', parentId: 'drawer', clipContent: true };
    const text = { ...createRectNode(), id: 'text', parentId: 'inner' };
    const nodeById = new Map([outerFrame, navbar, overlay, innerFrame, text].map((node) => [node.id, node]));

    expect(getOverlaySafeFrameClipIds(overlay, 'drawer', nodeById, ['outer', 'navbar'])).toEqual([]);
    expect(getOverlaySafeFrameClipIds(text, 'drawer', nodeById, ['outer', 'navbar', 'drawer', 'inner'])).toEqual([
      'drawer', 'inner',
    ]);
  });

  it('does not detach unrelated layers when an overlay node has a missing parent reference', () => {
    const normal = { ...createRectNode(), id: 'normal' };
    const detached = { ...createRectNode(), id: 'detached', parentId: 'missing-parent', overlay: true };
    const nodes = [detached, normal];
    const nodeById = new Map(nodes.map((node) => [node.id, node]));
    expect(findOverlayRootId(detached, nodeById)).toBe('detached');
    expect(orderOverlayRenderNodes(nodes, nodeById).map((node) => node.id)).toEqual(['normal', 'detached']);
    expect(getOverlaySafeFrameClipIds(detached, 'detached', nodeById, ['missing-parent'])).toEqual([]);
  });
});
