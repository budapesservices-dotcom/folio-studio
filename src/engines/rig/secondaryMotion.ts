import type {
  BonePose,
  DocumentRigPoseInput,
  RigDefinition,
  RigPoseMap,
} from '../../core/document/types';

export interface SecondaryMotionRuntimeOptions {
  readonly fixedStepMs?: number;
  readonly maxSubSteps?: number;
  readonly maxFrameDeltaMs?: number;
}

export interface SecondaryMotionRuntime {
  step(rigs: readonly RigDefinition[], targetPoses: Readonly<DocumentRigPoseInput>, dtMs: number): DocumentRigPoseInput;
  reset(): void;
}

interface SpringAxisState { value: number; velocity: number; }
interface BoneSpringState {
  rotation: SpringAxisState;
  translateX: SpringAxisState;
  translateY: SpringAxisState;
}

const DEFAULT_STIFFNESS = 180;
const DEFAULT_DAMPING = 22;
const DEFAULT_MASS = 1;
const DEFAULT_MAX_OFFSET = 35;
const EPSILON = 1e-8;

function finiteOr(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function createAxis(value: number): SpringAxisState {
  return { value, velocity: 0 };
}

function stepAxis(
  state: SpringAxisState,
  target: number,
  dtSeconds: number,
  stiffness: number,
  damping: number,
  mass: number,
  maxOffset: number,
): void {
  const displacement = target - state.value;
  const acceleration = (displacement * stiffness - state.velocity * damping) / mass;
  state.velocity += acceleration * dtSeconds;
  state.value += state.velocity * dtSeconds;

  const offset = state.value - target;
  if (Math.abs(offset) > maxOffset) {
    state.value = target + Math.sign(offset) * maxOffset;
    state.velocity = 0;
  }
  if (Math.abs(state.value - target) < EPSILON && Math.abs(state.velocity) < EPSILON) {
    state.value = target;
    state.velocity = 0;
  }
}

/**
 * Fixed-step secondary motion for bones with the elasticSpring capability.
 * Target poses remain canonical inputs; spring offsets live only in this runtime,
 * so .flop documents stay immutable and reset/replay remains deterministic.
 */
export function createSecondaryMotionRuntime(
  options: SecondaryMotionRuntimeOptions = {},
): SecondaryMotionRuntime {
  const fixedStepMs = Math.max(1, finiteOr(options.fixedStepMs, 1000 / 120));
  const maxSubSteps = Math.max(1, Math.floor(finiteOr(options.maxSubSteps, 8)));
  const maxFrameDeltaMs = Math.max(fixedStepMs, finiteOr(options.maxFrameDeltaMs, 100));
  const states = new Map<string, BoneSpringState>();
  let accumulatorMs = 0;

  const reset = () => {
    states.clear();
    accumulatorMs = 0;
  };

  return {
    reset,
    step(rigs, targetPoses, dtMs) {
      const safeDelta = Math.min(maxFrameDeltaMs, Math.max(0, finiteOr(dtMs, 0)));
      accumulatorMs = Math.min(accumulatorMs + safeDelta, fixedStepMs * maxSubSteps);
      const subSteps = Math.min(maxSubSteps, Math.floor(accumulatorMs / fixedStepMs));
      accumulatorMs -= subSteps * fixedStepMs;
      const dtSeconds = fixedStepMs / 1000;

      const next: DocumentRigPoseInput = {};
      const activeStateKeys = new Set<string>();

      for (const rig of rigs) {
        const rigTargets = targetPoses[rig.id] ?? {};
        const rigOutput: RigPoseMap = { ...rigTargets };

        for (const bone of rig.bones) {
          if (!bone.capabilities?.elasticSpring) continue;
          const key = rig.id + '\u0000' + bone.id;
          activeStateKeys.add(key);

          const target = rigTargets[bone.id] ?? ({} as BonePose);
          const targetRotation = finiteOr(target.rotationDeg, 0);
          const targetX = finiteOr(target.translateX, 0);
          const targetY = finiteOr(target.translateY, 0);
          let state = states.get(key);
          if (!state) {
            state = {
              rotation: createAxis(targetRotation),
              translateX: createAxis(targetX),
              translateY: createAxis(targetY),
            };
            states.set(key, state);
          }

          const config = bone.spring;
          const stiffness = Math.max(EPSILON, finiteOr(config?.stiffness, DEFAULT_STIFFNESS));
          const damping = Math.max(0, finiteOr(config?.damping, DEFAULT_DAMPING));
          const mass = Math.max(EPSILON, finiteOr(config?.mass, DEFAULT_MASS));
          const maxOffset = Math.max(EPSILON, finiteOr(config?.maxOffset, DEFAULT_MAX_OFFSET));
          const useRotation = config?.rotation !== false;
          const useTranslation = config?.translation === true;

          for (let step = 0; step < subSteps; step += 1) {
            if (useRotation) {
              stepAxis(state.rotation, targetRotation, dtSeconds, stiffness, damping, mass, maxOffset);
            }
            if (useTranslation) {
              stepAxis(state.translateX, targetX, dtSeconds, stiffness, damping, mass, maxOffset);
              stepAxis(state.translateY, targetY, dtSeconds, stiffness, damping, mass, maxOffset);
            }
          }

          rigOutput[bone.id] = {
            ...target,
            ...(useRotation ? { rotationDeg: state.rotation.value } : {}),
            ...(useTranslation ? { translateX: state.translateX.value, translateY: state.translateY.value } : {}),
          };
        }

        if (Object.keys(rigOutput).length > 0) next[rig.id] = rigOutput;
      }

      for (const key of states.keys()) {
        if (!activeStateKeys.has(key)) states.delete(key);
      }
      return next;
    },
  };
}
