import {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  createCharacterPhysicsState,
  getCharacterPhysicsRootAnchorOffset,
  stepCharacterPhysics,
  type CharacterPhysicsCollider,
  type CharacterPhysicsConfig,
  type CharacterPhysicsInput,
  type CharacterPhysicsState,
} from '../src/engines/physics';
import type { RigDefinition, RigPoseMap } from '../src/core/document/types';
import {
  CAP_ELASTIC_SPRING,
  buildPreparedRig,
  createRigFkScratchBuffer,
  createRigSecondaryMotionKernel,
  evaluatePreparedRigFkIntoBuffer,
  JOINT_HINGE,
  type RigSecondaryMotionRig,
  type RigSecondaryMotionState,
} from '../src/engines/rig';

export type CharacterRigBenchmarkScale = 'small' | 'medium' | 'large' | 'stress' | 'standard' | 'all';
export interface CharacterRigBenchmarkOptions {
  readonly scale?: CharacterRigBenchmarkScale;
  readonly samples?: number;
}
export interface CharacterRigScenarioMetrics {
  readonly name: string;
  readonly characterCount: number;
  readonly colliderCount: number;
  readonly bonesPerCharacter: number;
  readonly springBonesPerCharacter: number;
  readonly totalBones: number;
  readonly samples: number;
  readonly warmupFrames: number;
  readonly coldPrepareMs: number;
  readonly coldFrameMs: number;
  readonly avgFrameMs: number;
  readonly p50FrameMs: number;
  readonly p95FrameMs: number;
  readonly p99FrameMs: number;
  readonly maxFrameMs: number;
  readonly theoreticalFps: number;
  readonly averagePhysicsStepsPerActorFrame: number;
  readonly averageGroundedRatio: number;
  readonly droppedTimeFrameCount: number;
  readonly totalDroppedTimeMs: number;
  readonly maxSpringAngleDeg: number;
  readonly maxSpringAngularVelocityDegPerSecond: number;
  readonly heapDeltaKb: number | null;
  readonly finiteState: boolean;
  readonly deterministicMatch: boolean;
  readonly checksum: number;
}
export interface CharacterRigBenchmarkReport {
  readonly timestamp: string;
  readonly nodeVersion: string;
  readonly scenarios: readonly CharacterRigScenarioMetrics[];
}

type ScenarioKey = 'small' | 'medium' | 'large' | 'stress';
type Mutable<T> = { -readonly [P in keyof T]: T[P] };
interface ScenarioDefinition {
  readonly name: string;
  readonly characterCount: number;
  readonly colliderCount: number;
}
interface RigActorRuntime {
  readonly id: string;
  readonly baseRootAnchorX: number;
  readonly baseRootAnchorY: number;
  readonly prepared: ReturnType<typeof buildPreparedRig>;
  readonly scratch: ReturnType<typeof createRigFkScratchBuffer>;
  readonly springRig: Mutable<RigSecondaryMotionRig>;
  readonly springBoneIds: readonly string[];
}
interface FrameResult {
  readonly physicsStates: CharacterPhysicsState[];
  readonly secondaryMotionState: RigSecondaryMotionState;
  readonly simulatedSteps: number;
  readonly droppedTimeMs: number;
  readonly groundedCount: number;
  readonly finiteState: boolean;
  readonly maxSpringAngleDeg: number;
  readonly maxSpringAngularVelocityDegPerSecond: number;
  readonly checksum: number;
}

const GROUND_Y = 600;
const LANE_SPACING = 360;
const FRAME_DELTA_MS = 1000 / 60;
const WARMUP_FRAMES = 24;
const BONES_PER_CHARACTER = 6;
const SPRING_BONES_PER_CHARACTER = 3;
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
    id: 'character-rig-benchmark-ground',
    x: -300,
    y: GROUND_Y,
    width: characterCount * LANE_SPACING + 600,
    height: 160,
  }];

  for (let index = 1; index < colliderCount; index += 1) {
    const lane = index % characterCount;
    const slot = Math.floor(index / characterCount);
    const x = lane * LANE_SPACING + 72 + (slot % 3) * 56;
    const id = 'character-rig-benchmark-collider-' + index;
    const variant = slot % 4;

    if (variant === 0) {
      colliders.push({
        id,
        x,
        y: GROUND_Y - 88 - (Math.floor(slot / 4) % 2) * 28,
        width: 100,
        height: 12,
        oneWay: true,
      });
    } else if (variant === 1) {
      const height = 12 + (slot % 3) * 9;
      colliders.push({ id, x, y: GROUND_Y - height, width: 42 + (slot % 2) * 12, height });
    } else if (variant === 2) {
      colliders.push({
        id,
        x,
        y: GROUND_Y - 42,
        width: 72,
        height: 42,
        slopeDirection: (lane + slot) % 2 === 0 ? 'rising-right' : 'rising-left',
      });
    } else {
      const height = 16 + (slot % 2) * 8;
      colliders.push({ id, x, y: GROUND_Y - height, width: 56, height });
    }
  }

  return colliders;
}

function createCharacterRig(actorIndex: number): RigDefinition {
  const rootX = actorIndex * LANE_SPACING + 24;
  const rootY = GROUND_Y - DEFAULT_CHARACTER_PHYSICS_CONFIG.body.height / 2;
  const springConfig = {
    stiffness: 180,
    damping: 20,
    inertiaSeconds: 0.08,
    linearInertiaSeconds: 0.14,
    maxAngleDeg: 42,
  } as const;

  return {
    id: 'character-rig-benchmark-' + actorIndex,
    name: 'Character Rig Benchmark ' + actorIndex,
    schemaVersion: 1,
    rootBoneId: 'root',
    rootAnchor: { x: rootX, y: rootY },
    bones: [
      {
        id: 'root',
        name: 'Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 32 },
        joint: { type: 'fixed' },
        capabilities: { rigid: true },
      },
      {
        id: 'spine',
        name: 'Spine',
        parentBoneId: 'root',
        attachRatio: 0.75,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 44 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true },
      },
      {
        id: 'head',
        name: 'Head',
        parentBoneId: 'spine',
        attachRatio: 0.9,
        restPose: { x: 0, y: 0, rotationDeg: -12, length: 26 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true },
      },
      {
        id: 'hair-mid',
        name: 'Hair Mid',
        parentBoneId: 'head',
        attachRatio: 1,
        restPose: { x: 0, y: 0, rotationDeg: 90, length: 22 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true, elasticSpring: true },
        secondaryMotion: springConfig,
      },
      {
        id: 'hair-tip',
        name: 'Hair Tip',
        parentBoneId: 'hair-mid',
        attachRatio: 1,
        restPose: { x: 0, y: 0, rotationDeg: 12, length: 18 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true, elasticSpring: true },
        secondaryMotion: { ...springConfig, stiffness: 145, damping: 17, linearInertiaSeconds: 0.18 },
      },
      {
        id: 'cape',
        name: 'Cape',
        parentBoneId: 'spine',
        attachRatio: 0.35,
        restPose: { x: 0, y: 0, rotationDeg: 90, length: 48 },
        joint: { type: 'hinge' },
        capabilities: { rigid: true, elasticSpring: true },
        secondaryMotion: { ...springConfig, stiffness: 115, damping: 15, linearInertiaSeconds: 0.2 },
      },
    ],
    bindings: [],
  };
}

function createRigActor(actorIndex: number): RigActorRuntime {
  const rig = createCharacterRig(actorIndex);
  const prepared = buildPreparedRig(rig);

  if (!prepared.valid || prepared.evalCount !== BONES_PER_CHARACTER) {
    throw new Error(
      'Character Rig benchmark generated an invalid rig: ' +
      JSON.stringify({ rigId: rig.id, diagnostics: prepared.diagnostics, evalCount: prepared.evalCount }),
    );
  }

  const springBones = prepared.orderedBones.map((bone, index) => ({
    id: bone.id,
    parentIndex: prepared.parentEvalIndex[index],
    attachRatio: prepared.attachRatios[index],
    restX: prepared.restX[index],
    restY: prepared.restY[index],
    restRotDeg: prepared.restRotDeg[index],
    restLength: prepared.restLength[index],
    restScaleX: prepared.restScaleX[index],
    sliderAxisX: prepared.sliderAxisX[index],
    sliderAxisY: prepared.sliderAxisY[index],
    jointCode: prepared.jointCodes[index],
    capabilityFlags: prepared.capabilityFlags[index],
    ...(bone.secondaryMotion ? { secondaryMotion: bone.secondaryMotion } : {}),
  }));

  const springBoneIds = springBones
    .filter((bone) => (bone.capabilityFlags & CAP_ELASTIC_SPRING) !== 0 && bone.jointCode === JOINT_HINGE)
    .map((bone) => bone.id);

  if (springBoneIds.length !== SPRING_BONES_PER_CHARACTER) {
    throw new Error('Character Rig benchmark spring-bone fixture does not match its declared scale.');
  }

  const springRig: Mutable<RigSecondaryMotionRig> = {
    id: rig.id,
    rootAnchorX: prepared.rootAnchorX,
    rootAnchorY: prepared.rootAnchorY,
    rootAnchorRotDeg: prepared.rootAnchorRotDeg,
    bones: springBones,
  };

  return {
    id: rig.id,
    baseRootAnchorX: prepared.rootAnchorX,
    baseRootAnchorY: prepared.rootAnchorY,
    prepared,
    scratch: createRigFkScratchBuffer(prepared.evalCount),
    springRig,
    springBoneIds,
  };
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

function createInitialPhysicsStates(actors: readonly RigActorRuntime[]): CharacterPhysicsState[] {
  return actors.map((actor) => createCharacterPhysicsState({
    x: actor.baseRootAnchorX,
    y: GROUND_Y,
  }));
}

function clonePhysicsStates(states: readonly CharacterPhysicsState[]): CharacterPhysicsState[] {
  return states.map((state) => ({
    ...state,
    position: { ...state.position },
    spawnPosition: { ...state.spawnPosition },
    velocity: { ...state.velocity },
  }));
}

function cloneSecondaryMotionState(state: RigSecondaryMotionState): RigSecondaryMotionState {
  const bones: Record<string, RigSecondaryMotionState['bones'][string]> = Object.create(null);
  for (const key of Object.keys(state.bones)) bones[key] = { ...state.bones[key] };
  return { accumulatorMs: state.accumulatorMs, bones };
}

function isFinitePhysicsState(state: CharacterPhysicsState): boolean {
  return [
    state.position.x, state.position.y,
    state.spawnPosition.x, state.spawnPosition.y,
    state.velocity.x, state.velocity.y,
    state.jumpHoldRemainingMs, state.dashRemainingMs, state.dashCooldownRemainingMs,
    state.dashDirection, state.wallContactDirection, state.wallJumpControlRemainingMs,
    state.dropThroughRemainingMs, state.facing, state.coyoteTimeRemainingMs,
    state.jumpBufferRemainingMs, state.accumulatorMs, state.tick,
  ].every(Number.isFinite) && typeof state.grounded === 'boolean';
}

function isFiniteSecondaryMotionState(state: RigSecondaryMotionState): boolean {
  if (!Number.isFinite(state.accumulatorMs)) return false;
  return Object.values(state.bones).every((bone) => [
    bone.parentAngleDeg, bone.previousAngleDeg, bone.parentX, bone.parentY,
    bone.angleDeg, bone.angularVelocityDegPerSecond,
  ].every(Number.isFinite));
}

function isFiniteRigOutput(actor: RigActorRuntime): boolean {
  for (let index = 0; index < actor.prepared.evalCount; index += 1) {
    if (![
      actor.scratch.worldA[index], actor.scratch.worldB[index],
      actor.scratch.worldC[index], actor.scratch.worldD[index],
      actor.scratch.worldTx[index], actor.scratch.worldTy[index],
      actor.scratch.worldRot[index], actor.scratch.headX[index],
      actor.scratch.headY[index], actor.scratch.tailX[index], actor.scratch.tailY[index],
    ].every(Number.isFinite)) return false;
  }
  return true;
}

function simulateFrame(
  physicsStates: readonly CharacterPhysicsState[],
  secondaryMotionState: RigSecondaryMotionState,
  frame: number,
  actors: readonly RigActorRuntime[],
  colliders: readonly CharacterPhysicsCollider[],
  config: CharacterPhysicsConfig,
  secondaryKernel: ReturnType<typeof createRigSecondaryMotionKernel>,
): FrameResult {
  const nextPhysicsStates = new Array<CharacterPhysicsState>(physicsStates.length);
  const rootOffsets = new Array<{ x: number; y: number }>(physicsStates.length);
  let simulatedSteps = 0;
  let droppedTimeMs = 0;
  let groundedCount = 0;
  let finiteState = true;

  for (let actorIndex = 0; actorIndex < physicsStates.length; actorIndex += 1) {
    const result = stepCharacterPhysics(
      physicsStates[actorIndex],
      createInput(frame, actorIndex),
      colliders,
      config,
      FRAME_DELTA_MS,
    );
    const offset = getCharacterPhysicsRootAnchorOffset(result.state);
    const actor = actors[actorIndex];

    nextPhysicsStates[actorIndex] = result.state;
    rootOffsets[actorIndex] = offset;
    actor.springRig.rootAnchorX = actor.baseRootAnchorX + offset.x;
    actor.springRig.rootAnchorY = actor.baseRootAnchorY + offset.y;
    simulatedSteps += result.simulatedSteps;
    droppedTimeMs += result.droppedTimeMs;
    if (result.state.grounded) groundedCount += 1;
    finiteState = finiteState &&
      isFinitePhysicsState(result.state) &&
      Number.isFinite(offset.x) &&
      Number.isFinite(offset.y) &&
      Number.isFinite(result.droppedTimeMs);
  }

  const sourcePoses: Record<string, RigPoseMap> = Object.create(null);
  for (const actor of actors) sourcePoses[actor.id] = Object.create(null);

  const secondaryResult = secondaryKernel.step(
    secondaryMotionState,
    actors.map((actor) => actor.springRig),
    sourcePoses,
    FRAME_DELTA_MS,
  );
  finiteState = finiteState && isFiniteSecondaryMotionState(secondaryResult.state);

  let maxSpringAngleDeg = 0;
  let maxSpringAngularVelocityDegPerSecond = 0;
  let checksum = 0;

  for (let actorIndex = 0; actorIndex < actors.length; actorIndex += 1) {
    const actor = actors[actorIndex];
    for (const boneId of actor.springBoneIds) {
      const spring = secondaryResult.state.bones[actor.id + '::' + boneId];
      if (!spring) {
        finiteState = false;
        continue;
      }
      maxSpringAngleDeg = Math.max(maxSpringAngleDeg, Math.abs(spring.angleDeg));
      maxSpringAngularVelocityDegPerSecond = Math.max(
        maxSpringAngularVelocityDegPerSecond,
        Math.abs(spring.angularVelocityDegPerSecond),
      );
      checksum += spring.angleDeg * 0.31 + spring.angularVelocityDegPerSecond * 0.003;
    }

    const evaluatedBones = evaluatePreparedRigFkIntoBuffer(
      actor.prepared,
      secondaryResult.posesByRigId[actor.id],
      actor.scratch,
      rootOffsets[actorIndex],
    );
    finiteState = finiteState &&
      evaluatedBones === actor.prepared.evalCount &&
      isFiniteRigOutput(actor);

    const physics = nextPhysicsStates[actorIndex];
    const lastBoneIndex = actor.prepared.evalCount - 1;
    checksum += physics.position.x * (actorIndex + 1) +
      physics.position.y * 0.5 +
      physics.velocity.x * 0.125 +
      physics.velocity.y * 0.0625 +
      physics.tick +
      actor.scratch.tailX[lastBoneIndex] * 0.01 +
      actor.scratch.tailY[lastBoneIndex] * 0.005 +
      actor.scratch.worldRot[lastBoneIndex] * 0.1;
  }

  return {
    physicsStates: nextPhysicsStates,
    secondaryMotionState: secondaryResult.state,
    simulatedSteps,
    droppedTimeMs,
    groundedCount,
    finiteState: finiteState && Number.isFinite(checksum),
    maxSpringAngleDeg,
    maxSpringAngularVelocityDegPerSecond,
    checksum: round(checksum, 6),
  };
}

function runScenario(scenario: ScenarioDefinition, sampleCount: number): CharacterRigScenarioMetrics {
  const prepareStart = performance.now();
  const actors = Array.from({ length: scenario.characterCount }, (_, index) => createRigActor(index));
  const coldPrepareMs = performance.now() - prepareStart;
  const colliders = createColliderWorld(scenario.characterCount, scenario.colliderCount);
  const config: CharacterPhysicsConfig = {
    ...DEFAULT_CHARACTER_PHYSICS_CONFIG,
    body: { ...DEFAULT_CHARACTER_PHYSICS_CONFIG.body },
  };
  const secondaryKernel = createRigSecondaryMotionKernel();

  const coldStart = performance.now();
  const coldResult = simulateFrame(
    createInitialPhysicsStates(actors),
    secondaryKernel.createState(),
    0,
    actors,
    colliders,
    config,
    secondaryKernel,
  );
  const coldFrameMs = performance.now() - coldStart;

  let warmPhysics = createInitialPhysicsStates(actors);
  let warmSecondary = secondaryKernel.createState();
  let finiteState = coldResult.finiteState;

  for (let frame = 0; frame < WARMUP_FRAMES; frame += 1) {
    const result = simulateFrame(
      warmPhysics, warmSecondary, frame, actors, colliders, config, secondaryKernel,
    );
    warmPhysics = result.physicsStates;
    warmSecondary = result.secondaryMotionState;
    finiteState = finiteState && result.finiteState;
  }

  const baselinePhysics = clonePhysicsStates(warmPhysics);
  const baselineSecondary = cloneSecondaryMotionState(warmSecondary);
  let measuredPhysics = clonePhysicsStates(baselinePhysics);
  let measuredSecondary = cloneSecondaryMotionState(baselineSecondary);
  const frameTimings = new Array<number>(sampleCount);
  let totalFrameMs = 0;
  let totalSimulatedSteps = 0;
  let groundedActorFrames = 0;
  let droppedTimeFrameCount = 0;
  let totalDroppedTimeMs = 0;
  let maxSpringAngleDeg = 0;
  let maxSpringAngularVelocityDegPerSecond = 0;
  let measuredChecksum = 0;
  const heapBefore = readHeapUsedBytes();

  for (let sample = 0; sample < sampleCount; sample += 1) {
    const start = performance.now();
    const result = simulateFrame(
      measuredPhysics,
      measuredSecondary,
      WARMUP_FRAMES + sample,
      actors,
      colliders,
      config,
      secondaryKernel,
    );
    const elapsed = performance.now() - start;

    frameTimings[sample] = elapsed;
    totalFrameMs += elapsed;
    measuredPhysics = result.physicsStates;
    measuredSecondary = result.secondaryMotionState;
    measuredChecksum = result.checksum;
    totalSimulatedSteps += result.simulatedSteps;
    groundedActorFrames += result.groundedCount;
    totalDroppedTimeMs += result.droppedTimeMs;
    if (result.droppedTimeMs > 0) droppedTimeFrameCount += 1;
    maxSpringAngleDeg = Math.max(maxSpringAngleDeg, result.maxSpringAngleDeg);
    maxSpringAngularVelocityDegPerSecond = Math.max(
      maxSpringAngularVelocityDegPerSecond,
      result.maxSpringAngularVelocityDegPerSecond,
    );
    finiteState = finiteState && result.finiteState && Number.isFinite(elapsed);
  }

  let replayPhysics = clonePhysicsStates(baselinePhysics);
  let replaySecondary = cloneSecondaryMotionState(baselineSecondary);
  let replayFiniteState = true;
  let replayChecksum = 0;
  for (let sample = 0; sample < sampleCount; sample += 1) {
    const result = simulateFrame(
      replayPhysics,
      replaySecondary,
      WARMUP_FRAMES + sample,
      actors,
      colliders,
      config,
      secondaryKernel,
    );
    replayPhysics = result.physicsStates;
    replaySecondary = result.secondaryMotionState;
    replayChecksum = result.checksum;
    replayFiniteState = replayFiniteState && result.finiteState;
  }

  const heapAfter = readHeapUsedBytes();
  const sorted = [...frameTimings].sort((a, b) => a - b);
  const avgFrameMs = totalFrameMs / sampleCount;
  const denominator = sampleCount * scenario.characterCount;
  const heapDeltaKb = heapBefore === null || heapAfter === null
    ? null
    : round((heapAfter - heapBefore) / 1024, 1);
  const deterministicMatch =
    JSON.stringify(measuredPhysics) === JSON.stringify(replayPhysics) &&
    JSON.stringify(measuredSecondary) === JSON.stringify(replaySecondary) &&
    measuredChecksum === replayChecksum;

  return {
    name: scenario.name,
    characterCount: scenario.characterCount,
    colliderCount: colliders.length,
    bonesPerCharacter: BONES_PER_CHARACTER,
    springBonesPerCharacter: SPRING_BONES_PER_CHARACTER,
    totalBones: BONES_PER_CHARACTER * scenario.characterCount,
    samples: sampleCount,
    warmupFrames: WARMUP_FRAMES,
    coldPrepareMs: round(coldPrepareMs),
    coldFrameMs: round(coldFrameMs),
    avgFrameMs: round(avgFrameMs),
    p50FrameMs: round(percentile(sorted, 0.5)),
    p95FrameMs: round(percentile(sorted, 0.95)),
    p99FrameMs: round(percentile(sorted, 0.99)),
    maxFrameMs: round(sorted[sorted.length - 1] ?? 0),
    theoreticalFps: round(1000 / Math.max(avgFrameMs, 1e-6), 1),
    averagePhysicsStepsPerActorFrame: round(totalSimulatedSteps / denominator, 3),
    averageGroundedRatio: round(groundedActorFrames / denominator, 3),
    droppedTimeFrameCount,
    totalDroppedTimeMs: round(totalDroppedTimeMs),
    maxSpringAngleDeg: round(maxSpringAngleDeg, 5),
    maxSpringAngularVelocityDegPerSecond: round(maxSpringAngularVelocityDegPerSecond, 5),
    heapDeltaKb,
    finiteState: finiteState && replayFiniteState,
    deterministicMatch,
    checksum: measuredChecksum,
  };
}

export function runCharacterRigBenchmark(
  options: CharacterRigBenchmarkOptions = {},
): CharacterRigBenchmarkReport {
  const scale = options.scale ?? 'standard';
  const sampleCount = options.samples ?? 100;
  if (!Number.isInteger(sampleCount) || sampleCount < 5 || sampleCount > 500) {
    throw new Error('Character Rig benchmark samples must be an integer from 5 to 500.');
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

export function formatCharacterRigBenchmarkReport(report: CharacterRigBenchmarkReport): string {
  const lines = [
    'FOLIO Integrated Character Physics + Rig + Secondary Motion Benchmark (' + report.timestamp + ')',
    '------------------------------------------------------------------------------------------------------------------------',
    'Scenario | Actors | Colliders | Bones | Springs | Avg ms | P50 ms | P95 ms | P99 ms | FPS | Spring max° | Dropped | Replay',
    '------------------------------------------------------------------------------------------------------------------------',
  ];

  for (const scenario of report.scenarios) {
    lines.push(
      scenario.name.padEnd(8) + ' | ' +
      String(scenario.characterCount).padStart(6) + ' | ' +
      String(scenario.colliderCount).padStart(9) + ' | ' +
      String(scenario.totalBones).padStart(5) + ' | ' +
      String(scenario.springBonesPerCharacter * scenario.characterCount).padStart(7) + ' | ' +
      scenario.avgFrameMs.toFixed(4).padStart(6) + ' | ' +
      scenario.p50FrameMs.toFixed(4).padStart(6) + ' | ' +
      scenario.p95FrameMs.toFixed(4).padStart(6) + ' | ' +
      scenario.p99FrameMs.toFixed(4).padStart(6) + ' | ' +
      String(scenario.theoreticalFps).padStart(6) + ' | ' +
      scenario.maxSpringAngleDeg.toFixed(3).padStart(11) + ' | ' +
      String(scenario.droppedTimeFrameCount).padStart(7) + ' | ' +
      (scenario.deterministicMatch && scenario.finiteState ? 'OK' : 'FAIL'),
    );
  }

  lines.push('------------------------------------------------------------------------------------------------------------------------');
  lines.push('In-process TypeScript kernel pipeline only; excludes DOM sampling, browser events, layout, rendering, and low-spec device acceptance.');
  return lines.join('\n');
}
