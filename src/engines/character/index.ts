export {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  createCharacterPhysicsState,
  stepCharacterPhysics,
  type CharacterPhysicsConfig,
  type CharacterPhysicsContacts,
  type CharacterPhysicsInput,
  type CharacterPhysicsResult,
  type CharacterPhysicsState,
  type CharacterPhysicsWorld,
  type PhysicsCollider2D,
} from './physics2d';

export {
  DEFAULT_SECONDARY_MOTION_CONFIG,
  createSecondaryMotionState,
  stepSecondaryMotion,
  type BoneSpringConfig,
  type BoneSpringState,
  type SecondaryMotionConfig,
  type SecondaryMotionResult,
  type SecondaryMotionState,
  type SecondaryMotionKinematics,
} from './secondaryMotion';

export {
  evaluateFacialAnimation,
  type FacialAnimationInput,
  type FacialAnimationResult,
  type FacialExpression,
  type FacialViseme,
} from './facialAnimation';

export {
  DEFAULT_GAMEPAD_MAPPING,
  DEFAULT_KEYBOARD_MAPPING,
  applyRadialDeadzone,
  createCharacterInputRuntimeState,
  mapCharacterInput,
  type CharacterInputAction,
  type CharacterInputFrame,
  type CharacterInputMappingOptions,
  type CharacterInputRuntimeState,
  type CharacterKeyboardMapping,
  type GamepadButtonSnapshot,
  type GamepadInputMapping,
  type GamepadSnapshot,
} from './inputMapping';

export {
  createCharacterRuntimeState,
  stepCharacterRuntimeFrame,
  type CharacterRuntimeFrame,
  type CharacterRuntimeOptions,
  type CharacterRuntimeState,
} from './runtime';

export { buildCharacterPhysicsWorld } from './physicsWorld';
