import type { BonePose, RigDefinition, RigPoseMap } from '../../core/document/types';
import {
  createCharacterPhysicsState,
  stepCharacterPhysics,
  type CharacterPhysicsConfig,
  type CharacterPhysicsResult,
  type CharacterPhysicsState,
  type CharacterPhysicsWorld,
} from './physics2d';
import {
  createCharacterInputRuntimeState,
  mapCharacterInput,
  type CharacterInputFrame,
  type CharacterInputMappingOptions,
  type CharacterInputRuntimeState,
} from './inputMapping';
import {
  createSecondaryMotionState,
  stepSecondaryMotion,
  type SecondaryMotionConfig,
  type SecondaryMotionResult,
  type SecondaryMotionState,
} from './secondaryMotion';
import {
  evaluateFacialAnimation,
  type FacialAnimationInput,
  type FacialAnimationResult,
} from './facialAnimation';

export interface CharacterRuntimeState {
  readonly physics: CharacterPhysicsState;
  readonly input: CharacterInputRuntimeState;
  readonly secondaryMotion: SecondaryMotionState;
}

export interface CharacterRuntimeOptions {
  readonly rig: RigDefinition;
  readonly world: CharacterPhysicsWorld;
  readonly state: CharacterRuntimeState;
  readonly dtMs: number;
  readonly input: CharacterInputMappingOptions;
  readonly physicsConfig?: Partial<CharacterPhysicsConfig>;
  readonly secondaryMotionConfig?: Partial<SecondaryMotionConfig>;
  readonly facial?: FacialAnimationInput;
  readonly basePoses?: Readonly<RigPoseMap>;
}

export interface CharacterRuntimeFrame {
  readonly nextState: CharacterRuntimeState;
  readonly input: CharacterInputFrame;
  readonly physics: CharacterPhysicsResult;
  readonly secondaryMotion: SecondaryMotionResult;
  readonly facial: FacialAnimationResult;
  readonly rigPoses: RigPoseMap;
  readonly stateMachineParameters: Readonly<Record<string, boolean | number>>;
  readonly stateMachineTriggers: readonly string[];
  readonly rootMotionDelta: { readonly x: number; readonly y: number };
  readonly rootAnchor: { readonly x: number; readonly y: number };
}

/** Creates runtime state from a rig's current root anchor without changing the rig. */
export function createCharacterRuntimeState(
  rig: RigDefinition,
  physicsConfig: Partial<CharacterPhysicsConfig> = {},
): CharacterRuntimeState {
  const offsetX = physicsConfig.rootAnchorOffsetX ?? 17;
  const offsetY = physicsConfig.rootAnchorOffsetY ?? 72;
  return {
    physics: createCharacterPhysicsState(
      rig.rootAnchor.x - offsetX,
      rig.rootAnchor.y - offsetY,
    ),
    input: createCharacterInputRuntimeState(),
    secondaryMotion: createSecondaryMotionState(),
  };
}

/**
 * Full character frame orchestration: input mapping -> physics/root motion ->
 * secondary bone follow -> facial expression and viseme composition.
 */
export function stepCharacterRuntimeFrame(options: CharacterRuntimeOptions): CharacterRuntimeFrame {
  const mapped = mapCharacterInput(options.input, options.state.input);
  const physics = stepCharacterPhysics(
    options.state.physics,
    {
      moveX: mapped.frame.moveX,
      moveY: mapped.frame.moveY,
      jumpPressed: mapped.frame.jumpPressed,
      jumpHeld: mapped.frame.jumpHeld,
      runHeld: mapped.frame.runHeld,
    },
    options.world,
    options.dtMs,
    options.physicsConfig,
  );
  const secondary = stepSecondaryMotion(
    options.rig,
    options.basePoses,
    options.state.secondaryMotion,
    options.dtMs,
    options.secondaryMotionConfig,
    {
      rootVelocityX: physics.state.velocityX,
      rootVelocityY: physics.state.velocityY,
      rootAccelerationX: (physics.state.velocityX - options.state.physics.velocityX) / Math.max(0.001, options.dtMs / 1000),
      rootAccelerationY: (physics.state.velocityY - options.state.physics.velocityY) / Math.max(0.001, options.dtMs / 1000),
    },
  );
  const facial = evaluateFacialAnimation(options.rig, options.facial ?? {}, secondary.poses);
  const rigPoses: RigPoseMap = {};
  const boneIds = new Set([
    ...Object.keys(options.basePoses ?? {}),
    ...Object.keys(secondary.poses),
    ...Object.keys(facial.poses),
  ]);
  for (const boneId of boneIds) {
    const base: BonePose = { ...(options.basePoses?.[boneId] ?? {}) };
    const springPose = secondary.poses[boneId] ?? {};
    const facePose = facial.poses[boneId] ?? {};
    rigPoses[boneId] = { ...base, ...springPose, ...facePose };
  }

  const normalizedMoveSpeed = physics.normalizedMoveSpeed;
  return {
    nextState: {
      physics: physics.state,
      input: mapped.nextState,
      secondaryMotion: secondary.state,
    },
    input: mapped.frame,
    physics,
    secondaryMotion: secondary,
    facial,
    rigPoses,
    stateMachineParameters: {
      grounded: physics.contacts.grounded,
      moveSpeed: normalizedMoveSpeed,
      facing: physics.facing,
      isRunning: mapped.frame.runHeld,
      isCrouching: mapped.frame.crouchHeld,
      lookX: mapped.frame.moveX,
      lookY: mapped.frame.moveY,
    },
    stateMachineTriggers: [
      ...(mapped.frame.jumpPressed ? ['jump'] : []),
      ...(mapped.frame.attackPressed ? ['attack'] : []),
      ...(mapped.frame.dashPressed ? ['dash'] : []),
      ...(mapped.frame.hurtPressed ? ['hurt'] : []),
      ...(mapped.frame.diePressed ? ['die'] : []),
    ],
    rootMotionDelta: physics.rootMotionDelta,
    rootAnchor: physics.rootAnchor,
  };
}
