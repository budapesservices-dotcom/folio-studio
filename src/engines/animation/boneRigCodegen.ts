/**
 * FOLIO Native Bone Rig FK — Web & React Runtime Codegen (v1).
 *
 * Compiles canonical `.flop` v2 `RigDefinition`s and `AnimationClip.boneTracks`
 * into deterministic, zero-eval, CSP-safe runtime payloads and scripts shared across:
 *   1. Live Preview iframe (`buildLivePreviewHtml`)
 *   2. Standalone HTML5 export & Static HTML/CSS bundles (`compilePageHtmlCss`)
 *   3. Exported React TSX projects (`src/motion/useFolioBoneRig.ts`)
 *   4. State Machine Pre-FK Bone Cross-Fade runtime (`stateMachineCodegen.ts`)
 *
 * Invariants:
 * - Zero `eval`, zero `new Function`, zero `innerHTML`, strict CSP compliance.
 * - Bit-aligned 2D affine FK math (`T * R * S`, `+X` right, `+Y` down, clockwise deg)
 *   matching `src/engines/rig/fkEvaluator.ts` (`fixed`, `hinge`, `slider`, `free`,
 *   `anchor`, `rigid`, `stretch`, `squashStretch`, `rootAnchor.pinned`, rigid bindings).
 * - Precedence: If a Page or Component Instance has an enabled Animation State Machine,
 *   the State Machine is the sole rig orchestrator for that scope (no double-driving).
 * - Fault isolation: Broken/cyclic rigs are skipped without disrupting valid sibling rigs.
 */

import { resolveComponentInstanceNodes } from '../../core/document/components';
import { getProjectDesignTokens } from '../../core/document/tokens';
import type {
  AnimationClip,
  AnimationEasing,
  BoneAnimationTrack,
  BonePose,
  BoneElasticSpringSettings,
  ComponentDefinition,
  DesignNode,
  FolioPage,
  FolioProject,
  RigDefinition,
} from '../../core/document/types';
import { sanitizeJsText } from '../codegen/sanitize';
import { applyAutoLayoutToNodes } from '../layout/autoLayout';
import {
  emitCssTransformToInverseSvgHelperLines,
  emitCssTransformToSvgHelperLines,
  emitDomMaskSyncHelperLines,
} from '../prototype/codegenHelpers';
import {
  CAP_ANCHOR,
  CAP_RIGID,
  CAP_SQUASH_STRETCH,
  CAP_STRETCH,
  JOINT_FREE,
  JOINT_HINGE,
  JOINT_SLIDER,
  getPreparedRig,
} from '../rig/preparedRig';
import { clipHasBoneKeyframes, sortBoneKeyframes } from './boneAnimation';
import { compilePathSkinBindingsForRig, emitPathSkinningRuntimeLines } from './pathSkinningCodegen';
import {
  buildScopedComponentClipId,
  getClipCssClassName,
  resolveComponentClipsPlaybackPolicy,
} from './clipResolver';
import {
  evaluateEasing,
  getEasingPresetDefinition,
  isCubicBezierEasing,
} from './easing';

export type CompiledBoneEasingSpec =
  | 'linear'
  | { readonly t: 'cb'; readonly b: readonly [number, number, number, number] }
  | { readonly t: 'lut'; readonly y: readonly number[] };

export interface CompiledBoneRigBone {
  readonly id: string;
  readonly parentIndex: number;
  readonly attachRatio: number;
  readonly restX: number;
  readonly restY: number;
  readonly restRotDeg: number;
  readonly restLength: number;
  readonly restScaleX: number;
  readonly restScaleY: number;
  readonly jointCode: number;
  readonly sliderAxisX: number;
  readonly sliderAxisY: number;
  readonly minRotDeg: number | null;
  readonly maxRotDeg: number | null;
  readonly minTx: number | null;
  readonly maxTx: number | null;
  readonly minTy: number | null;
  readonly maxTy: number | null;
  readonly minSlide: number | null;
  readonly maxSlide: number | null;
  readonly minStretch: number;
  readonly maxStretch: number;
  readonly capabilityFlags: number;
  readonly elasticSpringSettings?: BoneElasticSpringSettings;
}

export interface CompiledBoneRigBinding {
  readonly boneIndex: number;
  readonly targetNodeId: string;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly rotationOffsetDeg: number;
  readonly inheritScale: boolean;
  readonly bindWidth: number;
  readonly bindHeight: number;
}

export interface CompiledBoneRig {
  readonly id: string;
  readonly rootBoneId: string;
  readonly rootAnchorX: number;
  readonly rootAnchorY: number;
  readonly rootAnchorRotDeg: number;
  readonly rootAnchorPinned: boolean;
  readonly bones: readonly CompiledBoneRigBone[];
  readonly bindings: readonly CompiledBoneRigBinding[];
  readonly pathSkinBindings: ReturnType<typeof compilePathSkinBindingsForRig>;
}

export interface CompiledBoneTrackKeyframe {
  readonly timeMs: number;
  readonly pose: BonePose;
  readonly easing: CompiledBoneEasingSpec;
}

export interface CompiledBoneTrack {
  readonly rigId: string;
  readonly boneId: string;
  readonly keyframes: readonly CompiledBoneTrackKeyframe[];
}

export interface CompiledBoneClip {
  readonly id: string;
  readonly className: string;
  readonly durationMs: number;
  readonly loop: boolean;
  readonly autoplay: boolean;
  /** Scroll-driven clips are sampled only by the shared FOLIO scroll clock. */
  readonly scrollDriven?: boolean;
  readonly boneTracks: readonly CompiledBoneTrack[];
}

export interface CompiledBoneRigBaseNode {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly rotation: number;
}

export interface CompiledBoneRigScopePayload {
  readonly scopeKey: string;
  readonly scopeKind: 'page' | 'component-instance';
  readonly instanceId: string | null;
  readonly rigs: readonly CompiledBoneRig[];
  readonly clips: readonly CompiledBoneClip[];
  readonly baseNodes: Readonly<Record<string, CompiledBoneRigBaseNode>>;
}

function roundCompileNum(value: number, decimals = 6): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** decimals;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundCompileLimit(value: number, decimals = 4): number | null {
  return Number.isFinite(value) ? roundCompileNum(value, decimals) : null;
}

/**
 * Encodes any Folio `AnimationEasing` (68 presets, custom cubic-bezier, physics,
 * steps, or multi-point curves) into a compact, zero-eval runtime curve spec.
 */
export function encodeBoneEasingSpec(easing: AnimationEasing | undefined): CompiledBoneEasingSpec {
  if (!easing || easing === 'linear') return 'linear';
  if (isCubicBezierEasing(easing)) {
    return {
      t: 'cb',
      b: [
        roundCompileNum(easing.p1[0], 4),
        roundCompileNum(easing.p1[1], 4),
        roundCompileNum(easing.p2[0], 4),
        roundCompileNum(easing.p2[1], 4),
      ],
    };
  }
  if (typeof easing === 'string') {
    const preset = getEasingPresetDefinition(easing);
    if (preset?.bezier) {
      return {
        t: 'cb',
        b: [
          roundCompileNum(preset.bezier[0], 4),
          roundCompileNum(preset.bezier[1], 4),
          roundCompileNum(preset.bezier[2], 4),
          roundCompileNum(preset.bezier[3], 4),
        ],
      };
    }
  }
  const steps = 64;
  const y: number[] = [];
  for (let i = 0; i <= steps; i += 1) {
    y.push(roundCompileNum(evaluateEasing(easing, i / steps), 5));
  }
  return { t: 'lut', y };
}

/**
 * Compiles one `BoneAnimationTrack` into sorted keyframes with encoded easing specs.
 */
export function compileBoneTrackToRuntime(track: BoneAnimationTrack): CompiledBoneTrack | null {
  if (!track.keyframes || track.keyframes.length === 0) return null;
  const sorted = sortBoneKeyframes(track.keyframes);
  return {
    rigId: track.rigId,
    boneId: track.boneId,
    keyframes: sorted.map((kf) => ({
      timeMs: kf.timeMs,
      pose: { ...kf.pose },
      easing: encodeBoneEasingSpec(kf.easing),
    })),
  };
}

/**
 * Compiles valid `RigDefinition`s for a document scope (Page or Component Instance)
 * using FOLIO's cached `PreparedRig` (parent-before-child topological order, fault
 * isolation on broken/cyclic rigs) and collects base geometry for every bound node.
 */
export function compileDocumentBoneRigs(
  rigs: readonly RigDefinition[] | undefined,
  nodesById: ReadonlyMap<string, DesignNode>,
  rewriteNodeId?: (nodeId: string) => string,
): {
  readonly rigs: readonly CompiledBoneRig[];
  readonly baseNodes: Record<string, CompiledBoneRigBaseNode>;
} {
  if (!rigs || rigs.length === 0) {
    return { rigs: [], baseNodes: {} };
  }

  const compiledRigs: CompiledBoneRig[] = [];
  const baseNodes: Record<string, CompiledBoneRigBaseNode> = {};

  for (let r = 0; r < rigs.length; r += 1) {
    const rig = rigs[r];
    const prepared = getPreparedRig(rig);
    if (!prepared.valid || prepared.evalCount === 0) continue;

    const bindings: CompiledBoneRigBinding[] = [];
    for (let bi = 0; bi < prepared.validBindings.length; bi += 1) {
      const binding = prepared.validBindings[bi];
      const boneIndex = prepared.validBindingBoneEvalIndices[bi];
      const targetNode = nodesById.get(binding.targetNodeId);
      if (!targetNode || targetNode.visible === false || targetNode.onCanvas === false) continue;

      const emittedNodeId = rewriteNodeId ? rewriteNodeId(targetNode.id) : targetNode.id;
      const bindWidth =
        typeof binding.bindWidth === 'number' && Number.isFinite(binding.bindWidth) && binding.bindWidth > 0
          ? binding.bindWidth
          : targetNode.width;
      const bindHeight =
        typeof binding.bindHeight === 'number' && Number.isFinite(binding.bindHeight) && binding.bindHeight > 0
          ? binding.bindHeight
          : targetNode.height;

      bindings.push({
        boneIndex,
        targetNodeId: emittedNodeId,
        offsetX: roundCompileNum(binding.offsetX, 4),
        offsetY: roundCompileNum(binding.offsetY, 4),
        rotationOffsetDeg: roundCompileNum(binding.rotationOffsetDeg, 4),
        inheritScale: binding.inheritScale !== false,
        bindWidth: roundCompileNum(bindWidth, 3),
        bindHeight: roundCompileNum(bindHeight, 3),
      });

      if (!baseNodes[emittedNodeId]) {
        baseNodes[emittedNodeId] = {
          x: roundCompileNum(targetNode.x, 3),
          y: roundCompileNum(targetNode.y, 3),
          width: roundCompileNum(targetNode.width, 3),
          height: roundCompileNum(targetNode.height, 3),
          rotation: roundCompileNum(targetNode.type === 'group' ? 0 : (targetNode.rotation || 0), 3),
        };
      }
    }

    const pathSkinBindings = compilePathSkinBindingsForRig(rig, nodesById, rewriteNodeId);
    if (bindings.length === 0 && pathSkinBindings.length === 0) continue;

    const sourceBoneById = new Map(rig.bones.map((bone) => [bone.id, bone]));
    const bones: CompiledBoneRigBone[] = [];
    for (let i = 0; i < prepared.evalCount; i += 1) {
      bones.push({
        id: prepared.orderedBoneIds[i],
        parentIndex: prepared.parentEvalIndex[i],
        attachRatio: roundCompileNum(prepared.attachRatios[i], 5),
        restX: roundCompileNum(prepared.restX[i], 4),
        restY: roundCompileNum(prepared.restY[i], 4),
        restRotDeg: roundCompileNum(prepared.restRotDeg[i], 4),
        restLength: roundCompileNum(prepared.restLength[i], 4),
        restScaleX: roundCompileNum(prepared.restScaleX[i], 4),
        restScaleY: roundCompileNum(prepared.restScaleY[i], 4),
        jointCode: prepared.jointCodes[i],
        sliderAxisX: roundCompileNum(prepared.sliderAxisX[i], 5),
        sliderAxisY: roundCompileNum(prepared.sliderAxisY[i], 5),
        minRotDeg: roundCompileLimit(prepared.minRotDeg[i], 4),
        maxRotDeg: roundCompileLimit(prepared.maxRotDeg[i], 4),
        minTx: roundCompileLimit(prepared.minTx[i], 4),
        maxTx: roundCompileLimit(prepared.maxTx[i], 4),
        minTy: roundCompileLimit(prepared.minTy[i], 4),
        maxTy: roundCompileLimit(prepared.maxTy[i], 4),
        minSlide: roundCompileLimit(prepared.minSlide[i], 4),
        maxSlide: roundCompileLimit(prepared.maxSlide[i], 4),
        minStretch: roundCompileNum(prepared.minStretch[i], 4),
        maxStretch: roundCompileNum(prepared.maxStretch[i], 4),
        capabilityFlags: prepared.capabilityFlags[i],
        ...(sourceBoneById.get(prepared.orderedBoneIds[i])?.capabilities.elasticSpring
          ? {
              elasticSpringSettings: {
                mass: roundCompileNum(sourceBoneById.get(prepared.orderedBoneIds[i])?.capabilities.elasticSpringSettings?.mass ?? 1, 4),
                stiffness: roundCompileNum(sourceBoneById.get(prepared.orderedBoneIds[i])?.capabilities.elasticSpringSettings?.stiffness ?? 170, 4),
                damping: roundCompileNum(sourceBoneById.get(prepared.orderedBoneIds[i])?.capabilities.elasticSpringSettings?.damping ?? 24, 4),
                gravityX: roundCompileNum(sourceBoneById.get(prepared.orderedBoneIds[i])?.capabilities.elasticSpringSettings?.gravityX ?? 0, 4),
                gravityY: roundCompileNum(sourceBoneById.get(prepared.orderedBoneIds[i])?.capabilities.elasticSpringSettings?.gravityY ?? 0, 4),
                rotation: sourceBoneById.get(prepared.orderedBoneIds[i])?.capabilities.elasticSpringSettings?.rotation !== false,
                translation: sourceBoneById.get(prepared.orderedBoneIds[i])?.capabilities.elasticSpringSettings?.translation !== false,
                maxTranslationOffsetPx: roundCompileNum(sourceBoneById.get(prepared.orderedBoneIds[i])?.capabilities.elasticSpringSettings?.maxTranslationOffsetPx ?? 240, 4),
                maxRotationOffsetDeg: roundCompileNum(sourceBoneById.get(prepared.orderedBoneIds[i])?.capabilities.elasticSpringSettings?.maxRotationOffsetDeg ?? 180, 4),
              },
            }
          : {}),
      });
    }

    compiledRigs.push({
      id: rig.id,
      rootBoneId: prepared.rootBoneId,
      rootAnchorX: roundCompileNum(prepared.rootAnchorX, 4),
      rootAnchorY: roundCompileNum(prepared.rootAnchorY, 4),
      rootAnchorRotDeg: roundCompileNum(prepared.rootAnchorRotDeg, 4),
      rootAnchorPinned: prepared.rootAnchorPinned,
      bones,
      bindings,
      pathSkinBindings,
    });
  }

  return { rigs: compiledRigs, baseNodes };
}

function pageHasEnabledStateMachine(project: FolioProject, pageId: string): boolean {
  return Boolean(
    project.stateMachines?.some(
      (sm) => (!sm.pageId || sm.pageId === pageId) && sm.enabled !== false && sm.states.length > 0,
    ),
  );
}

function componentHasEnabledStateMachine(component: ComponentDefinition): boolean {
  return Boolean(
    component.stateMachines?.some(
      (sm) => sm.enabled !== false && sm.states.length > 0,
    ),
  );
}

function componentHasLogicControl(project: FolioProject, component: ComponentDefinition): boolean {
  if (!component.nodeLogicEnabled) return false;
  return project.logicGraphs.some(
    (g) => g.scope === 'component' && g.targetId === component.id && g.nodes.length > 0,
  );
}

function compileClipsForRigScope(
  clips: readonly AnimationClip[],
  validRigIds: ReadonlySet<string>,
  options: {
    readonly scopedClipIdPrefix?: string;
    readonly playbackPolicyByClipId?: ReadonlyMap<string, { readonly autoplay: boolean; readonly loop: boolean }>;
  } = {},
): CompiledBoneClip[] {
  const compiled: CompiledBoneClip[] = [];
  for (let i = 0; i < clips.length; i += 1) {
    const clip = clips[i];
    if (!clipHasBoneKeyframes(clip)) continue;
    const boneTracks: CompiledBoneTrack[] = [];
    for (let t = 0; t < (clip.boneTracks ?? []).length; t += 1) {
      const tr = clip.boneTracks![t];
      if (!validRigIds.has(tr.rigId)) continue;
      const compiledTrack = compileBoneTrackToRuntime(tr);
      if (compiledTrack) boneTracks.push(compiledTrack);
    }
    if (boneTracks.length === 0) continue;

    const policy = options.playbackPolicyByClipId?.get(clip.id);
    const scrollDriven = Boolean(clip.scrollTrigger?.enabled);
    const runtimeClipId = options.scopedClipIdPrefix
      ? buildScopedComponentClipId(options.scopedClipIdPrefix, clip.id)
      : clip.id;

    compiled.push({
      id: runtimeClipId,
      className: getClipCssClassName({ id: runtimeClipId, name: clip.name }),
      durationMs: Math.max(1, clip.durationMs),
      loop: scrollDriven ? false : (policy ? policy.loop : Boolean(clip.loop)),
      autoplay: scrollDriven ? false : (policy ? policy.autoplay : Boolean(clip.autoplay)),
      ...(scrollDriven ? { scrollDriven: true } : {}),
      boneTracks,
    });
  }
  return compiled;
}

/**
 * Compiles all standalone Page and per-instance Component Bone Rig animation scopes
 * for `page`. Scopes governed by an enabled Animation State Machine are intentionally
 * omitted here because `stateMachineCodegen` orchestrates their pre-FK rig playback.
 */
export function compilePageBoneRigsPayload(
  project: FolioProject,
  page: FolioPage,
): CompiledBoneRigScopePayload[] {
  const tokens = getProjectDesignTokens(project);
  const solvedPageNodes = page.document.nodes.some((n) => n.layout && n.layout.mode !== 'none')
    ? applyAutoLayoutToNodes(page.document.nodes, undefined, tokens)
    : page.document.nodes;
  const pageNodesById = new Map<string, DesignNode>(solvedPageNodes.map((n) => [n.id, n]));
  const componentsById = new Map<string, ComponentDefinition>(
    project.components.map((c) => [c.id, c]),
  );

  const payloads: CompiledBoneRigScopePayload[] = [];

  // 1. Page-level standalone Bone Rig clips (skipped if Page has an enabled State Machine)
  if (!pageHasEnabledStateMachine(project, page.id) && (page.document.rigs?.length ?? 0) > 0) {
    const { rigs, baseNodes } = compileDocumentBoneRigs(page.document.rigs, pageNodesById);
    if (rigs.length > 0) {
      const validRigIds = new Set(rigs.map((r) => r.id));
      const pageClips = (project.animations ?? []).filter(
        (clip) => !clip.pageId || clip.pageId === page.id,
      );
      const compiledClips = compileClipsForRigScope(pageClips, validRigIds);
      if (compiledClips.length > 0) {
        payloads.push({
          scopeKey: `page:${page.id}`,
          scopeKind: 'page',
          instanceId: null,
          rigs,
          clips: compiledClips,
          baseNodes,
        });
      }
    }
  }

  // 2. Per-instance Component Bone Rig clips (recursive up to depth 8, cycle-safe)
  const visitNodes = (
    nodes: readonly DesignNode[],
    idPrefix: string,
    depth: number,
    visitedComponentIds: ReadonlySet<string>,
  ) => {
    if (depth > 8) return;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node.type !== 'component-instance' || node.visible === false || node.onCanvas === false) {
        continue;
      }
      if (visitedComponentIds.has(node.componentId)) continue;
      const master = componentsById.get(node.componentId);
      if (!master) continue;

      const scopedInstanceId = idPrefix ? `${idPrefix}__${node.id}` : node.id;
      const resolvedChildren = resolveComponentInstanceNodes(node, master, tokens);
      const solvedChildren = resolvedChildren.some((n) => n.layout && n.layout.mode !== 'none')
        ? applyAutoLayoutToNodes(resolvedChildren, undefined, tokens)
        : resolvedChildren;
      const childNodesById = new Map<string, DesignNode>(solvedChildren.map((n) => [n.id, n]));

      if (!componentHasEnabledStateMachine(master) && (master.document.rigs?.length ?? 0) > 0) {
        const { rigs, baseNodes } = compileDocumentBoneRigs(
          master.document.rigs,
          childNodesById,
          (childId) => `${scopedInstanceId}__${childId}`,
        );
        if (rigs.length > 0) {
          const validRigIds = new Set(rigs.map((r) => r.id));
          const hasLogic = componentHasLogicControl(project, master);
          const policyList = resolveComponentClipsPlaybackPolicy(master.animations ?? [], {
            hasLogicControl: hasLogic,
          });
          const policyMap = new Map(
            policyList.map((entry) => [
              entry.clip.id,
              { autoplay: entry.effectiveAutoplay, loop: entry.effectiveLoop },
            ]),
          );
          const compiledClips = compileClipsForRigScope(master.animations ?? [], validRigIds, {
            scopedClipIdPrefix: scopedInstanceId,
            playbackPolicyByClipId: policyMap,
          });
          if (compiledClips.length > 0) {
            payloads.push({
              scopeKey: `instance:${scopedInstanceId}`,
              scopeKind: 'component-instance',
              instanceId: scopedInstanceId,
              rigs,
              clips: compiledClips,
              baseNodes,
            });
          }
        }
      }

      const nextVisited = new Set(visitedComponentIds);
      nextVisited.add(master.id);
      visitNodes(solvedChildren, scopedInstanceId, depth + 1, nextVisited);
    }
  };

  visitNodes(solvedPageNodes, '', 0, new Set());
  return payloads;
}

/**
 * Shared ES5/TS-compatible 2D Bone Rig FK Kernel, bone-track sampler, pre-FK joint-space
 * blender, and GPU-composited DOM transform applier.
 *
 * Consumed by:
 * - `buildLivePreviewBoneRigScript` (JS)
 * - `buildReactBoneRigHookSource` (strict TS)
 * - `stateMachineCodegen.ts` (both JS and strict TS for pre-FK State Machine blending)
 */
export function emitBoneRigFkKernelLines(
  indent: string,
  mode: 'js' | 'ts',
  options: { readonly includePreFkBlend?: boolean } = {},
): string[] {
  const isTs = mode === 'ts';
  const includePreFkBlend = options.includePreFkBlend === true;
  const v = isTs ? 'const' : 'var';
  const l = isTs ? 'let' : 'var';
  const anyT = isTs ? ': any' : '';
  const numT = isTs ? ': number' : '';
  return [
    `${indent}${v} RIG_DEG_TO_RAD = Math.PI / 180;`,
    `${indent}${v} RIG_JOINT_HINGE = ${JOINT_HINGE};`,
    `${indent}${v} RIG_JOINT_SLIDER = ${JOINT_SLIDER};`,
    `${indent}${v} RIG_JOINT_FREE = ${JOINT_FREE};`,
    `${indent}${v} RIG_CAP_ANCHOR = ${CAP_ANCHOR};`,
    `${indent}${v} RIG_CAP_RIGID = ${CAP_RIGID};`,
    `${indent}${v} RIG_CAP_STRETCH = ${CAP_STRETCH};`,
    `${indent}${v} RIG_CAP_SQUASH = ${CAP_SQUASH_STRETCH};`,
    `${indent}function rigSanitize(val${anyT}, fb${numT})${numT} {`,
    `${indent}  return typeof val === "number" && Number.isFinite(val) ? val : fb;`,
    `${indent}}`,
    `${indent}function rigClamp(val${numT}, lo${numT}, hi${numT})${numT} {`,
    `${indent}  if (val < lo) return lo;`,
    `${indent}  if (val > hi) return hi;`,
    `${indent}  return val;`,
    `${indent}}`,
    `${indent}function rigClampOpt(val${numT}, lo${anyT}, hi${anyT})${numT} {`,
    `${indent}  if (typeof lo === "number" && val < lo) return lo;`,
    `${indent}  if (typeof hi === "number" && val > hi) return hi;`,
    `${indent}  return val;`,
    `${indent}}`,
    `${indent}function rigRound(val${numT}, dec${numT})${numT} {`,
    `${indent}  if (!Number.isFinite(val)) return 0;`,
    `${indent}  ${v} f = Math.pow(10, dec);`,
    `${indent}  ${v} r = Math.round(val * f) / f;`,
    `${indent}  return r === 0 ? 0 : r;`,
    `${indent}}`,
    `${indent}function solveBoneBezier(b${anyT}, x${numT})${numT} {`,
    `${indent}  if (x <= 0) return 0;`,
    `${indent}  if (x >= 1) return 1;`,
    `${indent}  ${v} x1 = rigClamp(b[0], 0, 1), y1 = b[1], x2 = rigClamp(b[2], 0, 1), y2 = b[3];`,
    `${indent}  if (Math.abs(x1 - y1) < 1e-6 && Math.abs(x2 - y2) < 1e-6) return x;`,
    `${indent}  ${v} cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;`,
    `${indent}  ${v} cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;`,
    `${indent}  ${l} u = x;`,
    `${indent}  for (${l} i = 0; i < 8; i++) {`,
    `${indent}    ${v} xe = ((ax * u + bx) * u + cx) * u - x;`,
    `${indent}    if (Math.abs(xe) < 1e-6) return ((ay * u + by) * u + cy) * u;`,
    `${indent}    ${v} dx = (3 * ax * u + 2 * bx) * u + cx;`,
    `${indent}    if (Math.abs(dx) < 1e-6) break;`,
    `${indent}    u -= xe / dx;`,
    `${indent}  }`,
    `${indent}  ${l} lo = 0, hi = 1;`,
    `${indent}  u = x;`,
    `${indent}  for (${l} k = 0; k < 18; k++) {`,
    `${indent}    ${v} xv = ((ax * u + bx) * u + cx) * u;`,
    `${indent}    if (Math.abs(xv - x) < 1e-6) break;`,
    `${indent}    if (x > xv) lo = u; else hi = u;`,
    `${indent}    u = 0.5 * (lo + hi);`,
    `${indent}  }`,
    `${indent}  return ((ay * u + by) * u + cy) * u;`,
    `${indent}}`,
    `${indent}function evalBoneEasing(spec${anyT}, x${numT})${numT} {`,
    `${indent}  if (x <= 0) return 0;`,
    `${indent}  if (x >= 1) return 1;`,
    `${indent}  if (!spec || spec === "linear") return x;`,
    `${indent}  if (spec.t === "cb" && spec.b) return solveBoneBezier(spec.b, x);`,
    `${indent}  if (spec.t === "lut" && spec.y && spec.y.length > 1) {`,
    `${indent}    ${v} idx = x * (spec.y.length - 1);`,
    `${indent}    ${v} lo = Math.floor(idx);`,
    `${indent}    ${v} hi = Math.min(spec.y.length - 1, lo + 1);`,
    `${indent}    ${v} frac = idx - lo;`,
    `${indent}    return spec.y[lo] + (spec.y[hi] - spec.y[lo]) * frac;`,
    `${indent}  }`,
    `${indent}  return x;`,
    `${indent}}`,
    `${indent}function lerpBonePose(fromP${anyT}, toP${anyT}, t${numT})${anyT} {`,
    `${indent}  ${v} res${anyT} = Object.create(null);`,
    `${indent}  ${v} a = fromP || Object.create(null);`,
    `${indent}  ${v} b = toP || Object.create(null);`,
    `${indent}  if (a.rotationDeg !== undefined || b.rotationDeg !== undefined) res.rotationDeg = rigRound((a.rotationDeg !== undefined ? a.rotationDeg : 0) + ((b.rotationDeg !== undefined ? b.rotationDeg : 0) - (a.rotationDeg !== undefined ? a.rotationDeg : 0)) * t, 3);`,
    `${indent}  if (a.translateX !== undefined || b.translateX !== undefined) res.translateX = rigRound((a.translateX !== undefined ? a.translateX : 0) + ((b.translateX !== undefined ? b.translateX : 0) - (a.translateX !== undefined ? a.translateX : 0)) * t, 3);`,
    `${indent}  if (a.translateY !== undefined || b.translateY !== undefined) res.translateY = rigRound((a.translateY !== undefined ? a.translateY : 0) + ((b.translateY !== undefined ? b.translateY : 0) - (a.translateY !== undefined ? a.translateY : 0)) * t, 3);`,
    `${indent}  if (a.slide !== undefined || b.slide !== undefined) res.slide = rigRound((a.slide !== undefined ? a.slide : 0) + ((b.slide !== undefined ? b.slide : 0) - (a.slide !== undefined ? a.slide : 0)) * t, 3);`,
    `${indent}  if (a.stretch !== undefined || b.stretch !== undefined) res.stretch = rigClamp(rigRound((a.stretch !== undefined ? a.stretch : 1) + ((b.stretch !== undefined ? b.stretch : 1) - (a.stretch !== undefined ? a.stretch : 1)) * t, 3), 0.05, 20);`,
    `${indent}  if (a.squashStrength !== undefined || b.squashStrength !== undefined) res.squashStrength = rigClamp(rigRound((a.squashStrength !== undefined ? a.squashStrength : 1) + ((b.squashStrength !== undefined ? b.squashStrength : 1) - (a.squashStrength !== undefined ? a.squashStrength : 1)) * t, 3), 0, 2);`,
    `${indent}  return res;`,
    `${indent}}`,
    `${indent}function sampleBoneTrackAtTime(track${anyT}, timeMs${numT})${anyT} {`,
    `${indent}  ${v} kfs = track.keyframes;`,
    `${indent}  if (!kfs || !kfs.length) return null;`,
    `${indent}  if (kfs.length === 1 || timeMs <= kfs[0].timeMs) return Object.assign(Object.create(null), kfs[0].pose);`,
    `${indent}  ${v} last = kfs[kfs.length - 1];`,
    `${indent}  if (timeMs >= last.timeMs) return Object.assign(Object.create(null), last.pose);`,
    `${indent}  ${l} lo = 0, hi = kfs.length - 2;`,
    `${indent}  while (lo <= hi) {`,
    `${indent}    ${v} mid = (lo + hi) >>> 1;`,
    `${indent}    ${v} prev = kfs[mid], next = kfs[mid + 1];`,
    `${indent}    if (timeMs < prev.timeMs) hi = mid - 1;`,
    `${indent}    else if (timeMs > next.timeMs) lo = mid + 1;`,
    `${indent}    else {`,
    `${indent}      ${v} span = next.timeMs - prev.timeMs;`,
    `${indent}      if (span <= 0) return Object.assign(Object.create(null), next.pose);`,
    `${indent}      ${v} rawT = rigClamp((timeMs - prev.timeMs) / span, 0, 1);`,
    `${indent}      return lerpBonePose(prev.pose, next.pose, evalBoneEasing(next.easing, rawT));`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  return Object.assign(Object.create(null), last.pose);`,
    `${indent}}`,
    `${indent}function sampleBoneTracksIntoMap(boneTracks${anyT}, timeMs${numT}, target${anyT})${anyT} {`,
    `${indent}  ${v} out = target || Object.create(null);`,
    `${indent}  if (!boneTracks || !boneTracks.length) return out;`,
    `${indent}  for (${l} i = 0; i < boneTracks.length; i++) {`,
    `${indent}    ${v} tr = boneTracks[i];`,
    `${indent}    ${v} p = sampleBoneTrackAtTime(tr, timeMs);`,
    `${indent}    if (!p) continue;`,
    `${indent}    if (!out[tr.rigId]) out[tr.rigId] = Object.create(null);`,
    `${indent}    ${v} prev = out[tr.rigId][tr.boneId];`,
    `${indent}    out[tr.rigId][tr.boneId] = prev ? Object.assign(Object.create(null), prev, p) : p;`,
    `${indent}  }`,
    `${indent}  return out;`,
    `${indent}}`,
    ...(includePreFkBlend
      ? [
          `${indent}function blendRigPosesPreFk(fromPoses${anyT}, toPoses${anyT}, alpha${numT})${anyT} {`,
          `${indent}  ${v} a = rigClamp(rigSanitize(alpha, 0), 0, 1);`,
          `${indent}  ${v} fMap = fromPoses || Object.create(null);`,
          `${indent}  ${v} tMap = toPoses || Object.create(null);`,
          `${indent}  ${v} rigIds${anyT} = Object.create(null);`,
          `${indent}  for (${v} rk1 in fMap) rigIds[rk1] = true;`,
          `${indent}  for (${v} rk2 in tMap) rigIds[rk2] = true;`,
          `${indent}  ${v} out${anyT} = Object.create(null);`,
          `${indent}  for (${v} rigId in rigIds) {`,
          `${indent}    ${v} fRig = fMap[rigId] || Object.create(null);`,
          `${indent}    ${v} tRig = tMap[rigId] || Object.create(null);`,
          `${indent}    ${v} boneIds${anyT} = Object.create(null);`,
          `${indent}    for (${v} bk1 in fRig) boneIds[bk1] = true;`,
          `${indent}    for (${v} bk2 in tRig) boneIds[bk2] = true;`,
          `${indent}    ${v} rigOut${anyT} = Object.create(null);`,
          `${indent}    for (${v} boneId in boneIds) {`,
          `${indent}      rigOut[boneId] = lerpBonePose(fRig[boneId], tRig[boneId], a);`,
          `${indent}    }`,
          `${indent}    out[rigId] = rigOut;`,
          `${indent}  }`,
          `${indent}  return out;`,
          `${indent}}`,
        ]
      : []),
    `${indent}function evaluateCompiledRigFk(rig${anyT}, rigPoseMap${anyT}, outPoses${anyT})${anyT} {`,
    `${indent}  ${v} bones = rig.bones;`,
    `${indent}  ${v} count = bones.length;`,
    `${indent}  if (!count) return null;`,
    `${indent}  ${v} rootRad = rig.rootAnchorRotDeg * RIG_DEG_TO_RAD;`,
    `${indent}  ${v} rootCos = Math.cos(rootRad);`,
    `${indent}  ${v} rootSin = Math.sin(rootRad);`,
    `${indent}  ${v} worldA = new Float64Array(count);`,
    `${indent}  ${v} worldB = new Float64Array(count);`,
    `${indent}  ${v} worldC = new Float64Array(count);`,
    `${indent}  ${v} worldD = new Float64Array(count);`,
    `${indent}  ${v} worldTx = new Float64Array(count);`,
    `${indent}  ${v} worldTy = new Float64Array(count);`,
    `${indent}  ${v} worldRot = new Float64Array(count);`,
    `${indent}  ${v} effScaleX = new Float64Array(count);`,
    `${indent}  ${v} effScaleY = new Float64Array(count);`,
    `${indent}  for (${l} i = 0; i < count; i++) {`,
    `${indent}    ${v} b = bones[i];`,
    `${indent}    ${v} pose = rigPoseMap ? rigPoseMap[b.id] : undefined;`,
    `${indent}    ${v} jc = b.jointCode;`,
    `${indent}    ${v} flags = b.capabilityFlags;`,
    `${indent}    ${l} dx = 0, dy = 0, dRot = 0;`,
    `${indent}    if (pose) {`,
      `${indent}      if (jc === RIG_JOINT_HINGE) {`,
      `${indent}        dRot = rigClampOpt(rigSanitize(pose.rotationDeg, 0), b.minRotDeg, b.maxRotDeg);`,
      `${indent}      } else if (jc === RIG_JOINT_SLIDER) {`,
      `${indent}        ${v} rawSlide = pose.slide !== undefined ? rigSanitize(pose.slide, 0) : (rigSanitize(pose.translateX, 0) * b.sliderAxisX + rigSanitize(pose.translateY, 0) * b.sliderAxisY);`,
      `${indent}        ${v} clampedSlide = rigClampOpt(rawSlide, b.minSlide, b.maxSlide);`,
      `${indent}        dx = b.sliderAxisX * clampedSlide;`,
      `${indent}        dy = b.sliderAxisY * clampedSlide;`,
      `${indent}      } else if (jc === RIG_JOINT_FREE) {`,
      `${indent}        dx = rigClampOpt(rigSanitize(pose.translateX, 0), b.minTx, b.maxTx);`,
      `${indent}        dy = rigClampOpt(rigSanitize(pose.translateY, 0), b.minTy, b.maxTy);`,
      `${indent}        dRot = rigClampOpt(rigSanitize(pose.rotationDeg, 0), b.minRotDeg, b.maxRotDeg);`,
      `${indent}      }`,
    `${indent}    }`,
    `${indent}    if ((flags & RIG_CAP_ANCHOR) !== 0 || (rig.rootAnchorPinned && b.id === rig.rootBoneId)) {`,
    `${indent}      dx = 0; dy = 0;`,
    `${indent}    }`,
    `${indent}    ${v} isRigid = (flags & RIG_CAP_RIGID) !== 0;`,
    `${indent}    ${v} canStretch = !isRigid && ((flags & RIG_CAP_STRETCH) !== 0 || (flags & RIG_CAP_SQUASH) !== 0);`,
    `${indent}    ${v} hasSquash = !isRigid && (flags & RIG_CAP_SQUASH) !== 0;`,
    `${indent}    ${l} stretchMul = 1, squashMul = 1;`,
    `${indent}    if (canStretch && pose && pose.stretch !== undefined) {`,
    `${indent}      stretchMul = rigClamp(rigSanitize(pose.stretch, 1), b.minStretch, b.maxStretch);`,
    `${indent}    }`,
    `${indent}    if (hasSquash && stretchMul !== 1) {`,
    `${indent}      ${v} strength = rigClamp(rigSanitize(pose ? pose.squashStrength : 1, 1), 0, 2);`,
    `${indent}      squashMul = Math.pow(1 / stretchMul, strength);`,
    `${indent}    }`,
    `${indent}    ${v} sx = b.restScaleX * stretchMul;`,
    `${indent}    ${v} sy = b.restScaleY * squashMul;`,
    `${indent}    ${v} lTx = b.restX + dx;`,
    `${indent}    ${v} lTy = b.restY + dy;`,
    `${indent}    ${v} lRot = b.restRotDeg + dRot;`,
    `${indent}    ${v} lRad = lRot * RIG_DEG_TO_RAD;`,
    `${indent}    ${v} lCos = Math.cos(lRad), lSin = Math.sin(lRad);`,
    `${indent}    ${v} la = lCos * sx, lb = lSin * sx, lc = -lSin * sy, ld = lCos * sy;`,
    `${indent}    ${v} pIdx = b.parentIndex;`,
    `${indent}    ${l} pCos = rootCos, pSin = rootSin, pAttachX = rig.rootAnchorX, pAttachY = rig.rootAnchorY, pWorldRot = rig.rootAnchorRotDeg;`,
    `${indent}    if (pIdx >= 0) {`,
    `${indent}      ${v} attachDist = bones[pIdx].restLength * b.attachRatio;`,
    `${indent}      pAttachX = worldA[pIdx] * attachDist + worldTx[pIdx];`,
    `${indent}      pAttachY = worldB[pIdx] * attachDist + worldTy[pIdx];`,
    `${indent}      pWorldRot = worldRot[pIdx];`,
    `${indent}      ${v} pRad = pWorldRot * RIG_DEG_TO_RAD;`,
    `${indent}      pCos = Math.cos(pRad);`,
    `${indent}      pSin = Math.sin(pRad);`,
    `${indent}    }`,
    `${indent}    worldA[i] = pCos * la - pSin * lb;`,
    `${indent}    worldB[i] = pSin * la + pCos * lb;`,
    `${indent}    worldC[i] = pCos * lc - pSin * ld;`,
    `${indent}    worldD[i] = pSin * lc + pCos * ld;`,
    `${indent}    worldTx[i] = pCos * lTx - pSin * lTy + pAttachX;`,
    `${indent}    worldTy[i] = pSin * lTx + pCos * lTy + pAttachY;`,
    `${indent}    worldRot[i] = pWorldRot + lRot;`,
    `${indent}    effScaleX[i] = sx;`,
    `${indent}    effScaleY[i] = sy;`,
    `${indent}  }`,
    `${indent}  ${v} tailX = new Float64Array(count), tailY = new Float64Array(count);`,
    `${indent}  for (${l} ti = 0; ti < count; ti++) { tailX[ti] = worldA[ti] * bones[ti].restLength + worldTx[ti]; tailY[ti] = worldB[ti] * bones[ti].restLength + worldTy[ti]; }`,
    `${indent}  ${v} bindings = rig.bindings;`,
    `${indent}  for (${l} bi = 0; bi < bindings.length; bi++) {`,
    `${indent}    ${v} bind = bindings[bi];`,
    `${indent}    ${v} idx = bind.boneIndex;`,
    `${indent}    ${v} wCx = worldA[idx] * bind.offsetX + worldC[idx] * bind.offsetY + worldTx[idx];`,
    `${indent}    ${v} wCy = worldB[idx] * bind.offsetX + worldD[idx] * bind.offsetY + worldTy[idx];`,
    `${indent}    ${v} wRot = worldRot[idx] + bind.rotationOffsetDeg;`,
    `${indent}    ${l} nW = bind.bindWidth, nH = bind.bindHeight;`,
    `${indent}    if (bind.inheritScale) {`,
    `${indent}      ${v} bsx = effScaleX[idx], bsy = effScaleY[idx];`,
    `${indent}      if (Math.abs(bsx - 1) > 1e-6 || Math.abs(bsy - 1) > 1e-6) {`,
    `${indent}        if (Math.abs(bsx - bsy) <= 1e-6) {`,
    `${indent}          nW = Math.max(1, bind.bindWidth * bsx);`,
    `${indent}          nH = Math.max(1, bind.bindHeight * bsy);`,
    `${indent}        } else {`,
    `${indent}          ${v} rRad = bind.rotationOffsetDeg * RIG_DEG_TO_RAD;`,
    `${indent}          ${v} rc = Math.cos(rRad), rs = Math.sin(rRad);`,
    `${indent}          nW = Math.max(1, bind.bindWidth * Math.hypot(bsx * rc, bsy * rs));`,
    `${indent}          nH = Math.max(1, bind.bindHeight * Math.hypot(-bsx * rs, bsy * rc));`,
    `${indent}        }`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}    ${v} existing = outPoses[bind.targetNodeId] || Object.create(null);`,
    `${indent}    existing.x = rigRound(wCx - nW / 2, 3);`,
    `${indent}    existing.y = rigRound(wCy - nH / 2, 3);`,
    `${indent}    existing.width = rigRound(nW, 3);`,
    `${indent}    existing.height = rigRound(nH, 3);`,
    `${indent}    existing.rotation = rigRound(wRot, 3);`,
    `${indent}    existing.__isRigPose = true;`,
    `${indent}    outPoses[bind.targetNodeId] = existing;`,
    `${indent}  }`,
    `${indent}  return { headX: worldTx, headY: worldTy, tailX: tailX, tailY: tailY, worldRot: worldRot, worldA: worldA, worldB: worldB, worldC: worldC, worldD: worldD, worldTx: worldTx, worldTy: worldTy };`,
    `${indent}}`,
    `${indent}function computeRigCssTransform(pose${anyT}, base${anyT})${isTs ? ': string' : ''} {`,
    `${indent}  if (!base) return "";`,
    `${indent}  ${v} nW = pose.width !== undefined ? pose.width : base.width;`,
    `${indent}  ${v} nH = pose.height !== undefined ? pose.height : base.height;`,
    `${indent}  ${v} nCx = (pose.x !== undefined ? pose.x : base.x) + nW / 2;`,
    `${indent}  ${v} nCy = (pose.y !== undefined ? pose.y : base.y) + nH / 2;`,
    `${indent}  ${v} bCx = base.x + base.width / 2;`,
    `${indent}  ${v} bCy = base.y + base.height / 2;`,
    `${indent}  ${v} dx = rigRound(nCx - bCx, 2);`,
    `${indent}  ${v} dy = rigRound(nCy - bCy, 2);`,
    `${indent}  ${v} rot = rigRound(pose.rotation !== undefined ? pose.rotation : base.rotation, 2);`,
    `${indent}  ${v} sx = base.width > 0 ? rigRound(nW / base.width, 4) : 1;`,
    `${indent}  ${v} sy = base.height > 0 ? rigRound(nH / base.height, 4) : 1;`,
    `${indent}  ${v} parts${isTs ? ': string[]' : ''} = [];`,
    `${indent}  if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) parts.push("translate(" + dx + "px, " + dy + "px)");`,
    `${indent}  if (Math.abs(rot) > 0.01) parts.push("rotate(" + rot + "deg)");`,
    `${indent}  if (Math.abs(sx - 1) > 0.001 || Math.abs(sy - 1) > 0.001) {`,
    `${indent}    parts.push(Math.abs(sx - sy) <= 0.001 ? ("scale(" + sx + ")") : ("scale(" + sx + ", " + sy + ")"));`,
    `${indent}  }`,
    `${indent}  return parts.length ? parts.join(" ") : "none";`,
    `${indent}}`,
  ];
}

function emitStandaloneBoneRigDriverLines(indent: string, mode: 'js' | 'ts'): string[] {
  const isTs = mode === 'ts';
  const v = isTs ? 'const' : 'var';
  const l = isTs ? 'let' : 'var';
  const anyT = isTs ? ': any' : '';
  const numT = isTs ? ': number' : '';
  const strT = isTs ? ': string' : '';
  const boolT = isTs ? ': boolean' : '';
  const voidT = isTs ? ': void' : '';

  return [
    ...emitCssTransformToSvgHelperLines(mode, indent),
    ...emitCssTransformToInverseSvgHelperLines(mode, indent),
    ...emitDomMaskSyncHelperLines(mode, indent, {
      syncFnName: 'syncRigMaskBaseTransform',
      clearAnimFnName: 'clearRigMaskBaseCssAnimation',
    }),
    ...emitPathSkinningRuntimeLines(indent, mode),
    `${indent}function findRigFolioEl(nodeId${strT})${anyT} {`,
    `${indent}  if (typeof document === "undefined") return null;`,
    `${indent}  ${v} list = document.querySelectorAll("[data-folio-id]");`,
    `${indent}  for (${l} i = 0; i < list.length; i++) {`,
    `${indent}    if (list[i].getAttribute("data-folio-id") === nodeId) return list[i];`,
    `${indent}  }`,
    `${indent}  return null;`,
    `${indent}}`,
    `${indent}function advanceCompiledSpringChannel(channel${anyT}, target${numT}, dt${numT}, mass${numT}, stiffness${numT}, damping${numT}, gravity${numT}, maxOffset${numT})${voidT} {`,
    `${indent}  const offset = channel.value - target;`,
    `${indent}  const position = Math.max(-maxOffset, Math.min(maxOffset, offset)) + target;`,
    `${indent}  const velocity = Math.max(-20000, Math.min(20000, channel.velocity));`,
    `${indent}  const acceleration = (stiffness * (target - position) - damping * velocity) / mass + gravity;`,
    `${indent}  channel.velocity = Math.max(-20000, Math.min(20000, velocity + acceleration * dt));`,
    `${indent}  channel.value = Math.max(target - maxOffset, Math.min(target + maxOffset, position + channel.velocity * dt));`,
    `${indent}}`,
    `${indent}function applyCompiledRigSecondaryMotion(st${anyT}, rig${anyT}, sourcePoses${anyT}, dtMs${numT})${anyT} {`,
    `${indent}  const targets = sourcePoses || Object.create(null);`,
    `${indent}  const output = Object.assign(Object.create(null), targets);`,
    `${indent}  const fixedStep = 1 / 120;`,
    `${indent}  const safeDt = Number.isFinite(dtMs) && dtMs > 0 ? Math.min(dtMs, 250) / 1000 : 0;`,
    `${indent}  for (let i = 0; i < rig.bones.length; i++) {`,
    `${indent}    const bone = rig.bones[i], cfg = bone.elasticSpringSettings;`,
    `${indent}    if (!cfg) continue;`,
    `${indent}    const pose = targets[bone.id] || Object.create(null);`,
    `${indent}    const targetRotation = Number.isFinite(pose.rotationDeg) ? pose.rotationDeg : 0;`,
    `${indent}    const targetX = Number.isFinite(pose.translateX) ? pose.translateX : 0;`,
    `${indent}    const targetY = Number.isFinite(pose.translateY) ? pose.translateY : 0;`,
    `${indent}    const stateKey = rig.id + "::" + bone.id;`,
    `${indent}    const state = st.springStates[stateKey] || (st.springStates[stateKey] = { accumulator: 0, rotation: { value: targetRotation, velocity: 0, initialized: false }, x: { value: targetX, velocity: 0, initialized: false }, y: { value: targetY, velocity: 0, initialized: false } });`,
    `${indent}    const mass = Math.max(0.01, Math.min(100, Number.isFinite(cfg.mass) ? cfg.mass : 1));`,
    `${indent}    const stiffness = Math.max(0, Math.min(5000, Number.isFinite(cfg.stiffness) ? cfg.stiffness : 170));`,
    `${indent}    const damping = Math.max(0, Math.min(500, Number.isFinite(cfg.damping) ? cfg.damping : 24));`,
    `${indent}    const gravityX = Number.isFinite(cfg.gravityX) ? cfg.gravityX : 0;`,
    `${indent}    const gravityY = Number.isFinite(cfg.gravityY) ? cfg.gravityY : 0;`,
    `${indent}    const maxTranslation = Math.max(0.1, Math.min(10000, Number.isFinite(cfg.maxTranslationOffsetPx) ? cfg.maxTranslationOffsetPx : 240));`,
    `${indent}    const maxRotation = Math.max(0.1, Math.min(1440, Number.isFinite(cfg.maxRotationOffsetDeg) ? cfg.maxRotationOffsetDeg : 180));`,
    `${indent}    if (!state.rotation.initialized) { state.rotation.value = targetRotation; state.rotation.velocity = 0; state.rotation.initialized = true; }`,
    `${indent}    if (!state.x.initialized) { state.x.value = targetX; state.x.velocity = 0; state.x.initialized = true; }`,
    `${indent}    if (!state.y.initialized) { state.y.value = targetY; state.y.velocity = 0; state.y.initialized = true; }`,
    `${indent}    state.accumulator = Math.min(state.accumulator + safeDt, fixedStep * 8);`,
    `${indent}    const steps = Math.min(8, Math.floor((state.accumulator + 1e-8) / fixedStep));`,
    `${indent}    state.accumulator = Math.max(0, state.accumulator - steps * fixedStep);`,
    `${indent}    for (let step = 0; step < steps; step++) {`,
    `${indent}      if (cfg.rotation !== false) advanceCompiledSpringChannel(state.rotation, targetRotation, fixedStep, mass, stiffness, damping, 0, maxRotation);`,
    `${indent}      if (cfg.translation !== false) {`,
    `${indent}        advanceCompiledSpringChannel(state.x, targetX, fixedStep, mass, stiffness, damping, gravityX, maxTranslation);`,
    `${indent}        advanceCompiledSpringChannel(state.y, targetY, fixedStep, mass, stiffness, damping, gravityY, maxTranslation);`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}    output[bone.id] = Object.assign({}, pose, cfg.rotation !== false ? { rotationDeg: state.rotation.value } : {}, cfg.translation !== false ? { translateX: state.x.value, translateY: state.y.value } : {});`,
    `${indent}  }`,
    `${indent}  return output;`,
    `${indent}}`,
    `${indent}function createScopeState(scope${anyT}, reduced${boolT})${anyT} {`,
    `${indent}  ${v} clipStates = scope.clips.map(function (clip${anyT}) {`,
    `${indent}    return { clip: clip, playing: Boolean(clip.autoplay) && !reduced, elapsedMs: 0, reverse: false, active: Boolean(clip.autoplay) };`,
    `${indent}  });`,
    `${indent}  return { scope: scope, clipStates: clipStates, springStates: Object.create(null), lastTransforms: Object.create(null), lastPoses: Object.create(null) };`,
    `${indent}}`,
    `${indent}function syncScopeClassStates(scopeStates${anyT}, reduced${boolT})${voidT} {`,
    `${indent}  if (typeof document === "undefined" || !document.documentElement) return;`,
    `${indent}  ${v} root = document.documentElement;`,
    `${indent}  for (${l} s = 0; s < scopeStates.length; s++) {`,
    `${indent}    ${v} st = scopeStates[s];`,
    `${indent}    for (${l} c = 0; c < st.clipStates.length; c++) {`,
    `${indent}      ${v} cs = st.clipStates[c];`,
    `${indent}      if (cs.clip.scrollDriven) { cs.playing = false; continue; }`,
    `${indent}      ${v} cls = cs.clip.className;`,
    `${indent}      ${v} hasPlay = root.classList.contains(cls);`,
    `${indent}      ${v} hasRev = root.classList.contains(cls + "--reverse");`,
    `${indent}      ${v} hasPause = root.classList.contains(cls + "--paused");`,
    `${indent}      ${v} hasStop = root.classList.contains(cls + "--stopped");`,
    `${indent}      cs.reverse = hasRev;`,
    `${indent}      if (hasStop) { cs.playing = false; cs.active = false; cs.elapsedMs = 0; st.springStates = Object.create(null); continue; }`,
    `${indent}      if (hasPause) { cs.playing = false; cs.active = true; continue; }`,
    `${indent}      if (hasPlay || cs.clip.autoplay) {`,
    `${indent}        cs.active = true;`,
    `${indent}        if (!reduced) cs.playing = true;`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function evaluateAndApplyScope(st${anyT}, dtMs${numT})${voidT} {`,
    `${indent}  ${v} rigPoses${anyT} = Object.create(null);`,
    `${indent}  ${l} anyClipActive = false;`,
    `${indent}  for (${l} c = 0; c < st.clipStates.length; c++) {`,
    `${indent}    ${v} cs = st.clipStates[c];`,
    `${indent}    if (!cs.active) continue;`,
    `${indent}    anyClipActive = true;`,
    `${indent}    ${v} dur = cs.clip.durationMs;`,
    `${indent}    ${l} sampleT = cs.reverse ? (dur - cs.elapsedMs) : cs.elapsedMs;`,
    `${indent}    sampleT = rigClamp(sampleT, 0, dur);`,
    `${indent}    sampleBoneTracksIntoMap(cs.clip.boneTracks, sampleT, rigPoses);`,
    `${indent}  }`,
    `${indent}  ${v} outPoses${anyT} = Object.create(null);`,
    `${indent}  ${v} rigFrames${anyT} = [];`,
    `${indent}  if (anyClipActive) {`,
    `${indent}    for (${l} r = 0; r < st.scope.rigs.length; r++) {`,
    `${indent}      ${v} rig = st.scope.rigs[r];`,
    `${indent}      ${v} springPoses = applyCompiledRigSecondaryMotion(st, rig, rigPoses[rig.id], dtMs || 0);`,
    `${indent}      ${v} rigFrame = evaluateCompiledRigFk(rig, springPoses, outPoses);`,
    `${indent}      if (rigFrame && rig.pathSkinBindings && rig.pathSkinBindings.length) rigFrames.push({ rig: rig, frame: rigFrame });`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  st.lastPoses = outPoses;`,
    `${indent}  if (typeof document === "undefined") return;`,
    `${indent}  for (${v} nid in outPoses) {`,
    `${indent}    ${v} el = findRigFolioEl(nid);`,
    `${indent}    if (!el || !el.style) continue;`,
    `${indent}    ${v} tf = computeRigCssTransform(outPoses[nid], st.scope.baseNodes[nid]);`,
    `${indent}    if (st.lastTransforms[nid] !== tf) {`,
    `${indent}      el.style.animation = "none";`,
    `${indent}      el.style.transformOrigin = "center";`,
    `${indent}      el.style.transform = tf;`,
    `${indent}      clearRigMaskBaseCssAnimation(nid);`,
    `${indent}      syncRigMaskBaseTransform(nid, tf, el);`,
    `${indent}      st.lastTransforms[nid] = tf;`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  for (${v} prevId in st.lastTransforms) {`,
    `${indent}    if (!outPoses[prevId]) {`,
    `${indent}      ${v} prevEl = findRigFolioEl(prevId);`,
    `${indent}      if (prevEl && prevEl.style) { prevEl.style.transform = ""; prevEl.style.animation = ""; }`,
    `${indent}      syncRigMaskBaseTransform(prevId, "", prevEl);`,
    `${indent}      delete st.lastTransforms[prevId];`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  for (${l} si = 0; si < rigFrames.length; si++) applyCompiledRigPathSkinning(rigFrames[si].rig, rigFrames[si].frame, 1, undefined);`,
    `${indent}}`,
    `${indent}function stepScopeStates(scopeStates${anyT}, dtMs${numT})${boolT} {`,
    `${indent}  ${v} safeDt = Number.isFinite(dtMs) && dtMs >= 0 ? Math.min(dtMs, 100) : 0;`,
    `${indent}  ${l} anyPlaying = false;`,
    `${indent}  for (${l} s = 0; s < scopeStates.length; s++) {`,
    `${indent}    ${v} st = scopeStates[s];`,
    `${indent}    for (${l} c = 0; c < st.clipStates.length; c++) {`,
    `${indent}      ${v} cs = st.clipStates[c];`,
    `${indent}      if (!cs.playing) continue;`,
    `${indent}      ${v} dur = cs.clip.durationMs;`,
    `${indent}      ${v} nextMs = cs.elapsedMs + safeDt;`,
    `${indent}      if (cs.clip.loop) {`,
    `${indent}        cs.elapsedMs = dur > 0 ? (nextMs % dur) : 0;`,
    `${indent}        anyPlaying = true;`,
    `${indent}      } else if (nextMs >= dur) {`,
    `${indent}        cs.elapsedMs = dur;`,
    `${indent}        cs.playing = false;`,
    `${indent}      } else {`,
    `${indent}        cs.elapsedMs = nextMs;`,
    `${indent}        anyPlaying = true;`,
    `${indent}      }`,
    `${indent}    }`,
    `${indent}    evaluateAndApplyScope(st, safeDt);`,
    `${indent}  }`,
    `${indent}  return anyPlaying;`,
    `${indent}}`,
    `${indent}function setScopeStatesTime(scopeStates${anyT}, timeMs${numT})${voidT} {`,
    `${indent}  ${v} safeT = Number.isFinite(timeMs) && timeMs >= 0 ? timeMs : 0;`,
    `${indent}  for (${l} s = 0; s < scopeStates.length; s++) {`,
    `${indent}    ${v} st = scopeStates[s];`,
    `${indent}    for (${l} c = 0; c < st.clipStates.length; c++) {`,
    `${indent}      ${v} cs = st.clipStates[c];`,
    `${indent}      ${v} dur = cs.clip.durationMs;`,
    `${indent}      cs.active = true;`,
    `${indent}      cs.elapsedMs = cs.clip.loop && dur > 0 ? (safeT % dur) : rigClamp(safeT, 0, dur);`,
    `${indent}    }`,
    `${indent}    st.springStates = Object.create(null);`,
    `${indent}    evaluateAndApplyScope(st, 0);`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function resetScopeStates(scopeStates${anyT}, reduced${boolT})${voidT} {`,
    `${indent}  for (${l} s = 0; s < scopeStates.length; s++) {`,
    `${indent}    ${v} st = scopeStates[s];`,
    `${indent}    for (${l} c = 0; c < st.clipStates.length; c++) {`,
    `${indent}      ${v} cs = st.clipStates[c];`,
    `${indent}      cs.elapsedMs = 0;`,
    `${indent}      cs.reverse = false;`,
    `${indent}      cs.active = Boolean(cs.clip.autoplay) && !cs.clip.scrollDriven;`,
    `${indent}      cs.playing = Boolean(cs.clip.autoplay) && !cs.clip.scrollDriven && !reduced;`,
    `${indent}    }`,
    `${indent}    st.springStates = Object.create(null);`,
    `${indent}    evaluateAndApplyScope(st, 0);`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function collectScopeLastPoses(scopeStates${anyT})${anyT} {`,
    `${indent}  ${v} merged${anyT} = Object.create(null);`,
    `${indent}  for (${l} s = 0; s < scopeStates.length; s++) {`,
    `${indent}    ${v} poses = scopeStates[s].lastPoses;`,
    `${indent}    for (${v} nid in poses) merged[nid] = poses[nid];`,
    `${indent}  }`,
    `${indent}  return merged;`,
    `${indent}}`,
  ];
}

/**
 * Emits a self-contained, zero-eval, CSP-safe Bone Rig FK runtime script for
 * Live Preview, Standalone HTML5 export, and Static HTML/CSS bundles.
 * Returns `null` when the page has no standalone Bone Rig animation scopes.
 */
export function buildLivePreviewBoneRigScript(
  project: FolioProject,
  page: FolioPage,
): string | null {
  const scopes = compilePageBoneRigsPayload(project, page);
  if (scopes.length === 0) return null;

  const safeJson = sanitizeJsText(JSON.stringify(scopes));
  return [
    '/* Generated by FOLIO Native Bone Rig FK Runtime (v1, zero-eval, CSP-safe) */',
    `/* FOLIO_BONE_RIG_META:scopes=${scopes.length} */`,
    '(function () {',
    `  var SCOPES = ${safeJson};`,
    '  if (!Array.isArray(SCOPES) || !SCOPES.length) return;',
    ...emitBoneRigFkKernelLines('  ', 'js'),
    ...emitStandaloneBoneRigDriverLines('  ', 'js'),
    '  var reduced = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;',
    '  var scopeStates = SCOPES.map(function (s) { return createScopeState(s, reduced); });',
    '  var rafId = null;',
    '  var lastTs = null;',
    '  function ensureLoop() {',
    '    if (reduced || rafId !== null || typeof requestAnimationFrame !== "function") return;',
    '    var hasPlaying = scopeStates.some(function (st) { return st.clipStates.some(function (cs) { return cs.playing; }); });',
    '    if (!hasPlaying) return;',
    '    lastTs = null;',
    '    function frame(ts) {',
    '      var dt = lastTs === null ? 0 : (ts - lastTs);',
    '      lastTs = ts;',
    '      var stillActive = stepScopeStates(scopeStates, dt);',
    '      if (stillActive) {',
    '        rafId = requestAnimationFrame(frame);',
    '      } else {',
    '        rafId = null;',
    '      }',
    '    }',
    '    rafId = requestAnimationFrame(frame);',
    '  }',
    '  var api = {',
    '    step: function (dtMs) { return stepScopeStates(scopeStates, dtMs); },',
    '    setTime: function (timeMs) { setScopeStatesTime(scopeStates, timeMs); },',
    '    reset: function () { resetScopeStates(scopeStates, reduced); ensureLoop(); },',
    '    getActiveScopeCount: function () { return scopeStates.length; },',
    '    getLastPoses: function () { return collectScopeLastPoses(scopeStates); }',
    '  };',
    '  if (typeof window !== "undefined") {',
    '    window.__FOLIO_BONE_RIG__ = api;',
    '  }',
    '  function applyScrollDrivenBoneProgress(event) {',
    '    var detail = event && event.detail;',
    '    if (!detail || typeof detail.clipId !== "string" || !Number.isFinite(detail.timeMs)) return;',
    '    for (var s = 0; s < scopeStates.length; s++) {',
    '      var st = scopeStates[s], matched = false;',
    '      for (var c = 0; c < st.clipStates.length; c++) {',
    '        var cs = st.clipStates[c];',
    '        if (!cs.clip.scrollDriven || cs.clip.id !== detail.clipId) continue;',
    '        cs.active = true;',
    '        cs.playing = false;',
    '        cs.reverse = false;',
    '        cs.elapsedMs = rigClamp(detail.timeMs, 0, cs.clip.durationMs);',
    '        matched = true;',
    '      }',
    '      if (matched) evaluateAndApplyScope(st);',
    '    }',
    '  }',
    '  if (typeof document !== "undefined") {',
    '    document.addEventListener("folio-scroll-progress", applyScrollDrivenBoneProgress);',
    '  }',
    '  function start() {',
    '    syncScopeClassStates(scopeStates, reduced);',
    '    stepScopeStates(scopeStates, 0);',
    '    ensureLoop();',
    '    if (typeof MutationObserver !== "undefined" && document.documentElement) {',
    '      new MutationObserver(function () {',
    '        syncScopeClassStates(scopeStates, reduced);',
    '        stepScopeStates(scopeStates, 0);',
    '        ensureLoop();',
    '      }).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });',
    '    }',
    '  }',
    '  if (typeof document !== "undefined" && document.readyState === "loading") {',
    '    document.addEventListener("DOMContentLoaded", start, { once: true });',
    '  } else {',
    '    start();',
    '  }',
    '})();',
  ].join('\n');
}

/**
 * Emits the standalone `src/motion/useFolioBoneRig.ts` React hook file
 * for exported React TSX projects (`reactCompiler.ts`).
 */
export function buildReactBoneRigHookSource(): string {
  return [
    '// Generated by FOLIO Native Bone Rig FK Runtime (v1)',
    "import { useEffect } from 'react';",
    '',
    'export interface FolioCompiledBoneRigScope {',
    '  readonly scopeKey: string;',
    "  readonly scopeKind: 'page' | 'component-instance';",
    '  readonly instanceId: string | null;',
    '  readonly rigs: readonly Record<string, unknown>[];',
    '  readonly clips: readonly Record<string, unknown>[];',
    '  readonly baseNodes: Readonly<Record<string, unknown>>;',
    '}',
    '',
    'declare global {',
    '  interface Window {',
    '    __FOLIO_BONE_RIG__?: {',
    '      step: (dtMs: number) => boolean;',
    '      setTime: (timeMs: number) => void;',
    '      reset: () => void;',
    '      getActiveScopeCount: () => number;',
    '      getLastPoses: () => Record<string, Record<string, unknown>>;',
    '    };',
    '  }',
    '}',
    '',
    ...emitBoneRigFkKernelLines('', 'ts'),
    ...emitStandaloneBoneRigDriverLines('', 'ts'),
    '',
    'export function useFolioBoneRig(scopes: readonly FolioCompiledBoneRigScope[]): void {',
    '  useEffect(() => {',
    '    if (!Array.isArray(scopes) || scopes.length === 0) return;',
    "    const reduced = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;",
    '    const scopeStates = scopes.map((s) => createScopeState(s, reduced));',
    '    let rafId: number | null = null;',
    '    let lastTs: number | null = null;',
    '    let observer: MutationObserver | null = null;',
    '    const ensureLoop = (): void => {',
    "      if (reduced || rafId !== null || typeof requestAnimationFrame !== 'function') return;",
    '      const hasPlaying = scopeStates.some((st: any) => st.clipStates.some((cs: any) => cs.playing));',
    '      if (!hasPlaying) return;',
    '      lastTs = null;',
    '      const frame = (ts: number): void => {',
    '        const dt = lastTs === null ? 0 : ts - lastTs;',
    '        lastTs = ts;',
    '        const stillActive = stepScopeStates(scopeStates, dt);',
    '        if (stillActive) {',
    '          rafId = requestAnimationFrame(frame);',
    '        } else {',
    '          rafId = null;',
    '        }',
    '      };',
    '      rafId = requestAnimationFrame(frame);',
    '    };',
    '    const api = {',
    '      step: (dtMs: number): boolean => stepScopeStates(scopeStates, dtMs),',
    '      setTime: (timeMs: number): void => setScopeStatesTime(scopeStates, timeMs),',
    '      reset: (): void => {',
    '        resetScopeStates(scopeStates, reduced);',
    '        ensureLoop();',
    '      },',
    '      getActiveScopeCount: (): number => scopeStates.length,',
    '      getLastPoses: (): Record<string, Record<string, unknown>> => collectScopeLastPoses(scopeStates),',
    '    };',
    "    if (typeof window !== 'undefined') {",
    '      window.__FOLIO_BONE_RIG__ = api;',
    '    }',
    '    syncScopeClassStates(scopeStates, reduced);',
    '    stepScopeStates(scopeStates, 0);',
    '    ensureLoop();',
    "    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.documentElement) {",
    '      observer = new MutationObserver(() => {',
    '        syncScopeClassStates(scopeStates, reduced);',
    '        stepScopeStates(scopeStates, 0);',
    '        ensureLoop();',
    '      });',
    "      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });",
    '    }',
    '    return () => {',
    "      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);",
    '      if (observer) observer.disconnect();',
    "      if (typeof window !== 'undefined' && window.__FOLIO_BONE_RIG__ === api) {",
    '        delete window.__FOLIO_BONE_RIG__;',
    '      }',
    '    };',
    '  }, [scopes]);',
    '}',
    '',
  ].join('\n');
}
