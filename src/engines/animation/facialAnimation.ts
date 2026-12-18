import type { RigDefinition, RigPoseMap } from '../../core/document/types';
import { inferCharacterRigRoles, type CharacterBoneRole } from '../rig/characterRigIntelligence';

export const FACIAL_EXPRESSION_NAMES = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'surprised',
  'fearful',
] as const;

export type FacialExpressionName = (typeof FACIAL_EXPRESSION_NAMES)[number];

export const VISEME_IDS = [
  'silence',
  'AA',
  'EE',
  'IH',
  'OH',
  'OU',
  'FV',
  'L',
  'MBP',
  'WQ',
  'TH',
  'CH',
  'SS',
] as const;

export type VisemeId = (typeof VISEME_IDS)[number];

export interface PhonemeToken {
  readonly phoneme: string;
  readonly startMs: number;
  readonly endMs: number;
}

export interface FacialChannels {
  readonly jawOpen: number;
  readonly smile: number;
  readonly mouthWide: number;
  readonly mouthPucker: number;
  readonly browRaise: number;
  readonly browFurrow: number;
  readonly blinkLeft: number;
  readonly blinkRight: number;
  readonly eyeLookX: number;
  readonly eyeLookY: number;
}

export interface FacialAnimationInput {
  readonly expressions?: Partial<Record<FacialExpressionName, number>>;
  readonly visemes?: Partial<Record<VisemeId, number>>;
  readonly channels?: Partial<FacialChannels>;
}

export interface FacialAnimationResult {
  readonly poses: RigPoseMap;
  readonly channels: FacialChannels;
  readonly matchedRoles: readonly CharacterBoneRole[];
  readonly missingRoles: readonly CharacterBoneRole[];
}

const ZERO_CHANNELS: FacialChannels = Object.freeze({
  jawOpen: 0,
  smile: 0,
  mouthWide: 0,
  mouthPucker: 0,
  browRaise: 0,
  browFurrow: 0,
  blinkLeft: 0,
  blinkRight: 0,
  eyeLookX: 0,
  eyeLookY: 0,
});

const EXPRESSION_PROFILES: Readonly<Record<FacialExpressionName, Partial<FacialChannels>>> = {
  neutral: {},
  happy: { smile: 1, browRaise: 0.12, mouthWide: 0.25 },
  sad: { smile: -0.75, browRaise: 0.2, browFurrow: 0.25 },
  angry: { smile: -0.35, browFurrow: 1, browRaise: -0.25 },
  surprised: { jawOpen: 0.8, browRaise: 1, mouthWide: 0.8 },
  fearful: { jawOpen: 0.35, browRaise: 0.85, browFurrow: 0.3, mouthWide: 0.35 },
};

const VISEME_PROFILES: Readonly<Record<VisemeId, Partial<FacialChannels>>> = {
  silence: {},
  AA: { jawOpen: 1, mouthWide: 0.75 },
  EE: { jawOpen: 0.22, mouthWide: 1, smile: 0.25 },
  IH: { jawOpen: 0.28, mouthWide: 0.65 },
  OH: { jawOpen: 0.55, mouthPucker: 0.85, mouthWide: 0.15 },
  OU: { jawOpen: 0.18, mouthPucker: 1, mouthWide: 0.05 },
  FV: { jawOpen: 0.08, mouthWide: 0.2 },
  L: { jawOpen: 0.32, mouthWide: 0.35 },
  MBP: { jawOpen: 0.02, mouthPucker: 0.25 },
  WQ: { jawOpen: 0.12, mouthPucker: 0.9 },
  TH: { jawOpen: 0.25, mouthWide: 0.4 },
  CH: { jawOpen: 0.18, mouthWide: 0.5, mouthPucker: 0.3 },
  SS: { jawOpen: 0.12, mouthWide: 0.65 },
};

const PHONEME_TO_VISEME: Readonly<Record<string, VisemeId>> = {
  AA: 'AA', AE: 'AA', AH: 'AA', AO: 'OH', AW: 'AA', AY: 'AA',
  EH: 'EE', ER: 'EE', EY: 'EE', IH: 'IH', IY: 'EE',
  OW: 'OH', OY: 'OH', UH: 'OU', UW: 'OU',
  F: 'FV', V: 'FV', L: 'L', M: 'MBP', B: 'MBP', P: 'MBP',
  W: 'WQ', Q: 'WQ', TH: 'TH', DH: 'TH',
  CH: 'CH', JH: 'CH', SH: 'CH', ZH: 'CH', S: 'SS', Z: 'SS',
  SIL: 'silence', SP: 'silence', PAUSE: 'silence',
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : 0));
}

function addWeightedProfile(
  target: Record<keyof FacialChannels, number>,
  profile: Partial<FacialChannels>,
  weight: number,
): void {
  for (const key of Object.keys(profile) as (keyof FacialChannels)[]) {
    target[key] += (profile[key] ?? 0) * weight;
  }
}

function resolveChannels(input: FacialAnimationInput): FacialChannels {
  const values: Record<keyof FacialChannels, number> = { ...ZERO_CHANNELS };
  let expressionWeight = 0;
  for (const name of FACIAL_EXPRESSION_NAMES) {
    const weight = clamp(input.expressions?.[name] ?? 0, 0, 1);
    if (weight <= 0) continue;
    addWeightedProfile(values, EXPRESSION_PROFILES[name], weight);
    expressionWeight += weight;
  }
  if (expressionWeight > 1) {
    for (const key of Object.keys(values) as (keyof FacialChannels)[]) {
      values[key] /= expressionWeight;
    }
  }

  let visemeWeight = 0;
  const visemeValues: Record<keyof FacialChannels, number> = { ...ZERO_CHANNELS };
  for (const viseme of VISEME_IDS) {
    const weight = clamp(input.visemes?.[viseme] ?? 0, 0, 1);
    if (weight <= 0) continue;
    addWeightedProfile(visemeValues, VISEME_PROFILES[viseme], weight);
    visemeWeight += weight;
  }
  if (visemeWeight > 0) {
    const divisor = Math.max(1, visemeWeight);
    for (const key of Object.keys(values) as (keyof FacialChannels)[]) {
      values[key] += visemeValues[key] / divisor;
    }
  }

  for (const key of Object.keys(values) as (keyof FacialChannels)[]) {
    values[key] += input.channels?.[key] ?? 0;
  }

  return {
    jawOpen: clamp(values.jawOpen, 0, 1),
    smile: clamp(values.smile, -1, 1),
    mouthWide: clamp(values.mouthWide, 0, 1),
    mouthPucker: clamp(values.mouthPucker, 0, 1),
    browRaise: clamp(values.browRaise, -1, 1),
    browFurrow: clamp(values.browFurrow, 0, 1),
    blinkLeft: clamp(values.blinkLeft, 0, 1),
    blinkRight: clamp(values.blinkRight, 0, 1),
    eyeLookX: clamp(values.eyeLookX, -1, 1),
    eyeLookY: clamp(values.eyeLookY, -1, 1),
  };
}

/** Maps phoneme timing into coarticulated viseme weights at a requested timestamp. */
export function sampleVisemesFromPhonemes(
  tokens: readonly PhonemeToken[],
  timeMs: number,
  transitionMs = 55,
): Partial<Record<VisemeId, number>> {
  const time = Number.isFinite(timeMs) ? timeMs : 0;
  const blendWindow = clamp(transitionMs, 0, 250);
  const weights: Partial<Record<VisemeId, number>> = {};
  for (const token of tokens) {
    if (!Number.isFinite(token.startMs) || !Number.isFinite(token.endMs) || token.endMs <= token.startMs) continue;
    const phoneme = token.phoneme.trim().toUpperCase().replace(/[0-9]$/, '');
    const viseme = PHONEME_TO_VISEME[phoneme];
    if (!viseme) continue;
    const fadeIn = blendWindow === 0
      ? (time >= token.startMs ? 1 : 0)
      : clamp((time - (token.startMs - blendWindow)) / blendWindow, 0, 1);
    const fadeOut = blendWindow === 0
      ? (time <= token.endMs ? 1 : 0)
      : clamp(((token.endMs + blendWindow) - time) / blendWindow, 0, 1);
    const weight = Math.min(fadeIn, fadeOut);
    if (weight > (weights[viseme] ?? 0)) weights[viseme] = weight;
  }
  return weights;
}

function canRotate(jointType: string): boolean {
  return jointType === 'hinge' || jointType === 'free';
}

function canTranslate(jointType: string): boolean {
  return jointType === 'free';
}

/**
 * Converts expression, blink, gaze and speech channels into standard BonePose
 * deltas. Missing or ambiguously named facial roles are skipped conservatively.
 */
export function evaluateFacialAnimation(
  rig: RigDefinition,
  input: FacialAnimationInput,
): FacialAnimationResult {
  const channels = resolveChannels(input);
  const inference = inferCharacterRigRoles(rig);
  const boneById = new Map(rig.bones.map((bone) => [bone.id, bone]));
  const roleToBone = new Map(inference.matches.map((match) => [match.role, match.boneId]));
  const poses: RigPoseMap = {};
  const matchedRoles: CharacterBoneRole[] = [];
  const missingRoles = inference.unmatchedRoles;

  const writeRotation = (role: CharacterBoneRole, degrees: number) => {
    const boneId = roleToBone.get(role);
    const bone = boneId ? boneById.get(boneId) : undefined;
    if (!bone || !canRotate(bone.joint.type)) return;
    poses[bone.id] = { ...poses[bone.id], rotationDeg: degrees };
    matchedRoles.push(role);
  };
  const writeTranslation = (role: CharacterBoneRole, x: number, y: number) => {
    const boneId = roleToBone.get(role);
    const bone = boneId ? boneById.get(boneId) : undefined;
    if (!bone || !canTranslate(bone.joint.type)) return;
    poses[bone.id] = {
      ...poses[bone.id],
      ...(x !== 0 ? { translateX: x } : {}),
      ...(y !== 0 ? { translateY: y } : {}),
    };
    matchedRoles.push(role);
  };

  writeRotation('jaw', channels.jawOpen * 32);
  writeRotation('leftEyelid', channels.blinkLeft * 35);
  writeRotation('rightEyelid', channels.blinkRight * 35);
  writeRotation('leftEyebrow', -channels.browRaise * 14 + channels.browFurrow * 18);
  writeRotation('rightEyebrow', channels.browRaise * 14 - channels.browFurrow * 18);
  writeTranslation('leftEye', channels.eyeLookX * 3, channels.eyeLookY * 3);
  writeTranslation('rightEye', channels.eyeLookX * 3, channels.eyeLookY * 3);
  writeTranslation('mouth', channels.smile * 2 + channels.mouthWide * 2 - channels.mouthPucker, channels.jawOpen * 2 - channels.mouthPucker);
  writeRotation('mouth', channels.smile * 8);

  return {
    poses,
    channels,
    matchedRoles: [...new Set(matchedRoles)],
    missingRoles,
  };
}
