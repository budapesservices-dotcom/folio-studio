import {
  isAnimationClip,
  isAnimationStateMachine,
  isCodeModuleList,
  isCustomEasingPresetList,
  isDesignTokenCollection,
  isLogicGraph,
  isRigDefinition,
} from '../../document/validation';
import type {
  AnimationCreateClipPayload,
  AnimationDeleteClipPayload,
  AnimationUpdateClipPayload,
  AnimationUpdateCustomEasingsPayload,
  AssetUpsertPayload,
  CodeUpdateModulesPayload,
  LogicCreateGraphPayload,
  LogicDeleteGraphPayload,
  LogicUpdateGraphPayload,
  RigCreatePayload,
  RigDeletePayload,
  RigUpdatePayload,
  StateMachineCreatePayload,
  StateMachineDeletePayload,
  StateMachineUpdatePayload,
  TokensUpdatePayload,
  PrototypeScopeUpdatePayload,
  PrototypeScopeMutation,
} from '../types';
import {
  isPrototypeStateDef,
  isPrototypeFollowActiveTargetConfig,
  isPrototypeMouseTrackingConfig,
  isPrototypeParentScopeInheritance,
  isPrototypeAnimationBinding,
} from '../../document/validation/prototype';
import { isActiveTargetBindingsMutationPayload } from './activeTargetBindings';
import {
  type ValidationOutcome,
  cloneRuntimeData,
  hasOnlyKeys,
  invalid,
  isFiniteNumber,
  isIsoTimestamp,
  isNonEmptyString,
  isRecord,
} from './runtime';
const ASSET_SHA256_PATTERN = /^[a-f0-9]{64}$/i;

export function validatePrototypeScopeUpdatePayload(
  value: unknown,
): ValidationOutcome<PrototypeScopeUpdatePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The prototype mutation must contain only plain own data properties within the runtime depth budget.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['scopeId', 'scopeKind', 'ownerId', 'mutation']) ||
      !isNonEmptyString(data.scopeId, 256) || !isNonEmptyString(data.ownerId, 128) ||
      (data.scopeKind !== 'page' && data.scopeKind !== 'component') || !isRecord(data.mutation)) {
    return invalid('INVALID_PAYLOAD', 'A prototype mutation requires a valid scoped owner and operation.');
  }
  const mutation = data.mutation;
  const kind = mutation.type;
  if (kind === 'state.create') {
    if (!hasOnlyKeys(mutation, ['type', 'state']) || !isPrototypeStateDef(mutation.state)) {
      return invalid('INVALID_PAYLOAD', 'Creating a prototype state requires a complete valid state definition.');
    }
  } else if (kind === 'state.reparent') {
    if (!hasOnlyKeys(mutation, ['type', 'stateId', 'parentStateId']) ||
        !isNonEmptyString(mutation.stateId, 128) ||
        !(mutation.parentStateId === null || isNonEmptyString(mutation.parentStateId, 128))) {
      return invalid('INVALID_PAYLOAD', 'Reparenting requires a state ID and a valid parent state ID or null.');
    }
  } else if (kind === 'state.delete-branch') {
    if (!hasOnlyKeys(mutation, ['type', 'stateId']) || !isNonEmptyString(mutation.stateId, 128)) {
      return invalid('INVALID_PAYLOAD', 'Deleting a prototype branch requires a root state ID.');
    }
  } else if (kind === 'state.active-target.set') {
    if (!hasOnlyKeys(mutation, ['type', 'stateId', 'nodeId']) ||
        !isNonEmptyString(mutation.stateId, 128) ||
        !(mutation.nodeId === null || isNonEmptyString(mutation.nodeId, 128))) {
      return invalid('INVALID_PAYLOAD', 'Setting an active target requires a state ID and a stable node ID or null.');
    }
  } else if (kind === 'scope.follow-active-target.set') {
    if (!hasOnlyKeys(mutation, ['type', 'config']) ||
        !(mutation.config === null || isPrototypeFollowActiveTargetConfig(mutation.config))) {
      return invalid('INVALID_PAYLOAD', 'The Follow Active Target configuration is malformed.');
    }
  } else if (kind === 'scope.active-target-bindings.set') {
    if (!hasOnlyKeys(mutation, ['type', 'bindings']) ||
        !isActiveTargetBindingsMutationPayload(mutation.bindings)) {
      return invalid('INVALID_PAYLOAD', 'Active target bindings must be null or a bounded list of unique item-to-state mappings.');
    }
  } else if (kind === 'scope.mouse-tracking.set') {
    if (!hasOnlyKeys(mutation, ['type', 'config']) ||
        !(mutation.config === null || isPrototypeMouseTrackingConfig(mutation.config))) {
      return invalid('INVALID_PAYLOAD', 'The Global Mouse Tracking configuration is malformed.');
    }
  } else if (kind === 'scope.parent-inheritance.set') {
    if (!hasOnlyKeys(mutation, ['type', 'config']) ||
        !(mutation.config === null || isPrototypeParentScopeInheritance(mutation.config))) {
      return invalid('INVALID_PAYLOAD', 'The Parent Scope Inheritance configuration is malformed.');
    }
  } else if (kind === 'scope.animation-binding.upsert') {
    if (!hasOnlyKeys(mutation, ['type', 'binding']) || !isPrototypeAnimationBinding(mutation.binding)) {
      return invalid('INVALID_PAYLOAD', 'A Prototype animation binding requires a complete typed definition.');
    }
  } else if (kind === 'scope.animation-binding.delete') {
    if (!hasOnlyKeys(mutation, ['type', 'bindingId']) || !isNonEmptyString(mutation.bindingId, 128)) {
      return invalid('INVALID_PAYLOAD', 'Deleting a Prototype animation binding requires a stable binding ID.');
    }
  } else if (kind === 'state.rename') {
    if (!hasOnlyKeys(mutation, ['type', 'stateId', 'name']) ||
        !isNonEmptyString(mutation.stateId, 128) || !isNonEmptyString(mutation.name, 160)) {
      return invalid('INVALID_PAYLOAD', 'Renaming a prototype state requires a state ID and non-empty name.');
    }
  } else if (kind === 'state.delete' || kind === 'initial.set') {
    if (!hasOnlyKeys(mutation, ['type', 'stateId']) || !isNonEmptyString(mutation.stateId, 128)) {
      return invalid('INVALID_PAYLOAD', 'This prototype state operation requires a valid state ID.');
    }
  } else if (kind === 'override.upsert') {
    const allowed = ['x', 'y', 'width', 'height', 'rotation', 'opacity', 'visible', 'fill', 'stroke',
      'strokeWidth', 'text', 'style', 'effects', 'cssFilters', 'surface3d', 'transformOrigin',
      'scaleX', 'scaleY', 'visualOffset', 'customPivot', 'radius', 'fontSize', 'fontWeight',
      'letterSpacing', 'lineHeight', 'textAlign', 'textTransform'];
    if (!hasOnlyKeys(mutation, ['type', 'stateId', 'nodeId', 'properties']) ||
        !isNonEmptyString(mutation.stateId, 128) || !isNonEmptyString(mutation.nodeId, 128) ||
        !isRecord(mutation.properties) || Object.keys(mutation.properties).length === 0 ||
        Object.keys(mutation.properties).length > 64 ||
        Object.keys(mutation.properties).some((key) => !allowed.includes(key))) {
      return invalid('INVALID_PAYLOAD', 'A property override requires a stable nodeId and an allowlisted set of properties.');
    }
  } else if (kind === 'override.reset') {
    if (!hasOnlyKeys(mutation, ['type', 'stateId', 'nodeId']) ||
        !isNonEmptyString(mutation.stateId, 128) || !isNonEmptyString(mutation.nodeId, 128)) {
      return invalid('INVALID_PAYLOAD', 'Resetting a property override requires stateId and nodeId.');
    }
  } else if (kind === 'graph.position') {
    if (!hasOnlyKeys(mutation, ['type', 'stateId', 'position', 'coalesceKey']) ||
        !isNonEmptyString(mutation.stateId, 128) || !isRecord(mutation.position) ||
        !hasOnlyKeys(mutation.position, ['x', 'y']) ||
        !isFiniteNumber(mutation.position.x) || !isFiniteNumber(mutation.position.y) ||
        (mutation.coalesceKey !== undefined && !isNonEmptyString(mutation.coalesceKey, 160))) {
      return invalid('INVALID_PAYLOAD', 'A graph-position update requires finite coordinates and an optional coalesceKey.');
    }
  } else if (kind === 'transition.create' || kind === 'transition.update' ||
      kind === 'transition.delete' || kind === 'transition.custom-logic.detach' ||
      kind === 'transition.custom-logic.attach' || kind === 'transition.custom-logic.update') {
    const create = kind === 'transition.create', update = kind === 'transition.update';
    const customLogic = kind === 'transition.custom-logic.attach' || kind === 'transition.custom-logic.update';
    const edge = mutation.edge, patch = mutation.patch;
    const addressValid = create
      ? isRecord(edge) && isNonEmptyString(edge.id, 128) && isNonEmptyString(edge.sourceStateId, 128) &&
        (edge.targetStateId === undefined || isNonEmptyString(edge.targetStateId, 128))
      : isNonEmptyString(mutation.transitionId, 128);
    const patchValid = !update || (isRecord(patch) && Object.keys(patch).length > 0 &&
      hasOnlyKeys(patch, ['sourceStateId', 'sourceNodeId', 'targetStateId', 'trigger', 'action', 'motion']) &&
      ['sourceStateId', 'sourceNodeId', 'targetStateId'].every((key) =>
        patch[key] === undefined || isNonEmptyString(patch[key], 128)));
    if (!hasOnlyKeys(mutation, create ? ['type', 'edge'] : update ? ['type', 'transitionId', 'patch']
      : kind === 'transition.delete' || kind === 'transition.custom-logic.detach'
        ? ['type', 'transitionId'] : ['type', 'transitionId', 'customLogicPatch']) ||
        !addressValid || !patchValid || (customLogic && !isRecord(mutation.customLogicPatch))) {
      return invalid('INVALID_PAYLOAD', 'The prototype transition mutation is malformed.');
    }
  } else {
    return invalid('INVALID_PAYLOAD', 'The prototype mutation type is not supported.');
  }
  return { ok: true, value: {
    scopeId: data.scopeId, scopeKind: data.scopeKind, ownerId: data.ownerId,
    mutation: mutation as unknown as PrototypeScopeMutation,
  } };
}

export function validateTokensUpdatePayload(
  value: unknown,
): ValidationOutcome<TokensUpdatePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['designTokens', 'unbindTokenIds']) ||
    !isDesignTokenCollection(data.designTokens)
  ) {
    return invalid('INVALID_PAYLOAD', 'Updating design tokens requires a valid token collection.');
  }
  let unbindTokenIds: string[] | undefined;
  if (data.unbindTokenIds !== undefined) {
    if (!Array.isArray(data.unbindTokenIds) || data.unbindTokenIds.length > 500) {
      return invalid('INVALID_PAYLOAD', 'unbindTokenIds must be an array of token IDs.');
    }
    unbindTokenIds = [];
    for (const id of data.unbindTokenIds) {
      if (!isNonEmptyString(id)) return invalid('INVALID_REFERENCE', 'Every unbound token ID must be a non-empty string.');
      unbindTokenIds.push(id);
    }
  }
  return {
    ok: true,
    value: {
      designTokens: data.designTokens,
      ...(unbindTokenIds !== undefined ? { unbindTokenIds } : {}),
    },
  };
}

export function validateCodeUpdateModulesPayload(
  value: unknown,
): ValidationOutcome<CodeUpdateModulesPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['codeModules', 'coalesceKey']) || !isCodeModuleList(data.codeModules)) {
    return invalid('INVALID_PAYLOAD', 'Updating code modules requires a valid list of custom or extension code modules.');
  }
  if (data.coalesceKey !== undefined && (typeof data.coalesceKey !== 'string' || data.coalesceKey.trim().length === 0)) {
    return invalid('INVALID_PAYLOAD', 'Code module coalesceKey must be a non-empty string when provided.');
  }
  return {
    ok: true,
    value: {
      codeModules: data.codeModules,
      ...(data.coalesceKey !== undefined ? { coalesceKey: data.coalesceKey } : {}),
    },
  };
}

export function validateLogicCreateGraphPayload(
  value: unknown,
): ValidationOutcome<LogicCreateGraphPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['graph']) || !isLogicGraph(data.graph)) {
    return invalid('INVALID_PAYLOAD', 'Creating a logic graph requires a valid Folio LogicGraph object.');
  }
  return {
    ok: true,
    value: {
      graph: data.graph,
    },
  };
}

export function validateLogicUpdateGraphPayload(
  value: unknown,
): ValidationOutcome<LogicUpdateGraphPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['graph']) || !isLogicGraph(data.graph)) {
    return invalid('INVALID_PAYLOAD', 'Updating a logic graph requires a valid Folio LogicGraph object.');
  }
  return {
    ok: true,
    value: {
      graph: data.graph,
    },
  };
}

export function validateLogicDeleteGraphPayload(
  value: unknown,
): ValidationOutcome<LogicDeleteGraphPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['graphId']) || !isNonEmptyString(data.graphId, 128)) {
    return invalid('INVALID_PAYLOAD', 'Deleting a logic graph requires a valid non-empty graphId.');
  }
  return {
    ok: true,
    value: {
      graphId: data.graphId,
    },
  };
}

export function validateAnimationCreateClipPayload(
  value: unknown,
): ValidationOutcome<AnimationCreateClipPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['clip']) || !isAnimationClip(data.clip)) {
    return invalid('INVALID_PAYLOAD', 'Creating an animation clip requires a valid Folio AnimationClip object.');
  }
  return {
    ok: true,
    value: {
      clip: data.clip,
    },
  };
}

export function validateAnimationUpdateClipPayload(
  value: unknown,
): ValidationOutcome<AnimationUpdateClipPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['clip', 'coalesceKey']) || !isAnimationClip(data.clip)) {
    return invalid('INVALID_PAYLOAD', 'Updating an animation clip requires a valid Folio AnimationClip object.');
  }
  if (data.coalesceKey !== undefined && !isNonEmptyString(data.coalesceKey, 256)) {
    return invalid('INVALID_PAYLOAD', 'Animation clip coalesceKey must be a non-empty string when provided.');
  }
  return {
    ok: true,
    value: {
      clip: data.clip,
      ...(data.coalesceKey !== undefined ? { coalesceKey: data.coalesceKey } : {}),
    },
  };
}

export function validateAnimationDeleteClipPayload(
  value: unknown,
): ValidationOutcome<AnimationDeleteClipPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['clipId']) || !isNonEmptyString(data.clipId, 128)) {
    return invalid('INVALID_PAYLOAD', 'Deleting an animation clip requires a valid non-empty clipId.');
  }
  return {
    ok: true,
    value: {
      clipId: data.clipId,
    },
  };
}

export function validateAnimationUpdateCustomEasingsPayload(
  value: unknown,
): ValidationOutcome<AnimationUpdateCustomEasingsPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['customEasings']) || !isCustomEasingPresetList(data.customEasings)) {
    return invalid('INVALID_PAYLOAD', 'Updating custom easing presets requires a valid list of custom curves.');
  }
  return {
    ok: true,
    value: {
      customEasings: data.customEasings,
    },
  };
}

export function validateStateMachineCreatePayload(
  value: unknown,
): ValidationOutcome<StateMachineCreatePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['stateMachine']) || !isAnimationStateMachine(data.stateMachine)) {
    return invalid('INVALID_PAYLOAD', 'Creating a state machine requires a valid Folio AnimationStateMachine object.');
  }
  return {
    ok: true,
    value: {
      stateMachine: data.stateMachine,
    },
  };
}

export function validateStateMachineUpdatePayload(
  value: unknown,
): ValidationOutcome<StateMachineUpdatePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['stateMachine', 'coalesceKey']) || !isAnimationStateMachine(data.stateMachine)) {
    return invalid('INVALID_PAYLOAD', 'Updating a state machine requires a valid Folio AnimationStateMachine object.');
  }
  if (data.coalesceKey !== undefined && !isNonEmptyString(data.coalesceKey, 256)) {
    return invalid('INVALID_PAYLOAD', 'State machine coalesceKey must be a non-empty string when provided.');
  }
  return {
    ok: true,
    value: {
      stateMachine: data.stateMachine,
      ...(data.coalesceKey !== undefined ? { coalesceKey: data.coalesceKey } : {}),
    },
  };
}

export function validateStateMachineDeletePayload(
  value: unknown,
): ValidationOutcome<StateMachineDeletePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['stateMachineId']) || !isNonEmptyString(data.stateMachineId, 128)) {
    return invalid('INVALID_PAYLOAD', 'Deleting a state machine requires a valid non-empty stateMachineId.');
  }
  return {
    ok: true,
    value: {
      stateMachineId: data.stateMachineId,
    },
  };
}

export function validateRigCreatePayload(
  value: unknown,
): ValidationOutcome<RigCreatePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['rig']) || !isRigDefinition(data.rig)) {
    return invalid('INVALID_PAYLOAD', 'Creating a rig requires a valid Folio RigDefinition object.');
  }
  return {
    ok: true,
    value: {
      rig: data.rig,
    },
  };
}

export function validateRigUpdatePayload(
  value: unknown,
): ValidationOutcome<RigUpdatePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['rig', 'coalesceKey']) || !isRigDefinition(data.rig)) {
    return invalid('INVALID_PAYLOAD', 'Updating a rig requires a valid Folio RigDefinition object.');
  }
  if (data.coalesceKey !== undefined && !isNonEmptyString(data.coalesceKey, 256)) {
    return invalid('INVALID_PAYLOAD', 'Rig coalesceKey must be a non-empty string when provided.');
  }
  return {
    ok: true,
    value: {
      rig: data.rig,
      ...(data.coalesceKey !== undefined ? { coalesceKey: data.coalesceKey } : {}),
    },
  };
}

export function validateRigDeletePayload(
  value: unknown,
): ValidationOutcome<RigDeletePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['rigId']) || !isNonEmptyString(data.rigId, 128)) {
    return invalid('INVALID_PAYLOAD', 'Deleting a rig requires a valid non-empty rigId.');
  }
  return {
    ok: true,
    value: {
      rigId: data.rigId,
    },
  };
}

export function validateAssetUpsertPayload(
  value: unknown,
): ValidationOutcome<AssetUpsertPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['asset']) || !isRecord(data.asset)) {
    return invalid('INVALID_PAYLOAD', 'Upserting an asset requires a valid Folio AssetReference object.');
  }
  const asset = data.asset;
  if (
    !hasOnlyKeys(asset, ['id', 'name', 'kind', 'mimeType', 'source', 'createdAt', 'sha256', 'byteLength', 'width', 'height', 'durationSec']) ||
    !isNonEmptyString(asset.id, 256) ||
    !isNonEmptyString(asset.name, 512) ||
    !['image', 'video', 'font', 'svg', 'file'].includes(String(asset.kind)) ||
    !isNonEmptyString(asset.mimeType, 128) ||
    !isIsoTimestamp(asset.createdAt) ||
    typeof asset.source !== 'string' ||
    asset.source.trim().length === 0 ||
    asset.source.length > 35 * 1024 * 1024 ||
    !(
      asset.source.startsWith('data:image/') ||
      asset.source.startsWith('data:video/mp4') ||
      asset.source.startsWith('data:video/webm') ||
      asset.source.startsWith('data:font/') ||
      asset.source.startsWith('data:application/font') ||
      asset.source.startsWith('data:application/octet-stream') ||
      asset.source.startsWith('idb://') ||
      asset.source.startsWith('folio-asset://') ||
      asset.source.startsWith('assets/') ||
      asset.source.startsWith('/assets/') ||
      asset.source.startsWith('https://')
    ) ||
    (asset.sha256 !== undefined && (typeof asset.sha256 !== 'string' || !ASSET_SHA256_PATTERN.test(asset.sha256))) ||
    (asset.byteLength !== undefined && (!isFiniteNumber(asset.byteLength) || asset.byteLength < 0)) ||
    (asset.width !== undefined && (!isFiniteNumber(asset.width) || asset.width <= 0)) ||
    (asset.height !== undefined && (!isFiniteNumber(asset.height) || asset.height <= 0)) ||
    (asset.durationSec !== undefined && (!isFiniteNumber(asset.durationSec) || asset.durationSec < 0))
  ) {
    return invalid('INVALID_PAYLOAD', 'The supplied asset reference is malformed or uses an unsupported source scheme.');
  }
  return {
    ok: true,
    value: {
      asset: asset as unknown as AssetUpsertPayload['asset'],
    },
  };
}
