import { createRectNode } from '../src/core/document/factory';
import type { BoneBinding, DesignNode, RigBone, RigDefinition, RigPoseMap } from '../src/core/document/types';
import {
  buildPreparedRig,
  createRigFkScratchBuffer,
  createRigidBoneBinding,
  evaluatePreparedRigFkIntoBuffer,
  evaluateRigFk,
} from '../src/engines/rig';

export interface RigBenchmarkScenarioMetrics {
  readonly boneCount: number;
  readonly bindingCount: number;
  readonly frames: number;
  readonly coldPrepareMs: number;
  readonly warmKernelTotalMs: number;
  readonly warmKernelAvgMs: number;
  readonly warmKernelFps: number;
  readonly fullEvalTotalMs: number;
  readonly fullEvalAvgMs: number;
  readonly fullEvalFps: number;
  readonly heapDeltaKb: number;
  readonly checksum: number;
  readonly deterministicMatch: boolean;
}

export interface RigBenchmarkReport {
  readonly timestamp: string;
  readonly nodeVersion: string;
  readonly scenarios: readonly RigBenchmarkScenarioMetrics[];
}

const DEFAULT_BONE_COUNTS = [20, 100, 500, 1000] as const;

function buildSeededRig(boneCount: number): {
  rig: RigDefinition;
  nodes: DesignNode[];
  nodeById: Map<string, DesignNode>;
} {
  const bones: RigBone[] = [];
  const nodes: DesignNode[] = [];
  const nodeById = new Map<string, DesignNode>();

  for (let i = 0; i < boneCount; i += 1) {
    const id = `bone-${i}`;
    let parentBoneId: string | null = null;
    if (i > 0) {
      if (i % 12 === 0) {
        parentBoneId = `bone-${Math.max(0, i - 12)}`;
      } else {
        parentBoneId = `bone-${i - 1}`;
      }
    }

    const jointMode = i % 10;
    const isStretch = i % 5 === 0 && i > 0;
    const isSquash = i % 10 === 0 && i > 0;
    const bone: RigBone = {
      id,
      name: `Bone ${i}`,
      parentBoneId,
      attachRatio: i % 12 === 0 && i > 0 ? 0.5 : 1,
      joint:
        jointMode === 3
          ? { type: 'slider', sliderAxis: { x: 1, y: 0.25 }, limits: { minTranslate: -20, maxTranslate: 20 } }
          : jointMode === 7
            ? { type: 'fixed' }
            : jointMode === 9
              ? {
                  type: 'free',
                  limits: {
                    minTranslateX: -15,
                    maxTranslateX: 15,
                    minTranslateY: -15,
                    maxTranslateY: 15,
                    minRotationDeg: -90,
                    maxRotationDeg: 90,
                  },
                }
              : { type: 'hinge', limits: { minRotationDeg: -135, maxRotationDeg: 135 } },
      capabilities: isSquash
        ? { rigid: false, stretch: true, squashStretch: true }
        : isStretch
          ? { rigid: false, stretch: true }
          : { rigid: true },
      restPose: {
        x: 0,
        y: 0,
        rotationDeg: ((i * 7) % 30) - 15,
        length: 24 + (i % 7) * 6,
        scaleX: 1,
        scaleY: 1,
      },
    };
    bones.push(bone);

    // Bind 1 rigid node to every 2nd bone to reflect realistic character/prop rigging
    if (i % 2 === 0) {
      const node: DesignNode = {
        ...createRectNode(i),
        id: `rig-node-${i}`,
        name: `Bound Part ${i}`,
        x: (i % 20) * 18,
        y: Math.floor(i / 20) * 18,
        width: 28,
        height: 14,
        rotation: 0,
      };
      nodes.push(node);
      nodeById.set(node.id, node);
    }
  }

  const rigDraft: RigDefinition = {
    id: `bench-rig-${boneCount}`,
    name: `Benchmark Rig (${boneCount} bones)`,
    schemaVersion: 1,
    rootBoneId: 'bone-0',
    rootAnchor: { x: 400, y: 300, pinned: false },
    bones,
    bindings: [],
  };

  const bindings: BoneBinding[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const boneIdx = i * 2;
    bindings.push(
      createRigidBoneBinding(rigDraft, `bone-${boneIdx}`, nodes[i], {
        id: `bind-${boneIdx}`,
      }),
    );
  }

  return {
    rig: { ...rigDraft, bindings },
    nodes,
    nodeById,
  };
}

function buildFramePoses(boneCount: number, frame: number): RigPoseMap {
  const poses: RigPoseMap = {};
  const phase = frame * 0.17;
  for (let i = 0; i < boneCount; i += 1) {
    const wave = Math.sin(phase + i * 0.13);
    poses[`bone-${i}`] = {
      rotationDeg: wave * 35,
      translateX: wave * 6,
      translateY: Math.cos(phase + i * 0.09) * 4,
      stretch: 1 + wave * 0.2,
    };
  }
  return poses;
}

function runScenario(boneCount: number): RigBenchmarkScenarioMetrics {
  const frames = boneCount >= 500 ? 120 : 240;
  const warmupFrames = 20;
  const { rig, nodes, nodeById } = buildSeededRig(boneCount);

  const framePoses: RigPoseMap[] = [];
  for (let f = 0; f < frames; f += 1) {
    framePoses.push(buildFramePoses(boneCount, f));
  }

  const tPrep0 = performance.now();
  const prepared = buildPreparedRig(rig);
  const coldPrepareMs = performance.now() - tPrep0;
  if (!prepared.valid) {
    throw new Error(`Benchmark rig (${boneCount} bones) failed validation.`);
  }

  const scratch = createRigFkScratchBuffer(boneCount);

  // Warmup
  for (let w = 0; w < warmupFrames; w += 1) {
    evaluatePreparedRigFkIntoBuffer(prepared, framePoses[w % frames], scratch);
    evaluateRigFk(rig, framePoses[w % frames], { nodes, nodeById });
  }

  // 1. Measure warm flat typed-array FK kernel
  const nodeProc = (
    globalThis as unknown as {
      process?: { version?: string; memoryUsage?: () => { heapUsed: number } };
    }
  ).process;
  const heapBefore = nodeProc?.memoryUsage ? nodeProc.memoryUsage().heapUsed : 0;
  let kernelChecksum = 0;
  const tKernel0 = performance.now();
  for (let f = 0; f < frames; f += 1) {
    evaluatePreparedRigFkIntoBuffer(prepared, framePoses[f], scratch);
    const lastIdx = boneCount - 1;
    kernelChecksum += scratch.tailX[lastIdx] + scratch.tailY[lastIdx] + scratch.headX[0];
  }
  const warmKernelTotalMs = performance.now() - tKernel0;
  const heapAfter = nodeProc?.memoryUsage ? nodeProc.memoryUsage().heapUsed : 0;

  // Determinism re-check
  let verifyChecksum = 0;
  for (let f = 0; f < frames; f += 1) {
    evaluatePreparedRigFkIntoBuffer(prepared, framePoses[f], scratch);
    const lastIdx = boneCount - 1;
    verifyChecksum += scratch.tailX[lastIdx] + scratch.tailY[lastIdx] + scratch.headX[0];
  }

  // 2. Measure full structured FK + rigid binding + MotionPoseLayer evaluation
  const fullFrames = Math.min(frames, boneCount >= 500 ? 60 : 120);
  const tFull0 = performance.now();
  for (let f = 0; f < fullFrames; f += 1) {
    const out = evaluateRigFk(rig, framePoses[f], { nodes, nodeById });
    if (!out.valid) throw new Error('Unexpected invalid rig evaluation');
  }
  const fullEvalTotalMs = performance.now() - tFull0;

  const warmKernelAvgMs = warmKernelTotalMs / frames;
  const fullEvalAvgMs = fullEvalTotalMs / fullFrames;

  return {
    boneCount,
    bindingCount: rig.bindings.length,
    frames,
    coldPrepareMs: Number(coldPrepareMs.toFixed(4)),
    warmKernelTotalMs: Number(warmKernelTotalMs.toFixed(3)),
    warmKernelAvgMs: Number(warmKernelAvgMs.toFixed(4)),
    warmKernelFps: Math.round(1000 / Math.max(warmKernelAvgMs, 1e-6)),
    fullEvalTotalMs: Number(fullEvalTotalMs.toFixed(3)),
    fullEvalAvgMs: Number(fullEvalAvgMs.toFixed(4)),
    fullEvalFps: Math.round(1000 / Math.max(fullEvalAvgMs, 1e-6)),
    heapDeltaKb: Number(((heapAfter - heapBefore) / 1024).toFixed(1)),
    checksum: Number(kernelChecksum.toFixed(4)),
    deterministicMatch: Math.abs(kernelChecksum - verifyChecksum) < 1e-6,
  };
}

export function runRigBenchmark(boneCounts: readonly number[] = DEFAULT_BONE_COUNTS): RigBenchmarkReport {
  const nodeProc = (globalThis as unknown as { process?: { version?: string } }).process;
  return {
    timestamp: new Date().toISOString(),
    nodeVersion: nodeProc?.version ?? 'browser',
    scenarios: boneCounts.map((count) => runScenario(count)),
  };
}

export function formatRigBenchmarkReport(report: RigBenchmarkReport): string {
  const lines = [
    `FOLIO Phase 2A — Native Rig FK Benchmark (${report.timestamp})`,
    '----------------------------------------------------------------------------------------------------',
    'Bones | Bindings | Cold Prep (ms) | FK Kernel (ms/f) | Kernel FPS | Full+Bind (ms/f) | Full FPS | Heap Δ (KB) | Det',
    '----------------------------------------------------------------------------------------------------',
  ];
  for (const s of report.scenarios) {
    lines.push(
      `${String(s.boneCount).padStart(5)} | ` +
      `${String(s.bindingCount).padStart(8)} | ` +
      `${s.coldPrepareMs.toFixed(3).padStart(14)} | ` +
      `${s.warmKernelAvgMs.toFixed(4).padStart(16)} | ` +
      `${String(s.warmKernelFps).padStart(10)} | ` +
      `${s.fullEvalAvgMs.toFixed(4).padStart(16)} | ` +
      `${String(s.fullEvalFps).padStart(8)} | ` +
      `${s.heapDeltaKb.toFixed(1).padStart(11)} | ` +
      `${s.deterministicMatch ? 'OK' : 'FAIL'}`,
    );
  }
  lines.push('----------------------------------------------------------------------------------------------------');
  return lines.join('\n');
}
