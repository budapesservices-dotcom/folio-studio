import type {
  DocumentRigPoseInput,
  RigDefinition,
  RigPoseMap,
} from '../../../core/document/types';
import {
  evaluateFacialAnimation,
  type FacialAnimationInput,
} from '../facialAnimation';

export type FacialAnimationInputsByRigId = Readonly<Record<string, FacialAnimationInput>>;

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
    output[rig.id] = {
      ...(sourceRigPoses[rig.id] ?? {}),
      ...facial.poses,
    };
  }
  return output ?? sourceRigPoses;
}
