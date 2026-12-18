import type { AnimationStateMachine, RigDefinition } from '../../core/document/types';
import {
  applyCharacterRootMotionToRig,
  createCharacterPhysicsRuntime,
  type CharacterPhysicsCollider,
  type CharacterPhysicsConfig,
  type CharacterPhysicsFrame,
  type CharacterPhysicsState,
} from './characterPhysics';
import {
  createDefaultCharacterInputMap,
  mapCharacterInputFrameToStateMachineInputs,
  resolveCharacterInputFrame,
  type CharacterGamepadSnapshot,
  type CharacterInputFrame,
  type CharacterInputMap,
  type CharacterStateMachineInputUpdate,
} from './characterInput';

export interface CharacterControllerRuntimeOptions {
  readonly rig: RigDefinition;
  readonly stateMachine: AnimationStateMachine;
  readonly physics?: CharacterPhysicsConfig;
  readonly inputMap?: CharacterInputMap;
}

export interface CharacterControllerStepInput {
  readonly pressedKeys: ReadonlySet<string>;
  readonly gamepads?: readonly CharacterGamepadSnapshot[];
  readonly colliders?: readonly CharacterPhysicsCollider[];
  readonly dtMs: number;
}

export interface CharacterControllerRuntimeFrame {
  readonly input: CharacterInputFrame;
  readonly physics: CharacterPhysicsFrame;
  readonly stateMachine: CharacterStateMachineInputUpdate;
  /** Transient rig snapshot with cumulative physics root motion applied. */
  readonly rig: RigDefinition;
}

export interface CharacterControllerRuntime {
  step(input: CharacterControllerStepInput): CharacterControllerRuntimeFrame;
  getPhysicsState(): CharacterPhysicsState;
  getInputMap(): CharacterInputMap;
  setInputMap(next: CharacterInputMap): void;
  reset(x?: number, y?: number): void;
}

/**
 * Unified native Character Controller:
 * keyboard + multi-gamepad input -> digital/analog normalization -> fixed-step
 * collision physics -> cumulative root anchor motion -> State Machine parameter/
 * trigger values. All browser APIs are injected as snapshots by the caller.
 *
 * The source RigDefinition is never mutated; returned rig snapshots are transient.
 */
export function createCharacterControllerRuntime(
  options: CharacterControllerRuntimeOptions,
): CharacterControllerRuntime {
  const baseRig = options.rig;
  const machine = options.stateMachine;
  const physics = createCharacterPhysicsRuntime(options.physics);
  let inputMap = options.inputMap ?? machine.inputMapping ?? createDefaultCharacterInputMap();
  let runtimeRig = baseRig;
  let previousInput: CharacterInputFrame | null = null;

  const reset = (x?: number, y?: number) => {
    physics.reset(x, y);
    runtimeRig = baseRig;
    previousInput = null;
  };

  return {
    step(input) {
      const frame = resolveCharacterInputFrame(
        input.pressedKeys,
        input.gamepads ?? [],
        inputMap,
      );

      const jumpedThisFrame = frame.jump && !previousInput?.jump;
      const dashedThisFrame = frame.dash && !previousInput?.dash;
      const attackedThisFrame = frame.attack && !previousInput?.attack;
      const hurtThisFrame = frame.hurt && !previousInput?.hurt;
      const diedThisFrame = frame.die && !previousInput?.die;
      const interactedThisFrame = frame.interact && !previousInput?.interact;
      const physicsFrame = physics.step({
        moveX: frame.moveX,
        jumpPressed: jumpedThisFrame,
        dashPressed: dashedThisFrame,
        crouch: frame.crouch,
      }, input.colliders ?? [], input.dtMs);
      previousInput = frame;

      if (Math.abs(physicsFrame.rootMotion.x) > 0 || Math.abs(physicsFrame.rootMotion.y) > 0) {
        runtimeRig = applyCharacterRootMotionToRig(runtimeRig, physicsFrame.rootMotion);
      }

      const stateMachineFrame: CharacterInputFrame = {
        ...frame,
        jump: jumpedThisFrame,
        dash: dashedThisFrame,
        attack: attackedThisFrame,
        hurt: hurtThisFrame,
        die: diedThisFrame,
        interact: interactedThisFrame,
      };

      return {
        input: frame,
        physics: physicsFrame,
        stateMachine: mapCharacterInputFrameToStateMachineInputs(
          machine,
          stateMachineFrame,
          {
            grounded: physicsFrame.state.grounded,
            velocityY: physicsFrame.state.velocityY,
          },
        ),
        rig: runtimeRig,
      };
    },

    getPhysicsState: physics.getState,
    getInputMap: () => inputMap,
    setInputMap: (next) => {
      inputMap = next;
      previousInput = null;
    },
    reset,
  };
}
