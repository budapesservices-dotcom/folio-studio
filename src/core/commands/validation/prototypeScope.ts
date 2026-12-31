import {
  isPrototypeStateDef,
  isPrototypeFollowActiveTargetConfig,
  isPrototypeMouseTrackingConfig,
  isPrototypeParentScopeInheritance,
  isPrototypeAnimationBinding,
} from '../../document/validation/prototype';
import {
  type PrototypeScopeMutation,
  type PrototypeScopeUpdatePayload,
} from '../types';
import { isActiveTargetBindingsMutationPayload } from './activeTargetBindings';
import {
  type ValidationOutcome,
  cloneRuntimeData,
  hasOnlyKeys,
  invalid,
  isFiniteNumber,
  isNonEmptyString,
  isRecord,
} from './runtime';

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
