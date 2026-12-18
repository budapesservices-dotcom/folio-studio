import type { BonePose, RigDefinition, RigPoseMap } from '../../core/document/types';
import { inferCharacterRigRoles, type CharacterBoneRole } from '../rig/characterRigIntelligence';

export type FacialExpression = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'fearful';
export type FacialViseme = 'rest' | 'aa' | 'ee' | 'ih' | 'oh' | 'ou' | 'fv' | 'l' | 'mbp' | 'th';

export interface FacialAnimationInput {
  readonly expression?: FacialExpression;
  readonly expressionWeight?: number;
  /** Explicit blink amount, 0 = open and 1 = closed. */
  readonly blink?: number;
  readonly mouthOpen?: number;
  readonly viseme?: FacialViseme;
  readonly visemeWeight?: number;
}

export interface FacialAnimationResult {
  readonly poses: RigPoseMap;
  readonly matchedRoles: readonly CharacterBoneRole[];
  readonly ignoredAmbiguousRoles: readonly CharacterBoneRole[];
}

interface ExpressionShape {
  readonly leftEyebrow: number;
  readonly rightEyebrow: number;
  readonly jaw: number;
  readonly mouth: number;
}

const EXPRESSION_SHAPES: Readonly<Record<FacialExpression, ExpressionShape>> = {
  neutral: { leftEyebrow: 0, rightEyebrow: 0, jaw: 0, mouth: 0 },
  happy: { leftEyebrow: -4, rightEyebrow: 4, jaw: 3, mouth: -5 },
  sad: { leftEyebrow: 11, rightEyebrow: -11, jaw: 3, mouth: 5 },
  angry: { leftEyebrow: -13, rightEyebrow: 13, jaw: 2, mouth: 2 },
  surprised: { leftEyebrow: 9, rightEyebrow: -9, jaw: 17, mouth: -2 },
  fearful: { leftEyebrow: 14, rightEyebrow: -14, jaw: 12, mouth: 1 },
};

const VISEMES: Readonly<Record<FacialViseme, { jawDeg: number; mouthStretch: number; mouthY: number }>> = {
  rest: { jawDeg: 0, mouthStretch: 1, mouthY: 0 },
  aa: { jawDeg: 31, mouthStretch: 1.26, mouthY: 1 },
  ee: { jawDeg: 9, mouthStretch: 1.22, mouthY: -1 },
  ih: { jawDeg: 16, mouthStretch: 1.08, mouthY: 0 },
  oh: { jawDeg: 23, mouthStretch: 0.82, mouthY: 1 },
  ou: { jawDeg: 17, mouthStretch: 0.68, mouthY: 0 },
  fv: { jawDeg: 2, mouthStretch: 0.88, mouthY: 0 },
  l: { jawDeg: 12, mouthStretch: 1.02, mouthY: 1 },
  mbp: { jawDeg: 0, mouthStretch: 0.72, mouthY: 0 },
  th: { jawDeg: 7, mouthStretch: 0.96, mouthY: 0 },
};

const clamp = (value: number, min = 0, max = 1) => Math.min(max, Math.max(min, value));
const finite = (value: number | undefined, fallback: number) =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback;

function addPose(
  poses: RigPoseMap,
  boneId: string,
  delta: Partial<BonePose>,
): void {
  const previous = poses[boneId] ?? {};
  poses[boneId] = {
    ...previous,
    ...delta,
    ...(delta.rotationDeg !== undefined
      ? { rotationDeg: finite(previous.rotationDeg, 0) + delta.rotationDeg }
      : {}),
    ...(delta.translateY !== undefined
      ? { translateY: finite(previous.translateY, 0) + delta.translateY }
      : {}),
    ...(delta.stretch !== undefined
      ? { stretch: finite(previous.stretch, 1) * delta.stretch }
      : {}),
  };
}

/**
 * Resolves face channels through conservative Character Rig Intelligence.
 * Ambiguous/missing roles are skipped rather than binding the wrong bone.
 *
 * Inputs are transient controls so expression and phoneme data never need to
 * be written into the canonical .flop document.
 */
export function evaluateFacialAnimation(
  rig: RigDefinition,
  input: FacialAnimationInput = {},
  basePoses?: Readonly<RigPoseMap>,
): FacialAnimationResult {
  const inference = inferCharacterRigRoles(rig);
  const boneByRole = new Map(inference.matches.map((match) => [match.role, match.boneId]));
  const poses: RigPoseMap = {};
  for (const [boneId, pose] of Object.entries(basePoses ?? {})) poses[boneId] = { ...pose };

  const expression = EXPRESSION_SHAPES[input.expression ?? 'neutral'];
  const expressionWeight = clamp(finite(input.expressionWeight, 1));
  const viseme = VISEMES[input.viseme ?? 'rest'];
  const visemeWeight = clamp(finite(input.visemeWeight, 1));
  const blink = clamp(finite(input.blink, 0));
  const mouthOpen = clamp(finite(input.mouthOpen, 0));

  const roleRotation: Partial<Record<CharacterBoneRole, number>> = {
    leftEyebrow: expression.leftEyebrow * expressionWeight,
    rightEyebrow: expression.rightEyebrow * expressionWeight,
    jaw: expression.jaw * expressionWeight + viseme.jawDeg * visemeWeight + mouthOpen * 24,
    mouth: expression.mouth * expressionWeight,
    leftEyelid: blink * 82,
    rightEyelid: -blink * 82,
  };

  for (const [role, rotationDeg] of Object.entries(roleRotation) as [CharacterBoneRole, number][]) {
    const boneId = boneByRole.get(role);
    if (boneId && Math.abs(rotationDeg) > 1e-6) addPose(poses, boneId, { rotationDeg });
  }

  const mouthBoneId = boneByRole.get('mouth');
  if (mouthBoneId) {
    addPose(poses, mouthBoneId, {
      stretch: 1 + (viseme.mouthStretch - 1) * visemeWeight,
      translateY: viseme.mouthY * visemeWeight,
    });
  }

  return {
    poses,
    matchedRoles: inference.matches.map((match) => match.role),
    ignoredAmbiguousRoles: inference.ambiguousRoles.map((item) => item.role),
  };
}
