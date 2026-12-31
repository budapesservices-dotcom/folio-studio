import { describe, expect, it } from 'vitest';
import { createFrameNode, createRectNode } from '../src/core/document/factory';
import { getEffectiveLayerStates } from '../src/core/document/layers';
import type { DesignNode, FrameNode, RectNode } from '../src/core/document/types';
import {
  getAuthoritativePaintOrder,
  hitTestNodesAtPoint,
  hitTestStack,
} from '../src/engines/canvas/hitTest';

function makeRect(overrides: Partial<RectNode> & { id: string }): RectNode {
  const base = createRectNode();
  return {
    ...base,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    style: { ...base.style, fill: '#3366ff', stroke: 'none', strokeWidth: 0, radius: 0 },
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
    style: { ...base.style, fill: '#eeeeee', stroke: 'none', strokeWidth: 0, radius: 0 },
    ...overrides,
  };
}

describe('P0.4 Authoritative Paint-Order Hit-Stack Memoized', () => {
  it('(a) returns overlapping siblings and nested children in topmost-first paint order', () => {
    const parentA = makeFrame({ id: 'parent-a', x: 0, y: 0, width: 200, height: 200 });
    const childA1 = makeRect({ id: 'child-a1', parentId: parentA.id, x: 20, y: 20, width: 100, height: 100 });
    const childA2 = makeRect({ id: 'child-a2', parentId: parentA.id, x: 20, y: 20, width: 100, height: 100 });
    const siblingB = makeRect({ id: 'sibling-b', x: 20, y: 20, width: 100, height: 100 });

    // Intentionally pass out-of-DFS order (children before sibling or interleaved)
    const nodes: DesignNode[] = [parentA, siblingB, childA1, childA2];

    const paintOrder = getAuthoritativePaintOrder(nodes);
    expect(paintOrder.map((n) => n.id)).toEqual(['parent-a', 'child-a1', 'child-a2', 'sibling-b']);

    const stack = hitTestStack({ x: 50, y: 50 }, nodes);
    expect(stack.map((n) => n.id)).toEqual(['sibling-b', 'child-a2', 'child-a1', 'parent-a']);
  });

  it('(b) excludes hidden nodes (visible: false) and entire subtrees under hidden parents', () => {
    const visibleBack = makeRect({ id: 'visible-back', x: 0, y: 0, width: 100, height: 100 });
    const hiddenSibling = makeRect({ id: 'hidden-sibling', x: 0, y: 0, width: 100, height: 100, visible: false });
    const hiddenParent = makeFrame({ id: 'hidden-parent', x: 0, y: 0, width: 100, height: 100, visible: false });
    const childOfHidden = makeRect({ id: 'child-of-hidden', parentId: hiddenParent.id, x: 0, y: 0, width: 100, height: 100 });

    const nodes: DesignNode[] = [visibleBack, hiddenSibling, hiddenParent, childOfHidden];
    const paintOrder = getAuthoritativePaintOrder(nodes);
    expect(paintOrder.map((n) => n.id)).toEqual(['visible-back']);

    const stack = hitTestStack({ x: 50, y: 50 }, nodes);
    expect(stack.map((n) => n.id)).toEqual(['visible-back']);
  });

  it('(c) clips overflowing children outside parent frame when clipContent is enabled', () => {
    const clippedParent = makeFrame({
      id: 'clipped-parent',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      clipContent: true,
    });
    // Child overflows from x=50..200
    const overflowingChild = makeRect({
      id: 'overflow-child',
      parentId: clippedParent.id,
      x: 50,
      y: 20,
      width: 150,
      height: 60,
    });

    const nodes: DesignNode[] = [clippedParent, overflowingChild];

    // Inside parent bounds -> hits child on top of parent
    const insideHits = hitTestStack({ x: 75, y: 50 }, nodes);
    expect(insideHits.map((n) => n.id)).toEqual(['overflow-child', 'clipped-parent']);

    // Outside parent bounds (x=150 is inside child's raw box, but clipped by parent)
    const outsideHits = hitTestStack({ x: 150, y: 50 }, nodes);
    expect(outsideHits).toEqual([]);
  });

  it('(d) accurately hit-tests a 45-degree rotated node using inverse world transform', () => {
    // 100x100 square centered at (150, 150), rotated 45 deg
    const rotated = makeRect({
      id: 'rotated-45',
      x: 100,
      y: 100,
      width: 100,
      height: 100,
      rotation: 45,
    });
    const nodes: DesignNode[] = [rotated];

    // Center (150, 150) is inside the rotated square
    expect(hitTestStack({ x: 150, y: 150 }, nodes).map((n) => n.id)).toEqual(['rotated-45']);

    // Top-left corner of unrotated box (102, 102) is OUTSIDE the 45-deg rotated diamond
    expect(hitTestStack({ x: 102, y: 102 }, nodes)).toEqual([]);
  });

  it('(e) memoizes getAuthoritativePaintOrder by nodes array reference via WeakMap', () => {
    const a = makeRect({ id: 'a' });
    const b = makeRect({ id: 'b' });
    const nodes: DesignNode[] = [a, b];

    const first = getAuthoritativePaintOrder(nodes);
    const second = getAuthoritativePaintOrder(nodes);
    expect(first).toBe(second);

    const nextNodes: DesignNode[] = [a, b];
    const third = getAuthoritativePaintOrder(nextNodes);
    expect(third).not.toBe(first);
    expect(third.map((n) => n.id)).toEqual(['a', 'b']);
  });

  it('(f) preserves backward compatibility with hitTestNodesAtPoint', () => {
    const back = makeRect({ id: 'back', x: 0, y: 0, width: 100, height: 100 });
    const front = makeRect({ id: 'front', x: 0, y: 0, width: 100, height: 100 });
    const nodes: DesignNode[] = [back, front];
    const layerStates = getEffectiveLayerStates(nodes);

    const topId = hitTestNodesAtPoint(nodes, { x: 50, y: 50 }, layerStates);
    const stackTopId = hitTestStack({ x: 50, y: 50 }, nodes, { layerStates })[0]?.id ?? null;

    expect(topId).toBe('front');
    expect(stackTopId).toBe('front');
  });
});
