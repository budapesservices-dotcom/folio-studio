import {
  TOOL_OPERATION_PROTOCOL,
  TOOL_OPERATION_VERSION,
  type CanvasToolId,
  type DocumentMutationOperationPayload,
  type DocumentMutationToolOperation,
  type ToolOperation,
  type ToolOperationCategory,
  type ToolOperationEnvelope,
  type ToolOperationMetadata,
  type ToolOperationPayload,
  type ToolTransitionCommitOutput,
  type ToolWorkspaceScope,
} from './types';

let operationSequence = 1;

function nextOperationId(): string {
  const sequence = operationSequence++;
  return `tool-op-${sequence}`;
}

export function getToolOperationCategory(payload: ToolOperationPayload): ToolOperationCategory {
  switch (payload.kind) {
    case 'create-nodes':
    case 'transform-nodes':
    case 'replace-node-with-nodes':
    case 'replace-nodes':
    case 'sample-color':
    case 'commit-inline-text':
    case 'move-layer':
      return 'document-mutation';
    case 'select-nodes':
      return 'selection';
    case 'viewport-update':
      return 'viewport';
    case 'switch-tool':
    case 'notify':
      return 'tool-state';
  }
}

export function getExpectedCategoryForKind(kind: string): ToolOperationCategory | null {
  switch (kind) {
    case 'create-nodes':
    case 'transform-nodes':
    case 'replace-node-with-nodes':
    case 'replace-nodes':
    case 'sample-color':
    case 'commit-inline-text':
    case 'move-layer':
      return 'document-mutation';
    case 'select-nodes':
      return 'selection';
    case 'viewport-update':
      return 'viewport';
    case 'switch-tool':
    case 'notify':
      return 'tool-state';
    default:
      return null;
  }
}

export function isDocumentMutationOperation(
  operation: ToolOperation,
): operation is DocumentMutationToolOperation {
  return operation.category === 'document-mutation';
}

export function createToolOperation<TPayload extends ToolOperationPayload>(
  toolId: CanvasToolId,
  workspace: ToolWorkspaceScope,
  payload: TPayload,
  metadata?: Partial<ToolOperationMetadata>,
): TPayload extends ToolOperationPayload ? ToolOperationEnvelope<TPayload> : never {
  const category = getToolOperationCategory(payload);
  return {
    protocol: TOOL_OPERATION_PROTOCOL,
    version: TOOL_OPERATION_VERSION,
    operationId: nextOperationId(),
    toolId,
    workspace,
    category,
    payload,
    metadata: {
      atomicHistoryStep: metadata?.atomicHistoryStep ?? category === 'document-mutation',
      ...(metadata?.description ? { description: metadata.description } : {}),
    },
  } as TPayload extends ToolOperationPayload ? ToolOperationEnvelope<TPayload> : never;
}

function getDefaultMutationDescription(
  toolId: CanvasToolId,
  kind: DocumentMutationOperationPayload['kind'],
): string {
  switch (kind) {
    case 'create-nodes':
      return `Create with ${toolId} tool`;
    case 'transform-nodes':
      return `Transform with ${toolId} tool`;
    case 'replace-node-with-nodes':
      return 'Split vector path';
    case 'replace-nodes':
      return 'Replace vector nodes';
    case 'sample-color':
      return 'Apply sampled color';
    case 'commit-inline-text':
      return 'Edit text on canvas';
    case 'move-layer':
      return 'Reorder layer on canvas';
  }
}

/**
 * Converts a Studio Tool transition into an ordered list of strict, versioned
 * Tool Operation Contract envelopes. Local preview/session state stays inside
 * the Studio Tool / Canvas viewport and is never emitted as a commit operation.
 */
export function extractToolOperationsFromTransition(
  toolId: CanvasToolId,
  workspace: ToolWorkspaceScope,
  transition: ToolTransitionCommitOutput,
): ToolOperation[] {
  const operations: ToolOperation[] = [];

  if (transition.operations && transition.operations.length > 0) {
    operations.push(...transition.operations);
  }

  if (transition.createNodes && transition.createNodes.length > 0) {
    operations.push(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'create-nodes',
          nodes: transition.createNodes,
          ...(transition.editTextNodeId ? { openInlineTextForNodeId: transition.editTextNodeId } : {}),
        },
        { description: getDefaultMutationDescription(toolId, 'create-nodes') },
      ),
    );
  }

  if (transition.replaceNodeWithNodes) {
    operations.push(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'replace-node-with-nodes',
          nodeId: transition.replaceNodeWithNodes.nodeId,
          nodes: transition.replaceNodeWithNodes.nodes,
        },
        { description: getDefaultMutationDescription(toolId, 'replace-node-with-nodes') },
      ),
    );
  }

  if (transition.replaceNodes) {
    operations.push(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'replace-nodes',
          removeIds: transition.replaceNodes.removeIds,
          insertNodes: transition.replaceNodes.insertNodes,
        },
        { description: getDefaultMutationDescription(toolId, 'replace-nodes') },
      ),
    );
  }

  if (transition.moveLayer) {
    operations.push(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'move-layer',
          nodeId: transition.moveLayer.nodeId,
          targetId: transition.moveLayer.targetId,
          position: transition.moveLayer.position,
        },
        { description: getDefaultMutationDescription(toolId, 'move-layer') },
      ),
    );
  }

  if (transition.commitNodes && transition.commitNodes.length > 0) {
    operations.push(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'transform-nodes',
          nodes: transition.commitNodes,
          ...(transition.coalesceKey ? { coalesceKey: transition.coalesceKey } : {}),
        },
        { description: getDefaultMutationDescription(toolId, 'transform-nodes') },
      ),
    );
  }

  if ('selection' in transition) {
    operations.push(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'select-nodes',
          nodeIds: transition.selection ?? [],
        },
        { atomicHistoryStep: false },
      ),
    );
  }

  if (transition.sampledColor) {
    operations.push(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'sample-color',
          color: transition.sampledColor.color,
          sourceName: transition.sampledColor.sourceName,
          target: transition.sampledColor.target ?? 'fill',
        },
        { description: `Apply sampled ${transition.sampledColor.target ?? 'fill'}` },
      ),
    );
  }

  if (transition.nextToolId) {
    operations.push(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'switch-tool',
          nextToolId: transition.nextToolId,
        },
        { atomicHistoryStep: false },
      ),
    );
  }

  if (transition.notice && transition.notice.trim().length > 0) {
    operations.push(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'notify',
          message: transition.notice,
        },
        { atomicHistoryStep: false },
      ),
    );
  }

  if (transition.pan !== undefined || transition.zoom !== undefined) {
    operations.push(
      createToolOperation(
        toolId,
        workspace,
        {
          kind: 'viewport-update',
          ...(transition.pan !== undefined ? { pan: transition.pan } : {}),
          ...(transition.zoom !== undefined ? { zoom: transition.zoom } : {}),
        },
        { atomicHistoryStep: false },
      ),
    );
  }

  return operations;
}
