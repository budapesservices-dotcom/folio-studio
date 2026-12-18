import type {
  BoneBehaviorCapabilities,
  BoneBinding,
  BoneJointType,
  ComponentDefinition,
  DesignNode,
  DocumentRigPoseInput,
  FolioDocument,
  RigDefinition,
  RigPoseMap,
} from '../../core/document/types';
import {
  MOTION_SOURCE_DEFAULT_PRIORITY,
  type AnimatedNodePose,
  type MotionBlendMode,
  type MotionPoseLayer,
  type MotionPoseMap,
} from '../animation/runtimeContracts';
import {
  type Affine2DMatrix,
  type Point2D,
  DEG_TO_RAD,
  applyAffineToPoint,
  cleanZero,
  invertAffine,
  normalizeAngleDeg,
  roundRigNum,
  sanitizeFinite,
} from './affine2d';
import {
  CAP_ANCHOR,
  CAP_RIGID,
  CAP_SQUASH_STRETCH,
  CAP_STRETCH,
  JOINT_FREE,
  JOINT_HINGE,
  JOINT_SLIDER,
  type PreparedRig,
  type RigDiagnostic,
  decodeCapabilityFlags,
  getPreparedRig,
} from './preparedRig';

export interface ClampedBoneLocalPose {
  readonly translateX: number;
  readonly translateY: number;
  readonly rotationDeg: number;
  readonly stretch: number;
  readonly squashScaleY: number;
}

export interface EvaluatedBoneState {
  /** Permanent source bone ID from `RigBone.id`. */
  readonly boneId: string;
  /** Instance-scoped runtime bone ID (equals `boneId` on page/master scope; `${instancePath}__${boneId}` on instances). */
  readonly scopedBoneId: string;
  readonly parentBoneId: string | null;
  readonly jointType: BoneJointType;
  readonly localMatrix: Affine2DMatrix;
  readonly worldMatrix: Affine2DMatrix;
  readonly headX: number;
  readonly headY: number;
  readonly tailX: number;
  readonly tailY: number;
  readonly worldRotationDeg: number;
  readonly effectiveLength: number;
  readonly effectiveScaleX: number;
  readonly effectiveScaleY: number;
  readonly clampedLocalPose: ClampedBoneLocalPose;
  /** Only Phase 2A active capabilities (`anchor`, `rigid`, `stretch`, `squashStretch`). */
  readonly activeCapabilities: BoneBehaviorCapabilities;
}

export interface RigEvaluationOptions {
  /**
   * Optional instance path for Component Instance isolation (e.g. `inst-1` or `outer__inner`).
   * Never mutates source IDs; scopes runtime IDs and emitted `MotionPoseMap` keys cleanly.
   */
  readonly instancePath?: string;
  /** Optional document nodes used to resolve rigid `BoneBinding` outputs into `MotionPoseMap`. */
  readonly nodes?: readonly DesignNode[];
  /** Optional pre-built node lookup map to avoid per-frame O(N) map creation. */
  readonly nodeById?: ReadonlyMap<string, DesignNode>;
  /** Blend mode for the emitted `rig-fk` `MotionPoseLayer` (default `'override'`). */
  readonly blendMode?: MotionBlendMode;
  /** Normalized layer weight in `[0, 1]` (default `1`). */
  readonly weight?: number;
  /** Explicit layer composition priority (default `MOTION_SOURCE_DEFAULT_PRIORITY['rig-fk']`). */
  readonly priority?: number;
  /**
   * When true, skips invalid/broken rigs cleanly (returns empty `boundNodePoses` and `valid: false`)
   * so one corrupted rig never poisons document evaluation. Default `true`.
   */
  readonly failSafeOnError?: boolean;
  /** Transient root-anchor translation in document pixels (does not mutate the source rig). */
  readonly rootAnchorOffset?: Point2D;
  /** Optional per-rig root translations used by the document-level evaluator. */
  readonly rootAnchorOffsetsByRigId?: Readonly<Record<string, Point2D>>;
}

export interface RigEvaluationResult {
  readonly rigId: string;
  readonly scopedRigId: string;
  readonly instancePath: string | null;
  readonly valid: boolean;
  readonly diagnostics: readonly RigDiagnostic[];
  readonly boneOrder: readonly string[];
  readonly bonesById: Readonly<Record<string, EvaluatedBoneState>>;
  /** Evaluated node poses keyed by canonical (or instance-scoped) `targetNodeId`. */
  readonly boundNodePoses: MotionPoseMap;
  /** Unified Motion Runtime `rig-fk` pose layer ready for `composeMotionPoseLayers`. */
  readonly poseLayer: MotionPoseLayer;
}

/**
 * Reusable flat typed-array scratch buffer for high-frequency FK evaluation
 * (e.g., 500–1,000+ bone benchmarks or real-time playback) to avoid per-frame
 * intermediate heap allocations.
 */
export interface RigFkScratchBuffer {
  capacity: number;
  worldA: Float64Array;
  worldB: Float64Array;
  worldC: Float64Array;
  worldD: Float64Array;
  worldTx: Float64Array;
  worldTy: Float64Array;
  worldRot: Float64Array;
  headX: Float64Array;
  headY: Float64Array;
  tailX: Float64Array;
  tailY: Float64Array;
  effLength: Float64Array;
  effScaleX: Float64Array;
  effScaleY: Float64Array;
  localA: Float64Array;
  localB: Float64Array;
  localC: Float64Array;
  localD: Float64Array;
  localTx: Float64Array;
  localTy: Float64Array;
  clampedDx: Float64Array;
  clampedDy: Float64Array;
  clampedRot: Float64Array;
  clampedStretch: Float64Array;
  clampedSquashY: Float64Array;
}

export function createRigFkScratchBuffer(initialCapacity = 64): RigFkScratchBuffer {
  const cap = Math.max(1, initialCapacity);
  return {
    capacity: cap,
    worldA: new Float64Array(cap),
    worldB: new Float64Array(cap),
    worldC: new Float64Array(cap),
    worldD: new Float64Array(cap),
    worldTx: new Float64Array(cap),
    worldTy: new Float64Array(cap),
    worldRot: new Float64Array(cap),
    headX: new Float64Array(cap),
    headY: new Float64Array(cap),
    tailX: new Float64Array(cap),
    tailY: new Float64Array(cap),
    effLength: new Float64Array(cap),
    effScaleX: new Float64Array(cap),
    effScaleY: new Float64Array(cap),
    localA: new Float64Array(cap),
    localB: new Float64Array(cap),
    localC: new Float64Array(cap),
    localD: new Float64Array(cap),
    localTx: new Float64Array(cap),
    localTy: new Float64Array(cap),
    clampedDx: new Float64Array(cap),
    clampedDy: new Float64Array(cap),
    clampedRot: new Float64Array(cap),
    clampedStretch: new Float64Array(cap),
    clampedSquashY: new Float64Array(cap),
  };
}

function ensureScratchCapacity(buf: RigFkScratchBuffer, needed: number): RigFkScratchBuffer {
  if (buf.capacity >= needed) return buf;
  const nextCap = Math.max(needed, buf.capacity * 2);
  buf.capacity = nextCap;
  buf.worldA = new Float64Array(nextCap);
  buf.worldB = new Float64Array(nextCap);
  buf.worldC = new Float64Array(nextCap);
  buf.worldD = new Float64Array(nextCap);
  buf.worldTx = new Float64Array(nextCap);
  buf.worldTy = new Float64Array(nextCap);
  buf.worldRot = new Float64Array(nextCap);
  buf.headX = new Float64Array(nextCap);
  buf.headY = new Float64Array(nextCap);
  buf.tailX = new Float64Array(nextCap);
  buf.tailY = new Float64Array(nextCap);
  buf.effLength = new Float64Array(nextCap);
  buf.effScaleX = new Float64Array(nextCap);
  buf.effScaleY = new Float64Array(nextCap);
  buf.localA = new Float64Array(nextCap);
  buf.localB = new Float64Array(nextCap);
  buf.localC = new Float64Array(nextCap);
  buf.localD = new Float64Array(nextCap);
  buf.localTx = new Float64Array(nextCap);
  buf.localTy = new Float64Array(nextCap);
  buf.clampedDx = new Float64Array(nextCap);
  buf.clampedDy = new Float64Array(nextCap);
  buf.clampedRot = new Float64Array(nextCap);
  buf.clampedStretch = new Float64Array(nextCap);
  buf.clampedSquashY = new Float64Array(nextCap);
  return buf;
}

/** Scopes a rig ID for a Component Instance path without mutating the source ID. */
export function scopeRigId(instancePath: string | undefined, rigId: string): string {
  return instancePath ? `${instancePath}__${rigId}` : rigId;
}

/** Scopes a bone ID for a Component Instance path without mutating the source ID. */
export function scopeBoneId(instancePath: string | undefined, boneId: string): string {
  return instancePath ? `${instancePath}__${boneId}` : boneId;
}

/** Scopes a bound node ID for a Component Instance path without mutating the source ID. */
export function scopeNodeId(instancePath: string | undefined, nodeId: string): string {
  return instancePath ? `${instancePath}__${nodeId}` : nodeId;
}

function clampValue(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function jointCodeToType(code: number): BoneJointType {
  switch (code) {
    case JOINT_HINGE:
      return 'hinge';
    case JOINT_SLIDER:
      return 'slider';
    case JOINT_FREE:
      return 'free';
    default:
      return 'fixed';
  }
}

/**
 * Low-allocation numeric FK kernel operating strictly on a cached `PreparedRig`
 * and a caller-owned `RigFkScratchBuffer`. Populates indices `0..prepared.evalCount - 1`.
 */
export function evaluatePreparedRigFkIntoBuffer(
  prepared: PreparedRig,
  poses: Readonly<RigPoseMap> | undefined,
  scratch: RigFkScratchBuffer,
  rootAnchorOffset?: Point2D,
): number {
  const count = prepared.evalCount;
  if (count === 0) return 0;
  ensureScratchCapacity(scratch, count);

  const rootAnchorX = prepared.rootAnchorX + sanitizeFinite(rootAnchorOffset?.x, 0);
  const rootAnchorY = prepared.rootAnchorY + sanitizeFinite(rootAnchorOffset?.y, 0);
  const rootAnchorRot = prepared.rootAnchorRotDeg;
  const rootRad = rootAnchorRot * DEG_TO_RAD;
  const rootCos = Math.cos(rootRad);
  const rootSin = Math.sin(rootRad);
  const rootAnchorPinned = prepared.rootAnchorPinned;
  const rootBoneId = prepared.rootBoneId;

  const {
    orderedBoneIds,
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
  } = prepared;

  const {
    worldA,
    worldB,
    worldC,
    worldD,
    worldTx,
    worldTy,
    worldRot,
    headX,
    headY,
    tailX,
    tailY,
    effLength,
    effScaleX,
    effScaleY,
    localA,
    localB,
    localC,
    localD,
    localTx,
    localTy,
    clampedDx,
    clampedDy,
    clampedRot,
    clampedStretch,
    clampedSquashY,
  } = scratch;

  for (let i = 0; i < count; i += 1) {
    const boneId = orderedBoneIds[i];
    const pose = poses ? poses[boneId] : undefined;
    const jointCode = jointCodes[i];
    const flags = capabilityFlags[i];

    // 1. Apply explicit joint motion rules & limits
    let dx = 0;
    let dy = 0;
    let dRot = 0;

    if (pose !== undefined) {
      if (jointCode === JOINT_HINGE) {
        const rawRot = sanitizeFinite(pose.rotationDeg, 0);
        dRot = clampValue(rawRot, minRotDeg[i], maxRotDeg[i]);
      } else if (jointCode === JOINT_SLIDER) {
        const rawSlide =
          pose.slide !== undefined
            ? sanitizeFinite(pose.slide, 0)
            : sanitizeFinite(pose.translateX, 0) * sliderAxisX[i] +
              sanitizeFinite(pose.translateY, 0) * sliderAxisY[i];
        const clampedSlide = clampValue(rawSlide, minSlide[i], maxSlide[i]);
        dx = sliderAxisX[i] * clampedSlide;
        dy = sliderAxisY[i] * clampedSlide;
      } else if (jointCode === JOINT_FREE) {
        const rawTx = sanitizeFinite(pose.translateX, 0);
        const rawTy = sanitizeFinite(pose.translateY, 0);
        const rawRot = sanitizeFinite(pose.rotationDeg, 0);
        dx = clampValue(rawTx, minTx[i], maxTx[i]);
        dy = clampValue(rawTy, minTy[i], maxTy[i]);
        dRot = clampValue(rawRot, minRotDeg[i], maxRotDeg[i]);
      }
      // JOINT_FIXED ignores all local translation and rotation deltas (remains 0).
    }

    // 2. Apply composable anchor capability & rootAnchor.pinned constraint
    const isPinnedAnchor =
      (flags & CAP_ANCHOR) !== 0 || (rootAnchorPinned && boneId === rootBoneId);
    if (isPinnedAnchor) {
      dx = 0;
      dy = 0;
    }

    // 3. Apply composable rigid / stretch / squashStretch capabilities
    //    Explicit precedence: `rigid` locks stretch to 1; otherwise `stretch` or `squashStretch`
    //    enables longitudinal stretch along +X, and `squashStretch` couples perpendicular +Y scale.
    const isRigidLocked = (flags & CAP_RIGID) !== 0;
    const canStretch = !isRigidLocked && ((flags & CAP_STRETCH) !== 0 || (flags & CAP_SQUASH_STRETCH) !== 0);
    const hasSquash = !isRigidLocked && (flags & CAP_SQUASH_STRETCH) !== 0;

    let stretchMul = 1;
    let squashMul = 1;
    if (canStretch && pose !== undefined && pose.stretch !== undefined) {
      const rawStretch = sanitizeFinite(pose.stretch, 1);
      stretchMul = clampValue(rawStretch, minStretch[i], maxStretch[i]);
    }
    if (hasSquash && stretchMul !== 1) {
      const rawStrength = sanitizeFinite(pose?.squashStrength, 1);
      const strength = clampValue(rawStrength, 0, 2);
      squashMul = Math.pow(1 / stretchMul, strength);
    }

    const sx = restScaleX[i] * stretchMul;
    const sy = restScaleY[i] * squashMul;
    const lTx = restX[i] + dx;
    const lTy = restY[i] + dy;
    const lRot = restRotDeg[i] + dRot;
    const lRad = lRot * DEG_TO_RAD;
    const lCos = Math.cos(lRad);
    const lSin = Math.sin(lRad);

    const la = lCos * sx;
    const lb = lSin * sx;
    const lc = -lSin * sy;
    const ld = lCos * sy;

    localA[i] = cleanZero(la);
    localB[i] = cleanZero(lb);
    localC[i] = cleanZero(lc);
    localD[i] = cleanZero(ld);
    localTx[i] = cleanZero(lTx);
    localTy[i] = cleanZero(lTy);
    clampedDx[i] = cleanZero(dx);
    clampedDy[i] = cleanZero(dy);
    clampedRot[i] = cleanZero(dRot);
    clampedStretch[i] = cleanZero(stretchMul);
    clampedSquashY[i] = cleanZero(squashMul);

    // 4. Compose parent world frame with local T*R*S matrix
    const pIdx = parentEvalIndex[i];
    let pCos: number;
    let pSin: number;
    let pAttachX: number;
    let pAttachY: number;
    let pWorldRot: number;

    if (pIdx < 0) {
      pCos = rootCos;
      pSin = rootSin;
      pAttachX = rootAnchorX;
      pAttachY = rootAnchorY;
      pWorldRot = rootAnchorRot;
    } else {
      const attachDist = restLength[pIdx] * attachRatios[i];
      // Attachment point in parent's scaled world space so child follows parent stretch!
      pAttachX = worldA[pIdx] * attachDist + worldTx[pIdx];
      pAttachY = worldB[pIdx] * attachDist + worldTy[pIdx];
      pWorldRot = worldRot[pIdx];
      const pRad = pWorldRot * DEG_TO_RAD;
      pCos = Math.cos(pRad);
      pSin = Math.sin(pRad);
    }

    // parentFrame = [pCos, -pSin, pAttachX; pSin, pCos, pAttachY; 0, 0, 1]
    // world = parentFrame * local
    const wa = pCos * la - pSin * lb;
    const wb = pSin * la + pCos * lb;
    const wc = pCos * lc - pSin * ld;
    const wd = pSin * lc + pCos * ld;
    const wtx = pCos * lTx - pSin * lTy + pAttachX;
    const wty = pSin * lTx + pCos * lTy + pAttachY;
    const wRot = pWorldRot + lRot;
    const rLen = restLength[i];

    worldA[i] = cleanZero(wa);
    worldB[i] = cleanZero(wb);
    worldC[i] = cleanZero(wc);
    worldD[i] = cleanZero(wd);
    worldTx[i] = cleanZero(wtx);
    worldTy[i] = cleanZero(wty);
    worldRot[i] = cleanZero(wRot);

    headX[i] = cleanZero(wtx);
    headY[i] = cleanZero(wty);
    tailX[i] = cleanZero(wa * rLen + wtx);
    tailY[i] = cleanZero(wb * rLen + wty);
    effLength[i] = cleanZero(rLen * sx);
    effScaleX[i] = cleanZero(sx);
    effScaleY[i] = cleanZero(sy);
  }

  return count;
}

/**
 * Pure Forward Kinematics evaluator for a single `RigDefinition`.
 *
 * - Never mutates `rig`, `poses`, or `options.nodes`.
 * - Deterministic for identical inputs.
 * - Isolates corrupted rigs cleanly (`valid: false` + typed diagnostics) when `failSafeOnError !== false`.
 * - Emits both per-bone world transforms and rigid bound `AnimatedNodePose`s wrapped in a
 *   Unified Motion Runtime `rig-fk` `MotionPoseLayer`.
 */
export function evaluateRigFk(
  rig: RigDefinition,
  poses: Readonly<RigPoseMap> = {},
  options: RigEvaluationOptions = {},
): RigEvaluationResult {
  const prepared = getPreparedRig(rig);
  const instancePath = options.instancePath ?? null;
  const scopedRig = scopeRigId(options.instancePath, rig.id);
  const blendMode: MotionBlendMode = options.blendMode ?? 'override';
  const weight = clampValue(sanitizeFinite(options.weight, 1), 0, 1);
  const priority = options.priority ?? MOTION_SOURCE_DEFAULT_PRIORITY['rig-fk'];
  const failSafe = options.failSafeOnError !== false;

  const extraDiagnostics: RigDiagnostic[] = [];

  if (!prepared.valid && failSafe) {
    return {
      rigId: rig.id,
      scopedRigId: scopedRig,
      instancePath,
      valid: false,
      diagnostics: prepared.diagnostics,
      boneOrder: [],
      bonesById: {},
      boundNodePoses: {},
      poseLayer: {
        id: `rig-fk:${scopedRig}`,
        source: 'rig-fk',
        blendMode,
        weight,
        coordinateSpace: 'absolute',
        priority,
        poses: {},
      },
    };
  }

  const count = prepared.evalCount;
  const scratch = createRigFkScratchBuffer(Math.max(1, count));
  evaluatePreparedRigFkIntoBuffer(prepared, poses, scratch, options.rootAnchorOffset);

  const bonesById: Record<string, EvaluatedBoneState> = {};
  for (let i = 0; i < count; i += 1) {
    const bone = prepared.orderedBones[i];
    const boneId = bone.id;
    bonesById[boneId] = {
      boneId,
      scopedBoneId: scopeBoneId(options.instancePath, boneId),
      parentBoneId: bone.parentBoneId,
      jointType: jointCodeToType(prepared.jointCodes[i]),
      localMatrix: {
        a: scratch.localA[i],
        b: scratch.localB[i],
        c: scratch.localC[i],
        d: scratch.localD[i],
        tx: scratch.localTx[i],
        ty: scratch.localTy[i],
      },
      worldMatrix: {
        a: scratch.worldA[i],
        b: scratch.worldB[i],
        c: scratch.worldC[i],
        d: scratch.worldD[i],
        tx: scratch.worldTx[i],
        ty: scratch.worldTy[i],
      },
      headX: scratch.headX[i],
      headY: scratch.headY[i],
      tailX: scratch.tailX[i],
      tailY: scratch.tailY[i],
      worldRotationDeg: scratch.worldRot[i],
      effectiveLength: scratch.effLength[i],
      effectiveScaleX: scratch.effScaleX[i],
      effectiveScaleY: scratch.effScaleY[i],
      clampedLocalPose: {
        translateX: scratch.clampedDx[i],
        translateY: scratch.clampedDy[i],
        rotationDeg: scratch.clampedRot[i],
        stretch: scratch.clampedStretch[i],
        squashScaleY: scratch.clampedSquashY[i],
      },
      activeCapabilities: decodeCapabilityFlags(prepared.capabilityFlags[i]),
    };
  }

  // Resolve rigid node bindings into `AnimatedNodePose` entries
  const boundNodePoses: MotionPoseMap = {};
  const validBindings = prepared.validBindings;
  if (validBindings.length > 0 && (options.nodeById || options.nodes)) {
    let nodeLookup = options.nodeById;
    if (!nodeLookup && options.nodes) {
      const map = new Map<string, DesignNode>();
      for (let i = 0; i < options.nodes.length; i += 1) {
        map.set(options.nodes[i].id, options.nodes[i]);
      }
      nodeLookup = map;
    }

    if (nodeLookup) {
      for (let i = 0; i < validBindings.length; i += 1) {
        const binding = validBindings[i];
        const bIdx = prepared.validBindingBoneEvalIndices[i];
        const targetNode = nodeLookup.get(binding.targetNodeId);
        if (!targetNode) {
          extraDiagnostics.push({
            severity: 'warning',
            code: 'MISSING_BOUND_NODE',
            message: `Binding "${binding.id}" targets missing node "${binding.targetNodeId}".`,
            rigId: rig.id,
            boneId: binding.boneId,
            bindingId: binding.id,
            targetNodeId: binding.targetNodeId,
          });
          continue;
        }

        // Transform bound node center from bone-local rest space into current bone world space
        const worldCx =
          scratch.worldA[bIdx] * binding.offsetX +
          scratch.worldC[bIdx] * binding.offsetY +
          scratch.worldTx[bIdx];
        const worldCy =
          scratch.worldB[bIdx] * binding.offsetX +
          scratch.worldD[bIdx] * binding.offsetY +
          scratch.worldTy[bIdx];

        const worldRot = scratch.worldRot[bIdx] + binding.rotationOffsetDeg;
        const baseW =
          typeof binding.bindWidth === 'number' && Number.isFinite(binding.bindWidth) && binding.bindWidth > 0
            ? binding.bindWidth
            : targetNode.width;
        const baseH =
          typeof binding.bindHeight === 'number' && Number.isFinite(binding.bindHeight) && binding.bindHeight > 0
            ? binding.bindHeight
            : targetNode.height;

        let nextW = baseW;
        let nextH = baseH;
        if (binding.inheritScale !== false) {
          const sx = scratch.effScaleX[bIdx];
          const sy = scratch.effScaleY[bIdx];
          if (Math.abs(sx - 1) > 1e-6 || Math.abs(sy - 1) > 1e-6) {
            if (Math.abs(sx - sy) <= 1e-6) {
              nextW = Math.max(1, baseW * sx);
              nextH = Math.max(1, baseH * sy);
            } else {
              // Project bone (scaleX, scaleY) cleanly onto node local axes rotated by rotationOffsetDeg
              const rotOffRad = binding.rotationOffsetDeg * DEG_TO_RAD;
              const c = Math.cos(rotOffRad);
              const s = Math.sin(rotOffRad);
              const nodeScaleX = Math.hypot(sx * c, sy * s);
              const nodeScaleY = Math.hypot(-sx * s, sy * c);
              nextW = Math.max(1, baseW * nodeScaleX);
              nextH = Math.max(1, baseH * nodeScaleY);
            }
          }
        }

        const nextX = roundRigNum(worldCx - nextW / 2, 3);
        const nextY = roundRigNum(worldCy - nextH / 2, 3);
        const scopedTargetId = scopeNodeId(options.instancePath, targetNode.id);

        const nodePose: AnimatedNodePose = {
          x: nextX,
          y: nextY,
          width: roundRigNum(nextW, 3),
          height: roundRigNum(nextH, 3),
          rotation: roundRigNum(worldRot, 3),
        };
        boundNodePoses[scopedTargetId] = nodePose;
      }
    }
  }

  const allDiagnostics =
    extraDiagnostics.length > 0
      ? Object.freeze([...prepared.diagnostics, ...extraDiagnostics])
      : prepared.diagnostics;

  return {
    rigId: rig.id,
    scopedRigId: scopedRig,
    instancePath,
    valid: prepared.valid,
    diagnostics: allDiagnostics,
    boneOrder: prepared.orderedBoneIds,
    bonesById,
    boundNodePoses,
    poseLayer: {
      id: `rig-fk:${scopedRig}`,
      source: 'rig-fk',
      blendMode,
      weight,
      coordinateSpace: 'absolute',
      priority,
      poses: boundNodePoses,
    },
  };
}

/**
 * Creates a rigid `BoneBinding` capturing the node's exact relative position & rotation
 * in the target bone's rest-pose local space, so binding never shifts the node at rest pose.
 */
export function createRigidBoneBinding(
  rig: RigDefinition,
  boneId: string,
  node: DesignNode,
  options: {
    readonly id?: string;
    readonly inheritScale?: boolean;
  } = {},
): BoneBinding {
  const prepared = getPreparedRig(rig);
  const evalIdx = prepared.evalIndexByBoneId.get(boneId);
  if (evalIdx === undefined) {
    throw new Error(`Cannot bind node "${node.id}": bone "${boneId}" does not exist or is invalid in rig "${rig.id}".`);
  }

  const restWorld = prepared.restWorldMatrices[evalIdx];
  const invRestWorld = invertAffine(restWorld);
  if (!invRestWorld) {
    throw new Error(`Cannot bind node "${node.id}": bone "${boneId}" rest world matrix is singular.`);
  }

  const nodeCx = node.x + node.width / 2;
  const nodeCy = node.y + node.height / 2;
  const localOffset = applyAffineToPoint(invRestWorld, nodeCx, nodeCy);
  const restWorldRot = prepared.restWorldRotations[evalIdx];
  const rotationOffsetDeg = normalizeAngleDeg((node.rotation || 0) - restWorldRot);

  return {
    id: options.id ?? `bind-${rig.id}-${boneId}-${node.id}`,
    kind: 'rigid',
    boneId,
    targetNodeId: node.id,
    offsetX: roundRigNum(localOffset.x, 4),
    offsetY: roundRigNum(localOffset.y, 4),
    rotationOffsetDeg: roundRigNum(rotationOffsetDeg, 4),
    inheritScale: options.inheritScale ?? true,
    bindWidth: node.width,
    bindHeight: node.height,
  };
}

export interface DocumentRigsEvaluationResult {
  readonly results: readonly RigEvaluationResult[];
  readonly resultsByRigId: Readonly<Record<string, RigEvaluationResult>>;
  readonly poseLayers: readonly MotionPoseLayer[];
  readonly diagnostics: readonly RigDiagnostic[];
}

/**
 * Evaluates every `RigDefinition` stored in `document.rigs` cleanly and deterministically.
 * A corrupted rig is isolated so valid rigs in the same document still evaluate normally.
 */
export function evaluateDocumentRigsFk(
  document: FolioDocument,
  rigPosesByRigId: Readonly<DocumentRigPoseInput> = {},
  options: Omit<RigEvaluationOptions, 'nodes' | 'nodeById'> = {},
): DocumentRigsEvaluationResult {
  const rigs = document.rigs;
  if (!rigs || rigs.length === 0) {
    return {
      results: [],
      resultsByRigId: {},
      poseLayers: [],
      diagnostics: [],
    };
  }

  const nodeById = new Map<string, DesignNode>();
  for (let i = 0; i < document.nodes.length; i += 1) {
    nodeById.set(document.nodes[i].id, document.nodes[i]);
  }

  const results: RigEvaluationResult[] = [];
  const resultsByRigId: Record<string, RigEvaluationResult> = {};
  const poseLayers: MotionPoseLayer[] = [];
  const diagnostics: RigDiagnostic[] = [];
  const { rootAnchorOffsetsByRigId, ...sharedOptions } = options;

  for (let i = 0; i < rigs.length; i += 1) {
    const rig = rigs[i];
    const rigPose = rigPosesByRigId[rig.id] ?? {};
    const evalResult = evaluateRigFk(rig, rigPose, {
      ...sharedOptions,
      rootAnchorOffset: rootAnchorOffsetsByRigId?.[rig.id] ?? options.rootAnchorOffset,
      nodeById,
    });
    results.push(evalResult);
    resultsByRigId[rig.id] = evalResult;
    if (evalResult.valid) {
      poseLayers.push(evalResult.poseLayer);
    }
    if (evalResult.diagnostics.length > 0) {
      diagnostics.push(...evalResult.diagnostics);
    }
  }

  return {
    results,
    resultsByRigId,
    poseLayers,
    diagnostics,
  };
}

/**
 * Evaluates all rigs owned by a `ComponentDefinition` strictly isolated to one
 * Component Instance path (supporting both sibling instances and nested paths
 * like `outerInst__innerInst`).
 *
 * Source rig/bone/node IDs in `component.document.rigs` are never mutated;
 * emitted runtime IDs and pose map keys are scoped to `instancePath`.
 */
export function evaluateComponentInstanceRigsFk(
  component: ComponentDefinition,
  instancePath: string,
  rigPosesByRigId: Readonly<DocumentRigPoseInput> = {},
  options: Omit<RigEvaluationOptions, 'instancePath' | 'nodes' | 'nodeById'> = {},
): DocumentRigsEvaluationResult {
  if (!instancePath.trim()) {
    throw new Error('Component instance rig evaluation requires a non-empty instancePath.');
  }
  return evaluateDocumentRigsFk(component.document, rigPosesByRigId, {
    ...options,
    instancePath,
  });
}
