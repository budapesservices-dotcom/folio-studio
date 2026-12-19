import {
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationStateMachine,
  type StateConditionOperator,
  type StateExitBehavior,
  type StateMachineParameter,
  type StatePlaybackMode,
  type StateTransitionInterruptionPolicy,
  type RigDefinition,
} from '../types';
import {
  BOOLEAN_CONDITION_OPERATORS,
  NUMBER_CONDITION_OPERATORS,
  RESERVED_STATE_MACHINE_STATE_IDS,
  STATE_EXIT_BEHAVIORS,
  STATE_MACHINE_LIMITS,
  STATE_PLAYBACK_MODES,
  STATE_BLEND_MODES,
  STATE_TRANSITION_INTERRUPTION_POLICIES,
  TRIGGER_CONDITION_OPERATORS,
} from '../stateMachineModel';
import { hasValidStateMachineLayerWeightParameter, isAnimationStateMachineLayer, validateStateMachineLayerRigReferences } from './stateMachineLayer';
import { isAnimationEasing } from './animation';
import { isFiniteNumber, isRecord, isString } from './primitives';
import { isValidCharacterPhysicsConfig, validateCharacterPhysicsRigReference } from './stateMachineCharacterPhysics';

const STATE_MACHINE_INPUT_ACTIONS = new Set([
  'moveX', 'moveY', 'lookX', 'lookY',
  'jump', 'run', 'crouch', 'dash', 'attack', 'interact',
]);
const STATE_MACHINE_AXIS_ACTIONS = new Set(['moveX', 'moveY', 'lookX', 'lookY']);
const STATE_MACHINE_INPUT_CONFIG_KEYS = new Set(['enabled', 'bindings', 'parameterMap']);
const STATE_MACHINE_INPUT_BINDING_KEYS = {
  keyboard: new Set(['device', 'code', 'value']),
  'gamepad-button': new Set(['device', 'button', 'gamepadIndex']),
  'gamepad-axis': new Set(['device', 'axis', 'gamepadIndex', 'deadzone', 'invert', 'direction']),
} as const;

function isValidStateMachineInputConfig(
  value: unknown,
  paramById: ReadonlyMap<string, StateMachineParameter>,
): boolean {
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => !STATE_MACHINE_INPUT_CONFIG_KEYS.has(key)) ||
    typeof value.enabled !== 'boolean' ||
    !isRecord(value.bindings) ||
    !isRecord(value.parameterMap)
  ) return false;

  for (const action of Object.keys(value.bindings)) {
    if (!STATE_MACHINE_INPUT_ACTIONS.has(action)) return false;
    const bindings = value.bindings[action];
    if (!Array.isArray(bindings) || bindings.length > 12) return false;
    for (const binding of bindings) {
      if (!isRecord(binding) || !isString(binding.device)) return false;
      const allowedKeys = STATE_MACHINE_INPUT_BINDING_KEYS[
        binding.device as keyof typeof STATE_MACHINE_INPUT_BINDING_KEYS
      ];
      if (!allowedKeys || Object.keys(binding).some((key) => !allowedKeys.has(key as never))) return false;

      if (binding.device === 'keyboard') {
        if (!isString(binding.code) || binding.code.trim().length === 0 || binding.code.length > 64) return false;
        if (binding.value !== undefined && binding.value !== -1 && binding.value !== 1) return false;
      } else if (binding.device === 'gamepad-button') {
        if (
          !isFiniteNumber(binding.button) ||
          !Number.isSafeInteger(binding.button) ||
          binding.button < 0 ||
          binding.button > 63
        ) return false;
        if (
          binding.gamepadIndex !== undefined &&
          (!isFiniteNumber(binding.gamepadIndex) ||
            !Number.isSafeInteger(binding.gamepadIndex) ||
            binding.gamepadIndex < 0 ||
            binding.gamepadIndex > 15)
        ) return false;
      } else if (binding.device === 'gamepad-axis') {
        if (
          !isFiniteNumber(binding.axis) ||
          !Number.isSafeInteger(binding.axis) ||
          binding.axis < 0 ||
          binding.axis > 31
        ) return false;
        if (
          binding.gamepadIndex !== undefined &&
          (!isFiniteNumber(binding.gamepadIndex) ||
            !Number.isSafeInteger(binding.gamepadIndex) ||
            binding.gamepadIndex < 0 ||
            binding.gamepadIndex > 15)
        ) return false;
        if (binding.deadzone !== undefined &&
          (!isFiniteNumber(binding.deadzone) || binding.deadzone < 0 || binding.deadzone > 0.95)) return false;
        if (binding.invert !== undefined && typeof binding.invert !== 'boolean') return false;
        if (binding.direction !== undefined && binding.direction !== -1 && binding.direction !== 1) return false;
      } else {
        return false;
      }
    }
  }

  for (const action of Object.keys(value.parameterMap)) {
    if (!STATE_MACHINE_INPUT_ACTIONS.has(action)) return false;
    const parameterId = value.parameterMap[action];
    if (
      !isString(parameterId) ||
      parameterId.trim().length === 0 ||
      parameterId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH
    ) return false;
    const parameter = paramById.get(parameterId);
    if (!parameter) return false;
    if (STATE_MACHINE_AXIS_ACTIONS.has(action)) {
      if (parameter.type !== 'number') return false;
    } else if (parameter.type !== 'boolean' && parameter.type !== 'trigger') {
      return false;
    }
  }
  return true;
}

export function isAnimationStateMachine(value: unknown): value is AnimationStateMachine {
  if (!isRecord(value)) return false;
  if (
    !isString(value.id) || value.id.trim().length === 0 || value.id.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
    !isString(value.name) || value.name.trim().length === 0 || value.name.length > STATE_MACHINE_LIMITS.MAX_NAME_LENGTH ||
    value.schemaVersion !== STATE_MACHINE_SCHEMA_VERSION ||
    !isString(value.pageId) || value.pageId.trim().length === 0 || value.pageId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
    typeof value.enabled !== 'boolean' ||
    !isString(value.defaultStateId) || value.defaultStateId.trim().length === 0 ||
    !isString(value.createdAt) || value.createdAt.length === 0 ||
    !isString(value.updatedAt) || value.updatedAt.length === 0 ||
    !Array.isArray(value.parameters) || value.parameters.length > STATE_MACHINE_LIMITS.MAX_PARAMETERS_PER_MACHINE ||
    !Array.isArray(value.states) || value.states.length < 1 || value.states.length > STATE_MACHINE_LIMITS.MAX_STATES_PER_MACHINE ||
    !Array.isArray(value.transitions) || value.transitions.length > STATE_MACHINE_LIMITS.MAX_TRANSITIONS_PER_MACHINE
  ) {
    return false;
  }
  if (
    value.exitBehavior !== undefined &&
    (!isString(value.exitBehavior) || !STATE_EXIT_BEHAVIORS.has(value.exitBehavior as StateExitBehavior))
  ) {
    return false;
  }
  if (value.characterPhysics !== undefined && !isValidCharacterPhysicsConfig(value.characterPhysics)) return false;

  const paramById = new Map<string, StateMachineParameter>();
  const paramNames = new Set<string>();
  for (const param of value.parameters) {
    if (
      !isRecord(param) ||
      !isString(param.id) || param.id.trim().length === 0 || param.id.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
      !isString(param.name) || param.name.trim().length === 0 || param.name.length > STATE_MACHINE_LIMITS.MAX_PARAM_NAME_LENGTH
    ) {
      return false;
    }
    if (paramById.has(param.id) || paramNames.has(param.name)) return false;
    if (param.type === 'boolean') {
      if (typeof param.defaultValue !== 'boolean') return false;
    } else if (param.type === 'number') {
      if (!isFiniteNumber(param.defaultValue)) return false;
      if (param.min !== undefined && !isFiniteNumber(param.min)) return false;
      if (param.max !== undefined && !isFiniteNumber(param.max)) return false;
      if (param.min !== undefined && param.max !== undefined && param.min > param.max) return false;
    } else if (param.type === 'trigger') {
      if (param.defaultValue !== undefined) return false;
    } else {
      return false;
    }
    paramById.set(param.id, param as unknown as StateMachineParameter);
    paramNames.add(param.name);
  }

  const stateIds = new Set<string>();
  for (const st of value.states) {
    if (
      !isRecord(st) ||
      !isString(st.id) || st.id.trim().length === 0 || st.id.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
      RESERVED_STATE_MACHINE_STATE_IDS.has(st.id) ||
      !isString(st.name) || st.name.trim().length === 0 || st.name.length > STATE_MACHINE_LIMITS.MAX_NAME_LENGTH
    ) {
      return false;
    }
    if (stateIds.has(st.id)) return false;
    if (
      st.clipId !== null &&
      (!isString(st.clipId) || st.clipId.trim().length === 0 || st.clipId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
    ) {
      return false;
    }
    if (st.blend1D !== undefined && st.blend2D !== undefined) return false;
    if (st.blend1D !== undefined) {
      if (
        st.clipId !== null ||
        !isRecord(st.blend1D) ||
        !isString(st.blend1D.parameterId) ||
        st.blend1D.parameterId.trim().length === 0 ||
        !Array.isArray(st.blend1D.entries) ||
        st.blend1D.entries.length < 2 ||
        st.blend1D.entries.length > STATE_MACHINE_LIMITS.MAX_BLEND_1D_ENTRIES
      ) {
        return false;
      }
      const blendParameter = paramById.get(st.blend1D.parameterId);
      if (!blendParameter || blendParameter.type !== 'number') return false;
      const entryIds = new Set<string>();
      const entryClipIds = new Set<string>();
      let previousThreshold = Number.NEGATIVE_INFINITY;
      for (const entry of st.blend1D.entries) {
        if (
          !isRecord(entry) ||
          !isString(entry.id) || entry.id.trim().length === 0 || entry.id.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
          !isString(entry.clipId) || entry.clipId.trim().length === 0 || entry.clipId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
          !isFiniteNumber(entry.threshold) ||
          (blendParameter.min !== undefined && entry.threshold < blendParameter.min) ||
          (blendParameter.max !== undefined && entry.threshold > blendParameter.max) ||
          entryIds.has(entry.id) ||
          entryClipIds.has(entry.clipId) ||
          entry.threshold <= previousThreshold
        ) {
          return false;
        }
        entryIds.add(entry.id);
        entryClipIds.add(entry.clipId);
        previousThreshold = entry.threshold;
      }
    }
    if (st.blend2D !== undefined) {
      if (
        st.clipId !== null ||
        !isRecord(st.blend2D) ||
        !isString(st.blend2D.parameterXId) ||
        !isString(st.blend2D.parameterYId) ||
        st.blend2D.parameterXId === st.blend2D.parameterYId ||
        !Array.isArray(st.blend2D.entries) ||
        st.blend2D.entries.length < 3 ||
        st.blend2D.entries.length > STATE_MACHINE_LIMITS.MAX_BLEND_2D_ENTRIES
      ) return false;
      const parameterX = paramById.get(st.blend2D.parameterXId);
      const parameterY = paramById.get(st.blend2D.parameterYId);
      if (!parameterX || parameterX.type !== 'number' || !parameterY || parameterY.type !== 'number') return false;
      const entryIds = new Set<string>();
      const entryClipIds = new Set<string>();
      const coordinateKeys = new Set<string>();
      for (const entry of st.blend2D.entries) {
        if (
          !isRecord(entry) ||
          !isString(entry.id) || entry.id.trim().length === 0 || entry.id.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
          !isString(entry.clipId) || entry.clipId.trim().length === 0 || entry.clipId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
          !isFiniteNumber(entry.x) || !isFiniteNumber(entry.y) ||
          (parameterX.min !== undefined && entry.x < parameterX.min) ||
          (parameterX.max !== undefined && entry.x > parameterX.max) ||
          (parameterY.min !== undefined && entry.y < parameterY.min) ||
          (parameterY.max !== undefined && entry.y > parameterY.max) ||
          entryIds.has(entry.id) || entryClipIds.has(entry.clipId) ||
          coordinateKeys.has(`${entry.x}|${entry.y}`)
        ) return false;
        entryIds.add(entry.id);
        entryClipIds.add(entry.clipId);
        coordinateKeys.add(`${entry.x}|${entry.y}`);
      }
    }
    if (
      st.speed !== undefined &&
      (!isFiniteNumber(st.speed) || st.speed < STATE_MACHINE_LIMITS.MIN_SPEED || st.speed > STATE_MACHINE_LIMITS.MAX_SPEED)
    ) {
      return false;
    }
    if (
      st.playbackMode !== undefined &&
      (!isString(st.playbackMode) || !STATE_PLAYBACK_MODES.has(st.playbackMode as StatePlaybackMode))
    ) {
      return false;
    }
    if (
      st.blendMode !== undefined &&
      (!isString(st.blendMode) || !STATE_BLEND_MODES.has(st.blendMode as 'override' | 'additive'))
    ) {
      return false;
    }
    if (st.editorPosition !== undefined) {
      if (
        !isRecord(st.editorPosition) ||
        !isFiniteNumber(st.editorPosition.x) ||
        !isFiniteNumber(st.editorPosition.y)
      ) {
        return false;
      }
    }
    stateIds.add(st.id);
  }

  if (!stateIds.has(value.defaultStateId)) {
    return false;
  }

  const transitionIds = new Set<string>();
  for (const tr of value.transitions) {
    if (
      !isRecord(tr) ||
      !isString(tr.id) || tr.id.trim().length === 0 || tr.id.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
      !isString(tr.fromStateId) ||
      !isString(tr.toStateId) ||
      !isFiniteNumber(tr.priority) ||
      !Number.isSafeInteger(tr.priority) ||
      tr.priority < STATE_MACHINE_LIMITS.MIN_PRIORITY ||
      tr.priority > STATE_MACHINE_LIMITS.MAX_PRIORITY ||
      typeof tr.hasExitTime !== 'boolean' ||
      !isFiniteNumber(tr.durationMs) ||
      !Number.isSafeInteger(tr.durationMs) ||
      tr.durationMs < STATE_MACHINE_LIMITS.MIN_DURATION_MS ||
      tr.durationMs > STATE_MACHINE_LIMITS.MAX_DURATION_MS ||
      !Array.isArray(tr.conditions) ||
      tr.conditions.length > STATE_MACHINE_LIMITS.MAX_CONDITIONS_PER_TRANSITION
    ) {
      return false;
    }
    if (transitionIds.has(tr.id)) return false;
    if (tr.fromStateId !== STATE_MACHINE_ANY_STATE_ID && !stateIds.has(tr.fromStateId)) return false;
    if (tr.toStateId !== STATE_MACHINE_EXIT_STATE_ID && !stateIds.has(tr.toStateId)) return false;
    if (
      tr.exitTimeNormalized !== undefined &&
      (!isFiniteNumber(tr.exitTimeNormalized) || tr.exitTimeNormalized < 0 || tr.exitTimeNormalized > 1)
    ) {
      return false;
    }
    if (tr.easing !== undefined && !isAnimationEasing(tr.easing)) return false;
    if (
      tr.interruptionPolicy !== undefined &&
      (!isString(tr.interruptionPolicy) ||
        !STATE_TRANSITION_INTERRUPTION_POLICIES.has(tr.interruptionPolicy as StateTransitionInterruptionPolicy))
    ) {
      return false;
    }
    if (tr.canTransitionToSelf !== undefined && typeof tr.canTransitionToSelf !== 'boolean') {
      return false;
    }

    // Unconditional transition rules (Section 9.1)
    if (tr.fromStateId === STATE_MACHINE_ANY_STATE_ID && tr.conditions.length === 0) {
      return false;
    }
    if (tr.fromStateId !== STATE_MACHINE_ANY_STATE_ID && tr.conditions.length === 0 && !tr.hasExitTime) {
      return false;
    }

    const condIds = new Set<string>();
    for (const cond of tr.conditions) {
      if (
        !isRecord(cond) ||
        !isString(cond.id) || cond.id.trim().length === 0 || cond.id.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
        !isString(cond.parameterId) ||
        !isString(cond.op)
      ) {
        return false;
      }
      if (condIds.has(cond.id)) return false;
      const param = paramById.get(cond.parameterId);
      if (!param) return false;
      const op = cond.op as StateConditionOperator;
      if (param.type === 'boolean') {
        if (!BOOLEAN_CONDITION_OPERATORS.has(op) || cond.value !== undefined) return false;
      } else if (param.type === 'trigger') {
        if (!TRIGGER_CONDITION_OPERATORS.has(op) || cond.value !== undefined) return false;
      } else {
        if (!NUMBER_CONDITION_OPERATORS.has(op) || !isFiniteNumber(cond.value)) return false;
      }
      condIds.add(cond.id);
    }

    transitionIds.add(tr.id);
  }

  if (value.ikConstraints !== undefined) {
    if (!Array.isArray(value.ikConstraints) || value.ikConstraints.length > STATE_MACHINE_LIMITS.MAX_IK_CONSTRAINTS_PER_MACHINE) {
      return false;
    }
    const constraintIds = new Set<string>();
    for (const rawConstraint of value.ikConstraints) {
      if (
        !isRecord(rawConstraint) ||
        !isString(rawConstraint.id) || rawConstraint.id.trim().length === 0 || rawConstraint.id.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
        !isString(rawConstraint.name) || rawConstraint.name.trim().length === 0 || rawConstraint.name.length > STATE_MACHINE_LIMITS.MAX_NAME_LENGTH ||
        !isString(rawConstraint.rigId) || rawConstraint.rigId.trim().length === 0 || rawConstraint.rigId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
        !isString(rawConstraint.endEffectorBoneId) || rawConstraint.endEffectorBoneId.trim().length === 0 || rawConstraint.endEffectorBoneId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
        !isString(rawConstraint.targetXParameterId) ||
        !isString(rawConstraint.targetYParameterId) ||
        rawConstraint.targetXParameterId === rawConstraint.targetYParameterId ||
        (rawConstraint.enabled !== undefined && typeof rawConstraint.enabled !== 'boolean') ||
        constraintIds.has(rawConstraint.id)
      ) {
        return false;
      }
      const targetX = paramById.get(rawConstraint.targetXParameterId);
      const targetY = paramById.get(rawConstraint.targetYParameterId);
      if (targetX?.type !== 'number' || targetY?.type !== 'number') return false;
      if (
        rawConstraint.chainLength !== undefined &&
        (!isFiniteNumber(rawConstraint.chainLength) || !Number.isSafeInteger(rawConstraint.chainLength) ||
          rawConstraint.chainLength < 1 || rawConstraint.chainLength > STATE_MACHINE_LIMITS.MAX_IK_CHAIN_LENGTH)
      ) return false;
      if (
        rawConstraint.maxIterations !== undefined &&
        (!isFiniteNumber(rawConstraint.maxIterations) || !Number.isSafeInteger(rawConstraint.maxIterations) ||
          rawConstraint.maxIterations < 1 || rawConstraint.maxIterations > 128)
      ) return false;
      if (
        rawConstraint.tolerancePx !== undefined &&
        (!isFiniteNumber(rawConstraint.tolerancePx) || rawConstraint.tolerancePx < 0.0001 || rawConstraint.tolerancePx > 10000)
      ) return false;
      if (
        rawConstraint.damping !== undefined &&
        (!isFiniteNumber(rawConstraint.damping) || rawConstraint.damping < 0.05 || rawConstraint.damping > 1)
      ) return false;
      if (
        rawConstraint.weight !== undefined &&
        (!isFiniteNumber(rawConstraint.weight) || rawConstraint.weight < 0 || rawConstraint.weight > 1)
      ) return false;
      constraintIds.add(rawConstraint.id);
    }
  }

  const validatePointConstraintList = (rawList: unknown, maxCount: number, kind: 'aim' | 'follow'): boolean => {
    if (rawList === undefined) return true;
    if (!Array.isArray(rawList) || rawList.length > maxCount) return false;
    const ids = new Set<string>();
    for (const raw of rawList) {
      if (
        !isRecord(raw) ||
        !isString(raw.id) || raw.id.trim().length === 0 || raw.id.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
        !isString(raw.name) || raw.name.trim().length === 0 || raw.name.length > STATE_MACHINE_LIMITS.MAX_NAME_LENGTH ||
        !isString(raw.rigId) || raw.rigId.trim().length === 0 || raw.rigId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
        !isString(raw.boneId) || raw.boneId.trim().length === 0 || raw.boneId.length > STATE_MACHINE_LIMITS.MAX_ID_LENGTH ||
        !isString(raw.targetXParameterId) || !isString(raw.targetYParameterId) ||
        raw.targetXParameterId === raw.targetYParameterId ||
        (raw.enabled !== undefined && typeof raw.enabled !== 'boolean') ||
        (raw.weight !== undefined && (!isFiniteNumber(raw.weight) || raw.weight < 0 || raw.weight > 1)) ||
        ids.has(raw.id)
      ) return false;
      if (paramById.get(raw.targetXParameterId)?.type !== 'number' || paramById.get(raw.targetYParameterId)?.type !== 'number') return false;
      if (kind === 'aim') {
        if (raw.offsetDeg !== undefined && (!isFiniteNumber(raw.offsetDeg) || raw.offsetDeg < -3600 || raw.offsetDeg > 3600)) return false;
      } else {
        if (raw.maxIterations !== undefined &&
            (!isFiniteNumber(raw.maxIterations) || !Number.isSafeInteger(raw.maxIterations) || raw.maxIterations < 1 || raw.maxIterations > 128)) return false;
        if (raw.tolerancePx !== undefined &&
            (!isFiniteNumber(raw.tolerancePx) || raw.tolerancePx < 0.0001 || raw.tolerancePx > 10000)) return false;
        if (raw.damping !== undefined && (!isFiniteNumber(raw.damping) || raw.damping < 0.05 || raw.damping > 1)) return false;
      }
      ids.add(raw.id);
    }
    return true;
  };
  if (
    !validatePointConstraintList(value.aimConstraints, STATE_MACHINE_LIMITS.MAX_AIM_CONSTRAINTS_PER_MACHINE, 'aim') ||
    !validatePointConstraintList(value.followConstraints, STATE_MACHINE_LIMITS.MAX_FOLLOW_CONSTRAINTS_PER_MACHINE, 'follow')
  ) return false;

  if (value.layer !== undefined && (
    !isAnimationStateMachineLayer(value.layer) || !hasValidStateMachineLayerWeightParameter(value.layer, paramById)
  )) return false;
  if (value.input !== undefined && !isValidStateMachineInputConfig(value.input, paramById)) return false;

  return true;
}

export function isAnimationStateMachineList(
  value: unknown,
  maxCount: number = STATE_MACHINE_LIMITS.MAX_MACHINES_PER_PROJECT,
): value is AnimationStateMachine[] {
  if (!Array.isArray(value) || value.length > maxCount) return false;
  const ids = new Set<string>();
  for (const item of value) {
    if (!isAnimationStateMachine(item)) return false;
    if (ids.has(item.id)) return false;
    ids.add(item.id);
  }
  return true;
}

export function validateStateMachineScopeReferences(
  machines: readonly AnimationStateMachine[],
  options: {
    scope: 'page' | 'component';
    ownerLabel: string;
    validPageIds?: ReadonlySet<string>;
    clips: readonly AnimationClip[] | undefined;
    rigs?: readonly RigDefinition[];
    rigsByPage?: ReadonlyMap<string, readonly RigDefinition[]>;
  },
): string | null {
  const countByPage = new Map<string, number>();
  const enabledLayerModeByPage = new Map<string, boolean>();
  const clipIdsByPage = new Map<string, Set<string>>();

  for (const clip of options.clips ?? []) {
    const key = options.scope === 'component' ? 'component-master' : clip.pageId;
    let bucket = clipIdsByPage.get(key);
    if (!bucket) {
      bucket = new Set<string>();
      clipIdsByPage.set(key, bucket);
    }
    bucket.add(clip.id);
  }

  for (const machine of machines) {
    if (options.scope === 'component') {
      if (machine.pageId !== 'component-master') {
        return `State machine "${machine.name}" in ${options.ownerLabel} must use pageId "component-master".`;
      }
    } else if (!options.validPageIds || !options.validPageIds.has(machine.pageId)) {
      return `State machine "${machine.name}" references missing page "${machine.pageId}".`;
    }

    const layerRigRefError = validateStateMachineLayerRigReferences(
      machine.layer,
      options.scope === 'component' ? options.rigs : options.rigsByPage?.get(machine.pageId),
      machine.name,
      options.ownerLabel,
    );
    if (layerRigRefError) return layerRigRefError;
    const physicsRigError = validateCharacterPhysicsRigReference(machine, options); if (physicsRigError) return physicsRigError;
    const pageCount = (countByPage.get(machine.pageId) ?? 0) + 1;
    if (pageCount > STATE_MACHINE_LIMITS.MAX_MACHINES_PER_OWNER) {
      return `Owner "${machine.pageId}" in ${options.ownerLabel} exceeds maximum of ${STATE_MACHINE_LIMITS.MAX_MACHINES_PER_OWNER} state machines.`;
    }
    countByPage.set(machine.pageId, pageCount);

    if (machine.enabled) {
      const alreadyEnabled = enabledLayerModeByPage.has(machine.pageId);
      const allEnabledAreLayers = enabledLayerModeByPage.get(machine.pageId) === true;
      if (alreadyEnabled && (!allEnabledAreLayers || machine.layer === undefined)) {
        return `Owner "${machine.pageId}" in ${options.ownerLabel} can run multiple enabled state machines only when every machine is configured as an Animation Layer.`;
      }
      if (!alreadyEnabled) enabledLayerModeByPage.set(machine.pageId, machine.layer !== undefined);
    }

    const validClipIds = clipIdsByPage.get(machine.pageId);
    for (const st of machine.states) {
      if (st.clipId !== null && (!validClipIds || !validClipIds.has(st.clipId))) {
        return `State machine "${machine.name}" in ${options.ownerLabel} references missing or out-of-scope clip "${st.clipId}" on state "${st.name}".`;
      }
      for (const entry of st.blend1D?.entries ?? []) {
        if (!validClipIds || !validClipIds.has(entry.clipId)) {
          return `State machine "${machine.name}" in ${options.ownerLabel} references missing or out-of-scope blend clip "${entry.clipId}" on state "${st.name}".`;
        }
      }
    }
  }
  return null;
}
