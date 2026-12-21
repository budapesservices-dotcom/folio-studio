import {
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  type AnimationClip,
  type AnimationEasing,
  type AnimationStateMachine,
  type AnimationStateNode,
  type DocumentRigPoseInput,
  type StateExitBehavior,
  type StateMachineParameter,
  type StateTransition,
  type StateTransitionCondition,
  type StateTransitionInterruptionPolicy,
} from '../../core/document/types';
import {
  MAX_TRANSITIONS_PER_TICK,
  STATE_MACHINE_LIMITS,
  STATE_MACHINE_NUMBER_EPSILON,
} from '../../core/document/stateMachineModel';
import { evaluateEasing } from './easing';
import { getPreparedAnimationClipLookup } from './clipLookup';
import type { MotionPoseMap } from './runtimeContracts';

export const STATE_MACHINE_SNAPSHOT_SOURCE_ID = '__snapshot__' as const;

export type StateMachineRecoveryWarningCode =
  | 'non-finite-dt'
  | 'no-states'
  | 'missing-default-state'
  | 'missing-active-state'
  | 'missing-clip'
  | 'invalid-transition-target'
  | 'invalid-parameter-value'
  | 'max-transitions-per-tick';

export interface StateMachineRecoveryWarning {
  readonly code: StateMachineRecoveryWarningCode;
  readonly message: string;
}

export type StateMachineStepEvent =
  | { readonly type: 'state-enter'; readonly stateId: string; readonly timeMs: number }
  | { readonly type: 'state-exit'; readonly stateId: string; readonly timeMs: number }
  | {
      readonly type: 'transition-start';
      readonly transitionId: string;
      readonly fromStateId: string;
      readonly toStateId: string;
      readonly durationMs: number;
    }
  | {
      readonly type: 'transition-complete';
      readonly transitionId: string;
      readonly fromStateId: string;
      readonly toStateId: string;
    }
  | {
      readonly type: 'transition-interrupted';
      readonly interruptedTransitionId: string;
      readonly byTransitionId: string;
      readonly atAlpha: number;
    }
  | {
      readonly type: 'machine-exit';
      readonly exitBehavior: StateExitBehavior;
    };

/**
 * Single frozen pose snapshot captured when an in-flight transition is interrupted,
 * preventing unbounded nested blend trees.
 */
export interface StateMachineFrozenPoseSnapshot {
  readonly visualPoses: MotionPoseMap;
  readonly bonePoses: DocumentRigPoseInput;
}

/**
 * Pure descriptor fallback when an interruption occurs in standalone `stepStateMachine`
 * without a pose-capture callback. Always capped to depth 1 (never cascades).
 */
export interface StateMachineInterruptedBlendDescriptor {
  /** Optional state references preserve multi-clip Blend poses without a captured visual snapshot. */
  readonly fromStateId?: string | null;
  readonly fromParameters?: Readonly<Record<string, boolean | number>>;
  readonly fromClipId: string | null;
  readonly fromTimeMs: number;
  readonly fromLoop: boolean;
  readonly toStateId?: string | null;
  readonly toParameters?: Readonly<Record<string, boolean | number>>;
  readonly toClipId: string | null;
  readonly toTimeMs: number;
  readonly toLoop: boolean;
  readonly alpha: number;
}

export interface ActiveStateTransition {
  readonly transitionId: string;
  readonly fromStateId: string;
  readonly fromClipId: string | null;
  readonly fromStateTimeMs: number;
  readonly fromStateLoop: boolean;
  readonly fromFrozenPose?: StateMachineFrozenPoseSnapshot;
  readonly fromInterruptedBlend?: StateMachineInterruptedBlendDescriptor;
  readonly toStateId: string;
  readonly toClipId: string | null;
  readonly toStateTimeMs: number;
  readonly toStateLoop: boolean;
  readonly elapsedMs: number;
  readonly durationMs: number;
  readonly easing: AnimationEasing;
  readonly interruptionPolicy: StateTransitionInterruptionPolicy;
  readonly alpha: number;
}

export interface ActiveLayerWeightTransition {
  readonly fromWeight: number;
  readonly toWeight: number;
  readonly elapsedMs: number;
  readonly durationMs: number;
  readonly easing: AnimationEasing;
}

export interface StateMachineRuntimeState {
  readonly machineId: string;
  readonly activeStateId: string | null;
  readonly activeStateTimeMs: number;
  readonly exited: boolean;
  readonly exitBehaviorApplied: 'none' | 'hold-last-pose' | 'reset-to-rest';
  readonly exitHeldClipId: string | null;
  readonly exitHeldTimeMs: number;
  readonly exitHeldLoop: boolean;
  /** State-level reference used to keep a 1D Blend State's final pose after machine exit. */
  readonly exitHeldStateId: string | null;
  readonly exitHeldParameters: Readonly<Record<string, boolean | number>> | null;
  readonly activeTransition: ActiveStateTransition | null;
  /** Current boolean/number parameter values keyed by `StateMachineParameter.id`. */
  readonly parameters: Readonly<Record<string, boolean | number>>;
  /** Current rendered Animation Layer influence in [0, 1]. */
  readonly layerWeight?: number;
  /** In-flight smoothing from the current influence to the latest parameter target. */
  readonly activeLayerWeightTransition?: ActiveLayerWeightTransition | null;
  /** Queued trigger parameter IDs active for the next tick. */
  readonly pendingTriggers: readonly string[];
  readonly tickCount: number;
  readonly recoveryWarnings: readonly StateMachineRecoveryWarning[];
}

export interface StateMachineStepInputs {
  /** Parameter updates keyed by `parameter.id` OR `parameter.name`. */
  readonly parameters?: Readonly<Record<string, boolean | number>>;
  /** Trigger `parameter.id` OR `parameter.name` values fired for this tick. */
  readonly triggers?: readonly string[];
  /** Optional pose capture callback used by the unified evaluator on transition interruption. */
  readonly captureCurrentPose?: () => StateMachineFrozenPoseSnapshot;
}

export interface StateMachineStepResult {
  readonly nextState: StateMachineRuntimeState;
  readonly events: readonly StateMachineStepEvent[];
  readonly recoveryWarnings: readonly StateMachineRecoveryWarning[];
}

interface PreparedTransitionEntry {
  readonly transition: StateTransition;
  readonly authoringIndex: number;
  readonly isAny: boolean;
}

export interface PreparedStateMachine {
  readonly machine: AnimationStateMachine;
  readonly statesById: ReadonlyMap<string, AnimationStateNode>;
  readonly parametersById: ReadonlyMap<string, StateMachineParameter>;
  readonly parametersByName: ReadonlyMap<string, StateMachineParameter>;
  readonly transitionsById: ReadonlyMap<string, StateTransition>;
  readonly transitionIndexById: ReadonlyMap<string, number>;
  readonly anyTransitions: readonly PreparedTransitionEntry[];
  readonly outgoingByStateId: ReadonlyMap<string, readonly PreparedTransitionEntry[]>;
  /** Pre-concatenated state-specific + Any State candidates; stable across playback ticks. */
  readonly transitionCandidatesByStateId: ReadonlyMap<string, readonly PreparedTransitionEntry[]>;
  readonly validDefaultStateId: string | null;
  readonly defaultStateWasRepaired: boolean;
  readonly exitBehavior: StateExitBehavior;
}

const preparedStateMachineCache = new WeakMap<AnimationStateMachine, PreparedStateMachine>();
const EMPTY_PREPARED_TRANSITIONS: readonly PreparedTransitionEntry[] = Object.freeze([]);
const EMPTY_PENDING_TRIGGERS: Set<string> = new Set<string>();
const EMPTY_PENDING_TRIGGER_IDS: readonly string[] = Object.freeze([]);

function comparePreparedTransitions(a: PreparedTransitionEntry, b: PreparedTransitionEntry): number {
  if (a.transition.priority !== b.transition.priority) {
    return b.transition.priority - a.transition.priority;
  }
  if (a.isAny !== b.isAny) {
    return a.isAny ? 1 : -1;
  }
  if (a.authoringIndex !== b.authoringIndex) {
    return a.authoringIndex - b.authoringIndex;
  }
  return a.transition.id < b.transition.id ? -1 : a.transition.id > b.transition.id ? 1 : 0;
}

/**
 * Compiles and caches an `AnimationStateMachine` into immutable O(1) lookup tables
 * and deterministically pre-sorted transition lists via `WeakMap`.
 */
export function getPreparedStateMachine(machine: AnimationStateMachine): PreparedStateMachine {
  const cached = preparedStateMachineCache.get(machine);
  if (cached) return cached;

  const statesById = new Map<string, AnimationStateNode>();
  for (let i = 0; i < machine.states.length; i += 1) {
    const st = machine.states[i];
    if (!statesById.has(st.id)) {
      statesById.set(st.id, st);
    }
  }

  const parametersById = new Map<string, StateMachineParameter>();
  const parametersByName = new Map<string, StateMachineParameter>();
  for (let i = 0; i < machine.parameters.length; i += 1) {
    const param = machine.parameters[i];
    if (!parametersById.has(param.id)) {
      parametersById.set(param.id, param);
    }
    if (!parametersByName.has(param.name)) {
      parametersByName.set(param.name, param);
    }
  }

  const transitionsById = new Map<string, StateTransition>();
  const transitionIndexById = new Map<string, number>();
  const anyTransitions: PreparedTransitionEntry[] = [];
  const outgoingBuckets = new Map<string, PreparedTransitionEntry[]>();

  for (let i = 0; i < machine.transitions.length; i += 1) {
    const tr = machine.transitions[i];
    transitionsById.set(tr.id, tr);
    transitionIndexById.set(tr.id, i);
    const isAny = tr.fromStateId === STATE_MACHINE_ANY_STATE_ID;
    const entry: PreparedTransitionEntry = {
      transition: tr,
      authoringIndex: i,
      isAny,
    };
    if (isAny) {
      anyTransitions.push(entry);
    } else {
      let bucket = outgoingBuckets.get(tr.fromStateId);
      if (!bucket) {
        bucket = [];
        outgoingBuckets.set(tr.fromStateId, bucket);
      }
      bucket.push(entry);
    }
  }

  anyTransitions.sort(comparePreparedTransitions);
  const outgoingByStateId = new Map<string, readonly PreparedTransitionEntry[]>();
  for (const [stateId, bucket] of outgoingBuckets) {
    bucket.sort(comparePreparedTransitions);
    outgoingByStateId.set(stateId, bucket);
  }

  const transitionCandidatesByStateId = new Map<string, readonly PreparedTransitionEntry[]>();
  for (const stateId of statesById.keys()) {
    const specific = outgoingByStateId.get(stateId) ?? EMPTY_PREPARED_TRANSITIONS;
    const candidates = anyTransitions.length === 0
      ? specific
      : specific.length === 0
        ? anyTransitions
        : [...specific, ...anyTransitions];
    transitionCandidatesByStateId.set(stateId, candidates);
  }

  const hasExactDefault = statesById.has(machine.defaultStateId);
  const validDefaultStateId = hasExactDefault
    ? machine.defaultStateId
    : machine.states.length > 0
      ? machine.states[0].id
      : null;

  const prepared: PreparedStateMachine = {
    machine,
    statesById,
    parametersById,
    parametersByName,
    transitionsById,
    transitionIndexById,
    anyTransitions,
    outgoingByStateId,
    transitionCandidatesByStateId,
    validDefaultStateId,
    defaultStateWasRepaired: !hasExactDefault && validDefaultStateId !== null,
    exitBehavior: machine.exitBehavior ?? 'hold-last-pose',
  };

  preparedStateMachineCache.set(machine, prepared);
  return prepared;
}

function clampSpeed(speed: number | undefined): number {
  if (typeof speed !== 'number' || !Number.isFinite(speed)) return 1;
  return Math.min(STATE_MACHINE_LIMITS.MAX_SPEED, Math.max(STATE_MACHINE_LIMITS.MIN_SPEED, speed));
}

function clampNumberForParam(param: Extract<StateMachineParameter, { type: 'number' }>, value: number): number {
  let next = value;
  if (param.min !== undefined && next < param.min) next = param.min;
  if (param.max !== undefined && next > param.max) next = param.max;
  return next;
}

export function resolveStateEffectiveLoop(
  stateNode: AnimationStateNode | undefined,
  clip: AnimationClip | undefined,
): boolean {
  if (!stateNode) return false;
  switch (stateNode.playbackMode) {
    case 'loop':
      return true;
    case 'once':
    case 'hold':
      return false;
    case 'clip-default':
    default:
      return Boolean(clip?.loop);
  }
}

function resolveParameter(
  prepared: PreparedStateMachine,
  key: string,
): StateMachineParameter | undefined {
  return prepared.parametersById.get(key) ?? prepared.parametersByName.get(key);
}

function buildInitialParameters(
  prepared: PreparedStateMachine,
  overrides: Readonly<Record<string, boolean | number>> | undefined,
  warnings: StateMachineRecoveryWarning[],
): Record<string, boolean | number> {
  const params: Record<string, boolean | number> = {};
  for (const param of prepared.machine.parameters) {
    if (param.type === 'boolean') {
      params[param.id] = param.defaultValue;
    } else if (param.type === 'number') {
      params[param.id] = clampNumberForParam(param, param.defaultValue);
    }
  }
  if (overrides) {
    for (const [key, rawVal] of Object.entries(overrides)) {
      const param = resolveParameter(prepared, key);
      if (!param) continue;
      if (param.type === 'boolean' && typeof rawVal === 'boolean') {
        params[param.id] = rawVal;
      } else if (param.type === 'number' && typeof rawVal === 'number' && Number.isFinite(rawVal)) {
        params[param.id] = clampNumberForParam(param, rawVal);
      } else {
        warnings.push({
          code: 'invalid-parameter-value',
          message: `Ignored invalid initial value for parameter "${param.name}".`,
        });
      }
    }
  }
  return params;
}

function resolveLayerWeightTarget(
  machine: AnimationStateMachine,
  parameters: Readonly<Record<string, boolean | number>>,
): number {
  const baseWeight = Math.min(1, Math.max(0, machine.layer?.weight ?? 1));
  const parameterId = machine.layer?.weightParameterId;
  if (!parameterId) return baseWeight;

  const parameter = getPreparedStateMachine(machine).parametersById.get(parameterId);
  if (!parameter) return baseWeight;
  const rawValue = parameters[parameterId];
  if (parameter.type === 'boolean') {
    const booleanValue = typeof rawValue === 'boolean' ? rawValue : parameter.defaultValue;
    return baseWeight * (booleanValue ? 1 : 0);
  }
  if (parameter.type !== 'number') return baseWeight;

  const value = typeof rawValue === 'number' && Number.isFinite(rawValue)
    ? rawValue
    : parameter.defaultValue;
  const min = parameter.min ?? 0;
  const max = parameter.max ?? 1;
  const normalized = max > min ? (value - min) / (max - min) : (value >= max ? 1 : 0);
  return baseWeight * Math.min(1, Math.max(0, normalized));
}

function advanceLayerWeight(
  machine: AnimationStateMachine,
  previousState: StateMachineRuntimeState,
  parameters: Readonly<Record<string, boolean | number>>,
  dtMs: number,
): Pick<StateMachineRuntimeState, 'layerWeight' | 'activeLayerWeightTransition'> {
  const targetWeight = resolveLayerWeightTarget(machine, parameters);
  const previousTarget = resolveLayerWeightTarget(machine, previousState.parameters);
  let currentWeight = typeof previousState.layerWeight === 'number' && Number.isFinite(previousState.layerWeight)
    ? Math.min(1, Math.max(0, previousState.layerWeight))
    : previousTarget;
  const layer = machine.layer;
  const durationMs = layer?.weightParameterId
    ? Math.min(STATE_MACHINE_LIMITS.MAX_DURATION_MS, Math.max(0, layer.weightTransitionMs ?? 180))
    : 0;
  const easing = layer?.weightEasing ?? 'ease-in-out';
  let active = previousState.activeLayerWeightTransition ?? null;

  if (durationMs <= 0) return { layerWeight: targetWeight, activeLayerWeightTransition: null };
  if (Math.abs(targetWeight - currentWeight) <= 1e-6) {
    return { layerWeight: targetWeight, activeLayerWeightTransition: null };
  }
  if (
    !active ||
    Math.abs(active.toWeight - targetWeight) > 1e-6 ||
    active.durationMs !== durationMs ||
    active.easing !== easing
  ) {
    active = { fromWeight: currentWeight, toWeight: targetWeight, elapsedMs: 0, durationMs, easing };
  }

  const elapsedMs = Math.min(durationMs, active.elapsedMs + dtMs);
  const easedProgress = evaluateEasing(active.easing, durationMs > 0 ? elapsedMs / durationMs : 1);
  currentWeight = Math.min(1, Math.max(0, active.fromWeight + (active.toWeight - active.fromWeight) * easedProgress));
  if (elapsedMs >= durationMs) return { layerWeight: targetWeight, activeLayerWeightTransition: null };
  return { layerWeight: currentWeight, activeLayerWeightTransition: { ...active, elapsedMs } };
}

/**
 * Creates a fresh deterministic runtime state for an `AnimationStateMachine` at `t = 0`.
 */
export function createStateMachineRuntimeState(
  machine: AnimationStateMachine,
  initialParameters?: Readonly<Record<string, boolean | number>>,
): StateMachineRuntimeState {
  const prepared = getPreparedStateMachine(machine);
  const warnings: StateMachineRecoveryWarning[] = [];
  if (prepared.validDefaultStateId === null) {
    warnings.push({
      code: 'no-states',
      message: `State machine "${machine.name}" contains no states; holding rest pose.`,
    });
  } else if (prepared.defaultStateWasRepaired) {
    warnings.push({
      code: 'missing-default-state',
      message: `State machine "${machine.name}" defaultStateId "${machine.defaultStateId}" is missing; recovered to "${prepared.validDefaultStateId}".`,
    });
  }
  const parameters = buildInitialParameters(prepared, initialParameters, warnings);
  const layerWeight = resolveLayerWeightTarget(machine, parameters);
  return {
    machineId: machine.id,
    activeStateId: prepared.validDefaultStateId,
    activeStateTimeMs: 0,
    exited: false,
    exitBehaviorApplied: 'none',
    exitHeldClipId: null,
    exitHeldTimeMs: 0,
    exitHeldLoop: false,
    exitHeldStateId: null,
    exitHeldParameters: null,
    activeTransition: null,
    parameters,
    layerWeight,
    activeLayerWeightTransition: null,
    pendingTriggers: EMPTY_PENDING_TRIGGER_IDS,
    tickCount: 0,
    recoveryWarnings: warnings,
  };
}

/**
 * Resets a state machine runtime cleanly back to its entry/default state and default parameters.
 */
export function resetStateMachineRuntime(
  machine: AnimationStateMachine,
  initialParameters?: Readonly<Record<string, boolean | number>>,
): StateMachineRuntimeState {
  return createStateMachineRuntimeState(machine, initialParameters);
}

/**
 * Pure immutable helper to update a boolean or numeric parameter on a runtime state.
 */
export function setStateMachineParameter(
  machine: AnimationStateMachine,
  state: StateMachineRuntimeState,
  parameterIdOrName: string,
  value: boolean | number,
): StateMachineRuntimeState {
  const prepared = getPreparedStateMachine(machine);
  const param = resolveParameter(prepared, parameterIdOrName);
  if (!param || param.type === 'trigger') return state;
  if (param.type === 'boolean') {
    if (typeof value !== 'boolean' || state.parameters[param.id] === value) return state;
    return {
      ...state,
      parameters: { ...state.parameters, [param.id]: value },
    };
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return state;
  const clamped = clampNumberForParam(param, value);
  if (state.parameters[param.id] === clamped) return state;
  return {
    ...state,
    parameters: { ...state.parameters, [param.id]: clamped },
  };
}

/**
 * Pure immutable helper to queue a trigger parameter for the next evaluation tick.
 */
export function fireStateMachineTrigger(
  machine: AnimationStateMachine,
  state: StateMachineRuntimeState,
  parameterIdOrName: string,
): StateMachineRuntimeState {
  const prepared = getPreparedStateMachine(machine);
  const param = resolveParameter(prepared, parameterIdOrName);
  if (!param || param.type !== 'trigger') return state;
  if (state.pendingTriggers.includes(param.id)) return state;
  return {
    ...state,
    pendingTriggers: [...state.pendingTriggers, param.id],
  };
}

function evaluateCondition(
  condition: StateTransitionCondition,
  prepared: PreparedStateMachine,
  parameters: Readonly<Record<string, boolean | number>>,
  pendingTriggers: ReadonlySet<string>,
): boolean {
  const param = prepared.parametersById.get(condition.parameterId);
  if (!param) return false;
  if (param.type === 'trigger') {
    return condition.op === 'fired' && pendingTriggers.has(param.id);
  }
  if (param.type === 'boolean') {
    const val = typeof parameters[param.id] === 'boolean' ? parameters[param.id] : param.defaultValue;
    if (condition.op === 'isTrue') return val === true;
    if (condition.op === 'isFalse') return val === false;
    return false;
  }
  const rawVal = parameters[param.id];
  const v = typeof rawVal === 'number' && Number.isFinite(rawVal) ? rawVal : param.defaultValue;
  const target = condition.value;
  if (typeof target !== 'number' || !Number.isFinite(target)) return false;

  switch (condition.op) {
    case 'eq':
      return Math.abs(v - target) <= STATE_MACHINE_NUMBER_EPSILON;
    case 'neq':
      return Math.abs(v - target) > STATE_MACHINE_NUMBER_EPSILON;
    case 'gt':
      return v > target + STATE_MACHINE_NUMBER_EPSILON;
    case 'gte':
      return v >= target - STATE_MACHINE_NUMBER_EPSILON;
    case 'lt':
      return v < target - STATE_MACHINE_NUMBER_EPSILON;
    case 'lte':
      return v <= target + STATE_MACHINE_NUMBER_EPSILON;
    default:
      return false;
  }
}

function areConditionsSatisfied(
  conditions: readonly StateTransitionCondition[],
  prepared: PreparedStateMachine,
  parameters: Readonly<Record<string, boolean | number>>,
  pendingTriggers: ReadonlySet<string>,
): boolean {
  for (let i = 0; i < conditions.length; i += 1) {
    if (!evaluateCondition(conditions[i], prepared, parameters, pendingTriggers)) {
      return false;
    }
  }
  return true;
}

function consumeTransitionTriggers(
  transition: StateTransition,
  prepared: PreparedStateMachine,
  pendingTriggers: Set<string>,
): void {
  for (let i = 0; i < transition.conditions.length; i += 1) {
    const cond = transition.conditions[i];
    const param = prepared.parametersById.get(cond.parameterId);
    if (param && param.type === 'trigger') {
      pendingTriggers.delete(param.id);
    }
  }
}

interface StateTimeAdvanceInfo {
  readonly prevTimeMs: number;
  readonly rawNextTimeMs: number;
  readonly nextTimeMs: number;
  readonly durationMs: number;
  readonly isLoop: boolean;
  readonly deltaMs: number;
}

function advanceStateClock(
  prevTimeMs: number,
  dtMs: number,
  stateNode: AnimationStateNode | undefined,
  durationMsInput: number,
  isLoop: boolean,
): StateTimeAdvanceInfo {
  const speed = clampSpeed(stateNode?.speed);
  const deltaMs = dtMs * speed;
  const durationMs = durationMsInput > 0 ? Math.max(1, durationMsInput) : 0;
  const rawNextTimeMs = prevTimeMs + deltaMs;
  if (durationMs <= 0) {
    return {
      prevTimeMs,
      rawNextTimeMs,
      nextTimeMs: rawNextTimeMs,
      durationMs: 0,
      isLoop,
      deltaMs,
    };
  }
  const nextTimeMs = isLoop
    ? rawNextTimeMs % durationMs
    : Math.min(durationMs, rawNextTimeMs);
  return {
    prevTimeMs,
    rawNextTimeMs,
    nextTimeMs,
    durationMs,
    isLoop,
    deltaMs,
  };
}

function isExitTimeSatisfied(
  transition: StateTransition,
  clock: StateTimeAdvanceInfo,
): boolean {
  if (!transition.hasExitTime) return true;
  // Empty / missing clip satisfies exit time immediately (Section 8 recovery rule #3)
  if (clock.durationMs <= 0) return true;

  const threshold = Math.min(1, Math.max(0, transition.exitTimeNormalized ?? 1));
  if (threshold <= 0) return true;

  const thresholdMs = threshold * clock.durationMs;
  if (!clock.isLoop) {
    return clock.rawNextTimeMs >= thresholdMs - STATE_MACHINE_NUMBER_EPSILON;
  }

  // Looping clip: triggerable when loop-cycle time reaches or crosses thresholdMs within dtMs
  if (clock.deltaMs >= clock.durationMs - STATE_MACHINE_NUMBER_EPSILON) {
    return true;
  }
  const prevCycleMs = clock.prevTimeMs % clock.durationMs;
  const nextCycleRawMs = prevCycleMs + clock.deltaMs;

  if (clock.deltaMs === 0) {
    return Math.abs(prevCycleMs - thresholdMs) <= STATE_MACHINE_NUMBER_EPSILON;
  }

  if (threshold >= 1 - STATE_MACHINE_NUMBER_EPSILON) {
    return nextCycleRawMs >= clock.durationMs - STATE_MACHINE_NUMBER_EPSILON;
  }

  const crossedInCurrentCycle =
    prevCycleMs <= thresholdMs + STATE_MACHINE_NUMBER_EPSILON &&
    nextCycleRawMs >= thresholdMs - STATE_MACHINE_NUMBER_EPSILON;
  const crossedInNextCycle =
    nextCycleRawMs >= clock.durationMs + thresholdMs - STATE_MACHINE_NUMBER_EPSILON;

  return crossedInCurrentCycle || crossedInNextCycle;
}

function selectWinningTransition(
  candidates: readonly PreparedTransitionEntry[],
  activeStateId: string,
  clock: StateTimeAdvanceInfo,
  prepared: PreparedStateMachine,
  parameters: Readonly<Record<string, boolean | number>>,
  pendingTriggers: ReadonlySet<string>,
  excludeTransitionId?: string,
  disallowToStateId?: string,
): PreparedTransitionEntry | null {
  let best: PreparedTransitionEntry | null = null;
  for (let i = 0; i < candidates.length; i += 1) {
    const entry = candidates[i];
    const tr = entry.transition;
    if (excludeTransitionId && tr.id === excludeTransitionId) continue;
    if (entry.isAny && tr.toStateId === activeStateId && !tr.canTransitionToSelf) {
      continue;
    }
    if (disallowToStateId && tr.toStateId === disallowToStateId && !tr.canTransitionToSelf) {
      continue;
    }
    if (tr.toStateId !== STATE_MACHINE_EXIT_STATE_ID && !prepared.statesById.has(tr.toStateId)) {
      continue;
    }
    if (!entry.isAny && !isExitTimeSatisfied(tr, clock)) {
      continue;
    }
    if (!areConditionsSatisfied(tr.conditions, prepared, parameters, pendingTriggers)) {
      continue;
    }
    if (!best || comparePreparedTransitions(entry, best) < 0) {
      best = entry;
    }
  }
  return best;
}

function validateClipPresence(
  stateNode: AnimationStateNode | undefined,
  clipMap: ReadonlyMap<string, AnimationClip>,
  warnings: StateMachineRecoveryWarning[],
): AnimationClip | undefined {
  if (!stateNode || stateNode.clipId === null) return undefined;
  const clip = clipMap.get(stateNode.clipId);
  if (!clip) {
    warnings.push({
      code: 'missing-clip',
      message: `State "${stateNode.name}" references missing clip "${stateNode.clipId}"; falling back to rest pose.`,
    });
    return undefined;
  }
  return clip;
}

interface StateClockDefinition {
  readonly durationMs: number;
  readonly isLoop: boolean;
}

function resolveStateClockDefinition(
  stateNode: AnimationStateNode | undefined,
  clipMap: ReadonlyMap<string, AnimationClip>,
  warnings: StateMachineRecoveryWarning[],
): StateClockDefinition {
  if (!stateNode?.blend1D && !stateNode?.blend2D) {
    const clip = validateClipPresence(stateNode, clipMap, warnings);
    return {
      durationMs: clip ? Math.max(1, clip.durationMs) : 0,
      isLoop: resolveStateEffectiveLoop(stateNode, clip),
    };
  }

  let durationMs = 0;
  let allClipsLoop = true;
  let foundClip = false;
  const blendEntries = stateNode.blend1D?.entries ?? stateNode.blend2D?.entries ?? [];
  for (const entry of blendEntries) {
    const clip = clipMap.get(entry.clipId);
    if (!clip) {
      warnings.push({
        code: 'missing-clip',
        message: `Blend state "${stateNode.name}" references missing clip "${entry.clipId}"; that entry is ignored.`,
      });
      continue;
    }
    foundClip = true;
    durationMs = Math.max(durationMs, clip.durationMs);
    allClipsLoop = allClipsLoop && Boolean(clip.loop);
  }
  let isLoop = allClipsLoop;
  if (stateNode.playbackMode === 'loop') isLoop = true;
  else if (stateNode.playbackMode === 'once' || stateNode.playbackMode === 'hold') isLoop = false;
  return { durationMs: foundClip ? Math.max(1, durationMs) : 0, isLoop };
}

/**
 * Pure, deterministic single-tick evaluation of an `AnimationStateMachine`.
 *
 * Guarantees:
 * - Identical `(machine, prevState, clips, dtMs, inputs)` always produces identical output.
 * - Never mutates `machine`, `state`, or `clips`.
 * - Enforces `MAX_TRANSITIONS_PER_TICK = 4` infinite-loop guard.
 * - Consumes ONLY trigger parameters referenced by winning transitions; clears unconsumed triggers at tick end.
 * - Recovers gracefully from missing states, missing clips, non-finite `dtMs`, or invalid targets.
 */
export function stepStateMachine(
  machine: AnimationStateMachine,
  state: StateMachineRuntimeState,
  clips: readonly AnimationClip[] | undefined,
  dtMs: number,
  inputs?: StateMachineStepInputs,
): StateMachineStepResult {
  const prepared = getPreparedStateMachine(machine);
  const clipMap = getPreparedAnimationClipLookup(clips);
  const events: StateMachineStepEvent[] = [];
  const warnings: StateMachineRecoveryWarning[] = [];

  // 0. Sanitize dtMs
  let safeDtMs = dtMs;
  if (typeof safeDtMs !== 'number' || !Number.isFinite(safeDtMs) || safeDtMs < 0) {
    warnings.push({
      code: 'non-finite-dt',
      message: `Invalid dtMs (${String(dtMs)}) clamped to 0.`,
    });
    safeDtMs = 0;
  }

  // Merge parameter overrides & trigger fires
  // Retain the prior parameter object on ordinary ticks. Clone lazily only when
  // a parameter default or explicit input actually changes a value.
  let nextParams: Readonly<Record<string, boolean | number>> = state.parameters;
  let writableNextParams: Record<string, boolean | number> | null = null;

  for (const param of machine.parameters) {
    const current = nextParams[param.id];
    if (param.type === 'boolean' && typeof current !== 'boolean') {
      if (current !== param.defaultValue) {
        if (!writableNextParams) {
          writableNextParams = { ...state.parameters };
          nextParams = writableNextParams;
        }
        writableNextParams[param.id] = param.defaultValue;
      }
    } else if (
      param.type === 'number' &&
      (typeof current !== 'number' || !Number.isFinite(current))
    ) {
      const defaultValue = clampNumberForParam(param, param.defaultValue);
      if (current !== defaultValue) {
        if (!writableNextParams) {
          writableNextParams = { ...state.parameters };
          nextParams = writableNextParams;
        }
        writableNextParams[param.id] = defaultValue;
      }
    }
  }
  if (inputs?.parameters) {
    for (const key in inputs.parameters) {
      if (!Object.prototype.hasOwnProperty.call(inputs.parameters, key)) continue;
      const rawVal = inputs.parameters[key];
      const param = resolveParameter(prepared, key);
      if (!param || param.type === 'trigger') continue;
      if (param.type === 'boolean' && typeof rawVal === 'boolean') {
        if (nextParams[param.id] !== rawVal) {
          if (!writableNextParams) {
            writableNextParams = { ...state.parameters };
            nextParams = writableNextParams;
          }
          writableNextParams[param.id] = rawVal;
        }
      } else if (param.type === 'number' && typeof rawVal === 'number' && Number.isFinite(rawVal)) {
        const nextValue = clampNumberForParam(param, rawVal);
        if (nextParams[param.id] !== nextValue) {
          if (!writableNextParams) {
            writableNextParams = { ...state.parameters };
            nextParams = writableNextParams;
          }
          writableNextParams[param.id] = nextValue;
        }
      } else {
        warnings.push({
          code: 'invalid-parameter-value',
          message: `Ignored invalid parameter value for "${param.name}".`,
        });
      }
    }
  }

  const layerWeightState = advanceLayerWeight(machine, state, nextParams, safeDtMs);

  // Reuse one immutable empty-trigger Set on normal playback ticks. A new Set is
  // allocated only when valid trigger input arrives or prior state carries triggers.
  let pendingTriggers = state.pendingTriggers.length > 0
    ? new Set<string>(state.pendingTriggers)
    : EMPTY_PENDING_TRIGGERS;
  if (inputs?.triggers) {
    for (let i = 0; i < inputs.triggers.length; i += 1) {
      const param = resolveParameter(prepared, inputs.triggers[i]);
      if (param && param.type === 'trigger') {
        if (pendingTriggers === EMPTY_PENDING_TRIGGERS) pendingTriggers = new Set<string>();
        pendingTriggers.add(param.id);
      }
    }
  }

  // Handle empty machine safely
  if (prepared.validDefaultStateId === null) {
    warnings.push({
      code: 'no-states',
      message: `State machine "${machine.name}" has no states.`,
    });
    return {
      nextState: {
        machineId: machine.id,
        activeStateId: null,
        activeStateTimeMs: 0,
        exited: false,
        exitBehaviorApplied: 'none',
        exitHeldClipId: null,
        exitHeldTimeMs: 0,
        exitHeldLoop: false,
        exitHeldStateId: null,
        exitHeldParameters: null,
        activeTransition: null,
        parameters: nextParams,
        ...layerWeightState,
        pendingTriggers: EMPTY_PENDING_TRIGGER_IDS,
        tickCount: state.tickCount + 1,
        recoveryWarnings: warnings,
      },
      events,
      recoveryWarnings: warnings,
    };
  }

  // If already exited, stay exited until reset()
  if (state.exited) {
    return {
      nextState: {
        ...state,
        machineId: machine.id,
        parameters: nextParams,
        ...layerWeightState,
        pendingTriggers: EMPTY_PENDING_TRIGGER_IDS,
        tickCount: state.tickCount + 1,
        recoveryWarnings: warnings,
      },
      events,
      recoveryWarnings: warnings,
    };
  }

  let activeStateId = state.activeStateId;
  let activeStateTimeMs = Number.isFinite(state.activeStateTimeMs) && state.activeStateTimeMs >= 0
    ? state.activeStateTimeMs
    : 0;
  let activeTransition = state.activeTransition;
  let exited = false;
  let exitBehaviorApplied: 'none' | 'hold-last-pose' | 'reset-to-rest' = 'none';
  let exitHeldClipId: string | null = null;
  let exitHeldTimeMs = 0;
  let exitHeldLoop = false;
  let exitHeldStateId: string | null = null;
  let exitHeldParameters: Readonly<Record<string, boolean | number>> | null = null;

  // Recover missing activeStateId
  if (!activeStateId || !prepared.statesById.has(activeStateId)) {
    warnings.push({
      code: 'missing-active-state',
      message: `Active state "${String(activeStateId)}" is missing; recovered to "${prepared.validDefaultStateId}".`,
    });
    activeStateId = prepared.validDefaultStateId;
    activeStateTimeMs = 0;
    activeTransition = null;
  }

  // Recover invalid in-flight transition targets
  if (activeTransition) {
    const toIsExit = activeTransition.toStateId === STATE_MACHINE_EXIT_STATE_ID;
    const toValid = toIsExit || prepared.statesById.has(activeTransition.toStateId);
    const fromValid =
      activeTransition.fromStateId === STATE_MACHINE_SNAPSHOT_SOURCE_ID ||
      prepared.statesById.has(activeTransition.fromStateId);
    if (!toValid) {
      warnings.push({
        code: 'invalid-transition-target',
        message: `In-flight transition target "${activeTransition.toStateId}" no longer exists; cancelled transition.`,
      });
      activeTransition = null;
    } else if (!fromValid) {
      warnings.push({
        code: 'invalid-transition-target',
        message: `In-flight transition source "${activeTransition.fromStateId}" no longer exists; snapping to destination.`,
      });
      if (!toIsExit) {
        activeStateId = activeTransition.toStateId;
        activeStateTimeMs = activeTransition.toStateTimeMs;
      }
      activeTransition = null;
    }
  }

  const applyExitTransition = (
    exitingStateId: string,
    exitingClipId: string | null,
    exitingTimeMs: number,
    exitingLoop: boolean,
  ): void => {
    events.push({ type: 'state-exit', stateId: exitingStateId, timeMs: exitingTimeMs });
    events.push({ type: 'machine-exit', exitBehavior: prepared.exitBehavior });
    if (prepared.exitBehavior === 'restart-entry') {
      activeStateId = prepared.validDefaultStateId!;
      activeStateTimeMs = 0;
      activeTransition = null;
      events.push({ type: 'state-enter', stateId: activeStateId, timeMs: 0 });
    } else if (prepared.exitBehavior === 'reset-to-rest') {
      exited = true;
      exitBehaviorApplied = 'reset-to-rest';
      exitHeldClipId = null;
      exitHeldTimeMs = 0;
      exitHeldLoop = false;
      exitHeldStateId = null;
      exitHeldParameters = null;
      activeTransition = null;
    } else {
      exited = true;
      exitBehaviorApplied = 'hold-last-pose';
      exitHeldClipId = exitingClipId;
      exitHeldTimeMs = exitingTimeMs;
      exitHeldLoop = exitingLoop;
      exitHeldStateId = prepared.statesById.has(exitingStateId) ? exitingStateId : null;
      exitHeldParameters = { ...nextParams };
      activeTransition = null;
    }
  };

  let hops = 0;
  let justCompletedTransition = false;

  // Step 1: Advance in-flight transition if present
  if (activeTransition) {
    const fromStateNode =
      activeTransition.fromStateId === STATE_MACHINE_SNAPSHOT_SOURCE_ID
        ? undefined
        : prepared.statesById.get(activeTransition.fromStateId);
    const fromTiming = resolveStateClockDefinition(fromStateNode, clipMap, warnings);
    const fromClock = advanceStateClock(
      activeTransition.fromStateTimeMs,
      safeDtMs,
      fromStateNode,
      fromTiming.durationMs,
      fromTiming.isLoop,
    );

    const toIsExit = activeTransition.toStateId === STATE_MACHINE_EXIT_STATE_ID;
    const toStateNode = toIsExit ? undefined : prepared.statesById.get(activeTransition.toStateId);
    const toTiming = resolveStateClockDefinition(toStateNode, clipMap, warnings);
    const toClock = advanceStateClock(
      activeTransition.toStateTimeMs,
      safeDtMs,
      toStateNode,
      toTiming.durationMs,
      toTiming.isLoop,
    );

    const nextElapsedMs = activeTransition.elapsedMs + safeDtMs;

    if (nextElapsedMs >= activeTransition.durationMs) {
      // Transition completes
      events.push({
        type: 'transition-complete',
        transitionId: activeTransition.transitionId,
        fromStateId: activeTransition.fromStateId,
        toStateId: activeTransition.toStateId,
      });
      if (toIsExit) {
        applyExitTransition(
          activeTransition.fromStateId,
          activeTransition.fromClipId,
          fromClock.nextTimeMs,
          fromClock.isLoop,
        );
      } else {
        activeStateId = activeTransition.toStateId;
        activeStateTimeMs = toClock.nextTimeMs;
        activeTransition = null;
        events.push({ type: 'state-enter', stateId: activeStateId, timeMs: activeStateTimeMs });
        justCompletedTransition = true;
      }
    } else {
      const rawProgress = activeTransition.durationMs > 0
        ? Math.min(1, Math.max(0, nextElapsedMs / activeTransition.durationMs))
        : 1;
      const easedAlpha = evaluateEasing(activeTransition.easing, rawProgress);

      activeTransition = {
        ...activeTransition,
        fromStateTimeMs: fromClock.nextTimeMs,
        toStateTimeMs: toClock.nextTimeMs,
        elapsedMs: nextElapsedMs,
        alpha: easedAlpha,
      };

      // Check interruption policy while in-flight
      const policy = activeTransition.interruptionPolicy;
      if (policy !== 'none') {
        const interruptCandidates: PreparedTransitionEntry[] = [];
        const canCheckSource =
          (policy === 'source-only' || policy === 'any') &&
          activeTransition.fromStateId !== STATE_MACHINE_SNAPSHOT_SOURCE_ID;
        const canCheckDest =
          (policy === 'destination-only' || policy === 'any') &&
          activeTransition.toStateId !== STATE_MACHINE_EXIT_STATE_ID;

        if (canCheckSource) {
          const srcOut = prepared.outgoingByStateId.get(activeTransition.fromStateId);
          if (srcOut) interruptCandidates.push(...srcOut);
        }
        if (canCheckDest) {
          const dstOut = prepared.outgoingByStateId.get(activeTransition.toStateId);
          if (dstOut) interruptCandidates.push(...dstOut);
        }
        if (policy === 'any') {
          interruptCandidates.push(...prepared.anyTransitions);
        }

        // Evaluate candidate eligibility against its owning clock
        let bestInterrupt: PreparedTransitionEntry | null = null;
        for (let i = 0; i < interruptCandidates.length; i += 1) {
          const entry = interruptCandidates[i];
          const tr = entry.transition;
          if (tr.id === activeTransition.transitionId) continue;
          if (tr.toStateId === activeTransition.toStateId && !tr.canTransitionToSelf) continue;
          if (tr.toStateId !== STATE_MACHINE_EXIT_STATE_ID && !prepared.statesById.has(tr.toStateId)) {
            continue;
          }
          const clockForEntry =
            tr.fromStateId === activeTransition.toStateId ? toClock : fromClock;
          if (!entry.isAny && !isExitTimeSatisfied(tr, clockForEntry)) {
            continue;
          }
          if (!areConditionsSatisfied(tr.conditions, prepared, nextParams, pendingTriggers)) {
            continue;
          }
          if (!bestInterrupt || comparePreparedTransitions(entry, bestInterrupt) < 0) {
            bestInterrupt = entry;
          }
        }

        if (bestInterrupt) {
          const win = bestInterrupt.transition;
          consumeTransitionTriggers(win, prepared, pendingTriggers);
          events.push({
            type: 'transition-interrupted',
            interruptedTransitionId: activeTransition.transitionId,
            byTransitionId: win.id,
            atAlpha: easedAlpha,
          });
          events.push({
            type: 'transition-start',
            transitionId: win.id,
            fromStateId: STATE_MACHINE_SNAPSHOT_SOURCE_ID,
            toStateId: win.toStateId,
            durationMs: win.durationMs,
          });
          hops += 1;

          if (win.durationMs === 0) {
            events.push({
              type: 'transition-complete',
              transitionId: win.id,
              fromStateId: STATE_MACHINE_SNAPSHOT_SOURCE_ID,
              toStateId: win.toStateId,
            });
            if (win.toStateId === STATE_MACHINE_EXIT_STATE_ID) {
              applyExitTransition(
                activeTransition.toStateId,
                activeTransition.toClipId,
                toClock.nextTimeMs,
                toClock.isLoop,
              );
            } else {
              activeStateId = win.toStateId;
              activeStateTimeMs = 0;
              activeTransition = null;
              events.push({ type: 'state-enter', stateId: activeStateId, timeMs: 0 });
              justCompletedTransition = true;
            }
          } else {
            // Capture single pose snapshot (never cascade nested blend trees)
            const capturedPose = inputs?.captureCurrentPose ? inputs.captureCurrentPose() : undefined;
            const previousInterruptedBlend =
              activeTransition.fromStateId === STATE_MACHINE_SNAPSHOT_SOURCE_ID
                ? activeTransition.fromInterruptedBlend
                : undefined;
            const preferPreviousDestination = Boolean(
              previousInterruptedBlend && previousInterruptedBlend.alpha >= 0.5,
            );
            const previousPole = previousInterruptedBlend
              ? preferPreviousDestination
                ? {
                    stateId: previousInterruptedBlend.toStateId ?? null,
                    parameters: previousInterruptedBlend.toParameters,
                    clipId: previousInterruptedBlend.toClipId,
                    timeMs: previousInterruptedBlend.toTimeMs,
                    isLoop: previousInterruptedBlend.toLoop,
                  }
                : {
                    stateId: previousInterruptedBlend.fromStateId ?? null,
                    parameters: previousInterruptedBlend.fromParameters,
                    clipId: previousInterruptedBlend.fromClipId,
                    timeMs: previousInterruptedBlend.fromTimeMs,
                    isLoop: previousInterruptedBlend.fromLoop,
                  }
              : null;
            const blendFallback: StateMachineInterruptedBlendDescriptor | undefined = capturedPose
              ? undefined
              : {
                  // Collapse nested interruptions to one level, but retain the selected state
                  // and its Number parameters so a Blend source can still be sampled exactly.
                  fromStateId: previousPole
                    ? previousPole.stateId
                    : activeTransition.fromStateId === STATE_MACHINE_SNAPSHOT_SOURCE_ID
                      ? null
                      : activeTransition.fromStateId,
                  fromParameters: previousPole?.parameters ?? state.parameters,
                  fromClipId: previousPole?.clipId ?? activeTransition.fromClipId,
                  fromTimeMs: previousPole?.timeMs ?? fromClock.nextTimeMs,
                  fromLoop: previousPole?.isLoop ?? fromClock.isLoop,
                  toStateId: activeTransition.toStateId === STATE_MACHINE_EXIT_STATE_ID
                    ? null
                    : activeTransition.toStateId,
                  toParameters: state.parameters,
                  toClipId: activeTransition.toClipId,
                  toTimeMs: toClock.nextTimeMs,
                  toLoop: toClock.isLoop,
                  alpha: easedAlpha,
                };
            const nextDestNode =
              win.toStateId === STATE_MACHINE_EXIT_STATE_ID
                ? undefined
                : prepared.statesById.get(win.toStateId);
            const nextDestTiming = resolveStateClockDefinition(nextDestNode, clipMap, warnings);
            activeTransition = {
              transitionId: win.id,
              fromStateId: STATE_MACHINE_SNAPSHOT_SOURCE_ID,
              fromClipId: null,
              fromStateTimeMs: 0,
              fromStateLoop: false,
              ...(capturedPose ? { fromFrozenPose: capturedPose } : {}),
              ...(blendFallback ? { fromInterruptedBlend: blendFallback } : {}),
              toStateId: win.toStateId,
              toClipId: nextDestNode?.clipId ?? null,
              toStateTimeMs: 0,
              toStateLoop: nextDestTiming.isLoop,
              elapsedMs: 0,
              durationMs: win.durationMs,
              easing: win.easing ?? 'ease-in-out',
              interruptionPolicy: win.interruptionPolicy ?? 'none',
              alpha: 0,
            };
          }
        }
      }
    }
  }

  // Step 2: Steady-state advance & transition evaluation (up to MAX_TRANSITIONS_PER_TICK)
  if (!exited && !activeTransition && activeStateId) {
    let clock: StateTimeAdvanceInfo;
    if (justCompletedTransition) {
      const stNode = prepared.statesById.get(activeStateId);
      const stTiming = resolveStateClockDefinition(stNode, clipMap, warnings);
      clock = advanceStateClock(activeStateTimeMs, 0, stNode, stTiming.durationMs, stTiming.isLoop);
    } else {
      const stNode = prepared.statesById.get(activeStateId);
      const stTiming = resolveStateClockDefinition(stNode, clipMap, warnings);
      clock = advanceStateClock(activeStateTimeMs, safeDtMs, stNode, stTiming.durationMs, stTiming.isLoop);
      activeStateTimeMs = clock.nextTimeMs;
    }

    while (!exited && !activeTransition && activeStateId) {
      const candidates = prepared.transitionCandidatesByStateId.get(activeStateId)
        ?? EMPTY_PREPARED_TRANSITIONS;

      const winning = selectWinningTransition(
        candidates,
        activeStateId,
        clock,
        prepared,
        nextParams,
        pendingTriggers,
      );

      if (!winning) break;

      if (hops >= MAX_TRANSITIONS_PER_TICK) {
        warnings.push({
          code: 'max-transitions-per-tick',
          message: `Reached MAX_TRANSITIONS_PER_TICK (${MAX_TRANSITIONS_PER_TICK}); deferring remaining transitions to next tick.`,
        });
        break;
      }

      const tr = winning.transition;
      consumeTransitionTriggers(tr, prepared, pendingTriggers);
      hops += 1;

      const fromStateNode = prepared.statesById.get(activeStateId);
      const fromTiming = resolveStateClockDefinition(fromStateNode, clipMap, warnings);
      const fromLoop = fromTiming.isLoop;

      events.push({
        type: 'transition-start',
        transitionId: tr.id,
        fromStateId: activeStateId,
        toStateId: tr.toStateId,
        durationMs: tr.durationMs,
      });

      if (tr.durationMs === 0) {
        events.push({
          type: 'transition-complete',
          transitionId: tr.id,
          fromStateId: activeStateId,
          toStateId: tr.toStateId,
        });
        if (tr.toStateId === STATE_MACHINE_EXIT_STATE_ID) {
          applyExitTransition(activeStateId, fromStateNode?.clipId ?? null, activeStateTimeMs, fromLoop);
          break;
        }
        events.push({ type: 'state-exit', stateId: activeStateId, timeMs: activeStateTimeMs });
        activeStateId = tr.toStateId;
        activeStateTimeMs = 0;
        events.push({ type: 'state-enter', stateId: activeStateId, timeMs: 0 });
        const nextNode = prepared.statesById.get(activeStateId);
        const nextTiming = resolveStateClockDefinition(nextNode, clipMap, warnings);
        clock = advanceStateClock(0, 0, nextNode, nextTiming.durationMs, nextTiming.isLoop);
      } else {
        const destNode =
          tr.toStateId === STATE_MACHINE_EXIT_STATE_ID
            ? undefined
            : prepared.statesById.get(tr.toStateId);
        const destTiming = resolveStateClockDefinition(destNode, clipMap, warnings);
        activeTransition = {
          transitionId: tr.id,
          fromStateId: activeStateId,
          fromClipId: fromStateNode?.clipId ?? null,
          fromStateTimeMs: activeStateTimeMs,
          fromStateLoop: fromLoop,
          toStateId: tr.toStateId,
          toClipId: destNode?.clipId ?? null,
          toStateTimeMs: 0,
          toStateLoop: destTiming.isLoop,
          elapsedMs: 0,
          durationMs: tr.durationMs,
          easing: tr.easing ?? 'ease-in-out',
          interruptionPolicy: tr.interruptionPolicy ?? 'none',
          alpha: 0,
        };
        break;
      }
    }
  }

  return {
    nextState: {
      machineId: machine.id,
      activeStateId,
      activeStateTimeMs,
      exited,
      exitBehaviorApplied,
      exitHeldClipId,
      exitHeldTimeMs,
      exitHeldLoop,
      exitHeldStateId,
      exitHeldParameters,
      activeTransition,
      parameters: nextParams,
      ...layerWeightState,
      pendingTriggers: EMPTY_PENDING_TRIGGER_IDS,
      tickCount: state.tickCount + 1,
      recoveryWarnings: warnings,
    },
    events,
    recoveryWarnings: warnings,
  };
}
