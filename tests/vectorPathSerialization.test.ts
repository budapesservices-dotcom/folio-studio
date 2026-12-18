import { describe, expect, it } from 'vitest';
import type { VectorAnchorPoint, VectorSubpath } from '../src/core/document/types';
import {
  createPathPointsSvgSerializationScratch,
  serializePathPointsToSvgD,
  serializePathPointsToSvgDWithScratch,
} from '../src/core/document/vector';

describe('Path SVG serialization scratch buffer', () => {
  it('preserves exact command output for Bezier anchors and compound contours', () => {
    const points: VectorAnchorPoint[] = [
      {
        id: 'p0',
        x: 0,
        y: 0,
        handleOut: { x: 1, y: 2 },
        pointType: 'smooth',
      },
      {
        id: 'p1',
        x: 10,
        y: 0,
        handleIn: { x: 8, y: 2 },
        pointType: 'smooth',
      },
      { id: 'p2', x: 10, y: 10, pointType: 'corner' },
    ];
    const subpaths: VectorSubpath[] = [
      {
        points: [
          { id: 's0', x: 20, y: 20, pointType: 'corner' },
          { id: 's1', x: 30, y: 30, pointType: 'corner' },
        ],
        closed: false,
      },
    ];
    const expected = 'M 0 0 C 1 2 8 2 10 0 L 10 10 L 0 0 Z M 20 20 L 30 30';
    const scratch = createPathPointsSvgSerializationScratch();

    expect(serializePathPointsToSvgDWithScratch(points, true, subpaths, scratch)).toBe(expected);
    expect(serializePathPointsToSvgD(points, true, subpaths)).toBe(expected);
  });

  it('reuses the same command array when geometry changes between frames', () => {
    const scratch = createPathPointsSvgSerializationScratch();
    const reusableParts = scratch.parts;
    const firstPoints: VectorAnchorPoint[] = [
      { id: 'a', x: 0, y: 0, pointType: 'corner' },
      { id: 'b', x: 10, y: 0, pointType: 'corner' },
      { id: 'c', x: 10, y: 10, pointType: 'corner' },
    ];
    const secondPoints: VectorAnchorPoint[] = [
      { id: 'a', x: 2, y: 3, pointType: 'corner' },
      { id: 'b', x: 14, y: 3, pointType: 'corner' },
      { id: 'c', x: 14, y: 13, pointType: 'corner' },
    ];

    const first = serializePathPointsToSvgDWithScratch(firstPoints, true, undefined, scratch);
    const firstPartsCount = scratch.parts.length;
    const second = serializePathPointsToSvgDWithScratch(secondPoints, true, undefined, scratch);

    expect(first).toBe('M 0 0 L 10 0 L 10 10 L 0 0 Z');
    expect(second).toBe('M 2 3 L 14 3 L 14 13 L 2 3 Z');
    expect(second).not.toBe(first);
    expect(scratch.parts).toBe(reusableParts);
    expect(scratch.parts.length).toBe(firstPartsCount);
    expect(second).toBe(serializePathPointsToSvgD(secondPoints, true));
  });

  it('keeps rounded-corner and open-contour output identical to the default serializer', () => {
    const rounded: VectorAnchorPoint[] = [
      { id: 'r0', x: 0, y: 0, pointType: 'corner', cornerRadius: 4 },
      { id: 'r1', x: 40, y: 0, pointType: 'corner', cornerRadius: 4 },
      { id: 'r2', x: 40, y: 30, pointType: 'corner', cornerRadius: 4 },
      { id: 'r3', x: 0, y: 30, pointType: 'corner', cornerRadius: 4 },
    ];
    const open: VectorSubpath[] = [
      {
        points: [
          { id: 'o0', x: 5, y: 6, pointType: 'smooth', handleOut: { x: 9, y: 12 } },
          { id: 'o1', x: 18, y: 22, pointType: 'smooth', handleIn: { x: 14, y: 16 } },
        ],
        closed: false,
      },
    ];
    const scratch = createPathPointsSvgSerializationScratch();

    const actual = serializePathPointsToSvgDWithScratch(rounded, true, open, scratch);
    const expected = serializePathPointsToSvgD(rounded, true, open);

    expect(actual).toBe(expected);
    expect(actual).toContain('C ');
    expect(actual).not.toContain('undefined');
  });

  it('clears previous contour commands before serializing an empty path', () => {
    const scratch = createPathPointsSvgSerializationScratch();
    const points: VectorAnchorPoint[] = [
      { id: 'p0', x: 0, y: 0, pointType: 'corner' },
      { id: 'p1', x: 10, y: 0, pointType: 'corner' },
    ];

    expect(serializePathPointsToSvgDWithScratch(points, false, undefined, scratch)).toBe('M 0 0 L 10 0');
    expect(serializePathPointsToSvgDWithScratch([], false, undefined, scratch)).toBe('');
    expect(scratch.parts).toEqual([]);
  });
});

describe('Immutable SVG path serialization cache', () => {
  it('keys cached geometry by contour closure and compound-contour identity', () => {
    const points: VectorAnchorPoint[] = [
      { id: 'cache-a', x: 0, y: 0, pointType: 'corner' },
      { id: 'cache-b', x: 12, y: 0, pointType: 'corner' },
    ];
    const firstSubpaths: VectorSubpath[] = [{
      points: [
        { id: 'cache-s0', x: 20, y: 20, pointType: 'corner' },
        { id: 'cache-s1', x: 24, y: 24, pointType: 'corner' },
      ],
      closed: false,
    }];
    const secondSubpaths: VectorSubpath[] = [{
      points: [
        { id: 'cache-t0', x: 30, y: 30, pointType: 'corner' },
        { id: 'cache-t1', x: 36, y: 36, pointType: 'corner' },
      ],
      closed: true,
    }];

    const closed = serializePathPointsToSvgD(points, true);
    const open = serializePathPointsToSvgD(points, false);
    const withFirst = serializePathPointsToSvgD(points, false, firstSubpaths);
    const withSecond = serializePathPointsToSvgD(points, false, secondSubpaths);

    expect(closed).not.toBe(open);
    expect(withFirst).not.toBe(withSecond);
    expect(withFirst).toContain('M 20 20');
    expect(withSecond).toContain('M 30 30');
  });

  it('keeps changed immutable point arrays independent from cached prior geometry', () => {
    const first: VectorAnchorPoint[] = [
      { id: 'stable-a', x: 1, y: 2, pointType: 'corner' },
      { id: 'stable-b', x: 3, y: 4, pointType: 'corner' },
    ];
    const second: VectorAnchorPoint[] = first.map((point) => ({ ...point, x: point.x + 10 }));
    const firstD = serializePathPointsToSvgD(first, false);
    const secondD = serializePathPointsToSvgD(second, false);

    expect(firstD).toBe('M 1 2 L 3 4');
    expect(secondD).toBe('M 11 2 L 13 4');
    expect(secondD).not.toBe(firstD);
  });
});
