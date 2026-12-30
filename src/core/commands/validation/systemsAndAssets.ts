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
} from '../types';
import {
} from '../../document/validation/prototype';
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
