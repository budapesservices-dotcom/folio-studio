import type { RigBone, RigDefinition, RigPoseMap } from '../src/core/document/types';
import {
  buildPreparedRig,
  createRigFkScratchBuffer,
  solvePreparedRigIk,
  type Point2D,
  type RigIkStatus,
} from '../src/engines/rig';

export interface RigIkBenchmarkScenarioMetrics {
  readonly label: string;
  readonly chainBones: number;
  readonly samples: number;
  readonly avgIterations: number;
  readonly maxIterationsUsed: number;
  readonly avgEvalMs: number;
  readonly p95EvalMs: number;
  readonly solvesPerSecond: number;
  readonly avgErrorPx: number;
  readonly maxErrorPx: number;
  readonly reachedCount: number;
  readonly constrainedCount: number;
  readonly unreachableCount: number;
  readonly heapDeltaKb: number;
  readonly deterministicMatch: boolean;
}

export interface RigIkBenchmarkReport {
  readonly timestamp: string;
  readonly nodeVersion: string;
  readonly scenarios: readonly RigIkBenchmarkScenarioMetrics[];
}

interface IkScenarioSpec {
  readonly label: string;
  readonly chainBones: number;
  readonly samples: number;
  readonly constrained: boolean;
}

const DEFAULT_IK_SCENARIOS: readonly IkScenarioSpec[] = [
  { label: 'short-2-bone', chainBones: 2, samples: 400, constrained: false },
  { label: 'short-3-bone-limited', chainBones: 3, samples: 400, constrained: true },
  { label: 'medium-8-bone', chainBones: 8, samples: 300, constrained: false },
  { label: 'medium-10-bone-mixed', chainBones: 10, samples: 300, constrained: true },
  { label: 'long-24-bone', chainBones: 24, samples: 200, constrained: false },
  { label: 'long-48-bone-mixed', chainBones: 48, samples: 120, constrained: true },
];

function buildIkChainRig(chainBones: number, constrained: boolean): RigDefinition {
  const bones: RigBone[] = [];
  const segLen = chainBones <= 3 ? 80 : chainBones <= 10 ? 36 : 16;

  for (let i = 0; i < chainBones; i += 1) {
    const isSlider = constrained && i > 0 && i % 6 === 3;
    const isFree = constrained && i > 0 && i % 8 === 5;
    bones.push({
      id: `ik-bone-${i}`,
      name: `Bone ${i}`,
      parentBoneId: i === 0 ? null : `ik-bone-${i - 1}`,
      attachRatio: 1,
      joint: isSlider
        ? {
            type: 'slider',
            sliderAxis: { x: 1, y: 0 },
            limits: { minTranslate: -12, maxTranslate: 12 },
          }
        : isFree
          ? {
              type: 'free',
              limits: {
                minRotationDeg: -95,
                maxRotationDeg: 95,
                minTranslateX: -8,
                maxTranslateX: 8,
                minTranslateY: -8,
                maxTranslateY: 8,
              },
            }
          : constrained
            ? { type: 'hinge', limits: { minRotationDeg: -110, maxRotationDeg: 110 } }
            : { type: 'hinge', limits: { minRotationDeg: -175, maxRotationDeg: 175 } },
      capabilities: i === 0 ? { rigid: true, anchor: true } : { rigid: true },
      restPose: {
        x: 0,
        y: 0,
        rotationDeg: 0,
        length: segLen,
        scaleX: 1,
        scaleY: 1,
      },
    });
  }

  return {
    id: `bench-ik-${chainBones}-${constrained ? 'limited' : 'open'}`,
    name: `IK Bench (${chainBones})`,
    schemaVersion: 1,
    rootBoneId: 'ik-bone-0',
    rootAnchor: { x: 400, y: 300, pinned: true },
    bones,
    bindings: [],
  };
}

function buildTargetPath(rig: RigDefinition, samples: number): Point2D[] {
  const totalLen = rig.bones.reduce((sum, bone) => sum + bone.restPose.length, 0);
  const targets: Point2D[] = [];
  for (let i = 0; i < samples; i += 1) {
    const t = i / Math.max(1, samples);
    const angle = -Math.PI * 0.75 + t * Math.PI * 1.5;
    // Sweep smoothly across reachable (0.45..0.92x reach) and occasional unreachable (1.15x) targets
    const radiusFactor = i % 15 === 14 ? 1.15 : 0.48 + 0.4 * Math.sin(t * Math.PI * 3) ** 2;
    const radius = totalLen * radiusFactor;
    targets.push({
      x: rig.rootAnchor.x + Math.cos(angle) * radius,
      y: rig.rootAnchor.y + Math.sin(angle) * radius,
    });
  }
  return targets;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * p));
  return sorted[idx];
}

function runIkScenario(spec: IkScenarioSpec): RigIkBenchmarkScenarioMetrics {
  const rig = buildIkChainRig(spec.chainBones, spec.constrained);
  const prepared = buildPreparedRig(rig);
  if (!prepared.valid) {
    throw new Error(`Invalid benchmark IK rig for scenario ${spec.label}`);
  }
  const endEffectorBoneId = `ik-bone-${spec.chainBones - 1}`;
  const targets = buildTargetPath(rig, spec.samples);
  const scratch = createRigFkScratchBuffer(spec.chainBones);

  // Warmup
  let warmPoses: RigPoseMap = {};
  for (let w = 0; w < Math.min(20, targets.length); w += 1) {
    const res = solvePreparedRigIk(prepared, {
      endEffectorBoneId,
      target: targets[w],
      initialPoses: warmPoses,
      scratch,
    });
    warmPoses = res.poses;
  }

  const nodeProc = (
    globalThis as unknown as {
      process?: { version?: string; memoryUsage?: () => { heapUsed: number } };
    }
  ).process;
  const heapBefore = nodeProc?.memoryUsage ? nodeProc.memoryUsage().heapUsed : 0;

  const sampleDurationsMs: number[] = new Array(spec.samples);
  let totalIterations = 0;
  let maxIterationsUsed = 0;
  let totalErrorPx = 0;
  let maxErrorPx = 0;
  let reachedCount = 0;
  let constrainedCount = 0;
  let unreachableCount = 0;
  let checksumA = 0;

  // Simulate realistic interactive dragging (warm-started from previous frame's solved pose)
  let currentPoses: RigPoseMap = {};
  const tStart = performance.now();
  for (let i = 0; i < spec.samples; i += 1) {
    const t0 = performance.now();
    const res = solvePreparedRigIk(prepared, {
      endEffectorBoneId,
      target: targets[i],
      initialPoses: currentPoses,
      scratch,
    });
    sampleDurationsMs[i] = performance.now() - t0;
    currentPoses = res.poses;
    totalIterations += res.iterations;
    if (res.iterations > maxIterationsUsed) maxIterationsUsed = res.iterations;
    totalErrorPx += res.errorPx;
    if (res.errorPx > maxErrorPx) maxErrorPx = res.errorPx;
    const st: RigIkStatus = res.status;
    if (st === 'reached') reachedCount += 1;
    else if (st === 'constrained') constrainedCount += 1;
    else if (st === 'unreachable') unreachableCount += 1;
    checksumA += res.endEffectorPosition.x + res.endEffectorPosition.y + res.errorPx;
  }
  const totalElapsedMs = performance.now() - tStart;
  const heapAfter = nodeProc?.memoryUsage ? nodeProc.memoryUsage().heapUsed : 0;

  // Determinism verification pass from identical neutral start
  let verifyPoses: RigPoseMap = {};
  let checksumB = 0;
  for (let i = 0; i < spec.samples; i += 1) {
    const res = solvePreparedRigIk(prepared, {
      endEffectorBoneId,
      target: targets[i],
      initialPoses: verifyPoses,
      scratch,
    });
    verifyPoses = res.poses;
    checksumB += res.endEffectorPosition.x + res.endEffectorPosition.y + res.errorPx;
  }

  sampleDurationsMs.sort((a, b) => a - b);
  const avgEvalMs = totalElapsedMs / spec.samples;

  return {
    label: spec.label,
    chainBones: spec.chainBones,
    samples: spec.samples,
    avgIterations: Number((totalIterations / spec.samples).toFixed(2)),
    maxIterationsUsed,
    avgEvalMs: Number(avgEvalMs.toFixed(4)),
    p95EvalMs: Number(percentile(sampleDurationsMs, 0.95).toFixed(4)),
    solvesPerSecond: Math.round(1000 / Math.max(avgEvalMs, 1e-6)),
    avgErrorPx: Number((totalErrorPx / spec.samples).toFixed(3)),
    maxErrorPx: Number(maxErrorPx.toFixed(3)),
    reachedCount,
    constrainedCount,
    unreachableCount,
    heapDeltaKb: Number(((heapAfter - heapBefore) / 1024).toFixed(1)),
    deterministicMatch: Math.abs(checksumA - checksumB) < 1e-6,
  };
}

export function runRigIkBenchmark(
  scenarios: readonly IkScenarioSpec[] = DEFAULT_IK_SCENARIOS,
): RigIkBenchmarkReport {
  const nodeProc = (globalThis as unknown as { process?: { version?: string } }).process;
  return {
    timestamp: new Date().toISOString(),
    nodeVersion: nodeProc?.version ?? 'browser',
    scenarios: scenarios.map((spec) => runIkScenario(spec)),
  };
}

export function formatRigIkBenchmarkReport(report: RigIkBenchmarkReport): string {
  const lines = [
    `FOLIO Phase 2D — Native 2D Constrained CCD IK Benchmark (${report.timestamp})`,
    '------------------------------------------------------------------------------------------------------------------------------',
    'Scenario             | Bones | Samples | Avg Iter | Max Iter | Avg (ms) | p95 (ms) | Solves/s | Avg Err (px) | Status (R/C/U) | Det',
    '------------------------------------------------------------------------------------------------------------------------------',
  ];
  for (const s of report.scenarios) {
    const statusTriplet = `${s.reachedCount}/${s.constrainedCount}/${s.unreachableCount}`;
    lines.push(
      `${s.label.padEnd(20)} | ` +
        `${String(s.chainBones).padStart(5)} | ` +
        `${String(s.samples).padStart(7)} | ` +
        `${s.avgIterations.toFixed(2).padStart(8)} | ` +
        `${String(s.maxIterationsUsed).padStart(8)} | ` +
        `${s.avgEvalMs.toFixed(4).padStart(8)} | ` +
        `${s.p95EvalMs.toFixed(4).padStart(8)} | ` +
        `${String(s.solvesPerSecond).padStart(8)} | ` +
        `${s.avgErrorPx.toFixed(3).padStart(12)} | ` +
        `${statusTriplet.padStart(14)} | ` +
        `${s.deterministicMatch ? 'OK' : 'FAIL'}`,
    );
  }
  lines.push(
    '------------------------------------------------------------------------------------------------------------------------------',
  );
  return lines.join('\n');
}
