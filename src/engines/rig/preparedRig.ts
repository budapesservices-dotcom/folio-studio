import type {
  BoneBehaviorCapabilities,
  BoneBinding,
  BoneJointType,
  RigBone,
  RigDefinition,
} from '../../core/document/types';
import {
  type Affine2DMatrix,
  DEG_TO_RAD,
  applyAffineToPoint,
  cleanZero,
  composeTrsAffine,
  multiplyAffine,
} from './affine2d';

/** Historical Phase 2A set retained for compatibility with existing tooling. */
export const PHASE2A_ACTIVE_BONE_CAPABILITIES = Object.freeze([
  'anchor',
  'rigid',
  'stretch',
  'squashStretch',
] as const);

/** Capabilities currently active in FOLIO's native rig / character runtime. */
export const ACTIVE_BONE_CAPABILITIES = Object.freeze([
  'anchor',
  'rigid',
  'stretch',
  'squashStretch',
  'elasticSpring',
  'characterRoot',
] as const);

export const PHASE2A_ROADMAP_BONE_CAPABILITIES = Object.freeze([
  'elasticSpring',
  'segmentedChain',
] as const);

export const CURRENT_ROADMAP_BONE_CAPABILITIES = Object.freeze([
  'segmentedChain',
] as const);

export type RigDiagnosticSeverity = 'error' | 'warning' | 'info';

export type RigDiagnosticCode =
  | 'INVALID_RIG_ID'
  | 'EMPTY_BONES'
  | 'DUPLICATE_BONE_ID'
  | 'INVALID_ROOT_BONE'
  | 'ROOT_HAS_PARENT'
  | 'MISSING_PARENT_BONE'
  | 'HIERARCHY_CYCLE'
  | 'INVALID_BONE_LENGTH'
  | 'NON_FINITE_VALUE'
  | 'INVALID_JOINT_TYPE'
  | 'INVALID_JOINT_LIMITS'
  | 'INVALID_SLIDER_AXIS'
  | 'DUPLICATE_BINDING_ID'
  | 'INVALID_BINDING_BONE'
  | 'MISSING_BOUND_NODE'
  | 'ROADMAP_CAPABILITY_INACTIVE';

export interface RigDiagnostic {
  readonly severity: RigDiagnosticSeverity;
  readonly code: RigDiagnosticCode;
  readonly message: string;
  readonly rigId?: string;
  readonly boneId?: string;
  readonly bindingId?: string;
  readonly targetNodeId?: string;
}

// Compact bitflags for zero-allocation per-frame capability & joint evaluation
export const CAP_ANCHOR = 1 << 0;
export const CAP_RIGID = 1 << 1;
export const CAP_STRETCH = 1 << 2;
export const CAP_SQUASH_STRETCH = 1 << 3;
export const CAP_ELASTIC_SPRING = 1 << 4;
/** @deprecated Use CAP_ELASTIC_SPRING. */
export const CAP_ROADMAP_SPRING = CAP_ELASTIC_SPRING;
export const CAP_ROADMAP_SEGMENTED = 1 << 5;
export const CAP_CHARACTER_ROOT = 1 << 6;

export const JOINT_FIXED = 0;
export const JOINT_HINGE = 1;
export const JOINT_SLIDER = 2;
export const JOINT_FREE = 3;

export const DEFAULT_MIN_STRETCH = 0.1;
export const DEFAULT_MAX_STRETCH = 4;

/**
 * WeakMap-cached immutable prepared representation of a `RigDefinition`.
 *
 * Precomputes hierarchy validation, parent-before-child topological evaluation order,
 * normalized slider axes, joint limits, capability bitflags, and rest-pose world matrices
 * once per immutable `RigDefinition` reference — eliminating per-frame sorting and Map/Set
 * allocations during FK evaluation (critical for 500–1,000+ bone rigs on low-end hardware).
 */
export interface PreparedRig {
  readonly rigRef: RigDefinition;
  readonly bonesRef: readonly RigBone[];
  readonly bindingsRef: readonly BoneBinding[];
  readonly boneCount: number;
  readonly bindingCount: number;
  readonly firstBoneRef: RigBone | undefined;
  readonly lastBoneRef: RigBone | undefined;
  readonly rootBoneId: string;
  readonly rootAnchorX: number;
  readonly rootAnchorY: number;
  readonly rootAnchorRotDeg: number;
  readonly rootAnchorPinned: boolean;
  /** True when the rig has zero fatal structural errors (`severity === 'error'`). */
  readonly valid: boolean;
  readonly diagnostics: readonly RigDiagnostic[];
  /** Number of valid evaluable bones in topological parent-before-child order. */
  readonly evalCount: number;
  /** Topological ordered bones (index `0..evalCount-1`). */
  readonly orderedBones: readonly RigBone[];
  readonly orderedBoneIds: readonly string[];
  readonly evalIndexByBoneId: ReadonlyMap<string, number>;
  /** Parent index in `orderedBones`, or `-1` for root/unparented evaluable bones. */
  readonly parentEvalIndex: Int32Array;
  readonly attachRatios: Float64Array;
  readonly restX: Float64Array;
  readonly restY: Float64Array;
  readonly restRotDeg: Float64Array;
  readonly restLength: Float64Array;
  readonly restScaleX: Float64Array;
  readonly restScaleY: Float64Array;
  readonly jointCodes: Uint8Array;
  readonly sliderAxisX: Float64Array;
  readonly sliderAxisY: Float64Array;
  readonly minRotDeg: Float64Array;
  readonly maxRotDeg: Float64Array;
  readonly minTx: Float64Array;
  readonly maxTx: Float64Array;
  readonly minTy: Float64Array;
  readonly maxTy: Float64Array;
  readonly minSlide: Float64Array;
  readonly maxSlide: Float64Array;
  readonly minStretch: Float64Array;
  readonly maxStretch: Float64Array;
  readonly capabilityFlags: Uint8Array;
  /** Precomputed rest-pose world matrices aligned with `orderedBones`. */
  readonly restWorldMatrices: readonly Affine2DMatrix[];
  readonly restWorldRotations: Float64Array;
  /** Validated bindings whose `boneId` exists in `evalIndexByBoneId` and have unique IDs. */
  readonly validBindings: readonly BoneBinding[];
  readonly validBindingBoneEvalIndices: Int32Array;
}

const preparedRigCache = new WeakMap<RigDefinition, PreparedRig>();

function isValidJointType(value: unknown): value is BoneJointType {
  return value === 'fixed' || value === 'hinge' || value === 'slider' || value === 'free';
}

function jointTypeToCode(type: BoneJointType): number {
  switch (type) {
    case 'fixed':
      return JOINT_FIXED;
    case 'hinge':
      return JOINT_HINGE;
    case 'slider':
      return JOINT_SLIDER;
    case 'free':
      return JOINT_FREE;
  }
}

export function decodeCapabilityFlags(flags: number): BoneBehaviorCapabilities {
  return {
    ...(flags & CAP_ANCHOR ? { anchor: true } : {}),
    ...(flags & CAP_RIGID ? { rigid: true } : {}),
    ...(flags & CAP_STRETCH ? { stretch: true } : {}),
    ...(flags & CAP_SQUASH_STRETCH ? { squashStretch: true } : {}),
    ...(flags & CAP_ELASTIC_SPRING ? { elasticSpring: true } : {}),
    ...(flags & CAP_CHARACTER_ROOT ? { characterRoot: true } : {}),
  };
}

function isPreparedRigStampValid(cached: PreparedRig, rig: RigDefinition): boolean {
  const len = rig.bones.length;
  return (
    cached.bonesRef === rig.bones &&
    cached.bindingsRef === rig.bindings &&
    cached.boneCount === len &&
    cached.bindingCount === rig.bindings.length &&
    cached.firstBoneRef === (len > 0 ? rig.bones[0] : undefined) &&
    cached.lastBoneRef === (len > 0 ? rig.bones[len - 1] : undefined) &&
    cached.rootBoneId === rig.rootBoneId &&
    cached.rootAnchorX === rig.rootAnchor?.x &&
    cached.rootAnchorY === rig.rootAnchor?.y &&
    cached.rootAnchorRotDeg === (rig.rootAnchor?.rotationDeg ?? 0) &&
    cached.rootAnchorPinned === Boolean(rig.rootAnchor?.pinned)
  );
}

function checkMinMaxPair(
  minVal: number | undefined,
  maxVal: number | undefined,
  fieldLabel: string,
  rigId: string,
  boneId: string,
  diagnostics: RigDiagnostic[],
  defaultMin: number,
  defaultMax: number,
  mustBePositive = false,
): readonly [number, number] {
  let lo = defaultMin;
  let hi = defaultMax;
  let validPair = true;

  if (minVal !== undefined) {
    if (typeof minVal !== 'number' || !Number.isFinite(minVal) || (mustBePositive && minVal <= 0)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_JOINT_LIMITS',
        message: `Bone "${boneId}" has invalid min ${fieldLabel} limit.`,
        rigId,
        boneId,
      });
      validPair = false;
    } else {
      lo = minVal;
    }
  }
  if (maxVal !== undefined) {
    if (typeof maxVal !== 'number' || !Number.isFinite(maxVal) || (mustBePositive && maxVal <= 0)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_JOINT_LIMITS',
        message: `Bone "${boneId}" has invalid max ${fieldLabel} limit.`,
        rigId,
        boneId,
      });
      validPair = false;
    } else {
      hi = maxVal;
    }
  }

  if (validPair && lo > hi) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_JOINT_LIMITS',
      message: `Bone "${boneId}" has inverted ${fieldLabel} limits (${lo} > ${hi}).`,
      rigId,
      boneId,
    });
    return [defaultMin, defaultMax];
  }

  return validPair ? [lo, hi] : [defaultMin, defaultMax];
}

export function buildPreparedRig(rig: RigDefinition): PreparedRig {
  const diagnostics: RigDiagnostic[] = [];
  const rigId = typeof rig.id === 'string' ? rig.id : '';

  if (!rigId.trim()) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_RIG_ID',
      message: 'Rig requires a non-empty stable ID.',
      rigId,
    });
  }

  // Validate rootAnchor
  const rawAnchorX = rig.rootAnchor?.x;
  const rawAnchorY = rig.rootAnchor?.y;
  const rawAnchorRot = rig.rootAnchor?.rotationDeg ?? 0;
  const rootAnchorPinned = Boolean(rig.rootAnchor?.pinned);

  const rootAnchorX = typeof rawAnchorX === 'number' && Number.isFinite(rawAnchorX) ? rawAnchorX : 0;
  const rootAnchorY = typeof rawAnchorY === 'number' && Number.isFinite(rawAnchorY) ? rawAnchorY : 0;
  const rootAnchorRotDeg =
    typeof rawAnchorRot === 'number' && Number.isFinite(rawAnchorRot) ? rawAnchorRot : 0;

  if (
    typeof rawAnchorX !== 'number' ||
    !Number.isFinite(rawAnchorX) ||
    typeof rawAnchorY !== 'number' ||
    !Number.isFinite(rawAnchorY) ||
    typeof rawAnchorRot !== 'number' ||
    !Number.isFinite(rawAnchorRot)
  ) {
    diagnostics.push({
      severity: 'error',
      code: 'NON_FINITE_VALUE',
      message: `Rig "${rigId}" has non-finite rootAnchor coordinates or rotation.`,
      rigId,
    });
  }

  const bones = Array.isArray(rig.bones) ? rig.bones : [];
  const bindings = Array.isArray(rig.bindings) ? rig.bindings : [];

  if (bones.length === 0) {
    diagnostics.push({
      severity: 'error',
      code: 'EMPTY_BONES',
      message: `Rig "${rigId}" contains no bones.`,
      rigId,
    });
  }

  // Pass 1: Collect unique bones by stable ID, flag duplicates and invalid fields
  const uniqueBoneById = new Map<string, RigBone>();
  const duplicateBoneIds = new Set<string>();
  const validBoneIds = new Set<string>();

  for (let i = 0; i < bones.length; i += 1) {
    const bone = bones[i];
    if (!bone || typeof bone.id !== 'string' || !bone.id.trim()) {
      diagnostics.push({
        severity: 'error',
        code: 'DUPLICATE_BONE_ID',
        message: `Rig "${rigId}" contains a bone with an empty ID.`,
        rigId,
      });
      continue;
    }
    if (uniqueBoneById.has(bone.id)) {
      duplicateBoneIds.add(bone.id);
      diagnostics.push({
        severity: 'error',
        code: 'DUPLICATE_BONE_ID',
        message: `Rig "${rigId}" contains duplicate bone ID "${bone.id}".`,
        rigId,
        boneId: bone.id,
      });
      continue;
    }
    uniqueBoneById.set(bone.id, bone);
    validBoneIds.add(bone.id);
  }

  // Validate rootBoneId
  const rootBone = typeof rig.rootBoneId === 'string' ? uniqueBoneById.get(rig.rootBoneId) : undefined;
  if (!rootBone) {
    diagnostics.push({
      severity: 'error',
      code: 'INVALID_ROOT_BONE',
      message: `Rig "${rigId}" rootBoneId "${String(rig.rootBoneId)}" does not reference an existing bone.`,
      rigId,
      boneId: typeof rig.rootBoneId === 'string' ? rig.rootBoneId : undefined,
    });
  } else if (rootBone.parentBoneId !== null) {
    diagnostics.push({
      severity: 'error',
      code: 'ROOT_HAS_PARENT',
      message: `Root bone "${rootBone.id}" must have parentBoneId === null.`,
      rigId,
      boneId: rootBone.id,
    });
  }

  // Pass 2: Validate parent references & detect hierarchy cycles via 3-color DFS
  // 0 = unvisited, 1 = visiting (active stack), 2 = visited safe, 3 = invalid (cycle or broken ancestor)
  const colorById = new Map<string, number>();
  const orderedBones: RigBone[] = [];
  const orderedSet = new Set<string>();

  const visitBone = (boneId: string): boolean => {
    const state = colorById.get(boneId) ?? 0;
    if (state === 2) return true;
    if (state === 3) return false;
    if (state === 1) {
      diagnostics.push({
        severity: 'error',
        code: 'HIERARCHY_CYCLE',
        message: `Rig "${rigId}" contains a hierarchy cycle involving bone "${boneId}".`,
        rigId,
        boneId,
      });
      colorById.set(boneId, 3);
      return false;
    }

    const bone = uniqueBoneById.get(boneId);
    if (!bone) return false;
    colorById.set(boneId, 1);

    if (bone.parentBoneId !== null) {
      if (bone.parentBoneId === bone.id) {
        diagnostics.push({
          severity: 'error',
          code: 'HIERARCHY_CYCLE',
          message: `Bone "${bone.id}" cannot be its own parent.`,
          rigId,
          boneId: bone.id,
        });
        colorById.set(boneId, 3);
        return false;
      }
      if (!uniqueBoneById.has(bone.parentBoneId)) {
        diagnostics.push({
          severity: 'error',
          code: 'MISSING_PARENT_BONE',
          message: `Bone "${bone.id}" references missing parent bone "${bone.parentBoneId}".`,
          rigId,
          boneId: bone.id,
        });
        colorById.set(boneId, 3);
        return false;
      }
      const parentOk = visitBone(bone.parentBoneId);
      if (!parentOk) {
        colorById.set(boneId, 3);
        return false;
      }
    }

    colorById.set(boneId, 2);
    if (!orderedSet.has(boneId)) {
      orderedSet.add(boneId);
      orderedBones.push(bone);
    }
    return true;
  };

  // Start DFS from rootBone first for deterministic root-first ordering, then remaining bones
  if (rootBone && rootBone.parentBoneId === null) {
    visitBone(rootBone.id);
  }
  for (const boneId of uniqueBoneById.keys()) {
    visitBone(boneId);
  }

  // Pass 3: Validate per-bone numeric rest poses, joints, limits, and capabilities
  const evalCount = orderedBones.length;
  const evalIndexByBoneId = new Map<string, number>();
  const orderedBoneIds: string[] = new Array(evalCount);
  for (let i = 0; i < evalCount; i += 1) {
    const id = orderedBones[i].id;
    orderedBoneIds[i] = id;
    evalIndexByBoneId.set(id, i);
  }

  const parentEvalIndex = new Int32Array(evalCount);
  const attachRatios = new Float64Array(evalCount);
  const restX = new Float64Array(evalCount);
  const restY = new Float64Array(evalCount);
  const restRotDeg = new Float64Array(evalCount);
  const restLength = new Float64Array(evalCount);
  const restScaleX = new Float64Array(evalCount);
  const restScaleY = new Float64Array(evalCount);
  const jointCodes = new Uint8Array(evalCount);
  const sliderAxisX = new Float64Array(evalCount);
  const sliderAxisY = new Float64Array(evalCount);
  const minRotDeg = new Float64Array(evalCount);
  const maxRotDeg = new Float64Array(evalCount);
  const minTx = new Float64Array(evalCount);
  const maxTx = new Float64Array(evalCount);
  const minTy = new Float64Array(evalCount);
  const maxTy = new Float64Array(evalCount);
  const minSlide = new Float64Array(evalCount);
  const maxSlide = new Float64Array(evalCount);
  const minStretch = new Float64Array(evalCount);
  const maxStretch = new Float64Array(evalCount);
  const capabilityFlags = new Uint8Array(evalCount);

  for (let i = 0; i < evalCount; i += 1) {
    const bone = orderedBones[i];
    const pIdx = bone.parentBoneId !== null ? (evalIndexByBoneId.get(bone.parentBoneId) ?? -1) : -1;
    parentEvalIndex[i] = pIdx;

    const rawAttach = bone.attachRatio ?? 1;
    if (typeof rawAttach !== 'number' || !Number.isFinite(rawAttach) || rawAttach < 0 || rawAttach > 1) {
      diagnostics.push({
        severity: 'error',
        code: 'NON_FINITE_VALUE',
        message: `Bone "${bone.id}" has invalid attachRatio "${String(rawAttach)}" (expected finite value in [0, 1]).`,
        rigId,
        boneId: bone.id,
      });
      attachRatios[i] = 1;
    } else {
      attachRatios[i] = rawAttach;
    }

    const rp = bone.restPose;
    const rx = rp?.x;
    const ry = rp?.y;
    const rrot = rp?.rotationDeg;
    const rlen = rp?.length;
    const rsx = rp?.scaleX ?? 1;
    const rsy = rp?.scaleY ?? 1;

    if (
      typeof rx !== 'number' || !Number.isFinite(rx) ||
      typeof ry !== 'number' || !Number.isFinite(ry) ||
      typeof rrot !== 'number' || !Number.isFinite(rrot) ||
      typeof rsx !== 'number' || !Number.isFinite(rsx) || rsx <= 0 ||
      typeof rsy !== 'number' || !Number.isFinite(rsy) || rsy <= 0
    ) {
      diagnostics.push({
        severity: 'error',
        code: 'NON_FINITE_VALUE',
        message: `Bone "${bone.id}" has non-finite or invalid restPose transform values.`,
        rigId,
        boneId: bone.id,
      });
    }

    if (typeof rlen !== 'number' || !Number.isFinite(rlen) || rlen <= 0) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_BONE_LENGTH',
        message: `Bone "${bone.id}" must have a finite positive length (received ${String(rlen)}).`,
        rigId,
        boneId: bone.id,
      });
    }

    restX[i] = typeof rx === 'number' && Number.isFinite(rx) ? rx : 0;
    restY[i] = typeof ry === 'number' && Number.isFinite(ry) ? ry : 0;
    restRotDeg[i] = typeof rrot === 'number' && Number.isFinite(rrot) ? rrot : 0;
    restLength[i] = typeof rlen === 'number' && Number.isFinite(rlen) && rlen > 0 ? rlen : 1;
    restScaleX[i] = typeof rsx === 'number' && Number.isFinite(rsx) && rsx > 0 ? rsx : 1;
    restScaleY[i] = typeof rsy === 'number' && Number.isFinite(rsy) && rsy > 0 ? rsy : 1;

    // Joint config & limits
    const joint = bone.joint;
    if (!joint || !isValidJointType(joint.type)) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_JOINT_TYPE',
        message: `Bone "${bone.id}" has unsupported joint type "${String(joint?.type)}".`,
        rigId,
        boneId: bone.id,
      });
      jointCodes[i] = JOINT_FIXED;
    } else {
      jointCodes[i] = jointTypeToCode(joint.type);
    }

    // Slider axis normalization
    const rawAxis = joint?.sliderAxis;
    if (rawAxis !== undefined) {
      const ax = rawAxis.x;
      const ay = rawAxis.y;
      const mag = typeof ax === 'number' && typeof ay === 'number' ? Math.hypot(ax, ay) : NaN;
      if (!Number.isFinite(mag) || mag < 1e-8) {
        diagnostics.push({
          severity: 'error',
          code: 'INVALID_SLIDER_AXIS',
          message: `Bone "${bone.id}" has invalid or zero-length sliderAxis.`,
          rigId,
          boneId: bone.id,
        });
        sliderAxisX[i] = 1;
        sliderAxisY[i] = 0;
      } else {
        sliderAxisX[i] = ax / mag;
        sliderAxisY[i] = ay / mag;
      }
    } else {
      sliderAxisX[i] = 1;
      sliderAxisY[i] = 0;
    }

    const lim = joint?.limits;
    const [rLo, rHi] = checkMinMaxPair(
      lim?.minRotationDeg,
      lim?.maxRotationDeg,
      'rotation',
      rigId,
      bone.id,
      diagnostics,
      -Infinity,
      Infinity,
    );
    minRotDeg[i] = rLo;
    maxRotDeg[i] = rHi;

    const [slLo, slHi] = checkMinMaxPair(
      lim?.minTranslate,
      lim?.maxTranslate,
      'translate',
      rigId,
      bone.id,
      diagnostics,
      -Infinity,
      Infinity,
    );
    minSlide[i] = slLo;
    maxSlide[i] = slHi;

    const [txLo, txHi] = checkMinMaxPair(
      lim?.minTranslateX ?? lim?.minTranslate,
      lim?.maxTranslateX ?? lim?.maxTranslate,
      'translateX',
      rigId,
      bone.id,
      diagnostics,
      -Infinity,
      Infinity,
    );
    minTx[i] = txLo;
    maxTx[i] = txHi;

    const [tyLo, tyHi] = checkMinMaxPair(
      lim?.minTranslateY ?? lim?.minTranslate,
      lim?.maxTranslateY ?? lim?.maxTranslate,
      'translateY',
      rigId,
      bone.id,
      diagnostics,
      -Infinity,
      Infinity,
    );
    minTy[i] = tyLo;
    maxTy[i] = tyHi;

    const [stLo, stHi] = checkMinMaxPair(
      lim?.minStretch,
      lim?.maxStretch,
      'stretch',
      rigId,
      bone.id,
      diagnostics,
      DEFAULT_MIN_STRETCH,
      DEFAULT_MAX_STRETCH,
      true,
    );
    minStretch[i] = stLo;
    maxStretch[i] = stHi;

    // Composable capabilities bitmask
    const caps = bone.capabilities ?? {};
    let flags = 0;
    if (caps.anchor) flags |= CAP_ANCHOR;
    if (caps.rigid) flags |= CAP_RIGID;
    if (caps.stretch) flags |= CAP_STRETCH;
    if (caps.squashStretch) flags |= CAP_SQUASH_STRETCH;
    if (caps.elasticSpring) flags |= CAP_ELASTIC_SPRING;
    if (caps.characterRoot) flags |= CAP_CHARACTER_ROOT;
    if (caps.segmentedChain) {
      flags |= CAP_ROADMAP_SEGMENTED;
      diagnostics.push({
        severity: 'info',
        code: 'ROADMAP_CAPABILITY_INACTIVE',
        message: `Bone "${bone.id}" sets roadmap capability "segmentedChain", which is not active in Phase 2A FK evaluation.`,
        rigId,
        boneId: bone.id,
      });
    }
    capabilityFlags[i] = flags;
  }

  // Pass 4: Precompute rest-pose world matrices in topological order
  const restWorldMatrices: Affine2DMatrix[] = new Array(evalCount);
  const restWorldRotations = new Float64Array(evalCount);
  const rootAnchorFrame = composeTrsAffine(rootAnchorX, rootAnchorY, rootAnchorRotDeg, 1, 1);

  for (let i = 0; i < evalCount; i += 1) {
    const pIdx = parentEvalIndex[i];
    const localRest = composeTrsAffine(
      restX[i],
      restY[i],
      restRotDeg[i],
      restScaleX[i],
      restScaleY[i],
    );
    if (pIdx < 0) {
      restWorldMatrices[i] = multiplyAffine(rootAnchorFrame, localRest);
      restWorldRotations[i] = cleanZero(rootAnchorRotDeg + restRotDeg[i]);
    } else {
      const parentWorld = restWorldMatrices[pIdx];
      const attachWorld = applyAffineToPoint(parentWorld, restLength[pIdx] * attachRatios[i], 0);
      const parentRot = restWorldRotations[pIdx];
      const pRad = parentRot * DEG_TO_RAD;
      const pCos = Math.cos(pRad);
      const pSin = Math.sin(pRad);
      const parentFrame: Affine2DMatrix = {
        a: pCos,
        b: pSin,
        c: -pSin,
        d: pCos,
        tx: attachWorld.x,
        ty: attachWorld.y,
      };
      restWorldMatrices[i] = multiplyAffine(parentFrame, localRest);
      restWorldRotations[i] = cleanZero(parentRot + restRotDeg[i]);
    }
  }

  // Pass 5: Validate bindings
  const seenBindingIds = new Set<string>();
  const validBindings: BoneBinding[] = [];
  const validBindingIndices: number[] = [];

  for (let i = 0; i < bindings.length; i += 1) {
    const binding = bindings[i];
    if (!binding || typeof binding.id !== 'string' || !binding.id.trim()) {
      diagnostics.push({
        severity: 'error',
        code: 'DUPLICATE_BINDING_ID',
        message: `Rig "${rigId}" contains a binding with an empty ID.`,
        rigId,
      });
      continue;
    }
    if (seenBindingIds.has(binding.id)) {
      diagnostics.push({
        severity: 'error',
        code: 'DUPLICATE_BINDING_ID',
        message: `Rig "${rigId}" contains duplicate binding ID "${binding.id}".`,
        rigId,
        bindingId: binding.id,
      });
      continue;
    }
    seenBindingIds.add(binding.id);

    const bIdx = evalIndexByBoneId.get(binding.boneId);
    if (bIdx === undefined) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_BINDING_BONE',
        message: `Binding "${binding.id}" references missing or invalid bone "${binding.boneId}".`,
        rigId,
        bindingId: binding.id,
        boneId: binding.boneId,
        targetNodeId: binding.targetNodeId,
      });
      continue;
    }

    if (
      !Number.isFinite(binding.offsetX) ||
      !Number.isFinite(binding.offsetY) ||
      !Number.isFinite(binding.rotationOffsetDeg)
    ) {
      diagnostics.push({
        severity: 'error',
        code: 'NON_FINITE_VALUE',
        message: `Binding "${binding.id}" contains non-finite offset or rotationOffsetDeg.`,
        rigId,
        bindingId: binding.id,
        boneId: binding.boneId,
        targetNodeId: binding.targetNodeId,
      });
      continue;
    }

    validBindings.push(binding);
    validBindingIndices.push(bIdx);
  }

  const hasFatalError = diagnostics.some((d) => d.severity === 'error');
  const first = bones[0];
  const last = bones.length > 0 ? bones[bones.length - 1] : undefined;

  return {
    rigRef: rig,
    bonesRef: rig.bones,
    bindingsRef: rig.bindings,
    boneCount: bones.length,
    bindingCount: bindings.length,
    firstBoneRef: first,
    lastBoneRef: last,
    rootBoneId: rig.rootBoneId,
    rootAnchorX,
    rootAnchorY,
    rootAnchorRotDeg,
    rootAnchorPinned,
    valid: !hasFatalError && duplicateBoneIds.size === 0 && validBoneIds.size > 0,
    diagnostics: Object.freeze(diagnostics),
    evalCount,
    orderedBones: Object.freeze(orderedBones),
    orderedBoneIds: Object.freeze(orderedBoneIds),
    evalIndexByBoneId,
    parentEvalIndex,
    attachRatios,
    restX,
    restY,
    restRotDeg,
    restLength,
    restScaleX,
    restScaleY,
    jointCodes,
    sliderAxisX,
    sliderAxisY,
    minRotDeg,
    maxRotDeg,
    minTx,
    maxTx,
    minTy,
    maxTy,
    minSlide,
    maxSlide,
    minStretch,
    maxStretch,
    capabilityFlags,
    restWorldMatrices: Object.freeze(restWorldMatrices),
    restWorldRotations,
    validBindings: Object.freeze(validBindings),
    validBindingBoneEvalIndices: new Int32Array(validBindingIndices),
  };
}

/**
 * Returns a WeakMap-cached `PreparedRig` for an immutable `RigDefinition`.
 */
export function getPreparedRig(rig: RigDefinition): PreparedRig {
  const cached = preparedRigCache.get(rig);
  if (cached && isPreparedRigStampValid(cached, rig)) {
    return cached;
  }
  const prepared = buildPreparedRig(rig);
  preparedRigCache.set(rig, prepared);
  return prepared;
}

/**
 * Pure structural validation helper returning `{ valid, diagnostics }` for any `RigDefinition`.
 */
export function validateRigHierarchy(rig: RigDefinition): {
  readonly valid: boolean;
  readonly diagnostics: readonly RigDiagnostic[];
} {
  const prepared = getPreparedRig(rig);
  return {
    valid: prepared.valid,
    diagnostics: prepared.diagnostics,
  };
}
