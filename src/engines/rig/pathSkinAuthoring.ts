import type {
  BonePathPointWeights,
  BonePathSkinBinding,
  PathNode,
  RigDefinition,
} from '../../core/document/types';
import { createPathSkinTopology, MAX_PATH_SKIN_INFLUENCES } from '../../core/document/pathSkinning';

export interface BindPathToRigResult {
  readonly ok: boolean;
  readonly rig: RigDefinition;
  readonly binding?: BonePathSkinBinding;
  readonly replacedPrevious?: boolean;
  readonly reason?: string;
}

let pathSkinBindingSequence = 1;

function generatePathSkinBindingId(existingIds: ReadonlySet<string>): string {
  const random = globalThis.crypto?.randomUUID?.()?.slice(0, 8);
  let candidate = 'skin-bind-' + (random ?? (Date.now().toString(36) + '-' + pathSkinBindingSequence++));
  while (existingIds.has(candidate)) {
    candidate = 'skin-bind-' + Date.now().toString(36) + '-' + pathSkinBindingSequence++;
  }
  return candidate;
}

/** Canonicalizes a point's influence list without rounding away small positive weights. */
export function normalizePathSkinInfluences(
  influences: readonly { boneId: string; weight: number }[],
): { ok: true; influences: Array<{ boneId: string; weight: number }> } | { ok: false; reason: string } {
  if (influences.length === 0 || influences.length > MAX_PATH_SKIN_INFLUENCES) {
    return { ok: false, reason: 'Each path point requires between 1 and 4 bone influences.' };
  }

  const seen = new Set<string>();
  const positive: Array<{ boneId: string; weight: number }> = [];
  for (const influence of influences) {
    if (!influence || typeof influence.boneId !== 'string' || !influence.boneId.trim()) {
      return { ok: false, reason: 'A path skin influence references an empty bone ID.' };
    }
    if (seen.has(influence.boneId)) {
      return { ok: false, reason: 'A bone can only influence a path point once.' };
    }
    if (!Number.isFinite(influence.weight) || influence.weight < 0) {
      return { ok: false, reason: 'Path skin weights must be finite and non-negative.' };
    }
    seen.add(influence.boneId);
    if (influence.weight > 0) positive.push({ boneId: influence.boneId, weight: influence.weight });
  }

  if (positive.length === 0) {
    return { ok: false, reason: 'At least one path skin influence must have a positive weight.' };
  }
  const total = positive.reduce((sum, influence) => sum + influence.weight, 0);
  if (!Number.isFinite(total) || total <= 0) {
    return { ok: false, reason: 'Path skin influence weights have an invalid total.' };
  }

  let accumulated = 0;
  const normalized = positive.map((influence, index) => {
    const weight = index === positive.length - 1
      ? Math.max(0, 1 - accumulated)
      : influence.weight / total;
    accumulated += weight;
    return { boneId: influence.boneId, weight };
  });
  return { ok: true, influences: normalized };
}

/**
 * Creates or replaces a PathNode skin binding by stable point IDs. This authors data only;
 * it does not activate deformation or change the existing rigid binding runtime.
 */
export function bindPathPointsToRig(
  rig: RigDefinition,
  node: PathNode,
  pointWeightsInput: readonly BonePathPointWeights[],
  options: { bindingId?: string; now?: string } = {},
): BindPathToRigResult {
  if (!node || node.type !== 'path' || !node.id) {
    return { ok: false, rig, reason: 'Skin binding requires a valid PathNode target.' };
  }
  if (rig.bindings.some((binding) => binding.targetNodeId === node.id)) {
    return { ok: false, rig, reason: 'The target PathNode already has a rigid binding in this rig.' };
  }

  const topology = createPathSkinTopology(node);
  if (!topology) {
    return { ok: false, rig, reason: 'PathNode point IDs must be present and unique across all contours.' };
  }
  if (pointWeightsInput.length === 0) {
    return { ok: false, rig, reason: 'Select at least one path point to skin.' };
  }

  const boneIds = new Set(rig.bones.map((bone) => bone.id));
  const pointIds = new Set<string>();
  const pointWeights: BonePathPointWeights[] = [];
  for (const pointWeight of pointWeightsInput) {
    if (!pointWeight || !topology.pointIds.has(pointWeight.pointId)) {
      return { ok: false, rig, reason: 'A skin weight references a path point that does not exist.' };
    }
    if (pointIds.has(pointWeight.pointId)) {
      return { ok: false, rig, reason: 'A path point can only have one weight set per skin binding.' };
    }
    pointIds.add(pointWeight.pointId);

    const normalized = normalizePathSkinInfluences(pointWeight.influences);
    if (!normalized.ok) return { ok: false, rig, reason: normalized.reason };
    if (normalized.influences.some((influence) => !boneIds.has(influence.boneId))) {
      return { ok: false, rig, reason: 'A path skin influence references a bone outside this rig.' };
    }
    pointWeights.push({ pointId: pointWeight.pointId, influences: normalized.influences });
  }

  const existing = rig.pathSkinBindings?.find((binding) => binding.targetNodeId === node.id);
  const existingIds = new Set([
    ...rig.bindings.map((binding) => binding.id),
    ...(rig.pathSkinBindings ?? []).map((binding) => binding.id),
  ]);
  const binding: BonePathSkinBinding = {
    id: options.bindingId ?? existing?.id ?? generatePathSkinBindingId(existingIds),
    targetNodeId: node.id,
    topologySignature: topology.signature,
    pointWeights,
  };
  if (existingIds.has(binding.id) && binding.id !== existing?.id) {
    return { ok: false, rig, reason: 'The requested path skin binding ID is already in use.' };
  }

  const pathSkinBindings = existing
    ? rig.pathSkinBindings!.map((item) => item.targetNodeId === node.id ? binding : item)
    : [...(rig.pathSkinBindings ?? []), binding];

  return {
    ok: true,
    rig: {
      ...rig,
      pathSkinBindings,
      updatedAt: options.now ?? new Date().toISOString(),
    },
    binding,
    replacedPrevious: Boolean(existing),
  };
}

/** Removes a PathNode skin binding while preserving all other rig data. */
export function unbindPathFromRig(
  rig: RigDefinition,
  targetNodeId: string,
  now = new Date().toISOString(),
): { rig: RigDefinition; removed: boolean } {
  const current = rig.pathSkinBindings ?? [];
  const next = current.filter((binding) => binding.targetNodeId !== targetNodeId);
  if (next.length === current.length) return { rig, removed: false };

  const nextRig: RigDefinition = { ...rig, updatedAt: now };
  if (next.length > 0) nextRig.pathSkinBindings = next;
  else delete nextRig.pathSkinBindings;
  return { rig: nextRig, removed: true };
}
