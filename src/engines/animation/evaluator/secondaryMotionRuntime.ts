import type {
  DocumentRigPoseInput,
  RigDefinition,
  RigPoseMap,
} from '../../../core/document/types';
import {
  createSecondaryMotionState,
  stepSecondaryMotion,
  type SecondaryMotionSettings,
  type SecondaryMotionState,
} from '../../rig/secondaryMotion';

export interface SecondaryMotionRigPassResult {
  readonly rigPoses: Readonly<DocumentRigPoseInput>;
  readonly states?: Readonly<Record<string, SecondaryMotionState>>;
}

/**
 * Adds stateful secondary motion between clip sampling and native FK.
 * State keys are supplied by the caller so component instances can remain isolated.
 */
export function evaluateSecondaryMotionForRigs(
  rigs: readonly RigDefinition[] | undefined,
  sourceRigPoses: Readonly<DocumentRigPoseInput>,
  previousStates: Readonly<Record<string, SecondaryMotionState>> | undefined,
  deltaSeconds: number | undefined,
  settings: SecondaryMotionSettings | undefined,
  stateKeyForRig: (rigId: string) => string,
): SecondaryMotionRigPassResult {
  if (typeof deltaSeconds !== 'number' || !Number.isFinite(deltaSeconds) || !rigs?.length) {
    return { rigPoses: sourceRigPoses };
  }

  let rigPoses: Record<string, RigPoseMap> | undefined;
  let states: Record<string, SecondaryMotionState> | undefined;
  for (let i = 0; i < rigs.length; i += 1) {
    const rig = rigs[i];
    if (!rig.bones.some((bone) => bone.capabilities.elasticSpring)) continue;
    const stateKey = stateKeyForRig(rig.id);
    const previous = previousStates?.[stateKey] ?? createSecondaryMotionState();
    const result = stepSecondaryMotion(
      rig,
      sourceRigPoses[rig.id] ?? {},
      previous,
      deltaSeconds,
      settings,
    );
    if (result.simulatedBones === 0) continue;
    if (!rigPoses) rigPoses = { ...sourceRigPoses };
    if (!states) states = { ...previousStates };
    rigPoses[rig.id] = result.poses;
    states[stateKey] = result.state;
  }
  return {
    rigPoses: rigPoses ?? sourceRigPoses,
    ...(states ? { states } : {}),
  };
}
