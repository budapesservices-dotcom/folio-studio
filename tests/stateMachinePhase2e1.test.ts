import { describe, expect, it } from 'vitest';
import {
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationStateMachine,
  type ComponentDefinition,
  type FolioDocument,
  type FolioProjectV2,
  type RigDefinition,
} from '../src/core/document/types';
import { createEmptyDocument, createInitialProject, createRectNode } from '../src/core/document/factory';
import { getActivePage } from '../src/core/document/project';
import { validateProject, validateProjectIncremental } from '../src/core/document/validation';
import { isAnimationStateMachine } from '../src/core/document/validation/stateMachine';
import {
  clearProjectRecoveryReport,
  getStateMachineRecoveryReport,
  migrateProjectToV2WithReport,
} from '../src/core/document/migrations';
import { analyzeProjectHealth } from '../src/engines/diagnostics/studioProfiler';
import { createEditorState } from '../src/app/editorReducer';
import { createCanonicalEditorStore } from '../src/app/editorStore';
import { createMainCanvasCommandClient } from '../src/app/mainCanvasCommandClient';
import {
  createComponentCanvasBufferProject,
  createComponentCanvasSyncAction,
} from '../src/app/componentCanvasSync';
import { createProjectExportSnapshot } from '../src/app/projectExport';
import {
  createStateMachineRuntimeState,
  fireStateMachineTrigger,
  getPreparedStateMachine,
  resetStateMachineRuntime,
  setStateMachineParameter,
  stepStateMachine,
  STATE_MACHINE_SNAPSHOT_SOURCE_ID,
} from '../src/engines/animation/stateMachine';
import {
  blendDocumentRigPoses,
  blendVisualMotionPoses,
  evaluateStateMachineOnComponentInstance,
  evaluateStateMachineOnDocument,
} from '../src/engines/animation/stateMachineEvaluator';
import { createRigidBoneBinding } from '../src/engines/rig';
import { RUNTIME_FEATURE_PARITY_MATRIX } from '../src/engines/prototype/parity';

const NOW_ISO = '2026-12-01T00:00:00.000Z';

function makeClip(
  id: string,
  pageId: string,
  overrides: Partial<AnimationClip> = {},
): AnimationClip {
  return {
    id,
    name: `Clip ${id}`,
    pageId,
    durationMs: 1000,
    loop: true,
    autoplay: false,
    tracks: [],
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ...overrides,
  };
}

function makeSimpleMachine(
  id: string,
  pageId: string,
  clipIdleId: string | null,
  clipWalkId: string | null,
  overrides: Partial<AnimationStateMachine> = {},
): AnimationStateMachine {
  return {
    id,
    name: `Machine ${id}`,
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    pageId,
    enabled: true,
    defaultStateId: 'st-idle',
    exitBehavior: 'hold-last-pose',
    parameters: [
      { id: 'p-moving', name: 'isMoving', type: 'boolean', defaultValue: false },
      { id: 'p-speed', name: 'speed', type: 'number', defaultValue: 0, min: 0, max: 10 },
      { id: 'p-jump', name: 'jump', type: 'trigger' },
    ],
    states: [
      {
        id: 'st-idle',
        name: 'Idle',
        clipId: clipIdleId,
        speed: 1,
        playbackMode: 'clip-default',
      },
      {
        id: 'st-walk',
        name: 'Walk',
        clipId: clipWalkId,
        speed: 1,
        playbackMode: 'loop',
      },
    ],
    transitions: [
      {
        id: 'tr-idle-walk',
        fromStateId: 'st-idle',
        toStateId: 'st-walk',
        conditions: [{ id: 'c-1', parameterId: 'p-moving', op: 'isTrue' }],
        hasExitTime: false,
        durationMs: 200,
        easing: 'linear',
        priority: 0,
        interruptionPolicy: 'none',
      },
      {
        id: 'tr-walk-idle',
        fromStateId: 'st-walk',
        toStateId: 'st-idle',
        conditions: [{ id: 'c-2', parameterId: 'p-moving', op: 'isFalse' }],
        hasExitTime: false,
        durationMs: 200,
        easing: 'linear',
        priority: 0,
        interruptionPolicy: 'none',
      },
    ],
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ...overrides,
  };
}


describe('State Machine input schema compatibility', () => {
  const baseMachine = makeSimpleMachine('machine-input-schema', 'page-input-schema', null, null);
  const input = {
    enabled: true,
    bindings: {
      moveX: [
        { device: 'keyboard' as const, code: 'KeyA', value: -1 as const },
        { device: 'keyboard' as const, code: 'KeyD', value: 1 as const },
        { device: 'gamepad-axis' as const, axis: 0, deadzone: 0.18, direction: 1 as const },
      ],
      jump: [
        { device: 'keyboard' as const, code: 'Space' },
        { device: 'gamepad-button' as const, button: 0, gamepadIndex: 0 },
      ],
      run: [{ device: 'gamepad-button' as const, button: 4 }],
    },
    parameterMap: {
      moveX: 'p-speed',
      jump: 'p-jump',
      run: 'p-moving',
    },
  };

  it('keeps legacy machines valid and device input disabled when the optional field is absent', () => {
    expect('input' in baseMachine).toBe(false);
    expect(isAnimationStateMachine(baseMachine)).toBe(true);
  });

  it('accepts valid keyboard/gamepad bindings and preserves them through JSON round-trip', () => {
    const machine = { ...baseMachine, input };
    expect(isAnimationStateMachine(machine)).toBe(true);

    const restored: unknown = JSON.parse(JSON.stringify(machine));
    expect(isAnimationStateMachine(restored)).toBe(true);
    if (isAnimationStateMachine(restored)) expect(restored.input).toEqual(input);
  });

  it('accepts a persisted but disabled input map without enabling device polling', () => {
    const machine = { ...baseMachine, input: { ...input, enabled: false } };
    expect(isAnimationStateMachine(machine)).toBe(true);
    expect(machine.input.enabled).toBe(false);
  });

  it('rejects invalid devices, axes, buttons, deadzones, action names, and parameter types', () => {
    const invalidCases: unknown[] = [
      { ...input, bindings: { moveX: [{ device: 'mouse', button: 0 }] } },
      { ...input, bindings: { moveX: [{ device: 'gamepad-axis', axis: 32 }] } },
      { ...input, bindings: { jump: [{ device: 'gamepad-button', button: 64 }] } },
      { ...input, bindings: { moveX: [{ device: 'gamepad-axis', axis: 0, deadzone: 1 }] } },
      { ...input, bindings: { moveZ: [{ device: 'keyboard', code: 'KeyW' }] } },
      { ...input, parameterMap: { moveX: 'p-moving' } },
      { ...input, enabled: true, extra: 'not-allowed' },
    ];

    for (const invalidInput of invalidCases) {
      expect(isAnimationStateMachine({ ...baseMachine, input: invalidInput })).toBe(false);
    }
  });
});

function createTwoBoneChainDoc(): {
  doc: FolioDocument;
  rig: RigDefinition;
  nodeId: string;
} {
  const rect = {
    ...createRectNode(0),
    id: 'arm-node',
    name: 'Arm Mesh',
    x: 100,
    y: 0,
    width: 20,
    height: 20,
    rotation: 0,
  };
  const rigDraft: RigDefinition = {
    id: 'rig-arm',
    name: 'Arm Rig',
    schemaVersion: 1,
    rootBoneId: 'bone-upper',
    rootAnchor: { x: 0, y: 0, pinned: true },
    bones: [
      {
        id: 'bone-upper',
        name: 'Upper',
        parentBoneId: null,
        attachRatio: 1,
        joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
        capabilities: { rigid: true },
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 100, scaleX: 1, scaleY: 1 },
      },
      {
        id: 'bone-lower',
        name: 'Lower',
        parentBoneId: 'bone-upper',
        attachRatio: 1,
        joint: { type: 'hinge', limits: { minRotationDeg: -180, maxRotationDeg: 180 } },
        capabilities: { rigid: true },
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 50, scaleX: 1, scaleY: 1 },
      },
    ],
    bindings: [],
  };
  const binding = createRigidBoneBinding(rigDraft, 'bone-upper', rect);
  const rig: RigDefinition = {
    ...rigDraft,
    bindings: [binding],
  };
  const doc: FolioDocument = {
    id: 'doc-rig',
    name: 'Rig Doc',
    width: 800,
    height: 600,
    background: '#ffffff',
    nodes: [rect],
    rigs: [rig],
  };
  return { doc, rig, nodeId: rect.id };
}

describe('Phase 2E.1 — State Machine Schema Validation & Incremental Parity', () => {
  it('validates clean Page and Component Master state machines and keeps validateProjectIncremental in sync', () => {
    const project = createInitialProject('SM Validation');
    const page = getActivePage(project);
    const clipIdle = makeClip('clip-idle', page.id);
    const clipWalk = makeClip('clip-walk', page.id);
    const machine = makeSimpleMachine('sm-page-1', page.id, clipIdle.id, clipWalk.id);

    const validProject: FolioProjectV2 = {
      ...project,
      animations: [clipIdle, clipWalk],
      stateMachines: [machine],
    };

    expect(validateProject(validProject).ok).toBe(true);
    expect(validateProjectIncremental(project, validProject).ok).toBe(true);

    // Mutate stateMachines to an invalid state while keeping pages identical:
    // validateProjectIncremental MUST catch the invalid stateMachines
    const invalidFastPath: FolioProjectV2 = {
      ...validProject,
      stateMachines: [
        {
          ...machine,
          defaultStateId: 'st-nonexistent',
        },
      ],
    };
    expect(validateProject(invalidFastPath).ok).toBe(false);
    expect(validateProjectIncremental(validProject, invalidFastPath).ok).toBe(false);
  });

  it('rejects reserved IDs, cross-page clips, operator mismatches, unconditional transitions, and duplicate enabled machines', () => {
    const base = createInitialProject('SM Rejections');
    const page1 = getActivePage(base);
    const page2 = {
      id: 'page-2',
      name: 'Page 2',
      route: '/page-2',
      document: createEmptyDocument('Page 2'),
    };
    const clipP1 = makeClip('clip-p1', page1.id);
    const clipP2 = makeClip('clip-p2', page2.id);

    const projectWithTwoPages: FolioProjectV2 = {
      ...base,
      pages: [page1, page2],
      animations: [clipP1, clipP2],
    };

    const baseMachine = makeSimpleMachine('sm-1', page1.id, clipP1.id, clipP1.id);

    // 1. Reserved state ID
    const reservedState: FolioProjectV2 = {
      ...projectWithTwoPages,
      stateMachines: [
        {
          ...baseMachine,
          states: [
            ...baseMachine.states,
            { id: STATE_MACHINE_ANY_STATE_ID, name: 'Bad', clipId: null, speed: 1, playbackMode: 'clip-default' },
          ],
        },
      ],
    };
    expect(validateProject(reservedState).ok).toBe(false);

    // 2. Cross-page clipId
    const crossPageClip: FolioProjectV2 = {
      ...projectWithTwoPages,
      stateMachines: [
        {
          ...baseMachine,
          states: [
            { ...baseMachine.states[0], clipId: clipP2.id },
            baseMachine.states[1],
          ],
        },
      ],
    };
    expect(validateProject(crossPageClip).ok).toBe(false);

    // 3. Operator mismatch (gt on boolean parameter)
    const operatorMismatch: FolioProjectV2 = {
      ...projectWithTwoPages,
      stateMachines: [
        {
          ...baseMachine,
          transitions: [
            {
              ...baseMachine.transitions[0],
              conditions: [{ id: 'c-bad', parameterId: 'p-moving', op: 'gt', value: 1 }],
            },
          ],
        },
      ],
    };
    expect(validateProject(operatorMismatch).ok).toBe(false);

    // 4. Unconditional __any__ transition
    const unconditionalAny: FolioProjectV2 = {
      ...projectWithTwoPages,
      stateMachines: [
        {
          ...baseMachine,
          transitions: [
            {
              id: 'tr-any-bad',
              fromStateId: STATE_MACHINE_ANY_STATE_ID,
              toStateId: 'st-walk',
              conditions: [],
              hasExitTime: false,
              durationMs: 100,
              easing: 'linear',
              priority: 0,
              interruptionPolicy: 'none',
            },
          ],
        },
      ],
    };
    expect(validateProject(unconditionalAny).ok).toBe(false);

    // 5. Unconditional regular transition with hasExitTime: false
    const unconditionalRegular: FolioProjectV2 = {
      ...projectWithTwoPages,
      stateMachines: [
        {
          ...baseMachine,
          transitions: [
            {
              ...baseMachine.transitions[0],
              conditions: [],
              hasExitTime: false,
            },
          ],
        },
      ],
    };
    expect(validateProject(unconditionalRegular).ok).toBe(false);

    // 6. Two enabled machines on the same page
    const duplicateEnabled: FolioProjectV2 = {
      ...projectWithTwoPages,
      stateMachines: [
        baseMachine,
        makeSimpleMachine('sm-2', page1.id, clipP1.id, clipP1.id, { enabled: true }),
      ],
    };
    expect(validateProject(duplicateEnabled).ok).toBe(false);

    // 7. Invalid speed / durationMs / priority
    const badSpeed: FolioProjectV2 = {
      ...projectWithTwoPages,
      stateMachines: [
        {
          ...baseMachine,
          states: [{ ...baseMachine.states[0], speed: 0 }, baseMachine.states[1]],
        },
      ],
    };
    expect(validateProject(badSpeed).ok).toBe(false);

    const badDuration: FolioProjectV2 = {
      ...projectWithTwoPages,
      stateMachines: [
        {
          ...baseMachine,
          transitions: [{ ...baseMachine.transitions[0], durationMs: 20000 }],
        },
      ],
    };
    expect(validateProject(badDuration).ok).toBe(false);
  });
});

describe('Phase 2E.1 — .flop v2 Backward Compatibility, Migration Recovery & Diagnostics', () => {
  it('loads legacy .flop v2 projects without stateMachines with mutated: false', () => {
    const legacy = createInitialProject('Legacy V2');
    clearProjectRecoveryReport(legacy.metadata.id);
    const result = migrateProjectToV2WithReport(structuredClone(legacy));
    expect(result.mutated).toBe(false);
    expect(result.stateMachineRecovery.recovered).toBe(false);
    expect(result.project.stateMachines).toBeUndefined();
    expect(validateProject(result.project).ok).toBe(true);
  });

  it('recovers malformed/dangling state machines non-destructively and surfaces diagnostics in studioProfiler', () => {
    const base = createInitialProject('Corrupted SM Project');
    const page = getActivePage(base);
    const clipValid = makeClip('clip-ok', page.id);
    const compClip = makeClip('comp-clip-1', 'component-master');
    const compMachine = makeSimpleMachine('sm-comp-1', 'wrong-page-id', compClip.id, 'missing-comp-clip');
    const compDef: ComponentDefinition = {
      id: 'comp-1',
      name: 'Button',
      scope: 'global',
      document: {
        id: 'doc-comp-1',
        name: 'Button Doc',
        width: 120,
        height: 44,
        background: '#ffffff',
        nodes: [createRectNode(0)],
      },
      animations: [compClip],
      stateMachines: [{
        ...compMachine,
        layer: { blendMode: 'additive', weight: 0.65, priority: 3 },
        states: compMachine.states.map((state) =>
          state.id === 'st-walk' ? { ...state, blendMode: 'additive' } : state,
        ),
      }],
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    };

    const pageMachine = makeSimpleMachine('sm-p1-a', page.id, clipValid.id, 'deleted-clip-id');
    const rawCorrupted = structuredClone({
      ...base,
      animations: [clipValid],
      components: [compDef],
      stateMachines: [
        {
          ...pageMachine,
          layer: { blendMode: 'additive', weight: 0.7, priority: 5 },
          states: pageMachine.states.map((state) =>
            state.id === 'st-walk' ? { ...state, blendMode: 'additive' } : state,
          ),
          defaultStateId: 'missing-default',
          transitions: [
            {
              id: 'tr-broken-target',
              fromStateId: 'st-idle',
              toStateId: 'ghost-state',
              conditions: [{ id: 'cb1', parameterId: 'p-moving', op: 'isTrue' as const }],
              hasExitTime: false,
              durationMs: 100,
              easing: 'linear' as const,
              priority: 0,
              interruptionPolicy: 'none' as const,
            },
            {
              id: 'tr-valid',
              fromStateId: 'st-idle',
              toStateId: 'st-walk',
              conditions: [{ id: 'cb2', parameterId: 'p-moving', op: 'isTrue' as const }],
              hasExitTime: false,
              durationMs: 150,
              easing: 'linear' as const,
              priority: 0,
              interruptionPolicy: 'none' as const,
            },
          ],
        },
        makeSimpleMachine('sm-p1-b', page.id, clipValid.id, null, { enabled: true }),
      ],
    });

    clearProjectRecoveryReport(base.metadata.id);
    const migrated = migrateProjectToV2WithReport(rawCorrupted);

    expect(migrated.mutated).toBe(true);
    expect(migrated.stateMachineRecovery.recovered).toBe(true);
    expect(migrated.stateMachineRecovery.unboundClipStateCount).toBeGreaterThanOrEqual(2);
    expect(migrated.stateMachineRecovery.repairedDefaultStateCount).toBe(1);
    expect(migrated.stateMachineRecovery.droppedTransitionCount).toBe(1);
    expect(migrated.stateMachineRecovery.disabledDuplicateMachineCount).toBe(1);
    expect(validateProject(migrated.project).ok).toBe(true);

    // Component master pageId normalized to 'component-master' & missing clip unbound to null
    const recoveredCompSm = migrated.project.components[0]?.stateMachines?.[0];
    expect(recoveredCompSm?.pageId).toBe('component-master');
    expect(recoveredCompSm?.states.find((s) => s.id === 'st-walk')?.clipId).toBeNull();
    expect(recoveredCompSm?.layer?.blendMode).toBe('additive');
    expect(recoveredCompSm?.states.find((s) => s.id === 'st-walk')?.blendMode).toBe('additive');

    // Additive layer and per-state pose mode survive recovery even when a state's source clip is unbound.
    const recoveredPageSm = migrated.project.stateMachines?.[0];
    expect(recoveredPageSm?.layer?.blendMode).toBe('additive');
    expect(recoveredPageSm?.states.find((state) => state.id === 'st-walk')?.blendMode).toBe('additive');

    // Second page machine demoted to enabled: false
    expect(migrated.project.stateMachines?.[0]?.enabled).toBe(true);
    expect(migrated.project.stateMachines?.[1]?.enabled).toBe(false);

    // Recorded recovery report & Studio Diagnostics check
    const storedReport = getStateMachineRecoveryReport(migrated.project.metadata.id);
    expect(storedReport?.recovered).toBe(true);

    const health = analyzeProjectHealth(migrated.project);
    expect(health.stateMachineCount).toBe(3);
    expect(health.stateMachineRecovery?.recovered).toBe(true);
    expect(health.checks.some((c) => c.id === 'state-machine-recovery')).toBe(true);
  });
});

describe('Phase 2E.1 — Native Commands, Delta History Undo/Redo, Coalescing & Atomic Clip-Delete Unbinding', () => {
  it('executes create/update/delete commands with preconditions, coalescing, and full Undo/Redo', () => {
    const base = createInitialProject('SM Commands');
    const page = getActivePage(base);
    const clipIdle = makeClip('clip-idle', page.id);
    const clipWalk = makeClip('clip-walk', page.id);
    const projectWithClips: FolioProjectV2 = {
      ...base,
      animations: [clipIdle, clipWalk],
    };

    const store = createCanonicalEditorStore(createEditorState(projectWithClips));
    const client = createMainCanvasCommandClient(store);

    const sm1 = makeSimpleMachine('sm-1', page.id, clipIdle.id, clipWalk.id);

    // Precondition: invalid clip reference rejected
    const badClipRes = client.createStateMachine({
      ...sm1,
      id: 'sm-bad-clip',
      states: [{ ...sm1.states[0], clipId: 'nonexistent-clip' }, sm1.states[1]],
    });
    expect(badClipRes.status).toBe('rejected');
    expect(badClipRes.code).toBe('INVALID_REFERENCE');

    // Precondition: missing page rejected
    const badPageRes = client.createStateMachine({
      ...sm1,
      id: 'sm-bad-page',
      pageId: 'nonexistent-page',
    });
    expect(badPageRes.status).toBe('rejected');
    expect(badPageRes.code).toBe('TARGET_NOT_FOUND');

    // Create valid machine
    const createRes = client.createStateMachine(sm1);
    expect(createRes.status).toBe('applied');
    expect(store.getSnapshot().editorState.project.stateMachines).toHaveLength(1);

    // Duplicate ID rejected
    const dupIdRes = client.createStateMachine({ ...sm1, enabled: false });
    expect(dupIdRes.status).toBe('rejected');
    expect(dupIdRes.code).toBe('PRECONDITION_FAILED');

    // Second enabled machine on same page rejected
    const secondEnabledRes = client.createStateMachine(
      makeSimpleMachine('sm-2', page.id, clipIdle.id, null, { enabled: true }),
    );
    expect(secondEnabledRes.status).toBe('rejected');
    expect(secondEnabledRes.code).toBe('PRECONDITION_FAILED');

    // Coalesced updates merge into ONE undo step
    const upd1 = client.updateStateMachine({ ...sm1, name: 'Renamed 1' }, 'Rename SM', 'sm-rename-1');
    const upd2 = client.updateStateMachine({ ...sm1, name: 'Renamed 2' }, 'Rename SM', 'sm-rename-1');
    expect(upd1.status).toBe('applied');
    expect(upd2.status).toBe('applied');
    expect(store.getSnapshot().editorState.project.stateMachines?.[0]?.name).toBe('Renamed 2');

    // Undo once should revert BOTH coalesced updates back to original name
    expect(client.undo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.stateMachines?.[0]?.name).toBe('Machine sm-1');

    // Redo restores coalesced final name
    expect(client.redo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.stateMachines?.[0]?.name).toBe('Renamed 2');

    // Delete machine
    const delRes = client.deleteStateMachine(sm1.id);
    expect(delRes.status).toBe('applied');
    expect(store.getSnapshot().editorState.project.stateMachines).toBeUndefined();

    // Delete missing machine -> TARGET_NOT_FOUND
    const delMissing = client.deleteStateMachine(sm1.id);
    expect(delMissing.status).toBe('rejected');
    expect(delMissing.code).toBe('TARGET_NOT_FOUND');

    // Undo delete -> machine returns
    expect(client.undo().status).toBe('applied');
    expect(store.getSnapshot().editorState.project.stateMachines).toHaveLength(1);

    // Atomic clip deletion unbinds clipId -> null and Undo restores BOTH clip and binding!
    const delClipRes = client.deleteAnimationClip(clipWalk.id);
    expect(delClipRes.status).toBe('applied');
    const afterClipDelete = store.getSnapshot().editorState.project;
    expect(afterClipDelete.animations?.some((c) => c.id === clipWalk.id)).toBe(false);
    expect(
      afterClipDelete.stateMachines?.[0]?.states.find((s) => s.id === 'st-walk')?.clipId,
    ).toBeNull();
    expect(validateProject(afterClipDelete).ok).toBe(true);

    expect(client.undo().status).toBe('applied');
    const afterUndoClipDelete = store.getSnapshot().editorState.project;
    expect(afterUndoClipDelete.animations?.some((c) => c.id === clipWalk.id)).toBe(true);
    expect(
      afterUndoClipDelete.stateMachines?.[0]?.states.find((s) => s.id === 'st-walk')?.clipId,
    ).toBe(clipWalk.id);
  });

  it('syncs Component Master stateMachines through Component Canvas buffer, component.sync-document, and projectExport overlay', () => {
    const base = createInitialProject('Component SM Sync');
    const compClip = makeClip('comp-clip-idle', 'component-master');
    const compMachine = makeSimpleMachine('sm-comp-1', 'component-master', compClip.id, null);
    const compDef: ComponentDefinition = {
      id: 'comp-hero',
      name: 'Hero Card',
      scope: 'global',
      document: {
        id: 'doc-comp-hero',
        name: 'Hero Card',
        width: 240,
        height: 160,
        background: '#ffffff',
        nodes: [createRectNode(0)],
      },
      animations: [compClip],
      stateMachines: [compMachine],
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    };
    const projectWithComp: FolioProjectV2 = {
      ...base,
      components: [compDef],
    };
    expect(validateProject(projectWithComp).ok).toBe(true);

    // Create Component Canvas buffer project
    const buffer = createComponentCanvasBufferProject(compDef);
    expect(buffer.stateMachines).toHaveLength(1);
    expect(buffer.stateMachines?.[0]?.pageId).toBe(buffer.pages[0].id);

    // Simulate editing the state machine in Component Canvas
    const editedBuffer: FolioProjectV2 = {
      ...buffer,
      stateMachines: [
        {
          ...buffer.stateMachines![0],
          name: 'Updated Component SM',
        },
      ],
    };

    // Export snapshot overlay while Component Canvas is open
    const exportSnap = createProjectExportSnapshot(projectWithComp, compDef.id, editedBuffer);
    const exportedComp = exportSnap.components.find((c) => c.id === compDef.id);
    expect(exportedComp?.stateMachines?.[0]?.name).toBe('Updated Component SM');
    expect(exportedComp?.stateMachines?.[0]?.pageId).toBe('component-master');
    expect(validateProject(exportSnap).ok).toBe(true);

    // Sync back via component.sync-document native command
    const store = createCanonicalEditorStore(createEditorState(projectWithComp));
    const client = createMainCanvasCommandClient(store);
    const syncAction = createComponentCanvasSyncAction(
      compDef,
      editedBuffer.pages[0].document,
      undefined,
      editedBuffer.animations,
      editedBuffer.stateMachines,
    );
    expect(syncAction).not.toBeNull();
    const syncRes = client.syncComponentDocument({
      componentId: syncAction!.componentId,
      document: syncAction!.document,
      animations: syncAction!.animations,
      stateMachines: syncAction!.stateMachines,
      updatedAt: syncAction!.updatedAt,
      expectedUpdatedAt: syncAction!.expectedUpdatedAt,
      expectedMasterDocument: syncAction!.expectedMasterDocument,
    });
    expect(syncRes.status).toBe('applied');
    const syncedComp = store.getSnapshot().editorState.project.components.find((c) => c.id === compDef.id);
    expect(syncedComp?.stateMachines?.[0]?.name).toBe('Updated Component SM');
    expect(syncedComp?.stateMachines?.[0]?.pageId).toBe('component-master');
    expect(validateProject(store.getSnapshot().editorState.project).ok).toBe(true);
  });
});

describe('Phase 2E.1 — Deterministic State Machine Runtime (stepStateMachine)', () => {
  it('caches PreparedStateMachine via WeakMap and executes deterministic transitions with Boolean, Number (1e-6 epsilon & clamp), and Trigger semantics', () => {
    const clipA = makeClip('clip-a', 'page-1', { durationMs: 1000 });
    const clipB = makeClip('clip-b', 'page-1', { durationMs: 1000 });
    const clipC = makeClip('clip-c', 'page-1', { durationMs: 500, loop: false });

    const machine: AnimationStateMachine = {
      id: 'sm-runtime',
      name: 'Runtime SM',
      schemaVersion: 1,
      pageId: 'page-1',
      enabled: true,
      defaultStateId: 'st-a',
      exitBehavior: 'hold-last-pose',
      parameters: [
        { id: 'p-flag', name: 'flag', type: 'boolean', defaultValue: false },
        { id: 'p-num', name: 'num', type: 'number', defaultValue: 0, min: 0, max: 10 },
        { id: 'p-trig', name: 'go', type: 'trigger' },
      ],
      states: [
        { id: 'st-a', name: 'A', clipId: clipA.id, speed: 1, playbackMode: 'loop' },
        { id: 'st-b', name: 'B', clipId: clipB.id, speed: 1, playbackMode: 'loop' },
        { id: 'st-c', name: 'C', clipId: clipC.id, speed: 1, playbackMode: 'once' },
      ],
      transitions: [
        {
          id: 'tr-a-b',
          fromStateId: 'st-a',
          toStateId: 'st-b',
          conditions: [
            { id: 'c1', parameterId: 'p-flag', op: 'isTrue' },
            { id: 'c2', parameterId: 'p-num', op: 'eq', value: 10 },
          ],
          hasExitTime: false,
          durationMs: 100,
          easing: 'linear',
          priority: 1,
          interruptionPolicy: 'none',
        },
        {
          id: 'tr-b-c',
          fromStateId: 'st-b',
          toStateId: 'st-c',
          conditions: [{ id: 'c3', parameterId: 'p-trig', op: 'fired' }],
          hasExitTime: false,
          durationMs: 0,
          easing: 'linear',
          priority: 1,
          interruptionPolicy: 'none',
        },
      ],
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    };

    // WeakMap cache identity
    const p1 = getPreparedStateMachine(machine);
    const p2 = getPreparedStateMachine(machine);
    expect(p1).toBe(p2);

    const clips = [clipA, clipB, clipC];
    const init = createStateMachineRuntimeState(machine);

    // Number clamping (999 -> 10) + epsilon tolerance (9.9999995 == 10 within 1e-6)
    let state = setStateMachineParameter(machine, init, 'p-num', 999);
    expect(state.parameters['p-num']).toBe(10);
    state = setStateMachineParameter(machine, init, 'p-num', 9.9999995);
    state = setStateMachineParameter(machine, state, 'p-flag', true);

    // Fire trigger before B is active: trigger is NOT consumed by tr-a-b and MUST clear at end of tick!
    state = fireStateMachineTrigger(machine, state, 'p-trig');
    // Tick 1 starts transition A -> B (elapsedMs=0, alpha=0 per Section 7.2)
    const step1 = stepStateMachine(machine, state, clips, 0);
    expect(step1.nextState.activeTransition?.transitionId).toBe('tr-a-b');
    expect(step1.nextState.activeTransition?.alpha).toBeCloseTo(0, 5);
    expect(step1.nextState.pendingTriggers).toHaveLength(0);

    // Tick 2 advances 50ms into 100ms linear transition => alpha = 0.5
    const step1Mid = stepStateMachine(machine, step1.nextState, clips, 50);
    expect(step1Mid.nextState.activeTransition?.transitionId).toBe('tr-a-b');
    expect(step1Mid.nextState.activeTransition?.alpha).toBeCloseTo(0.5, 5);

    // Tick 3 completes transition A -> B (+50ms => elapsedMs=100 >= 100)
    const step2 = stepStateMachine(machine, step1Mid.nextState, clips, 50);
    expect(step2.nextState.activeTransition).toBeNull();
    expect(step2.nextState.activeStateId).toBe('st-b');
    expect(step2.events.some((e) => e.type === 'transition-complete')).toBe(true);

    // Now fire trigger in B -> instant transition to C, trigger consumed
    const step3 = stepStateMachine(machine, step2.nextState, clips, 16, {
      triggers: ['p-trig'],
    });
    expect(step3.nextState.activeStateId).toBe('st-c');
    expect(step3.nextState.pendingTriggers).toHaveLength(0);

    // Bit-for-bit determinism check
    const replay1 = stepStateMachine(machine, state, clips, 50);
    const replay2 = stepStateMachine(machine, state, clips, 50);
    expect(replay1).toEqual(replay2);
  });

  it('handles Exit Time (non-looping, looping, and large dtMs crossing)', () => {
    const clipOnce = makeClip('clip-once', 'page-1', { durationMs: 400, loop: false });
    const clipLoop = makeClip('clip-loop', 'page-1', { durationMs: 400, loop: true });
    const machine: AnimationStateMachine = {
      id: 'sm-exit-time',
      name: 'Exit Time SM',
      schemaVersion: 1,
      pageId: 'page-1',
      enabled: true,
      defaultStateId: 'st-once',
      exitBehavior: 'hold-last-pose',
      parameters: [{ id: 'p-go', name: 'go', type: 'boolean', defaultValue: false }],
      states: [
        { id: 'st-once', name: 'Once', clipId: clipOnce.id, speed: 1, playbackMode: 'once' },
        { id: 'st-loop', name: 'Loop', clipId: clipLoop.id, speed: 1, playbackMode: 'loop' },
      ],
      transitions: [
        {
          id: 'tr-once-loop',
          fromStateId: 'st-once',
          toStateId: 'st-loop',
          conditions: [],
          hasExitTime: true,
          exitTimeNormalized: 0.75, // 300ms
          durationMs: 0,
          easing: 'linear',
          priority: 0,
          interruptionPolicy: 'none',
        },
        {
          id: 'tr-loop-once',
          fromStateId: 'st-loop',
          toStateId: 'st-once',
          conditions: [{ id: 'c1', parameterId: 'p-go', op: 'isTrue' }],
          hasExitTime: true,
          exitTimeNormalized: 0.5, // 200ms within each 400ms cycle
          durationMs: 0,
          easing: 'linear',
          priority: 0,
          interruptionPolicy: 'none',
        },
      ],
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    };

    const clips = [clipOnce, clipLoop];
    let st = createStateMachineRuntimeState(machine);
    // At 200ms (< 300ms), exit time not reached
    st = stepStateMachine(machine, st, clips, 200).nextState;
    expect(st.activeStateId).toBe('st-once');
    // At +150ms (350ms >= 300ms), exit time fires
    st = stepStateMachine(machine, st, clips, 150).nextState;
    expect(st.activeStateId).toBe('st-loop');

    // In looping state, jump across an entire cycle with a large dtMs (e.g. 500ms) while p-go is true
    st = stepStateMachine(machine, st, clips, 500, { parameters: { 'p-go': true } }).nextState;
    expect(st.activeStateId).toBe('st-once');
  });

  it('enforces 4-tier priority tie-breaking (priority > specific over __any__ > authoring index > id) and canTransitionToSelf', () => {
    const clip = makeClip('clip-1', 'page-1');
    const machine: AnimationStateMachine = {
      id: 'sm-priority',
      name: 'Priority SM',
      schemaVersion: 1,
      pageId: 'page-1',
      enabled: true,
      defaultStateId: 'st-a',
      exitBehavior: 'hold-last-pose',
      parameters: [{ id: 'p-go', name: 'go', type: 'boolean', defaultValue: true }],
      states: [
        { id: 'st-a', name: 'A', clipId: clip.id, speed: 1, playbackMode: 'loop' },
        { id: 'st-b', name: 'B', clipId: clip.id, speed: 1, playbackMode: 'loop' },
        { id: 'st-c', name: 'C', clipId: clip.id, speed: 1, playbackMode: 'loop' },
      ],
      transitions: [
        {
          id: 'tr-any-c',
          fromStateId: STATE_MACHINE_ANY_STATE_ID,
          toStateId: 'st-c',
          conditions: [{ id: 'c1', parameterId: 'p-go', op: 'isTrue' }],
          hasExitTime: false,
          durationMs: 100,
          easing: 'linear',
          priority: 5, // Same priority as specific tr-a-b, but __any__ loses tie to specific!
          interruptionPolicy: 'none',
        },
        {
          id: 'tr-a-b',
          fromStateId: 'st-a',
          toStateId: 'st-b',
          conditions: [{ id: 'c2', parameterId: 'p-go', op: 'isTrue' }],
          hasExitTime: false,
          durationMs: 100,
          easing: 'linear',
          priority: 5,
          interruptionPolicy: 'none',
        },
        {
          id: 'tr-any-self-blocked',
          fromStateId: STATE_MACHINE_ANY_STATE_ID,
          toStateId: 'st-a',
          conditions: [{ id: 'c3', parameterId: 'p-go', op: 'isTrue' }],
          hasExitTime: false,
          durationMs: 100,
          easing: 'linear',
          priority: 100, // Higher priority, but canTransitionToSelf defaults to false!
          interruptionPolicy: 'none',
        },
      ],
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    };

    const init = createStateMachineRuntimeState(machine);
    const res = stepStateMachine(machine, init, [clip], 16);
    expect(res.nextState.activeTransition?.transitionId).toBe('tr-a-b');
    expect(res.nextState.activeTransition?.toStateId).toBe('st-b');
  });

  it('implements all 4 interruption policies (none, source-only, destination-only, any) with single-snapshot freeze', () => {
    const clip = makeClip('clip-1', 'page-1');
    const makeInterruptMachine = (
      policy: 'none' | 'source-only' | 'destination-only' | 'any',
    ): AnimationStateMachine => ({
      id: `sm-int-${policy}`,
      name: `Interrupt ${policy}`,
      schemaVersion: 1,
      pageId: 'page-1',
      enabled: true,
      defaultStateId: 'st-a',
      exitBehavior: 'hold-last-pose',
      parameters: [
        { id: 'p-ab', name: 'ab', type: 'boolean', defaultValue: true },
        { id: 'p-ac', name: 'ac', type: 'boolean', defaultValue: false },
        { id: 'p-bc', name: 'bc', type: 'boolean', defaultValue: false },
      ],
      states: [
        { id: 'st-a', name: 'A', clipId: clip.id, speed: 1, playbackMode: 'loop' },
        { id: 'st-b', name: 'B', clipId: clip.id, speed: 1, playbackMode: 'loop' },
        { id: 'st-c', name: 'C', clipId: clip.id, speed: 1, playbackMode: 'loop' },
      ],
      transitions: [
        {
          id: 'tr-a-b',
          fromStateId: 'st-a',
          toStateId: 'st-b',
          conditions: [{ id: 'c1', parameterId: 'p-ab', op: 'isTrue' }],
          hasExitTime: false,
          durationMs: 200,
          easing: 'linear',
          priority: 0,
          interruptionPolicy: policy,
        },
        {
          id: 'tr-a-c',
          fromStateId: 'st-a',
          toStateId: 'st-c',
          conditions: [{ id: 'c2', parameterId: 'p-ac', op: 'isTrue' }],
          hasExitTime: false,
          durationMs: 200,
          easing: 'linear',
          priority: 5,
          interruptionPolicy: 'any',
        },
        {
          id: 'tr-b-c',
          fromStateId: 'st-b',
          toStateId: 'st-c',
          conditions: [{ id: 'c3', parameterId: 'p-bc', op: 'isTrue' }],
          hasExitTime: false,
          durationMs: 200,
          easing: 'linear',
          priority: 5,
          interruptionPolicy: 'any',
        },
      ],
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    });

    // 'none': ignores both source and destination transitions while in flight
    {
      const m = makeInterruptMachine('none');
      let st = stepStateMachine(m, createStateMachineRuntimeState(m), [clip], 50).nextState;
      expect(st.activeTransition?.transitionId).toBe('tr-a-b');
      st = stepStateMachine(m, st, [clip], 50, {
        parameters: { 'p-ac': true, 'p-bc': true },
      }).nextState;
      expect(st.activeTransition?.transitionId).toBe('tr-a-b');
    }

    // 'source-only': interrupts on tr-a-c (source), ignores tr-b-c (destination)
    {
      const m = makeInterruptMachine('source-only');
      const started = stepStateMachine(m, createStateMachineRuntimeState(m), [clip], 50).nextState;
      const ignoredDest = stepStateMachine(m, started, [clip], 50, {
        parameters: { 'p-bc': true },
      }).nextState;
      expect(ignoredDest.activeTransition?.transitionId).toBe('tr-a-b');

      const interruptedSrc = stepStateMachine(m, started, [clip], 50, {
        parameters: { 'p-ac': true },
      });
      expect(interruptedSrc.nextState.activeTransition?.transitionId).toBe('tr-a-c');
      expect(interruptedSrc.nextState.activeTransition?.fromStateId).toBe(
        STATE_MACHINE_SNAPSHOT_SOURCE_ID,
      );
      expect(interruptedSrc.events.some((e) => e.type === 'transition-interrupted')).toBe(true);
    }

    // 'destination-only': interrupts on tr-b-c (destination), ignores tr-a-c (source)
    {
      const m = makeInterruptMachine('destination-only');
      const started = stepStateMachine(m, createStateMachineRuntimeState(m), [clip], 50).nextState;
      const ignoredSrc = stepStateMachine(m, started, [clip], 50, {
        parameters: { 'p-ac': true },
      }).nextState;
      expect(ignoredSrc.activeTransition?.transitionId).toBe('tr-a-b');

      const interruptedDest = stepStateMachine(m, started, [clip], 50, {
        parameters: { 'p-bc': true },
      });
      expect(interruptedDest.nextState.activeTransition?.transitionId).toBe('tr-b-c');
      expect(interruptedDest.nextState.activeTransition?.fromStateId).toBe(
        STATE_MACHINE_SNAPSHOT_SOURCE_ID,
      );
    }

    // 'any': interrupts on destination or source cleanly without cascading
    {
      const m = makeInterruptMachine('any');
      const started = stepStateMachine(m, createStateMachineRuntimeState(m), [clip], 50).nextState;
      const interrupted = stepStateMachine(m, started, [clip], 50, {
        parameters: { 'p-bc': true },
      });
      expect(interrupted.nextState.activeTransition?.transitionId).toBe('tr-b-c');
      expect(interrupted.nextState.activeTransition?.fromStateId).toBe(
        STATE_MACHINE_SNAPSHOT_SOURCE_ID,
      );
    }
  });

  it('supports all 3 exitBehavior modes (hold-last-pose, reset-to-rest, restart-entry), MAX_TRANSITIONS_PER_TICK=4 guard, and invalid-state recovery', () => {
    const clip = makeClip('clip-1', 'page-1');
    const makeExitMachine = (
      exitBehavior: 'hold-last-pose' | 'reset-to-rest' | 'restart-entry',
    ): AnimationStateMachine => ({
      id: `sm-exit-${exitBehavior}`,
      name: `Exit ${exitBehavior}`,
      schemaVersion: 1,
      pageId: 'page-1',
      enabled: true,
      defaultStateId: 'st-a',
      exitBehavior,
      parameters: [{ id: 'p-done', name: 'done', type: 'boolean', defaultValue: true }],
      states: [{ id: 'st-a', name: 'A', clipId: clip.id, speed: 1, playbackMode: 'loop' }],
      transitions: [
        {
          id: 'tr-exit',
          fromStateId: 'st-a',
          toStateId: STATE_MACHINE_EXIT_STATE_ID,
          conditions: [{ id: 'c1', parameterId: 'p-done', op: 'isTrue' }],
          hasExitTime: false,
          durationMs: 0,
          easing: 'linear',
          priority: 0,
          interruptionPolicy: 'none',
        },
      ],
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    });

    // hold-last-pose
    {
      const m = makeExitMachine('hold-last-pose');
      const res = stepStateMachine(m, createStateMachineRuntimeState(m), [clip], 100);
      expect(res.nextState.exited).toBe(true);
      expect(res.nextState.exitBehaviorApplied).toBe('hold-last-pose');
      expect(res.nextState.exitHeldClipId).toBe(clip.id);
      expect(res.events.some((e) => e.type === 'machine-exit')).toBe(true);
    }

    // reset-to-rest
    {
      const m = makeExitMachine('reset-to-rest');
      const res = stepStateMachine(m, createStateMachineRuntimeState(m), [clip], 100);
      expect(res.nextState.exited).toBe(true);
      expect(res.nextState.exitBehaviorApplied).toBe('reset-to-rest');
    }

    // restart-entry
    {
      const m = makeExitMachine('restart-entry');
      const res = stepStateMachine(m, createStateMachineRuntimeState(m), [clip], 100);
      expect(res.nextState.exited).toBe(false);
      expect(res.nextState.activeStateId).toBe('st-a');
      expect(res.nextState.activeStateTimeMs).toBe(0);
    }

    // MAX_TRANSITIONS_PER_TICK = 4 infinite-loop guard
    {
      const cycleMachine: AnimationStateMachine = {
        id: 'sm-cycle',
        name: 'Cycle Guard',
        schemaVersion: 1,
        pageId: 'page-1',
        enabled: true,
        defaultStateId: 'st-a',
        exitBehavior: 'hold-last-pose',
        parameters: [{ id: 'p-true', name: 'always', type: 'boolean', defaultValue: true }],
        states: [
          { id: 'st-a', name: 'A', clipId: null, speed: 1, playbackMode: 'loop' },
          { id: 'st-b', name: 'B', clipId: null, speed: 1, playbackMode: 'loop' },
        ],
        transitions: [
          {
            id: 'tr-ab',
            fromStateId: 'st-a',
            toStateId: 'st-b',
            conditions: [{ id: 'c1', parameterId: 'p-true', op: 'isTrue' }],
            hasExitTime: false,
            durationMs: 0,
            easing: 'linear',
            priority: 0,
            interruptionPolicy: 'none',
          },
          {
            id: 'tr-ba',
            fromStateId: 'st-b',
            toStateId: 'st-a',
            conditions: [{ id: 'c2', parameterId: 'p-true', op: 'isTrue' }],
            hasExitTime: false,
            durationMs: 0,
            easing: 'linear',
            priority: 0,
            interruptionPolicy: 'none',
          },
        ],
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      };
      const res = stepStateMachine(cycleMachine, createStateMachineRuntimeState(cycleMachine), [], 16);
      expect(res.recoveryWarnings.some((w) => w.code === 'max-transitions-per-tick')).toBe(true);
    }

    // Invalid state recovery (NaN dtMs, missing active state, empty states)
    {
      const m = makeExitMachine('hold-last-pose');
      const badDt = stepStateMachine(m, createStateMachineRuntimeState(m), [clip], Number.NaN);
      expect(badDt.recoveryWarnings.some((w) => w.code === 'non-finite-dt')).toBe(true);

      const badActiveState = {
        ...createStateMachineRuntimeState(m),
        activeStateId: 'ghost-state',
      };
      const recovered = stepStateMachine(m, badActiveState, [clip], 0, {
        parameters: { 'p-done': false },
      });
      expect(recovered.recoveryWarnings.some((w) => w.code === 'missing-active-state')).toBe(true);
      expect(recovered.nextState.activeStateId).toBe('st-a');

      const resetState = resetStateMachineRuntime(m);
      expect(resetState.activeStateId).toBe('st-a');
      expect(resetState.exited).toBe(false);
    }
  });
});

describe('Phase 2E.1 — Unified Motion & Pre-FK Bone Rig Blending + Multi-Instance Isolation', () => {
  it('blends bone poses in pre-FK joint space (exact 45 deg rotation with preserved bone length, zero chord shortening) and never mutates canonical AST', () => {
    const { doc, rig, nodeId } = createTwoBoneChainDoc();
    const docSnapshotBefore = structuredClone(doc);

    const clip0 = makeClip('clip-rot-0', 'page-1', {
      durationMs: 1000,
      tracks: [
        {
          id: 'tr-opacity',
          targetNodeId: nodeId,
          property: 'opacity',
          keyframes: [
            { id: 'k1', timeMs: 0, value: 0.2, easing: 'linear' },
            { id: 'k2', timeMs: 1000, value: 0.2, easing: 'linear' },
          ],
        },
      ],
      boneTracks: [
        {
          id: 'bt-0',
          rigId: rig.id,
          boneId: 'bone-upper',
          keyframes: [
            { id: 'bk1', timeMs: 0, pose: { rotationDeg: 0 }, easing: 'linear' },
            { id: 'bk2', timeMs: 1000, pose: { rotationDeg: 0 }, easing: 'linear' },
          ],
        },
      ],
    });

    const clip90 = makeClip('clip-rot-90', 'page-1', {
      durationMs: 1000,
      tracks: [
        {
          id: 'tr-opacity-2',
          targetNodeId: nodeId,
          property: 'opacity',
          keyframes: [
            { id: 'k3', timeMs: 0, value: 1, easing: 'linear' },
            { id: 'k4', timeMs: 1000, value: 1, easing: 'linear' },
          ],
        },
      ],
      boneTracks: [
        {
          id: 'bt-90',
          rigId: rig.id,
          boneId: 'bone-upper',
          keyframes: [
            { id: 'bk3', timeMs: 0, pose: { rotationDeg: 90 }, easing: 'linear' },
            { id: 'bk4', timeMs: 1000, pose: { rotationDeg: 90 }, easing: 'linear' },
          ],
        },
      ],
    });

    const machine = makeSimpleMachine('sm-rig', 'page-1', clip0.id, clip90.id, {
      transitions: [
        {
          id: 'tr-0-90',
          fromStateId: 'st-idle',
          toStateId: 'st-walk',
          conditions: [{ id: 'c1', parameterId: 'p-moving', op: 'isTrue' }],
          hasExitTime: false,
          durationMs: 200,
          easing: 'linear',
          priority: 0,
          interruptionPolicy: 'none',
        },
      ],
    });

    const init = createStateMachineRuntimeState(machine);
    // Tick 1 starts 200ms linear transition (alpha = 0 per Section 7.2)
    const evalStart = evaluateStateMachineOnDocument(
      doc,
      [clip0, clip90],
      machine,
      init,
      0,
      { parameters: { 'p-moving': true } },
    );
    expect(evalStart.nextState.activeTransition?.transitionId).toBe('tr-0-90');

    // Tick 2 advances 100ms into 200ms linear transition => alpha = 0.5
    const evalMid = evaluateStateMachineOnDocument(
      doc,
      [clip0, clip90],
      machine,
      evalStart.nextState,
      100,
    );

    expect(evalMid.nextState.activeTransition?.alpha).toBeCloseTo(0.5, 5);
    // Visual channel opacity blended cleanly: 0.2 * 0.5 + 1.0 * 0.5 = 0.6
    expect(evalMid.poses[nodeId]?.opacity).toBeCloseTo(0.6, 5);

    // Pre-FK joint-space bone angle is EXACTLY 45 deg
    expect(evalMid.blendedBonePoses[rig.id]?.['bone-upper']?.rotationDeg).toBeCloseTo(45, 5);

    const upperEvaluated = evalMid.rigs.resultsByRigId[rig.id]?.bonesById['bone-upper'];
    expect(upperEvaluated).toBeDefined();
    expect(upperEvaluated!.worldRotationDeg).toBeCloseTo(45, 5);

    // Tip must lie on radius 100 arc at 45 deg: (70.7107, 70.7107), NOT Cartesian midpoint (50, 50)!
    const expectedCoord = 100 * Math.SQRT1_2;
    expect(upperEvaluated!.tailX).toBeCloseTo(expectedCoord, 2);
    expect(upperEvaluated!.tailY).toBeCloseTo(expectedCoord, 2);
    const tipDist = Math.hypot(upperEvaluated!.tailX, upperEvaluated!.tailY);
    expect(tipDist).toBeCloseTo(100, 3);

    // Canonical AST & Rest Pose MUST remain completely untouched
    expect(doc).toEqual(docSnapshotBefore);

    // Direct helper checks
    const blendedBone = blendDocumentRigPoses(
      { r1: { b1: { rotationDeg: 0 } } },
      { r1: { b1: { rotationDeg: 90 } } },
      0.5,
    );
    expect(blendedBone.r1?.b1?.rotationDeg).toBeCloseTo(45, 5);

    const baseNode = doc.nodes[0];
    const baseMap = new Map([[baseNode.id, baseNode]]);
    const blendedVisual = blendVisualMotionPoses(
      baseMap,
      { [nodeId]: { x: 200 } }, // only in 'from' -> must fade back toward base x=100
      {},
      0.5,
    );
    expect(blendedVisual[nodeId]?.x).toBeCloseTo(150, 5);
  });

  it('strictly isolates multiple Component Instances with independent states, clocks, scopedPoses, and scopedRigIds', () => {
    const { doc, rig, nodeId } = createTwoBoneChainDoc();
    const clipIdle = makeClip('c-idle', 'component-master', {
      boneTracks: [
        {
          id: 'cbt-0',
          rigId: rig.id,
          boneId: 'bone-upper',
          keyframes: [
            { id: 'cbk1', timeMs: 0, pose: { rotationDeg: 0 }, easing: 'linear' },
            { id: 'cbk2', timeMs: 1000, pose: { rotationDeg: 0 }, easing: 'linear' },
          ],
        },
      ],
    });
    const clipWalk = makeClip('c-walk', 'component-master', {
      boneTracks: [
        {
          id: 'cbt-90',
          rigId: rig.id,
          boneId: 'bone-upper',
          keyframes: [
            { id: 'cbk3', timeMs: 0, pose: { rotationDeg: 90 }, easing: 'linear' },
            { id: 'cbk4', timeMs: 1000, pose: { rotationDeg: 90 }, easing: 'linear' },
          ],
        },
      ],
    });
    const machine = makeSimpleMachine('sm-comp-inst', 'component-master', clipIdle.id, clipWalk.id);
    const component: ComponentDefinition = {
      id: 'comp-char',
      name: 'Character',
      scope: 'global',
      document: doc,
      animations: [clipIdle, clipWalk],
      stateMachines: [machine],
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    };

    const masterSnapshot = structuredClone(component);

    // Instance A stays Idle (0 deg)
    const stateA0 = createStateMachineRuntimeState(machine);
    const evalA = evaluateStateMachineOnComponentInstance(
      component,
      'inst-a',
      machine,
      stateA0,
      100,
    );

    // Instance B starts transition on tick 1 and advances halfway to Walk (45 deg) on tick 2
    const stateB0 = createStateMachineRuntimeState(machine);
    const evalBStart = evaluateStateMachineOnComponentInstance(
      component,
      'inst-b',
      machine,
      stateB0,
      0,
      { parameters: { 'p-moving': true } },
    );
    const evalB = evaluateStateMachineOnComponentInstance(
      component,
      'inst-b',
      machine,
      evalBStart.nextState,
      100,
    );

    expect(evalA.nextState.activeStateId).toBe('st-idle');
    expect(evalA.nextState.activeTransition).toBeNull();
    expect(evalA.rigs.resultsByRigId[rig.id]?.scopedRigId).toBe(`inst-a__${rig.id}`);
    expect(evalA.rigs.resultsByRigId[rig.id]?.bonesById['bone-upper']?.worldRotationDeg).toBeCloseTo(0, 5);
    expect(evalA.scopedPoses[`inst-a__${nodeId}`]).toBeDefined();
    expect(evalA.scopedPoses[`inst-b__${nodeId}`]).toBeUndefined();

    expect(evalB.nextState.activeTransition?.transitionId).toBe('tr-idle-walk');
    expect(evalB.rigs.resultsByRigId[rig.id]?.scopedRigId).toBe(`inst-b__${rig.id}`);
    expect(evalB.rigs.resultsByRigId[rig.id]?.bonesById['bone-upper']?.worldRotationDeg).toBeCloseTo(45, 5);
    expect(evalB.scopedPoses[`inst-b__${nodeId}`]).toBeDefined();
    expect(evalB.scopedPoses[`inst-a__${nodeId}`]).toBeUndefined();

    // Master component document untouched
    expect(component).toEqual(masterSnapshot);
  });

  it('solves procedural IK from State Machine Number parameters after pose sampling and before FK', () => {
    const { doc, rig } = createTwoBoneChainDoc();
    const machine = makeSimpleMachine('sm-ik-runtime', 'page-ik-runtime', null, null, {
      parameters: [
        { id: 'ik-target-x', name: 'Target X', type: 'number', defaultValue: 100, min: -200, max: 200 },
        { id: 'ik-target-y', name: 'Target Y', type: 'number', defaultValue: 100, min: -200, max: 200 },
      ],
      states: [{ id: 'st-idle', name: 'Idle', clipId: null }],
      transitions: [],
      ikConstraints: [{
        id: 'ik-arm',
        name: 'Arm Reach',
        rigId: rig.id,
        endEffectorBoneId: 'bone-lower',
        targetXParameterId: 'ik-target-x',
        targetYParameterId: 'ik-target-y',
        enabled: true,
        chainLength: 2,
        maxIterations: 32,
        weight: 1,
      }],
    });
    const runtime = createStateMachineRuntimeState(machine);
    const documentBefore = structuredClone(doc);

    const evaluated = evaluateStateMachineOnDocument(doc, [], machine, runtime, 0);
    const solved = evaluated.blendedBonePoses[rig.id];

    expect(solved).toBeDefined();
    expect(Math.abs(solved?.['bone-upper']?.rotationDeg ?? 0) + Math.abs(solved?.['bone-lower']?.rotationDeg ?? 0)).toBeGreaterThan(1);
    expect(evaluated.rigs.resultsByRigId[rig.id]?.valid).toBe(true);
    expect(doc).toEqual(documentBefore);
  });

  it('keeps machine IK target solving isolated for separate Component Instances', () => {
    const { doc, rig } = createTwoBoneChainDoc();
    const component: ComponentDefinition = {
      id: 'comp-ik-runtime',
      name: 'IK Component',
      document: doc,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      animations: [],
    };
    const machine = makeSimpleMachine('sm-ik-component', 'component-master', null, null, {
      parameters: [
        { id: 'ik-target-x', name: 'Target X', type: 'number', defaultValue: 100, min: -200, max: 200 },
        { id: 'ik-target-y', name: 'Target Y', type: 'number', defaultValue: 100, min: -200, max: 200 },
      ],
      states: [{ id: 'st-idle', name: 'Idle', clipId: null }],
      transitions: [],
      ikConstraints: [{
        id: 'ik-arm',
        name: 'Arm Reach',
        rigId: rig.id,
        endEffectorBoneId: 'bone-lower',
        targetXParameterId: 'ik-target-x',
        targetYParameterId: 'ik-target-y',
        enabled: true,
        chainLength: 2,
        maxIterations: 32,
      }],
    });
    const baseRuntime = createStateMachineRuntimeState(machine);
    const runtimeA = setStateMachineParameter(machine, baseRuntime, 'ik-target-x', 100);
    const runtimeB = setStateMachineParameter(machine, baseRuntime, 'ik-target-x', 0);
    const masterBefore = structuredClone(component);

    const evaluatedA = evaluateStateMachineOnComponentInstance(component, 'instance-a', machine, runtimeA, 0);
    const evaluatedB = evaluateStateMachineOnComponentInstance(component, 'instance-b', machine, runtimeB, 0);

    expect(evaluatedA.rigs.resultsByRigId[rig.id]?.scopedRigId).toBe(`instance-a__${rig.id}`);
    expect(evaluatedB.rigs.resultsByRigId[rig.id]?.scopedRigId).toBe(`instance-b__${rig.id}`);
    expect(evaluatedA.blendedBonePoses[rig.id]).not.toEqual(evaluatedB.blendedBonePoses[rig.id]);
    expect(component).toEqual(masterBefore);
  });

  it('evaluates Aim constraints from target parameters around the selected bone head pivot', () => {
    const { doc, rig } = createTwoBoneChainDoc();
    const machine = makeSimpleMachine('sm-aim-native', 'page-aim-native', null, null, {
      parameters: [
        { id: 'aim-target-x', name: 'Aim X', type: 'number', defaultValue: 0 },
        { id: 'aim-target-y', name: 'Aim Y', type: 'number', defaultValue: 100 },
      ],
      aimConstraints: [{
        id: 'aim-upper',
        name: 'Upper Aim',
        rigId: rig.id,
        boneId: 'bone-upper',
        targetXParameterId: 'aim-target-x',
        targetYParameterId: 'aim-target-y',
        enabled: true,
        weight: 1,
      }],
    });
    const result = evaluateStateMachineOnDocument(
      doc,
      [],
      machine,
      createStateMachineRuntimeState(machine),
      0,
    );
    const upper = result.rigs.resultsByRigId[rig.id]?.bonesById['bone-upper'];
    expect(upper).toBeDefined();
    expect(upper?.headX).toBeCloseTo(0, 5);
    expect(upper?.headY).toBeCloseTo(0, 5);
    expect(upper?.worldRotationDeg).toBeCloseTo(90, 3);
    expect(result.blendedBonePoses[rig.id]?.['bone-upper']?.rotationDeg).toBeCloseTo(90, 3);
  });

  it('evaluates Follow constraints by solving only the selected bone tail to the parameter target', () => {
    const { doc, rig } = createTwoBoneChainDoc();
    const machine = makeSimpleMachine('sm-follow-native', 'page-follow-native', null, null, {
      parameters: [
        { id: 'follow-target-x', name: 'Follow X', type: 'number', defaultValue: 100 },
        { id: 'follow-target-y', name: 'Follow Y', type: 'number', defaultValue: 50 },
      ],
      followConstraints: [{
        id: 'follow-lower',
        name: 'Lower Follow',
        rigId: rig.id,
        boneId: 'bone-lower',
        targetXParameterId: 'follow-target-x',
        targetYParameterId: 'follow-target-y',
        enabled: true,
        maxIterations: 64,
        tolerancePx: 0.1,
        damping: 1,
        weight: 1,
      }],
    });
    const result = evaluateStateMachineOnDocument(
      doc,
      [],
      machine,
      createStateMachineRuntimeState(machine),
      0,
    );
    const lower = result.rigs.resultsByRigId[rig.id]?.bonesById['bone-lower'];
    expect(lower).toBeDefined();
    expect(lower?.tailX).toBeCloseTo(100, 1);
    expect(lower?.tailY).toBeCloseTo(50, 1);
    expect(result.blendedBonePoses[rig.id]?.['bone-upper']).toBeUndefined();
    expect(result.blendedBonePoses[rig.id]?.['bone-lower']?.rotationDeg).toBeCloseTo(90, 1);
  });

  it('keeps Follow and Aim targets isolated across Component Instances without mutating the master rig', () => {
    const { doc, rig } = createTwoBoneChainDoc();
    const component: ComponentDefinition = {
      id: 'comp-point-constraints',
      name: 'Point Constraint Component',
      document: doc,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      animations: [],
    };
    const machine = makeSimpleMachine('sm-point-instance', 'component-master', null, null, {
      parameters: [
        { id: 'point-target-x', name: 'Target X', type: 'number', defaultValue: 100 },
        { id: 'point-target-y', name: 'Target Y', type: 'number', defaultValue: 50 },
      ],
      followConstraints: [{
        id: 'follow-instance',
        name: 'Instance Follow',
        rigId: rig.id,
        boneId: 'bone-lower',
        targetXParameterId: 'point-target-x',
        targetYParameterId: 'point-target-y',
        enabled: true,
        weight: 1,
        maxIterations: 64,
        damping: 1,
        tolerancePx: 0.1,
      }],
    });
    const initial = createStateMachineRuntimeState(machine);
    const runtimeA = setStateMachineParameter(machine, initial, 'point-target-y', 50);
    const runtimeB = setStateMachineParameter(machine, initial, 'point-target-y', -50);
    const masterBefore = structuredClone(component);
    const evaluatedA = evaluateStateMachineOnComponentInstance(component, 'point-instance-a', machine, runtimeA, 0);
    const evaluatedB = evaluateStateMachineOnComponentInstance(component, 'point-instance-b', machine, runtimeB, 0);
    expect(evaluatedA.rigs.resultsByRigId[rig.id]?.scopedRigId).toBe(`point-instance-a__${rig.id}`);
    expect(evaluatedB.rigs.resultsByRigId[rig.id]?.scopedRigId).toBe(`point-instance-b__${rig.id}`);
    expect(evaluatedA.blendedBonePoses[rig.id]).not.toEqual(evaluatedB.blendedBonePoses[rig.id]);
    expect(component).toEqual(masterBefore);
  });

  it('reports honest runtime parity for motion.state-machine in RUNTIME_FEATURE_PARITY_MATRIX', () => {
    const entry = RUNTIME_FEATURE_PARITY_MATRIX.find((item) => item.feature === 'motion.state-machine');
    expect(entry).toBeDefined();
    expect(entry?.headless).toBe('full');
    expect(entry?.livePreview).toBe('full');
    expect(entry?.reactCodegen).toBe('full');
  });
});


describe('State Machine root motion consumption', () => {
  it('removes sampled root translation after physics consumes it, preserving other bone channels', () => {
    const rootRig: RigDefinition = {
      id: 'rig-root-motion',
      name: 'Root Motion Rig',
      schemaVersion: 1,
      rootBoneId: 'bone-root',
      rootAnchor: { x: 24, y: 32, rotationDeg: 15 },
      bones: [{
        id: 'bone-root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 100 },
        joint: { type: 'free' },
        capabilities: {},
      }],
      bindings: [],
    };
    const clip = makeClip('clip-root-motion', 'page-1', {
      boneTracks: [{
        id: 'track-root-motion',
        rigId: rootRig.id,
        boneId: rootRig.rootBoneId,
        keyframes: [{
          id: 'root-motion-keyframe',
          timeMs: 0,
          pose: { translateX: 18, translateY: -7, rotationDeg: 26 },
          easing: 'linear',
        }],
      }],
    });
    const machine = makeSimpleMachine('machine-root-motion', 'page-1', clip.id, null);
    const initial = createStateMachineRuntimeState(machine);
    const document = { ...createEmptyDocument('Root Motion'), rigs: [rootRig] };

    const normal = evaluateStateMachineOnDocument(document, [clip], machine, initial, 0);
    const consumed = evaluateStateMachineOnDocument(
      document, [clip], machine, initial, 0, undefined,
      { consumedRootMotionRigId: rootRig.id },
    );

    expect(normal.blendedBonePoses[rootRig.id]?.[rootRig.rootBoneId]).toMatchObject({
      translateX: 18, translateY: -7, rotationDeg: 26,
    });
    expect(consumed.blendedBonePoses[rootRig.id]?.[rootRig.rootBoneId]).toMatchObject({
      translateX: 0, translateY: 0, rotationDeg: 26,
    });
  });

  it('does not remove manual interactive root translation overrides', () => {
    const rootRig: RigDefinition = {
      id: 'rig-root-motion-manual',
      name: 'Root Motion Rig',
      schemaVersion: 1,
      rootBoneId: 'bone-root',
      rootAnchor: { x: 0, y: 0 },
      bones: [{
        id: 'bone-root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 100 },
        joint: { type: 'free' },
        capabilities: {},
      }],
      bindings: [],
    };
    const clip = makeClip('clip-root-motion-manual', 'page-1', {
      boneTracks: [{
        id: 'track-root-motion-manual',
        rigId: rootRig.id,
        boneId: rootRig.rootBoneId,
        keyframes: [{
          id: 'root-motion-manual-keyframe',
          timeMs: 0,
          pose: { translateX: 18, translateY: 0 },
          easing: 'linear',
        }],
      }],
    });
    const machine = makeSimpleMachine('machine-root-motion-manual', 'page-1', clip.id, null);
    const result = evaluateStateMachineOnDocument(
      { ...createEmptyDocument('Root Motion Manual'), rigs: [rootRig] },
      [clip],
      machine,
      createStateMachineRuntimeState(machine),
      0,
      undefined,
      {
        consumedRootMotionRigId: rootRig.id,
        interactiveRigPoses: {
          [rootRig.id]: { [rootRig.rootBoneId]: { translateX: 4, translateY: 2 } },
        },
      },
    );

    expect(result.blendedBonePoses[rootRig.id]?.[rootRig.rootBoneId]).toMatchObject({
      translateX: 4, translateY: 2,
    });
  });
});

