import type {
  AnimationClip,
  DocumentRigPoseInput,
  RigDefinition,
} from '../../core/document/types';
import { upsertBoneKeyframeInClip } from './boneAnimation';
import { evaluateFacialAnimation, type FacialAnimationInput } from './facialAnimation';

export interface RecordFacialPoseKeyframesResult {
  readonly clip: AnimationClip;
  readonly recordedBoneIds: readonly string[];
}

/**
 * Records the clip-sampled pose plus its semantic facial layer into existing bone tracks.
 * Callers supply pre-secondary/pre-constraint poses so runtime spring and IK effects are not baked twice.
 * Only bones matched to facial roles are recorded; unrelated body tracks remain untouched.
 */
export function recordFacialPoseKeyframesInClip(
  clip: AnimationClip,
  rig: RigDefinition,
  input: FacialAnimationInput,
  evaluatedRigPoses: Readonly<DocumentRigPoseInput>,
  timeMs: number,
): RecordFacialPoseKeyframesResult {
  const facialPoseOffsets = evaluateFacialAnimation(rig, input).poses;
  const rigPose = evaluatedRigPoses[rig.id] ?? {};
  const facialBoneIds = rig.bones
    .filter((bone) => Object.prototype.hasOwnProperty.call(facialPoseOffsets, bone.id))
    .map((bone) => bone.id);

  if (facialBoneIds.length === 0) return { clip, recordedBoneIds: [] };

  let nextClip = clip;
  for (const boneId of facialBoneIds) {
    // Prefer the exact final pose from the canonical State Machine evaluator.
    // Semantic neutral offsets are a safe fallback for facial bones with no sampled pose yet.
    const pose = rigPose[boneId] ?? facialPoseOffsets[boneId] ?? {};
    nextClip = upsertBoneKeyframeInClip(
      nextClip,
      rig.id,
      boneId,
      timeMs,
      pose,
      'ease-in-out',
    ).clip;
  }

  return { clip: nextClip, recordedBoneIds: facialBoneIds };
}
