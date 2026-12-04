import type {
  NativeCommandEnvelope,
  NativeCommandSource,
  NativeCommandTarget,
} from '../types';
import {
  type ValidationOutcome,
  cloneRuntimeData,
  hasOnlyKeys,
  invalid,
  isDocumentAddressData,
  isIsoTimestamp,
  isNativeNodeRefData,
  isNonEmptyString,
  isRecord,
  isUuid,
} from './runtime';

function isNativeCommandSource(value: unknown): value is NativeCommandSource {
  if (!isRecord(value) || !hasOnlyKeys(value, ['workspace', 'actor', 'sessionId', 'correlationId'])) return false;
  const workspaces = ['main', 'component', 'node-logic', 'code', 'system', 'plugin', 'ai-agent'];
  if (!workspaces.includes(String(value.workspace)) || !isRecord(value.actor)) return false;
  const actor = value.actor;
  if (!['user', 'system', 'plugin', 'ai-agent'].includes(String(actor.kind))) return false;
  const actorKeys = ['kind', 'actorId'];
  if (!hasOnlyKeys(actor, actorKeys)) return false;
  if (actor.kind === 'user') {
    if (actor.actorId !== undefined && !isNonEmptyString(actor.actorId)) return false;
  } else if (!isNonEmptyString(actor.actorId)) {
    return false;
  }
  return (
    (value.sessionId === undefined || isNonEmptyString(value.sessionId)) &&
    (value.correlationId === undefined || isNonEmptyString(value.correlationId))
  );
}

function isNativeCommandTarget(value: unknown): value is NativeCommandTarget {
  if (!isRecord(value)) return false;
  if (value.kind === 'project') {
    return hasOnlyKeys(value, ['kind', 'projectId']) && isNonEmptyString(value.projectId);
  }
  if (value.kind === 'document') {
    return hasOnlyKeys(value, ['kind', 'address']) && isDocumentAddressData(value.address);
  }
  if (value.kind === 'node') {
    return hasOnlyKeys(value, ['kind', 'ref']) && isNativeNodeRefData(value.ref);
  }
  return false;
}

export function validateNativeCommandEnvelope(
  input: unknown,
): ValidationOutcome<NativeCommandEnvelope<string, unknown>> {
  const normalized = cloneRuntimeData(input);
  if (!normalized.ok) {
    return invalid('INVALID_ENVELOPE', 'The command must contain only plain own data properties.');
  }
  return validateNativeCommandEnvelopeData(normalized.value);
}

function validateNativeCommandEnvelopeData(
  input: unknown,
): ValidationOutcome<NativeCommandEnvelope<string, unknown>> {
  if (!isRecord(input) || !hasOnlyKeys(input, [
    'protocol', 'protocolVersion', 'commandId', 'type', 'commandVersion',
    'issuedAt', 'source', 'target', 'payload', 'preconditions', 'transactionId', 'metadata',
  ])) {
    return invalid('INVALID_ENVELOPE', 'The command envelope is malformed or contains unsupported fields.');
  }
  if (input.protocol !== 'folio.native-command') {
    return invalid('INVALID_ENVELOPE', 'The command protocol is invalid.');
  }
  if (input.protocolVersion !== 1) {
    return invalid('UNSUPPORTED_PROTOCOL', 'This command protocol version is not supported.');
  }
  if (!isUuid(input.commandId) || !isNonEmptyString(input.type) || !Number.isSafeInteger(input.commandVersion) || Number(input.commandVersion) < 1 ||
      !isIsoTimestamp(input.issuedAt) || !isNativeCommandSource(input.source) ||
      !isNativeCommandTarget(input.target) || !('payload' in input)) {
    return invalid('INVALID_ENVELOPE', 'The command envelope is incomplete or invalid.');
  }

  if (input.preconditions !== undefined) {
    if (!isRecord(input.preconditions) || !hasOnlyKeys(input.preconditions, ['expectedProjectRevision']) ||
        (input.preconditions.expectedProjectRevision !== undefined &&
          (!Number.isSafeInteger(input.preconditions.expectedProjectRevision) || Number(input.preconditions.expectedProjectRevision) < 0))) {
      return invalid('INVALID_ENVELOPE', 'The command preconditions are invalid.');
    }
  }
  if (input.transactionId !== undefined && !isNonEmptyString(input.transactionId)) {
    return invalid('INVALID_ENVELOPE', 'The transaction ID is invalid.');
  }
  if (input.metadata !== undefined) {
    if (!isRecord(input.metadata) || !hasOnlyKeys(input.metadata, ['description', 'userGestureId']) ||
        (input.metadata.description !== undefined && (typeof input.metadata.description !== 'string' || input.metadata.description.length > 1024)) ||
        (input.metadata.userGestureId !== undefined && !isNonEmptyString(input.metadata.userGestureId))) {
      return invalid('INVALID_ENVELOPE', 'The command metadata is invalid.');
    }
  }

  return { ok: true, value: input as unknown as NativeCommandEnvelope<string, unknown> };
}
