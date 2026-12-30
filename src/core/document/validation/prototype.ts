import type {
  PrototypeAction,
  PrototypeScopeAST,
  PrototypeScopeKind,
  PrototypeStateDef,
  PrototypeCustomLogicPatch,
  PrototypeTransitionEdge,
  PrototypeTrigger,
  PrototypeFollowActiveTargetConfig,
  PrototypeActiveTargetBinding,
  PrototypeMouseTrackingConfig,
  PrototypeParentScopeInheritance,
  PrototypeAnimationBinding,
  PrototypeMouseChannelMapping,
  AnimationClip,
  AnimationStateMachine,
  ComponentDefinition,
  FolioPage,
} from '../types';
import { isFiniteNumber, isRecord, isString } from './primitives';
import { validateLogicGraphFragment } from './logic';
import { isAstDepthWithinLimit } from './nodesAndDocument';

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}


const PROTOTYPE_MOUSE_CHANNELS = new Set([
  'pointer.nx', 'pointer.ny', 'pointer.distance', 'pointer.angle', 'pointer.idleMs',
  'pointer.zoneX', 'pointer.zoneY',
]);
const PROTOTYPE_FACIAL_EXPRESSIONS = new Set([
  'neutral', 'happy', 'sad', 'angry', 'surprised', 'fearful',
]);
const PROTOTYPE_FACIAL_CHANNELS = new Set([
  'jawOpen', 'smile', 'mouthWide', 'mouthPucker', 'browRaise',
  'browFurrow', 'blinkLeft', 'blinkRight', 'eyeLookX', 'eyeLookY',
]);

function isBoundedString(value: unknown, max = 128): value is string {
  return isString(value) && value.trim().length > 0 && value.length <= max;
}

function isPrototypeMotionConfig(value: unknown): value is PrototypeFollowActiveTargetConfig['motion'] {
  if (!isRecord(value) || !hasOnlyKeys(value, ['easing', 'durationMs', 'spring']) ||
      !isBoundedString(value.easing) || value.easing.length > 128 ||
      !isFiniteNumber(value.durationMs) || value.durationMs < 0 || value.durationMs > 60000) return false;
  const spring = value.spring;
  return spring === undefined || (
    isRecord(spring) && hasOnlyKeys(spring, ['stiffness', 'damping', 'mass']) &&
    isFiniteNumber(spring.stiffness) && spring.stiffness > 0 && spring.stiffness <= 100000 &&
    isFiniteNumber(spring.damping) && spring.damping >= 0 && spring.damping <= 100000 &&
    (spring.mass === undefined || (isFiniteNumber(spring.mass) && spring.mass > 0 && spring.mass <= 10000))
  );
}

export function isPrototypeFollowActiveTargetConfig(value: unknown): value is PrototypeFollowActiveTargetConfig {
  return isRecord(value) &&
    hasOnlyKeys(value, [
      'indicatorNodeId', 'fallbackTargetNodeId', 'matchBorderRadius', 'followAxis',
      'anchorX', 'anchorY', 'widthMode', 'heightMode', 'fixedWidth', 'fixedHeight',
      'offsetX', 'offsetY', 'motion',
    ]) &&
    (value.indicatorNodeId === undefined || isBoundedString(value.indicatorNodeId)) &&
    (value.fallbackTargetNodeId === undefined || isBoundedString(value.fallbackTargetNodeId)) &&
    (value.matchBorderRadius === undefined || typeof value.matchBorderRadius === 'boolean') &&
    (value.followAxis === undefined || value.followAxis === 'xy' || value.followAxis === 'x' || value.followAxis === 'y') &&
    (value.anchorX === undefined || value.anchorX === 'start' || value.anchorX === 'center' || value.anchorX === 'end') &&
    (value.anchorY === undefined || value.anchorY === 'start' || value.anchorY === 'center' || value.anchorY === 'end') &&
    (value.widthMode === undefined || value.widthMode === 'match' || value.widthMode === 'fixed') &&
    (value.heightMode === undefined || value.heightMode === 'match' || value.heightMode === 'fixed') &&
    (value.fixedWidth === undefined || (isFiniteNumber(value.fixedWidth) && value.fixedWidth > 0 && value.fixedWidth <= 100000)) &&
    (value.fixedHeight === undefined || (isFiniteNumber(value.fixedHeight) && value.fixedHeight > 0 && value.fixedHeight <= 100000)) &&
    (value.offsetX === undefined || (isFiniteNumber(value.offsetX) && Math.abs(value.offsetX) <= 100000)) &&
    (value.offsetY === undefined || (isFiniteNumber(value.offsetY) && Math.abs(value.offsetY) <= 100000)) &&
    isPrototypeMotionConfig(value.motion);
}

export function isPrototypeActiveTargetBinding(value: unknown): value is PrototypeActiveTargetBinding {
  return isRecord(value) &&
    hasOnlyKeys(value, ['itemNodeId', 'targetStateId', 'trigger']) &&
    isBoundedString(value.itemNodeId) &&
    isBoundedString(value.targetStateId) &&
    (value.trigger === undefined || value.trigger === 'click' || value.trigger === 'hover' || value.trigger === 'focus');
}

export function isPrototypeMouseTrackingConfig(value: unknown): value is PrototypeMouseTrackingConfig {
  return isRecord(value) &&
    hasOnlyKeys(value, ['coordinateSpace', 'normalization', 'deadzone', 'hysteresis', 'idleTimeoutMs', 'idleDecayMs', 'smoothing']) &&
    (value.coordinateSpace === 'container' || value.coordinateSpace === 'viewport') &&
    (value.normalization === 'signed' || value.normalization === 'unit') &&
    isFiniteNumber(value.deadzone) && value.deadzone >= 0 && value.deadzone <= 0.5 &&
    isRecord(value.hysteresis) && hasOnlyKeys(value.hysteresis, ['enter', 'exit']) &&
    isFiniteNumber(value.hysteresis.enter) && value.hysteresis.enter > 0 && value.hysteresis.enter <= 1 &&
    isFiniteNumber(value.hysteresis.exit) && value.hysteresis.exit >= value.deadzone &&
    value.hysteresis.exit < value.hysteresis.enter &&
    isFiniteNumber(value.idleTimeoutMs) && value.idleTimeoutMs >= 0 && value.idleTimeoutMs <= 60000 &&
    isFiniteNumber(value.idleDecayMs) && value.idleDecayMs >= 1 && value.idleDecayMs <= 60000 &&
    isFiniteNumber(value.smoothing) && value.smoothing >= 0 && value.smoothing <= 1;
}

export function isPrototypeParentScopeInheritance(value: unknown): value is PrototypeParentScopeInheritance {
  if (!isRecord(value) || !hasOnlyKeys(value, ['source', 'inheritActiveState', 'stateMap', 'channels', 'precedence']) ||
      value.source !== 'immediate-parent' || typeof value.inheritActiveState !== 'boolean' ||
      !Array.isArray(value.channels) || value.channels.length > 64 ||
      value.precedence !== 'local-wins') return false;
  const channels = new Set<string>();
  for (const channel of value.channels) {
    if (!isBoundedString(channel) || channels.has(channel) ||
        channel === '__proto__' || channel === 'constructor' || channel === 'prototype') return false;
    channels.add(channel);
  }
  if (value.stateMap !== undefined) {
    if (!isRecord(value.stateMap) || Object.keys(value.stateMap).length > 128) return false;
    for (const [parentStateId, childStateId] of Object.entries(value.stateMap)) {
      if (!isBoundedString(parentStateId) || !isBoundedString(childStateId)) return false;
    }
  }
  return true;
}

function isPrototypeMouseChannelMapping(value: unknown): value is PrototypeMouseChannelMapping {
  if (!isRecord(value) || !hasOnlyKeys(value, ['sourceChannel', 'target', 'range']) ||
      !isString(value.sourceChannel) || !PROTOTYPE_MOUSE_CHANNELS.has(value.sourceChannel) ||
      !isRecord(value.target)) return false;
  const target = value.target;
  const validTarget = target.kind === 'state-machine-parameter'
    ? hasOnlyKeys(target, ['kind', 'parameterId']) && isBoundedString(target.parameterId)
    : target.kind === 'facial-channel'
      ? hasOnlyKeys(target, ['kind', 'channel']) && isString(target.channel) && PROTOTYPE_FACIAL_CHANNELS.has(target.channel)
      : target.kind === 'ik-target'
        ? hasOnlyKeys(target, ['kind', 'constraintId', 'axis']) &&
          isBoundedString(target.constraintId) && (target.axis === 'x' || target.axis === 'y')
        : false;
  if (!validTarget) return false;
  if (value.range === undefined) return true;
  return isRecord(value.range) && hasOnlyKeys(value.range, ['inputMin', 'inputMax', 'outputMin', 'outputMax']) &&
    isFiniteNumber(value.range.inputMin) && isFiniteNumber(value.range.inputMax) &&
    value.range.inputMin < value.range.inputMax &&
    isFiniteNumber(value.range.outputMin) && isFiniteNumber(value.range.outputMax) &&
    Math.abs(value.range.outputMin) <= 1000000 && Math.abs(value.range.outputMax) <= 1000000;
}

export function isPrototypeAnimationBinding(value: unknown): value is PrototypeAnimationBinding {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    'id', 'stateId', 'stateMachineId', 'rigId', 'clipId', 'parameterValues',
    'triggerIds', 'facial', 'mouseMappings',
  ]) || !isBoundedString(value.id) || !isBoundedString(value.stateMachineId) ||
      (value.stateId !== undefined && !isBoundedString(value.stateId)) ||
      (value.rigId !== undefined && !isBoundedString(value.rigId)) ||
      (value.clipId !== undefined && !isBoundedString(value.clipId))) return false;
  if (value.parameterValues !== undefined) {
    if (!isRecord(value.parameterValues) || Object.keys(value.parameterValues).length > 128) return false;
    for (const [id, item] of Object.entries(value.parameterValues)) {
      if (!isBoundedString(id) || !(typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item)))) return false;
    }
  }
  if (value.triggerIds !== undefined) {
    if (!Array.isArray(value.triggerIds) || value.triggerIds.length > 128) return false;
    const ids = new Set<string>();
    for (const id of value.triggerIds) {
      if (!isBoundedString(id) || ids.has(id)) return false;
      ids.add(id);
    }
  }
  if (value.facial !== undefined) {
    const facial = value.facial;
    if (!isRecord(facial) || !hasOnlyKeys(facial, ['expression', 'channels']) ||
        (facial.expression !== undefined && (!isString(facial.expression) || !PROTOTYPE_FACIAL_EXPRESSIONS.has(facial.expression)))) return false;
    if (facial.channels !== undefined) {
      if (!isRecord(facial.channels) || Object.keys(facial.channels).length > 10) return false;
      for (const [channel, number] of Object.entries(facial.channels)) {
        if (!PROTOTYPE_FACIAL_CHANNELS.has(channel) || !isFiniteNumber(number) || number < -1 || number > 1) return false;
      }
    }
  }
  if (value.mouseMappings !== undefined) {
    if (!Array.isArray(value.mouseMappings) || value.mouseMappings.length > 32 ||
        !value.mouseMappings.every(isPrototypeMouseChannelMapping)) return false;
  }
  return true;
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
  if (!isRecord(value) || !hasOnlyKeys(value, ['id', 'name', 'layer', 'propertyOverrides', 'addedNodeIds', 'linkedClipId', 'activeTargetNodeId', 'parentStateId', 'graphPosition']) ||
      !isString(value.id) || !value.id.trim() || value.id.length > 128 ||
      !isString(value.name) || !value.name.trim() || value.name.length > 160 ||
      (value.layer !== 'base' && value.layer !== 'modifier') ||
      !isRecord(value.propertyOverrides) || Object.keys(value.propertyOverrides).length > MAX_PROTOTYPE_NODES_PER_STATE ||
      !Array.isArray(value.addedNodeIds) || value.addedNodeIds.length > MAX_PROTOTYPE_NODES_PER_STATE ||
      !isRecord(value.graphPosition) || !hasOnlyKeys(value.graphPosition, ['x', 'y']) ||
      !isFiniteNumber(value.graphPosition.x) || Math.abs(value.graphPosition.x) > 100000 ||
      !isFiniteNumber(value.graphPosition.y) || Math.abs(value.graphPosition.y) > 100000 ||
      (value.linkedClipId !== undefined && (!isString(value.linkedClipId) || !value.linkedClipId.trim())) ||
      (value.activeTargetNodeId !== undefined && !isBoundedString(value.activeTargetNodeId)) ||
      (value.parentStateId !== undefined && value.parentStateId !== null && !isBoundedString(value.parentStateId))) return false;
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

function isPrototypeMotion(value: unknown): value is PrototypeTransitionEdge['motion'] {
  if (!isRecord(value) || !hasOnlyKeys(value, ['easing', 'durationMs', 'spring']) ||
      !isString(value.easing) || value.easing.length > 128 ||
      !isFiniteNumber(value.durationMs) || value.durationMs < 0 || value.durationMs > 60000) return false;
  const spring = value.spring;
  return spring === undefined || (
    isRecord(spring) && hasOnlyKeys(spring, ['stiffness', 'damping', 'mass']) &&
    isFiniteNumber(spring.stiffness) && spring.stiffness > 0 &&
    isFiniteNumber(spring.damping) && spring.damping >= 0 &&
    (spring.mass === undefined || (isFiniteNumber(spring.mass) && spring.mass > 0))
  );
}

export function isPrototypeCustomLogicPatch(value: unknown): value is PrototypeCustomLogicPatch {
  if (!isRecord(value) || !hasOnlyKeys(value, [
    'guardNodeIds', 'sideEffectNodeIds', 'preservedRawGraph', 'nodes', 'connections',
  ]) || !Array.isArray(value.guardNodeIds) || value.guardNodeIds.length > MAX_PROTOTYPE_NODES_PER_STATE ||
      !Array.isArray(value.sideEffectNodeIds) || value.sideEffectNodeIds.length > MAX_PROTOTYPE_NODES_PER_STATE ||
      value.preservedRawGraph !== true || !isAstDepthWithinLimit(value) ||
      !Array.isArray(value.nodes) || value.nodes.length > MAX_PROTOTYPE_NODES_PER_STATE ||
      !Array.isArray(value.connections) || value.connections.length > MAX_PROTOTYPE_NODES_PER_STATE * 4) return false;
  const nodeIds = validateLogicGraphFragment(value.nodes, value.connections);
  const validIds = (ids: unknown[]) => nodeIds !== null && new Set(ids).size === ids.length &&
    ids.every((id) => isString(id) && nodeIds.has(id));
  return validIds(value.guardNodeIds) && validIds(value.sideEffectNodeIds);
}

export function isPrototypeTransitionEdge(value: unknown): value is PrototypeTransitionEdge {
  if (!isRecord(value) || !hasOnlyKeys(value, ['id', 'sourceStateId', 'sourceNodeId', 'targetStateId', 'trigger', 'action', 'motion', 'customLogicPatch']) ||
      !isString(value.id) || !value.id.trim() ||
      !isString(value.sourceStateId) || !value.sourceStateId.trim() ||
      (value.sourceNodeId !== undefined && (!isString(value.sourceNodeId) || !value.sourceNodeId.trim())) ||
      (value.targetStateId !== undefined && (!isString(value.targetStateId) || !value.targetStateId.trim())) ||
      !isPrototypeTrigger(value.trigger) || !isPrototypeAction(value.action) ||
      !isPrototypeMotion(value.motion)) return false;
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
  if (!isRecord(value) || !hasOnlyKeys(value, ['schemaVersion', 'scopeId', 'scopeKind', 'initialStateId', 'states', 'transitions', 'followActiveTarget', 'activeTargetBindings', 'mouseTracking', 'parentInheritance', 'animationBindings']) ||
      (value.schemaVersion !== 1 && value.schemaVersion !== 2) ||
      value.scopeId !== expectedScopeId || value.scopeId !== `${expectedScopeKind}:${expectedScopeId.slice(expectedScopeKind.length + 1)}` || value.scopeKind !== expectedScopeKind ||
      !isString(value.initialStateId) || !isRecord(value.states) ||
      !isRecord(value.transitions)) return false;
  const stateEntries = Object.entries(value.states);
  const transitionEntries = Object.entries(value.transitions);
  if (stateEntries.length === 0 || stateEntries.length > MAX_PROTOTYPE_STATES ||
      transitionEntries.length > MAX_PROTOTYPE_TRANSITIONS || !Object.hasOwn(value.states, value.initialStateId)) return false;
  const statesById = value.states as Record<string, PrototypeStateDef>;
  for (const [id, state] of stateEntries) {
    if (!id || !isPrototypeStateDef(state) || state.id !== id ||
        (value.schemaVersion === 1 && state.parentStateId !== undefined) ||
        (value.schemaVersion === 2 && (!Object.hasOwn(state, 'parentStateId') ||
          (state.parentStateId !== null && (!isString(state.parentStateId) || !Object.hasOwn(value.states, state.parentStateId))))) ||
        (state.layer === 'base' && id !== value.initialStateId) ||
        state.addedNodeIds.some((nodeId) => !nodeIds.has(nodeId)) ||
        (state.activeTargetNodeId !== undefined && !nodeIds.has(state.activeTargetNodeId))) return false;
  }
  if (statesById[value.initialStateId].layer !== 'base') return false;
  if (value.schemaVersion === 2) {
    if (statesById[value.initialStateId].parentStateId !== null) return false;
    const completed = new Set<string>();
    for (const stateId of Object.keys(statesById)) {
      const active = new Set<string>();
      let cursor: string | null = stateId;
      while (cursor !== null && !completed.has(cursor)) {
        if (active.has(cursor)) return false;
        active.add(cursor);
        const parentStateId: string | null | undefined = statesById[cursor]?.parentStateId;
        cursor = typeof parentStateId === 'string' ? parentStateId : null;
      }
      for (const visitedId of active) completed.add(visitedId);
    }
  }
  if (value.followActiveTarget !== undefined && !isPrototypeFollowActiveTargetConfig(value.followActiveTarget)) return false;
  if (value.activeTargetBindings !== undefined) {
    if (!Array.isArray(value.activeTargetBindings) || value.activeTargetBindings.length > 128) return false;
    const bindingKeys = new Set<string>();
    for (const binding of value.activeTargetBindings) {
      if (!isPrototypeActiveTargetBinding(binding) ||
          !nodeIds.has(binding.itemNodeId) ||
          !Object.hasOwn(statesById, binding.targetStateId)) return false;
      const key = binding.itemNodeId + '\\0' + (binding.trigger ?? 'click');
      if (bindingKeys.has(key)) return false;
      bindingKeys.add(key);
    }
  }
  if (value.mouseTracking !== undefined && !isPrototypeMouseTrackingConfig(value.mouseTracking)) return false;
  if (value.parentInheritance !== undefined && !isPrototypeParentScopeInheritance(value.parentInheritance)) return false;
  if (value.animationBindings !== undefined) {
    if (!isRecord(value.animationBindings) || Object.keys(value.animationBindings).length > 128) return false;
    for (const [id, binding] of Object.entries(value.animationBindings)) {
      if (!isPrototypeAnimationBinding(binding) || binding.id !== id ||
          (binding.stateId !== undefined && !Object.hasOwn(value.states, binding.stateId))) return false;
    }
  }
  const parentInheritance = value.parentInheritance as PrototypeParentScopeInheritance | undefined;
  if (parentInheritance?.stateMap !== undefined &&
      Object.values(parentInheritance.stateMap).some((stateId) => !Object.hasOwn(statesById, stateId))) return false;
  if (parentInheritance !== undefined && expectedScopeKind !== 'component') return false;
  if (value.followActiveTarget !== undefined) {
    const follower = value.followActiveTarget as PrototypeFollowActiveTargetConfig;
    if ((follower.indicatorNodeId !== undefined && !nodeIds.has(follower.indicatorNodeId)) ||
        (follower.fallbackTargetNodeId !== undefined && !nodeIds.has(follower.fallbackTargetNodeId))) return false;
  }
  for (const [id, edge] of transitionEntries) {
    if (!isPrototypeTransitionEdge(edge) || edge.id !== id ||
        !Object.hasOwn(value.states, edge.sourceStateId) ||
        (edge.targetStateId !== undefined && !Object.hasOwn(value.states, edge.targetStateId))) return false;
    if (edge.sourceNodeId !== undefined && !nodeIds.has(edge.sourceNodeId)) return false;
    if (edge.action.type === 'setState' && (
      !Object.hasOwn(value.states, edge.action.targetStateId) ||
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
        (!Object.hasOwn(value.states, edge.action.stateAId) ||
         !Object.hasOwn(value.states, edge.action.stateBId))) return false;
    if (edge.trigger.type === 'hover' || edge.trigger.type === 'focus' ||
        (edge.trigger.type === 'pointerDown' && edge.trigger.reversible)) {
      const targetIds = edge.action.type === 'setState'
        ? [edge.action.targetStateId]
        : edge.action.type === 'toggleState' ? [edge.action.stateAId, edge.action.stateBId] : [];
      if (statesById[edge.sourceStateId].layer !== 'base' || !targetIds.length ||
          targetIds.some((stateId) => statesById[stateId].layer !== 'modifier')) return false;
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
function validatePrototypeAnimationBindingReferences(
  scope: PrototypeScopeAST,
  ownerLabel: string,
  clips: readonly AnimationClip[],
  machines: readonly AnimationStateMachine[],
  validRigIds: ReadonlySet<string>,
): string | null {
  const bindings = Object.values(scope.animationBindings ?? {});
  const machineIds = new Set(bindings.map((binding) => binding.stateMachineId));
  if (machineIds.size > 1) {
    return `Prototype scope "${ownerLabel}" binds more than one State Machine; use one deterministic machine per scope.`;
  }
  const machineById = new Map(machines.map((machine) => [machine.id, machine]));
  const clipIds = new Set(clips.map((clip) => clip.id));
  for (const binding of bindings) {
    const machine = machineById.get(binding.stateMachineId);
    if (!machine) return `Prototype binding "${binding.id}" references missing State Machine "${binding.stateMachineId}" in ${ownerLabel}.`;
    if (binding.rigId && !validRigIds.has(binding.rigId)) {
      return `Prototype binding "${binding.id}" references missing Rig "${binding.rigId}" in ${ownerLabel}.`;
    }
    if (binding.clipId && (!clipIds.has(binding.clipId) ||
        !machine.states.some((state) => state.clipId === binding.clipId))) {
      return `Prototype binding "${binding.id}" references an Animation Clip that is missing or is not assigned to a State Machine state in ${ownerLabel}.`;
    }
    const parameters = new Map(machine.parameters.map((parameter) => [parameter.id, parameter]));
    for (const [parameterId, value] of Object.entries(binding.parameterValues ?? {})) {
      const parameter = parameters.get(parameterId);
      if (!parameter || parameter.type === 'trigger' ||
          (parameter.type === 'boolean' && typeof value !== 'boolean') ||
          (parameter.type === 'number' && typeof value !== 'number')) {
        return `Prototype binding "${binding.id}" has an invalid value for State Machine parameter "${parameterId}" in ${ownerLabel}.`;
      }
    }
    for (const triggerId of binding.triggerIds ?? []) {
      if (parameters.get(triggerId)?.type !== 'trigger') {
        return `Prototype binding "${binding.id}" references missing or non-trigger parameter "${triggerId}" in ${ownerLabel}.`;
      }
    }
    if (binding.facial && !binding.rigId) {
      return `Prototype binding "${binding.id}" defines Facial inputs without a target Rig in ${ownerLabel}.`;
    }
    for (const mapping of binding.mouseMappings ?? []) {
      const target = mapping.target;
      if (target.kind === 'state-machine-parameter' &&
          parameters.get(target.parameterId)?.type !== 'number') {
        return `Prototype binding "${binding.id}" maps a mouse channel to missing or non-numeric parameter "${target.parameterId}" in ${ownerLabel}.`;
      }
      if (target.kind === 'facial-channel' && !binding.rigId) {
        return `Prototype binding "${binding.id}" maps a mouse channel to Facial input without a target Rig in ${ownerLabel}.`;
      }
      if (target.kind === 'ik-target') {
        const constraint = [
          ...(machine.ikConstraints ?? []),
          ...(machine.aimConstraints ?? []),
          ...(machine.followConstraints ?? []),
        ].find((candidate) => candidate.id === target.constraintId);
        if (!constraint) {
          return `Prototype binding "${binding.id}" references missing IK / Aim / Follow constraint "${target.constraintId}" in ${ownerLabel}.`;
        }
        if (binding.rigId && binding.rigId !== constraint.rigId) {
          return `Prototype binding "${binding.id}" maps a mouse channel to a constraint on a different Rig in ${ownerLabel}.`;
        }
        const targetParameterId = target.axis === 'x'
          ? constraint.targetXParameterId
          : constraint.targetYParameterId;
        if (parameters.get(targetParameterId)?.type !== 'number') {
          return `Prototype binding "${binding.id}" maps a mouse channel to a constraint with a missing numeric target parameter in ${ownerLabel}.`;
        }
      }
    }
  }
  return null;
}

export interface PrototypeScopeValidationResources {
  animations?: readonly AnimationClip[];
  stateMachines?: readonly AnimationStateMachine[];
}

export function validatePrototypeScopes(
  pages: readonly FolioPage[],
  components: readonly ComponentDefinition[],
  resources: PrototypeScopeValidationResources = {},
): string | null {
  const pageIds = new Set(pages.map((page) => page.id));
  for (const page of pages) {
    const scope = page.prototypeScope;
    if (scope === undefined) continue;
    const error = prototypeScopeValidationError(scope, `page:${page.id}`, 'page', page.document.nodes, pageIds);
    if (error) return error;
    if (!isPrototypeScopeAST(scope, `page:${page.id}`, 'page', new Set(page.document.nodes.map((node) => node.id)), pageIds)) continue;
    const machines = (resources.stateMachines ?? []).filter((machine) => machine.pageId === page.id);
    const bindingError = validatePrototypeAnimationBindingReferences(
      scope, `page "${page.name}"`,
      (resources.animations ?? []).filter((clip) => clip.pageId === page.id), machines,
      new Set((page.document.rigs ?? []).map((rig) => rig.id)),
    );
    if (bindingError) return bindingError;
  }
  for (const component of components) {
    const scope = component.prototypeScope;
    if (scope === undefined) continue;
    const error = prototypeScopeValidationError(scope, `component:${component.id}`, 'component', component.document.nodes, pageIds);
    if (error) return error;
    if (!isPrototypeScopeAST(scope, `component:${component.id}`, 'component', new Set(component.document.nodes.map((node) => node.id)), pageIds)) continue;
    const bindingError = validatePrototypeAnimationBindingReferences(
      scope, `component "${component.name}"`,
      component.animations ?? [], component.stateMachines ?? [],
      new Set((component.document.rigs ?? []).map((rig) => rig.id)),
    );
    if (bindingError) return bindingError;
  }
  return null;
}

/** Project-level adapter kept here so the main validation orchestrator stays bounded. */
export function validatePrototypeProjectScopes(
  pages: unknown,
  components: readonly ComponentDefinition[],
  animations: unknown,
  stateMachines: unknown,
): string | null {
  return validatePrototypeScopes(
    pages as FolioPage[],
    components,
    {
      animations: animations as AnimationClip[] | undefined,
      stateMachines: stateMachines as AnimationStateMachine[] | undefined,
    },
  );
}
