import type {
  AnimationClip,
  AnimationStateMachine,
  FolioDocument,
  PrototypeAnimationBinding,
  PrototypeMouseChannelName,
  PrototypeScopeAST,
} from '../../core/document/types';
import type { FacialAnimationInput, FacialChannels } from '../animation/facialAnimation';
import type { StateMachineRuntimeState } from '../animation/stateMachine';
import type { CharacterRuntimePlaybackState } from '../animation/characterRuntime';
import type { PrototypeMouseChannelFrame } from './prototypePhase3Runtime';
import {
  getCanvasAnimationFrameScopeKey,
  publishCanvasAnimationFrame,
} from '../canvas/animationFrameBridge';

export interface PrototypeAnimationBindingRuntimeOptions {
  readonly scopeId: string;
  readonly scope: PrototypeScopeAST;
  readonly document: FolioDocument;
  readonly clips: readonly AnimationClip[];
  readonly stateMachines: readonly AnimationStateMachine[];
  readonly workspace: 'main' | 'component';
  readonly instancePath?: string;
  readonly initialStateId: string;
}

export interface PrototypeAnimationBindingRuntimeHandle {
  setActiveStateId(stateId: string): void;
  setMouseChannels(channels: PrototypeMouseChannelFrame): void;
  dispose(): void;
}

const NOOP_HANDLE: PrototypeAnimationBindingRuntimeHandle = {
  setActiveStateId: () => undefined,
  setMouseChannels: () => undefined,
  dispose: () => undefined,
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Number.isFinite(value) ? value : 0));
}

function mapChannelValue(binding: PrototypeAnimationBinding['mouseMappings'][number], value: number): number {
  const range = binding.range;
  if (!range) return value;
  const progress = clamp((value - range.inputMin) / (range.inputMax - range.inputMin), 0, 1);
  return range.outputMin + (range.outputMax - range.outputMin) * progress;
}

function resolveIkTargetParameter(
  machine: AnimationStateMachine,
  constraintId: string,
  axis: 'x' | 'y',
): string | null {
  const constraint = [
    ...(machine.ikConstraints ?? []),
    ...(machine.aimConstraints ?? []),
    ...(machine.followConstraints ?? []),
  ].find((candidate) => candidate.id === constraintId);
  if (!constraint) return null;
  return axis === 'x' ? constraint.targetXParameterId : constraint.targetYParameterId;
}

function isMouseChannelName(value: string): value is PrototypeMouseChannelName {
  return value === 'pointer.nx' || value === 'pointer.ny' ||
    value === 'pointer.distance' || value === 'pointer.angle' ||
    value === 'pointer.idleMs' || value === 'pointer.zoneX' || value === 'pointer.zoneY';
}

/**
 * Pointer-safe bridge from canonical Prototype AST bindings into the existing
 * State Machine / Character Runtime evaluator. Heavy engines are loaded only
 * from this lazy adapter after the Prototype Render Gate has opened.
 */
export async function attachPrototypeAnimationBindingRuntime(
  options: PrototypeAnimationBindingRuntimeOptions,
): Promise<PrototypeAnimationBindingRuntimeHandle> {
  const bindings = Object.values(options.scope.animationBindings ?? {});
  if (bindings.length === 0) return NOOP_HANDLE;
  const machineIds = [...new Set(bindings.map((binding) => binding.stateMachineId))];
  // A scope has one deterministic State Machine driver. Multiple state-specific
  // bindings may target that same machine; multi-machine layering is explicit future work.
  if (machineIds.length !== 1) {
    throw new Error('A Prototype scope can bind only one State Machine at a time.');
  }
  const machine = options.stateMachines.find((entry) => entry.id === machineIds[0]);
  if (!machine) throw new Error('Prototype State Machine binding could not be resolved: ' + machineIds[0]);

  const [stateMachineRuntime, characterRuntime] = await Promise.all([
    import('../animation/stateMachine'),
    import('../animation/characterRuntime'),
  ]);
  const frameScopeKey = getCanvasAnimationFrameScopeKey(options.workspace, options.document.id);
  const runtime: { state: StateMachineRuntimeState; previousCharacterState: CharacterRuntimePlaybackState | null } = {
    state: stateMachineRuntime.createStateMachineRuntimeState(machine),
    previousCharacterState: null,
  };
  let activeStateId = options.initialStateId;
  let mouseChannels: PrototypeMouseChannelFrame = {
    'pointer.nx': 0,
    'pointer.ny': 0,
    'pointer.distance': 0,
    'pointer.angle': 0,
    'pointer.idleMs': 0,
    'pointer.zoneX': 0,
    'pointer.zoneY': 0,
  };
  let facialInputsByRigId: Record<string, FacialAnimationInput> = {};
  let secondaryMotionState: Parameters<typeof characterRuntime.stepCharacterRuntimePlayback>[0]['evaluationOptions'] extends infer T
    ? T extends { secondaryMotionState?: infer S } ? S : undefined
    : undefined;
  let frameId: number | null = null;
  let lastFrameAt = 0;
  let disposed = false;

  const activeBindings = (): PrototypeAnimationBinding[] => bindings.filter(
    (binding) => binding.stateId === undefined || binding.stateId === activeStateId,
  );

  const applyBindings = (fireTriggers: boolean) => {
    const selected = activeBindings();
    let next = runtime.state;
    const facial: Record<string, { expressions?: FacialAnimationInput['expressions']; channels?: Partial<FacialChannels> }> = {};

    for (const binding of selected) {
      for (const [parameterId, value] of Object.entries(binding.parameterValues ?? {})) {
        next = stateMachineRuntime.setStateMachineParameter(machine, next, parameterId, value);
      }
      if (fireTriggers) {
        for (const triggerId of binding.triggerIds ?? []) {
          next = stateMachineRuntime.fireStateMachineTrigger(machine, next, triggerId);
        }
        if (binding.clipId) {
          const clipState = machine.states.find((state) => state.clipId === binding.clipId);
          if (clipState && next.activeStateId !== clipState.id) {
            next = {
              ...next,
              activeStateId: clipState.id,
              activeStateTimeMs: 0,
              activeTransition: null,
              exited: false,
              exitBehaviorApplied: 'none',
            };
          }
        }
      }
      if (binding.rigId && binding.facial) {
        const entry = facial[binding.rigId] ?? {};
        facial[binding.rigId] = {
          ...entry,
          ...(binding.facial.expression
            ? { expressions: { ...(entry.expressions ?? {}), [binding.facial.expression]: 1 } }
            : {}),
          ...(binding.facial.channels
            ? { channels: { ...(entry.channels ?? {}), ...binding.facial.channels } }
            : {}),
        };
      }
      if (binding.rigId) {
        for (const mapping of binding.mouseMappings ?? []) {
          const raw = mouseChannels[mapping.sourceChannel];
          const value = mapChannelValue(mapping, raw);
          if (mapping.target.kind === 'facial-channel') {
            const entry = facial[binding.rigId] ?? {};
            facial[binding.rigId] = {
              ...entry,
              channels: {
                ...(entry.channels ?? {}),
                [mapping.target.channel]: clamp(value, -1, 1),
              },
            };
          } else if (mapping.target.kind === 'state-machine-parameter') {
            next = stateMachineRuntime.setStateMachineParameter(machine, next, mapping.target.parameterId, value);
          } else if (mapping.target.kind === 'ik-target') {
            const parameterId = resolveIkTargetParameter(machine, mapping.target.constraintId, mapping.target.axis);
            if (parameterId) next = stateMachineRuntime.setStateMachineParameter(machine, next, parameterId, value);
          }
        }
      } else {
        for (const mapping of binding.mouseMappings ?? []) {
          const raw = mouseChannels[mapping.sourceChannel];
          const value = mapChannelValue(mapping, raw);
          if (mapping.target.kind === 'state-machine-parameter') {
            next = stateMachineRuntime.setStateMachineParameter(machine, next, mapping.target.parameterId, value);
          } else if (mapping.target.kind === 'ik-target') {
            const parameterId = resolveIkTargetParameter(machine, mapping.target.constraintId, mapping.target.axis);
            if (parameterId) next = stateMachineRuntime.setStateMachineParameter(machine, next, parameterId, value);
          }
        }
      }
    }

    runtime.state = next;
    facialInputsByRigId = facial as Record<string, FacialAnimationInput>;
  };

  const tick = (now: number) => {
    frameId = null;
    if (disposed) return;
    const deltaMs = lastFrameAt === 0 ? 1000 / 60 : clamp(now - lastFrameAt, 0, 50);
    lastFrameAt = now;
    const result = characterRuntime.stepCharacterRuntimePlayback({
      document: options.document,
      clips: options.clips,
      machine,
      runtimeState: runtime.state,
      deltaMs,
      previousState: runtime.previousCharacterState,
      instancePath: options.instancePath ?? options.scopeId,
      inputFrame: { keyboardCodes: new Set<string>(), gamepads: [] },
      evaluationOptions: {
        facialAnimationInputsByRigId: facialInputsByRigId,
        ...(secondaryMotionState ? { secondaryMotionState } : {}),
      },
    });
    runtime.state = result.evaluation.nextState;
    runtime.previousCharacterState = result.nextState;
    secondaryMotionState = result.evaluation.secondaryMotionState;
    publishCanvasAnimationFrame(frameScopeKey, 'state-machine', {
      document: result.evaluation.document,
      rigs: result.evaluation.rigs,
    });
    if (typeof requestAnimationFrame === 'function') frameId = requestAnimationFrame(tick);
  };

  applyBindings(true);
  if (typeof requestAnimationFrame === 'function') frameId = requestAnimationFrame(tick);

  return {
    setActiveStateId(stateId) {
      if (disposed || !options.scope.states[stateId] || stateId === activeStateId) return;
      activeStateId = stateId;
      applyBindings(true);
    },
    setMouseChannels(channels) {
      if (disposed) return;
      mouseChannels = channels;
      applyBindings(false);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (frameId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId);
      frameId = null;
      publishCanvasAnimationFrame(frameScopeKey, 'state-machine', null);
    },
  };
}
