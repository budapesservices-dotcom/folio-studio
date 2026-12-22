/** State graph serialization and deterministic payload compilation. */
import { getProjectDesignTokens } from '../../../core/document/tokens';
import { resolveComponentInstanceNodes } from '../../../core/document/components';
import { buildScopedComponentClipId } from '../clipResolver';
import { type AnimationClip, type AnimationEasing, type AnimationStateMachine, type AnimationTrack, type BonePose, type ComponentDefinition, type DesignNode, type FolioPage, type FolioProject, type RigDefinition, type StateMachineCharacterPhysicsKeyBindings, type VectorAnchorPoint } from '../../../core/document/types';
import { applyAutoLayoutToNodes } from '../../layout/autoLayout';
import { compileBoneTrackToRuntime, compileDocumentBoneRigs, encodeBoneEasingSpec, type CompiledBoneTrack } from '../boneRigCodegen';
import { easingToCubicBezier } from '../easing';
import { compileMorphTrack, type CompiledMorphTrack } from '../codegen';
import { sortKeyframes } from '../evaluator/interpolation';
import { DEFAULT_CHARACTER_PHYSICS_KEY_BINDINGS } from '../../physics/characterPhysics';
import { getDefaultNodePropertyValue } from '../evaluator/properties';
import { evaluateFacialAnimation, sampleVisemesFromPhonemes } from '../facialAnimation';
import type { CompiledStateMachineTrack, CompiledStateMachineMotionPath, CompiledStateMachineClip, CompiledStateMachineTrackDiagnostic, CompiledStateMachineBaseNode, CompiledStateMachineIkConstraint, CompiledStateMachineAimConstraint, CompiledStateMachineFollowConstraint, CompiledStateMachinePayload } from '../stateMachineCodegen';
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
    for (const [emittedId, rigBase] of Object.entries(compiledRigsResult.baseNodes).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0,
    )) {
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
              ? { boneMask: Object.fromEntries(Object.entries(machine.layer.boneMask).sort(([left], [right]) =>
                left < right ? -1 : left > right ? 1 : 0,
              ).map(([rigId, boneIds]) => [rigId, [...boneIds]])) }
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