import { describe, expect, it } from 'vitest';
import { createRectNode } from '../src/core/document/factory';
import { isDesignNodeData } from '../src/core/commands/validation/nodeSchema';
import { isDesignNode } from '../src/core/document/validation/nodesAndDocument';
import type { DesignNode } from '../src/core/document/types';
import {
  applyMatrixToPoint,
  computeNodeLocalVisualMatrix,
  computeNodeWorldMatrix,
  computePivotSwitchPatch,
  decomposeMatrix2D,
  multiplyMatrices,
  resolveNodePivot,
  resolveSelectionPivot,
  worldDeltaToParentLocal,
  worldPointToLocal,
} from '../src/core/transform';
import { computeOriginSwitchPatch } from '../src/app/workspace/inspectorVectorHelpers';

const rect = (x: number, y: number, width: number, height: number) =>
  ({ ...createRectNode(0), x, y, width, height }) as DesignNode;

const corners = (n: { x: number; y: number; width: number; height: number }) => [
  { x: n.x, y: n.y },
  { x: n.x + n.width, y: n.y },
  { x: n.x + n.width, y: n.y + n.height },
  { x: n.x, y: n.y + n.height },
];

function expectSameCorners(before: DesignNode, after: DesignNode) {
  const a = computeNodeLocalVisualMatrix(before);
  const b = computeNodeLocalVisualMatrix(after);
  corners(before).forEach((c, i) => {
    const p = applyMatrixToPoint(a, c);
    const q = applyMatrixToPoint(b, corners(after)[i]);
    expect(q.x).toBeCloseTo(p.x, 2);
    expect(q.y).toBeCloseTo(p.y, 2);
  });
}

describe('V2.3 Phase 1 — .flop transform contract', () => {
  it('legacy node validates with neutral defaults and persists no derived matrix', () => {
    const node = rect(10, 20, 100, 50) as DesignNode;
    expect(node.scaleX).toBeUndefined();
    expect(node.visualOffset).toBeUndefined();
    expect(isDesignNodeData(node)).toBe(true);
    expect(isDesignNode(node)).toBe(true);
    expect(computeNodeLocalVisualMatrix(node)).toEqual([1, 0, 0, 1, 0, 0]);
    expect(JSON.stringify(node)).not.toMatch(/matrix|worldMatrix/i);
  });

  it('roundtrips new fields through JSON and rejects invalid ones', () => {
    const node = {
      ...rect(0, 0, 40, 40),
      scaleX: 2,
      scaleY: 0.5,
      visualOffset: { x: 5, y: -3 },
      customPivot: { x: 0.25, y: 0.75 },
    } as DesignNode;
    const round = JSON.parse(JSON.stringify(node));
    expect(round).toEqual(node);
    expect(isDesignNodeData(round)).toBe(true);
    expect(isDesignNode(round)).toBe(true);
    expect(isDesignNodeData({ ...round, scaleX: 0 })).toBe(false);
    expect(isDesignNodeData({ ...round, visualOffset: { x: 'a', y: 1 } })).toBe(false);
  });

  it('preserves shear for parent non-uniform scale + rotated child, and inverts exactly', () => {
    const parent = {
      ...rect(0, 0, 100, 100),
      id: 'p',
      type: 'frame',
      scaleX: 2,
      scaleY: 1,
    } as unknown as DesignNode;
    const child = {
      ...rect(10, 10, 40, 20),
      id: 'c',
      parentId: 'p',
      rotation: 30,
    } as DesignNode;
    const byId = new Map<string, DesignNode>([['p', parent], ['c', child]]);
    const world = computeNodeWorldMatrix(child, byId);
    const expected = multiplyMatrices(
      computeNodeLocalVisualMatrix(parent),
      computeNodeLocalVisualMatrix(child),
    );
    world.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 6));
    expect(Math.abs(decomposeMatrix2D(world).skewXDeg)).toBeGreaterThan(1);

    const pt = { x: 33, y: 17 };
    const back = worldPointToLocal(world, applyMatrixToPoint(world, pt))!;
    expect(back.x).toBeCloseTo(pt.x, 6);
    expect(back.y).toBeCloseTo(pt.y, 6);

    const parentWorld = computeNodeWorldMatrix(parent, byId);
    const d = worldDeltaToParentLocal(parentWorld, { x: 20, y: 7 })!;
    expect(d.x).toBeCloseTo(10, 6);
    expect(d.y).toBeCloseTo(7, 6);
  });

  it('9-point origin switch is zero-jump (helper + inspector handler), plain and transformed', () => {
    const plain = {
      ...rect(40, 30, 80, 40),
      rotation: 37,
      transformOrigin: 'center',
    } as DesignNode;
    const patch = computeOriginSwitchPatch(plain, 'br');
    expectSameCorners(plain, { ...plain, ...patch } as DesignNode);

    const scaled = { ...plain, scaleX: 1.5, scaleY: 0.8, visualOffset: { x: 4, y: 2 } } as DesignNode;
    const p2 = computeOriginSwitchPatch(scaled, 'tl');
    expect(p2.visualOffset).toBeDefined();
    expect(p2.x).toBeUndefined();
    expectSameCorners(scaled, { ...scaled, ...p2 } as DesignNode);
  });

  it('custom pivot overrides 9-point origin and switching to it is zero-jump', () => {
    const node = {
      ...rect(0, 0, 100, 100),
      rotation: 45,
      scaleX: 2,
      transformOrigin: 'top-left',
    } as DesignNode;
    const patch = computePivotSwitchPatch(node, { customPivot: { x: 0.5, y: 0.25 } });
    const next = { ...node, ...patch } as DesignNode;
    expect(resolveNodePivot(next)).toEqual({ x: 50, y: 25 });
    expectSameCorners(node, next);
    // explicit 9-point pick clears custom pivot
    const back = { ...next, ...computePivotSwitchPatch(next, { origin: 'center' }) } as DesignNode;
    expect(back.customPivot).toBeUndefined();
    expectSameCorners(node, back);
  });

  it('multi-selection shares a union-box pivot', () => {
    const a = { x: 0, y: 0, width: 10, height: 10 };
    const b = { x: 90, y: 40, width: 10, height: 10 };
    expect(resolveSelectionPivot([a, b], 'center')).toEqual({ x: 50, y: 25 });
    expect(resolveSelectionPivot([a, b], 'top-left')).toEqual({ x: 0, y: 0 });
  });
});
