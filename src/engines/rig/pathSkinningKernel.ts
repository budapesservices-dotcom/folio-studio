import type {
  BonePathSkinBinding,
  DesignNode,
  PathNode,
  RigDefinition,
  VectorAnchorPoint,
} from '../../core/document/types';
import { createPathSkinTopology } from '../../core/document/pathSkinning';
import { computeNodeWorldMatrix, invertMatrix, type Matrix2D } from '../../core/transform';
import { getPreparedRig } from './preparedRig';
import type { RigEvaluationResult } from './fkEvaluator';

export type PathSkinningIssueCode =
  | 'MISSING_SKIN_BINDING'
  | 'INVALID_RIG'
  | 'PATH_TOPOLOGY_MISMATCH'
  | 'INVALID_POINT_WEIGHTS'
  | 'MISSING_SKIN_BONE'
  | 'SINGULAR_BIND_MATRIX'
  | 'INVALID_BONE_MATRIX'
  | 'SINGULAR_NODE_MATRIX'
  | 'INVALID_DEFORMED_POINT';

export interface PathSkinningIssue {
  readonly code: PathSkinningIssueCode;
  readonly message: string;
  readonly rigId: string;
  readonly bindingId?: string;
  readonly targetNodeId: string;
  readonly boneId?: string;
  readonly pointId?: string;
}

export interface PreparedPathSubpathTopology {
  readonly firstPointId: string;
  readonly closed: boolean;
  readonly pointIds: readonly string[];
}

export interface PreparedPathSkinning {
  readonly rigRef: RigDefinition;
  readonly bindingRef: BonePathSkinBinding;
  readonly targetNodeId: string;
  readonly topologySignature: string;
  /** Stable anchor IDs in preparation order (main contour followed by stored subpaths). */
  readonly pointIds: readonly string[];
  readonly pointIndexById: ReadonlyMap<string, number>;
  readonly mainClosed: boolean;
  readonly mainPointIds: readonly string[];
  /** Subpath input order is intentionally irrelevant, matching the canonical M0 topology signature. */
  readonly subpathTopologies: readonly PreparedPathSubpathTopology[];
  readonly subpathIndexByFirstPointId: ReadonlyMap<string, number>;
  /** CSR offsets: influences for point i live in [offsets[i], offsets[i + 1]). */
  readonly pointInfluenceOffsets: Uint32Array;
  /** Compact indices into usedBoneIds, one entry per influence. */
  readonly influenceBoneIndices: Uint32Array;
  readonly influenceWeights: Float64Array;
  readonly usedBoneIds: readonly string[];
  /** Inverse bind-world matrix per used bone, six values in a,b,c,d,tx,ty order. */
  readonly inverseBindMatrices: Float64Array;
  readonly pointCount: number;
  readonly influenceCount: number;
}

export interface PathSkinningPreparationResult {
  readonly valid: boolean;
  readonly prepared?: PreparedPathSkinning;
  readonly diagnostics: readonly PathSkinningIssue[];
}

export interface PathSkinningScratchBuffer {
  capacityPoints: number;
  capacityBones: number;
  capacitySubpaths: number;
  /** Six values per point: anchor x/y, handleIn x/y, handleOut x/y. */
  coordinates: Float64Array;
  /** Six values per used bone: delta matrix a,b,c,d,tx,ty. */
  boneDeltaMatrices: Float64Array;
  /** Reused marker array to validate canonicalized compound contour membership without per-frame Sets. */
  subpathSeen: Uint8Array;
}

export interface PathSkinningNodeTransform {
  /** Exact transform mapping PathNode-local document coordinates into document world space. */
  readonly worldMatrix: Matrix2D;
  /** Exact inverse of worldMatrix, computed once by the shared transform pipeline. */
  readonly inverseWorldMatrix: Matrix2D;
}

export interface PathSkinningFrameResult {
  readonly valid: boolean;
  readonly diagnostics: readonly PathSkinningIssue[];
  readonly deformedPointCount: number;
  readonly influenceCount: number;
}

export interface PathSkinDeformationResult extends PathSkinningFrameResult {
  readonly node: PathNode;
  readonly prepared?: PreparedPathSkinning;
}

const preparedPathSkinningCache = new WeakMap<
  RigDefinition,
  WeakMap<PathNode, PathSkinningPreparationResult>
>();

function issue(
  code: PathSkinningIssueCode,
  rigId: string,
  targetNodeId: string,
  message: string,
  bindingId?: string,
  boneId?: string,
  pointId?: string,
): PathSkinningIssue {
  return {
    code,
    rigId,
    targetNodeId,
    message,
    ...(bindingId ? { bindingId } : {}),
    ...(boneId ? { boneId } : {}),
    ...(pointId ? { pointId } : {}),
  };
}

function collectPointIds(node: PathNode): string[] {
  const ids = new Array<string>(node.points.length + (node.subpaths ?? []).reduce(
    (count, subpath) => count + subpath.points.length,
    0,
  ));
  let cursor = 0;
  for (const point of node.points) ids[cursor++] = point.id;
  for (const subpath of node.subpaths ?? []) {
    for (const point of subpath.points) ids[cursor++] = point.id;
  }
  return ids;
}

/**
 * O(pointCount) structural validation against prepared IDs. Unlike the authoring-time
 * topology signature builder, this hot-path check does not stringify, sort, or create
 * Maps/Sets. Compound subpaths may be reordered, but their own point order and closure
 * flags remain topology-significant.
 */
function matchesPreparedPathTopology(
  node: PathNode,
  prepared: PreparedPathSkinning,
  scratch: PathSkinningScratchBuffer,
): boolean {
  if (
    node.id !== prepared.targetNodeId ||
    node.closed !== prepared.mainClosed ||
    node.points.length !== prepared.mainPointIds.length
  ) return false;

  for (let i = 0; i < prepared.mainPointIds.length; i += 1) {
    if (node.points[i].id !== prepared.mainPointIds[i]) return false;
  }

  const subpaths = node.subpaths;
  const subpathCount = subpaths?.length ?? 0;
  if (subpathCount !== prepared.subpathTopologies.length) return false;
  scratch.subpathSeen.fill(0, 0, subpathCount);
  for (let subpathIndex = 0; subpathIndex < subpathCount; subpathIndex += 1) {
    const subpath = subpaths![subpathIndex];
    const firstPointId = subpath.points[0]?.id;
    if (!firstPointId) return false;
    const topologyIndex = prepared.subpathIndexByFirstPointId.get(firstPointId);
    if (topologyIndex === undefined || scratch.subpathSeen[topologyIndex] !== 0) return false;
    scratch.subpathSeen[topologyIndex] = 1;
    const expected = prepared.subpathTopologies[topologyIndex];
    if (subpath.closed !== expected.closed || subpath.points.length !== expected.pointIds.length) return false;
    for (let i = 0; i < expected.pointIds.length; i += 1) {
      if (subpath.points[i].id !== expected.pointIds[i]) return false;
    }
  }
  return true;
}

/**
 * Prepares a PathNode skin binding once: resolves bone indices, caches inverse
 * bind-world matrices, and packs point influences into flat CSR typed arrays.
 *
 * Preparation is immutable and WeakMap-cached by the exact rig + source PathNode
 * references. A different PathNode with the same topology can still be evaluated
 * using this prepared object (for example, a transient Morph sample).
 */
export function preparePathSkinning(
  rig: RigDefinition,
  node: PathNode,
): PathSkinningPreparationResult {
  const cached = preparedPathSkinningCache.get(rig)?.get(node);
  if (cached) return cached;

  const binding = rig.pathSkinBindings?.find((item) => item.targetNodeId === node.id);
  if (!binding) {
    return {
      valid: false,
      diagnostics: [issue(
        'MISSING_SKIN_BINDING',
        rig.id,
        node.id,
        'The rig has no Path Skin Binding for this PathNode.',
      )],
    };
  }

  const preparedRig = getPreparedRig(rig);
  if (!preparedRig.valid) {
    return {
      valid: false,
      diagnostics: [issue(
        'INVALID_RIG',
        rig.id,
        node.id,
        'The rig hierarchy or rest pose is invalid; path skinning was skipped.',
        binding.id,
      )],
    };
  }

  const topology = createPathSkinTopology(node);
  if (!topology || topology.signature !== binding.topologySignature) {
    return {
      valid: false,
      diagnostics: [issue(
        'PATH_TOPOLOGY_MISMATCH',
        rig.id,
        node.id,
        'The PathNode point IDs or contour topology do not match the binding bind topology.',
        binding.id,
      )],
    };
  }

  const pointIds = collectPointIds(node);
  const mainPointIds = Object.freeze(node.points.map((point) => point.id));
  const subpathTopologies = (node.subpaths ?? []).map((subpath) => Object.freeze({
    firstPointId: subpath.points[0].id,
    closed: subpath.closed,
    pointIds: Object.freeze(subpath.points.map((point) => point.id)),
  }));
  const subpathIndexByFirstPointId = new Map<string, number>();
  for (let i = 0; i < subpathTopologies.length; i += 1) {
    subpathIndexByFirstPointId.set(subpathTopologies[i].firstPointId, i);
  }
  const pointIndexById = new Map<string, number>();
  for (let i = 0; i < pointIds.length; i += 1) pointIndexById.set(pointIds[i], i);

  const weightsByPointId = new Map(binding.pointWeights.map((entry) => [entry.pointId, entry]));
  const pointInfluenceOffsets = new Uint32Array(pointIds.length + 1);
  const usedBoneIndexById = new Map<string, number>();
  const usedBoneIds: string[] = [];
  const influenceBoneIndices: number[] = [];
  const influenceWeights: number[] = [];
  const diagnostics: PathSkinningIssue[] = [];

  for (let pointIndex = 0; pointIndex < pointIds.length; pointIndex += 1) {
    const pointId = pointIds[pointIndex];
    const pointWeight = weightsByPointId.get(pointId);
    pointInfluenceOffsets[pointIndex] = influenceBoneIndices.length;
    if (!pointWeight) continue;

    if (
      pointWeight.influences.length === 0 ||
      pointWeight.influences.length > 4
    ) {
      diagnostics.push(issue(
        'INVALID_POINT_WEIGHTS',
        rig.id,
        node.id,
        'Point influence count must be between one and four.',
        binding.id,
        undefined,
        pointId,
      ));
      continue;
    }

    let totalWeight = 0;
    for (const influence of pointWeight.influences) {
      if (!Number.isFinite(influence.weight) || influence.weight <= 0) {
        diagnostics.push(issue(
          'INVALID_POINT_WEIGHTS',
          rig.id,
          node.id,
          'Influence weights must be finite and positive.',
          binding.id,
          influence.boneId,
          pointId,
        ));
        continue;
      }
      const boneEvalIndex = preparedRig.evalIndexByBoneId.get(influence.boneId);
      if (boneEvalIndex === undefined) {
        diagnostics.push(issue(
          'MISSING_SKIN_BONE',
          rig.id,
          node.id,
          'A point influence references a bone that cannot be evaluated.',
          binding.id,
          influence.boneId,
          pointId,
        ));
        continue;
      }

      let compactBoneIndex = usedBoneIndexById.get(influence.boneId);
      if (compactBoneIndex === undefined) {
        compactBoneIndex = usedBoneIds.length;
        usedBoneIndexById.set(influence.boneId, compactBoneIndex);
        usedBoneIds.push(influence.boneId);
      }
      influenceBoneIndices.push(compactBoneIndex);
      influenceWeights.push(influence.weight);
      totalWeight += influence.weight;
    }

    if (
      !Number.isFinite(totalWeight) ||
      Math.abs(totalWeight - 1) > 1e-3
    ) {
      diagnostics.push(issue(
        'INVALID_POINT_WEIGHTS',
        rig.id,
        node.id,
        'Influence weights for a point must sum to one.',
        binding.id,
        undefined,
        pointId,
      ));
    }
  }
  pointInfluenceOffsets[pointIds.length] = influenceBoneIndices.length;

  if (diagnostics.length > 0) {
    return { valid: false, diagnostics };
  }

  const inverseBindMatrices = new Float64Array(usedBoneIds.length * 6);
  for (let i = 0; i < usedBoneIds.length; i += 1) {
    const evalIndex = preparedRig.evalIndexByBoneId.get(usedBoneIds[i]);
    if (evalIndex === undefined) {
      diagnostics.push(issue(
        'MISSING_SKIN_BONE',
        rig.id,
        node.id,
        'A referenced skin bone is unavailable in the prepared rig.',
        binding.id,
        usedBoneIds[i],
      ));
      continue;
    }
    const inverse = preparedRig.restWorldMatrices[evalIndex];
    // Prepared FK matrices are affine and rest-world transforms must be invertible.
    const det = inverse.a * inverse.d - inverse.b * inverse.c;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-10) {
      diagnostics.push(issue(
        'SINGULAR_BIND_MATRIX',
        rig.id,
        node.id,
        'A skin bone has a singular rest bind matrix.',
        binding.id,
        usedBoneIds[i],
      ));
      continue;
    }
    const invDet = 1 / det;
    const a = inverse.d * invDet;
    const b = -inverse.b * invDet;
    const c = -inverse.c * invDet;
    const d = inverse.a * invDet;
    const offset = i * 6;
    inverseBindMatrices[offset] = a;
    inverseBindMatrices[offset + 1] = b;
    inverseBindMatrices[offset + 2] = c;
    inverseBindMatrices[offset + 3] = d;
    inverseBindMatrices[offset + 4] = -(a * inverse.tx + c * inverse.ty);
    inverseBindMatrices[offset + 5] = -(b * inverse.tx + d * inverse.ty);
  }

  if (diagnostics.length > 0) return { valid: false, diagnostics };

  const prepared: PreparedPathSkinning = {
    rigRef: rig,
    bindingRef: binding,
    targetNodeId: node.id,
    topologySignature: topology.signature,
    pointIds: Object.freeze(pointIds),
    pointIndexById,
    mainClosed: node.closed,
    mainPointIds,
    subpathTopologies: Object.freeze(subpathTopologies),
    subpathIndexByFirstPointId,
    pointInfluenceOffsets,
    influenceBoneIndices: new Uint32Array(influenceBoneIndices),
    influenceWeights: new Float64Array(influenceWeights),
    usedBoneIds,
    inverseBindMatrices,
    pointCount: pointIds.length,
    influenceCount: influenceBoneIndices.length,
  };
  let nodeCache = preparedPathSkinningCache.get(rig);
  if (!nodeCache) {
    nodeCache = new WeakMap<PathNode, PathSkinningPreparationResult>();
    preparedPathSkinningCache.set(rig, nodeCache);
  }
  const result: PathSkinningPreparationResult = {
    valid: true,
    prepared,
    diagnostics: [],
  };
  nodeCache.set(node, result);
  return result;
}

export function createPathSkinningScratchBuffer(
  initialPointCapacity = 16,
  initialBoneCapacity = 4,
  initialSubpathCapacity = 4,
): PathSkinningScratchBuffer {
  const pointCapacity = Math.max(1, initialPointCapacity);
  const boneCapacity = Math.max(1, initialBoneCapacity);
  const subpathCapacity = Math.max(1, initialSubpathCapacity);
  return {
    capacityPoints: pointCapacity,
    capacityBones: boneCapacity,
    capacitySubpaths: subpathCapacity,
    coordinates: new Float64Array(pointCapacity * 6),
    boneDeltaMatrices: new Float64Array(boneCapacity * 6),
    subpathSeen: new Uint8Array(subpathCapacity),
  };
}

function ensurePathSkinningScratchCapacity(
  scratch: PathSkinningScratchBuffer,
  pointCount: number,
  boneCount: number,
  subpathCount: number,
): void {
  if (scratch.capacityPoints < pointCount) {
    scratch.capacityPoints = Math.max(pointCount, scratch.capacityPoints * 2);
    scratch.coordinates = new Float64Array(scratch.capacityPoints * 6);
  }
  if (scratch.capacityBones < boneCount) {
    scratch.capacityBones = Math.max(boneCount, scratch.capacityBones * 2);
    scratch.boneDeltaMatrices = new Float64Array(scratch.capacityBones * 6);
  }
  if (scratch.capacitySubpaths < subpathCount) {
    scratch.capacitySubpaths = Math.max(subpathCount, scratch.capacitySubpaths * 2);
    scratch.subpathSeen = new Uint8Array(scratch.capacitySubpaths);
  }
}

function isFiniteMatrix(matrix: Matrix2D): boolean {
  return (
    Number.isFinite(matrix[0]) &&
    Number.isFinite(matrix[1]) &&
    Number.isFinite(matrix[2]) &&
    Number.isFinite(matrix[3]) &&
    Number.isFinite(matrix[4]) &&
    Number.isFinite(matrix[5])
  );
}

function writeWeightedPosition(
  x: number,
  y: number,
  pointIndex: number,
  slotOffset: number,
  node: PathNode,
  nodeWorldMatrix: Matrix2D,
  inverseNodeWorldMatrix: Matrix2D,
  prepared: PreparedPathSkinning,
  scratch: PathSkinningScratchBuffer,
): boolean {
  const start = prepared.pointInfluenceOffsets[pointIndex];
  const end = prepared.pointInfluenceOffsets[pointIndex + 1];
  if (start === end) return true;

  const sourceX = node.x + x;
  const sourceY = node.y + y;
  const worldX =
    nodeWorldMatrix[0] * sourceX +
    nodeWorldMatrix[2] * sourceY +
    nodeWorldMatrix[4];
  const worldY =
    nodeWorldMatrix[1] * sourceX +
    nodeWorldMatrix[3] * sourceY +
    nodeWorldMatrix[5];

  let deformedWorldX = 0;
  let deformedWorldY = 0;
  for (let influenceIndex = start; influenceIndex < end; influenceIndex += 1) {
    const boneIndex = prepared.influenceBoneIndices[influenceIndex];
    const matrixOffset = boneIndex * 6;
    const a = scratch.boneDeltaMatrices[matrixOffset];
    const b = scratch.boneDeltaMatrices[matrixOffset + 1];
    const c = scratch.boneDeltaMatrices[matrixOffset + 2];
    const d = scratch.boneDeltaMatrices[matrixOffset + 3];
    const tx = scratch.boneDeltaMatrices[matrixOffset + 4];
    const ty = scratch.boneDeltaMatrices[matrixOffset + 5];
    const weight = prepared.influenceWeights[influenceIndex];
    deformedWorldX += (a * worldX + c * worldY + tx) * weight;
    deformedWorldY += (b * worldX + d * worldY + ty) * weight;
  }

  const documentX =
    inverseNodeWorldMatrix[0] * deformedWorldX +
    inverseNodeWorldMatrix[2] * deformedWorldY +
    inverseNodeWorldMatrix[4];
  const documentY =
    inverseNodeWorldMatrix[1] * deformedWorldX +
    inverseNodeWorldMatrix[3] * deformedWorldY +
    inverseNodeWorldMatrix[5];
  const localX = documentX - node.x;
  const localY = documentY - node.y;
  if (!Number.isFinite(localX) || !Number.isFinite(localY)) return false;

  const outputOffset = pointIndex * 6 + slotOffset;
  scratch.coordinates[outputOffset] = localX;
  scratch.coordinates[outputOffset + 1] = localY;
  return true;
}

/**
 * Evaluates prepared 2D linear-blend skinning into caller-owned typed arrays.
 *
 * Each influence uses D(t) = M_bone(t) * inverse(M_bone(bind)).
 * Anchor and absolute Bezier control-point coordinates use the same weighted affine
 * transform. Source .flop PathNode geometry is never mutated.
 */
export function evaluatePreparedPathSkinningIntoBuffer(
  prepared: PreparedPathSkinning,
  node: PathNode,
  evaluatedRig: RigEvaluationResult,
  nodeById: ReadonlyMap<string, DesignNode>,
  scratch: PathSkinningScratchBuffer,
  nodeTransform?: PathSkinningNodeTransform,
): PathSkinningFrameResult {
  if (evaluatedRig.rigId !== prepared.rigRef.id || !evaluatedRig.valid) {
    return {
      valid: false,
      diagnostics: [issue(
        'INVALID_RIG',
        prepared.rigRef.id,
        node.id,
        'The supplied FK result is invalid or belongs to a different rig.',
        prepared.bindingRef.id,
      )],
      deformedPointCount: 0,
      influenceCount: 0,
    };
  }

  ensurePathSkinningScratchCapacity(
    scratch,
    prepared.pointCount,
    prepared.usedBoneIds.length,
    prepared.subpathTopologies.length,
  );
  if (!matchesPreparedPathTopology(node, prepared, scratch)) {
    return {
      valid: false,
      diagnostics: [issue(
        'PATH_TOPOLOGY_MISMATCH',
        prepared.rigRef.id,
        node.id,
        'The evaluated PathNode no longer matches the prepared skin topology.',
        prepared.bindingRef.id,
      )],
      deformedPointCount: 0,
      influenceCount: 0,
    };
  }
  const poseWeight = Math.min(1, Math.max(0, evaluatedRig.poseLayer.weight));
  if (poseWeight <= 1e-6 || prepared.influenceCount === 0) {
    return {
      valid: true,
      diagnostics: [],
      deformedPointCount: 0,
      influenceCount: prepared.influenceCount,
    };
  }

  const boneDeltas = scratch.boneDeltaMatrices;
  let hasActiveDeformation = false;
  for (let i = 0; i < prepared.usedBoneIds.length; i += 1) {
    const boneId = prepared.usedBoneIds[i];
    const boneState = evaluatedRig.bonesById[boneId];
    if (!boneState) {
      return {
        valid: false,
        diagnostics: [issue(
          'MISSING_SKIN_BONE',
          prepared.rigRef.id,
          node.id,
          'The evaluated FK result is missing a referenced skin bone.',
          prepared.bindingRef.id,
          boneId,
        )],
        deformedPointCount: 0,
        influenceCount: 0,
      };
    }
    const current = boneState.worldMatrix;
    const inverseOffset = i * 6;
    const invA = prepared.inverseBindMatrices[inverseOffset];
    const invB = prepared.inverseBindMatrices[inverseOffset + 1];
    const invC = prepared.inverseBindMatrices[inverseOffset + 2];
    const invD = prepared.inverseBindMatrices[inverseOffset + 3];
    const invTx = prepared.inverseBindMatrices[inverseOffset + 4];
    const invTy = prepared.inverseBindMatrices[inverseOffset + 5];
    const outOffset = i * 6;
    const rawA = current.a * invA + current.c * invB;
    const rawB = current.b * invA + current.d * invB;
    const rawC = current.a * invC + current.c * invD;
    const rawD = current.b * invC + current.d * invD;
    const rawTx = current.a * invTx + current.c * invTy + current.tx;
    const rawTy = current.b * invTx + current.d * invTy + current.ty;
    // A weighted rig layer blends its per-bone delta from identity before LBS.
    // This keeps path skinning consistent with MotionPoseLayer.weight for both
    // override and additive rig layers.
    const a = 1 + (rawA - 1) * poseWeight;
    const b = rawB * poseWeight;
    const c = rawC * poseWeight;
    const d = 1 + (rawD - 1) * poseWeight;
    const tx = rawTx * poseWeight;
    const ty = rawTy * poseWeight;
    if (
      !Number.isFinite(a) ||
      !Number.isFinite(b) ||
      !Number.isFinite(c) ||
      !Number.isFinite(d) ||
      !Number.isFinite(tx) ||
      !Number.isFinite(ty)
    ) {
      return {
        valid: false,
        diagnostics: [issue(
          'INVALID_BONE_MATRIX',
          prepared.rigRef.id,
          node.id,
          'A skin bone produced a non-finite deformation matrix.',
          prepared.bindingRef.id,
          boneId,
        )],
        deformedPointCount: 0,
        influenceCount: 0,
      };
    }
    boneDeltas[outOffset] = a;
    boneDeltas[outOffset + 1] = b;
    boneDeltas[outOffset + 2] = c;
    boneDeltas[outOffset + 3] = d;
    boneDeltas[outOffset + 4] = tx;
    boneDeltas[outOffset + 5] = ty;
    if (
      Math.abs(a - 1) > 1e-8 ||
      Math.abs(b) > 1e-8 ||
      Math.abs(c) > 1e-8 ||
      Math.abs(d - 1) > 1e-8 ||
      Math.abs(tx) > 1e-8 ||
      Math.abs(ty) > 1e-8
    ) {
      hasActiveDeformation = true;
    }
  }

  if (!hasActiveDeformation) {
    return {
      valid: true,
      diagnostics: [],
      deformedPointCount: 0,
      influenceCount: prepared.influenceCount,
    };
  }

  const nodeWorldMatrix = nodeTransform?.worldMatrix ?? computeNodeWorldMatrix(node, nodeById);
  const inverseNodeWorldMatrix = nodeTransform?.inverseWorldMatrix ?? invertMatrix(nodeWorldMatrix);
  if (!inverseNodeWorldMatrix || !isFiniteMatrix(nodeWorldMatrix) || !isFiniteMatrix(inverseNodeWorldMatrix)) {
    return {
      valid: false,
      diagnostics: [issue(
        'SINGULAR_NODE_MATRIX',
        prepared.rigRef.id,
        node.id,
        'The PathNode world transform cannot be inverted safely.',
        prepared.bindingRef.id,
      )],
      deformedPointCount: 0,
      influenceCount: 0,
    };
  }

  let deformedPointCount = 0;

  for (let pointIndex = 0; pointIndex < node.points.length; pointIndex += 1) {
    const point = node.points[pointIndex];
    if (!writePathPointToBuffer(point, prepared, node, nodeWorldMatrix, inverseNodeWorldMatrix, scratch)) {
      return {
        valid: false,
        diagnostics: [issue(
          'INVALID_DEFORMED_POINT',
          prepared.rigRef.id,
          node.id,
          'The current PathNode has a point ID that was not present in the prepared topology.',
          prepared.bindingRef.id,
          undefined,
          point.id,
        )],
        deformedPointCount: 0,
        influenceCount: 0,
      };
    }
  }
  const subpaths = node.subpaths;
  for (let subpathIndex = 0; subpaths && subpathIndex < subpaths.length; subpathIndex += 1) {
    const points = subpaths[subpathIndex].points;
    for (let pointIndex = 0; pointIndex < points.length; pointIndex += 1) {
      const point = points[pointIndex];
      if (!writePathPointToBuffer(point, prepared, node, nodeWorldMatrix, inverseNodeWorldMatrix, scratch)) {
        return {
          valid: false,
          diagnostics: [issue(
            'INVALID_DEFORMED_POINT',
            prepared.rigRef.id,
            node.id,
            'A compound PathNode contour has a point ID that was not present in the prepared topology.',
            prepared.bindingRef.id,
            undefined,
            point.id,
          )],
          deformedPointCount: 0,
          influenceCount: 0,
        };
      }
    }
  }

  for (let i = 0; i < prepared.pointCount; i += 1) {
    if (prepared.pointInfluenceOffsets[i] !== prepared.pointInfluenceOffsets[i + 1]) deformedPointCount += 1;
  }
  return {
    valid: true,
    diagnostics: [],
    deformedPointCount,
    influenceCount: prepared.influenceCount,
  };
}

function writePathPointToBuffer(
  point: VectorAnchorPoint,
  prepared: PreparedPathSkinning,
  node: PathNode,
  nodeWorldMatrix: Matrix2D,
  inverseNodeWorldMatrix: Matrix2D,
  scratch: PathSkinningScratchBuffer,
): boolean {
  const pointIndex = prepared.pointIndexById.get(point.id);
  if (pointIndex === undefined) return false;
  const offset = pointIndex * 6;
  const coordinates = scratch.coordinates;
  coordinates[offset] = point.x;
  coordinates[offset + 1] = point.y;
  coordinates[offset + 2] = point.handleIn?.x ?? 0;
  coordinates[offset + 3] = point.handleIn?.y ?? 0;
  coordinates[offset + 4] = point.handleOut?.x ?? 0;
  coordinates[offset + 5] = point.handleOut?.y ?? 0;

  if (prepared.pointInfluenceOffsets[pointIndex] === prepared.pointInfluenceOffsets[pointIndex + 1]) {
    return true;
  }
  if (!writeWeightedPosition(point.x, point.y, pointIndex, 0, node, nodeWorldMatrix, inverseNodeWorldMatrix, prepared, scratch)) {
    return false;
  }
  if (
    point.handleIn &&
    !writeWeightedPosition(
      point.handleIn.x,
      point.handleIn.y,
      pointIndex,
      2,
      node,
      nodeWorldMatrix,
      inverseNodeWorldMatrix,
      prepared,
      scratch,
    )
  ) return false;
  if (
    point.handleOut &&
    !writeWeightedPosition(
      point.handleOut.x,
      point.handleOut.y,
      pointIndex,
      4,
      node,
      nodeWorldMatrix,
      inverseNodeWorldMatrix,
      prepared,
      scratch,
    )
  ) return false;
  return true;
}

/** Applies a successful scratch evaluation as a new immutable PathNode geometry object. */
export function applyPathSkinningBufferToNode(
  node: PathNode,
  prepared: PreparedPathSkinning,
  scratch: PathSkinningScratchBuffer,
): PathNode {
  const applyPoint = (point: VectorAnchorPoint): VectorAnchorPoint => {
    const pointIndex = prepared.pointIndexById.get(point.id);
    if (pointIndex === undefined) return point;
    if (prepared.pointInfluenceOffsets[pointIndex] === prepared.pointInfluenceOffsets[pointIndex + 1]) {
      return point;
    }
    const offset = pointIndex * 6;
    return {
      ...point,
      x: scratch.coordinates[offset],
      y: scratch.coordinates[offset + 1],
      ...(point.handleIn
        ? { handleIn: { x: scratch.coordinates[offset + 2], y: scratch.coordinates[offset + 3] } }
        : {}),
      ...(point.handleOut
        ? { handleOut: { x: scratch.coordinates[offset + 4], y: scratch.coordinates[offset + 5] } }
        : {}),
    };
  };

  return {
    ...node,
    points: node.points.map(applyPoint),
    ...(node.subpaths
      ? {
          subpaths: node.subpaths.map((subpath) => ({
            ...subpath,
            points: subpath.points.map(applyPoint),
          })),
        }
      : {}),
  };
}

/**
 * Convenience native API: prepares, evaluates and applies skinning in one call.
 * Pass every node in the owning document so nested node transforms resolve exactly.
 */
export function deformPathNodeWithRigSkin(params: {
  readonly rig: RigDefinition;
  readonly node: PathNode;
  readonly evaluatedRig: RigEvaluationResult;
  readonly nodes?: readonly DesignNode[];
  readonly nodeById?: ReadonlyMap<string, DesignNode>;
  readonly scratch?: PathSkinningScratchBuffer;
  /** Reuse a topology/bind preparation when deforming a transient Morph sample of the same path. */
  readonly prepared?: PreparedPathSkinning;
  /** Shared hierarchy matrices avoid recomputing the same PathNode transform in sibling engines. */
  readonly nodeTransform?: PathSkinningNodeTransform;
}): PathSkinDeformationResult {
  const { rig, node, evaluatedRig } = params;
  if (params.prepared && params.prepared.rigRef !== rig) {
    return {
      valid: false,
      node,
      diagnostics: [issue(
        'INVALID_RIG',
        rig.id,
        node.id,
        'The supplied prepared skin data belongs to a different RigDefinition.',
      )],
      deformedPointCount: 0,
      influenceCount: 0,
    };
  }
  const preparation = params.prepared
    ? { valid: true, prepared: params.prepared, diagnostics: [] }
    : preparePathSkinning(rig, node);
  if (!preparation.valid || !preparation.prepared) {
    return {
      valid: false,
      node,
      diagnostics: preparation.diagnostics,
      deformedPointCount: 0,
      influenceCount: 0,
    };
  }

  let nodeById = params.nodeById;
  if (!nodeById) {
    const map = new Map<string, DesignNode>();
    for (const item of params.nodes ?? [node]) map.set(item.id, item);
    if (!map.has(node.id)) map.set(node.id, node);
    nodeById = map;
  }

  const scratch = params.scratch ?? createPathSkinningScratchBuffer(
    preparation.prepared.pointCount,
    preparation.prepared.usedBoneIds.length,
  );
  const frame = evaluatePreparedPathSkinningIntoBuffer(
    preparation.prepared,
    node,
    evaluatedRig,
    nodeById,
    scratch,
    params.nodeTransform,
  );
  if (!frame.valid || frame.deformedPointCount === 0) {
    return { ...frame, node, prepared: preparation.prepared };
  }
  return {
    ...frame,
    node: applyPathSkinningBufferToNode(node, preparation.prepared, scratch),
    prepared: preparation.prepared,
  };
}
