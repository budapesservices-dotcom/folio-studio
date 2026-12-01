import type {
  BonePose,
  RigDefinition,
  RigPoseMap,
} from '../../core/document/types';
import { DEG_TO_RAD, RAD_TO_DEG, type Point2D } from './affine2d';
import {
  createRigFkScratchBuffer,
  evaluatePreparedRigFkIntoBuffer,
  type RigFkScratchBuffer,
} from './fkEvaluator';
import {
  CAP_ANCHOR,
  CAP_RIGID,
  CAP_SQUASH_STRETCH,
  CAP_STRETCH,
  getPreparedRig,
  JOINT_FIXED,
  JOINT_FREE,
  JOINT_HINGE,
  JOINT_SLIDER,
  type PreparedRig,
} from './preparedRig';

export type RigIkStatus = 'reached' | 'constrained' | 'unreachable' | 'invalid';

export type RigIkDiagnosticCode =
  | 'invalid-rig'
  | 'invalid-target'
  | 'numeric-overflow'
  | 'missing-end-effector'
  | 'no-movable-joints'
  | 'joint-limit-clamped'
  | 'target-unreachable'
  | 'max-iterations-reached';

export interface RigIkDiagnostic {
  readonly code: RigIkDiagnosticCode;
  readonly severity: 'info' | 'warning' | 'error';
  readonly message: string;
  readonly boneId?: string;
}

export interface RigIkSolveOptions {
  /** Bone whose tail acts as the IK end effector. */
  readonly endEffectorBoneId: string;
  /** Target point in rig / canvas world coordinates. */
  readonly target: Point2D;
  /**
   * Optional starting pose map. Never mutated.
   * Bones outside the solved IK chain are preserved verbatim; chain bones
   * preserve non-IK channels such as `stretch` and `squashStrength`.
   */
  readonly initialPoses?: Readonly<RigPoseMap>;
  /**
   * Optional number of bones in the chain starting from `endEffectorBoneId`
   * walking upward through ancestors. Defaults to the full ancestor chain up
   * to the rig root.
   */
  readonly chainLength?: number;
  /** Maximum CCD solver iterations. Defaults to 24 (clamped to [1, 128]). */
  readonly maxIterations?: number;
  /** Stop tolerance in pixels between end-effector tail and target. Defaults to 0.5. */
  readonly tolerancePx?: number;
  /**
   * Per-step damping factor in [0.05, 1]. Lower values produce smoother steps
   * and suppress oscillation near joint limits and singularities. Defaults to 0.85.
   */
  readonly damping?: number;
  /**
   * Optional reusable FK scratch buffer to avoid typed-array allocations during
   * interactive Canvas dragging or benchmarks.
   */
  readonly scratch?: RigFkScratchBuffer;
}

export interface RigIkSolveResult {
  readonly rigId: string;
  readonly endEffectorBoneId: string;
  readonly target: Point2D;
  readonly status: RigIkStatus;
  readonly valid: boolean;
  readonly poses: RigPoseMap;
  /** Chain bone IDs ordered from end effector (index 0) upward toward chain root. */
  readonly chainBoneIds: readonly string[];
  readonly endEffectorPosition: Point2D;
  readonly iterations: number;
  readonly errorPx: number;
  readonly clampedBoneIds: readonly string[];
  readonly diagnostics: readonly RigIkDiagnostic[];
}

export const DEFAULT_IK_MAX_ITERATIONS = 24;
export const DEFAULT_IK_TOLERANCE_PX = 0.5;
export const DEFAULT_IK_DAMPING = 0.85;

/**
 * Maximum safe absolute world/local coordinate magnitude (in pixels) for 2D IK
 * arithmetic. Keeps `dx`, `dy`, `dx*dx + dy*dy` (<= 4e12), and `Math.hypot`
 * strictly free of IEEE-754 overflow and precision collapse.
 */
export const MAX_SAFE_IK_COORD = 1_000_000;

const MIN_IK_ITERATIONS = 1;
const MAX_IK_ITERATIONS = 128;
const MIN_IK_TOLERANCE_PX = 1e-4;
const MAX_IK_TOLERANCE_PX = 1e4;
const MIN_IK_DAMPING = 0.05;
const MAX_IK_DAMPING = 1;
const MIN_VECTOR_LEN_SQ = 1e-10;
const STAGNATION_EPSILON = 1e-5;
const ZERO_CLAMP_EPSILON = 1e-6;

let sharedScratchBuffer: RigFkScratchBuffer | null = null;

function obtainScratchBuffer(boneCount: number, callerScratch?: RigFkScratchBuffer): RigFkScratchBuffer {
  if (callerScratch && callerScratch.capacity >= boneCount) {
    return callerScratch;
  }
  if (!sharedScratchBuffer || sharedScratchBuffer.capacity < boneCount) {
    sharedScratchBuffer = createRigFkScratchBuffer(Math.max(16, boneCount));
  }
  return sharedScratchBuffer;
}

function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function normalizeDeltaDeg(deltaDeg: number): number {
  if (!Number.isFinite(deltaDeg)) return 0;
  let d = deltaDeg % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}

function sanitizeFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function isSafeIkCoord(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_SAFE_IK_COORD;
}

function sanitizeSafeTargetForReport(rawX: unknown, rawY: unknown): Point2D {
  return {
    x: isSafeIkCoord(rawX) ? rawX : 0,
    y: isSafeIkCoord(rawY) ? rawY : 0,
  };
}

function computeStrictDistance(ax: number, ay: number, bx: number, by: number): number | null {
  if (
    !Number.isFinite(ax) ||
    !Number.isFinite(ay) ||
    !Number.isFinite(bx) ||
    !Number.isFinite(by)
  ) {
    return null;
  }
  const dx = bx - ax;
  const dy = by - ay;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return null;
  }
  const dist = Math.hypot(dx, dy);
  if (!Number.isFinite(dist)) {
    return null;
  }
  return dist;
}

function isScratchValidForIndices(
  scratch: RigFkScratchBuffer,
  indices: readonly number[],
): boolean {
  for (let i = 0; i < indices.length; i += 1) {
    const idx = indices[i];
    if (idx < 0 || idx >= scratch.capacity) return false;
    if (
      !Number.isFinite(scratch.headX[idx]) ||
      !Number.isFinite(scratch.headY[idx]) ||
      !Number.isFinite(scratch.tailX[idx]) ||
      !Number.isFinite(scratch.tailY[idx]) ||
      !Number.isFinite(scratch.worldRot[idx]) ||
      !Number.isFinite(scratch.worldA[idx]) ||
      !Number.isFinite(scratch.worldB[idx]) ||
      !Number.isFinite(scratch.worldTx[idx]) ||
      !Number.isFinite(scratch.worldTy[idx])
    ) {
      return false;
    }
  }
  return true;
}

function isPreparedRigWithinSafeBounds(
  prepared: PreparedRig,
  indices: readonly number[],
): boolean {
  if (
    !isSafeIkCoord(prepared.rootAnchorX) ||
    !isSafeIkCoord(prepared.rootAnchorY) ||
    !Number.isFinite(prepared.rootAnchorRotDeg)
  ) {
    return false;
  }
  for (let i = 0; i < indices.length; i += 1) {
    const idx = indices[i];
    if (idx < 0 || idx >= prepared.boneCount) return false;
    if (
      !isSafeIkCoord(prepared.restX[idx]) ||
      !isSafeIkCoord(prepared.restY[idx]) ||
      !Number.isFinite(prepared.restRotDeg[idx]) ||
      !Number.isFinite(prepared.restLength[idx]) ||
      prepared.restLength[idx] < 0 ||
      prepared.restLength[idx] > MAX_SAFE_IK_COORD ||
      !Number.isFinite(prepared.restScaleX[idx]) ||
      Math.abs(prepared.restScaleX[idx]) > MAX_SAFE_IK_COORD ||
      !Number.isFinite(prepared.restScaleY[idx]) ||
      Math.abs(prepared.restScaleY[idx]) > MAX_SAFE_IK_COORD
    ) {
      return false;
    }
  }
  return true;
}

function buildInvalidIkResult(params: {
  rigId: string;
  endEffectorBoneId: string;
  target: Point2D;
  poses: RigPoseMap;
  chainBoneIds?: readonly string[];
  endEffectorPosition?: Point2D;
  iterations?: number;
  errorPx?: number;
  diagnostic: RigIkDiagnostic;
}): RigIkSolveResult {
  const safeEndPos: Point2D = {
    x: Number.isFinite(params.endEffectorPosition?.x) ? params.endEffectorPosition!.x : 0,
    y: Number.isFinite(params.endEffectorPosition?.y) ? params.endEffectorPosition!.y : 0,
  };
  const safeError =
    typeof params.errorPx === 'number' && Number.isFinite(params.errorPx) && params.errorPx >= 0
      ? params.errorPx
      : MAX_SAFE_IK_COORD;
  return {
    rigId: params.rigId,
    endEffectorBoneId: params.endEffectorBoneId,
    target: params.target,
    status: 'invalid',
    valid: false,
    poses: params.poses,
    chainBoneIds: params.chainBoneIds ?? [],
    endEffectorPosition: safeEndPos,
    iterations: params.iterations ?? 0,
    errorPx: safeError,
    clampedBoneIds: [],
    diagnostics: [params.diagnostic],
  };
}

function cloneInitialPosesSafe(initialPoses?: Readonly<RigPoseMap>): RigPoseMap {
  const out: RigPoseMap = {};
  if (!initialPoses) return out;
  for (const [boneId, pose] of Object.entries(initialPoses)) {
    if (!pose) continue;
    const copy: BonePose = {};
    if (typeof pose.rotationDeg === 'number' && Number.isFinite(pose.rotationDeg)) {
      copy.rotationDeg = pose.rotationDeg;
    }
    if (typeof pose.translateX === 'number' && Number.isFinite(pose.translateX)) {
      copy.translateX = pose.translateX;
    }
    if (typeof pose.translateY === 'number' && Number.isFinite(pose.translateY)) {
      copy.translateY = pose.translateY;
    }
    if (typeof pose.slide === 'number' && Number.isFinite(pose.slide)) {
      copy.slide = pose.slide;
    }
    if (typeof pose.stretch === 'number' && Number.isFinite(pose.stretch)) {
      copy.stretch = pose.stretch;
    }
    if (typeof pose.squashStrength === 'number' && Number.isFinite(pose.squashStrength)) {
      copy.squashStrength = pose.squashStrength;
    }
    out[boneId] = copy;
  }
  return out;
}

function normalizeZero(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.abs(value) < 1e-9 ? 0 : value;
}

function resolveInitialChainPose(
  prepared: PreparedRig,
  evalIdx: number,
  sourcePose: BonePose | undefined,
): BonePose {
  const jointCode = prepared.jointCodes[evalIdx];
  const flags = prepared.capabilityFlags[evalIdx];
  const boneId = prepared.orderedBoneIds[evalIdx];
  const isPinnedAnchor =
    (flags & CAP_ANCHOR) !== 0 ||
    (prepared.rootAnchorPinned && boneId === prepared.rootBoneId);

  const pose: BonePose = {};
  if (sourcePose) {
    if (typeof sourcePose.stretch === 'number' && Number.isFinite(sourcePose.stretch)) {
      pose.stretch = sourcePose.stretch;
    }
    if (typeof sourcePose.squashStrength === 'number' && Number.isFinite(sourcePose.squashStrength)) {
      pose.squashStrength = sourcePose.squashStrength;
    }
  }

  if (jointCode === JOINT_HINGE) {
    const rawRot = sanitizeFiniteNumber(sourcePose?.rotationDeg, 0);
    pose.rotationDeg = normalizeZero(
      clampNumber(rawRot, prepared.minRotDeg[evalIdx], prepared.maxRotDeg[evalIdx]),
    );
  } else if (jointCode === JOINT_SLIDER) {
    const rawSlide =
      typeof sourcePose?.slide === 'number' && Number.isFinite(sourcePose.slide)
        ? sourcePose.slide
        : sanitizeFiniteNumber(sourcePose?.translateX, 0) * prepared.sliderAxisX[evalIdx] +
          sanitizeFiniteNumber(sourcePose?.translateY, 0) * prepared.sliderAxisY[evalIdx];
    pose.slide = isPinnedAnchor
      ? 0
      : normalizeZero(
          clampNumber(rawSlide, prepared.minSlide[evalIdx], prepared.maxSlide[evalIdx]),
        );
  } else if (jointCode === JOINT_FREE) {
    const rawRot = sanitizeFiniteNumber(sourcePose?.rotationDeg, 0);
    pose.rotationDeg = normalizeZero(
      clampNumber(rawRot, prepared.minRotDeg[evalIdx], prepared.maxRotDeg[evalIdx]),
    );
    if (isPinnedAnchor) {
      pose.translateX = 0;
      pose.translateY = 0;
    } else {
      pose.translateX = normalizeZero(
        clampNumber(
          sanitizeFiniteNumber(sourcePose?.translateX, 0),
          prepared.minTx[evalIdx],
          prepared.maxTx[evalIdx],
        ),
      );
      pose.translateY = normalizeZero(
        clampNumber(
          sanitizeFiniteNumber(sourcePose?.translateY, 0),
          prepared.minTy[evalIdx],
          prepared.maxTy[evalIdx],
        ),
      );
    }
  } else if (jointCode === JOINT_FIXED) {
    // Fixed joints allow zero local motion; preserve only existing stretch/squash channels if any.
  }

  return pose;
}

function estimateChainReachBudget(
  prepared: PreparedRig,
  chainIndices: readonly number[],
  workingPoses: Readonly<RigPoseMap>,
): { maxReach: number; hasUnboundedTranslation: boolean } {
  let maxReach = 0;
  let hasUnboundedTranslation = false;

  for (let c = chainIndices.length - 1; c >= 0; c -= 1) {
    const bIdx = chainIndices[c];
    const boneId = prepared.orderedBoneIds[bIdx];
    const jointCode = prepared.jointCodes[bIdx];
    const flags = prepared.capabilityFlags[bIdx];
    const isPinnedAnchor =
      (flags & CAP_ANCHOR) !== 0 ||
      (prepared.rootAnchorPinned && boneId === prepared.rootBoneId);

    const pose = workingPoses[boneId];
    const isRigidLocked = (flags & CAP_RIGID) !== 0;
    const canStretch =
      !isRigidLocked && ((flags & CAP_STRETCH) !== 0 || (flags & CAP_SQUASH_STRETCH) !== 0);
    const stretch = canStretch
      ? clampNumber(
          sanitizeFiniteNumber(pose?.stretch, 1),
          prepared.minStretch[bIdx],
          prepared.maxStretch[bIdx],
        )
      : 1;
    const effectiveLength = Math.abs(
      prepared.restLength[bIdx] * stretch * prepared.restScaleX[bIdx],
    );

    if (c === 0) {
      maxReach += effectiveLength;
    } else {
      const childIdx = chainIndices[c - 1];
      const attachLength = effectiveLength * prepared.attachRatios[childIdx];
      const childRestOffset = Math.hypot(prepared.restX[childIdx], prepared.restY[childIdx]);
      maxReach += attachLength + childRestOffset;
    }

    if (!isPinnedAnchor) {
      if (jointCode === JOINT_SLIDER) {
        const minS = prepared.minSlide[bIdx];
        const maxS = prepared.maxSlide[bIdx];
        if (!Number.isFinite(minS) || !Number.isFinite(maxS)) {
          hasUnboundedTranslation = true;
        } else {
          maxReach += Math.max(Math.abs(minS), Math.abs(maxS));
        }
      } else if (jointCode === JOINT_FREE) {
        const minTx = prepared.minTx[bIdx];
        const maxTx = prepared.maxTx[bIdx];
        const minTy = prepared.minTy[bIdx];
        const maxTy = prepared.maxTy[bIdx];
        if (
          !Number.isFinite(minTx) ||
          !Number.isFinite(maxTx) ||
          !Number.isFinite(minTy) ||
          !Number.isFinite(maxTy)
        ) {
          hasUnboundedTranslation = true;
        } else {
          const rx = Math.max(Math.abs(minTx), Math.abs(maxTx));
          const ry = Math.max(Math.abs(minTy), Math.abs(maxTy));
          maxReach += Math.hypot(rx, ry);
        }
      }
    }
  }

  return { maxReach, hasUnboundedTranslation };
}

/**
 * Low-allocation 2D Constrained Cyclic Coordinate Descent (CCD) IK solver
 * operating directly over a `PreparedRig` and FOLIO's single-source FK kernel.
 */
export function solvePreparedRigIk(
  prepared: PreparedRig,
  options: RigIkSolveOptions,
): RigIkSolveResult {
  const rigId = prepared.rigRef.id;
  const endEffectorBoneId = options?.endEffectorBoneId ?? '';
  const initialCopy = cloneInitialPosesSafe(options?.initialPoses);

  const rawTargetX = options?.target?.x;
  const rawTargetY = options?.target?.y;
  const targetFinite =
    typeof rawTargetX === 'number' &&
    typeof rawTargetY === 'number' &&
    Number.isFinite(rawTargetX) &&
    Number.isFinite(rawTargetY);
  const targetWithinSafeBounds =
    targetFinite &&
    Math.abs(rawTargetX) <= MAX_SAFE_IK_COORD &&
    Math.abs(rawTargetY) <= MAX_SAFE_IK_COORD;
  const safeTarget = sanitizeSafeTargetForReport(rawTargetX, rawTargetY);

  if (!prepared.valid) {
    return buildInvalidIkResult({
      rigId,
      endEffectorBoneId,
      target: safeTarget,
      poses: initialCopy,
      diagnostic: {
        code: 'invalid-rig',
        severity: 'error',
        message: 'Rig hierarchy is invalid; IK solver aborted safely.',
      },
    });
  }

  if (!targetFinite) {
    return buildInvalidIkResult({
      rigId,
      endEffectorBoneId,
      target: safeTarget,
      poses: initialCopy,
      diagnostic: {
        code: 'invalid-target',
        severity: 'error',
        message: 'IK target contains non-finite coordinates.',
      },
    });
  }

  if (!targetWithinSafeBounds) {
    return buildInvalidIkResult({
      rigId,
      endEffectorBoneId,
      target: safeTarget,
      poses: initialCopy,
      errorPx: MAX_SAFE_IK_COORD,
      diagnostic: {
        code: 'numeric-overflow',
        severity: 'error',
        message: `IK target coordinates exceed the safe numeric bound (±${MAX_SAFE_IK_COORD}px).`,
      },
    });
  }

  const endIdx = prepared.evalIndexByBoneId.get(endEffectorBoneId);
  if (endIdx === undefined) {
    return buildInvalidIkResult({
      rigId,
      endEffectorBoneId,
      target: safeTarget,
      poses: initialCopy,
      diagnostic: {
        code: 'missing-end-effector',
        severity: 'error',
        message: `End effector bone "${endEffectorBoneId}" does not exist in rig "${rigId}".`,
        boneId: endEffectorBoneId || undefined,
      },
    });
  }

  // Build ancestor chain from endEffector up toward root (bounded by optional chainLength).
  const requestedChainLength =
    typeof options.chainLength === 'number' && Number.isFinite(options.chainLength)
      ? Math.max(1, Math.floor(options.chainLength))
      : prepared.boneCount;

  const chainIndices: number[] = [];
  const chainBoneIds: string[] = [];
  let cursor = endIdx;
  while (cursor >= 0 && chainIndices.length < requestedChainLength) {
    chainIndices.push(cursor);
    chainBoneIds.push(prepared.orderedBoneIds[cursor]);
    cursor = prepared.parentEvalIndex[cursor];
  }

  const maxIterations = Math.round(
    clampNumber(
      options.maxIterations ?? DEFAULT_IK_MAX_ITERATIONS,
      MIN_IK_ITERATIONS,
      MAX_IK_ITERATIONS,
    ),
  );
  const tolerancePx = clampNumber(
    options.tolerancePx ?? DEFAULT_IK_TOLERANCE_PX,
    MIN_IK_TOLERANCE_PX,
    MAX_IK_TOLERANCE_PX,
  );
  const damping = clampNumber(
    options.damping ?? DEFAULT_IK_DAMPING,
    MIN_IK_DAMPING,
    MAX_IK_DAMPING,
  );

  // Build private working pose map (never mutating caller's initialPoses).
  const workingPoses: RigPoseMap = { ...initialCopy };
  const chainWorkingPoses: BonePose[] = new Array(chainIndices.length);

  let movableJointCount = 0;
  let hasConstraintBlockInChain = false;

  for (let c = 0; c < chainIndices.length; c += 1) {
    const bIdx = chainIndices[c];
    const boneId = prepared.orderedBoneIds[bIdx];
    const jointCode = prepared.jointCodes[bIdx];
    const flags = prepared.capabilityFlags[bIdx];
    const isPinnedAnchor =
      (flags & CAP_ANCHOR) !== 0 ||
      (prepared.rootAnchorPinned && boneId === prepared.rootBoneId);

    const initialized = resolveInitialChainPose(prepared, bIdx, initialCopy[boneId]);
    chainWorkingPoses[c] = initialized;
    workingPoses[boneId] = initialized;

    if (jointCode === JOINT_FIXED) {
      hasConstraintBlockInChain = true;
    } else if (jointCode === JOINT_SLIDER) {
      if (isPinnedAnchor) {
        hasConstraintBlockInChain = true;
      } else {
        const range = prepared.maxSlide[bIdx] - prepared.minSlide[bIdx];
        if (range > ZERO_CLAMP_EPSILON) {
          movableJointCount += 1;
        } else {
          hasConstraintBlockInChain = true;
        }
      }
      // Slider can only translate along one axis, so off-axis targets are inherently constrained.
      hasConstraintBlockInChain = true;
    } else if (jointCode === JOINT_HINGE) {
      const range = prepared.maxRotDeg[bIdx] - prepared.minRotDeg[bIdx];
      if (range > ZERO_CLAMP_EPSILON) {
        movableJointCount += 1;
      } else {
        hasConstraintBlockInChain = true;
      }
    } else if (jointCode === JOINT_FREE) {
      const rotRange = prepared.maxRotDeg[bIdx] - prepared.minRotDeg[bIdx];
      const txRange = isPinnedAnchor ? 0 : prepared.maxTx[bIdx] - prepared.minTx[bIdx];
      const tyRange = isPinnedAnchor ? 0 : prepared.maxTy[bIdx] - prepared.minTy[bIdx];
      if (rotRange > ZERO_CLAMP_EPSILON || txRange > ZERO_CLAMP_EPSILON || tyRange > ZERO_CLAMP_EPSILON) {
        movableJointCount += 1;
      } else {
        hasConstraintBlockInChain = true;
      }
      if (isPinnedAnchor) {
        hasConstraintBlockInChain = true;
      }
    }
  }

  // Collect all bone indices whose FK outputs are read by this solve (chain + chain-root parent)
  const checkedIndices = chainIndices.slice();
  const topParentForCheck = prepared.parentEvalIndex[chainIndices[chainIndices.length - 1]];
  if (topParentForCheck >= 0) {
    checkedIndices.push(topParentForCheck);
  }

  if (!isPreparedRigWithinSafeBounds(prepared, checkedIndices)) {
    return buildInvalidIkResult({
      rigId,
      endEffectorBoneId,
      target: safeTarget,
      poses: initialCopy,
      chainBoneIds,
      errorPx: MAX_SAFE_IK_COORD,
      diagnostic: {
        code: 'numeric-overflow',
        severity: 'error',
        message: 'Rig coordinates, bone lengths, or scales exceed the safe numeric range for IK.',
        boneId: endEffectorBoneId,
      },
    });
  }

  const scratch = obtainScratchBuffer(prepared.boneCount, options.scratch);
  evaluatePreparedRigFkIntoBuffer(prepared, workingPoses, scratch);

  if (!isScratchValidForIndices(scratch, checkedIndices)) {
    return buildInvalidIkResult({
      rigId,
      endEffectorBoneId,
      target: safeTarget,
      poses: initialCopy,
      chainBoneIds,
      errorPx: MAX_SAFE_IK_COORD,
      diagnostic: {
        code: 'numeric-overflow',
        severity: 'error',
        message: 'Authoritative FK evaluation produced non-finite coordinates before IK solve.',
        boneId: endEffectorBoneId,
      },
    });
  }

  let effX = scratch.tailX[endIdx];
  let effY = scratch.tailY[endIdx];
  const initialError = computeStrictDistance(effX, effY, safeTarget.x, safeTarget.y);
  if (initialError === null) {
    return buildInvalidIkResult({
      rigId,
      endEffectorBoneId,
      target: safeTarget,
      poses: initialCopy,
      chainBoneIds,
      endEffectorPosition: { x: effX, y: effY },
      errorPx: MAX_SAFE_IK_COORD,
      diagnostic: {
        code: 'numeric-overflow',
        severity: 'error',
        message: 'Distance calculation overflowed to a non-finite value before IK solve.',
        boneId: endEffectorBoneId,
      },
    });
  }
  let errorPx = initialError;

  const clampedSet = new Set<string>();
  const diagnostics: RigIkDiagnostic[] = [];
  let iterations = 0;

  if (errorPx <= tolerancePx) {
    return {
      rigId,
      endEffectorBoneId,
      target: safeTarget,
      status: 'reached',
      valid: true,
      poses: workingPoses,
      chainBoneIds,
      endEffectorPosition: { x: effX, y: effY },
      iterations: 0,
      errorPx: normalizeZero(errorPx),
      clampedBoneIds: [],
      diagnostics,
    };
  }

  if (movableJointCount === 0) {
    diagnostics.push({
      code: 'no-movable-joints',
      severity: 'warning',
      message: 'All joints in the active IK chain are fixed or locked with zero range.',
      boneId: endEffectorBoneId,
    });
    return {
      rigId,
      endEffectorBoneId,
      target: safeTarget,
      status: 'constrained',
      valid: true,
      poses: workingPoses,
      chainBoneIds,
      endEffectorPosition: { x: effX, y: effY },
      iterations: 0,
      errorPx: normalizeZero(errorPx),
      clampedBoneIds: [],
      diagnostics,
    };
  }

  // Max per-step rotational swing keeps multi-bone CCD chains smooth without limiting convergence.
  const maxStepDeg = (chainIndices.length <= 2 ? 120 : 75) * damping;
  let stagnantSweeps = 0;

  for (let iter = 0; iter < maxIterations; iter += 1) {
    iterations = iter + 1;
    let sweepMoved = 0;
    const prevErrorPx = errorPx;

    // Classic CCD upward sweep: end effector (c = 0) -> chain root (c = chainLen - 1).
    // Because updating bone `c` only transforms descendants `0..c-1` (including the end effector)
    // by an exact 2D rigid transform in FOLIO's FK model and never alters any ancestor `c+1..N-1`,
    // propagating `(effX, effY)` in O(1) during the upward sweep is mathematically identical to
    // per-bone FK evaluation while reducing complexity from O(I * N^2) to O(I * N).
    for (let c = 0; c < chainIndices.length; c += 1) {
      const bIdx = chainIndices[c];
      const boneId = prepared.orderedBoneIds[bIdx];
      const jointCode = prepared.jointCodes[bIdx];
      if (jointCode === JOINT_FIXED) continue;

      const flags = prepared.capabilityFlags[bIdx];
      const isPinnedAnchor =
        (flags & CAP_ANCHOR) !== 0 ||
        (prepared.rootAnchorPinned && boneId === prepared.rootBoneId);
      const pose = chainWorkingPoses[c];

      // 1) Rotational pass for HINGE and FREE joints
      if (jointCode === JOINT_HINGE || jointCode === JOINT_FREE) {
        const pivotX = scratch.headX[bIdx];
        const pivotY = scratch.headY[bIdx];
        const vEffX = effX - pivotX;
        const vEffY = effY - pivotY;
        const vTgtX = safeTarget.x - pivotX;
        const vTgtY = safeTarget.y - pivotY;
        const effLenSq = vEffX * vEffX + vEffY * vEffY;
        const tgtLenSq = vTgtX * vTgtX + vTgtY * vTgtY;

        if (effLenSq > MIN_VECTOR_LEN_SQ && tgtLenSq > MIN_VECTOR_LEN_SQ) {
          const cross = vEffX * vTgtY - vEffY * vTgtX;
          const dot = vEffX * vTgtX + vEffY * vTgtY;
          let rawDeltaDeg = normalizeDeltaDeg(Math.atan2(cross, dot) * RAD_TO_DEG);
          const curRot = sanitizeFiniteNumber(pose.rotationDeg, 0);
          const minRot = prepared.minRotDeg[bIdx];
          const maxRot = prepared.maxRotDeg[bIdx];
          if (Math.abs(rawDeltaDeg) >= 179.5) {
            if (rawDeltaDeg > 0 && curRot >= maxRot - ZERO_CLAMP_EPSILON && minRot < curRot - ZERO_CLAMP_EPSILON) {
              rawDeltaDeg = -180;
            } else if (rawDeltaDeg < 0 && curRot <= minRot + ZERO_CLAMP_EPSILON && maxRot > curRot + ZERO_CLAMP_EPSILON) {
              rawDeltaDeg = 180;
            }
          }
          const dampedDelta = clampNumber(rawDeltaDeg * damping, -maxStepDeg, maxStepDeg);

          if (Math.abs(dampedDelta) > 1e-7) {
            const candidate = curRot + dampedDelta;
            let nextRot = clampNumber(candidate, minRot, maxRot);

            if (candidate < minRot - ZERO_CLAMP_EPSILON || candidate > maxRot + ZERO_CLAMP_EPSILON) {
              clampedSet.add(boneId);
            } else if (!Number.isFinite(minRot) && !Number.isFinite(maxRot)) {
              // Keep unbounded rotations canonical within (-180, 180]
              nextRot = normalizeDeltaDeg(nextRot);
            }

            nextRot = normalizeZero(nextRot);
            const appliedDeltaDeg = nextRot - curRot;
            const rotDiff = Math.abs(appliedDeltaDeg);
            if (rotDiff > 1e-7) {
              pose.rotationDeg = nextRot;
              sweepMoved += rotDiff;

              // Exact rigid 2D rotation of end effector around this bone's head pivot
              const dRad = appliedDeltaDeg * DEG_TO_RAD;
              const dCos = Math.cos(dRad);
              const dSin = Math.sin(dRad);
              effX = pivotX + vEffX * dCos - vEffY * dSin;
              effY = pivotY + vEffX * dSin + vEffY * dCos;
              const nextErr = computeStrictDistance(effX, effY, safeTarget.x, safeTarget.y);
              if (nextErr === null) {
                return buildInvalidIkResult({
                  rigId,
                  endEffectorBoneId,
                  target: safeTarget,
                  poses: initialCopy,
                  chainBoneIds,
                  iterations,
                  errorPx: MAX_SAFE_IK_COORD,
                  diagnostic: {
                    code: 'numeric-overflow',
                    severity: 'error',
                    message: 'Numeric overflow during IK rotational step.',
                    boneId,
                  },
                });
              }
              errorPx = nextErr;
              if (errorPx <= tolerancePx) {
                break;
              }
            }
          }
        }
      }

      // 2) Translational pass for SLIDER and FREE joints (blocked when pinned anchor)
      if (jointCode === JOINT_SLIDER) {
        if (isPinnedAnchor) {
          pose.slide = 0;
          if (errorPx > tolerancePx) {
            clampedSet.add(boneId);
          }
        } else {
          const pIdx = prepared.parentEvalIndex[bIdx];
          const parentFrameRotDeg =
            pIdx < 0 ? prepared.rootAnchorRotDeg : scratch.worldRot[pIdx];
          const rad = parentFrameRotDeg * DEG_TO_RAD;
          const pCos = Math.cos(rad);
          const pSin = Math.sin(rad);
          const ax = prepared.sliderAxisX[bIdx];
          const ay = prepared.sliderAxisY[bIdx];
          const worldAxisX = ax * pCos - ay * pSin;
          const worldAxisY = ax * pSin + ay * pCos;

          const resX = safeTarget.x - effX;
          const resY = safeTarget.y - effY;
          const projectedDelta = (resX * worldAxisX + resY * worldAxisY) * damping;
          if (Number.isFinite(projectedDelta) && Math.abs(projectedDelta) > 1e-7) {
            const curSlide = sanitizeFiniteNumber(pose.slide, 0);
            const minS = prepared.minSlide[bIdx];
            const maxS = prepared.maxSlide[bIdx];
            const candidate = curSlide + projectedDelta;
            const nextSlide = normalizeZero(clampNumber(candidate, minS, maxS));
            if (candidate < minS - ZERO_CLAMP_EPSILON || candidate > maxS + ZERO_CLAMP_EPSILON) {
              clampedSet.add(boneId);
            }
            const appliedSlideDelta = nextSlide - curSlide;
            const slideDiff = Math.abs(appliedSlideDelta);
            if (slideDiff > 1e-7) {
              pose.slide = nextSlide;
              sweepMoved += slideDiff;

              // Exact rigid 2D translation along world slider axis
              effX += worldAxisX * appliedSlideDelta;
              effY += worldAxisY * appliedSlideDelta;
              const nextErr = computeStrictDistance(effX, effY, safeTarget.x, safeTarget.y);
              if (nextErr === null) {
                return buildInvalidIkResult({
                  rigId,
                  endEffectorBoneId,
                  target: safeTarget,
                  poses: initialCopy,
                  chainBoneIds,
                  iterations,
                  errorPx: MAX_SAFE_IK_COORD,
                  diagnostic: {
                    code: 'numeric-overflow',
                    severity: 'error',
                    message: 'Numeric overflow during IK slider step.',
                    boneId,
                  },
                });
              }
              errorPx = nextErr;
              if (errorPx <= tolerancePx) {
                break;
              }
            }
          }
        }
      } else if (jointCode === JOINT_FREE) {
        if (isPinnedAnchor) {
          pose.translateX = 0;
          pose.translateY = 0;
          if (errorPx > tolerancePx) {
            clampedSet.add(boneId);
          }
        } else {
          const pIdx = prepared.parentEvalIndex[bIdx];
          const parentFrameRotDeg =
            pIdx < 0 ? prepared.rootAnchorRotDeg : scratch.worldRot[pIdx];
          const rad = parentFrameRotDeg * DEG_TO_RAD;
          const pCos = Math.cos(rad);
          const pSin = Math.sin(rad);

          const resX = safeTarget.x - effX;
          const resY = safeTarget.y - effY;
          // Transform world residual into parent frame (inverse rotation)
          const localDx = (resX * pCos + resY * pSin) * damping;
          const localDy = (-resX * pSin + resY * pCos) * damping;

          if (!Number.isFinite(localDx) || !Number.isFinite(localDy)) {
            return buildInvalidIkResult({
              rigId,
              endEffectorBoneId,
              target: safeTarget,
              poses: initialCopy,
              chainBoneIds,
              iterations,
              errorPx: MAX_SAFE_IK_COORD,
              diagnostic: {
                code: 'numeric-overflow',
                severity: 'error',
                message: 'Numeric overflow during IK free-joint translation step.',
                boneId,
              },
            });
          }

          const curTx = sanitizeFiniteNumber(pose.translateX, 0);
          const curTy = sanitizeFiniteNumber(pose.translateY, 0);
          const candTx = curTx + localDx;
          const candTy = curTy + localDy;
          const minTx = prepared.minTx[bIdx];
          const maxTx = prepared.maxTx[bIdx];
          const minTy = prepared.minTy[bIdx];
          const maxTy = prepared.maxTy[bIdx];
          const nextTx = normalizeZero(clampNumber(candTx, minTx, maxTx));
          const nextTy = normalizeZero(clampNumber(candTy, minTy, maxTy));

          if (
            candTx < minTx - ZERO_CLAMP_EPSILON ||
            candTx > maxTx + ZERO_CLAMP_EPSILON ||
            candTy < minTy - ZERO_CLAMP_EPSILON ||
            candTy > maxTy + ZERO_CLAMP_EPSILON
          ) {
            clampedSet.add(boneId);
          }

          const appliedDx = nextTx - curTx;
          const appliedDy = nextTy - curTy;
          const moveDiff = Math.abs(appliedDx) + Math.abs(appliedDy);
          if (moveDiff > 1e-7) {
            pose.translateX = nextTx;
            pose.translateY = nextTy;
            sweepMoved += moveDiff;

            // Exact rigid 2D translation in parent frame projected to world space
            effX += appliedDx * pCos - appliedDy * pSin;
            effY += appliedDx * pSin + appliedDy * pCos;
            const nextErr = computeStrictDistance(effX, effY, safeTarget.x, safeTarget.y);
            if (nextErr === null) {
              return buildInvalidIkResult({
                rigId,
                endEffectorBoneId,
                target: safeTarget,
                poses: initialCopy,
                chainBoneIds,
                iterations,
                errorPx: MAX_SAFE_IK_COORD,
                diagnostic: {
                  code: 'numeric-overflow',
                  severity: 'error',
                  message: 'Numeric overflow during IK free-joint propagation.',
                  boneId,
                },
              });
            }
            errorPx = nextErr;
            if (errorPx <= tolerancePx) {
              break;
            }
          }
        }
      }
    }

    if (errorPx <= tolerancePx) {
      break;
    }

    // Re-sync authoritative FK world pivots & rotations once per iteration for next sweep.
    if (sweepMoved > 0 && iter + 1 < maxIterations) {
      evaluatePreparedRigFkIntoBuffer(prepared, workingPoses, scratch);
      if (!isScratchValidForIndices(scratch, checkedIndices)) {
        return buildInvalidIkResult({
          rigId,
          endEffectorBoneId,
          target: safeTarget,
          poses: initialCopy,
          chainBoneIds,
          iterations,
          errorPx: MAX_SAFE_IK_COORD,
          diagnostic: {
            code: 'numeric-overflow',
            severity: 'error',
            message: 'Authoritative FK evaluation produced non-finite values during IK iteration.',
            boneId: endEffectorBoneId,
          },
        });
      }
      effX = scratch.tailX[endIdx];
      effY = scratch.tailY[endIdx];
      const syncErr = computeStrictDistance(effX, effY, safeTarget.x, safeTarget.y);
      if (syncErr === null) {
        return buildInvalidIkResult({
          rigId,
          endEffectorBoneId,
          target: safeTarget,
          poses: initialCopy,
          chainBoneIds,
          iterations,
          errorPx: MAX_SAFE_IK_COORD,
          diagnostic: {
            code: 'numeric-overflow',
            severity: 'error',
            message: 'Distance calculation overflowed during IK iteration.',
            boneId: endEffectorBoneId,
          },
        });
      }
      errorPx = syncErr;
      if (errorPx <= tolerancePx) {
        break;
      }
    }

    const improvement = prevErrorPx - errorPx;
    if (sweepMoved < STAGNATION_EPSILON && Math.abs(improvement) < STAGNATION_EPSILON) {
      stagnantSweeps += 1;
      if (stagnantSweeps >= 2) {
        break;
      }
    } else {
      stagnantSweeps = 0;
    }
  }

  // Final authoritative FK pass guarantees endEffectorPosition & errorPx match exact FK output.
  evaluatePreparedRigFkIntoBuffer(prepared, workingPoses, scratch);
  if (!isScratchValidForIndices(scratch, checkedIndices)) {
    return buildInvalidIkResult({
      rigId,
      endEffectorBoneId,
      target: safeTarget,
      poses: initialCopy,
      chainBoneIds,
      iterations,
      errorPx: MAX_SAFE_IK_COORD,
      diagnostic: {
        code: 'numeric-overflow',
        severity: 'error',
        message: 'Final authoritative FK evaluation produced non-finite values.',
        boneId: endEffectorBoneId,
      },
    });
  }

  effX = scratch.tailX[endIdx];
  effY = scratch.tailY[endIdx];
  const finalError = computeStrictDistance(effX, effY, safeTarget.x, safeTarget.y);
  if (finalError === null) {
    return buildInvalidIkResult({
      rigId,
      endEffectorBoneId,
      target: safeTarget,
      poses: initialCopy,
      chainBoneIds,
      endEffectorPosition: { x: effX, y: effY },
      iterations,
      errorPx: MAX_SAFE_IK_COORD,
      diagnostic: {
        code: 'numeric-overflow',
        severity: 'error',
        message: 'Final IK error distance overflowed to a non-finite value.',
        boneId: endEffectorBoneId,
      },
    });
  }
  errorPx = finalError;

  const clampedBoneIds = Array.from(clampedSet);
  let status: RigIkStatus;

  if (errorPx <= tolerancePx) {
    status = 'reached';
  } else {
    const topIdx = chainIndices[chainIndices.length - 1];
    // Compute geometric distance from the chain's base pivot (before top bone's own translation).
    const topParentIdx = prepared.parentEvalIndex[topIdx];
    let baseX: number;
    let baseY: number;
    if (topParentIdx < 0) {
      const rRad = prepared.rootAnchorRotDeg * DEG_TO_RAD;
      const rCos = Math.cos(rRad);
      const rSin = Math.sin(rRad);
      baseX =
        prepared.rootAnchorX +
        prepared.restX[topIdx] * rCos -
        prepared.restY[topIdx] * rSin;
      baseY =
        prepared.rootAnchorY +
        prepared.restX[topIdx] * rSin +
        prepared.restY[topIdx] * rCos;
    } else {
      const pAttachLocal = prepared.restLength[topParentIdx] * prepared.attachRatios[topIdx];
      const pAttachX = scratch.worldA[topParentIdx] * pAttachLocal + scratch.worldTx[topParentIdx];
      const pAttachY = scratch.worldB[topParentIdx] * pAttachLocal + scratch.worldTy[topParentIdx];
      const pRad = scratch.worldRot[topParentIdx] * DEG_TO_RAD;
      const pCos = Math.cos(pRad);
      const pSin = Math.sin(pRad);
      baseX = pAttachX + prepared.restX[topIdx] * pCos - prepared.restY[topIdx] * pSin;
      baseY = pAttachY + prepared.restX[topIdx] * pSin + prepared.restY[topIdx] * pCos;
    }

    const distFromBase = Math.hypot(safeTarget.x - baseX, safeTarget.y - baseY);
    const { maxReach, hasUnboundedTranslation } = estimateChainReachBudget(
      prepared,
      chainIndices,
      workingPoses,
    );

    if (!hasUnboundedTranslation && distFromBase > maxReach + tolerancePx) {
      status = 'unreachable';
      diagnostics.push({
        code: 'target-unreachable',
        severity: 'info',
        message: `Target is outside chain reach (${errorPx.toFixed(1)}px residual).`,
        boneId: endEffectorBoneId,
      });
    } else if (clampedBoneIds.length > 0 || hasConstraintBlockInChain) {
      status = 'constrained';
      diagnostics.push({
        code: 'joint-limit-clamped',
        severity: 'info',
        message: `IK solution clamped by joint constraints (${errorPx.toFixed(1)}px residual).`,
        boneId: clampedBoneIds[0] ?? endEffectorBoneId,
      });
    } else {
      status = 'unreachable';
      diagnostics.push({
        code: iterations >= maxIterations ? 'max-iterations-reached' : 'target-unreachable',
        severity: 'info',
        message: `Target could not be reached within ${iterations} iterations (${errorPx.toFixed(1)}px residual).`,
        boneId: endEffectorBoneId,
      });
    }
  }

  return {
    rigId,
    endEffectorBoneId,
    target: safeTarget,
    status,
    valid: true,
    poses: workingPoses,
    chainBoneIds,
    endEffectorPosition: { x: effX, y: effY },
    iterations,
    errorPx: normalizeZero(errorPx),
    clampedBoneIds,
    diagnostics,
  };
}

/**
 * Pure, deterministic 2D Constrained CCD Inverse Kinematics solver for a FOLIO Rig.
 *
 * Uses FOLIO's cached `PreparedRig` and `evaluatePreparedRigFkIntoBuffer` as the
 * single source of truth for transforms and joint limits. Never mutates `rig` or
 * `options.initialPoses`.
 */
export function solveRigIk(
  rig: RigDefinition | null | undefined,
  options: RigIkSolveOptions,
): RigIkSolveResult {
  if (!rig || !Array.isArray(rig.bones) || rig.bones.length === 0) {
    const safeTarget = sanitizeSafeTargetForReport(options?.target?.x, options?.target?.y);
    return buildInvalidIkResult({
      rigId: rig?.id ?? '',
      endEffectorBoneId: options?.endEffectorBoneId ?? '',
      target: safeTarget,
      poses: cloneInitialPosesSafe(options?.initialPoses),
      diagnostic: {
        code: 'invalid-rig',
        severity: 'error',
        message: 'Rig is missing or contains no bones.',
      },
    });
  }

  const prepared = getPreparedRig(rig);
  return solvePreparedRigIk(prepared, options);
}
