import { describe, expect, it } from 'vitest';
import type { PathNode } from '../src/core/document/types';
import { compileDocumentBoneRigs } from '../src/engines/animation/boneRigCodegen';
import { emitPathSkinningRuntimeLines } from '../src/engines/animation/pathSkinningCodegen';
import { bindPathPointsToRig, createRigFromDrag } from '../src/engines/rig';
import { applyCornerRoundingToAnchors } from '../src/core/document/vector';

function createSkinnedPathFixture() {
  const path: PathNode = {
    id: 'skin-path',
    type: 'path',
    name: 'Skin Path',
    parentId: null,
    x: 0,
    y: 0,
    width: 120,
    height: 120,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    points: [
      { id: 'p0', x: 50, y: 40, pointType: 'corner' },
      { id: 'p1', x: 110, y: 40, pointType: 'corner' },
      { id: 'p2', x: 110, y: 100, pointType: 'corner' },
      { id: 'p3', x: 50, y: 100, pointType: 'corner' },
    ],
    closed: true,
    style: { fill: '#38bdf8', stroke: '#0f172a', strokeWidth: 2 },
  };
  const built = createRigFromDrag({ x: 50, y: 40 }, { x: 110, y: 40 }, { name: 'Path Skin Rig' });
  const result = bindPathPointsToRig(
    built.rig,
    path,
    path.points.map((point) => ({
      pointId: point.id,
      influences: [{ boneId: built.rootBoneId, weight: 1 }],
    })),
    { bindingId: 'skin-path-binding', now: '2026-12-16T00:00:00.000Z' },
  );
  if (!result.ok) throw new Error(result.reason);
  return { path, rig: result.rig, rootBoneId: built.rootBoneId };
}

describe('Path Skinning browser codegen contract', () => {
  it('matches native corner rounding for interior anchors on open contours', () => {
    const points = [
      { id: 'open-start', x: 0, y: 0, pointType: 'corner' as const, cornerRadius: 8 },
      { id: 'open-middle', x: 24, y: 0, pointType: 'corner' as const, cornerRadius: 6 },
      { id: 'open-end', x: 24, y: 24, pointType: 'corner' as const, cornerRadius: 8 },
    ];
    const js = emitPathSkinningRuntimeLines('', 'js').join('\n');
    const createRuntimeFunction = Function(js + '\nreturn skinRoundCorners;') as () => (
      anchors: typeof points,
      closed: boolean,
      hasRoundedCorners: boolean,
    ) => typeof points;
    const generated = createRuntimeFunction()(points, false, true);
    const native = applyCornerRoundingToAnchors(points, false);

    expect(generated).toEqual(native);
    expect(generated).toHaveLength(4);
    expect(generated[0]).toEqual(points[0]);
    expect(generated[generated.length - 1]).toEqual(points[2]);
    expect(generated.some((point) => point.id === 'open-middle-r0')).toBe(true);
    expect(generated.some((point) => point.id === 'open-middle-r1')).toBe(true);
  });
  it('filters generated path-skin bones by stable IDs when source order differs from evaluation order', () => {
    const js = emitPathSkinningRuntimeLines('', 'js').join('\n');
    const createRuntimeFunction = Function(js + '\nreturn skinPrepareBoneDeltas;') as () => (
      binding: {
        usedBoneIndices: number[];
        usedBoneIds: string[];
        inverseBindMatrices: number[];
      },
      frame: {
        worldA: number[];
        worldB: number[];
        worldC: number[];
        worldD: number[];
        worldTx: number[];
        worldTy: number[];
      },
      poseWeight: number,
      allowedBoneIds: string[],
      scratch: { deltas: Float64Array; ready: Uint8Array },
    ) => Float64Array;
    const prepareBoneDeltas = createRuntimeFunction();
    const deltas = prepareBoneDeltas(
      {
        // Compact binding order follows stable IDs; native evaluation order is root first.
        // The source rig array is deliberately child-first to catch positional ID lookups.
        usedBoneIndices: [1, 0],
        usedBoneIds: ['child', 'root'],
        inverseBindMatrices: [
          1, 0, 0, 1, 0, 0,
          1, 0, 0, 1, 0, 0,
        ],
      },
      {
        worldA: [1, 1],
        worldB: [0, 0],
        worldC: [0, 0],
        worldD: [1, 1],
        worldTx: [11, 29],
        worldTy: [13, 31],
      },
      1,
      ['root'],
      { deltas: new Float64Array(12), ready: new Uint8Array(2) },
    );

    // Evaluation index 0 is root and receives its world translation.
    expect(Array.from(deltas.slice(0, 6))).toEqual([1, 0, 0, 1, 11, 13]);
    // Evaluation index 1 is child and stays at identity because only root is allowed.
    expect(Array.from(deltas.slice(6, 12))).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it('applies interpolated Morph corner radii to cached path points without changing anchor count', () => {
    const js = emitPathSkinningRuntimeLines('', 'js').join('\n');
    const createRuntimeFunction = Function(js + '\nreturn skinApplyMorphCornerRadii;') as () => (
      points: Array<{ id: string; pointType: string; cornerRadius?: number }>,
      radii: number[],
      pointTypes?: Array<'c' | 's' | 'y'>,
    ) => typeof points;
    const applyMorphCornerRadii = createRuntimeFunction();
    const points = [
      { id: 'radius-a', pointType: 'corner' },
      { id: 'radius-b', pointType: 'corner', cornerRadius: 12 },
      { id: 'radius-c', pointType: 'smooth' },
    ];

    const result = applyMorphCornerRadii(points, [0, 4.5, 0], ['s', 'c', 'y']);
    expect(result).toHaveLength(3);
    expect(result.map((point) => point.id)).toEqual(['radius-a', 'radius-b', 'radius-c']);
    expect(result[0].cornerRadius).toBeUndefined();
    expect(result[1].cornerRadius).toBe(4.5);
    expect(result[2].cornerRadius).toBeUndefined();
    expect(result.map((point) => point.pointType)).toEqual(['smooth', 'corner', 'symmetric']);

    expect(emitPathSkinningRuntimeLines('', 'js').join('\n')).toContain('data-folio-path-skin-bound');
  });

  it('compiles path-only rigs into JSON-safe export payloads using the prepared native influence tables', () => {
    const { path, rig } = createSkinnedPathFixture();
    const compiled = compileDocumentBoneRigs([rig], new Map([[path.id, path]]));
    expect(compiled.rigs).toHaveLength(1);
    expect(compiled.rigs[0].bindings).toHaveLength(0);
    expect(compiled.rigs[0].pathSkinBindings).toHaveLength(1);

    const binding = compiled.rigs[0].pathSkinBindings[0];
    expect(binding.targetNodeId).toBe(path.id);
    expect(binding.points).toHaveLength(4);
    expect(binding.contours).toEqual([{ pointCount: 4, closed: true }]);
    expect(binding.pointInfluenceOffsets).toEqual([0, 1, 2, 3, 4]);
    expect(binding.influenceBoneIndices).toEqual([0, 0, 0, 0]);
    expect(binding.influenceWeights).toEqual([1, 1, 1, 1]);
    expect(binding.inverseBindMatrices).toHaveLength(6);
    expect(binding.usedBoneIds).toHaveLength(1);
  });

  it('emits one CSP-safe JS/TS runtime adapter for path anchors, Bezier handles, Morph geometry and SVG export markers', () => {
    const js = emitPathSkinningRuntimeLines('  ', 'js').join('\n');
    const ts = emitPathSkinningRuntimeLines('', 'ts').join('\n');
    expect(js).toContain('function applyCompiledRigPathSkinning');
    expect(js).toContain('var skinNodeElementCache = Object.create(null);');
    expect(js).toContain('if (cached && cached.isConnected && cached.getAttribute("data-folio-id") === nodeId) return cached;');
    expect(js).toContain('if (cached) delete skinNodeElementCache[nodeId];');
    expect(js).toContain('skinNodeElementCache[nodeId] = nodes[i];');
    expect(js.match(/wrapper\.querySelectorAll\("\[data-folio-path-skin-main\]"\)/g)).toHaveLength(1);
    expect(js).toContain('function skinGetNodeWorldMatrix(binding, wrapper, mainPath, pageMetricsCache, out) {');
    expect(js).toContain('function skinInvertMatrix(matrix, out) {');
    expect(js).toContain('nodeMatrix: new Float64Array(6), inverseNodeMatrix: new Float64Array(6)');
    expect(js).toContain('skinGetNodeWorldMatrix(binding, wrapper, skinTargets[0], pageMetricsCache, bindingScratch.nodeMatrix)');
    expect(js).toContain('skinInvertMatrix(nodeMatrix, bindingScratch.inverseNodeMatrix)');
    expect(js).toContain('var pageMetrics = pageMetricsCache ? pageMetricsCache.get(page) : null;');
    expect(js).toContain('if (pageMetricsCache) pageMetricsCache.set(page, pageMetrics);');
    expect(js).toContain('var pageMetricsCache = new WeakMap();');
    expect(js).toContain('var inverseNodeMatrix = skinInvertMatrix(nodeMatrix, bindingScratch.inverseNodeMatrix);');
    expect(js).toContain('var skinRigBoneDeltaScratch = new WeakMap();');
    expect(js).toContain('var skinBindingScratch = new WeakMap();');
    expect(js).toContain('function skinGetPathSkinScratch(binding) {');
    expect(js).toContain('var skinDomTreeObserver = null;');
    expect(js).toContain('skinDomTreeObserver.observe(document.documentElement, { childList: true, subtree: true });');
    expect(js).toContain('function skinResolvePathSkinDomTargets(wrapper, scratch) {');
    expect(js).toContain('point.id = source.id; point.pointType = source.pointType;');
    expect(js).toContain('roundedContours: new Uint8Array(contourCount)');
    expect(js).toContain('roundedContours.fill(0);');
    expect(js).toContain('if (typeof source.cornerRadius === "number" && Number.isFinite(source.cornerRadius) && source.cornerRadius > 0.01) roundedContours[pointContourIndex] = 1;');
    expect(js).toContain('if (Object.prototype.hasOwnProperty.call(source, "cornerRadius")) {');
    expect(js).not.toContain('Object.assign(point, source);');
    expect(js).toContain('var points = bindingScratch.points, roundedContours = bindingScratch.roundedContours, pi = 0;');
    expect(js).toContain('var contourPoints = bindingScratch.contourPointBuffers[ci];');
    expect(js).toContain('skinOutput.path = targetPath; skinOutput.d = contourDs.join(" "); outputCount++;');
    expect(js).toContain('function skinGetRigBoneDeltaScratch(rig) {');
    expect(js).toContain('scratch.ready.fill(0, 0, boneCount);');
    expect(js).toContain('var boneDeltaScratch = skinGetRigBoneDeltaScratch(rig);');
    expect(js).toContain('var boneDeltas = skinPrepareBoneDeltas(binding, frame, poseWeight, allowedBoneIds, boneDeltaScratch);');
    expect(js).toContain('var localBoneMatrices = bindingScratch.localBoneMatrices;');
    expect(js).toContain('skinPrepareLocalBoneMatrices(binding, nodeMatrix, inverseNodeMatrix, boneDeltas, localBoneMatrices);');
    expect(js).toContain('if (scratch.ready[boneIndex]) continue;');
    expect(js).toContain('var boneId = binding.usedBoneIds[compactBone];');
    expect(js).not.toContain('rig.bones[boneIndex]');
    expect(js).toContain('function skinParsePathD');
    expect(js).toContain('function skinRoundCorners(points, closed, hasRoundedCorners) {');
    expect(js).toContain('if (count < 3 || !hasRoundedCorners) return points;');
    expect(js).toContain('(!closed && (i === 0 || i === count - 1))');
    expect(js).not.toContain('for (var ri = 0; ri < count; ri++)');
    expect(js).toContain('function skinSerializeContour(rawPoints, closed, hasRoundedCorners) {');
    expect(js).toContain('skinRoundCorners(rawPoints, closed, hasRoundedCorners)');
    expect(js).toContain('var contourD = skinSerializeContour(contourPoints, contour.closed, roundedContours[ci] === 1);');
    expect(js).toContain('var first = points[0], d = "M " + skinRound(first.x) + " " + skinRound(first.y);');
    expect(js).toContain('d += " C " + skinRound(c1.x)');
    expect(js).toContain('if (closed) d += " Z";');
    expect(js).not.toContain('parts.join(" ")');
    expect(js).toContain('if (start === end) { out.x = x; out.y = y; return out; }');
    expect(js).toContain('if (end === start + 1) {');
    expect(js).toContain('var singleBone = binding.influenceBoneIndices[start], singleOffset = singleBone * 6;');
    expect(js).toContain('out.x = skinRound((singleA * x + singleC * y + singleTx) * singleWeight);');
    expect(js).toContain('out.y = skinRound((singleB * x + singleD * y + singleTy) * singleWeight);');
    expect(js).toContain('out.x = skinRound(outX); out.y = skinRound(outY); return out;');
    expect(js).toContain('function skinPrepareLocalBoneMatrices(binding, nodeMatrix, inverseNodeMatrix, boneDeltas, out) {');
    expect(js).toContain('var ntx = nodeMatrix[4] + na * binding.nodeX + nc * binding.nodeY;');
    expect(js).toContain('var nty = nodeMatrix[5] + nb * binding.nodeX + nd * binding.nodeY;');
    expect(js).toContain('out[outOffset + 4] = ia * ptx + ic * pty + itx - binding.nodeX;');
    expect(js).toContain('var compactBone = binding.influenceBoneIndices[influence], matrixOffset = compactBone * 6;');
    expect(js).toContain('var deltaOffset = boneIndex * 6, outOffset = compactBone * 6;');
    expect(js).toContain('skinTransformPoint(source.x, source.y, pi, binding, localBoneMatrices, point);');
    expect(js).toContain('var skinMorphPathParseCache = new WeakMap();');
    expect(js).toContain('function skinGetMorphPathPoints(targetPath, sourceD, binding) {');
    expect(js).toContain('function skinApplyMorphCornerRadii(points, radii, pointTypes) {');
    expect(js).toContain('var hasRadii = Array.isArray(radii) && radii.length === points.length;');
    expect(js).toContain('var hasTypes = Array.isArray(pointTypes) && pointTypes.length === points.length;');
    expect(js).toContain('targetPath.__folioPathSkinCornerRadii');
    expect(js).toContain('targetPath.__folioPathSkinPointTypes');
    expect(js).toContain('data-folio-path-skin-bound');
    expect(js).toContain('var points = cached && cached.sourceD === sourceD && cached.binding === binding && cached.sourcePoints === binding.points && cached.sourceContours === binding.contours');
    expect(js).toContain('return skinApplyMorphCornerRadii(points, targetPath.__folioPathSkinCornerRadii, targetPath.__folioPathSkinPointTypes);');
    expect(js).toContain('skinMorphPathParseCache.set(targetPath, { sourceD: sourceD, binding: binding, sourcePoints: binding.points, sourceContours: binding.contours, points: points });');
    expect(js).toContain('var sourcePoints = sourceD ? skinGetMorphPathPoints(targetPath, sourceD, binding) : binding.points;');
    expect(ts).toContain('function skinRoundCorners(points: any, closed: boolean, hasRoundedCorners: boolean): any');
    expect(ts).toContain('function skinSerializeContour(rawPoints: any, closed: boolean, hasRoundedCorners: boolean): string');
    expect(ts).toContain('function skinTransformPoint(x: number, y: number, pointIndex: number, binding: any, localBoneMatrices: any, out: any): any');
    expect(js).toContain('var points = bindingScratch.points, roundedContours = bindingScratch.roundedContours, pi = 0;');
    expect(js).toContain('var skinTargets = skinResolvePathSkinDomTargets(wrapper, bindingScratch);');
    expect(js).toContain('var contourPaths = bindingScratch.contourPaths;');
    expect(js).toContain('var skinOutputs = bindingScratch.outputs, outputCount = 0, firstContourDs = bindingScratch.firstContourDs, invalidMorphTopology = false;');
    expect(js).toContain('if (!sourcePoints || sourcePoints.length !== binding.points.length) { if (sourceD) invalidMorphTopology = true; continue; }');
    expect(js).toContain('if (invalidMorphTopology) continue;');
    expect(js).toContain('for (var so = 0; so < outputCount; so++) skinOutputs[so].path.setAttribute("d", skinOutputs[so].d);');
    expect(js).toContain('data-folio-path-skin-main');
    expect(js).toContain('inverseBindMatrices');
    expect(ts).toContain('function skinParsePathD(d: string, binding: any): any');
    expect(ts).toContain('function applyCompiledRigPathSkinning(rig: any, frame: any, poseWeight: number, allowedBoneIds: any): void');
    expect(js).not.toContain('eval(');
    expect(js).not.toContain('new Function');
  });
});
