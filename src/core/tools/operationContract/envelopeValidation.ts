import type { DesignNode } from '../../document/types';
import { getExpectedCategoryForKind } from './factory';
import { validateNodeArray } from './nodeValidation';
import {
  ENVELOPE_ALLOWED_KEYS,
  METADATA_ALLOWED_KEYS,
  POINT_2D_KEYS,
  fail,
  findUnexpectedKey,
  isFiniteNumber,
  isNonEmptyString,
  isPlainRecord,
  validateIdArray,
} from './primitives';
import {
  TOOL_OPERATION_LIMITS,
  TOOL_OPERATION_PROTOCOL,
  TOOL_OPERATION_VERSION,
  isCanvasToolId,
  type ToolOperation,
  type ToolOperationEnvelopeValidationResult,
} from './types';

/**
 * Exhaustively validates a Tool Operation payload according to its discriminant `kind`,
 * verifying exact allowed keys, plain own data properties, DesignNode schemas,
 * geometry bounds, color/viewport/tool invariants, and cross-field consistency.
 */
export function validateToolOperationPayload(
  input: unknown,
  pathPrefix = 'payload',
): ToolOperationEnvelopeValidationResult {
  if (!isPlainRecord(input)) {
    return fail('INVALID_PAYLOAD', 'Tool operation payload must be a plain object.', pathPrefix);
  }
  if (typeof input.kind !== 'string') {
    return fail('INVALID_PAYLOAD', 'Tool operation payload requires a discriminant kind.', `${pathPrefix}.kind`);
  }

  switch (input.kind) {
    case 'create-nodes': {
      const extra = findUnexpectedKey(input, ['kind', 'nodes', 'openInlineTextForNodeId']);
      if (extra) {
        return fail('INVALID_PAYLOAD', `Unexpected property "${extra}" on create-nodes payload.`, `${pathPrefix}.${extra}`);
      }
      const nodesErr = validateNodeArray(input.nodes, `${pathPrefix}.nodes`, { allowEmpty: false });
      if (nodesErr) return nodesErr;

      if (input.openInlineTextForNodeId !== undefined) {
        if (!isNonEmptyString(input.openInlineTextForNodeId)) {
          return fail(
            'INVALID_PAYLOAD',
            'create-nodes openInlineTextForNodeId must be a non-empty string.',
            `${pathPrefix}.openInlineTextForNodeId`,
          );
        }
        const createdNodes = input.nodes as readonly DesignNode[];
        const targetTextNode = createdNodes.find((node) => node.id === input.openInlineTextForNodeId);
        if (!targetTextNode || targetTextNode.type !== 'text') {
          return fail(
            'INVALID_PAYLOAD',
            `create-nodes openInlineTextForNodeId "${input.openInlineTextForNodeId}" must reference a text node in payload.nodes.`,
            `${pathPrefix}.openInlineTextForNodeId`,
          );
        }
      }
      return { ok: true };
    }

    case 'transform-nodes': {
      const extra = findUnexpectedKey(input, ['kind', 'nodes', 'coalesceKey']);
      if (extra) {
        return fail(
          'INVALID_PAYLOAD',
          `Unexpected property "${extra}" on transform-nodes payload.`,
          `${pathPrefix}.${extra}`,
        );
      }
      const nodesErr = validateNodeArray(input.nodes, `${pathPrefix}.nodes`, { allowEmpty: false });
      if (nodesErr) return nodesErr;
      if (
        input.coalesceKey !== undefined &&
        (!isNonEmptyString(input.coalesceKey) || input.coalesceKey.length > 256)
      ) {
        return fail(
          'INVALID_PAYLOAD',
          'transform-nodes coalesceKey must be a non-empty string up to 256 characters.',
          `${pathPrefix}.coalesceKey`,
        );
      }
      return { ok: true };
    }

    case 'replace-node-with-nodes': {
      const extra = findUnexpectedKey(input, ['kind', 'nodeId', 'nodes']);
      if (extra) {
        return fail(
          'INVALID_PAYLOAD',
          `Unexpected property "${extra}" on replace-node-with-nodes payload.`,
          `${pathPrefix}.${extra}`,
        );
      }
      if (!isNonEmptyString(input.nodeId)) {
        return fail(
          'INVALID_PAYLOAD',
          'replace-node-with-nodes requires a non-empty string nodeId.',
          `${pathPrefix}.nodeId`,
        );
      }
      const nodesErr = validateNodeArray(input.nodes, `${pathPrefix}.nodes`, { allowEmpty: false });
      if (nodesErr) return nodesErr;
      return { ok: true };
    }

    case 'replace-nodes': {
      const extra = findUnexpectedKey(input, ['kind', 'removeIds', 'insertNodes', 'selectIds']);
      if (extra) {
        return fail(
          'INVALID_PAYLOAD',
          `Unexpected property "${extra}" on replace-nodes payload.`,
          `${pathPrefix}.${extra}`,
        );
      }
      const removeErr = validateIdArray(input.removeIds, `${pathPrefix}.removeIds`, {
        allowEmpty: false,
        maxLength: TOOL_OPERATION_LIMITS.maxNodesPerOperation,
      });
      if (removeErr) return removeErr;

      const insertErr = validateNodeArray(input.insertNodes, `${pathPrefix}.insertNodes`, { allowEmpty: true });
      if (insertErr) return insertErr;

      if (input.selectIds !== undefined) {
        const selectErr = validateIdArray(input.selectIds, `${pathPrefix}.selectIds`, {
          allowEmpty: true,
          maxLength: TOOL_OPERATION_LIMITS.maxSelectionIds,
        });
        if (selectErr) return selectErr;
      }
      return { ok: true };
    }

    case 'sample-color': {
      const extra = findUnexpectedKey(input, ['kind', 'color', 'sourceName', 'target']);
      if (extra) {
        return fail(
          'INVALID_PAYLOAD',
          `Unexpected property "${extra}" on sample-color payload.`,
          `${pathPrefix}.${extra}`,
        );
      }
      if (!isNonEmptyString(input.color, TOOL_OPERATION_LIMITS.maxColorLength)) {
        return fail(
          'INVALID_COLOR',
          'sample-color requires a non-empty color string.',
          `${pathPrefix}.color`,
        );
      }
      if (typeof input.sourceName !== 'string' || input.sourceName.length > TOOL_OPERATION_LIMITS.maxIdLength) {
        return fail(
          'INVALID_PAYLOAD',
          'sample-color sourceName must be a string.',
          `${pathPrefix}.sourceName`,
        );
      }
      if (input.target !== 'fill' && input.target !== 'stroke') {
        return fail(
          'INVALID_PAYLOAD',
          `sample-color target must be "fill" or "stroke", received "${String(input.target)}".`,
          `${pathPrefix}.target`,
        );
      }
      return { ok: true };
    }

    case 'commit-inline-text': {
      const extra = findUnexpectedKey(input, ['kind', 'nodeId', 'text']);
      if (extra) {
        return fail(
          'INVALID_PAYLOAD',
          `Unexpected property "${extra}" on commit-inline-text payload.`,
          `${pathPrefix}.${extra}`,
        );
      }
      if (!isNonEmptyString(input.nodeId)) {
        return fail(
          'INVALID_PAYLOAD',
          'commit-inline-text requires a non-empty string nodeId.',
          `${pathPrefix}.nodeId`,
        );
      }
      if (typeof input.text !== 'string' || input.text.length > TOOL_OPERATION_LIMITS.maxTextLength) {
        return fail(
          'INVALID_PAYLOAD',
          'commit-inline-text text must be a string.',
          `${pathPrefix}.text`,
        );
      }
      return { ok: true };
    }

    case 'move-layer': {
      const extra = findUnexpectedKey(input, ['kind', 'nodeId', 'targetId', 'position']);
      if (extra) {
        return fail(
          'INVALID_PAYLOAD',
          `Unexpected property "${extra}" on move-layer payload.`,
          `${pathPrefix}.${extra}`,
        );
      }
      if (!isNonEmptyString(input.nodeId)) {
        return fail('INVALID_PAYLOAD', 'move-layer requires a non-empty string nodeId.', `${pathPrefix}.nodeId`);
      }
      if (!isNonEmptyString(input.targetId)) {
        return fail('INVALID_PAYLOAD', 'move-layer requires a non-empty string targetId.', `${pathPrefix}.targetId`);
      }
      if (input.position !== 'before' && input.position !== 'after' && input.position !== 'inside') {
        return fail(
          'INVALID_PAYLOAD',
          `move-layer position must be "before", "after", or "inside", received "${String(input.position)}".`,
          `${pathPrefix}.position`,
        );
      }
      return { ok: true };
    }

    case 'select-nodes': {
      const extra = findUnexpectedKey(input, ['kind', 'nodeIds']);
      if (extra) {
        return fail(
          'INVALID_PAYLOAD',
          `Unexpected property "${extra}" on select-nodes payload.`,
          `${pathPrefix}.${extra}`,
        );
      }
      const idsErr = validateIdArray(input.nodeIds, `${pathPrefix}.nodeIds`, {
        allowEmpty: true,
        maxLength: TOOL_OPERATION_LIMITS.maxSelectionIds,
      });
      if (idsErr) return idsErr;
      return { ok: true };
    }

    case 'viewport-update': {
      const extra = findUnexpectedKey(input, ['kind', 'pan', 'zoom']);
      if (extra) {
        return fail(
          'INVALID_PAYLOAD',
          `Unexpected property "${extra}" on viewport-update payload.`,
          `${pathPrefix}.${extra}`,
        );
      }
      if (input.pan === undefined && input.zoom === undefined) {
        return fail(
          'EMPTY_OPERATION',
          'viewport-update requires at least one of pan or zoom.',
          pathPrefix,
        );
      }
      if (input.pan !== undefined) {
        if (!isPlainRecord(input.pan)) {
          return fail('INVALID_VIEWPORT', 'viewport-update pan must be a plain { x, y } object.', `${pathPrefix}.pan`);
        }
        const panExtra = findUnexpectedKey(input.pan, POINT_2D_KEYS);
        if (panExtra) {
          return fail(
            'INVALID_VIEWPORT',
            `Unexpected property "${panExtra}" on viewport-update pan.`,
            `${pathPrefix}.pan.${panExtra}`,
          );
        }
        if (!isFiniteNumber(input.pan.x) || !isFiniteNumber(input.pan.y)) {
          return fail(
            'INVALID_VIEWPORT',
            'viewport-update pan must contain finite x and y coordinates.',
            `${pathPrefix}.pan`,
          );
        }
      }
      if (input.zoom !== undefined) {
        if (!isFiniteNumber(input.zoom) || input.zoom <= 0) {
          return fail(
            'INVALID_VIEWPORT',
            'viewport-update zoom must be a finite positive number.',
            `${pathPrefix}.zoom`,
          );
        }
      }
      return { ok: true };
    }

    case 'switch-tool': {
      const extra = findUnexpectedKey(input, ['kind', 'nextToolId']);
      if (extra) {
        return fail(
          'INVALID_PAYLOAD',
          `Unexpected property "${extra}" on switch-tool payload.`,
          `${pathPrefix}.${extra}`,
        );
      }
      if (!isCanvasToolId(input.nextToolId)) {
        return fail(
          'INVALID_TOOL',
          `switch-tool nextToolId "${String(input.nextToolId)}" is not a valid CanvasToolId.`,
          `${pathPrefix}.nextToolId`,
        );
      }
      return { ok: true };
    }

    case 'notify': {
      const extra = findUnexpectedKey(input, ['kind', 'message']);
      if (extra) {
        return fail(
          'INVALID_PAYLOAD',
          `Unexpected property "${extra}" on notify payload.`,
          `${pathPrefix}.${extra}`,
        );
      }
      if (typeof input.message !== 'string' || input.message.length > TOOL_OPERATION_LIMITS.maxMessageLength) {
        return fail('INVALID_PAYLOAD', 'notify message must be a string.', `${pathPrefix}.message`);
      }
      if (input.message.trim().length === 0) {
        return fail('EMPTY_OPERATION', 'notify message must be non-empty.', `${pathPrefix}.message`);
      }
      return { ok: true };
    }

    default:
      return fail('INVALID_PAYLOAD', `Unsupported tool operation kind: ${input.kind}.`, `${pathPrefix}.kind`);
  }
}

export function validateToolOperationEnvelope(input: unknown): ToolOperationEnvelopeValidationResult {
  if (!isPlainRecord(input)) {
    return fail('INVALID_ENVELOPE', 'Tool operation must be a plain non-null object.');
  }
  const unexpectedEnvelopeKey = findUnexpectedKey(input, ENVELOPE_ALLOWED_KEYS);
  if (unexpectedEnvelopeKey) {
    return fail(
      'INVALID_ENVELOPE',
      `Unexpected property "${unexpectedEnvelopeKey}" on tool operation envelope.`,
      unexpectedEnvelopeKey,
    );
  }
  if (input.protocol !== TOOL_OPERATION_PROTOCOL) {
    return fail('UNSUPPORTED_PROTOCOL', `Unsupported tool operation protocol: ${String(input.protocol)}.`, 'protocol');
  }
  if (input.version !== TOOL_OPERATION_VERSION) {
    return fail('UNSUPPORTED_VERSION', `Unsupported tool operation version: ${String(input.version)}.`, 'version');
  }
  if (!isNonEmptyString(input.operationId)) {
    return fail('INVALID_ENVELOPE', 'Tool operation requires a non-empty operationId.', 'operationId');
  }
  if (!isCanvasToolId(input.toolId)) {
    return fail('INVALID_TOOL', `Unknown studio toolId: ${String(input.toolId)}.`, 'toolId');
  }
  if (input.workspace !== 'main' && input.workspace !== 'component') {
    return fail('INVALID_ENVELOPE', `Invalid tool operation workspace: ${String(input.workspace)}.`, 'workspace');
  }
  if (!isPlainRecord(input.metadata)) {
    return fail('INVALID_METADATA', 'Tool operation metadata must be a plain object.', 'metadata');
  }
  const unexpectedMetaKey = findUnexpectedKey(input.metadata, METADATA_ALLOWED_KEYS);
  if (unexpectedMetaKey) {
    return fail(
      'INVALID_METADATA',
      `Unexpected property "${unexpectedMetaKey}" on tool operation metadata.`,
      `metadata.${unexpectedMetaKey}`,
    );
  }
  if (typeof input.metadata.atomicHistoryStep !== 'boolean') {
    return fail(
      'INVALID_METADATA',
      'Tool operation metadata.atomicHistoryStep must be a boolean.',
      'metadata.atomicHistoryStep',
    );
  }
  if (
    input.metadata.description !== undefined &&
    !isNonEmptyString(input.metadata.description, TOOL_OPERATION_LIMITS.maxMessageLength)
  ) {
    return fail(
      'INVALID_METADATA',
      'Tool operation metadata.description must be a non-empty string when provided.',
      'metadata.description',
    );
  }

  if (!isPlainRecord(input.payload)) {
    return fail('INVALID_PAYLOAD', 'Tool operation payload must be a plain object.', 'payload');
  }
  if (typeof input.payload.kind !== 'string') {
    return fail('INVALID_PAYLOAD', 'Tool operation payload requires a discriminant kind.', 'payload.kind');
  }
  const expectedCategory = getExpectedCategoryForKind(input.payload.kind);
  if (!expectedCategory) {
    return fail('INVALID_PAYLOAD', `Unsupported tool operation kind: ${input.payload.kind}.`, 'payload.kind');
  }
  if (input.category !== expectedCategory) {
    return fail(
      'INVALID_CATEGORY',
      `Tool operation category "${String(input.category)}" does not match payload kind "${input.payload.kind}".`,
      'category',
    );
  }

  return validateToolOperationPayload(input.payload, 'payload');
}

export function isToolOperation(input: unknown): input is ToolOperation {
  return validateToolOperationEnvelope(input).ok;
}
