import { describe, expect, it } from 'vitest';
import type { DesignNode } from '../src/core/document/types';
import { composeMotionPoseLayers } from '../src/engines/animation/preparedClip';

describe('Animation layer composition base-value regressions', () => {
  it('adds deltas to the actual node base for filters, path trim, and drop-shadow channels', () => {
    const baseNode = {
      id: 'base-node',
      name: 'Base Node',
      type: 'rect',
      x: 20,
      y: 30,
      width: 120,
      height: 80,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      onCanvas: true,
      style: { fill: '#fff', stroke: 'none', strokeWidth: 0, radius: 0, trimEnd: 75 },
      cssFilters: { brightness: 150, contrast: 120, saturate: 80, grayscale: 15 },
      effects: [{
        id: 'shadow',
        type: 'drop-shadow',
        visible: true,
        x: 8,
        y: 10,
        blur: 12,
        spread: 3,
        color: 'rgba(0, 0, 0, 0.5)',
      }],
    } as unknown as DesignNode;

    const composed = composeMotionPoseLayers([{
      id: 'additive-effect-delta',
      source: 'keyframe-clip',
      blendMode: 'additive',
      coordinateSpace: 'delta',
      weight: 1,
      poses: {
        'base-node': {
          brightness: -20,
          contrast: 5,
          saturate: 10,
          grayscale: -5,
          trimEnd: -5,
          shadowOffsetX: 2,
          shadowBlur: 3,
          shadowSpread: -1,
          shadowOpacity: 0.1,
        },
      },
    }], {
      baseNodesById: new Map([['base-node', baseNode]]),
    });

    expect(composed['base-node']?.brightness).toBe(130);
    expect(composed['base-node']?.contrast).toBe(125);
    expect(composed['base-node']?.saturate).toBe(90);
    expect(composed['base-node']?.grayscale).toBe(10);
    expect(composed['base-node']?.trimEnd).toBe(70);
    expect(composed['base-node']?.shadowOffsetX).toBe(10);
    expect(composed['base-node']?.shadowBlur).toBe(15);
    expect(composed['base-node']?.shadowSpread).toBe(2);
    expect(composed['base-node']?.shadowOpacity).toBe(0.6);
  });
});
