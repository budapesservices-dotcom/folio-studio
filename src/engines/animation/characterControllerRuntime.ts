import type { CharacterAabbCollider, CharacterPhysicsConfig, CharacterPhysicsState, CharacterRootMotionDelta } from './characterPhysics';
import {
  deriveCharacterAnimationParameters,
  stepCharacterPhysics,
} from './characterPhysics';
import {
  DEFAULT_CHARACTER_INPUT_MAPPING,
  resolveCharacterInput,
  type CharacterInputMapping,
  type CharacterInputSnapshot,
  type CharacterResolvedInput,
} from './characterInput';

export interface CharacterControllerRuntimeResult {
  readonly physics: ReturnType<typeof stepCharacterPhysics>;
  readonly input: CharacterResolvedInput;
  /** Named values can be resolved to State Machine parameter IDs by the owner document. */
  readonly animationParameters: Readonly<Record<string, number | boolean>>;
}

/**
 * Bridges remappable keyboard/gamepad intent into fixed-step character physics,
 * then produces the canonical locomotion parameters consumed by animation graphs.
 */
export function stepCharacterControllerRuntime(
  previousPhysics: CharacterPhysicsState,
  previousInputDown: CharacterResolvedInput['down'] | undefined,
  snapshot: CharacterInputSnapshot,
  colliders: readonly CharacterAabbCollider[],
  deltaSeconds: number,
  mapping: CharacterInputMapping = DEFAULT_CHARACTER_INPUT_MAPPING,
  physicsConfig: Partial<CharacterPhysicsConfig> = {},
  rootMotion: CharacterRootMotionDelta = { x: 0, y: 0 },
): CharacterControllerRuntimeResult {
  const input = resolveCharacterInput(snapshot, mapping, previousInputDown);
  const physics = stepCharacterPhysics(
    previousPhysics,
    {
      moveX: input.moveX,
      run: input.run,
      crouching: input.crouching,
      jumpPressed: input.jumpPressed,
    },
    colliders,
    deltaSeconds,
    physicsConfig,
    rootMotion,
  );
  const animationParameters = {
    ...deriveCharacterAnimationParameters(physics.state, {
      run: input.run,
      crouching: input.crouching,
    }),
    jump: physics.events.jumped,
    dash: input.dashPressed,
    attack: input.attackPressed,
  };
  return { physics, input, animationParameters };
}
