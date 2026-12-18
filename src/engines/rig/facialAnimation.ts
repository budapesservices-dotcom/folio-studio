import type { BonePose, DocumentRigPoseInput, RigDefinition, RigPoseMap } from '../../core/document/types';
import {
  inferCharacterRigRoles,
  type CharacterBoneRole,
} from './characterRigIntelligence';

export type FacialExpression = 'smile' | 'frown' | 'angry' | 'surprised';
export type FacialViseme =
  | 'silence' | 'PP' | 'FF' | 'TH' | 'DD' | 'kk' | 'CH' | 'SS' | 'nn' | 'RR'
  | 'AA' | 'E' | 'I' | 'O' | 'U';

export interface FacialAnimationInput {
  readonly expressions?: Partial<Record<FacialExpression, number>>;
  readonly blink?: number;
  readonly leftBlink?: number;
  readonly rightBlink?: number;
  readonly jawOpen?: number;
  readonly viseme?: FacialViseme;
  readonly visemeWeight?: number;
}

export interface FacialRigBindings {
  readonly byRole: Partial<Record<CharacterBoneRole, string>>;
}

const VISEME_JAW_OPEN: Readonly<Record<FacialViseme, number>> = {
  silence: 0,
  PP: 0.02,
  FF: 0.04,
  TH: 0.08,
  DD: 0.12,
  kk: 0.14,
  CH: 0.1,
  SS: 0.07,
  nn: 0.05,
  RR: 0.12,
  AA: 1,
  E: 0.48,
  I: 0.24,
  O: 0.72,
  U: 0.36,
};

function weight(value: number | undefined): number {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value as number : 0));
}

/** Build a conservative binding map from unique semantic bone-name matches. */
export function resolveFacialRigBindings(rig: RigDefinition): FacialRigBindings {
  const inference = inferCharacterRigRoles(rig);
  const byRole: Partial<Record<CharacterBoneRole, string>> = {};
  for (const match of inference.matches) {
    byRole[match.role] = match.boneId;
  }
  return { byRole };
}

/**
 * Converts expression, blink and viseme controls into native joint-space poses.
 * Ambiguous or absent facial bones are skipped rather than guessed.
 */
export function evaluateFacialAnimation(
  rig: RigDefinition,
  input: FacialAnimationInput,
  bindings: FacialRigBindings = resolveFacialRigBindings(rig),
): DocumentRigPoseInput {
  const poses: RigPoseMap = {};
  const set = (role: CharacterBoneRole, patch: BonePose) => {
    const boneId = bindings.byRole[role];
    if (!boneId) return;
    poses[boneId] = { ...(poses[boneId] ?? {}), ...patch };
  };

  const expressions = input.expressions ?? {};
  const smile = weight(expressions.smile);
  const frown = weight(expressions.frown);
  const angry = weight(expressions.angry);
  const surprised = weight(expressions.surprised);
  const blink = weight(input.blink);
  const leftBlink = input.leftBlink === undefined ? blink : weight(input.leftBlink);
  const rightBlink = input.rightBlink === undefined ? blink : weight(input.rightBlink);
  const visemeWeight = input.viseme ? weight(input.visemeWeight ?? 1) : 0;
  const visemeJaw = input.viseme ? VISeme_JAW_OPEN[input.viseme] : 0;
  const jaw = Math.max(weight(input.jawOpen), visemeJaw * visemeWeight);

  set('leftEyelid', { rotationDeg: leftBlink * 28 });
  set('rightEyelid', { rotationDeg: rightBlink * -28 });
  set('leftEyebrow', { rotationDeg: frown * 12 + angry * 18 - surprised * 16 });
  set('rightEyebrow', { rotationDeg: frown * -12 + angry * -18 + surprised * 16 });
  set('jaw', { rotationDeg: jaw * 26 });
  set('mouth', {
    rotationDeg: smile * -8 + frown * 7,
    translateY: smile * -2 + frown * 2,
  });

  return Object.keys(poses).length > 0 ? { [rig.id]: poses } : {};
}

/** Small, deterministic phoneme-to-viseme classifier for real-time speech driving. */
export function resolveFacialViseme(phoneme: string): FacialViseme {
  const normalized = phoneme.trim().toLowerCase();
  if (!normalized) return 'silence';
  if (/^(m|b|p)$/.test(normalized)) return 'PP';
  if (/^(f|v)$/.test(normalized)) return 'FF';
  if (/^(th|dh)$/.test(normalized)) return 'TH';
  if (/^(t|d)$/.test(normalized)) return 'DD';
  if (/^(k|g|q)$/.test(normalized)) return 'kk';
  if (/^(ch|sh|j)$/.test(normalized)) return 'CH';
  if (/^(s|z)$/.test(normalized)) return 'SS';
  if (/^(n|l)$/.test(normalized)) return 'nn';
  if (/^(r)$/.test(normalized)) return 'RR';
  if (/^(a|aa|ah)$/.test(normalized)) return 'AA';
  if (/^(e|eh|ae)$/.test(normalized)) return 'E';
  if (/^(i|ee)$/.test(normalized)) return 'I';
  if (/^(o|oh)$/.test(normalized)) return 'O';
  if (/^(u|oo|w)$/.test(normalized)) return 'U';
  return 'silence';
}
