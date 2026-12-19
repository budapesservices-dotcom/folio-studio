import {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  createCharacterPhysicsState,
  stepCharacterPhysics,
  type CharacterPhysicsCollider,
  type CharacterPhysicsConfig,
  type CharacterPhysicsInput,
  type CharacterPhysicsState,
} from '../src/engines/physics';

export type CharacterPhysicsBenchmarkScale = 'small' | 'medium' | 'large' | 'stress' | 'standard' | 'all';
export interface CharacterPhysicsBenchmarkOptions {
  readonly scale?: CharacterPhysicsBenchmarkScale;
  readonly samples?: number;
}
export interface CharacterPhysicsScenarioMetrics {
  readonly name: string;
  readonly characterCount: number;
  readonly colliderCount: number;
  readonly samples: number;
  readonly warmupFrames: number;
  readonly coldFrameMs: number;
  readonly avgFrameMs: number;
  readonly p50FrameMs: number;
  readonly p95FrameMs: number;
  readonly p99FrameMs: number;
  readonly minFrameMs: number;
  readonly maxFrameMs: number;
  readonly theoreticalFps: number;
  readonly averageSimulatedStepsPerActorFrame: number;
  readonly averageGroundedRatio: number;
  readonly droppedTimeFrameCount: number;
  readonly totalDroppedTimeMs: number;
  readonly maxDroppedTimeMs: number;
  readonly heapDeltaKb: number | null;
  readonly finiteState: boolean;
  readonly deterministicMatch: boolean;
  readonly checksum: number;
}
export interface CharacterPhysicsBenchmarkReport {
  readonly timestamp: string;
  readonly nodeVersion: string;
  readonly scenarios: readonly CharacterPhysicsScenarioMetrics[];
}
type ScenarioKey = 'small' | 'medium' | 'large' | 'stress';
interface ScenarioDefinition {
  readonly name: string;
  readonly characterCount: number;
  readonly colliderCount: number;
}
interface SceneFrameResult {
  readonly states: CharacterPhysicsState[];
  readonly simulatedSteps: number;
  readonly droppedTimeMs: number;
  readonly groundedCount: number;
  readonly finiteState: boolean;
}
const GROUND_Y = 600;
const LANE_SPACING = 360;
const FRAME_DELTA_MS = 1000 / 60;
const WARMUP_FRAMES = 24;
const SCENARIOS: Record<ScenarioKey, ScenarioDefinition> = {
  small: { name: 'Small', characterCount: 1, colliderCount: 8 },
  medium: { name: 'Medium', characterCount: 4, colliderCount: 32 },
  large: { name: 'Large', characterCount: 16, colliderCount: 96 },
  stress: { name: 'Stress', characterCount: 32, colliderCount: 192 },
};
const STANDARD_SCENARIOS: readonly ScenarioKey[] = ['small', 'medium', 'large'];
const ALL_SCENARIOS: readonly ScenarioKey[] = ['small', 'medium', 'large', 'stress'];

function round(value: number, digits = 4): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
function percentile(sorted: readonly number[], ratio: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1));
  return sorted[index];
}
function readHeapUsedBytes(): number | null {
  const nodeProc = (globalThis as unknown as {
    process?: { memoryUsage?: () => { heapUsed: number } };
  }).process;
  return nodeProc?.memoryUsage ? nodeProc.memoryUsage().heapUsed : null;
}
function createColliderWorld(characterCount: number, colliderCount: number): CharacterPhysicsCollider[] {
  const colliders: CharacterPhysicsCollider[] = [{
    id: 'physics-benchmark-ground',
    x: -300,
    y: GROUND_Y,
    width: characterCount * LANE_SPACING + 600,
    height: 160,
  }];
  for (let index = 1; index < colliderCount; index += 1) {
    const lane = index % characterCount;
    const slot = Math.floor(index / characterCount);
    const x = lane * LANE_SPACING + 72 + (slot % 3) * 56;
    const variant = slot % 4;
    const id = 'physics-benchmark-collider-' + index;
    if (variant === 0) {
      colliders.push({
        id, x, y: GROUND_Y - 88 - (Math.floor(slot / 4) % 2) * 28,
        width: 100, height: 12, oneWay: true,
      });
    } else if (variant === 1) {
      const height = 12 + (slot % 3) * 9;
      colliders.push({ id, x, y: GROUND_Y - height, width: 42 + (slot % 2) * 12, height });
    } else if (variant === 2) {
      colliders.push({
        id, x, y: GROUND_Y - 42, width: 72, height: 42,
        slopeDirection: (lane + slot) % 2 === 0 ? 'rising-right' : 'rising-left',
      });
    } else {
      const height = 16 + (slot % 2) * 8;
      colliders.push({ id, x, y: GROUND_Y - height, width: 56, height });
    }
  }
  return colliders;
}
function createInitialStates(characterCount: number): CharacterPhysicsState[] {
  return Array.from({ length: characterCount }, (_, index) =>
    createCharacterPhysicsState({ x: index * LANE_SPACING + 24, y: GROUND_Y }),
  );
}
function cloneStates(states: readonly CharacterPhysicsState[]): CharacterPhysicsState[] {
  return states.map((state) => ({
    ...state,
    position: { ...state.position },
    spawnPosition: { ...state.spawnPosition },
    velocity: { ...state.velocity },
  }));
}
function createInput(frame: number, actorIndex: number): CharacterPhysicsInput {
  const phase = (frame + actorIndex * 37) % 180;
  const movementPhase = phase % 120;
  const crouch = phase >= 145 && phase < 165;
  return {
    moveX: movementPhase < 48 ? 1 : movementPhase < 88 ? -1 : 0,
    run: phase % 60 < 35,
    crouch,
    jumpPressed: phase === 20 || phase === 110,
    jumpHeld: (phase >= 20 && phase < 38) || (phase >= 110 && phase < 128),
    jumpReleased: phase === 38 || phase === 128,
    dropThroughPressed: crouch && phase === 150,
  };
}
function isFiniteState(state: CharacterPhysicsState): boolean {
  const values = [
    state.position.x, state.position.y, state.spawnPosition.x, state.spawnPosition.y,
    state.velocity.x, state.velocity.y, state.jumpHoldRemainingMs, state.dashRemainingMs,
    state.dashCooldownRemainingMs, state.dashDirection, state.wallContactDirection,
    state.wallJumpControlRemainingMs, state.dropThroughRemainingMs, state.facing,
    state.coyoteTimeRemainingMs, state.jumpBufferRemainingMs, state.accumulatorMs, state.tick,
  ];
  return values.every(Number.isFinite) && typeof state.grounded === 'boolean';
}
function simulateSceneFrame(
  states: readonly CharacterPhysicsState[],
  frame: number,
  colliders: readonly CharacterPhysicsCollider[],
  config: CharacterPhysicsConfig,
): SceneFrameResult {
  const nextStates = new Array<CharacterPhysicsState>(states.length);
  let simulatedSteps = 0;
  let droppedTimeMs = 0;
  let groundedCount = 0;
  let finiteState = true;
  for (let actor = 0; actor < states.length; actor += 1) {
    const result = stepCharacterPhysics(
      states[actor], createInput(frame, actor), colliders, config, FRAME_DELTA_MS,
    );
    nextStates[actor] = result.state;
    simulatedSteps += result.simulatedSteps;
    droppedTimeMs += result.droppedTimeMs;
    if (result.state.grounded) groundedCount += 1;
    finiteState = finiteState && isFiniteState(result.state) && Number.isFinite(result.droppedTimeMs);
  }
  return { states: nextStates, simulatedSteps, droppedTimeMs, groundedCount, finiteState };
}
function stateChecksum(states: readonly CharacterPhysicsState[]): number {
  let checksum = 0;
  for (let index = 0; index < states.length; index += 1) {
    const state = states[index];
    const weight = index + 1;
    checksum += state.position.x * weight + state.position.y * 0.5 +
      state.velocity.x * 0.125 + state.velocity.y * 0.0625 + state.tick;
  }
  return round(checksum, 6);
}
function runScenario(scenario: ScenarioDefinition, sampleCount: number): CharacterPhysicsScenarioMetrics {
  const config: CharacterPhysicsConfig = {
    ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
    body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
  };
  const world = createColliderWorld(scenario.characterCount, scenario.colliderCount);
  const coldStart = performance.now();
  const coldResult = simulateSceneFrame(createInitialStates(scenario.characterCount), 0, world, config);
  const coldFrameMs = performance.now() - coldStart;
  let warmStates = createInitialStates(scenario.characterCount);
  let finiteState = coldResult.finiteState;
  for (let frame = 0; frame < WARMUP_FRAMES; frame += 1) {
    const result = simulateSceneFrame(warmStates, frame, world, config);
    warmStates = result.states;
    finiteState = finiteState && result.finiteState;
  }
  const baselineStates = cloneStates(warmStates);
  let measuredStates = cloneStates(baselineStates);
  const frameTimings: number[] = new Array(sampleCount);
  let totalFrameMs = 0;
  let totalSimulatedSteps = 0;
  let groundedActorFrames = 0;
  let droppedTimeFrameCount = 0;
  let totalDroppedTimeMs = 0;
  let maxDroppedTimeMs = 0;
  const heapBefore = readHeapUsedBytes();
  for (let sample = 0; sample < sampleCount; sample += 1) {
    const start = performance.now();
    const result = simulateSceneFrame(measuredStates, WARMUP_FRAMES + sample, world, config);
    const elapsed = performance.now() - start;
    frameTimings[sample] = elapsed;
    totalFrameMs += elapsed;
    measuredStates = result.states;
    totalSimulatedSteps += result.simulatedSteps;
    groundedActorFrames += result.groundedCount;
    totalDroppedTimeMs += result.droppedTimeMs;
    if (result.droppedTimeMs > 0) droppedTimeFrameCount += 1;
    maxDroppedTimeMs = Math.max(maxDroppedTimeMs, result.droppedTimeMs);
    finiteState = finiteState && result.finiteState && Number.isFinite(elapsed);
  }
  let replayStates = cloneStates(baselineStates);
  for (let sample = 0; sample < sampleCount; sample += 1) {
    const replay = simulateSceneFrame(replayStates, WARMUP_FRAMES + sample, world, config);
    replayStates = replay.states;
    finiteState = finiteState && replay.finiteState;
  }
  const heapAfter = readHeapUsedBytes();
  const sorted = [...frameTimings].sort((a, b) => a - b);
  const avgFrameMs = totalFrameMs / sampleCount;
  const denominator = sampleCount * scenario.characterCount;
  const heapDeltaKb = heapBefore === null || heapAfter === null
    ? null
    : round((heapAfter - heapBefore) / 1024, 1);
  return {
    name: scenario.name,
    characterCount: scenario.characterCount,
    colliderCount: world.length,
    samples: sampleCount,
    warmupFrames: WARMUP_FRAMES,
    coldFrameMs: round(coldFrameMs),
    avgFrameMs: round(avgFrameMs),
    p50FrameMs: round(percentile(sorted, 0.5)),
    p95FrameMs: round(percentile(sorted, 0.95)),
    p99FrameMs: round(percentile(sorted, 0.99)),
    minFrameMs: round(sorted[0] ?? 0),
    maxFrameMs: round(sorted[sorted.length - 1] ?? 0),
    theoreticalFps: round(1000 / Math.max(avgFrameMs, 1e-6), 1),
    averageSimulatedStepsPerActorFrame: round(totalSimulatedSteps / denominator, 3),
    averageGroundedRatio: round(groundedActorFrames / denominator, 3),
    droppedTimeFrameCount,
    totalDroppedTimeMs: round(totalDroppedTimeMs),
    maxDroppedTimeMs: round(maxDroppedTimeMs),
    heapDeltaKb,
    finiteState,
    deterministicMatch: JSON.stringify(measuredStates) === JSON.stringify(replayStates),
    checksum: stateChecksum(measuredStates),
  };
}
export function runCharacterPhysicsBenchmark(
  options: CharacterPhysicsBenchmarkOptions = {},
): CharacterPhysicsBenchmarkReport {
  const scale = options.scale ?? 'standard';
  const sampleCount = options.samples ?? 100;
  if (!Number.isInteger(sampleCount) || sampleCount < 5 || sampleCount > 500) {
    throw new Error('Character Physics benchmark samples must be an integer from 5 to 500.');
  }
  const selected: readonly ScenarioKey[] = scale === 'all'
    ? ALL_SCENARIOS
    : scale === 'standard' ? STANDARD_SCENARIOS : [scale];
  const nodeProc = (globalThis as unknown as { process?: { version?: string } }).process;
  return {
    timestamp: new Date().toISOString(),
    nodeVersion: nodeProc?.version ?? 'browser',
    scenarios: selected.map((key) => runScenario(SCENARIOS[key], sampleCount)),
  };
}
export function formatCharacterPhysicsBenchmarkReport(
  report: CharacterPhysicsBenchmarkReport,
): string {
  const lines = [
    'FOLIO Character Physics Kernel Benchmark (' + report.timestamp + ')',
    'Scenario | Actors | Colliders | Avg ms | p50 ms | p95 ms | p99 ms | Max ms | FPS | Steps/actor | Grounded | Drop frames | Replay',
  ];
  for (const scenario of report.scenarios) {
    lines.push(
      scenario.name.padEnd(8) + ' | ' +
      String(scenario.characterCount).padStart(6) + ' | ' +
      String(scenario.colliderCount).padStart(9) + ' | ' +
      scenario.avgFrameMs.toFixed(4).padStart(6) + ' | ' +
      scenario.p50FrameMs.toFixed(4).padStart(6) + ' | ' +
      scenario.p95FrameMs.toFixed(4).padStart(6) + ' | ' +
      scenario.p99FrameMs.toFixed(4).padStart(6) + ' | ' +
      scenario.maxFrameMs.toFixed(4).padStart(6) + ' | ' +
      scenario.theoreticalFps.toFixed(1).padStart(5) + ' | ' +
      scenario.averageSimulatedStepsPerActorFrame.toFixed(2).padStart(11) + ' | ' +
      scenario.averageGroundedRatio.toFixed(2).padStart(8) + ' | ' +
      String(scenario.droppedTimeFrameCount).padStart(11) + ' | ' +
      (scenario.finiteState && scenario.deterministicMatch ? 'OK' : 'FAIL') +
      ' | heap ' + (scenario.heapDeltaKb === null ? 'n/a' : scenario.heapDeltaKb.toFixed(1) + ' KB'),
    );
  }
  lines.push('Latency is telemetry only; CI runner timing is not low-spec device acceptance.');
  return lines.join('\n');
}
