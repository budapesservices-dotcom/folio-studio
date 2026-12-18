import type { AnimationStateMachine } from '../../core/document/types';
import type { StateMachineRuntimeState } from './stateMachine';
import {
  createStateMachineRuntimeState,
} from './stateMachine';
import {
  createCharacterPhysicsState,
  type CharacterAabbCollider,
  type CharacterPhysicsConfig,
  type CharacterPhysicsState,
  type CharacterRootMotionDelta,
} from './characterPhysics';
import {
  DEFAULT_CHARACTER_INPUT_MAPPING,
  type CharacterInputMapping,
  type CharacterInputSnapshot,
} from './characterInput';
import {
  applyCharacterControllerOutputToStateMachine,
  stepCharacterControllerRuntime,
  type CharacterControllerRuntimeResult,
} from './characterControllerRuntime';
import {
  createBrowserCharacterInputDeviceBridge,
  type CharacterInputDeviceBridge,
} from './characterInputBrowser';

interface KeyboardEventTargetLike {
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
}

interface GamepadSourceLike {
  getGamepads(): ArrayLike<{
    readonly id: string;
    readonly axes: ArrayLike<number>;
    readonly buttons: ArrayLike<{ readonly pressed: boolean; readonly value: number }>;
  } | null>;
}

export interface BrowserCharacterControllerOptions {
  readonly keyboardTarget: KeyboardEventTargetLike;
  readonly gamepadSource: GamepadSourceLike;
  readonly machine: AnimationStateMachine;
  readonly colliders: readonly CharacterAabbCollider[];
  readonly inputMapping?: CharacterInputMapping;
  readonly physicsConfig?: Partial<CharacterPhysicsConfig>;
  readonly initialPhysicsState?: CharacterPhysicsState;
  readonly initialStateMachineState?: StateMachineRuntimeState;
}

export interface BrowserCharacterControllerSnapshot {
  readonly physicsState: CharacterPhysicsState;
  readonly stateMachineState: StateMachineRuntimeState;
  readonly lastInput: CharacterInputSnapshot;
  readonly lastControllerResult: CharacterControllerRuntimeResult | null;
}

export interface BrowserCharacterControllerRuntime {
  /** Polls current device input, simulates one fixed-step frame, and updates the State Machine. */
  step(deltaSeconds: number, rootMotion?: CharacterRootMotionDelta): BrowserCharacterControllerSnapshot;
  /** Resets physics and state-machine runtime data, preserving the authored machine and mapping. */
  reset(): BrowserCharacterControllerSnapshot;
  /** Returns the most recently committed runtime snapshot without stepping the simulation. */
  getSnapshot(): BrowserCharacterControllerSnapshot;
  /** Disposes keyboard listeners and releases all held input state. */
  dispose(): void;
}

/**
 * Browser-facing Character Controller lifecycle that composes live keyboard/gamepad
 * input, deterministic 2D physics and permanent-ID State Machine parameter updates.
 * Collider geometry and authored state-machine mappings remain owned by the caller.
 */
export function createBrowserCharacterControllerRuntime(
  options: BrowserCharacterControllerOptions,
): BrowserCharacterControllerRuntime {
  const devices: CharacterInputDeviceBridge = createBrowserCharacterInputDeviceBridge(
    options.keyboardTarget,
    options.gamepadSource,
  );
  const mapping = options.inputMapping ?? DEFAULT_CHARACTER_INPUT_MAPPING;
  let physicsState = options.initialPhysicsState ?? createCharacterPhysicsState();
  let machineState = options.initialStateMachineState
    ?? createStateMachineRuntimeState(options.machine);
  let previousInputDown: CharacterControllerRuntimeResult['input']['down'] | undefined;
  let lastInput: CharacterInputSnapshot = { keysDown: [], gamepads: [] };
  let lastControllerResult: CharacterControllerRuntimeResult | null = null;
  let disposed = false;

  const snapshot = (): BrowserCharacterControllerSnapshot => ({
    physicsState,
    stateMachineState: machineState,
    lastInput,
    lastControllerResult,
  });

  return {
    step(deltaSeconds, rootMotion = { x: 0, y: 0 }) {
      if (disposed) return snapshot();
      lastInput = devices.readSnapshot();
      const controller = stepCharacterControllerRuntime(
        physicsState,
        previousInputDown,
        lastInput,
        options.colliders,
        deltaSeconds,
        mapping,
        options.physicsConfig,
        rootMotion,
      );
      previousInputDown = controller.input.down;
      physicsState = controller.physics.state;
      const applied = applyCharacterControllerOutputToStateMachine(
        options.machine,
        machineState,
        controller,
      );
      machineState = applied.state;
      lastControllerResult = controller;
      return snapshot();
    },
    reset() {
      physicsState = createCharacterPhysicsState(options.initialPhysicsState);
      machineState = createStateMachineRuntimeState(options.machine);
      previousInputDown = undefined;
      lastInput = { keysDown: [], gamepads: [] };
      lastControllerResult = null;
      return snapshot();
    },
    getSnapshot: snapshot,
    dispose() {
      if (disposed) return;
      disposed = true;
      devices.dispose();
      previousInputDown = undefined;
      lastInput = { keysDown: [], gamepads: [] };
    },
  };
}
