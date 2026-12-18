import type { RigBone, RigDefinition } from '../../core/document/types';

export const CHARACTER_BONE_ROLE_ORDER = [
  'root',
  'pelvis',
  'spine',
  'neck',
  'head',
  'leftEye',
  'rightEye',
  'leftEyelid',
  'rightEyelid',
  'leftEyebrow',
  'rightEyebrow',
  'jaw',
  'mouth',
  'nose',
  'leftArm',
  'rightArm',
  'leftHand',
  'rightHand',
  'leftLeg',
  'rightLeg',
  'leftFoot',
  'rightFoot',
] as const;

export type CharacterBoneRole = (typeof CHARACTER_BONE_ROLE_ORDER)[number];

export interface CharacterBoneRoleMatch {
  readonly role: CharacterBoneRole;
  readonly boneId: string;
  readonly boneName: string;
  /** Confidence is deterministic and stays in [0, 1]. */
  readonly confidence: number;
  readonly evidence: string;
}

export interface CharacterBoneRoleAmbiguity {
  readonly role: CharacterBoneRole;
  readonly candidates: readonly { readonly boneId: string; readonly boneName: string; readonly confidence: number }[];
}

export interface CharacterRigInference {
  readonly matches: readonly CharacterBoneRoleMatch[];
  readonly ambiguousRoles: readonly CharacterBoneRoleAmbiguity[];
  readonly unmatchedRoles: readonly CharacterBoneRole[];
}

interface RoleRule {
  readonly role: CharacterBoneRole;
  readonly phrases: readonly string[];
  readonly side?: 'left' | 'right';
}

const ROLE_RULES: readonly RoleRule[] = [
  { role: 'root', phrases: ['root', 'master root', 'character root'] },
  { role: 'pelvis', phrases: ['pelvis', 'hip', 'hips', 'panggul'] },
  { role: 'spine', phrases: ['spine', 'torso', 'chest', 'body', 'badan', 'tulang belakang'] },
  { role: 'neck', phrases: ['neck', 'leher'] },
  { role: 'head', phrases: ['head', 'skull', 'kepala'] },
  { role: 'leftEye', side: 'left', phrases: ['eye', 'eyes', 'mata'] },
  { role: 'rightEye', side: 'right', phrases: ['eye', 'eyes', 'mata'] },
  { role: 'leftEyelid', side: 'left', phrases: ['eyelid', 'eye lid', 'kelopak mata'] },
  { role: 'rightEyelid', side: 'right', phrases: ['eyelid', 'eye lid', 'kelopak mata'] },
  { role: 'leftEyebrow', side: 'left', phrases: ['eyebrow', 'brow', 'alis'] },
  { role: 'rightEyebrow', side: 'right', phrases: ['eyebrow', 'brow', 'alis'] },
  { role: 'jaw', phrases: ['jaw', 'mandible', 'rahang'] },
  { role: 'mouth', phrases: ['mouth', 'lip', 'lips', 'mulut'] },
  { role: 'nose', phrases: ['nose', 'hidung'] },
  { role: 'leftArm', side: 'left', phrases: ['arm', 'arms', 'upper arm', 'lower arm', 'lengan', 'bicep', 'elbow'] },
  { role: 'rightArm', side: 'right', phrases: ['arm', 'arms', 'upper arm', 'lower arm', 'lengan', 'bicep', 'elbow'] },
  { role: 'leftHand', side: 'left', phrases: ['hand', 'hands', 'wrist', 'palm', 'tangan'] },
  { role: 'rightHand', side: 'right', phrases: ['hand', 'hands', 'wrist', 'palm', 'tangan'] },
  { role: 'leftLeg', side: 'left', phrases: ['leg', 'legs', 'thigh', 'calf', 'kaki'] },
  { role: 'rightLeg', side: 'right', phrases: ['leg', 'legs', 'thigh', 'calf', 'kaki'] },
  { role: 'leftFoot', side: 'left', phrases: ['foot', 'feet', 'ankle', 'telapak'] },
  { role: 'rightFoot', side: 'right', phrases: ['foot', 'feet', 'ankle', 'telapak'] },
];

function tokenizeBoneName(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function hasPhrase(tokens: readonly string[], phrase: string): boolean {
  const expected = phrase.split(' ');
  for (let start = 0; start <= tokens.length - expected.length; start += 1) {
    if (expected.every((token, index) => tokens[start + index] === token)) return true;
  }
  return false;
}

function hasSide(tokens: readonly string[], side: 'left' | 'right'): boolean {
  return side === 'left'
    ? tokens.some((token) => token === 'left' || token === 'l' || token === 'kiri')
    : tokens.some((token) => token === 'right' || token === 'r' || token === 'kanan');
}

function scoreBoneForRole(bone: RigBone, rule: RoleRule): { confidence: number; evidence: string } | null {
  const tokens = tokenizeBoneName(bone.name);
  if (rule.side && !hasSide(tokens, rule.side)) return null;
  const matchingPhrase = rule.phrases.find((phrase) => hasPhrase(tokens, phrase));
  if (!matchingPhrase) return null;
  const confidence = matchingPhrase === rule.phrases[0] ? 0.97 : 0.91;
  return { confidence, evidence: `name contains “${matchingPhrase}”` };
}

/**
 * Infer conventional character-bone roles from authored bone names.
 *
 * This is intentionally conservative: it never guesses from screen position or
 * array order, and it reports close matches instead of silently choosing one.
 * The source rig is never mutated.
 */
export function inferCharacterRigRoles(rig: RigDefinition | null | undefined): CharacterRigInference {
  if (!rig?.bones?.length) {
    return { matches: [], ambiguousRoles: [], unmatchedRoles: [...CHARACTER_BONE_ROLE_ORDER] };
  }

  const matches: CharacterBoneRoleMatch[] = [];
  const ambiguousRoles: CharacterBoneRoleAmbiguity[] = [];
  const unmatchedRoles: CharacterBoneRole[] = [];

  for (const rule of ROLE_RULES) {
    const ranked = rig.bones
      .map((bone, index) => {
        const score = scoreBoneForRole(bone, rule);
        return score ? { bone, index, ...score } : null;
      })
      .filter((candidate): candidate is { bone: RigBone; index: number; confidence: number; evidence: string } => candidate !== null)
      .sort((a, b) => b.confidence - a.confidence || a.index - b.index);

    if (ranked.length === 0) {
      unmatchedRoles.push(rule.role);
      continue;
    }

    const top = ranked[0];
    const tied = ranked.filter((candidate) => top.confidence - candidate.confidence < 0.07);
    if (tied.length > 1) {
      ambiguousRoles.push({
        role: rule.role,
        candidates: tied.map(({ bone, confidence }) => ({
          boneId: bone.id,
          boneName: bone.name,
          confidence,
        })),
      });
      continue;
    }

    matches.push({
      role: rule.role,
      boneId: top.bone.id,
      boneName: top.bone.name,
      confidence: top.confidence,
      evidence: top.evidence,
    });
  }

  return { matches, ambiguousRoles, unmatchedRoles };
}

/**
 * Returns the safest default bone for a State Machine Aim constraint.
 * Named head/neck/eye bones take precedence over a generic leaf bone.
 */
export function resolvePreferredCharacterAimBone(
  rig: RigDefinition | null | undefined,
): RigBone | undefined {
  if (!rig?.bones?.length) return undefined;
  const byId = new Map(rig.bones.map((bone) => [bone.id, bone]));
  const inference = inferCharacterRigRoles(rig);
  const preferredRoles: readonly CharacterBoneRole[] = [
    'head',
    'neck',
    'leftEye',
    'rightEye',
  ];

  for (const role of preferredRoles) {
    const match = inference.matches.find((entry) => entry.role === role);
    const bone = match ? byId.get(match.boneId) : undefined;
    if (bone && (bone.joint.type === 'hinge' || bone.joint.type === 'free')) return bone;
  }

  const parentIds = new Set(rig.bones.map((bone) => bone.parentBoneId).filter((id): id is string => Boolean(id)));
  return [...rig.bones].reverse().find((bone) =>
    !parentIds.has(bone.id) && (bone.joint.type === 'hinge' || bone.joint.type === 'free'),
  ) ?? [...rig.bones].reverse().find((bone) => bone.joint.type === 'hinge' || bone.joint.type === 'free');
}
