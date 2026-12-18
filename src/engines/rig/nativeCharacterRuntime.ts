/**
 * Unified native 2D character frame pipeline.
 *
 * Device input, fixed-step physics, root motion, facial pose synthesis,
 * secondary springs, and final rig FK are composed in one deterministic order.
 * Runtime state is transient and is never written into the source .flop AST.
 */
import type {
  BonePose,
  RigDefinition,
  RigPoseMap,
} from '../../core/document/types';
import {
  evaluateRigFk,
  type RigEvaluationResult,
} from './fkEvaluator';
import {
  DEFAULT_CHARACTER_INPUT_MAPPING,
  mergeCharacterInputFrames,
  readCharacterGamepadInput,
  readCharacterKeyboardInput,
  toCharacterControllerInput,
  type CharacterInputFrame,
  type CharacterInputMapping,
  type GamepadSnapshot,
} from './characterInput';
import {
  createCharacterPhysicsState,
  stepCharacterPhysics,
  type CharacterPhysicsCollider,
  type CharacterPhysicsConfig,
  type CharacterPhysicsState,
  type CharacterPhysicsVector,
} from './characterPhysics';
import {
  createCharacterFacialPose,
  type CharacterFacialControls,
  type CharacterFacialPoseResult,
  type CharacterFacialTuning,
} from './facialAnimation';
import {
  stepRigSecondaryMotion,
  type SecondaryMotionOptions,
  type SecondaryMotionRuntimeState,
} from './secondaryMotion';

export interface NativeCharacterRuntimeState {
  readonly physics: CharacterPhysicsState;
  readonly secondaryMotion: SecondaryMotionRuntimeState | null;
  /** Previous full input sample, retained to create rising-edge action triggers. */
  readonly inputFrame: CharacterInputFrame;
  readonly facing: -1 | 1;
}

export interface NativeCharacterFrameInput {
  readonly deltaMs: number;
  readonly pressedKeys?: ReadonlySet<string>;
  readonly gamepads?: readonly GamepadSnapshot[];
  readonly colliders?: readonly CharacterPhysicsCollider[];
  readonly rootMotionDelta?: CharacterPhysicsVector;
  readonly animationPoses?: Readonly<RigPoseMap>;
  readonly facialControls?: CharacterFacialControls;
}

export interface NativeCharacterRuntimeOptions {
  readonly mapping?: CharacterInputMapping;
  readonly physics?: Partial<CharacterPhysicsConfig>;
  readonly secondaryMotion?: SecondaryMotionOptions;
  readonly facialTuning?: CharacterFacialTuning;
}

export interface NativeCharacterRuntimeResult {
  readonly state: NativeCharacterRuntimeState;
  readonly input: CharacterInputFrame;
  readonly stateMachineInput: {
    readonly parameters: Readonly<Record<string, boolean | number>>;
    readonly triggers: readonly string[];
  };
  readonly facialPose: CharacterFacialPoseResult;
  readonly rigPoses: RigPoseMap;
  readonly rigEvaluation: RigEvaluationResult;
}

const EMPTY_INPUT_FRAME: CharacterInputFrame = Object.freeze({
  moveX: 0,
  moveY: 0,
  lookX: 0,
  lookY: 0,
  run: false,
  crouch: false,
  jumpPressed: false,
  attackPressed: false,
  dashPressed: false,
  interactPressed: false,
});

/** Merges pose channels independently so facial or spring data never erases unrelated animation channels. */
export function mergeRigPoseMaps(...maps: readonly Readonly<RigPoseMap>[]): RigPoseMap {
  const result: RigPoseMap = {};
  for (const map of maps) {
    for (const boneId of Object.keys(map)) {
      const pose = map[boneId];
      result[boneId] = { ...(result[boneId] ?? {}), ...pose } satisfies BonePose;
    }
  }
  return result;
}

/**
 * Applies facial animation as an additive layer over authored bone animation.
 * Translation and rotation add; stretch multiplies; squashStrength is expressed
 * as a delta from its neutral value of 1.
 */
export function composeAdditiveRigPoseMaps(
  base: Readonly<RigPoseMap>,
  additive: Readonly<RigPoseMap>,
): RigPoseMap {
  const result = mergeRigPoseMaps(base);
  for (const boneId of Object.keys(additive)) {
    const from = result[boneId] ?? {};
    const layer = additive[boneId];
    result[boneId] = {
      ...from,
      ...(layer.rotationDeg !== undefined
        ? { rotationDeg: (from.rotationDeg ?? 0) + layer.rotationDeg }
        : {}),
      ...(layer.translateX !== undefined
        ? { translateX: (from.translateX ?? 0) + layer.translateX }
        : {}),
      ...(layer.translateY !== undefined
        ? { translateY: (from.translateY ?? 0) + layer.translateY }
        : {}),
      ...(layer.slide !== undefined
        ? { slide: (from.slide ?? 0) + layer.slide }
        : {}),
      ...(layer.stretch !== undefined
        ? { stretch: (from.stretch ?? 1) * layer.stretch }
        : {}),
      ...(layer.squashStrength !== undefined
        ? {
            squashStrength: Math.min(
              2,
              Math.max(0, (from.squashStrength ?? 1) + layer.squashStrength - 1),
            ),
          }
        : {}),
    };
  }
  return result;
}

export function createNativeCharacterRuntimeState(
  body: Partial<CharacterPhysicsState> & Pick<CharacterPhysicsState, 'width' | 'height'>,
): NativeCharacterRuntimeState {
  return {
    physics: createCharacterPhysicsState(body),
    secondaryMotion: null,
    inputFrame: EMPTY_INPUT_FRAME,
    facing: 1,
  };
}

function risingEdge(current: boolean, previous: boolean): boolean {
  return current && !previous;
}

/**
 * Runs one full native character frame. The returned rigEvaluation can be passed
 * to normal document rig rendering, while physics x/y can drive the character's
 * root scene node. A frame stall is bounded by the physics/spring fixed-step caps.
 */
export function stepNativeCharacterRuntime(
  rig: RigDefinition,
  previous: NativeCharacterRuntimeState,
  frame: NativeCharacterFrameInput,
  options: NativeCharacterRuntimeOptions = {},
): NativeCharacterRuntimeResult {
  const mapping = options.mapping ?? DEFAULT_CHARACTER_INPUT_MAPPING;
  const keyboard = readCharacterKeyboardInput(frame.pressedKeys ?? new Set(), mapping.keyboard);
  const gamepad = readCharacterGamepadInput(frame.gamepads ?? [], mapping.gamepad);
  const input = mergeCharacterInputFrames(keyboard, gamepad);

  const jumpEdge = risingEdge(input.jumpPressed, previous.inputFrame.jumpPressed);
  const attackEdge = risingEdge(input.attackPressed, previous.inputFrame.attackPressed);
  const dashEdge = risingEdge(input.dashPressed, previous.inputFrame.dashPressed);

  const physics = stepCharacterPhysics(
    previous.physics,
    frame.deltaMs,
    {
      moveX: input.moveX,
      jumpPressed: jumpEdge,
      rootMotionDelta: frame.rootMotionDelta,
    },
    frame.colliders ?? [],
    options.physics,
  );

  const stateMachineInput = toCharacterControllerInput({
    ...input,
    jumpPressed: jumpEdge,
    attackPressed: attackEdge,
    dashPressed: dashEdge,
  }, physics.state.grounded, previous.facing);

  const facialPose = createCharacterFacialPose(
    rig,
    frame.facialControls ?? {},
    options.facialTuning,
  );
  const authoredPoses = composeAdditiveRigPoseMaps(
    frame.animationPoses ?? {},
    facialPose.poses,
  );
  const spring = stepRigSecondaryMotion(
    rig,
    authoredPoses,
    previous.secondaryMotion,
    frame.deltaMs,
    options.secondaryMotion,
  );
  const rigPoses = mergeRigPoseMaps(authoredPoses, spring.poseOverrides);
  const rigEvaluation = evaluateRigFk(rig, rigPoses);

  return {
    state: {
      physics: physics.state,
      secondaryMotion: spring.state,
      inputFrame: input,
      facing: Math.abs(input.moveX) > 0.05 ? (input.moveX < 0 ? -1 : 1) : previous.facing,
    },
    input,
    stateMachineInput,
    facialPose,
    rigPoses,
    rigEvaluation,
  };
}
