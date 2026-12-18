/**
 * Procedural facial pose synthesis for native 2D character rigs.
 *
 * Facial controls are intentionally expressed as normalized values so they can
 * be driven by Node Logic, state-machine parameters, audio viseme analysis, or
 * live input. Ambiguous/missing bone roles are skipped rather than guessed.
 */
import type { RigPoseMap, RigDefinition } from '../../core/document/types';
import {
  inferCharacterRigRoles,
  type CharacterBoneRole,
} from './characterRigIntelligence';

export type CharacterFacialExpression =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'surprised'
  | 'fear';

export type CharacterViseme =
  | 'sil'
  | 'aa'
  | 'ee'
  | 'ih'
  | 'oh'
  | 'oo'
  | 'fv'
  | 'th'
  | 'mbp'
  | 'l'
  | 'w';

export interface CharacterFacialControls {
  readonly expression?: CharacterFacialExpression;
  readonly expressionWeight?: number;
  readonly blink?: number;
  readonly blinkLeft?: number;
  readonly blinkRight?: number;
  readonly browRaise?: number;
  readonly browFurrow?: number;
  readonly jawOpen?: number;
  readonly smile?: number;
  readonly frown?: number;
  readonly mouthWide?: number;
  readonly mouthRound?: number;
  readonly lipPress?: number;
  readonly viseme?: CharacterViseme;
  readonly visemeWeight?: number;
}

export interface CharacterFacialTuning {
  readonly eyelidRotationDeg?: number;
  readonly eyebrowRaiseDeg?: number;
  readonly eyebrowFurrowDeg?: number;
  readonly jawOpenDeg?: number;
  readonly mouthTranslateYPx?: number;
  readonly mouthStretch?: number;
}

export interface CharacterFacialPoseResult {
  readonly poses: RigPoseMap;
  readonly matchedRoles: readonly CharacterBoneRole[];
  readonly skippedAmbiguousRoles: readonly CharacterBoneRole[];
}

interface VisemeShape {
  readonly jawOpen: number;
  readonly mouthWide: number;
  readonly mouthRound: number;
  readonly lipPress: number;
}

const VISEME_SHAPES: Readonly<Record<CharacterViseme, VisemeShape>> = Object.freeze({
  sil: { jawOpen: 0, mouthWide: 0, mouthRound: 0, lipPress: 0 },
  aa: { jawOpen: 1, mouthWide: 0.35, mouthRound: 0, lipPress: 0 },
  ee: { jawOpen: 0.28, mouthWide: 1, mouthRound: 0, lipPress: 0 },
  ih: { jawOpen: 0.18, mouthWide: 0.72, mouthRound: 0, lipPress: 0 },
  oh: { jawOpen: 0.62, mouthWide: 0, mouthRound: 0.9, lipPress: 0 },
  oo: { jawOpen: 0.22, mouthWide: 0, mouthRound: 1, lipPress: 0 },
  fv: { jawOpen: 0.12, mouthWide: 0.2, mouthRound: 0, lipPress: 0.15 },
  th: { jawOpen: 0.2, mouthWide: 0.15, mouthRound: 0, lipPress: 0 },
  mbp: { jawOpen: 0, mouthWide: 0, mouthRound: 0, lipPress: 1 },
  l: { jawOpen: 0.32, mouthWide: 0.3, mouthRound: 0, lipPress: 0 },
  w: { jawOpen: 0.14, mouthWide: 0, mouthRound: 0.85, lipPress: 0.1 },
});

const EXPRESSION_DEFAULTS: Readonly<Record<CharacterFacialExpression, Required<Pick<
  CharacterFacialControls,
  'browRaise' | 'browFurrow' | 'jawOpen' | 'smile' | 'frown' | 'mouthWide' | 'mouthRound' | 'lipPress'
>>>> = Object.freeze({
  neutral: { browRaise: 0, browFurrow: 0, jawOpen: 0, smile: 0, frown: 0, mouthWide: 0, mouthRound: 0, lipPress: 0 },
  happy: { browRaise: 0.12, browFurrow: 0, jawOpen: 0.08, smile: 1, frown: 0, mouthWide: 0.35, mouthRound: 0, lipPress: 0 },
  sad: { browRaise: 0.2, browFurrow: 0.35, jawOpen: 0.08, smile: 0, frown: 0.8, mouthWide: 0, mouthRound: 0.15, lipPress: 0 },
  angry: { browRaise: 0, browFurrow: 1, jawOpen: 0.12, smile: 0, frown: 0.15, mouthWide: 0.2, mouthRound: 0, lipPress: 0.2 },
  surprised: { browRaise: 1, browFurrow: 0, jawOpen: 0.85, smile: 0, frown: 0, mouthWide: 0.1, mouthRound: 0.85, lipPress: 0 },
  fear: { browRaise: 0.85, browFurrow: 0.12, jawOpen: 0.38, smile: 0, frown: 0.2, mouthWide: 0.35, mouthRound: 0.35, lipPress: 0 },
});

function clamp01(value: number | undefined, fallback = 0): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(1, Math.max(0, value));
}

function blend(base: number, override: number | undefined, weight: number): number {
  if (override === undefined || !Number.isFinite(override)) return base;
  return base + (override - base) * weight;
}

function resolveRoleMap(rig: RigDefinition): {
  byRole: Map<CharacterBoneRole, string>;
  ambiguous: CharacterBoneRole[];
} {
  const inference = inferCharacterRigRoles(rig);
  return {
    byRole: new Map(inference.matches.map((match) => [match.role, match.boneId])),
    ambiguous: inference.ambiguousRoles.map((entry) => entry.role),
  };
}

/**
 * Produces one frame of expression, eyelid, jaw, mouth, and viseme bone deltas.
 * Values are additive deltas and should be composed with authored clip poses.
 */
export function createCharacterFacialPose(
  rig: RigDefinition,
  controls: CharacterFacialControls = {},
  tuning: CharacterFacialTuning = {},
): CharacterFacialPoseResult {
  const { byRole, ambiguous } = resolveRoleMap(rig);
  const expression = EXPRESSION_DEFAULTS[controls.expression ?? 'neutral'];
  const expressionWeight = clamp01(controls.expressionWeight, 1);
  const viseme = controls.viseme ? VISEME_SHAPES[controls.viseme] : null;
  const visemeWeight = clamp01(controls.visemeWeight, viseme ? 1 : 0);

  const browRaise = blend(expression.browRaise, controls.browRaise, expressionWeight);
  const browFurrow = blend(expression.browFurrow, controls.browFurrow, expressionWeight);
  const jawOpen = blend(expression.jawOpen, controls.jawOpen, expressionWeight);
  const smile = blend(expression.smile, controls.smile, expressionWeight);
  const frown = blend(expression.frown, controls.frown, expressionWeight);
  const mouthWide = blend(expression.mouthWide, controls.mouthWide, expressionWeight);
  const mouthRound = blend(expression.mouthRound, controls.mouthRound, expressionWeight);
  const lipPress = blend(expression.lipPress, controls.lipPress, expressionWeight);
  const resolvedJaw = jawOpen + ((viseme?.jawOpen ?? jawOpen) - jawOpen) * visemeWeight;
  const resolvedWide = mouthWide + ((viseme?.mouthWide ?? mouthWide) - mouthWide) * visemeWeight;
  const resolvedRound = mouthRound + ((viseme?.mouthRound ?? mouthRound) - mouthRound) * visemeWeight;
  const resolvedPress = lipPress + ((viseme?.lipPress ?? lipPress) - lipPress) * visemeWeight;

  const blink = clamp01(controls.blink);
  const blinkLeft = clamp01(controls.blinkLeft, blink);
  const blinkRight = clamp01(controls.blinkRight, blink);
  const eyelidAngle = Math.max(0, tuning.eyelidRotationDeg ?? 42);
  const eyebrowRaiseAngle = Math.max(0, tuning.eyebrowRaiseDeg ?? 14);
  const eyebrowFurrowAngle = Math.max(0, tuning.eyebrowFurrowDeg ?? 12);
  const jawAngle = Math.max(0, tuning.jawOpenDeg ?? 28);
  const mouthOffset = Math.max(0, tuning.mouthTranslateYPx ?? 4);
  const mouthStretch = Math.max(0, tuning.mouthStretch ?? 0.22);

  const poses: RigPoseMap = {};
  const setPose = (role: CharacterBoneRole, pose: NonNullable<RigPoseMap[string][string]>) => {
    const boneId = byRole.get(role);
    if (!boneId) return;
    poses[boneId] = { ...(poses[boneId] ?? {}), ...pose };
  };

  setPose('leftEyelid', { rotationDeg: blinkLeft * eyelidAngle });
  setPose('rightEyelid', { rotationDeg: -blinkRight * eyelidAngle });
  const browRotation = -browRaise * eyebrowRaiseAngle + browFurrow * eyebrowFurrowAngle;
  setPose('leftEyebrow', { rotationDeg: browRotation });
  setPose('rightEyebrow', { rotationDeg: -browRotation });
  setPose('jaw', { rotationDeg: resolvedJaw * jawAngle });
  setPose('mouth', {
    translateY: (smile - frown) * mouthOffset,
    stretch: 1 + resolvedWide * mouthStretch,
    squashStrength: 1 + resolvedRound * 0.35 + resolvedPress * 0.25,
  });

  return {
    poses,
    matchedRoles: [...byRole.keys()],
    skippedAmbiguousRoles: ambiguous,
  };
}
