import type {
  BonePathPointWeights,
  BonePathSkinBinding,
  DesignNode,
  PathNode,
  RigDefinition,
} from './types';

export const MAX_PATH_SKIN_INFLUENCES = 4;
export const PATH_SKIN_TOPOLOGY_SIGNATURE_PREFIX = 'folio-path-topology:v1:';

export interface PathSkinTopology {
  readonly signature: string;
  readonly pointIds: ReadonlySet<string>;
}

export interface PathSkinBindingIssue {
  readonly code:
    | 'MISSING_TARGET_NODE'
    | 'TARGET_NOT_PATH'
    | 'INVALID_PATH_POINT_IDS'
    | 'TOPOLOGY_MISMATCH'
    | 'MISSING_POINT_ID';
  readonly bindingId: string;
  readonly targetNodeId: string;
  readonly pointId?: string;
  readonly message: string;
}

export interface PathSkinBindingValidationResult {
  readonly valid: boolean;
  readonly issues: readonly PathSkinBindingIssue[];
}

export interface PathSkinReconciliationResult {
  readonly rig: RigDefinition;
  readonly changed: boolean;
  readonly removedBindingCount: number;
  readonly removedPointWeightCount: number;
}

function collectPathContours(node: PathNode): Array<{ closed: boolean; pointIds: string[] }> | null {
  const pointIds = new Set<string>();
  const collect = (points: readonly { id: string }[], closed: boolean) => {
    if (points.length === 0) return null;
    const ids: string[] = [];
    for (const point of points) {
      if (typeof point.id !== 'string' || !point.id.trim() || pointIds.has(point.id)) return null;
      pointIds.add(point.id);
      ids.push(point.id);
    }
    return { closed, pointIds: ids };
  };

  const main = collect(node.points, node.closed);
  if (!main) return null;
  const contours = [main];
  for (const subpath of node.subpaths ?? []) {
    const contour = collect(subpath.points, subpath.closed);
    if (!contour) return null;
    contours.push(contour);
  }
  return contours;
}

/**
 * Creates a stable topology signature from PathNode point IDs and contour structure.
 * Coordinates and Bezier handle values are intentionally excluded so ordinary point
 * dragging does not invalidate weights. Compound subpath order is canonicalized while
 * point order inside each contour remains significant.
 */
export function createPathSkinTopology(node: PathNode): PathSkinTopology | null {
  const contours = collectPathContours(node);
  if (!contours) return null;

  const [main, ...subpaths] = contours;
  const canonicalSubpaths = [...subpaths].sort((a, b) => {
    const left = JSON.stringify(a);
    const right = JSON.stringify(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });
  const signaturePayload = { main, subpaths: canonicalSubpaths };
  const pointIds = new Set<string>();
  for (const contour of contours) {
    for (const pointId of contour.pointIds) pointIds.add(pointId);
  }
  return {
    signature: PATH_SKIN_TOPOLOGY_SIGNATURE_PREFIX + JSON.stringify(signaturePayload),
    pointIds,
  };
}

/** Validates skin target references against the current document's actual PathNodes. */
export function validateRigPathSkinBindingsAgainstNodes(
  rig: Pick<RigDefinition, 'pathSkinBindings'>,
  nodes: readonly DesignNode[],
): PathSkinBindingValidationResult {
  const bindings = rig.pathSkinBindings ?? [];
  if (bindings.length === 0) return { valid: true, issues: [] };

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const issues: PathSkinBindingIssue[] = [];
  for (const binding of bindings) {
    const target = nodeById.get(binding.targetNodeId);
    if (!target) {
      issues.push({
        code: 'MISSING_TARGET_NODE',
        bindingId: binding.id,
        targetNodeId: binding.targetNodeId,
        message: 'Skin binding "' + binding.id + '" targets missing node "' + binding.targetNodeId + '".',
      });
      continue;
    }
    if (target.type !== 'path') {
      issues.push({
        code: 'TARGET_NOT_PATH',
        bindingId: binding.id,
        targetNodeId: binding.targetNodeId,
        message: 'Skin binding "' + binding.id + '" requires a PathNode target.',
      });
      continue;
    }

    const topology = createPathSkinTopology(target);
    if (!topology) {
      issues.push({
        code: 'INVALID_PATH_POINT_IDS',
        bindingId: binding.id,
        targetNodeId: binding.targetNodeId,
        message: 'Path "' + target.id + '" contains empty, duplicated, or missing point IDs.',
      });
      continue;
    }
    if (binding.topologySignature !== topology.signature) {
      issues.push({
        code: 'TOPOLOGY_MISMATCH',
        bindingId: binding.id,
        targetNodeId: binding.targetNodeId,
        message: 'Skin binding "' + binding.id + '" was authored against a different PathNode topology.',
      });
    }
    for (const pointWeight of binding.pointWeights) {
      if (!topology.pointIds.has(pointWeight.pointId)) {
        issues.push({
          code: 'MISSING_POINT_ID',
          bindingId: binding.id,
          targetNodeId: binding.targetNodeId,
          pointId: pointWeight.pointId,
          message: 'Skin binding "' + binding.id + '" references missing path point "' + pointWeight.pointId + '".',
        });
      }
    }
  }
  return { valid: issues.length === 0, issues };
}

/**
 * Enforces PathNode skin ownership across a whole document, not just inside one rig.
 * A path can have one skin owner and cannot simultaneously be rigid-bound in any rig.
 */
export function validateDocumentPathSkinBindings(
  rigs: readonly RigDefinition[],
  nodes: readonly DesignNode[],
): boolean {
  const rigidTargets = new Set<string>();
  const skinTargets = new Set<string>();
  for (const rig of rigs) {
    for (const binding of rig.bindings) rigidTargets.add(binding.targetNodeId);
  }
  for (const rig of rigs) {
    if (!validateRigPathSkinBindingsAgainstNodes(rig, nodes).valid) return false;
    for (const binding of rig.pathSkinBindings ?? []) {
      if (skinTargets.has(binding.targetNodeId) || rigidTargets.has(binding.targetNodeId)) return false;
      skinTargets.add(binding.targetNodeId);
    }
  }
  return true;
}

/**
 * Reconciles skin weights after a PathNode edit. Weights are keyed by stable point ID,
 * so surviving points retain their influences through coordinate edits and reorderings.
 * Deleted points are removed; newly inserted points remain unweighted until authored.
 */
export function reconcileRigPathSkinBindings(
  rig: RigDefinition,
  nodes: readonly DesignNode[],
  validNodeIds?: ReadonlySet<string>,
  updatedAt = new Date().toISOString(),
): PathSkinReconciliationResult {
  const current = rig.pathSkinBindings;
  if (!current || current.length === 0) {
    return { rig, changed: false, removedBindingCount: 0, removedPointWeightCount: 0 };
  }

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const nextBindings: BonePathSkinBinding[] = [];
  let removedBindingCount = 0;
  let removedPointWeightCount = 0;
  let changed = false;

  for (const binding of current) {
    if (validNodeIds && !validNodeIds.has(binding.targetNodeId)) {
      removedBindingCount += 1;
      changed = true;
      continue;
    }
    const target = nodeById.get(binding.targetNodeId);
    if (!target || target.type !== 'path') {
      removedBindingCount += 1;
      changed = true;
      continue;
    }
    const topology = createPathSkinTopology(target);
    if (!topology) {
      removedBindingCount += 1;
      changed = true;
      continue;
    }

    const pointWeights = binding.pointWeights.filter((entry) => topology.pointIds.has(entry.pointId));
    const removedForBinding = binding.pointWeights.length - pointWeights.length;
    removedPointWeightCount += removedForBinding;
    if (pointWeights.length === 0) {
      removedBindingCount += 1;
      changed = true;
      continue;
    }

    if (removedForBinding > 0 || binding.topologySignature !== topology.signature) {
      changed = true;
      nextBindings.push({
        ...binding,
        topologySignature: topology.signature,
        pointWeights,
      });
    } else {
      nextBindings.push(binding);
    }
  }

  if (!changed) {
    return { rig, changed: false, removedBindingCount: 0, removedPointWeightCount: 0 };
  }

  const nextRig: RigDefinition = { ...rig, updatedAt };
  if (nextBindings.length > 0) nextRig.pathSkinBindings = nextBindings;
  else delete nextRig.pathSkinBindings;

  return {
    rig: nextRig,
    changed: true,
    removedBindingCount,
    removedPointWeightCount,
  };
}

/** Removes deleted-bone influences and renormalizes every surviving point's weights. */
export function removeBonesFromPathSkinBindings(
  bindings: readonly BonePathSkinBinding[] | undefined,
  deletedBoneIds: ReadonlySet<string>,
): {
  readonly bindings: BonePathSkinBinding[] | undefined;
  readonly changed: boolean;
  readonly removedBindingCount: number;
  readonly removedPointWeightCount: number;
  readonly removedInfluenceCount: number;
} {
  if (!bindings || bindings.length === 0 || deletedBoneIds.size === 0) {
    return {
      bindings: bindings as BonePathSkinBinding[] | undefined,
      changed: false,
      removedBindingCount: 0,
      removedPointWeightCount: 0,
      removedInfluenceCount: 0,
    };
  }

  const nextBindings: BonePathSkinBinding[] = [];
  let changed = false;
  let removedBindingCount = 0;
  let removedPointWeightCount = 0;
  let removedInfluenceCount = 0;

  for (const binding of bindings) {
    const pointWeights: BonePathPointWeights[] = [];
    for (const point of binding.pointWeights) {
      const influences = point.influences.filter((item) => !deletedBoneIds.has(item.boneId));
      const removed = point.influences.length - influences.length;
      if (removed === 0) {
        pointWeights.push(point);
        continue;
      }

      changed = true;
      removedInfluenceCount += removed;
      if (influences.length === 0) {
        removedPointWeightCount += 1;
        continue;
      }

      const total = influences.reduce((sum, item) => sum + item.weight, 0);
      if (!Number.isFinite(total) || total <= 0) {
        removedPointWeightCount += 1;
        continue;
      }

      let accumulated = 0;
      const normalized = influences.map((item, index) => {
        const weight = index === influences.length - 1
          ? Math.max(0, 1 - accumulated)
          : item.weight / total;
        accumulated += weight;
        return { boneId: item.boneId, weight };
      });
      pointWeights.push({ ...point, influences: normalized });
    }

    if (pointWeights.length === 0) {
      changed = true;
      removedBindingCount += 1;
      continue;
    }
    nextBindings.push(
      pointWeights.length === binding.pointWeights.length
        ? binding
        : { ...binding, pointWeights },
    );
  }

  return {
    bindings: nextBindings.length > 0 ? nextBindings : undefined,
    changed,
    removedBindingCount,
    removedPointWeightCount,
    removedInfluenceCount,
  };
}
