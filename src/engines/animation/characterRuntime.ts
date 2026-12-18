import type {
  AnimationClip,
  AnimationStateMachine,
  FolioDocument,
  type AnimationStateNode,
} from '../../core/document/types';
import {
  sampleCharacterInput,
  mapCharacterInputToStateMachine,
  type CharacterInputBindings,
  type CharacterInputParameterMap,
  type CharacterInputSnapshot,
  type GamepadSnapshot,
} from './inputMapping';
import {
  createCharacterPhysicsState,
  stepCharacterController,
  type CharacterCollider,
  type CharacterControllerConfig,
  type CharacterControllerEvents,
  type CharacterControllerInput,
  type CharacterPhysicsState,
} from './characterPhysics';
import {
  createSecondaryMotionRuntimeState,
  type SecondaryMotionRuntimeState,
  type SecondaryMotionStepOptions,
} from './secondaryMotion';
import {
  evaluateStateMachineOnDocument,
  type EvaluateStateMachineDocumentOptions,
  type StateMachineDocumentEvaluationResult,
} from './stateMachineEvaluator';
import {
  createStateMachineRuntimeState,
  resolveStateEffectiveLoop,
  STATE_MACHINE_SNAPSHOT_SOURCE_ID,
  type StateMachineRuntimeState,
} from './stateMachine';
import { evaluateBoneTrackAtTime } from './boneAnimation';
import { evaluateEasing } from './easing';
import { resolveBlend2DWeights } from './blendSpace2D';

export type CharacterPhysicsParameter =
  | 'moveX'
  | 'moveY'
  | 'horizontalSpeed'
  | 'verticalSpeed'
  | 'grounded'
  | 'isGrounded'
  | 'isFalling'
  | 'isJumping'
  | 'isCrouching'
  | 'isRunning'
  | 'facingRight';

export type CharacterPhysicsEvent = keyof CharacterControllerEvents;

export interface CharacterRuntimeState {
  readonly physics: CharacterPhysicsState;
  readonly previousInput: CharacterInputSnapshot;
  readonly secondaryMotionStatesByRigId: Readonly<Record<string, SecondaryMotionRuntimeState>>;
}

export interface CharacterRuntimeStepInput {
  readonly dtMs: number;
  readonly keyboardCodes: ReadonlySet<string>;
  readonly gamepads?: readonly GamepadSnapshot[];
  readonly colliders: readonly CharacterCollider[];
  readonly rootMotionVelocityX?: number;
  readonly rootMotionVelocityY?: number;
}

export interface CharacterRuntimeOptions {
  readonly inputBindings: CharacterInputBindings;
  /** Maps sampled actions to existing State Machine parameter IDs. */
  readonly actionParameterMap?: CharacterInputParameterMap;
  /** Maps deterministic physics outputs to existing Number/Boolean parameter IDs. */
  readonly physicsParameterMap?: Readonly<Partial<Record<CharacterPhysicsParameter, string>>>;
  /** Maps jump/landing/collision events to existing Trigger parameter IDs. */
  readonly physicsEventParameterMap?: Readonly<Partial<Record<CharacterPhysicsEvent, string>>>;
  readonly controllerConfig?: Partial<CharacterControllerConfig>;
  /** Rig whose root-bone translation tracks are consumed as automatic world movement. */
  readonly rootMotionRigId?: string;
  readonly stateMachineOptions?: Omit<
    EvaluateStateMachineDocumentOptions,
    'secondaryMotionStatesByRigId' | 'secondaryMotionOptions'
  > & {
    readonly secondaryMotionOptions?: SecondaryMotionStepOptions;
  };
}

export interface CharacterRuntimeStepResult extends StateMachineDocumentEvaluationResult {
  readonly nextCharacterState: CharacterRuntimeState;
  readonly inputSnapshot: CharacterInputSnapshot;
  readonly physicsEvents: CharacterControllerEvents;
  readonly physicsParameters: Readonly<Record<string, boolean | number>>;
}


interface RootMotionPoint {
  readonly x: number;
  readonly y: number;
}

interface WeightedRootClip {
  readonly clip: AnimationClip;
  readonly weight: number;
}

function readClipRootPoint(
  clip: AnimationClip | undefined,
  rigId: string,
  rootBoneId: string,
  timeMs: number,
): RootMotionPoint {
  if (!clip?.boneTracks?.length) return { x: 0, y: 0 };
  const track = clip.boneTracks.find((candidate) =>
    candidate.rigId === rigId && candidate.boneId === rootBoneId,
  );
  if (!track) return { x: 0, y: 0 };
  const pose = evaluateBoneTrackAtTime(track, Math.max(0, Math.min(clip.durationMs, timeMs)));
  return {
    x: typeof pose?.translateX === 'number' && Number.isFinite(pose.translateX) ? pose.translateX : 0,
    y: typeof pose?.translateY === 'number' && Number.isFinite(pose.translateY) ? pose.translateY : 0,
  };
}

function resolveStateRootClips(
  stateNode: AnimationStateNode | undefined,
  machine: AnimationStateMachine,
  clipsById: ReadonlyMap<string, AnimationClip>,
  parameters: Readonly<Record<string, boolean | number>>,
): WeightedRootClip[] {
  if (!stateNode) return [];
  if (stateNode.blend2D) {
    const entries = stateNode.blend2D.entries.filter((entry) => clipsById.has(entry.clipId));
    return resolveBlend2DWeights(stateNode.blend2D, machine.parameters, parameters, entries)
      .map(({ entry, weight }) => {
        const clip = clipsById.get(entry.clipId);
        return clip ? { clip, weight } : null;
      })
      .filter((entry): entry is WeightedRootClip => entry !== null);
  }
  if (stateNode.blend1D) {
    const blend = stateNode.blend1D;
    const parameter = machine.parameters.find((candidate) =>
      candidate.id === blend.parameterId && candidate.type === 'number',
    );
    const raw = parameters[blend.parameterId];
    const value = typeof raw === 'number' && Number.isFinite(raw)
      ? raw
      : parameter && parameter.type === 'number' ? parameter.defaultValue : blend.entries[0]?.threshold ?? 0;
    const entries = blend.entries
      .filter((entry) => clipsById.has(entry.clipId))
      .sort((a, b) => a.threshold - b.threshold);
    if (entries.length === 0) return [];
    if (entries.length === 1 || value <= entries[0].threshold) {
      const clip = clipsById.get(entries[0].clipId);
      return clip ? [{ clip, weight: 1 }] : [];
    }
    const last = entries[entries.length - 1];
    if (value >= last.threshold) {
      const clip = clipsById.get(last.clipId);
      return clip ? [{ clip, weight: 1 }] : [];
    }
    for (let index = 0; index < entries.length - 1; index += 1) {
      const lower = entries[index];
      const upper = entries[index + 1];
      if (value < lower.threshold || value > upper.threshold) continue;
      const span = upper.threshold - lower.threshold;
      const alpha = span > 0 ? (value - lower.threshold) / span : 0;
      const lowerClip = clipsById.get(lower.clipId);
      const upperClip = clipsById.get(upper.clipId);
      const result: WeightedRootClip[] = [];
      if (lowerClip && alpha < 1) result.push({ clip: lowerClip, weight: 1 - alpha });
      if (upperClip && alpha > 0) result.push({ clip: upperClip, weight: alpha });
      return result;
    }
    return [];
  }
  const clip = stateNode.clipId ? clipsById.get(stateNode.clipId) : undefined;
  return clip ? [{ clip, weight: 1 }] : [];
}

function sampleStateRootPoint(
  stateNode: AnimationStateNode | undefined,
  timeMs: number,
  isLoop: boolean,
  machine: AnimationStateMachine,
  clipsById: ReadonlyMap<string, AnimationClip>,
  rigId: string,
  rootBoneId: string,
  parameters: Readonly<Record<string, boolean | number>>,
): RootMotionPoint {
  const weightedClips = resolveStateRootClips(stateNode, machine, clipsById, parameters);
  if (weightedClips.length === 0) return { x: 0, y: 0 };
  let durationMs = 1;
  for (const entry of weightedClips) durationMs = Math.max(durationMs, entry.clip.durationMs);
  const safeTime = Math.max(0, Number.isFinite(timeMs) ? timeMs : 0);
  const cycles = isLoop ? Math.floor(safeTime / durationMs) : 0;
  const localTime = isLoop
    ? ((safeTime % durationMs) + durationMs) % durationMs
    : Math.min(durationMs, safeTime);
  const normalizedTime = isLoop
    ? localTime / durationMs
    : Math.min(1, localTime / durationMs);
  let totalWeight = 0;
  let x = 0;
  let y = 0;
  for (const entry of weightedClips) {
    const clipTime = normalizedTime * entry.clip.durationMs;
    const current = readClipRootPoint(entry.clip, rigId, rootBoneId, clipTime);
    const start = readClipRootPoint(entry.clip, rigId, rootBoneId, 0);
    const end = readClipRootPoint(entry.clip, rigId, rootBoneId, entry.clip.durationMs);
    x += (current.x + cycles * (end.x - start.x)) * entry.weight;
    y += (current.y + cycles * (end.y - start.y)) * entry.weight;
    totalWeight += entry.weight;
  }
  if (totalWeight <= 0) return { x: 0, y: 0 };
  return { x: x / totalWeight, y: y / totalWeight };
}

function resolveRootMotionLoop(
  stateNode: AnimationStateNode | undefined,
  clipsById: ReadonlyMap<string, AnimationClip>,
): boolean {
  if (!stateNode) return false;
  if (stateNode.playbackMode === 'loop') return true;
  if (stateNode.playbackMode === 'once' || stateNode.playbackMode === 'hold') return false;
  const entries = stateNode.blend1D?.entries ?? stateNode.blend2D?.entries;
  if (entries) return entries.every((entry) => Boolean(clipsById.get(entry.clipId)?.loop));
  return resolveStateEffectiveLoop(
    stateNode,
    stateNode.clipId ? clipsById.get(stateNode.clipId) : undefined,
  );
}

function sampleRuntimeRootPoint(
  machine: AnimationStateMachine,
  runtimeState: StateMachineRuntimeState,
  clipsById: ReadonlyMap<string, AnimationClip>,
  rigId: string,
  rootBoneId: string,
  offsetMs: number,
): RootMotionPoint {
  if (runtimeState.exited) return { x: 0, y: 0 };
  const transition = runtimeState.activeTransition;
  if (transition) {
    const fromNode = transition.fromStateId === STATE_MACHINE_SNAPSHOT_SOURCE_ID
      ? undefined
      : machine.states.find((state) => state.id === transition.fromStateId);
    const toNode = machine.states.find((state) => state.id === transition.toStateId);
    const fromSpeed = fromNode?.speed ?? 1;
    const toSpeed = toNode?.speed ?? 1;
    const elapsed = transition.elapsedMs + offsetMs;
    const alpha = transition.durationMs > 0
      ? evaluateEasing(transition.easing, Math.min(1, Math.max(0, elapsed / transition.durationMs)))
      : 1;
    const fromTime = transition.fromStateTimeMs + offsetMs * fromSpeed;
    const toTime = transition.toStateTimeMs + offsetMs * toSpeed;

    let fromPoint: RootMotionPoint;
    if (transition.fromFrozenPose) {
      const pose = transition.fromFrozenPose.bonePoses[rigId]?.[rootBoneId];
      fromPoint = { x: pose?.translateX ?? 0, y: pose?.translateY ?? 0 };
    } else {
      fromPoint = sampleStateRootPoint(
        fromNode,
        fromTime,
        transition.fromStateLoop,
        machine,
        clipsById,
        rigId,
        rootBoneId,
        runtimeState.parameters,
      );
    }
    const toPoint = sampleStateRootPoint(
      toNode,
      toTime,
      transition.toStateLoop,
      machine,
      clipsById,
      rigId,
      rootBoneId,
      runtimeState.parameters,
    );
    return {
      x: fromPoint.x + (toPoint.x - fromPoint.x) * alpha,
      y: fromPoint.y + (toPoint.y - fromPoint.y) * alpha,
    };
  }

  const stateNode = runtimeState.activeStateId
    ? machine.states.find((state) => state.id === runtimeState.activeStateId)
    : undefined;
  if (!stateNode) return { x: 0, y: 0 };
  const stateTime = runtimeState.activeStateTimeMs + offsetMs * (stateNode.speed ?? 1);
  return sampleStateRootPoint(
    stateNode,
    stateTime,
    resolveRootMotionLoop(stateNode, clipsById),
    machine,
    clipsById,
    rigId,
    rootBoneId,
    runtimeState.parameters,
  );
}

/**
 * Derives root-motion velocity from the active state's root-bone translation tracks.
 * Blend 1D/2D states and active cross-fades are sampled in their normalized timeline.
 */
export function evaluateCharacterRootMotionVelocity(
  document: FolioDocument,
  clips: readonly AnimationClip[] | undefined,
  machine: AnimationStateMachine,
  runtimeState: StateMachineRuntimeState,
  rigId: string,
  dtMs: number,
): RootMotionPoint {
  if (!(dtMs > 0) || !Number.isFinite(dtMs)) return { x: 0, y: 0 };
  const rig = document.rigs?.find((candidate) => candidate.id === rigId);
  if (!rig) return { x: 0, y: 0 };
  const clipsById = new Map((clips ?? []).map((clip) => [clip.id, clip]));
  const start = sampleRuntimeRootPoint(machine, runtimeState, clipsById, rig.id, rig.rootBoneId, 0);
  const end = sampleRuntimeRootPoint(machine, runtimeState, clipsById, rig.id, rig.rootBoneId, dtMs);
  const radians = ((rig.rootAnchor.rotationDeg ?? 0) * Math.PI) / 180;
  const localX = (end.x - start.x) * (1000 / dtMs);
  const localY = (end.y - start.y) * (1000 / dtMs);
  return {
    x: localX * Math.cos(radians) - localY * Math.sin(radians),
    y: localX * Math.sin(radians) + localY * Math.cos(radians),
  };
}

/** Creates isolated physics and secondary-motion state for a character instance. */
export function createCharacterRuntimeState(
  body: Parameters<typeof createCharacterPhysicsState>[0],
  document?: Pick<FolioDocument, 'rigs'>,
): CharacterRuntimeState {
  const secondaryMotionStatesByRigId: Record<string, SecondaryMotionRuntimeState> = {};
  for (const rig of document?.rigs ?? []) {
    if (rig.bones.some((bone) => bone.capabilities?.elasticSpring === true)) {
      secondaryMotionStatesByRigId[rig.id] = createSecondaryMotionRuntimeState(rig.id);
    }
  }
  return {
    physics: createCharacterPhysicsState(body),
    previousInput: {
      moveX: 0, moveY: 0, lookX: 0, lookY: 0,
      jump: false, run: false, crouch: false, dash: false, attack: false, interact: false,
    },
    secondaryMotionStatesByRigId,
  };
}

function mapPhysicsParameters(
  machine: AnimationStateMachine,
  source: Readonly<Record<string, boolean | number>>,
  parameterMap: CharacterRuntimeOptions['physicsParameterMap'],
): Record<string, boolean | number> {
  const result: Record<string, boolean | number> = {};
  const parameterById = new Map(machine.parameters.map((parameter) => [parameter.id, parameter]));
  for (const key of Object.keys(parameterMap ?? {}) as CharacterPhysicsParameter[]) {
    const parameterId = parameterMap?.[key];
    if (!parameterId) continue;
    const parameter = parameterById.get(parameterId);
    const value = source[key];
    if (!parameter || value === undefined) continue;
    if (parameter.type === 'number' && typeof value === 'number') {
      const min = parameter.min ?? Number.NEGATIVE_INFINITY;
      const max = parameter.max ?? Number.POSITIVE_INFINITY;
      result[parameter.id] = Math.min(max, Math.max(min, value));
    } else if (parameter.type === 'boolean' && typeof value === 'boolean') {
      result[parameter.id] = value;
    }
  }
  return result;
}

function mapPhysicsEventTriggers(
  machine: AnimationStateMachine,
  events: CharacterControllerEvents,
  mapping: CharacterRuntimeOptions['physicsEventParameterMap'],
): string[] {
  const parameterById = new Map(machine.parameters.map((parameter) => [parameter.id, parameter]));
  const triggers: string[] = [];
  for (const event of Object.keys(mapping ?? {}) as CharacterPhysicsEvent[]) {
    const parameterId = mapping?.[event];
    if (!parameterId || events[event] !== true) continue;
    const parameter = parameterById.get(parameterId);
    if (parameter?.type === 'trigger') triggers.push(parameter.id);
  }
  return triggers;
}

/**
 * One authoritative page-character step:
 * keyboard/gamepad -> normalized actions -> fixed-step collision controller ->
 * State Machine parameters/triggers -> facial/spring pose layers -> one final FK pass.
 *
 * The caller owns device polling and feeds pressed KeyboardEvent.code values and
 * standard gamepad snapshots. Runtime data remains per character instance.
 */
export function stepCharacterRuntimeOnDocument(
  document: FolioDocument,
  clips: readonly AnimationClip[] | undefined,
  machine: AnimationStateMachine,
  previousMachineState: StateMachineRuntimeState,
  previousCharacterState: CharacterRuntimeState,
  input: CharacterRuntimeStepInput,
  options: CharacterRuntimeOptions,
): CharacterRuntimeStepResult {
  const inputSnapshot = sampleCharacterInput(
    options.inputBindings,
    input.keyboardCodes,
    input.gamepads ?? [],
  );

  const automaticRootMotion = options.rootMotionRigId
    ? evaluateCharacterRootMotionVelocity(
        document,
        clips,
        machine,
        previousMachineState,
        options.rootMotionRigId,
        input.dtMs,
      )
    : { x: 0, y: 0 };
  const physicsInput: CharacterControllerInput = {
    dtMs: input.dtMs,
    moveX: inputSnapshot.moveX,
    moveY: inputSnapshot.moveY,
    run: inputSnapshot.run,
    crouch: inputSnapshot.crouch,
    jumpPressed: inputSnapshot.jump && !previousCharacterState.previousInput.jump,
    rootMotionVelocityX: input.rootMotionVelocityX ?? automaticRootMotion.x,
    rootMotionVelocityY: input.rootMotionVelocityY ?? automaticRootMotion.y,
  };
  const physics = stepCharacterController(
    previousCharacterState.physics,
    physicsInput,
    input.colliders,
    options.controllerConfig,
  );

  const actionMapping = mapCharacterInputToStateMachine(
    machine,
    inputSnapshot,
    options.actionParameterMap ?? {},
    previousCharacterState.previousInput,
  );
  const physicsParameters = mapPhysicsParameters(
    machine,
    physics.parameters,
    options.physicsParameterMap,
  );
  const parameters = {
    ...actionMapping.parameters,
    ...physicsParameters,
  };
  const triggers = [
    ...actionMapping.triggers,
    ...mapPhysicsEventTriggers(machine, physics.events, options.physicsEventParameterMap),
  ];
  const stateMachineOptions = options.stateMachineOptions ?? {};
  const evaluation = evaluateStateMachineOnDocument(
    document,
    clips,
    machine,
    previousMachineState,
    input.dtMs,
    { parameters, triggers: [...new Set(triggers)] },
    {
      ...stateMachineOptions,
      secondaryMotionStatesByRigId: previousCharacterState.secondaryMotionStatesByRigId,
    },
  );

  return {
    ...evaluation,
    nextCharacterState: {
      physics: physics.state,
      previousInput: inputSnapshot,
      secondaryMotionStatesByRigId: evaluation.nextSecondaryMotionStatesByRigId ?? {},
    },
    inputSnapshot,
    physicsEvents: physics.events,
    physicsParameters: physics.parameters,
  };
}

/** Creates a valid, default State Machine runtime snapshot for new characters. */
export function createCharacterStateMachineRuntimeState(
  machine: AnimationStateMachine,
): StateMachineRuntimeState {
  return createStateMachineRuntimeState(machine);
}

/** Convenience type guard for mappings keyed by stable rig ID. */
export function hasCharacterRigPose(
  poses: Readonly<DocumentRigPoseInput>,
  rigId: string,
): boolean {
  return poses[rigId] !== undefined;
}
