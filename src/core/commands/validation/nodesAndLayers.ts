import type { NativeNodeRef } from '../../document/ast';
import type { DesignNode } from '../../document/types';
import type {
  HistoryCommitEditPayload,
  HistoryRedoPayload,
  HistoryUndoPayload,
  LayerClippingMaskPayload,
  LayerGroupPayload,
  LayerMoveManyPayload,
  LayerMovePayload,
  LayerUngroupPayload,
  NodeCreatePayload,
  NodeDeletePayload,
  NodeEditPayload,
  NodeRenamePayload,
  NodeReplaceManyPayload,
  NodeReplacePayload,
  NodeSetCanvasStatePayload,
  NodeSetPropertiesPayload,
  NodeSplitPayload,
  NodeTransformPayload,
  NodeUpdateManyPayload,
  SelectionDeselectPayload,
  SelectionInvertPayload,
  SelectionSelectSimilarPayload,
  SelectionSetPayload,
} from '../types';
import { isDesignNodeData } from './nodeSchema';
import {
  type ValidationOutcome,
  cloneRuntimeData,
  hasOnlyKeys,
  hasUniqueNodeRefs,
  invalid,
  isLayerDropPosition,
  isNativeNodeRefData,
  isNonEmptyString,
  isRecord,
  nodeRefKey,
  validateUniqueNodeRefList,
} from './runtime';

export function validateNodeCreatePayload(
  value: unknown,
): ValidationOutcome<NodeCreatePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['nodes']) ||
      !Array.isArray(data.nodes) || data.nodes.length === 0 || data.nodes.length > 100) {
    return invalid('INVALID_PAYLOAD', 'Node creation requires between 1 and 100 valid nodes.');
  }
  const nodes: DesignNode[] = [];
  const seenIds = new Set<string>();
  for (const entry of data.nodes) {
    if (!isDesignNodeData(entry)) {
      return invalid('INVALID_PAYLOAD', 'One or more created nodes do not match the Folio node schema.');
    }
    if (seenIds.has(entry.id)) {
      return invalid('INVALID_REFERENCE', 'Created nodes in one command must have unique IDs.');
    }
    seenIds.add(entry.id);
    nodes.push(entry);
  }
  return { ok: true, value: { nodes } };
}

export function validateNodeReplacePayload(
  value: unknown,
): ValidationOutcome<NodeReplacePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['node', 'coalesceKey']) ||
    !isDesignNodeData(data.node) ||
    (data.coalesceKey !== undefined && !isNonEmptyString(data.coalesceKey, 256))
  ) {
    return invalid('INVALID_PAYLOAD', 'Node replacement requires a complete valid Folio node.');
  }
  return {
    ok: true,
    value: {
      node: data.node,
      ...(data.coalesceKey !== undefined ? { coalesceKey: data.coalesceKey } : {}),
    },
  };
}

export function validateNodeTransformPayload(
  value: unknown,
): ValidationOutcome<NodeTransformPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  return validateNodeTransformPayloadData(normalized.value);
}

function validateNodeTransformPayloadData(value: unknown): ValidationOutcome<NodeTransformPayload> {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['nodes', 'coalesceKey']) ||
    !Array.isArray(value.nodes) ||
    value.nodes.length === 0 ||
    value.nodes.length > 100 ||
    (value.coalesceKey !== undefined && !isNonEmptyString(value.coalesceKey, 256))
  ) {
    return invalid('INVALID_PAYLOAD', 'A transform command requires between 1 and 100 node transforms.');
  }

  const nodes: NodeTransformPayload['nodes'] = [];
  for (const entry of value.nodes) {
    if (!isRecord(entry) || !hasOnlyKeys(entry, ['ref', 'transform']) ||
        !isNativeNodeRefData(entry.ref) || !isRecord(entry.transform)) {
      return invalid('INVALID_PAYLOAD', 'Each transform entry requires a complete node reference and transform object.');
    }
    const transform = entry.transform;
    const allowed = ['x', 'y', 'width', 'height', 'rotation', 'onCanvas'];
    const keys = Object.keys(transform);
    if (keys.length === 0 || !hasOnlyKeys(transform, allowed)) {
      return invalid('INVALID_PAYLOAD', 'The transform contains no supported fields or contains an unsupported field.');
    }
    for (const key of ['x', 'y', 'width', 'height', 'rotation']) {
      if (transform[key] !== undefined &&
          (typeof transform[key] !== 'number' || !Number.isFinite(transform[key]))) {
        return invalid('INVALID_PAYLOAD', 'Transform geometry must contain finite numbers.');
      }
    }
    if ((transform.width !== undefined && Number(transform.width) <= 0) ||
        (transform.height !== undefined && Number(transform.height) <= 0) ||
        (transform.onCanvas !== undefined && typeof transform.onCanvas !== 'boolean')) {
      return invalid('INVALID_PAYLOAD', 'Transform dimensions must be positive and Canvas placement must be boolean.');
    }
    nodes.push({ ref: entry.ref, transform: transform as NodeTransformPayload['nodes'][number]['transform'] });
  }
  if (!hasUniqueNodeRefs(nodes.map((item) => item.ref))) {
    return invalid('INVALID_REFERENCE', 'A node may appear only once in one transform command.');
  }
  return {
    ok: true,
    value: {
      nodes,
      ...(value.coalesceKey !== undefined ? { coalesceKey: value.coalesceKey } : {}),
    },
  };
}

export function validateNodeSetPropertiesPayload(
  value: unknown,
): ValidationOutcome<NodeSetPropertiesPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  return validateNodeSetPropertiesPayloadData(normalized.value);
}

function validateNodeSetPropertiesPayloadData(value: unknown): ValidationOutcome<NodeSetPropertiesPayload> {
  if (!isRecord(value) || !hasOnlyKeys(value, ['nodes', 'properties']) ||
      !Array.isArray(value.nodes) || value.nodes.length === 0 || value.nodes.length > 100 ||
      !isRecord(value.properties)) {
    return invalid('INVALID_PAYLOAD', 'A property command requires node references and an explicit property object.');
  }
  const properties = value.properties;
  const keys = Object.keys(properties);
  if (keys.length === 0 || !hasOnlyKeys(properties, ['visible', 'locked', 'layerColor', 'overlay'])) {
    return invalid('INVALID_PAYLOAD', 'Only visible, locked, layerColor and overlay may be changed by this command.');
  }
  if ((properties.visible !== undefined && typeof properties.visible !== 'boolean') ||
      (properties.locked !== undefined && typeof properties.locked !== 'boolean') ||
      (properties.overlay !== undefined && typeof properties.overlay !== 'boolean') ||
      (properties.layerColor !== undefined && properties.layerColor !== null &&
        (typeof properties.layerColor !== 'string' || properties.layerColor.length > 128))) {
    return invalid('INVALID_PAYLOAD', 'The requested node properties contain an invalid value.');
  }

  const nodes: NativeNodeRef[] = [];
  for (const ref of value.nodes) {
    if (!isNativeNodeRefData(ref)) return invalid('INVALID_REFERENCE', 'Every property target must be a complete node reference.');
    nodes.push(ref);
  }
  if (!hasUniqueNodeRefs(nodes)) {
    return invalid('INVALID_REFERENCE', 'A node may appear only once in one property command.');
  }
  return { ok: true, value: { nodes, properties: properties as NodeSetPropertiesPayload['properties'] } };
}

export function validateNodeRenamePayload(
  value: unknown,
): ValidationOutcome<NodeRenamePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['updates']) ||
      !Array.isArray(data.updates) || data.updates.length === 0 || data.updates.length > 100) {
    return invalid('INVALID_PAYLOAD', 'A rename command requires between 1 and 100 node updates.');
  }
  const updates: NodeRenamePayload['updates'] = [];
  for (const entry of data.updates) {
    if (!isRecord(entry) || !hasOnlyKeys(entry, ['ref', 'name']) ||
        !isNativeNodeRefData(entry.ref) || !isNonEmptyString(entry.name)) {
      return invalid('INVALID_PAYLOAD', 'Each rename entry requires a valid node reference and non-empty name.');
    }
    updates.push({ ref: entry.ref, name: entry.name.trim() });
  }
  if (!hasUniqueNodeRefs(updates.map((item) => item.ref))) {
    return invalid('INVALID_REFERENCE', 'A node may appear only once in one rename command.');
  }
  return { ok: true, value: { updates } };
}

export function validateNodeDeletePayload(
  value: unknown,
): ValidationOutcome<NodeDeletePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['nodes'])) {
    return invalid('INVALID_PAYLOAD', 'A delete command requires explicit node references.');
  }
  const refs = validateUniqueNodeRefList(data.nodes, 'A delete command');
  if (!refs.ok) return refs;
  return { ok: true, value: { nodes: refs.value } };
}

export function validateNodeSetCanvasStatePayload(
  value: unknown,
): ValidationOutcome<NodeSetCanvasStatePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['nodes', 'onCanvas']) || typeof data.onCanvas !== 'boolean') {
    return invalid('INVALID_PAYLOAD', 'A canvas-state command requires node references and a boolean onCanvas flag.');
  }
  const refs = validateUniqueNodeRefList(data.nodes, 'A canvas-state command');
  if (!refs.ok) return refs;
  return { ok: true, value: { nodes: refs.value, onCanvas: data.onCanvas } };
}

export function validateLayerMovePayload(
  value: unknown,
): ValidationOutcome<LayerMovePayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['node', 'target', 'position']) ||
      !isNativeNodeRefData(data.node) || !isNativeNodeRefData(data.target) || !isLayerDropPosition(data.position)) {
    return invalid('INVALID_PAYLOAD', 'A layer move command requires node, target and drop position.');
  }
  if (nodeRefKey(data.node) === nodeRefKey(data.target)) {
    return invalid('INVALID_REFERENCE', 'A layer cannot be moved relative to itself.');
  }
  return { ok: true, value: { node: data.node, target: data.target, position: data.position } };
}

export function validateLayerMoveManyPayload(
  value: unknown,
): ValidationOutcome<LayerMoveManyPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['nodes', 'target', 'position']) ||
      !isNativeNodeRefData(data.target) || !isLayerDropPosition(data.position)) {
    return invalid('INVALID_PAYLOAD', 'A multi-layer move command requires nodes, target and drop position.');
  }
  const refs = validateUniqueNodeRefList(data.nodes, 'A multi-layer move command');
  if (!refs.ok) return refs;
  return { ok: true, value: { nodes: refs.value, target: data.target, position: data.position } };
}

export function validateLayerGroupPayload(
  value: unknown,
): ValidationOutcome<LayerGroupPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['nodes'])) {
    return invalid('INVALID_PAYLOAD', 'A group command requires explicit node references.');
  }
  const refs = validateUniqueNodeRefList(data.nodes, 'A group command');
  if (!refs.ok) return refs;
  return { ok: true, value: { nodes: refs.value } };
}

export function validateLayerUngroupPayload(
  value: unknown,
): ValidationOutcome<LayerUngroupPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['nodes'])) {
    return invalid('INVALID_PAYLOAD', 'An ungroup command requires explicit node references.');
  }
  const refs = validateUniqueNodeRefList(data.nodes, 'An ungroup command');
  if (!refs.ok) return refs;
  return { ok: true, value: { nodes: refs.value } };
}

export function validateLayerClippingMaskPayload(
  value: unknown,
): ValidationOutcome<LayerClippingMaskPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || !hasOnlyKeys(data, ['node']) || !isNativeNodeRefData(data.node)) {
    return invalid('INVALID_PAYLOAD', 'A clipping mask command requires a single complete node reference.');
  }
  return { ok: true, value: { node: data.node } };
}

export function validateNodeReplaceManyPayload(
  value: unknown,
): ValidationOutcome<NodeReplaceManyPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['removeIds', 'insertNodes', 'selectIds', 'coalesceKey']) ||
    !Array.isArray(data.removeIds) ||
    !Array.isArray(data.insertNodes) ||
    (data.removeIds.length === 0 && data.insertNodes.length === 0) ||
    data.removeIds.length > 200 ||
    data.insertNodes.length > 200 ||
    (data.coalesceKey !== undefined && !isNonEmptyString(data.coalesceKey, 256))
  ) {
    return invalid('INVALID_PAYLOAD', 'Multi-node replacement requires valid removeIds and/or insertNodes.');
  }
  const removeIds: string[] = [];
  for (const id of data.removeIds) {
    if (!isNonEmptyString(id)) return invalid('INVALID_REFERENCE', 'Every removed node ID must be a non-empty string.');
    removeIds.push(id);
  }
  const insertNodes: DesignNode[] = [];
  const seenInsert = new Set<string>();
  for (const entry of data.insertNodes) {
    if (!isDesignNodeData(entry)) return invalid('INVALID_PAYLOAD', 'Inserted nodes must match the Folio node schema.');
    if (seenInsert.has(entry.id)) return invalid('INVALID_REFERENCE', 'Inserted nodes must have unique IDs.');
    seenInsert.add(entry.id);
    insertNodes.push(entry);
  }
  let selectIds: string[] | undefined;
  if (data.selectIds !== undefined) {
    if (!Array.isArray(data.selectIds) || data.selectIds.length > 200) {
      return invalid('INVALID_PAYLOAD', 'selectIds must be an array of valid node IDs.');
    }
    selectIds = [];
    for (const id of data.selectIds) {
      if (!isNonEmptyString(id)) return invalid('INVALID_REFERENCE', 'Every selected node ID must be a non-empty string.');
      selectIds.push(id);
    }
  }
  return {
    ok: true,
    value: {
      removeIds,
      insertNodes,
      ...(selectIds !== undefined ? { selectIds } : {}),
      ...(data.coalesceKey !== undefined ? { coalesceKey: data.coalesceKey } : {}),
    },
  };
}

export function validateNodeSplitPayload(
  value: unknown,
): ValidationOutcome<NodeSplitPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['nodeId', 'nodes']) ||
    !isNonEmptyString(data.nodeId) ||
    !Array.isArray(data.nodes) ||
    data.nodes.length === 0 ||
    data.nodes.length > 200
  ) {
    return invalid('INVALID_PAYLOAD', 'Node split requires a target node ID and replacement nodes.');
  }
  const nodes: DesignNode[] = [];
  const seenIds = new Set<string>();
  for (const entry of data.nodes) {
    if (!isDesignNodeData(entry)) return invalid('INVALID_PAYLOAD', 'Replacement nodes must match the Folio node schema.');
    if (seenIds.has(entry.id)) return invalid('INVALID_REFERENCE', 'Replacement nodes must have unique IDs.');
    seenIds.add(entry.id);
    nodes.push(entry);
  }
  return { ok: true, value: { nodeId: data.nodeId, nodes } };
}

export function validateNodeUpdateManyPayload(
  value: unknown,
): ValidationOutcome<NodeUpdateManyPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['nodes', 'coalesceKey']) ||
    !Array.isArray(data.nodes) ||
    data.nodes.length === 0 ||
    data.nodes.length > 200 ||
    (data.coalesceKey !== undefined && !isNonEmptyString(data.coalesceKey, 256))
  ) {
    return invalid('INVALID_PAYLOAD', 'Multi-node update requires between 1 and 200 valid nodes.');
  }
  const nodes: DesignNode[] = [];
  const seenIds = new Set<string>();
  for (const entry of data.nodes) {
    if (!isDesignNodeData(entry)) return invalid('INVALID_PAYLOAD', 'Updated nodes must match the Folio node schema.');
    if (seenIds.has(entry.id)) return invalid('INVALID_REFERENCE', 'A node may appear only once in one update command.');
    seenIds.add(entry.id);
    nodes.push(entry);
  }
  return {
    ok: true,
    value: {
      nodes,
      ...(data.coalesceKey !== undefined ? { coalesceKey: data.coalesceKey } : {}),
    },
  };
}

export function validateNodeEditPayload(
  value: unknown,
): ValidationOutcome<NodeEditPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['node', 'coalesceKey']) ||
    !isDesignNodeData(data.node) ||
    !isNonEmptyString(data.coalesceKey, 256)
  ) {
    return invalid('INVALID_PAYLOAD', 'Coalesced node editing requires a valid node and coalesce key.');
  }
  return { ok: true, value: { node: data.node, coalesceKey: data.coalesceKey } };
}

export function validateSelectionSetPayload(
  value: unknown,
): ValidationOutcome<SelectionSetPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['nodeIds']) ||
    !Array.isArray(data.nodeIds) ||
    data.nodeIds.length > 500
  ) {
    return invalid('INVALID_PAYLOAD', 'Selection update requires an array of node IDs.');
  }
  const nodeIds: string[] = [];
  for (const id of data.nodeIds) {
    if (!isNonEmptyString(id)) return invalid('INVALID_REFERENCE', 'Every selected node ID must be a non-empty string.');
    nodeIds.push(id);
  }
  return { ok: true, value: { nodeIds } };
}

export function validateSelectionSelectSimilarPayload(
  value: unknown,
): ValidationOutcome<SelectionSelectSimilarPayload> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (
    !isRecord(data) ||
    !hasOnlyKeys(data, ['criterion']) ||
    (data.criterion !== 'fill' && data.criterion !== 'stroke' && data.criterion !== 'type')
  ) {
    return invalid('INVALID_PAYLOAD', 'Select similar requires a valid criterion ("fill", "stroke", or "type").');
  }
  return { ok: true, value: { criterion: data.criterion } };
}

export function validateEmptyCommandPayload(
  value: unknown,
): ValidationOutcome<
  | SelectionDeselectPayload
  | SelectionInvertPayload
  | HistoryCommitEditPayload
  | HistoryUndoPayload
  | HistoryRedoPayload
> {
  const normalized = cloneRuntimeData(value);
  if (!normalized.ok) return invalid('INVALID_PAYLOAD', 'The payload must contain only plain own data properties.');
  const data = normalized.value;
  if (!isRecord(data) || Object.keys(data).length !== 0) {
    return invalid('INVALID_PAYLOAD', 'This command requires an empty payload object.');
  }
  return { ok: true, value: {} };
}
