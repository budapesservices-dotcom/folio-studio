import { describe, expect, it } from 'vitest';
import type { PathNode } from '../src/core/document/types';
import { computeArrowheadSize, resolveArrowPathGeometry } from '../src/core/document/vector';
import { resizeNodes } from '../src/engines/canvas/geometry';

function makeArrow(strokeWidth: number): PathNode {
  return {
    id: 'arrow',
    name: 'Arrow',
    type: 'path',
    x: 0,
    y: 0,
    width: 120,
    height: 20,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    closed: false,
    points: [
      { id: 'start', x: 0, y: 10, pointType: 'corner' },
      { id: 'end', x: 120, y: 10, pointType: 'corner' },
    ],
    style: {
      fill: 'none',
      stroke: '#ffffff',
      strokeWidth,
      arrowEnd: true,
    },
  };
}

describe('Arrowhead proportional sizing', () => {
  it('preserves the established 2px-stroke default while allowing thin strokes to shrink the triangle', () => {
    expect(computeArrowheadSize(2)).toBe(10);
    expect(computeArrowheadSize(1)).toBe(5);
    expect(computeArrowheadSize(0.5)).toBe(2.5);
    expect(computeArrowheadSize(3)).toBeCloseTo(11.4, 5);
  });

  it('uses the smaller arrowhead geometry after resizing a path arrow narrower', () => {
    const arrow = makeArrow(2);
    const resized = resizeNodes(
      [arrow],
      { x: 0, y: 0, width: 120, height: 20 },
      'e',
      -60,
      0,
    )[0] as PathNode;

    expect(resized.width).toBe(60);
    expect(resized.style.strokeWidth).toBeCloseTo(1, 5);
    const originalGeometry = resolveArrowPathGeometry(arrow.points, arrow.closed, {
      arrowEnd: arrow.style.arrowEnd,
      strokeWidth: arrow.style.strokeWidth,
    });
    const resizedGeometry = resolveArrowPathGeometry(resized.points, resized.closed, {
      arrowEnd: resized.style.arrowEnd,
      strokeWidth: resized.style.strokeWidth,
    });
    expect(originalGeometry.arrowSize).toBe(10);
    expect(resizedGeometry.arrowSize).toBe(5);
    expect(resizedGeometry.heads[0].size).toBeLessThan(originalGeometry.heads[0].size);
  });
});
