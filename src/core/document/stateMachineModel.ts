import {
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationStateMachine,
  type AnimationStateNode,
  type AnimationBlend1D,
  type AnimationBlend2D,
  type StateConditionOperator,
  type StateExitBehavior,
  type StateMachineParameter,
  type StatePlaybackMode,
  type StateBlendMode,
  type StateTransition,
  type StateTransitionCondition,
  type StateTransitionInterruptionPolicy,
  type StateMachineIkConstraint,
  type StateMachineAimConstraint,
  type StateMachineFollowConstraint,
  type StateMachineLayerConfig,
} from './types';
import { isAnimationEasing } from './validation/animation';

export const STATE_MACHINE_NUMBER_EPSILON = 1e-6;
export const MAX_TRANSITIONS_PER_TICK = 4;
export const RESERVED_STATE_MACHINE_STATE_IDS = new Set<string>([
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  '__entry__',
]);

export const STATE_MACHINE_LIMITS = Object.freeze({
  MAX_MACHINES_PER_PROJECT: 64,
  MAX_MACHINES_PER_OWNER: 16,
  MAX_PARAMETERS_PER_MACHINE: 64,
  MAX_STATES_PER_MACHINE: 64,
  MAX_BLEND_1D_ENTRIES: 16,
  MAX_BLEND_2D_ENTRIES: 16,
  MAX_TRANSITIONS_PER_MACHINE: 256,
  MAX_CONDITIONS_PER_TRANSITION: 16,
  MAX_IK_CONSTRAINTS_PER_MACHINE: 16,
  MAX_IK_CHAIN_LENGTH: 256,
  MAX_AIM_CONSTRAINTS_PER_MACHINE: 16,
  MAX_FOLLOW_CONSTRAINTS_PER_MACHINE: 16,
  MAX_LAYER_MASK_RIGS: 16,
  MAX_LAYER_MASK_BONES_PER_RIG: 1024,
  MAX_ID_LENGTH: 128,
  MAX_NAME_LENGTH: 128,
  MAX_PARAM_NAME_LENGTH: 64,
  MIN_SPEED: 0.1,
  MAX_SPEED: 4.0,
  MIN_PRIORITY: -1000,
  MAX_PRIORITY: 1000,
  MIN_DURATION_MS: 0,
  MAX_DURATION_MS: 10000,
});

export const STATE_BLEND_MODES = new Set<StateBlendMode>(['override', 'additive']);

export const STATE_PLAYBACK_MODES = new Set<StatePlaybackMode>([
  'clip-default',
  'loop',
  'once',
  'hold',
]);

export const STATE_EXIT_BEHAVIORS = new Set<StateExitBehavior>([
  'hold-last-pose',
  'reset-to-rest',
  'restart-entry',
]);

export const STATE_TRANSITION_INTERRUPTION_POLICIES = new Set<StateTransitionInterruptionPolicy>([
  'none',
  'source-only',
  'destination-only',
  'any',
]);

export const BOOLEAN_CONDITION_OPERATORS = new Set<StateConditionOperator>(['isTrue', 'isFalse']);
export const NUMBER_CONDITION_OPERATORS = new Set<StateConditionOperator>([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
]);
export const TRIGGER_CONDITION_OPERATORS = new Set<StateConditionOperator>(['fired']);

function fitRecoveredBlendEntries(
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
  const fitted = entries.map((entry) => ({
    ...entry,
    threshold: Math.min(upper, Math.max(lower, entry.threshold)),
  }));
  if (fitted.every((entry, index) => index === 0 || entry.threshold > fitted[index - 1].threshold)) {
    return fitted;
  }
  const redistributed = entries.map((entry, index) => {
    const progress = index / (entries.length - 1);
    return {
      ...entry,
      threshold: lower * (1 - progress) + upper * progress,
    };
  });
  return redistributed.every((entry, index) =>
    Number.isFinite(entry.threshold) &&
    (index === 0 || entry.threshold > redistributed[index - 1].threshold)
  ) ? redistributed : null;
}

export interface StateMachineRecoveryNotice {
  severity: 'info' | 'warning';
  code:
    | 'state-machine-dropped-malformed'
    | 'state-machine-clip-unbound'
    | 'state-machine-default-repaired'
    | 'state-machine-transition-dropped'
    | 'state-machine-disabled-duplicate-enabled'
    | 'state-machine-page-normalized';
  scope: 'page' | 'component';
  ownerId: string;
  machineId?: string;
  message: string;
}

export interface StateMachineRecoveryReport {
  recovered: boolean;
  droppedMachineCount: number;
  unboundClipStateCount: number;
  repairedDefaultStateCount: number;
  droppedTransitionCount: number;
  disabledDuplicateMachineCount: number;
  notices: StateMachineRecoveryNotice[];
}

export function createEmptyStateMachineRecoveryReport(): StateMachineRecoveryReport {
  return {
    recovered: false,
    droppedMachineCount: 0,
    unboundClipStateCount: 0,
    repairedDefaultStateCount: 0,
    droppedTransitionCount: 0,
    disabledDuplicateMachineCount: 0,
    notices: [],
  };
}

/**
 * Pure helper: unbinds a deleted `AnimationClip.id` (`clipId: null`) across all state machines
 * in the same owner scope. Preserves object references when nothing changes.
 */
export function unbindDeletedClipFromStateMachines(
  stateMachines: readonly AnimationStateMachine[] | undefined,
  deletedClipId: string,
  now: string,
): AnimationStateMachine[] | undefined {
  if (!stateMachines || stateMachines.length === 0) return stateMachines ? [] : undefined;
  let anyChanged = false;
  const next = stateMachines.map((machine) => {
    let machineChanged = false;
    const nextStates = machine.states.map((state) => {
      const filteredEntries = state.blend1D?.entries.filter((entry) => entry.clipId !== deletedClipId);
      const filteredEntries2D = state.blend2D?.entries.filter((entry) => entry.clipId !== deletedClipId);
      const blendChanged = Boolean(state.blend1D && filteredEntries && filteredEntries.length !== state.blend1D.entries.length);
      const blend2DChanged = Boolean(state.blend2D && filteredEntries2D && filteredEntries2D.length !== state.blend2D.entries.length);
      const clipChanged = state.clipId === deletedClipId;
      if (!blendChanged && !blend2DChanged && !clipChanged) return state;
      machineChanged = true;
      if (state.blend1D && filteredEntries && filteredEntries.length >= 2) {
        return { ...state, clipId: null, blend1D: { ...state.blend1D, entries: filteredEntries } };
      }
      if (state.blend1D && blendChanged) {
        return { ...state, clipId: filteredEntries?.[0]?.clipId ?? null, blend1D: undefined };
      }
      if (state.blend2D && filteredEntries2D && filteredEntries2D.length >= 3) {
        return { ...state, clipId: null, blend2D: { ...state.blend2D, entries: filteredEntries2D } };
      }
      if (state.blend2D && blend2DChanged) {
        const { blend2D: _blend2D, ...rest } = state;
        return { ...rest, clipId: filteredEntries2D?.[0]?.clipId ?? null };
      }
      return { ...state, clipId: null };
    });
    if (!machineChanged) return machine;
    anyChanged = true;
    return {
      ...machine,
      states: nextStates,
      updatedAt: now,
    };
  });
  return anyChanged ? next : (stateMachines as AnimationStateMachine[]);
}

/**
 * Pure helper: unbinds any `state.clipId` whose ID is not in `validClipIds`.
 * Preserves object references when all clip references remain valid.
 */
export function cleanupStateMachinesForClips(
  stateMachines: readonly AnimationStateMachine[] | undefined,
  validClips: readonly AnimationClip[] | undefined,
  now: string,
): AnimationStateMachine[] | undefined {
  if (!stateMachines || stateMachines.length === 0) return undefined;
  const validClipIds = new Set((validClips ?? []).map((clip) => clip.id));
  let anyChanged = false;
  const next = stateMachines.map((machine) => {
    let machineChanged = false;
    const nextStates = machine.states.map((state) => {
      const filteredEntries = state.blend1D?.entries.filter((entry) => validClipIds.has(entry.clipId));
      const filteredEntries2D = state.blend2D?.entries.filter((entry) => validClipIds.has(entry.clipId));
      const blendChanged = Boolean(state.blend1D && filteredEntries && filteredEntries.length !== state.blend1D.entries.length);
      const blend2DChanged = Boolean(state.blend2D && filteredEntries2D && filteredEntries2D.length !== state.blend2D.entries.length);
      const clipChanged = state.clipId !== null && !validClipIds.has(state.clipId);
      if (!blendChanged && !blend2DChanged && !clipChanged) return state;
      machineChanged = true;
      if (state.blend1D && filteredEntries && filteredEntries.length >= 2) {
        return { ...state, clipId: null, blend1D: { ...state.blend1D, entries: filteredEntries } };
      }
      if (state.blend1D && blendChanged) {
        return { ...state, clipId: filteredEntries?.[0]?.clipId ?? null, blend1D: undefined };
      }
      if (state.blend2D && filteredEntries2D && filteredEntries2D.length >= 3) {
        return { ...state, clipId: null, blend2D: { ...state.blend2D, entries: filteredEntries2D } };
      }
      if (state.blend2D && blend2DChanged) {
        const { blend2D: _blend2D, ...rest } = state;
        return { ...rest, clipId: filteredEntries2D?.[0]?.clipId ?? null };
      }
      return { ...state, clipId: null };
    });
    if (!machineChanged) return machine;
    anyChanged = true;
    return {
      ...machine,
      states: nextStates,
      updatedAt: now,
    };
  });
  return anyChanged ? next : (stateMachines as AnimationStateMachine[]);
}

/**
 * Prunes Animation Layer Bone Mask references after a document rig or bone changes.
 * An empty mask remains an explicit mask (no rig influence), never an implicit "all bones" mask.
 * When pageId is supplied, only Page-scoped machines owned by that Page are touched.
 */
export function cleanupStateMachinesForRigReferences(
  stateMachines: readonly AnimationStateMachine[] | undefined,
  validRigs: readonly { id: string; bones: readonly { id: string }[] }[] | undefined,
  now: string,
  pageId?: string,
): AnimationStateMachine[] | undefined {
  if (!stateMachines || stateMachines.length === 0) return stateMachines ? [] : undefined;
  const validBonesByRigId = new Map(
    (validRigs ?? []).map((rig) => [rig.id, new Set(rig.bones.map((bone) => bone.id))] as const),
  );
  let anyChanged = false;
  const next = stateMachines.map((machine) => {
    if ((pageId !== undefined && machine.pageId !== pageId) || !machine.layer?.boneMask) return machine;
    const nextMask: Record<string, string[]> = {};
    let maskChanged = false;
    for (const [rigId, boneIds] of Object.entries(machine.layer.boneMask)) {
      const validBoneIds = validBonesByRigId.get(rigId);
      if (!validBoneIds) {
        maskChanged = true;
        continue;
      }
      const filteredBoneIds = boneIds.filter((boneId) => validBoneIds.has(boneId));
      if (filteredBoneIds.length !== boneIds.length) maskChanged = true;
      nextMask[rigId] = filteredBoneIds;
    }
    if (!maskChanged) return machine;
    anyChanged = true;
    return {
      ...machine,
      layer: { ...machine.layer, boneMask: nextMask },
      updatedAt: now,
    };
  });
  return anyChanged ? next : (stateMachines as AnimationStateMachine[]);
}

/**
 * Normalizes component-master state machines so every machine carries `pageId: 'component-master'`.
 */
export function normalizeStateMachinesForComponentMaster(
  stateMachines: readonly AnimationStateMachine[] | undefined,
): AnimationStateMachine[] | undefined {
  if (!stateMachines || stateMachines.length === 0) return undefined;
  let changed = false;
  const normalized = stateMachines.map((machine) => {
    if (machine.pageId === 'component-master') return machine;
    changed = true;
    return { ...machine, pageId: 'component-master' };
  });
  return changed ? normalized : (stateMachines as AnimationStateMachine[]);
}

/**
 * Stabilizes `updatedAt` timestamps on state machines whose structural payload did not change
 * compared to `previousMachines`, avoiding noisy diffs on component sync.
 */
export function stabilizeStateMachineTimestamps(
  nextMachines: readonly AnimationStateMachine[] | undefined,
  previousMachines: readonly AnimationStateMachine[] | undefined,
  timestamp: string,
): AnimationStateMachine[] | undefined {
  if (!nextMachines || nextMachines.length === 0) return undefined;
  if (!previousMachines || previousMachines.length === 0) return nextMachines as AnimationStateMachine[];
  const prevById = new Map(previousMachines.map((machine) => [machine.id, machine]));
  let stabilized = false;
  const result = nextMachines.map((machine) => {
    if (machine.updatedAt !== timestamp) return machine;
    const prev = prevById.get(machine.id);
    if (!prev) return machine;
    const candidate = { ...machine, updatedAt: prev.updatedAt };
    if (JSON.stringify(candidate) === JSON.stringify(prev)) {
      stabilized = true;
      return prev;
    }
    return machine;
  });
  return stabilized ? result : (nextMachines as AnimationStateMachine[]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyBoundedString(value: unknown, maxLen: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLen;
}

function isConditionCompatibleWithParam(
  condition: Record<string, unknown>,
  param: StateMachineParameter,
): boolean {
  const op = condition.op;
  if (typeof op !== 'string') return false;
  if (param.type === 'boolean') {
    return BOOLEAN_CONDITION_OPERATORS.has(op as StateConditionOperator);
  }
  if (param.type === 'trigger') {
    return TRIGGER_CONDITION_OPERATORS.has(op as StateConditionOperator);
  }
  return (
    NUMBER_CONDITION_OPERATORS.has(op as StateConditionOperator) &&
    typeof condition.value === 'number' &&
    Number.isFinite(condition.value)
  );
}

function recoverStateMachineList(
  rawList: unknown,
  scope: 'page' | 'component',
  ownerId: string,
  validPageIds: Set<string>,
  validClipIdsByPage: Map<string, Set<string>>,
  now: string,
  report: StateMachineRecoveryReport,
): { list: AnimationStateMachine[] | undefined; changed: boolean } {
  if (rawList === undefined) return { list: undefined, changed: false };
  if (!Array.isArray(rawList)) {
    report.recovered = true;
    report.droppedMachineCount += 1;
    report.notices.push({
      severity: 'warning',
      code: 'state-machine-dropped-malformed',
      scope,
      ownerId,
      message: `Dropped malformed non-array stateMachines container in ${scope} "${ownerId}".`,
    });
    return { list: undefined, changed: true };
  }
  if (rawList.length === 0) {
    return { list: undefined, changed: true };
  }

  let changed = false;
  const candidateMachines = rawList.slice(0, STATE_MACHINE_LIMITS.MAX_MACHINES_PER_OWNER);
  if (candidateMachines.length !== rawList.length) {
    changed = true;
    report.recovered = true;
    report.droppedMachineCount += rawList.length - candidateMachines.length;
    report.notices.push({
      severity: 'warning',
      code: 'state-machine-dropped-malformed',
      scope,
      ownerId,
      message: `Dropped ${rawList.length - candidateMachines.length} excess state machine entries in ${scope} "${ownerId}".`,
    });
  }
  const seenMachineIds = new Set<string>();
  const enabledOwnerLayerModes = new Map<string, boolean>();
  const recoveredMachines: AnimationStateMachine[] = [];

  for (const rawMachine of candidateMachines) {
    if (!isRecord(rawMachine)) {
      changed = true;
      report.recovered = true;
      report.droppedMachineCount += 1;
      report.notices.push({
        severity: 'warning',
        code: 'state-machine-dropped-malformed',
        scope,
        ownerId,
        message: `Dropped non-object state machine entry in ${scope} "${ownerId}".`,
      });
      continue;
    }

    const machineId = isNonEmptyBoundedString(rawMachine.id, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
      ? rawMachine.id
      : null;
    if (!machineId || seenMachineIds.has(machineId)) {
      changed = true;
      report.recovered = true;
      report.droppedMachineCount += 1;
      report.notices.push({
        severity: 'warning',
        code: 'state-machine-dropped-malformed',
        scope,
        ownerId,
        machineId: machineId ?? undefined,
        message: `Dropped state machine with missing or duplicate id in ${scope} "${ownerId}".`,
      });
      continue;
    }

    let pageId = typeof rawMachine.pageId === 'string' ? rawMachine.pageId : '';
    let machineMutated = false;
    let recoveredLayer: StateMachineLayerConfig | undefined;
    if (rawMachine.layer !== undefined) {
      const layer = isRecord(rawMachine.layer) ? rawMachine.layer : {};
      const nextLayer: StateMachineLayerConfig = {};
      if (rawMachine.layer !== layer) {
        machineMutated = true;
        report.recovered = true;
      }
      if (layer.weight !== undefined) {
        if (typeof layer.weight === 'number' && Number.isFinite(layer.weight)) {
          nextLayer.weight = Math.min(1, Math.max(0, layer.weight));
          if (nextLayer.weight !== layer.weight) {
            machineMutated = true;
            report.recovered = true;
          }
        } else {
          machineMutated = true;
          report.recovered = true;
        }
      }
      if (layer.priority !== undefined) {
        if (typeof layer.priority === 'number' && Number.isSafeInteger(layer.priority)) {
          nextLayer.priority = Math.min(STATE_MACHINE_LIMITS.MAX_PRIORITY, Math.max(STATE_MACHINE_LIMITS.MIN_PRIORITY, layer.priority));
          if (nextLayer.priority !== layer.priority) {
            machineMutated = true;
            report.recovered = true;
          }
        } else {
          machineMutated = true;
          report.recovered = true;
        }
      }
      if (layer.blendMode === 'override' || layer.blendMode === 'additive') {
        nextLayer.blendMode = layer.blendMode;
      } else if (layer.blendMode !== undefined) {
        machineMutated = true;
        report.recovered = true;
      }
      if (layer.weightParameterId !== undefined) {
        if (isNonEmptyBoundedString(layer.weightParameterId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)) {
          nextLayer.weightParameterId = layer.weightParameterId;
        } else {
          machineMutated = true;
          report.recovered = true;
        }
      }
      if (layer.weightTransitionMs !== undefined) {
        if (typeof layer.weightTransitionMs === 'number' && Number.isSafeInteger(layer.weightTransitionMs)) {
          nextLayer.weightTransitionMs = Math.max(0, Math.min(STATE_MACHINE_LIMITS.MAX_DURATION_MS, layer.weightTransitionMs));
          if (nextLayer.weightTransitionMs !== layer.weightTransitionMs) {
            machineMutated = true;
            report.recovered = true;
          }
        } else {
          machineMutated = true;
          report.recovered = true;
        }
      }
      if (isAnimationEasing(layer.weightEasing)) {
        nextLayer.weightEasing = layer.weightEasing;
      } else if (layer.weightEasing !== undefined) {
        machineMutated = true;
        report.recovered = true;
      }
      if (layer.boneMask !== undefined) {
        if (isRecord(layer.boneMask)) {
          const masks: Record<string, string[]> = {};
          const rigEntries = Object.entries(layer.boneMask).slice(0, STATE_MACHINE_LIMITS.MAX_LAYER_MASK_RIGS);
          if (rigEntries.length !== Object.keys(layer.boneMask).length) {
            machineMutated = true;
            report.recovered = true;
          }
          for (const [rigId, rawBoneIds] of rigEntries) {
            if (!isNonEmptyBoundedString(rigId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) || !Array.isArray(rawBoneIds)) {
              machineMutated = true;
              report.recovered = true;
              continue;
            }
            const ids = new Set<string>();
            for (const boneId of rawBoneIds.slice(0, STATE_MACHINE_LIMITS.MAX_LAYER_MASK_BONES_PER_RIG)) {
              if (!isNonEmptyBoundedString(boneId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) || ids.has(boneId)) {
                machineMutated = true;
                report.recovered = true;
                continue;
              }
              ids.add(boneId);
            }
            if (rawBoneIds.length > STATE_MACHINE_LIMITS.MAX_LAYER_MASK_BONES_PER_RIG) {
              machineMutated = true;
              report.recovered = true;
            }
            masks[rigId] = [...ids];
          }
          nextLayer.boneMask = masks;
        } else {
          machineMutated = true;
          report.recovered = true;
        }
      }
      recoveredLayer = nextLayer;
    }
    if (rawMachine.schemaVersion !== STATE_MACHINE_SCHEMA_VERSION) {
      machineMutated = true;
      report.recovered = true;
    }
    if (!isNonEmptyBoundedString(rawMachine.name, STATE_MACHINE_LIMITS.MAX_NAME_LENGTH)) {
      machineMutated = true;
      report.recovered = true;
    }
    if (typeof rawMachine.enabled !== 'boolean') {
      machineMutated = true;
      report.recovered = true;
    }
    if (typeof rawMachine.createdAt !== 'string' || rawMachine.createdAt.length === 0) {
      machineMutated = true;
      report.recovered = true;
    }
    if (typeof rawMachine.updatedAt !== 'string' || rawMachine.updatedAt.length === 0) {
      machineMutated = true;
      report.recovered = true;
    }
    if (
      rawMachine.exitBehavior !== undefined &&
      !(typeof rawMachine.exitBehavior === 'string' &&
        STATE_EXIT_BEHAVIORS.has(rawMachine.exitBehavior as StateExitBehavior))
    ) {
      machineMutated = true;
      report.recovered = true;
    }
    if (scope === 'component') {
      if (pageId !== 'component-master') {
        pageId = 'component-master';
        machineMutated = true;
        report.recovered = true;
        report.notices.push({
          severity: 'info',
          code: 'state-machine-page-normalized',
          scope,
          ownerId,
          machineId,
          message: `Normalized component state machine "${machineId}" pageId to "component-master".`,
        });
      }
    } else if (!validPageIds.has(pageId)) {
      changed = true;
      report.recovered = true;
      report.droppedMachineCount += 1;
      report.notices.push({
        severity: 'warning',
        code: 'state-machine-dropped-malformed',
        scope,
        ownerId,
        machineId,
        message: `Dropped state machine "${machineId}" referencing missing page "${pageId}".`,
      });
      continue;
    }

    const allRawStates = Array.isArray(rawMachine.states) ? rawMachine.states : [];
    const rawStates = allRawStates.slice(0, STATE_MACHINE_LIMITS.MAX_STATES_PER_MACHINE);
    if (rawStates.length !== allRawStates.length) {
      machineMutated = true;
      report.recovered = true;
    }
    const validClipIds = validClipIdsByPage.get(pageId) ?? new Set<string>();
    const seenStateIds = new Set<string>();
    const recoveredStates: AnimationStateNode[] = [];

    for (const rawState of rawStates) {
      if (!isRecord(rawState)) {
        machineMutated = true;
        report.recovered = true;
        continue;
      }
      const stateId = isNonEmptyBoundedString(rawState.id, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
        ? rawState.id
        : null;
      if (!stateId || RESERVED_STATE_MACHINE_STATE_IDS.has(stateId) || seenStateIds.has(stateId)) {
        machineMutated = true;
        report.recovered = true;
        continue;
      }
      seenStateIds.add(stateId);
      const stateName = isNonEmptyBoundedString(rawState.name, STATE_MACHINE_LIMITS.MAX_NAME_LENGTH)
        ? rawState.name
        : stateId;
      if (stateName !== rawState.name) {
        machineMutated = true;
        report.recovered = true;
      }

      let clipId: string | null = null;
      if (typeof rawState.clipId === 'string') {
        if (validClipIds.has(rawState.clipId)) {
          clipId = rawState.clipId;
        } else {
          clipId = null;
          machineMutated = true;
          report.recovered = true;
          report.unboundClipStateCount += 1;
          report.notices.push({
            severity: 'warning',
            code: 'state-machine-clip-unbound',
            scope,
            ownerId,
            machineId,
            message: `Unbound missing clip "${rawState.clipId}" on state "${stateId}" in state machine "${machineId}".`,
          });
        }
      } else if (rawState.clipId !== null && rawState.clipId !== undefined) {
        clipId = null;
        machineMutated = true;
        report.recovered = true;
      }

      const nextState: AnimationStateNode = {
        id: stateId,
        name: stateName,
        clipId,
      };
      if (rawState.blend1D !== undefined) {
        const rawBlend = rawState.blend1D;
        const rawBlendEntries = isRecord(rawBlend) && Array.isArray(rawBlend.entries)
          ? rawBlend.entries as unknown[]
          : [];
        const blendParameterId =
          isRecord(rawBlend) &&
          isNonEmptyBoundedString(rawBlend.parameterId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
            ? rawBlend.parameterId
            : null;
        const consideredEntries = rawBlendEntries.slice(0, STATE_MACHINE_LIMITS.MAX_BLEND_1D_ENTRIES);
        const blendEntries: AnimationBlend1D['entries'] = [];
        const entryIds = new Set<string>();
        const entryClipIds = new Set<string>();
        const entryThresholds = new Set<number>();
        let droppedBlendEntry = rawBlendEntries.length > consideredEntries.length;
        for (const rawEntry of consideredEntries) {
          if (
            !isRecord(rawEntry) ||
            !isNonEmptyBoundedString(rawEntry.id, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ||
            !isNonEmptyBoundedString(rawEntry.clipId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ||
            !validClipIds.has(rawEntry.clipId) ||
            typeof rawEntry.threshold !== 'number' ||
            !Number.isFinite(rawEntry.threshold) ||
            entryIds.has(rawEntry.id) ||
            entryClipIds.has(rawEntry.clipId) ||
            entryThresholds.has(rawEntry.threshold)
          ) {
            droppedBlendEntry = true;
            continue;
          }
          entryIds.add(rawEntry.id);
          entryClipIds.add(rawEntry.clipId);
          entryThresholds.add(rawEntry.threshold);
          blendEntries.push({
            id: rawEntry.id,
            clipId: rawEntry.clipId,
            threshold: rawEntry.threshold,
          });
        }
        blendEntries.sort((a, b) => a.threshold - b.threshold);
        const orderChanged = blendEntries.some((entry, index) => {
          const originalEntry = consideredEntries[index];
          return !isRecord(originalEntry) || originalEntry.id !== entry.id;
        });
        const canPreserveBlend =
          Boolean(blendParameterId) &&
          rawBlendEntries.length >= 2 &&
          blendEntries.length >= 2;
        if (
          !canPreserveBlend ||
          droppedBlendEntry ||
          blendEntries.length !== rawBlendEntries.length ||
          orderChanged
        ) {
          machineMutated = true;
          report.recovered = true;
        }

        if (canPreserveBlend && blendParameterId) {
          nextState.clipId = null;
          nextState.blend1D = {
            parameterId: blendParameterId,
            entries: blendEntries,
          };
        } else {
          // A partially malformed Blend still owns useful animation data.
          // Keep its first surviving clip rather than silently converting to Rest Pose.
          nextState.clipId = clipId ?? blendEntries[0]?.clipId ?? null;
        }
      }
      if (rawState.blend2D !== undefined) {
        const rawBlend2D = rawState.blend2D;
        const rawEntries = isRecord(rawBlend2D) && Array.isArray(rawBlend2D.entries) ? rawBlend2D.entries as unknown[] : [];
        const parameterXId = isRecord(rawBlend2D) && isNonEmptyBoundedString(rawBlend2D.parameterXId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? rawBlend2D.parameterXId : null;
        const parameterYId = isRecord(rawBlend2D) && isNonEmptyBoundedString(rawBlend2D.parameterYId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? rawBlend2D.parameterYId : null;
        const entries: AnimationBlend2D['entries'] = [];
        const entryIds = new Set<string>();
        const clipIds = new Set<string>();
        const coordinateKeys = new Set<string>();
        let dropped = rawEntries.length > STATE_MACHINE_LIMITS.MAX_BLEND_2D_ENTRIES;
        for (const rawEntry of rawEntries.slice(0, STATE_MACHINE_LIMITS.MAX_BLEND_2D_ENTRIES)) {
          if (
            !isRecord(rawEntry) ||
            !isNonEmptyBoundedString(rawEntry.id, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ||
            !isNonEmptyBoundedString(rawEntry.clipId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ||
            !validClipIds.has(rawEntry.clipId) ||
            typeof rawEntry.x !== 'number' || !Number.isFinite(rawEntry.x) ||
            typeof rawEntry.y !== 'number' || !Number.isFinite(rawEntry.y) ||
            entryIds.has(rawEntry.id) || clipIds.has(rawEntry.clipId) ||
            coordinateKeys.has(`${rawEntry.x}|${rawEntry.y}`)
          ) {
            dropped = true;
            continue;
          }
          entryIds.add(rawEntry.id);
          clipIds.add(rawEntry.clipId);
          coordinateKeys.add(`${rawEntry.x}|${rawEntry.y}`);
          entries.push({ id: rawEntry.id, clipId: rawEntry.clipId, x: rawEntry.x, y: rawEntry.y });
        }
        const canPreserveBlend2D = !nextState.blend1D &&
          Boolean(parameterXId && parameterYId && parameterXId !== parameterYId) &&
          entries.length >= 3 && rawEntries.length >= 3;
        if (!canPreserveBlend2D || dropped || entries.length !== rawEntries.length) {
          machineMutated = true;
          report.recovered = true;
        }
        if (canPreserveBlend2D && parameterXId && parameterYId) {
          nextState.clipId = null;
          nextState.blend2D = { parameterXId, parameterYId, entries };
        } else if (!nextState.blend1D) {
          nextState.clipId = clipId ?? entries[0]?.clipId ?? null;
        }
      }
      if (rawState.blendMode === 'override' || rawState.blendMode === 'additive') {
        nextState.blendMode = rawState.blendMode;
      } else if (rawState.blendMode !== undefined) {
        machineMutated = true;
        report.recovered = true;
      }
      if (typeof rawState.speed === 'number' && Number.isFinite(rawState.speed)) {
        const clampedSpeed = Math.min(
          STATE_MACHINE_LIMITS.MAX_SPEED,
          Math.max(STATE_MACHINE_LIMITS.MIN_SPEED, rawState.speed),
        );
        nextState.speed = clampedSpeed;
        if (clampedSpeed !== rawState.speed) {
          machineMutated = true;
          report.recovered = true;
        }
      } else if (rawState.speed !== undefined) {
        machineMutated = true;
        report.recovered = true;
      }
      if (
        typeof rawState.playbackMode === 'string' &&
        STATE_PLAYBACK_MODES.has(rawState.playbackMode as StatePlaybackMode)
      ) {
        nextState.playbackMode = rawState.playbackMode as StatePlaybackMode;
      } else if (rawState.playbackMode !== undefined) {
        machineMutated = true;
        report.recovered = true;
      }
      if (
        isRecord(rawState.editorPosition) &&
        typeof rawState.editorPosition.x === 'number' &&
        Number.isFinite(rawState.editorPosition.x) &&
        typeof rawState.editorPosition.y === 'number' &&
        Number.isFinite(rawState.editorPosition.y)
      ) {
        nextState.editorPosition = {
          x: rawState.editorPosition.x,
          y: rawState.editorPosition.y,
        };
      } else if (rawState.editorPosition !== undefined) {
        machineMutated = true;
        report.recovered = true;
      }
      recoveredStates.push(nextState);
    }

    if (recoveredStates.length === 0) {
      changed = true;
      report.recovered = true;
      report.droppedMachineCount += 1;
      report.notices.push({
        severity: 'warning',
        code: 'state-machine-dropped-malformed',
        scope,
        ownerId,
        machineId,
        message: `Dropped state machine "${machineId}" with no valid states.`,
      });
      continue;
    }

    let defaultStateId =
      typeof rawMachine.defaultStateId === 'string' ? rawMachine.defaultStateId : '';
    if (!seenStateIds.has(defaultStateId)) {
      defaultStateId = recoveredStates[0].id;
      machineMutated = true;
      report.recovered = true;
      report.repairedDefaultStateCount += 1;
      report.notices.push({
        severity: 'warning',
        code: 'state-machine-default-repaired',
        scope,
        ownerId,
        machineId,
        message: `Repaired invalid defaultStateId on state machine "${machineId}" to "${defaultStateId}".`,
      });
    }

    // Recover parameters
    const allRawParams = Array.isArray(rawMachine.parameters) ? rawMachine.parameters : [];
    const rawParams = allRawParams.slice(0, STATE_MACHINE_LIMITS.MAX_PARAMETERS_PER_MACHINE);
    if (rawParams.length !== allRawParams.length) {
      machineMutated = true;
      report.recovered = true;
    }
    if (!Array.isArray(rawMachine.parameters)) {
      machineMutated = true;
      report.recovered = true;
    }
    const seenParamIds = new Set<string>();
    const seenParamNames = new Set<string>();
    const paramById = new Map<string, StateMachineParameter>();
    const recoveredParams: StateMachineParameter[] = [];

    for (const rawParam of rawParams) {
      if (!isRecord(rawParam)) {
        machineMutated = true;
        report.recovered = true;
        continue;
      }
      const pId = isNonEmptyBoundedString(rawParam.id, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
        ? rawParam.id
        : null;
      const pName = isNonEmptyBoundedString(rawParam.name, STATE_MACHINE_LIMITS.MAX_PARAM_NAME_LENGTH)
        ? rawParam.name
        : null;
      if (!pId || !pName || seenParamIds.has(pId) || seenParamNames.has(pName)) {
        machineMutated = true;
        report.recovered = true;
        continue;
      }
      if (rawParam.type === 'boolean' && typeof rawParam.defaultValue === 'boolean') {
        const param: StateMachineParameter = {
          id: pId,
          name: pName,
          type: 'boolean',
          defaultValue: rawParam.defaultValue,
        };
        seenParamIds.add(pId);
        seenParamNames.add(pName);
        paramById.set(pId, param);
        recoveredParams.push(param);
      } else if (
        rawParam.type === 'number' &&
        typeof rawParam.defaultValue === 'number' &&
        Number.isFinite(rawParam.defaultValue)
      ) {
        const param: StateMachineParameter = {
          id: pId,
          name: pName,
          type: 'number',
          defaultValue: rawParam.defaultValue,
          ...(typeof rawParam.min === 'number' && Number.isFinite(rawParam.min) ? { min: rawParam.min } : {}),
          ...(typeof rawParam.max === 'number' && Number.isFinite(rawParam.max) ? { max: rawParam.max } : {}),
        };
        if (
          (rawParam.min !== undefined && (typeof rawParam.min !== 'number' || !Number.isFinite(rawParam.min))) ||
          (rawParam.max !== undefined && (typeof rawParam.max !== 'number' || !Number.isFinite(rawParam.max)))
        ) {
          machineMutated = true;
          report.recovered = true;
        }
        if (param.min !== undefined && param.max !== undefined && param.min > param.max) {
          delete param.min;
          delete param.max;
          machineMutated = true;
          report.recovered = true;
        }
        seenParamIds.add(pId);
        seenParamNames.add(pName);
        paramById.set(pId, param);
        recoveredParams.push(param);
      } else if (rawParam.type === 'trigger') {
        const param: StateMachineParameter = {
          id: pId,
          name: pName,
          type: 'trigger',
        };
        seenParamIds.add(pId);
        seenParamNames.add(pName);
        paramById.set(pId, param);
        recoveredParams.push(param);
      } else {
        machineMutated = true;
        report.recovered = true;
      }
    }

    if (recoveredLayer?.weightParameterId !== undefined) {
      const weightParameter = paramById.get(recoveredLayer.weightParameterId);
      if (!weightParameter || (weightParameter.type !== 'boolean' && weightParameter.type !== 'number')) {
        const repairedLayer = { ...recoveredLayer };
        delete repairedLayer.weightParameterId;
        recoveredLayer = repairedLayer;
        machineMutated = true;
        report.recovered = true;
      }
    }

    // Blend states must reference a recovered numeric parameter. If not, downgrade
    // deterministically to the first still-valid clip instead of losing the state.
    for (const recoveredState of recoveredStates) {
      if (!recoveredState.blend1D) continue;
      const blendParameter = paramById.get(recoveredState.blend1D.parameterId);
      if (blendParameter?.type !== 'number') {
        recoveredState.clipId = recoveredState.blend1D.entries[0]?.clipId ?? recoveredState.clipId;
        delete recoveredState.blend1D;
        machineMutated = true;
        report.recovered = true;
        continue;
      }
      const fittedEntries = fitRecoveredBlendEntries(
        recoveredState.blend1D.entries,
        blendParameter,
      );
      if (!fittedEntries) {
        recoveredState.clipId = recoveredState.blend1D.entries[0]?.clipId ?? recoveredState.clipId;
        delete recoveredState.blend1D;
        machineMutated = true;
        report.recovered = true;
        continue;
      }
      if (fittedEntries.some((entry, index) =>
        entry.threshold !== recoveredState.blend1D?.entries[index]?.threshold
      )) {
        recoveredState.blend1D = {
          ...recoveredState.blend1D,
          entries: fittedEntries,
        };
        machineMutated = true;
        report.recovered = true;
      }
    }

    for (const recoveredState of recoveredStates) {
      if (!recoveredState.blend2D) continue;
      const parameterX = paramById.get(recoveredState.blend2D.parameterXId);
      const parameterY = paramById.get(recoveredState.blend2D.parameterYId);
      if (parameterX?.type !== 'number' || parameterY?.type !== 'number' || parameterX.id === parameterY.id) {
        recoveredState.clipId = recoveredState.blend2D.entries[0]?.clipId ?? recoveredState.clipId;
        delete recoveredState.blend2D;
        machineMutated = true;
        report.recovered = true;
        continue;
      }
      const normalizedEntries: AnimationBlend2D['entries'] = [];
      const coordinateKeys = new Set<string>();
      let coordinatesChanged = false;
      for (const entry of recoveredState.blend2D.entries) {
        const x = Math.min(parameterX.max ?? Number.POSITIVE_INFINITY, Math.max(parameterX.min ?? Number.NEGATIVE_INFINITY, entry.x));
        const y = Math.min(parameterY.max ?? Number.POSITIVE_INFINITY, Math.max(parameterY.min ?? Number.NEGATIVE_INFINITY, entry.y));
        const key = `${x}|${y}`;
        if (coordinateKeys.has(key)) {
          machineMutated = true;
          report.recovered = true;
          continue;
        }
        coordinateKeys.add(key);
        normalizedEntries.push({ ...entry, x, y });
        if (x !== entry.x || y !== entry.y) {
          coordinatesChanged = true;
          machineMutated = true;
          report.recovered = true;
        }
      }
      if (normalizedEntries.length < 3) {
        recoveredState.clipId = normalizedEntries[0]?.clipId ?? recoveredState.blend2D.entries[0]?.clipId ?? recoveredState.clipId;
        delete recoveredState.blend2D;
        machineMutated = true;
        report.recovered = true;
      } else if (coordinatesChanged || normalizedEntries.length !== recoveredState.blend2D.entries.length) {
        recoveredState.blend2D = { ...recoveredState.blend2D, entries: normalizedEntries };
        machineMutated = true;
        report.recovered = true;
      }
    }

    // Recover procedural IK constraints. Broken parameter bindings are dropped without
    // discarding otherwise valid State Machine data or legacy clip/transition state.
    const recoveredIkConstraints: StateMachineIkConstraint[] = [];
    if (rawMachine.ikConstraints !== undefined) {
      if (!Array.isArray(rawMachine.ikConstraints)) {
        machineMutated = true;
        report.recovered = true;
      } else {
        const seenIkIds = new Set<string>();
        const consideredIk = rawMachine.ikConstraints.slice(0, STATE_MACHINE_LIMITS.MAX_IK_CONSTRAINTS_PER_MACHINE);
        if (consideredIk.length !== rawMachine.ikConstraints.length) {
          machineMutated = true;
          report.recovered = true;
        }
        for (const rawConstraint of consideredIk) {
          if (!isRecord(rawConstraint)) {
            machineMutated = true;
            report.recovered = true;
            continue;
          }
          const constraintId = isNonEmptyBoundedString(rawConstraint.id, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
            ? rawConstraint.id
            : null;
          const rigId = isNonEmptyBoundedString(rawConstraint.rigId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
            ? rawConstraint.rigId
            : null;
          const endEffectorBoneId = isNonEmptyBoundedString(rawConstraint.endEffectorBoneId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
            ? rawConstraint.endEffectorBoneId
            : null;
          const targetXParameterId = isNonEmptyBoundedString(rawConstraint.targetXParameterId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
            ? rawConstraint.targetXParameterId
            : null;
          const targetYParameterId = isNonEmptyBoundedString(rawConstraint.targetYParameterId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
            ? rawConstraint.targetYParameterId
            : null;
          const targetX = targetXParameterId ? paramById.get(targetXParameterId) : undefined;
          const targetY = targetYParameterId ? paramById.get(targetYParameterId) : undefined;
          if (
            !constraintId ||
            seenIkIds.has(constraintId) ||
            !rigId ||
            !endEffectorBoneId ||
            !targetXParameterId ||
            !targetYParameterId ||
            targetXParameterId === targetYParameterId ||
            targetX?.type !== 'number' ||
            targetY?.type !== 'number'
          ) {
            machineMutated = true;
            report.recovered = true;
            continue;
          }
          const constraintName = isNonEmptyBoundedString(rawConstraint.name, STATE_MACHINE_LIMITS.MAX_NAME_LENGTH)
            ? rawConstraint.name
            : `${endEffectorBoneId} IK`;
          const constraint: StateMachineIkConstraint = {
            id: constraintId,
            name: constraintName,
            rigId,
            endEffectorBoneId,
            targetXParameterId,
            targetYParameterId,
            enabled: typeof rawConstraint.enabled === 'boolean' ? rawConstraint.enabled : true,
          };
          if (constraintName !== rawConstraint.name || rawConstraint.enabled === undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          if (typeof rawConstraint.chainLength === 'number' && Number.isSafeInteger(rawConstraint.chainLength) && rawConstraint.chainLength >= 1) {
            constraint.chainLength = Math.min(STATE_MACHINE_LIMITS.MAX_IK_CHAIN_LENGTH, rawConstraint.chainLength);
            if (constraint.chainLength !== rawConstraint.chainLength) {
              machineMutated = true;
              report.recovered = true;
            }
          } else if (rawConstraint.chainLength !== undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          if (typeof rawConstraint.maxIterations === 'number' && Number.isSafeInteger(rawConstraint.maxIterations)) {
            constraint.maxIterations = Math.max(1, Math.min(128, rawConstraint.maxIterations));
            if (constraint.maxIterations !== rawConstraint.maxIterations) {
              machineMutated = true;
              report.recovered = true;
            }
          } else if (rawConstraint.maxIterations !== undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          if (typeof rawConstraint.tolerancePx === 'number' && Number.isFinite(rawConstraint.tolerancePx) && rawConstraint.tolerancePx > 0) {
            constraint.tolerancePx = Math.min(10000, Math.max(0.0001, rawConstraint.tolerancePx));
            if (constraint.tolerancePx !== rawConstraint.tolerancePx) {
              machineMutated = true;
              report.recovered = true;
            }
          } else if (rawConstraint.tolerancePx !== undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          if (typeof rawConstraint.damping === 'number' && Number.isFinite(rawConstraint.damping)) {
            constraint.damping = Math.min(1, Math.max(0.05, rawConstraint.damping));
            if (constraint.damping !== rawConstraint.damping) {
              machineMutated = true;
              report.recovered = true;
            }
          } else if (rawConstraint.damping !== undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          if (typeof rawConstraint.weight === 'number' && Number.isFinite(rawConstraint.weight)) {
            constraint.weight = Math.min(1, Math.max(0, rawConstraint.weight));
            if (constraint.weight !== rawConstraint.weight) {
              machineMutated = true;
              report.recovered = true;
            }
          } else if (rawConstraint.weight !== undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          seenIkIds.add(constraintId);
          recoveredIkConstraints.push(constraint);
        }
      }
    }

    // Recover Aim constraints. Invalid references are isolated to the affected constraint.
    const recoveredAimConstraints: StateMachineAimConstraint[] = [];
    if (rawMachine.aimConstraints !== undefined) {
      if (!Array.isArray(rawMachine.aimConstraints)) {
        machineMutated = true; report.recovered = true;
      } else {
        const seenIds = new Set<string>();
        const candidates = rawMachine.aimConstraints.slice(0, STATE_MACHINE_LIMITS.MAX_AIM_CONSTRAINTS_PER_MACHINE);
        if (candidates.length !== rawMachine.aimConstraints.length) { machineMutated = true; report.recovered = true; }
        for (const raw of candidates) {
          if (!isRecord(raw)) { machineMutated = true; report.recovered = true; continue; }
          const id = isNonEmptyBoundedString(raw.id, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? raw.id : null;
          const rigId = isNonEmptyBoundedString(raw.rigId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? raw.rigId : null;
          const boneId = isNonEmptyBoundedString(raw.boneId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? raw.boneId : null;
          const xId = isNonEmptyBoundedString(raw.targetXParameterId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? raw.targetXParameterId : null;
          const yId = isNonEmptyBoundedString(raw.targetYParameterId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? raw.targetYParameterId : null;
          if (!id || seenIds.has(id) || !rigId || !boneId || !xId || !yId || xId === yId ||
              paramById.get(xId)?.type !== 'number' || paramById.get(yId)?.type !== 'number') {
            machineMutated = true; report.recovered = true; continue;
          }
          const name = isNonEmptyBoundedString(raw.name, STATE_MACHINE_LIMITS.MAX_NAME_LENGTH) ? raw.name : `${boneId} Aim`;
          const constraint: StateMachineAimConstraint = {
            id, name, rigId, boneId, targetXParameterId: xId, targetYParameterId: yId,
            enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
          };
          if (name !== raw.name || raw.enabled === undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          if (typeof raw.offsetDeg === 'number' && Number.isFinite(raw.offsetDeg)) {
            constraint.offsetDeg = Math.max(-3600, Math.min(3600, raw.offsetDeg));
            if (constraint.offsetDeg !== raw.offsetDeg) {
              machineMutated = true;
              report.recovered = true;
            }
          } else if (raw.offsetDeg !== undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          if (typeof raw.weight === 'number' && Number.isFinite(raw.weight)) {
            constraint.weight = Math.max(0, Math.min(1, raw.weight));
            if (constraint.weight !== raw.weight) {
              machineMutated = true;
              report.recovered = true;
            }
          } else if (raw.weight !== undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          seenIds.add(id);
          recoveredAimConstraints.push(constraint);
        }
      }
    }

    // Recover Follow constraints using the native IK solver's numeric safety bounds.
    const recoveredFollowConstraints: StateMachineFollowConstraint[] = [];
    if (rawMachine.followConstraints !== undefined) {
      if (!Array.isArray(rawMachine.followConstraints)) {
        machineMutated = true; report.recovered = true;
      } else {
        const seenIds = new Set<string>();
        const candidates = rawMachine.followConstraints.slice(0, STATE_MACHINE_LIMITS.MAX_FOLLOW_CONSTRAINTS_PER_MACHINE);
        if (candidates.length !== rawMachine.followConstraints.length) { machineMutated = true; report.recovered = true; }
        for (const raw of candidates) {
          if (!isRecord(raw)) { machineMutated = true; report.recovered = true; continue; }
          const id = isNonEmptyBoundedString(raw.id, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? raw.id : null;
          const rigId = isNonEmptyBoundedString(raw.rigId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? raw.rigId : null;
          const boneId = isNonEmptyBoundedString(raw.boneId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? raw.boneId : null;
          const xId = isNonEmptyBoundedString(raw.targetXParameterId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? raw.targetXParameterId : null;
          const yId = isNonEmptyBoundedString(raw.targetYParameterId, STATE_MACHINE_LIMITS.MAX_ID_LENGTH) ? raw.targetYParameterId : null;
          if (!id || seenIds.has(id) || !rigId || !boneId || !xId || !yId || xId === yId ||
              paramById.get(xId)?.type !== 'number' || paramById.get(yId)?.type !== 'number') {
            machineMutated = true; report.recovered = true; continue;
          }
          const name = isNonEmptyBoundedString(raw.name, STATE_MACHINE_LIMITS.MAX_NAME_LENGTH) ? raw.name : `${boneId} Follow`;
          const constraint: StateMachineFollowConstraint = {
            id, name, rigId, boneId, targetXParameterId: xId, targetYParameterId: yId,
            enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
          };
          if (name !== raw.name || raw.enabled === undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          if (typeof raw.maxIterations === 'number' && Number.isSafeInteger(raw.maxIterations)) {
            constraint.maxIterations = Math.max(1, Math.min(128, raw.maxIterations));
            if (constraint.maxIterations !== raw.maxIterations) {
              machineMutated = true;
              report.recovered = true;
            }
          } else if (raw.maxIterations !== undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          if (typeof raw.tolerancePx === 'number' && Number.isFinite(raw.tolerancePx) && raw.tolerancePx > 0) {
            constraint.tolerancePx = Math.max(0.0001, Math.min(10000, raw.tolerancePx));
            if (constraint.tolerancePx !== raw.tolerancePx) {
              machineMutated = true;
              report.recovered = true;
            }
          } else if (raw.tolerancePx !== undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          if (typeof raw.damping === 'number' && Number.isFinite(raw.damping)) {
            constraint.damping = Math.max(0.05, Math.min(1, raw.damping));
            if (constraint.damping !== raw.damping) {
              machineMutated = true;
              report.recovered = true;
            }
          } else if (raw.damping !== undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          if (typeof raw.weight === 'number' && Number.isFinite(raw.weight)) {
            constraint.weight = Math.max(0, Math.min(1, raw.weight));
            if (constraint.weight !== raw.weight) {
              machineMutated = true;
              report.recovered = true;
            }
          } else if (raw.weight !== undefined) {
            machineMutated = true;
            report.recovered = true;
          }
          seenIds.add(id);
          recoveredFollowConstraints.push(constraint);
        }
      }
    }

    // Recover transitions
    const allRawTransitions = Array.isArray(rawMachine.transitions) ? rawMachine.transitions : [];
    const rawTransitions = allRawTransitions.slice(0, STATE_MACHINE_LIMITS.MAX_TRANSITIONS_PER_MACHINE);
    if (rawTransitions.length !== allRawTransitions.length) {
      machineMutated = true;
      report.recovered = true;
      report.droppedTransitionCount += allRawTransitions.length - rawTransitions.length;
    }
    if (!Array.isArray(rawMachine.transitions)) {
      machineMutated = true;
      report.recovered = true;
    }
    const seenTransitionIds = new Set<string>();
    const recoveredTransitions: StateTransition[] = [];

    for (const rawTr of rawTransitions) {
      if (!isRecord(rawTr)) {
        machineMutated = true;
        report.recovered = true;
        report.droppedTransitionCount += 1;
        continue;
      }
      const trId = isNonEmptyBoundedString(rawTr.id, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
        ? rawTr.id
        : null;
      const fromStateId = typeof rawTr.fromStateId === 'string' ? rawTr.fromStateId : '';
      const toStateId = typeof rawTr.toStateId === 'string' ? rawTr.toStateId : '';
      const fromValid = fromStateId === STATE_MACHINE_ANY_STATE_ID || seenStateIds.has(fromStateId);
      const toValid = toStateId === STATE_MACHINE_EXIT_STATE_ID || seenStateIds.has(toStateId);
      if (!trId || seenTransitionIds.has(trId) || !fromValid || !toValid) {
        machineMutated = true;
        report.recovered = true;
        report.droppedTransitionCount += 1;
        report.notices.push({
          severity: 'warning',
          code: 'state-machine-transition-dropped',
          scope,
          ownerId,
          machineId,
          message: `Dropped invalid transition "${trId ?? 'unknown'}" in state machine "${machineId}".`,
        });
        continue;
      }

      const allRawConds = Array.isArray(rawTr.conditions) ? rawTr.conditions : [];
      const rawConds = allRawConds.slice(0, STATE_MACHINE_LIMITS.MAX_CONDITIONS_PER_TRANSITION);
      const seenCondIds = new Set<string>();
      const validConds: StateTransitionCondition[] = [];
      let condDropped = rawTr.conditions !== undefined && !Array.isArray(rawTr.conditions);
      if (rawConds.length !== allRawConds.length) {
        condDropped = true;
        machineMutated = true;
        report.recovered = true;
      }
      if (rawTr.conditions === undefined) {
        machineMutated = true;
        report.recovered = true;
      }
      for (const rawCond of rawConds) {
        if (!isRecord(rawCond)) {
          condDropped = true;
          continue;
        }
        const condId = isNonEmptyBoundedString(rawCond.id, STATE_MACHINE_LIMITS.MAX_ID_LENGTH)
          ? rawCond.id
          : null;
        const paramId = typeof rawCond.parameterId === 'string' ? rawCond.parameterId : '';
        const param = paramById.get(paramId);
        if (!condId || seenCondIds.has(condId) || !param || !isConditionCompatibleWithParam(rawCond, param)) {
          condDropped = true;
          continue;
        }
        seenCondIds.add(condId);
        const cond: StateTransitionCondition = {
          id: condId,
          parameterId: paramId,
          op: rawCond.op as StateConditionOperator,
        };
        if (param.type === 'number' && typeof rawCond.value === 'number') {
          cond.value = rawCond.value;
        }
        validConds.push(cond);
      }

      const hasExitTime = typeof rawTr.hasExitTime === 'boolean' ? rawTr.hasExitTime : false;
      if (rawTr.hasExitTime !== hasExitTime) {
        machineMutated = true;
        report.recovered = true;
      }
      const isAnyUnconditional =
        fromStateId === STATE_MACHINE_ANY_STATE_ID && validConds.length === 0;
      const isRegularUnconditionalWithoutExit =
        fromStateId !== STATE_MACHINE_ANY_STATE_ID && validConds.length === 0 && !hasExitTime;

      if (condDropped || isAnyUnconditional || isRegularUnconditionalWithoutExit) {
        machineMutated = true;
        report.recovered = true;
        report.droppedTransitionCount += 1;
        report.notices.push({
          severity: 'warning',
          code: 'state-machine-transition-dropped',
          scope,
          ownerId,
          machineId,
          message: `Dropped malformed or unconditional transition "${trId}" in state machine "${machineId}".`,
        });
        continue;
      }

      const priority =
        typeof rawTr.priority === 'number' && Number.isSafeInteger(rawTr.priority)
          ? Math.min(STATE_MACHINE_LIMITS.MAX_PRIORITY, Math.max(STATE_MACHINE_LIMITS.MIN_PRIORITY, rawTr.priority))
          : 0;
      const durationMs =
        typeof rawTr.durationMs === 'number' && Number.isSafeInteger(rawTr.durationMs)
          ? Math.min(STATE_MACHINE_LIMITS.MAX_DURATION_MS, Math.max(STATE_MACHINE_LIMITS.MIN_DURATION_MS, rawTr.durationMs))
          : 0;
      if (rawTr.priority !== priority || rawTr.durationMs !== durationMs) {
        machineMutated = true;
        report.recovered = true;
      }

      const recoveredTr: StateTransition = {
        id: trId,
        fromStateId,
        toStateId,
        priority,
        hasExitTime,
        durationMs,
        conditions: validConds,
      };
      if (
        typeof rawTr.exitTimeNormalized === 'number' &&
        Number.isFinite(rawTr.exitTimeNormalized) &&
        rawTr.exitTimeNormalized >= 0 &&
        rawTr.exitTimeNormalized <= 1
      ) {
        recoveredTr.exitTimeNormalized = rawTr.exitTimeNormalized;
      } else if (rawTr.exitTimeNormalized !== undefined) {
        machineMutated = true;
        report.recovered = true;
      }
      if (isAnimationEasing(rawTr.easing)) {
        recoveredTr.easing = rawTr.easing;
      } else if (rawTr.easing !== undefined) {
        machineMutated = true;
        report.recovered = true;
      }
      if (
        typeof rawTr.interruptionPolicy === 'string' &&
        STATE_TRANSITION_INTERRUPTION_POLICIES.has(
          rawTr.interruptionPolicy as StateTransitionInterruptionPolicy,
        )
      ) {
        recoveredTr.interruptionPolicy = rawTr.interruptionPolicy as StateTransitionInterruptionPolicy;
      } else if (rawTr.interruptionPolicy !== undefined) {
        machineMutated = true;
        report.recovered = true;
      }
      if (typeof rawTr.canTransitionToSelf === 'boolean') {
        recoveredTr.canTransitionToSelf = rawTr.canTransitionToSelf;
      } else if (rawTr.canTransitionToSelf !== undefined) {
        machineMutated = true;
        report.recovered = true;
      }

      seenTransitionIds.add(trId);
      recoveredTransitions.push(recoveredTr);
    }

    let enabled = typeof rawMachine.enabled === 'boolean' ? rawMachine.enabled : false;
    const ownerKey = scope === 'component' ? `component:${ownerId}` : `page:${pageId}`;
    if (enabled) {
      const alreadyEnabled = enabledOwnerLayerModes.has(ownerKey);
      const priorMachinesAreLayers = enabledOwnerLayerModes.get(ownerKey) === true;
      if (alreadyEnabled && (!priorMachinesAreLayers || recoveredLayer === undefined)) {
        enabled = false;
        machineMutated = true;
        report.recovered = true;
        report.disabledDuplicateMachineCount += 1;
        report.notices.push({
          severity: 'warning',
          code: 'state-machine-disabled-duplicate-enabled',
          scope,
          ownerId,
          machineId,
          message: `Disabled duplicate enabled state machine "${machineId}" for ${ownerKey}; every concurrently enabled machine must be configured as an Animation Layer.`,
        });
      } else if (!alreadyEnabled) {
        enabledOwnerLayerModes.set(ownerKey, recoveredLayer !== undefined);
      }
    }

    seenMachineIds.add(machineId);

    if (!machineMutated) {
      recoveredMachines.push(rawMachine as unknown as AnimationStateMachine);
    } else {
      changed = true;
      const machineName = isNonEmptyBoundedString(rawMachine.name, STATE_MACHINE_LIMITS.MAX_NAME_LENGTH)
        ? rawMachine.name
        : machineId;
      const repairedMachine: AnimationStateMachine = {
        id: machineId,
        name: machineName,
        schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
        pageId,
        enabled,
        defaultStateId,
        parameters: recoveredParams,
        states: recoveredStates,
        transitions: recoveredTransitions,
        ...(recoveredLayer !== undefined ? { layer: recoveredLayer } : {}),
        ...(recoveredIkConstraints.length > 0 ? { ikConstraints: recoveredIkConstraints } : {}),
        ...(recoveredAimConstraints.length > 0 ? { aimConstraints: recoveredAimConstraints } : {}),
        ...(recoveredFollowConstraints.length > 0 ? { followConstraints: recoveredFollowConstraints } : {}),
        createdAt: typeof rawMachine.createdAt === 'string' && rawMachine.createdAt.length > 0
          ? rawMachine.createdAt
          : now,
        updatedAt: now,
      };
      if (
        typeof rawMachine.exitBehavior === 'string' &&
        STATE_EXIT_BEHAVIORS.has(rawMachine.exitBehavior as StateExitBehavior)
      ) {
        repairedMachine.exitBehavior = rawMachine.exitBehavior as StateExitBehavior;
      }
      recoveredMachines.push(repairedMachine);
    }
  }

  return {
    list: recoveredMachines.length > 0 ? recoveredMachines : undefined,
    changed,
  };
}

/**
 * Non-destructive recovery pass for `.flop` v2 project state machines during migration/import.
 * Preserves untouched projects with zero mutation when no `stateMachines` exist or all are clean.
 */
export function recoverLegacyStateMachinesOnRawProject(
  rawProject: unknown,
  options?: { now?: string },
): { project: unknown; report: StateMachineRecoveryReport } {
  const report = createEmptyStateMachineRecoveryReport();
  if (!isRecord(rawProject)) {
    return { project: rawProject, report };
  }

  const now = options?.now ?? new Date().toISOString();
  const pages = Array.isArray(rawProject.pages) ? rawProject.pages : [];
  const validPageIds = new Set<string>();
  for (const page of pages) {
    if (isRecord(page) && typeof page.id === 'string' && page.id.trim().length > 0) {
      validPageIds.add(page.id);
    }
  }

  const pageClipIdsByPage = new Map<string, Set<string>>();
  if (Array.isArray(rawProject.animations)) {
    for (const clip of rawProject.animations) {
      if (isRecord(clip) && typeof clip.id === 'string' && typeof clip.pageId === 'string') {
        let bucket = pageClipIdsByPage.get(clip.pageId);
        if (!bucket) {
          bucket = new Set<string>();
          pageClipIdsByPage.set(clip.pageId, bucket);
        }
        bucket.add(clip.id);
      }
    }
  }

  let projectChanged = false;
  let nextStateMachines = rawProject.stateMachines;
  if (rawProject.stateMachines !== undefined) {
    const recovered = recoverStateMachineList(
      rawProject.stateMachines,
      'page',
      'project',
      validPageIds,
      pageClipIdsByPage,
      now,
      report,
    );
    if (recovered.changed) {
      projectChanged = true;
      nextStateMachines = recovered.list;
    }
  }

  let nextComponents = rawProject.components;
  if (Array.isArray(rawProject.components)) {
    let anyComponentChanged = false;
    const mappedComponents = rawProject.components.map((rawComp) => {
      if (!isRecord(rawComp) || rawComp.stateMachines === undefined) return rawComp;
      const compId = typeof rawComp.id === 'string' ? rawComp.id : 'unknown';
      const compClipIds = new Set<string>();
      if (Array.isArray(rawComp.animations)) {
        for (const clip of rawComp.animations) {
          if (isRecord(clip) && typeof clip.id === 'string') {
            compClipIds.add(clip.id);
          }
        }
      }
      const compClipMap = new Map<string, Set<string>>([['component-master', compClipIds]]);
      const recovered = recoverStateMachineList(
        rawComp.stateMachines,
        'component',
        compId,
        new Set(['component-master']),
        compClipMap,
        now,
        report,
      );
      if (!recovered.changed) return rawComp;
      anyComponentChanged = true;
      const clonedComp: Record<string, unknown> = { ...rawComp };
      if (recovered.list && recovered.list.length > 0) {
        clonedComp.stateMachines = recovered.list;
      } else {
        delete clonedComp.stateMachines;
      }
      return clonedComp;
    });
    if (anyComponentChanged) {
      projectChanged = true;
      nextComponents = mappedComponents;
    }
  }

  if (!projectChanged) {
    return { project: rawProject, report };
  }

  const nextProject: Record<string, unknown> = { ...rawProject };
  if (nextStateMachines !== undefined) {
    nextProject.stateMachines = nextStateMachines;
  } else {
    delete nextProject.stateMachines;
  }
  if (nextComponents !== rawProject.components) {
    nextProject.components = nextComponents;
  }
  return { project: nextProject, report };
}
