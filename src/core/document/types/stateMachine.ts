import type { AnimationEasing } from './animation';

/** Reserved pseudo-state IDs for Native Animation State Machine v1. */
export const STATE_MACHINE_ANY_STATE_ID = '__any__' as const;
export const STATE_MACHINE_EXIT_STATE_ID = '__exit__' as const;
export const STATE_MACHINE_SCHEMA_VERSION = 1 as const;

export type StateMachineInputAction =
  | 'moveX'
  | 'moveY'
  | 'lookX'
  | 'lookY'
  | 'jump'
  | 'run'
  | 'crouch'
  | 'dash'
  | 'attack'
  | 'interact';

export type StateMachineInputBinding =
  | { readonly device: 'keyboard'; readonly code: string; readonly value?: -1 | 1 }
  | { readonly device: 'gamepad-button'; readonly button: number; readonly gamepadIndex?: number }
  | {
      readonly device: 'gamepad-axis';
      readonly axis: number;
      readonly gamepadIndex?: number;
      readonly deadzone?: number;
      readonly invert?: boolean;
      readonly direction?: -1 | 1;
    };

export type StateMachineInputBindings =
  Partial<Record<StateMachineInputAction, readonly StateMachineInputBinding[]>>;
export type StateMachineInputParameterMap =
  Partial<Record<StateMachineInputAction, string>>;

/** Optional, explicitly enabled device bindings for interactive State Machine playback. */
export interface StateMachineInputConfig {
  readonly enabled: boolean;
  readonly bindings: StateMachineInputBindings;
  /** Maps normalized actions to stable Boolean/Number/Trigger parameter IDs. */
  readonly parameterMap: StateMachineInputParameterMap;
}

export type StateMachineParameterType = 'boolean' | 'number' | 'trigger';

export interface StateMachineBooleanParameter {
  id: string;
  name: string;
  type: 'boolean';
  defaultValue: boolean;
}

export interface StateMachineNumberParameter {
  id: string;
  name: string;
  type: 'number';
  defaultValue: number;
  min?: number;
  max?: number;
}

export interface StateMachineTriggerParameter {
  id: string;
  name: string;
  type: 'trigger';
}

export type StateMachineParameter =
  | StateMachineBooleanParameter
  | StateMachineNumberParameter
  | StateMachineTriggerParameter;

export type StateConditionOperator =
  | 'isTrue'
  | 'isFalse'
  | 'eq'
  | 'neq'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'fired';

export interface StateTransitionCondition {
  id: string;
  parameterId: string;
  op: StateConditionOperator;
  /** Required for numeric comparison operators (`eq`, `neq`, `gt`, `gte`, `lt`, `lte`). Ignored for `isTrue`, `isFalse`, `fired`. */
  value?: number;
}

export type StatePlaybackMode = 'clip-default' | 'loop' | 'once' | 'hold';
/** How a state's sampled numeric pose composes with lower-priority motion layers. */
export type StateBlendMode = 'override' | 'additive';

/**
 * Composition settings for one independently evaluated State Machine layer.
 * Machines with the same owner may run concurrently only when every enabled
 * machine declares a layer configuration.
 */
export interface StateMachineLayerConfig {
  /** Normalized influence in [0, 1]. Defaults to 1. */
  weight?: number;
  /** Optional Boolean/Number parameter that scales the base weight at runtime. */
  weightParameterId?: string;
  /** Smoothing duration for parameter-driven weight changes. Defaults to 180ms; 0 disables smoothing. */
  weightTransitionMs?: number;
  /** Easing curve for parameter-driven weight changes. Defaults to ease-in-out. */
  weightEasing?: AnimationEasing;
  /** Lower priorities compose first; higher priorities are applied on top. */
  priority?: number;
  /** Optional machine-wide blend mode overriding each state's blend mode. */
  blendMode?: StateBlendMode;
  /**
   * Optional rigId -> selected bone IDs map. Omitted means every rig/bone.
   * When present, only listed bones (and their bound nodes) are affected.
   */
  boneMask?: Record<string, string[]>;
}
export type StateExitBehavior = 'hold-last-pose' | 'reset-to-rest' | 'restart-entry';
export type StateTransitionInterruptionPolicy =
  | 'none'
  | 'source-only'
  | 'destination-only'
  | 'any';

export interface AnimationBlend1DEntry {
  /** Stable entry ID used by the State Inspector. */
  id: string;
  /** Permanent AnimationClip.id in the same owner scope. */
  clipId: string;
  /** Numeric parameter value at which this clip has full weight. Entries are strictly ascending. */
  threshold: number;
}

export interface AnimationBlend1D {
  /** Must reference a numeric parameter on the owning state machine. */
  parameterId: string;
  /** Two or more clips sampled on the same normalized state timeline. */
  entries: AnimationBlend1DEntry[];
}

export interface AnimationBlend2DEntry {
  /** Stable entry ID used by the State Inspector. */
  id: string;
  /** Permanent AnimationClip.id in the same owner scope. */
  clipId: string;
  /** Position on the first numeric parameter axis. */
  x: number;
  /** Position on the second numeric parameter axis. */
  y: number;
}

export interface AnimationBlend2D {
  /** Must reference a Number parameter on the owning state machine. */
  parameterXId: string;
  /** Must reference a different Number parameter on the owning state machine. */
  parameterYId: string;
  /** Three or more clips positioned in the 2D parameter plane. */
  entries: AnimationBlend2DEntry[];
}

export interface AnimationStateNode {
  /** Permanent stable state ID (never `__any__`, `__exit__`, or `__entry__`). */
  id: string;
  name: string;
  /** Permanent `AnimationClip.id` in the same owner scope, or `null` for an empty/rest state. */
  clipId: string | null;
  /** Optional 1D Blend State definition. When present, `clipId` must be null. */
  blend1D?: AnimationBlend1D;
  /** Optional 2D Blend Space. Mutually exclusive with `blend1D`; `clipId` must be null. */
  blend2D?: AnimationBlend2D;
  /** Numeric pose composition mode. Legacy states default to `override`. */
  blendMode?: StateBlendMode;
  /** Playback speed multiplier in `[0.1, 4.0]`. Defaults to `1`. */
  speed?: number;
  /** Overrides `clip.loop` when set; `'clip-default'` inherits `clip.loop`. */
  playbackMode?: StatePlaybackMode;
  /** Optional Phase 2E.2 visual editor node coordinates (ignored by runtime evaluator). */
  editorPosition?: { x: number; y: number };
}

export interface StateTransition {
  /** Permanent stable transition ID. */
  id: string;
  /** Source `AnimationStateNode.id` or `STATE_MACHINE_ANY_STATE_ID` (`'__any__'`). */
  fromStateId: string;
  /** Destination `AnimationStateNode.id` or `STATE_MACHINE_EXIT_STATE_ID` (`'__exit__'`). */
  toStateId: string;
  /** Higher integer wins first. Safe integer in `[-1000, 1000]`. Default `0`. */
  priority: number;
  /** Whether the source state must reach `exitTimeNormalized` before transitioning. */
  hasExitTime: boolean;
  /** Normalized source clip time in `[0, 1]` when `hasExitTime === true`. Default `1`. */
  exitTimeNormalized?: number;
  /** Cross-fade duration in milliseconds (`0` = instant cut). Safe integer in `[0, 10000]`. */
  durationMs: number;
  /** Easing curve for cross-fade progress `alpha` in `[0, 1]`. Default `'ease-in-out'`. */
  easing?: AnimationEasing;
  /** Policy governing whether an in-flight transition can be interrupted. Default `'none'`. */
  interruptionPolicy?: StateTransitionInterruptionPolicy;
  /** All conditions are combined with logical AND (`conditions.every(...)`). */
  conditions: StateTransitionCondition[];
  /** When `fromStateId === '__any__'`, whether transitioning to the already-active state is allowed. Default `false`. */
  canTransitionToSelf?: boolean;
}

/** A procedural 2D IK constraint evaluated after State Machine pose blending and before final FK. */
export interface StateMachineIkConstraint {
  /** Permanent stable constraint ID. */
  id: string;
  name: string;
  /** Permanent RigDefinition.id in the same Page or Component scope. */
  rigId: string;
  /** Bone whose tail is solved toward the target. */
  endEffectorBoneId: string;
  /** Numeric State Machine parameters supplying the target in rig/document world coordinates. */
  targetXParameterId: string;
  targetYParameterId: string;
  /** Defaults to true when omitted by legacy documents. */
  enabled?: boolean;
  /** Number of bones in the ancestor chain; omitted means the complete chain to the root. */
  chainLength?: number;
  maxIterations?: number;
  tolerancePx?: number;
  damping?: number;
  /** IK influence in [0, 1], applied after solving. Defaults to 1. */
  weight?: number;
}

/** A single-bone rotational constraint that points local +X toward a world-space target. */
export interface StateMachineAimConstraint {
  id: string;
  name: string;
  rigId: string;
  boneId: string;
  targetXParameterId: string;
  targetYParameterId: string;
  enabled?: boolean;
  offsetDeg?: number;
  weight?: number;
}

/** A single-bone endpoint constraint that moves the selected bone tail to a world-space target. */
export interface StateMachineFollowConstraint {
  id: string;
  name: string;
  rigId: string;
  boneId: string;
  targetXParameterId: string;
  targetYParameterId: string;
  enabled?: boolean;
  maxIterations?: number;
  tolerancePx?: number;
  damping?: number;
  weight?: number;
}

/**
 * Per-character deterministic physics settings persisted with the owning State Machine.
 * Values are expressed in document pixels and milliseconds.
 */
export interface StateMachineCharacterPhysicsKeyBindings {
  left: string;
  right: string;
  run: string;
  jump: string;
  crouch: string;
  attack: string;
  dash: string;
  hurt: string;
  die: string;
}

export interface StateMachineCharacterPhysicsConfig {
  enabled: boolean;
  /** Exact rig controlled by this Physics controller. Omitted means legacy auto-selection. */
  rigId?: string;
  /** Independent keyboard map; different controllers may use different keys. */
  keyBindings?: StateMachineCharacterPhysicsKeyBindings;
  body: { width: number; height: number };
  /** Optional crouch hitbox height; absent on older .flop documents. */
  crouchHeight?: number;
  gravity: number;
  maxFallSpeed: number;
  walkSpeed: number;
  runSpeed: number;
  groundAcceleration: number;
  airAcceleration: number;
  groundDeceleration: number;
  jumpSpeed: number;
  dashSpeed?: number;
  dashDurationMs?: number;
  dashCooldownMs?: number;
  /** Enables controlled downward wall sliding while airborne. */
  wallSlideEnabled?: boolean;
  /** Maximum downward speed while wall sliding (px/s). */
  wallSlideSpeed?: number;
  /** Enables wall jumps with the configured Jump action. */
  wallJumpEnabled?: boolean;
  /** Upward wall-jump launch speed (px/s). */
  wallJumpSpeed?: number;
  /** Horizontal wall-jump launch speed away from the wall (px/s). */
  wallJumpHorizontalSpeed?: number;
  /** Time in which horizontal input cannot cancel wall-jump launch velocity (ms). */
  wallJumpControlLockMs?: number;
  /** Variable-height jump: maximum hold window for reduced ascent gravity. */
  jumpHoldDurationMs?: number;
  /** Variable-height jump: gravity multiplier while Jump is held. */
  jumpHoldGravityMultiplier?: number;
  /** Variable-height jump: upward velocity multiplier on early release. */
  jumpReleaseVelocityMultiplier?: number;
  /** Maximum vertical rise the grounded controller may step onto without jumping. */
  maxStepHeight?: number;
  /** Maximum vertical drop the grounded controller may follow while remaining grounded. */
  stepDownDistance?: number;
  coyoteTimeMs: number;
  jumpBufferMs: number;
  fixedStepMs: number;
  maxSubSteps: number;
  groundProbeDistance: number;
  crouchSpeedMultiplier: number;
}

export interface AnimationStateMachine {
  /** Permanent stable state machine ID. */
  id: string;
  name: string;
  schemaVersion: typeof STATE_MACHINE_SCHEMA_VERSION;
  /** Page ID for page-scoped machines, or `'component-master'` for component-scoped machines. */
  pageId: string;
  /** Whether this state machine is enabled as the active controller for its scope. */
  enabled: boolean;
  /** Permanent `AnimationStateNode.id` entered at `t = 0` or on `reset()`. */
  defaultStateId: string;
  /** Behavior when a transition targets `STATE_MACHINE_EXIT_STATE_ID` (`'__exit__'`). Default `'hold-last-pose'`. */
  exitBehavior?: StateExitBehavior;
  /** Optional independently composable Animation Layer settings. */
  layer?: StateMachineLayerConfig;
  /** Optional keyboard/gamepad input. Missing or disabled config never polls devices. */
  input?: StateMachineInputConfig;
  /** Procedural constraints run after pose blending in deterministic IK → Follow → Aim order. */
  ikConstraints?: StateMachineIkConstraint[];
  aimConstraints?: StateMachineAimConstraint[];
  followConstraints?: StateMachineFollowConstraint[];
  /** Optional page-scoped Character Physics controller and its per-character tuning. */
  characterPhysics?: StateMachineCharacterPhysicsConfig;
  parameters: StateMachineParameter[];
  states: AnimationStateNode[];
  transitions: StateTransition[];
  createdAt: string;
  updatedAt: string;
}
