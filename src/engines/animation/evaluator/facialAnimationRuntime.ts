import type {
  BonePose,
  DocumentRigPoseInput,
  RigDefinition,
  RigPoseMap,
} from '../../../core/document/types';
import {
  evaluateFacialAnimation,
  type FacialAnimationInput,
} from '../facialAnimation';

export type FacialAnimationInputsByRigId = Readonly<Record<string, FacialAnimationInput>>;

function addFacialPoseOffset(base: BonePose | undefined, offset: BonePose): BonePose {
  const result: Record<string, unknown> = { ...(base ?? {}) };
  for (const [key, value] of Object.entries(offset)) {
    const baseValue = result[key];
    result[key] = typeof value === 'number' && typeof baseValue === 'number'
      ? baseValue + value
      : value;
  }
  return result as BonePose;
}

/** Adds rig-local facial pose deltas to the sampled clip bone poses. */
export function evaluateFacialAnimationForRigs(
  rigs: readonly RigDefinition[] | undefined,
  sourceRigPoses: Readonly<DocumentRigPoseInput>,
  inputsByRigId: FacialAnimationInputsByRigId | undefined,
): Readonly<DocumentRigPoseInput> {
  if (!rigs?.length || !inputsByRigId) return sourceRigPoses;
  let output: Record<string, RigPoseMap> | undefined;
  for (let i = 0; i < rigs.length; i += 1) {
    const rig = rigs[i];
    const input = inputsByRigId[rig.id];
    if (!input) continue;
    const facial = evaluateFacialAnimation(rig, input);
    if (Object.keys(facial.poses).length === 0) continue;
    if (!output) output = { ...sourceRigPoses };
    const clipPoses = sourceRigPoses[rig.id] ?? {};
    const merged: RigPoseMap = { ...clipPoses };
    for (const [boneId, facialOffset] of Object.entries(facial.poses)) {
      merged[boneId] = addFacialPoseOffset(clipPoses[boneId], facialOffset);
    }
    output[rig.id] = merged;
  }
  return output ?? sourceRigPoses;
}
