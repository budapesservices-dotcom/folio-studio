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
  resetStateMachineRuntime,
  setStateMachineParameter,
  type StateMachineRecoveryWarning,
  type StateMachineRuntimeState,
  type StateMachineStepEvent,
} from '../../engines/animation';
import type { DocumentRigsEvaluationResult } from '../../engines/rig';
import {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  buildCharacterPhysicsWorld,
  createCharacterInputRuntimeState,
  createCharacterPhysicsState,
  mapCharacterInput,
  stepCharacterPhysics,
  type CharacterInputRuntimeState,
  type CharacterKeyboardMapping,
  type GamepadInputMapping,
  type GamepadSnapshot,
  type CharacterPhysicsState,
  type CharacterPhysicsWorld,
} from '../../engines/character';
import type { FacialAnimationInput } from '../../engines/character/facialAnimation';
import type { WorkspaceCommandClient } from '../mainCanvasCommandClient';
import { createDefaultStateMachineForScope } from './stateMachineEditorModel';

const EMPTY_RIG_POSES: Readonly<DocumentRigPoseInput> = Object.freeze({});

function readConnectedGamepadSnapshots(): GamepadSnapshot[] {
  if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return [];
  try {
    return Array.from(navigator.getGamepads())
      .filter((pad): pad is Gamepad => Boolean(pad && pad.connected))
      .map((pad) => ({
        id: pad.id,
        index: pad.index,
        connected: pad.connected,
        axes: Array.from(pad.axes),
        buttons: Array.from(pad.buttons, (button) => ({
          pressed: button.pressed,
          value: button.value,
        })),
      }));
  } catch {
    return [];
  }
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  const tag = element.tagName?.toLowerCase();
  return Boolean(
    element.isContentEditable ||
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    element.closest?.('[contenteditable="true"]')
  );
}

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
  readonly characterRigId: string | null;
  readonly connectedGamepadCount: number;
  readonly facialInputs: Readonly<Record<string, FacialAnimationInput>>;
  readonly setFacialInput: (rigId: string, input: FacialAnimationInput) => void;
  readonly setCharacterKeyboardMapping: (mapping: Partial<CharacterKeyboardMapping>) => void;
  readonly characterKeyboardMapping: Partial<CharacterKeyboardMapping>;
  readonly setCharacterGamepadMapping: (mapping: Partial<GamepadInputMapping>) => void;
  readonly characterGamepadMapping: Partial<GamepadInputMapping>;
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
  const [facialInputs, setFacialInputs] = useState<Readonly<Record<string, FacialAnimationInput>>>({});
  const [characterKeyboardMapping, setCharacterKeyboardMappingState] = useState<Partial<CharacterKeyboardMapping>>({});
  const [characterGamepadMapping, setCharacterGamepadMappingState] = useState<Partial<GamepadInputMapping>>({});
  const [connectedGamepadCount, setConnectedGamepadCount] = useState(0);

  const characterRig = useMemo(
    () => activePage.document.rigs?.find((rig) => rig.bones.some((bone) => bone.capabilities?.characterRoot === true)) ?? null,
    [activePage.document.rigs],
  );
  const characterRigId = characterRig?.id ?? null;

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
  const pressedCharacterKeysRef = useRef(new Set<string>());
  const characterInputStateRef = useRef<CharacterInputRuntimeState>(createCharacterInputRuntimeState());
  const characterPhysicsStateRef = useRef<CharacterPhysicsState | null>(null);
  const characterPhysicsRigIdRef = useRef<string | null>(null);
  const characterPhysicsWorldCacheRef = useRef<{ readonly document: FolioDocument; readonly world: CharacterPhysicsWorld } | null>(null);
  const secondaryMotionStatesRef = useRef<Record<string, import('../../engines/character/secondaryMotion').SecondaryMotionState>>({});
  const latestFacialInputsRef = useRef(facialInputs);
  latestFacialInputsRef.current = facialInputs;
  const latestKeyboardMappingRef = useRef(characterKeyboardMapping);
  latestKeyboardMappingRef.current = characterKeyboardMapping;
  const latestGamepadMappingRef = useRef(characterGamepadMapping);
  latestGamepadMappingRef.current = characterGamepadMapping;
  const latestCharacterRigIdRef = useRef<string | null>(characterRigId);
  latestCharacterRigIdRef.current = characterRigId;
  const lastConnectedGamepadCountRef = useRef(0);

  const disposeClock = useCallback(() => {
    if (clockRef.current) {
      clockRef.current.dispose();
      clockRef.current = null;
    }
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
      pressedCharacterKeysRef.current.clear();
      characterInputStateRef.current = createCharacterInputRuntimeState();
      characterPhysicsStateRef.current = null;
      characterPhysicsRigIdRef.current = null;
      characterPhysicsWorldCacheRef.current = null;
      secondaryMotionStatesRef.current = {};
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
      secondaryMotionStatesRef.current = {};
      characterInputStateRef.current = createCharacterInputRuntimeState();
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
    pressedCharacterKeysRef.current.clear();
    characterInputStateRef.current = createCharacterInputRuntimeState();
    if (characterRig) {
      const offsetX = DEFAULT_CHARACTER_PHYSICS_CONFIG.rootAnchorOffsetX;
      const offsetY = DEFAULT_CHARACTER_PHYSICS_CONFIG.rootAnchorOffsetY;
      characterPhysicsStateRef.current = createCharacterPhysicsState(
        characterRig.rootAnchor.x - offsetX,
        characterRig.rootAnchor.y - offsetY,
      );
      characterPhysicsRigIdRef.current = characterRig.id;
      characterPhysicsWorldCacheRef.current = {
        document: latestDocRef.current,
        world: buildCharacterPhysicsWorld(latestDocRef.current),
      };
    } else {
      characterPhysicsStateRef.current = null;
      characterPhysicsRigIdRef.current = null;
      characterPhysicsWorldCacheRef.current = null;
    }

    const handleCharacterKeyDown = (event: KeyboardEvent) => {
      if (isEditableKeyboardTarget(event.target)) return;
      pressedCharacterKeysRef.current.add(event.key.toLowerCase());
    };
    const handleCharacterKeyUp = (event: KeyboardEvent) => {
      pressedCharacterKeysRef.current.delete(event.key.toLowerCase());
    };
    const handleCharacterWindowBlur = () => pressedCharacterKeysRef.current.clear();
    if (typeof window !== 'undefined') {
      window.addEventListener('keydown', handleCharacterKeyDown);
      window.addEventListener('keyup', handleCharacterKeyUp);
      window.addEventListener('blur', handleCharacterWindowBlur);
    }

    // Immediate t=0 evaluation so the Stage reflects the entry pose right away
    const initialEval = evaluateStateMachineOnDocument(
      latestDocRef.current,
      latestClipsRef.current,
      activeMachine,
      baseState,
      0,
      undefined,
      {
        interactiveRigPoses: latestRigPosesRef.current,
        secondaryMotionStates: secondaryMotionStatesRef.current,
        facialByRigId: latestFacialInputsRef.current,
      },
    );
    secondaryMotionStatesRef.current = { ...initialEval.secondaryMotionStates };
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

        const stepParameters: Record<string, boolean | number> = { ...queuedParams };
        const stepTriggers = [...queuedTriggers];
        const parameterIdByName = new Map(machine.parameters.map((parameter) => [parameter.name, parameter.id]));
        const triggerIdByName = new Map(
          machine.parameters
            .filter((parameter) => parameter.type === 'trigger')
            .map((parameter) => [parameter.name, parameter.id]),
        );
        const setCharacterParameter = (name: string, value: boolean | number) => {
          const parameterId = parameterIdByName.get(name);
          if (parameterId) stepParameters[parameterId] = value;
        };
        const fireCharacterTrigger = (name: string) => {
          const parameterId = triggerIdByName.get(name);
          if (parameterId) stepTriggers.push(parameterId);
        };
        let runtimeRigRootAnchors: Record<string, { x: number; y: number }> | undefined;
        let runtimeSecondaryMotionKinematics: Record<string, {
          rootVelocityX: number;
          rootVelocityY: number;
          rootAccelerationX: number;
          rootAccelerationY: number;
        }> | undefined;

        const document = latestDocRef.current;
        const controllerRig = document.rigs?.find((rig) =>
          rig.id === latestCharacterRigIdRef.current &&
          rig.bones.some((bone) => bone.capabilities?.characterRoot === true)
        );
        if (controllerRig) {
          if (characterPhysicsRigIdRef.current !== controllerRig.id || !characterPhysicsStateRef.current) {
            characterPhysicsStateRef.current = createCharacterPhysicsState(
              controllerRig.rootAnchor.x - DEFAULT_CHARACTER_PHYSICS_CONFIG.rootAnchorOffsetX,
              controllerRig.rootAnchor.y - DEFAULT_CHARACTER_PHYSICS_CONFIG.rootAnchorOffsetY,
            );
            characterPhysicsRigIdRef.current = controllerRig.id;
            characterInputStateRef.current = createCharacterInputRuntimeState();
          }
          if (characterPhysicsWorldCacheRef.current?.document !== document) {
            characterPhysicsWorldCacheRef.current = {
              document,
              world: buildCharacterPhysicsWorld(document),
            };
          }

          const mapped = mapCharacterInput({
            keyboard: pressedCharacterKeysRef.current,
            keyboardMapping: latestKeyboardMappingRef.current,
            gamepads: readConnectedGamepadSnapshots(),
            defaultGamepadMapping: latestGamepadMappingRef.current,
          }, characterInputStateRef.current);
          characterInputStateRef.current = mapped.nextState;
          if (mapped.frame.connectedGamepadCount !== lastConnectedGamepadCountRef.current) {
            lastConnectedGamepadCountRef.current = mapped.frame.connectedGamepadCount;
            setConnectedGamepadCount(mapped.frame.connectedGamepadCount);
          }

          const previousPhysicsState = characterPhysicsStateRef.current;
          const physics = stepCharacterPhysics(
            previousPhysicsState,
            {
              moveX: mapped.frame.moveX,
              moveY: mapped.frame.moveY,
              jumpPressed: mapped.frame.jumpPressed,
              jumpHeld: mapped.frame.jumpHeld,
              runHeld: mapped.frame.runHeld,
            },
            characterPhysicsWorldCacheRef.current.world,
            deltaMs,
          );
          characterPhysicsStateRef.current = physics.state;
          runtimeRigRootAnchors = { [controllerRig.id]: physics.rootAnchor };
          const safeDeltaSeconds = Math.max(0.001, deltaMs / 1000);
          runtimeSecondaryMotionKinematics = {
            [controllerRig.id]: {
              rootVelocityX: physics.state.velocityX,
              rootVelocityY: physics.state.velocityY,
              rootAccelerationX: (physics.state.velocityX - previousPhysicsState.velocityX) / safeDeltaSeconds,
              rootAccelerationY: (physics.state.velocityY - previousPhysicsState.velocityY) / safeDeltaSeconds,
            },
          };
          setCharacterParameter('grounded', physics.contacts.grounded);
          setCharacterParameter(
            'moveSpeed',
            mapped.frame.runHeld && Math.abs(mapped.frame.moveX) > 0.05
              ? 2
              : Math.min(1, physics.normalizedMoveSpeed),
          );
          if (Math.abs(mapped.frame.moveX) > 0.05) setCharacterParameter('facing', physics.facing);
          setCharacterParameter('isRunning', mapped.frame.runHeld);
          setCharacterParameter('isCrouching', mapped.frame.crouchHeld);
          if (mapped.frame.jumpPressed) fireCharacterTrigger('jump');
          if (mapped.frame.attackPressed) fireCharacterTrigger('attack');
          if (mapped.frame.dashPressed) fireCharacterTrigger('dash');
          if (mapped.frame.hurtPressed) fireCharacterTrigger('hurt');
          if (mapped.frame.diePressed) fireCharacterTrigger('die');
        }

        const hasStepParameters = Object.keys(stepParameters).length > 0;
        const hasStepTriggers = stepTriggers.length > 0;
        const stepInputs =
          hasStepParameters || hasStepTriggers
            ? {
                ...(hasStepParameters ? { parameters: stepParameters } : {}),
                ...(hasStepTriggers ? { triggers: [...new Set(stepTriggers)] } : {}),
              }
            : undefined;

        const evaluated = evaluateStateMachineOnDocument(
          document,
          latestClipsRef.current,
          machine,
          current,
          deltaMs,
          stepInputs,
          {
            interactiveRigPoses: latestRigPosesRef.current,
            runtimeRigRootAnchors,
            secondaryMotionKinematics: runtimeSecondaryMotionKinematics,
            secondaryMotionStates: secondaryMotionStatesRef.current,
            facialByRigId: latestFacialInputsRef.current,
          },
        );

        secondaryMotionStatesRef.current = { ...evaluated.secondaryMotionStates };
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
      pressedCharacterKeysRef.current.clear();
      if (typeof window !== 'undefined') {
        window.removeEventListener('keydown', handleCharacterKeyDown);
        window.removeEventListener('keyup', handleCharacterKeyUp);
        window.removeEventListener('blur', handleCharacterWindowBlur);
      }
      if (clockRef.current === clock) {
        clockRef.current = null;
      }
    };
  }, [surfaceActive, isLivePlaying, activeMachine?.id, characterRigId, disposeClock]);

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
    secondaryMotionStatesRef.current = {};
    characterPhysicsStateRef.current = null;
    characterPhysicsRigIdRef.current = null;
    characterInputStateRef.current = createCharacterInputRuntimeState();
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
    secondaryMotionStatesRef.current = {};
    characterPhysicsStateRef.current = null;
    characterPhysicsRigIdRef.current = null;
    characterInputStateRef.current = createCharacterInputRuntimeState();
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
        {
          interactiveRigPoses: latestRigPosesRef.current,
          secondaryMotionStates: secondaryMotionStatesRef.current,
          facialByRigId: latestFacialInputsRef.current,
        },
      );
      secondaryMotionStatesRef.current = { ...evalReset.secondaryMotionStates };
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
          {
            interactiveRigPoses: latestRigPosesRef.current,
            secondaryMotionStates: secondaryMotionStatesRef.current,
            facialByRigId: latestFacialInputsRef.current,
          },
        );
        secondaryMotionStatesRef.current = { ...evaluated.secondaryMotionStates };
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

  const setFacialInput = useCallback((rigId: string, input: FacialAnimationInput) => {
    setFacialInputs((previous) => ({ ...previous, [rigId]: { ...input } }));
  }, []);

  const setCharacterKeyboardMapping = useCallback((mapping: Partial<CharacterKeyboardMapping>) => {
    setCharacterKeyboardMappingState((previous) => ({ ...previous, ...mapping }));
  }, []);

  const setCharacterGamepadMapping = useCallback((mapping: Partial<GamepadInputMapping>) => {
    setCharacterGamepadMappingState((previous) => ({ ...previous, ...mapping }));
  }, []);

  return {
    scopeMachines,
    characterRigId,
    connectedGamepadCount,
    facialInputs,
    setFacialInput,
    characterKeyboardMapping,
    setCharacterKeyboardMapping,
    characterGamepadMapping,
    setCharacterGamepadMapping,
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
