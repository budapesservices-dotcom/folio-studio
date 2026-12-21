import {
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationBlend1D,
  type AnimationClip,
  type AnimationEasing,
  type AnimationStateMachine,
  type AnimationStateNode,
  type StateConditionOperator,
  type StateExitBehavior,
  type StateMachineParameter,
  type StateMachineInputAction,
  type StateMachineIkConstraint,
  type StateMachineAimConstraint,
  type StateMachineFollowConstraint,
  type StatePlaybackMode,
  type StateTransition,
  type StateTransitionCondition,
  type StateTransitionInterruptionPolicy,
} from '../../core/document/types';
import {
  BOOLEAN_CONDITION_OPERATORS,
  NUMBER_CONDITION_OPERATORS,
  STATE_MACHINE_LIMITS,
  TRIGGER_CONDITION_OPERATORS,
} from '../../core/document/stateMachineModel';

export const STATE_NODE_WIDTH = 126;
export const STATE_NODE_HEIGHT = 54;
export const SPECIAL_NODE_WIDTH = 86;
export const SPECIAL_NODE_HEIGHT = 30;
export const STATE_MACHINE_ENTRY_NODE_ID = '__entry__' as const;

export interface StateGraphNodeLayout {
  readonly id: string;
  readonly kind: 'entry' | 'any' | 'state' | 'exit';
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly isDefault?: boolean;
  readonly state?: AnimationStateNode;
}

export interface StateGraphEdgeLayout {
  readonly id: string;
  readonly kind: 'entry' | 'transition';
  readonly fromId: string;
  readonly toId: string;
  readonly pathD: string;
  readonly labelX: number;
  readonly labelY: number;
  readonly transition?: StateTransition;
}

export interface StateGraphLayout {
  readonly nodes: readonly StateGraphNodeLayout[];
  readonly edges: readonly StateGraphEdgeLayout[];
  readonly width: number;
  readonly height: number;
}

function makeUniqueId(prefix: string, existingIds: ReadonlySet<string>): string {
  let index = 1;
  while (existingIds.has(`${prefix}-${index}`)) {
    index += 1;
  }
  return `${prefix}-${index}`;
}

function makeUniqueName(base: string, existingNames: ReadonlySet<string>): string {
  if (!existingNames.has(base)) return base;
  let index = 2;
  while (existingNames.has(`${base} ${index}`)) {
    index += 1;
  }
  return `${base} ${index}`;
}

/**
 * Resolves the clip shown by the State Machine authoring inspector.
 *
 * A live runtime state is preferred when it belongs to the active machine.
 * Before playback state hydrates (or after a scope switch), the default state
 * remains the canonical editing target rather than hiding its saved clip.
 */
export function resolveStateMachineEditorClip(
  machine: AnimationStateMachine | null,
  activeStateId: string | null | undefined,
  clips: readonly AnimationClip[],
): AnimationClip | null {
  if (!machine) return null;

  const runtimeState = activeStateId
    ? machine.states.find((state) => state.id === activeStateId)
    : undefined;
  const defaultState = machine.states.find((state) => state.id === machine.defaultStateId)
    ?? machine.states[0];
  const editorState = runtimeState ?? defaultState;
  if (!editorState?.clipId) return null;

  return clips.find((clip) => clip.id === editorState.clipId) ?? null;
}

export function getAllowedOperatorsForParameter(
  param: StateMachineParameter | undefined,
): readonly StateConditionOperator[] {
  if (!param) return [];
  if (param.type === 'boolean') return ['isTrue', 'isFalse'];
  if (param.type === 'number') return ['eq', 'neq', 'gt', 'gte', 'lt', 'lte'];
  return ['fired'];
}

export function isOperatorValidForParameter(
  param: StateMachineParameter | undefined,
  op: StateConditionOperator,
): boolean {
  if (!param) return false;
  if (param.type === 'boolean') return BOOLEAN_CONDITION_OPERATORS.has(op);
  if (param.type === 'number') return NUMBER_CONDITION_OPERATORS.has(op);
  return TRIGGER_CONDITION_OPERATORS.has(op);
}

export function createDefaultConditionForParameter(
  param: StateMachineParameter,
  existingConditionIds: ReadonlySet<string>,
): StateTransitionCondition {
  const id = makeUniqueId('cond', existingConditionIds);
  if (param.type === 'boolean') {
    return { id, parameterId: param.id, op: 'isTrue' };
  }
  if (param.type === 'number') {
    return { id, parameterId: param.id, op: 'gt', value: 0 };
  }
  return { id, parameterId: param.id, op: 'fired' };
}

/**
 * Builds a schema-valid starter State Machine for a Page or Component scope.
 * Uses existing clips when available so the user can test transitions immediately.
 */
export function createDefaultStateMachineForScope(
  pageId: string,
  clips: readonly AnimationClip[],
  existingMachines: readonly AnimationStateMachine[],
): AnimationStateMachine {
  const existingIds = new Set(existingMachines.map((m) => m.id));
  const existingNames = new Set(existingMachines.map((m) => m.name));
  const id = makeUniqueId('sm', existingIds);
  const name = makeUniqueName('State Machine', existingNames);
  const hasEnabledOnScope = existingMachines.some((m) => m.pageId === pageId && m.enabled);
  const now = new Date().toISOString();

  const clip1 = clips[0] ?? null;
  const clip2 = clips[1] ?? null;

  const states: AnimationStateNode[] = [
    {
      id: 'st-idle',
      name: clip1 ? clip1.name : 'Idle',
      clipId: clip1 ? clip1.id : null,
      speed: 1,
      playbackMode: 'clip-default',
      editorPosition: { x: 112, y: 74 },
    },
    {
      id: 'st-active',
      name: clip2 ? clip2.name : 'Active',
      clipId: clip2 ? clip2.id : null,
      speed: 1,
      playbackMode: 'clip-default',
      editorPosition: { x: 348, y: 74 },
    },
  ];

  const parameters: StateMachineParameter[] = [
    {
      id: 'param-active',
      name: 'isActive',
      type: 'boolean',
      defaultValue: false,
    },
  ];

  const transitions: StateTransition[] = [
    {
      id: 'tr-idle-active',
      fromStateId: 'st-idle',
      toStateId: 'st-active',
      priority: 0,
      hasExitTime: false,
      durationMs: 250,
      easing: 'ease-in-out',
      interruptionPolicy: 'any',
      conditions: [{ id: 'cond-1', parameterId: 'param-active', op: 'isTrue' }],
    },
    {
      id: 'tr-active-idle',
      fromStateId: 'st-active',
      toStateId: 'st-idle',
      priority: 0,
      hasExitTime: false,
      durationMs: 250,
      easing: 'ease-in-out',
      interruptionPolicy: 'any',
      conditions: [{ id: 'cond-2', parameterId: 'param-active', op: 'isFalse' }],
    },
  ];

  return {
    id,
    name,
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    pageId,
    enabled: !hasEnabledOnScope,
    defaultStateId: states[0].id,
    exitBehavior: 'hold-last-pose',
    parameters,
    states,
    transitions,
    createdAt: now,
    updatedAt: now,
  };
}

export function addStateToMachine(
  machine: AnimationStateMachine,
  clipId: string | null = null,
  customName?: string,
): { machine: AnimationStateMachine; createdState: AnimationStateNode } | null {
  if (machine.states.length >= STATE_MACHINE_LIMITS.MAX_STATES_PER_MACHINE) return null;
  const existingIds = new Set(machine.states.map((s) => s.id));
  const existingNames = new Set(machine.states.map((s) => s.name));
  const id = makeUniqueId('st', existingIds);
  const name = makeUniqueName(customName ?? 'State', existingNames);

  const count = machine.states.length;
  const col = count % 3;
  const row = Math.floor(count / 3);
  const editorPosition = {
    x: 112 + col * 188,
    y: 74 + row * 94,
  };

  const createdState: AnimationStateNode = {
    id,
    name,
    clipId,
    speed: 1,
    playbackMode: 'clip-default',
    editorPosition,
  };

  return {
    createdState,
    machine: {
      ...machine,
      states: [...machine.states, createdState],
      updatedAt: new Date().toISOString(),
    },
  };
}

export function updateStateInMachine(
  machine: AnimationStateMachine,
  stateId: string,
  patch: Partial<Pick<AnimationStateNode, 'name' | 'clipId' | 'speed' | 'playbackMode' | 'editorPosition' | 'blend1D' | 'blend2D' | 'blendMode'>>,
): AnimationStateMachine {
  const nextStates = machine.states.map((st) => {
    if (st.id !== stateId) return st;
    const nextSpeed =
      patch.speed !== undefined && Number.isFinite(patch.speed)
        ? Math.min(STATE_MACHINE_LIMITS.MAX_SPEED, Math.max(STATE_MACHINE_LIMITS.MIN_SPEED, Number(patch.speed.toFixed(2))))
        : st.speed;
    const nextState: AnimationStateNode = {
      ...st,
      ...(patch.name !== undefined ? { name: patch.name.trim() || st.name } : {}),
      ...(patch.clipId !== undefined ? { clipId: patch.clipId } : {}),
      ...(patch.speed !== undefined ? { speed: nextSpeed } : {}),
      ...(patch.playbackMode !== undefined ? { playbackMode: patch.playbackMode as StatePlaybackMode } : {}),
      ...(patch.blend1D !== undefined ? { blend1D: patch.blend1D } : {}),
      ...(patch.blend2D !== undefined ? { blend2D: patch.blend2D } : {}),
      ...(patch.blendMode !== undefined ? { blendMode: patch.blendMode } : {}),
      ...(patch.editorPosition !== undefined
        ? {
            editorPosition: {
              x: Math.round(patch.editorPosition.x),
              y: Math.round(patch.editorPosition.y),
            },
          }
        : {}),
    };
    if ('blend1D' in patch && patch.blend1D === undefined) {
      delete nextState.blend1D;
    }
    if ('blend2D' in patch && patch.blend2D === undefined) {
      delete nextState.blend2D;
    }
    return nextState;
  });
  return {
    ...machine,
    states: nextStates,
    updatedAt: new Date().toISOString(),
  };
}

export function removeStateFromMachine(
  machine: AnimationStateMachine,
  stateId: string,
): AnimationStateMachine | null {
  if (machine.states.length <= 1) return null;
  const remaining = machine.states.filter((st) => st.id !== stateId);
  if (remaining.length === machine.states.length) return machine;
  const nextDefaultStateId =
    machine.defaultStateId === stateId ? remaining[0].id : machine.defaultStateId;
  const nextTransitions = machine.transitions.filter(
    (tr) => tr.fromStateId !== stateId && tr.toStateId !== stateId,
  );
  return {
    ...machine,
    defaultStateId: nextDefaultStateId,
    states: remaining,
    transitions: nextTransitions,
    updatedAt: new Date().toISOString(),
  };
}

export function addIkConstraintToMachine(
  machine: AnimationStateMachine,
  input: Pick<StateMachineIkConstraint, 'rigId' | 'endEffectorBoneId' | 'targetXParameterId' | 'targetYParameterId'>,
): { machine: AnimationStateMachine; createdConstraint: StateMachineIkConstraint } | null {
  if ((machine.ikConstraints?.length ?? 0) >= STATE_MACHINE_LIMITS.MAX_IK_CONSTRAINTS_PER_MACHINE) return null;
  const x = machine.parameters.find((p) => p.id === input.targetXParameterId);
  const y = machine.parameters.find((p) => p.id === input.targetYParameterId);
  if (!input.rigId.trim() || !input.endEffectorBoneId.trim() ||
      input.targetXParameterId === input.targetYParameterId ||
      x?.type !== 'number' || y?.type !== 'number') return null;
  const existingIds = new Set((machine.ikConstraints ?? []).map((constraint) => constraint.id));
  const id = makeUniqueId('ik', existingIds);
  const createdConstraint: StateMachineIkConstraint = {
    id,
    name: `${input.endEffectorBoneId} IK`,
    ...input,
    enabled: true,
    weight: 1,
  };
  return {
    createdConstraint,
    machine: {
      ...machine,
      ikConstraints: [...(machine.ikConstraints ?? []), createdConstraint],
      updatedAt: new Date().toISOString(),
    },
  };
}

export function updateIkConstraintInMachine(
  machine: AnimationStateMachine,
  constraintId: string,
  patch: Partial<Omit<StateMachineIkConstraint, 'id'>>,
): AnimationStateMachine {
  const constraints = machine.ikConstraints ?? [];
  const index = constraints.findIndex((constraint) => constraint.id === constraintId);
  if (index < 0) return machine;
  const next = constraints.slice();
  next[index] = { ...next[index], ...patch };
  return { ...machine, ikConstraints: next, updatedAt: new Date().toISOString() };
}

export function removeIkConstraintFromMachine(
  machine: AnimationStateMachine,
  constraintId: string,
): AnimationStateMachine {
  const constraints = machine.ikConstraints ?? [];
  const next = constraints.filter((constraint) => constraint.id !== constraintId);
  if (next.length === constraints.length) return machine;
  return { ...machine, ikConstraints: next.length > 0 ? next : undefined, updatedAt: new Date().toISOString() };
}

export function addAimConstraintToMachine(
  machine: AnimationStateMachine,
  input: Pick<StateMachineAimConstraint, 'rigId' | 'boneId' | 'targetXParameterId' | 'targetYParameterId'>,
): { machine: AnimationStateMachine; createdConstraint: StateMachineAimConstraint } | null {
  if ((machine.aimConstraints?.length ?? 0) >= STATE_MACHINE_LIMITS.MAX_AIM_CONSTRAINTS_PER_MACHINE) return null;
  const x = machine.parameters.find((parameter) => parameter.id === input.targetXParameterId);
  const y = machine.parameters.find((parameter) => parameter.id === input.targetYParameterId);
  if (!input.rigId.trim() || !input.boneId.trim() || input.targetXParameterId === input.targetYParameterId || x?.type !== 'number' || y?.type !== 'number') return null;
  const id = makeUniqueId('aim', new Set((machine.aimConstraints ?? []).map((constraint) => constraint.id)));
  const createdConstraint: StateMachineAimConstraint = { id, name: `${input.boneId} Aim`, ...input, enabled: true, weight: 1, offsetDeg: 0 };
  return { createdConstraint, machine: { ...machine, aimConstraints: [...(machine.aimConstraints ?? []), createdConstraint], updatedAt: new Date().toISOString() } };
}

export function updateAimConstraintInMachine(machine: AnimationStateMachine, constraintId: string, patch: Partial<Omit<StateMachineAimConstraint, 'id'>>): AnimationStateMachine {
  const constraints = machine.aimConstraints ?? [], index = constraints.findIndex((constraint) => constraint.id === constraintId);
  if (index < 0) return machine;
  const next = constraints.slice(); next[index] = { ...next[index], ...patch };
  return { ...machine, aimConstraints: next, updatedAt: new Date().toISOString() };
}

export function removeAimConstraintFromMachine(machine: AnimationStateMachine, constraintId: string): AnimationStateMachine {
  const current = machine.aimConstraints ?? [], next = current.filter((constraint) => constraint.id !== constraintId);
  return next.length === current.length ? machine : { ...machine, aimConstraints: next.length > 0 ? next : undefined, updatedAt: new Date().toISOString() };
}

export function addFollowConstraintToMachine(
  machine: AnimationStateMachine,
  input: Pick<StateMachineFollowConstraint, 'rigId' | 'boneId' | 'targetXParameterId' | 'targetYParameterId'>,
): { machine: AnimationStateMachine; createdConstraint: StateMachineFollowConstraint } | null {
  if ((machine.followConstraints?.length ?? 0) >= STATE_MACHINE_LIMITS.MAX_FOLLOW_CONSTRAINTS_PER_MACHINE) return null;
  const x = machine.parameters.find((parameter) => parameter.id === input.targetXParameterId);
  const y = machine.parameters.find((parameter) => parameter.id === input.targetYParameterId);
  if (!input.rigId.trim() || !input.boneId.trim() || input.targetXParameterId === input.targetYParameterId || x?.type !== 'number' || y?.type !== 'number') return null;
  const id = makeUniqueId('follow', new Set((machine.followConstraints ?? []).map((constraint) => constraint.id)));
  const createdConstraint: StateMachineFollowConstraint = {
    id, name: `${input.boneId} Follow`, ...input, enabled: true, weight: 1, maxIterations: 24, damping: 0.85, tolerancePx: 0.5,
  };
  return { createdConstraint, machine: { ...machine, followConstraints: [...(machine.followConstraints ?? []), createdConstraint], updatedAt: new Date().toISOString() } };
}

export function updateFollowConstraintInMachine(machine: AnimationStateMachine, constraintId: string, patch: Partial<Omit<StateMachineFollowConstraint, 'id'>>): AnimationStateMachine {
  const constraints = machine.followConstraints ?? [], index = constraints.findIndex((constraint) => constraint.id === constraintId);
  if (index < 0) return machine;
  const next = constraints.slice(); next[index] = { ...next[index], ...patch };
  return { ...machine, followConstraints: next, updatedAt: new Date().toISOString() };
}

export function removeFollowConstraintFromMachine(machine: AnimationStateMachine, constraintId: string): AnimationStateMachine {
  const current = machine.followConstraints ?? [], next = current.filter((constraint) => constraint.id !== constraintId);
  return next.length === current.length ? machine : { ...machine, followConstraints: next.length > 0 ? next : undefined, updatedAt: new Date().toISOString() };
}

export function addParameterToMachine(
  machine: AnimationStateMachine,
  type: StateMachineParameter['type'],
): { machine: AnimationStateMachine; createdParameter: StateMachineParameter } | null {
  if (machine.parameters.length >= STATE_MACHINE_LIMITS.MAX_PARAMETERS_PER_MACHINE) return null;
  const existingIds = new Set(machine.parameters.map((p) => p.id));
  const existingNames = new Set(machine.parameters.map((p) => p.name));
  const id = makeUniqueId('param', existingIds);

  let createdParameter: StateMachineParameter;
  if (type === 'boolean') {
    createdParameter = {
      id,
      name: makeUniqueName('flag', existingNames),
      type: 'boolean',
      defaultValue: false,
    };
  } else if (type === 'number') {
    createdParameter = {
      id,
      name: makeUniqueName('speed', existingNames),
      type: 'number',
      defaultValue: 0,
      min: 0,
      max: 100,
    };
  } else {
    createdParameter = {
      id,
      name: makeUniqueName('trigger', existingNames),
      type: 'trigger',
    };
  }

  return {
    createdParameter,
    machine: {
      ...machine,
      parameters: [...machine.parameters, createdParameter],
      updatedAt: new Date().toISOString(),
    },
  };
}

export function fitBlendEntriesToNumberParameter(
  entries: AnimationBlend1D['entries'],
  parameter: Extract<StateMachineParameter, { type: 'number' }>,
): AnimationBlend1D['entries'] | null {
  if (
    parameter.min !== undefined &&
    parameter.max !== undefined &&
    parameter.min >= parameter.max
  ) {
    return null;
  }

  let lower = parameter.min ?? entries[0]?.threshold;
  let upper = parameter.max ?? entries[entries.length - 1]?.threshold;
  if (!Number.isFinite(lower) || !Number.isFinite(upper)) return null;
  if (upper <= lower) {
    const span = Math.max(1, entries.length - 1);
    if (parameter.min !== undefined && parameter.max === undefined) upper = lower + span;
    else if (parameter.max !== undefined && parameter.min === undefined) lower = upper - span;
    else return null;
  }
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || upper <= lower) return null;

  const clamped = entries.map((entry) => ({
    ...entry,
    threshold: Math.min(upper, Math.max(lower, entry.threshold)),
  }));
  const remainsAscending = clamped.every(
    (entry, index) => index === 0 || entry.threshold > clamped[index - 1].threshold,
  );
  if (remainsAscending) return clamped;

  const redistributed = entries.map((entry, index) => {
    const progress = index / (entries.length - 1);
    return {
      ...entry,
      threshold: lower * (1 - progress) + upper * progress,
    };
  });
  if (redistributed.some((entry, index) =>
    !Number.isFinite(entry.threshold) ||
    (index > 0 && entry.threshold <= redistributed[index - 1].threshold)
  )) {
    return null;
  }
  return redistributed;
}

export function updateParameterInMachine(
  machine: AnimationStateMachine,
  parameterId: string,
  patch: {
    name?: string;
    defaultValue?: boolean | number;
    min?: number | undefined;
    max?: number | undefined;
  },
): AnimationStateMachine {
  const otherNames = new Set(
    machine.parameters.filter((p) => p.id !== parameterId).map((p) => p.name),
  );
  const nextParams = machine.parameters.map((param): StateMachineParameter => {
    if (param.id !== parameterId) return param;
    const trimmedName = patch.name !== undefined ? patch.name.trim() : param.name;
    const safeName =
      trimmedName.length > 0 && !otherNames.has(trimmedName) ? trimmedName : param.name;

    if (param.type === 'boolean') {
      return {
        ...param,
        name: safeName,
        defaultValue:
          typeof patch.defaultValue === 'boolean' ? patch.defaultValue : param.defaultValue,
      };
    }
    if (param.type === 'number') {
      let min = patch.min !== undefined ? patch.min : param.min;
      let max = patch.max !== undefined ? patch.max : param.max;
      if (min !== undefined && !Number.isFinite(min)) min = undefined;
      if (max !== undefined && !Number.isFinite(max)) max = undefined;
      if (min !== undefined && max !== undefined && min > max) {
        const tmp = min;
        min = max;
        max = tmp;
      }
      let nextDefault =
        typeof patch.defaultValue === 'number' && Number.isFinite(patch.defaultValue)
          ? patch.defaultValue
          : param.defaultValue;
      if (min !== undefined) nextDefault = Math.max(min, nextDefault);
      if (max !== undefined) nextDefault = Math.min(max, nextDefault);
      return {
        id: param.id,
        name: safeName,
        type: 'number',
        defaultValue: nextDefault,
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
      };
    }
    return {
      ...param,
      name: safeName,
    };
  });

  const updatedNumberParameter = nextParams.find(
    (parameter): parameter is Extract<StateMachineParameter, { type: 'number' }> =>
      parameter.id === parameterId && parameter.type === 'number',
  );
  const nextStates = updatedNumberParameter
    ? machine.states.map((state) => {
        if (state.blend1D?.parameterId === parameterId) {
          const fittedEntries = fitBlendEntriesToNumberParameter(
            state.blend1D.entries,
            updatedNumberParameter,
          );
          if (!fittedEntries) {
            const { blend1D: _removedBlend, ...rest } = state;
            return { ...rest, clipId: state.blend1D.entries[0]?.clipId ?? null };
          }
          return { ...state, blend1D: { ...state.blend1D, entries: fittedEntries } };
        }
        if (
          !state.blend2D ||
          (state.blend2D.parameterXId !== parameterId && state.blend2D.parameterYId !== parameterId)
        ) return state;

        const parameterX = nextParams.find(
          (candidate): candidate is Extract<StateMachineParameter, { type: 'number' }> =>
            candidate.id === state.blend2D?.parameterXId && candidate.type === 'number',
        );
        const parameterY = nextParams.find(
          (candidate): candidate is Extract<StateMachineParameter, { type: 'number' }> =>
            candidate.id === state.blend2D?.parameterYId && candidate.type === 'number',
        );
        if (!parameterX || !parameterY) {
          const { blend2D: _removedBlend, ...rest } = state;
          return { ...rest, clipId: state.blend2D.entries[0]?.clipId ?? null };
        }
        const fittedEntries = state.blend2D.entries.map((entry) => ({
          ...entry,
          x: Math.min(parameterX.max ?? Number.POSITIVE_INFINITY, Math.max(parameterX.min ?? Number.NEGATIVE_INFINITY, entry.x)),
          y: Math.min(parameterY.max ?? Number.POSITIVE_INFINITY, Math.max(parameterY.min ?? Number.NEGATIVE_INFINITY, entry.y)),
        }));
        const uniqueEntries = fittedEntries.filter((entry, index, entries) =>
          entries.findIndex((candidate) => candidate.x === entry.x && candidate.y === entry.y) === index,
        );
        if (uniqueEntries.length < 3) {
          const { blend2D: _removedBlend, ...rest } = state;
          return { ...rest, clipId: uniqueEntries[0]?.clipId ?? state.blend2D.entries[0]?.clipId ?? null };
        }
        return { ...state, blend2D: { ...state.blend2D, entries: uniqueEntries } };
      })
    : machine.states;

  return {
    ...machine,
    parameters: nextParams,
    states: nextStates,
    updatedAt: new Date().toISOString(),
  };
}

export function removeParameterFromMachine(
  machine: AnimationStateMachine,
  parameterId: string,
): AnimationStateMachine {
  const nextParameters = machine.parameters.filter((p) => p.id !== parameterId);
  if (nextParameters.length === machine.parameters.length) return machine;

  const nextStates = machine.states.map((state) => {
    if (state.blend2D && (state.blend2D.parameterXId === parameterId || state.blend2D.parameterYId === parameterId)) {
      const firstClipId = state.blend2D.entries[0]?.clipId ?? null;
      const { blend2D: _removedBlend, ...rest } = state;
      return { ...rest, clipId: firstClipId };
    }
    if (state.blend1D?.parameterId !== parameterId) return state;
    const firstClipId = state.blend1D.entries[0]?.clipId ?? null;
    const { blend1D: _removedBlend, ...rest } = state;
    return { ...rest, clipId: firstClipId };
  });

  // Strip removed parameter from transition conditions; preserve validity by
  // either promoting regular transitions to exit-time or dropping now-invalid __any__ transitions.
  const nextIkConstraints = (machine.ikConstraints ?? []).filter(
    (constraint) => constraint.targetXParameterId !== parameterId && constraint.targetYParameterId !== parameterId,
  );
  const nextAimConstraints = (machine.aimConstraints ?? []).filter(
    (constraint) => constraint.targetXParameterId !== parameterId && constraint.targetYParameterId !== parameterId,
  );
  const nextFollowConstraints = (machine.followConstraints ?? []).filter(
    (constraint) => constraint.targetXParameterId !== parameterId && constraint.targetYParameterId !== parameterId,
  );
  const nextInputParameterMap = { ...(machine.input?.parameterMap ?? {}) };
  let inputParameterMapChanged = false;
  for (const action of Object.keys(nextInputParameterMap) as StateMachineInputAction[]) {
    if (nextInputParameterMap[action] === parameterId) {
      delete nextInputParameterMap[action];
      inputParameterMapChanged = true;
    }
  }

  const nextTransitions: StateTransition[] = [];
  for (const tr of machine.transitions) {
    const remainingConditions = tr.conditions.filter((c) => c.parameterId !== parameterId);
    if (remainingConditions.length === 0) {
      if (tr.fromStateId === STATE_MACHINE_ANY_STATE_ID) {
        // __any__ transitions MUST have >= 1 condition; drop cleanly.
        continue;
      }
      if (!tr.hasExitTime) {
        // Regular transitions without conditions must use exit time.
        nextTransitions.push({
          ...tr,
          conditions: [],
          hasExitTime: true,
          exitTimeNormalized: tr.exitTimeNormalized ?? 1,
        });
        continue;
      }
    }
    nextTransitions.push({
      ...tr,
      conditions: remainingConditions,
    });
  }

  return {
    ...machine,
    parameters: nextParameters,
    states: nextStates,
    transitions: nextTransitions,
    layer: machine.layer?.weightParameterId === parameterId
      ? { ...machine.layer, weightParameterId: undefined }
      : machine.layer,
    ikConstraints: nextIkConstraints.length > 0 ? nextIkConstraints : undefined,
    aimConstraints: nextAimConstraints.length > 0 ? nextAimConstraints : undefined,
    followConstraints: nextFollowConstraints.length > 0 ? nextFollowConstraints : undefined,
    ...(inputParameterMapChanged && machine.input
      ? { input: { ...machine.input, parameterMap: nextInputParameterMap } }
      : {}),
    updatedAt: new Date().toISOString(),
  };
}

export function addTransitionToMachine(
  machine: AnimationStateMachine,
  fromStateId: string,
  toStateId: string,
): { machine: AnimationStateMachine; createdTransition: StateTransition } | null {
  if (machine.transitions.length >= STATE_MACHINE_LIMITS.MAX_TRANSITIONS_PER_MACHINE) return null;
  if (fromStateId === STATE_MACHINE_EXIT_STATE_ID) return null;
  if (toStateId === STATE_MACHINE_ANY_STATE_ID) return null;
  if (fromStateId === STATE_MACHINE_ANY_STATE_ID && toStateId === STATE_MACHINE_EXIT_STATE_ID) {
    // Allowed only if there is at least one parameter condition
    if (machine.parameters.length === 0) return null;
  }

  const existingIds = new Set(machine.transitions.map((t) => t.id));
  const id = makeUniqueId('tr', existingIds);

  const firstParam = machine.parameters[0];
  let conditions: StateTransitionCondition[] = [];
  let hasExitTime = false;
  let exitTimeNormalized: number | undefined;

  if (firstParam) {
    conditions = [createDefaultConditionForParameter(firstParam, new Set())];
  } else if (fromStateId === STATE_MACHINE_ANY_STATE_ID) {
    // Cannot create unconditional __any__ transition without a parameter
    return null;
  } else {
    hasExitTime = true;
    exitTimeNormalized = 1;
  }

  const createdTransition: StateTransition = {
    id,
    fromStateId,
    toStateId,
    priority: 0,
    hasExitTime,
    ...(exitTimeNormalized !== undefined ? { exitTimeNormalized } : {}),
    durationMs: 250,
    easing: 'ease-in-out',
    interruptionPolicy: 'any',
    conditions,
    ...(fromStateId === STATE_MACHINE_ANY_STATE_ID ? { canTransitionToSelf: false } : {}),
  };

  return {
    createdTransition,
    machine: {
      ...machine,
      transitions: [...machine.transitions, createdTransition],
      updatedAt: new Date().toISOString(),
    },
  };
}

export function updateTransitionInMachine(
  machine: AnimationStateMachine,
  transitionId: string,
  patch: Partial<
    Pick<
      StateTransition,
      | 'priority'
      | 'hasExitTime'
      | 'exitTimeNormalized'
      | 'durationMs'
      | 'easing'
      | 'interruptionPolicy'
      | 'conditions'
      | 'canTransitionToSelf'
    >
  >,
): AnimationStateMachine {
  const nextTransitions = machine.transitions.map((tr) => {
    if (tr.id !== transitionId) return tr;
    const nextConditions = patch.conditions ?? tr.conditions;
    let nextHasExitTime = patch.hasExitTime ?? tr.hasExitTime;
    // Enforce schema invariant: regular transitions with 0 conditions MUST have hasExitTime: true
    if (tr.fromStateId !== STATE_MACHINE_ANY_STATE_ID && nextConditions.length === 0) {
      nextHasExitTime = true;
    }
    if (tr.fromStateId === STATE_MACHINE_ANY_STATE_ID) {
      nextHasExitTime = false;
    }
    const nextExitNorm = nextHasExitTime
      ? Math.min(1, Math.max(0, Number((patch.exitTimeNormalized ?? tr.exitTimeNormalized ?? 1).toFixed(2))))
      : undefined;
    const nextDuration =
      patch.durationMs !== undefined && Number.isFinite(patch.durationMs)
        ? Math.round(
            Math.min(STATE_MACHINE_LIMITS.MAX_DURATION_MS, Math.max(STATE_MACHINE_LIMITS.MIN_DURATION_MS, patch.durationMs)),
          )
        : tr.durationMs;
    const nextPriority =
      patch.priority !== undefined && Number.isFinite(patch.priority)
        ? Math.round(
            Math.min(STATE_MACHINE_LIMITS.MAX_PRIORITY, Math.max(STATE_MACHINE_LIMITS.MIN_PRIORITY, patch.priority)),
          )
        : tr.priority;

    const updated: StateTransition = {
      ...tr,
      priority: nextPriority,
      hasExitTime: nextHasExitTime,
      durationMs: nextDuration,
      easing: (patch.easing ?? tr.easing ?? 'ease-in-out') as AnimationEasing,
      interruptionPolicy: (patch.interruptionPolicy ?? tr.interruptionPolicy ?? 'none') as StateTransitionInterruptionPolicy,
      conditions: nextConditions,
      ...(tr.fromStateId === STATE_MACHINE_ANY_STATE_ID
        ? { canTransitionToSelf: patch.canTransitionToSelf ?? tr.canTransitionToSelf ?? false }
        : {}),
    };
    if (nextExitNorm !== undefined) {
      updated.exitTimeNormalized = nextExitNorm;
    } else {
      delete updated.exitTimeNormalized;
    }
    return updated;
  });

  return {
    ...machine,
    transitions: nextTransitions,
    updatedAt: new Date().toISOString(),
  };
}

export function removeTransitionFromMachine(
  machine: AnimationStateMachine,
  transitionId: string,
): AnimationStateMachine {
  const nextTransitions = machine.transitions.filter((tr) => tr.id !== transitionId);
  if (nextTransitions.length === machine.transitions.length) return machine;
  return {
    ...machine,
    transitions: nextTransitions,
    updatedAt: new Date().toISOString(),
  };
}

export function updateMachineMeta(
  machine: AnimationStateMachine,
  patch: Partial<Pick<AnimationStateMachine, 'name' | 'enabled' | 'defaultStateId' | 'exitBehavior' | 'layer' | 'characterPhysics' | 'input'>>,
): AnimationStateMachine {
  return {
    ...machine,
    ...(patch.name !== undefined ? { name: patch.name.trim() || machine.name } : {}),
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.defaultStateId !== undefined ? { defaultStateId: patch.defaultStateId } : {}),
    ...(patch.exitBehavior !== undefined ? { exitBehavior: patch.exitBehavior as StateExitBehavior } : {}),
    ...('layer' in patch ? { layer: patch.layer } : {}),
    ...('characterPhysics' in patch ? { characterPhysics: patch.characterPhysics } : {}),
    ...('input' in patch ? { input: patch.input } : {}),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Computes deterministic visual node rectangles and smooth Bezier transition paths,
 * separating bidirectional edges (A->B and B->A) so arrowheads and click targets never overlap.
 */
export function computeStateGraphLayout(machine: AnimationStateMachine): StateGraphLayout {
  const nodes: StateGraphNodeLayout[] = [];
  const nodeById = new Map<string, StateGraphNodeLayout>();

  const entryNode: StateGraphNodeLayout = {
    id: STATE_MACHINE_ENTRY_NODE_ID,
    kind: 'entry',
    label: 'Entry',
    x: 14,
    y: 16,
    width: SPECIAL_NODE_WIDTH,
    height: SPECIAL_NODE_HEIGHT,
  };
  nodes.push(entryNode);
  nodeById.set(entryNode.id, entryNode);

  const anyNode: StateGraphNodeLayout = {
    id: STATE_MACHINE_ANY_STATE_ID,
    kind: 'any',
    label: 'Any State',
    x: 14,
    y: 148,
    width: SPECIAL_NODE_WIDTH + 12,
    height: SPECIAL_NODE_HEIGHT,
  };
  nodes.push(anyNode);
  nodeById.set(anyNode.id, anyNode);

  let maxRight = 460;
  let maxBottom = 200;

  machine.states.forEach((st, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const x = st.editorPosition ? Math.max(14, st.editorPosition.x) : 112 + col * 236;
    const y = st.editorPosition ? Math.max(14, st.editorPosition.y) : 74 + row * 104;
    const layout: StateGraphNodeLayout = {
      id: st.id,
      kind: 'state',
      label: st.name,
      x,
      y,
      width: STATE_NODE_WIDTH,
      height: STATE_NODE_HEIGHT,
      isDefault: st.id === machine.defaultStateId,
      state: st,
    };
    nodes.push(layout);
    nodeById.set(st.id, layout);
    maxRight = Math.max(maxRight, x + STATE_NODE_WIDTH + 24);
    maxBottom = Math.max(maxBottom, y + STATE_NODE_HEIGHT + 36);
  });

  const exitNode: StateGraphNodeLayout = {
    id: STATE_MACHINE_EXIT_STATE_ID,
    kind: 'exit',
    label: 'Exit',
    x: Math.max(maxRight - SPECIAL_NODE_WIDTH - 14, 356),
    y: 16,
    width: SPECIAL_NODE_WIDTH,
    height: SPECIAL_NODE_HEIGHT,
  };
  nodes.push(exitNode);
  nodeById.set(exitNode.id, exitNode);
  maxRight = Math.max(maxRight, exitNode.x + exitNode.width + 16);

  const edges: StateGraphEdgeLayout[] = [];

  // Entry -> defaultState arrow
  const defaultNode = nodeById.get(machine.defaultStateId);
  if (defaultNode) {
    const sx = entryNode.x + entryNode.width;
    const sy = entryNode.y + entryNode.height / 2;
    const tx = defaultNode.x;
    const ty = defaultNode.y + defaultNode.height / 2;
    const midX = (sx + tx) / 2;
    edges.push({
      id: '__entry-edge__',
      kind: 'entry',
      fromId: entryNode.id,
      toId: defaultNode.id,
      pathD: `M ${sx} ${sy} C ${midX} ${sy}, ${midX} ${ty}, ${tx} ${ty}`,
      labelX: midX,
      labelY: (sy + ty) / 2,
    });
  }

  // Group parallel/opposite pairs so curves bow cleanly apart
  const pairCounts = new Map<string, number>();
  const pairSeen = new Map<string, number>();
  for (const tr of machine.transitions) {
    const key = [tr.fromStateId, tr.toStateId].sort().join('::');
    pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
  }

  for (const tr of machine.transitions) {
    const fromNode = nodeById.get(tr.fromStateId);
    const toNode = nodeById.get(tr.toStateId);
    if (!fromNode || !toNode) continue;

    if (fromNode.id === toNode.id) {
      // Self-loop above the node
      const cx = fromNode.x + fromNode.width / 2;
      const topY = fromNode.y;
      edges.push({
        id: tr.id,
        kind: 'transition',
        fromId: tr.fromStateId,
        toId: tr.toStateId,
        pathD: `M ${cx - 22} ${topY} C ${cx - 48} ${topY - 46}, ${cx + 48} ${topY - 46}, ${cx + 22} ${topY}`,
        labelX: cx,
        labelY: topY - 38,
        transition: tr,
      });
      continue;
    }

    const fcx = fromNode.x + fromNode.width / 2;
    const fcy = fromNode.y + fromNode.height / 2;
    const tcx = toNode.x + toNode.width / 2;
    const tcy = toNode.y + toNode.height / 2;

    const dx = tcx - fcx;
    const dy = tcy - fcy;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const ux = dx / dist;
    const uy = dy / dist;

    // Intersect source & target rectangle boundaries along direction vector
    const halfFromW = fromNode.width / 2;
    const halfFromH = fromNode.height / 2;
    const tFrom = Math.min(
      Math.abs(ux) > 1e-4 ? halfFromW / Math.abs(ux) : Number.POSITIVE_INFINITY,
      Math.abs(uy) > 1e-4 ? halfFromH / Math.abs(uy) : Number.POSITIVE_INFINITY,
    );
    const halfToW = toNode.width / 2;
    const halfToH = toNode.height / 2;
    const tTo = Math.min(
      Math.abs(ux) > 1e-4 ? halfToW / Math.abs(ux) : Number.POSITIVE_INFINITY,
      Math.abs(uy) > 1e-4 ? halfToH / Math.abs(uy) : Number.POSITIVE_INFINITY,
    );

    const sx = fcx + ux * tFrom;
    const sy = fcy + uy * tFrom;
    const tx = tcx - ux * (tTo + 4);
    const ty = tcy - uy * (tTo + 4);

    // Canonical perpendicular normal (from sorted node pair) so both parallel and bidirectional edges always bow apart
    const [canonAId, canonBId] = [tr.fromStateId, tr.toStateId].sort();
    const canonA = nodeById.get(canonAId)!;
    const canonB = nodeById.get(canonBId)!;
    const cdx = canonB.x + canonB.width / 2 - (canonA.x + canonA.width / 2);
    const cdy = canonB.y + canonB.height / 2 - (canonA.y + canonA.height / 2);
    const cdist = Math.max(1, Math.hypot(cdx, cdy));
    const nx = -cdy / cdist;
    const ny = cdx / cdist;
    const pairKey = `${canonAId}::${canonBId}`;
    const totalInPair = pairCounts.get(pairKey) ?? 1;
    const seenIdx = pairSeen.get(pairKey) ?? 0;
    pairSeen.set(pairKey, seenIdx + 1);

    const bowMagnitude =
      totalInPair === 1
        ? 0
        : (seenIdx % 2 === 0 ? 1 : -1) * (40 + Math.floor(seenIdx / 2) * 24);

    const mx = (sx + tx) / 2 + nx * bowMagnitude;
    const my = (sy + ty) / 2 + ny * bowMagnitude;

    edges.push({
      id: tr.id,
      kind: 'transition',
      fromId: tr.fromStateId,
      toId: tr.toStateId,
      pathD: `M ${sx.toFixed(1)} ${sy.toFixed(1)} Q ${mx.toFixed(1)} ${my.toFixed(1)} ${tx.toFixed(1)} ${ty.toFixed(1)}`,
      labelX: 0.25 * sx + 0.5 * mx + 0.25 * tx,
      labelY: 0.25 * sy + 0.5 * my + 0.25 * ty,
      transition: tr,
    });
  }

  return {
    nodes,
    edges,
    width: Math.max(460, maxRight),
    height: Math.max(200, maxBottom),
  };
}
