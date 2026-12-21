import { describe, expect, it } from 'vitest';
import { createRectNode } from '../src/core/document/factory';
import type { MotionPoseLayer } from '../src/engines/animation/runtimeContracts';
import { composeMotionPoseLayers } from '../src/engines/animation/preparedClip';

describe('base-relative motion pose layers', () => {
  it('composes absolute sampled values as base-relative additive deltas', () => {
    const node = { ...createRectNode(1), x: 10, y: 20, rotation: 5, scaleX: 2, scaleY: 2 };
    const layer: MotionPoseLayer = {
      id: 'state-machine:test',
      source: 'keyframe-clip',
      blendMode: 'additive',
      coordinateSpace: 'base-relative',
      weight: 1,
      poses: { [node.id]: { x: 35, y: 12, rotation: 20, scale: 3, opacity: 0.8 } },
    };
    const actual = composeMotionPoseLayers([layer], { baseNodesById: new Map([[node.id, node]]) });
    expect(actual[node.id]).toMatchObject({ x: 35, y: 12, rotation: 20, scale: 4, opacity: 0.8 });
  });

  it('weights base-relative channels from their AST base values', () => {
    const node = { ...createRectNode(2), x: 10, y: 4, rotation: 0 };
    const layer: MotionPoseLayer = {
      id: 'state-machine:weighted',
      source: 'keyframe-clip',
      blendMode: 'additive',
      coordinateSpace: 'base-relative',
      weight: 0.5,
      poses: { [node.id]: { x: 30, y: 8 } },
    };
    const actual = composeMotionPoseLayers([layer], { baseNodesById: new Map([[node.id, node]]) });
    expect(actual[node.id]).toMatchObject({ x: 20, y: 6 });
  });
});
