import type { RigDefinition, RigPoseMap } from '../../core/document/types';
import { inferCharacterRigRoles, type CharacterBoneRole } from '../rig/characterRigIntelligence';

export type FacialExpression =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'surprised'
  | 'fear'
  | 'disgust';

export type FacialViseme = 'REST' | 'A' | 'E' | 'I' | 'O' | 'U' | 'MBP' | 'FV' | 'TH' | 'L';

export interface FacialAnimationInput {
  readonly expression?: FacialExpression;
  readonly expressionWeight?: number;
  readonly blink?: number;
  readonly blinkLeft?: number;
  readonly blinkRight?: number;
  readonly jawOpen?: number;
  readonly viseme?: FacialViseme;
  readonly visemeWeight?: number;
}

interface FacialRoleDelta {
  readonly rotationDeg?: number;
  readonly translateX?: number;
  readonly translateY?: number;
}

interface FacialPreset {
  readonly leftEyebrow?: FacialRoleDelta;
  readonly rightEyebrow?: FacialRoleDelta;
  readonly leftEyelid?: FacialRoleDelta;
  readonly rightEyelid?: FacialRoleDelta;
  readonly leftEye?: FacialRoleDelta;
  readonly rightEye?: FacialRoleDelta;
  readonly jaw?: FacialRoleDelta;
  readonly mouth?: FacialRoleDelta;
}

const EXPRESSION_PRESETS: Readonly<Record<FacialExpression, FacialPreset>> = {
  neutral: {},
  happy: {
    leftEyebrow: { rotationDeg: -7 },
    rightEyebrow: { rotationDeg: 7 },
    leftEye: { rotationDeg: -2 },
    rightEye: { rotationDeg: 2 },
    mouth: { translateY: -2, rotationDeg: -3 },
  },
  sad: {
    leftEyebrow: { rotationDeg: 8 },
    rightEyebrow: { rotationDeg: -8 },
    leftEyelid: { rotationDeg: 5 },
    rightEyelid: { rotationDeg: -5 },
    mouth: { translateY: 4, rotationDeg: 7 },
  },
  angry: {
    leftEyebrow: { rotationDeg: 14 },
    rightEyebrow: { rotationDeg: -14 },
    leftEyelid: { rotationDeg: 7 },
    rightEyelid: { rotationDeg: -7 },
    jaw: { rotationDeg: 3 },
  },
  surprised: {
    leftEyebrow: { rotationDeg: -16 },
    rightEyebrow: { rotationDeg: 16 },
    leftEye: { rotationDeg: -8 },
    rightEye: { rotationDeg: 8 },
    jaw: { rotationDeg: 18 },
    mouth: { translateY: 3 },
  },
  fear: {
    leftEyebrow: { rotationDeg: -12 },
    rightEyebrow: { rotationDeg: 12 },
    leftEyelid: { rotationDeg: -4 },
    rightEyelid: { rotationDeg: 4 },
    jaw: { rotationDeg: 13 },
    mouth: { translateY: 2 },
  },
  disgust: {
    leftEyebrow: { rotationDeg: 6 },
    rightEyebrow: { rotationDeg: -6 },
    leftEyelid: { rotationDeg: 3 },
    rightEyelid: { rotationDeg: -3 },
    mouth: { rotationDeg: 6, translateY: 2 },
  },
};

const VISEME_SHAPES: Readonly<Record<FacialViseme, { readonly jawDeg: number; readonly mouthY: number }>> = {
  REST: { jawDeg: 0, mouthY: 0 },
  A: { jawDeg: 28, mouthY: 6 },
  E: { jawDeg: 12, mouthY: 2 },
  I: { jawDeg: 8, mouthY: -4 },
  O: { jawDeg: 20, mouthY: 4 },
  U: { jawDeg: 10, mouthY: 1 },
  MBP: { jawDeg: 1, mouthY: -2 },
  FV: { jawDeg: 5, mouthY: -1 },
  TH: { jawDeg: 13, mouthY: 3 },
  L: { jawDeg: 11, mouthY: 2 },
};

const PHONEME_TO_VISEME: Readonly<Record<string, FacialViseme>> = {
  AA: 'A', AE: 'A', AH: 'A', AO: 'O', AW: 'A', AY: 'A',
  EH: 'E', ER: 'E', EY: 'E',
  IH: 'I', IY: 'I',
  OW: 'O', OY: 'O',
  UH: 'U', UW: 'U',
  B: 'MBP', M: 'MBP', P: 'MBP',
  F: 'FV', V: 'FV',
  DH: 'TH', TH: 'TH',
  L: 'L',
};

function clampWeight(value: number | undefined, fallback = 1): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

function addDelta(
  target: Record<string, { rotationDeg: number; translateX: number; translateY: number }>,
  boneId: string | undefined,
  delta: FacialRoleDelta | undefined,
  weight: number,
): void {
  if (!boneId || !delta || weight <= 0) return;
  const current = target[boneId] ?? { rotationDeg: 0, translateX: 0, translateY: 0 };
  target[boneId] = {
    rotationDeg: current.rotationDeg + (delta.rotationDeg ?? 0) * weight,
    translateX: current.translateX + (delta.translateX ?? 0) * weight,
    translateY: current.translateY + (delta.translateY ?? 0) * weight,
  };
}

export function resolveFacialVisemeFromPhoneme(phoneme: string): FacialViseme {
  const normalized = phoneme.trim().toUpperCase().replace(/[0-9]/g, '');
  return PHONEME_TO_VISEME[normalized] ?? 'REST';
}

/**
 * Builds skeletal facial motion from unambiguous named rig roles.
 *
 * This is a deterministic bone-pose layer, not a mesh blend-shape or audio-to-phoneme
 * recognizer. Phoneme/viseme timing is supplied by the caller (editor, timeline, or
 * voice pipeline); ambiguous role matches are intentionally left untouched.
 */
export function evaluateFacialAnimation(
  rig: RigDefinition,
  input: FacialAnimationInput,
  basePoses: Readonly<RigPoseMap> = {},
): RigPoseMap {
  const inference = inferCharacterRigRoles(rig);
  const boneIdByRole = new Map<CharacterBoneRole, string>();
  for (const match of inference.matches) boneIdByRole.set(match.role, match.boneId);

  const roleDeltas: Record<string, { rotationDeg: number; translateX: number; translateY: number }> = {};
  const expression = input.expression ?? 'neutral';
  const expressionWeight = clampWeight(input.expressionWeight, 1);
  const preset = EXPRESSION_PRESETS[expression];
  for (const role of Object.keys(preset) as (keyof FacialPreset)[]) {
    addDelta(roleDeltas, boneIdByRole.get(role), preset[role], expressionWeight);
  }

  const sharedBlink = clampWeight(input.blink, 0);
  const leftBlink = clampWeight(input.blinkLeft, sharedBlink);
  const rightBlink = clampWeight(input.blinkRight, sharedBlink);
  addDelta(roleDeltas, boneIdByRole.get('leftEyelid'), { rotationDeg: 72 }, leftBlink);
  addDelta(roleDeltas, boneIdByRole.get('rightEyelid'), { rotationDeg: -72 }, rightBlink);

  const viseme = input.viseme ?? 'REST';
  const visemeWeight = clampWeight(input.visemeWeight, 1);
  const visemeShape = VISEME_SHAPES[viseme];
  const jawOpen = clampWeight(input.jawOpen, 0);
  addDelta(
    roleDeltas,
    boneIdByRole.get('jaw'),
    { rotationDeg: visemeShape.jawDeg },
    visemeWeight,
  );
  addDelta(
    roleDeltas,
    boneIdByRole.get('jaw'),
    { rotationDeg: 28 },
    jawOpen,
  );
  addDelta(
    roleDeltas,
    boneIdByRole.get('mouth'),
    { translateY: visemeShape.mouthY },
    visemeWeight,
  );

  const poses: RigPoseMap = { ...basePoses };
  for (const boneId of Object.keys(roleDeltas)) {
    const existing = basePoses[boneId] ?? {};
    const delta = roleDeltas[boneId];
    poses[boneId] = {
      ...existing,
      rotationDeg: (existing.rotationDeg ?? 0) + delta.rotationDeg,
      translateX: (existing.translateX ?? 0) + delta.translateX,
      translateY: (existing.translateY ?? 0) + delta.translateY,
    };
  }
  return poses;
}
