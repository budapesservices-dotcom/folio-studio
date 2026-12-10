import { createRectNode } from '../src/core/document/factory';
import {
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationStateMachine,
  type AnimationStateNode,
  type BoneAnimationTrack,
  type DesignNode,
  type FolioDocument,
  type RigBone,
  type RigDefinition,
  type StateTransition,
} from '../src/core/document/types';
import { createRigidBoneBinding } from '../src/engines/rig';
import {
  createStateMachineRuntimeState,
  getPreparedStateMachine,
  stepStateMachine,
} from '../src/engines/animation/stateMachine';
import { evaluateStateMachineOnDocument } from '../src/engines/animation/stateMachineEvaluator';

export interface StateMachineLogicBenchmarkMetrics {
  readonly stateCount: number;
  readonly transitionCount: number;
  readonly frames: number;
  readonly coldPrepareMs: number;
  readonly avgStepMs: number;
  readonly maxStepMs: number;
  readonly budgetMs: number;
  readonly withinBudget: boolean;
  readonly deterministicMatch: boolean;
}

export interface StateMachineCrossFadeRigBenchmarkMetrics {
  readonly boneCount: number;
  readonly bindingCount: number;
  readonly frames: number;
  readonly avgFrameMs: number;
  readonly maxFrameMs: number;
  readonly budgetMs: number;
  readonly withinBudget: boolean;
  readonly deterministicMatch: boolean;
}

export interface StateMachineBenchmarkReport {
  readonly timestamp: string;
  readonly nodeVersion: string;
  readonly logicBenchmark: StateMachineLogicBenchmarkMetrics;
  readonly crossFadeRigBenchmark: StateMachineCrossFadeRigBenchmarkMetrics;
}

const NOW_ISO = '2026-12-01T00:00:00.000Z';

function buildDenseStateMachine(stateCount: number, transitionsPerState: number): {
  machine: AnimationStateMachine;
  clips: AnimationClip[];
} {
  const states: AnimationStateNode[] = [];
  const transitions: StateTransition[] = [];
  const clips: AnimationClip[] = [];

  for (let i = 0; i < stateCount; i += 1) {
    const clipId = `bench-clip-${i}`;
    clips.push({
      id: clipId,
      name: `Clip ${i}`,
      pageId: 'bench-page',
      durationMs: 1000,
      loop: true,
      autoplay: false,
      tracks: [],
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    });
    states.push({
      id: `st-${i}`,
      name: `State ${i}`,
      clipId,
      speed: 1,
      playbackMode: 'loop',
    });
  }

  let tIdx = 0;
  for (let i = 0; i < stateCount; i += 1) {
    for (let k = 0; k < transitionsPerState; k += 1) {
      const target = (i + k + 1) % stateCount;
      transitions.push({
        id: `tr-${tIdx}`,
        fromStateId: `st-${i}`,
        toStateId: `st-${target}`,
        conditions: [
          {
            id: `cond-${tIdx}`,
            parameterId: 'p-mode',
            op: 'eq',
            value: target,
          },
        ],
        hasExitTime: false,
        durationMs: 120,
        easing: 'ease-in-out',
        priority: transitionsPerState - k,
        interruptionPolicy: 'any',
      });
      tIdx += 1;
    }
  }

  const machine: AnimationStateMachine = {
    id: 'bench-sm-64',
    name: '64-State Stress Machine',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    pageId: 'bench-page',
    enabled: true,
    defaultStateId: 'st-0',
    exitBehavior: 'hold-last-pose',
    parameters: [{ id: 'p-mode', name: 'mode', type: 'number', defaultValue: 0, min: 0, max: 128 }],
    states,
    transitions,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };

  return { machine, clips };
}

function buildRigCrossFadeScenario(boneCount: number): {
  document: FolioDocument;
  clips: AnimationClip[];
  machine: AnimationStateMachine;
} {
  const bones: RigBone[] = [];
  const nodes: DesignNode[] = [];
  const bindings: RigDefinition['bindings'] = [];

  for (let i = 0; i < boneCount; i += 1) {
    const bone: RigBone = {
      id: `bone-${i}`,
      name: `Bone ${i}`,
      parentBoneId: i === 0 ? null : i % 10 === 0 ? `bone-${i - 10}` : `bone-${i - 1}`,
      attachRatio: 1,
      joint: { type: 'hinge', limits: { minRotationDeg: -135, maxRotationDeg: 135 } },
      capabilities: { rigid: true },
      restPose: { x: 0, y: 0, rotationDeg: (i % 5) * 4 - 8, length: 24, scaleX: 1, scaleY: 1 },
    };
    bones.push(bone);
    if (i % 2 === 0) {
      nodes.push({
        ...createRectNode(i),
        id: `node-${i}`,
        name: `Part ${i}`,
        x: i * 12,
        y: 20,
        width: 22,
        height: 12,
        rotation: 0,
      });
    }
  }

  const rigDraft: RigDefinition = {
    id: 'bench-rig-100',
    name: '100-Bone Rig',
    schemaVersion: 1,
    rootBoneId: 'bone-0',
    rootAnchor: { x: 400, y: 300, pinned: true },
    bones,
    bindings: [],
  };

  for (let i = 0; i < nodes.length; i += 1) {
    bindings.push(createRigidBoneBinding(rigDraft, `bone-${i * 2}`, nodes[i]));
  }

  const rig: RigDefinition = { ...rigDraft, bindings };
  const document: FolioDocument = {
    id: 'bench-doc',
    name: 'Bench Doc',
    width: 1280,
    height: 720,
    background: '#ffffff',
    nodes,
    rigs: [rig],
  };

  const boneTracksA: BoneAnimationTrack[] = bones.map((b, idx) => ({
    id: `bt-a-${idx}`,
    rigId: rig.id,
    boneId: b.id,
    keyframes: [
      { id: `ka0-${idx}`, timeMs: 0, pose: { rotationDeg: -15 }, easing: 'ease-in-out' },
      { id: `ka1-${idx}`, timeMs: 500, pose: { rotationDeg: 15 }, easing: 'ease-in-out' },
      { id: `ka2-${idx}`, timeMs: 1000, pose: { rotationDeg: -15 }, easing: 'ease-in-out' },
    ],
  }));

  const boneTracksB: BoneAnimationTrack[] = bones.map((b, idx) => ({
    id: `bt-b-${idx}`,
    rigId: rig.id,
    boneId: b.id,
    keyframes: [
      { id: `kb0-${idx}`, timeMs: 0, pose: { rotationDeg: 25 }, easing: 'ease-in-out' },
      { id: `kb1-${idx}`, timeMs: 500, pose: { rotationDeg: -25 }, easing: 'ease-in-out' },
      { id: `kb2-${idx}`, timeMs: 1000, pose: { rotationDeg: 25 }, easing: 'ease-in-out' },
    ],
  }));

  const clipA: AnimationClip = {
    id: 'clip-rig-a',
    name: 'Rig Idle',
    pageId: 'bench-page',
    durationMs: 1000,
    loop: true,
    autoplay: false,
    tracks: [],
    boneTracks: boneTracksA,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };
  const clipB: AnimationClip = {
    id: 'clip-rig-b',
    name: 'Rig Run',
    pageId: 'bench-page',
    durationMs: 1000,
    loop: true,
    autoplay: false,
    tracks: [],
    boneTracks: boneTracksB,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };

  const machine: AnimationStateMachine = {
    id: 'bench-sm-rig',
    name: 'Rig Cross-Fade Machine',
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    pageId: 'bench-page',
    enabled: true,
    defaultStateId: 'st-idle',
    exitBehavior: 'hold-last-pose',
    parameters: [{ id: 'p-run', name: 'run', type: 'boolean', defaultValue: false }],
    states: [
      { id: 'st-idle', name: 'Idle', clipId: clipA.id, speed: 1, playbackMode: 'loop' },
      { id: 'st-run', name: 'Run', clipId: clipB.id, speed: 1, playbackMode: 'loop' },
    ],
    transitions: [
      {
        id: 'tr-idle-run',
        fromStateId: 'st-idle',
        toStateId: 'st-run',
        conditions: [{ id: 'cr1', parameterId: 'p-run', op: 'isTrue' }],
        hasExitTime: false,
        durationMs: 600,
        easing: 'ease-in-out',
        priority: 0,
        interruptionPolicy: 'any',
      },
      {
        id: 'tr-run-idle',
        fromStateId: 'st-run',
        toStateId: 'st-idle',
        conditions: [{ id: 'cr2', parameterId: 'p-run', op: 'isFalse' }],
        hasExitTime: false,
        durationMs: 600,
        easing: 'ease-in-out',
        priority: 0,
        interruptionPolicy: 'any',
      },
    ],
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };

  return { document, clips: [clipA, clipB], machine };
}

export function runStateMachineBenchmark(): StateMachineBenchmarkReport {
  // 1. 64 states / 256 transitions logic step benchmark (< 0.05 ms/frame target)
  const { machine: denseMachine, clips: denseClips } = buildDenseStateMachine(64, 4);
  const tPrep0 = performance.now();
  getPreparedStateMachine(denseMachine);
  const coldPrepareMs = performance.now() - tPrep0;

  const logicFrames = 1000;
  // Warmup
  let warmState = createStateMachineRuntimeState(denseMachine);
  for (let i = 0; i < 100; i += 1) {
    warmState = stepStateMachine(denseMachine, warmState, denseClips, 16.667, {
      parameters: { 'p-mode': i % 64 },
    }).nextState;
  }

  let logicState1 = createStateMachineRuntimeState(denseMachine);
  let logicTotalMs = 0;
  let logicMaxMs = 0;
  for (let f = 0; f < logicFrames; f += 1) {
    const modeVal = f % 20 === 0 ? (f / 20) % 64 : -1;
    const t0 = performance.now();
    const res = stepStateMachine(
      denseMachine,
      logicState1,
      denseClips,
      16.667,
      modeVal >= 0 ? { parameters: { 'p-mode': modeVal } } : undefined,
    );
    const dt = performance.now() - t0;
    logicTotalMs += dt;
    if (dt > logicMaxMs) logicMaxMs = dt;
    logicState1 = res.nextState;
  }

  // Determinism replay
  let logicState2 = createStateMachineRuntimeState(denseMachine);
  for (let f = 0; f < logicFrames; f += 1) {
    const modeVal = f % 20 === 0 ? (f / 20) % 64 : -1;
    logicState2 = stepStateMachine(
      denseMachine,
      logicState2,
      denseClips,
      16.667,
      modeVal >= 0 ? { parameters: { 'p-mode': modeVal } } : undefined,
    ).nextState;
  }

  const avgStepMs = logicTotalMs / logicFrames;
  const logicBudgetMs = 0.05;

  // 2. 100-bone cross-fade + FK combined evaluation benchmark (< 2.0 ms/frame target)
  const { document, clips: rigClips, machine: rigMachine } = buildRigCrossFadeScenario(100);
  const rigFrames = 240;

  // Warmup (populate WeakMaps: PreparedRig, PreparedStateMachine, sorted bone keyframes)
  let warmRigState = createStateMachineRuntimeState(rigMachine);
  for (let w = 0; w < 20; w += 1) {
    warmRigState = evaluateStateMachineOnDocument(
      document,
      rigClips,
      rigMachine,
      warmRigState,
      16.667,
      { parameters: { 'p-run': w >= 5 } },
    ).nextState;
  }

  let rigState1 = createStateMachineRuntimeState(rigMachine);
  let rigTotalMs = 0;
  let rigMaxMs = 0;
  let checksum1 = 0;
  for (let f = 0; f < rigFrames; f += 1) {
    const wantRun = Math.floor(f / 30) % 2 === 1;
    const t0 = performance.now();
    const evaluated = evaluateStateMachineOnDocument(
      document,
      rigClips,
      rigMachine,
      rigState1,
      16.667,
      { parameters: { 'p-run': wantRun } },
    );
    const dt = performance.now() - t0;
    rigTotalMs += dt;
    if (dt > rigMaxMs) rigMaxMs = dt;
    rigState1 = evaluated.nextState;
    checksum1 += evaluated.rigs.results[0]?.bonesById['bone-99']?.tailX ?? 0;
  }

  let rigState2 = createStateMachineRuntimeState(rigMachine);
  let checksum2 = 0;
  for (let f = 0; f < rigFrames; f += 1) {
    const wantRun = Math.floor(f / 30) % 2 === 1;
    const evaluated = evaluateStateMachineOnDocument(
      document,
      rigClips,
      rigMachine,
      rigState2,
      16.667,
      { parameters: { 'p-run': wantRun } },
    );
    rigState2 = evaluated.nextState;
    checksum2 += evaluated.rigs.results[0]?.bonesById['bone-99']?.tailX ?? 0;
  }

  const avgFrameMs = rigTotalMs / rigFrames;
  const rigBudgetMs = 2.0;

  const nodeProc = (globalThis as unknown as { process?: { version?: string } }).process;
  return {
    timestamp: new Date().toISOString(),
    nodeVersion: nodeProc?.version ?? 'browser',
    logicBenchmark: {
      stateCount: denseMachine.states.length,
      transitionCount: denseMachine.transitions.length,
      frames: logicFrames,
      coldPrepareMs,
      avgStepMs,
      maxStepMs: logicMaxMs,
      budgetMs: logicBudgetMs,
      withinBudget: avgStepMs < logicBudgetMs,
      deterministicMatch: JSON.stringify(logicState1) === JSON.stringify(logicState2),
    },
    crossFadeRigBenchmark: {
      boneCount: 100,
      bindingCount: document.rigs?.[0]?.bindings.length ?? 0,
      frames: rigFrames,
      avgFrameMs,
      maxFrameMs: rigMaxMs,
      budgetMs: rigBudgetMs,
      withinBudget: avgFrameMs < rigBudgetMs,
      deterministicMatch:
        Math.abs(checksum1 - checksum2) < 1e-9 &&
        JSON.stringify(rigState1) === JSON.stringify(rigState2),
    },
  };
}

export function formatStateMachineBenchmarkReport(report: StateMachineBenchmarkReport): string {
  const l = report.logicBenchmark;
  const r = report.crossFadeRigBenchmark;
  return [
    `FOLIO Phase 2E.1 State Machine Micro-Benchmark (${report.timestamp})`,
    `1) Logic Step (${l.stateCount} states / ${l.transitionCount} transitions, ${l.frames} frames):`,
    `   coldPrepare=${l.coldPrepareMs.toFixed(4)}ms | avg=${l.avgStepMs.toFixed(5)}ms/frame | max=${l.maxStepMs.toFixed(4)}ms | budget=<${l.budgetMs}ms | pass=${l.withinBudget} | deterministic=${l.deterministicMatch}`,
    `2) Cross-Fade + Pre-FK Bone Rig (${r.boneCount} bones / ${r.bindingCount} bindings, ${r.frames} frames):`,
    `   avg=${r.avgFrameMs.toFixed(4)}ms/frame | max=${r.maxFrameMs.toFixed(4)}ms | budget=<${r.budgetMs}ms | pass=${r.withinBudget} | deterministic=${r.deterministicMatch}`,
  ].join('\n');
}
