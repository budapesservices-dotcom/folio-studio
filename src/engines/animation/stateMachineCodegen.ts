import { getProjectDesignTokens } from '../../core/document/tokens';
import { resolveComponentInstanceNodes } from '../../core/document/components';
import { buildScopedComponentClipId } from './clipResolver';
import {
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  type AnimationClip,
  type AnimationEasing,
  type AnimationStateMachine,
  type AnimationTrack,
  type BonePose,
  type ComponentDefinition,
  type DesignNode,
  type FolioPage,
  type FolioProject,
  type RigDefinition,
  type StateExitBehavior,
  type StateMachineParameter,
  type StateMachineCharacterPhysicsConfig,
  type StateMachineCharacterPhysicsKeyBindings,
  type StatePlaybackMode,
  type StateBlendMode,
  type AnimationBlend2DEntry,
  type StateTransitionCondition,
  type StateTransitionInterruptionPolicy,
  type MotionPathBinding,
  type VectorAnchorPoint,
} from '../../core/document/types';
import { applyAutoLayoutToNodes } from '../layout/autoLayout';
import { sanitizeJsText } from '../codegen/sanitize';
import {
  compileBoneTrackToRuntime,
  compileDocumentBoneRigs,
  encodeBoneEasingSpec,
  emitBoneRigFkKernelLines,
  type CompiledBoneRig,
  type CompiledBoneTrack,
} from './boneRigCodegen';
import {
  emitCssTransformToInverseSvgHelperLines,
  emitCssTransformToSvgHelperLines,
  emitDomMaskSyncHelperLines,
} from '../prototype/codegenHelpers';
import { easingToCubicBezier } from './easing';
import { compileMorphTrack, type CompiledMorphTrack } from './codegen';
import { sortKeyframes } from './evaluator';
import { emitStateMachineRigConstraintRuntimeLines } from './stateMachineIkCodegen';
import { createCharacterPhysicsKernel } from '../physics/characterPhysicsKernel';
import { createRigSecondaryMotionKernel } from '../rig/secondaryMotionKernel';
import { CAP_ELASTIC_SPRING, JOINT_FREE, JOINT_HINGE } from '../rig/preparedRig';
import {
  DEFAULT_CHARACTER_PHYSICS_CONFIG,
  DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS,
} from '../physics/characterPhysics';
import { getDefaultNodePropertyValue } from './evaluator/properties';
import { emitPathSkinningRuntimeLines } from './pathSkinningCodegen';
import { evaluateFacialAnimation, sampleVisemesFromPhonemes } from './facialAnimation';

/**
 * Properties that the State Machine DOM runtime can currently apply to HTML/SVG nodes.
 * Unsupported editor channels are deliberately excluded until their DOM adapters exist.
 */
export const STATE_MACHINE_DOM_TRACK_PROPERTIES: readonly AnimationTrack['property'][] = Object.freeze([
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'scale',
  'opacity',
  'radius',
  'fill',
  'stroke',
  'strokeWidth',
  'pathMorph',
  'motionPathProgress',
  'motionPathStart',
  'motionPathEnd',
  'motionPathOffset',
  'trimStart',
  'trimEnd',
  'trimOffset',
  'shadowOffsetX',
  'shadowOffsetY',
  'shadowBlur',
  'shadowSpread',
  'shadowOpacity',
  'layerBlur',
  'backdropBlur',
  'brightness',
  'contrast',
  'saturate',
  'grayscale',
]);
const SUPPORTED_DOM_TRACK_PROPERTIES = new Set<AnimationTrack['property']>(STATE_MACHINE_DOM_TRACK_PROPERTIES);

export interface CompiledStateMachineKeyframe {
  readonly timeMs: number;
  readonly value: number | string;
  readonly bezier: readonly [number, number, number, number];
}

export interface CompiledStateMachineTrack {
  readonly nodeId: string;
  readonly property: string;
  readonly trimMode?: NonNullable<AnimationTrack['trimMode']>;
  readonly keyframes: readonly CompiledStateMachineKeyframe[];
}

export interface CompiledStateMachineMotionPath {
  readonly id: string;
  readonly nodeId: string;
  readonly points: readonly VectorAnchorPoint[];
  readonly pathKeyframes?: readonly {
    readonly timeMs: number;
    readonly points: readonly VectorAnchorPoint[];
    readonly bezier: readonly [number, number, number, number];
    /** Original easing data preserves native Spring/Bounce/Elastic/Multi-Point semantics. */
    readonly easing?: AnimationEasing;
  }[];
  readonly closed: boolean;
  readonly autoOrient: boolean;
  readonly orientOffsetDeg: number;
  readonly reverse: boolean;
  readonly startPct: number;
  readonly endPct: number;
  readonly offsetPx: number;
  readonly constantSpeed: boolean;
  readonly loopMode: MotionPathBinding['loopMode'];
}

export interface CompiledStateMachineClip {
  readonly id: string;
  readonly durationMs: number;
  readonly loop: boolean;
  /** Scroll clips are sampled from their owning Motion scroll event, never from RAF time. */
  readonly scrollDriven?: boolean;
  readonly scrollEventId?: string;
  readonly tracks: readonly CompiledStateMachineTrack[];
  readonly motionPaths?: readonly CompiledStateMachineMotionPath[];
  readonly morphTracks?: readonly CompiledMorphTrack[];
  readonly boneTracks?: readonly CompiledBoneTrack[];
}

export interface CompiledStateMachineTrackDiagnostic {
  readonly severity: 'warning';
  readonly code: 'unsupported-property' | 'missing-target';
  readonly clipId: string;
  readonly trackId: string;
  readonly targetNodeId: string;
  readonly property: AnimationTrack['property'];
  readonly message: string;
}

export interface CompiledStateMachineBaseNode {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
  readonly opacity: number;
  readonly radius?: number;
  readonly fill?: string;
  readonly stroke?: string;
  readonly strokeWidth?: number;
  readonly trimStart?: number;
  readonly trimEnd?: number;
  readonly trimOffset?: number;
  readonly trimMode?: NonNullable<AnimationTrack['trimMode']>;
  readonly isTrimCapable?: boolean;
  readonly shadowOffsetX?: number;
  readonly shadowOffsetY?: number;
  readonly shadowBlur?: number;
  readonly shadowSpread?: number;
  readonly shadowOpacity?: number;
  readonly shadowColor?: string;
  readonly hasDropShadow?: boolean;
  readonly layerBlur?: number;
  readonly backdropBlur?: number;
  readonly brightness?: number;
  readonly contrast?: number;
  readonly saturate?: number;
  readonly grayscale?: number;
  readonly isText?: boolean;
  readonly isPath?: boolean;
  readonly isMorphCapable?: boolean;
  readonly morphEvenOdd?: boolean;
}

export interface CompiledStateMachineParameter {
  readonly id: string;
  readonly name: string;
  readonly type: StateMachineParameter['type'];
  readonly defaultValue: boolean | number | null;
  readonly min?: number;
  readonly max?: number;
}

export interface CompiledStateMachineState {
  readonly id: string;
  readonly name: string;
  readonly clipId: string | null;
  readonly playbackMode: StatePlaybackMode;
  readonly blendMode: StateBlendMode;
  readonly speed: number;
  readonly blend1D?: {
    readonly parameterId: string;
    readonly entries: readonly { readonly id: string; readonly clipId: string; readonly threshold: number }[];
  };
  readonly blend2D?: {
    readonly parameterXId: string;
    readonly parameterYId: string;
    readonly entries: readonly AnimationBlend2DEntry[];
  };
}

export interface CompiledStateMachineTransition {
  readonly id: string;
  readonly fromStateId: string;
  readonly toStateId: string;
  readonly conditions: readonly StateTransitionCondition[];
  readonly hasExitTime: boolean;
  readonly exitTimeNormalized: number;
  readonly durationMs: number;
  readonly bezier: readonly [number, number, number, number];
  readonly priority: number;
  readonly interruptionPolicy: StateTransitionInterruptionPolicy;
}

export interface CompiledStateMachineIkConstraint {
  readonly id: string;
  readonly name: string;
  readonly rigId: string;
  readonly endEffectorBoneId: string;
  readonly targetXParameterId: string;
  readonly targetYParameterId: string;
  readonly enabled: boolean;
  readonly chainLength?: number;
  readonly maxIterations?: number;
  readonly tolerancePx?: number;
  readonly damping?: number;
  readonly weight: number;
}

export interface CompiledStateMachineAimConstraint {
  readonly id: string;
  readonly name: string;
  readonly rigId: string;
  readonly boneId: string;
  readonly targetXParameterId: string;
  readonly targetYParameterId: string;
  readonly enabled: boolean;
  readonly offsetDeg: number;
  readonly weight: number;
}

export interface CompiledStateMachineFollowConstraint {
  readonly id: string;
  readonly name: string;
  readonly rigId: string;
  readonly boneId: string;
  readonly targetXParameterId: string;
  readonly targetYParameterId: string;
  readonly enabled: boolean;
  readonly maxIterations: number;
  readonly tolerancePx: number;
  readonly damping: number;
  readonly weight: number;
}

export interface CompiledStateMachinePayload {
  readonly scopeKey: string;
  readonly machineId: string;
  readonly machineName: string;
  readonly scopeKind: 'page' | 'component-instance';
  readonly instanceId: string | null;
  readonly instanceName: string | null;
  readonly instanceDocumentSize?: { readonly width: number; readonly height: number };
  readonly layer?: {
    readonly weight: number;
    readonly weightParameterId?: string;
    readonly weightTransitionMs?: number;
    readonly weightEasingBezier?: readonly [number, number, number, number];
    readonly priority: number;
    readonly blendMode?: StateBlendMode;
    readonly boneMask?: Readonly<Record<string, readonly string[]>>;
  };
  readonly layerGroupKey: string;
  readonly defaultStateId: string;
  readonly exitBehavior: StateExitBehavior;
  readonly characterPhysics?: StateMachineCharacterPhysicsConfig;
  readonly parameters: readonly CompiledStateMachineParameter[];
  readonly states: readonly CompiledStateMachineState[];
  readonly transitions: readonly CompiledStateMachineTransition[];
  readonly ikConstraints?: readonly CompiledStateMachineIkConstraint[];
  readonly aimConstraints?: readonly CompiledStateMachineAimConstraint[];
  readonly followConstraints?: readonly CompiledStateMachineFollowConstraint[];
  readonly clips: Readonly<Record<string, CompiledStateMachineClip>>;
  readonly baseNodes: Readonly<Record<string, CompiledStateMachineBaseNode>>;
  /** Non-fatal track omissions that preview/export tooling must surface. */
  readonly trackDiagnostics: readonly CompiledStateMachineTrackDiagnostic[];
  readonly rigs?: readonly CompiledBoneRig[];
}

export interface LivePreviewStateMachineSnapshot {
  readonly scopeKey: string;
  readonly machineId: string;
  readonly machineName: string;
  readonly scopeKind: 'page' | 'component-instance';
  readonly instanceId: string | null;
  readonly instanceName: string | null;
  readonly activeStateId: string;
  readonly activeStateName: string;
  readonly activeBlendMode: StateBlendMode;
  readonly activeStateTimeMs: number;
  readonly exited: boolean;
  readonly transition: {
    readonly fromStateId: string;
    readonly toStateId: string;
    readonly fromStateName: string;
    readonly toStateName: string;
    readonly progress: number;
  } | null;
  readonly states: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly parameters: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly type: StateMachineParameter['type'];
    readonly value: boolean | number | null;
    readonly min?: number;
    readonly max?: number;
  }>;
}

function toBezierTuple(easing: AnimationEasing | undefined): readonly [number, number, number, number] {
  return easingToCubicBezier(easing ?? 'ease-out');
}

function extractBaseNodeInfo(node: DesignNode): CompiledStateMachineBaseNode {
  const isText = node.type === 'text';
  const isPath = node.type === 'path';
  const radius =
    (node.type === 'rect' || node.type === 'frame' || node.type === 'image')
      ? (node.style.radius ?? 0)
      : undefined;
  const fill =
    'style' in node && node.style && 'fill' in node.style && typeof node.style.fill === 'string'
      ? node.style.fill
      : undefined;
  const stroke =
    'style' in node && node.style && 'stroke' in node.style && typeof node.style.stroke === 'string'
      ? node.style.stroke
      : undefined;
  const strokeWidth =
    'style' in node && node.style && 'strokeWidth' in node.style && typeof node.style.strokeWidth === 'number'
      ? node.style.strokeWidth
      : undefined;
  const isTrimCapable = node.type === 'path' || node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse';
  const trimMode = isTrimCapable ? node.style.trimMode ?? 'simultaneous' : 'simultaneous';
  const dropShadow = (node.effects ?? []).find(
    (effect): effect is Extract<NonNullable<DesignNode['effects']>[number], { type: 'drop-shadow' }> =>
      effect.type === 'drop-shadow' && effect.visible !== false,
  );

  return {
    x: node.x,
    y: node.y,
    width: node.width,
    height: node.height,
    rotation: node.type === 'group' ? 0 : (node.rotation || 0),
    opacity: node.opacity,
    ...(radius !== undefined ? { radius } : {}),
    ...(fill !== undefined ? { fill } : {}),
    ...(stroke !== undefined ? { stroke } : {}),
    ...(strokeWidth !== undefined ? { strokeWidth } : {}),
    trimStart: getDefaultNodePropertyValue(node, 'trimStart') as number,
    trimEnd: getDefaultNodePropertyValue(node, 'trimEnd') as number,
    trimOffset: getDefaultNodePropertyValue(node, 'trimOffset') as number,
    trimMode,
    isTrimCapable,
    shadowOffsetX: getDefaultNodePropertyValue(node, 'shadowOffsetX') as number,
    shadowOffsetY: getDefaultNodePropertyValue(node, 'shadowOffsetY') as number,
    shadowBlur: getDefaultNodePropertyValue(node, 'shadowBlur') as number,
    shadowSpread: getDefaultNodePropertyValue(node, 'shadowSpread') as number,
    shadowOpacity: getDefaultNodePropertyValue(node, 'shadowOpacity') as number,
    shadowColor: dropShadow?.color ?? '#0F172A',
    hasDropShadow: Boolean(dropShadow),
    layerBlur: getDefaultNodePropertyValue(node, 'layerBlur') as number,
    backdropBlur: getDefaultNodePropertyValue(node, 'backdropBlur') as number,
    brightness: getDefaultNodePropertyValue(node, 'brightness') as number,
    contrast: getDefaultNodePropertyValue(node, 'contrast') as number,
    saturate: getDefaultNodePropertyValue(node, 'saturate') as number,
    grayscale: getDefaultNodePropertyValue(node, 'grayscale') as number,
    ...(isText ? { isText: true } : {}),
    ...(isPath ? { isPath: true, morphEvenOdd: node.style.fillRule === 'evenodd' || Boolean(node.subpaths?.length) } : {}),
  };
}

function compileFacialPhonemeBoneTracks(
  clip: AnimationClip,
  rigs: readonly RigDefinition[] | undefined,
  validRigIds: ReadonlySet<string>,
): CompiledBoneTrack[] {
  if (!clip.facialPhonemeTracks?.length || !rigs?.length) return [];
  const rigsById = new Map(rigs.map((rig) => [rig.id, rig]));
  const compiled: CompiledBoneTrack[] = [];

  for (const track of clip.facialPhonemeTracks) {
    if (!validRigIds.has(track.rigId)) continue;
    const rig = rigsById.get(track.rigId);
    if (!rig) continue;

    const coarticulationMs = Math.max(0, Math.min(250, track.coarticulationMs ?? 55));
    const sampleTimes = new Set<number>([0, clip.durationMs]);
    const addTime = (time: number) => {
      if (!Number.isFinite(time)) return;
      sampleTimes.add(Math.max(0, Math.min(clip.durationMs, time)));
    };
    for (const token of track.tokens) {
      addTime(token.startMs - coarticulationMs);
      addTime(token.startMs);
      addTime(token.endMs);
      addTime(token.endMs + coarticulationMs);
      if (coarticulationMs > 0 && token.endMs - token.startMs < coarticulationMs * 2) {
        addTime((token.startMs + token.endMs) / 2);
      }
    }

    const sortedTimes = [...sampleTimes].sort((a, b) => a - b);
    const posesByTime = new Map<number, Readonly<Record<string, BonePose>>>();
    const animatedBoneIds = new Set<string>();
    for (const timeMs of sortedTimes) {
      const visemes = sampleVisemesFromPhonemes(track.tokens, timeMs, coarticulationMs);
      const poses = evaluateFacialAnimation(rig, { visemes }).poses;
      posesByTime.set(timeMs, poses);
      for (const boneId of Object.keys(poses).sort()) animatedBoneIds.add(boneId);
    }

    for (const boneId of animatedBoneIds) {
      compiled.push({
        rigId: track.rigId,
        boneId,
        blendMode: 'additive',
        keyframes: sortedTimes.map((timeMs) => ({
          timeMs,
          pose: { ...(posesByTime.get(timeMs)?.[boneId] ?? {}) },
          easing: encodeBoneEasingSpec('linear'),
        })),
      });
    }
  }

  return compiled;
}

function compileSingleMachinePayload(args: {
  machine: AnimationStateMachine;
  scopeKey: string;
  scopeKind: 'page' | 'component-instance';
  instanceId: string | null;
  instanceName: string | null;
  instanceDocumentSize?: { width: number; height: number };
  characterPhysicsKeyBindingsOverride?: Partial<StateMachineCharacterPhysicsKeyBindings>;
  clips: readonly AnimationClip[];
  scrollEventIdForClip?: (clip: AnimationClip) => string;
  rigs?: readonly RigDefinition[];
  nodesById: ReadonlyMap<string, DesignNode>;
  rewriteNodeId?: (nodeId: string) => string;
}): CompiledStateMachinePayload | null {
  const { machine, scopeKey, scopeKind, instanceId, instanceName, instanceDocumentSize, characterPhysicsKeyBindingsOverride, clips, scrollEventIdForClip, rigs, nodesById, rewriteNodeId } = args;
  if (machine.enabled === false || machine.states.length === 0) return null;

  const validDefaultStateId = machine.states.some((s) => s.id === machine.defaultStateId)
    ? machine.defaultStateId
    : machine.states[0].id;

  const clipMap = new Map(clips.map((c) => [c.id, c]));
  const compiledClips: Record<string, CompiledStateMachineClip> = {};
  const baseNodes: Record<string, CompiledStateMachineBaseNode> = {};
  const trackDiagnostics: CompiledStateMachineTrackDiagnostic[] = [];

  const physicsRigId = machine.characterPhysics?.enabled !== false ? machine.characterPhysics?.rigId : undefined;
  const facialRigIds = new Set(
    clips.flatMap((clip) => (clip.facialPhonemeTracks ?? []).map((track) => track.rigId)),
  );
  const rigsForMachine = physicsRigId
    ? (rigs ?? []).filter((rig) => rig.id === physicsRigId || facialRigIds.has(rig.id))
    : rigs;
  const compiledRigsResult = compileDocumentBoneRigs(rigsForMachine, nodesById, rewriteNodeId);
  const validRigIds = new Set(compiledRigsResult.rigs.map((r) => r.id));
  const compiledRigById = new Map(compiledRigsResult.rigs.map((rig) => [rig.id, rig]));
  const numberParameterIds = new Set(
    machine.parameters.filter((parameter) => parameter.type === 'number').map((parameter) => parameter.id),
  );
  const compiledIkConstraints: CompiledStateMachineIkConstraint[] = (machine.ikConstraints ?? [])
    .filter((constraint) =>
      validRigIds.has(constraint.rigId) &&
      numberParameterIds.has(constraint.targetXParameterId) &&
      numberParameterIds.has(constraint.targetYParameterId) &&
      constraint.targetXParameterId !== constraint.targetYParameterId &&
      constraint.enabled !== false,
    )
    .map((constraint) => ({
      id: constraint.id,
      name: constraint.name,
      rigId: constraint.rigId,
      endEffectorBoneId: constraint.endEffectorBoneId,
      targetXParameterId: constraint.targetXParameterId,
      targetYParameterId: constraint.targetYParameterId,
      enabled: constraint.enabled !== false,
      ...(constraint.chainLength !== undefined ? { chainLength: constraint.chainLength } : {}),
      ...(constraint.maxIterations !== undefined ? { maxIterations: constraint.maxIterations } : {}),
      ...(constraint.tolerancePx !== undefined ? { tolerancePx: constraint.tolerancePx } : {}),
      ...(constraint.damping !== undefined ? { damping: constraint.damping } : {}),
      weight: constraint.weight ?? 1,
    }));
  const hasCompiledBone = (rigId: string, boneId: string) =>
    compiledRigById.get(rigId)?.bones.some((bone) => bone.id === boneId) === true;
  const compiledAimConstraints: CompiledStateMachineAimConstraint[] = (machine.aimConstraints ?? [])
    .filter((constraint) =>
      validRigIds.has(constraint.rigId) &&
      hasCompiledBone(constraint.rigId, constraint.boneId) &&
      numberParameterIds.has(constraint.targetXParameterId) &&
      numberParameterIds.has(constraint.targetYParameterId) &&
      constraint.targetXParameterId !== constraint.targetYParameterId &&
      constraint.enabled !== false,
    )
    .map((constraint) => ({
      id: constraint.id, name: constraint.name, rigId: constraint.rigId, boneId: constraint.boneId,
      targetXParameterId: constraint.targetXParameterId, targetYParameterId: constraint.targetYParameterId,
      enabled: constraint.enabled !== false, offsetDeg: constraint.offsetDeg ?? 0, weight: constraint.weight ?? 1,
    }));
  const compiledFollowConstraints: CompiledStateMachineFollowConstraint[] = (machine.followConstraints ?? [])
    .filter((constraint) =>
      validRigIds.has(constraint.rigId) &&
      hasCompiledBone(constraint.rigId, constraint.boneId) &&
      numberParameterIds.has(constraint.targetXParameterId) &&
      numberParameterIds.has(constraint.targetYParameterId) &&
      constraint.targetXParameterId !== constraint.targetYParameterId &&
      constraint.enabled !== false,
    )
    .map((constraint) => ({
      id: constraint.id, name: constraint.name, rigId: constraint.rigId, boneId: constraint.boneId,
      targetXParameterId: constraint.targetXParameterId, targetYParameterId: constraint.targetYParameterId,
      enabled: constraint.enabled !== false, maxIterations: constraint.maxIterations ?? 24,
      tolerancePx: constraint.tolerancePx ?? 0.5, damping: constraint.damping ?? 0.85,
      weight: constraint.weight ?? 1,
    }));
  if (compiledRigsResult.rigs.length > 0) {
    for (const [emittedId, rigBase] of Object.entries(compiledRigsResult.baseNodes).sort(([left], [right]) =>\n      left < right ? -1 : left > right ? 1 : 0,\n    )) {
      const rawId = rewriteNodeId
        ? (() => {
            for (const candidate of nodesById.keys()) {
              if (rewriteNodeId(candidate) === emittedId) return candidate;
            }
            return emittedId;
          })()
        : emittedId;
      const designNode = nodesById.get(rawId) ?? nodesById.get(emittedId);
      baseNodes[emittedId] = designNode
        ? extractBaseNodeInfo(designNode)
        : {
            x: rigBase.x,
            y: rigBase.y,
            width: rigBase.width,
            height: rigBase.height,
            rotation: rigBase.rotation,
            opacity: 1,
          };
    }
  }

  const referencedClipIds = new Set<string>();
  for (const state of machine.states) {
    if (state.clipId) referencedClipIds.add(state.clipId);
    for (const entry of state.blend1D?.entries ?? []) referencedClipIds.add(entry.clipId);
    for (const entry of state.blend2D?.entries ?? []) referencedClipIds.add(entry.clipId);
  }
  for (const clipId of referencedClipIds) {
    if (compiledClips[clipId]) continue;
    const clip = clipMap.get(clipId);
    if (!clip) continue;
    const compiledTracks: CompiledStateMachineTrack[] = [];
    const compiledMorphTracks: CompiledMorphTrack[] = [];
    const compiledMotionPaths: CompiledStateMachineMotionPath[] = [];
    for (const binding of clip.motionPaths ?? []) {
      if (binding.points.length < 2) {
        trackDiagnostics.push({
          severity: 'warning',
          code: 'unsupported-property',
          clipId: clip.id,
          trackId: binding.id,
          targetNodeId: binding.targetNodeId,
          property: 'motionPathProgress',
          message: 'State Machine Motion Path binding "' + binding.id + '" requires at least two anchors; this binding is omitted from runtime playback.',
        });
        continue;
      }
      const emittedNodeId = rewriteNodeId ? rewriteNodeId(binding.targetNodeId) : binding.targetNodeId;
      const designNode = nodesById.get(binding.targetNodeId) ?? nodesById.get(emittedNodeId);
      if (!designNode) {
        trackDiagnostics.push({
          severity: 'warning',
          code: 'missing-target',
          clipId: clip.id,
          trackId: binding.id,
          targetNodeId: binding.targetNodeId,
          property: 'motionPathProgress',
          message: 'State Machine Motion Path "' + binding.id + '" targets missing node "' + binding.targetNodeId + '" and is omitted from runtime playback.',
        });
        continue;
      }
      if (!baseNodes[emittedNodeId]) baseNodes[emittedNodeId] = extractBaseNodeInfo(designNode);
      const sourceFrames = (binding.pathKeyframes ?? []).filter((frame) => frame.points.length >= 2).slice().sort((a, b) => a.timeMs - b.timeMs);
      const clonePoints = (points: readonly VectorAnchorPoint[]) =>
        points.map((point) => ({
          ...point,
          ...(point.handleIn ? { handleIn: { ...point.handleIn } } : {}),
          ...(point.handleOut ? { handleOut: { ...point.handleOut } } : {}),
        }));
      compiledMotionPaths.push({
        id: binding.id,
        nodeId: emittedNodeId,
        points: clonePoints(binding.points),
        ...(sourceFrames.length > 0 ? {
          pathKeyframes: sourceFrames.map((frame) => ({
            timeMs: frame.timeMs,
            points: clonePoints(frame.points),
            bezier: toBezierTuple(frame.easing),
            ...(frame.easing !== undefined ? { easing: frame.easing } : {}),
          })),
        } : {}),
        closed: binding.closed,
        autoOrient: binding.autoOrient,
        orientOffsetDeg: binding.orientOffsetDeg ?? 0,
        reverse: binding.reverse,
        startPct: binding.startPct,
        endPct: binding.endPct,
        offsetPx: binding.offsetPx,
        constantSpeed: binding.constantSpeed,
        loopMode: binding.loopMode,
      });
    }
    for (const track of clip.tracks) {
      if (track.keyframes.length === 0) continue;
      if (!SUPPORTED_DOM_TRACK_PROPERTIES.has(track.property)) {
        trackDiagnostics.push({
          severity: 'warning',
          code: 'unsupported-property',
          clipId: clip.id,
          trackId: track.id,
          targetNodeId: track.targetNodeId,
          property: track.property,
          message: 'State Machine DOM runtime does not support "' + track.property + '" yet; this track is omitted from Live Preview, HTML5, and React runtime playback.',
        });
        continue;
      }
      const emittedNodeId = rewriteNodeId ? rewriteNodeId(track.targetNodeId) : track.targetNodeId;
      const designNode = nodesById.get(track.targetNodeId) ?? nodesById.get(emittedNodeId);
      if (!designNode) {
        trackDiagnostics.push({
          severity: 'warning',
          code: 'missing-target',
          clipId: clip.id,
          trackId: track.id,
          targetNodeId: track.targetNodeId,
          property: track.property,
          message: 'State Machine track "' + track.id + '" targets missing node "' + track.targetNodeId + '" and is omitted from runtime playback.',
        });
        continue;
      }
      const isMotionPathControlTrack = track.property === 'motionPathProgress' || track.property === 'motionPathStart' || track.property === 'motionPathEnd' || track.property === 'motionPathOffset';
      const hasMotionPathBinding = (clip.motionPaths ?? []).some((binding) => binding.targetNodeId === track.targetNodeId && binding.points.length >= 2);
      if (isMotionPathControlTrack && !hasMotionPathBinding) {
        trackDiagnostics.push({
          severity: 'warning',
          code: 'unsupported-property',
          clipId: clip.id,
          trackId: track.id,
          targetNodeId: track.targetNodeId,
          property: track.property,
          message: 'State Machine ' + track.property + ' tracks require a valid Motion Path binding on the same target; this control track is omitted from runtime playback.',
        });
        continue;
      }
      if (track.property === 'pathMorph') {
        if (!(designNode.type === 'path' || designNode.type === 'rect' || designNode.type === 'frame' || designNode.type === 'ellipse')) {
          trackDiagnostics.push({
            severity: 'warning',
            code: 'unsupported-property',
            clipId: clip.id,
            trackId: track.id,
            targetNodeId: track.targetNodeId,
            property: track.property,
            message: 'State Machine Path Morph tracks require path, rect, frame, or ellipse geometry; this ' + designNode.type + ' target is omitted from runtime playback.',
          });
          continue;
        }
        const morphTrack = compileMorphTrack(clip.id, { ...track, targetNodeId: emittedNodeId }, clip.durationMs);
        if (!morphTrack) {
          trackDiagnostics.push({
            severity: 'warning',
            code: 'unsupported-property',
            clipId: clip.id,
            trackId: track.id,
            targetNodeId: track.targetNodeId,
            property: track.property,
            message: 'State Machine Path Morph track "' + track.id + '" has invalid or incompatible geometry snapshots; this track is omitted from runtime playback.',
          });
          continue;
        }
        if (!baseNodes[emittedNodeId]) baseNodes[emittedNodeId] = extractBaseNodeInfo(designNode);
        baseNodes[emittedNodeId] = { ...baseNodes[emittedNodeId], isMorphCapable: true };
        compiledMorphTracks.push({ ...morphTrack, nodeId: emittedNodeId });
        continue;
      }
      const isTrimTrack = track.property === 'trimStart' || track.property === 'trimEnd' || track.property === 'trimOffset';
      if (isTrimTrack && !(designNode.type === 'path' || designNode.type === 'rect' || designNode.type === 'frame' || designNode.type === 'ellipse')) {
        trackDiagnostics.push({
          severity: 'warning',
          code: 'unsupported-property',
          clipId: clip.id,
          trackId: track.id,
          targetNodeId: track.targetNodeId,
          property: track.property,
          message: 'State Machine Trim Path tracks require path, rect, frame, or ellipse geometry; this ' + designNode.type + ' target is omitted from runtime playback.',
        });
        continue;
      }
      if (track.property === 'shadowSpread' && (designNode.type === 'path' || designNode.type === 'text')) {
        trackDiagnostics.push({
          severity: 'warning',
          code: 'unsupported-property',
          clipId: clip.id,
          trackId: track.id,
          targetNodeId: track.targetNodeId,
          property: track.property,
          message: 'State Machine DOM runtime cannot apply spread to ' + designNode.type + ' shadows yet; this track is omitted from runtime playback.',
        });
        continue;
      }
      if (!baseNodes[emittedNodeId]) {
        baseNodes[emittedNodeId] = extractBaseNodeInfo(designNode);
      }
      const nodeTrimMode = designNode.type === 'path' || designNode.type === 'rect' || designNode.type === 'frame' || designNode.type === 'ellipse'
        ? designNode.style.trimMode
        : undefined;
      const sorted = sortKeyframes(track.keyframes);
      compiledTracks.push({
        nodeId: emittedNodeId,
        property: track.property,
        ...(isTrimTrack ? { trimMode: track.trimMode ?? nodeTrimMode ?? 'simultaneous' } : {}),
        keyframes: sorted.map((kf) => ({
          timeMs: kf.timeMs,
          value: kf.value,
          bezier: toBezierTuple(kf.easing),
        })),
      });
    }
    const compiledBoneTracks: CompiledBoneTrack[] = [];
    if (compiledRigsResult.rigs.length > 0 && clip.boneTracks && clip.boneTracks.length > 0) {
      for (const bt of clip.boneTracks) {
        if (!validRigIds.has(bt.rigId)) continue;
        const compiledBt = compileBoneTrackToRuntime(bt);
        if (compiledBt) compiledBoneTracks.push(compiledBt);
      }
    }
    compiledBoneTracks.push(...compileFacialPhonemeBoneTracks(clip, rigsForMachine, validRigIds));
    const scrollDriven = Boolean(clip.scrollTrigger?.enabled);
    compiledClips[clip.id] = {
      id: clip.id,
      durationMs: Math.max(1, clip.durationMs),
      loop: scrollDriven ? false : Boolean(clip.loop),
      ...(scrollDriven
        ? {
            scrollDriven: true,
            scrollEventId: scrollEventIdForClip?.(clip) ?? clip.id,
          }
        : {}),
      tracks: compiledTracks,
      ...(compiledMotionPaths.length > 0 ? { motionPaths: compiledMotionPaths } : {}),
      ...(compiledMorphTracks.length > 0 ? { morphTracks: compiledMorphTracks } : {}),
      ...(compiledBoneTracks.length > 0 ? { boneTracks: compiledBoneTracks } : {}),
    };
  }

  return {
    scopeKey,
    machineId: machine.id,
    machineName: machine.name,
    scopeKind,
    instanceId,
    instanceName,
    ...(machine.layer !== undefined
      ? {
          layer: {
            weight: Math.max(0, Math.min(1, machine.layer.weight ?? 1)),
            ...(machine.layer.weightParameterId
              ? {
                  weightParameterId: machine.layer.weightParameterId,
                  weightTransitionMs: Math.max(0, Math.min(10000, machine.layer.weightTransitionMs ?? 180)),
                  weightEasingBezier: toBezierTuple(machine.layer.weightEasing ?? 'ease-in-out'),
                }
              : {}),
            priority: Math.max(-1000, Math.min(1000, machine.layer.priority ?? 0)),
            ...(machine.layer.blendMode ? { blendMode: machine.layer.blendMode } : {}),
            ...(machine.layer.boneMask
              ? { boneMask: Object.fromEntries(Object.entries(machine.layer.boneMask).sort(([left], [right]) =>\n                left < right ? -1 : left > right ? 1 : 0,\n              ).map(([rigId, boneIds]) => [rigId, [...boneIds].sort()])) }
              : {}),
          },
        }
      : {}),
    layerGroupKey: scopeKind === 'page' ? `page:${machine.pageId}` : `instance:${instanceId ?? ''}`,
    defaultStateId: validDefaultStateId,
    exitBehavior: machine.exitBehavior ?? 'hold-last-pose',
    ...(instanceDocumentSize ? { instanceDocumentSize: { ...instanceDocumentSize } } : {}),
    ...(machine.characterPhysics
      ? {
          characterPhysics: {
            ...machine.characterPhysics,
            body: { ...machine.characterPhysics.body },
            keyBindings: {
              ...DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS,
              ...(machine.characterPhysics.keyBindings ?? {}),
              ...(characterPhysicsKeyBindingsOverride ?? {}),
            },
          },
        }
      : {}),
    parameters: machine.parameters.map((p) => ({
      id: p.id,
      name: p.name,
      type: p.type,
      defaultValue: p.type === 'trigger' ? null : p.defaultValue,
      ...(p.type === 'number' && p.min !== undefined ? { min: p.min } : {}),
      ...(p.type === 'number' && p.max !== undefined ? { max: p.max } : {}),
    })),
    states: machine.states.map((s) => {
      const validBlendEntries = s.blend1D?.entries.filter((entry) => Boolean(compiledClips[entry.clipId])) ?? [];
      const validBlend2DEntries = s.blend2D?.entries.filter((entry) => Boolean(compiledClips[entry.clipId])) ?? [];
      return {
        id: s.id,
        name: s.name,
        clipId: s.clipId && compiledClips[s.clipId] ? s.clipId : null,
        playbackMode: s.playbackMode ?? 'clip-default',
        blendMode: s.blendMode ?? 'override',
        speed: typeof s.speed === 'number' && Number.isFinite(s.speed) && s.speed > 0 ? s.speed : 1,
        ...(s.blend1D && validBlendEntries.length >= 2
          ? {
              blend1D: {
                parameterId: s.blend1D.parameterId,
                entries: validBlendEntries.map((entry) => ({ ...entry })),
              },
            }
          : {}),
        ...(s.blend2D && validBlend2DEntries.length >= 3
          ? {
              blend2D: {
                parameterXId: s.blend2D.parameterXId,
                parameterYId: s.blend2D.parameterYId,
                entries: validBlend2DEntries.map((entry) => ({ ...entry })),
              },
            }
          : {}),
      };
    }),
    transitions: machine.transitions.map((tr) => ({
      id: tr.id,
      fromStateId: tr.fromStateId,
      toStateId: tr.toStateId,
      conditions: tr.conditions.map((c) => ({ ...c })),
      hasExitTime: Boolean(tr.hasExitTime),
      exitTimeNormalized:
        typeof tr.exitTimeNormalized === 'number' && Number.isFinite(tr.exitTimeNormalized)
          ? Math.max(0, Math.min(1, tr.exitTimeNormalized))
          : 1,
      durationMs: Math.max(0, Math.min(10000, tr.durationMs ?? 0)),
      bezier: toBezierTuple(tr.easing),
      priority: typeof tr.priority === 'number' && Number.isFinite(tr.priority) ? tr.priority : 0,
      interruptionPolicy: tr.interruptionPolicy ?? 'none',
    })),
    ...(compiledIkConstraints.length > 0 ? { ikConstraints: compiledIkConstraints } : {}),
    ...(compiledAimConstraints.length > 0 ? { aimConstraints: compiledAimConstraints } : {}),
    ...(compiledFollowConstraints.length > 0 ? { followConstraints: compiledFollowConstraints } : {}),
    clips: compiledClips,
    baseNodes,
    trackDiagnostics,
    ...(compiledRigsResult.rigs.length > 0 ? { rigs: compiledRigsResult.rigs } : {}),
  };
}

/**
 * Compiles all enabled Page and per-instance Component State Machines for `page`
 * into a deterministic, scope-isolated payload for Live Preview, HTML5 export,
 * and React TSX export.
 */
export function compilePageStateMachinesPayload(
  project: FolioProject,
  page: FolioPage,
): CompiledStateMachinePayload[] {
  const tokens = getProjectDesignTokens(project);
  const solvedPageNodes = page.document.nodes.some((n) => n.layout && n.layout.mode !== 'none')
    ? applyAutoLayoutToNodes(page.document.nodes, undefined, tokens)
    : page.document.nodes;
  const pageNodesById = new Map<string, DesignNode>(solvedPageNodes.map((n) => [n.id, n]));
  const pageClips = (project.animations ?? []).filter(
    (clip) => !clip.pageId || clip.pageId === page.id,
  );
  const componentsById = new Map<string, ComponentDefinition>(
    project.components.map((c) => [c.id, c]),
  );

  const payloads: CompiledStateMachinePayload[] = [];

  // 1. Page-level State Machines (stored on project.stateMachines filtered by pageId)
  const pageMachines = (project.stateMachines ?? []).filter(
    (sm) => !sm.pageId || sm.pageId === page.id,
  );
  for (const sm of pageMachines) {
    const compiled = compileSingleMachinePayload({
      machine: sm,
      scopeKey: `page:${sm.id}`,
      scopeKind: 'page',
      instanceId: null,
      instanceName: null,
      clips: pageClips,
      scrollEventIdForClip: (clip) => clip.id,
      rigs: page.document.rigs,
      nodesById: pageNodesById,
    });
    if (compiled) payloads.push(compiled);
  }

  // 2. Per-instance Component State Machines (including nested component instances)
  const visitNodes = (nodes: readonly DesignNode[], idPrefix: string, depth: number) => {
    if (depth > 8) return;
    for (const node of nodes) {
      if (node.type !== 'component-instance' || node.visible === false || node.onCanvas === false) {
        continue;
      }
      const master = componentsById.get(node.componentId);
      if (!master) continue;
      const scopedInstanceId = idPrefix ? `${idPrefix}__${node.id}` : node.id;
      const resolvedChildren = resolveComponentInstanceNodes(
        node,
        master,
        tokens,
      );
      const solvedChildren = resolvedChildren.some((n) => n.layout && n.layout.mode !== 'none')
        ? applyAutoLayoutToNodes(resolvedChildren, undefined, tokens)
        : resolvedChildren;
      const childNodesById = new Map<string, DesignNode>(solvedChildren.map((n) => [n.id, n]));

      for (const sm of master.stateMachines ?? []) {
        const compiled = compileSingleMachinePayload({
          machine: sm,
          scopeKey: `instance:${scopedInstanceId}:${sm.id}`,
          scopeKind: 'component-instance',
          instanceId: scopedInstanceId,
          instanceName: node.name || master.name,
          clips: master.animations ?? [],
          scrollEventIdForClip: (clip) => buildScopedComponentClipId(scopedInstanceId, clip.id),
          rigs: master.document.rigs,
          nodesById: childNodesById,
          rewriteNodeId: (childId) => `${scopedInstanceId}__${childId}`,
          instanceDocumentSize: { width: master.document.width, height: master.document.height },
          characterPhysicsKeyBindingsOverride: node.characterPhysicsKeyBindings,
        });
        if (compiled) payloads.push(compiled);
      }

      visitNodes(solvedChildren, scopedInstanceId, depth + 1);
    }
  };

  visitNodes(solvedPageNodes, '', 0);
  return payloads;
}

/**
 * Shared ES5/ES6 core lines for evaluating and applying compiled State Machines
 * in the browser DOM. Used by both Live Preview/HTML5 export and React TSX export.
 */

function emitRigSecondaryMotionRuntimeLines(indent: string): string[] {
  const q = (line: string): string => indent + line;
  return [q('var rigSecondaryMotionKernel = (' + createRigSecondaryMotionKernel.toString() + ')();')];
}

function emitCharacterPhysicsRuntimeLines(indent: string): string[] {
  const q = (line: string): string => `${indent}${line}`;
  const lines: string[] = [];
  lines.push(q('var characterPhysicsConfig = ' + JSON.stringify(DEFAULT_CHARACTER_PHYSICS_CONFIG) + ';'));
  lines.push(q('var characterPhysicsKernel = (' + createCharacterPhysicsKernel.toString() + ')();'));
  lines.push(q('var characterPhysicsDefaultKeyBindings = ' + JSON.stringify(DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS) + ';'));
  lines.push(q('function findCharacterPhysicsComponentElement(instanceId) {'));
  lines.push(q('  if (typeof document === "undefined" || typeof instanceId !== "string" || !instanceId) return null;'));
  lines.push(q('  var elements = document.querySelectorAll("[data-folio-component-instance-id]");'));
  lines.push(q('  for (var i = 0; i < elements.length; i++) if (elements[i].getAttribute("data-folio-component-instance-id") === instanceId) return elements[i];'));
  lines.push(q('  return null;'));
  lines.push(q('}'));
  lines.push(q('function hasUnsupportedCharacterPhysicsTransform(element, stopAt) {'));
  lines.push(q('  if (typeof document === "undefined" || !document.defaultView || typeof document.defaultView.getComputedStyle !== "function") return false;'));
  lines.push(q('  var current = element;'));
  lines.push(q('  while (current && current !== stopAt) {'));
  lines.push(q('    var transform = document.defaultView.getComputedStyle(current).transform;'));
  lines.push(q('    if (transform && transform !== "none") {'));
  lines.push(q('      if (transform.indexOf("matrix3d(") === 0) return true;'));
  lines.push(q('      var match = transform.match(/^matrix\\(([^)]+)\\)$/);'));
  lines.push(q('      if (!match) return true;'));
  lines.push(q('      var values = match[1].split(",").map(Number);'));
  lines.push(q('      if (values.length !== 6 || !values.every(Number.isFinite) || Math.abs(values[1]) > 0.001 || Math.abs(values[2]) > 0.001) return true;'));
  lines.push(q('    }'));
  lines.push(q('    current = current.parentElement;'));
  lines.push(q('  }'));
  lines.push(q('  return false;'));
  lines.push(q('}'));
  lines.push(q('function createCharacterPhysicsRuntime(machine) {'));
  lines.push(q('  if (!machine || (machine.scopeKind !== "page" && machine.scopeKind !== "component-instance") || !Array.isArray(machine.rigs) || !machine.rigs.length) return null;'));
  lines.push(q('  var parameterNames = Object.create(null);'));
  lines.push(q('  for (var pi = 0; pi < (machine.parameters || []).length; pi++) parameterNames[machine.parameters[pi].name] = true;'));
  lines.push(q('  var hasControllerContract = ["moveSpeed", "facing", "grounded", "isCrouching"].every(function (name) { return Boolean(parameterNames[name]); });'));
  lines.push(q('  var machineName = typeof machine.machineName === "string" ? machine.machineName : "";'));
  lines.push(q('  var physicsSettings = machine.characterPhysics && typeof machine.characterPhysics === "object" ? machine.characterPhysics : null;'));
  lines.push(q('  if (physicsSettings && physicsSettings.enabled === false) return null;'));
  lines.push(q('  if (!machineName.startsWith("Character Controller") && !hasControllerContract && !(physicsSettings && physicsSettings.enabled === true)) return null;'));
  lines.push(q('  var config = Object.assign({}, characterPhysicsConfig, physicsSettings || {});'));
  lines.push(q('  config.body = Object.assign({}, characterPhysicsConfig.body, physicsSettings && physicsSettings.body ? physicsSettings.body : {});'));
  lines.push(q('  config.keyBindings = Object.assign({}, characterPhysicsDefaultKeyBindings, physicsSettings && physicsSettings.keyBindings ? physicsSettings.keyBindings : {});'));
  lines.push(q('  var pageRoot = document.querySelector("[data-folio-page]");'));
  lines.push(q('  if (!pageRoot || typeof pageRoot.getBoundingClientRect !== "function") return null;'));
  lines.push(q('  var pageRect = pageRoot.getBoundingClientRect();'));
  lines.push(q('  var documentWidth = Number(pageRoot.getAttribute("data-folio-document-width")) || pageRoot.scrollWidth || pageRect.width;'));
  lines.push(q('  var documentHeight = Number(pageRoot.getAttribute("data-folio-document-height")) || pageRoot.scrollHeight || pageRect.height;'));
  lines.push(q('  if (!(pageRect.width > 0) || !(pageRect.height > 0) || !(documentWidth > 0) || !(documentHeight > 0)) return null;'));
  lines.push(q('  var pageScaleX = pageRect.width / documentWidth;'));
  lines.push(q('  var pageScaleY = pageRect.height / documentHeight;'));
  lines.push(q('  var scopeElement = machine.scopeKind === "component-instance" ? findCharacterPhysicsComponentElement(machine.instanceId) : pageRoot;'));
  lines.push(q('  if (!scopeElement || typeof scopeElement.getBoundingClientRect !== "function") return null;'));
  lines.push(q('  var coordinateScaleX = 1, coordinateScaleY = 1, worldOriginX = 0, worldOriginY = 0;'));
  lines.push(q('  if (machine.scopeKind === "component-instance") {'));
  lines.push(q('    var instanceSize = machine.instanceDocumentSize;'));
  lines.push(q('    if (!instanceSize || !(instanceSize.width > 0) || !(instanceSize.height > 0) || hasUnsupportedCharacterPhysicsTransform(scopeElement, pageRoot)) return null;'));
  lines.push(q('    var instanceRect = scopeElement.getBoundingClientRect();'));
  lines.push(q('    coordinateScaleX = (instanceRect.width / pageScaleX) / instanceSize.width;'));
  lines.push(q('    coordinateScaleY = (instanceRect.height / pageScaleY) / instanceSize.height;'));
  lines.push(q('    worldOriginX = (instanceRect.left - pageRect.left) / pageScaleX;'));
  lines.push(q('    worldOriginY = (instanceRect.top - pageRect.top) / pageScaleY;'));
  lines.push(q('    if (![coordinateScaleX, coordinateScaleY, worldOriginX, worldOriginY].every(Number.isFinite) || coordinateScaleX <= 0 || coordinateScaleY <= 0) return null;'));
  lines.push(q('    config.body.width *= coordinateScaleX;'));
  lines.push(q('    config.body.height *= coordinateScaleY;'));
  lines.push(q('    if (Number.isFinite(config.crouchHeight)) config.crouchHeight *= coordinateScaleY;'));
  lines.push(q('    config.walkSpeed *= coordinateScaleX;'));
  lines.push(q('    config.runSpeed *= coordinateScaleX;'));
  lines.push(q('    config.groundAcceleration *= coordinateScaleX;'));
  lines.push(q('    config.groundDeceleration *= coordinateScaleX;'));
  lines.push(q('    config.airAcceleration *= coordinateScaleX;'));
  lines.push(q('    config.gravity *= coordinateScaleY;'));
  lines.push(q('    config.maxFallSpeed *= coordinateScaleY;'));
  lines.push(q('    config.jumpSpeed *= coordinateScaleY;'));
  lines.push(q('    config.groundProbeDistance *= coordinateScaleY;'));
  lines.push(q('  }'));
  lines.push(q('  var selectedRigId = physicsSettings && typeof physicsSettings.rigId === "string" ? physicsSettings.rigId : "";'));
  lines.push(q('  var rig = selectedRigId ? machine.rigs.find(function (entry) { return entry.id === selectedRigId; }) || null : (machine.rigs.length === 1 ? machine.rigs[0] : null);'));
  lines.push(q('  if (!selectedRigId && !rig) {'));
  lines.push(q('    var constrainedRigIds = Array.from(new Set((machine.aimConstraints || []).map(function (entry) { return entry && entry.rigId; }).filter(Boolean)));'));
  lines.push(q('    if (constrainedRigIds.length === 1) rig = machine.rigs.find(function (entry) { return entry.id === constrainedRigIds[0]; }) || null;'));
  lines.push(q('  }'));
  lines.push(q('  if (!rig || !Array.isArray(rig.bones) || rig.bones.length === 0) return null;'));
  lines.push(q('  var baseRootAnchorX = Number.isFinite(rig.rootAnchorX) ? rig.rootAnchorX : 0;'));
  lines.push(q('  var baseRootAnchorY = Number.isFinite(rig.rootAnchorY) ? rig.rootAnchorY : 0;'));
  lines.push(q('  return {'));
  lines.push(q('    rig: rig,'));
  lines.push(q('    baseRootAnchorX: baseRootAnchorX,'));
  lines.push(q('    baseRootAnchorY: baseRootAnchorY,'));
  lines.push(q('    scopeKind: machine.scopeKind,'));
  lines.push(q('    scopeElement: scopeElement,'));
  lines.push(q('    pageRoot: pageRoot,'));
  lines.push(q('    machineId: machine.machineId,'));
  lines.push(q('    instanceId: machine.instanceId,'));
  lines.push(q('    scopeKey: machine.scopeKey,'));
  lines.push(q('    characterCollisionEnabled: Boolean(physicsSettings && physicsSettings.characterCollisionEnabled === true),'));
  lines.push(q('    coordinateScaleX: coordinateScaleX,'));
  lines.push(q('    coordinateScaleY: coordinateScaleY,'));
  lines.push(q('    config: config,'));
  lines.push(q('    input: { held: Object.create(null), pressed: Object.create(null), released: Object.create(null) },'));
  lines.push(q('    state: characterPhysicsKernel.createState({ x: worldOriginX + baseRootAnchorX * coordinateScaleX, y: worldOriginY + baseRootAnchorY * coordinateScaleY + config.body.height / 2 }),'));
  lines.push(q('    world: null,'));
  lines.push(q('    measuredAt: -Infinity,'));
  lines.push(q('    colliderSamples: Object.create(null),'));
  lines.push(q('    lastPhysicsColliderPositions: Object.create(null),'));
  lines.push(q('    refreshInterval: 150'));
  lines.push(q('  };'));
  lines.push(q('}'));
  lines.push(q('function collectCharacterPhysicsWorld(runtime) {'));
  lines.push(q('  if (typeof document === "undefined") return [];'));
  lines.push(q('  var pageRoot = runtime.pageRoot;'));
  lines.push(q('  if (!pageRoot || typeof pageRoot.querySelectorAll !== "function") return [];'));
  lines.push(q('  var now = Date.now();'));
  lines.push(q('  if (runtime.world && now - runtime.measuredAt < runtime.refreshInterval) {'));
  lines.push(q('    var predictionSeconds = Math.max(0, now - runtime.measuredAt) / 1000;'));
  lines.push(q('    var nextPhysicsPositions = Object.create(null);'));
  lines.push(q('    var predictedWorld = runtime.world.map(function (collider) {'));
  lines.push(q('      var vx = Number.isFinite(collider.velocityX) ? collider.velocityX : 0;'));
  lines.push(q('      var vy = Number.isFinite(collider.velocityY) ? collider.velocityY : 0;'));
  lines.push(q('      if (!Number.isFinite(collider.motionDeltaX) && !Number.isFinite(collider.motionDeltaY)) return collider;'));
  lines.push(q('      var predictedX = collider.x + vx * predictionSeconds;'));
  lines.push(q('      var predictedY = collider.y + vy * predictionSeconds;'));
  lines.push(q('      var previousPosition = runtime.lastPhysicsColliderPositions && runtime.lastPhysicsColliderPositions[collider.id];'));
  lines.push(q('      var motionDeltaX = previousPosition ? predictedX - previousPosition.x : 0;'));
  lines.push(q('      var motionDeltaY = previousPosition ? predictedY - previousPosition.y : 0;'));
  lines.push(q('      nextPhysicsPositions[collider.id] = { x: predictedX, y: predictedY };'));
  lines.push(q('      return Object.assign({}, collider, { x: predictedX, y: predictedY, motionDeltaX: motionDeltaX, motionDeltaY: motionDeltaY });'));
  lines.push(q('    });'));
  lines.push(q('    runtime.lastPhysicsColliderPositions = nextPhysicsPositions;'));
  lines.push(q('    return predictedWorld;'));
  lines.push(q('  }'));
  lines.push(q('  var pageRoot = document.querySelector("[data-folio-page]");'));
  lines.push(q('  if (!pageRoot || typeof pageRoot.getBoundingClientRect !== "function") return runtime.world || [];'));
  lines.push(q('  var pageRect = pageRoot.getBoundingClientRect();'));
  lines.push(q('  var documentWidth = Number(pageRoot.getAttribute("data-folio-document-width")) || pageRoot.scrollWidth || pageRect.width;'));
  lines.push(q('  var documentHeight = Number(pageRoot.getAttribute("data-folio-document-height")) || pageRoot.scrollHeight || pageRect.height;'));
  lines.push(q('  if (!(documentWidth > 0) || !(documentHeight > 0) || !(pageRect.width > 0) || !(pageRect.height > 0)) return runtime.world || [];'));
  lines.push(q('  var scaleX = pageRect.width / documentWidth;'));
  lines.push(q('  var scaleY = pageRect.height / documentHeight;'));
  lines.push(q('  var margin = 10000;'));
  lines.push(q('  var nextColliderSamples = Object.create(null);'));
  lines.push(q('  var nextPhysicsColliderPositions = Object.create(null);'));
  lines.push(q('  var colliders = ['));
  lines.push(q('    { id: "__folio-world-left", x: -margin, y: -margin, width: margin, height: documentHeight + margin * 2, enabled: true },'));
  lines.push(q('    { id: "__folio-world-right", x: documentWidth, y: -margin, width: margin, height: documentHeight + margin * 2, enabled: true },'));
  lines.push(q('    { id: "__folio-world-floor", x: -margin, y: documentHeight, width: documentWidth + margin * 2, height: margin, enabled: true }'));
  lines.push(q('  ];'));
  lines.push(q('  var colliderElements = pageRoot.querySelectorAll("[data-folio-physics-solid], [data-folio-physics-sensor]");'));
  lines.push(q('  var hasMovingCollider = false;'));
  lines.push(q('  for (var i = 0; i < colliderElements.length; i++) {'));
  lines.push(q('    var element = colliderElements[i];'));
  lines.push(q('    var isSensor = element && element.getAttribute("data-folio-physics-sensor") === "true";'));
  lines.push(q('    var isSolid = element && element.getAttribute("data-folio-physics-solid") === "true";'));
  lines.push(q('    if (!element || (!isSensor && !isSolid) || typeof element.getBoundingClientRect !== "function") continue;'));
  lines.push(q('    if (runtime.scopeKind === "component-instance" && element.closest) {'));
  lines.push(q('      var ownerInstance = element.closest("[data-folio-component-instance-id]");'));
  lines.push(q('      if (ownerInstance && ownerInstance !== runtime.scopeElement && !runtime.scopeElement.contains(ownerInstance)) continue;'));
  lines.push(q('    }'));
  lines.push(q('    var rect = element.getBoundingClientRect();'));
  lines.push(q('    if (!(rect.width > 0) || !(rect.height > 0)) continue;'));
  lines.push(q('    var x = (rect.left - pageRect.left) / scaleX;'));
  lines.push(q('    var y = (rect.top - pageRect.top) / scaleY;'));
  lines.push(q('    var width = rect.width / scaleX;'));
  lines.push(q('    var height = rect.height / scaleY;'));
  lines.push(q('    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;'));
  lines.push(q('    var colliderId = element.getAttribute("data-folio-id") || "folio-solid-" + i;'));
  lines.push(q('    var sampleKey = "node:" + colliderId;'));
  lines.push(q('    var isMoving = !isSensor && element.getAttribute("data-folio-physics-moving") === "true";'));
  lines.push(q('    if (isMoving) hasMovingCollider = true;'));
  lines.push(q('    var collider = { id: sampleKey, x: x, y: y, width: width, height: height, enabled: true };'));
  lines.push(q('    if (isSensor) collider.sensor = true;'));
  lines.push(q('    if (!isSensor && element.getAttribute("data-folio-physics-one-way") === "true") collider.oneWay = true;'));
  lines.push(q('    var surfaceMaterial = isSensor ? null : element.getAttribute("data-folio-physics-material");'));
  lines.push(q('    if (surfaceMaterial === "ice" || surfaceMaterial === "mud" || surfaceMaterial === "rubber") collider.surfaceMaterial = surfaceMaterial;'));
  lines.push(q('    var slopeDirection = isSensor ? null : element.getAttribute("data-folio-physics-slope");'));
  lines.push(q('    if (slopeDirection === "rising-right" || slopeDirection === "rising-left") collider.slopeDirection = slopeDirection;'));
  lines.push(q('    var terrainAttribute = isSensor ? null : element.getAttribute("data-folio-physics-terrain");'));
  lines.push(q('    var terrainMode = isSensor ? null : element.getAttribute("data-folio-physics-terrain-mode");'));
  lines.push(q('    if (terrainMode === "linear" || terrainMode === "smooth") collider.terrainMode = terrainMode;'));
  lines.push(q('    if (!isSensor && terrainAttribute) {'));
  lines.push(q('      var terrainPoints = terrainAttribute.split(";").map(function (pair) {'));
  lines.push(q('        var coordinates = pair.split(",").map(Number);'));
  lines.push(q('        return coordinates.length === 2 ? { x: coordinates[0] / 100, y: coordinates[1] / 100 } : null;'));
  lines.push(q('      }).filter(function (point) { return point && Number.isFinite(point.x) && Number.isFinite(point.y); });'));
  lines.push(q('      if (terrainPoints.length >= 2 && terrainPoints.length <= 16 && terrainPoints[0].x === 0 && terrainPoints[terrainPoints.length - 1].x === 1) collider.terrainPoints = terrainPoints;'));
  lines.push(q('    }'));
  lines.push(q('    if (isMoving) {'));
  lines.push(q('      var previousSample = runtime.colliderSamples && runtime.colliderSamples[sampleKey];'));
  lines.push(q('      var sampleDeltaMs = previousSample ? now - previousSample.at : 0;'));
  lines.push(q('      var velocityX = sampleDeltaMs > 0 ? (x - previousSample.x) * 1000 / sampleDeltaMs : 0;'));
  lines.push(q('      var velocityY = sampleDeltaMs > 0 ? (y - previousSample.y) * 1000 / sampleDeltaMs : 0;'));
  lines.push(q('      collider.velocityX = Math.abs(velocityX) >= 0.05 ? Math.max(-5000, Math.min(5000, velocityX)) : 0;'));
  lines.push(q('      collider.velocityY = Math.abs(velocityY) >= 0.05 ? Math.max(-5000, Math.min(5000, velocityY)) : 0;'));
  lines.push(q('      var previousPhysicsPosition = runtime.lastPhysicsColliderPositions && runtime.lastPhysicsColliderPositions[sampleKey];'));
  lines.push(q('      collider.motionDeltaX = previousPhysicsPosition ? x - previousPhysicsPosition.x : 0;'));
  lines.push(q('      collider.motionDeltaY = previousPhysicsPosition ? y - previousPhysicsPosition.y : 0;'));
  lines.push(q('      nextPhysicsColliderPositions[sampleKey] = { x: x, y: y };'));
  lines.push(q('      nextColliderSamples[sampleKey] = { x: x, y: y, at: now };'));
  lines.push(q('    }'));
  lines.push(q('    colliders.push(collider);'));
  lines.push(q('  }'));
  lines.push(q('  runtime.world = colliders;'));
  lines.push(q('  runtime.measuredAt = now;'));
  lines.push(q('  runtime.colliderSamples = nextColliderSamples;'));
  lines.push(q('  runtime.lastPhysicsColliderPositions = nextPhysicsColliderPositions;'));
  lines.push(q('  runtime.refreshInterval = hasMovingCollider ? 33 : 150;'));
  lines.push(q('  return colliders;'));
  lines.push(q('}'));
  lines.push(q('function isCharacterPhysicsEditableTarget(target) {'));
  lines.push(q('  if (!target) return false;'));
  lines.push(q('  var tag = typeof target.tagName === "string" ? target.tagName.toLowerCase() : "";'));
  lines.push(q('  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable === true;'));
  lines.push(q('}'));
  lines.push(q('function normalizeCharacterPhysicsKey(event) {'));
  lines.push(q('  var key = event && typeof event.key === "string" ? event.key : "";'));
  lines.push(q('  if (key === " ") return "space";'));
  lines.push(q('  return key.toLowerCase();'));
  lines.push(q('}'));
  lines.push(q('function normalizeCharacterPhysicsBinding(value) {'));
  lines.push(q('  var key = typeof value === "string" ? value : "";'));
  lines.push(q('  return key.split(",").map(function (part) { var normalized = part.trim().toLowerCase(); return normalized === " " ? "space" : normalized; }).filter(Boolean);'));
  lines.push(q('}'));
  lines.push(q('function updateCharacterPhysicsInput(instances, key, isDown, isRepeat) {'));
  lines.push(q('  var matched = false;'));
  lines.push(q('  var preventScroll = false;'));
  lines.push(q('  for (var i = 0; i < instances.length; i++) {'));
  lines.push(q('    var runtime = instances[i] && instances[i].characterPhysics;'));
  lines.push(q('    if (!runtime) continue;'));
  lines.push(q('    var bindings = runtime.config.keyBindings || characterPhysicsDefaultKeyBindings;'));
  lines.push(q('    for (var action in bindings) {'));
  lines.push(q('      if (normalizeCharacterPhysicsBinding(bindings[action]).indexOf(key) < 0) continue;'));
  lines.push(q('      matched = true;'));
  lines.push(q('      var wasHeld = Boolean(runtime.input.held[action]);'));
  lines.push(q('      runtime.input.held[action] = isDown;'));
  lines.push(q('      if (!isDown && wasHeld && action === "jump") runtime.input.released.jump = true;'));
  lines.push(q('      if (action === "jump" || action === "crouch") preventScroll = true;'));
  lines.push(q('      if (isDown && !isRepeat && (action === "jump" || action === "attack" || action === "dash" || action === "hurt" || action === "die")) runtime.input.pressed[action] = true;'));
  lines.push(q('    }'));
  lines.push(q('  }'));
  lines.push(q('  return { matched: matched, preventScroll: preventScroll };'));
  lines.push(q('}'));
  lines.push(q('function releaseCharacterPhysicsInputs(instances) {'));
  lines.push(q('  for (var i = 0; i < instances.length; i++) {'));
  lines.push(q('    var runtime = instances[i] && instances[i].characterPhysics;'));
  lines.push(q('    if (!runtime || !runtime.input) continue;'));
  lines.push(q('    var held = runtime.input.held || Object.create(null);'));
  lines.push(q('    for (var action in held) {'));
  lines.push(q('      if (held[action] && action === "jump") runtime.input.released.jump = true;'));
  lines.push(q('      held[action] = false;'));
  lines.push(q('    }'));
  lines.push(q('    runtime.input.held = held;'));
  lines.push(q('    runtime.input.pressed = Object.create(null);'));
  lines.push(q('  }'));
  lines.push(q('}'));
  lines.push(q('function bindCharacterPhysicsInputs(instances) {'));
  lines.push(q('  if (typeof document === "undefined" || !instances.some(function (instance) { return Boolean(instance.characterPhysics); })) return function () {};'));
  lines.push(q('  function onKeyDown(event) {'));
  lines.push(q('    if (!event || event.ctrlKey || event.metaKey || event.altKey || isCharacterPhysicsEditableTarget(event.target)) return;'));
  lines.push(q('    var key = normalizeCharacterPhysicsKey(event);'));
  lines.push(q('    var result = updateCharacterPhysicsInput(instances, key, true, Boolean(event.repeat));'));
  lines.push(q('    if (result.preventScroll && typeof event.preventDefault === "function") event.preventDefault();'));
  lines.push(q('  }'));
  lines.push(q('  function onKeyUp(event) {'));
  lines.push(q('    if (!event) return;'));
  lines.push(q('    var editableTarget = isCharacterPhysicsEditableTarget(event.target);'));
  lines.push(q('    var key = normalizeCharacterPhysicsKey(event);'));
  lines.push(q('    var result = updateCharacterPhysicsInput(instances, key, false, false);'));
  lines.push(q('    if (!editableTarget && result.preventScroll && typeof event.preventDefault === "function") event.preventDefault();'));
  lines.push(q('  }'));
  lines.push(q('  function onWindowBlur() { releaseCharacterPhysicsInputs(instances); }'));
  lines.push(q('  function onVisibilityChange() { if (document.visibilityState === "hidden") releaseCharacterPhysicsInputs(instances); }'));
  lines.push(q('  document.addEventListener("keydown", onKeyDown, true);'));
  lines.push(q('  document.addEventListener("keyup", onKeyUp, true);'));
  lines.push(q('  document.addEventListener("visibilitychange", onVisibilityChange);'));
  lines.push(q('  if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("blur", onWindowBlur);'));
  lines.push(q('  if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("pagehide", onWindowBlur);'));
  lines.push(q('  return function () {'));
  lines.push(q('    releaseCharacterPhysicsInputs(instances);'));
  lines.push(q('    document.removeEventListener("keydown", onKeyDown, true);'));
  lines.push(q('    document.removeEventListener("keyup", onKeyUp, true);'));
  lines.push(q('    document.removeEventListener("visibilitychange", onVisibilityChange);'));
  lines.push(q('    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("blur", onWindowBlur);'));
  lines.push(q('    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") window.removeEventListener("pagehide", onWindowBlur);'));
  lines.push(q('    for (var i = 0; i < instances.length; i++) {'));
  lines.push(q('      var runtime = instances[i] && instances[i].characterPhysics;'));
  lines.push(q('      if (runtime) runtime.input = { held: Object.create(null), pressed: Object.create(null), released: Object.create(null) };'));
  lines.push(q('    }'));
  lines.push(q('  };'));
  lines.push(q('}'));
  lines.push(q('function writeCharacterPhysicsParameter(instance, name, value) {'));
  lines.push(q('  var parameter = instance.paramsByName[name] || instance.paramsByName[name.toLowerCase()];'));
  lines.push(q('  if (parameter && parameter.type !== "trigger") instance.params[parameter.id] = value;'));
  lines.push(q('}'));
  lines.push(q('function stepCharacterPhysicsInstances(instances, dtMs) {'));
  lines.push(q('  var actors = [];'));
  lines.push(q('  for (var ai = 0; ai < instances.length; ai++) {'));
  lines.push(q('    var actorInstance = instances[ai];'));
  lines.push(q('    var actorRuntime = actorInstance && actorInstance.characterPhysics;'));
  lines.push(q('    if (!actorRuntime || actorRuntime.characterCollisionEnabled !== true || !actorRuntime.state || !actorRuntime.state.position) continue;'));
  lines.push(q('    var actorState = actorRuntime.state;'));
  lines.push(q('    var actorWidth = actorRuntime.config.body.width;'));
  lines.push(q('    var actorHeight = actorState.crouching ? actorRuntime.config.crouchHeight : actorRuntime.config.body.height;'));
  lines.push(q('    if (!(actorWidth > 0) || !(actorHeight > 0)) continue;'));
  lines.push(q('    var actorScopeKey = String(actorRuntime.scopeKey || actorRuntime.machineId || ai);'));
  lines.push(q('    actors.push({ scopeKey: actorScopeKey, runtime: actorRuntime, collider: { id: "__folio-character-physics__:" + actorScopeKey, x: actorState.position.x - actorWidth / 2, y: actorState.position.y - actorHeight, width: actorWidth, height: actorHeight, enabled: true, velocityX: actorState.velocity.x, velocityY: actorState.velocity.y, motionDeltaX: 0, motionDeltaY: 0 } });'));
  lines.push(q('  }'));
  lines.push(q('  actors.sort(function (a, b) { return a.scopeKey < b.scopeKey ? -1 : (a.scopeKey > b.scopeKey ? 1 : 0); });'));
  lines.push(q('  var staged = [];'));
  lines.push(q('  for (var i = 0; i < instances.length; i++) {'));
  lines.push(q('    var instance = instances[i];'));
  lines.push(q('    var runtime = instance && instance.characterPhysics;'));
  lines.push(q('    if (!runtime) continue;'));
  lines.push(q('    var held = runtime.input.held;'));
  lines.push(q('    var pressed = runtime.input.pressed;'));
  lines.push(q('    var released = runtime.input.released;'));
  lines.push(q('    var movingRight = Boolean(held.right);'));
  lines.push(q('    var movingLeft = Boolean(held.left);'));
  lines.push(q('    var crouching = Boolean(held.crouch);'));
  lines.push(q('    var physicsWorld = collectCharacterPhysicsWorld(runtime).slice();'));
  lines.push(q('    if (runtime.characterCollisionEnabled === true) {'));
  lines.push(q('      for (var actorIndex = 0; actorIndex < actors.length; actorIndex++) {'));
  lines.push(q('        if (actors[actorIndex].scopeKey !== runtime.scopeKey) physicsWorld.push(actors[actorIndex].collider);'));
  lines.push(q('      }'));
  lines.push(q('    }'));
  lines.push(q('    var physicsInput = {'));
  lines.push(q('      moveX: (movingRight ? 1 : 0) - (movingLeft ? 1 : 0),'));
  lines.push(q('      run: Boolean(held.run),'));
  lines.push(q('      crouch: crouching,'));
  lines.push(q('      jumpPressed: Boolean(pressed.jump) && !crouching,'));
  lines.push(q('      jumpHeld: Boolean(held.jump) && !crouching,'));
  lines.push(q('      jumpReleased: Boolean(released.jump),'));
  lines.push(q('      dropThroughPressed: Boolean(pressed.jump) && crouching,'));
  lines.push(q('      attackPressed: Boolean(pressed.attack),'));
  lines.push(q('      dashPressed: Boolean(pressed.dash),'));
  lines.push(q('      hurtPressed: Boolean(pressed.hurt),'));
  lines.push(q('      diePressed: Boolean(pressed.die)'));
  lines.push(q('    };'));
  lines.push(q('    var result = characterPhysicsKernel.step(runtime.state, physicsInput, physicsWorld, runtime.config, dtMs);'));
  lines.push(q('    staged.push({ instance: instance, runtime: runtime, result: result, physicsWorld: physicsWorld, physicsInput: physicsInput });'));
  lines.push(q('  }'));
  lines.push(q('  staged.sort(function (a, b) {'));
  lines.push(q('    var aKey = String(a.runtime.scopeKey || a.runtime.machineId || "");'));
  lines.push(q('    var bKey = String(b.runtime.scopeKey || b.runtime.machineId || "");'));
  lines.push(q('    return aKey < bKey ? -1 : (aKey > bKey ? 1 : 0);'));
  lines.push(q('  });'));
  lines.push(q('  var stagedByScopeKey = Object.create(null);'));
  lines.push(q('  for (var si = 0; si < staged.length; si++) {'));
  lines.push(q('    var stagedEntry = staged[si];'));
  lines.push(q('    stagedByScopeKey[String(stagedEntry.runtime.scopeKey || stagedEntry.runtime.machineId || "")] = stagedEntry;'));
  lines.push(q('  }'));
  lines.push(q('  var pendingPushes = [];'));
  lines.push(q('  var characterColliderPrefix = "__folio-character-physics__:";'));
  lines.push(q('  for (var pushSourceIndex = 0; pushSourceIndex < staged.length; pushSourceIndex++) {'));
  lines.push(q('    var pusherEntry = staged[pushSourceIndex];'));
  lines.push(q('    if (pusherEntry.runtime.characterCollisionEnabled !== true) continue;'));
  lines.push(q('    var contacts = Array.isArray(pusherEntry.result.contacts) ? pusherEntry.result.contacts : [];'));
  lines.push(q('    var pushContact = null, pushDirection = 0, pushTargetEntry = null;'));
  lines.push(q('    for (var contactIndex = 0; contactIndex < contacts.length; contactIndex++) {'));
  lines.push(q('      var contact = contacts[contactIndex];'));
  lines.push(q('      if (!contact || contact.kind !== "wall" || typeof contact.colliderId !== "string" || contact.colliderId.indexOf(characterColliderPrefix) !== 0) continue;'));
  lines.push(q('      var direction = contact.normal && contact.normal.x < -0.5 ? 1 : contact.normal && contact.normal.x > 0.5 ? -1 : 0;'));
  lines.push(q('      if (!direction) continue;'));
  lines.push(q('      var targetScopeKey = contact.colliderId.slice(characterColliderPrefix.length);'));
  lines.push(q('      var candidateTarget = stagedByScopeKey[targetScopeKey];'));
  lines.push(q('      if (!candidateTarget || candidateTarget === pusherEntry) continue;'));
  lines.push(q('      pushContact = contact; pushDirection = direction; pushTargetEntry = candidateTarget;'));
  lines.push(q('      break;'));
  lines.push(q('    }'));
  lines.push(q('    if (!pushContact || !pushTargetEntry) continue;'));
  lines.push(q('    var staticWorld = pusherEntry.physicsWorld.filter(function (collider) { return typeof collider.id !== "string" || collider.id.indexOf(characterColliderPrefix) !== 0; });'));
  lines.push(q('    var freeMove = characterPhysicsKernel.step(pusherEntry.runtime.state, pusherEntry.physicsInput, staticWorld, pusherEntry.runtime.config, dtMs);'));
  lines.push(q('    var freeDeltaX = freeMove.state.position.x - pusherEntry.runtime.state.position.x;'));
  lines.push(q('    if (freeDeltaX * pushDirection <= 1e-7) continue;'));
  lines.push(q('    var targetMoveX = Number(pushTargetEntry.physicsInput && pushTargetEntry.physicsInput.moveX) || 0;'));
  lines.push(q('    var targetVelocityX = pushTargetEntry.runtime.state.velocity.x;'));
  lines.push(q('    if (pushTargetEntry.physicsInput && (Number(pushTargetEntry.physicsInput.moveX) || 0) * pushDirection < -1e-7) continue;'));
  lines.push(q('    if (Math.abs(targetMoveX) <= 1e-7 && targetVelocityX * pushDirection < -5) continue;'));
  lines.push(q('    pendingPushes.push({ sourceScopeKey: pusherEntry.runtime.scopeKey, targetScopeKey: pushTargetEntry.runtime.scopeKey, direction: pushDirection, freePositionX: freeMove.state.position.x, velocityX: freeMove.state.velocity.x });'));
  lines.push(q('  }'));
  lines.push(q('  for (var pushIndex = 0; pushIndex < pendingPushes.length; pushIndex++) {'));
  lines.push(q('    var push = pendingPushes[pushIndex];'));
  lines.push(q('    var sourceEntry = stagedByScopeKey[push.sourceScopeKey];'));
  lines.push(q('    var targetEntry = stagedByScopeKey[push.targetScopeKey];'));
  lines.push(q('    if (!sourceEntry || !targetEntry) continue;'));
  lines.push(q('    var separation = (sourceEntry.runtime.config.body.width + targetEntry.runtime.config.body.width) / 2;'));
  lines.push(q('    var targetWantedX = push.freePositionX + push.direction * separation;'));
  lines.push(q('    var targetRequestedDelta = targetWantedX - targetEntry.result.state.position.x;'));
  lines.push(q('    if (targetRequestedDelta * push.direction <= 1e-7) continue;'));
  lines.push(q('    var sourceColliderId = characterColliderPrefix + push.sourceScopeKey;'));
  lines.push(q('    var targetColliderId = characterColliderPrefix + push.targetScopeKey;'));
  lines.push(q('    var targetWorld = targetEntry.physicsWorld.filter(function (collider) { return collider.id !== sourceColliderId; });'));
  lines.push(q('    var sourceWorld = sourceEntry.physicsWorld.filter(function (collider) { return collider.id !== targetColliderId; });'));
  lines.push(q('    var targetStartState = targetEntry.result.state;'));
  lines.push(q('    var sourceStartState = sourceEntry.result.state;'));
  lines.push(q('    var targetMove = characterPhysicsKernel.step(targetStartState, { rootMotionDelta: { x: targetRequestedDelta, y: 0 } }, targetWorld, targetEntry.runtime.config, 0);'));
  lines.push(q('    var targetActualDelta = targetMove.rootMotion.applied.x;'));
  lines.push(q('    if (targetActualDelta * push.direction <= 1e-7) {'));
  lines.push(q('      var blockedSourceStart = sourceEntry.result.state;'));
  lines.push(q('      var blockedTargetState = targetEntry.result.state;'));
  lines.push(q('      var blockedSourceWantedX = blockedTargetState.position.x - push.direction * separation;'));
  lines.push(q('      var blockedSourceDelta = blockedSourceWantedX - blockedSourceStart.position.x;'));
  lines.push(q('      var blockedSourceColliderId = characterColliderPrefix + push.sourceScopeKey;'));
  lines.push(q('      var blockedTargetColliderId = characterColliderPrefix + push.targetScopeKey;'));
  lines.push(q('      var blockedSourceWorld = sourceEntry.physicsWorld.filter(function (collider) { return collider.id !== blockedTargetColliderId; });'));
  lines.push(q('      var blockedSourceMove = characterPhysicsKernel.step(blockedSourceStart, { rootMotionDelta: { x: blockedSourceDelta, y: 0 } }, blockedSourceWorld, sourceEntry.runtime.config, 0);'));
  lines.push(q('      sourceEntry.result.state = blockedSourceMove.state;'));
  lines.push(q('      sourceEntry.result.state.velocity = Object.assign({}, sourceEntry.result.state.velocity, { x: 0 });'));
  lines.push(q('      sourceEntry.result.animation.velocityX = 0;'));
  lines.push(q('      sourceEntry.result.animation.moveSpeed = 0;'));
  lines.push(q('      continue;'));
  lines.push(q('    }'));
  lines.push(q('    var sourceWantedX = targetMove.state.position.x - push.direction * separation;'));
  lines.push(q('    var sourceRequestedDelta = sourceWantedX - sourceStartState.position.x;'));
  lines.push(q('    var sourceMove = characterPhysicsKernel.step(sourceStartState, { rootMotionDelta: { x: sourceRequestedDelta, y: 0 } }, sourceWorld, sourceEntry.runtime.config, 0);'));
  lines.push(q('    var sourceActualDelta = sourceMove.rootMotion.applied.x;'));
  lines.push(q('    if (Math.abs(sourceActualDelta - targetActualDelta) > 1e-6) {'));
  lines.push(q('      var adjustedTargetX = sourceMove.state.position.x + push.direction * separation;'));
  lines.push(q('      var adjustedTargetDelta = adjustedTargetX - targetStartState.position.x;'));
  lines.push(q('      targetMove = characterPhysicsKernel.step(targetStartState, { rootMotionDelta: { x: adjustedTargetDelta, y: 0 } }, targetWorld, targetEntry.runtime.config, 0);'));
  lines.push(q('      targetActualDelta = targetMove.rootMotion.applied.x;'));
  lines.push(q('      var adjustedSourceX = targetMove.state.position.x - push.direction * separation;'));
  lines.push(q('      sourceRequestedDelta = adjustedSourceX - sourceStartState.position.x;'));
  lines.push(q('      sourceMove = characterPhysicsKernel.step(sourceStartState, { rootMotionDelta: { x: sourceRequestedDelta, y: 0 } }, sourceWorld, sourceEntry.runtime.config, 0);'));
  lines.push(q('    }'));
  lines.push(q('    if (Math.abs(sourceMove.rootMotion.applied.x) <= 1e-7 || Math.abs(targetMove.rootMotion.applied.x) <= 1e-7) continue;'));
  lines.push(q('    sourceEntry.result.state = sourceMove.state;'));
  lines.push(q('    targetEntry.result.state = targetMove.state;'));
  lines.push(q('    sourceEntry.result.state.velocity = Object.assign({}, sourceEntry.result.state.velocity, { x: push.velocityX });'));
  lines.push(q('    targetEntry.result.state.velocity = Object.assign({}, targetEntry.result.state.velocity, { x: push.velocityX });'));
  lines.push(q('    sourceEntry.result.state.facing = push.direction;'));
  lines.push(q('    targetEntry.result.state.facing = push.direction;'));
  lines.push(q('    sourceEntry.result.animation.velocityX = push.velocityX;'));
  lines.push(q('    targetEntry.result.animation.velocityX = push.velocityX;'));
  lines.push(q('    sourceEntry.result.animation.facing = push.direction;'));
  lines.push(q('    targetEntry.result.animation.facing = push.direction;'));
  lines.push(q('    if (targetEntry.result.animation.moveSpeed === 0) targetEntry.result.animation.moveSpeed = Math.abs(push.velocityX) >= targetEntry.runtime.config.runSpeed * 0.8 ? 2 : 1;'));
  lines.push(q('  }'));
  lines.push(q('  var appliedSupportCarry = Object.create(null);'));
  lines.push(q('  var characterColliderPrefix = "__folio-character-physics__:";'));
  lines.push(q('  for (var carryPass = 0; carryPass < actors.length; carryPass++) {'));
  lines.push(q('    for (var riderIndex = 0; riderIndex < actors.length; riderIndex++) {'));
  lines.push(q('      var riderActor = actors[riderIndex];'));
  lines.push(q('      var riderEntry = stagedByScopeKey[riderActor.scopeKey];'));
  lines.push(q('      if (!riderEntry || !riderEntry.result.state.grounded) continue;'));
  lines.push(q('      var supportId = riderEntry.result.state.groundedColliderId;'));
  lines.push(q('      if (typeof supportId !== "string" || supportId.indexOf(characterColliderPrefix) !== 0) continue;'));
  lines.push(q('      var supportScopeKey = supportId.slice(characterColliderPrefix.length);'));
  lines.push(q('      var supportEntry = stagedByScopeKey[supportScopeKey];'));
  lines.push(q('      if (!supportEntry || supportEntry === riderEntry) continue;'));
  lines.push(q('      var supportDeltaX = supportEntry.result.state.position.x - supportEntry.runtime.state.position.x;'));
  lines.push(q('      var supportDeltaY = supportEntry.result.state.position.y - supportEntry.runtime.state.position.y;'));
  lines.push(q('      var appliedCarry = appliedSupportCarry[riderActor.scopeKey] || { x: 0, y: 0 };'));
  lines.push(q('      var carryX = supportDeltaX - appliedCarry.x;'));
  lines.push(q('      var carryY = supportDeltaY - appliedCarry.y;'));
  lines.push(q('      if (Math.abs(carryX) <= 1e-7 && Math.abs(carryY) <= 1e-7) continue;'));
  lines.push(q('      var carryWorld = riderEntry.physicsWorld.filter(function (collider) { return collider.id !== supportId; });'));
  lines.push(q('      var carried = characterPhysicsKernel.step(riderEntry.result.state, { rootMotionDelta: { x: carryX, y: carryY } }, carryWorld, riderEntry.runtime.config, 0);'));
  lines.push(q('      riderEntry.result.state = carried.state;'));
  lines.push(q('      appliedSupportCarry[riderActor.scopeKey] = { x: appliedCarry.x + carried.rootMotion.applied.x, y: appliedCarry.y + carried.rootMotion.applied.y };'));
  lines.push(q('      var supportHeight = supportEntry.result.state.crouching ? supportEntry.runtime.config.crouchHeight : supportEntry.runtime.config.body.height;'));
  lines.push(q('      var riderHeight = riderEntry.result.state.crouching ? riderEntry.runtime.config.crouchHeight : riderEntry.runtime.config.body.height;'));
  lines.push(q('      var supportTop = supportEntry.result.state.position.y - supportHeight;'));
  lines.push(q('      var horizontalReach = (supportEntry.runtime.config.body.width + riderEntry.runtime.config.body.width) / 2;'));
  lines.push(q('      var remainsOnSupport = Math.abs(riderEntry.result.state.position.y - supportTop) <= 0.5 && Math.abs(riderEntry.result.state.position.x - supportEntry.result.state.position.x) < horizontalReach - 1e-6;'));
  lines.push(q('      if (remainsOnSupport) {'));
  lines.push(q('        riderEntry.result.state.position = Object.assign({}, riderEntry.result.state.position, { y: supportTop });'));
  lines.push(q('        riderEntry.result.state.grounded = true;'));
  lines.push(q('        riderEntry.result.state.groundedColliderId = supportId;'));
  lines.push(q('        riderEntry.result.state.velocity = Object.assign({}, riderEntry.result.state.velocity, { y: 0 });'));
  lines.push(q('        riderEntry.result.animation.grounded = true;'));
  lines.push(q('        riderEntry.result.animation.velocityY = 0;'));
  lines.push(q('        riderEntry.result.animation.isJumping = false;'));
  lines.push(q('        riderEntry.result.animation.isFalling = false;'));
  lines.push(q('      }'));
  lines.push(q('    }'));
  lines.push(q('  }'));
  lines.push(q('  for (var pass = 0; pass < actors.length; pass++) {'));
  lines.push(q('    for (var leftIndex = 0; leftIndex < actors.length; leftIndex++) {'));
  lines.push(q('      for (var rightIndex = leftIndex + 1; rightIndex < actors.length; rightIndex++) {'));
  lines.push(q('        var firstActor = actors[leftIndex], secondActor = actors[rightIndex];'));
  lines.push(q('        var firstEntry = stagedByScopeKey[firstActor.scopeKey], secondEntry = stagedByScopeKey[secondActor.scopeKey];'));
  lines.push(q('        if (!firstEntry || !secondEntry) continue;'));
  lines.push(q('        var firstPrevious = firstActor.runtime.state, secondPrevious = secondActor.runtime.state;'));
  lines.push(q('        var firstNext = firstEntry.result.state, secondNext = secondEntry.result.state;'));
  lines.push(q('        var firstHeight = firstNext.crouching ? firstActor.runtime.config.crouchHeight : firstActor.runtime.config.body.height;'));
  lines.push(q('        var secondHeight = secondNext.crouching ? secondActor.runtime.config.crouchHeight : secondActor.runtime.config.body.height;'));
  lines.push(q('        var firstTop = firstNext.position.y - firstHeight, secondTop = secondNext.position.y - secondHeight;'));
  lines.push(q('        if (firstNext.position.y <= secondTop + 1e-6 || secondNext.position.y <= firstTop + 1e-6) continue;'));
  lines.push(q('        var leftEntry = firstPrevious.position.x <= secondPrevious.position.x ? firstEntry : secondEntry;'));
  lines.push(q('        var rightEntry = leftEntry === firstEntry ? secondEntry : firstEntry;'));
  lines.push(q('        var leftActor = leftEntry === firstEntry ? firstActor : secondActor;'));
  lines.push(q('        var rightActor = leftEntry === firstEntry ? secondActor : firstActor;'));
  lines.push(q('        var minimumSeparation = (leftActor.runtime.config.body.width + rightActor.runtime.config.body.width) / 2;'));
  lines.push(q('        var nextSeparation = rightEntry.result.state.position.x - leftEntry.result.state.position.x;'));
  lines.push(q('        if (nextSeparation >= minimumSeparation - 1e-6) continue;'));
  lines.push(q('        var midpoint = (leftEntry.result.state.position.x + rightEntry.result.state.position.x) / 2;'));
  lines.push(q('        leftEntry.result.state.position = Object.assign({}, leftEntry.result.state.position, { x: midpoint - minimumSeparation / 2 });'));
  lines.push(q('        rightEntry.result.state.position = Object.assign({}, rightEntry.result.state.position, { x: midpoint + minimumSeparation / 2 });'));
  lines.push(q('        leftEntry.result.state.velocity = Object.assign({}, leftEntry.result.state.velocity, { x: 0 });'));
  lines.push(q('        rightEntry.result.state.velocity = Object.assign({}, rightEntry.result.state.velocity, { x: 0 });'));
  lines.push(q('        if (leftEntry.result.animation) { leftEntry.result.animation.velocityX = 0; leftEntry.result.animation.moveSpeed = 0; }'));
  lines.push(q('        if (rightEntry.result.animation) { rightEntry.result.animation.velocityX = 0; rightEntry.result.animation.moveSpeed = 0; }'));
  lines.push(q('      }'));
  lines.push(q('    }'));
  lines.push(q('  }'));
  lines.push(q('  for (var commitIndex = 0; commitIndex < staged.length; commitIndex++) {'));
  lines.push(q('    var entry = staged[commitIndex];'));
  lines.push(q('    var result = entry.result;'));
  lines.push(q('    var instance = entry.instance;'));
  lines.push(q('    var runtime = entry.runtime;'));
  lines.push(q('    runtime.state = result.state;'));
  lines.push(q('    var offset = characterPhysicsKernel.rootOffset(result.state);'));
  lines.push(q('    runtime.rig.rootAnchorX = runtime.baseRootAnchorX + offset.x / runtime.coordinateScaleX;'));
  lines.push(q('    runtime.rig.rootAnchorY = runtime.baseRootAnchorY + offset.y / runtime.coordinateScaleY;'));
  lines.push(q('    var sensorEventTarget = runtime.scopeElement;'));
  lines.push(q('    if (!sensorEventTarget && typeof document !== "undefined") sensorEventTarget = document.querySelector("[data-folio-page]");'));
  lines.push(q('    if (sensorEventTarget && typeof sensorEventTarget.dispatchEvent === "function" && typeof CustomEvent === "function" && result.sensorEvents) {'));
  lines.push(q('      var enteredSensorIds = Array.isArray(result.sensorEvents.enteredSensorIds) ? result.sensorEvents.enteredSensorIds : [];'));
  lines.push(q('      var exitedSensorIds = Array.isArray(result.sensorEvents.exitedSensorIds) ? result.sensorEvents.exitedSensorIds : [];'));
  lines.push(q('      var toPublicSensorIds = function (ids) { return ids.map(function (id) { return typeof id === "string" && id.indexOf("node:") === 0 ? id.slice(5) : id; }); };'));
  lines.push(q('      if (enteredSensorIds.length > 0) sensorEventTarget.dispatchEvent(new CustomEvent("folio:physics-sensor-enter", { bubbles: true, detail: { machineId: runtime.machineId, instanceId: runtime.instanceId, scopeKey: runtime.scopeKey, sensorIds: toPublicSensorIds(enteredSensorIds) } }));'));
  lines.push(q('      if (exitedSensorIds.length > 0) sensorEventTarget.dispatchEvent(new CustomEvent("folio:physics-sensor-exit", { bubbles: true, detail: { machineId: runtime.machineId, instanceId: runtime.instanceId, scopeKey: runtime.scopeKey, sensorIds: toPublicSensorIds(exitedSensorIds) } }));'));
  lines.push(q('    }'));
  lines.push(q('    writeCharacterPhysicsParameter(instance, "moveSpeed", result.animation.moveSpeed);'));
  lines.push(q('    writeCharacterPhysicsParameter(instance, "facing", result.animation.facing);'));
  lines.push(q('    writeCharacterPhysicsParameter(instance, "velocityX", result.animation.velocityX);'));
  lines.push(q('    writeCharacterPhysicsParameter(instance, "velocityY", result.animation.velocityY);'));
  lines.push(q('    writeCharacterPhysicsParameter(instance, "isJumping", result.animation.isJumping);'));
  lines.push(q('    writeCharacterPhysicsParameter(instance, "isFalling", result.animation.isFalling);'));
  lines.push(q('    writeCharacterPhysicsParameter(instance, "isRunning", result.animation.isRunning);'));
  lines.push(q('    writeCharacterPhysicsParameter(instance, "grounded", result.animation.grounded);'));
  lines.push(q('    writeCharacterPhysicsParameter(instance, "isCrouching", result.animation.isCrouching);'));
  lines.push(q('    writeCharacterPhysicsParameter(instance, "isDashing", result.animation.isDashing);'));
  lines.push(q('    writeCharacterPhysicsParameter(instance, "isWallSliding", result.animation.isWallSliding);'));
  lines.push(q('    for (var ti = 0; ti < result.firedTriggers.length; ti++) {'));
  lines.push(q('      var triggerParameter = instance.paramsByName[result.firedTriggers[ti]];'));
  lines.push(q('      if (triggerParameter && triggerParameter.type === "trigger" && instance.pendingTriggers.indexOf(triggerParameter.id) < 0) instance.pendingTriggers.push(triggerParameter.id);'));
  lines.push(q('    }'));
  lines.push(q('    if (result.simulatedSteps > 0) {'));
  lines.push(q('      runtime.input.pressed = Object.create(null);'));
  lines.push(q('      runtime.input.released = Object.create(null);'));
  lines.push(q('    }'));
  lines.push(q('  }'));
  lines.push(q('}'));
  return lines;
}

function emitStateMachineRuntimeCoreLines(indent: string, mode: 'js' | 'ts'): string[] {
  const isTs = mode === 'ts';
  const v = isTs ? 'const' : 'var';
  const l = isTs ? 'let' : 'var';
  const anyT = isTs ? ': any' : '';
  const numT = isTs ? ': number' : '';
  const strT = isTs ? ': string' : '';
  const boolT = isTs ? ': boolean' : '';

  return [
    `${indent}${v} ANY_ID = ${JSON.stringify(STATE_MACHINE_ANY_STATE_ID)};`,
    `${indent}${v} EXIT_ID = ${JSON.stringify(STATE_MACHINE_EXIT_STATE_ID)};`,
    `${indent}${v} EPS = 1e-6;`,
    `${indent}${v} MAX_TRANSITIONS_TICK = 4;`,
    ...emitBoneRigFkKernelLines(indent, mode, { includePreFkBlend: true }),
    ...emitRigSecondaryMotionRuntimeLines(indent),
    ...emitPathSkinningRuntimeLines(indent, mode),
    ...emitStateMachineRigConstraintRuntimeLines(indent, mode),
    ...emitCharacterPhysicsRuntimeLines(indent),
    `${indent}function solveBezier(b${anyT}, u${numT})${numT} {`,
    `${indent}  if (u <= 0) return 0;`,
    `${indent}  if (u >= 1) return 1;`,
    `${indent}  ${v} x1 = b[0], y1 = b[1], x2 = b[2], y2 = b[3];`,
    `${indent}  if (Math.abs(x1 - y1) < 1e-4 && Math.abs(x2 - y2) < 1e-4) return u;`,
    `${indent}  ${l} t = u;`,
    `${indent}  for (${l} i = 0; i < 6; i++) {`,
    `${indent}    ${v} inv = 1 - t;`,
    `${indent}    ${v} x = 3 * inv * inv * t * x1 + 3 * inv * t * t * x2 + t * t * t;`,
    `${indent}    ${v} dx = 3 * inv * inv * x1 + 6 * inv * t * (x2 - x1) + 3 * t * t * (1 - x2);`,
    `${indent}    if (Math.abs(dx) < 1e-6) break;`,
    `${indent}    t = Math.max(0, Math.min(1, t - (x - u) / dx));`,
    `${indent}  }`,
    `${indent}  ${v} inv2 = 1 - t;`,
    `${indent}  return 3 * inv2 * inv2 * t * y1 + 3 * inv2 * t * t * y2 + t * t * t;`,
    `${indent}}`,
    `${indent}function parseHexRgb(raw${anyT})${anyT} {`,
    `${indent}  if (typeof raw !== "string") return null;`,
    `${indent}  ${v} s = raw.trim();`,
    `${indent}  if (s.charAt(0) === "#") {`,
    `${indent}    ${v} hex = s.slice(1);`,
    `${indent}    if (hex.length === 3 || hex.length === 4) {`,
    `${indent}      return [parseInt(hex[0] + hex[0], 16), parseInt(hex[1] + hex[1], 16), parseInt(hex[2] + hex[2], 16), hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1];`,
    `${indent}    }`,
    `${indent}    if (hex.length === 6 || hex.length === 8) {`,
    `${indent}      return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1];`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  ${v} m = /^rgba?\\(\\s*([+-]?(?:\\d*\\.)?\\d+)(%)?\\s*(?:,\\s*|\\s+)([+-]?(?:\\d*\\.)?\\d+)(%)?\\s*(?:,\\s*|\\s+)([+-]?(?:\\d*\\.)?\\d+)(%)?(?:\\s*(?:,|\\/)\\s*([+-]?(?:\\d*\\.)?\\d+)(%)?)?\\s*\\)$/i.exec(s);`,
    `${indent}  if (m) {`,
    `${indent}    ${v} channel = function (value${isTs ? ': string' : ''}, percent${isTs ? ': string | undefined' : ''}) { return Math.max(0, Math.min(255, Number(value) * (percent ? 2.55 : 1))); };`,
    `${indent}    ${v} alpha = m[7] !== undefined ? Number(m[7]) / (m[8] ? 100 : 1) : 1;`,
    `${indent}    return [channel(m[1], m[2]), channel(m[3], m[4]), channel(m[5], m[6]), Math.max(0, Math.min(1, alpha))];`,
    `${indent}  }`,
    `${indent}  return null;`,
    `${indent}}`,
    `${indent}function lerpColor(a${anyT}, b${anyT}, t${numT})${strT} {`,
    `${indent}  ${l} ca = parseHexRgb(a), cb = parseHexRgb(b);`,
    `${indent}  ${v} transparentA = typeof a === "string" && (!a.trim() || a.trim().toLowerCase() === "transparent" || a.trim().toLowerCase() === "none");`,
    `${indent}  ${v} transparentB = typeof b === "string" && (!b.trim() || b.trim().toLowerCase() === "transparent" || b.trim().toLowerCase() === "none");`,
    `${indent}  if (!ca && cb && transparentA) ca = [cb[0], cb[1], cb[2], 0];`,
    `${indent}  else if (!cb && ca && transparentB) cb = [ca[0], ca[1], ca[2], 0];`,
    `${indent}  if (!ca || !cb) return t < 0.5 ? String(a) : String(b);`,
    `${indent}  ${v} clampedT = Math.max(0, Math.min(1, t));`,
    `${indent}  ${v} r = Math.round(ca[0] + (cb[0] - ca[0]) * clampedT);`,
    `${indent}  ${v} g = Math.round(ca[1] + (cb[1] - ca[1]) * clampedT);`,
    `${indent}  ${v} bl = Math.round(ca[2] + (cb[2] - ca[2]) * clampedT);`,
    `${indent}  ${v} al = Math.round((ca[3] + (cb[3] - ca[3]) * clampedT) * 1000) / 1000;`,
    `${indent}  return al >= 0.999 ? ("rgb(" + r + "," + g + "," + bl + ")") : ("rgba(" + r + "," + g + "," + bl + "," + al + ")");`,
    `${indent}}`,
    `${indent}function evalTrack(track${anyT}, timeMs${numT})${anyT} {`,
    `${indent}  ${v} kfs = track.keyframes;`,
    `${indent}  if (!kfs || !kfs.length) return undefined;`,
    `${indent}  if (kfs.length === 1 || timeMs <= kfs[0].timeMs) return kfs[0].value;`,
    `${indent}  if (timeMs >= kfs[kfs.length - 1].timeMs) return kfs[kfs.length - 1].value;`,
    `${indent}  for (${l} i = 0; i < kfs.length - 1; i++) {`,
    `${indent}    ${v} a = kfs[i], b = kfs[i + 1];`,
    `${indent}    if (timeMs >= a.timeMs && timeMs <= b.timeMs) {`,
    `${indent}      ${v} span = b.timeMs - a.timeMs;`,
    `${indent}      ${v} u = span > 0 ? solveBezier(b.bezier, (timeMs - a.timeMs) / span) : 1;`,
    `${indent}      if (typeof a.value === "number" && typeof b.value === "number") return a.value + (b.value - a.value) * u;`,
    `${indent}      return lerpColor(a.value, b.value, u);`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  return kfs[kfs.length - 1].value;`,
    `${indent}}`,
    `${indent}function resolveStateLoop(state${anyT}, clip${anyT})${boolT} {`,
    `${indent}  if (!state) return false;`,
    `${indent}  if (state.playbackMode === "loop") return true;`,
    `${indent}  if (state.playbackMode === "once" || state.playbackMode === "hold") return false;`,
    `${indent}  return Boolean(clip && clip.loop);`,
    `${indent}}`,
    `${indent}function resolveSmMotionLoopProgress(rawProgress01${numT}, loopMode${strT})${anyT} {`,
    `${indent}  if (!Number.isFinite(rawProgress01)) return { progress01: 0, pingPongReversed: false };`,
    `${indent}  if (loopMode === "ping-pong") {`,
    `${indent}    var scaled = rawProgress01 * 2, mod = ((scaled % 2) + 2) % 2;`,
    `${indent}    if (rawProgress01 >= 1 - 1e-6 && Math.abs(rawProgress01 - Math.round(rawProgress01)) < 1e-6) return { progress01: 0, pingPongReversed: true };`,
    `${indent}    if (mod <= 1) return { progress01: mod, pingPongReversed: false };`,
    `${indent}    return { progress01: 2 - mod, pingPongReversed: true };`,
    `${indent}  }`,
    `${indent}  if (loopMode === "loop") return { progress01: rawProgress01 >= 0 && rawProgress01 <= 1 ? rawProgress01 : ((rawProgress01 % 1) + 1) % 1, pingPongReversed: false };`,
    `${indent}  return { progress01: Math.max(0, Math.min(1, rawProgress01)), pingPongReversed: false };`,
    `${indent}}`,
    `${indent}function evaluateSmCubicPoint(seg${anyT}, t${numT})${anyT} {`,
    `${indent}  var u = 1 - t, u2 = u * u, u3 = u2 * u, t2 = t * t, t3 = t2 * t;`,
    `${indent}  return { x: u3 * seg.p0x + 3 * u2 * t * seg.c1x + 3 * u * t2 * seg.c2x + t3 * seg.p3x, y: u3 * seg.p0y + 3 * u2 * t * seg.c1y + 3 * u * t2 * seg.c2y + t3 * seg.p3y };`,
    `${indent}}`,
    `${indent}function evaluateSmCubicDerivative(seg${anyT}, t${numT})${anyT} {`,
    `${indent}  var u = 1 - t, u2 = u * u, t2 = t * t;`,
    `${indent}  var dx = 3 * u2 * (seg.c1x - seg.p0x) + 6 * u * t * (seg.c2x - seg.c1x) + 3 * t2 * (seg.p3x - seg.c2x);`,
    `${indent}  var dy = 3 * u2 * (seg.c1y - seg.p0y) + 6 * u * t * (seg.c2y - seg.c1y) + 3 * t2 * (seg.p3y - seg.c2y);`,
    `${indent}  if (Math.hypot(dx, dy) < 1e-6) {`,
    `${indent}    var dt = t < 0.5 ? 0.002 : -0.002, tAlt = Math.max(0, Math.min(1, t + dt));`,
    `${indent}    var pA = evaluateSmCubicPoint(seg, t), pB = evaluateSmCubicPoint(seg, tAlt);`,
    `${indent}    dx = (pB.x - pA.x) * (dt > 0 ? 1 : -1); dy = (pB.y - pA.y) * (dt > 0 ? 1 : -1);`,
    `${indent}  }`,
    `${indent}  if (Math.hypot(dx, dy) < 1e-6) { dx = seg.p3x - seg.p0x; dy = seg.p3y - seg.p0y; }`,
    `${indent}  return { dx: dx, dy: dy };`,
    `${indent}}`,
    `${indent}function buildSmMotionArcTable(points${anyT}, closed${boolT})${anyT} {`,
    `${indent}  var count = points.length, segmentCount = closed ? count : count - 1, segments = [], samples = [], distance = 0;`,
    `${indent}  if (count < 2 || segmentCount < 1) return { segments: [], samples: [], totalLength: 0 };`,
    `${indent}  for (var i = 0; i < segmentCount; i++) {`,
    `${indent}    var a = points[i], b = points[(i + 1) % count], c1 = a.handleOut || a, c2 = b.handleIn || b;`,
    `${indent}    segments.push({ p0x: a.x, p0y: a.y, c1x: c1.x, c1y: c1.y, c2x: c2.x, c2y: c2.y, p3x: b.x, p3y: b.y });`,
    `${indent}  }`,
    `${indent}  var first = segments[0], prevX = first.p0x, prevY = first.p0y;`,
    `${indent}  samples.push({ segmentIndex: 0, localT: 0, distance: 0, x: prevX, y: prevY });`,
    `${indent}  for (var si = 0; si < segments.length; si++) {`,
    `${indent}    var segment = segments[si];`,
    `${indent}    for (var step = 1; step <= 48; step++) {`,
    `${indent}      var localT = step / 48, point = evaluateSmCubicPoint(segment, localT);`,
    `${indent}      distance += Math.hypot(point.x - prevX, point.y - prevY);`,
    `${indent}      samples.push({ segmentIndex: si, localT: localT, distance: distance, x: point.x, y: point.y });`,
    `${indent}      prevX = point.x; prevY = point.y;`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  return { segments: segments, samples: samples, totalLength: distance };`,
    `${indent}}`,
    `${indent}function getSmMotionArcTable(cacheOwner${anyT}, points${anyT}, closed${boolT}, cacheable${boolT})${anyT} {`,
    `${indent}  if (cacheable && cacheOwner) {`,
    `${indent}    var cached = cacheOwner.__folioSmArcTables;`,
    `${indent}    if (cached) for (var ci = 0; ci < cached.length; ci++) { var entry = cached[ci]; if (entry.points === points && entry.closed === closed) return entry.table; }`,
    `${indent}  }`,
    `${indent}  var table = buildSmMotionArcTable(points, closed);`,
    `${indent}  if (cacheable && cacheOwner) {`,
    `${indent}    var list = cacheOwner.__folioSmArcTables || (cacheOwner.__folioSmArcTables = []);`,
    `${indent}    list.push({ points: points, closed: closed, table: table });`,
    `${indent}    if (list.length > 8) list.shift();`,
    `${indent}  }`,
    `${indent}  return table;`,
    `${indent}}`,
    `${indent}function solveSmShapeBezier(b${anyT}, x${numT})${numT} {`,
    `${indent}  if (x <= 0) return 0; if (x >= 1) return 1;`,
    `${indent}  var x1 = b[0], y1 = b[1], x2 = b[2], y2 = b[3];`,
    `${indent}  if (x1 === y1 && x2 === y2) return x;`,
    `${indent}  var cx1 = Math.max(0, Math.min(1, x1)), cx2 = Math.max(0, Math.min(1, x2)), u = x;`,
    `${indent}  for (var i = 0; i < 6; i++) {`,
    `${indent}    var inv = 1 - u, value = 3 * inv * inv * u * cx1 + 3 * inv * u * u * cx2 + u * u * u, error = value - x;`,
    `${indent}    if (Math.abs(error) < 1e-6) return 3 * inv * inv * u * y1 + 3 * inv * u * u * y2 + u * u * u;`,
    `${indent}    var derivative = 3 * inv * inv * cx1 + 6 * inv * u * (cx2 - cx1) + 3 * u * u * (1 - cx2);`,
    `${indent}    if (Math.abs(derivative) < 1e-6) break;`,
    `${indent}    var next = u - error / derivative; if (next < 0 || next > 1) break; u = next;`,
    `${indent}  }`,
    `${indent}  var lo = 0, hi = 1; u = x;`,
    `${indent}  for (var j = 0; j < 16; j++) {`,
    `${indent}    var inv2 = 1 - u, value2 = 3 * inv2 * inv2 * u * cx1 + 3 * inv2 * u * u * cx2 + u * u * u;`,
    `${indent}    if (Math.abs(value2 - x) < 1e-6) break; if (value2 < x) lo = u; else hi = u; u = (lo + hi) * 0.5;`,
    `${indent}  }`,
    `${indent}  var inv3 = 1 - u; return 3 * inv3 * inv3 * u * y1 + 3 * inv3 * u * u * y2 + u * u * u;`,
    `${indent}}`,
    `${indent}function evaluateSmDampedSpring(t${numT}, decay${numT}, omega${numT})${numT} {`,
    `${indent}  if (t <= 0) return 0; if (t >= 1) return 1;`,
    `${indent}  var raw = function (u${numT}) { return 1 - Math.exp(-decay * u) * Math.cos(omega * u); }, endValue = raw(1);`,
    `${indent}  return Math.abs(endValue) < 1e-5 ? t : raw(t) / endValue;`,
    `${indent}}`,
    `${indent}function evaluateSmBounceOut(t${numT})${numT} {`,
    `${indent}  if (t <= 0) return 0; if (t >= 1) return 1; var n1 = 7.5625, d1 = 2.75;`,
    `${indent}  if (t < 1 / d1) return n1 * t * t;`,
    `${indent}  if (t < 2 / d1) { var u = t - 1.5 / d1; return n1 * u * u + 0.75; }`,
    `${indent}  if (t < 2.5 / d1) { var u2 = t - 2.25 / d1; return n1 * u2 * u2 + 0.9375; }`,
    `${indent}  var u3 = t - 2.625 / d1; return n1 * u3 * u3 + 0.984375;`,
    `${indent}}`,
    `${indent}function evaluateSmMultiPointEasing(points${anyT}, t${numT})${numT} {`,
    `${indent}  if (t <= 0) return 0; if (t >= 1) return 1; if (!points || points.length < 2) return t;`,
    `${indent}  var sorted = points.slice().sort(function (a${anyT}, b${anyT}) { return a.x - b.x; });`,
    `${indent}  if (t <= sorted[0].x) return sorted[0].y; var last = sorted[sorted.length - 1]; if (t >= last.x) return last.y;`,
    `${indent}  var seg = 0; for (var i = 0; i < sorted.length - 1; i++) { if (t >= sorted[i].x && t <= sorted[i + 1].x) { seg = i; break; } }`,
    `${indent}  var p1 = sorted[seg], p2 = sorted[seg + 1], span = p2.x - p1.x; if (span <= 1e-6) return p2.y;`,
    `${indent}  var u = (t - p1.x) / span, p0 = sorted[Math.max(0, seg - 1)], p3 = sorted[Math.min(sorted.length - 1, seg + 2)];`,
    `${indent}  var m1 = seg === 0 ? p2.y - p1.y : ((p2.y - p0.y) / Math.max(1e-4, p2.x - p0.x)) * span * 0.5;`,
    `${indent}  var m2 = seg === sorted.length - 2 ? p2.y - p1.y : ((p3.y - p1.y) / Math.max(1e-4, p3.x - p1.x)) * span * 0.5;`,
    `${indent}  var u2 = u * u, u3 = u2 * u; return (2 * u3 - 3 * u2 + 1) * p1.y + (u3 - 2 * u2 + u) * m1 + (-2 * u3 + 3 * u2) * p2.y + (u3 - u2) * m2;`,
    `${indent}}`,
    `${indent}function resolveSmMotionShapeEasing(easing${anyT}, bezier${anyT}, t${numT})${numT} {`,
    `${indent}  if (t <= 0) return 0; if (t >= 1) return 1; if (easing == null) return t;`,
    `${indent}  if (typeof easing === "object") {`,
    `${indent}    if (easing.type === "cubic-bezier") return solveSmShapeBezier([easing.p1[0], easing.p1[1], easing.p2[0], easing.p2[1]], t);`,
    `${indent}    if (easing.type === "multi-point") return evaluateSmMultiPointEasing(easing.points, t);`,
    `${indent}    return t;`,
    `${indent}  }`,
    `${indent}  switch (easing) {`,
    `${indent}    case "spring": return evaluateSmDampedSpring(t, 6, Math.PI * 3);`,
    `${indent}    case "spring-gentle": return evaluateSmDampedSpring(t, 4.8, Math.PI * 1.65);`,
    `${indent}    case "spring-snappy": return evaluateSmDampedSpring(t, 8.2, Math.PI * 2.2);`,
    `${indent}    case "spring-bouncy": return evaluateSmDampedSpring(t, 4.1, Math.PI * 3.6);`,
    `${indent}    case "spring-stiff": return evaluateSmDampedSpring(t, 9.6, Math.PI * 3.2);`,
    `${indent}    case "spring-wobbly": return evaluateSmDampedSpring(t, 3.0, Math.PI * 5.0);`,
    `${indent}    case "spring-heavy": return evaluateSmDampedSpring(t, 5.2, Math.PI * 1.45);`,
    `${indent}    case "bounce-out": return evaluateSmBounceOut(t);`,
    `${indent}    case "bounce-in": return 1 - evaluateSmBounceOut(1 - t);`,
    `${indent}    case "bounce-in-out": return t < 0.5 ? (1 - evaluateSmBounceOut(1 - 2 * t)) * 0.5 : (1 + evaluateSmBounceOut(2 * t - 1)) * 0.5;`,
    `${indent}    case "bounce-soft": if (t < 0.72) { var bu = t / 0.72; return 1 - Math.pow(1 - bu, 3); } return 1 - 0.08 * Math.sin(((t - 0.72) / 0.28) * Math.PI);`,
    `${indent}    case "elastic-out": return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * (2 * Math.PI / 3)) + 1;`,
    `${indent}    case "elastic-in": return -Math.pow(2, 10 * t - 10) * Math.sin((t * 10 - 10.75) * (2 * Math.PI / 3));`,
    `${indent}    case "elastic-in-out": return t < 0.5 ? -(Math.pow(2, 20 * t - 10) * Math.sin((20 * t - 11.125) * (2 * Math.PI / 4.5))) / 2 : (Math.pow(2, -20 * t + 10) * Math.sin((20 * t - 11.125) * (2 * Math.PI / 4.5))) / 2 + 1;`,
    `${indent}    case "elastic-soft": var raw = function (u${numT}) { return 1 - Math.exp(-7.5 * u) * Math.cos(u * 2.4 * Math.PI); }, end = raw(1); return Math.abs(end) < 1e-5 ? t : raw(t) / end;`,
    `${indent}    case "steps-2": return Math.floor(t * 2) / 2;`,
    `${indent}    case "steps-4": return Math.floor(t * 4) / 4;`,
    `${indent}    case "steps-6": return Math.floor(t * 6) / 6;`,
    `${indent}    case "steps-8": return Math.floor(t * 8) / 8;`,
    `${indent}    case "steps-12": return Math.floor(t * 12) / 12;`,
    `${indent}    case "step-end": return 0;`,
    `${indent}    default: return solveSmShapeBezier(bezier || [0.25, 0.1, 0.25, 1], t);`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function cloneSmMotionAnchorPoints(points${anyT})${anyT} {`,
    `${indent}  return points.map(function (point${anyT}) {`,
    `${indent}    return { id: point.id, x: point.x, y: point.y, pointType: point.pointType,`,
    `${indent}      ...(point.handleIn ? { handleIn: { x: point.handleIn.x, y: point.handleIn.y } } : {}),`,
    `${indent}      ...(point.handleOut ? { handleOut: { x: point.handleOut.x, y: point.handleOut.y } } : {}) };`,
    `${indent}  });`,
    `${indent}}`,
    `${indent}function insertSmMotionAnchorAtMidpoint(points${anyT}, segmentIndex${numT})${anyT} {`,
    `${indent}  var count = points.length, nextIndex = (segmentIndex + 1) % count, a = points[segmentIndex], b = points[nextIndex];`,
    `${indent}  var p0 = { x: a.x, y: a.y }, p1 = a.handleOut || p0, p2 = b.handleIn || { x: b.x, y: b.y }, p3 = { x: b.x, y: b.y };`,
    `${indent}  var lerp = function (p${anyT}, q${anyT}) { return { x: p.x + (q.x - p.x) * 0.5, y: p.y + (q.y - p.y) * 0.5 }; };`,
    `${indent}  var q0 = lerp(p0, p1), q1 = lerp(p1, p2), q2 = lerp(p2, p3), r0 = lerp(q0, q1), r1 = lerp(q1, q2), mid = lerp(r0, r1);`,
    `${indent}  var straight = !a.handleOut && !b.handleIn, nextA = Object.assign({}, a), nextB = Object.assign({}, b);`,
    `${indent}  if (!straight) { nextA.handleOut = { x: Math.round(q0.x * 100) / 100, y: Math.round(q0.y * 100) / 100 }; nextB.handleIn = { x: Math.round(q2.x * 100) / 100, y: Math.round(q2.y * 100) / 100 }; }`,
    `${indent}  var inserted = { id: "sm-resample-" + count + "-" + segmentIndex, x: Math.round(mid.x * 100) / 100, y: Math.round(mid.y * 100) / 100,`,
    `${indent}    ...(straight ? { pointType: "corner" } : { handleIn: { x: Math.round(r0.x * 100) / 100, y: Math.round(r0.y * 100) / 100 }, handleOut: { x: Math.round(r1.x * 100) / 100, y: Math.round(r1.y * 100) / 100 }, pointType: "smooth" }) };`,
    `${indent}  var next = points.slice(); next[segmentIndex] = nextA; next[nextIndex] = nextB; next.splice(segmentIndex + 1, 0, inserted); return next;`,
    `${indent}}`,
    `${indent}function buildSmMotionAnchorSegments(points${anyT}, closed${boolT})${anyT} {`,
    `${indent}  var count = points.length, segmentCount = closed ? count : count - 1, segments${anyT} = [];`,
    `${indent}  if (count < 2 || segmentCount < 1) return segments;`,
    `${indent}  for (var i = 0; i < segmentCount; i++) {`,
    `${indent}    var a = points[i], b = points[(i + 1) % count], c1 = a.handleOut || a, c2 = b.handleIn || b;`,
    `${indent}    segments.push({ p0x: a.x, p0y: a.y, c1x: c1.x, c1y: c1.y, c2x: c2.x, c2y: c2.y, p3x: b.x, p3y: b.y });`,
    `${indent}  }`,
    `${indent}  return segments;`,
    `${indent}}`,
    `${indent}function resampleSmMotionAnchorPoints(points${anyT}, closed${boolT}, targetCount${numT})${anyT} {`,
    `${indent}  if (!points || points.length < 2 || points.length >= targetCount) return cloneSmMotionAnchorPoints(points || []);`,
    `${indent}  var working = cloneSmMotionAnchorPoints(points), guard = 0;`,
    `${indent}  while (working.length < targetCount && guard < 256) {`,
    `${indent}    guard++; var segments = buildSmMotionAnchorSegments(working, closed); if (!segments.length) break;`,
    `${indent}    var longestIndex = 0, longestEstimate = -1;`,
    `${indent}    for (var i = 0; i < segments.length; i++) {`,
    `${indent}      var seg = segments[i], chord = Math.hypot(seg.p3x - seg.p0x, seg.p3y - seg.p0y);`,
    `${indent}      var polygon = Math.hypot(seg.c1x - seg.p0x, seg.c1y - seg.p0y) + Math.hypot(seg.c2x - seg.c1x, seg.c2y - seg.c1y) + Math.hypot(seg.p3x - seg.c2x, seg.p3y - seg.c2y);`,
    `${indent}      var estimate = (chord + polygon) * 0.5; if (estimate > longestEstimate) { longestEstimate = estimate; longestIndex = i; }`,
    `${indent}    }`,
    `${indent}    working = insertSmMotionAnchorAtMidpoint(working, longestIndex);`,
    `${indent}  }`,
    `${indent}  return working;`,
    `${indent}}`,
    `${indent}function getSmMotionPathPairPoints(binding${anyT}, a${anyT}, b${anyT}, cacheOwner${anyT})${anyT} {`,
    `${indent}  var owner = cacheOwner || binding, cache = owner.__folioSmMotionPairs || (owner.__folioSmMotionPairs = []);`,
    `${indent}  for (var i = 0; i < cache.length; i++) { if (cache[i].a === a && cache[i].b === b) return cache[i].pair; }`,
    `${indent}  var targetCount = Math.max(a.points.length, b.points.length), pair = {`,
    `${indent}    from: resampleSmMotionAnchorPoints(a.points, binding.closed, targetCount),`,
    `${indent}    to: resampleSmMotionAnchorPoints(b.points, binding.closed, targetCount)`,
    `${indent}  };`,
    `${indent}  cache.push({ a: a, b: b, pair: pair }); if (cache.length > 8) cache.shift(); return pair;`,
    `${indent}}`,
    `${indent}function resolveSmMotionPathPoints(binding${anyT}, timeMs${numT}, cacheOwner${anyT})${anyT} {`,
    `${indent}  var frames = binding.pathKeyframes;`,
    `${indent}  if (!frames || !frames.length) return binding.points;`,
    `${indent}  if (frames.length === 1 || timeMs <= frames[0].timeMs) return frames[0].points;`,
    `${indent}  var last = frames[frames.length - 1];`,
    `${indent}  if (timeMs >= last.timeMs) return last.points;`,
    `${indent}  for (var i = 0; i < frames.length - 1; i++) {`,
    `${indent}    var a = frames[i], b = frames[i + 1];`,
    `${indent}    if (timeMs < a.timeMs || timeMs > b.timeMs) continue;`,
    `${indent}    var span = b.timeMs - a.timeMs, raw = span > 0 ? Math.max(0, Math.min(1, (timeMs - a.timeMs) / span)) : 1;`,
    `${indent}    var alpha = resolveSmMotionShapeEasing(b.easing, b.bezier, raw), pair = getSmMotionPathPairPoints(binding, a, b, cacheOwner), out = [];`,
    `${indent}    for (var j = 0; j < pair.from.length; j++) {`,
    `${indent}      var pa = pair.from[j], pb = pair.to[j], handleIn = null, handleOut = null;`,
    `${indent}      if (pa.handleIn || pb.handleIn) { var ahi = pa.handleIn || pa, bhi = pb.handleIn || pb; handleIn = { x: Math.round((ahi.x + (bhi.x - ahi.x) * alpha) * 100) / 100, y: Math.round((ahi.y + (bhi.y - ahi.y) * alpha) * 100) / 100 }; }`,
    `${indent}      if (pa.handleOut || pb.handleOut) { var aho = pa.handleOut || pa, bho = pb.handleOut || pb; handleOut = { x: Math.round((aho.x + (bho.x - aho.x) * alpha) * 100) / 100, y: Math.round((aho.y + (bho.y - aho.y) * alpha) * 100) / 100 }; }`,
    `${indent}      var item${anyT} = { id: pa.id || pb.id, x: Math.round((pa.x + (pb.x - pa.x) * alpha) * 100) / 100, y: Math.round((pa.y + (pb.y - pa.y) * alpha) * 100) / 100, pointType: alpha < 0.5 ? pa.pointType : pb.pointType };`,
    `${indent}      if (handleIn) item.handleIn = handleIn; if (handleOut) item.handleOut = handleOut; out.push(item);`,
    `${indent}    }`,
    `${indent}    return out;`,
    `${indent}  }`,
    `${indent}  return last.points;`,
    `${indent}}`,
    `${indent}function evaluateSmMotionPath(binding${anyT}, progressPct${numT}, timeMs${numT}, cacheOwner${anyT})${anyT} {`,
    `${indent}  var points = resolveSmMotionPathPoints(binding, timeMs, cacheOwner), cacheable = points === binding.points;`,
    `${indent}  if (!cacheable && binding.pathKeyframes) { for (var fi = 0; fi < binding.pathKeyframes.length; fi++) { if (binding.pathKeyframes[fi].points === points) { cacheable = true; break; } } }`,
    `${indent}  var table = getSmMotionArcTable(cacheOwner || binding, points, binding.closed, cacheable);`,
    `${indent}  if (!table.segments.length) {`,
    `${indent}    var fallback = points[0];`,
    `${indent}    return fallback ? { x: fallback.x, y: fallback.y, tangentAngleDeg: 0 } : null;`,
    `${indent}  }`,
    `${indent}  var loop = resolveSmMotionLoopProgress(progressPct / 100, binding.loopMode);`,
    `${indent}  var startF = Math.max(0, Math.min(100, binding.startPct)) / 100;`,
    `${indent}  var endF = Math.max(0, Math.min(100, binding.endPct)) / 100;`,
    `${indent}  var dirProgress = binding.reverse ? 1 - loop.progress01 : loop.progress01;`,
    `${indent}  var curveFraction = Math.max(0, Math.min(1, startF + (endF - startF) * dirProgress));`,
    `${indent}  var effectiveBackward = (Boolean(binding.reverse) !== Boolean(loop.pingPongReversed)) !== (endF < startF);`,
    `${indent}  var segIndex = 0, localT = 0;`,
    `${indent}  if (binding.constantSpeed && table.totalLength > 1e-6 && table.samples.length >= 2) {`,
    `${indent}    var targetDist = curveFraction * table.totalLength, lo = 0, hi = table.samples.length - 1;`,
    `${indent}    while (lo + 1 < hi) { var mid = (lo + hi) >> 1; if (table.samples[mid].distance <= targetDist) lo = mid; else hi = mid; }`,
    `${indent}    var sa = table.samples[lo], sb = table.samples[hi], spanDist = sb.distance - sa.distance;`,
    `${indent}    var alphaDist = spanDist > 1e-6 ? Math.max(0, Math.min(1, (targetDist - sa.distance) / spanDist)) : 0;`,
    `${indent}    if (sa.segmentIndex === sb.segmentIndex) { segIndex = sa.segmentIndex; localT = sa.localT + (sb.localT - sa.localT) * alphaDist; }`,
    `${indent}    else { segIndex = sb.segmentIndex; localT = sb.localT * alphaDist; }`,
    `${indent}  } else {`,
    `${indent}    var scaled = curveFraction * table.segments.length;`,
    `${indent}    segIndex = Math.min(table.segments.length - 1, Math.floor(scaled));`,
    `${indent}    localT = Math.max(0, Math.min(1, scaled - segIndex));`,
    `${indent}  }`,
    `${indent}  var segment = table.segments[segIndex], basePoint = evaluateSmCubicPoint(segment, localT), derivative = evaluateSmCubicDerivative(segment, localT);`,
    `${indent}  var sign = effectiveBackward ? -1 : 1, tx = derivative.dx * sign, ty = derivative.dy * sign, length = Math.hypot(tx, ty);`,
    `${indent}  var ux = length > 1e-6 ? tx / length : 1, uy = length > 1e-6 ? ty / length : 0;`,
    `${indent}  var normalX = -uy, normalY = ux, offset = Number.isFinite(binding.offsetPx) ? binding.offsetPx : 0;`,
    `${indent}  return { x: basePoint.x + normalX * offset, y: basePoint.y + normalY * offset, tangentAngleDeg: Math.atan2(uy, ux) * 180 / Math.PI };`,
    `${indent}}`,
    `${indent}function evalSmMorphEasing(e${anyT}, x${numT})${numT} {`,
    `${indent}  if (x <= 0) return 0; if (x >= 1) return 1;`,
    `${indent}  if (e === "linear") return x;`,
    `${indent}  if (e === "spring") return 1 - Math.exp(-6 * x) * Math.cos(x * Math.PI * 2.5);`,
    `${indent}  if (e === "elastic-out") return Math.pow(2, -10 * x) * Math.sin((x * 10 - 0.75) * (2 * Math.PI / 3)) + 1;`,
    `${indent}  if (e === "bounce-out") {`,
    `${indent}    var n1 = 7.5625, d1 = 2.75;`,
    `${indent}    if (x < 1 / d1) return n1 * x * x;`,
    `${indent}    if (x < 2 / d1) { x -= 1.5 / d1; return n1 * x * x + 0.75; }`,
    `${indent}    if (x < 2.5 / d1) { x -= 2.25 / d1; return n1 * x * x + 0.9375; }`,
    `${indent}    x -= 2.625 / d1; return n1 * x * x + 0.984375;`,
    `${indent}  }`,
    `${indent}  if (e && e.t === "cb") return solveBezier(e.b, x);`,
    `${indent}  if (e && e.t === "lut" && e.y && e.y.length > 1) {`,
    `${indent}    var idx = x * (e.y.length - 1), lo = Math.floor(idx), hi = Math.min(e.y.length - 1, lo + 1), f = idx - lo;`,
    `${indent}    return e.y[lo] + (e.y[hi] - e.y[lo]) * f;`,
    `${indent}  }`,
    `${indent}  return x;`,
    `${indent}}`,
    `${indent}function smMorphRound(value){return Math.round(value*100)/100;}`,
    `${indent}function smMorphSerializeContour(points,closed){`,
    `${indent}  if(!points.length)return '';`,
    `${indent}  var first=points[0],d='M '+smMorphRound(first.x)+' '+smMorphRound(first.y);`,
    `${indent}  var segments=closed?points.length:points.length-1;`,
    `${indent}  for(var i=0;i<segments;i++){`,
    `${indent}    var a=points[i],b=points[(i+1)%points.length],c1=a.handleOut||a,c2=b.handleIn||b;`,
    `${indent}    d+=' C '+smMorphRound(c1.x)+' '+smMorphRound(c1.y)+' '+smMorphRound(c2.x)+' '+smMorphRound(c2.y)+' '+smMorphRound(b.x)+' '+smMorphRound(b.y);`,
    `${indent}  }`,
    `${indent}  if(closed)d+=' Z';`,
    `${indent}  return d;`,
    `${indent}}`,
    `${indent}function smMorphExpandCorners(points,closed){`,
    `${indent}  var count=points.length,expanded=[];`,
    `${indent}  for(var i=0;i<count;i++){`,
    `${indent}    var current=points[i],radius=typeof current.cornerRadius==='number'&&Number.isFinite(current.cornerRadius)?current.cornerRadius:0;`,
    `${indent}    var openEndpoint=!closed&&(i===0||i===count-1),hasHandles=Boolean(current.handleIn||current.handleOut);`,
    `${indent}    if(radius<=0.01||openEndpoint||hasHandles||current.pointType!=='corner'){expanded.push(current);continue;}`,
    `${indent}    var previous=points[(i-1+count)%count],next=points[(i+1)%count];`,
    `${indent}    var vx=previous.x-current.x,vy=previous.y-current.y,nx=next.x-current.x,ny=next.y-current.y;`,
    `${indent}    var previousLength=Math.hypot(vx,vy),nextLength=Math.hypot(nx,ny);`,
    `${indent}    if(previousLength<0.1||nextLength<0.1){expanded.push(current);continue;}`,
    `${indent}    var distance=Math.min(radius,previousLength*0.48,nextLength*0.48);`,
    `${indent}    if(distance<=0.05){expanded.push(current);continue;}`,
    `${indent}    var entryX=current.x+(vx/previousLength)*distance,entryY=current.y+(vy/previousLength)*distance;`,
    `${indent}    var exitX=current.x+(nx/nextLength)*distance,exitY=current.y+(ny/nextLength)*distance,kappa=0.5522847498307936;`,
    `${indent}    expanded.push({id:current.id+'-r0',x:smMorphRound(entryX),y:smMorphRound(entryY),handleOut:{x:smMorphRound(entryX+(current.x-entryX)*kappa),y:smMorphRound(entryY+(current.y-entryY)*kappa)},pointType:'corner'});`,
    `${indent}    expanded.push({id:current.id+'-r1',x:smMorphRound(exitX),y:smMorphRound(exitY),handleIn:{x:smMorphRound(exitX+(current.x-exitX)*kappa),y:smMorphRound(exitY+(current.y-exitY)*kappa)},pointType:'corner'});`,
    `${indent}  }`,
    `${indent}  return expanded;`,
    `${indent}}`,
    `${indent}function appendSmMorphContourGeometry(rawParts,roundedParts,n,closed,a,b,t,radiiFrom,radiiTo,typesFrom,typesTo,cornerRadii,pointTypes){`,
    `${indent}  if(n<2)return;`,
    `${indent}  var points=[];`,
    `${indent}  for(var i=0;i<n;i++){`,
    `${indent}    var offset=i*6,x=a[offset]+(b[offset]-a[offset])*t,y=a[offset+1]+(b[offset+1]-a[offset+1])*t;`,
    `${indent}    var hiX=a[offset+2]+(b[offset+2]-a[offset+2])*t,hiY=a[offset+3]+(b[offset+3]-a[offset+3])*t;`,
    `${indent}    var hoX=a[offset+4]+(b[offset+4]-a[offset+4])*t,hoY=a[offset+5]+(b[offset+5]-a[offset+5])*t;`,
    `${indent}    var fromRadius=radiiFrom&&typeof radiiFrom[i]==='number'?radiiFrom[i]:0,toRadius=radiiTo&&typeof radiiTo[i]==='number'?radiiTo[i]:0;`,
    `${indent}    var radius=Math.max(0,fromRadius+(toRadius-fromRadius)*t),typeCode=t>=0.5?(typesTo&&typesTo[i]||'c'):(typesFrom&&typesFrom[i]||'c');`,
    `${indent}    var pointType=typeCode==='s'?'smooth':typeCode==='y'?'symmetric':'corner';`,
    `${indent}    var point={id:'sm-morph-'+i,x:x,y:y,pointType:pointType};`,
    `${indent}    if(Math.hypot(hiX-x,hiY-y)>0.02)point.handleIn={x:hiX,y:hiY};`,
    `${indent}    if(Math.hypot(hoX-x,hoY-y)>0.02)point.handleOut={x:hoX,y:hoY};`,
    `${indent}    if(radius>0.01)point.cornerRadius=radius;`,
    `${indent}    points.push(point);cornerRadii.push(radius);pointTypes.push(typeCode);`,
    `${indent}  }`,
    `${indent}  rawParts.push(smMorphSerializeContour(points,closed));`,
    `${indent}  roundedParts.push(smMorphSerializeContour(smMorphExpandCorners(points,closed),closed));`,
    `${indent}}`,
    `${indent}function buildSmMorphGeometry(seg,t){`,
    `${indent}  var rawParts=[],roundedParts=[],cornerRadii=[],pointTypes=[];`,
    `${indent}  appendSmMorphContourGeometry(rawParts,roundedParts,seg.n,seg.closed,seg.from,seg.to,t,seg.cornerRadiiFrom,seg.cornerRadiiTo,seg.pointTypesFrom,seg.pointTypesTo,cornerRadii,pointTypes);`,
    `${indent}  if(seg.subpaths&&seg.subpaths.length){`,
    `${indent}    for(var i=0;i<seg.subpaths.length;i++){var sp=seg.subpaths[i];appendSmMorphContourGeometry(rawParts,roundedParts,sp.n,sp.closed,sp.from,sp.to,t,sp.cornerRadiiFrom,sp.cornerRadiiTo,sp.pointTypesFrom,sp.pointTypesTo,cornerRadii,pointTypes);}`,
    `${indent}  }`,
    `${indent}  return {d:rawParts.join(' '),roundedD:roundedParts.join(' '),cornerRadii:cornerRadii,pointTypes:pointTypes};`,
    `${indent}}`,
    `${indent}function evalSmMorphTrack(track,timeMs){`,
    `${indent}  var segs=track&&track.segments;if(!segs||!segs.length)return null;`,
    `${indent}  if(timeMs<=segs[0].t0){var first=buildSmMorphGeometry(segs[0],0);first.evenOdd=Boolean(segs[0].subpaths&&segs[0].subpaths.length);return first;}`,
    `${indent}  var last=segs[segs.length-1];`,
    `${indent}  if(timeMs>=last.t1){var finalGeometry=buildSmMorphGeometry(last,1);finalGeometry.evenOdd=Boolean(last.subpaths&&last.subpaths.length);return finalGeometry;}`,
    `${indent}  for(var i=0;i<segs.length;i++){`,
    `${indent}    var seg=segs[i];`,
    `${indent}    if(timeMs>=seg.t0&&timeMs<=seg.t1){`,
    `${indent}      var span=seg.t1-seg.t0,raw=span>0?(timeMs-seg.t0)/span:1;`,
    `${indent}      var geometry=buildSmMorphGeometry(seg,evalSmMorphEasing(seg.easing,raw));geometry.evenOdd=Boolean(seg.subpaths&&seg.subpaths.length);return geometry;`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  var fallback=buildSmMorphGeometry(last,1);fallback.evenOdd=Boolean(last.subpaths&&last.subpaths.length);return fallback;`,
    `${indent}}`,
    `${indent}function collectSmMorphBlendLayers(value${anyT}, factor${numT}, fallbackEvenOdd${boolT}, out${anyT}, roundedD${anyT}, cornerRadii${anyT}, pointTypes${anyT})${isTs ? ": void" : ""} {`,
    `${indent}  if (!value || factor <= 1e-8) return;`,
    `${indent}  if (typeof value === "string") { out.push({ d: value, roundedD: typeof roundedD === "string" ? roundedD : value, cornerRadii: Array.isArray(cornerRadii) ? cornerRadii : undefined, pointTypes: Array.isArray(pointTypes) ? pointTypes : undefined, weight: factor, evenOdd: fallbackEvenOdd }); return; }`,
    `${indent}  if (value.__folioMorphLayerStack && Array.isArray(value.layers)) {`,
    `${indent}    for (var i = 0; i < value.layers.length; i++) { var layer = value.layers[i]; if (layer && typeof layer.d === "string") collectSmMorphBlendLayers(layer.d, factor * Math.max(0, layer.weight || 0), typeof layer.evenOdd === "boolean" ? layer.evenOdd : fallbackEvenOdd, out, typeof layer.roundedD === "string" ? layer.roundedD : roundedD, Array.isArray(layer.cornerRadii) ? layer.cornerRadii : cornerRadii, Array.isArray(layer.pointTypes) ? layer.pointTypes : pointTypes); }`,
    `${indent}    return;`,
    `${indent}  }`,
    `${indent}  if (value.__folioMorphCrossFade) {`,
    `${indent}    var alpha = Math.max(0, Math.min(1, Number(value.alpha) || 0));`,
    `${indent}    collectSmMorphBlendLayers(value.from, factor * (1 - alpha), typeof value.fromEvenOdd === "boolean" ? value.fromEvenOdd : fallbackEvenOdd, out, typeof value.fromRounded === "string" ? value.fromRounded : roundedD, Array.isArray(value.fromCornerRadii) ? value.fromCornerRadii : cornerRadii, Array.isArray(value.fromPointTypes) ? value.fromPointTypes : pointTypes);`,
    `${indent}    collectSmMorphBlendLayers(value.to, factor * alpha, typeof value.toEvenOdd === "boolean" ? value.toEvenOdd : fallbackEvenOdd, out, typeof value.toRounded === "string" ? value.toRounded : roundedD, Array.isArray(value.toCornerRadii) ? value.toCornerRadii : cornerRadii, Array.isArray(value.toPointTypes) ? value.toPointTypes : pointTypes);`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function mergeSmMorphBlendLayers(layers${anyT})${anyT} {`,
    `${indent}  var usable = layers.filter(function (layer${anyT}) { return layer && typeof layer.d === "string" && Number.isFinite(layer.weight) && layer.weight > 1e-8; });`,
    `${indent}  if (!usable.length) return undefined;`,
    `${indent}  if (usable.length === 1) return usable[0].d;`,
    `${indent}  var pattern = /[-+]?(?:\\d*\\.?\\d+)(?:[eE][-+]?\\d+)?/g;`,
    `${indent}  var signature = usable[0].d.replace(pattern, "#"), firstValues = usable[0].d.match(pattern) || [], compatible = true, totalWeight = 0;`,
    `${indent}  for (var i = 0; i < usable.length; i++) { var values = usable[i].d.match(pattern) || []; if (values.length !== firstValues.length || usable[i].d.replace(pattern, "#") !== signature) compatible = false; totalWeight += usable[i].weight; }`,
    `${indent}  if (!compatible && usable.length === 2 && totalWeight > 1e-8) return { __folioMorphCrossFade: true, from: usable[0].d, to: usable[1].d, alpha: usable[1].weight / totalWeight, fromEvenOdd: Boolean(usable[0].evenOdd), toEvenOdd: Boolean(usable[1].evenOdd), fromRounded: usable[0].roundedD || usable[0].d, toRounded: usable[1].roundedD || usable[1].d, fromCornerRadii: usable[0].cornerRadii, toCornerRadii: usable[1].cornerRadii, fromPointTypes: usable[0].pointTypes, toPointTypes: usable[1].pointTypes };`,
    `${indent}  if (compatible && totalWeight > 1e-8) {`,
    `${indent}    var outIndex = 0;`,
    `${indent}    return usable[0].d.replace(pattern, function () { var sum = 0; for (var j = 0; j < usable.length; j++) { var nums = usable[j].d.match(pattern) || []; sum += Number(nums[outIndex]) * usable[j].weight; } outIndex++; return String(Math.round((sum / totalWeight) * 100) / 100); });`,
    `${indent}  }`,
    `${indent}  return { __folioMorphLayerStack: true, layers: usable.map(function (layer${anyT}) { return { d: layer.d, roundedD: layer.roundedD || layer.d, cornerRadii: layer.cornerRadii, pointTypes: layer.pointTypes, weight: layer.weight / totalWeight, evenOdd: Boolean(layer.evenOdd) }; }) };`,
    `${indent}}`,
    `${indent}function blendSmMorphPathD(a${anyT}, b${anyT}, t${numT}, sideA${anyT} = null, sideB${anyT} = null)${anyT} {`,
    `${indent}  if (typeof a !== "string" && !(a && (a.__folioMorphCrossFade || a.__folioMorphLayerStack))) return b;`,
    `${indent}  if (typeof b !== "string" && !(b && (b.__folioMorphCrossFade || b.__folioMorphLayerStack))) return a;`,
    `${indent}  if (t <= 0) return a; if (t >= 1) return b;`,
    `${indent}  var layers${isTs ? ": any[]" : ""} = []; collectSmMorphBlendLayers(a, 1 - t, false, layers, sideA && sideA.roundedD, sideA && sideA.cornerRadii, sideA && sideA.pointTypes); var fromLayerCount = layers.length; collectSmMorphBlendLayers(b, t, false, layers, sideB && sideB.roundedD, sideB && sideB.cornerRadii, sideB && sideB.pointTypes);`,
    `${indent}  var blended = mergeSmMorphBlendLayers(layers); if (blended && typeof blended === "object" && blended.__folioMorphLayerStack) blended.fromLayerCount = fromLayerCount; return blended;`,
    `${indent}}`,
    `${indent}function addSmMorphDeltaPathD(current${strT}, base${strT}, target${strT}, weight${numT})${anyT} {`,
    `${indent}  if (weight <= 0) return current; if (weight >= 1 && current === base) return target;`,
    `${indent}  var pattern = /[-+]?(?:\\d*\\.?\\d+)(?:[eE][-+]?\\d+)?/g;`,
    `${indent}  var cs = current.match(pattern) || [], bs = base.match(pattern) || [], ts = target.match(pattern) || [];`,
    `${indent}  var signature = current.replace(pattern, "#");`,
    `${indent}  if (cs.length !== bs.length || cs.length !== ts.length || base.replace(pattern, "#") !== signature || target.replace(pattern, "#") !== signature) return null;`,
    `${indent}  var index = 0;`,
    `${indent}  return current.replace(pattern, function () { var value = Number(cs[index]) + (Number(ts[index]) - Number(bs[index])) * weight; index++; return String(Math.round(value * 100) / 100); });`,
    `${indent}}`,
    `${indent}function reportSmMorphAdditiveMismatch(machine${anyT}, nodeId${strT})${isTs ? ": void" : ""} {`,
    `${indent}  if (!machine || !Array.isArray(machine.trackDiagnostics)) return;`,
    `${indent}  var diagnosticId = "additive-path-morph:" + nodeId;`,
    `${indent}  for (var i = 0; i < machine.trackDiagnostics.length; i++) if (machine.trackDiagnostics[i] && machine.trackDiagnostics[i].trackId === diagnosticId) return;`,
    `${indent}  machine.trackDiagnostics.push({ severity: "warning", code: "unsupported-property", clipId: "runtime-additive", trackId: diagnosticId, targetNodeId: nodeId, property: "pathMorph", message: "Additive Morph requires the base and target SVG paths to have identical command topology; this additive contribution was skipped." });`,
    `${indent}}`,
    `${indent}function getSmMorphPaths(el${anyT})${anyT} {`,
    `${indent}  if (!el || typeof el.querySelectorAll !== "function") return [];`,
    `${indent}  var candidates = el.querySelectorAll("[data-folio-morph-path]"), paths = [];`,
    `${indent}  for (var i = 0; i < candidates.length; i++) {`,
    `${indent}    if (candidates[i].getAttribute("data-folio-trim-contour") != null || candidates[i].getAttribute("data-folio-morph-fade") != null) continue;`,
    `${indent}    paths.push(candidates[i]);`,
    `${indent}  }`,
    `${indent}  if (paths.length) return paths;`,
    `${indent}  var path = typeof el.querySelector === "function" ? el.querySelector("svg path") : null;`,
    `${indent}  return path && path.getAttribute("data-folio-trim-contour") == null ? [path] : [];`,
    `${indent}}`,
    `${indent}function splitSmMorphContours(d${strT})${anyT} {`,
    `${indent}  var matches = d.match(/M [^M]*(?=M |$)/g) || [];`,
    `${indent}  return matches.length ? matches.map(function (part${strT}) { return part.trim(); }) : (d ? [d] : []);`,
    `${indent}}`,
    `${indent}function getSmBaseMorphPath(nodeId${strT})${anyT} {`,
    `${indent}  var paths = getSmMorphPaths(findFolioEl(nodeId)); if (!paths.length) return undefined;`,
    `${indent}  var path = paths[0], original = path.__folioSmMorphOriginal;`,
    `${indent}  return original && original.d != null ? original.d : path.getAttribute("d");`,
    `${indent}}`,
    `${indent}function removeSmMorphFade(path${anyT})${isTs ? ": void" : ""} {`,
    `${indent}  var fade = path && path.__folioSmMorphFade; if (!fade) return;`,
    `${indent}  if (fade.clone && fade.clone.parentNode) fade.clone.parentNode.removeChild(fade.clone);`,
    `${indent}  if (path.style) path.style.opacity = fade.originalOpacity == null ? "" : fade.originalOpacity;`,
    `${indent}  delete path.__folioSmMorphFade;`,
    `${indent}}`,
    `${indent}var smMorphCloneSequence = 0;`,
    `${indent}function restoreSmMorphLayerStackAux(el${anyT})${isTs ? ": void" : ""} {`,
    `${indent}  if (!el || typeof el.querySelectorAll !== "function") return;`,
    `${indent}  var bases = getSmMorphPaths(el);`,
    `${indent}  for (var i = 0; i < bases.length; i++) {`,
    `${indent}    var base = bases[i], original = base && base.__folioSmMorphStackOriginal;`,
    `${indent}    if (!original) continue;`,
    `${indent}    if (original.d == null) base.removeAttribute("d"); else base.setAttribute("d", original.d);`,
    `${indent}    if (original.fillRule == null) base.removeAttribute("fill-rule"); else base.setAttribute("fill-rule", original.fillRule);`,
    `${indent}    if (base.style) base.style.opacity = original.styleOpacity == null ? "" : original.styleOpacity;`,
    `${indent}    delete base.__folioSmMorphStackOriginal; delete base.__folioSmMorphStackState;`,
    `${indent}  }`,
    `${indent}  var clips = el.querySelectorAll("[data-folio-morph-clip]");`,
    `${indent}  for (var ci = 0; ci < clips.length; ci++) {`,
    `${indent}    var clip = clips[ci], originalClip = clip && clip.__folioSmMorphStackOriginal;`,
    `${indent}    if (!originalClip) continue;`,
    `${indent}    var clipPaths = clip.querySelectorAll("path");`,
    `${indent}    for (var cp = 0; cp < clipPaths.length; cp++) {`,
    `${indent}      var clipPath = clipPaths[cp], saved = originalClip.paths[cp];`,
    `${indent}      if (!saved) continue;`,
    `${indent}      if (saved.d == null) clipPath.removeAttribute("d"); else clipPath.setAttribute("d", saved.d);`,
    `${indent}      if (saved.rule == null) clipPath.removeAttribute("clip-rule"); else clipPath.setAttribute("clip-rule", saved.rule);`,
    `${indent}    }`,
    `${indent}    delete clip.__folioSmMorphStackOriginal;`,
    `${indent}  }`,
    `${indent}  var trims = el.querySelectorAll("[data-folio-trim-contour]");`,
    `${indent}  for (var ti = 0; ti < trims.length; ti++) {`,
    `${indent}    var trim = trims[ti], originalTrim = trim && trim.__folioSmMorphStackOriginal;`,
    `${indent}    if (!originalTrim) continue;`,
    `${indent}    if (originalTrim.d == null) trim.removeAttribute("d"); else trim.setAttribute("d", originalTrim.d);`,
    `${indent}    if (trim.style) trim.style.opacity = originalTrim.styleOpacity == null ? "" : originalTrim.styleOpacity;`,
    `${indent}    delete trim.__folioSmMorphStackOriginal; delete trim.__folioSmMorphStackState;`,
    `${indent}  }`,
    `${indent}  var media = el.querySelectorAll("[clip-path]");`,
    `${indent}  for (var mi = 0; mi < media.length; mi++) {`,
    `${indent}    var mediaNode = media[mi], mediaOriginal = mediaNode && mediaNode.__folioSmMorphStackOriginal;`,
    `${indent}    if (mediaOriginal && mediaNode.style) mediaNode.style.opacity = mediaOriginal.styleOpacity == null ? "" : mediaOriginal.styleOpacity;`,
    `${indent}    if (mediaNode) { delete mediaNode.__folioSmMorphStackOriginal; delete mediaNode.__folioSmMorphStackState; }`,
    `${indent}  }`,
    `${indent}  var clones = el.querySelectorAll("[data-folio-sm-morph-stack-clone]");`,
    `${indent}  for (var ri = clones.length - 1; ri >= 0; ri--) if (clones[ri].parentNode) clones[ri].parentNode.removeChild(clones[ri]);`,
    `${indent}  if (el.__folioSmMorphStackClipMap) delete el.__folioSmMorphStackClipMap;`,
    `${indent}}`,
    `${indent}function applySmMorphLayerStackToElement(el${anyT}, stack${anyT}, fallbackEvenOdd${boolT})${boolT} {`,
    `${indent}  if (!el || !el.__folioSmMorphStackClipMap) restoreSmMorphAuxCrossFades(el);`,
    `${indent}  if (!el || !stack || !Array.isArray(stack.layers)) return false;`,
    `${indent}  var layers${isTs ? ": any[]" : ""} = stack.layers.filter(function (item${anyT}) { return item && typeof item.d === "string" && Number.isFinite(item.weight) && item.weight > 1e-8; });`,
    `${indent}  if (!layers.length) return false;`,
    `${indent}  if (layers.length === 1) return applySmMorphToElement(el, layers[0].d, layers[0].evenOdd === true, layers[0].roundedD, layers[0].cornerRadii, layers[0].pointTypes);`,
    `${indent}  var paths = getSmMorphPaths(el);`,
    `${indent}  if (!paths.length) return false;`,
    `${indent}  var clipMap = Object.create(null), clips = el.querySelectorAll("[data-folio-morph-clip]");`,
    `${indent}  for (var ci = 0; ci < clips.length; ci++) {`,
    `${indent}    var clip = clips[ci], clipId = clip && clip.getAttribute("id");`,
    `${indent}    if (!clipId || typeof clip.cloneNode !== "function") continue;`,
    `${indent}    if (!clip.__folioSmMorphStackOriginal) {`,
    `${indent}      var originalPaths = clip.querySelectorAll("path"), originals = [];`,
    `${indent}      for (var op = 0; op < originalPaths.length; op++) originals.push({ d: originalPaths[op].getAttribute("d"), rule: originalPaths[op].getAttribute("clip-rule") });`,
    `${indent}      clip.__folioSmMorphStackOriginal = { paths: originals, clones: [] };`,
    `${indent}    }`,
    `${indent}    var clipState = clip.__folioSmMorphStackOriginal;`,
    `${indent}    clipMap[clipId] = { base: clip, clones: clipState.clones, id: clipId };`,
    `${indent}    while (clipState.clones.length < layers.length - 1) {`,
    `${indent}      var clipClone = clip.cloneNode(true), cloneId = clipId + "--folio-morph-stack-" + (++smMorphCloneSequence);`,
    `${indent}      clipClone.setAttribute("id", cloneId);`,
    `${indent}      clipClone.removeAttribute("data-folio-morph-clip");`,
    `${indent}      clipClone.setAttribute("data-folio-sm-morph-stack-clone", "true");`,
    `${indent}      clipClone.setAttribute("data-folio-morph-fade-clip", "true");`,
    `${indent}      clip.parentNode.appendChild(clipClone);`,
    `${indent}      clipState.clones.push({ node: clipClone, id: cloneId });`,
    `${indent}    }`,
    `${indent}    while (clipState.clones.length > layers.length - 1) {`,
    `${indent}      var removedClip = clipState.clones.pop();`,
    `${indent}      if (removedClip.node && removedClip.node.parentNode) removedClip.node.parentNode.removeChild(removedClip.node);`,
    `${indent}    }`,
    `${indent}    var baseClipPaths = clip.querySelectorAll("path"), firstContours = splitSmMorphContours(layers[0].d);`,
    `${indent}    for (var p = 0; p < baseClipPaths.length; p++) {`,
    `${indent}      baseClipPaths[p].setAttribute("d", firstContours[p] || "M 0 0");`,
    `${indent}      baseClipPaths[p].setAttribute("clip-rule", layers[0].evenOdd || fallbackEvenOdd ? "evenodd" : "nonzero");`,
    `${indent}    }`,
    `${indent}    for (var li = 1; li < layers.length; li++) {`,
    `${indent}      var clonePaths = clipState.clones[li - 1].node.querySelectorAll("path"), cloneContours = splitSmMorphContours(layers[li].d);`,
    `${indent}      for (var cpi = 0; cpi < clonePaths.length; cpi++) {`,
    `${indent}        clonePaths[cpi].setAttribute("d", cloneContours[cpi] || "M 0 0");`,
    `${indent}        clonePaths[cpi].setAttribute("clip-rule", layers[li].evenOdd ? "evenodd" : "nonzero");`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  el.__folioSmMorphStackClipMap = clipMap;`,
    `${indent}  for (var pi = 0; pi < paths.length; pi++) {`,
    `${indent}    var path = paths[pi];`,
    `${indent}    if (!path || typeof path.cloneNode !== "function" || !path.parentNode) continue;`,
    `${indent}    if (!path.__folioSmMorphStackOriginal) path.__folioSmMorphStackOriginal = { d: path.getAttribute("d"), fillRule: path.getAttribute("fill-rule"), opacity: path.getAttribute("opacity"), styleOpacity: path.style ? path.style.opacity : "" };`,
    `${indent}    var pathState = path.__folioSmMorphStackState || (path.__folioSmMorphStackState = { clones: [] });`,
    `${indent}    while (pathState.clones.length < layers.length - 1) {`,
    `${indent}      var pathClone = path.cloneNode(false);`,
    `${indent}      pathClone.removeAttribute("data-folio-morph-path");`,
    `${indent}      pathClone.removeAttribute("data-folio-morph-geometry");`,
    `${indent}      pathClone.setAttribute("data-folio-sm-morph-stack-clone", "true");`,
    `${indent}      pathClone.setAttribute("data-folio-morph-fade", "true");`,
    `${indent}      path.parentNode.insertBefore(pathClone, path.nextSibling || null);`,
    `${indent}      pathState.clones.push(pathClone);`,
    `${indent}    }`,
    `${indent}    while (pathState.clones.length > layers.length - 1) {`,
    `${indent}      var removedPath = pathState.clones.pop();`,
    `${indent}      if (removedPath.parentNode) removedPath.parentNode.removeChild(removedPath);`,
    `${indent}    }`,
    `${indent}    var pathOriginal = path.__folioSmMorphStackOriginal, baseOpacity = parseFloat((pathOriginal && pathOriginal.styleOpacity) || (pathOriginal && pathOriginal.opacity) || "1");`,
    `${indent}    if (!Number.isFinite(baseOpacity)) baseOpacity = 1;`,
    `${indent}    var pathClip = path.getAttribute("clip-path") || "", pathMatch = pathClip.match(/url\\(#([^)]*)\\)/);`,
    `${indent}    for (var layerIndex = 0; layerIndex < layers.length; layerIndex++) {`,
    `${indent}      var targetPath = layerIndex === 0 ? path : pathState.clones[layerIndex - 1];`,
    `${indent}      var rule = layers[layerIndex].evenOdd || fallbackEvenOdd;`,
    `${indent}      var layerData = layers[layerIndex], skinBound = targetPath.getAttribute("data-folio-path-skin-bound") === "true"; targetPath.__folioPathSkinSourceD = layerData.d; targetPath.__folioPathSkinCornerRadii = layerData.cornerRadii; targetPath.__folioPathSkinPointTypes = layerData.pointTypes; targetPath.setAttribute("d", skinBound ? layerData.d : (layerData.roundedD || layerData.d));`,
    `${indent}      if (rule) targetPath.setAttribute("fill-rule", "evenodd"); else targetPath.removeAttribute("fill-rule");`,
    `${indent}      if (targetPath.style) targetPath.style.opacity = String(baseOpacity * layers[layerIndex].weight);`,
    `${indent}      if (pathMatch && clipMap[pathMatch[1]]) targetPath.setAttribute("clip-path", "url(#" + (layerIndex === 0 ? pathMatch[1] : clipMap[pathMatch[1]].clones[layerIndex - 1].id) + ")");`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  var baseTargets = el.querySelectorAll("[clip-path]");`,
    `${indent}  for (var ti = 0; ti < baseTargets.length; ti++) {`,
    `${indent}    var target = baseTargets[ti];`,
    `${indent}    if (!target || target.getAttribute("data-folio-sm-morph-stack-clone") != null || target.getAttribute("data-folio-morph-path") != null || target.getAttribute("data-folio-morph-fade") != null) continue;`,
    `${indent}    var ref = target.getAttribute("clip-path") || "", refMatch = ref.match(/url\\(#([^)]*)\\)/);`,
    `${indent}    if (!refMatch || !clipMap[refMatch[1]]) continue;`,
    `${indent}    if (!target.__folioSmMorphStackOriginal) target.__folioSmMorphStackOriginal = { opacity: target.getAttribute("opacity"), styleOpacity: target.style ? target.style.opacity : "" };`,
    `${indent}    var mediaState = target.__folioSmMorphStackState || (target.__folioSmMorphStackState = { clones: [] });`,
    `${indent}    var attachedMediaClones = [];`,
    `${indent}    for (var am = 0; am < mediaState.clones.length; am++) {`,
    `${indent}      var existingMediaClone = mediaState.clones[am];`,
    `${indent}      if (existingMediaClone && existingMediaClone.parentNode === target.parentNode) attachedMediaClones.push(existingMediaClone);`,
    `${indent}      else if (existingMediaClone && existingMediaClone.parentNode) existingMediaClone.parentNode.removeChild(existingMediaClone);`,
    `${indent}    }`,
    `${indent}    mediaState.clones = attachedMediaClones;`,
    `${indent}    while (mediaState.clones.length < layers.length - 1) {`,
    `${indent}      if (!target.parentNode || typeof target.cloneNode !== "function") break;`,
    `${indent}      var mediaClone = target.cloneNode(true);`,
    `${indent}      mediaClone.setAttribute("data-folio-sm-morph-stack-clone", "true");`,
    `${indent}      mediaClone.setAttribute("data-folio-morph-fade-group", "true");`,
    `${indent}      target.parentNode.insertBefore(mediaClone, target.nextSibling || null);`,
    `${indent}      mediaState.clones.push(mediaClone);`,
    `${indent}    }`,
    `${indent}    while (mediaState.clones.length > layers.length - 1) {`,
    `${indent}      var removedMedia = mediaState.clones.pop();`,
    `${indent}      if (removedMedia && removedMedia.parentNode) removedMedia.parentNode.removeChild(removedMedia);`,
    `${indent}    }`,
    `${indent}    var mediaOriginal = target.__folioSmMorphStackOriginal, mediaOpacity = parseFloat((mediaOriginal && mediaOriginal.styleOpacity) || (mediaOriginal && mediaOriginal.opacity) || "1");`,
    `${indent}    if (!Number.isFinite(mediaOpacity)) mediaOpacity = 1;`,
    `${indent}    for (var mediaIndex = 0; mediaIndex < layers.length; mediaIndex++) {`,
    `${indent}      var mediaNode = mediaIndex === 0 ? target : mediaState.clones[mediaIndex - 1];`,
    `${indent}      if (!mediaNode) continue;`,
    `${indent}      mediaNode.setAttribute("clip-path", "url(#" + (mediaIndex === 0 ? refMatch[1] : clipMap[refMatch[1]].clones[mediaIndex - 1].id) + ")");`,
    `${indent}      if (mediaNode.style) mediaNode.style.opacity = String(mediaOpacity * layers[mediaIndex].weight);`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  syncSmMorphTrimContours(el, layers[0].d);`,
    `${indent}  var trimPaths = el.querySelectorAll("[data-folio-trim-contour]");`,
    `${indent}  for (var tr = 0; tr < trimPaths.length; tr++) {`,
    `${indent}    var trim = trimPaths[tr];`,
    `${indent}    if (!trim || trim.getAttribute("data-folio-sm-morph-stack-clone") != null || typeof trim.cloneNode !== "function") continue;`,
    `${indent}    if (!trim.__folioSmMorphStackOriginal) trim.__folioSmMorphStackOriginal = { d: trim.getAttribute("d"), opacity: trim.getAttribute("opacity"), styleOpacity: trim.style ? trim.style.opacity : "" };`,
    `${indent}    var trimState = trim.__folioSmMorphStackState || (trim.__folioSmMorphStackState = { clones: [] });`,
    `${indent}    while (trimState.clones.length < layers.length - 1) {`,
    `${indent}      var trimClone = trim.cloneNode(false);`,
    `${indent}      trimClone.removeAttribute("data-folio-trim-contour");`,
    `${indent}      trimClone.setAttribute("data-folio-sm-morph-stack-clone", "true");`,
    `${indent}      trimClone.setAttribute("data-folio-morph-fade-trim", "true");`,
    `${indent}      trim.parentNode.insertBefore(trimClone, trim.nextSibling || null);`,
    `${indent}      trimState.clones.push(trimClone);`,
    `${indent}    }`,
    `${indent}    while (trimState.clones.length > layers.length - 1) {`,
    `${indent}      var removedTrim = trimState.clones.pop();`,
    `${indent}      if (removedTrim.parentNode) removedTrim.parentNode.removeChild(removedTrim);`,
    `${indent}    }`,
    `${indent}    var contourIndex = parseInt(trim.getAttribute("data-folio-trim-contour") || "0", 10);`,
    `${indent}    var trimOriginal = trim.__folioSmMorphStackOriginal, trimOpacity = parseFloat((trimOriginal && trimOriginal.styleOpacity) || (trimOriginal && trimOriginal.opacity) || "1");`,
    `${indent}    if (!Number.isFinite(trimOpacity)) trimOpacity = 1;`,
    `${indent}    for (var trimIndex = 0; trimIndex < layers.length; trimIndex++) {`,
    `${indent}      var trimNode = trimIndex === 0 ? trim : trimState.clones[trimIndex - 1];`,
    `${indent}      var contourParts = splitSmMorphContours(layers[trimIndex].d);`,
    `${indent}      trimNode.setAttribute("d", contourParts[contourIndex] || "M 0 0");`,
    `${indent}      if (trimNode.style) trimNode.style.opacity = String(trimOpacity * layers[trimIndex].weight);`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  return true;`,
    `${indent}}`,
    `${indent}function restoreSmMorphAuxCrossFades(el${anyT})${isTs ? ": void" : ""} {`,
    `${indent}  restoreSmMorphLayerStackAux(el);`,
    `${indent}  if (!el || typeof el.querySelectorAll !== "function") return;`,
    `${indent}  var clips = el.querySelectorAll("[data-folio-morph-clip]");`,
    `${indent}  for (var i = 0; i < clips.length; i++) {`,
    `${indent}    var clip = clips[i], state = clip && clip.__folioSmMorphClipFade; if (!state) continue;`,
    `${indent}    for (var p = 0; p < state.pairs.length; p++) { var pair = state.pairs[p]; if (pair.base && pair.base.style) pair.base.style.opacity = pair.originalStyleOpacity == null ? "" : pair.originalStyleOpacity; if (pair.clone && pair.clone.parentNode) pair.clone.parentNode.removeChild(pair.clone); }`,
    `${indent}    if (state.clone && state.clone.parentNode) state.clone.parentNode.removeChild(state.clone);`,
    `${indent}    delete clip.__folioSmMorphClipFade;`,
    `${indent}  }`,
    `${indent}  var trims = el.querySelectorAll("[data-folio-trim-contour]");`,
    `${indent}  for (var t = 0; t < trims.length; t++) { var trim = trims[t], trimState = trim && trim.__folioSmMorphTrimFade; if (!trimState) continue; if (trim.style) trim.style.opacity = trimState.originalOpacity == null ? "" : trimState.originalOpacity; if (trimState.clone && trimState.clone.parentNode) trimState.clone.parentNode.removeChild(trimState.clone); delete trim.__folioSmMorphTrimFade; }`,
    `${indent}  var orphanGroups = el.querySelectorAll("[data-folio-morph-fade-group]"); for (var g = 0; g < orphanGroups.length; g++) if (orphanGroups[g].parentNode) orphanGroups[g].parentNode.removeChild(orphanGroups[g]);`,
    `${indent}  var orphanClips = el.querySelectorAll("[data-folio-morph-fade-clip]"); for (var c = 0; c < orphanClips.length; c++) if (orphanClips[c].parentNode) orphanClips[c].parentNode.removeChild(orphanClips[c]);`,
    `${indent}  var orphanTrims = el.querySelectorAll("[data-folio-morph-fade-trim]"); for (var q = 0; q < orphanTrims.length; q++) if (orphanTrims[q].parentNode) orphanTrims[q].parentNode.removeChild(orphanTrims[q]);`,
    `${indent}}`,
    `${indent}function syncSmMorphClipCrossFade(el${anyT}, fade${anyT}, alpha${numT})${isTs ? ": void" : ""} {`,
    `${indent}  if (!el || typeof el.querySelectorAll !== "function") return;`,
    `${indent}  var clips = el.querySelectorAll("[data-folio-morph-clip]");`,
    `${indent}  for (var i = 0; i < clips.length; i++) {`,
    `${indent}    var clip = clips[i], clipId = clip && clip.getAttribute("id"); if (!clipId || typeof clip.cloneNode !== "function") continue;`,
    `${indent}    var state = clip.__folioSmMorphClipFade;`,
    `${indent}    if (!state) {`,
    `${indent}      var cloneClip = clip.cloneNode(true), cloneId = clipId + "--folio-morph-fade-" + (++smMorphCloneSequence);`,
    `${indent}      cloneClip.setAttribute("id", cloneId); cloneClip.removeAttribute("data-folio-morph-clip"); cloneClip.setAttribute("data-folio-morph-fade-clip", "true");`,
    `${indent}      if (!clip.parentNode || typeof clip.parentNode.appendChild !== "function") continue; clip.parentNode.appendChild(cloneClip);`,
    `${indent}      state = { clone: cloneClip, cloneId: cloneId, pairs: [] }; clip.__folioSmMorphClipFade = state;`,
    `${indent}      var targets = el.querySelectorAll("[clip-path]");`,
    `${indent}      for (var ti = 0; ti < targets.length; ti++) {`,
    `${indent}        var target = targets[ti], ref = target.getAttribute("clip-path") || "";`,
    `${indent}        if (ref.indexOf("url(#" + clipId + ")") < 0 || target.getAttribute("data-folio-morph-path") != null || target.getAttribute("data-folio-morph-fade") != null || (typeof target.querySelector === "function" && target.querySelector("[data-folio-morph-path]"))) continue;`,
    `${indent}        var groupClone = target.cloneNode(true); groupClone.setAttribute("clip-path", "url(#" + cloneId + ")"); groupClone.setAttribute("data-folio-morph-fade-group", "true");`,
    `${indent}        if (!target.parentNode || typeof target.parentNode.insertBefore !== "function") continue; target.parentNode.insertBefore(groupClone, target.nextSibling || null);`,
    `${indent}        var baseOpacity = parseFloat((target.style && target.style.opacity) || target.getAttribute("opacity") || "1"); if (!Number.isFinite(baseOpacity)) baseOpacity = 1;`,
    `${indent}        state.pairs.push({ base: target, clone: groupClone, baseOpacity: baseOpacity, originalStyleOpacity: target.style ? target.style.opacity : "" });`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}    var sourcePaths = clip.querySelectorAll("path"), clonedPaths = state.clone.querySelectorAll("path");`,
    `${indent}    for (var pi = 0; pi < sourcePaths.length; pi++) {`,
    `${indent}      var sourcePath = sourcePaths[pi], clonePath = clonedPaths[pi]; if (!sourcePath || !clonePath) continue;`,
    `${indent}      if (!sourcePath.__folioSmMorphClipOriginal) sourcePath.__folioSmMorphClipOriginal = { d: sourcePath.getAttribute("d"), clipRule: sourcePath.getAttribute("clip-rule") };`,
    `${indent}      sourcePath.setAttribute("d", fade.from); clonePath.setAttribute("d", fade.to);`,
    `${indent}      var fromRule = fade.fromEvenOdd ? "evenodd" : (sourcePath.__folioSmMorphClipOriginal.clipRule || "nonzero");`,
    `${indent}      var toRule = fade.toEvenOdd ? "evenodd" : (sourcePath.__folioSmMorphClipOriginal.clipRule || "nonzero");`,
    `${indent}      sourcePath.setAttribute("clip-rule", fromRule); clonePath.setAttribute("clip-rule", toRule);`,
    `${indent}    }`,
    `${indent}    var morphClones = el.querySelectorAll("[data-folio-morph-fade]");`,
    `${indent}    for (var fi = 0; fi < morphClones.length; fi++) { var morphClone = morphClones[fi], morphRef = morphClone.getAttribute("clip-path") || ""; if (morphRef.indexOf("url(#" + clipId + ")") >= 0) morphClone.setAttribute("clip-path", "url(#" + state.cloneId + ")"); }`,
    `${indent}    for (var gi = 0; gi < state.pairs.length; gi++) { var pair = state.pairs[gi]; if (pair.base && pair.base.style) pair.base.style.opacity = String(pair.baseOpacity * (1 - alpha)); if (pair.clone && pair.clone.style) pair.clone.style.opacity = String(pair.baseOpacity * alpha); }`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function syncSmMorphTrimCrossFade(el${anyT}, fade${anyT}, alpha${numT})${isTs ? ": void" : ""} {`,
    `${indent}  if (!el || typeof el.querySelectorAll !== "function") return;`,
    `${indent}  var fromContours = splitSmMorphContours(fade.from), toContours = splitSmMorphContours(fade.to);`,
    `${indent}  syncSmMorphTrimContours(el, fade.from);`,
    `${indent}  var found = el.querySelectorAll("[data-folio-trim-contour]"), paths = []; for (var i = 0; i < found.length; i++) paths.push(found[i]);`,
    `${indent}  var required = Math.max(fromContours.length, toContours.length);`,
    `${indent}  if (paths.length && paths.length < required) { var template = paths[0], parent = template.parentNode; if (parent && typeof parent.appendChild === "function" && typeof template.cloneNode === "function") { for (var add = paths.length; add < required; add++) { var generated = template.cloneNode(false); generated.setAttribute("data-folio-trim-contour", String(add)); generated.setAttribute("data-folio-morph-trim-generated", "true"); parent.appendChild(generated); paths.push(generated); } } }`,
    `${indent}  for (var j = 0; j < paths.length; j++) {`,
    `${indent}    var path = paths[j]; if (!path || typeof path.setAttribute !== "function" || typeof path.cloneNode !== "function") continue;`,
    `${indent}    var state = path.__folioSmMorphTrimFade;`,
    `${indent}    if (!state) { var clone = path.cloneNode(false); clone.removeAttribute("data-folio-trim-contour"); clone.removeAttribute("data-folio-morph-path"); clone.removeAttribute("data-folio-morph-trim-generated"); clone.setAttribute("data-folio-morph-fade-trim", "true"); if (!path.parentNode || typeof path.parentNode.insertBefore !== "function") continue; path.parentNode.insertBefore(clone, path.nextSibling || null); state = { clone: clone, originalOpacity: path.style ? path.style.opacity : "" }; path.__folioSmMorphTrimFade = state; }`,
    `${indent}    path.setAttribute("d", fromContours[j] || "M 0 0"); state.clone.setAttribute("d", toContours[j] || "M 0 0");`,
    `${indent}    if (path.style) path.style.opacity = String(1 - alpha); if (state.clone.style) state.clone.style.opacity = String(alpha);`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function syncSmMorphClipPaths(el${anyT}, d${strT}, evenOdd${boolT})${isTs ? ": void" : ""} {`,
    `${indent}  if (!el || typeof el.querySelectorAll !== "function") return;`,
    `${indent}  var clips = el.querySelectorAll("[data-folio-morph-clip] path");`,
    `${indent}  for (var i = 0; i < clips.length; i++) {`,
    `${indent}    var path = clips[i]; if (!path || typeof path.setAttribute !== "function" || typeof path.getAttribute !== "function") continue;`,
    `${indent}    if (!path.__folioSmMorphClipOriginal) path.__folioSmMorphClipOriginal = { d: path.getAttribute("d"), clipRule: path.getAttribute("clip-rule") };`,
    `${indent}    path.setAttribute("d", d);`,
    `${indent}    if (evenOdd) path.setAttribute("clip-rule", "evenodd"); else if (path.__folioSmMorphClipOriginal.clipRule == null) path.removeAttribute("clip-rule"); else path.setAttribute("clip-rule", path.__folioSmMorphClipOriginal.clipRule);`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function syncSmMorphTrimContours(el${anyT}, d${strT})${isTs ? ": void" : ""} {`,
    `${indent}  if (!el || typeof el.querySelectorAll !== "function") return;`,
    `${indent}  var found = el.querySelectorAll("[data-folio-trim-contour]"), paths = [], contours = splitSmMorphContours(d);`,
    `${indent}  for (var i = 0; i < found.length; i++) paths.push(found[i]);`,
    `${indent}  if (paths.length && paths.length < contours.length) {`,
    `${indent}    var template = paths[0], parent = template.parentNode;`,
    `${indent}    if (parent && typeof parent.appendChild === "function" && typeof template.cloneNode === "function") {`,
    `${indent}      for (var add = paths.length; add < contours.length; add++) {`,
    `${indent}        var generated = template.cloneNode(false);`,
    `${indent}        generated.setAttribute("data-folio-trim-contour", String(add));`,
    `${indent}        generated.setAttribute("data-folio-morph-trim-generated", "true");`,
    `${indent}        parent.appendChild(generated); paths.push(generated);`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  for (var j = 0; j < paths.length; j++) {`,
    `${indent}    var path = paths[j]; if (!path || typeof path.setAttribute !== "function" || typeof path.getAttribute !== "function") continue;`,
    `${indent}    if (!path.__folioSmMorphTrimOriginal) path.__folioSmMorphTrimOriginal = { d: path.getAttribute("d") };`,
    `${indent}    if (j < contours.length) path.setAttribute("d", contours[j]); else path.setAttribute("d", "M 0 0");`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function restoreSmMorphOnElement(el${anyT})${isTs ? ": void" : ""} {`,
    `${indent}  restoreSmMorphAuxCrossFades(el);`,
    `${indent}  var paths = getSmMorphPaths(el);`,
    `${indent}  for (var i = 0; i < paths.length; i++) {`,
    `${indent}    var path = paths[i], original = path && path.__folioSmMorphOriginal; removeSmMorphFade(path);`,
    `${indent}    if (!original || typeof path.setAttribute !== "function" || typeof path.removeAttribute !== "function") continue;`,
    `${indent}    if (original.d == null) path.removeAttribute("d"); else path.setAttribute("d", original.d);`,
    `${indent}    if (original.fillRule == null) path.removeAttribute("fill-rule"); else path.setAttribute("fill-rule", original.fillRule);`,
    `${indent}    if (path.style) path.style.opacity = original.styleOpacity == null ? "" : original.styleOpacity; delete path.__folioPathSkinSourceD; delete path.__folioPathSkinCornerRadii; delete path.__folioPathSkinPointTypes;`,
    `${indent}    delete path.__folioSmMorphOriginal;`,
    `${indent}  }`,
    `${indent}  if (el && typeof el.querySelectorAll === "function") {`,
    `${indent}    var trimPaths = el.querySelectorAll("[data-folio-trim-contour]");`,
    `${indent}    for (var ti = 0; ti < trimPaths.length; ti++) { var tp = trimPaths[ti], to = tp && tp.__folioSmMorphTrimOriginal; if (tp && tp.getAttribute("data-folio-morph-trim-generated") === "true") { if (tp.parentNode) tp.parentNode.removeChild(tp); continue; } if (to) { if (to.d == null) tp.removeAttribute("d"); else tp.setAttribute("d", to.d); delete tp.__folioSmMorphTrimOriginal; } }`,
    `${indent}    var clipPaths = el.querySelectorAll("[data-folio-morph-clip] path");`,
    `${indent}    for (var ci = 0; ci < clipPaths.length; ci++) { var cp = clipPaths[ci], co = cp && cp.__folioSmMorphClipOriginal; if (co) { if (co.d == null) cp.removeAttribute("d"); else cp.setAttribute("d", co.d); if (co.clipRule == null) cp.removeAttribute("clip-rule"); else cp.setAttribute("clip-rule", co.clipRule); delete cp.__folioSmMorphClipOriginal; } }`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function applySmMorphCrossFadeToElement(el${anyT}, fade${anyT}, evenOdd${boolT})${boolT} {`,
    `${indent}  restoreSmMorphLayerStackAux(el);`,
    `${indent}  var paths = getSmMorphPaths(el); if (!paths.length) return false;`,
    `${indent}  var alpha = Math.max(0, Math.min(1, fade.alpha));`,
    `${indent}  for (var i = 0; i < paths.length; i++) {`,
    `${indent}    var path = paths[i]; if (!path || typeof path.setAttribute !== "function" || typeof path.getAttribute !== "function") continue;`,
    `${indent}    if (!path.__folioSmMorphOriginal) path.__folioSmMorphOriginal = { d: path.getAttribute("d"), fillRule: path.getAttribute("fill-rule"), styleOpacity: path.style ? path.style.opacity : "" };`,
    `${indent}    var state = path.__folioSmMorphFade;`,
    `${indent}    if (!state) {`,
    `${indent}      var clone = typeof path.cloneNode === "function" ? path.cloneNode(false) : null;`,
    `${indent}      if (!clone || !path.parentNode || typeof path.parentNode.insertBefore !== "function") { var skinBound = path.getAttribute("data-folio-path-skin-bound") === "true", chooseFrom = alpha < 0.5; path.__folioPathSkinSourceD = chooseFrom ? fade.from : fade.to; path.__folioPathSkinCornerRadii = chooseFrom ? fade.fromCornerRadii : fade.toCornerRadii; path.__folioPathSkinPointTypes = chooseFrom ? fade.fromPointTypes : fade.toPointTypes; path.setAttribute("d", skinBound ? path.__folioPathSkinSourceD : (chooseFrom ? (fade.fromRounded || fade.from) : (fade.toRounded || fade.to))); continue; }`,
    `${indent}      clone.removeAttribute("data-folio-morph-path"); clone.setAttribute("data-folio-morph-fade", "true");`,
    `${indent}      path.parentNode.insertBefore(clone, path.nextSibling || null);`,
    `${indent}      state = { clone: clone, originalOpacity: path.style ? path.style.opacity : "" }; path.__folioSmMorphFade = state;`,
    `${indent}    }`,
    `${indent}    var skinBound = path.getAttribute("data-folio-path-skin-bound") === "true", fromDisplayD = skinBound ? fade.from : (fade.fromRounded || fade.from), toDisplayD = skinBound ? fade.to : (fade.toRounded || fade.to);`,
    `${indent}    path.__folioPathSkinSourceD = fade.from; state.clone.__folioPathSkinSourceD = fade.to; path.__folioPathSkinCornerRadii = fade.fromCornerRadii; state.clone.__folioPathSkinCornerRadii = fade.toCornerRadii; path.__folioPathSkinPointTypes = fade.fromPointTypes; state.clone.__folioPathSkinPointTypes = fade.toPointTypes; path.setAttribute("d", fromDisplayD); state.clone.setAttribute("d", toDisplayD);`,
    `${indent}    if (path.style) path.style.opacity = String(1 - alpha);`,
    `${indent}    if (state.clone.style) state.clone.style.opacity = String(alpha);`,
    `${indent}    var original = path.__folioSmMorphOriginal;`,
    `${indent}    var fromEvenOdd = typeof fade.fromEvenOdd === "boolean" ? fade.fromEvenOdd : evenOdd;`,
    `${indent}    var toEvenOdd = typeof fade.toEvenOdd === "boolean" ? fade.toEvenOdd : evenOdd;`,
    `${indent}    if (fromEvenOdd) path.setAttribute("fill-rule", "evenodd"); else if (original.fillRule == null) path.removeAttribute("fill-rule"); else path.setAttribute("fill-rule", original.fillRule);`,
    `${indent}    if (toEvenOdd) state.clone.setAttribute("fill-rule", "evenodd"); else if (original.fillRule == null) state.clone.removeAttribute("fill-rule"); else state.clone.setAttribute("fill-rule", original.fillRule);`,
    `${indent}  }`,
    `${indent}  syncSmMorphClipCrossFade(el, fade, alpha);`,
    `${indent}  syncSmMorphTrimCrossFade(el, fade, alpha);`,
    `${indent}  return true;`,
    `${indent}}`,
    `${indent}function applySmMorphRoundedCrossFadeToElement(el${anyT}, fade${anyT}, evenOdd${boolT})${boolT} {`,
    `${indent}  var paths = getSmMorphPaths(el); if (!paths.length) return false;`,
    `${indent}  var alpha = Math.max(0, Math.min(1, fade.alpha));`,
    `${indent}  for (var i = 0; i < paths.length; i++) {`,
    `${indent}    var path = paths[i]; if (!path || path.getAttribute("data-folio-path-skin-bound") === "true" || typeof path.setAttribute !== "function" || typeof path.getAttribute !== "function") continue;`,
    `${indent}    if (!path.__folioSmMorphOriginal) path.__folioSmMorphOriginal = { d: path.getAttribute("d"), fillRule: path.getAttribute("fill-rule"), styleOpacity: path.style ? path.style.opacity : "" };`,
    `${indent}    var state = path.__folioSmMorphFade;`,
    `${indent}    if (!state) {`,
    `${indent}      var clone = typeof path.cloneNode === "function" ? path.cloneNode(false) : null;`,
    `${indent}      if (!clone || !path.parentNode || typeof path.parentNode.insertBefore !== "function") { path.setAttribute("d", alpha < 0.5 ? (fade.from || "") : (fade.to || "")); continue; }`,
    `${indent}      clone.removeAttribute("data-folio-morph-path"); clone.setAttribute("data-folio-morph-fade", "true");`,
    `${indent}      path.parentNode.insertBefore(clone, path.nextSibling || null);`,
    `${indent}      state = { clone: clone, originalOpacity: path.style ? path.style.opacity : "" }; path.__folioSmMorphFade = state;`,
    `${indent}    }`,
    `${indent}    path.setAttribute("d", typeof fade.from === "string" ? fade.from : "");`,
    `${indent}    state.clone.setAttribute("d", typeof fade.to === "string" ? fade.to : "");`,
    `${indent}    if (path.style) path.style.opacity = String(1 - alpha);`,
    `${indent}    if (state.clone.style) state.clone.style.opacity = String(alpha);`,
    `${indent}    var original = path.__folioSmMorphOriginal;`,
    `${indent}    var fromEvenOdd = typeof fade.fromEvenOdd === "boolean" ? fade.fromEvenOdd : evenOdd;`,
    `${indent}    var toEvenOdd = typeof fade.toEvenOdd === "boolean" ? fade.toEvenOdd : evenOdd;`,
    `${indent}    if (fromEvenOdd) path.setAttribute("fill-rule", "evenodd"); else if (original.fillRule == null) path.removeAttribute("fill-rule"); else path.setAttribute("fill-rule", original.fillRule);`,
    `${indent}    if (toEvenOdd) state.clone.setAttribute("fill-rule", "evenodd"); else if (original.fillRule == null) state.clone.removeAttribute("fill-rule"); else state.clone.setAttribute("fill-rule", original.fillRule);`,
    `${indent}  }`,
    `${indent}  syncSmMorphClipCrossFade(el, fade, alpha);`,
    `${indent}  syncSmMorphTrimCrossFade(el, fade, alpha);`,
    `${indent}  return true;`,
    `${indent}}`,
    `${indent}function applySmMorphToElement(el${anyT}, d${strT}, evenOdd${boolT}, roundedD${anyT}, cornerRadii${anyT}, pointTypes${anyT})${boolT} {`,
    `${indent}  restoreSmMorphLayerStackAux(el); restoreSmMorphAuxCrossFades(el);`,
    `${indent}  var paths = getSmMorphPaths(el); if (!paths.length) return false;`,
    `${indent}  var roundedCrossFade = roundedD && typeof roundedD === "object" && roundedD.__folioMorphCrossFade === true ? roundedD : null;`,
    `${indent}  if (roundedCrossFade) applySmMorphRoundedCrossFadeToElement(el, roundedCrossFade, evenOdd);`,
    `${indent}  for (var i = 0; i < paths.length; i++) {`,
    `${indent}    var path = paths[i]; if (!path || typeof path.setAttribute !== "function" || typeof path.getAttribute !== "function" || typeof path.removeAttribute !== "function") continue;`,
    `${indent}    if (!path.__folioSmMorphOriginal) path.__folioSmMorphOriginal = { d: path.getAttribute("d"), fillRule: path.getAttribute("fill-rule"), styleOpacity: path.style ? path.style.opacity : "" };`,
    `${indent}    var original = path.__folioSmMorphOriginal, pathSkinBound = path.getAttribute("data-folio-path-skin-bound") === "true";`,
    `${indent}    if (!roundedCrossFade || pathSkinBound) removeSmMorphFade(path);`,
    `${indent}    path.__folioPathSkinSourceD = d; if (Array.isArray(cornerRadii)) path.__folioPathSkinCornerRadii = cornerRadii; else delete path.__folioPathSkinCornerRadii; if (Array.isArray(pointTypes)) path.__folioPathSkinPointTypes = pointTypes; else delete path.__folioPathSkinPointTypes;`,
    `${indent}    if (roundedCrossFade && !pathSkinBound) continue;`,
    `${indent}    path.setAttribute("d", pathSkinBound ? d : (typeof roundedD === "string" ? roundedD : d));`,
    `${indent}    if (evenOdd) path.setAttribute("fill-rule", "evenodd");`,
    `${indent}    else if (original.fillRule == null) path.removeAttribute("fill-rule"); else path.setAttribute("fill-rule", original.fillRule);`,
    `${indent}  }`,
    `${indent}  if (roundedCrossFade) {`,
    `${indent}    return true;`,
    `${indent}  }`,
    `${indent}  var displayD = paths[0] && paths[0].getAttribute("data-folio-path-skin-bound") === "true" ? d : (typeof roundedD === "string" ? roundedD : d);`,
    `${indent}  syncSmMorphClipPaths(el, displayD, evenOdd); syncSmMorphTrimContours(el, displayD);`,
    `${indent}  return true;`,
    `${indent}}`,
    `${indent}function sampleClipPose(machine${anyT}, clipId${anyT}, timeMs${numT}, loop${boolT})${anyT} {`,
    `${indent}  ${v} out${anyT} = Object.create(null);`,
    `${indent}  if (!clipId) return out;`,
    `${indent}  ${v} clip = machine.clips[clipId];`,
    `${indent}  if (!clip || (!clip.tracks.length && !(clip.motionPaths && clip.motionPaths.length) && !(clip.morphTracks && clip.morphTracks.length))) return out;`,
    `${indent}  ${v} dur = clip.durationMs || 1;`,
    `${indent}  if (clip.scrollDriven) { ${v} scrollTime = scrollDrivenClipTimes[clip.scrollEventId || clip.id]; timeMs = typeof scrollTime === "number" && Number.isFinite(scrollTime) ? scrollTime : 0; loop = false; }`,
    `${indent}  ${v} sampleT = loop ? ((timeMs % dur) + dur) % dur : Math.max(0, Math.min(dur, timeMs));`,
    `${indent}  for (${l} i = 0; i < clip.tracks.length; i++) {`,
    `${indent}    ${v} tr = clip.tracks[i];`,
    `${indent}    ${v} val = evalTrack(tr, sampleT);`,
    `${indent}    if (val === undefined) continue;`,
    `${indent}    if (!out[tr.nodeId]) out[tr.nodeId] = Object.create(null);`,
    `${indent}    out[tr.nodeId][tr.property] = val;`,
    `${indent}    if (tr.property === "trimStart" || tr.property === "trimEnd" || tr.property === "trimOffset") out[tr.nodeId].__trimMode = tr.trimMode || "simultaneous";`,
    `${indent}  }`,
    `${indent}  for (${l} mri = 0; mri < (clip.morphTracks || []).length; mri++) {`,
    `${indent}    ${v} mt = clip.morphTracks[mri], sampledMorph = evalSmMorphTrack(mt, sampleT);`,
    `${indent}    if (!sampledMorph) continue;`,
    `${indent}    ${v} morphPose = out[mt.nodeId] || (out[mt.nodeId] = Object.create(null));`,
    `${indent}    morphPose.pathMorph = sampledMorph.d; morphPose.pathMorphRounded = sampledMorph.roundedD; morphPose.pathMorphCornerRadii = sampledMorph.cornerRadii; morphPose.pathMorphPointTypes = sampledMorph.pointTypes; morphPose.pathMorphEvenOdd = sampledMorph.evenOdd;`,
    `${indent}  }`,
    `${indent}  for (${l} mi = 0; mi < (clip.motionPaths || []).length; mi++) {`,
    `${indent}    ${v} mp = clip.motionPaths[mi], base = machine.baseNodes[mp.nodeId];`,
    `${indent}    if (!base) continue;`,
    `${indent}    ${v} targetPose = out[mp.nodeId] || (out[mp.nodeId] = Object.create(null));`,
    `${indent}    ${v} progressValue = typeof targetPose.motionPathProgress === "number" ? targetPose.motionPathProgress : (sampleT / dur) * 100;`,
    `${indent}    ${v} startValue = typeof targetPose.motionPathStart === "number" ? targetPose.motionPathStart : mp.startPct;`,
    `${indent}    ${v} endValue = typeof targetPose.motionPathEnd === "number" ? targetPose.motionPathEnd : mp.endPct;`,
    `${indent}    ${v} offsetValue = typeof targetPose.motionPathOffset === "number" ? targetPose.motionPathOffset : mp.offsetPx;`,
    `${indent}    ${v} effectiveMp = startValue === mp.startPct && endValue === mp.endPct && offsetValue === mp.offsetPx ? mp : Object.assign({}, mp, { startPct: startValue, endPct: endValue, offsetPx: offsetValue });`,
    `${indent}    ${v} sampledPath = evaluateSmMotionPath(effectiveMp, progressValue, sampleT, mp);`,
    `${indent}    delete targetPose.motionPathProgress; delete targetPose.motionPathStart; delete targetPose.motionPathEnd; delete targetPose.motionPathOffset;`,
    `${indent}    if (!sampledPath) continue;`,
    `${indent}    ${v} targetWidth = typeof targetPose.width === "number" ? targetPose.width : base.width;`,
    `${indent}    ${v} targetHeight = typeof targetPose.height === "number" ? targetPose.height : base.height;`,
    `${indent}    targetPose.x = sampledPath.x - targetWidth / 2;`,
    `${indent}    targetPose.y = sampledPath.y - targetHeight / 2;`,
    `${indent}    if (mp.autoOrient) {`,
    `${indent}      ${v} rotationDelta = typeof targetPose.rotation === "number" ? targetPose.rotation - base.rotation : 0;`,
    `${indent}      targetPose.rotation = sampledPath.tangentAngleDeg + (mp.orientOffsetDeg || 0) + rotationDelta;`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  return out;`,
    `${indent}}`,
    `${indent}function sampleClipBonePoses(machine${anyT}, clipId${anyT}, timeMs${numT}, loop${boolT})${anyT} {`,
    `${indent}  ${v} out${anyT} = Object.create(null);`,
    `${indent}  if (!clipId) return out;`,
    `${indent}  ${v} clip = machine.clips[clipId];`,
    `${indent}  if (!clip || !clip.boneTracks || !clip.boneTracks.length) return out;`,
    `${indent}  ${v} dur = clip.durationMs || 1;`,
    `${indent}  ${v} sampleT = loop ? ((timeMs % dur) + dur) % dur : Math.max(0, Math.min(dur, timeMs));`,
    `${indent}  return sampleBoneTracksIntoMap(clip.boneTracks, sampleT, out);`,
    `${indent}}`,
    `${indent}function stateDuration(state${anyT}, machine${anyT})${numT} {`,
    `${indent}  if (!state) return 0;`,
    `${indent}  if (!state.blend1D && !state.blend2D) {`,
    `${indent}    ${v} clip = state.clipId ? machine.clips[state.clipId] : null;`,
    `${indent}    return clip ? Math.max(1, clip.durationMs || 1) : 0;`,
    `${indent}  }`,
    `${indent}  ${v} entries = state.blend1D ? state.blend1D.entries : state.blend2D.entries;`,
    `${indent}  ${l} maxDuration = 0;`,
    `${indent}  for (${l} i = 0; i < entries.length; i++) {`,
    `${indent}    ${v} clip = machine.clips[entries[i].clipId];`,
    `${indent}    if (clip) maxDuration = Math.max(maxDuration, clip.durationMs || 1);`,
    `${indent}  }`,
    `${indent}  return maxDuration;`,
    `${indent}}`,
    `${indent}function getStateScrollClockTime(state${anyT}, machine${anyT})${anyT} {`,
    `${indent}  if (!state) return null;`,
    `${indent}  ${v} clipIds = [];`,
    `${indent}  if (state.clipId) clipIds.push(state.clipId);`,
    `${indent}  ${v} entries = state.blend1D ? state.blend1D.entries : (state.blend2D ? state.blend2D.entries : []);`,
    `${indent}  for (${l} i = 0; i < entries.length; i++) clipIds.push(entries[i].clipId);`,
    `${indent}  for (${l} ci = 0; ci < clipIds.length; ci++) {`,
    `${indent}    ${v} clip = machine.clips[clipIds[ci]];`,
    `${indent}    if (!clip || !clip.scrollDriven) continue;`,
    `${indent}    ${v} eventId = clip.scrollEventId || clip.id;`,
    `${indent}    ${v} rawTime = scrollDrivenClipTimes[eventId];`,
    `${indent}    return typeof rawTime === "number" && Number.isFinite(rawTime) ? Math.max(0, Math.min(clip.durationMs, rawTime)) : 0;`,
    `${indent}  }`,
    `${indent}  return null;`,
    `${indent}}`,
    `${indent}function resolveStateMachineLoop(state${anyT}, machine${anyT})${boolT} {`,
    `${indent}  if (!state) return false;`,
    `${indent}  if (state.playbackMode === "loop") return true;`,
    `${indent}  if (state.playbackMode === "once" || state.playbackMode === "hold") return false;`,
    `${indent}  if (!state.blend1D && !state.blend2D) return resolveStateLoop(state, state.clipId ? machine.clips[state.clipId] : null);`,
    `${indent}  ${v} entries = state.blend1D ? state.blend1D.entries : state.blend2D.entries;`,
    `${indent}  if (!entries.length) return false;`,
    `${indent}  for (${l} i = 0; i < entries.length; i++) {`,
    `${indent}    ${v} clip = machine.clips[entries[i].clipId];`,
    `${indent}    if (!clip || !clip.loop) return false;`,
    `${indent}  }`,
    `${indent}  return true;`,
    `${indent}}`,
    `${indent}function resolveBlendPair(state${anyT}, machine${anyT}, params${anyT})${anyT} {`,
    `${indent}  if (!state || !state.blend1D || !state.blend1D.entries.length) return null;`,
    `${indent}  ${v} entries = state.blend1D.entries;`,
    `${indent}  ${v} raw = params[state.blend1D.parameterId];`,
    `${indent}  ${l} parameter = null;`,
    `${indent}  for (${l} pi = 0; pi < machine.parameters.length; pi++) { if (machine.parameters[pi].id === state.blend1D.parameterId) { parameter = machine.parameters[pi]; break; } }`,
    `${indent}  ${v} value = typeof raw === "number" && Number.isFinite(raw) ? raw : (parameter && typeof parameter.defaultValue === "number" ? parameter.defaultValue : entries[0].threshold);`,
    `${indent}  if (value <= entries[0].threshold) return { a: entries[0], b: entries[0], alpha: 0 };`,
    `${indent}  ${v} last = entries[entries.length - 1];`,
    `${indent}  if (value >= last.threshold) return { a: last, b: last, alpha: 0 };`,
    `${indent}  for (${l} i = 0; i < entries.length - 1; i++) {`,
    `${indent}    ${v} a = entries[i], b = entries[i + 1];`,
    `${indent}    if (value >= a.threshold && value <= b.threshold) return { a: a, b: b, alpha: (value - a.threshold) / (b.threshold - a.threshold) };`,
    `${indent}  }`,
    `${indent}  return { a: last, b: last, alpha: 0 };`,
    `${indent}}`,
    `${indent}function resolveBlend2DWeights(state${anyT}, machine${anyT}, params${anyT})${anyT} {`,
    `${indent}  if (!state || !state.blend2D || !state.blend2D.entries.length) return [];`,
    `${indent}  ${v} blend = state.blend2D, entries = blend.entries;`,
    `${indent}  ${l} px${isTs ? ": Record<string, unknown> | null" : ""} = null, py${isTs ? ": Record<string, unknown> | null" : ""} = null;`,
    `${indent}  for (${l} i = 0; i < machine.parameters.length; i++) {`,
    `${indent}    if (machine.parameters[i].id === blend.parameterXId) px = machine.parameters[i];`,
    `${indent}    if (machine.parameters[i].id === blend.parameterYId) py = machine.parameters[i];`,
    `${indent}  }`,
    `${indent}  ${l} minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;`,
    `${indent}  for (${l} i = 0; i < entries.length; i++) { minX = Math.min(minX, entries[i].x); maxX = Math.max(maxX, entries[i].x); minY = Math.min(minY, entries[i].y); maxY = Math.max(maxY, entries[i].y); }`,
    `${indent}  ${v} rangeX = px && typeof px.min === "number" && typeof px.max === "number" && px.max > px.min ? px.max - px.min : Math.max(1, maxX - minX);`,
    `${indent}  ${v} rangeY = py && typeof py.min === "number" && typeof py.max === "number" && py.max > py.min ? py.max - py.min : Math.max(1, maxY - minY);`,
    `${indent}  ${v} qx = typeof params[blend.parameterXId] === "number" && Number.isFinite(params[blend.parameterXId]) ? params[blend.parameterXId] : (px && typeof px.defaultValue === "number" ? px.defaultValue : entries[0].x);`,
    `${indent}  ${v} qy = typeof params[blend.parameterYId] === "number" && Number.isFinite(params[blend.parameterYId]) ? params[blend.parameterYId] : (py && typeof py.defaultValue === "number" ? py.defaultValue : entries[0].y);`,
    `${indent}  ${l} raw${isTs ? ": number[]" : ""} = [], total = 0;`,
    `${indent}  for (${l} i = 0; i < entries.length; i++) {`,
    `${indent}    ${v} dx = (qx - entries[i].x) / rangeX, dy = (qy - entries[i].y) / rangeY;`,
    `${indent}    ${v} d2 = dx * dx + dy * dy;`,
    `${indent}    if (d2 <= 1e-12) return [{ entry: entries[i], weight: 1 }];`,
    `${indent}    ${v} weight = 1 / Math.max(1e-12, d2); raw.push(weight); total += weight;`,
    `${indent}  }`,
    `${indent}  if (!Number.isFinite(total) || total <= 0) { ${v} equal = 1 / entries.length; return entries.map(function (entry${isTs ? ": any" : ""}) { return { entry: entry, weight: equal }; }); }`,
    `${indent}  return entries.map(function (entry${isTs ? ": any" : ""}, index${isTs ? ": number" : ""}) { return { entry: entry, weight: raw[index] / total }; });`,
    `${indent}}`,
    `${indent}function resolveBlendSampleTime(state${anyT}, machine${anyT}, timeMs${numT}, loop${boolT})${numT} {`,
    `${indent}  ${v} duration = stateDuration(state, machine);`,
    `${indent}  if (duration <= 0) return 0;`,
    `${indent}  ${v} sampleTime = loop ? ((timeMs % duration) + duration) % duration : Math.max(0, Math.min(duration, timeMs));`,
    `${indent}  return sampleTime / duration;`,
    `${indent}}`,
    `${indent}function sampleStateVisualPose(machine${anyT}, state${anyT}, timeMs${numT}, loop${boolT}, params${anyT})${anyT} {`,
    `${indent}  if (!state) return Object.create(null);`,
    `${indent}  if (state.blend2D) {`,
    `${indent}    ${v} weighted = resolveBlend2DWeights(state, machine, params);`,
    `${indent}    if (!weighted.length) return Object.create(null);`,
    `${indent}    ${v} progress2D = resolveBlendSampleTime(state, machine, timeMs, loop);`,
    `${indent}    ${l} combined2D${isTs ? ": any" : ""} = null, totalWeight2D = 0;`,
    `${indent}    for (${l} wi = 0; wi < weighted.length; wi++) {`,
    `${indent}      ${v} item = weighted[wi], clip = machine.clips[item.entry.clipId];`,
    `${indent}      if (!clip) continue;`,
    `${indent}      ${v} sampled = sampleClipPose(machine, item.entry.clipId, progress2D * clip.durationMs, loop);`,
    `${indent}      if (!combined2D) { combined2D = sampled; totalWeight2D = item.weight; }`,
    `${indent}      else { combined2D = blendPoses(machine, combined2D, sampled, item.weight / (totalWeight2D + item.weight)); totalWeight2D += item.weight; }`,
    `${indent}    }`,
    `${indent}    return combined2D || Object.create(null);`,
    `${indent}  }`,
    `${indent}  if (!state.blend1D) {`,
    `${indent}    ${v} clip = state.clipId ? machine.clips[state.clipId] : null;`,
    `${indent}    return sampleClipPose(machine, state.clipId, timeMs, resolveStateLoop(state, clip));`,
    `${indent}  }`,
    `${indent}  ${v} pair = resolveBlendPair(state, machine, params);`,
    `${indent}  if (!pair) return Object.create(null);`,
    `${indent}  ${v} progress = resolveBlendSampleTime(state, machine, timeMs, loop);`,
    `${indent}  ${v} clipA = machine.clips[pair.a.clipId], clipB = machine.clips[pair.b.clipId];`,
    `${indent}  ${v} poseA = sampleClipPose(machine, pair.a.clipId, progress * (clipA ? clipA.durationMs : 0), loop);`,
    `${indent}  if (pair.a.id === pair.b.id || !clipB) return poseA;`,
    `${indent}  ${v} poseB = sampleClipPose(machine, pair.b.clipId, progress * clipB.durationMs, loop);`,
    `${indent}  return blendPoses(machine, poseA, poseB, pair.alpha);`,
    `${indent}}`,
    `${indent}function sampleStateBonePoses(machine${anyT}, state${anyT}, timeMs${numT}, loop${boolT}, params${anyT})${anyT} {`,
    `${indent}  ${v} empty = Object.create(null);`,
    `${indent}  if (!state) return empty;`,
    `${indent}  if (state.blend2D) {`,
    `${indent}    ${v} weighted = resolveBlend2DWeights(state, machine, params);`,
    `${indent}    if (!weighted.length) return empty;`,
    `${indent}    ${v} progress2D = resolveBlendSampleTime(state, machine, timeMs, loop);`,
    `${indent}    ${l} combined2D${isTs ? ": any" : ""} = null, totalWeight2D = 0;`,
    `${indent}    for (${l} wi = 0; wi < weighted.length; wi++) {`,
    `${indent}      ${v} item = weighted[wi], clip = machine.clips[item.entry.clipId];`,
    `${indent}      if (!clip) continue;`,
    `${indent}      ${v} sampled = sampleClipBonePoses(machine, item.entry.clipId, progress2D * clip.durationMs, loop);`,
    `${indent}      if (!combined2D) { combined2D = sampled; totalWeight2D = item.weight; }`,
    `${indent}      else { combined2D = blendRigPosesPreFk(combined2D, sampled, item.weight / (totalWeight2D + item.weight)); totalWeight2D += item.weight; }`,
    `${indent}    }`,
    `${indent}    return combined2D || empty;`,
    `${indent}  }`,
    `${indent}  if (!state.blend1D) {`,
    `${indent}    ${v} clip = state.clipId ? machine.clips[state.clipId] : null;`,
    `${indent}    return sampleClipBonePoses(machine, state.clipId, timeMs, resolveStateLoop(state, clip));`,
    `${indent}  }`,
    `${indent}  ${v} pair = resolveBlendPair(state, machine, params);`,
    `${indent}  if (!pair) return empty;`,
    `${indent}  ${v} progress = resolveBlendSampleTime(state, machine, timeMs, loop);`,
    `${indent}  ${v} clipA = machine.clips[pair.a.clipId], clipB = machine.clips[pair.b.clipId];`,
    `${indent}  ${v} posesA = sampleClipBonePoses(machine, pair.a.clipId, progress * (clipA ? clipA.durationMs : 0), loop);`,
    `${indent}  if (pair.a.id === pair.b.id || !clipB) return posesA;`,
    `${indent}  ${v} posesB = sampleClipBonePoses(machine, pair.b.clipId, progress * clipB.durationMs, loop);`,
    `${indent}  return blendRigPosesPreFk(posesA, posesB, pair.alpha);`,
    `${indent}}`,
    `${indent}function getRestPropValue(base${anyT}, prop${strT})${anyT} {`,
    `${indent}  if (!base) return undefined;`,
    `${indent}  if (prop === "x") return base.x;`,
    `${indent}  if (prop === "y") return base.y;`,
    `${indent}  if (prop === "width") return base.width;`,
    `${indent}  if (prop === "height") return base.height;`,
    `${indent}  if (prop === "rotation") return base.rotation;`,
    `${indent}  if (prop === "scale") return 1;`,
    `${indent}  if (prop === "opacity") return base.opacity;`,
    `${indent}  if (prop === "radius") return base.radius != null ? base.radius : 0;`,
    `${indent}  if (prop === "pathMorphEvenOdd") return base.morphEvenOdd === true;`,
    `${indent}  if (prop === "fill") return base.fill != null ? base.fill : "transparent";`,
    `${indent}  if (prop === "stroke") return base.stroke != null ? base.stroke : "transparent";`,
    `${indent}  if (prop === "strokeWidth") return base.strokeWidth != null ? base.strokeWidth : 0;`,
    `${indent}  if (prop === "trimStart") return base.trimStart != null ? base.trimStart : 0;`,
    `${indent}  if (prop === "trimEnd") return base.trimEnd != null ? base.trimEnd : 100;`,
    `${indent}  if (prop === "trimOffset") return base.trimOffset != null ? base.trimOffset : 0;`,
    `${indent}  if (prop === "__trimMode") return base.trimMode || "simultaneous";`,
    `${indent}  if (prop === "shadowOffsetX") return base.shadowOffsetX != null ? base.shadowOffsetX : 0;`,
    `${indent}  if (prop === "shadowOffsetY") return base.shadowOffsetY != null ? base.shadowOffsetY : 0;`,
    `${indent}  if (prop === "shadowBlur") return base.shadowBlur != null ? base.shadowBlur : 0;`,
    `${indent}  if (prop === "shadowSpread") return base.shadowSpread != null ? base.shadowSpread : 0;`,
    `${indent}  if (prop === "shadowOpacity") return base.shadowOpacity != null ? base.shadowOpacity : 0;`,
    `${indent}  if (prop === "layerBlur") return base.layerBlur != null ? base.layerBlur : 0;`,
    `${indent}  if (prop === "backdropBlur") return base.backdropBlur != null ? base.backdropBlur : 0;`,
    `${indent}  if (prop === "grayscale") return base.grayscale != null ? base.grayscale : 0;`,
    `${indent}  if (prop === "brightness") return base.brightness != null ? base.brightness : 100;`,
    `${indent}  if (prop === "contrast") return base.contrast != null ? base.contrast : 100;`,
    `${indent}  if (prop === "saturate") return base.saturate != null ? base.saturate : 100;`,
    `${indent}  return undefined;`,
    `${indent}}`,
    `${indent}function blendPoses(machine${anyT}, poseA${anyT}, poseB${anyT}, alpha${numT})${anyT} {`,
    `${indent}  ${v} out${anyT} = Object.create(null);`,
    `${indent}  ${v} nodeIds${anyT} = Object.create(null);`,
    `${indent}  for (${v} kA in poseA) nodeIds[kA] = true;`,
    `${indent}  for (${v} kB in poseB) nodeIds[kB] = true;`,
    `${indent}  for (${v} nid in nodeIds) {`,
    `${indent}    ${v} base = machine.baseNodes[nid];`,
    `${indent}    ${v} pA = poseA[nid] || null;`,
    `${indent}    ${v} pB = poseB[nid] || null;`,
    `${indent}    ${v} props${anyT} = Object.create(null);`,
    `${indent}    if (pA) for (${v} pk in pA) props[pk] = true;`,
    `${indent}    if (pB) for (${v} pk2 in pB) props[pk2] = true;`,
    `${indent}    out[nid] = Object.create(null);`,
    `${indent}    for (${v} prop in props) {`,
    `${indent}      ${l} va = pA && pA[prop] !== undefined ? pA[prop] : getRestPropValue(base, prop);`,
    `${indent}      ${l} vb = pB && pB[prop] !== undefined ? pB[prop] : getRestPropValue(base, prop);`,
    `${indent}      if (prop === "pathMorphRounded" || prop === "pathMorphCornerRadii" || prop === "pathMorphPointTypes") continue;`,
    `${indent}      if (prop === "pathMorph") {`,
    `${indent}        ${l} morphA = typeof va === "string" || (va && typeof va === "object" && (va.__folioMorphCrossFade || va.__folioMorphLayerStack)) ? va : getSmBaseMorphPath(nid);`,
    `${indent}        ${l} morphB = typeof vb === "string" || (vb && typeof vb === "object" && (vb.__folioMorphCrossFade || vb.__folioMorphLayerStack)) ? vb : getSmBaseMorphPath(nid);`,
    `${indent}        var morphAReady = typeof morphA === "string" || (morphA && typeof morphA === "object" && (morphA.__folioMorphCrossFade || morphA.__folioMorphLayerStack));`,
    `${indent}        var morphBReady = typeof morphB === "string" || (morphB && typeof morphB === "object" && (morphB.__folioMorphCrossFade || morphB.__folioMorphLayerStack));`,
    `${indent}        if (morphAReady && morphBReady) {`,
    `${indent}          ${l} roundedA = pA && pA.pathMorphRounded !== undefined ? pA.pathMorphRounded : morphA;`,
    `${indent}          ${l} roundedB = pB && pB.pathMorphRounded !== undefined ? pB.pathMorphRounded : morphB;`,
    `${indent}          var radiiA = pA && Array.isArray(pA.pathMorphCornerRadii) ? pA.pathMorphCornerRadii : null, radiiB = pB && Array.isArray(pB.pathMorphCornerRadii) ? pB.pathMorphCornerRadii : null;`,
    `${indent}          var typesA = pA && Array.isArray(pA.pathMorphPointTypes) ? pA.pathMorphPointTypes : null, typesB = pB && Array.isArray(pB.pathMorphPointTypes) ? pB.pathMorphPointTypes : null;`,
    `${indent}          ${l} morphBlend = blendSmMorphPathD(morphA, morphB, alpha, { roundedD: roundedA, cornerRadii: radiiA, pointTypes: typesA }, { roundedD: roundedB, cornerRadii: radiiB, pointTypes: typesB });`,
    `${indent}          ${l} roundedBlend = blendSmMorphPathD(roundedA, roundedB, alpha);`,
    `${indent}          if (roundedBlend !== undefined) out[nid].pathMorphRounded = roundedBlend;`,
    `${indent}          if (radiiA || radiiB) { var radiusCount = Math.max(radiiA ? radiiA.length : 0, radiiB ? radiiB.length : 0), blendedRadii = []; for (var ri = 0; ri < radiusCount; ri++) { var ra = radiiA && typeof radiiA[ri] === "number" ? radiiA[ri] : 0, rb = radiiB && typeof radiiB[ri] === "number" ? radiiB[ri] : 0; blendedRadii[ri] = ra + (rb - ra) * alpha; } out[nid].pathMorphCornerRadii = blendedRadii; }`,
    `${indent}          if (typesA || typesB) out[nid].pathMorphPointTypes = alpha < 0.5 ? (typesA || typesB) : (typesB || typesA);`,
    `${indent}          if (morphBlend && typeof morphBlend === "object" && morphBlend.__folioMorphCrossFade === true) {`,
    `${indent}            morphBlend.fromEvenOdd = pA && pA.pathMorphEvenOdd !== undefined ? pA.pathMorphEvenOdd === true : Boolean(base && base.morphEvenOdd);`,
    `${indent}            morphBlend.fromRounded = roundedA; morphBlend.toRounded = roundedB; morphBlend.fromCornerRadii = radiiA; morphBlend.toCornerRadii = radiiB; morphBlend.fromPointTypes = typesA; morphBlend.toPointTypes = typesB;`,
    `${indent}            morphBlend.toEvenOdd = pB && pB.pathMorphEvenOdd !== undefined ? pB.pathMorphEvenOdd === true : Boolean(base && base.morphEvenOdd);`,
    `${indent}          } else if (morphBlend && morphBlend.__folioMorphLayerStack && morphBlend.layers) {`,
    `${indent}            var fromRule = pA && pA.pathMorphEvenOdd !== undefined ? pA.pathMorphEvenOdd === true : Boolean(base && base.morphEvenOdd);`,
    `${indent}            var toRule = pB && pB.pathMorphEvenOdd !== undefined ? pB.pathMorphEvenOdd === true : Boolean(base && base.morphEvenOdd);`,
    `${indent}            for (var mli = 0; mli < morphBlend.layers.length; mli++) if (typeof morphBlend.layers[mli].evenOdd !== "boolean" || morphBlend.layers[mli].weight > 0) morphBlend.layers[mli].evenOdd = mli < (morphBlend.fromLayerCount || 0) ? fromRule : toRule;`,
    `${indent}          }`,
    `${indent}          out[nid][prop] = morphBlend;`,
    `${indent}        } else if (typeof morphB === "string") out[nid][prop] = morphB;`,
    `${indent}        else if (typeof morphA === "string") out[nid][prop] = morphA;`,
    `${indent}        continue;`,
    `${indent}      }`,

    `${indent}      if (va === undefined) { out[nid][prop] = vb; continue; }`,
    `${indent}      if (vb === undefined) { out[nid][prop] = va; continue; }`,
    `${indent}      if (prop === "__trimMode" || prop === "pathMorphEvenOdd") { out[nid][prop] = alpha < 0.5 ? va : vb; continue; }`,
    `${indent}      if (typeof va === "number" && typeof vb === "number") {`,
    `${indent}        out[nid][prop] = va + (vb - va) * alpha;`,
    `${indent}      } else {`,
    `${indent}        out[nid][prop] = lerpColor(va, vb, alpha);`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  return out;`,
    `${indent}}`,
    `${indent}function evalCondition(cond${anyT}, inst${anyT}, firedSet${anyT})${boolT} {`,
    `${indent}  ${v} p = inst.paramsById[cond.parameterId];`,
    `${indent}  if (!p) return false;`,
    `${indent}  if (p.type === "trigger") return cond.op === "fired" && Boolean(firedSet[p.id]);`,
    `${indent}  ${v} cur = inst.params[p.id];`,
    `${indent}  if (p.type === "boolean") {`,
    `${indent}    if (cond.op === "isTrue") return cur === true;`,
    `${indent}    if (cond.op === "isFalse") return cur === false;`,
    `${indent}    return false;`,
    `${indent}  }`,
    `${indent}  ${v} num = typeof cur === "number" ? cur : 0;`,
    `${indent}  ${v} target = typeof cond.value === "number" ? cond.value : 0;`,
    `${indent}  if (cond.op === "eq") return Math.abs(num - target) <= EPS;`,
    `${indent}  if (cond.op === "neq") return Math.abs(num - target) > EPS;`,
    `${indent}  if (cond.op === "gt") return num > target + EPS;`,
    `${indent}  if (cond.op === "gte") return num >= target - EPS;`,
    `${indent}  if (cond.op === "lt") return num < target - EPS;`,
    `${indent}  if (cond.op === "lte") return num <= target + EPS;`,
    `${indent}  return false;`,
    `${indent}}`,
    `${indent}function createMachineInstance(m${anyT})${anyT} {`,
    `${indent}  ${v} params${anyT} = Object.create(null);`,
    `${indent}  ${v} paramsById${anyT} = Object.create(null);`,
    `${indent}  ${v} paramsByName${anyT} = Object.create(null);`,
    `${indent}  for (${l} i = 0; i < m.parameters.length; i++) {`,
    `${indent}    ${v} p = m.parameters[i];`,
    `${indent}    paramsById[p.id] = p;`,
    `${indent}    paramsByName[p.name] = p;`,
    `${indent}    paramsByName[p.name.toLowerCase()] = p;`,
    `${indent}    if (p.type === "boolean") params[p.id] = Boolean(p.defaultValue);`,
    `${indent}    else if (p.type === "number") params[p.id] = typeof p.defaultValue === "number" ? p.defaultValue : 0;`,
    `${indent}  }`,
    `${indent}  ${v} statesById${anyT} = Object.create(null);`,
    `${indent}  for (${l} j = 0; j < m.states.length; j++) statesById[m.states[j].id] = m.states[j];`,
    `${indent}  ${v} sortedTransitions = m.transitions.map(function (tr${anyT}, idx${numT}) { return { tr: tr, idx: idx }; }).sort(function (a${anyT}, b${anyT}) {`,
    `${indent}    if (b.tr.priority !== a.tr.priority) return b.tr.priority - a.tr.priority;`,
    `${indent}    return a.idx - b.idx;`,
    `${indent}  });`,
    `${indent}  ${v} hasSecondaryMotion = (m.rigs || []).some(function (rig) { return (rig.bones || []).some(function (bone) { return (bone.capabilityFlags & ${CAP_ELASTIC_SPRING}) !== 0 && (bone.jointCode === ${JOINT_HINGE} || bone.jointCode === ${JOINT_FREE}); }); });`,
    `${indent}  return {`,
    `${indent}    machine: m,`,
    `${indent}    params: params,`,
    `${indent}    paramsById: paramsById,`,
    `${indent}    paramsByName: paramsByName,`,
    `${indent}    statesById: statesById,`,
    `${indent}    sortedTransitions: sortedTransitions,`,
    `${indent}    activeStateId: m.defaultStateId,`,
    `${indent}    activeStateTimeMs: 0,`,
    `${indent}    exited: false,`,
    `${indent}    exitHeldPose: null,`,
    `${indent}    exitHeldBonePoses: null,`,
    `${indent}    activeTransition: null,`,
    `${indent}    layerWeight: resolveMachineLayerWeightTarget(m, params),`,
    `${indent}    layerWeightTarget: resolveMachineLayerWeightTarget(m, params),`,
    `${indent}    layerWeightTransition: null,`,
    `${indent}    pendingTriggers: []${isTs ? ' as string[]' : ''},`,
    `${indent}    dirty: true,`,
    `${indent}    layerAppliedNodeIds: Object.create(null),`,
    `${indent}    appliedNodeIds: Object.create(null),`,
    `${indent}    characterPhysics: createCharacterPhysicsRuntime(m),`,
    `${indent}    hasSecondaryMotion: hasSecondaryMotion,`,
    `${indent}    secondaryMotionState: hasSecondaryMotion ? rigSecondaryMotionKernel.createState() : null`,
    `${indent}  };`,
    `${indent}}`,
    `${indent}function resolveInstanceBlendMode(inst${anyT})${strT} {`,
    `${indent}  ${v} layerMode = inst.machine.layer && inst.machine.layer.blendMode;`,
    `${indent}  if (layerMode === "override" || layerMode === "additive") return layerMode;`,
    `${indent}  ${v} stateId = inst.activeTransition ? inst.activeTransition.toStateId : inst.activeStateId;`,
    `${indent}  ${v} state = stateId ? inst.statesById[stateId] : null;`,
    `${indent}  return state && state.blendMode === "additive" ? "additive" : "override";`,
    `${indent}}`,
    `${indent}function resolveMachineLayerWeightTarget(machine${anyT}, params${anyT})${numT} {`,
    `${indent}  ${v} layer = machine.layer;`,
    `${indent}  ${v} baseWeight = Math.max(0, Math.min(1, layer && typeof layer.weight === "number" ? layer.weight : 1));`,
    `${indent}  ${v} parameterId = layer && layer.weightParameterId;`,
    `${indent}  if (!parameterId) return baseWeight;`,
    `${indent}  ${v} parameter = machine.parameters.filter(function (item${anyT}) { return item.id === parameterId; })[0];`,
    `${indent}  if (!parameter) return baseWeight;`,
    `${indent}  ${v} rawValue = params[parameterId];`,
    `${indent}  if (parameter.type === "boolean") return baseWeight * (rawValue === true ? 1 : 0);`,
    `${indent}  if (parameter.type !== "number") return baseWeight;`,
    `${indent}  ${l} numericValue = typeof rawValue === "number" && Number.isFinite(rawValue) ? rawValue : parameter.defaultValue;`,
    `${indent}  if (typeof numericValue !== "number" || !Number.isFinite(numericValue)) return baseWeight;`,
    `${indent}  ${v} min = typeof parameter.min === "number" ? parameter.min : 0;`,
    `${indent}  ${v} max = typeof parameter.max === "number" ? parameter.max : 1;`,
    `${indent}  ${v} normalized = max > min ? (numericValue - min) / (max - min) : (numericValue >= max ? 1 : 0);`,
    `${indent}  return baseWeight * Math.max(0, Math.min(1, normalized));`,
    `${indent}}`,
    `${indent}function stepInstanceLayerWeight(inst${anyT}, dtMs${numT})${boolT} {`,
    `${indent}  ${v} layer = inst.machine.layer;`,
    `${indent}  ${v} target = resolveMachineLayerWeightTarget(inst.machine, inst.params);`,
    `${indent}  ${v} before = inst.layerWeight;`,
    `${indent}  ${v} duration = layer && layer.weightParameterId ? Math.max(0, Math.min(10000, typeof layer.weightTransitionMs === "number" ? layer.weightTransitionMs : 180)) : 0;`,
    `${indent}  if (duration <= 0 || Math.abs(target - inst.layerWeight) < 1e-6) {`,
    `${indent}    inst.layerWeight = target; inst.layerWeightTarget = target; inst.layerWeightTransition = null;`,
    `${indent}    return Math.abs(before - target) > 1e-6;`,
    `${indent}  }`,
    `${indent}  ${l} active = inst.layerWeightTransition;`,
    `${indent}  ${v} bezier = layer && layer.weightEasingBezier ? layer.weightEasingBezier : [0.42, 0, 0.58, 1];`,
    `${indent}  if (!active || Math.abs(inst.layerWeightTarget - target) > 1e-6 || active.durationMs !== duration) {`,
    `${indent}    inst.layerWeightTarget = target;`,
    `${indent}    active = { fromWeight: inst.layerWeight, toWeight: target, elapsedMs: 0, durationMs: duration };`,
    `${indent}    inst.layerWeightTransition = active;`,
    `${indent}  }`,
    `${indent}  ${v} elapsed = Math.min(duration, active.elapsedMs + dtMs);`,
    `${indent}  ${v} progress = solveBezier(bezier, duration > 0 ? elapsed / duration : 1);`,
    `${indent}  inst.layerWeight = Math.max(0, Math.min(1, active.fromWeight + (active.toWeight - active.fromWeight) * progress));`,
    `${indent}  if (elapsed >= duration) { inst.layerWeight = target; inst.layerWeightTransition = null; }`,
    `${indent}  else inst.layerWeightTransition = { fromWeight: active.fromWeight, toWeight: target, elapsedMs: elapsed, durationMs: duration };`,
    `${indent}  return Math.abs(before - inst.layerWeight) > 1e-6;`,
    `${indent}}`,
    `${indent}function resolveInstanceLayerWeight(inst${anyT})${numT} {`,
    `${indent}  return typeof inst.layerWeight === "number" ? Math.max(0, Math.min(1, inst.layerWeight)) : resolveMachineLayerWeightTarget(inst.machine, inst.params);`,
    `${indent}}`,
    `${indent}function convertPoseToAdditiveDelta(machine${anyT}, pose${anyT})${anyT} {`,
    `${indent}  ${v} out${anyT} = Object.create(null);`,
    `${indent}  ${v} numericProps = ["x","y","width","height","rotation","opacity","scale","radius","strokeWidth","trimStart","trimEnd","trimOffset","shadowOffsetX","shadowOffsetY","shadowBlur","shadowSpread","shadowOpacity","layerBlur","backdropBlur","brightness","contrast","saturate","grayscale"];`,
    `${indent}  for (${l} nid in pose) {`,
    `${indent}    ${v} source = pose[nid];`,
    `${indent}    if (!source) continue;`,
    `${indent}    if (source.__isRigPose) {`,
    `${indent}      ${v} rigBase = machine.baseNodes[nid];`,
    `${indent}      ${v} rigDelta = Object.assign(Object.create(null), source);`,
    `${indent}      for (${l} ri = 0; ri < numericProps.length; ri++) {`,
    `${indent}        ${v} rigProp = numericProps[ri];`,
    `${indent}        ${v} rigValue = source[rigProp];`,
    `${indent}        if (typeof rigValue !== "number" || !Number.isFinite(rigValue)) continue;`,
    `${indent}        ${v} rigBaseValue = getRestPropValue(rigBase, rigProp);`,
    `${indent}        if (typeof rigBaseValue === "number" && Number.isFinite(rigBaseValue)) rigDelta[rigProp] = rigValue - rigBaseValue;`,
    `${indent}      }`,
    `${indent}      out[nid] = rigDelta;`,
    `${indent}      continue;`,
    `${indent}    }`,
    `${indent}    ${v} base = machine.baseNodes[nid];`,
    `${indent}    ${v} target${anyT} = Object.create(null);`,
    `${indent}    for (${l} i = 0; i < numericProps.length; i++) {`,
    `${indent}      ${v} prop = numericProps[i];`,
    `${indent}      ${v} value = source[prop];`,
    `${indent}      if (typeof value !== "number" || !Number.isFinite(value)) continue;`,
    `${indent}      if (prop === "scale") { target[prop] = value; continue; }`,
    `${indent}      ${v} baseValue = getRestPropValue(base, prop);`,
    `${indent}      if (typeof baseValue === "number" && Number.isFinite(baseValue)) target[prop] = value - baseValue;`,
    `${indent}    }`,
    `${indent}    if (source.__trimMode !== undefined) target.__trimMode = source.__trimMode;`,
    `${indent}    if (source.pathMorph !== undefined) { var morphBase = getSmBaseMorphPath(nid), morphLayers${isTs ? ": any[]" : ""} = []; if (typeof morphBase === "string") collectSmMorphBlendLayers(source.pathMorph, 1, source.pathMorphEvenOdd === true, morphLayers); if (morphLayers.length) target.pathMorph = { __folioMorphAdditive: true, base: morphBase, layers: morphLayers, evenOdd: source.pathMorphEvenOdd === true }; }`,
    `${indent}    if (Object.keys(target).length) out[nid] = target;`,
    `${indent}  }`,
    `${indent}  return out;`,
    `${indent}}`,
    `${indent}function evaluateInstanceVisualPose(inst${anyT})${anyT} {`,
    `${indent}  ${v} m = inst.machine;`,
    `${indent}  if (inst.exited) {`,
    `${indent}    if (m.exitBehavior === "hold-last-pose" && inst.exitHeldPose) return inst.exitHeldPose;`,
    `${indent}    return Object.create(null);`,
    `${indent}  }`,
    `${indent}  if (inst.activeTransition) {`,
    `${indent}    ${v} tr = inst.activeTransition;`,
    `${indent}    ${v} fromSt = inst.statesById[tr.fromStateId];`,
    `${indent}    ${v} toSt = inst.statesById[tr.toStateId];`,
    `${indent}    ${v} poseA = tr.fromFrozenPose || (fromSt ? sampleStateVisualPose(m, fromSt, tr.fromTimeMs, tr.fromLoop, inst.params) : sampleClipPose(m, tr.fromClipId, tr.fromTimeMs, tr.fromLoop));`,
    `${indent}    ${v} isExit = tr.toStateId === EXIT_ID;`,
    `${indent}    ${v} poseB = isExit
    ${indent}      ? (m.exitBehavior === "reset-to-rest" ? Object.create(null) : poseA)
    ${indent}      : (toSt ? sampleStateVisualPose(m, toSt, tr.toTimeMs, tr.toLoop, inst.params) : Object.create(null));`,
    `${indent}    ${v} rawT = tr.durationMs > 0 ? Math.max(0, Math.min(1, tr.elapsedMs / tr.durationMs)) : 1;`,
    `${indent}    ${v} alpha = solveBezier(tr.bezier, rawT);`,
    `${indent}    return blendPoses(m, poseA, poseB, alpha);`,
    `${indent}  }`,
    `${indent}  ${v} st = inst.statesById[inst.activeStateId];`,
    `${indent}  return sampleStateVisualPose(m, st, inst.activeStateTimeMs, resolveStateMachineLoop(st, m), inst.params);`,
    `${indent}}`,
    `${indent}function evaluateInstanceBonePoses(inst${anyT})${anyT} {`,
    `${indent}  ${v} m = inst.machine;`,
    `${indent}  if (!m.rigs || !m.rigs.length) return null;`,
    `${indent}  if (inst.exited) {`,
    `${indent}    if (m.exitBehavior === "hold-last-pose" && inst.exitHeldBonePoses) return inst.exitHeldBonePoses;`,
    `${indent}    return null;`,
    `${indent}  }`,
    `${indent}  if (inst.activeTransition) {`,
    `${indent}    ${v} tr = inst.activeTransition;`,
    `${indent}    ${v} fromSt = inst.statesById[tr.fromStateId];`,
    `${indent}    ${v} toSt = inst.statesById[tr.toStateId];`,
    `${indent}    ${v} boneA = tr.fromFrozenBonePoses || (fromSt ? sampleStateBonePoses(m, fromSt, tr.fromTimeMs, tr.fromLoop, inst.params) : sampleClipBonePoses(m, tr.fromClipId, tr.fromTimeMs, tr.fromLoop));`,
    `${indent}    ${v} isExit = tr.toStateId === EXIT_ID;`,
    `${indent}    ${v} boneB = isExit
    ${indent}      ? (m.exitBehavior === "reset-to-rest" ? Object.create(null) : boneA)
    ${indent}      : (toSt ? sampleStateBonePoses(m, toSt, tr.toTimeMs, tr.toLoop, inst.params) : Object.create(null));`,
    `${indent}    ${v} rawT = tr.durationMs > 0 ? Math.max(0, Math.min(1, tr.elapsedMs / tr.durationMs)) : 1;`,
    `${indent}    ${v} alpha = solveBezier(tr.bezier, rawT);`,
    `${indent}    return blendRigPosesPreFk(boneA, boneB, alpha);`,
    `${indent}  }`,
    `${indent}  ${v} st = inst.statesById[inst.activeStateId];`,
    `${indent}  return sampleStateBonePoses(m, st, inst.activeStateTimeMs, resolveStateMachineLoop(st, m), inst.params);`,
    `${indent}}`,
    `${indent}function evaluateInstancePose(inst${anyT}, deltaMs${numT})${anyT} {`,
    `${indent}  ${v} m = inst.machine;`,
    `${indent}  inst.lastRigSkinFrames = [];`,
    `${indent}  inst.lastRigBonePoses = null;`,
    `${indent}  if (inst.exited && m.exitBehavior !== "hold-last-pose") {`,
    `${indent}    return Object.create(null);`,
    `${indent}  }`,
    `${indent}  ${v} visual = evaluateInstanceVisualPose(inst);`,
    `${indent}  if (!m.rigs || !m.rigs.length) return resolveInstanceBlendMode(inst) === "additive" ? convertPoseToAdditiveDelta(m, visual) : visual;`,
    `${indent}  ${v} out${anyT} = Object.create(null);`,
    `${indent}  for (${v} vNid in visual) {`,
    `${indent}    out[vNid] = Object.assign(Object.create(null), visual[vNid]);`,
    `${indent}  }`,
    `${indent}  ${v} sampledBonePoses = evaluateInstanceBonePoses(inst);`,
    `${indent}  if (sampledBonePoses || (m.ikConstraints && m.ikConstraints.length) || (m.followConstraints && m.followConstraints.length) || (m.aimConstraints && m.aimConstraints.length) || inst.characterPhysics || inst.hasSecondaryMotion) {`,
    `${indent}    ${l} bonePoses = sampledBonePoses || Object.create(null);`,
    `${indent}    if (inst.hasSecondaryMotion) {`,
    `${indent}      ${v} secondaryResult = rigSecondaryMotionKernel.step(inst.secondaryMotionState, m.rigs, bonePoses, deltaMs);`,
    `${indent}      inst.secondaryMotionState = secondaryResult.state;`,
    `${indent}      bonePoses = secondaryResult.posesByRigId;`,
    `${indent}    }`,
    `${indent}    // Match the editor evaluator: secondary motion feeds the final rig constraints.`,
    `${indent}    ${v} constrainedBonePoses = applyMachineRigConstraints(inst, bonePoses);`,
    `${indent}    bonePoses = constrainedBonePoses;`,
    `${indent}    inst.lastRigBonePoses = bonePoses;`,
    `${indent}    for (${l} ri = 0; ri < m.rigs.length; ri++) {`,
    `${indent}      ${v} rig = m.rigs[ri];`,
    `${indent}      ${v} rigOut${anyT} = Object.create(null);`,
    `${indent}      ${v} rigFrame = evaluateCompiledRigFk(rig, bonePoses[rig.id], rigOut);`,
    `${indent}      if (rigFrame && rig.pathSkinBindings && rig.pathSkinBindings.length) inst.lastRigSkinFrames.push({ rig: rig, frame: rigFrame });`,
    `${indent}      ${v} mask = m.layer && m.layer.boneMask ? m.layer.boneMask[rig.id] : null;`,
    `${indent}      if (m.layer && m.layer.boneMask) {`,
    `${indent}        if (!Array.isArray(mask)) continue;`,
    `${indent}        ${v} allowed = Object.create(null);`,
    `${indent}        for (${l} mi = 0; mi < mask.length; mi++) allowed[mask[mi]] = true;`,
    `${indent}        for (${l} bi = 0; bi < rig.bindings.length; bi++) {`,
    `${indent}          ${v} binding = rig.bindings[bi];`,
    `${indent}          ${v} boundBone = rig.bones[binding.boneIndex];`,
    `${indent}          if (boundBone && allowed[boundBone.id] && rigOut[binding.targetNodeId]) out[binding.targetNodeId] = rigOut[binding.targetNodeId];`,
    `${indent}        }`,
    `${indent}      } else {`,
    `${indent}        for (${l} rigNodeId in rigOut) out[rigNodeId] = rigOut[rigNodeId];`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  return resolveInstanceBlendMode(inst) === "additive" ? convertPoseToAdditiveDelta(m, out) : out;`,
    `${indent}}`,
    `${indent}function pickMatchingTransition(inst${anyT}, sourceStateId${strT}, stateTimeMs${numT}, firedSet${anyT}, allowAny${boolT})${anyT} {`,
    `${indent}  ${v} st = inst.statesById[sourceStateId];`,
    `${indent}  ${v} clipDur = stateDuration(st, inst.machine);`,
    `${indent}  for (${l} i = 0; i < inst.sortedTransitions.length; i++) {`,
    `${indent}    ${v} tr = inst.sortedTransitions[i].tr;`,
    `${indent}    ${v} isAny = tr.fromStateId === ANY_ID;`,
    `${indent}    if (isAny) { if (!allowAny || tr.toStateId === sourceStateId || !tr.conditions.length) continue; }`,
    `${indent}    else if (tr.fromStateId !== sourceStateId) continue;`,
    `${indent}    if (tr.toStateId !== EXIT_ID && !inst.statesById[tr.toStateId]) continue;`,
    `${indent}    if (!isAny && tr.hasExitTime) {`,
    `${indent}      if (clipDur > 0 && (stateTimeMs / clipDur) + EPS < tr.exitTimeNormalized) continue;`,
    `${indent}    }`,
    `${indent}    ${l} allOk = true;`,
    `${indent}    for (${l} c = 0; c < tr.conditions.length; c++) {`,
    `${indent}      if (!evalCondition(tr.conditions[c], inst, firedSet)) { allOk = false; break; }`,
    `${indent}    }`,
    `${indent}    if (allOk) return tr;`,
    `${indent}  }`,
    `${indent}  return null;`,
    `${indent}}`,
    `${indent}function stepMachineInstance(inst${anyT}, dtMs${numT})${boolT} {`,
    `${indent}  ${v} m = inst.machine;`,
    `${indent}  ${v} safeDt = Number.isFinite(dtMs) && dtMs >= 0 ? Math.min(dtMs, 100) : 0;`,
    `${indent}  ${v} prevStateId = inst.activeStateId;`,
    `${indent}  ${v} prevTrId = inst.activeTransition ? inst.activeTransition.id : null;`,
    `${indent}  ${v} prevExited = inst.exited;`,
    `${indent}  ${v} layerWeightChanged = stepInstanceLayerWeight(inst, safeDt);`,
    `${indent}  ${v} firedSet${anyT} = Object.create(null);`,
    `${indent}  for (${l} ti = 0; ti < inst.pendingTriggers.length; ti++) firedSet[inst.pendingTriggers[ti]] = true;`,
    `${indent}  inst.pendingTriggers = [];`,
    `${indent}  if (inst.exited) return layerWeightChanged;`,
    `${indent}  if (inst.activeTransition) {`,
    `${indent}    ${v} tr = inst.activeTransition;`,
    `${indent}    ${v} fromSt = inst.statesById[tr.fromStateId];`,
    `${indent}    ${v} toSt = inst.statesById[tr.toStateId];`,
    `${indent}    ${v} fromScrollTime = getStateScrollClockTime(fromSt, m);`,
    `${indent}    ${v} toScrollTime = getStateScrollClockTime(toSt, m);`,
    `${indent}    if (fromScrollTime !== null) tr.fromTimeMs = fromScrollTime; else tr.fromTimeMs += safeDt * (fromSt ? fromSt.speed : 1);`,
    `${indent}    if (toScrollTime !== null) tr.toTimeMs = toScrollTime; else tr.toTimeMs += safeDt * (toSt ? toSt.speed : 1);`,
    `${indent}    tr.elapsedMs += safeDt;`,
    `${indent}    ${l} interruptTr${anyT} = null;`,
    `${indent}    if (tr.interruptionPolicy !== "none") {`,
    `${indent}      if (tr.interruptionPolicy === "source-only") interruptTr = pickMatchingTransition(inst, tr.fromStateId, tr.fromTimeMs, firedSet, false);`,
    `${indent}      else if (tr.interruptionPolicy === "destination-only") interruptTr = pickMatchingTransition(inst, tr.toStateId, tr.toTimeMs, firedSet, false);`,
    `${indent}      else interruptTr = pickMatchingTransition(inst, tr.fromStateId, tr.fromTimeMs, firedSet, true) || pickMatchingTransition(inst, tr.toStateId, tr.toTimeMs, firedSet, false);`,
    `${indent}    }`,
    `${indent}    if (interruptTr && interruptTr.id !== tr.id) {`,
    `${indent}      ${v} frozen = evaluateInstanceVisualPose(inst);`,
    `${indent}      ${v} frozenBones = applyMachineRigConstraints(inst, evaluateInstanceBonePoses(inst) || Object.create(null));`,
    `${indent}      if (interruptTr.toStateId === EXIT_ID && interruptTr.durationMs <= 0) {`,
    `${indent}        if (m.exitBehavior === "restart-entry") {`,
    `${indent}          inst.activeStateId = m.defaultStateId; inst.activeStateTimeMs = 0; inst.exited = false;`,
    `${indent}          inst.exitHeldPose = null; inst.exitHeldBonePoses = null; inst.activeTransition = null;`,
    `${indent}        } else if (m.exitBehavior === "reset-to-rest") {`,
    `${indent}          inst.exited = true; inst.exitHeldPose = null; inst.exitHeldBonePoses = null; inst.activeTransition = null;`,
    `${indent}        } else {`,
    `${indent}          inst.exited = true; inst.exitHeldPose = frozen; inst.exitHeldBonePoses = frozenBones; inst.activeTransition = null;`,
    `${indent}        }`,
    `${indent}      } else if (interruptTr.durationMs <= 0) {`,
    `${indent}        inst.activeStateId = interruptTr.toStateId; inst.activeStateTimeMs = 0; inst.activeTransition = null;`,
    `${indent}      } else {`,
    `${indent}        ${v} nextDest = inst.statesById[interruptTr.toStateId];`,
    `${indent}        inst.activeTransition = {`,
    `${indent}          id: interruptTr.id, fromStateId: tr.toStateId, toStateId: interruptTr.toStateId,`,
    `${indent}          fromClipId: null, fromTimeMs: 0, fromLoop: false, fromFrozenPose: frozen, fromFrozenBonePoses: frozenBones,`,
    `${indent}          toClipId: nextDest ? nextDest.clipId : null, toTimeMs: 0, toLoop: resolveStateMachineLoop(nextDest, m),`,
    `${indent}          elapsedMs: 0, durationMs: interruptTr.durationMs, bezier: interruptTr.bezier, interruptionPolicy: interruptTr.interruptionPolicy`,
    `${indent}        };`,
    `${indent}      }`,
    `${indent}    } else if (tr.elapsedMs >= tr.durationMs) {`,
    `${indent}      if (tr.toStateId === EXIT_ID) {`,
    `${indent}        if (m.exitBehavior === "restart-entry") {`,
    `${indent}          inst.activeStateId = m.defaultStateId; inst.activeStateTimeMs = 0; inst.exited = false;`,
    `${indent}          inst.exitHeldPose = null; inst.exitHeldBonePoses = null;`,
    `${indent}        } else if (m.exitBehavior === "reset-to-rest") {`,
    `${indent}          inst.exited = true; inst.exitHeldPose = null; inst.exitHeldBonePoses = null;`,
    `${indent}        } else {`,
    `${indent}          inst.exitHeldPose = evaluateInstanceVisualPose(inst);`,
    `${indent}          inst.exitHeldBonePoses = applyMachineRigConstraints(inst, evaluateInstanceBonePoses(inst) || Object.create(null));`,
    `${indent}          inst.exited = true;`,
    `${indent}        }`,
    `${indent}      } else {`,
    `${indent}        inst.activeStateId = tr.toStateId;`,
    `${indent}        inst.activeStateTimeMs = tr.toTimeMs;`,
    `${indent}      }`,
    `${indent}      inst.activeTransition = null;`,
    `${indent}    }`,
    `${indent}  } else {`,
    `${indent}    ${v} curSt = inst.statesById[inst.activeStateId];`,
    `${indent}    ${v} activeScrollTime = getStateScrollClockTime(curSt, m);`,
    `${indent}    if (activeScrollTime !== null) inst.activeStateTimeMs = activeScrollTime;`,
    `${indent}    else inst.activeStateTimeMs += safeDt * (curSt ? curSt.speed : 1);`,
    `${indent}    for (${l} hop = 0; hop < MAX_TRANSITIONS_TICK; hop++) {`,
    `${indent}      ${v} matched = pickMatchingTransition(inst, inst.activeStateId, inst.activeStateTimeMs, firedSet, true);`,
    `${indent}      if (!matched) break;`,
    `${indent}      for (${l} ci = 0; ci < matched.conditions.length; ci++) {`,
    `${indent}        if (matched.conditions[ci].op === "fired") delete firedSet[matched.conditions[ci].parameterId];`,
    `${indent}      }`,
    `${indent}      if (matched.toStateId === EXIT_ID && matched.durationMs <= 0) {`,
    `${indent}        if (m.exitBehavior === "restart-entry") {`,
    `${indent}          inst.activeStateId = m.defaultStateId; inst.activeStateTimeMs = 0;`,
    `${indent}          continue;`,
    `${indent}        } else if (m.exitBehavior === "reset-to-rest") {`,
    `${indent}          inst.exitHeldPose = null; inst.exitHeldBonePoses = null; inst.exited = true;`,
    `${indent}        } else {`,
    `${indent}          inst.exitHeldPose = evaluateInstanceVisualPose(inst);`,
    `${indent}          inst.exitHeldBonePoses = applyMachineRigConstraints(inst, evaluateInstanceBonePoses(inst) || Object.create(null));`,
    `${indent}          inst.exited = true;`,
    `${indent}        }`,
    `${indent}        break;`,
    `${indent}      }`,
    `${indent}      if (matched.durationMs <= 0) {`,
    `${indent}        inst.activeStateId = matched.toStateId;`,
    `${indent}        inst.activeStateTimeMs = 0;`,
    `${indent}        continue;`,
    `${indent}      }`,
    `${indent}      ${v} srcSt = inst.statesById[inst.activeStateId];`,
    `${indent}      ${v} dstSt = inst.statesById[matched.toStateId];`,
    `${indent}      inst.activeTransition = {`,
    `${indent}        id: matched.id, fromStateId: inst.activeStateId, toStateId: matched.toStateId,`,
    `${indent}        fromClipId: srcSt ? srcSt.clipId : null, fromTimeMs: inst.activeStateTimeMs, fromLoop: resolveStateMachineLoop(srcSt, m), fromFrozenPose: null, fromFrozenBonePoses: null,`,
    `${indent}        toClipId: dstSt ? dstSt.clipId : null, toTimeMs: 0, toLoop: resolveStateMachineLoop(dstSt, m),`,
    `${indent}        elapsedMs: 0, durationMs: matched.durationMs, bezier: matched.bezier, interruptionPolicy: matched.interruptionPolicy`,
    `${indent}      };`,
    `${indent}      break;`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  return (layerWeightChanged || inst.activeStateId !== prevStateId || (inst.activeTransition ? inst.activeTransition.id : null) !== prevTrId || inst.exited !== prevExited);`,
    `${indent}}`,
    ...emitCssTransformToSvgHelperLines(mode, indent),
    ...emitCssTransformToInverseSvgHelperLines(mode, indent),
    ...emitDomMaskSyncHelperLines(mode, indent, {
      syncFnName: 'syncSmMaskBaseTransform',
      clearAnimFnName: 'clearSmMaskBaseCssAnimation',
    }),
    `${indent}function findFolioEl(nodeId${strT})${anyT} {`,
    `${indent}  if (typeof document === "undefined") return null;`,
    `${indent}  ${v} list = document.querySelectorAll("[data-folio-id]");`,
    `${indent}  for (${l} i = 0; i < list.length; i++) {`,
    `${indent}    if (list[i].getAttribute("data-folio-id") === nodeId) return list[i];`,
    `${indent}  }`,
    `${indent}  return null;`,
    `${indent}}`,
    `${indent}function normalizeSmTrimIntervals(startPct${numT}, endPct${numT}, offsetPct${numT})${anyT} {`,
    `${indent}  var rawA = Math.max(0, Math.min(100, Number.isFinite(startPct) ? startPct : 0)) / 100;`,
    `${indent}  var rawB = Math.max(0, Math.min(100, Number.isFinite(endPct) ? endPct : 100)) / 100;`,
    `${indent}  var lo = Math.min(rawA, rawB), hi = Math.max(rawA, rawB), span = hi - lo;`,
    `${indent}  if (span <= 1e-6) return [];`,
    `${indent}  if (span >= 1 - 1e-6) return [{ start: 0, end: 1 }];`,
    `${indent}  var rawShift = Number.isFinite(offsetPct) ? offsetPct / 100 : 0;`,
    `${indent}  var shift = ((rawShift % 1) + 1) % 1;`,
    `${indent}  var start = (lo + shift) % 1, end = start + span;`,
    `${indent}  if (end <= 1 + 1e-6) return [{ start: start, end: Math.min(1, end) }];`,
    `${indent}  return [{ start: 0, end: Math.min(1, end - 1) }, { start: start, end: 1 }];`,
    `${indent}}`,
    `${indent}function computeSmTrimIntervals(lengths${anyT}, startPct${numT}, endPct${numT}, offsetPct${numT}, mode${strT})${anyT} {`,
    `${indent}  var globalIntervals = normalizeSmTrimIntervals(startPct, endPct, offsetPct);`,
    `${indent}  if (mode !== "sequential" || lengths.length <= 1) return lengths.map(function () { return globalIntervals; });`,
    `${indent}  var totalLength = lengths.reduce(function (sum${numT}, len${numT}) { return sum + Math.max(0, len); }, 0);`,
    `${indent}  if (totalLength <= 1e-6) return lengths.map(function () { return []; });`,
    `${indent}  var cursor = 0, result = [];`,
    `${indent}  for (var i = 0; i < lengths.length; i++) {`,
    `${indent}    var len = Math.max(0, lengths[i]), contourStart = cursor / totalLength, contourEnd = (cursor + len) / totalLength;`,
    `${indent}    cursor += len;`,
    `${indent}    var local = [];`,
    `${indent}    for (var j = 0; j < globalIntervals.length; j++) {`,
    `${indent}      var iv = globalIntervals[j], overlapStart = Math.max(contourStart, iv.start), overlapEnd = Math.min(contourEnd, iv.end);`,
    `${indent}      if (overlapEnd - overlapStart > 1e-6 && contourEnd - contourStart > 1e-6) local.push({ start: Math.max(0, Math.min(1, (overlapStart - contourStart) / (contourEnd - contourStart))), end: Math.max(0, Math.min(1, (overlapEnd - contourStart) / (contourEnd - contourStart))) });`,
    `${indent}    }`,
    `${indent}    result.push(local);`,
    `${indent}  }`,
    `${indent}  return result;`,
    `${indent}}`,
    `${indent}function smTrimDash(totalLength${numT}, intervals${anyT})${anyT} {`,
    `${indent}  if (!Number.isFinite(totalLength) || totalLength <= 1e-6 || !intervals.length) return { visible: false, full: false, dasharray: "0 " + (Math.round(Math.max(1, totalLength + 2) * 100) / 100), dashoffset: 0 };`,
    `${indent}  var sorted = intervals.filter(function (iv${anyT}) { return iv.end - iv.start > 1e-6; }).slice().sort(function (a${anyT}, b${anyT}) { return a.start - b.start; });`,
    `${indent}  if (!sorted.length) return { visible: false, full: false, dasharray: "0 " + (Math.round(Math.max(1, totalLength + 2) * 100) / 100), dashoffset: 0 };`,
    `${indent}  var totalFraction = sorted.reduce(function (sum${numT}, iv${anyT}) { return sum + iv.end - iv.start; }, 0);`,
    `${indent}  if (totalFraction >= 1 - 1e-4) return { visible: true, full: true };`,
    `${indent}  if (sorted.length === 1) {`,
    `${indent}    var only = sorted[0];`,
    `${indent}    return { visible: true, full: false, dasharray: (Math.round((only.end - only.start) * totalLength * 100) / 100) + " " + (Math.round((totalLength + 4) * 100) / 100), dashoffset: Math.round(-only.start * totalLength * 100) / 100 };`,
    `${indent}  }`,
    `${indent}  var pattern = [], cursor = 0;`,
    `${indent}  for (var k = 0; k < sorted.length; k++) {`,
    `${indent}    var startDist = sorted[k].start * totalLength, endDist = sorted[k].end * totalLength;`,
    `${indent}    if (startDist > cursor + 1e-6) { if (pattern.length === 0) pattern.push(0); pattern.push(Math.round((startDist - cursor) * 100) / 100); }`,
    `${indent}    pattern.push(Math.round(Math.max(0.01, endDist - startDist) * 100) / 100); cursor = endDist;`,
    `${indent}  }`,
    `${indent}  if (cursor < totalLength + 2) pattern.push(Math.round((totalLength + 4 - cursor) * 100) / 100);`,
    `${indent}  return { visible: true, full: false, dasharray: pattern.join(" "), dashoffset: 0 };`,
    `${indent}}`,
    `${indent}function restoreSmTrimAttributes(path${anyT})${isTs ? ': void' : ''} {`,
    `${indent}  var original = path && path.__folioSmTrimOriginal;`,
    `${indent}  if (!original || typeof path.setAttribute !== "function" || typeof path.removeAttribute !== "function") return;`,
    `${indent}  var names = ["stroke-dasharray", "stroke-dashoffset", "stroke-opacity"];`,
    `${indent}  for (var i = 0; i < names.length; i++) {`,
    `${indent}    var value = original[names[i]];`,
    `${indent}    if (value == null) path.removeAttribute(names[i]); else path.setAttribute(names[i], value);`,
    `${indent}  }`,
    `${indent}  path.__folioSmTrimActive = false;`,
    `${indent}}`,
    `${indent}function restoreSmTrimOnElement(el${anyT})${isTs ? ': void' : ''} {`,
    `${indent}  if (!el || typeof el.querySelectorAll !== "function") return;`,
    `${indent}  var paths = el.querySelectorAll("[data-folio-trim-contour]");`,
    `${indent}  for (var i = 0; i < paths.length; i++) restoreSmTrimAttributes(paths[i]);`,
    `${indent}  el.__folioSmTrimActive = false;`,
    `${indent}}`,
    `${indent}function applySmTrimToElement(el${anyT}, startPct${numT}, endPct${numT}, offsetPct${numT}, mode${strT})${boolT} {`,
    `${indent}  if (!el || typeof el.querySelectorAll !== "function") return false;`,
    `${indent}  var paths = el.querySelectorAll("[data-folio-trim-contour]");`,
    `${indent}  if (!paths || !paths.length) return false;`,
    `${indent}  var lengths = [];`,
    `${indent}  for (var i = 0; i < paths.length; i++) {`,
    `${indent}    var len = 0;`,
    `${indent}    try { if (typeof paths[i].getTotalLength === "function") len = paths[i].getTotalLength(); } catch (e) {}`,
    `${indent}    lengths.push(Number.isFinite(len) ? Math.max(0, len) : 0);`,
    `${indent}  }`,
    `${indent}  var intervals = computeSmTrimIntervals(lengths, startPct, endPct, offsetPct, mode);`,
    `${indent}  var anyActive = false;`,
    `${indent}  for (var j = 0; j < paths.length; j++) {`,
    `${indent}    var path = paths[j];`,
    `${indent}    if (!path || typeof path.setAttribute !== "function" || typeof path.getAttribute !== "function" || typeof path.removeAttribute !== "function") continue;`,
    `${indent}    if (!path.__folioSmTrimOriginal) path.__folioSmTrimOriginal = { "stroke-dasharray": path.getAttribute("stroke-dasharray"), "stroke-dashoffset": path.getAttribute("stroke-dashoffset"), "stroke-opacity": path.getAttribute("stroke-opacity") };`,
    `${indent}    var result = smTrimDash(lengths[j], intervals[j] || []);`,
    `${indent}    if (!result.visible) {`,
    `${indent}      path.setAttribute("stroke-dasharray", result.dasharray || ("0 " + Math.max(1, lengths[j] + 2)));`,
    `${indent}      path.setAttribute("stroke-dashoffset", String(result.dashoffset || 0));`,
    `${indent}      path.setAttribute("stroke-opacity", "0");`,
    `${indent}      path.__folioSmTrimActive = true; anyActive = true;`,
    `${indent}    } else if (result.full) {`,
    `${indent}      restoreSmTrimAttributes(path);`,
    `${indent}    } else {`,
    `${indent}      path.setAttribute("stroke-dasharray", result.dasharray);`,
    `${indent}      path.setAttribute("stroke-dashoffset", String(result.dashoffset || 0));`,
    `${indent}      var originalOpacity = path.__folioSmTrimOriginal["stroke-opacity"];`,
    `${indent}      if (originalOpacity == null) path.removeAttribute("stroke-opacity"); else path.setAttribute("stroke-opacity", originalOpacity);`,
    `${indent}      path.__folioSmTrimActive = true; anyActive = true;`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  el.__folioSmTrimActive = anyActive;`,
    `${indent}  return true;`,
    `${indent}}`,
    `${indent}function applyPoseToDom(inst${anyT}, pose${anyT}, appliedNodeIds${anyT}, baseNodes${anyT}, forceAbsolute${boolT}, skinFramesOverride${isTs ? '?: any' : ''})${isTs ? ': void' : ''} {`,
    `${indent}  if (typeof document === "undefined") return;`,
    `${indent}  ${v} m = inst.machine;`,
    `${indent}  ${v} additive = forceAbsolute ? false : resolveInstanceBlendMode(inst) === "additive";`,
    `${indent}  ${v} applied = appliedNodeIds || inst.appliedNodeIds;`,
    `${indent}  ${v} bases = baseNodes || m.baseNodes;`,
    `${indent}  ${v} activeNow${anyT} = Object.create(null);`,
    `${indent}  for (${v} nid in pose) {`,
    `${indent}    activeNow[nid] = true;`,
    `${indent}    applied[nid] = true;`,
    `${indent}    ${v} el = findFolioEl(nid);`,
    `${indent}    if (!el || !el.style) continue;`,
    `${indent}    ${v} base = bases[nid];`,
    `${indent}    ${v} p = pose[nid];`,
    `${indent}    if (p.pathMorph && typeof p.pathMorph === "object" && p.pathMorph.__folioMorphLayerStack === true) applySmMorphLayerStackToElement(el, p.pathMorph, p.pathMorphEvenOdd === true);`,
    `${indent}    else if (p.pathMorph && typeof p.pathMorph === "object" && p.pathMorph.__folioMorphCrossFade === true) applySmMorphCrossFadeToElement(el, p.pathMorph, p.pathMorphEvenOdd === true);`,
    `${indent}    else if (p.pathMorph && typeof p.pathMorph === "object" && p.pathMorph.__folioMorphAdditive === true) { var additiveBaseD = p.pathMorph.base || getSmBaseMorphPath(nid), additiveResultD = additiveBaseD, additiveValid = typeof additiveBaseD === "string"; if (additiveValid && Array.isArray(p.pathMorph.layers)) for (var ali = 0; ali < p.pathMorph.layers.length; ali++) { var additiveLayer = p.pathMorph.layers[ali]; if (!additiveLayer || typeof additiveLayer.d !== "string") continue; var nextAdditiveD = addSmMorphDeltaPathD(additiveResultD, additiveBaseD, additiveLayer.d, resolveInstanceLayerWeight(inst) * Math.max(0, additiveLayer.weight || 0)); if (typeof nextAdditiveD !== "string") { additiveValid = false; break; } additiveResultD = nextAdditiveD; } if (additiveValid && typeof additiveResultD === "string") applySmMorphToElement(el, additiveResultD, p.pathMorph.evenOdd === true); else reportSmMorphAdditiveMismatch(inst.machine, nid); }`,
    `${indent}    else if (typeof p.pathMorph === "string") applySmMorphToElement(el, p.pathMorph, p.pathMorphEvenOdd === true, p.pathMorphRounded, p.pathMorphCornerRadii, p.pathMorphPointTypes);`,
    `${indent}    else if (base && base.isMorphCapable) restoreSmMorphOnElement(el);`,
    `${indent}    if (p.__isRigPose && base) {`,
    `${indent}      ${v} rigPose = additive ? Object.assign(Object.create(null), p, {`,
    `${indent}        x: base.x + (typeof p.x === "number" ? p.x : 0),`,
    `${indent}        y: base.y + (typeof p.y === "number" ? p.y : 0),`,
    `${indent}        width: base.width + (typeof p.width === "number" ? p.width : 0),`,
    `${indent}        height: base.height + (typeof p.height === "number" ? p.height : 0),`,
    `${indent}        rotation: base.rotation + (typeof p.rotation === "number" ? p.rotation : 0)`,
    `${indent}      }) : p;`,
    `${indent}      ${v} rigTf = computeRigCssTransform(rigPose, base);`,
    `${indent}      el.style.animation = "none";`,
    `${indent}      el.style.transformOrigin = "center";`,
    `${indent}      el.style.transform = rigTf;`,
    `${indent}      clearSmMaskBaseCssAnimation(nid);`,
    `${indent}      syncSmMaskBaseTransform(nid, rigTf, el);`,
    `${indent}    } else {`,

    `${indent}      ${v} dx = p.x !== undefined ? (additive ? p.x : (base ? p.x - base.x : 0)) : 0;`,
    `${indent}      ${v} dy = p.y !== undefined ? (additive ? p.y : (base ? p.y - base.y : 0)) : 0;`,
    `${indent}      ${v} rot = p.rotation !== undefined ? (additive && base ? base.rotation + p.rotation : p.rotation) : (base ? base.rotation : 0);`,
    `${indent}      ${v} sc = p.scale !== undefined ? p.scale : 1;`,
    `${indent}      if (p.x !== undefined || p.y !== undefined || p.rotation !== undefined || p.scale !== undefined) {`,
    `${indent}        ${v} parts${isTs ? ': string[]' : ''} = [];`,
    `${indent}        if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) parts.push("translate(" + (Math.round(dx * 100) / 100) + "px, " + (Math.round(dy * 100) / 100) + "px)");`,
    `${indent}        if (Math.abs(rot) > 0.01) parts.push("rotate(" + (Math.round(rot * 100) / 100) + "deg)");`,
    `${indent}        if (Math.abs(sc - 1) > 0.001) parts.push("scale(" + (Math.round(sc * 1000) / 1000) + ")");`,
    `${indent}        ${v} nextTf = parts.length ? parts.join(" ") : "none";`,
    `${indent}        el.style.animation = "none";`,
    `${indent}        el.style.transform = nextTf;`,
    `${indent}        clearSmMaskBaseCssAnimation(nid);`,
    `${indent}        syncSmMaskBaseTransform(nid, nextTf, el);`,
    `${indent}      }`,
    `${indent}      if (p.width !== undefined) el.style.width = Math.max(1, Math.round((((additive && base) ? base.width : 0) + p.width) * 100) / 100) + "px";`,
    `${indent}      if (p.height !== undefined) el.style.height = Math.max(1, Math.round((((additive && base) ? base.height : 0) + p.height) * 100) / 100) + "px";`,
    `${indent}    }`,
    `${indent}    if (p.opacity !== undefined) el.style.opacity = String(Math.max(0, Math.min(1, Math.round((((additive && base) ? base.opacity : 0) + p.opacity) * 1000) / 1000)));`,
    `${indent}    if (p.radius !== undefined && (!base || !base.isPath)) el.style.borderRadius = Math.max(0, Math.round((((additive && base && base.radius != null) ? base.radius : 0) + p.radius) * 100) / 100) + "px";`,
    `${indent}    if (p.fill !== undefined && !additive) {`,
    `${indent}      if (base && base.isPath) {`,
    `${indent}        ${v} svgPath = el.querySelector("svg path");`,
    `${indent}        if (svgPath) svgPath.setAttribute("fill", String(p.fill));`,
    `${indent}      } else if (base && base.isText) {`,
    `${indent}        el.style.color = String(p.fill);`,
    `${indent}      } else {`,
    `${indent}        el.style.backgroundColor = String(p.fill);`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}    if (p.stroke !== undefined && !additive) {`,
    `${indent}      ${v} trimStrokeTargets = base && base.isTrimCapable && typeof el.querySelectorAll === "function" ? el.querySelectorAll("[data-folio-trim-contour]") : null;`,
    `${indent}      if (trimStrokeTargets && trimStrokeTargets.length) { for (${l} ti = 0; ti < trimStrokeTargets.length; ti++) trimStrokeTargets[ti].setAttribute("stroke", String(p.stroke));`,
    `${indent}      } else if (base && base.isPath) {`,
    `${indent}        ${v} svgPath2 = el.querySelector("svg path");`,
    `${indent}        if (svgPath2) svgPath2.setAttribute("stroke", String(p.stroke));`,
    `${indent}      } else {`,
    `${indent}        el.style.borderColor = String(p.stroke);`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}    if (p.strokeWidth !== undefined) {`,
    `${indent}      ${v} sw = Math.max(0, Math.round((((additive && base && base.strokeWidth != null) ? base.strokeWidth : 0) + p.strokeWidth) * 100) / 100);`,
    `${indent}      ${v} trimWidthTargets = base && base.isTrimCapable && typeof el.querySelectorAll === "function" ? el.querySelectorAll("[data-folio-trim-contour]") : null;`,
    `${indent}      if (trimWidthTargets && trimWidthTargets.length) { for (${l} tw = 0; tw < trimWidthTargets.length; tw++) trimWidthTargets[tw].setAttribute("stroke-width", String(sw));`,
    `${indent}      } else if (base && base.isPath) {`,
    `${indent}        ${v} svgPath3 = el.querySelector("svg path");`,
    `${indent}        if (svgPath3) svgPath3.setAttribute("stroke-width", String(sw));`,
    `${indent}      } else {`,
    `${indent}        el.style.borderWidth = sw + "px";`,
    `${indent}        if (sw > 0) el.style.borderStyle = "solid";`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}    ${v} hasTrimPose = p.trimStart !== undefined || p.trimEnd !== undefined || p.trimOffset !== undefined;`,
    `${indent}    ${v} hasTrimBase = Boolean(base && base.isTrimCapable && ((base.trimStart != null && base.trimStart !== 0) || (base.trimEnd != null && base.trimEnd !== 100) || (base.trimOffset != null && base.trimOffset !== 0)));`,
    `${indent}    ${v} hasTrimRuntime = Boolean(el.__folioSmTrimActive);`,
    `${indent}    if (hasTrimPose || hasTrimBase || hasTrimRuntime) {`,
    `${indent}      ${v} trimStart = p.trimStart !== undefined ? (additive && base ? (base.trimStart || 0) + p.trimStart : p.trimStart) : (base ? (base.trimStart == null ? 0 : base.trimStart) : 0);`,
    `${indent}      ${v} trimEnd = p.trimEnd !== undefined ? (additive && base ? (base.trimEnd == null ? 100 : base.trimEnd) + p.trimEnd : p.trimEnd) : (base ? (base.trimEnd == null ? 100 : base.trimEnd) : 100);`,
    `${indent}      ${v} trimOffset = p.trimOffset !== undefined ? (additive && base ? (base.trimOffset || 0) + p.trimOffset : p.trimOffset) : (base ? base.trimOffset || 0 : 0);`,
    `${indent}      ${v} trimMode = p.__trimMode || (base && base.trimMode) || "simultaneous";`,
    `${indent}      if (!applySmTrimToElement(el, trimStart, trimEnd, trimOffset, trimMode)) el.__folioSmTrimActive = false;`,
    `${indent}    }`,
    `${indent}    ${v} hasShadowPose = p.shadowOffsetX !== undefined || p.shadowOffsetY !== undefined || p.shadowBlur !== undefined || p.shadowSpread !== undefined || p.shadowOpacity !== undefined;`,
    `${indent}    ${v} hasShadowBase = Boolean(base && base.hasDropShadow);`,
    `${indent}    ${v} hasShadowRuntime = Boolean(el.__folioSmShadowActive);`,
    `${indent}    if (p.layerBlur !== undefined || p.brightness !== undefined || p.contrast !== undefined || p.saturate !== undefined || p.grayscale !== undefined || hasShadowPose || hasShadowBase || hasShadowRuntime) {`,
    `${indent}      ${v} fParts${isTs ? ': string[]' : ''} = [];`,
    `${indent}      ${v} blurValue = p.layerBlur !== undefined ? p.layerBlur : (base ? base.layerBlur : undefined);`,
    `${indent}      if (typeof blurValue === "number" && (p.layerBlur !== undefined || blurValue > 0)) fParts.push("blur(" + Math.max(0, Math.round(blurValue * 100) / 100) + "px)");`,
    `${indent}      ${v} brightnessValue = p.brightness !== undefined ? p.brightness : (base ? base.brightness : undefined);`,
    `${indent}      if (typeof brightnessValue === "number" && (p.brightness !== undefined || brightnessValue !== 100)) fParts.push("brightness(" + Math.max(0, Math.round(brightnessValue * 100) / 100) + "%)");`,
    `${indent}      ${v} contrastValue = p.contrast !== undefined ? p.contrast : (base ? base.contrast : undefined);`,
    `${indent}      if (typeof contrastValue === "number" && (p.contrast !== undefined || contrastValue !== 100)) fParts.push("contrast(" + Math.max(0, Math.round(contrastValue * 100) / 100) + "%)");`,
    `${indent}      ${v} saturateValue = p.saturate !== undefined ? p.saturate : (base ? base.saturate : undefined);`,
    `${indent}      if (typeof saturateValue === "number" && (p.saturate !== undefined || saturateValue !== 100)) fParts.push("saturate(" + Math.max(0, Math.round(saturateValue * 100) / 100) + "%)");`,
    `${indent}      ${v} grayscaleValue = p.grayscale !== undefined ? p.grayscale : (base ? base.grayscale : undefined);`,
    `${indent}      if (typeof grayscaleValue === "number" && (p.grayscale !== undefined || grayscaleValue > 0)) fParts.push("grayscale(" + Math.max(0, Math.round(grayscaleValue * 100) / 100) + "%)");`,
    `${indent}      if (hasShadowPose || hasShadowBase || hasShadowRuntime) {`,
    `${indent}        ${v} shadowX = p.shadowOffsetX !== undefined ? (additive && base ? (base.shadowOffsetX || 0) + p.shadowOffsetX : p.shadowOffsetX) : (base ? base.shadowOffsetX || 0 : 0);`,
    `${indent}        ${v} shadowY = p.shadowOffsetY !== undefined ? (additive && base ? (base.shadowOffsetY || 0) + p.shadowOffsetY : p.shadowOffsetY) : (base ? base.shadowOffsetY || 0 : 0);`,
    `${indent}        ${v} shadowBlur = p.shadowBlur !== undefined ? (additive && base ? (base.shadowBlur || 0) + p.shadowBlur : p.shadowBlur) : (base ? base.shadowBlur || 0 : 0);`,
    `${indent}        ${v} shadowSpread = p.shadowSpread !== undefined ? (additive && base ? (base.shadowSpread || 0) + p.shadowSpread : p.shadowSpread) : (base ? base.shadowSpread || 0 : 0);`,
    `${indent}        ${v} shadowAlpha = p.shadowOpacity !== undefined ? (additive && base ? (base.shadowOpacity || 0) + p.shadowOpacity : p.shadowOpacity) : (base ? base.shadowOpacity || 0 : 0);`,
    `${indent}        ${v} shadowColor = base && base.shadowColor ? base.shadowColor : "#0F172A";`,
    `${indent}        ${v} shadowRgb = parseHexRgb(shadowColor);`,
    `${indent}        ${v} shadowCssColor = shadowRgb ? "rgba(" + Math.round(shadowRgb[0]) + "," + Math.round(shadowRgb[1]) + "," + Math.round(shadowRgb[2]) + "," + Math.max(0, Math.min(1, shadowAlpha)) + ")" : shadowColor;`,
    `${indent}        ${v} sx = Math.round(shadowX * 100) / 100, sy = Math.round(shadowY * 100) / 100, sb = Math.max(0, Math.round(shadowBlur * 100) / 100), ss = Math.round(shadowSpread * 100) / 100;`,
    `${indent}        el.__folioSmShadowActive = shadowAlpha > 0;`,
    `${indent}        if (base && base.isPath) {`,
    `${indent}          if (shadowAlpha > 0) fParts.push("drop-shadow(" + sx + "px " + sy + "px " + sb + "px " + shadowCssColor + ")");`,
    `${indent}        } else if (base && base.isText) {`,
    `${indent}          el.style.textShadow = shadowAlpha > 0 ? (sx + "px " + sy + "px " + sb + "px " + shadowCssColor) : "none";`,
    `${indent}        } else {`,
    `${indent}          el.style.boxShadow = shadowAlpha > 0 ? (sx + "px " + sy + "px " + sb + "px " + ss + "px " + shadowCssColor) : "none";`,
    `${indent}        }`,
    `${indent}      }`,
    `${indent}      el.style.filter = fParts.join(" ");`,
    `${indent}    }`,
    `${indent}    if (p.backdropBlur !== undefined) {`,
    `${indent}      el.style.backdropFilter = "blur(" + Math.max(0, Math.round(p.backdropBlur * 100) / 100) + "px)";`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  for (${v} prevNid in applied) {`,
    `${indent}    if (activeNow[prevNid]) continue;`,
    `${indent}    delete applied[prevNid];`,
    `${indent}    ${v} elReset = findFolioEl(prevNid);`,
    `${indent}    if (!elReset || !elReset.style) continue;`,
    `${indent}    elReset.style.transform = "";`,
    `${indent}    elReset.style.animation = "";`,
    `${indent}    elReset.style.transformOrigin = "";`,
    `${indent}    syncSmMaskBaseTransform(prevNid, "", elReset);`,
    `${indent}    elReset.style.opacity = "";`,
    `${indent}    elReset.style.backgroundColor = "";`,
    `${indent}    elReset.style.borderColor = "";`,
    `${indent}    elReset.style.borderWidth = "";`,
    `${indent}    elReset.style.borderRadius = "";`,
    `${indent}    elReset.style.boxShadow = "";`,
    `${indent}    elReset.style.textShadow = "";`,
    `${indent}    restoreSmTrimOnElement(elReset);`,
    `${indent}    restoreSmMorphOnElement(elReset);`,
    `${indent}    elReset.style.filter = "";`,
    `${indent}    elReset.style.backdropFilter = "";`,
    `${indent}  }`,
    `${indent}  ${v} skinFrames = forceAbsolute ? (skinFramesOverride || []) : (inst.lastRigSkinFrames || []);`,
    `${indent}  ${v} skinMask = inst.machine.layer && inst.machine.layer.boneMask;`,
    `${indent}  for (${l} sfi = 0; sfi < skinFrames.length; sfi++) {`,
    `${indent}    ${v} skinRigId = skinFrames[sfi].rig.id;`,
    `${indent}    ${v} skinAllowedBones = forceAbsolute ? skinFrames[sfi].allowedBoneIds : (skinMask ? (Array.isArray(skinMask[skinRigId]) ? skinMask[skinRigId] : []) : undefined);`,
    `${indent}    ${v} skinWeight = forceAbsolute ? 1 : resolveInstanceLayerWeight(inst);`,
    `${indent}    applyCompiledRigPathSkinning(skinFrames[sfi].rig, skinFrames[sfi].frame, skinWeight, skinAllowedBones);`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function composeMachineLayerPoses(entries${anyT})${anyT} {`,
    `${indent}  ${v} ordered = entries.slice().sort(function (a${anyT}, b${anyT}) {`,
    `${indent}    ${v} ap = a.inst.machine.layer ? a.inst.machine.layer.priority || 0 : 0;`,
    `${indent}    ${v} bp = b.inst.machine.layer ? b.inst.machine.layer.priority || 0 : 0;`,
    `${indent}    return ap - bp || a.index - b.index;`,
    `${indent}  });`,
    `${indent}  ${v} result${anyT} = Object.create(null);`,
    `${indent}  ${v} bases${anyT} = Object.create(null);`,
    `${indent}  ${v} numericProps = ["x","y","width","height","rotation","opacity","scale","radius","strokeWidth","trimStart","trimEnd","trimOffset","shadowOffsetX","shadowOffsetY","shadowBlur","shadowSpread","shadowOpacity","layerBlur","backdropBlur","brightness","contrast","saturate","grayscale"];`,
    `${indent}  for (${l} i = 0; i < ordered.length; i++) {`,
    `${indent}    ${v} entry = ordered[i];`,
    `${indent}    ${v} inst = entry.inst;`,
    `${indent}    ${v} m = inst.machine;`,
    `${indent}    ${v} weight = resolveInstanceLayerWeight(inst);`,
    `${indent}    if (weight <= 0) continue;`,
    `${indent}    ${v} additive = resolveInstanceBlendMode(inst) === "additive";`,
    `${indent}    for (${v} baseId in m.baseNodes) if (bases[baseId] === undefined) bases[baseId] = m.baseNodes[baseId];`,
    `${indent}    for (${v} nid in entry.pose) {`,
    `${indent}      ${v} incoming = entry.pose[nid];`,
    `${indent}      if (!incoming) continue;`,
    `${indent}      ${v} target = result[nid] || (result[nid] = Object.create(null));`,
    `${indent}      ${v} base = bases[nid] || m.baseNodes[nid];`,
    `${indent}      ${v} isRigPose = Boolean(incoming.__isRigPose);`,
    `${indent}      for (${l} k = 0; k < numericProps.length; k++) {`,
    `${indent}        ${v} prop = numericProps[k];`,
    `${indent}        ${v} nextValue = incoming[prop];`,
    `${indent}        if (typeof nextValue !== "number" || !Number.isFinite(nextValue)) continue;`,
    `${indent}        ${v} previous = target[prop];`,
    `${indent}        if (additive) {`,
    `${indent}          ${l} anchor = previous !== undefined ? previous : getRestPropValue(base, prop);`,
    `${indent}          if (typeof anchor !== "number" || !Number.isFinite(anchor)) anchor = prop === "scale" ? 1 : 0;`,
    `${indent}          ${v} delta = prop === "scale" ? (nextValue - 1) * weight : nextValue * weight;`,
    `${indent}          target[prop] = Math.round((anchor + delta) * 1000) / 1000;`,
    `${indent}        } else if (weight >= 1) {`,
    `${indent}          target[prop] = nextValue;`,
    `${indent}        } else {`,
    `${indent}          ${l} anchor = previous !== undefined ? previous : getRestPropValue(base, prop);`,
    `${indent}          target[prop] = typeof anchor === "number" && Number.isFinite(anchor)`,
    `${indent}            ? Math.round((anchor + (nextValue - anchor) * weight) * 1000) / 1000`,
    `${indent}            : nextValue;`,
    `${indent}        }`,
    `${indent}      }`,
    `${indent}      if (!additive || isRigPose) {`,
    `${indent}        ${v} previousFill = target.fill !== undefined ? target.fill : (base && base.fill);`,
    `${indent}        if (incoming.fill !== undefined) target.fill = typeof previousFill === "string" ? lerpColor(previousFill, incoming.fill, weight) : incoming.fill;`,
    `${indent}        ${v} previousStroke = target.stroke !== undefined ? target.stroke : (base && base.stroke);`,
    `${indent}        if (incoming.stroke !== undefined) target.stroke = typeof previousStroke === "string" ? lerpColor(previousStroke, incoming.stroke, weight) : incoming.stroke;`,

    `${indent}      }`,
    `${indent}      if (incoming.pathMorph !== undefined) {`,
    `${indent}        var previousMorph = target.pathMorph !== undefined ? target.pathMorph : getSmBaseMorphPath(nid);`,
    `${indent}        var previousMorphEvenOdd = target.pathMorphEvenOdd !== undefined ? target.pathMorphEvenOdd : Boolean(base && base.morphEvenOdd);`,
    `${indent}        if (additive && incoming.pathMorph && incoming.pathMorph.__folioMorphAdditive) {`,
    `${indent}          var morphAddBase = incoming.pathMorph.base || getSmBaseMorphPath(nid);`,
    `${indent}          var morphCurrent = typeof previousMorph === "string" ? previousMorph : null;`,
    `${indent}          if (typeof morphAddBase === "string" && typeof morphCurrent === "string" && Array.isArray(incoming.pathMorph.layers)) {`,
    `${indent}            var additiveMorphD = morphCurrent, additiveMorphValid = true;`,
    `${indent}            for (var ali = 0; ali < incoming.pathMorph.layers.length; ali++) { var additiveLayer = incoming.pathMorph.layers[ali]; if (!additiveLayer || typeof additiveLayer.d !== "string") continue; var nextAdditiveMorphD = addSmMorphDeltaPathD(additiveMorphD, morphAddBase, additiveLayer.d, weight * Math.max(0, additiveLayer.weight || 0)); if (typeof nextAdditiveMorphD !== "string") { additiveMorphValid = false; break; } additiveMorphD = nextAdditiveMorphD; }`,
    `${indent}            if (additiveMorphValid) { target.pathMorph = additiveMorphD; target.pathMorphEvenOdd = incoming.pathMorph.evenOdd === true; } else reportSmMorphAdditiveMismatch(m, nid);`,
    `${indent}          } else reportSmMorphAdditiveMismatch(m, nid);`,
    `${indent}        } else if (typeof incoming.pathMorph === "string") {`,
    `${indent}          var incomingMorphEvenOdd = incoming.pathMorphEvenOdd === true;`,
    `${indent}          if (typeof previousMorph === "string" || (previousMorph && typeof previousMorph === "object" && (previousMorph.__folioMorphCrossFade || previousMorph.__folioMorphLayerStack)) || weight >= 1) {`,
    `${indent}            var blendedMorph = blendSmMorphPathD(previousMorph, incoming.pathMorph, weight);`,
    `${indent}            if (blendedMorph && typeof blendedMorph === "object" && blendedMorph.__folioMorphCrossFade) { blendedMorph.fromEvenOdd = previousMorphEvenOdd; blendedMorph.toEvenOdd = incomingMorphEvenOdd; }`,
    `${indent}            else if (blendedMorph && blendedMorph.__folioMorphLayerStack && blendedMorph.layers && blendedMorph.layers.length) { for (var layerIndex = 0; layerIndex < blendedMorph.layers.length - 1; layerIndex++) blendedMorph.layers[layerIndex].evenOdd = previousMorphEvenOdd; blendedMorph.layers[blendedMorph.layers.length - 1].evenOdd = incomingMorphEvenOdd; }`,
    `${indent}            target.pathMorph = blendedMorph; target.pathMorphEvenOdd = weight >= 0.5 ? incomingMorphEvenOdd : previousMorphEvenOdd;`,
    `${indent}          }`,
    `${indent}        }`,
    `${indent}      }`,
    `${indent}      if (incoming.__trimMode !== undefined && (weight >= 0.5 || target.__trimMode === undefined)) target.__trimMode = incoming.__trimMode;`,
    `${indent}      if (isRigPose) target.__isRigPose = true;`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  return { pose: result, baseNodes: bases };`,
    `${indent}}`,
    `${indent}function composeMachineLayerRigSkinFrames(entries${anyT})${anyT} {`,
    `${indent}  ${v} ordered = entries.slice().sort(function (a${anyT}, b${anyT}) {`,
    `${indent}    ${v} ap = a.inst.machine.layer ? a.inst.machine.layer.priority || 0 : 0;`,
    `${indent}    ${v} bp = b.inst.machine.layer ? b.inst.machine.layer.priority || 0 : 0;`,
    `${indent}    return ap - bp || a.index - b.index;`,
    `${indent}  });`,
    `${indent}  ${v} rigById${anyT} = Object.create(null), poseByRigId${anyT} = Object.create(null), bindingsByRigId${anyT} = Object.create(null), bindingIdsByRigId${anyT} = Object.create(null);`,
    `${indent}  ${v} boneSignatures${anyT} = Object.create(null), maskSignatures${anyT} = Object.create(null), maskByRigId${anyT} = Object.create(null), incompatible${anyT} = Object.create(null);`,
    `${indent}  ${v} boneProps = ["rotationDeg", "translateX", "translateY", "slide", "stretch", "squashStrength"];`,
    `${indent}  for (${l} ei = 0; ei < ordered.length; ei++) {`,
    `${indent}    ${v} entry = ordered[ei], inst = entry.inst, machine = inst.machine;`,
    `${indent}    ${v} weight = resolveInstanceLayerWeight(inst);`,
    `${indent}    if (weight <= 0 || !machine.rigs || !machine.rigs.length) continue;`,
    `${indent}    ${v} additive = resolveInstanceBlendMode(inst) === "additive";`,
    `${indent}    ${v} bonePoses = inst.lastRigBonePoses || Object.create(null);`,
    `${indent}    for (${l} ri = 0; ri < machine.rigs.length; ri++) {`,
    `${indent}      ${v} rig = machine.rigs[ri], rigId = rig && rig.id;`,
    `${indent}      if (!rigId || !rig.bones || !rig.bones.length) continue;`,
    `${indent}      ${v} boneSignature = rig.bones.map(function (bone${anyT}) { return bone.id; }).join("|");`,
    `${indent}      if (!rigById[rigId]) {`,
    `${indent}        rigById[rigId] = rig; poseByRigId[rigId] = Object.create(null); bindingsByRigId[rigId] = []; bindingIdsByRigId[rigId] = Object.create(null);`,
    `${indent}        boneSignatures[rigId] = boneSignature; maskByRigId[rigId] = null;`,
    `${indent}      } else if (boneSignatures[rigId] !== boneSignature) incompatible[rigId] = true;`,
    `${indent}      ${v} maskConfig = machine.layer && machine.layer.boneMask;`,
    `${indent}      ${v} maskEntry = maskConfig ? maskConfig[rigId] : undefined;`,
    `${indent}      ${v} maskSignature = !maskConfig ? "*" : (Array.isArray(maskEntry) ? maskEntry.slice().sort().join("|") : "!");`,
    `${indent}      if (maskSignatures[rigId] === undefined) {`,
    `${indent}        maskSignatures[rigId] = maskSignature; maskByRigId[rigId] = maskSignature === "*" ? null : (Array.isArray(maskEntry) ? maskEntry.slice() : []);`,
    `${indent}      } else if (maskSignatures[rigId] !== maskSignature) incompatible[rigId] = true;`,
    `${indent}      ${v} skinBindings = rig.pathSkinBindings || [];`,
    `${indent}      for (${l} bi = 0; bi < skinBindings.length; bi++) {`,
    `${indent}        ${v} skinBinding = skinBindings[bi];`,
    `${indent}        if (!skinBinding || !skinBinding.targetNodeId || bindingIdsByRigId[rigId][skinBinding.targetNodeId]) continue;`,
    `${indent}        bindingIdsByRigId[rigId][skinBinding.targetNodeId] = true; bindingsByRigId[rigId].push(skinBinding);`,
    `${indent}      }`,
    `${indent}      ${v} rigPose = bonePoses[rigId]; if (!rigPose) continue;`,
    `${indent}      ${v} composedRigPose = poseByRigId[rigId];`,
    `${indent}      for (${v} boneId in rigPose) {`,
    `${indent}        ${v} incomingBone = rigPose[boneId]; if (!incomingBone) continue;`,
    `${indent}        ${v} targetBone = composedRigPose[boneId] || (composedRigPose[boneId] = Object.create(null));`,
    `${indent}        for (${l} pi = 0; pi < boneProps.length; pi++) {`,
    `${indent}          ${v} prop = boneProps[pi], nextValue = incomingBone[prop];`,
    `${indent}          if (typeof nextValue !== "number" || !Number.isFinite(nextValue)) continue;`,
    `${indent}          ${v} neutral = prop === "stretch" || prop === "squashStrength" ? 1 : 0;`,
    `${indent}          ${v} previous = typeof targetBone[prop] === "number" ? targetBone[prop] : neutral;`,
    `${indent}          ${l} value = additive ? (prop === "stretch" ? previous * (1 + (nextValue - 1) * weight) : previous + (nextValue - neutral) * weight) : previous + (nextValue - previous) * weight;`,
    `${indent}          if (prop === "stretch") value = Math.max(0.05, Math.min(20, value));`,
    `${indent}          if (prop === "squashStrength") value = Math.max(0, Math.min(2, value));`,
    `${indent}          targetBone[prop] = Math.round(value * 1000) / 1000;`,
    `${indent}        }`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  ${v} skinFrames${anyT} = [];`,
    `${indent}  for (${v} rigId in rigById) {`,
    `${indent}    if (incompatible[rigId] || !bindingsByRigId[rigId].length) continue;`,
    `${indent}    ${v} rig = Object.assign({}, rigById[rigId], { pathSkinBindings: bindingsByRigId[rigId] });`,
    `${indent}    ${v} frame = evaluateCompiledRigFk(rig, poseByRigId[rigId], Object.create(null));`,
    `${indent}    if (frame) skinFrames.push({ rig: rig, frame: frame, allowedBoneIds: maskByRigId[rigId] });`,
    `${indent}  }`,
    `${indent}  return skinFrames;`,
    `${indent}}`,
    `${indent}function stepAndApplyMachineLayers(instances${anyT}, dtMs${numT}, reducedMotion${boolT})${boolT} {`,
    `${indent}  stepCharacterPhysicsInstances(instances, dtMs);`,
    `${indent}  ${v} groups${anyT} = Object.create(null);`,
    `${indent}  ${v} groupMeta${anyT} = Object.create(null);`,
    `${indent}  ${l} anyChanged = false;`,
    `${indent}  for (${l} mi = 0; mi < instances.length; mi++) {`,
    `${indent}    ${v} metaInstance = instances[mi];`,
    `${indent}    ${v} metaKey = metaInstance.machine.layerGroupKey;`,
    `${indent}    if (!metaKey) continue;`,
    `${indent}    ${v} meta = groupMeta[metaKey] || (groupMeta[metaKey] = { count: 0, hasExplicitLayer: false });`,
    `${indent}    meta.count++;`,
    `${indent}    if (metaInstance.machine.layer) meta.hasExplicitLayer = true;`,
    `${indent}  }`,
    `${indent}  for (${l} i = 0; i < instances.length; i++) {`,
    `${indent}    ${v} inst = instances[i];`,
    `${indent}    ${l} changed = stepMachineInstance(inst, dtMs);`,
    `${indent}    if (reducedMotion && inst.activeTransition) {`,
    `${indent}      inst.activeTransition.elapsedMs = inst.activeTransition.durationMs;`,
    `${indent}      if (stepMachineInstance(inst, 0)) changed = true;`,
    `${indent}    }`,
    `${indent}    if (changed) anyChanged = true;`,
    `${indent}    ${v} pose = evaluateInstancePose(inst, reducedMotion ? 0 : dtMs);`,
    `${indent}    ${v} groupKey = inst.machine.layerGroupKey;`,
    `${indent}    ${v} metaForInstance = groupKey ? groupMeta[groupKey] : null;`,
    `${indent}    if (!groupKey || (!metaForInstance.hasExplicitLayer && metaForInstance.count <= 1)) { applyPoseToDom(inst, pose, null, null, false); continue; }`,
    `${indent}    ${v} group = groups[groupKey] || (groups[groupKey] = { entries: [], applied: inst.layerAppliedNodeIds });`,
    `${indent}    group.entries.push({ inst: inst, pose: pose, index: i });`,
    `${indent}  }`,
    `${indent}  for (${v} groupKey in groups) {`,
    `${indent}    ${v} group = groups[groupKey];`,
    `${indent}    ${v} composed = composeMachineLayerPoses(group.entries);`,
    `${indent}    if (group.entries.length) applyPoseToDom(group.entries[0].inst, composed.pose, group.applied, composed.baseNodes, true, composeMachineLayerRigSkinFrames(group.entries));`,
    `${indent}  }`,
    `${indent}  return anyChanged;`,
    `${indent}}`,
    `${indent}function buildSnapshots(instances${anyT})${anyT} {`,
    `${indent}  return instances.map(function (inst${anyT}) {`,
    `${indent}    ${v} m = inst.machine;`,
    `${indent}    ${v} curSt = inst.statesById[inst.activeStateId];`,
    `${indent}    ${v} tr = inst.activeTransition;`,
    `${indent}    return {`,
    `${indent}      scopeKey: m.scopeKey,`,
    `${indent}      machineId: m.machineId,`,
    `${indent}      machineName: m.machineName,`,
    `${indent}      scopeKind: m.scopeKind,`,
    `${indent}      instanceId: m.instanceId,`,
    `${indent}      instanceName: m.instanceName,`,
    `${indent}      activeStateId: inst.activeStateId,`,
    `${indent}      activeStateName: curSt ? curSt.name : (inst.activeStateId || ""),`,
    `${indent}      activeBlendMode: curSt ? (curSt.blendMode || "override") : "override",`,
    `${indent}      activeStateTimeMs: Math.round(inst.activeStateTimeMs),`,
    `${indent}      exited: inst.exited,`,
    `${indent}      layerWeight: resolveInstanceLayerWeight(inst),`,
    `${indent}      layerWeightTarget: inst.layerWeightTarget,`,
    `${indent}      layerWeightTransitionProgress: inst.layerWeightTransition ? Math.min(1, inst.layerWeightTransition.elapsedMs / inst.layerWeightTransition.durationMs) : null,`,
    `${indent}      transition: tr ? {`,
    `${indent}        fromStateId: tr.fromStateId,`,
    `${indent}        toStateId: tr.toStateId,`,
    `${indent}        fromStateName: (inst.statesById[tr.fromStateId] && inst.statesById[tr.fromStateId].name) || tr.fromStateId,`,
    `${indent}        toStateName: (inst.statesById[tr.toStateId] && inst.statesById[tr.toStateId].name) || tr.toStateId,`,
    `${indent}        progress: tr.durationMs > 0 ? Math.max(0, Math.min(1, tr.elapsedMs / tr.durationMs)) : 1`,
    `${indent}      } : null,`,
    `${indent}      states: m.states.map(function (s${anyT}) { return { id: s.id, name: s.name }; }),`,
    `${indent}      parameters: m.parameters.map(function (p${anyT}) {`,
    `${indent}        return {`,
    `${indent}          id: p.id, name: p.name, type: p.type,`,
    `${indent}          value: p.type === "trigger" ? null : inst.params[p.id],`,
    `${indent}          min: p.min, max: p.max`,
    `${indent}        };`,
    `${indent}      })`,
    `${indent}    };`,
    `${indent}  });`,
    `${indent}}`,
    `${indent}function buildCharacterPhysicsSnapshots(instances${anyT})${anyT} {`,
    `${indent}  return instances.map(function (inst${anyT}) {`,
    `${indent}    ${v} runtime = inst.characterPhysics;`,
    `${indent}    if (!runtime) return { scopeKey: inst.machine.scopeKey, machineId: inst.machine.machineId, active: false };`,
    `${indent}    return {`,
    `${indent}      scopeKey: inst.machine.scopeKey,`,
    `${indent}      machineId: inst.machine.machineId,`,
    `${indent}      active: true,`,
    `${indent}      geometry: {`,
    `${indent}        coordinateScaleX: runtime.coordinateScaleX,`,
    `${indent}        coordinateScaleY: runtime.coordinateScaleY,`,
    `${indent}        bodyWidth: runtime.config.body.width,`,
    `${indent}        bodyHeight: runtime.config.body.height,`,
    `${indent}        scopeRect: runtime.scopeElement && runtime.scopeElement.getBoundingClientRect ? (function () { var rect = runtime.scopeElement.getBoundingClientRect(); return { left: rect.left, top: rect.top, width: rect.width, height: rect.height }; })() : null`,
    `${indent}      },`,
    `${indent}      state: {`,
    `${indent}        spawnPosition: { x: runtime.state.spawnPosition.x, y: runtime.state.spawnPosition.y },`,
    `${indent}        position: { x: runtime.state.position.x, y: runtime.state.position.y },`,
    `${indent}        velocity: { x: runtime.state.velocity.x, y: runtime.state.velocity.y },`,
    `${indent}        grounded: runtime.state.grounded === true,`,
    `${indent}        groundedColliderId: runtime.state.groundedColliderId || null,`,
    `${indent}        dropThroughRemainingMs: runtime.state.dropThroughRemainingMs,`,
    `${indent}        dropThroughColliderId: runtime.state.dropThroughColliderId || null,`,
    `${indent}        jumpBufferRemainingMs: runtime.state.jumpBufferRemainingMs,`,
    `${indent}        coyoteTimeRemainingMs: runtime.state.coyoteTimeRemainingMs,`,
    `${indent}        tick: runtime.state.tick,`,
    `${indent}        overlappingSensorIds: Array.isArray(runtime.state.overlappingSensorIds) ? runtime.state.overlappingSensorIds.slice() : []`,
    `${indent}      },`,
    `${indent}      input: {`,
    `${indent}        held: Object.assign({}, runtime.input && runtime.input.held),`,
    `${indent}        pressed: Object.assign({}, runtime.input && runtime.input.pressed),`,
    `${indent}        released: Object.assign({}, runtime.input && runtime.input.released)`,
    `${indent}      },`,
    `${indent}      sampling: {`,
    `${indent}        measuredAt: runtime.measuredAt,`,
    `${indent}        refreshInterval: runtime.refreshInterval,`,
    `${indent}        colliders: (runtime.world || []).map(function (collider${anyT}) {`,
    `${indent}          return { id: collider.id, x: collider.x, y: collider.y, width: collider.width, height: collider.height, sensor: collider.sensor === true, oneWay: collider.oneWay === true, velocityX: collider.velocityX || 0, velocityY: collider.velocityY || 0, motionDeltaX: collider.motionDeltaX || 0, motionDeltaY: collider.motionDeltaY || 0 };`,
    `${indent}        })`,
    `${indent}      }`,
    `${indent}    };`,
    `${indent}  });`,
    `${indent}}`,
    `${indent}function resolveTargetInstances(instances${anyT}, cmd${anyT})${anyT} {`,
    `${indent}  if (!cmd) return [];`,
    `${indent}  if (cmd.scopeKey) {`,
    `${indent}    return instances.filter(function (it${anyT}) { return it.machine.scopeKey === cmd.scopeKey; });`,
    `${indent}  }`,
    `${indent}  ${v} instId = typeof cmd.instanceId === "string" ? cmd.instanceId.trim() : "";`,
    `${indent}  ${v} mId = typeof cmd.machineId === "string" ? cmd.machineId.trim() : "";`,
    `${indent}  if (instId) {`,
    `${indent}    ${v} scoped = instances.filter(function (it${anyT}) { return it.machine.instanceId === instId && (!mId || it.machine.machineId === mId); });`,
    `${indent}    if (scoped.length) return scoped;`,
    `${indent}  }`,
    `${indent}  if (mId) {`,
    `${indent}    ${v} byId = instances.filter(function (it${anyT}) { return it.machine.machineId === mId || it.machine.machineName === mId; });`,
    `${indent}    if (byId.length) return byId;`,
    `${indent}  }`,
    `${indent}  return instances.length ? [instances[0]] : [];`,
    `${indent}}`,
    `${indent}function applyDispatchCommand(instances${anyT}, cmd${anyT})${boolT} {`,
    `${indent}  ${v} targets = resolveTargetInstances(instances, cmd);`,
    `${indent}  if (!targets.length) return false;`,
    `${indent}  ${v} action = cmd.action || "set-param";`,
    `${indent}  ${l} mutated = false;`,
    `${indent}  for (${l} i = 0; i < targets.length; i++) {`,
    `${indent}    ${v} inst = targets[i];`,
    `${indent}    if (action === "reset") {`,
    `${indent}      inst.activeStateId = inst.machine.defaultStateId;`,
    `${indent}      inst.activeStateTimeMs = 0;`,
    `${indent}      inst.exited = false;`,
    `${indent}      inst.exitHeldPose = null;`,
    `${indent}      inst.exitHeldBonePoses = null;`,
    `${indent}      inst.activeTransition = null;`,
    `${indent}      inst.pendingTriggers = [];`,
    `${indent}      if (inst.characterPhysics) {`,
    `${indent}        var physicsRuntime = inst.characterPhysics;`,
    `${indent}        physicsRuntime.rig.rootAnchorX = physicsRuntime.baseRootAnchorX;`,
    `${indent}        physicsRuntime.rig.rootAnchorY = physicsRuntime.baseRootAnchorY;`,
    `${indent}        inst.characterPhysics = createCharacterPhysicsRuntime(inst.machine);`,
    `${indent}      }`,
    `${indent}      inst.secondaryMotionState = inst.hasSecondaryMotion ? rigSecondaryMotionKernel.createState() : null;`,
    `${indent}      for (${l} pi = 0; pi < inst.machine.parameters.length; pi++) {`,
    `${indent}        ${v} mp = inst.machine.parameters[pi];`,
    `${indent}        if (mp.type === "boolean") inst.params[mp.id] = Boolean(mp.defaultValue);`,
    `${indent}        else if (mp.type === "number") inst.params[mp.id] = typeof mp.defaultValue === "number" ? mp.defaultValue : 0;`,
    `${indent}      }`,
    `${indent}      mutated = true;`,
    `${indent}      continue;`,
    `${indent}    }`,
    `${indent}    ${v} key = typeof cmd.parameterId === "string" ? cmd.parameterId.trim() : "";`,
    `${indent}    ${v} param = inst.paramsById[key] || inst.paramsByName[key] || inst.paramsByName[key.toLowerCase()];`,
    `${indent}    if (!param) continue;`,
    `${indent}    if (action === "fire-trigger" || param.type === "trigger") {`,
    `${indent}      if (inst.pendingTriggers.indexOf(param.id) === -1) inst.pendingTriggers.push(param.id);`,
    `${indent}      mutated = true;`,
    `${indent}    } else if (param.type === "boolean") {`,
    `${indent}      ${v} rawB = cmd.value;`,
    `${indent}      ${v} nextB = typeof rawB === "boolean" ? rawB : (rawB === "toggle" ? !inst.params[param.id] : (typeof rawB === "string" ? (rawB.toLowerCase() === "true" || rawB === "1") : Boolean(rawB)));`,
    `${indent}      inst.params[param.id] = nextB;`,
    `${indent}      mutated = true;`,
    `${indent}    } else if (param.type === "number") {`,
    `${indent}      ${v} numV = Number(cmd.value);`,
    `${indent}      if (Number.isFinite(numV)) {`,
    `${indent}        ${l} clamped = numV;`,
    `${indent}        if (typeof param.min === "number") clamped = Math.max(param.min, clamped);`,
    `${indent}        if (typeof param.max === "number") clamped = Math.min(param.max, clamped);`,
    `${indent}        inst.params[param.id] = clamped;`,
    `${indent}        mutated = true;`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  return mutated;`,
    `${indent}}`,
  ];
}

function computeStateMachineDocSignature(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Emits a self-contained, zero-eval, CSP-safe State Machine runtime script for
 * Folio's Live Preview iframe and Standalone HTML5 export.
 * Returns `null` when the page has no enabled Page or Component Instance State Machines.
 */
export function buildLivePreviewStateMachineScript(
  project: FolioProject,
  page: FolioPage,
): string | null {
  const machines = compilePageStateMachinesPayload(project, page);
  if (machines.length === 0) return null;

  const safeJson = sanitizeJsText(JSON.stringify(machines));
  const docSignature = computeStateMachineDocSignature(safeJson);
  return [
    '/* Generated by FOLIO Native Animation State Machine Runtime (v1, zero-eval, CSP-safe) */',
    `/* FOLIO_SM_META:count=${machines.length};sig=${docSignature} */`,
    '(function () {',
    `  var MACHINES = ${safeJson};`,
    `  var DOC_SIG = ${JSON.stringify(docSignature)};`,
    '  var scrollDrivenClipTimes = Object.create(null);',
    '  if (!Array.isArray(MACHINES) || !MACHINES.length) return;',
    ...emitStateMachineRuntimeCoreLines('  ', 'js'),
    '  var instances = MACHINES.map(createMachineInstance);',
    '  var cleanupCharacterPhysicsInput = bindCharacterPhysicsInputs(instances);',
    '  if (typeof window !== "undefined") window.addEventListener("pagehide", cleanupCharacterPhysicsInput, { once: true });',
    '  var runtimeId = "folio-sm-" + Math.random().toString(36).slice(2, 10) + "-" + Date.now();',
    '  var receivedRequestCount = 0;',
    '  var lastHandshakeToken = null;',
    '  function postToParent(message) {',
    '    if (typeof window !== "undefined" && window.parent && window.parent !== window && typeof window.parent.postMessage === "function") {',
    '      try {',
    '        window.parent.postMessage(message, "*");',
    '      } catch (e) {}',
    '    }',
    '  }',
    '  try {',
    '  function hasRuntimeApi() {',
    '    return typeof window !== "undefined" && Boolean(window.__FOLIO_SM__);',
    '  }',
    '  function getTrackDiagnostics() {',
    '    var out = [];',
    '    for (var i = 0; i < MACHINES.length; i++) {',
    '      var machine = MACHINES[i];',
    '      var diagnostics = machine.trackDiagnostics || [];',
    '      for (var j = 0; j < diagnostics.length; j++) {',
    '        var diagnostic = Object.assign({}, diagnostics[j]);',
    '        diagnostic.scopeKey = machine.scopeKey;',
    '        diagnostic.machineId = machine.machineId;',
    '        out.push(diagnostic);',
    '      }',
    '    }',
    '    return out;',
    '  }',
    '  function notifyReady() {',
    '    postToParent({',
    '      type: "folio:sm-ready",',
    '      trackDiagnostics: getTrackDiagnostics(),',
    '      runtimeId: runtimeId,',
    '      docSignature: DOC_SIG,',
    '      machineCount: instances.length,',
    '      hasApi: hasRuntimeApi(),',
    '      receivedRequestCount: receivedRequestCount,',
    '      handshakeToken: lastHandshakeToken',
    '    });',
    '  }',
    '  function notifyParent(explicitToken) {',
    '    var token = typeof explicitToken === "string" && explicitToken ? explicitToken : lastHandshakeToken;',
    '    postToParent({',
    '      type: "folio:sm-snapshots",',
    '      runtimeId: runtimeId,',
    '      docSignature: DOC_SIG,',
    '      machineCount: instances.length,',
    '      hasApi: hasRuntimeApi(),',
    '      receivedRequestCount: receivedRequestCount,',
    '      handshakeToken: token,',
    '      snapshots: buildSnapshots(instances),',
    '      trackDiagnostics: getTrackDiagnostics()',
    '    });',
    '  }',
    '  function tickAll(dtMs, forceNotify) {',
    '    var reducedMotion = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;',
    '    var anyChanged = stepAndApplyMachineLayers(instances, dtMs, reducedMotion);',
    '    if (anyChanged || forceNotify) notifyParent(null);',
    '    return anyChanged;',
    '  }',
    '  function applyScrollDrivenStateMachineProgress(event) {',
    '    var detail = event && event.detail;',
    '    if (!detail || typeof detail.clipId !== "string" || !Number.isFinite(detail.timeMs)) return;',
    '    var matched = false;',
    '    for (var i = 0; i < instances.length; i++) {',
    '      var clips = instances[i].machine.clips || Object.create(null);',
    '      for (var clipId in clips) {',
    '        var clip = clips[clipId];',
    '        if (!clip || !clip.scrollDriven || (clip.scrollEventId || clip.id) !== detail.clipId) continue;',
    '        scrollDrivenClipTimes[detail.clipId] = Math.max(0, Math.min(clip.durationMs, detail.timeMs));',
    '        matched = true;',
    '      }',
    '    }',
    '    if (matched) tickAll(0, true);',
    '  }',
    '  if (typeof document !== "undefined" && typeof document.addEventListener === "function") document.addEventListener("folio-scroll-progress", applyScrollDrivenStateMachineProgress);',
    '  var animationLoopPaused = false;',
    '  var animationFrameId = null;',
    '  var animationFrame = null;',
    '  var lastTs = null;',
    '  function pauseAnimationLoop() {',
    '    if (animationLoopPaused) return false;',
    '    animationLoopPaused = true;',
    '    if (animationFrameId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(animationFrameId);',
    '    animationFrameId = null;',
    '    lastTs = null;',
    '    return true;',
    '  }',
    '  function resumeAnimationLoop() {',
    '    if (!animationLoopPaused) return false;',
    '    animationLoopPaused = false;',
    '    lastTs = null;',
    '    if (animationFrame && typeof requestAnimationFrame === "function") animationFrameId = requestAnimationFrame(animationFrame);',
    '    return true;',
    '  }',
    '  var api = {',
    '    dispatch: function (cmd) {',
    '      var ok = applyDispatchCommand(instances, cmd);',
    '      if (ok) tickAll(0, true);',
    '      return ok;',
    '    },',
    '    setParameter: function (scopeOrMachineId, parameterId, value, instanceId) {',
    '      var keyStr = String(scopeOrMachineId || "");',
    '      return api.dispatch({ scopeKey: keyStr.indexOf(":") !== -1 ? keyStr : undefined, machineId: keyStr.indexOf(":") === -1 ? keyStr : undefined, instanceId: instanceId || undefined, action: "set-param", parameterId: parameterId, value: value });',
    '    },',
    '    fireTrigger: function (scopeOrMachineId, parameterId, instanceId) {',
    '      var keyStr = String(scopeOrMachineId || "");',
    '      return api.dispatch({ scopeKey: keyStr.indexOf(":") !== -1 ? keyStr : undefined, machineId: keyStr.indexOf(":") === -1 ? keyStr : undefined, instanceId: instanceId || undefined, action: "fire-trigger", parameterId: parameterId });',
    '    },',
    '    reset: function (scopeOrMachineId, instanceId) {',
    '      if (!scopeOrMachineId && !instanceId) {',
    '        for (var i = 0; i < instances.length; i++) applyDispatchCommand([instances[i]], { scopeKey: instances[i].machine.scopeKey, action: "reset" });',
    '        tickAll(0, true);',
    '        return true;',
    '      }',
    '      var keyStr = String(scopeOrMachineId || "");',
    '      return api.dispatch({ scopeKey: keyStr.indexOf(":") !== -1 ? keyStr : undefined, machineId: keyStr && keyStr.indexOf(":") === -1 ? keyStr : undefined, instanceId: instanceId || undefined, action: "reset" });',
    '    },',
    '    pause: function () { return pauseAnimationLoop(); },',
    '    resume: function () { return resumeAnimationLoop(); },',
    '    step: function (dtMs) { return tickAll(dtMs, false); },',
    '    getSnapshots: function () { return buildSnapshots(instances); },',
    '    getCharacterPhysicsSnapshots: function () { return buildCharacterPhysicsSnapshots(instances); },',
    '    getTrackDiagnostics: function () { return getTrackDiagnostics(); }',
    '  };',
    '  if (typeof window !== "undefined") {',
    '    window.__FOLIO_SM__ = api;',
    '    if (typeof window.addEventListener === "function") {',
    '      window.addEventListener("message", function (ev) {',
    '        var d = ev && ev.data;',
    '        if (!d || typeof d.type !== "string") return;',
    '        if (d.type === "folio:sm-request-snapshots") {',
    '          receivedRequestCount += 1;',
    '          var reqToken = typeof d.handshakeToken === "string" && d.handshakeToken ? d.handshakeToken : null;',
    '          if (reqToken) lastHandshakeToken = reqToken;',
    '          notifyParent(reqToken);',
    '        } else if (d.type === "folio:sm-dispatch" && d.payload) {',
    '          api.dispatch(d.payload);',
    '        }',
    '      });',
    '    }',
    '  }',
    '  function startLoop() {',
    '    notifyReady();',
    '    tickAll(0, true);',
    '    var reduced = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;',
    '    var hasCharacterPhysics = instances.some(function (instance) { return Boolean(instance.characterPhysics); });',
    '    if ((reduced && !hasCharacterPhysics) || typeof requestAnimationFrame !== "function") return;',
    '    function resetAnimationClock() { lastTs = null; }',
    '    if (typeof document !== "undefined" && typeof document.addEventListener === "function") document.addEventListener("visibilitychange", resetAnimationClock);',
    '    if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("blur", resetAnimationClock);',
    '    if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("pagehide", resetAnimationClock);',
    '    if (typeof window !== "undefined" && typeof window.addEventListener === "function") window.addEventListener("pageshow", resetAnimationClock);',
    '    function frame(ts) {',
    '      animationFrameId = null;',
    '      if (animationLoopPaused) return;',
    '      var dt = lastTs === null ? 0 : (ts - lastTs);',
    '      lastTs = ts;',
    '      tickAll(dt, false);',
    '      animationFrameId = requestAnimationFrame(frame);',
    '    }',
    '    animationFrame = frame;',
    '    if (!animationLoopPaused) animationFrameId = requestAnimationFrame(frame);',
    '  }',
    '  if (typeof document !== "undefined" && document.readyState === "loading") {',
    '    notifyReady();',
    '    document.addEventListener("DOMContentLoaded", startLoop, { once: true });',
    '  } else {',
    '    startLoop();',
    '  }',
    '  } catch (err) {',
    '    postToParent({',
    '      type: "folio:sm-error",',
    '      runtimeId: runtimeId,',
    '      docSignature: DOC_SIG,',
    '      error: String(err && err.message ? err.message : err)',
    '    });',
    '  }',
    '})();',
  ].join('\n');
}

/**
 * Emits the standalone `src/motion/useFolioStateMachine.ts` React hook file
 * for exported React TSX projects (`reactCompiler.ts`).
 */
export function buildReactStateMachineHookSource(): string {
  return [
    '// @ts-nocheck -- generated runtime embeds a shared plain-JS physics kernel for CSP-safe parity.',
    '// Generated by FOLIO Native Animation State Machine Runtime (v1)',
    "import { useEffect } from 'react';",
    'const scrollDrivenClipTimes: Record<string, number> = Object.create(null);',
    '',
    'export interface FolioStateMachineTrackDiagnostic {',
    "  readonly severity: 'warning';",
    "  readonly code: 'unsupported-property' | 'missing-target';",
    '  readonly clipId: string;',
    '  readonly trackId: string;',
    '  readonly targetNodeId: string;',
    '  readonly property: string;',
    '  readonly message: string;',
    '}',
    '',
    'export interface FolioCompiledStateMachine {',
    '  readonly scopeKey: string;',
    '  readonly machineId: string;',
    '  readonly machineName: string;',
    "  readonly scopeKind: 'page' | 'component-instance';",
    '  readonly instanceId: string | null;',
    '  readonly instanceName: string | null;',
    '  readonly instanceDocumentSize?: { readonly width: number; readonly height: number };',
    '  readonly characterPhysics?: { readonly enabled: boolean; readonly rigId?: string; readonly body: { readonly width: number; readonly height: number }; readonly keyBindings?: Readonly<Record<string, string>>; readonly [key: string]: unknown };',
    '  readonly layer?: { readonly weight: number; readonly weightParameterId?: string; readonly weightTransitionMs?: number; readonly weightEasingBezier?: readonly [number, number, number, number]; readonly priority: number; readonly blendMode?: "override" | "additive"; readonly boneMask?: Readonly<Record<string, readonly string[]>> };',
    '  readonly layerGroupKey?: string;',
    '  readonly defaultStateId: string;',
    "  readonly exitBehavior: 'hold-last-pose' | 'reset-to-rest' | 'restart-entry';",
    '  readonly parameters: readonly Record<string, unknown>[];',
    '  readonly states: readonly Record<string, unknown>[];',
    '  readonly transitions: readonly Record<string, unknown>[];',
    '  readonly clips: Readonly<Record<string, unknown>>;',
    '  readonly baseNodes: Readonly<Record<string, unknown>>;',
    '  readonly trackDiagnostics?: readonly FolioStateMachineTrackDiagnostic[];',
    '  readonly rigs?: readonly Record<string, unknown>[];',
    '}',
    '',
    'export interface FolioStateMachineDispatchCommand {',
    '  readonly scopeKey?: string;',
    '  readonly instanceId?: string;',
    '  readonly machineId?: string;',
    "  readonly action: 'set-param' | 'fire-trigger' | 'reset';",
    '  readonly parameterId?: string;',
    '  readonly value?: boolean | number | string;',
    '}',
    '',
    'declare global {',
    '  interface Window {',
    '    __FOLIO_SM__?: {',
    '      dispatch: (cmd: FolioStateMachineDispatchCommand) => boolean;',
    '      setParameter: (scopeOrMachineId: string, parameterId: string, value: boolean | number | string) => boolean;',
    '      fireTrigger: (scopeOrMachineId: string, parameterId: string) => boolean;',
    '      reset: (scopeOrMachineId?: string) => boolean;',
    '      pause: () => boolean;',
    '      resume: () => boolean;',
    '      step: (dtMs: number) => boolean;',
    '      getSnapshots: () => readonly Record<string, unknown>[];',
    '      getCharacterPhysicsSnapshots: () => readonly Record<string, unknown>[];',
    '      getTrackDiagnostics: () => readonly (FolioStateMachineTrackDiagnostic & { readonly scopeKey: string; readonly machineId: string })[];',
    '    };',
    '  }',
    '}',
    '',
    ...emitStateMachineRuntimeCoreLines('', 'ts'),
    '',
    'export function useFolioStateMachine(machines: readonly FolioCompiledStateMachine[]): void {',
    '  useEffect(() => {',
    '    if (!Array.isArray(machines) || machines.length === 0) return;',
    '    const instances = machines.map(createMachineInstance);',
    '    const cleanupCharacterPhysicsInput = bindCharacterPhysicsInputs(instances);',
    '    const hasCharacterPhysics = instances.some((instance: any) => Boolean(instance.characterPhysics));',
    '    let rafId: number | null = null;',
    '    let lastTs: number | null = null;',
    '    let loopPaused = false;',
    '    let frameCallback: ((ts: number) => void) | null = null;',
    '    const resetAnimationClock = (): void => { lastTs = null; };',
    "    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('visibilitychange', resetAnimationClock);",
    "    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('blur', resetAnimationClock);",
    "    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('pagehide', resetAnimationClock);",
    "    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('pageshow', resetAnimationClock);",
    '    const tickAll = (dtMs: number): boolean => stepAndApplyMachineLayers(instances, dtMs, false);',
    '    const onScrollProgress = (event: Event): void => {',
    '      const detail = (event as CustomEvent<{ clipId?: string; timeMs?: number }>).detail;',
    '      if (!detail || typeof detail.clipId !== "string" || typeof detail.timeMs !== "number" || !Number.isFinite(detail.timeMs)) return;',
    '      let matched = false;',
    '      for (let i = 0; i < instances.length; i += 1) {',
    '        const clips = instances[i].machine.clips as Record<string, { scrollDriven?: boolean; scrollEventId?: string; id?: string; durationMs?: number }>;',
    '        for (const clipId of Object.keys(clips)) {',
    '          const clip = clips[clipId];',
    '          if (!clip?.scrollDriven || (clip.scrollEventId || clip.id || clipId) !== detail.clipId) continue;',
    '          scrollDrivenClipTimes[detail.clipId] = Math.max(0, Math.min(clip.durationMs ?? 0, detail.timeMs));',
    '          matched = true;',
    '        }',
    '      }',
    '      if (matched) tickAll(0);',
    '    };',
    "    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') document.addEventListener('folio-scroll-progress', onScrollProgress);",
    '    const api = {',
    '      dispatch: (cmd: FolioStateMachineDispatchCommand): boolean => {',
    '        const ok = applyDispatchCommand(instances, cmd);',
    '        if (ok) tickAll(0);',
    '        return ok;',
    '      },',
    '      setParameter: (scopeOrMachineId: string, parameterId: string, value: boolean | number | string, instanceId?: string): boolean =>',
    '        api.dispatch({',
    "          scopeKey: scopeOrMachineId.includes(':') ? scopeOrMachineId : undefined,",
    "          machineId: !scopeOrMachineId.includes(':') ? scopeOrMachineId : undefined,",
    '          instanceId,',
    "          action: 'set-param',",
    '          parameterId,',
    '          value,',
    '        }),',
    '      fireTrigger: (scopeOrMachineId: string, parameterId: string, instanceId?: string): boolean =>',
    '        api.dispatch({',
    "          scopeKey: scopeOrMachineId.includes(':') ? scopeOrMachineId : undefined,",
    "          machineId: !scopeOrMachineId.includes(':') ? scopeOrMachineId : undefined,",
    '          instanceId,',
    "          action: 'fire-trigger',",
    '          parameterId,',
    '        }),',
    '      reset: (scopeOrMachineId?: string, instanceId?: string): boolean => {',
    '        if (!scopeOrMachineId && !instanceId) {',
    '          for (let i = 0; i < instances.length; i += 1) {',
    "            applyDispatchCommand([instances[i]], { scopeKey: instances[i].machine.scopeKey, action: 'reset' });",
    '          }',
    '          tickAll(0);',
    '          return true;',
    '        }',
    '        return api.dispatch({',
    "          scopeKey: scopeOrMachineId && scopeOrMachineId.includes(':') ? scopeOrMachineId : undefined,",
    "          machineId: scopeOrMachineId && !scopeOrMachineId.includes(':') ? scopeOrMachineId : undefined,",
    '          instanceId,',
    "          action: 'reset',",
    '        });',
    '      },',
    '      pause: (): boolean => {',
    '        if (loopPaused) return false;',
    '        loopPaused = true;',
    "        if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);",
    '        rafId = null;',
    '        lastTs = null;',
    '        return true;',
    '      },',
    '      resume: (): boolean => {',
    '        if (!loopPaused) return false;',
    '        loopPaused = false;',
    '        lastTs = null;',
    "        if (frameCallback && typeof requestAnimationFrame === 'function') rafId = requestAnimationFrame(frameCallback);",
    '        return true;',
    '      },',
    '      step: (dtMs: number): boolean => tickAll(dtMs),',
    '      getSnapshots: () => buildSnapshots(instances),',
    '      getCharacterPhysicsSnapshots: () => buildCharacterPhysicsSnapshots(instances),',
    '      getTrackDiagnostics: () => machines.flatMap((machine) => (machine.trackDiagnostics ?? []).map((diagnostic: FolioStateMachineTrackDiagnostic) => ({ ...diagnostic, scopeKey: machine.scopeKey, machineId: machine.machineId }))),',
    '    };',
    "    if (typeof window !== 'undefined') {",
    '      window.__FOLIO_SM__ = api;',
    '    }',
    '    tickAll(0);',
    "    const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;",
    "    if ((!reduced || hasCharacterPhysics) && typeof requestAnimationFrame === 'function') {",
    '      const frame = (ts: number) => {',
    '        rafId = null;',
    '        if (loopPaused) return;',
    '        const dt = lastTs === null ? 0 : ts - lastTs;',
    '        lastTs = ts;',
    '        tickAll(dt);',
    '        rafId = requestAnimationFrame(frame);',
    '      };',
    '      frameCallback = frame;',
    '      if (!loopPaused) rafId = requestAnimationFrame(frame);',
    '    }',
    '    return () => {',
    '      cleanupCharacterPhysicsInput();',
    "      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);",
    "      if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {",
    "        document.removeEventListener('visibilitychange', resetAnimationClock);",
    "        document.removeEventListener('folio-scroll-progress', onScrollProgress);",
    '      }',
    "      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('blur', resetAnimationClock);",
    "      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('pagehide', resetAnimationClock);",
    "      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') window.removeEventListener('pageshow', resetAnimationClock);",
    '      for (const key of Object.keys(scrollDrivenClipTimes)) delete scrollDrivenClipTimes[key];',
    "      if (typeof window !== 'undefined' && window.__FOLIO_SM__ === api) {",
    '        delete window.__FOLIO_SM__;',
    '      }',
    '    };',
    '  }, [machines]);',
    '}',
    '',
  ].join('\n');
}
