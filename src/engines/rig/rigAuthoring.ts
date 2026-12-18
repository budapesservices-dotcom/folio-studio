import type {
  BoneBehaviorCapabilities,
  BoneElasticSpringSettings,
  BoneBinding,
  BoneJointConfig,
  BoneJointLimits,
  BoneJointType,
  BonePose,
  BoneRestPose,
  DesignNode,
  DocumentRigPoseInput,
  RigBone,
  RigDefinition,
  RigPoseMap,
  RigRootAnchorConfig,
} from '../../core/document/types';
import {
  type Affine2DMatrix,
  type Point2D,
  DEG_TO_RAD,
  IDENTITY_AFFINE,
  RAD_TO_DEG,
  applyAffineToPoint,
  composeTrsAffine,
  invertAffine,
  normalizeAngleDeg,
  roundRigNum,
  sanitizeFinite,
} from './affine2d';
import {
  type EvaluatedBoneState,
  type RigEvaluationResult,
  createRigidBoneBinding,
  evaluateRigFk,
} from './fkEvaluator';
import { DEFAULT_MAX_STRETCH, DEFAULT_MIN_STRETCH, validateRigHierarchy } from './preparedRig';
import { removeBonesFromPathSkinBindings } from '../../core/document/pathSkinning';

export const MIN_BONE_LENGTH_PX = 4;
export const DEFAULT_BONE_LENGTH_PX = 80;

let rigAuthoringSequence = 1;

export function generateRigId(prefix: 'rig' | 'bone' | 'bind' = 'rig', existingIds?: ReadonlySet<string>): string {
  const rand = globalThis.crypto?.randomUUID?.()?.slice(0, 8);
  let candidate = `${prefix}-${rand ?? `${Date.now().toString(36)}-${rigAuthoringSequence++}`}`;
  while (existingIds?.has(candidate)) {
    candidate = `${prefix}-${Date.now().toString(36)}-${rigAuthoringSequence++}`;
  }
  return candidate;
}

/**
 * Returns default joint configuration with sensible limits appropriate for the
 * selected `BoneJointType`, stripping irrelevant fields from other joint types.
 */
export function buildDefaultJointConfig(type: BoneJointType, previous?: BoneJointConfig): BoneJointConfig {
  const prevLimits = previous?.limits;
  const stretchLimits: Partial<BoneJointLimits> = {};
  if (typeof prevLimits?.minStretch === 'number' && Number.isFinite(prevLimits.minStretch)) {
    stretchLimits.minStretch = prevLimits.minStretch;
  }
  if (typeof prevLimits?.maxStretch === 'number' && Number.isFinite(prevLimits.maxStretch)) {
    stretchLimits.maxStretch = prevLimits.maxStretch;
  }

  switch (type) {
    case 'fixed':
      return Object.keys(stretchLimits).length > 0
        ? { type: 'fixed', limits: { ...stretchLimits } }
        : { type: 'fixed' };

    case 'hinge':
      return {
        type: 'hinge',
        limits: {
          minRotationDeg: sanitizeFinite(prevLimits?.minRotationDeg, -135),
          maxRotationDeg: sanitizeFinite(prevLimits?.maxRotationDeg, 135),
          ...stretchLimits,
        },
      };

    case 'slider': {
      const axisX = sanitizeFinite(previous?.sliderAxis?.x, 1);
      const axisY = sanitizeFinite(previous?.sliderAxis?.y, 0);
      const axisLen = Math.hypot(axisX, axisY);
      return {
        type: 'slider',
        sliderAxis: axisLen > 1e-6 ? { x: roundRigNum(axisX / axisLen), y: roundRigNum(axisY / axisLen) } : { x: 1, y: 0 },
        limits: {
          minTranslate: sanitizeFinite(prevLimits?.minTranslate, -60),
          maxTranslate: sanitizeFinite(prevLimits?.maxTranslate, 60),
          ...stretchLimits,
        },
      };
    }

    case 'free':
      return {
        type: 'free',
        limits: {
          minRotationDeg: sanitizeFinite(prevLimits?.minRotationDeg, -180),
          maxRotationDeg: sanitizeFinite(prevLimits?.maxRotationDeg, 180),
          minTranslateX: sanitizeFinite(prevLimits?.minTranslateX ?? prevLimits?.minTranslate, -120),
          maxTranslateX: sanitizeFinite(prevLimits?.maxTranslateX ?? prevLimits?.maxTranslate, 120),
          minTranslateY: sanitizeFinite(prevLimits?.minTranslateY ?? prevLimits?.minTranslate, -120),
          maxTranslateY: sanitizeFinite(prevLimits?.maxTranslateY ?? prevLimits?.maxTranslate, 120),
          ...stretchLimits,
        },
      };
  }
}

/**
 * Sanitizes editable capabilities. Spring is active in the secondary-motion
 * runtime; segmentedChain remains intentionally non-authorable until its solver exists.
 * Partial spring settings merge with prior values so a single-field inspector edit
 * cannot erase the remaining per-bone tuning.
 */
export function sanitizeActiveBoneCapabilities(
  input: Partial<BoneBehaviorCapabilities>,
  previous?: BoneBehaviorCapabilities,
): BoneBehaviorCapabilities {
  const next: {
    anchor?: boolean;
    rigid?: boolean;
    stretch?: boolean;
    squashStretch?: boolean;
    elasticSpring?: boolean;
    elasticSpringSettings?: BoneElasticSpringSettings;
  } = {};

  const anchor = input.anchor !== undefined ? Boolean(input.anchor) : Boolean(previous?.anchor);
  let rigid = input.rigid !== undefined ? Boolean(input.rigid) : Boolean(previous?.rigid);
  let stretch = input.stretch !== undefined ? Boolean(input.stretch) : Boolean(previous?.stretch);
  let squashStretch = input.squashStretch !== undefined ? Boolean(input.squashStretch) : Boolean(previous?.squashStretch);
  const elasticSpring = input.elasticSpring !== undefined
    ? Boolean(input.elasticSpring)
    : Boolean(previous?.elasticSpring);

  if (input.squashStretch === true) {
    squashStretch = true;
    stretch = true;
    rigid = false;
  } else if (input.stretch === true) {
    stretch = true;
    rigid = false;
  } else if (input.rigid === true) {
    rigid = true;
    stretch = false;
    squashStretch = false;
  }

  if (anchor) next.anchor = true;
  if (rigid) next.rigid = true;
  if (stretch) next.stretch = true;
  if (squashStretch) next.squashStretch = true;
  if (elasticSpring) next.elasticSpring = true;

  const rawSettings = {
    ...previous?.elasticSpringSettings,
    ...input.elasticSpringSettings,
  };
  const settings: {
    mass?: number;
    stiffness?: number;
    damping?: number;
    gravityX?: number;
    gravityY?: number;
    rotation?: boolean;
    translation?: boolean;
    maxTranslationOffsetPx?: number;
    maxRotationOffsetDeg?: number;
  } = {};
  const numericSettings = settings as unknown as Record<string, number | boolean>;
  const boundedNumber = (
    key: keyof BoneElasticSpringSettings,
    min: number,
    max: number,
  ) => {
    const value = rawSettings[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      numericSettings[key] = Math.min(max, Math.max(min, value));
    }
  };
  boundedNumber('mass', 0.01, 100);
  boundedNumber('stiffness', 0, 5000);
  boundedNumber('damping', 0, 500);
  boundedNumber('gravityX', -2000, 2000);
  boundedNumber('gravityY', -2000, 2000);
  boundedNumber('maxTranslationOffsetPx', 0.1, 10000);
  boundedNumber('maxRotationOffsetDeg', 0.1, 1440);
  if (typeof rawSettings.rotation === 'boolean') settings.rotation = rawSettings.rotation;
  if (typeof rawSettings.translation === 'boolean') settings.translation = rawSettings.translation;
  if (Object.keys(settings).length > 0) next.elasticSpringSettings = settings;

  return next;
}

/**
 * Computes the world-space attachment frame for a bone's parent (the exact frame
 * in which the bone's `restPose.x`, `restPose.y`, and `restPose.rotationDeg` live).
 */
export function getParentRestAttachmentFrame(
  rig: RigDefinition,
  parentBoneId: string | null,
  attachRatio = 1,
  restEval?: RigEvaluationResult,
): { origin: Point2D; rotationDeg: number; matrix: Affine2DMatrix } {
  const evaluated = restEval ?? evaluateRigFk(rig, undefined);
  if (parentBoneId && evaluated.bonesById[parentBoneId]) {
    const parentBone = rig.bones.find((b) => b.id === parentBoneId);
    const parentState = evaluated.bonesById[parentBoneId];
    const ratio = Math.min(1, Math.max(0, sanitizeFinite(attachRatio, 1)));
    const parentRestLen = parentBone ? Math.max(MIN_BONE_LENGTH_PX, sanitizeFinite(parentBone.restPose.length, DEFAULT_BONE_LENGTH_PX)) : parentState.effectiveLength;
    const origin = applyAffineToPoint(parentState.worldMatrix, parentRestLen * ratio, 0);
    const rotationDeg = normalizeAngleDeg(parentState.worldRotationDeg);
    return {
      origin,
      rotationDeg,
      matrix: composeTrsAffine(origin.x, origin.y, rotationDeg, 1, 1),
    };
  }
  const ax = sanitizeFinite(rig.rootAnchor.x, 0);
  const ay = sanitizeFinite(rig.rootAnchor.y, 0);
  const aRot = normalizeAngleDeg(sanitizeFinite(rig.rootAnchor.rotationDeg, 0));
  return {
    origin: { x: ax, y: ay },
    rotationDeg: aRot,
    matrix: composeTrsAffine(ax, ay, aRot, 1, 1),
  };
}

/**
 * Creates a brand-new valid `RigDefinition` from a drag gesture on Canvas
 * (or default coordinates when invoked via `+ New Rig`).
 */
export function createRigFromDrag(
  start: Point2D,
  end: Point2D,
  options: {
    rigId?: string;
    name?: string;
    rootBoneId?: string;
    rootBoneName?: string;
    jointType?: BoneJointType;
    existingRigIds?: ReadonlySet<string>;
    now?: string;
  } = {},
): { rig: RigDefinition; rootBoneId: string } {
  const sx = roundRigNum(sanitizeFinite(start.x, 200));
  const sy = roundRigNum(sanitizeFinite(start.y, 160));
  const dx = sanitizeFinite(end.x, sx + DEFAULT_BONE_LENGTH_PX) - sx;
  const dy = sanitizeFinite(end.y, sy) - sy;
  const dist = Math.hypot(dx, dy);
  const length = roundRigNum(Math.max(MIN_BONE_LENGTH_PX, dist >= 6 ? dist : DEFAULT_BONE_LENGTH_PX));
  const rotationDeg = dist >= 6 ? roundRigNum(normalizeAngleDeg(Math.atan2(dy, dx) * RAD_TO_DEG)) : 0;

  const rigId = options.rigId ?? generateRigId('rig', options.existingRigIds);
  const rootBoneId = options.rootBoneId ?? generateRigId('bone');
  const now = options.now ?? new Date().toISOString();
  const jointType = options.jointType ?? 'hinge';

  const rootBone: RigBone = {
    id: rootBoneId,
    name: options.rootBoneName ?? 'Root Bone',
    parentBoneId: null,
    restPose: {
      x: 0,
      y: 0,
      rotationDeg,
      length,
      scaleX: 1,
      scaleY: 1,
    },
    joint: buildDefaultJointConfig(jointType),
    capabilities: { anchor: true, rigid: true },
  };

  const rig: RigDefinition = {
    id: rigId,
    name: options.name ?? 'Rig 1',
    schemaVersion: 1,
    rootBoneId,
    rootAnchor: {
      x: sx,
      y: sy,
      rotationDeg: 0,
      pinned: true,
    },
    bones: [rootBone],
    bindings: [],
    createdAt: now,
    updatedAt: now,
  };

  return { rig, rootBoneId };
}

/**
 * Adds a new child or branch bone to an existing `RigDefinition` from a Canvas drag.
 * Converts world coordinates into the parent's local rest attachment frame so the
 * bone appears at the exact dragged location with zero drift.
 */
export function addBoneToRigFromDrag(
  rig: RigDefinition,
  start: Point2D,
  end: Point2D,
  options: {
    parentBoneId: string | null;
    attachRatio?: number;
    boneId?: string;
    name?: string;
    jointType?: BoneJointType;
    now?: string;
  },
): { rig: RigDefinition; boneId: string } {
  const existingBoneIds = new Set(rig.bones.map((b) => b.id));
  const resolvedParentId =
    options.parentBoneId && existingBoneIds.has(options.parentBoneId)
      ? options.parentBoneId
      : rig.rootBoneId;
  const attachRatio = Math.min(1, Math.max(0, sanitizeFinite(options.attachRatio, 1)));

  const parentFrame = getParentRestAttachmentFrame(rig, resolvedParentId, attachRatio);
  const invParent = invertAffine(parentFrame.matrix) ?? IDENTITY_AFFINE;
  const localHead = applyAffineToPoint(invParent, sanitizeFinite(start.x, parentFrame.origin.x), sanitizeFinite(start.y, parentFrame.origin.y));

  const worldDx = sanitizeFinite(end.x, start.x + DEFAULT_BONE_LENGTH_PX) - sanitizeFinite(start.x, 0);
  const worldDy = sanitizeFinite(end.y, start.y) - sanitizeFinite(start.y, 0);
  const dist = Math.hypot(worldDx, worldDy);
  const length = roundRigNum(Math.max(MIN_BONE_LENGTH_PX, dist >= 6 ? dist : DEFAULT_BONE_LENGTH_PX));
  const worldAngleDeg = dist >= 6 ? Math.atan2(worldDy, worldDx) * RAD_TO_DEG : parentFrame.rotationDeg;
  const localRotDeg = roundRigNum(normalizeAngleDeg(worldAngleDeg - parentFrame.rotationDeg));

  const boneId = options.boneId && !existingBoneIds.has(options.boneId)
    ? options.boneId
    : generateRigId('bone', existingBoneIds);
  const nextIndex = rig.bones.length + 1;
  const now = options.now ?? new Date().toISOString();

  // Snap nearly-zero local head offsets (within 3px of parent tail) cleanly to (0, 0)
  const snappedX = Math.abs(localHead.x) < 3 ? 0 : roundRigNum(localHead.x);
  const snappedY = Math.abs(localHead.y) < 3 ? 0 : roundRigNum(localHead.y);

  const newBone: RigBone = {
    id: boneId,
    name: options.name ?? `Bone ${nextIndex}`,
    parentBoneId: resolvedParentId,
    attachRatio,
    restPose: {
      x: snappedX,
      y: snappedY,
      rotationDeg: localRotDeg,
      length,
      scaleX: 1,
      scaleY: 1,
    },
    joint: buildDefaultJointConfig(options.jointType ?? 'hinge'),
    capabilities: { rigid: true },
  };

  return {
    rig: {
      ...rig,
      bones: [...rig.bones, newBone],
      updatedAt: now,
    },
    boneId,
  };
}

/**
 * Adds a child or sibling bone via Hierarchy panel actions (without requiring a drag).
 */
export function addBoneToHierarchy(
  rig: RigDefinition,
  referenceBoneId: string | null,
  relation: 'child' | 'sibling',
  options: { name?: string; jointType?: BoneJointType; length?: number; now?: string } = {},
): { rig: RigDefinition; boneId: string } {
  const refBone = referenceBoneId ? rig.bones.find((b) => b.id === referenceBoneId) : rig.bones.find((b) => b.id === rig.rootBoneId);
  const parentBoneId =
    relation === 'sibling' && refBone && refBone.parentBoneId !== null
      ? refBone.parentBoneId
      : (refBone?.id ?? rig.rootBoneId);

  const restEval = evaluateRigFk(rig, undefined);
  const parentFrame = getParentRestAttachmentFrame(rig, parentBoneId, 1, restEval);
  const length = Math.max(MIN_BONE_LENGTH_PX, sanitizeFinite(options.length, 64));

  // Offset sibling slightly in angle so it is immediately visible on Canvas
  const existingChildren = rig.bones.filter((b) => b.parentBoneId === parentBoneId);
  const angleOffsetDeg = relation === 'sibling' || existingChildren.length > 0 ? 25 * existingChildren.length : 0;
  const worldAngleRad = (parentFrame.rotationDeg + angleOffsetDeg) * DEG_TO_RAD;
  const end: Point2D = {
    x: parentFrame.origin.x + Math.cos(worldAngleRad) * length,
    y: parentFrame.origin.y + Math.sin(worldAngleRad) * length,
  };

  return addBoneToRigFromDrag(rig, parentFrame.origin, end, {
    parentBoneId,
    attachRatio: 1,
    name: options.name,
    jointType: options.jointType,
    now: options.now,
  });
}

/**
 * Updates a bone's rest length and rotation from dragging its tail endpoint handle in world coordinates.
 */
export function updateBoneFromEndpointDrag(
  rig: RigDefinition,
  boneId: string,
  worldTail: Point2D,
  now = new Date().toISOString(),
): RigDefinition {
  const target = rig.bones.find((b) => b.id === boneId);
  if (!target) return rig;

  const restEval = evaluateRigFk(rig, undefined);
  const boneState = restEval.bonesById[boneId];
  if (!boneState) return rig;

  const parentFrame = getParentRestAttachmentFrame(rig, target.parentBoneId, target.attachRatio ?? 1, restEval);
  const dx = sanitizeFinite(worldTail.x, boneState.tailX) - boneState.headX;
  const dy = sanitizeFinite(worldTail.y, boneState.tailY) - boneState.headY;
  const nextLength = roundRigNum(Math.max(MIN_BONE_LENGTH_PX, Math.hypot(dx, dy)));
  const nextWorldAngleDeg = Math.atan2(dy, dx) * RAD_TO_DEG;
  const nextLocalRotDeg = roundRigNum(normalizeAngleDeg(nextWorldAngleDeg - parentFrame.rotationDeg));

  return {
    ...rig,
    bones: rig.bones.map((bone) =>
      bone.id === boneId
        ? {
            ...bone,
            restPose: {
              ...bone.restPose,
              length: nextLength,
              rotationDeg: nextLocalRotDeg,
            },
          }
        : bone,
    ),
    updatedAt: now,
  };
}

/**
 * Updates a bone's rest rotation ONLY (preserving rest length) from dragging its rotation handle.
 */
export function updateBoneFromRotationDrag(
  rig: RigDefinition,
  boneId: string,
  worldPointer: Point2D,
  now = new Date().toISOString(),
): RigDefinition {
  const target = rig.bones.find((b) => b.id === boneId);
  if (!target) return rig;

  const restEval = evaluateRigFk(rig, undefined);
  const boneState = restEval.bonesById[boneId];
  if (!boneState) return rig;

  const parentFrame = getParentRestAttachmentFrame(rig, target.parentBoneId, target.attachRatio ?? 1, restEval);
  const dx = sanitizeFinite(worldPointer.x, boneState.tailX) - boneState.headX;
  const dy = sanitizeFinite(worldPointer.y, boneState.tailY) - boneState.headY;
  if (Math.hypot(dx, dy) < 1e-3) return rig;

  const nextWorldAngleDeg = Math.atan2(dy, dx) * RAD_TO_DEG;
  const nextLocalRotDeg = roundRigNum(normalizeAngleDeg(nextWorldAngleDeg - parentFrame.rotationDeg));

  return {
    ...rig,
    bones: rig.bones.map((bone) =>
      bone.id === boneId
        ? {
            ...bone,
            restPose: {
              ...bone.restPose,
              rotationDeg: nextLocalRotDeg,
            },
          }
        : bone,
    ),
    updatedAt: now,
  };
}

/**
 * Updates a bone's rest head position from dragging its head handle in world coordinates.
 * For the root bone, moves `rootAnchor.x / y` directly; for child bones, updates `restPose.x / y`
 * in the parent's local rest attachment frame.
 */
export function updateBoneFromHeadDrag(
  rig: RigDefinition,
  boneId: string,
  worldHead: Point2D,
  now = new Date().toISOString(),
): RigDefinition {
  const target = rig.bones.find((b) => b.id === boneId);
  if (!target) return rig;

  const wx = roundRigNum(sanitizeFinite(worldHead.x, rig.rootAnchor.x));
  const wy = roundRigNum(sanitizeFinite(worldHead.y, rig.rootAnchor.y));

  if (target.parentBoneId === null || target.id === rig.rootBoneId) {
    return {
      ...rig,
      rootAnchor: {
        ...rig.rootAnchor,
        x: wx,
        y: wy,
      },
      updatedAt: now,
    };
  }

  const parentFrame = getParentRestAttachmentFrame(rig, target.parentBoneId, target.attachRatio ?? 1);
  const invParent = invertAffine(parentFrame.matrix) ?? IDENTITY_AFFINE;
  const localHead = applyAffineToPoint(invParent, wx, wy);

  return {
    ...rig,
    bones: rig.bones.map((bone) =>
      bone.id === boneId
        ? {
            ...bone,
            restPose: {
              ...bone.restPose,
              x: roundRigNum(localHead.x),
              y: roundRigNum(localHead.y),
            },
          }
        : bone,
    ),
    updatedAt: now,
  };
}

/**
 * Updates `rig.rootAnchor` (position, rotation, or pinned state).
 */
export function updateRigRootAnchor(
  rig: RigDefinition,
  patch: Partial<RigRootAnchorConfig>,
  now = new Date().toISOString(),
): RigDefinition {
  const nextAnchor: RigRootAnchorConfig = {
    x: patch.x !== undefined ? roundRigNum(sanitizeFinite(patch.x, rig.rootAnchor.x)) : rig.rootAnchor.x,
    y: patch.y !== undefined ? roundRigNum(sanitizeFinite(patch.y, rig.rootAnchor.y)) : rig.rootAnchor.y,
    rotationDeg:
      patch.rotationDeg !== undefined
        ? roundRigNum(normalizeAngleDeg(sanitizeFinite(patch.rotationDeg, rig.rootAnchor.rotationDeg ?? 0)))
        : rig.rootAnchor.rotationDeg,
    pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : rig.rootAnchor.pinned,
  };

  return {
    ...rig,
    rootAnchor: nextAnchor,
    updatedAt: now,
  };
}

/**
 * Collects the set of descendant bone IDs for cycle prevention during reparenting.
 */
export function getBoneDescendantIds(rig: RigDefinition, boneId: string): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const bone of rig.bones) {
    if (bone.parentBoneId) {
      const list = childrenByParent.get(bone.parentBoneId) ?? [];
      list.push(bone.id);
      childrenByParent.set(bone.parentBoneId, list);
    }
  }
  const descendants = new Set<string>();
  const stack = [...(childrenByParent.get(boneId) ?? [])];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (descendants.has(current)) continue;
    descendants.add(current);
    const kids = childrenByParent.get(current);
    if (kids) stack.push(...kids);
  }
  return descendants;
}

/**
 * Returns whether `candidateParentId` is a valid new parent for `boneId` without cycles.
 */
export function canReparentBone(
  rig: RigDefinition,
  boneId: string,
  candidateParentId: string | null,
): { ok: true } | { ok: false; reason: string } {
  const bone = rig.bones.find((b) => b.id === boneId);
  if (!bone) return { ok: false, reason: `Bone "${boneId}" was not found.` };
  if (bone.id === rig.rootBoneId && candidateParentId !== null) {
    return { ok: false, reason: 'Cannot reparent the root bone under a child bone.' };
  }
  if (candidateParentId === null) {
    if (bone.id !== rig.rootBoneId) {
      return { ok: false, reason: 'A Rig has one root bone. Reparent under another bone or keep the existing root.' };
    }
    return { ok: true };
  }
  if (candidateParentId === boneId) {
    return { ok: false, reason: 'A bone cannot be its own parent.' };
  }
  if (!rig.bones.some((b) => b.id === candidateParentId)) {
    return { ok: false, reason: `Target parent bone "${candidateParentId}" does not exist.` };
  }
  const descendants = getBoneDescendantIds(rig, boneId);
  if (descendants.has(candidateParentId)) {
    return { ok: false, reason: 'Reparenting under a descendant would create a hierarchy cycle.' };
  }
  return { ok: true };
}

export interface ReparentBoneResult {
  readonly ok: boolean;
  readonly rig: RigDefinition;
  readonly reason?: string;
}

/**
 * Reparents a bone to `newParentBoneId` while preserving its exact world rest pose
 * (head position and world orientation) so there is zero unintended transform jump.
 */
export function reparentBonePreserveRestPose(
  rig: RigDefinition,
  boneId: string,
  newParentBoneId: string | null,
  options: { attachRatio?: number; now?: string } = {},
): ReparentBoneResult {
  const check = canReparentBone(rig, boneId, newParentBoneId);
  if (!check.ok) {
    return { ok: false, rig, reason: check.reason };
  }
  const bone = rig.bones.find((b) => b.id === boneId)!;
  const attachRatio = Math.min(1, Math.max(0, sanitizeFinite(options.attachRatio, bone.attachRatio ?? 1)));
  if (bone.parentBoneId === newParentBoneId && (bone.attachRatio ?? 1) === attachRatio) {
    return { ok: true, rig };
  }

  const restEval = evaluateRigFk(rig, undefined);
  const currentState = restEval.bonesById[boneId];
  if (!currentState) {
    return { ok: false, rig, reason: 'Unable to evaluate current bone rest pose.' };
  }

  const nextParentFrame = getParentRestAttachmentFrame(rig, newParentBoneId, attachRatio, restEval);
  const invNextParent = invertAffine(nextParentFrame.matrix) ?? IDENTITY_AFFINE;
  const localHead = applyAffineToPoint(invNextParent, currentState.headX, currentState.headY);
  const nextLocalRotDeg = roundRigNum(normalizeAngleDeg(currentState.worldRotationDeg - nextParentFrame.rotationDeg));

  const nextRig: RigDefinition = {
    ...rig,
    bones: rig.bones.map((entry) =>
      entry.id === boneId
        ? {
            ...entry,
            parentBoneId: newParentBoneId,
            attachRatio,
            restPose: {
              ...entry.restPose,
              x: Math.abs(localHead.x) < 1e-3 ? 0 : roundRigNum(localHead.x),
              y: Math.abs(localHead.y) < 1e-3 ? 0 : roundRigNum(localHead.y),
              rotationDeg: nextLocalRotDeg,
            },
          }
        : entry,
    ),
    updatedAt: options.now ?? new Date().toISOString(),
  };

  const validation = validateRigHierarchy(nextRig);
  if (!validation.valid) {
    return { ok: false, rig, reason: validation.diagnostics[0]?.message ?? 'Reparenting produced an invalid rig hierarchy.' };
  }

  return { ok: true, rig: nextRig };
}

export interface BoneDeletionImpact {
  readonly boneId: string;
  readonly affectedChildrenCount: number;
  readonly affectedBindingCount: number;
  readonly affectedNodeIds: readonly string[];
  readonly deletesWholeRig: boolean;
}

export function getBoneDeletionImpact(
  rig: RigDefinition,
  boneId: string,
  strategy: 'reparent-children' | 'delete-subtree' = 'reparent-children',
): BoneDeletionImpact {
  const deletedIds = new Set<string>([boneId]);
  if (strategy === 'delete-subtree') {
    for (const desc of getBoneDescendantIds(rig, boneId)) {
      deletedIds.add(desc);
    }
  }
  const affectedChildrenCount = rig.bones.filter((b) => b.parentBoneId === boneId).length;
  const affectedBindings = rig.bindings.filter((binding) => deletedIds.has(binding.boneId));
  return {
    boneId,
    affectedChildrenCount,
    affectedBindingCount: affectedBindings.length,
    affectedNodeIds: affectedBindings.map((b) => b.targetNodeId),
    deletesWholeRig: deletedIds.size >= rig.bones.length,
  };
}

export interface SafeDeleteBoneResult {
  readonly deleteRig: boolean;
  readonly nextRig: RigDefinition | null;
  readonly deletedBoneIds: readonly string[];
  readonly removedBindingIds: readonly string[];
}

/**
 * Safely deletes a bone while guaranteeing a valid hierarchy (no dangling parents,
 * no invalid root, no dangling bindings).
 *
 * - Default `'reparent-children'` promotes direct children cleanly to `deletedBone.parentBoneId`
 *   preserving their world rest poses. If the root bone is deleted while children exist,
 *   the first direct child is promoted to become the new root bone and `rootAnchor` moves
 *   to its world head pose.
 * - If deleting the last bone (or entire rig subtree), returns `{ deleteRig: true, nextRig: null }`.
 */
export function deleteBoneSafely(
  rig: RigDefinition,
  boneId: string,
  strategy: 'reparent-children' | 'delete-subtree' = 'reparent-children',
  now = new Date().toISOString(),
): SafeDeleteBoneResult {
  const target = rig.bones.find((b) => b.id === boneId);
  if (!target) {
    return { deleteRig: false, nextRig: rig, deletedBoneIds: [], removedBindingIds: [] };
  }

  const deletedSet = new Set<string>([boneId]);
  if (strategy === 'delete-subtree') {
    for (const desc of getBoneDescendantIds(rig, boneId)) {
      deletedSet.add(desc);
    }
  }

  const remainingBones = rig.bones.filter((b) => !deletedSet.has(b.id));
  const removedBindingIds = rig.bindings
    .filter((binding) => deletedSet.has(binding.boneId))
    .map((binding) => binding.id);

  if (remainingBones.length === 0) {
    return {
      deleteRig: true,
      nextRig: null,
      deletedBoneIds: [...deletedSet],
      removedBindingIds,
    };
  }

  const restEval = evaluateRigFk(rig, undefined);
  let nextRootBoneId = rig.rootBoneId;
  let nextRootAnchor: RigRootAnchorConfig = { ...rig.rootAnchor };

  // Determine promoted parent for orphaned direct children
  let promotedParentId: string | null = target.parentBoneId;
  if (deletedSet.has(rig.rootBoneId)) {
    const directChildren = remainingBones.filter((b) => b.parentBoneId === boneId);
    const newRoot = directChildren[0] ?? remainingBones[0];
    nextRootBoneId = newRoot.id;
    const newRootState = restEval.bonesById[newRoot.id];
    if (newRootState) {
      nextRootAnchor = {
        ...rig.rootAnchor,
        x: roundRigNum(newRootState.headX),
        y: roundRigNum(newRootState.headY),
      };
    }
    promotedParentId = newRoot.id;
  }

  const nextBones = remainingBones.map((bone) => {
    if (bone.id === nextRootBoneId && deletedSet.has(rig.rootBoneId)) {
      const state = restEval.bonesById[bone.id];
      const anchorRot = sanitizeFinite(nextRootAnchor.rotationDeg, 0);
      return {
        ...bone,
        parentBoneId: null,
        restPose: {
          ...bone.restPose,
          x: 0,
          y: 0,
          rotationDeg: state
            ? roundRigNum(normalizeAngleDeg(state.worldRotationDeg - anchorRot))
            : bone.restPose.rotationDeg,
        },
      };
    }
    if (bone.parentBoneId && deletedSet.has(bone.parentBoneId)) {
      const state = restEval.bonesById[bone.id];
      const targetParentId = promotedParentId ?? nextRootBoneId;
      const parentState = restEval.bonesById[targetParentId];
      const parentBone = rig.bones.find((b) => b.id === targetParentId);
      if (state && parentState && parentBone) {
        const ratio = Math.min(1, Math.max(0, sanitizeFinite(bone.attachRatio, 1)));
        const parentOrigin = applyAffineToPoint(parentState.worldMatrix, parentBone.restPose.length * ratio, 0);
        const parentFrame = composeTrsAffine(parentOrigin.x, parentOrigin.y, parentState.worldRotationDeg, 1, 1);
        const localHead = applyAffineToPoint(invertAffine(parentFrame) ?? IDENTITY_AFFINE, state.headX, state.headY);
        return {
          ...bone,
          parentBoneId: targetParentId,
          restPose: {
            ...bone.restPose,
            x: Math.abs(localHead.x) < 1e-3 ? 0 : roundRigNum(localHead.x),
            y: Math.abs(localHead.y) < 1e-3 ? 0 : roundRigNum(localHead.y),
            rotationDeg: roundRigNum(normalizeAngleDeg(state.worldRotationDeg - parentState.worldRotationDeg)),
          },
        };
      }
      return {
        ...bone,
        parentBoneId: targetParentId,
      };
    }
    return bone;
  });

  const cleanedPathSkinBindings = removeBonesFromPathSkinBindings(rig.pathSkinBindings, deletedSet);
  const nextRig: RigDefinition = {
    ...rig,
    rootBoneId: nextRootBoneId,
    rootAnchor: nextRootAnchor,
    bones: nextBones,
    bindings: rig.bindings.filter((binding) => !deletedSet.has(binding.boneId)),
    updatedAt: now,
  };
  if (cleanedPathSkinBindings.bindings && cleanedPathSkinBindings.bindings.length > 0) {
    nextRig.pathSkinBindings = cleanedPathSkinBindings.bindings;
  } else {
    delete nextRig.pathSkinBindings;
  }

  return {
    deleteRig: false,
    nextRig,
    deletedBoneIds: [...deletedSet],
    removedBindingIds,
  };
}

/**
 * Updates editable properties of a bone (`name`, `attachRatio`, `restPose`, `joint`,
 * active `capabilities`) cleanly with finite sanitization.
 */
export interface BonePropertiesPatch {
  readonly name?: string;
  readonly attachRatio?: number;
  readonly restPose?: Partial<BoneRestPose>;
  readonly jointType?: BoneJointType;
  readonly joint?: Partial<BoneJointConfig>;
  readonly limits?: Partial<BoneJointLimits>;
  readonly capabilities?: Partial<BoneBehaviorCapabilities>;
}

export function updateBoneProperties(
  rig: RigDefinition,
  boneId: string,
  patch: BonePropertiesPatch,
  now = new Date().toISOString(),
): RigDefinition {
  const target = rig.bones.find((b) => b.id === boneId);
  if (!target) return rig;

  const nextName = patch.name !== undefined ? (patch.name.trim() || target.name) : target.name;
  const nextAttachRatio =
    patch.attachRatio !== undefined
      ? roundRigNum(Math.min(1, Math.max(0, sanitizeFinite(patch.attachRatio, target.attachRatio ?? 1))))
      : target.attachRatio;

  const nextRestPose: BoneRestPose = patch.restPose
    ? {
        ...target.restPose,
        ...(patch.restPose.x !== undefined ? { x: roundRigNum(sanitizeFinite(patch.restPose.x, target.restPose.x)) } : {}),
        ...(patch.restPose.y !== undefined ? { y: roundRigNum(sanitizeFinite(patch.restPose.y, target.restPose.y)) } : {}),
        ...(patch.restPose.rotationDeg !== undefined
          ? { rotationDeg: roundRigNum(normalizeAngleDeg(sanitizeFinite(patch.restPose.rotationDeg, target.restPose.rotationDeg))) }
          : {}),
        ...(patch.restPose.length !== undefined
          ? { length: roundRigNum(Math.max(MIN_BONE_LENGTH_PX, sanitizeFinite(patch.restPose.length, target.restPose.length))) }
          : {}),
      }
    : target.restPose;

  let nextJoint: BoneJointConfig = target.joint;
  if (patch.jointType !== undefined && patch.jointType !== target.joint.type) {
    nextJoint = buildDefaultJointConfig(patch.jointType, target.joint);
  }
  if (patch.joint) {
    nextJoint = {
      ...nextJoint,
      ...patch.joint,
      ...(patch.joint.sliderAxis ? { sliderAxis: { ...patch.joint.sliderAxis } } : {}),
      ...(patch.joint.limits ? { limits: { ...nextJoint.limits, ...patch.joint.limits } } : {}),
    };
  }
  if (patch.limits) {
    const mergedLimits: BoneJointLimits = { ...(nextJoint.limits ?? {}) };
    for (const [key, value] of Object.entries(patch.limits) as Array<[keyof BoneJointLimits, number | undefined]>) {
      if (value === undefined || !Number.isFinite(value)) {
        delete mergedLimits[key];
      } else {
        mergedLimits[key] = roundRigNum(value);
      }
    }
    // Keep min <= max consistent
    if (
      mergedLimits.minRotationDeg !== undefined &&
      mergedLimits.maxRotationDeg !== undefined &&
      mergedLimits.minRotationDeg > mergedLimits.maxRotationDeg
    ) {
      const mid = mergedLimits.minRotationDeg;
      mergedLimits.minRotationDeg = mergedLimits.maxRotationDeg;
      mergedLimits.maxRotationDeg = mid;
    }
    if (
      mergedLimits.minTranslate !== undefined &&
      mergedLimits.maxTranslate !== undefined &&
      mergedLimits.minTranslate > mergedLimits.maxTranslate
    ) {
      const mid = mergedLimits.minTranslate;
      mergedLimits.minTranslate = mergedLimits.maxTranslate;
      mergedLimits.maxTranslate = mid;
    }
    if (
      mergedLimits.minTranslateX !== undefined &&
      mergedLimits.maxTranslateX !== undefined &&
      mergedLimits.minTranslateX > mergedLimits.maxTranslateX
    ) {
      const mid = mergedLimits.minTranslateX;
      mergedLimits.minTranslateX = mergedLimits.maxTranslateX;
      mergedLimits.maxTranslateX = mid;
    }
    if (
      mergedLimits.minTranslateY !== undefined &&
      mergedLimits.maxTranslateY !== undefined &&
      mergedLimits.minTranslateY > mergedLimits.maxTranslateY
    ) {
      const mid = mergedLimits.minTranslateY;
      mergedLimits.minTranslateY = mergedLimits.maxTranslateY;
      mergedLimits.maxTranslateY = mid;
    }
    if (mergedLimits.minStretch !== undefined) {
      mergedLimits.minStretch = Math.max(0.05, mergedLimits.minStretch);
    }
    if (mergedLimits.maxStretch !== undefined) {
      mergedLimits.maxStretch = Math.max(mergedLimits.minStretch ?? 0.05, mergedLimits.maxStretch);
    }
    nextJoint = { ...nextJoint, limits: mergedLimits };
  }

  const nextCapabilities = patch.capabilities
    ? sanitizeActiveBoneCapabilities(patch.capabilities, target.capabilities)
    : target.capabilities;

  return {
    ...rig,
    bones: rig.bones.map((bone) =>
      bone.id === boneId
        ? {
            ...bone,
            name: nextName,
            ...(nextAttachRatio !== undefined ? { attachRatio: nextAttachRatio } : {}),
            restPose: nextRestPose,
            joint: nextJoint,
            capabilities: nextCapabilities,
          }
        : bone,
    ),
    updatedAt: now,
  };
}

export interface BindNodeResult {
  readonly ok: boolean;
  readonly rig: RigDefinition;
  readonly binding?: BoneBinding;
  readonly replacedPrevious?: boolean;
  readonly reason?: string;
}

/**
 * Binds a Canvas `DesignNode` to `boneId` using Native Rig `createRigidBoneBinding`,
 * capturing exact relative offset and rotation at rest pose.
 * Prevents duplicate bindings for the same `targetNodeId` within a rig (rebinds cleanly).
 */
export function bindNodeToBone(
  rig: RigDefinition,
  boneId: string,
  node: DesignNode,
  options: { inheritScale?: boolean; now?: string } = {},
): BindNodeResult {
  if (!rig.bones.some((b) => b.id === boneId)) {
    return { ok: false, rig, reason: `Bone "${boneId}" does not exist in rig "${rig.name}".` };
  }
  if (!node || !node.id) {
    return { ok: false, rig, reason: 'Invalid target Canvas node.' };
  }
  const existing = rig.bindings.find((b) => b.targetNodeId === node.id);
  const existingBindingIds = new Set(rig.bindings.map((b) => b.id));
  const binding = createRigidBoneBinding(rig, boneId, node, {
    id: existing?.id ?? generateRigId('bind', existingBindingIds),
    inheritScale: options.inheritScale ?? true,
  });

  const nextBindings = existing
    ? rig.bindings.map((b) => (b.targetNodeId === node.id ? binding : b))
    : [...rig.bindings, binding];

  return {
    ok: true,
    rig: {
      ...rig,
      bindings: nextBindings,
      updatedAt: options.now ?? new Date().toISOString(),
    },
    binding,
    replacedPrevious: Boolean(existing),
  };
}

/**
 * Unbinds a specific `targetNodeId` from a rig while preserving all other bindings.
 */
export function unbindNodeFromRig(
  rig: RigDefinition,
  targetNodeId: string,
  now = new Date().toISOString(),
): { rig: RigDefinition; removed: boolean } {
  const nextBindings = rig.bindings.filter((b) => b.targetNodeId !== targetNodeId);
  if (nextBindings.length === rig.bindings.length) {
    return { rig, removed: false };
  }
  return {
    rig: {
      ...rig,
      bindings: nextBindings,
      updatedAt: now,
    },
    removed: true,
  };
}

/**
 * Unbinds all nodes currently attached to `boneId`.
 */
export function unbindAllNodesFromBone(
  rig: RigDefinition,
  boneId: string,
  now = new Date().toISOString(),
): { rig: RigDefinition; removedCount: number } {
  const nextBindings = rig.bindings.filter((b) => b.boneId !== boneId);
  const removedCount = rig.bindings.length - nextBindings.length;
  if (removedCount === 0) {
    return { rig, removedCount: 0 };
  }
  return {
    rig: {
      ...rig,
      bindings: nextBindings,
      updatedAt: now,
    },
    removedCount,
  };
}

/**
 * Lists bindings referencing missing document nodes so the UI can flag them clearly.
 */
export function findMissingBoundNodeIds(
  rig: RigDefinition,
  documentNodes: readonly DesignNode[],
): string[] {
  const nodeIds = new Set(documentNodes.map((n) => n.id));
  const missing: string[] = [];
  for (const binding of rig.bindings) {
    if (!nodeIds.has(binding.targetNodeId)) {
      missing.push(binding.targetNodeId);
    }
  }
  return missing;
}

export type BonePoseDragMode = 'rotate' | 'translate' | 'stretch';

function clampNum(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/**
 * Computes the next transient `BonePose` for live preview manipulation on Canvas,
 * strictly respecting the bone's `BoneJointType`, `limits`, `rootAnchor.pinned`,
 * and active `capabilities` (`anchor`, `rigid`, `stretch`, `squashStretch`).
 *
 * NEVER mutates the source `RigDefinition` or AST.
 */
export function computeLiveBonePoseFromDrag(
  rig: RigDefinition,
  evaluatedRig: RigEvaluationResult,
  boneId: string,
  mode: BonePoseDragMode,
  worldPointer: Point2D,
  dragStartWorld: Point2D,
  initialPose: BonePose | undefined,
): BonePose {
  const bone = rig.bones.find((b) => b.id === boneId);
  const state: EvaluatedBoneState | undefined = evaluatedRig.bonesById[boneId];
  if (!bone || !state) return initialPose ?? {};

  const prev: BonePose = { ...(initialPose ?? {}) };
  const limits = bone.joint.limits;
  const isAnchorLocked = Boolean(bone.capabilities.anchor) || (bone.parentBoneId === null && Boolean(rig.rootAnchor.pinned));
  const isStretchActive = !bone.capabilities.rigid && Boolean(bone.capabilities.stretch || bone.capabilities.squashStretch);

  // Stretch handle (when stretch or squashStretch is active)
  if (mode === 'stretch') {
    if (!isStretchActive) return prev;
    const dist = Math.hypot(worldPointer.x - state.headX, worldPointer.y - state.headY);
    const restLen = Math.max(MIN_BONE_LENGTH_PX, sanitizeFinite(bone.restPose.length, DEFAULT_BONE_LENGTH_PX));
    const minS = sanitizeFinite(limits?.minStretch, DEFAULT_MIN_STRETCH);
    const maxS = sanitizeFinite(limits?.maxStretch, DEFAULT_MAX_STRETCH);
    return {
      ...prev,
      stretch: roundRigNum(clampNum(dist / restLen, minS, maxS)),
    };
  }

  // Fixed joint has zero free local rotation or translation
  if (bone.joint.type === 'fixed') {
    return prev;
  }

  // Determine parent's evaluated world rotation (the frame where local rotation & slide/translate live)
  const parentState = bone.parentBoneId ? evaluatedRig.bonesById[bone.parentBoneId] : undefined;
  const parentWorldRotDeg = parentState
    ? parentState.worldRotationDeg
    : sanitizeFinite(rig.rootAnchor.rotationDeg, 0);

  if (mode === 'rotate') {
    if (bone.joint.type === 'slider') {
      // Slider joints translate along their axis — never behave like Hinge!
      return computeLiveBonePoseFromDrag(rig, evaluatedRig, boneId, 'translate', worldPointer, dragStartWorld, initialPose);
    }
    const dx = worldPointer.x - state.headX;
    const dy = worldPointer.y - state.headY;
    if (Math.hypot(dx, dy) < 1e-3) return prev;
    const targetWorldAngle = Math.atan2(dy, dx) * RAD_TO_DEG;
    const restWorldAngle = parentWorldRotDeg + sanitizeFinite(bone.restPose.rotationDeg, 0);
    let deltaDeg = normalizeAngleDeg(targetWorldAngle - restWorldAngle);
    const minR = limits?.minRotationDeg !== undefined ? limits.minRotationDeg : -360;
    const maxR = limits?.maxRotationDeg !== undefined ? limits.maxRotationDeg : 360;
    deltaDeg = clampNum(deltaDeg, minR, maxR);
    return {
      ...prev,
      rotationDeg: roundRigNum(deltaDeg),
    };
  }

  // mode === 'translate'
  if (isAnchorLocked) {
    // Anchored bone pins local translation delta to zero while preserving allowed rotation
    if (bone.joint.type === 'hinge' || bone.joint.type === 'free') {
      return computeLiveBonePoseFromDrag(rig, evaluatedRig, boneId, 'rotate', worldPointer, dragStartWorld, initialPose);
    }
    return prev;
  }

  const worldDx = worldPointer.x - dragStartWorld.x;
  const worldDy = worldPointer.y - dragStartWorld.y;
  const rad = -parentWorldRotDeg * DEG_TO_RAD;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const localDx = worldDx * cos - worldDy * sin;
  const localDy = worldDx * sin + worldDy * cos;

  if (bone.joint.type === 'slider') {
    const rawAxisX = sanitizeFinite(bone.joint.sliderAxis?.x, 1);
    const rawAxisY = sanitizeFinite(bone.joint.sliderAxis?.y, 0);
    const axisLen = Math.hypot(rawAxisX, rawAxisY);
    const ax = axisLen > 1e-6 ? rawAxisX / axisLen : 1;
    const ay = axisLen > 1e-6 ? rawAxisY / axisLen : 0;
    // Canonical FK evaluator applies sliderAxis directly in parent-local space
    // (before bone rest rotation), matching restPose.x/y and free translateX/Y.
    const projectedDelta = localDx * ax + localDy * ay;
    const baseSlide = sanitizeFinite(initialPose?.slide, 0);
    const minT = limits?.minTranslate !== undefined ? limits.minTranslate : -10000;
    const maxT = limits?.maxTranslate !== undefined ? limits.maxTranslate : 10000;
    return {
      ...prev,
      slide: roundRigNum(clampNum(baseSlide + projectedDelta, minT, maxT)),
    };
  }

  if (bone.joint.type === 'free') {
    const baseTx = sanitizeFinite(initialPose?.translateX, 0);
    const baseTy = sanitizeFinite(initialPose?.translateY, 0);
    const minTx = limits?.minTranslateX ?? limits?.minTranslate ?? -10000;
    const maxTx = limits?.maxTranslateX ?? limits?.maxTranslate ?? 10000;
    const minTy = limits?.minTranslateY ?? limits?.minTranslate ?? -10000;
    const maxTy = limits?.maxTranslateY ?? limits?.maxTranslate ?? 10000;
    return {
      ...prev,
      translateX: roundRigNum(clampNum(baseTx + localDx, minTx, maxTx)),
      translateY: roundRigNum(clampNum(baseTy + localDy, minTy, maxTy)),
    };
  }

  // Hinge dragging body defaults cleanly to rotation around head pivot
  return computeLiveBonePoseFromDrag(rig, evaluatedRig, boneId, 'rotate', worldPointer, dragStartWorld, initialPose);
}

/**
 * Returns true if any rig in `posesByRigId` currently has a non-zero transient pose override.
 */
export function hasNonRestPose(posesByRigId: Readonly<DocumentRigPoseInput> | undefined, rigId?: string): boolean {
  if (!posesByRigId) return false;
  const checkRigMap = (poseMap: RigPoseMap | undefined): boolean => {
    if (!poseMap) return false;
    for (const pose of Object.values(poseMap)) {
      if (!pose) continue;
      if (
        (pose.rotationDeg !== undefined && Math.abs(pose.rotationDeg) > 1e-4) ||
        (pose.translateX !== undefined && Math.abs(pose.translateX) > 1e-4) ||
        (pose.translateY !== undefined && Math.abs(pose.translateY) > 1e-4) ||
        (pose.slide !== undefined && Math.abs(pose.slide) > 1e-4) ||
        (pose.stretch !== undefined && Math.abs(pose.stretch - 1) > 1e-4) ||
        (pose.squashStrength !== undefined && Math.abs(pose.squashStrength - 1) > 1e-4)
      ) {
        return true;
      }
    }
    return false;
  };
  if (rigId) return checkRigMap(posesByRigId[rigId]);
  return Object.values(posesByRigId).some((map) => checkRigMap(map));
}

export interface BoneHierarchyTreeRow {
  readonly bone: RigBone;
  readonly depth: number;
  readonly isRoot: boolean;
  readonly childCount: number;
  readonly boundNodeIds: readonly string[];
}

/**
 * Produces a stable DFS hierarchy list for rendering the Bone Hierarchy panel.
 */
export function buildBoneHierarchyRows(rig: RigDefinition): BoneHierarchyTreeRow[] {
  const childrenByParent = new Map<string, RigBone[]>();
  const bindingsByBone = new Map<string, string[]>();
  for (const binding of rig.bindings) {
    const list = bindingsByBone.get(binding.boneId) ?? [];
    list.push(binding.targetNodeId);
    bindingsByBone.set(binding.boneId, list);
  }
  const boneById = new Map<string, RigBone>();
  for (const bone of rig.bones) {
    boneById.set(bone.id, bone);
    if (bone.parentBoneId) {
      const list = childrenByParent.get(bone.parentBoneId) ?? [];
      list.push(bone);
      childrenByParent.set(bone.parentBoneId, list);
    }
  }

  const rows: BoneHierarchyTreeRow[] = [];
  const visited = new Set<string>();

  const visit = (bone: RigBone, depth: number) => {
    if (visited.has(bone.id)) return;
    visited.add(bone.id);
    const children = childrenByParent.get(bone.id) ?? [];
    rows.push({
      bone,
      depth,
      isRoot: bone.id === rig.rootBoneId || bone.parentBoneId === null,
      childCount: children.length,
      boundNodeIds: bindingsByBone.get(bone.id) ?? [],
    });
    for (const child of children) {
      visit(child, depth + 1);
    }
  };

  const rootBone = boneById.get(rig.rootBoneId);
  if (rootBone) visit(rootBone, 0);
  // Include any remaining bones cleanly (defensive against malformed external files)
  for (const bone of rig.bones) {
    if (!visited.has(bone.id)) {
      visit(bone, 0);
    }
  }
  return rows;
}
