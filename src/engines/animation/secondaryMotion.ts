import type { DocumentRigPoseInput, RigDefinition } from '../../core/document/types';
import { getPreparedRig } from '../rig/preparedRig';
import {
  createRigSecondaryMotionKernel,
  type RigSecondaryMotionState,
  type RigSecondaryMotionRig,
} from '../rig/secondaryMotionKernel';

export type { RigSecondaryMotionState } from '../rig/secondaryMotionKernel';

const ELASTIC_SPRING_FLAG = 1 << 4;
const JOINT_HINGE = 1;
const JOINT_FREE = 3;

const secondaryMotionKernel = createRigSecondaryMotionKernel();

export interface RigSecondaryMotionStep {
  readonly state: RigSecondaryMotionState;
  readonly posesByRigId: Readonly<DocumentRigPoseInput>;
}

export function hasActiveRigSecondaryMotion(
  rigs: readonly RigDefinition[] | undefined,
): boolean {
  return Boolean(rigs?.some((rig) => rig.bones.some((bone) =>
    bone.capabilities?.elasticSpring === true &&
    (bone.joint.type === 'hinge' || bone.joint.type === 'free'),
  )));
}

function prepareSecondaryMotionRig(rig: RigDefinition): RigSecondaryMotionRig | null {
  const prepared = getPreparedRig(rig);
  if (!prepared.valid) return null;

  return {
    id: rig.id,
    rootAnchorX: rig.rootAnchor.x,
    rootAnchorY: rig.rootAnchor.y,
    rootAnchorRotDeg: rig.rootAnchor.rotationDeg ?? 0,
    bones: prepared.orderedBones.map((bone, index) => ({
      id: bone.id,
      parentIndex: prepared.parentEvalIndex[index],
      attachRatio: prepared.attachRatios[index],
      restX: prepared.restX[index],
      restY: prepared.restY[index],
      restRotDeg: prepared.restRotDeg[index],
      restLength: prepared.restLength[index],
      restScaleX: prepared.restScaleX[index],
      sliderAxisX: prepared.sliderAxisX[index],
      sliderAxisY: prepared.sliderAxisY[index],
      jointCode: prepared.jointCodes[index],
      capabilityFlags: prepared.capabilityFlags[index],
      secondaryMotion: bone.secondaryMotion,
    })),
  };
}

/**
 * Advances the one canonical CSP-safe spring kernel before final constraints/FK.
 * The caller owns and persists the returned transient state per page or component
 * instance; no simulation buffers are written into the .flop document.
 */
export function stepRigSecondaryMotion(
  rigs: readonly RigDefinition[],
  sourcePoses: Readonly<DocumentRigPoseInput>,
  previousState: RigSecondaryMotionState | undefined,
  deltaMs: number,
): RigSecondaryMotionStep {
  if (!hasActiveRigSecondaryMotion(rigs)) {
    return {
      state: secondaryMotionKernel.createState(),
      posesByRigId: sourcePoses,
    };
  }

  const preparedRigs = rigs
    .map(prepareSecondaryMotionRig)
    .filter((rig): rig is RigSecondaryMotionRig => rig !== null);

  if (preparedRigs.length === 0) {
    return {
      state: secondaryMotionKernel.createState(),
      posesByRigId: sourcePoses,
    };
  }

  // Remove state for bones that are no longer spring-enabled so re-enabling a
  // capability starts from rest rather than reviving stale velocity buffers.
  const activeKeys = new Set<string>();
  for (const rig of preparedRigs) {
    for (const bone of rig.bones) {
      if ((bone.capabilityFlags & ELASTIC_SPRING_FLAG) !== 0 &&
          (bone.jointCode === JOINT_HINGE || bone.jointCode === JOINT_FREE)) {
        activeKeys.add(`${rig.id}::${bone.id}`);
      }
    }
  }
  const previousBones = previousState?.bones ?? {};
  const retainedBones: Record<string, (typeof previousBones)[string]> = {};
  for (const key of activeKeys) {
    const state = previousBones[key];
    if (state) retainedBones[key] = state;
  }
  const initialState: RigSecondaryMotionState = {
    accumulatorMs: previousState?.accumulatorMs ?? 0,
    bones: retainedBones,
  };

  const result = secondaryMotionKernel.step(
    initialState,
    preparedRigs,
    sourcePoses,
    deltaMs,
  );
  return {
    state: result.state,
    posesByRigId: result.posesByRigId as DocumentRigPoseInput,
  };
}
