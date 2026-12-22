import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AnimationClip,
  AnimationStateMachine,
  DocumentRigPoseInput,
  FolioDocument,
  FolioPage,
  FolioProjectV2,
} from '../../core/document/types';
import { createMotionRuntimeClock } from '../../engines/animation/runtimeClock';
import { resolveClipSampleTimeMs } from '../../engines/animation/clipResolver';
import type { CharacterRuntimePlaybackState } from '../../engines/animation/characterRuntime';
import type { FacialAnimationInput } from '../../engines/animation/facialAnimation';
import type { FacialAnimationInputsByRigId } from '../../engines/animation/evaluator/facialAnimationRuntime';
import type {
  StateMachineRecoveryWarning,
  StateMachineRuntimeState,
  StateMachineStepEvent,
} from '../../engines/animation/stateMachine';
import type { DocumentRigsEvaluationResult } from '../../engines/rig/fkEvaluator';
import type { RigSecondaryMotionState } from '../../engines/rig/secondaryMotionKernel';
import { getCanvasAnimationFrameScopeKey, publishCanvasAnimationFrame } from '../../engines/canvas/animationFrameBridge';
import type { WorkspaceCommandClient } from '../mainCanvasCommandClient';
import { createBrowserCharacterInputAdapter } from './characterInputAdapter';
import { createDefaultStateMachineForScope } from './stateMachineEditorModel';

type StateMachineRuntimeModules = {
  stateMachine: typeof import('../../engines/animation/stateMachine');
  evaluator: typeof import('../../engines/animation/stateMachineEvaluator');
  boneAnimation: typeof import('../../engines/animation/boneAnimation');
  facialRuntime: typeof import('../../engines/animation/evaluator/facialAnimationRuntime');
  facialRecording: typeof import('../../engines/animation/facialAnimationRecording');
  characterRuntime: typeof import('../../engines/animation/characterRuntime');
};

let cachedStateMachineRuntime: StateMachineRuntimeModules | null = null;
let stateMachineRuntimePromise: Promise<StateMachineRuntimeModules> | null = null;

function preloadStateMachineRuntime(): Promise<StateMachineRuntimeModules> {
  if (cachedStateMachineRuntime) return Promise.resolve(cachedStateMachineRuntime);
  if (!stateMachineRuntimePromise) {
    stateMachineRuntimePromise = Promise.all([
      import('../../engines/animation/stateMachine'),
      import('../../engines/animation/stateMachineEvaluator'),
      import('../../engines/animation/boneAnimation'),
      import('../../engines/animation/evaluator/facialAnimationRuntime'),
      import('../../engines/animation/facialAnimationRecording'),
      import('../../engines/animation/characterRuntime'),
    ]).then(([stateMachine, evaluator, boneAnimation, facialRuntime, facialRecording, characterRuntime]) => {
      const runtime = {
        stateMachine,
        evaluator,
        boneAnimation,
        facialRuntime,
        facialRecording,
        characterRuntime,
      };
      cachedStateMachineRuntime = runtime;
      return runtime;
    }).catch((error: unknown) => {
      stateMachineRuntimePromise = null;
      throw error;
    });
  }
  return stateMachineRuntimePromise;
}

const EMPTY_RIG_POSES: Readonly<DocumentRigPoseInput> = Object.freeze({});

function hasActiveFacialAnimationInput(input: FacialAnimationInput): boolean {
  const hasExpression = Object.entries(input.expressions ?? {}).some(([name, weight]) =>
    name !== 'neutral' && typeof weight === 'number' && Number.isFinite(weight) && weight > 0,
  );
  const hasViseme = Object.entries(input.visemes ?? {}).some(([name, weight]) =>
    name !== 'silence' && typeof weight === 'number' && Number.isFinite(weight) && weight > 0,
  );
  const hasChannel = Object.values(input.channels ?? {}).some(
    (value) => typeof value === 'number' && Number.isFinite(value) && value !== 0,
  );
  return hasExpression || hasViseme || hasChannel;
}

function normalizeFacialAnimationInputs(
  inputs: FacialAnimationInputsByRigId | undefined,
): FacialAnimationInputsByRigId {
  const normalized: Record<string, FacialAnimationInput> = {};
  for (const [rigId, input] of Object.entries(inputs ?? {})) {
    if (hasActiveFacialAnimationInput(input)) normalized[rigId] = input;
  }
  return normalized;
}

export interface UseStateMachinePlaybackOptions {
  workspaceScope: 'main' | 'component';
  scopeContextId: string | null;
  surfaceActive: boolean;
  project: FolioProjectV2;
  activePage: FolioPage;
  pageClips: readonly AnimationClip[];
  rigPosesByRigId?: Readonly<DocumentRigPoseInput>;
  /** Transient facial expression/viseme channels supplied by the active authoring or preview surface. */
  facialAnimationInputsByRigId?: FacialAnimationInputsByRigId;
  commandClient: WorkspaceCommandClient;
  onNotice: (message: string) => void;
}

export interface StateMachinePlaybackController {
  readonly scopeMachines: readonly AnimationStateMachine[];
  readonly activeMachine: AnimationStateMachine | null;
  readonly isLivePlaying: boolean;
  readonly runtimeState: StateMachineRuntimeState | null;
  readonly recentEvents: readonly StateMachineStepEvent[];
  readonly recoveryWarnings: readonly StateMachineRecoveryWarning[];
  readonly evaluatedDocument: FolioDocument | null;
  readonly evaluatedRigs: DocumentRigsEvaluationResult | null;
  /** Transient per-rig facial preview inputs; never persisted to .flop. */
  readonly facialAnimationInputsByRigId: FacialAnimationInputsByRigId;
  readonly setFacialAnimationInput: (rigId: string, input: FacialAnimationInput) => void;
  readonly canRecordFacialKeyframe: boolean;
  readonly recordFacialKeyframe: (rigId: string) => boolean;
  readonly updateAnimationClip: (nextClip: AnimationClip, description?: string) => boolean;
  readonly selectMachine: (machineId: string) => void;
  readonly createMachine: () => AnimationStateMachine | null;
  readonly updateMachine: (
    nextMachine: AnimationStateMachine,
    description?: string,
    coalesceKey?: string,
  ) => boolean;
  readonly deleteActiveMachine: () => void;
  readonly toggleLivePlay: () => void;
  readonly stopLivePlay: () => void;
  readonly resetLiveRuntime: () => void;
  readonly setLiveParameter: (parameterId: string, value: boolean | number) => void;
  readonly fireLiveTrigger: (parameterId: string) => void;
}

export function useStateMachinePlayback({
  workspaceScope,
  scopeContextId,
  surfaceActive,
  project,
  activePage,
  pageClips,
  rigPosesByRigId = EMPTY_RIG_POSES,
  facialAnimationInputsByRigId,
  commandClient,
  onNotice,
}: UseStateMachinePlaybackOptions): StateMachinePlaybackController {
  const scopeMachines = useMemo(
    () => (project.stateMachines ?? []).filter((sm) => sm.pageId === activePage.id),
    [project.stateMachines, activePage.id],
  );

  const [activeMachineId, setActiveMachineId] = useState<string | null>(null);
  const [isLivePlaying, setIsLivePlaying] = useState(false);
  const [runtimeState, setRuntimeState] = useState<StateMachineRuntimeState | null>(null);
  const [recentEvents, setRecentEvents] = useState<readonly StateMachineStepEvent[]>([]);
  const [recoveryWarnings, setRecoveryWarnings] = useState<readonly StateMachineRecoveryWarning[]>([]);
  const [evaluatedDocument, setEvaluatedDocument] = useState<FolioDocument | null>(null);
  const [evaluatedRigs, setEvaluatedRigs] = useState<DocumentRigsEvaluationResult | null>(null);
  const [facialInputsByRigId, setFacialInputsByRigId] = useState<FacialAnimationInputsByRigId>(
    () => normalizeFacialAnimationInputs(facialAnimationInputsByRigId),
  );
  const [runtimeReady, setRuntimeReady] = useState(Boolean(cachedStateMachineRuntime));
  const runtimeRef = useRef<StateMachineRuntimeModules | null>(cachedStateMachineRuntime);

  useEffect(() => {
    if (facialAnimationInputsByRigId !== undefined) {
      setFacialInputsByRigId(normalizeFacialAnimationInputs(facialAnimationInputsByRigId));
    }
  }, [facialAnimationInputsByRigId]);

  const activeMachine = useMemo(() => {
    if (scopeMachines.length === 0) return null;
    if (activeMachineId) {
      const matched = scopeMachines.find((m) => m.id === activeMachineId);
      if (matched) return matched;
    }
    return scopeMachines.find((m) => m.enabled) ?? scopeMachines[0];
  }, [scopeMachines, activeMachineId]);

  const clockRef = useRef<ReturnType<typeof createMotionRuntimeClock> | null>(null);
  const runtimeStateRef = useRef<StateMachineRuntimeState | null>(null);

  const latestDocRef = useRef<FolioDocument>(activePage.document);
  latestDocRef.current = activePage.document;
  const latestClipsRef = useRef<readonly AnimationClip[]>(pageClips);
  latestClipsRef.current = pageClips;
  const latestMachineRef = useRef<AnimationStateMachine | null>(activeMachine);
  latestMachineRef.current = activeMachine;
  const latestRigPosesRef = useRef<Readonly<DocumentRigPoseInput>>(rigPosesByRigId);
  latestRigPosesRef.current = rigPosesByRigId;
  const latestFacialAnimationInputsRef = useRef<FacialAnimationInputsByRigId>(facialInputsByRigId);
  latestFacialAnimationInputsRef.current = facialInputsByRigId;

  const pendingParamUpdatesRef = useRef<Record<string, boolean | number>>({});
  const pendingTriggersRef = useRef<string[]>([]);
  const characterRuntimeRef = useRef<CharacterRuntimePlaybackState | null>(null);
  const secondaryMotionStateRef = useRef<RigSecondaryMotionState | null>(null);
  const latestNoticeRef = useRef(onNotice);
  latestNoticeRef.current = onNotice;

  useEffect(() => {
    if (!surfaceActive && scopeMachines.length === 0) return;
    let cancelled = false;
    void preloadStateMachineRuntime()
      .then((runtime) => {
        if (cancelled) return;
        runtimeRef.current = runtime;
        setRuntimeReady(true);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const detail = error instanceof Error ? error.message : 'Unknown State Machine runtime loading error.';
        latestNoticeRef.current(`State Machine runtime could not be preloaded. ${detail}`);
      });
    return () => {
      cancelled = true;
    };
  }, [surfaceActive, scopeMachines.length]);
  const scopeKey = `${workspaceScope}:${scopeContextId ?? ''}:${activePage.id}:${activePage.document.id}`;
  const canvasFrameScopeKey = getCanvasAnimationFrameScopeKey(workspaceScope, activePage.document.id);
  const uiSnapshotElapsedMsRef = useRef(0);

  const disposeClock = useCallback(() => {
    publishCanvasAnimationFrame(canvasFrameScopeKey, 'state-machine', null);
    if (clockRef.current) {
      clockRef.current.dispose();
      clockRef.current = null;
    }
  }, [canvasFrameScopeKey]);

  // Reset live runtime cleanly on scope / page / component switch
  const prevScopeKeyRef = useRef(scopeKey);
  useLayoutEffect(() => {
    if (prevScopeKeyRef.current !== scopeKey) {
      prevScopeKeyRef.current = scopeKey;
      disposeClock();
      setIsLivePlaying(false);
      setActiveMachineId(null);
      setRuntimeState(null);
      // Keep the ref in lockstep with React state: otherwise a component/page
      // switch can leave a previous machine ID here and suppress re-initialization.
      runtimeStateRef.current = null;
      setRecentEvents([]);
      setRecoveryWarnings([]);
      setEvaluatedDocument(null);
      setEvaluatedRigs(null);
      pendingParamUpdatesRef.current = {};
      pendingTriggersRef.current = [];
      characterRuntimeRef.current = null;
      secondaryMotionStateRef.current = null;
      setFacialInputsByRigId({});
    }
  }, [scopeKey, disposeClock]);

  // Stop live playback whenever the Animation surface closes
  useLayoutEffect(() => {
    if (!surfaceActive) {
      disposeClock();
      setIsLivePlaying(false);
      setEvaluatedDocument(null);
      setEvaluatedRigs(null);
      characterRuntimeRef.current = null;
      secondaryMotionStateRef.current = null;
    }
  }, [surfaceActive, disposeClock]);

  // Keep runtimeState initialized/aligned with the activeMachine ID
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtimeReady || !runtime) return;
    if (!activeMachine) {
      disposeClock();
      setIsLivePlaying(false);
      setRuntimeState(null);
      setEvaluatedDocument(null);
      setEvaluatedRigs(null);
      return;
    }
    if (activeMachineId !== activeMachine.id) {
      setActiveMachineId(activeMachine.id);
    }
    if (!runtimeStateRef.current || runtimeStateRef.current.machineId !== activeMachine.id) {
      const fresh = runtime.stateMachine.runtimeRef.current!.stateMachine.createStateMachineRuntimeState(activeMachine);
      runtimeStateRef.current = fresh;
      characterRuntimeRef.current = null;
      secondaryMotionStateRef.current = null;
      setRuntimeState(fresh);
      setRecentEvents([]);
      setRecoveryWarnings(fresh.recoveryWarnings);
    }
  }, [activeMachine, activeMachineId, disposeClock, runtimeReady]);

  // Live deterministic playback loop driven by FOLIO's canonical MotionRuntimeClock
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!surfaceActive || !isLivePlaying || !activeMachine || !runtimeReady || !runtime) {
      disposeClock();
      return;
    }

    const baseState =
      runtimeStateRef.current && runtimeStateRef.current.machineId === activeMachine.id
        ? runtimeStateRef.current
        : runtimeRef.current!.stateMachine.createStateMachineRuntimeState(activeMachine);
    runtimeStateRef.current = baseState;
    characterRuntimeRef.current = null;
    secondaryMotionStateRef.current = null;

    const needsDeviceInput =
      activeMachine.input?.enabled === true ||
      activeMachine.characterPhysics?.enabled === true;
    let inputAdapter: ReturnType<typeof createBrowserCharacterInputAdapter> | null = null;
    if (needsDeviceInput) {
      try {
        inputAdapter = createBrowserCharacterInputAdapter();
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Device input is unavailable.';
        latestNoticeRef.current(`Character input could not start. ${message}`);
      }
    }

    // Immediate t=0 evaluation so the Stage reflects the entry pose right away
    const initialEval = runtime.evaluator.runtimeRef.current!.evaluator.evaluateStateMachineOnDocument(
      latestDocRef.current,
      latestClipsRef.current,
      activeMachine,
      baseState,
      0,
      undefined,
      {
        interactiveRigPoses: latestRigPosesRef.current,
        facialAnimationInputsByRigId: latestFacialAnimationInputsRef.current,
        ...(secondaryMotionStateRef.current ? { secondaryMotionState: secondaryMotionStateRef.current } : {}),
      },
    );
    secondaryMotionStateRef.current = initialEval.secondaryMotionState ?? null;
    runtimeStateRef.current = initialEval.nextState;
    uiSnapshotElapsedMsRef.current = 0;
    publishCanvasAnimationFrame(canvasFrameScopeKey, 'state-machine', {
      document: initialEval.document,
      rigs: initialEval.rigs,
    });
    setRuntimeState(initialEval.nextState);
    setEvaluatedDocument(initialEval.document);
    setEvaluatedRigs(initialEval.rigs);

    const clock = createMotionRuntimeClock({
      maxDeltaMs: 100,
      pauseWhenHidden: true,
      onTick: (deltaMs) => {
        const machine = latestMachineRef.current;
        const current = runtimeStateRef.current;
        if (!machine || !current) return false;

        const queuedParams = pendingParamUpdatesRef.current;
        const queuedTriggers = pendingTriggersRef.current;

        const characterStep = runtime.characterRuntime.stepCharacterRuntimePlayback({
          document: latestDocRef.current,
          clips: latestClipsRef.current,
          machine,
          runtimeState: current,
          deltaMs,
          instancePath: scopeKey,
          inputFrame: inputAdapter?.readFrame(),
          previousState: characterRuntimeRef.current,
          queuedParameters: queuedParams,
          queuedTriggers,
          evaluationOptions: {
            interactiveRigPoses: latestRigPosesRef.current,
            facialAnimationInputsByRigId: latestFacialAnimationInputsRef.current,
            ...(secondaryMotionStateRef.current ? { secondaryMotionState: secondaryMotionStateRef.current } : {}),
          },
        });
        for (const key in queuedParams) delete queuedParams[key];
        queuedTriggers.length = 0;
        characterRuntimeRef.current = characterStep.nextState;

        const evaluated = characterStep.evaluation;

        secondaryMotionStateRef.current = evaluated.secondaryMotionState ?? null;
        runtimeStateRef.current = evaluated.nextState;
        publishCanvasAnimationFrame(canvasFrameScopeKey, 'state-machine', {
          document: evaluated.document,
          rigs: evaluated.rigs,
        });
        uiSnapshotElapsedMsRef.current += deltaMs;
        if (uiSnapshotElapsedMsRef.current >= 100) {
          uiSnapshotElapsedMsRef.current = 0;
          setRuntimeState(evaluated.nextState);
          setEvaluatedDocument(evaluated.document);
          setEvaluatedRigs(evaluated.rigs);
        }
        if (evaluated.events.length > 0) {
          setRecentEvents((prev) => [...evaluated.events, ...prev].slice(0, 8));
        }
        if (evaluated.recoveryWarnings.length > 0) {
          setRecoveryWarnings(evaluated.recoveryWarnings);
        }
        return true;
      },
    });

    clockRef.current = clock;
    clock.start();
    return () => {
      clock.dispose();
      publishCanvasAnimationFrame(canvasFrameScopeKey, 'state-machine', null);
      inputAdapter?.dispose();
      characterRuntimeRef.current = null;
      secondaryMotionStateRef.current = null;
      if (clockRef.current === clock) {
        clockRef.current = null;
      }
    };
  }, [
    surfaceActive,
    isLivePlaying,
    activeMachine?.id,
    activeMachine?.input?.enabled,
    activeMachine?.characterPhysics?.enabled,
    canvasFrameScopeKey,
    disposeClock,
    runtimeReady,
  ]);

  const selectMachine = useCallback(
    (machineId: string) => {
      disposeClock();
      setIsLivePlaying(false);
      setEvaluatedDocument(null);
      setEvaluatedRigs(null);
      setActiveMachineId(machineId);
      const target = scopeMachines.find((m) => m.id === machineId);
      if (target) {
        const fresh = runtimeRef.current!.stateMachine.createStateMachineRuntimeState(target);
        runtimeStateRef.current = fresh;
        characterRuntimeRef.current = null;
        secondaryMotionStateRef.current = null;
        setRuntimeState(fresh);
        setRecentEvents([]);
        setRecoveryWarnings(fresh.recoveryWarnings);
      }
    },
    [disposeClock, scopeMachines],
  );

  const createMachine = useCallback((): AnimationStateMachine | null => {
    const created = createDefaultStateMachineForScope(
      activePage.id,
      pageClips,
      project.stateMachines ?? [],
    );
    const res = commandClient.createStateMachine(created, `Create state machine "${created.name}"`);
    if (res.status !== 'applied') {
      onNotice(res.message ?? 'Could not create state machine.');
      return null;
    }
    setActiveMachineId(created.id);
    const fresh = runtimeRef.current!.stateMachine.createStateMachineRuntimeState(created);
    runtimeStateRef.current = fresh;
    characterRuntimeRef.current = null;
    secondaryMotionStateRef.current = null;
    setRuntimeState(fresh);
    setRecentEvents([]);
    setRecoveryWarnings([]);
    onNotice(`Created state machine "${created.name}".`);
    return created;
  }, [activePage.id, pageClips, project.stateMachines, commandClient, onNotice]);

  const updateMachine = useCallback(
    (nextMachine: AnimationStateMachine, description = 'Update state machine', coalesceKey?: string): boolean => {
      const res = commandClient.updateStateMachine(nextMachine, description, coalesceKey);
      if (res.status !== 'applied' && res.status !== 'no-op') {
        onNotice(res.message ?? 'Could not update state machine.');
        return false;
      }
      return true;
    },
    [commandClient, onNotice],
  );

  const updateAnimationClip = useCallback(
    (nextClip: AnimationClip, description = 'Update animation clip'): boolean => {
      const result = commandClient.updateAnimationClip(nextClip, description);
      if (result.status !== 'applied' && result.status !== 'no-op') {
        onNotice(result.message ?? 'Could not update animation clip.');
        return false;
      }
      return true;
    },
    [commandClient, onNotice],
  );

  const deleteActiveMachine = useCallback(() => {
    if (!activeMachine) return;
    disposeClock();
    setIsLivePlaying(false);
    setEvaluatedDocument(null);
    setEvaluatedRigs(null);
    const deletedName = activeMachine.name;
    const res = commandClient.deleteStateMachine(
      activeMachine.id,
      `Delete state machine "${deletedName}"`,
    );
    if (res.status !== 'applied') {
      onNotice(res.message ?? 'Could not delete state machine.');
      return;
    }
    setActiveMachineId(null);
    setRuntimeState(null);
    setRecentEvents([]);
    onNotice(`Deleted state machine "${deletedName}".`);
  }, [activeMachine, disposeClock, commandClient, onNotice]);

  const toggleLivePlay = useCallback(() => {
    if (!activeMachine) return;
    setIsLivePlaying((playing) => {
      if (playing) {
        disposeClock();
        setEvaluatedDocument(null);
        setEvaluatedRigs(null);
        return false;
      }
      return true;
    });
  }, [activeMachine, disposeClock]);

  const stopLivePlay = useCallback(() => {
    disposeClock();
    setIsLivePlaying(false);
    setEvaluatedDocument(null);
    setEvaluatedRigs(null);
  }, [disposeClock]);

  const resetLiveRuntime = useCallback(() => {
    if (!activeMachine) return;
    pendingParamUpdatesRef.current = {};
    pendingTriggersRef.current = [];
    characterRuntimeRef.current = null;
    secondaryMotionStateRef.current = null;
    const fresh = runtimeRef.current!.stateMachine.resetStateMachineRuntime(activeMachine);
    runtimeStateRef.current = fresh;
    setRuntimeState(fresh);
    setRecentEvents([]);
    setRecoveryWarnings(fresh.recoveryWarnings);
    if (isLivePlaying) {
      const evalReset = runtimeRef.current!.evaluator.evaluateStateMachineOnDocument(
        latestDocRef.current,
        latestClipsRef.current,
        activeMachine,
        fresh,
        0,
        undefined,
        {
        interactiveRigPoses: latestRigPosesRef.current,
        facialAnimationInputsByRigId: latestFacialAnimationInputsRef.current,
        ...(secondaryMotionStateRef.current ? { secondaryMotionState: secondaryMotionStateRef.current } : {}),
      },
      );
      secondaryMotionStateRef.current = evalReset.secondaryMotionState ?? null;
      runtimeStateRef.current = evalReset.nextState;
      setRuntimeState(evalReset.nextState);
      setEvaluatedDocument(evalReset.document);
      setEvaluatedRigs(evalReset.rigs);
    } else {
      setEvaluatedDocument(null);
      setEvaluatedRigs(null);
    }
  }, [activeMachine, isLivePlaying]);

  const setFacialAnimationInput = useCallback(
    (rigId: string, input: FacialAnimationInput) => {
      setFacialInputsByRigId((previous) => {
        const next = { ...previous };
        if (hasActiveFacialAnimationInput(input)) next[rigId] = input;
        else delete next[rigId];
        latestFacialAnimationInputsRef.current = next;
        return next;
      });
    },
    [],
  );

  const canRecordFacialKeyframe = Boolean(
    activeMachine &&
    runtimeState &&
    runtimeState.machineId === activeMachine.id &&
    runtimeState.activeStateId &&
    !runtimeState.exited &&
    !runtimeState.activeTransition &&
    activeMachine.layer?.blendMode !== 'additive' &&
    activeMachine.states.some((state) =>
      state.id === runtimeState.activeStateId &&
      state.blendMode !== 'additive' &&
      state.clipId !== null &&
      pageClips.some((clip) => clip.id === state.clipId),
    ),
  );

  const recordFacialKeyframe = useCallback(
    (rigId: string): boolean => {
      const machine = latestMachineRef.current;
      const current = runtimeStateRef.current;
      if (!machine || !current || current.machineId !== machine.id || current.exited) {
        onNotice('Start or reset the State Machine before recording facial keyframes.');
        return false;
      }
      if (current.activeTransition) {
        onNotice('Wait for the State Machine transition to finish before recording facial keyframes.');
        return false;
      }

      const state = machine.states.find((candidate) => candidate.id === current.activeStateId);
      if (!state?.clipId) {
        onNotice('Assign a single animation clip to the active State Machine state before recording facial keyframes.');
        return false;
      }
      if (state.blendMode === 'additive' || machine.layer?.blendMode === 'additive') {
        onNotice('Facial keyframe recording currently requires an override State Machine layer.');
        return false;
      }
      const clip = latestClipsRef.current.find((candidate) => candidate.id === state.clipId);
      if (!clip) {
        onNotice('The active State Machine clip could not be found in this page scope.');
        return false;
      }
      const rig = latestDocRef.current.rigs?.find((candidate) => candidate.id === rigId);
      if (!rig) {
        onNotice('The selected facial rig is no longer available in this page scope.');
        return false;
      }

      const timeMs = resolveClipSampleTimeMs(
        clip.durationMs,
        current.activeStateTimeMs,
        runtimeRef.current?.stateMachine.runtimeRef.current!.stateMachine.resolveStateEffectiveLoop(state, clip) ?? clip.loop,
      );
      // Record at the same composition stage as the facial layer: after clip sampling,
      // before secondary motion and IK/constraints. This avoids baking those runtime effects
      // into the clip and applying them a second time during subsequent playback.
      const sampledClipPoses = runtimeRef.current!.boneAnimation.evaluateClipBonePosesAtTime(clip, timeMs, { exactTime: true });
      const sampledFacialPoses = runtimeRef.current!.facialRuntime.evaluateFacialAnimationForRigs(
        [rig],
        runtimeRef.current!.boneAnimation.mergeDocumentRigPoses(sampledClipPoses, undefined),
        { [rigId]: latestFacialAnimationInputsRef.current[rigId] ?? {} },
      );
      const input = latestFacialAnimationInputsRef.current[rigId] ?? {};
      const recorded = runtimeRef.current!.facialRecording.recordFacialPoseKeyframesInClip(
        clip,
        rig,
        input,
        sampledFacialPoses,
        timeMs,
      );
      if (recorded.recordedBoneIds.length === 0) {
        onNotice('No compatible facial bone roles were found on this rig. Check its jaw, eyelid, brow, eye, or mouth bone names.');
        return false;
      }

      const description = `Record facial keyframes for "${rig.name}" at ${(timeMs / 1000).toFixed(2)}s`;
      const result = commandClient.updateAnimationClip(recorded.clip, description);
      if (result.status !== 'applied') return false;

      // The evaluated absolute face pose now lives in the clip. Clear the transient
      // input so the same expression is not added a second time on the next runtime tick.
      setFacialAnimationInput(rigId, {});
      onNotice(`Recorded ${recorded.recordedBoneIds.length} facial bone keyframes for "${rig.name}" at ${(timeMs / 1000).toFixed(2)}s.`);
      return true;
    },
    [commandClient, onNotice, setFacialAnimationInput],
  );

  const setLiveParameter = useCallback(
    (parameterId: string, value: boolean | number) => {
      if (!activeMachine) return;
      if (isLivePlaying) {
        pendingParamUpdatesRef.current[parameterId] = value;
      }
      setRuntimeState((prev) => {
        const base = prev ?? runtimeRef.current!.stateMachine.createStateMachineRuntimeState(activeMachine);
        const updated = runtimeRef.current!.stateMachine.setStateMachineParameter(activeMachine, base, parameterId, value);
        runtimeStateRef.current = updated;
        return updated;
      });
    },
    [activeMachine, isLivePlaying],
  );

  const fireLiveTrigger = useCallback(
    (parameterId: string) => {
      if (!activeMachine) return;
      if (isLivePlaying) {
        pendingTriggersRef.current.push(parameterId);
      } else {
        // When paused, immediately perform a single deterministic 16ms preview step so the user sees trigger response
        const base = runtimeStateRef.current ?? runtimeRef.current!.stateMachine.createStateMachineRuntimeState(activeMachine);
        const triggered = runtimeRef.current!.stateMachine.fireStateMachineTrigger(activeMachine, base, parameterId);
        const evaluated = runtimeRef.current!.evaluator.evaluateStateMachineOnDocument(
          latestDocRef.current,
          latestClipsRef.current,
          activeMachine,
          triggered,
          16,
          undefined,
          {
        interactiveRigPoses: latestRigPosesRef.current,
        facialAnimationInputsByRigId: latestFacialAnimationInputsRef.current,
        ...(secondaryMotionStateRef.current ? { secondaryMotionState: secondaryMotionStateRef.current } : {}),
      },
        );
        secondaryMotionStateRef.current = evaluated.secondaryMotionState ?? null;
        runtimeStateRef.current = evaluated.nextState;
        setRuntimeState(evaluated.nextState);
        setEvaluatedDocument(evaluated.document);
        setEvaluatedRigs(evaluated.rigs);
        if (evaluated.events.length > 0) {
          setRecentEvents((prev) => [...evaluated.events, ...prev].slice(0, 8));
        }
      }
    },
    [activeMachine, isLivePlaying],
  );

  return {
    scopeMachines,
    activeMachine,
    isLivePlaying,
    runtimeState,
    recentEvents,
    recoveryWarnings,
    evaluatedDocument,
    evaluatedRigs,
    facialAnimationInputsByRigId: facialInputsByRigId,
    setFacialAnimationInput,
    canRecordFacialKeyframe,
    recordFacialKeyframe,
    updateAnimationClip,
    selectMachine,
    createMachine,
    updateMachine,
    deleteActiveMachine,
    toggleLivePlay,
    stopLivePlay,
    resetLiveRuntime,
    setLiveParameter,
    fireLiveTrigger,
  };
}
