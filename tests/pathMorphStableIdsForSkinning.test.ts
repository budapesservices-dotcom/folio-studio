import { describe, expect, it } from 'vitest';
import type { PathNode } from '../src/core/document/types';
import type { PathMorphSnapshot } from '../src/core/document/pathMorph';
import {
  applyMorphGeometryToDesignNode,
  evaluateMorphSnapshotsToAnchors,
  evaluatePreparedMorphPairToGeometry,
  prepareMorphPair,
} from '../src/core/document/pathMorph';

function makeAnchors(prefix: string, left: number, top: number) {
  return [
    { id: `${prefix}-top-left`, x: left, y: top, pointType: 'corner' as const },
    { id: `${prefix}-top-right`, x: left + 10, y: top, pointType: 'corner' as const },
    { id: `${prefix}-bottom-right`, x: left + 10, y: top + 10, pointType: 'corner' as const },
    { id: `${prefix}-bottom-left`, x: left, y: top + 10, pointType: 'corner' as const },
  ];
}

function toMorphPoints(points: ReturnType<typeof makeAnchors>): PathMorphSnapshot['points'] {
  return points.map((point) => ({ x: point.x, y: point.y, pt: 'c' }));
}

function makeSnapshot(
  mainPoints: ReturnType<typeof makeAnchors>,
  subpaths: ReturnType<typeof makeAnchors>[],
): PathMorphSnapshot {
  return {
    v: 1,
    closed: true,
    points: toMorphPoints(mainPoints),
    subpaths: subpaths.map((points) => ({
      closed: true,
      points: toMorphPoints(points),
    })),
  };
}

function makePathNode(): PathNode {
  return {
    id: 'compound-path',
    name: 'Compound Path',
    type: 'path',
    x: 0,
    y: 0,
    width: 320,
    height: 160,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points: makeAnchors('main', 10, 10),
    closed: true,
    subpaths: [
      { closed: true, points: makeAnchors('hole-a', 0, 0) },
      { closed: true, points: makeAnchors('hole-b', 100, 0) },
    ],
    style: { fill: '#ffffff', stroke: '#111111', strokeWidth: 1, fillRule: 'evenodd' },
  };
}

describe('Shape Morph — stable anchor identity for Path Skinning', () => {
  it('preserves source subpath IDs when centroid matching emits contours in a different order', () => {
    const source = makePathNode();
    const from = makeSnapshot(
      makeAnchors('from-main', 10, 10),
      [makeAnchors('from-a', 0, 0), makeAnchors('from-b', 100, 0)],
    );
    // The second source contour is the closest match to target contour 1, so
    // greedy centroid matching emits source index 1 before source index 0.
    const toMain = makeAnchors('to-main', 12, 12);
    const rotatedToMain = [toMain[2], toMain[3], toMain[0], toMain[1]];
    const to = makeSnapshot(
      rotatedToMain,
      [makeAnchors('to-a', -100, 0), makeAnchors('to-b', 110, 0)],
    );
    const geometry = evaluateMorphSnapshotsToAnchors(
      JSON.stringify(from),
      JSON.stringify(to),
      0.5,
      undefined,
      source.id,
    );
    expect(geometry?.subpathSourceIndices).toEqual([1, 0]);

    const projected = applyMorphGeometryToDesignNode(source, geometry!);
    if (projected.type !== 'path') throw new Error('Expected a PathNode after Morph projection.');

    expect(projected.points.map((point) => point.id)).toEqual(source.points.map((point) => point.id));
    expect(projected.subpaths?.[0].points.map((point) => point.id)).toEqual(
      source.subpaths?.[1].points.map((point) => point.id),
    );
    expect(projected.subpaths?.[1].points.map((point) => point.id)).toEqual(
      source.subpaths?.[0].points.map((point) => point.id),
    );

    const prepared = prepareMorphPair(JSON.stringify(from), JSON.stringify(to));
    expect(prepared?.compatible).toBe(true);
    const endpointGeometry = evaluatePreparedMorphPairToGeometry(prepared!, 1, undefined, source.id);
    const endpoint = applyMorphGeometryToDesignNode(source, endpointGeometry);
    if (endpoint.type !== 'path') throw new Error('Expected a PathNode at the Morph endpoint.');
    expect(endpoint.points.map((point) => point.id)).toEqual([
      source.points[2].id,
      source.points[3].id,
      source.points[0].id,
      source.points[1].id,
    ]);
    expect(endpoint.points.map((point) => [point.x, point.y])).toEqual(
      rotatedToMain.map((point) => [point.x, point.y]),
    );
    expect(endpoint.subpaths?.[0].points.map((point) => point.id)).toEqual(
      source.subpaths?.[0].points.map((point) => point.id),
    );
    expect(endpoint.subpaths?.[1].points.map((point) => point.id)).toEqual(
      source.subpaths?.[1].points.map((point) => point.id),
    );
  });

  it('does not forge source IDs when Morph resampling changes a contour point count', () => {
    const source = makePathNode();
    const from = makeSnapshot(
      makeAnchors('from-main', 10, 10),
      [makeAnchors('from-a', 0, 0), makeAnchors('from-b', 100, 0)],
    );
    const changedCount = [
      { id: 'target-a-1', x: -100, y: 0, pointType: 'corner' as const },
      { id: 'target-a-2', x: -90, y: 0, pointType: 'corner' as const },
      { id: 'target-a-3', x: -90, y: 10, pointType: 'corner' as const },
      { id: 'target-a-4', x: -100, y: 10, pointType: 'corner' as const },
      { id: 'target-a-5', x: -105, y: 5, pointType: 'corner' as const },
    ];
    const to: PathMorphSnapshot = {
      ...makeSnapshot(
        makeAnchors('to-main', 12, 12),
        [changedCount, makeAnchors('to-b', 110, 0)],
      ),
      morph: { matchMode: 'index' },
    };
    const geometry = evaluateMorphSnapshotsToAnchors(
      JSON.stringify(from),
      JSON.stringify(to),
      0.5,
      undefined,
      source.id,
    );
    const projected = applyMorphGeometryToDesignNode(source, geometry!);
    if (projected.type !== 'path') throw new Error('Expected a PathNode after Morph projection.');

    const resampledContour = projected.subpaths?.find((subpath) => subpath.points.length === 5);
    expect(resampledContour).toBeDefined();
    expect(resampledContour?.points.some((point) => point.id.startsWith('hole-'))).toBe(false);
  });
});
