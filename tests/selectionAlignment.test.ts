import { describe, expect, it } from 'vitest';
import type { DesignNode, FrameNode, RectNode } from '../src/core/document/types';
import {
  alignNodeToParentContainer,
  alignSelectionToFrame,
  alignSelectionWithoutBreakingLayout,
  distributeSelectionWithinFrame,
  distributeSelectionWithoutBreakingLayout,
  findNearestFrameAncestor,
  findSharedFrameAncestor,
} from '../src/app/workspace/selectionAlignment';

function makeFrame(id: string, layoutMode: 'none' | 'flex' | 'grid' = 'none'): FrameNode {
  return {
    id,
    name: id,
    type: 'frame',
    x: 100,
    y: 100,
    width: 300,
    height: 200,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: { fill: 'transparent', stroke: 'none', strokeWidth: 0 },
    layout: {
      mode: layoutMode,
      direction: 'row',
      gap: 12,
      padding: { top: 10, right: 30, bottom: 15, left: 20 },
    },
  };
}

function makeRect(
  id: string,
  parentId: string,
  x: number,
  y: number,
  width = 50,
  height = 40,
  extra: Partial<RectNode> = {},
): RectNode {
  return {
    id,
    name: id,
    type: 'rect',
    parentId,
    x,
    y,
    width,
    height,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    style: { fill: '#ffffff', stroke: 'none', strokeWidth: 0 },
    ...extra,
  };
}

describe('Context-aware Canvas Alignment inside Frame / Stack / Grid', () => {
  it('aligns a single Stack child to the padded parent content box without changing its solver-owned slot', () => {
    const parent = makeFrame('stack', 'flex');
    const child = makeRect('child', parent.id, 140, 130, 50, 40, {
      visualOffset: { x: 10, y: 0 },
    });

    const aligned = alignNodeToParentContainer(child, parent, 'horizontal-center');

    // Content bounds: x=120, width=250. Centered left edge=(120 + (250 - 50)/2)=220.
    expect(aligned.x).toBe(140);
    expect(aligned.y).toBe(130);
    expect(aligned.visualOffset).toEqual({ x: 80, y: 0 });
  });

  it('aligns a child within a freeform Frame and ignores inactive Stack padding', () => {
    const parent = makeFrame('freeform', 'none');
    const child = makeRect('freeform-child', parent.id, 150, 125, 50, 40, {
      visualOffset: { x: 5, y: 0 },
    });

    const aligned = alignNodeToParentContainer(child, parent, 'right');

    // Freeform content uses the full Frame box: 100 + 300 - 50 = 350.
    expect(aligned.x).toBe(345);
    expect(aligned.y).toBe(125);
    expect(aligned.visualOffset).toEqual({ x: 5, y: 0 });
  });

  it('aligns selected Grid siblings visually while preserving their Grid track positions', () => {
    const parent = makeFrame('grid', 'grid');
    const first = makeRect('first', parent.id, 130, 130);
    const second = makeRect('second', parent.id, 220, 150, 30, 40, {
      visualOffset: { x: 10, y: 0 },
    });
    const nodes: DesignNode[] = [parent, first, second];

    const aligned = alignSelectionWithoutBreakingLayout([first, second], nodes, 'left');
    const firstAligned = aligned.find((node) => node.id === first.id)!;
    const secondAligned = aligned.find((node) => node.id === second.id)!;

    expect(firstAligned.x).toBe(first.x);
    expect(secondAligned.x).toBe(second.x);
    expect(firstAligned.visualOffset).toBeUndefined();
    expect(secondAligned.visualOffset).toEqual({ x: -90, y: 0 });
    expect(firstAligned.x + (firstAligned.visualOffset?.x ?? 0)).toBe(130);
    expect(secondAligned.x + (secondAligned.visualOffset?.x ?? 0)).toBe(130);
  });

  it('distributes selected Stack children without mutating their layout slots', () => {
    const parent = makeFrame('stack-distribute', 'flex');
    const first = makeRect('first', parent.id, 20, 100, 20, 20);
    const second = makeRect('second', parent.id, 100, 100, 20, 20);
    const third = makeRect('third', parent.id, 200, 100, 20, 20, {
      visualOffset: { x: 10, y: 0 },
    });
    const nodes: DesignNode[] = [parent, first, second, third];

    const distributed = distributeSelectionWithoutBreakingLayout(
      [first, second, third],
      nodes,
      'horizontal',
    );

    expect(distributed.map((node) => node.x)).toEqual([20, 100, 200]);
    expect(distributed[0].visualOffset).toBeUndefined();
    expect(distributed[1].visualOffset).toEqual({ x: 15, y: 0 });
    expect(distributed[2].visualOffset).toEqual({ x: 10, y: 0 });
  });

  it('keeps absolute children on the direct-position alignment path instead of treating them as flow items', () => {
    const parent = makeFrame('absolute-parent', 'flex');
    const child = makeRect('absolute-child', parent.id, 140, 120, 50, 40, {
      layoutChild: { position: 'absolute' },
    });

    const aligned = alignNodeToParentContainer(child, parent, 'horizontal-center');

    expect(aligned.x).toBe(220);
    expect(aligned.visualOffset).toBeUndefined();
  });
});


describe('Frame-targeted Align and Distribute (Frame content as reference)', () => {
  it('aligns every selected sibling to the Frame content box, not to the selected group bounds', () => {
    const frame = makeFrame('target-frame', 'none');
    const left = makeRect('left', frame.id, 150, 130, 50, 40);
    const right = makeRect('right', frame.id, 260, 150, 30, 40);
    const nodes: DesignNode[] = [frame, left, right];

    const aligned = alignSelectionToFrame([left, right], nodes, frame, 'left');

    expect(aligned.map((node) => node.x + (node.visualOffset?.x ?? 0))).toEqual([100, 100]);
    expect(aligned.map((node) => node.y + (node.visualOffset?.y ?? 0))).toEqual([130, 150]);
  });

  it('uses the Frame inner content and preserves Stack/Grid solver slots for multi-selection', () => {
    const frame = makeFrame('target-grid', 'grid');
    const first = makeRect('first', frame.id, 130, 130, 50, 40);
    const second = makeRect('second', frame.id, 230, 150, 30, 40);
    const nodes: DesignNode[] = [frame, first, second];

    const aligned = alignSelectionToFrame([first, second], nodes, frame, 'horizontal-center');

    expect(aligned[0].x).toBe(first.x);
    expect(aligned[1].x).toBe(second.x);
    expect(aligned[0].x + (aligned[0].visualOffset?.x ?? 0)).toBe(220);
    expect(aligned[1].x + (aligned[1].visualOffset?.x ?? 0)).toBe(230);
  });

  it('finds the enclosing Frame through intermediate Groups', () => {
    const frame = makeFrame('outer-frame', 'none');
    const group = { ...makeRect('group', frame.id, 130, 120, 180, 120), type: 'group' as const };
    const child = makeRect('nested-child', group.id, 170, 140, 40, 30);
    const nodes: DesignNode[] = [frame, group as unknown as DesignNode, child];

    expect(findNearestFrameAncestor(child, nodes)?.id).toBe(frame.id);
    expect(alignNodeToParentContainer(child, frame, 'right', nodes).x).toBe(360);
  });

  it('distributes three selected Frame children across the Frame content width', () => {
    const frame = makeFrame('distribution-frame', 'none');
    const items = [
      makeRect('one', frame.id, 130, 130, 20, 20),
      makeRect('two', frame.id, 200, 130, 20, 20),
      makeRect('three', frame.id, 300, 130, 20, 20),
    ];
    const nodes: DesignNode[] = [frame, ...items];

    const distributed = distributeSelectionWithinFrame(items, nodes, frame, 'horizontal');

    expect(distributed.map((node) => node.x)).toEqual([100, 240, 380]);
  });

  it('falls back to normal selection semantics when selected layers do not share a Frame', () => {
    const firstFrame = makeFrame('first-frame', 'none');
    const secondFrame = { ...makeFrame('second-frame', 'none'), x: 500 };
    const first = makeRect('first', firstFrame.id, 120, 120);
    const second = makeRect('second', secondFrame.id, 540, 120);
    const nodes: DesignNode[] = [firstFrame, secondFrame, first, second];

    expect(findSharedFrameAncestor([first, second], nodes)).toBeNull();
    const aligned = alignSelectionWithoutBreakingLayout([first, second], nodes, 'left');
    expect(aligned.map((node) => node.x)).toEqual([120, 120]);
  });
});
