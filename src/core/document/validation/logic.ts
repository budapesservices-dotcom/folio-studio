import type {
  LogicFrame,
  LogicFrameBakedData,
  LogicFrameExposedParam,
  LogicFramePreset,
  LogicGraph,
  LogicNetworkSettings,
  LogicVariableDefinition,
} from '../types';
import { isFiniteNumber, isRecord, isString } from './primitives';

const LOGIC_VALUE_TYPES = new Set(['string', 'number', 'boolean', 'list', 'object']);
const LOGIC_VARIABLE_SCOPES = new Set(['local', 'global']);
const LOGIC_VARIABLE_PERSISTS = new Set(['none', 'local', 'session']);
const LOGIC_FRAME_PARAM_TYPES = new Set(['string', 'number', 'boolean', 'color', 'select']);

export function isLogicVariableDefinition(value: unknown): value is LogicVariableDefinition {
  if (!isRecord(value)) return false;
  if (
    !isString(value.id) || value.id.trim().length === 0 || value.id.length > 128 ||
    !isString(value.name) || value.name.trim().length === 0 || value.name.length > 128 ||
    !isString(value.valueType) || !LOGIC_VALUE_TYPES.has(value.valueType)
  ) {
    return false;
  }
  if (value.description !== undefined && (!isString(value.description) || value.description.length > 512)) {
    return false;
  }
  if (value.scope !== undefined && (!isString(value.scope) || !LOGIC_VARIABLE_SCOPES.has(value.scope))) {
    return false;
  }
  if (value.persist !== undefined && (!isString(value.persist) || !LOGIC_VARIABLE_PERSISTS.has(value.persist))) {
    return false;
  }
  if (value.computed !== undefined && typeof value.computed !== 'boolean') {
    return false;
  }
  if (value.computedExpression !== undefined && (!isString(value.computedExpression) || value.computedExpression.length > 1024)) {
    return false;
  }
  if (value.valueType === 'string') return typeof value.initialValue === 'string';
  if (value.valueType === 'number') return isFiniteNumber(value.initialValue);
  if (value.valueType === 'boolean') return typeof value.initialValue === 'boolean';
  if (value.valueType === 'list') {
    return Array.isArray(value.initialValue) || typeof value.initialValue === 'string';
  }
  return isRecord(value.initialValue) || typeof value.initialValue === 'string';
}

export function isLogicNetworkSettings(value: unknown): value is LogicNetworkSettings {
  if (!isRecord(value)) return false;
  if (Object.prototype.hasOwnProperty.call(value, 'authToken')) return false;
  return (
    isString(value.baseUrl) && value.baseUrl.length <= 2048 &&
    isString(value.globalHeaders) && value.globalHeaders.length <= 8192 &&
    isString(value.authSecretRef) && value.authSecretRef.length <= 128
  );
}

function isLogicFrameExposedParam(value: unknown): value is LogicFrameExposedParam {
  return (
    isRecord(value) &&
    isString(value.paramId) && value.paramId.trim().length > 0 &&
    isString(value.nodeId) && value.nodeId.trim().length > 0 &&
    isString(value.field) && value.field.trim().length > 0 &&
    isString(value.label) && value.label.trim().length > 0 &&
    isString(value.type) && LOGIC_FRAME_PARAM_TYPES.has(value.type)
  );
}

function isLogicFrameBakedData(value: unknown): value is LogicFrameBakedData {
  if (!isRecord(value)) return false;
  if (
    !Array.isArray(value.exposedInputs) ||
    !Array.isArray(value.exposedOutputs) ||
    !Array.isArray(value.exposedParams) ||
    !isRecord(value.compiledPlan)
  ) {
    return false;
  }
  for (const inp of value.exposedInputs) {
    if (
      !isRecord(inp) ||
      !isString(inp.portId) || inp.portId.trim().length === 0 ||
      !isString(inp.targetNodeId) || inp.targetNodeId.trim().length === 0 ||
      !isString(inp.targetPort) || inp.targetPort.trim().length === 0 ||
      !isString(inp.label) ||
      (inp.kind !== 'exec' && inp.kind !== 'data') ||
      (inp.dataType !== undefined && !isString(inp.dataType))
    ) {
      return false;
    }
  }
  for (const outp of value.exposedOutputs) {
    if (
      !isRecord(outp) ||
      !isString(outp.portId) || outp.portId.trim().length === 0 ||
      !isString(outp.sourceNodeId) || outp.sourceNodeId.trim().length === 0 ||
      !isString(outp.sourcePort) || outp.sourcePort.trim().length === 0 ||
      !isString(outp.label) ||
      (outp.kind !== 'exec' && outp.kind !== 'data') ||
      (outp.dataType !== undefined && !isString(outp.dataType))
    ) {
      return false;
    }
  }
  for (const param of value.exposedParams) {
    if (!isLogicFrameExposedParam(param)) return false;
  }
  const plan = value.compiledPlan;
  if (
    plan.version !== 1 ||
    !Array.isArray(plan.internalNodeIds) ||
    !plan.internalNodeIds.every((id) => isString(id) && id.trim().length > 0) ||
    !isRecord(plan.entryRoutes) ||
    !Array.isArray(plan.steps)
  ) {
    return false;
  }
  for (const step of plan.steps) {
    if (
      !isRecord(step) ||
      !isString(step.nodeId) || step.nodeId.trim().length === 0 ||
      !isFiniteNumber(step.order) ||
      !isRecord(step.nextByPort) ||
      !isRecord(step.dataInputs) ||
      !isRecord(step.externalExitsByPort)
    ) {
      return false;
    }
  }
  if (value.bakedAt !== undefined && !isString(value.bakedAt)) return false;
  return true;
}

export function isLogicFrame(
  value: unknown,
  validNodeIds?: ReadonlySet<string>,
): value is LogicFrame {
  if (!isRecord(value)) return false;
  if (
    !isString(value.id) || value.id.trim().length === 0 || value.id.length > 128 ||
    !isString(value.title) || value.title.trim().length === 0 || value.title.length > 128 ||
    !isString(value.color) || value.color.trim().length === 0 || value.color.length > 64 ||
    typeof value.isBaked !== 'boolean' ||
    !isRecord(value.bounds) ||
    !isFiniteNumber(value.bounds.x) ||
    !isFiniteNumber(value.bounds.y) ||
    !isFiniteNumber(value.bounds.width) || value.bounds.width < 40 ||
    !isFiniteNumber(value.bounds.height) || value.bounds.height < 40 ||
    !Array.isArray(value.childNodeIds)
  ) {
    return false;
  }
  const childSeen = new Set<string>();
  for (const cid of value.childNodeIds) {
    if (!isString(cid) || cid.trim().length === 0 || childSeen.has(cid)) return false;
    if (validNodeIds && !validNodeIds.has(cid)) return false;
    childSeen.add(cid);
  }
  if (value.exposedParams !== undefined) {
    if (!Array.isArray(value.exposedParams)) return false;
    for (const param of value.exposedParams) {
      if (!isLogicFrameExposedParam(param)) return false;
    }
  }
  if (value.bakedData !== undefined && !isLogicFrameBakedData(value.bakedData)) {
    return false;
  }
  return true;
}

/** Validates the structural node/connection portion shared by full graphs and bounded Prototype edge fragments. */
export function validateLogicGraphFragment(nodes: unknown, connections: unknown): Set<string> | null {
  if (!Array.isArray(nodes) || !Array.isArray(connections)) return null;
  const nodeIds = new Set<string>();
  for (const node of nodes) {
    if (!isRecord(node) || !isString(node.id) || node.id.trim().length === 0 ||
        !isString(node.type) || node.type.trim().length === 0 ||
        !isFiniteNumber(node.x) || !isFiniteNumber(node.y) || !isRecord(node.data) ||
        nodeIds.has(node.id) || !Object.values(node.data).every((item) =>
          item === null || typeof item === 'string' || typeof item === 'boolean' || isFiniteNumber(item),
        )) return null;
    nodeIds.add(node.id);
  }
  const connectionIds = new Set<string>();
  for (const connection of connections) {
    if (!isRecord(connection) || !isString(connection.id) || connection.id.trim().length === 0 ||
        !isString(connection.sourceNodeId) || !isString(connection.sourcePortId) || connection.sourcePortId.trim().length === 0 ||
        !isString(connection.targetNodeId) || !isString(connection.targetPortId) || connection.targetPortId.trim().length === 0 ||
        !nodeIds.has(connection.sourceNodeId) || !nodeIds.has(connection.targetNodeId) ||
        connectionIds.has(connection.id)) return null;
    connectionIds.add(connection.id);
  }
  return nodeIds;
}

export function isLogicGraph(value: unknown): value is LogicGraph {
  if (!isRecord(value) || !isString(value.id) || value.id.trim().length === 0 || !isString(value.name) || value.name.trim().length === 0) return false;
  if (!['project', 'page', 'component'].includes(String(value.scope))) return false;
  if (value.scope === 'project') {
    if (value.targetId !== null) return false;
  } else if (!isString(value.targetId) || value.targetId.trim().length === 0) {
    return false;
  }
  if (!isString(value.createdAt) || !isString(value.updatedAt)) return false;
  if (value.networkSettings !== undefined && !isLogicNetworkSettings(value.networkSettings)) return false;
  if (value.variables !== undefined) {
    if (!Array.isArray(value.variables)) return false;
    const ids = new Set<string>();
    const names = new Set<string>();
    for (const variable of value.variables) {
      if (!isLogicVariableDefinition(variable)) return false;
      const normalizedName = variable.name.trim().toLowerCase();
      if (ids.has(variable.id) || names.has(normalizedName)) return false;
      ids.add(variable.id);
      names.add(normalizedName);
    }
  }
  const nodeIds = validateLogicGraphFragment(value.nodes, value.connections);
  if (!nodeIds) return false;

  if (value.frames !== undefined) {
    if (!Array.isArray(value.frames) || value.frames.length > 256) return false;
    const frameIds = new Set<string>();
    for (const frame of value.frames) {
      if (!isLogicFrame(frame, nodeIds)) return false;
      if (frameIds.has(frame.id)) return false;
      frameIds.add(frame.id);
    }
  }
  return true;
}

export function isLogicFramePreset(value: unknown): value is LogicFramePreset {
  if (!isRecord(value)) return false;
  if (
    !isString(value.id) || value.id.trim().length === 0 || value.id.length > 128 ||
    !isString(value.name) || value.name.trim().length === 0 || value.name.length > 128 ||
    (value.description !== undefined && (!isString(value.description) || value.description.length > 512)) ||
    !isString(value.color) || value.color.trim().length === 0 ||
    !isString(value.createdAt) || value.createdAt.trim().length === 0 ||
    !Array.isArray(value.nodes) ||
    !Array.isArray(value.connections)
  ) {
    return false;
  }
  const nodeIds = new Set<string>();
  for (const node of value.nodes) {
    if (
      !isRecord(node) || !isString(node.id) || node.id.trim().length === 0 ||
      !isString(node.type) || node.type.trim().length === 0 ||
      !isFiniteNumber(node.x) || !isFiniteNumber(node.y) || !isRecord(node.data)
    ) {
      return false;
    }
    if (nodeIds.has(node.id)) return false;
    nodeIds.add(node.id);
    if (!Object.values(node.data).every((item) =>
      item === null || typeof item === 'string' || typeof item === 'boolean' || isFiniteNumber(item),
    )) {
      return false;
    }
  }
  const connIds = new Set<string>();
  for (const conn of value.connections) {
    if (
      !isRecord(conn) || !isString(conn.id) || conn.id.trim().length === 0 ||
      !isString(conn.sourceNodeId) || !isString(conn.sourcePortId) || conn.sourcePortId.trim().length === 0 ||
      !isString(conn.targetNodeId) || !isString(conn.targetPortId) || conn.targetPortId.trim().length === 0 ||
      !nodeIds.has(conn.sourceNodeId) || !nodeIds.has(conn.targetNodeId)
    ) {
      return false;
    }
    if (connIds.has(conn.id)) return false;
    connIds.add(conn.id);
  }
  return isLogicFrame(value.frame, nodeIds);
}
