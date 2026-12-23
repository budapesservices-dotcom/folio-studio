import type {
  PrototypeAction,
  PrototypeScopeAST,
  PrototypeScopeKind,
  PrototypeStateDef,
  PrototypeCustomLogicPatch,
  PrototypeTransitionEdge,
  PrototypeTrigger,
} from '../types';
import { isFiniteNumber, isRecord, isString } from './primitives';
import { isAstDepthWithinLimit } from './nodesAndDocument';

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = new Set(allowed);
  return Object.keys(value).every((key) => keys.has(key));
}


const MAX_PROTOTYPE_STATES = 128;
const MAX_PROTOTYPE_TRANSITIONS = 512;
const MAX_PROTOTYPE_NODES_PER_STATE = 512;
const MAX_OVERRIDE_PROPERTIES = 64;
const SAFE_OVERRIDE_KEYS = new Set([
  'x', 'y', 'width', 'height', 'rotation', 'opacity', 'visible',
  'fill', 'stroke', 'strokeWidth', 'text', 'style', 'effects',
  'cssFilters', 'surface3d', 'transformOrigin', 'scaleX', 'scaleY',
  'visualOffset', 'customPivot', 'radius', 'fontSize', 'fontWeight',
  'letterSpacing', 'lineHeight', 'textAlign', 'textTransform',
]);

function isSafeJsonValue(value: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 512 && value.every((item) => isSafeJsonValue(item, depth + 1));
  if (!isRecord(value)) return false;
  return Object.entries(value).every(([key, child]) =>
    key !== '__proto__' && key !== 'prototype' && key !== 'constructor' && isSafeJsonValue(child, depth + 1),
  );
}

export function isPrototypeStateDef(value: unknown): value is PrototypeStateDef {
  if (!isRecord(value) || !hasOnlyKeys(value, ['id', 'name', 'layer', 'propertyOverrides', 'addedNodeIds', 'linkedClipId', 'graphPosition']) ||
      !isString(value.id) || !value.id.trim() || value.id.length > 128 ||
      !isString(value.name) || !value.name.trim() || value.name.length > 160 ||
      (value.layer !== 'base' && value.layer !== 'modifier') ||
      !isRecord(value.propertyOverrides) || Object.keys(value.propertyOverrides).length > MAX_PROTOTYPE_NODES_PER_STATE ||
      !Array.isArray(value.addedNodeIds) || value.addedNodeIds.length > MAX_PROTOTYPE_NODES_PER_STATE ||
      !isRecord(value.graphPosition) || !hasOnlyKeys(value.graphPosition, ['x', 'y']) ||
      !isFiniteNumber(value.graphPosition.x) || Math.abs(value.graphPosition.x) > 100000 ||
      !isFiniteNumber(value.graphPosition.y) || Math.abs(value.graphPosition.y) > 100000 ||
      (value.linkedClipId !== undefined && (!isString(value.linkedClipId) || !value.linkedClipId.trim()))) return false;
  const added = new Set<string>();
  for (const id of value.addedNodeIds) {
    if (!isString(id) || !id.trim() || id.length > 128 || added.has(id)) return false;
    added.add(id);
  }
  for (const [nodeId, override] of Object.entries(value.propertyOverrides)) {
    if (!nodeId.trim() || nodeId.length > 128 || !isRecord(override)) return false;
    const keys = Object.keys(override);
    if (keys.length === 0 || keys.length > MAX_OVERRIDE_PROPERTIES) return false;
    for (const [key, item] of Object.entries(override)) {
      if (!SAFE_OVERRIDE_KEYS.has(key) || !isSafeJsonValue(item)) return false;
    }
  }
  return true;
}

function isPrototypeTrigger(value: unknown): value is PrototypeTrigger {
  if (!isRecord(value) || !isString(value.type)) return false;
  switch (value.type) {
    case 'hover':
    case 'focus':
      return hasOnlyKeys(value, ['type', 'reversible']) && Object.keys(value).length === 2 && value.reversible === true;
    case 'pointerDown':
      return hasOnlyKeys(value, ['type', 'reversible']) && Object.keys(value).length === 2 && typeof value.reversible === 'boolean';
    case 'click':
    case 'doubleClick':
      return hasOnlyKeys(value, ['type']) && Object.keys(value).length === 1;
    case 'idle':
      return hasOnlyKeys(value, ['type', 'delayMs']) && Object.keys(value).length === 2 && isFiniteNumber(value.delayMs) && value.delayMs >= 0 && value.delayMs <= 60000;
    case 'pointerTrack':
      return hasOnlyKeys(value, ['type', 'axis', 'hysteresisPx', 'idleMs']) &&
        (value.axis === 'x' || value.axis === 'y' || value.axis === 'radial') &&
        isFiniteNumber(value.hysteresisPx) && value.hysteresisPx >= 0 && value.hysteresisPx <= 10000 &&
        (value.idleMs === undefined || (isFiniteNumber(value.idleMs) && value.idleMs >= 0 && value.idleMs <= 60000));
    case 'scrollTrigger':
      return hasOnlyKeys(value, ['type', 'sectionId', 'start', 'end', 'targetInstanceId']) &&
        isString(value.sectionId) && value.sectionId.length > 0 && value.sectionId.length <= 128 &&
        isFiniteNumber(value.start) && value.start >= 0 && value.start <= 1 &&
        isFiniteNumber(value.end) && value.end >= 0 && value.end <= 1 && value.start <= value.end &&
        (value.targetInstanceId === undefined ||
          (isString(value.targetInstanceId) && value.targetInstanceId.length > 0 && value.targetInstanceId.length <= 128));
    default:
      return false;
  }
}

function isPrototypeAction(value: unknown): value is PrototypeAction {
  if (!isRecord(value) || !isString(value.type)) return false;
  switch (value.type) {
    case 'setState':
      return hasOnlyKeys(value, ['type', 'targetStateId', 'targetInstanceId']) &&
        isString(value.targetStateId) && value.targetStateId.length > 0 &&
        (value.targetInstanceId === undefined || (isString(value.targetInstanceId) && value.targetInstanceId.length > 0));
    case 'toggleState':
      return hasOnlyKeys(value, ['type', 'stateAId', 'stateBId']) && Object.keys(value).length === 3 && isString(value.stateAId) && isString(value.stateBId) && value.stateAId !== value.stateBId;
    case 'navigatePage':
      return hasOnlyKeys(value, ['type', 'targetPageId']) && Object.keys(value).length === 2 && isString(value.targetPageId) && value.targetPageId.length > 0;
    case 'openOverlay':
      return hasOnlyKeys(value, ['type', 'overlayNodeId']) && Object.keys(value).length === 2 && isString(value.overlayNodeId) && value.overlayNodeId.length > 0;
    case 'closeOverlay':
      return hasOnlyKeys(value, ['type', 'overlayNodeId']) &&
        (value.overlayNodeId === undefined || (isString(value.overlayNodeId) && value.overlayNodeId.length > 0));
    case 'scrollToSection':
      return hasOnlyKeys(value, ['type', 'sectionId', 'behavior']) && Object.keys(value).length === 3 && isString(value.sectionId) && value.sectionId.length > 0 &&
        (value.behavior === 'smooth' || value.behavior === 'instant');
    case 'externalUrl':
      return hasOnlyKeys(value, ['type', 'url', 'newTab']) && Object.keys(value).length === 3 && isString(value.url) && value.url.length <= 2048 &&
        (value.url.startsWith('https://') || value.url.startsWith('http://')) && typeof value.newTab === 'boolean';
    default:
      return false;
  }
}

function isPrototypeLogicFragment(value: unknown): value is Pick<PrototypeCustomLogicPatch, 'nodes' | 'connections'> {
  if (!isRecord(value) || !hasOnlyKeys(value, ['nodes', 'connections']) ||
      !Array.isArray(value.nodes) || value.nodes.length > MAX_PROTOTYPE_NODES_PER_STATE ||
      !Array.isArray(value.connections) || value.connections.length > MAX_PROTOTYPE_NODES_PER_STATE * 4 ||
      !isAstDepthWithinLimit(value)) return false;

  const nodeIds = new Set<string>();
  for (const node of value.nodes) {
    if (!isRecord(node) || !hasOnlyKeys(node, ['id', 'type', 'x', 'y', 'data']) ||
        !isString(node.id) || !node.id.trim() || node.id.length > 128 ||
        !isString(node.type) || !node.type.trim() || node.type.length > 128 ||
        !isFiniteNumber(node.x) || Math.abs(node.x) > 100000 ||
        !isFiniteNumber(node.y) || Math.abs(node.y) > 100000 ||
        !isRecord(node.data) || Object.keys(node.data).length > 128 ||
        nodeIds.has(node.id)) return false;
    for (const [key, item] of Object.entries(node.data)) {
      if (!key.trim() || key.length > 128 ||
          !(item === null || typeof item === 'string' || typeof item === 'boolean' ||
            (typeof item === 'number' && Number.isFinite(item)))) return false;
    }
    nodeIds.add(node.id);
  }

  const connectionIds = new Set<string>();
  for (const connection of value.connections) {
    if (!isRecord(connection) || !hasOnlyKeys(connection, [
      'id', 'sourceNodeId', 'sourcePortId', 'targetNodeId', 'targetPortId',
    ]) || !isString(connection.id) || !connection.id.trim() || connection.id.length > 128 ||
      !isString(connection.sourceNodeId) || !nodeIds.has(connection.sourceNodeId) ||
      !isString(connection.sourcePortId) || !connection.sourcePortId.trim() || connection.sourcePortId.length > 128 ||
      !isString(connection.targetNodeId) || !nodeIds.has(connection.targetNodeId) ||
      !isString(connection.targetPortId) || !connection.targetPortId.trim() || connection.targetPortId.length > 128 ||
      connectionIds.has(connection.id)) return false;
    connectionIds.add(connection.id);
  }
  return true;
}

function isPrototypeCustomLogicPatch(value: unknown): value is PrototypeCustomLogicPatch {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    'guardNodeIds', 'sideEffectNodeIds', 'preservedRawGraph', 'nodes', 'connections',
  ]) || !Array.isArray(value.guardNodeIds) || value.guardNodeIds.length > MAX_PROTOTYPE_NODES_PER_STATE ||
      !Array.isArray(value.sideEffectNodeIds) || value.sideEffectNodeIds.length > MAX_PROTOTYPE_NODES_PER_STATE ||
      value.preservedRawGraph !== true ||
      !isPrototypeLogicFragment({ nodes: value.nodes, connections: value.connections })) return false;

  const logicNodeIds = new Set<string>((value.nodes as Array<{ id: string }>).map((node) => node.id));
  const validateReferences = (ids: unknown[]): boolean => {
    const seen = new Set<string>();
    return ids.every((id) => {
      if (!isString(id) || !id.trim() || id.length > 128 || !logicNodeIds.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  };
  return validateReferences(value.guardNodeIds) && validateReferences(value.sideEffectNodeIds);
}

export function isPrototypeTransitionEdge(value: unknown): value is PrototypeTransitionEdge {
  if (!isRecord(value) || !hasOnlyKeys(value, ['id', 'sourceStateId', 'sourceNodeId', 'targetStateId', 'trigger', 'action', 'motion', 'customLogicPatch']) ||
      !isString(value.id) || !value.id.trim() ||
      !isString(value.sourceStateId) || !value.sourceStateId.trim() ||
      (value.sourceNodeId !== undefined && (!isString(value.sourceNodeId) || !value.sourceNodeId.trim())) ||
      (value.targetStateId !== undefined && (!isString(value.targetStateId) || !value.targetStateId.trim())) ||
      !isPrototypeTrigger(value.trigger) || !isPrototypeAction(value.action) ||
      !isRecord(value.motion) || !hasOnlyKeys(value.motion, ['easing', 'durationMs', 'spring']) || !isString(value.motion.easing) || value.motion.easing.length > 128 ||
      !isFiniteNumber(value.motion.durationMs) || value.motion.durationMs < 0 || value.motion.durationMs > 60000) return false;
  if (value.motion.spring !== undefined &&
      (!isRecord(value.motion.spring) || !hasOnlyKeys(value.motion.spring, ['stiffness', 'damping', 'mass']) || !isFiniteNumber(value.motion.spring.stiffness) ||
       !isFiniteNumber(value.motion.spring.damping) || value.motion.spring.stiffness <= 0 ||
       value.motion.spring.damping < 0 ||
       (value.motion.spring.mass !== undefined && (!isFiniteNumber(value.motion.spring.mass) || value.motion.spring.mass <= 0)))) return false;
  if (value.customLogicPatch !== undefined && !isPrototypeCustomLogicPatch(value.customLogicPatch)) return false;
  return true;
}

export function isPrototypeScopeAST(
  value: unknown,
  expectedScopeId: string,
  expectedScopeKind: PrototypeScopeKind,
  nodeIds: ReadonlySet<string>,
  pageIds?: ReadonlySet<string>,
): value is PrototypeScopeAST {
  if (!isRecord(value) || !hasOnlyKeys(value, ['schemaVersion', 'scopeId', 'scopeKind', 'initialStateId', 'states', 'transitions']) ||
      value.schemaVersion !== 1 ||
      value.scopeId !== expectedScopeId || value.scopeId !== `${expectedScopeKind}:${expectedScopeId.slice(expectedScopeKind.length + 1)}` || value.scopeKind !== expectedScopeKind ||
      !isString(value.initialStateId) || !isRecord(value.states) ||
      !isRecord(value.transitions)) return false;
  const stateEntries = Object.entries(value.states);
  const transitionEntries = Object.entries(value.transitions);
  if (stateEntries.length === 0 || stateEntries.length > MAX_PROTOTYPE_STATES ||
      transitionEntries.length > MAX_PROTOTYPE_TRANSITIONS || !Object.prototype.hasOwnProperty.call(value.states, value.initialStateId)) return false;
  const baseStateEntries = stateEntries.filter(([, state]) => isRecord(state) && state.layer === 'base');
  if (baseStateEntries.length !== 1 || baseStateEntries[0][0] !== value.initialStateId) return false;
  for (const [id, state] of stateEntries) {
    if (!id || !isPrototypeStateDef(state) || state.id !== id) return false;
    if (state.addedNodeIds.some((nodeId) => !nodeIds.has(nodeId))) return false;
  }
  for (const [id, edge] of transitionEntries) {
    if (!isPrototypeTransitionEdge(edge) || edge.id !== id ||
        !Object.prototype.hasOwnProperty.call(value.states, edge.sourceStateId) ||
        (edge.targetStateId !== undefined && !Object.prototype.hasOwnProperty.call(value.states, edge.targetStateId))) return false;
    if (edge.sourceNodeId !== undefined && !nodeIds.has(edge.sourceNodeId)) return false;
    if (edge.action.type === 'setState' && (
      !Object.prototype.hasOwnProperty.call(value.states, edge.action.targetStateId) ||
      (expectedScopeKind === 'page' && edge.action.targetInstanceId !== undefined &&
        !nodeIds.has(edge.action.targetInstanceId))
    )) return false;
    if (edge.action.type === 'navigatePage' && pageIds && !pageIds.has(edge.action.targetPageId)) return false;
    if (edge.trigger.type === 'scrollTrigger' &&
        (!nodeIds.has(edge.trigger.sectionId) ||
         (expectedScopeKind === 'page' && edge.trigger.targetInstanceId !== undefined &&
          !nodeIds.has(edge.trigger.targetInstanceId)))) return false;
    if (edge.trigger.type === 'scrollTrigger' && edge.trigger.targetInstanceId &&
        edge.action.type === 'setState' && edge.action.targetInstanceId !== undefined &&
        edge.action.targetInstanceId !== edge.trigger.targetInstanceId) return false;
    if (edge.action.type === 'scrollToSection' && !nodeIds.has(edge.action.sectionId)) return false;
    if ((edge.action.type === 'openOverlay' && !nodeIds.has(edge.action.overlayNodeId)) ||
        (edge.action.type === 'closeOverlay' && edge.action.overlayNodeId !== undefined && !nodeIds.has(edge.action.overlayNodeId))) return false;
    // Custom Logic IDs belong to this edge's own LogicNode fragment, never to
    // the visual document node set used by sourceNodeId/overlay references.
    if (edge.action.type === 'toggleState' &&
        (!Object.prototype.hasOwnProperty.call(value.states, edge.action.stateAId) ||
         !Object.prototype.hasOwnProperty.call(value.states, edge.action.stateBId))) return false;
    if (edge.trigger.type === 'hover' || edge.trigger.type === 'focus' ||
        (edge.trigger.type === 'pointerDown' && edge.trigger.reversible)) {
      const modifierTargetIds = edge.action.type === 'setState'
        ? [edge.action.targetStateId]
        : edge.action.type === 'toggleState'
          ? [edge.action.stateAId, edge.action.stateBId]
          : [];
      const statesById = value.states as Record<string, unknown>;
      if (modifierTargetIds.length === 0 ||
          modifierTargetIds.some((stateId) => {
            const targetState = statesById[stateId];
            return !isRecord(targetState) || targetState.layer !== 'modifier';
          })) return false;
    }
  }
  return true;
}

/** Orphan master-node overrides are retained for one-click diagnostics/cleanup, never dereferenced. */
export function findOrphanPrototypeOverrideNodeIds(
  scope: PrototypeScopeAST,
  nodeIds: ReadonlySet<string>,
): string[] {
  return Object.keys(scope.states).flatMap((stateId) =>
    Object.keys(scope.states[stateId].propertyOverrides).filter((nodeId) => !nodeIds.has(nodeId)),
  ).filter((nodeId, index, all) => all.indexOf(nodeId) === index);
}

export function prototypeScopeValidationError(
  value: unknown,
  expectedScopeId: string,
  expectedScopeKind: PrototypeScopeKind,
  nodes: readonly { id: string }[],
  pageIds?: ReadonlySet<string>,
): string | null {
  const ids = new Set(nodes.map((node) => node.id));
  if (!isPrototypeScopeAST(value, expectedScopeId, expectedScopeKind, ids, pageIds)) {
    return `Prototype scope "${expectedScopeId}" has an invalid schema, initial state, or dangling node/state reference.`;
  }
  return null;
}
export function validatePrototypeScopes(
  pages: readonly { id: string; document: { nodes: readonly { id: string }[] }; prototypeScope?: unknown }[],
  components: readonly { id: string; document: { nodes: readonly { id: string }[] }; prototypeScope?: unknown }[],
): string | null {
  const pageIds = new Set(pages.map((page) => page.id));
  for (const page of pages) {
    if (page.prototypeScope === undefined) continue;
    const error = prototypeScopeValidationError(page.prototypeScope, `page:${page.id}`, 'page', page.document.nodes, pageIds);
    if (error) return error;
  }
  for (const component of components) {
    if (component.prototypeScope === undefined) continue;
    const error = prototypeScopeValidationError(component.prototypeScope, `component:${component.id}`, 'component', component.document.nodes, pageIds);
    if (error) return error;
  }
  return null;
}
