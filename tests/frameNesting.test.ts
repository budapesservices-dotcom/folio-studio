import { describe, expect, it } from 'vitest';
import { createFrameNode, createRectNode } from '../src/core/document/factory';
import {
  attachFrameToParent,
  createCenteredFrameInsideParent,
  findInnermostContainingFrame,
  getSingleSelectedFrameParent,
} from '../src/core/document/frameNesting';
import { inferSpatialLayoutTree } from '../src/engines/layout/autoConstruct/structureInference';
import { inspectAutoLayoutConstruction } from '../src/engines/layout/autoConstruct/visualInspector';
import {
  AUTO_LAYOUT_NUMERIC_EPSILON_PX,
  DEFAULT_AUTO_LAYOUT_TOLERANCE_PX,
} from '../src/engines/layout/autoConstruct/types';
import type { DesignNode, FrameNode } from '../src/core/document/types';

describe('Frame nesting and forgiving Auto Layout guards', () => {
  it('uses 0.1px only as numeric precision and an 8px default for inference', () => {
    expect(AUTO_LAYOUT_NUMERIC_EPSILON_PX).toBe(0.1);
    expect(DEFAULT_AUTO_LAYOUT_TOLERANCE_PX).toBe(8);

    const first = { ...createRectNode(), id: 'near-row-a', x: 0, y: 0, width: 40, height: 24 };
    const second = { ...createRectNode(), id: 'near-row-b', x: 72, y: 6, width: 40, height: 24 };
    const inferred = inferSpatialLayoutTree([first, second]);

    expect(inferred.kind).toBe('flex');
    if (inferred.kind === 'flex') expect(inferred.direction).toBe('row');
  });

  it('allows up to the default 8px visual reflow but still blocks a larger jump', () => {
    const container: FrameNode = { ...createFrameNode(0, 0, 240, 120), id: 'inspect-frame' };
    const first: DesignNode = {
      ...createRectNode(), id: 'inspect-a', parentId: container.id,
      x: 20, y: 20, width: 30, height: 20,
    };
    const second: DesignNode = {
      ...createRectNode(), id: 'inspect-b', parentId: container.id,
      x: 80, y: 20, width: 30, height: 20,
    };

    const withinTolerance = inspectAutoLayoutConstruction(
      container,
      [first, second],
      [container, first, { ...second, x: 86 }],
    );
    expect(withinTolerance.passed).toBe(true);
    expect(withinTolerance.status).toBe('WARNING');
    expect(withinTolerance.maxDisplacementPx).toBe(6);

    const outsideTolerance = inspectAutoLayoutConstruction(
      container,
      [first, second],
      [container, first, { ...second, x: 89 }],
    );
    expect(outsideTolerance.passed).toBe(false);
    expect(outsideTolerance.status).toBe('BLOCKED');
  });

  it('auto-parents a newly drawn Frame to the innermost containing Frame', () => {
    const outer: FrameNode = { ...createFrameNode(0, 0, 500, 400), id: 'outer' };
    const inner: FrameNode = {
      ...createFrameNode(40, 40, 360, 300), id: 'inner', parentId: outer.id,
    };
    expect(
      findInnermostContainingFrame([outer, inner], { x: 100, y: 100, width: 120, height: 80 })?.id,
    ).toBe('inner');
  });

  it('ignores stale stored padding while a parent Frame is Freeform', () => {
    const parent: FrameNode = {
      ...createFrameNode(0, 0, 200, 120),
      id: 'freeform-parent',
      layout: {
        mode: 'none',
        direction: 'column',
        wrap: 'nowrap',
        gap: 12,
        padding: { top: 32, right: 32, bottom: 32, left: 32 },
        justifyContent: 'start',
        alignItems: 'start',
      },
    };
    expect(
      findInnermostContainingFrame([parent], { x: 4, y: 4, width: 190, height: 110 })?.id,
    ).toBe(parent.id);
  });

  it('does not auto-parent a Frame that is not fully inside the parent content area', () => {
    const parent: FrameNode = { ...createFrameNode(0, 0, 200, 120), id: 'parent' };
    expect(
      findInnermostContainingFrame([parent], { x: 160, y: 80, width: 60, height: 60 }),
    ).toBeNull();
  });

  it('selects the outer selected Frame root when selection includes its Frame descendants', () => {
    const outer: FrameNode = { ...createFrameNode(0, 0, 500, 400), id: 'outer' };
    const inner: FrameNode = {
      ...createFrameNode(40, 40, 300, 240), id: 'inner', parentId: outer.id,
    };
    expect(getSingleSelectedFrameParent([outer, inner], ['outer', 'inner'])?.id).toBe('outer');
    expect(getSingleSelectedFrameParent([outer, inner], ['inner'])?.id).toBe('inner');
    expect(getSingleSelectedFrameParent([outer, inner], ['outer', 'inner', 'other'])).toBe(outer);
  });

  it('Quick Add can center a new Frame inside a selected parent and gives Stack parents fixed child sizing', () => {
    const parent: FrameNode = {
      ...createFrameNode(10, 20, 400, 300),
      id: 'stack-parent',
      layout: {
        mode: 'flex', direction: 'column', wrap: 'nowrap', gap: 12,
        padding: { top: 20, right: 20, bottom: 20, left: 20 },
        justifyContent: 'start', alignItems: 'start',
      },
    };
    const nested = createCenteredFrameInsideParent(parent, 180, 120);
    expect(nested).not.toBeNull();
    expect(nested).toMatchObject({
      type: 'frame', parentId: parent.id, x: 120, y: 110,
      width: 180, height: 120,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    });
  });

  it('does not choose a parent when a second unrelated root is also selected', () => {
    const parent: FrameNode = { ...createFrameNode(0, 0, 300, 240), id: 'selected-parent' };
    const sibling: DesignNode = {
      ...createRectNode(), id: 'selected-sibling', x: 360, y: 20, width: 60, height: 40,
    };
    expect(getSingleSelectedFrameParent(
      [parent, sibling],
      [parent.id, sibling.id],
    )).toBeNull();
  });

  it('does not nest into a Frame hidden or locked through its ancestor', () => {
    const ancestor: FrameNode = {
      ...createFrameNode(0, 0, 500, 400), id: 'hidden-ancestor', visible: false,
    };
    const nested: FrameNode = {
      ...createFrameNode(40, 40, 300, 240), id: 'hidden-child', parentId: ancestor.id,
    };
    expect(
      findInnermostContainingFrame(
        [ancestor, nested],
        { x: 100, y: 100, width: 80, height: 60 },
      ),
    ).toBeNull();
  });

  it('uses 0.1px containment epsilon for Frames at the content edge', () => {
    const parent: FrameNode = { ...createFrameNode(0, 0, 200, 120), id: 'edge-parent' };
    expect(
      findInnermostContainingFrame([parent], {
        x: 0.05, y: 0.05, width: 199.9, height: 119.9,
      })?.id,
    ).toBe(parent.id);
  });

  it('attaches a nested Frame to an active parent Stack without losing drawn bounds', () => {
    const parent: FrameNode = {
      ...createFrameNode(0, 0, 240, 160),
      id: 'active-stack',
      layout: {
        mode: 'flex', direction: 'row', wrap: 'nowrap', gap: 8,
        padding: { top: 8, right: 8, bottom: 8, left: 8 },
        justifyContent: 'start', alignItems: 'start',
      },
    };
    const child: FrameNode = { ...createFrameNode(20, 30, 80, 60), id: 'new-child' };
    expect(attachFrameToParent(child, parent)).toMatchObject({
      parentId: parent.id, x: 20, y: 30, width: 80, height: 60,
      layoutChild: { widthMode: 'fixed', heightMode: 'fixed' },
    });
  });
});
