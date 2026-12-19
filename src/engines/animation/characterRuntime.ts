import type {
  AnimationClip,
  AnimationStateMachine,
  FolioDocument,
  DocumentRigPoseInput,
  StateMachineCharacterPhysicsConfig,
} from '../../core/document/types';
import {
  mapCharacterInputToStateMachine,
  sampleCharacterInput,
  type CharacterInputBindings,
  type CharacterInputSnapshot,
  type GamepadSnapshot,
} from './inputMapping';
import { sampleCharacterRootMotionDelta } from './rootMotionSampling';
import {
  collectCharacterPhysicsWorld,
  createCharacterPhysicsState,
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS,
  getCharacterPhysicsRootAnchorOffset,
  stepCharacterPhysics,
  type CharacterPhysicsConfig,
  type CharacterPhysicsState,
  type CharacterPhysicsStepResult,
  type CharacterPhysicsWorldPosition,
} from '../physics';
import {
  evaluateStateMachineOnDocument,
  type EvaluateStateMachineDocumentOptions,
  type StateMachineDocumentEvaluationResult,
} from './stateMachineEvaluator';
import type { StateMachineRuntimeState } from './stateMachine';

export interface CharacterRuntimeInputFrame {
  readonly keyboardCodes: ReadonlySet<string>;
  readonly gamepads: readonly GamepadSnapshot[];
}

export interface CharacterRuntimePlaybackState {
  readonly machineId: string;
  /** Stable page/component scope identity; prevents transient state leaking across instances. */
  readonly instancePath?: string;
  readonly rigId?: string;
  readonly baseRootAnchor?: { readonly x: number; readonly y: number };
  readonly physicsState?: CharacterPhysicsState;
  readonly previousInput: CharacterInputSnapshot;
  readonly previousColliderPositionsById: Readonly<Record<string, CharacterPhysicsWorldPosition>>;
}

export interface CharacterRuntimePlaybackStepOptions {
  readonly document: FolioDocument;
  readonly clips: readonly AnimationClip[];
  readonly machine: AnimationStateMachine;
  readonly runtimeState: StateMachineRuntimeState;
  readonly deltaMs: number;
  readonly inputFrame?: CharacterRuntimeInputFrame;
  readonly previousState?: CharacterRuntimePlaybackState | null;
  /** Stable page/component scope path used to validate ownership of previousState. */
  readonly instancePath?: string;
  readonly queuedParameters?: Readonly<Record<string, boolean | number>>;
  readonly queuedTriggers?: readonly string[];
  /** Pure pose/secondary-motion inputs consumed by the single State Machine evaluation below. */
  readonly evaluationOptions?: Omit<EvaluateStateMachineDocumentOptions, 'consumedRootMotionRigId'>;
}

export interface CharacterRuntimePlaybackStepResult {
  /** Physics-updated document passed into the authoritative State Machine evaluation. */
  readonly document: FolioDocument;
  /** Exactly one State Machine + rig evaluation for this character frame. */
  readonly evaluation: StateMachineDocumentEvaluationResult;
  readonly nextState: CharacterRuntimePlaybackState | null;
  readonly stepInputs?: {
    readonly parameters?: Readonly<Record<string, boolean | number>>;
    readonly triggers?: readonly string[];
  };
  readonly consumedRootMotionRigId?: string;
  readonly physicsResult?: CharacterPhysicsStepResult;
  readonly inputSnapshot?: CharacterInputSnapshot;
}

const EMPTY_INPUT: CharacterInputSnapshot = Object.freeze({
  moveX: 0,
  moveY: 0,
  lookX: 0,
  lookY: 0,
  jump: false,
  run: false,
  crouch: false,
  dash: false,
  attack: false,
  interact: false,
});
const EMPTY_FRAME: CharacterRuntimeInputFrame = {
  keyboardCodes: new Set<string>(),
  gamepads: [],
};

function normalizeKeyboardCode(raw: string): string | null {
  const key = raw.trim().toLowerCase();
  if (!key) return null;
  if (/^key[a-z]$/.test(key)) return `Key${key.slice(3).toUpperCase()}`;
  if (/^digit[0-9]$/.test(key)) return `Digit${key.slice(5)}`;
  if (/^f([1-9]|1[0-2])$/.test(key)) return key.toUpperCase();
  if (key.length === 1 && /^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (key.length === 1 && /^[0-9]$/.test(key)) return `Digit${key}`;
  const aliases: Readonly<Record<string, string>> = {
    space: 'Space',
    ' ': 'Space',
    arrowleft: 'ArrowLeft',
    arrowright: 'ArrowRight',
    arrowup: 'ArrowUp',
    arrowdown: 'ArrowDown',
    shift: 'ShiftLeft',
    ctrl: 'ControlLeft',
    control: 'ControlLeft',
    alt: 'AltLeft',
    enter: 'Enter',
    escape: 'Escape',
    tab: 'Tab',
    backspace: 'Backspace',
    delete: 'Delete',
  };
  return aliases[key] ?? (key.length > 0 ? raw.trim() : null);
}

function parseKeyboardBindings(value: string | undefined, sign?: -1 | 1) {
  return (value ?? '')
    .split(',')
    .map((entry) => normalizeKeyboardCode(entry))
    .filter((code): code is string => Boolean(code))
    .map((code) => ({
      device: 'keyboard' as const,
      code,
      ...(sign === undefined ? {} : { value: sign }),
    }));
}

function createLegacyPhysicsBindings(
  config: StateMachineCharacterPhysicsConfig,
): CharacterInputBindings {
  const keys = {
    ...DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS,
    ...(config.keyBindings ?? {}),
  };
  return {
    moveX: [
      ...parseKeyboardBindings(keys.left, -1),
      ...parseKeyboardBindings(keys.right, 1),
    ],
    run: parseKeyboardBindings(keys.run),
    jump: parseKeyboardBindings(keys.jump),
    crouch: parseKeyboardBindings(keys.crouch),
    attack: parseKeyboardBindings(keys.attack),
    dash: parseKeyboardBindings(keys.dash),
  };
}

function resolvePhysicsRig(
  document: FolioDocument,
  machine: AnimationStateMachine,
  settings: StateMachineCharacterPhysicsConfig,
) {
  const rigs = document.rigs ?? [];
  if (settings.rigId) return rigs.find((rig) => rig.id === settings.rigId) ?? null;
  if (rigs.length === 1) return rigs[0];
  const constrainedRigIds = Array.from(new Set(
    (machine.aimConstraints ?? [])
      .map((constraint) => constraint.rigId)
      .filter((id): id is string => Boolean(id)),
  ));
  if (constrainedRigIds.length === 1) {
    return rigs.find((rig) => rig.id === constrainedRigIds[0]) ?? null;
  }
  return null;
}

function buildPhysicsConfig(settings: StateMachineCharacterPhysicsConfig): CharacterPhysicsConfig {
  return {
    ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
    ...settings,
    body: {
      ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body,
      ...settings.body,
    },
  };
}

function mapPhysicsSignals(
  machine: AnimationStateMachine,
  physics: CharacterPhysicsStepResult,
): Record<string, boolean | number> {
  const values = physics.animation;
  const namedValues: Readonly<Record<string, boolean | number>> = {
    moveSpeed: values.moveSpeed,
    facing: values.facing,
    facingRight: values.facing > 0,
    isRunning: values.isRunning,
    grounded: values.grounded,
    isGrounded: values.grounded,
    isCrouching: values.isCrouching,
    isDashing: values.isDashing,
    isWallSliding: values.isWallSliding,
    velocityX: values.velocityX,
    velocityY: values.velocityY,
    isJumping: values.isJumping,
    isFalling: values.isFalling,
  };
  const byName = new Map(machine.parameters.map((parameter) => [parameter.name.trim().toLowerCase(), parameter]));
  const result: Record<string, boolean | number> = {};
  for (const [name, value] of Object.entries(namedValues)) {
    const parameter = byName.get(name.toLowerCase());
    if (!parameter) continue;
    if (parameter.type === 'boolean' && typeof value === 'boolean') {
      result[parameter.id] = value;
    } else if (parameter.type === 'number' && typeof value === 'number') {
      result[parameter.id] = value;
    }
  }
  return result;
}

function mapPhysicsTriggers(
  machine: AnimationStateMachine,
  physics: CharacterPhysicsStepResult,
): string[] {
  const byName = new Map(machine.parameters.map((parameter) => [parameter.name.trim().toLowerCase(), parameter]));
  const result: string[] = [];
  for (const name of physics.firedTriggers) {
    const parameter = byName.get(name.toLowerCase());
    if (parameter?.type === 'trigger') result.push(parameter.id);
  }
  return result;
}

/**
 * Pure live-playback adapter for one State Machine scope. It uses the same
 * Character Physics kernel and root-motion sampler as export, without starting a
 * second clock or accessing browser APIs.
 */
export function stepCharacterRuntimePlayback(
  options: CharacterRuntimePlaybackStepOptions,
): CharacterRuntimePlaybackStepResult {
  const {
    document,
    clips,
    machine,
    runtimeState,
    deltaMs,
    inputFrame = EMPTY_FRAME,
    queuedParameters = {},
    queuedTriggers = [],
  } = options;
  const physicsSettings = machine.characterPhysics?.enabled === true
    ? machine.characterPhysics
    : null;
  const inputEnabled = machine.input?.enabled === true;
  const runtimeEnabled = Boolean(physicsSettings || inputEnabled);
  if (!runtimeEnabled) {
    const stepInputs = Object.keys(queuedParameters).length > 0 || queuedTriggers.length > 0
      ? { parameters: queuedParameters, triggers: [...new Set(queuedTriggers)] }
      : undefined;
    const evaluation = evaluateStateMachineOnDocument(
      document,
      clips,
      machine,
      runtimeState,
      deltaMs,
      stepInputs,
      options.evaluationOptions,
    );
    return {
      document,
      evaluation,
      nextState: null,
      ...(stepInputs ? { stepInputs } : {}),
    };
  }

  const instancePath = options.instancePath?.trim() || undefined;
  const previousState = options.previousState?.machineId === machine.id &&
      (options.previousState.instancePath ?? undefined) === instancePath
    ? options.previousState
    : null;
  const legacyBindings = physicsSettings ? createLegacyPhysicsBindings(physicsSettings) : {};
  const explicitBindings = inputEnabled ? (machine.input?.bindings ?? {}) : {};
  const bindings: CharacterInputBindings = {
    ...legacyBindings,
    ...explicitBindings,
  };
  const inputSnapshot = sampleCharacterInput(
    bindings,
    inputFrame.keyboardCodes,
    inputFrame.gamepads,
  );
  const inputParameters = inputEnabled
    ? mapCharacterInputToStateMachine(
        machine,
        inputSnapshot,
        machine.input?.parameterMap ?? {},
        previousState?.previousInput ?? EMPTY_INPUT,
      )
    : { parameters: {}, triggers: [] as readonly string[] };

  let nextDocument = document;
  let nextRuntime: CharacterRuntimePlaybackState = {
    machineId: machine.id,
    ...(instancePath ? { instancePath } : {}),
    previousInput: inputSnapshot,
    previousColliderPositionsById: previousState?.previousColliderPositionsById ?? {},
  };
  let physicsResult: CharacterPhysicsStepResult | undefined;
  let consumedRootMotionRigId: string | undefined;

  if (physicsSettings) {
    const rig = resolvePhysicsRig(document, machine, physicsSettings);
    if (rig) {
      const sameRuntime = previousState?.rigId === rig.id && previousState.physicsState &&
        previousState.baseRootAnchor;
      const baseRootAnchor = sameRuntime
        ? previousState.baseRootAnchor!
        : { x: rig.rootAnchor.x, y: rig.rootAnchor.y };
      const physicsState = sameRuntime
        ? previousState.physicsState!
        : createCharacterPhysicsState({
            x: baseRootAnchor.x,
            y: baseRootAnchor.y + buildPhysicsConfig(physicsSettings).body.height / 2,
          });
      const world = collectCharacterPhysicsWorld(document, {
        previousPositionsById: sameRuntime ? previousState.previousColliderPositionsById : {},
        deltaMs,
      });
      const previousInput = previousState?.previousInput ?? EMPTY_INPUT;
      const rootMotionDelta = sampleCharacterRootMotionDelta(
        rig,
        clips,
        machine,
        runtimeState,
        deltaMs,
      );
      physicsResult = stepCharacterPhysics(
        physicsState,
        {
          moveX: inputSnapshot.moveX,
          run: inputSnapshot.run,
          crouch: inputSnapshot.crouch,
          jumpPressed: inputSnapshot.jump && !previousInput.jump,
          jumpHeld: inputSnapshot.jump,
          jumpReleased: !inputSnapshot.jump && previousInput.jump,
          attackPressed: inputSnapshot.attack && !previousInput.attack,
          dashPressed: inputSnapshot.dash && !previousInput.dash,
          rootMotionDelta,
        },
        world.colliders,
        buildPhysicsConfig(physicsSettings),
        deltaMs,
      );
      const rootOffset = getCharacterPhysicsRootAnchorOffset(physicsResult.state);
      const updatedRigs = (document.rigs ?? []).map((entry) => entry.id === rig.id
        ? {
            ...entry,
            rootAnchor: {
              ...entry.rootAnchor,
              x: baseRootAnchor.x + rootOffset.x,
              y: baseRootAnchor.y + rootOffset.y,
            },
          }
        : entry);
      nextDocument = { ...document, rigs: updatedRigs };
      nextRuntime = {
        machineId: machine.id,
        ...(instancePath ? { instancePath } : {}),
        rigId: rig.id,
        baseRootAnchor,
        physicsState: physicsResult.state,
        previousInput: inputSnapshot,
        previousColliderPositionsById: world.nextPositionsById,
      };
      consumedRootMotionRigId = rig.id;
    }
  }

  const physicsParameters = physicsResult ? mapPhysicsSignals(machine, physicsResult) : {};
  const parameters = {
    ...inputParameters.parameters,
    ...physicsParameters,
    ...queuedParameters,
  };
  const triggers = [
    ...inputParameters.triggers,
    ...(physicsResult ? mapPhysicsTriggers(machine, physicsResult) : []),
    ...queuedTriggers,
  ];
  const uniqueTriggers = [...new Set(triggers)];
  const stepInputs = {
    ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
    ...(uniqueTriggers.length > 0 ? { triggers: uniqueTriggers } : {}),
  };
  const evaluation = evaluateStateMachineOnDocument(
    nextDocument,
    clips,
    machine,
    runtimeState,
    deltaMs,
    stepInputs,
    {
      ...options.evaluationOptions,
      ...(consumedRootMotionRigId ? { consumedRootMotionRigId } : {}),
    },
  );
  return {
    document: nextDocument,
    evaluation,
    nextState: nextRuntime,
    stepInputs,
    ...(consumedRootMotionRigId ? { consumedRootMotionRigId } : {}),
    ...(physicsResult ? { physicsResult } : {}),
    inputSnapshot,
  };
}
