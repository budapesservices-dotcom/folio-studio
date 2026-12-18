import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AnimationClip,
  AnimationStateMachine,
  DocumentRigPoseInput,
  FolioDocument,
  FolioPage,
  FolioProjectV2,
} from '../../core/document/types';
import {
  createMotionRuntimeClock,
  createStateMachineRuntimeState,
  evaluateStateMachineOnDocument,
  fireStateMachineTrigger,
  mapCharacterInputToStateMachine,
  sampleCharacterInput,
  type CharacterInputSnapshot,
  resetStateMachineRuntime,
  setStateMachineParameter,
  type StateMachineRecoveryWarning,
  type StateMachineRuntimeState,
  type StateMachineStepEvent,
} from '../../engines/animation';
import type { DocumentRigsEvaluationResult } from '../../engines/rig';
import { createBrowserCharacterInputAdapter, type BrowserCharacterInputAdapter } from './characterInputAdapter';
import type { WorkspaceCommandClient } from '../mainCanvasCommandClient';
import { createDefaultStateMachineForScope } from './stateMachineEditorModel';

const EMPTY_RIG_POSES: Readonly<DocumentRigPoseInput> = Object.freeze({});
const EMPTY_CHARACTER_INPUT: CharacterInputSnapshot = Object.freeze({
  moveX: 0, moveY: 0, lookX: 0, lookY: 0,
  jump: false, run: false, crouch: false, dash: false, attack: false, interact: false,
});

export interface UseStateMachinePlaybackOptions {
  workspaceScope: 'main' | 'component';
  scopeContextId: string | null;
  surfaceActive: boolean;
  project: FolioProjectV2;
  activePage: FolioPage;
  pageClips: readonly AnimationClip[];
  rigPosesByRigId?: Readonly<DocumentRigPoseInput>;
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

  const activeMachine = useMemo(() => {
    if (scopeMachines.length === 0) return null;
    if (activeMachineId) {
      const matched = scopeMachines.find((m) => m.id === activeMachineId);
      if (matched) return matched;
    }
    return scopeMachines.find((m) => m.enabled) ?? scopeMachines[0];
  }, [scopeMachines, activeMachineId]);

  const clockRef = useRef<ReturnType<typeof createMotionRuntimeClock> | null>(null);
  const inputAdapterRef = useRef<BrowserCharacterInputAdapter | null>(null);
  const previousCharacterInputRef = useRef<CharacterInputSnapshot>(EMPTY_CHARACTER_INPUT);
  const runtimeStateRef = useRef<StateMachineRuntimeState | null>(null);
  runtimeStateRef.current = runtimeState;

  const latestDocRef = useRef<FolioDocument>(activePage.document);
  latestDocRef.current = activePage.document;
  const latestClipsRef = useRef<readonly AnimationClip[]>(pageClips);
  latestClipsRef.current = pageClips;
  const latestMachineRef = useRef<AnimationStateMachine | null>(activeMachine);
  latestMachineRef.current = activeMachine;
  const latestRigPosesRef = useRef<Readonly<DocumentRigPoseInput>>(rigPosesByRigId);
  latestRigPosesRef.current = rigPosesByRigId;

  const pendingParamUpdatesRef = useRef<Record<string, boolean | number>>({});
  const pendingTriggersRef = useRef<string[]>([]);

  const disposeClock = useCallback(() => {
    if (clockRef.current) {
      clockRef.current.dispose();
      clockRef.current = null;
    }
    inputAdapterRef.current?.dispose();
    inputAdapterRef.current = null;
    previousCharacterInputRef.current = EMPTY_CHARACTER_INPUT;
  }, []);

  // Reset live runtime cleanly on scope / page / component switch
  const scopeKey = `${workspaceScope}:${scopeContextId ?? ''}:${activePage.id}:${activePage.document.id}`;
  const prevScopeKeyRef = useRef(scopeKey);
  useLayoutEffect(() => {
    if (prevScopeKeyRef.current !== scopeKey) {
      prevScopeKeyRef.current = scopeKey;
      disposeClock();
      setIsLivePlaying(false);
      setActiveMachineId(null);
      setRuntimeState(null);
      setRecentEvents([]);
      setRecoveryWarnings([]);
      setEvaluatedDocument(null);
      setEvaluatedRigs(null);
      pendingParamUpdatesRef.current = {};
      pendingTriggersRef.current = [];
    }
  }, [scopeKey, disposeClock]);

  // Stop live playback whenever the Animation surface closes
  useLayoutEffect(() => {
    if (!surfaceActive) {
      disposeClock();
      setIsLivePlaying(false);
      setEvaluatedDocument(null);
      setEvaluatedRigs(null);
    }
  }, [surfaceActive, disposeClock]);

  // Keep runtimeState initialized/aligned with the activeMachine ID
  useEffect(() => {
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
      const fresh = createStateMachineRuntimeState(activeMachine);
      runtimeStateRef.current = fresh;
      setRuntimeState(fresh);
      setRecentEvents([]);
      setRecoveryWarnings(fresh.recoveryWarnings);
    }
  }, [activeMachine, activeMachineId, disposeClock]);

  // Live deterministic playback loop driven by FOLIO's canonical MotionRuntimeClock
  useEffect(() => {
    if (!surfaceActive || !isLivePlaying || !activeMachine) {
      disposeClock();
      return;
    }

    const baseState =
      runtimeStateRef.current && runtimeStateRef.current.machineId === activeMachine.id
        ? runtimeStateRef.current
        : createStateMachineRuntimeState(activeMachine);
    runtimeStateRef.current = baseState;

    // Browser polling stays in the app adapter; the deterministic engine receives plain snapshots.
    const inputConfig = activeMachine.input;
    if (inputConfig?.enabled && typeof window !== 'undefined') {
      inputAdapterRef.current?.dispose();
      inputAdapterRef.current = createBrowserCharacterInputAdapter();
    } else {
      inputAdapterRef.current?.dispose();
      inputAdapterRef.current = null;
    }
    previousCharacterInputRef.current = EMPTY_CHARACTER_INPUT;

    // Immediate t=0 evaluation so the Stage reflects the entry pose right away
    const initialEval = evaluateStateMachineOnDocument(
      latestDocRef.current,
      latestClipsRef.current,
      activeMachine,
      baseState,
      0,
      undefined,
      { interactiveRigPoses: latestRigPosesRef.current },
    );
    runtimeStateRef.current = initialEval.nextState;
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
        const hasParams = Object.keys(queuedParams).length > 0;
        const hasTriggers = queuedTriggers.length > 0;
        pendingParamUpdatesRef.current = {};
        pendingTriggersRef.current = [];

        const frame = inputAdapterRef.current?.readFrame();
        const liveInputSnapshot = inputConfig?.enabled && frame
          ? sampleCharacterInput(inputConfig.bindings, frame.keyboardCodes, frame.gamepads)
          : null;
        const mappedInput = liveInputSnapshot && inputConfig
          ? mapCharacterInputToStateMachine(
              machine,
              liveInputSnapshot,
              inputConfig.parameterMap,
              previousCharacterInputRef.current,
            )
          : null;
        if (liveInputSnapshot) previousCharacterInputRef.current = liveInputSnapshot;

        const mergedParameters = {
          ...(mappedInput?.parameters ?? {}),
          ...queuedParams,
        };
        const mergedTriggers = [
          ...(mappedInput?.triggers ?? []),
          ...queuedTriggers,
        ];
        const hasMappedInputs = Object.keys(mergedParameters).length > 0;
        const hasMappedTriggers = mergedTriggers.length > 0;
        const stepInputs =
          hasParams || hasTriggers || hasMappedInputs || hasMappedTriggers
            ? {
                ...(hasMappedInputs ? { parameters: mergedParameters } : {}),
                ...(hasMappedTriggers ? { triggers: [...new Set(mergedTriggers)] } : {}),
              }
            : undefined;

        const evaluated = evaluateStateMachineOnDocument(
          latestDocRef.current,
          latestClipsRef.current,
          machine,
          current,
          deltaMs,
          stepInputs,
          { interactiveRigPoses: latestRigPosesRef.current },
        );

        runtimeStateRef.current = evaluated.nextState;
        setRuntimeState(evaluated.nextState);
        setEvaluatedDocument(evaluated.document);
        setEvaluatedRigs(evaluated.rigs);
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
      inputAdapterRef.current?.dispose();
      inputAdapterRef.current = null;
      previousCharacterInputRef.current = EMPTY_CHARACTER_INPUT;
      if (clockRef.current === clock) {
        clockRef.current = null;
      }
    };
  }, [surfaceActive, isLivePlaying, activeMachine?.id, activeMachine?.input, disposeClock]);

  const selectMachine = useCallback(
    (machineId: string) => {
      disposeClock();
      setIsLivePlaying(false);
      setEvaluatedDocument(null);
      setEvaluatedRigs(null);
      setActiveMachineId(machineId);
      const target = scopeMachines.find((m) => m.id === machineId);
      if (target) {
        const fresh = createStateMachineRuntimeState(target);
        runtimeStateRef.current = fresh;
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
    const fresh = createStateMachineRuntimeState(created);
    runtimeStateRef.current = fresh;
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
    const fresh = resetStateMachineRuntime(activeMachine);
    runtimeStateRef.current = fresh;
    setRuntimeState(fresh);
    setRecentEvents([]);
    setRecoveryWarnings(fresh.recoveryWarnings);
    if (isLivePlaying) {
      const evalReset = evaluateStateMachineOnDocument(
        latestDocRef.current,
        latestClipsRef.current,
        activeMachine,
        fresh,
        0,
        undefined,
        { interactiveRigPoses: latestRigPosesRef.current },
      );
      runtimeStateRef.current = evalReset.nextState;
      setRuntimeState(evalReset.nextState);
      setEvaluatedDocument(evalReset.document);
      setEvaluatedRigs(evalReset.rigs);
    } else {
      setEvaluatedDocument(null);
      setEvaluatedRigs(null);
    }
  }, [activeMachine, isLivePlaying]);

  const setLiveParameter = useCallback(
    (parameterId: string, value: boolean | number) => {
      if (!activeMachine) return;
      if (isLivePlaying) {
        pendingParamUpdatesRef.current[parameterId] = value;
      }
      setRuntimeState((prev) => {
        const base = prev ?? createStateMachineRuntimeState(activeMachine);
        const updated = setStateMachineParameter(activeMachine, base, parameterId, value);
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
        const base = runtimeStateRef.current ?? createStateMachineRuntimeState(activeMachine);
        const triggered = fireStateMachineTrigger(activeMachine, base, parameterId);
        const evaluated = evaluateStateMachineOnDocument(
          latestDocRef.current,
          latestClipsRef.current,
          activeMachine,
          triggered,
          16,
          undefined,
          { interactiveRigPoses: latestRigPosesRef.current },
        );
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
