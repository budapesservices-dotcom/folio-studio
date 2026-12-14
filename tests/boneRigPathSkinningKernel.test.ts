import { describe, expect, it } from 'vitest';
import type {
  BonePathPointWeights,
  PathNode,
  RigBone,
  RigDefinition,
} from '../src/core/document/types';
import { bindPathPointsToRig } from '../src/engines/rig/pathSkinAuthoring';
import {
  applyPathSkinningBufferToNode,
  createPathSkinningScratchBuffer,
  evaluatePreparedPathSkinningIntoBuffer,
  preparePathSkinning,
} from '../src/engines/rig/pathSkinningKernel';
import {
  applyAffineToPoint,
  getPreparedRig,
  invertAffine,
  multiplyAffine,
  evaluateRigFk,
} from '../src/engines/rig';
import { applyMatrixToPoint, computeNodeWorldMatrix, invertMatrix } from '../src/core/transform';

function makeBone(
  id: string,
  parentBoneId: string | null,
  length: number,
  x = 0,
  y = 0,
): RigBone {
  return {
    id,
    name: id,
    parentBoneId,
    attachRatio: 1,
    restPose: { x, y, rotationDeg: 0, length, scaleX: 1, scaleY: 1 },
    joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
    capabilities: { rigid: true },
  };
}

function makeRig(): RigDefinition {
  return {
    id: 'rig-path-skin',
    name: 'Path Skin Test Rig',
    schemaVersion: 1,
    rootBoneId: 'bone-root',
    rootAnchor: { x: 100, y: 200 },
    bones: [
      makeBone('bone-root', null, 100),
      makeBone('bone-arm', 'bone-root', 80),
    ],
    bindings: [],
  };
}

function makePathNode(overrides: Partial<PathNode> = {}): PathNode {
  return {
    id: 'path-character',
    type: 'path',
    name: 'Character Silhouette',
    x: 0,
    y: 0,
    width: 320,
    height: 280,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points: [
      {
        id: 'point-root',
        x: 150,
        y: 210,
        handleIn: { x: 145, y: 200 },
        handleOut: { x: 160, y: 220 },
        pointType: 'smooth',
      },
      { id: 'point-blend', x: 220, y: 210, pointType: 'smooth' },
      { id: 'point-arm', x: 260, y: 220, pointType: 'corner' },
      { id: 'point-unweighted', x: 290, y: 260, pointType: 'corner' },
    ],
    closed: true,
    subpaths: [{
      closed: false,
      points: [
        { id: 'point-hole', x: 230, y: 245, handleOut: { x: 238, y: 250 }, pointType: 'smooth' },
        { id: 'point-hole-end', x: 245, y: 250, pointType: 'corner' },
      ],
    }],
    style: { fill: '#ffffff', stroke: '#111111', strokeWidth: 2 },
    ...overrides,
  };
}

function addSkinBinding(rig = makeRig(), node = makePathNode()): RigDefinition {
  const pointWeights: BonePathPointWeights[] = [
    { pointId: 'point-root', influences: [{ boneId: 'bone-root', weight: 1 }] },
    {
      pointId: 'point-blend',
      influences: [
        { boneId: 'bone-root', weight: 0.5 },
        { boneId: 'bone-arm', weight: 0.5 },
      ],
    },
    { pointId: 'point-arm', influences: [{ boneId: 'bone-arm', weight: 1 }] },
    {
      pointId: 'point-hole',
      influences: [
        { boneId: 'bone-root', weight: 0.25 },
        { boneId: 'bone-arm', weight: 0.75 },
      ],
    },
  ];
  const result = bindPathPointsToRig(rig, node, pointWeights, {
    bindingId: 'skin-character',
    now: '2026-12-15T00:00:00.000Z',
  });
  if (!result.ok) throw new Error(result.reason ?? 'Could not prepare test Path Skin Binding.');
  return result.rig;
}

function expectedBoneDelta(rig: RigDefinition, boneId: string, posed: ReturnType<typeof evaluateRigFk>) {
  const preparedRig = getPreparedRig(rig);
  const index = preparedRig.evalIndexByBoneId.get(boneId);
  if (index === undefined) throw new Error('Test bone missing from prepared rig.');
  const inverseBind = invertAffine(preparedRig.restWorldMatrices[index]);
  if (!inverseBind) throw new Error('Test bind matrix unexpectedly singular.');
  return multiplyAffine(posed.bonesById[boneId].worldMatrix, inverseBind);
}

function applyExpectedWeightedWorldPoint(
  rig: RigDefinition,
  node: PathNode,
  point: { x: number; y: number },
  influences: readonly { boneId: string; weight: number }[],
  posed: ReturnType<typeof evaluateRigFk>,
  nodes: readonly PathNode[] = [node],
): { x: number; y: number } {
  const nodeById = new Map(nodes.map((item) => [item.id, item]));
  const nodeWorld = computeNodeWorldMatrix(node, nodeById);
  const sourceWorld = applyMatrixToPoint(nodeWorld, {
    x: node.x + point.x,
    y: node.y + point.y,
  });
  let x = 0;
  let y = 0;
  for (const influence of influences) {
    const delta = expectedBoneDelta(rig, influence.boneId, posed);
    const warped = applyAffineToPoint(delta, sourceWorld.x, sourceWorld.y);
    x += warped.x * influence.weight;
    y += warped.y * influence.weight;
  }
  return { x, y };
}

function resultWorldPoint(node: PathNode, point: { x: number; y: number }, nodes: readonly PathNode[] = [node]) {
  const nodeById = new Map(nodes.map((item) => [item.id, item]));
  return applyMatrixToPoint(computeNodeWorldMatrix(node, nodeById), {
    x: node.x + point.x,
    y: node.y + point.y,
  });
}

describe('Native Path Skinning Kernel — M1', () => {
  it('is identity at bind pose, including absolute Bezier control points and compound contours', () => {
    const original = makePathNode();
    const rig = addSkinBinding(makeRig(), original);
    const posed = evaluateRigFk(rig, {});
    const preparation = preparePathSkinning(rig, original);
    expect(preparation.valid).toBe(true);
    expect(preparation.prepared).toBeDefined();

    const prepared = preparation.prepared!;
    const scratch = createPathSkinningScratchBuffer(prepared.pointCount, prepared.usedBoneIds.length);
    const frame = evaluatePreparedPathSkinningIntoBuffer(
      prepared,
      original,
      posed,
      new Map([[original.id, original]]),
      scratch,
    );
    expect(frame.valid).toBe(true);

    const deformed = frame.deformedPointCount === 0
      ? original
      : applyPathSkinningBufferToNode(original, prepared, scratch);
    expect(deformed.points).toEqual(original.points);
    expect(deformed.subpaths).toEqual(original.subpaths);
    expect(deformed.points[3]).toBe(original.points[3]);
    expect(deformed.closed).toBe(original.closed);
    expect(deformed.subpaths?.[0].closed).toBe(false);
    expect(original.points[0].x).toBe(150);
  });

  it('applies one-bone rotation to anchors and absolute Bezier handles without mutating source AST', () => {
    const original = makePathNode();
    const rig = addSkinBinding(makeRig(), original);
    const posed = evaluateRigFk(rig, { 'bone-root': { rotationDeg: 90 } });
    const prepared = preparePathSkinning(rig, original).prepared!;
    const scratch = createPathSkinningScratchBuffer(prepared.pointCount, prepared.usedBoneIds.length);

    const frame = evaluatePreparedPathSkinningIntoBuffer(
      prepared,
      original,
      posed,
      new Map([[original.id, original]]),
      scratch,
    );
    expect(frame.valid).toBe(true);
    const deformed = applyPathSkinningBufferToNode(original, prepared, scratch);
    const delta = expectedBoneDelta(rig, 'bone-root', posed);
    const expectedAnchor = applyAffineToPoint(delta, 150, 210);
    const expectedHandleIn = applyAffineToPoint(delta, 145, 200);
    const expectedHandleOut = applyAffineToPoint(delta, 160, 220);

    expect(deformed.points[0].x).toBeCloseTo(expectedAnchor.x, 6);
    expect(deformed.points[0].y).toBeCloseTo(expectedAnchor.y, 6);
    expect(deformed.points[0].handleIn?.x).toBeCloseTo(expectedHandleIn.x, 6);
    expect(deformed.points[0].handleIn?.y).toBeCloseTo(expectedHandleIn.y, 6);
    expect(deformed.points[0].handleOut?.x).toBeCloseTo(expectedHandleOut.x, 6);
    expect(deformed.points[0].handleOut?.y).toBeCloseTo(expectedHandleOut.y, 6);

    expect(original.points[0].x).toBe(150);
    expect(original.points[0].handleOut).toEqual({ x: 160, y: 220 });
  });

  it('performs normalized multi-bone linear blend skinning at shared anchors', () => {
    const original = makePathNode();
    const rig = addSkinBinding(makeRig(), original);
    const posed = evaluateRigFk(rig, {
      'bone-root': { rotationDeg: 90 },
      'bone-arm': { rotationDeg: -90 },
    });
    const prepared = preparePathSkinning(rig, original).prepared!;
    const scratch = createPathSkinningScratchBuffer(prepared.pointCount, prepared.usedBoneIds.length);
    const frame = evaluatePreparedPathSkinningIntoBuffer(
      prepared,
      original,
      posed,
      new Map([[original.id, original]]),
      scratch,
    );
    expect(frame.valid).toBe(true);
    const deformed = applyPathSkinningBufferToNode(original, prepared, scratch);

    const expected = applyExpectedWeightedWorldPoint(
      rig,
      original,
      { x: 220, y: 210 },
      [
        { boneId: 'bone-root', weight: 0.5 },
        { boneId: 'bone-arm', weight: 0.5 },
      ],
      posed,
    );
    const actual = resultWorldPoint(deformed, deformed.points[1]);
    expect(actual.x).toBeCloseTo(expected.x, 6);
    expect(actual.y).toBeCloseTo(expected.y, 6);

    const rootOnly = applyExpectedWeightedWorldPoint(
      rig,
      original,
      { x: 220, y: 210 },
      [{ boneId: 'bone-root', weight: 1 }],
      posed,
    );
    const armOnly = applyExpectedWeightedWorldPoint(
      rig,
      original,
      { x: 220, y: 210 },
      [{ boneId: 'bone-arm', weight: 1 }],
      posed,
    );
    expect(actual.x).not.toBeCloseTo(rootOnly.x, 3);
    expect(actual.x).not.toBeCloseTo(armOnly.x, 3);
  });

  it('preserves partial weighting and subpath closure while updating only skinned anchors', () => {
    const original = makePathNode();
    const rig = addSkinBinding(makeRig(), original);
    const posed = evaluateRigFk(rig, { 'bone-root': { rotationDeg: 45 } });
    const preparation = preparePathSkinning(rig, original);
    const prepared = preparation.prepared!;
    const scratch = createPathSkinningScratchBuffer();
    const frame = evaluatePreparedPathSkinningIntoBuffer(
      prepared,
      original,
      posed,
      new Map([[original.id, original]]),
      scratch,
    );
    const deformed = applyPathSkinningBufferToNode(original, prepared, scratch);

    expect(frame.valid).toBe(true);
    expect(deformed.points[3]).toBe(original.points[3]);
    expect(deformed.points[3].x).toBe(290);
    expect(deformed.subpaths?.[0].closed).toBe(false);
    expect(deformed.subpaths?.[0].points[0].id).toBe('point-hole');
    expect(deformed.subpaths?.[0].points[0].handleOut).not.toEqual(original.subpaths?.[0].points[0].handleOut);
  });

  it('converts deformed world points back through rotated and non-uniformly scaled PathNode transforms', () => {
    const original = makePathNode({
      x: 40,
      y: 50,
      rotation: 28,
      scaleX: 1.7,
      scaleY: 0.65,
      transformOrigin: 'bottom-right',
    });
    const rig = addSkinBinding(makeRig(), original);
    const posed = evaluateRigFk(rig, { 'bone-root': { rotationDeg: 60 } });
    const prepared = preparePathSkinning(rig, original).prepared!;
    const scratch = createPathSkinningScratchBuffer(prepared.pointCount, prepared.usedBoneIds.length);
    const nodeMap = new Map([[original.id, original]]);
    const frame = evaluatePreparedPathSkinningIntoBuffer(prepared, original, posed, nodeMap, scratch);
    expect(frame.valid).toBe(true);

    const deformed = applyPathSkinningBufferToNode(original, prepared, scratch);
    const expected = applyExpectedWeightedWorldPoint(
      rig,
      original,
      original.points[0],
      [{ boneId: 'bone-root', weight: 1 }],
      posed,
    );
    const actual = resultWorldPoint(deformed, deformed.points[0]);
    expect(actual.x).toBeCloseTo(expected.x, 5);
    expect(actual.y).toBeCloseTo(expected.y, 5);
  });

  it('fails cleanly on stale topology and leaves the original PathNode untouched', () => {
    const original = makePathNode();
    const rig = addSkinBinding(makeRig(), original);
    const prepared = preparePathSkinning(rig, original).prepared!;
    const changed = {
      ...original,
      points: original.points.map((point, index) => index === 0 ? { ...point, id: 'replaced-point-id' } : point),
    };
    const posed = evaluateRigFk(rig, {});
    const result = evaluatePreparedPathSkinningIntoBuffer(
      prepared,
      changed,
      posed,
      new Map([[changed.id, changed]]),
      createPathSkinningScratchBuffer(),
    );
    expect(result.valid).toBe(false);
    expect(result.diagnostics[0].code).toBe('PATH_TOPOLOGY_MISMATCH');
    expect(changed.points[0].id).toBe('replaced-point-id');
    expect(original.points[0].id).toBe('point-root');
  });

  it('reuses caller-owned typed-array scratch storage across repeated frames', () => {
    const original = makePathNode();
    const rig = addSkinBinding(makeRig(), original);
    const posed = evaluateRigFk(rig, {});
    const prepared = preparePathSkinning(rig, original).prepared!;
    const scratch = createPathSkinningScratchBuffer(prepared.pointCount, prepared.usedBoneIds.length);
    const coordinates = scratch.coordinates;
    const matrices = scratch.boneDeltaMatrices;
    const nodeMap = new Map([[original.id, original]]);

    expect(evaluatePreparedPathSkinningIntoBuffer(prepared, original, posed, nodeMap, scratch).valid).toBe(true);
    expect(evaluatePreparedPathSkinningIntoBuffer(prepared, original, posed, nodeMap, scratch).valid).toBe(true);
    expect(scratch.coordinates).toBe(coordinates);
    expect(scratch.boneDeltaMatrices).toBe(matrices);
  });

});

describe('Native Path Skinning Kernel — M1.1 hot-path validation', () => {
  it('accepts transient coordinate and handle edits while retaining stable topology', () => {
    const original = makePathNode();
    const rig = addSkinBinding(makeRig(), original);
    const prepared = preparePathSkinning(rig, original).prepared!;
    const changedGeometry: PathNode = {
      ...original,
      points: original.points.map((point, index) => ({
        ...point,
        x: point.x + index * 2,
        ...(point.handleIn ? { handleIn: { x: point.handleIn.x + 5, y: point.handleIn.y - 3 } } : {}),
      })),
      subpaths: original.subpaths?.map((subpath) => ({
        ...subpath,
        points: subpath.points.map((point) => ({ ...point, y: point.y + 7 })),
      })),
    };
    const scratch = createPathSkinningScratchBuffer();
    const frame = evaluatePreparedPathSkinningIntoBuffer(
      prepared,
      changedGeometry,
      evaluateRigFk(rig, { 'bone-root': { rotationDeg: 30 } }),
      new Map([[changedGeometry.id, changedGeometry]]),
      scratch,
    );
    expect(frame.valid).toBe(true);
  });

  it('accepts compound subpath reordering because contour order is not topology-significant', () => {
    const base = makePathNode();
    const original = makePathNode({
      subpaths: [
        ...base.subpaths!,
        { closed: false, points: [{ id: 'contour-a-1', x: 1, y: 1, pointType: 'corner' }, { id: 'contour-a-2', x: 2, y: 2, pointType: 'corner' }] },
        { closed: true, points: [{ id: 'contour-b-1', x: 3, y: 3, pointType: 'corner' }, { id: 'contour-b-2', x: 4, y: 4, pointType: 'corner' }] },
      ],
    });
    const rig = addSkinBinding(makeRig(), original);
    const prepared = preparePathSkinning(rig, original).prepared!;
    const reordered: PathNode = { ...original, subpaths: [...original.subpaths!].reverse() };
    const frame = evaluatePreparedPathSkinningIntoBuffer(
      prepared,
      reordered,
      evaluateRigFk(rig, {}),
      new Map([[reordered.id, reordered]]),
      createPathSkinningScratchBuffer(),
    );
    expect(frame.valid).toBe(true);
  });

  it.each([
    ['main path closure', (node: PathNode): PathNode => ({ ...node, closed: !node.closed })],
    ['main point order', (node: PathNode): PathNode => ({ ...node, points: [...node.points].reverse() })],
    ['subpath closure', (node: PathNode): PathNode => ({
      ...node,
      subpaths: node.subpaths?.map((subpath) => ({ ...subpath, closed: !subpath.closed })),
    })],
    ['subpath point order', (node: PathNode): PathNode => ({
      ...node,
      subpaths: node.subpaths?.map((subpath) => ({ ...subpath, points: [...subpath.points].reverse() })),
    })],
    ['missing contour', (node: PathNode): PathNode => ({ ...node, subpaths: [] })],
  ])('rejects stale topology after %s changes', (_label, mutate) => {
    const original = makePathNode();
    const rig = addSkinBinding(makeRig(), original);
    const prepared = preparePathSkinning(rig, original).prepared!;
    const stale = mutate(original);
    const frame = evaluatePreparedPathSkinningIntoBuffer(
      prepared,
      stale,
      evaluateRigFk(rig, {}),
      new Map([[stale.id, stale]]),
      createPathSkinningScratchBuffer(),
    );
    expect(frame.valid).toBe(false);
    expect(frame.diagnostics[0].code).toBe('PATH_TOPOLOGY_MISMATCH');
  });

  it('reuses the same prepared bind data against transient node revisions and accepts shared hierarchy matrices', () => {
    const original = makePathNode();
    const rig = addSkinBinding(makeRig(), original);
    const prepared = preparePathSkinning(rig, original).prepared!;
    const changed = { ...original, rotation: 17, points: original.points.map((point) => ({ ...point, x: point.x + 1 })) };
    const nodeById = new Map([[changed.id, changed]]);
    const posed = evaluateRigFk(rig, {});
    const automaticScratch = createPathSkinningScratchBuffer();
    const automaticFrame = evaluatePreparedPathSkinningIntoBuffer(prepared, changed, posed, nodeById, automaticScratch);
    const worldMatrix = computeNodeWorldMatrix(changed, nodeById);
    const inverseWorldMatrix = invertMatrix(worldMatrix)!;
    const sharedScratch = createPathSkinningScratchBuffer();
    const sharedFrame = evaluatePreparedPathSkinningIntoBuffer(
      prepared,
      changed,
      posed,
      nodeById,
      sharedScratch,
      { worldMatrix, inverseWorldMatrix },
    );
    expect(automaticFrame.valid).toBe(true);
    expect(sharedFrame.valid).toBe(true);
    expect(sharedFrame.deformedPointCount).toBe(0);
    expect(sharedScratch.coordinates).toEqual(automaticScratch.coordinates);
  });

  it('reuses the subpath validation marker buffer across frames', () => {
    const original = makePathNode();
    const rig = addSkinBinding(makeRig(), original);
    const prepared = preparePathSkinning(rig, original).prepared!;
    const scratch = createPathSkinningScratchBuffer();
    const seen = scratch.subpathSeen;
    const nodeById = new Map([[original.id, original]]);
    const posed = evaluateRigFk(rig, {});
    expect(evaluatePreparedPathSkinningIntoBuffer(prepared, original, posed, nodeById, scratch).valid).toBe(true);
    expect(evaluatePreparedPathSkinningIntoBuffer(prepared, original, posed, nodeById, scratch).valid).toBe(true);
    expect(scratch.subpathSeen).toBe(seen);
  });

  it('grows and reuses the contour marker buffer for paths with more than four subpaths', () => {
    const base = makePathNode();
    const additional = Array.from({ length: 6 }, (_, contourIndex) => ({
      closed: contourIndex % 2 === 0,
      points: [
        { id: 'extra-' + contourIndex + '-a', x: contourIndex, y: 1, pointType: 'corner' as const },
        { id: 'extra-' + contourIndex + '-b', x: contourIndex + 1, y: 2, pointType: 'corner' as const },
      ],
    }));
    const original = makePathNode({ subpaths: [...base.subpaths!, ...additional] });
    const rig = addSkinBinding(makeRig(), original);
    const prepared = preparePathSkinning(rig, original).prepared!;
    const scratch = createPathSkinningScratchBuffer();
    const nodeById = new Map([[original.id, original]]);
    const posed = evaluateRigFk(rig, {});
    const initialSeen = scratch.subpathSeen;

    const first = evaluatePreparedPathSkinningIntoBuffer(prepared, original, posed, nodeById, scratch);
    expect(first.valid).toBe(true);
    expect(scratch.capacitySubpaths).toBeGreaterThanOrEqual(7);
    const grownSeen = scratch.subpathSeen;
    const second = evaluatePreparedPathSkinningIntoBuffer(prepared, original, posed, nodeById, scratch);
    expect(second.valid).toBe(true);
    expect(scratch.subpathSeen).toBe(grownSeen);
    expect(grownSeen).not.toBe(initialSeen);
  });

  it('rejects duplicated compound contours even when the contour count is unchanged', () => {
    const base = makePathNode();
    const original = makePathNode({
      subpaths: [
        ...base.subpaths!,
        { closed: true, points: [
          { id: 'second-contour-a', x: 1, y: 1, pointType: 'corner' },
          { id: 'second-contour-b', x: 2, y: 2, pointType: 'corner' },
        ] },
      ],
    });
    const rig = addSkinBinding(makeRig(), original);
    const prepared = preparePathSkinning(rig, original).prepared!;
    const stale: PathNode = {
      ...original,
      subpaths: [original.subpaths![0], { ...original.subpaths![0], points: [...original.subpaths![0].points] }],
    };
    const frame = evaluatePreparedPathSkinningIntoBuffer(
      prepared,
      stale,
      evaluateRigFk(rig, {}),
      new Map([[stale.id, stale]]),
      createPathSkinningScratchBuffer(),
    );
    expect(frame.valid).toBe(false);
    expect(frame.diagnostics[0].code).toBe('PATH_TOPOLOGY_MISMATCH');
  });

});

