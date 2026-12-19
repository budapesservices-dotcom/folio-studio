// @ts-nocheck -- this self-contained kernel is serialized verbatim into CSP-safe runtimes.
/**
 * Deterministic secondary-motion spring kernel for native Bone Rigs.
 *
 * The kernel is deliberately dependency-free so the exact same implementation
 * can be serialized into CSP-safe State Machine runtimes. It adds a damped
 * angular lag to bones marked with the elasticSpring capability. Parent angular
 * velocity drives the spring; the spring then returns to rest after the parent
 * stops moving.
 */
export interface RigSecondaryMotionBone {
  readonly id: string;
  readonly parentIndex: number;
  readonly attachRatio?: number;
  readonly restX?: number;
  readonly restY?: number;
  readonly restRotDeg: number;
  readonly restLength?: number;
  readonly restScaleX?: number;
  readonly sliderAxisX?: number;
  readonly sliderAxisY?: number;
  readonly jointCode: number;
  readonly capabilityFlags: number;
  readonly secondaryMotion?: {
    readonly stiffness?: number;
    readonly damping?: number;
    readonly inertiaSeconds?: number;
    readonly maxAngleDeg?: number;
  };
}

export interface RigSecondaryMotionRig {
  readonly id: string;
  readonly rootAnchorX?: number;
  readonly rootAnchorY?: number;
  readonly rootAnchorRotDeg?: number;
  readonly bones: readonly RigSecondaryMotionBone[];
}

export interface RigSecondaryMotionBoneState {
  readonly initialized: boolean;
  readonly parentAngleDeg: number;
  /** Previous fixed-step angle used to interpolate the rendered pose. */
  readonly previousAngleDeg: number;
  readonly parentX: number;
  readonly parentY: number;
  readonly angleDeg: number;
  readonly angularVelocityDegPerSecond: number;
}

export interface RigSecondaryMotionState {
  readonly accumulatorMs: number;
  readonly bones: Readonly<Record<string, RigSecondaryMotionBoneState>>;
}

export interface RigSecondaryMotionStepResult {
  readonly state: RigSecondaryMotionState;
  readonly posesByRigId: Readonly<Record<string, Readonly<Record<string, {
    readonly translateX?: number;
    readonly translateY?: number;
    readonly slide?: number;
    readonly rotationDeg?: number;
    readonly stretch?: number;
    readonly squashStrength?: number;
  }>>>>;
}

export function createRigSecondaryMotionKernel() {
  const ELASTIC_SPRING_FLAG = 1 << 4;
  const JOINT_HINGE = 1;
  const JOINT_FREE = 3;
  const FIXED_STEP_MS = 1000 / 120;
  const MAX_SUBSTEPS = 8;
  const MAX_ACCEPTED_DELTA_MS = FIXED_STEP_MS * MAX_SUBSTEPS;
  const DEFAULT_STIFFNESS = 90;
  const DEFAULT_DAMPING = 16;
  const DEFAULT_INERTIA_SECONDS = 0.12;
  const DEFAULT_LINEAR_INERTIA_SECONDS = 0.06;
  const DEFAULT_MAX_ANGLE_DEG = 40;
  const EPSILON = 1e-7;

  function finite(value, fallback) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }
  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }
  function shortestAngleDelta(to, from) {
    let delta = (to - from) % 360;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    return delta;
  }
  function createState() {
    return { accumulatorMs: 0, bones: Object.create(null) };
  }
  function step(previous, rigs, posesByRigId, deltaMs) {
    const sourceState = previous && typeof previous === 'object' ? previous : createState();
    const stateBones = Object.assign(Object.create(null), sourceState.bones || {});
    const sourcePoses = posesByRigId && typeof posesByRigId === 'object'
      ? posesByRigId
      : Object.create(null);
    const outputPoses = Object.assign(Object.create(null), sourcePoses);
    const rigList = Array.isArray(rigs) ? rigs : [];
    let hasSpring = false;
    for (let ri = 0; ri < rigList.length && !hasSpring; ri += 1) {
      const bones = rigList[ri] && Array.isArray(rigList[ri].bones) ? rigList[ri].bones : [];
      hasSpring = bones.some((bone) =>
        bone && (bone.capabilityFlags & ELASTIC_SPRING_FLAG) !== 0 &&
        (bone.jointCode === JOINT_HINGE || bone.jointCode === JOINT_FREE)
      );
    }
    if (!hasSpring) {
      return { state: sourceState, posesByRigId: sourcePoses };
    }

    const incomingDelta = clamp(finite(deltaMs, 0), 0, 1000);
    const acceptedDelta = Math.min(incomingDelta, MAX_ACCEPTED_DELTA_MS);
    let accumulatorMs = clamp(finite(sourceState.accumulatorMs, 0), 0, MAX_ACCEPTED_DELTA_MS);
    accumulatorMs = Math.min(MAX_ACCEPTED_DELTA_MS, accumulatorMs + acceptedDelta);
    const simulatedSteps = Math.min(MAX_SUBSTEPS, Math.floor((accumulatorMs + EPSILON) / FIXED_STEP_MS));
    accumulatorMs = Math.max(0, accumulatorMs - simulatedSteps * FIXED_STEP_MS);
    const sampleSeconds = acceptedDelta / 1000;
    const springTargets = Object.create(null);
    const springKeysByRig = Object.create(null);

    // Sample the animated parent frames once per display step. Parent frames
    // include the currently accumulated spring angle of their own parent chain.
    for (let ri = 0; ri < rigList.length; ri += 1) {
      const rig = rigList[ri];
      if (!rig || typeof rig.id !== 'string' || !Array.isArray(rig.bones)) continue;
      const bones = rig.bones;
      const rigPoses = sourcePoses[rig.id] || Object.create(null);
      const worldAngles = new Array(bones.length);
      const worldHeadX = new Array(bones.length);
      const worldHeadY = new Array(bones.length);
      const springKeys = [];
      for (let bi = 0; bi < bones.length; bi += 1) {
        const bone = bones[bi];
        if (!bone || typeof bone.id !== 'string') {
          worldAngles[bi] = 0;
          continue;
        }
        const parentIndex = Number.isInteger(bone.parentIndex) ? bone.parentIndex : -1;
        const hasParent = parentIndex >= 0 && parentIndex < bi;
        const parentAngle = hasParent
          ? worldAngles[parentIndex]
          : finite(rig.rootAnchorRotDeg, 0);
        const parentAngleRad = parentAngle * Math.PI / 180;
        const parentCos = Math.cos(parentAngleRad);
        const parentSin = Math.sin(parentAngleRad);
        const parentFrameX = hasParent
          ? worldHeadX[parentIndex] + parentCos * finite(bones[parentIndex].restLength, 0) *
            finite(bones[parentIndex].restScaleX, 1) * clamp(finite(bone.attachRatio, 1), 0, 1)
          : finite(rig.rootAnchorX, 0);
        const parentFrameY = hasParent
          ? worldHeadY[parentIndex] + parentSin * finite(bones[parentIndex].restLength, 0) *
            finite(bones[parentIndex].restScaleX, 1) * clamp(finite(bone.attachRatio, 1), 0, 1)
          : finite(rig.rootAnchorY, 0);
        const pose = rigPoses[bone.id];
        const isFreeJoint = bone.jointCode === JOINT_FREE;
        const isSliderJoint = bone.jointCode === 2;
        const localTranslateX = isFreeJoint
          ? finite(pose && pose.translateX, 0)
          : (isSliderJoint ? finite(pose && pose.slide, 0) * finite(bone.sliderAxisX, 1) : 0);
        const localTranslateY = isFreeJoint
          ? finite(pose && pose.translateY, 0)
          : (isSliderJoint ? finite(pose && pose.slide, 0) * finite(bone.sliderAxisY, 0) : 0);
        const localX = finite(bone.restX, 0) + localTranslateX;
        const localY = finite(bone.restY, 0) + localTranslateY;
        const headX = parentFrameX + parentCos * localX - parentSin * localY;
        const headY = parentFrameY + parentSin * localX + parentCos * localY;
        const poseRotation = bone.jointCode === JOINT_HINGE || bone.jointCode === JOINT_FREE
          ? finite(pose && pose.rotationDeg, 0)
          : 0;
        const key = rig.id + '::' + bone.id;
        const springEnabled = (bone.capabilityFlags & ELASTIC_SPRING_FLAG) !== 0 &&
          (bone.jointCode === JOINT_HINGE || bone.jointCode === JOINT_FREE);
        let springState = stateBones[key];
        if (!springState || typeof springState !== 'object') {
          springState = {
            initialized: false,
            parentAngleDeg: parentAngle,
            parentX: headX,
            parentY: headY,
            previousAngleDeg: 0,
            angleDeg: 0,
            angularVelocityDegPerSecond: 0,
          };
        }
        if (springEnabled) {
          let driverVelocity = 0;
          let lateralVelocity = 0;
          if (springState.initialized && sampleSeconds > EPSILON) {
            driverVelocity = shortestAngleDelta(parentAngle, finite(springState.parentAngleDeg, parentAngle)) / sampleSeconds;
            const velocityX = (headX - finite(springState.parentX, headX)) / sampleSeconds;
            const velocityY = (headY - finite(springState.parentY, headY)) / sampleSeconds;
            const boneAngle = (parentAngle + finite(bone.restRotDeg, 0) + finite(pose && pose.rotationDeg, 0)) * Math.PI / 180;
            lateralVelocity = -Math.sin(boneAngle) * velocityX + Math.cos(boneAngle) * velocityY;
          }
          const springConfig = bone.secondaryMotion || Object.create(null);
          const inertiaSeconds = clamp(finite(springConfig.inertiaSeconds, DEFAULT_INERTIA_SECONDS), 0, 1);
          const linearInertiaSeconds = clamp(
            finite(springConfig.linearInertiaSeconds, DEFAULT_LINEAR_INERTIA_SECONDS),
            0,
            1,
          );
          const leverLength = Math.max(4, finite(bone.restLength, 0) * finite(bone.restScaleX, 1));
          const angularTarget = -driverVelocity * inertiaSeconds;
          const linearTarget = -Math.atan2(lateralVelocity * linearInertiaSeconds, leverLength) * 180 / Math.PI;
          const maxAngleDeg = clamp(finite(springConfig.maxAngleDeg, DEFAULT_MAX_ANGLE_DEG), 0, 90);
          const targetAngle = clamp(angularTarget + linearTarget, -maxAngleDeg, maxAngleDeg);
          springTargets[key] = {
            angle: targetAngle,
            stiffness: clamp(finite(springConfig.stiffness, DEFAULT_STIFFNESS), 0.1, 500),
            damping: clamp(finite(springConfig.damping, DEFAULT_DAMPING), 0, 100),
            maxAngleDeg,
          };
          springKeys.push(key);
          stateBones[key] = {
            initialized: true,
            parentAngleDeg: parentAngle,
            parentX: headX,
            parentY: headY,
            previousAngleDeg: finite(springState.previousAngleDeg, finite(springState.angleDeg, 0)),
            angleDeg: finite(springState.angleDeg, 0),
            angularVelocityDegPerSecond: finite(springState.angularVelocityDegPerSecond, 0),
          };
          springState = stateBones[key];
        }
        worldHeadX[bi] = headX;
        worldHeadY[bi] = headY;
        worldAngles[bi] = parentAngle + finite(bone.restRotDeg, 0) + poseRotation +
          (springEnabled ? finite(springState.angleDeg, 0) : 0);
      }
      springKeysByRig[rig.id] = springKeys;
    }

    if (simulatedSteps > 0) {
      const dt = FIXED_STEP_MS / 1000;
      for (let stepIndex = 0; stepIndex < simulatedSteps; stepIndex += 1) {
        for (const key of Object.keys(springTargets)) {
          const springState = stateBones[key];
          const target = springTargets[key];
          const angle = finite(springState.angleDeg, 0);
          let velocity = finite(springState.angularVelocityDegPerSecond, 0);
          const acceleration = (target.angle - angle) * target.stiffness - velocity * target.damping;
          velocity = clamp(velocity + acceleration * dt, -2400, 2400);
          const nextAngle = clamp(angle + velocity * dt, -target.maxAngleDeg, target.maxAngleDeg);
          if (nextAngle !== angle + velocity * dt) velocity = 0;
          stateBones[key] = {
            initialized: true,
            parentAngleDeg: springState.parentAngleDeg,
            parentX: springState.parentX,
            parentY: springState.parentY,
            previousAngleDeg: angle,
            angleDeg: nextAngle,
            angularVelocityDegPerSecond: velocity,
          };
        }
      }
    }

    // Add the simulated lag as a local rotation delta. Inputs remain immutable.
    for (let ri = 0; ri < rigList.length; ri += 1) {
      const rig = rigList[ri];
      if (!rig || !springKeysByRig[rig.id] || springKeysByRig[rig.id].length === 0) continue;
      const sourceRigPoses = sourcePoses[rig.id] || Object.create(null);
      const nextRigPoses = Object.assign(Object.create(null), sourceRigPoses);
      const bones = rig.bones;
      for (let bi = 0; bi < bones.length; bi += 1) {
        const bone = bones[bi];
        if (!bone || (bone.capabilityFlags & ELASTIC_SPRING_FLAG) === 0 ||
          (bone.jointCode !== JOINT_HINGE && bone.jointCode !== JOINT_FREE)) continue;
        const springState = stateBones[rig.id + '::' + bone.id];
        const currentAngle = finite(springState && springState.angleDeg, 0);
        const previousAngle = finite(springState && springState.previousAngleDeg, currentAngle);
        const interpolationAlpha = clamp(accumulatorMs / FIXED_STEP_MS, 0, 1);
        const renderedOffset = previousAngle + (currentAngle - previousAngle) * interpolationAlpha;
        const sourcePose = sourceRigPoses[bone.id] || Object.create(null);
        nextRigPoses[bone.id] = Object.assign(Object.create(null), sourcePose, {
          rotationDeg: finite(sourcePose.rotationDeg, 0) + renderedOffset,
        });
      }
      outputPoses[rig.id] = nextRigPoses;
    }

    return {
      state: { accumulatorMs, bones: stateBones },
      posesByRigId: outputPoses,
    };
  }

  return { createState, step };
}
