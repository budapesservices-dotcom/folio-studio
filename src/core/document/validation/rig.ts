import type { RigDefinition } from '../types';
import { isFiniteNumber, isOptionalFiniteNumber, isRecord, isString } from './primitives';
import { MAX_PATH_SKIN_INFLUENCES, PATH_SKIN_TOPOLOGY_SIGNATURE_PREFIX } from '../pathSkinning';

const VALID_BONE_JOINT_TYPES = new Set(['fixed', 'hinge', 'slider', 'free']);
const VALID_BONE_BINDING_KINDS = new Set(['rigid']);

function isValidMinMaxLimits(minVal: unknown, maxVal: unknown, mustBePositive = false): boolean {
  if (!isOptionalFiniteNumber(minVal) || !isOptionalFiniteNumber(maxVal)) return false;
  if (mustBePositive && minVal !== undefined && (minVal as number) <= 0) return false;
  if (mustBePositive && maxVal !== undefined && (maxVal as number) <= 0) return false;
  if (minVal !== undefined && maxVal !== undefined && (minVal as number) > (maxVal as number)) return false;
  return true;
}

function isBoneBehaviorCapabilities(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const allowed = new Set([
    'anchor',
    'rigid',
    'stretch',
    'squashStretch',
    'elasticSpring',
    'segmentedChain',
  ]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return false;
    if (value[key] !== undefined && typeof value[key] !== 'boolean') return false;
  }
  return true;
}

function isRigBone(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (!isString(value.id) || value.id.trim().length === 0) return false;
  if (!isString(value.name)) return false;
  if (value.parentBoneId !== null && (!isString(value.parentBoneId) || value.parentBoneId.trim().length === 0)) {
    return false;
  }
  if (value.attachRatio !== undefined) {
    if (!isFiniteNumber(value.attachRatio) || value.attachRatio < 0 || value.attachRatio > 1) return false;
  }
  if (!isRecord(value.restPose)) return false;
  const rp = value.restPose;
  if (
    !isFiniteNumber(rp.x) ||
    !isFiniteNumber(rp.y) ||
    !isFiniteNumber(rp.rotationDeg) ||
    !isFiniteNumber(rp.length) || rp.length <= 0 ||
    (rp.scaleX !== undefined && (!isFiniteNumber(rp.scaleX) || rp.scaleX <= 0)) ||
    (rp.scaleY !== undefined && (!isFiniteNumber(rp.scaleY) || rp.scaleY <= 0))
  ) {
    return false;
  }
  if (!isRecord(value.joint) || !isString(value.joint.type) || !VALID_BONE_JOINT_TYPES.has(value.joint.type)) {
    return false;
  }
  if (value.joint.sliderAxis !== undefined) {
    if (
      !isRecord(value.joint.sliderAxis) ||
      !isFiniteNumber(value.joint.sliderAxis.x) ||
      !isFiniteNumber(value.joint.sliderAxis.y) ||
      Math.hypot(value.joint.sliderAxis.x, value.joint.sliderAxis.y) < 1e-8
    ) {
      return false;
    }
  }
  if (value.joint.limits !== undefined) {
    if (!isRecord(value.joint.limits)) return false;
    const lim = value.joint.limits;
    if (
      !isValidMinMaxLimits(lim.minRotationDeg, lim.maxRotationDeg) ||
      !isValidMinMaxLimits(lim.minTranslate, lim.maxTranslate) ||
      !isValidMinMaxLimits(lim.minTranslateX, lim.maxTranslateX) ||
      !isValidMinMaxLimits(lim.minTranslateY, lim.maxTranslateY) ||
      !isValidMinMaxLimits(lim.minStretch, lim.maxStretch, true)
    ) {
      return false;
    }
  }
  if (!isBoneBehaviorCapabilities(value.capabilities)) return false;
  if (value.spring !== undefined) {
    if (!isRecord(value.spring)) return false;
    const spring = value.spring;
    const allowedSpringKeys = new Set(['stiffness', 'damping', 'mass', 'rotation', 'translation', 'maxOffset']);
    if (Object.keys(spring).some((key) => !allowedSpringKeys.has(key))) return false;
    if (spring.stiffness !== undefined && (!isFiniteNumber(spring.stiffness) || spring.stiffness <= 0)) return false;
    if (spring.damping !== undefined && (!isFiniteNumber(spring.damping) || spring.damping < 0)) return false;
    if (spring.mass !== undefined && (!isFiniteNumber(spring.mass) || spring.mass <= 0)) return false;
    if (spring.maxOffset !== undefined && (!isFiniteNumber(spring.maxOffset) || spring.maxOffset <= 0)) return false;
    if (spring.rotation !== undefined && typeof spring.rotation !== 'boolean') return false;
    if (spring.translation !== undefined && typeof spring.translation !== 'boolean') return false;
  }
  return true;
}

function isBoneBinding(value: unknown, boneIds: ReadonlySet<string>): boolean {
  if (!isRecord(value)) return false;
  if (!isString(value.id) || value.id.trim().length === 0) return false;
  if (!isString(value.kind) || !VALID_BONE_BINDING_KINDS.has(value.kind)) return false;
  if (!isString(value.boneId) || !boneIds.has(value.boneId)) return false;
  if (!isString(value.targetNodeId) || value.targetNodeId.trim().length === 0) return false;
  if (
    !isFiniteNumber(value.offsetX) ||
    !isFiniteNumber(value.offsetY) ||
    !isFiniteNumber(value.rotationOffsetDeg)
  ) {
    return false;
  }
  if (value.inheritScale !== undefined && typeof value.inheritScale !== 'boolean') return false;
  if (value.bindWidth !== undefined && (!isFiniteNumber(value.bindWidth) || value.bindWidth <= 0)) return false;
  if (value.bindHeight !== undefined && (!isFiniteNumber(value.bindHeight) || value.bindHeight <= 0)) return false;
  return true;
}

export function isBonePathSkinBinding(value: unknown, boneIds: ReadonlySet<string>): boolean {
  if (!isRecord(value)) return false;
  if (!isString(value.id) || !value.id.trim()) return false;
  if (!isString(value.targetNodeId) || !value.targetNodeId.trim()) return false;
  if (
    !isString(value.topologySignature) ||
    !value.topologySignature.startsWith(PATH_SKIN_TOPOLOGY_SIGNATURE_PREFIX)
  ) return false;
  if (!Array.isArray(value.pointWeights) || value.pointWeights.length === 0) return false;

  const pointIds = new Set<string>();
  for (const pointWeight of value.pointWeights) {
    if (
      !isRecord(pointWeight) ||
      !isString(pointWeight.pointId) ||
      !pointWeight.pointId.trim() ||
      !Array.isArray(pointWeight.influences) ||
      pointWeight.influences.length === 0 ||
      pointWeight.influences.length > MAX_PATH_SKIN_INFLUENCES
    ) return false;
    if (pointIds.has(pointWeight.pointId)) return false;
    pointIds.add(pointWeight.pointId);

    const influenceBoneIds = new Set<string>();
    let totalWeight = 0;
    for (const influence of pointWeight.influences) {
      if (
        !isRecord(influence) ||
        !isString(influence.boneId) ||
        !boneIds.has(influence.boneId) ||
        influenceBoneIds.has(influence.boneId) ||
        !isFiniteNumber(influence.weight) ||
        influence.weight <= 0 ||
        influence.weight > 1
      ) return false;
      influenceBoneIds.add(influence.boneId);
      totalWeight += influence.weight;
    }
    if (!Number.isFinite(totalWeight) || Math.abs(totalWeight - 1) > 1e-3) return false;
  }
  return true;
}

export function isRigDefinition(value: unknown): value is RigDefinition {
  if (!isRecord(value)) return false;
  if (!isString(value.id) || value.id.trim().length === 0) return false;
  if (!isString(value.name)) return false;
  if (value.schemaVersion !== 1) return false;
  if (!isString(value.rootBoneId) || value.rootBoneId.trim().length === 0) return false;
  if (!isRecord(value.rootAnchor)) return false;
  if (
    !isFiniteNumber(value.rootAnchor.x) ||
    !isFiniteNumber(value.rootAnchor.y) ||
    (value.rootAnchor.rotationDeg !== undefined && !isFiniteNumber(value.rootAnchor.rotationDeg)) ||
    (value.rootAnchor.pinned !== undefined && typeof value.rootAnchor.pinned !== 'boolean')
  ) {
    return false;
  }
  if (value.createdAt !== undefined && !isString(value.createdAt)) return false;
  if (value.updatedAt !== undefined && !isString(value.updatedAt)) return false;
  if (!Array.isArray(value.bones) || value.bones.length === 0) return false;
  if (!Array.isArray(value.bindings)) return false;

  const boneIds = new Set<string>();
  const parentById = new Map<string, string | null>();
  for (let i = 0; i < value.bones.length; i += 1) {
    const bone = value.bones[i];
    if (!isRigBone(bone)) return false;
    const boneRec = bone as { id: string; parentBoneId: string | null };
    if (boneIds.has(boneRec.id)) return false;
    boneIds.add(boneRec.id);
    parentById.set(boneRec.id, boneRec.parentBoneId);
  }

  if (!boneIds.has(value.rootBoneId) || parentById.get(value.rootBoneId) !== null) return false;

  // Verify every parent exists and hierarchy is strictly acyclic
  for (const [boneId, parentId] of parentById.entries()) {
    if (parentId === null) continue;
    if (parentId === boneId || !boneIds.has(parentId)) return false;
    const visited = new Set<string>([boneId]);
    let cur: string | null = parentId;
    while (cur !== null) {
      if (visited.has(cur)) return false;
      visited.add(cur);
      cur = parentById.get(cur) ?? null;
    }
  }

  const bindingIds = new Set<string>();
  for (let i = 0; i < value.bindings.length; i += 1) {
    const binding = value.bindings[i];
    if (!isBoneBinding(binding, boneIds)) return false;
    const bId = (binding as { id: string }).id;
    if (bindingIds.has(bId)) return false;
    bindingIds.add(bId);
  }

  if (value.pathSkinBindings !== undefined) {
    if (!Array.isArray(value.pathSkinBindings)) return false;
    const skinTargets = new Set<string>();
    for (const binding of value.pathSkinBindings) {
      if (!isBonePathSkinBinding(binding, boneIds)) return false;
      const typedBinding = binding as { id: string; targetNodeId: string };
      if (bindingIds.has(typedBinding.id) || skinTargets.has(typedBinding.targetNodeId)) return false;
      if (value.bindings.some((rigid) => rigid.targetNodeId === typedBinding.targetNodeId)) return false;
      bindingIds.add(typedBinding.id);
      skinTargets.add(typedBinding.targetNodeId);
    }
  }

  return true;
}

export function isRigList(value: unknown): value is RigDefinition[] {
  if (!Array.isArray(value)) return false;
  const rigIds = new Set<string>();
  for (let i = 0; i < value.length; i += 1) {
    const rig = value[i];
    if (!isRigDefinition(rig)) return false;
    if (rigIds.has(rig.id)) return false;
    rigIds.add(rig.id);
  }
  return true;
}

export { validateDocumentPathSkinBindings } from '../pathSkinning';
