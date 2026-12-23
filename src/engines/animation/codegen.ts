import type {
  AnimationClip,
  AnimationEasing,
  AnimationTrack,
  DesignNode,
  FolioPage,
  FolioProject,
  MotionPathBinding,
  TrimPathMode,
  VisualEffect,
  ScrollTriggerConfig,
} from '../../core/document/types';
import { isAutoLayoutContainerNode } from '../../core/document/layers';
import { formatNodeCssTransformOrigin } from '../../core/transform';
import { getProjectDesignTokens } from '../../core/document/tokens';
import { applyAutoLayoutToNodes } from '../layout/autoLayout';
import {
  formatColorWithAlpha,
  getVisibleEffects,
  parseColorWithAlpha,
} from '../../core/document/styling';
import { evaluateTrackAtTime, sortKeyframes } from './evaluator/interpolation';
import { easingToCubicBezier, evaluateEasing, isMultiPointEasing, toCssTimingFunction } from './easing';
import { sanitizeCssValue } from '../codegen/sanitize';
import {
  prepareMorphPair,
} from '../../core/document/pathMorph';
import { FLAG_CR } from '../../core/document/pathMorph/types';
import {
  computeContourTrimIntervals,
  evaluateMotionPathAtProgress,
  evaluateMotionPathBindingAtTime,
  getNodeContourLengths,
  intervalsToSvgStrokeDash,
} from '../../core/document/pathStudio';
import {
  collectScopedComponentAnimationsFromNodes,
  getClipCssClassName,
  resolvePageMotionClipIndex,
  slugifyMotionId,
} from './clipResolver';
import type { MotionClipScope } from './runtimeContracts';
import {
  composeTransformWith3D,
  emitSurface3DTransformFragment,
} from '../effects3d';

export { getClipCssClassName };

function getKeyframesName(clipId: string, nodeId: string): string {
  return `folio-kf-${slugifyMotionId(clipId)}-${slugifyMotionId(nodeId)}`;
}

function formatPct(timeMs: number, durationMs: number): string {
  if (durationMs <= 0) return '0%';
  const pct = Math.max(0, Math.min(100, (timeMs / durationMs) * 100));
  const rounded = Math.round(pct * 100) / 100;
  return `${rounded}%`;
}

function roundCssNum(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function getEffectiveStaticWorldRotation(node: DesignNode): number {
  return node.type === 'group' ? 0 : (node.rotation || 0);
}

function resolveSegmentEasing(
  nodeTracks: readonly AnimationTrack[],
  stopMs: number,
  nextStopMs: number,
): AnimationEasing | null {
  for (const track of nodeTracks) {
    const sorted = sortKeyframes(track.keyframes);
    const exactNext = sorted.find((kf) => Math.abs(Math.round(kf.timeMs) - nextStopMs) <= 1);
    if (exactNext && exactNext.timeMs > stopMs) {
      return exactNext.easing;
    }
  }
  for (const track of nodeTracks) {
    const sorted = sortKeyframes(track.keyframes);
    const after = sorted.find((kf) => kf.timeMs > stopMs);
    if (after) return after.easing;
  }
  return null;
}

function trackValuesVary(track: AnimationTrack): boolean {
  if (track.keyframes.length <= 1) return false;
  const first = track.keyframes[0].value;
  for (let i = 1; i < track.keyframes.length; i += 1) {
    const val = track.keyframes[i].value;
    if (typeof first === 'number' && typeof val === 'number') {
      if (Math.abs(first - val) > 1e-4) return true;
    } else if (String(first).trim().toLowerCase() !== String(val).trim().toLowerCase()) {
      return true;
    }
  }
  return false;
}

function getTrackNormalizedStops(track: AnimationTrack, durationMs: number): number[] {
  const sorted = sortKeyframes(track.keyframes);
  const set = new Set<number>([0, durationMs]);
  for (const kf of sorted) {
    set.add(Math.max(0, Math.min(durationMs, Math.round(kf.timeMs))));
  }
  return [...set].sort((a, b) => a - b);
}

function getTrackIntervalCssEasing(
  track: AnimationTrack,
  stopMs: number,
  nextStopMs: number,
): string | null {
  const sorted = sortKeyframes(track.keyframes);
  if (sorted.length < 2) return null;
  if (nextStopMs <= sorted[0].timeMs || stopMs >= sorted[sorted.length - 1].timeMs) {
    return null; // Constant hold outside track range
  }
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const a = sorted[i];
    const b = sorted[i + 1];
    if (stopMs >= a.timeMs - 1 && nextStopMs <= b.timeMs + 1) {
      // Check whether value actually changes on this segment
      if (typeof a.value === 'number' && typeof b.value === 'number' && Math.abs(a.value - b.value) <= 1e-4) {
        return null;
      }
      if (typeof a.value === 'string' && typeof b.value === 'string' && a.value === b.value) {
        return null;
      }
      return toCssTimingFunction(b.easing);
    }
  }
  return null;
}

/**
 * Determines whether a set of tracks compiled into ONE `@keyframes` rule have
 * divergent stop timestamps or different per-interval easings (which would cause
 * double-easing or cross-track easing contamination if emitted as sparse stops).
 */
function tracksRequireDenseLinearSampling(
  tracks: readonly AnimationTrack[],
  durationMs: number,
  ancestorTracks: readonly AnimationTrack[],
  hasRotatingAnimatedParent: boolean,
): boolean {
  if (hasRotatingAnimatedParent) return true;
  const varying = tracks.filter((t) => t.keyframes.length >= 2 && trackValuesVary(t));
  const varyingAnc = ancestorTracks.filter((t) => t.keyframes.length >= 2 && trackValuesVary(t));
  const combined = [...varying, ...varyingAnc];
  if (combined.length <= 1) return false;

  // Build union of stop timestamps
  const stopSet = new Set<number>([0, durationMs]);
  for (const tr of combined) {
    for (const kf of tr.keyframes) {
      stopSet.add(Math.max(0, Math.min(durationMs, Math.round(kf.timeMs))));
    }
  }
  const stops = [...stopSet].sort((a, b) => a - b);

  // Check if any track has an interior stop that splits another track's eased segment!
  for (const tr of combined) {
    const sorted = sortKeyframes(tr.keyframes);
    for (let i = 0; i < sorted.length - 1; i += 1) {
      const a = sorted[i];
      const b = sorted[i + 1];
      const valChanges =
        typeof a.value === 'number' && typeof b.value === 'number'
          ? Math.abs(a.value - b.value) > 1e-4
          : String(a.value) !== String(b.value);
      if (!valChanges) continue;
      const isLinearSeg = b.easing === 'linear';
      if (isLinearSeg) continue;
      // If any union stop falls strictly inside (a.timeMs, b.timeMs), splitting this
      // non-linear segment into sub-segments would double-ease it!
      if (stops.some((s) => s > a.timeMs + 1 && s < b.timeMs - 1)) {
        return true;
      }
    }
  }

  // Check if two tracks have DIFFERENT CSS easings on any overlapping active interval
  for (let i = 0; i < stops.length - 1; i += 1) {
    let seenEasing: string | null = null;
    for (const tr of combined) {
      const e = getTrackIntervalCssEasing(tr, stops[i], stops[i + 1]);
      if (!e) continue;
      if (seenEasing === null) {
        seenEasing = e;
      } else if (seenEasing !== e) {
        return true;
      }
    }
  }

  // Also check if two tracks have different start/end hold boundaries around non-linear segments
  if (varying.length > 1) {
    const firstStops = getTrackNormalizedStops(varying[0], durationMs).join(',');
    for (let i = 1; i < varying.length; i += 1) {
      if (getTrackNormalizedStops(varying[i], durationMs).join(',') !== firstStops) {
        // Different stop sets with any non-linear easing -> sample cleanly
        const anyNonLinear = varying.some((tr) =>
          sortKeyframes(tr.keyframes).some((kf, idx) => idx > 0 && kf.easing !== 'linear'),
        );
        if (anyNonLinear) return true;
      }
    }
  }

  return false;
}

function buildDenseTimestamps(durationMs: number, exactStops: readonly number[]): number[] {
  const sampleCount = Math.max(24, Math.min(60, Math.round((durationMs / 1000) * 30)));
  const set = new Set<number>([0, durationMs]);
  for (let i = 1; i < sampleCount; i += 1) {
    set.add(Math.round((i / sampleCount) * durationMs));
  }
  for (const s of exactStops) {
    set.add(Math.max(0, Math.min(durationMs, Math.round(s))));
  }
  return [...set].sort((a, b) => a - b);
}

function pickDominantEasing(tracks: readonly AnimationTrack[]): string {
  for (const track of tracks) {
    const sorted = sortKeyframes(track.keyframes);
    for (let i = 1; i < sorted.length; i += 1) {
      const a = sorted[i - 1];
      const b = sorted[i];
      const changes =
        typeof a.value === 'number' && typeof b.value === 'number'
          ? Math.abs(a.value - b.value) > 1e-4
          : String(a.value) !== String(b.value);
      if (changes) {
        return toCssTimingFunction(b.easing);
      }
    }
  }
  for (const track of tracks) {
    const sorted = sortKeyframes(track.keyframes);
    if (sorted.length > 1) {
      return toCssTimingFunction(sorted[1].easing);
    }
  }
  return 'ease-out';
}

/**
 * Compiles all AnimationClips belonging to `page` into deterministic CSS `@keyframes`
 * rules, trigger classes (`.folio-anim-play-<clipId>`), autoplay bindings, and
 * `@media (prefers-reduced-motion: reduce)` safeguards.
 *
 * Maintains 1:1 visual parity with Canvas Motion playback across:
 * - Freeform & Auto-Layout nodes (preserving static rotation & constraints centering)
 * - Nested Groups & Frames (preventing double-translation, double-rotation, & double-fade)
 * - Vector `path` nodes (animating SVG `<path>` fill/stroke/stroke-width instead of wrapper box)
 * - Per-segment keyframe easing curves & border-style activation
 */
/**
 * Recursively collects all embedded `ComponentDefinition.animations` for every
 * `component-instance` placed on `page` (including nested instances), rewriting
 * each child's `targetNodeId` to the exact `data-folio-id` emitted by `htmlCssCompiler`
 * (`${instanceId}__${childNodeId}`).
 *
 * Delegates to the unified `clipResolver` to keep one canonical implementation.
 */
export function collectPageComponentInstanceAnimations(
  project: FolioProject,
  page: FolioPage,
): { scopedClips: AnimationClip[]; scopedNodesById: Map<string, DesignNode> } {
  const { scopedClips, scopedNodesById } = collectScopedComponentAnimationsFromNodes(
    project,
    page.document.nodes,
    page.id,
  );
  return { scopedClips, scopedNodesById };
}

/**
 * Returns the set of emitted `data-folio-id`s on `page` (including children inside
 * animated component instances) that have an active `pathMorph` track.
 */
export function collectPageMorphNodeIds(
  project: FolioProject,
  page: FolioPage,
): Set<string> {
  const result = new Set<string>();
  const pageClips = (project.animations ?? []).filter((clip) => clip.pageId === page.id);
  const { scopedClips } = collectPageComponentInstanceAnimations(project, page);
  for (const clip of [...pageClips, ...scopedClips]) {
    for (const track of clip.tracks) {
      if (track.property === 'pathMorph' && track.keyframes.length > 0) {
        result.add(track.targetNodeId);
      }
    }
  }
  return result;
}

/**
 * Returns a map from emitted `data-folio-id` to the `t=0` serialized `pathMorph`
 * snapshot string so `htmlCssCompiler` can initialize `<path d="...">` with the
 * exact starting shape of the animation (avoiding flash of un-morphed base geometry).
 */
export function collectPageInitialMorphSnapshots(
  project: FolioProject,
  page: FolioPage,
): Map<string, string> {
  const result = new Map<string, string>();
  const pageClips = (project.animations ?? []).filter((clip) => clip.pageId === page.id);
  const { scopedClips } = collectPageComponentInstanceAnimations(project, page);
  for (const clip of [...pageClips, ...scopedClips]) {
    if (!clip.autoplay || clip.scrollTrigger?.enabled) continue;
    for (const track of clip.tracks) {
      if (track.property !== 'pathMorph' || track.keyframes.length === 0) continue;
      const sorted = sortKeyframes(track.keyframes);
      if (typeof sorted[0]?.value === 'string') {
        result.set(track.targetNodeId, sorted[0].value);
      }
    }
  }
  return result;
}

export function collectPageTrimNodeIds(
  project: FolioProject,
  page: FolioPage,
): Set<string> {
  const result = new Set<string>();
  const pageClips = (project.animations ?? []).filter((clip) => clip.pageId === page.id);
  const { scopedClips } = collectPageComponentInstanceAnimations(project, page);
  for (const clip of [...pageClips, ...scopedClips]) {
    for (const track of clip.tracks) {
      if (
        (track.property === 'trimStart' ||
          track.property === 'trimEnd' ||
          track.property === 'trimOffset') &&
        track.keyframes.length > 0
      ) {
        result.add(track.targetNodeId);
      }
    }
  }
  return result;
}

export function compilePageAnimationsCss(project: FolioProject, page: FolioPage): string {
  const pageClips = (project.animations ?? []).filter(
    (clip) =>
      clip.pageId === page.id &&
      (clip.tracks.length > 0 || (clip.motionPaths !== undefined && clip.motionPaths.length > 0)),
  );
  const { scopedClips, scopedNodesById } = collectPageComponentInstanceAnimations(project, page);
  const clips = [...pageClips, ...scopedClips].map((clip) =>
    clip.scrollTrigger?.enabled ? { ...clip, autoplay: false, loop: false } : clip,
  );
  if (clips.length === 0) return '';

  // Solve Auto-Layout first so animation baseline (node.x, node.y, width, height)
  // matches the exact CSS layout box emitted by compilePageHtmlCss!
  const tokens = getProjectDesignTokens(project);
  const solvedPageNodes = page.document.nodes.some((n) => n.layout && n.layout.mode !== 'none')
    ? applyAutoLayoutToNodes(page.document.nodes, undefined, tokens)
    : page.document.nodes;

  const nodesById = new Map<string, DesignNode>(solvedPageNodes.map((node) => [node.id, node]));
  for (const [scopedId, scopedNode] of scopedNodesById.entries()) {
    nodesById.set(scopedId, scopedNode);
  }
  const morphNodeIds = collectPageMorphNodeIds(project, page);
  const lines: string[] = ['/* Folio Motion Engine — Compiled @keyframes */'];
  if (morphNodeIds.size > 0) {
    lines.push(
      '/* Note: Shape Morph (`pathMorph`) tracks require geometry interpolation and are rendered via the Folio Motion Runtime (Live Preview, HTML5 export, React TSX `useFolioShapeMorph`, Video MP4/MOV/WebM, GIF, PNG Sequence, Animated SVG). Pure CSS @keyframes preserves transform/style tracks only. */',
    );
  }

  const getValidParent = (node: DesignNode): DesignNode | null => {
    if (!node.parentId || node.parentId === node.id) return null;
    const p = nodesById.get(node.parentId);
    return p && p.onCanvas !== false ? p : null;
  };

  // Collect node IDs that act as SVG clip mask bases (or group descendants / container
  // ancestors of a mask base) so Motion Timeline transform animations also move the
  // corresponding `<g data-folio-mask-base="...">` inside `<mask>` in lockstep.
  const maskBaseTargetIds = new Set<string>();
  const childrenByParentForMask = new Map<string, DesignNode[]>();
  for (const candidate of nodesById.values()) {
    if (candidate.parentId) {
      const list = childrenByParentForMask.get(candidate.parentId) ?? [];
      list.push(candidate);
      childrenByParentForMask.set(candidate.parentId, list);
    }
  }
  const registerMaskBaseHierarchy = (baseId: string) => {
    const queue = [baseId];
    while (queue.length > 0) {
      const curId = queue.shift()!;
      if (maskBaseTargetIds.has(curId)) continue;
      const curNode = nodesById.get(curId);
      if (!curNode) continue;
      maskBaseTargetIds.add(curId);
      if (curNode.type === 'group') {
        for (const child of childrenByParentForMask.get(curId) ?? []) {
          if (child.onCanvas !== false) queue.push(child.id);
        }
      }
      if (curNode.parentId && !maskBaseTargetIds.has(curNode.parentId)) {
        const parentNode = nodesById.get(curNode.parentId);
        if (parentNode && (parentNode.type === 'group' || parentNode.type === 'frame')) {
          queue.push(parentNode.id);
        }
      }
    }
  };
  for (const candidate of nodesById.values()) {
    let cur: DesignNode | undefined = candidate;
    const seen = new Set<string>([candidate.id]);
    while (cur?.clipMaskBaseId && !seen.has(cur.clipMaskBaseId)) {
      seen.add(cur.clipMaskBaseId);
      registerMaskBaseHierarchy(cur.clipMaskBaseId);
      cur = nodesById.get(cur.clipMaskBaseId);
    }
  }

  // Pre-scan clips to identify nodes targeted by 2+ clips driving transform channels.
  // Single-transform-clip nodes keep the direct `transform:` fast path (compositor-only,
  // 100% backwards-compatible), while multi-transform-clip nodes compose channels via
  // typed CSS `@property` custom properties (`--folio-tx`, `--folio-ty`, `--folio-rot`,
  // `--folio-sx`, `--folio-sy`) so independent clips animate simultaneously without clobbering.
  const transformClipCountByNode = new Map<string, number>();
  for (const clip of clips) {
    const clipNodeIds = new Set<string>();
    const clipTracksByNode = new Map<string, AnimationTrack[]>();
    for (const track of clip.tracks) {
      if (track.keyframes.length === 0 || !nodesById.has(track.targetNodeId)) continue;
      clipNodeIds.add(track.targetNodeId);
      const list = clipTracksByNode.get(track.targetNodeId) ?? [];
      list.push(track);
      clipTracksByNode.set(track.targetNodeId, list);
    }
    const clipMotionPathByNode = new Map<string, MotionPathBinding>();
    for (const mp of clip.motionPaths ?? []) {
      if (mp.points.length < 2 || !nodesById.has(mp.targetNodeId)) continue;
      clipNodeIds.add(mp.targetNodeId);
      clipMotionPathByNode.set(mp.targetNodeId, mp);
    }
    const clipHasAnimatedDesc = new Set<string>();
    for (const nid of clipNodeIds) {
      let cur = nodesById.get(nid);
      const seen = new Set<string>([nid]);
      while (cur) {
        const parent = getValidParent(cur);
        if (!parent || seen.has(parent.id)) break;
        seen.add(parent.id);
        clipHasAnimatedDesc.add(parent.id);
        cur = parent;
      }
    }
    for (const nid of clipNodeIds) {
      const targetNode = nodesById.get(nid)!;
      const nTracks = clipTracksByNode.get(nid) ?? [];
      const nMp = clipMotionPathByNode.get(nid);
      const drivesTransform =
        Boolean(nMp) ||
        nTracks.some((t) => {
          if (t.property === 'x' || t.property === 'y' || t.property === 'scale') return true;
          if (t.property === 'rotation') {
            return !(targetNode.type === 'group' && clipHasAnimatedDesc.has(targetNode.id));
          }
          if (targetNode.type === 'component-instance' && (t.property === 'width' || t.property === 'height')) {
            return true;
          }
          return false;
        });
      if (drivesTransform) {
        transformClipCountByNode.set(nid, (transformClipCountByNode.get(nid) ?? 0) + 1);
      }
    }
  }

  const multiTransformNodeIds = new Set<string>();
  for (const [nid, count] of transformClipCountByNode.entries()) {
    if (count >= 2) {
      multiTransformNodeIds.add(nid);
    }
  }

  if (multiTransformNodeIds.size > 0) {
    lines.push('@property --folio-tx { syntax: "<length>"; inherits: false; initial-value: 0px; }');
    lines.push('@property --folio-ty { syntax: "<length>"; inherits: false; initial-value: 0px; }');
    lines.push('@property --folio-rot { syntax: "<angle>"; inherits: false; initial-value: 0deg; }');
    lines.push('@property --folio-sx { syntax: "<number>"; inherits: false; initial-value: 1; }');
    lines.push('@property --folio-sy { syntax: "<number>"; inherits: false; initial-value: 1; }');
  }

  const multiTransformBaseConfigs = new Map<
    string,
    { staticLocalRot: number; centerH: boolean; centerV: boolean; isMaskBase: boolean }
  >();

  // Aggregate autoplay animations per node so multiple autoplay clips targeting the
  // same node compose via comma-separated CSS `animation:` instead of overwriting each other.
  const autoplayWrapperSpecEntries = new Map<string, Array<{ clipId: string; spec: string }>>();
  const autoplayMaskBaseSpecEntries = new Map<string, Array<{ clipId: string; spec: string }>>();
  const autoplaySvgPathSpecs = new Map<string, string[]>();
  const autoplaySvgPolySpecs = new Map<string, string[]>();
  const autoplayTrimSpecs = new Map<string, string[]>();

  const deferredTriggeredWrapperRules: Array<{
    nodeId: string;
    clipId: string;
    playClass: string;
    attrSelector: string;
    animSpec: string;
    willChangeParts: string[];
  }> = [];
  const deferredTriggeredMaskBaseRules: Array<{
    nodeId: string;
    clipId: string;
    playClass: string;
    maskSel: string;
    maskAnimSpec: string;
  }> = [];

  for (const clip of clips) {
    const tracksByNode = new Map<string, AnimationTrack[]>();
    for (const track of clip.tracks) {
      if (track.keyframes.length === 0) continue;
      if (!nodesById.has(track.targetNodeId)) continue;
      const list = tracksByNode.get(track.targetNodeId) ?? [];
      list.push(track);
      tracksByNode.set(track.targetNodeId, list);
    }

    const motionPathByNode = new Map<string, MotionPathBinding>();
    for (const mp of clip.motionPaths ?? []) {
      if (mp.points.length < 2) continue;
      if (!nodesById.has(mp.targetNodeId)) continue;
      motionPathByNode.set(mp.targetNodeId, mp);
      if (!tracksByNode.has(mp.targetNodeId)) {
        tracksByNode.set(mp.targetNodeId, []);
      }
    }

    if (tracksByNode.size === 0) continue;
    const playClass = getClipCssClassName(clip);
    const iteration = clip.loop ? 'infinite' : '1';
    const fillMode = clip.loop ? 'none' : 'both';

    // Track which parent nodes have animated descendants in this clip
    const hasAnimatedDescendant = new Set<string>();
    for (const nodeId of tracksByNode.keys()) {
      let cur = nodesById.get(nodeId);
      const seen = new Set<string>([nodeId]);
      while (cur) {
        const parent = getValidParent(cur);
        if (!parent || seen.has(parent.id)) break;
        seen.add(parent.id);
        hasAnimatedDescendant.add(parent.id);
        cur = parent;
      }
    }

    // Helper: evaluate a node's world animated delta for a given property at timeMs
    const evalProp = (nodeId: string, prop: AnimationTrack['property'], timeMs: number): number | string | undefined => {
      const tracks = tracksByNode.get(nodeId);
      if (!tracks) return undefined;
      const track = tracks.find((t) => t.property === prop);
      if (!track) return undefined;
      return evaluateTrackAtTime(track, timeMs);
    };

    const getAnimatedAncestors = (node: DesignNode): DesignNode[] => {
      const result: DesignNode[] = [];
      const seen = new Set<string>([node.id]);
      let cur = getValidParent(node);
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (tracksByNode.has(cur.id)) {
          result.push(cur);
        }
        cur = getValidParent(cur);
      }
      return result;
    };

    const getEffectiveAnimWorldRotation = (target: DesignNode, timeMs: number): number => {
      if (target.type === 'group') {
        if (hasAnimatedDescendant.has(target.id)) return 0;
        const val = evalProp(target.id, 'rotation', timeMs);
        return val !== undefined ? Number(val) : 0;
      }
      const val = evalProp(target.id, 'rotation', timeMs);
      return val !== undefined ? Number(val) : (target.rotation || 0);
    };

    const getEffectiveParentStaticWorldRotation = (node: DesignNode): number => {
      const parent = getValidParent(node);
      if (!parent) return 0;
      return getEffectiveStaticWorldRotation(parent);
    };

    for (const [nodeId, nodeTracks] of tracksByNode.entries()) {
      const node = nodesById.get(nodeId)!;
      const kfName = getKeyframesName(clip.id, nodeId);
      const animatedAncestors = getAnimatedAncestors(node);
      const nearestAnimatedAncestor = animatedAncestors[0] ?? null;
      const directParent = getValidParent(node);

      const isMorphSvgNode = morphNodeIds.has(node.id);
      const isPathNode = node.type === 'path' || isMorphSvgNode;
      const isBoxShadowNode =
        !isMorphSvgNode &&
        (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse' || node.type === 'image');
      const pathHasArrows =
        node.type === 'path' &&
        !node.closed &&
        node.points.length >= 2 &&
        Boolean(node.style.arrowStart || node.style.arrowEnd);

      const nodeMotionPath = motionPathByNode.get(nodeId);
      const trimTracks = nodeTracks.filter(
        (t) => t.property === 'trimStart' || t.property === 'trimEnd' || t.property === 'trimOffset',
      );

      // Partition tracks into wrapper-CSS tracks vs SVG-element tracks (`> svg path` / `polygon`)
      // so SVG color/stroke animations do not pollute wrapper transform timing or vice versa!
      const svgTargetedProps = new Set<AnimationTrack['property']>(
        isPathNode ? ['fill', 'stroke', 'strokeWidth'] : [],
      );
      const wrapperTracks = nodeTracks.filter(
        (t) =>
          t.property !== 'pathMorph' &&
          t.property !== 'trimStart' &&
          t.property !== 'trimEnd' &&
          t.property !== 'trimOffset' &&
          !(nodeMotionPath && (t.property === 'x' || t.property === 'y')) &&
          !svgTargetedProps.has(t.property),
      );
      const svgTracks = nodeTracks.filter((t) => svgTargetedProps.has(t.property));

      const ancestorTracksForWrapper: AnimationTrack[] = [];
      let hasMotionPathAncestor = false;
      for (const anc of animatedAncestors) {
        const ancHasMotionPath = motionPathByNode.has(anc.id);
        if (ancHasMotionPath) {
          hasMotionPathAncestor = true;
        }
        for (const ancTrack of tracksByNode.get(anc.id) ?? []) {
          if (ancHasMotionPath && (ancTrack.property === 'x' || ancTrack.property === 'y')) {
            continue;
          }
          if (
            ancTrack.property === 'x' ||
            ancTrack.property === 'y' ||
            ancTrack.property === 'width' ||
            ancTrack.property === 'height' ||
            ancTrack.property === 'rotation' ||
            ancTrack.property === 'scale' ||
            ancTrack.property === 'opacity' ||
            ancTrack.property === 'motionPathProgress' ||
            ancTrack.property === 'motionPathStart' ||
            ancTrack.property === 'motionPathEnd' ||
            ancTrack.property === 'motionPathOffset'
          ) {
            ancestorTracksForWrapper.push(ancTrack);
          }
        }
      }

      const directParentHasAnimRot = Boolean(
        directParent &&
          directParent.type !== 'group' &&
          (tracksByNode.get(directParent.id)?.some((t) => t.property === 'rotation' && trackValuesVary(t)) ||
            Boolean(motionPathByNode.get(directParent.id)?.autoOrient)),
      );

      // Build wrapper stop timestamps
      const wrapperStopSet = new Set<number>([0, clip.durationMs]);
      for (const track of wrapperTracks) {
        for (const kf of track.keyframes) {
          wrapperStopSet.add(Math.max(0, Math.min(clip.durationMs, Math.round(kf.timeMs))));
        }
      }
      if (nodeMotionPath?.pathKeyframes) {
        for (const pkf of nodeMotionPath.pathKeyframes) {
          wrapperStopSet.add(Math.max(0, Math.min(clip.durationMs, Math.round(pkf.timeMs))));
        }
      }
      for (const ancTrack of ancestorTracksForWrapper) {
        for (const kf of ancTrack.keyframes) {
          wrapperStopSet.add(Math.max(0, Math.min(clip.durationMs, Math.round(kf.timeMs))));
        }
      }
      const rawWrapperStops = [...wrapperStopSet].sort((a, b) => a - b);
      const useDenseWrapperLinear =
        Boolean(nodeMotionPath) ||
        hasMotionPathAncestor ||
        tracksRequireDenseLinearSampling(
          wrapperTracks,
          clip.durationMs,
          ancestorTracksForWrapper,
          directParentHasAnimRot,
        );
      const stops = useDenseWrapperLinear
        ? buildDenseTimestamps(clip.durationMs, rawWrapperStops)
        : rawWrapperStops;

      const dominantEasing = useDenseWrapperLinear ? 'linear' : pickDominantEasing(wrapperTracks);

      // Determine whether this node has static constraint centering that must be preserved in transform
      const parentIsAutoLayout = isAutoLayoutContainerNode(directParent);
      const isOutOfFlowInAutoLayout =
        parentIsAutoLayout &&
        (node.layoutChild?.position === 'absolute' || node.layoutChild?.position === 'fixed');
      const hasExplicitInsets = Boolean(
        node.layoutChild?.inset &&
          (node.layoutChild.inset.top ||
            node.layoutChild.inset.right ||
            node.layoutChild.inset.bottom ||
            node.layoutChild.inset.left),
      );
      const constraints = isOutOfFlowInAutoLayout && !hasExplicitInsets ? node.layoutChild?.constraints : undefined;
      const parentStaticWorldRot = getEffectiveParentStaticWorldRotation(node);
      const staticLocalRot = roundCssNum(getEffectiveStaticWorldRotation(node) - parentStaticWorldRot);

      // Check whether static CSS emitted a border on this node
      const hasStaticBorder =
        node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse'
          ? Boolean(
              node.style.borderSides ||
                (node.style.strokeWidth > 0 && node.style.stroke && node.style.stroke !== 'none'),
            )
          : node.type === 'image'
            ? Boolean(
                node.style.borderSides ||
                  ((node.style.strokeWidth ?? 0) > 0 && node.style.stroke && node.style.stroke !== 'none'),
              )
            : false;

      const hasStaticMultiFill =
        (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') &&
        Array.isArray(node.style.fills) &&
        node.style.fills.some((f) => f.visible !== false && f.type !== 'solid');

      const heightTrack = wrapperTracks.find((t) => t.property === 'height');
      const textHeightActuallyChanges =
        node.type === 'text'
          ? Boolean(
              (heightTrack && trackValuesVary(heightTrack)) ||
                node.style.verticalAlign === 'middle' ||
                node.style.verticalAlign === 'bottom',
            )
          : true;

      const segmentEasings: Array<string | null> = useDenseWrapperLinear
        ? stops.map(() => null)
        : stops.map((stopMs, idx) => {
            if (idx >= stops.length - 1) return null;
            const seg = resolveSegmentEasing(wrapperTracks, stopMs, stops[idx + 1]);
            return seg ? toCssTimingFunction(seg) : null;
          });
      const hasMixedEasings = !useDenseWrapperLinear && segmentEasings.some((e) => e !== null && e !== dominantEasing);

      const trackedProps = new Set(wrapperTracks.map((t) => t.property));
      const hasShadowTracks =
        trackedProps.has('shadowOffsetX') ||
        trackedProps.has('shadowOffsetY') ||
        trackedProps.has('shadowBlur') ||
        trackedProps.has('shadowSpread') ||
        trackedProps.has('shadowOpacity');
      const hasFilterTracks =
        trackedProps.has('layerBlur') ||
        trackedProps.has('brightness') ||
        trackedProps.has('contrast') ||
        trackedProps.has('saturate') ||
        trackedProps.has('grayscale') ||
        (!isBoxShadowNode && hasShadowTracks);
      const hasBackdropBlurTrack = trackedProps.has('backdropBlur');

      const staticEffects = getVisibleEffects(node);
      const staticLayerBlur = staticEffects.find(
        (fx): fx is Extract<VisualEffect, { type: 'layer-blur' }> => fx.type === 'layer-blur',
      );
      const staticDropShadow = staticEffects.find(
        (fx): fx is Extract<VisualEffect, { type: 'drop-shadow' }> => fx.type === 'drop-shadow',
      );
      const staticShadowColor = staticDropShadow?.color ?? 'rgba(15, 23, 42, 0.32)';
      const parsedStaticShadow = parseColorWithAlpha(staticShadowColor, '#0F172A');
      const otherStaticBoxShadows = staticEffects
        .filter((fx) => fx !== staticDropShadow && (fx.type === 'drop-shadow' || fx.type === 'inner-shadow'))
        .map((fx) => {
          if (fx.type === 'inner-shadow') {
            return `inset ${roundCssNum(fx.x)}px ${roundCssNum(fx.y)}px ${Math.max(0, roundCssNum(fx.blur))}px ${roundCssNum(fx.spread ?? 0)}px ${sanitizeCssValue(fx.color, 'rgba(0,0,0,0.22)')}`;
          }
          if (fx.type === 'drop-shadow') {
            return `${roundCssNum(fx.x)}px ${roundCssNum(fx.y)}px ${Math.max(0, roundCssNum(fx.blur))}px ${roundCssNum(fx.spread ?? 0)}px ${sanitizeCssValue(fx.color, 'rgba(0,0,0,0.24)')}`;
          }
          return '';
        })
        .filter(Boolean);

      const shouldEmitMaskBaseSync = maskBaseTargetIds.has(nodeId);
      const maskBaseKeyframeLines: string[] = [];

      const useComposedTransformProps = multiTransformNodeIds.has(nodeId);
      const parentHasStaticOrAnimRot =
        Math.abs(parentStaticWorldRot) > 0.01 || directParentHasAnimRot;
      const clipHasXChannel =
        Boolean(nodeMotionPath) ||
        trackedProps.has('x') ||
        (node.type === 'component-instance' && trackedProps.has('width'));
      const clipHasYChannel =
        Boolean(nodeMotionPath) ||
        trackedProps.has('y') ||
        (node.type === 'component-instance' && trackedProps.has('height'));
      const clipDrivesTx = clipHasXChannel || (parentHasStaticOrAnimRot && clipHasYChannel);
      const clipDrivesTy = clipHasYChannel || (parentHasStaticOrAnimRot && clipHasXChannel);
      const clipDrivesRot =
        Boolean(nodeMotionPath?.autoOrient) ||
        (trackedProps.has('rotation') && !(node.type === 'group' && hasAnimatedDescendant.has(node.id)));
      const clipDrivesSx =
        trackedProps.has('scale') ||
        (node.type === 'component-instance' && trackedProps.has('width'));
      const clipDrivesSy =
        trackedProps.has('scale') ||
        (node.type === 'component-instance' && trackedProps.has('height'));

      if (useComposedTransformProps && !multiTransformBaseConfigs.has(nodeId)) {
        multiTransformBaseConfigs.set(nodeId, {
          staticLocalRot,
          centerH: constraints?.horizontal === 'center',
          centerV: constraints?.vertical === 'center',
          isMaskBase: shouldEmitMaskBaseSync,
        });
      }

      lines.push(`@keyframes ${kfName} {`);
      for (let stopIdx = 0; stopIdx < stops.length; stopIdx += 1) {
        const stopMs = stops[stopIdx];
        const declarations: string[] = [];
        let rawWorldDx = 0;
        let rawWorldDy = 0;
        let hasXTrack = false;
        let hasYTrack = false;
        let evalWidth: number | undefined;
        let evalHeight: number | undefined;
        let rotationVal: number | undefined;
        let scale: number | undefined;
        let hasTransform = false;
        let stopLayerBlur: number | undefined;
        let stopBackdropBlur: number | undefined;
        let stopShadowX: number | undefined;
        let stopShadowY: number | undefined;
        let stopShadowBlur: number | undefined;
        let stopShadowSpread: number | undefined;
        let stopShadowOpacity: number | undefined;
        let stopBrightness: number | undefined;
        let stopContrast: number | undefined;
        let stopSaturate: number | undefined;
        let stopGrayscale: number | undefined;

        for (const track of wrapperTracks) {
          const val = evaluateTrackAtTime(track, stopMs);
          if (val === undefined) continue;
          if (track.property === 'x') {
            rawWorldDx = Number(val) - node.x;
            hasXTrack = true;
            hasTransform = true;
          } else if (track.property === 'y') {
            rawWorldDy = Number(val) - node.y;
            hasYTrack = true;
            hasTransform = true;
          } else if (track.property === 'width') {
            evalWidth = Math.max(1, roundCssNum(Number(val)));
            if (node.type === 'component-instance') {
              hasTransform = true;
            } else {
              declarations.push(`width: ${evalWidth}px;`);
            }
          } else if (track.property === 'height') {
            evalHeight = Math.max(1, roundCssNum(Number(val)));
            if (node.type === 'component-instance') {
              hasTransform = true;
            } else if (textHeightActuallyChanges) {
              declarations.push(`height: ${evalHeight}px;`);
            }
          } else if (track.property === 'rotation') {
            if (!(node.type === 'group' && hasAnimatedDescendant.has(node.id))) {
              rotationVal = Number(val);
              hasTransform = true;
            }
          } else if (track.property === 'scale') {
            scale = Math.round(Number(val) * 1000) / 1000;
            hasTransform = true;
          } else if (track.property === 'opacity') {
            let targetOpacity = Math.max(0, Math.min(1, Number(val)));
            // Compensate animated ancestor opacity so nested children aren't double-faded
            for (const anc of animatedAncestors) {
              const ancOp = evalProp(anc.id, 'opacity', stopMs);
              if (ancOp !== undefined && Number(ancOp) > 0.001) {
                targetOpacity = Math.max(0, Math.min(1, targetOpacity / Number(ancOp)));
                break;
              }
            }
            declarations.push(`opacity: ${Math.round(targetOpacity * 1000) / 1000};`);
          } else if (track.property === 'radius' && node.type !== 'ellipse' && !isPathNode) {
            declarations.push(`border-radius: ${Math.max(0, roundCssNum(Number(val)))}px;`);
          } else if (track.property === 'fill') {
            const safeColor = sanitizeCssValue(String(val), 'rgba(0, 0, 0, 0)');
            if (node.type === 'text') {
              declarations.push(`color: ${safeColor};`);
            } else {
              if (hasStaticMultiFill && trackValuesVary(track)) {
                declarations.push('background-image: none;');
              }
              declarations.push(`background-color: ${safeColor};`);
            }
          } else if (track.property === 'stroke') {
            const safeStroke = sanitizeCssValue(String(val), 'rgba(0, 0, 0, 0)');
            declarations.push(`border-color: ${safeStroke};`);
          } else if (track.property === 'strokeWidth') {
            const sw = Math.max(0, roundCssNum(Number(val)));
            if (!hasStaticBorder && sw > 0) {
              declarations.push('border-style: solid;');
            }
            declarations.push(`border-width: ${sw}px;`);
          } else if (track.property === 'layerBlur') {
            stopLayerBlur = Math.max(0, roundCssNum(Number(val)));
          } else if (track.property === 'backdropBlur') {
            stopBackdropBlur = Math.max(0, roundCssNum(Number(val)));
          } else if (track.property === 'shadowOffsetX') {
            stopShadowX = roundCssNum(Number(val));
          } else if (track.property === 'shadowOffsetY') {
            stopShadowY = roundCssNum(Number(val));
          } else if (track.property === 'shadowBlur') {
            stopShadowBlur = Math.max(0, roundCssNum(Number(val)));
          } else if (track.property === 'shadowSpread') {
            stopShadowSpread = roundCssNum(Number(val));
          } else if (track.property === 'shadowOpacity') {
            stopShadowOpacity = Math.max(0, Math.min(1, Math.round(Number(val) * 1000) / 1000));
          } else if (track.property === 'brightness') {
            stopBrightness = Math.max(0, roundCssNum(Number(val)));
          } else if (track.property === 'contrast') {
            stopContrast = Math.max(0, roundCssNum(Number(val)));
          } else if (track.property === 'saturate') {
            stopSaturate = Math.max(0, roundCssNum(Number(val)));
          } else if (track.property === 'grayscale') {
            stopGrayscale = Math.max(0, roundCssNum(Number(val)));
          }
        }

        if (nodeMotionPath) {
          const progressVal = evalProp(nodeId, 'motionPathProgress', stopMs);
          const progressPct = progressVal !== undefined
            ? Number(progressVal)
            : clip.durationMs > 0
              ? (stopMs / clip.durationMs) * 100
              : 0;
          const startChVal = evalProp(nodeId, 'motionPathStart', stopMs);
          const endChVal = evalProp(nodeId, 'motionPathEnd', stopMs);
          const offsetChVal = evalProp(nodeId, 'motionPathOffset', stopMs);
          const timedMp = evaluateMotionPathBindingAtTime(nodeMotionPath, stopMs, evaluateEasing);
          const effectiveMp: MotionPathBinding =
            startChVal !== undefined || endChVal !== undefined || offsetChVal !== undefined
              ? {
                  ...timedMp,
                  startPct: startChVal !== undefined ? Math.max(0, Math.min(100, Number(startChVal))) : timedMp.startPct,
                  endPct: endChVal !== undefined ? Math.max(0, Math.min(100, Number(endChVal))) : timedMp.endPct,
                  offsetPx: offsetChVal !== undefined ? Math.max(-4000, Math.min(4000, Number(offsetChVal))) : timedMp.offsetPx,
                }
              : timedMp;
          const mpSample = evaluateMotionPathAtProgress(effectiveMp, progressPct);
          if (mpSample) {
            const effW = evalWidth ?? node.width;
            const effH = evalHeight ?? node.height;
            rawWorldDx = mpSample.x - effW / 2 - node.x;
            rawWorldDy = mpSample.y - effH / 2 - node.y;
            hasXTrack = true;
            hasYTrack = true;
            hasTransform = true;
            if (effectiveMp.autoOrient) {
              const rotDelta = rotationVal !== undefined ? rotationVal - (node.rotation || 0) : 0;
              rotationVal = roundCssNum(mpSample.tangentAngleDeg + (effectiveMp.orientOffsetDeg ?? 0) + rotDelta);
            }
          }
        }

        if (hasFilterTracks) {
          const filterTokens: string[] = [];
          const effBlur = stopLayerBlur !== undefined ? stopLayerBlur : (staticLayerBlur?.radius ?? 0);
          if (trackedProps.has('layerBlur') || effBlur > 0) {
            filterTokens.push(`blur(${Math.max(0, roundCssNum(effBlur))}px)`);
          }
          if (!isBoxShadowNode && hasShadowTracks) {
            const sx = stopShadowX ?? staticDropShadow?.x ?? 0;
            const sy = stopShadowY ?? staticDropShadow?.y ?? 12;
            const sb = stopShadowBlur ?? staticDropShadow?.blur ?? 24;
            const sa = stopShadowOpacity !== undefined ? stopShadowOpacity : parsedStaticShadow.alpha;
            const scolor = sanitizeCssValue(formatColorWithAlpha(parsedStaticShadow.hex, sa), 'rgba(15, 23, 42, 0)');
            filterTokens.push(`drop-shadow(${roundCssNum(sx)}px ${roundCssNum(sy)}px ${Math.max(0, roundCssNum(sb))}px ${scolor})`);
          }
          const effBrightness = stopBrightness !== undefined ? stopBrightness : (node.cssFilters?.brightness ?? 100);
          if (trackedProps.has('brightness') || Math.abs(effBrightness - 100) > 0.01) {
            filterTokens.push(`brightness(${roundCssNum(effBrightness)}%)`);
          }
          const effContrast = stopContrast !== undefined ? stopContrast : (node.cssFilters?.contrast ?? 100);
          if (trackedProps.has('contrast') || Math.abs(effContrast - 100) > 0.01) {
            filterTokens.push(`contrast(${roundCssNum(effContrast)}%)`);
          }
          const effSaturate = stopSaturate !== undefined ? stopSaturate : (node.cssFilters?.saturate ?? 100);
          if (trackedProps.has('saturate') || Math.abs(effSaturate - 100) > 0.01) {
            filterTokens.push(`saturate(${roundCssNum(effSaturate)}%)`);
          }
          const effGrayscale = stopGrayscale !== undefined ? stopGrayscale : (node.cssFilters?.grayscale ?? 0);
          if (trackedProps.has('grayscale') || effGrayscale > 0.01) {
            filterTokens.push(`grayscale(${roundCssNum(effGrayscale)}%)`);
          }
          declarations.push(`filter: ${filterTokens.length > 0 ? filterTokens.join(' ') : 'none'};`);
        }

        if (hasBackdropBlurTrack) {
          const effBackdrop = Math.max(0, roundCssNum(stopBackdropBlur ?? 0));
          const valStr = `blur(${effBackdrop}px)`;
          declarations.push(`backdrop-filter: ${valStr};`);
          declarations.push(`-webkit-backdrop-filter: ${valStr};`);
        }

        if (isBoxShadowNode && hasShadowTracks) {
          const sx = stopShadowX ?? staticDropShadow?.x ?? 0;
          const sy = stopShadowY ?? staticDropShadow?.y ?? 12;
          const sb = stopShadowBlur ?? staticDropShadow?.blur ?? 24;
          const ss = stopShadowSpread ?? staticDropShadow?.spread ?? 0;
          const sa = stopShadowOpacity !== undefined ? stopShadowOpacity : parsedStaticShadow.alpha;
          const scolor = sanitizeCssValue(formatColorWithAlpha(parsedStaticShadow.hex, sa), 'rgba(15, 23, 42, 0)');
          const primaryShadow = `${roundCssNum(sx)}px ${roundCssNum(sy)}px ${Math.max(0, roundCssNum(sb))}px ${roundCssNum(ss)}px ${scolor}`;
          const allShadows = [primaryShadow, ...otherStaticBoxShadows];
          declarations.push(`box-shadow: ${allShadows.join(', ')};`);
        }

        // V2.3: Compose persistent Composition Scale (node.scaleX/scaleY) with animated scale
        // so CSS @keyframes never clobber a node's static scale factor.
        const baseNodeScaleX = node.scaleX ?? 1;
        const baseNodeScaleY = node.scaleY ?? 1;
        const hasStaticNodeScale =
          Math.abs(baseNodeScaleX - 1) > 0.0001 || Math.abs(baseNodeScaleY - 1) > 0.0001;
        let scaleX: number | undefined =
          scale !== undefined
            ? Math.round(baseNodeScaleX * scale * 10000) / 10000
            : hasStaticNodeScale
              ? Math.round(baseNodeScaleX * 10000) / 10000
              : undefined;
        let scaleY: number | undefined =
          scale !== undefined
            ? Math.round(baseNodeScaleY * scale * 10000) / 10000
            : hasStaticNodeScale
              ? Math.round(baseNodeScaleY * 10000) / 10000
              : undefined;
        if (node.type === 'component-instance' && (evalWidth !== undefined || evalHeight !== undefined)) {
          const wRatio = (evalWidth ?? node.width) / Math.max(1, node.width);
          const hRatio = (evalHeight ?? node.height) / Math.max(1, node.height);
          const baseScale = scale ?? 1;
          scaleX = Math.round(wRatio * baseScale * baseNodeScaleX * 10000) / 10000;
          scaleY = Math.round(hRatio * baseScale * baseNodeScaleY * 10000) / 10000;
          rawWorldDx += ((evalWidth ?? node.width) - node.width) / 2;
          rawWorldDy += ((evalHeight ?? node.height) - node.height) / 2;
          hasXTrack = true;
          hasYTrack = true;
        }

        // Subtract nearest animated ancestor's world translation so nested children never double-translate
        let ancWorldDx = 0;
        let ancWorldDy = 0;
        if (nearestAnimatedAncestor) {
          for (const anc of animatedAncestors) {
            const ax = evalProp(anc.id, 'x', stopMs);
            if (ax !== undefined) {
              ancWorldDx = Number(ax) - anc.x;
              break;
            }
          }
          for (const anc of animatedAncestors) {
            const ay = evalProp(anc.id, 'y', stopMs);
            if (ay !== undefined) {
              ancWorldDy = Number(ay) - anc.y;
              break;
            }
          }
        }

        const parentAnimWorldRot = directParent
          ? getEffectiveAnimWorldRotation(directParent, stopMs)
          : 0;

        // Project world delta into parent's rotated local coordinate space (handling animated parent rotation!)
        let localDx = hasXTrack ? rawWorldDx - ancWorldDx : 0;
        let localDy = hasYTrack ? rawWorldDy - ancWorldDy : 0;
        if (
          directParent &&
          directParent.type !== 'group' &&
          (hasXTrack || hasYTrack) &&
          Math.abs(parentAnimWorldRot - parentStaticWorldRot) > 0.01
        ) {
          const pcx0 = directParent.x + directParent.width / 2;
          const pcy0 = directParent.y + directParent.height / 2;
          const pEvalW = Number(evalProp(directParent.id, 'width', stopMs) ?? directParent.width);
          const pEvalH = Number(evalProp(directParent.id, 'height', stopMs) ?? directParent.height);
          const pcxAnim = Number(evalProp(directParent.id, 'x', stopMs) ?? directParent.x) + pEvalW / 2;
          const pcyAnim = Number(evalProp(directParent.id, 'y', stopMs) ?? directParent.y) + pEvalH / 2;

          const ccx0 = node.x + node.width / 2;
          const ccy0 = node.y + node.height / 2;
          const ccxAnim = node.x + rawWorldDx + (evalWidth ?? node.width) / 2;
          const ccyAnim = node.y + rawWorldDy + (evalHeight ?? node.height) / 2;

          const sRad = (parentStaticWorldRot * Math.PI) / 180;
          const sCos = Math.cos(sRad);
          const sSin = Math.sin(sRad);
          const c0LocalX = (ccx0 - pcx0) * sCos + (ccy0 - pcy0) * sSin;
          const c0LocalY = -(ccx0 - pcx0) * sSin + (ccy0 - pcy0) * sCos;

          const aRad = (parentAnimWorldRot * Math.PI) / 180;
          const aCos = Math.cos(aRad);
          const aSin = Math.sin(aRad);
          const targetLocalX = (ccxAnim - pcxAnim) * aCos + (ccyAnim - pcyAnim) * aSin;
          const targetLocalY = -(ccxAnim - pcxAnim) * aSin + (ccyAnim - pcyAnim) * aCos;

          const sizeShiftX = node.type === 'component-instance' ? 0 : ((evalWidth ?? node.width) - node.width) / 2;
          const sizeShiftY = node.type === 'component-instance' ? 0 : ((evalHeight ?? node.height) - node.height) / 2;
          localDx = targetLocalX - c0LocalX - sizeShiftX;
          localDy = targetLocalY - c0LocalY - sizeShiftY;
        } else if (
          (Math.abs(localDx) > 0.001 || Math.abs(localDy) > 0.001) &&
          Math.abs(parentStaticWorldRot) > 0.01
        ) {
          const rad = (parentStaticWorldRot * Math.PI) / 180;
          const cos = Math.cos(rad);
          const sin = Math.sin(rad);
          const nextLocalDx = localDx * cos + localDy * sin;
          const nextLocalDy = -localDx * sin + localDy * cos;
          localDx = nextLocalDx;
          localDy = nextLocalDy;
        }
        const dx = roundCssNum(localDx + (node.visualOffset?.x ?? 0));
        const dy = roundCssNum(localDy + (node.visualOffset?.y ?? 0));

        // Compute effective local rotation (preserving static rotation when rotation isn't keyed,
        // and subtracting animated parent rotation to prevent double-rotation)
        let effectiveLocalRot: number | undefined;
        if (rotationVal !== undefined) {
          effectiveLocalRot = roundCssNum(rotationVal - parentAnimWorldRot);
        } else if (hasTransform && Math.abs(staticLocalRot) > 0.01) {
          effectiveLocalRot = staticLocalRot;
        }

        let maskTransformDecl: string | null = null;
        if (hasTransform) {
          if (useComposedTransformProps) {
            const propDecls: string[] = [];
            if (clipDrivesTx) propDecls.push(`--folio-tx: ${dx}px;`);
            if (clipDrivesTy) propDecls.push(`--folio-ty: ${dy}px;`);
            if (clipDrivesRot) propDecls.push(`--folio-rot: ${effectiveLocalRot ?? staticLocalRot}deg;`);
            if (clipDrivesSx) propDecls.push(`--folio-sx: ${scaleX ?? baseNodeScaleX};`);
            if (clipDrivesSy) propDecls.push(`--folio-sy: ${scaleY ?? baseNodeScaleY};`);
            if (propDecls.length > 0) {
              declarations.push(...propDecls);
              if (shouldEmitMaskBaseSync) {
                maskTransformDecl = propDecls.join(' ');
              }
            }
          } else {
            const parts: string[] = [];
            const maskParts: string[] = [];
            if (constraints?.horizontal === 'center') parts.push('translateX(-50%)');
            if (constraints?.vertical === 'center') parts.push('translateY(-50%)');
            if (dx !== 0 || dy !== 0) {
              parts.push(`translate(${dx}px, ${dy}px)`);
              maskParts.push(`translate(${dx}px, ${dy}px)`);
            }
            if (effectiveLocalRot !== undefined) {
              parts.push(`rotate(${effectiveLocalRot}deg)`);
              maskParts.push(`rotate(${effectiveLocalRot}deg)`);
            }
            if (scaleX !== undefined && scaleY !== undefined) {
              const scToken = Math.abs(scaleX - scaleY) < 0.001 ? `scale(${scaleX})` : `scale(${scaleX}, ${scaleY})`;
              parts.push(scToken);
              maskParts.push(scToken);
            }
            const tiltFragment = emitSurface3DTransformFragment(node.surface3d);
            const composedTransform = composeTransformWith3D(parts.join(' '), tiltFragment);
            declarations.push(`transform: ${composedTransform ?? 'none'};`);
            if (shouldEmitMaskBaseSync) {
              maskTransformDecl = `transform: ${maskParts.length > 0 ? maskParts.join(' ') : 'none'};`;
            }
          }
        }

        if (hasMixedEasings && stopIdx < stops.length - 1 && segmentEasings[stopIdx]) {
          declarations.push(`animation-timing-function: ${segmentEasings[stopIdx]};`);
        }

        if (declarations.length > 0) {
          lines.push(`  ${formatPct(stopMs, clip.durationMs)} { ${declarations.join(' ')} }`);
        }

        if (shouldEmitMaskBaseSync && maskTransformDecl) {
          const maskStopDecls = [maskTransformDecl];
          if (hasMixedEasings && stopIdx < stops.length - 1 && segmentEasings[stopIdx]) {
            maskStopDecls.push(`animation-timing-function: ${segmentEasings[stopIdx]};`);
          }
          maskBaseKeyframeLines.push(`  ${formatPct(stopMs, clip.durationMs)} { ${maskStopDecls.join(' ')} }`);
        }
      }
      lines.push('}');

      const attrSelector = `[data-folio-id="${escapeAttrValue(nodeId)}"]`;
      const animSpec = `${kfName} ${clip.durationMs}ms ${dominantEasing} ${iteration} ${fillMode}`;
      if (clip.autoplay) {
        const list = autoplayWrapperSpecEntries.get(nodeId) ?? [];
        list.push({ clipId: clip.id, spec: animSpec });
        autoplayWrapperSpecEntries.set(nodeId, list);
      }
      const willChangeParts = ['transform', 'opacity'];
      if (hasFilterTracks) willChangeParts.push('filter');
      if (hasBackdropBlurTrack) willChangeParts.push('backdrop-filter');
      if (useComposedTransformProps) {
        deferredTriggeredWrapperRules.push({
          nodeId,
          clipId: clip.id,
          playClass,
          attrSelector,
          animSpec,
          willChangeParts,
        });
      } else {
        const resolvedOriginCss = formatNodeCssTransformOrigin(node);
        const originRule =
          resolvedOriginCss !== '50% 50%' || node.transformOrigin || node.customPivot
            ? ` transform-origin: ${resolvedOriginCss};`
            : '';
        lines.push(
          `.${playClass} ${attrSelector}, ${attrSelector}.${playClass} { animation: ${animSpec}; will-change: ${willChangeParts.join(', ')};${originRule} }`,
        );
        lines.push(
          `.${playClass}--reverse ${attrSelector}, ${attrSelector}.${playClass}--reverse { animation-direction: reverse; }`,
        );
        lines.push(
          `.${playClass}--paused ${attrSelector}, ${attrSelector}.${playClass}--paused { animation-play-state: paused; }`,
        );
        lines.push(
          `.${playClass}--stopped ${attrSelector}, ${attrSelector}.${playClass}--stopped { animation: none; }`,
        );
      }

      if (shouldEmitMaskBaseSync && maskBaseKeyframeLines.length > 0) {
        const maskKfName = `${kfName}--maskbase`;
        const maskSel = `[data-folio-mask-base="${escapeAttrValue(nodeId)}"]`;
        const maskAnimSpec = `${maskKfName} ${clip.durationMs}ms ${dominantEasing} ${iteration} ${fillMode}`;
        if (clip.autoplay) {
          const list = autoplayMaskBaseSpecEntries.get(nodeId) ?? [];
          list.push({ clipId: clip.id, spec: maskAnimSpec });
          autoplayMaskBaseSpecEntries.set(nodeId, list);
        }
        lines.push(`@keyframes ${maskKfName} {`);
        lines.push(...maskBaseKeyframeLines);
        lines.push('}');
        if (useComposedTransformProps) {
          deferredTriggeredMaskBaseRules.push({
            nodeId,
            clipId: clip.id,
            playClass,
            maskSel,
            maskAnimSpec,
          });
        } else {
          const maskOriginCss =
            node.customPivot || node.transformOrigin
              ? formatNodeCssTransformOrigin(node)
              : 'center';
          lines.push(
            `.${playClass} ${maskSel} { transform-box: fill-box; transform-origin: ${maskOriginCss}; animation: ${maskAnimSpec}; }`,
          );
          lines.push(`.${playClass}--reverse ${maskSel} { animation-direction: reverse; }`);
          lines.push(`.${playClass}--paused ${maskSel} { animation-play-state: paused; }`);
          lines.push(`.${playClass}--stopped ${maskSel} { animation: none; }`);
        }
      }

      // Build independent SVG path & arrowhead polygon @keyframes with their own accurate timing!
      if (svgTracks.length > 0) {
        const svgStopSet = new Set<number>([0, clip.durationMs]);
        for (const track of svgTracks) {
          for (const kf of track.keyframes) {
            svgStopSet.add(Math.max(0, Math.min(clip.durationMs, Math.round(kf.timeMs))));
          }
        }
        const rawSvgStops = [...svgStopSet].sort((a, b) => a - b);
        const useDenseSvgLinear = tracksRequireDenseLinearSampling(svgTracks, clip.durationMs, [], false);
        const svgStops = useDenseSvgLinear
          ? buildDenseTimestamps(clip.durationMs, rawSvgStops)
          : rawSvgStops;
        const svgDominantEasing = useDenseSvgLinear ? 'linear' : pickDominantEasing(svgTracks);
        const svgSegmentEasings: Array<string | null> = useDenseSvgLinear
          ? svgStops.map(() => null)
          : svgStops.map((stopMs, idx) => {
              if (idx >= svgStops.length - 1) return null;
              const seg = resolveSegmentEasing(svgTracks, stopMs, svgStops[idx + 1]);
              return seg ? toCssTimingFunction(seg) : null;
            });
        const svgHasMixedEasings =
          !useDenseSvgLinear && svgSegmentEasings.some((e) => e !== null && e !== svgDominantEasing);

        const svgPathKeyframeLines: string[] = [];
        const svgPolygonKeyframeLines: string[] = [];

        for (let stopIdx = 0; stopIdx < svgStops.length; stopIdx += 1) {
          const stopMs = svgStops[stopIdx];
          const svgPathDecls: string[] = [];
          const svgPolyDecls: string[] = [];
          for (const track of svgTracks) {
            const val = evaluateTrackAtTime(track, stopMs);
            if (val === undefined) continue;
            if (track.property === 'fill') {
              const safeColor = sanitizeCssValue(String(val), 'rgba(0, 0, 0, 0)');
              svgPathDecls.push(`fill: ${safeColor};`);
            } else if (track.property === 'stroke') {
              const safeStroke = sanitizeCssValue(String(val), 'rgba(0, 0, 0, 0)');
              svgPathDecls.push(`stroke: ${safeStroke};`);
              if (pathHasArrows) {
                svgPolyDecls.push(`fill: ${safeStroke};`);
              }
            } else if (track.property === 'strokeWidth') {
              const sw = Math.max(0, roundCssNum(Number(val)));
              svgPathDecls.push(`stroke-width: ${sw}px;`);
            }
          }
          if (svgPathDecls.length > 0) {
            if (svgHasMixedEasings && stopIdx < svgStops.length - 1 && svgSegmentEasings[stopIdx]) {
              svgPathDecls.push(`animation-timing-function: ${svgSegmentEasings[stopIdx]};`);
            }
            svgPathKeyframeLines.push(`  ${formatPct(stopMs, clip.durationMs)} { ${svgPathDecls.join(' ')} }`);
          }
          if (svgPolyDecls.length > 0) {
            if (svgHasMixedEasings && stopIdx < svgStops.length - 1 && svgSegmentEasings[stopIdx]) {
              svgPolyDecls.push(`animation-timing-function: ${svgSegmentEasings[stopIdx]};`);
            }
            svgPolygonKeyframeLines.push(`  ${formatPct(stopMs, clip.durationMs)} { ${svgPolyDecls.join(' ')} }`);
          }
        }

        if (svgPathKeyframeLines.length > 0) {
          const svgKfName = `${kfName}--svg`;
          const pathSel = `${attrSelector} > svg path`;
          const svgAnimSpec = `${svgKfName} ${clip.durationMs}ms ${svgDominantEasing} ${iteration} ${fillMode}`;
          if (clip.autoplay) {
            const list = autoplaySvgPathSpecs.get(nodeId) ?? [];
            list.push(svgAnimSpec);
            autoplaySvgPathSpecs.set(nodeId, list);
          }
          lines.push(`@keyframes ${svgKfName} {`);
          lines.push(...svgPathKeyframeLines);
          lines.push('}');
          lines.push(
            `.${playClass} ${pathSel}, ${attrSelector}.${playClass} > svg path { animation: ${svgAnimSpec}; }`,
          );
          lines.push(
            `.${playClass}--reverse ${pathSel}, ${attrSelector}.${playClass}--reverse > svg path { animation-direction: reverse; }`,
          );
          lines.push(
            `.${playClass}--paused ${pathSel}, ${attrSelector}.${playClass}--paused > svg path { animation-play-state: paused; }`,
          );
          lines.push(
            `.${playClass}--stopped ${pathSel}, ${attrSelector}.${playClass}--stopped > svg path { animation: none; }`,
          );
        }

        if (svgPolygonKeyframeLines.length > 0) {
          const polyKfName = `${kfName}--poly`;
          const polySel = `${attrSelector} > svg polygon`;
          const polyAnimSpec = `${polyKfName} ${clip.durationMs}ms ${svgDominantEasing} ${iteration} ${fillMode}`;
          if (clip.autoplay) {
            const list = autoplaySvgPolySpecs.get(nodeId) ?? [];
            list.push(polyAnimSpec);
            autoplaySvgPolySpecs.set(nodeId, list);
          }
          lines.push(`@keyframes ${polyKfName} {`);
          lines.push(...svgPolygonKeyframeLines);
          lines.push('}');
          lines.push(
            `.${playClass} ${polySel}, ${attrSelector}.${playClass} > svg polygon { animation: ${polyAnimSpec}; }`,
          );
          lines.push(
            `.${playClass}--reverse ${polySel}, ${attrSelector}.${playClass}--reverse > svg polygon { animation-direction: reverse; }`,
          );
          lines.push(
            `.${playClass}--paused ${polySel}, ${attrSelector}.${playClass}--paused > svg polygon { animation-play-state: paused; }`,
          );
          lines.push(
            `.${playClass}--stopped ${polySel}, ${attrSelector}.${playClass}--stopped > svg polygon { animation: none; }`,
          );
        }
      }

      // Build Trim Path per-contour CSS @keyframes (`stroke-dasharray`, `stroke-dashoffset`, `stroke-opacity`)
      if (
        trimTracks.length > 0 &&
        (node.type === 'path' || node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse')
      ) {
        const contourLengths = getNodeContourLengths(node);
        const trimMode: TrimPathMode =
          trimTracks.find((t) => t.trimMode)?.trimMode ??
          ('style' in node && 'trimMode' in node.style ? node.style.trimMode : undefined) ??
          'simultaneous';
        const trimStopSet = new Set<number>([0, clip.durationMs]);
        for (const tr of trimTracks) {
          for (const kf of tr.keyframes) {
            trimStopSet.add(Math.max(0, Math.min(clip.durationMs, Math.round(kf.timeMs))));
          }
        }
        const trimStops = buildDenseTimestamps(clip.durationMs, [...trimStopSet]);
        const trimStartTrack = trimTracks.find((t) => t.property === 'trimStart');
        const trimEndTrack = trimTracks.find((t) => t.property === 'trimEnd');
        const trimOffsetTrack = trimTracks.find((t) => t.property === 'trimOffset');
        const baseTrimStart = 'style' in node && 'trimStart' in node.style ? (node.style.trimStart ?? 0) : 0;
        const baseTrimEnd = 'style' in node && 'trimEnd' in node.style ? (node.style.trimEnd ?? 100) : 100;
        const baseTrimOffset = 'style' in node && 'trimOffset' in node.style ? (node.style.trimOffset ?? 0) : 0;

        for (let cIdx = 0; cIdx < contourLengths.length; cIdx += 1) {
          const cLen = contourLengths[cIdx];
          if (cLen <= 0.01) continue;
          const trimKfName = `${kfName}--trim-${cIdx}`;
          const trimSel = `${attrSelector} [data-folio-trim-contour="${cIdx}"]`;
          lines.push(`@keyframes ${trimKfName} {`);
          for (const stopMs of trimStops) {
            const sVal = trimStartTrack ? Number(evaluateTrackAtTime(trimStartTrack, stopMs) ?? baseTrimStart) : baseTrimStart;
            const eVal = trimEndTrack ? Number(evaluateTrackAtTime(trimEndTrack, stopMs) ?? baseTrimEnd) : baseTrimEnd;
            const oVal = trimOffsetTrack ? Number(evaluateTrackAtTime(trimOffsetTrack, stopMs) ?? baseTrimOffset) : baseTrimOffset;
            const intervals = computeContourTrimIntervals(contourLengths, sVal, eVal, oVal, trimMode)[cIdx] ?? [];
            const dash = intervalsToSvgStrokeDash(cLen, intervals);
            const dashStr = dash.full
              ? `${roundCssNum(cLen)} ${roundCssNum(cLen + 4)}`
              : dash.dasharray ?? `0 ${roundCssNum(cLen + 4)}`;
            const offsetNum = dash.full ? 0 : (dash.dashoffset ?? 0);
            const opacityDecl = dash.visible ? 'stroke-opacity: 1;' : 'stroke-opacity: 0;';
            lines.push(
              `  ${formatPct(stopMs, clip.durationMs)} { stroke-dasharray: ${dashStr}; stroke-dashoffset: ${roundCssNum(offsetNum)}; ${opacityDecl} }`,
            );
          }
          lines.push('}');
          const trimAnimSpec = `${trimKfName} ${clip.durationMs}ms linear ${iteration} ${fillMode}`;
          if (clip.autoplay) {
            const key = `${nodeId}::${cIdx}`;
            const list = autoplayTrimSpecs.get(key) ?? [];
            list.push(trimAnimSpec);
            autoplayTrimSpecs.set(key, list);
          }
          lines.push(
            `.${playClass} ${trimSel}, ${attrSelector}.${playClass} [data-folio-trim-contour="${cIdx}"] { animation: ${trimAnimSpec}; }`,
          );
          lines.push(
            `.${playClass}--reverse ${trimSel}, ${attrSelector}.${playClass}--reverse [data-folio-trim-contour="${cIdx}"] { animation-direction: reverse; }`,
          );
          lines.push(
            `.${playClass}--paused ${trimSel}, ${attrSelector}.${playClass}--paused [data-folio-trim-contour="${cIdx}"] { animation-play-state: paused; }`,
          );
          lines.push(
            `.${playClass}--stopped ${trimSel}, ${attrSelector}.${playClass}--stopped [data-folio-trim-contour="${cIdx}"] { animation: none; }`,
          );
        }
      }
    }
  }

  // Emit composed base transform formulas for multi-transform-clip nodes so independent
  // `@keyframes` writing `--folio-tx`/`--folio-ty`/`--folio-rot`/`--folio-sx`/`--folio-sy`
  // compose in exact FOLIO TRS order: [constraint centering] -> translate -> rotate -> scale.
  for (const [nodeId, cfg] of multiTransformBaseConfigs.entries()) {
    const attrSelector = `[data-folio-id="${escapeAttrValue(nodeId)}"]`;
    const baseRot = Math.abs(cfg.staticLocalRot) > 0.01 ? cfg.staticLocalRot : 0;
    const transformTokens: string[] = [];
    if (cfg.centerH) transformTokens.push('translateX(-50%)');
    if (cfg.centerV) transformTokens.push('translateY(-50%)');
    transformTokens.push(
      'translate(var(--folio-tx), var(--folio-ty)) rotate(var(--folio-rot)) scale(var(--folio-sx), var(--folio-sy))',
    );
    const baseNode = nodesById.get(nodeId);
    const baseVx = roundCssNum(baseNode?.visualOffset?.x ?? 0);
    const baseVy = roundCssNum(baseNode?.visualOffset?.y ?? 0);
    const baseSx = Math.round((baseNode?.scaleX ?? 1) * 10000) / 10000;
    const baseSy = Math.round((baseNode?.scaleY ?? 1) * 10000) / 10000;
    const baseOriginCss =
      baseNode && (baseNode.customPivot || baseNode.transformOrigin)
        ? formatNodeCssTransformOrigin(baseNode)
        : null;
    const baseOriginRule = baseOriginCss ? ` transform-origin: ${baseOriginCss};` : '';
    const baseSelector = nodeId.includes('__')
      ? `[data-folio-component] ${attrSelector}${attrSelector}, ${attrSelector}`
      : attrSelector;
    lines.push(
      `${baseSelector} { --folio-tx: ${baseVx}px; --folio-ty: ${baseVy}px; --folio-rot: ${baseRot}deg; --folio-sx: ${baseSx}; --folio-sy: ${baseSy};${baseOriginRule} transform: ${transformTokens.join(' ')}; }`,
    );
    if (cfg.isMaskBase) {
      const maskSel = `[data-folio-mask-base="${escapeAttrValue(nodeId)}"]`;
      const maskOriginCss = baseOriginCss ?? 'center';
      lines.push(
        `${maskSel} { --folio-tx: ${baseVx}px; --folio-ty: ${baseVy}px; --folio-rot: ${baseRot}deg; --folio-sx: ${baseSx}; --folio-sy: ${baseSy}; transform-box: fill-box; transform-origin: ${maskOriginCss}; transform: translate(var(--folio-tx), var(--folio-ty)) rotate(var(--folio-rot)) scale(var(--folio-sx), var(--folio-sy)); }`,
      );
    }
  }

  // Emit composed autoplay rules before media queries so explicit `.folio-anim-play-*`
  // trigger classes (higher specificity) still override cleanly when triggered by Node Logic.
  for (const [nodeId, entries] of autoplayWrapperSpecEntries.entries()) {
    const attrSelector = `[data-folio-id="${escapeAttrValue(nodeId)}"]`;
    const specs = entries.map((entry) => entry.spec);
    lines.push(`${attrSelector} { animation: ${specs.join(', ')}; will-change: transform, opacity; }`);
  }
  for (const [nodeId, entries] of autoplayMaskBaseSpecEntries.entries()) {
    const maskSel = `[data-folio-mask-base="${escapeAttrValue(nodeId)}"]`;
    const maskNode = nodesById.get(nodeId);
    const maskOriginCss =
      maskNode && (maskNode.customPivot || maskNode.transformOrigin)
        ? formatNodeCssTransformOrigin(maskNode)
        : 'center';
    const specs = entries.map((entry) => entry.spec);
    lines.push(`${maskSel} { transform-box: fill-box; transform-origin: ${maskOriginCss}; animation: ${specs.join(', ')}; }`);
  }

  // Emit deferred triggered rules for multi-transform-clip nodes so triggering a clip via
  // Node Logic layers cleanly on top of active autoplay clips targeting other transform channels.
  for (const rule of deferredTriggeredWrapperRules) {
    const otherAutoplaySpecs = (autoplayWrapperSpecEntries.get(rule.nodeId) ?? [])
      .filter((entry) => entry.clipId !== rule.clipId)
      .map((entry) => entry.spec);
    const layeredSpecs = [...otherAutoplaySpecs, rule.animSpec];
    lines.push(
      `.${rule.playClass} ${rule.attrSelector}, ${rule.attrSelector}.${rule.playClass} { animation: ${layeredSpecs.join(', ')}; will-change: ${rule.willChangeParts.join(', ')}; }`,
    );
    lines.push(
      `.${rule.playClass}--reverse ${rule.attrSelector}, ${rule.attrSelector}.${rule.playClass}--reverse { animation-direction: reverse; }`,
    );
    lines.push(
      `.${rule.playClass}--paused ${rule.attrSelector}, ${rule.attrSelector}.${rule.playClass}--paused { animation-play-state: paused; }`,
    );
    lines.push(
      `.${rule.playClass}--stopped ${rule.attrSelector}, ${rule.attrSelector}.${rule.playClass}--stopped { animation: none; }`,
    );
  }
  for (const rule of deferredTriggeredMaskBaseRules) {
    const otherAutoplaySpecs = (autoplayMaskBaseSpecEntries.get(rule.nodeId) ?? [])
      .filter((entry) => entry.clipId !== rule.clipId)
      .map((entry) => entry.spec);
    const layeredSpecs = [...otherAutoplaySpecs, rule.maskAnimSpec];
    const maskNode = nodesById.get(rule.nodeId);
    const maskOriginCss =
      maskNode && (maskNode.customPivot || maskNode.transformOrigin)
        ? formatNodeCssTransformOrigin(maskNode)
        : 'center';
    lines.push(
      `.${rule.playClass} ${rule.maskSel} { transform-box: fill-box; transform-origin: ${maskOriginCss}; animation: ${layeredSpecs.join(', ')}; }`,
    );
    lines.push(`.${rule.playClass}--reverse ${rule.maskSel} { animation-direction: reverse; }`);
    lines.push(`.${rule.playClass}--paused ${rule.maskSel} { animation-play-state: paused; }`);
    lines.push(`.${rule.playClass}--stopped ${rule.maskSel} { animation: none; }`);
  }

  for (const [nodeId, specs] of autoplaySvgPathSpecs.entries()) {
    const attrSelector = `[data-folio-id="${escapeAttrValue(nodeId)}"]`;
    lines.push(`${attrSelector} > svg path { animation: ${specs.join(', ')}; }`);
  }
  for (const [nodeId, specs] of autoplaySvgPolySpecs.entries()) {
    const attrSelector = `[data-folio-id="${escapeAttrValue(nodeId)}"]`;
    lines.push(`${attrSelector} > svg polygon { animation: ${specs.join(', ')}; }`);
  }
  for (const [key, specs] of autoplayTrimSpecs.entries()) {
    const splitIdx = key.lastIndexOf('::');
    const nodeId = key.slice(0, splitIdx);
    const cIdx = key.slice(splitIdx + 2);
    const attrSelector = `[data-folio-id="${escapeAttrValue(nodeId)}"]`;
    lines.push(`${attrSelector} [data-folio-trim-contour="${cIdx}"] { animation: ${specs.join(', ')}; }`);
  }

  lines.push('@media (prefers-reduced-motion: reduce) {');
  lines.push('  [data-folio-id], [data-folio-mask-base], [data-folio-id] > svg path, [data-folio-id] > svg polygon, [data-folio-id] [data-folio-trim-contour] { animation: none !important; transition: none !important; }');
  lines.push('}');

  return lines.join('\n');
}

export interface LivePreviewAnimationClipDescriptor {
  id: string;
  name: string;
  className: string;
  durationMs: number;
  loop: boolean;
  autoplay: boolean;
  targetNodeIds: string[];
  scope?: MotionClipScope;
  componentId?: string;
  instanceId?: string;
  sourceClipId?: string;
  scrollTrigger?: ScrollTriggerConfig;
}

export function buildLivePreviewAnimationPayload(
  project: FolioProject,
  page: FolioPage,
): LivePreviewAnimationClipDescriptor[] {
  const index = resolvePageMotionClipIndex(project, page);
  return index.allResolved.map((entry) => ({
    id: entry.scopedClipId,
    name: entry.clip.name,
    className: entry.cssClassName,
    durationMs: entry.clip.durationMs,
    loop: entry.clip.loop,
    autoplay: entry.clip.autoplay,
    targetNodeIds: [...entry.targetNodeIds],
    scope: entry.owner.scope,
    ...(entry.owner.componentId ? { componentId: entry.owner.componentId } : {}),
    ...(entry.owner.instanceId ? { instanceId: entry.owner.instanceId } : {}),
    sourceClipId: entry.owner.sourceClipId,
    ...(entry.clip.scrollTrigger?.enabled ? { scrollTrigger: entry.clip.scrollTrigger } : {}),
  }));
}

export type CompiledMorphEasing =
  | 'linear'
  | 'spring'
  | 'bounce-out'
  | 'elastic-out'
  | { t: 'cb'; b: readonly [number, number, number, number] }
  | { t: 'lut'; y: number[] };

export interface CompiledMorphContour {
  n: number;
  closed: boolean;
  /** Interleaved [x, y, hiX, hiY, hoX, hoY] * n (6 numbers per anchor). */
  from: number[];
  to: number[];
  /** Optional linearly interpolated per-anchor corner radii; kept out of the geometry stride. */
  cornerRadiiFrom?: number[];
  cornerRadiiTo?: number[];
  pointTypesFrom?: Array<'c' | 's' | 'y'>;
  pointTypesTo?: Array<'c' | 's' | 'y'>;
}

export interface CompiledMorphSegment {
  t0: number;
  t1: number;
  easing: CompiledMorphEasing;
  n: number;
  closed: boolean;
  /** Interleaved [x, y, hiX, hiY, hoX, hoY] * n (6 numbers per anchor). */
  from: number[];
  to: number[];
  /** Optional linearly interpolated per-anchor corner radii; kept out of the geometry stride. */
  cornerRadiiFrom?: number[];
  cornerRadiiTo?: number[];
  pointTypesFrom?: Array<'c' | 's' | 'y'>;
  pointTypesTo?: Array<'c' | 's' | 'y'>;
  /** Optional matched subpath / hole contours for multi-contour morphing. */
  subpaths?: CompiledMorphContour[];
}

export interface CompiledMorphTrack {
  nodeId: string;
  kfName: string;
  segments: CompiledMorphSegment[];
}

export interface CompiledMorphClip {
  id: string;
  className: string;
  kfPrefix: string;
  durationMs: number;
  loop: boolean;
  autoplay: boolean;
  tracks: CompiledMorphTrack[];
}

function compileMorphEasing(easing: AnimationEasing): CompiledMorphEasing {
  if (easing === 'linear' || easing === 'spring' || easing === 'bounce-out' || easing === 'elastic-out') {
    return easing;
  }
  if (isMultiPointEasing(easing)) {
    const steps = 32;
    const y: number[] = [];
    for (let i = 0; i <= steps; i += 1) {
      y.push(Math.round(evaluateEasing(easing, i / steps) * 10000) / 10000);
    }
    return { t: 'lut', y };
  }
  return { t: 'cb', b: easingToCubicBezier(easing) };
}

function packBuffer6(buf: Float64Array, flags: Uint8Array, count: number): number[] {
  const out: number[] = new Array(count * 6);
  for (let i = 0; i < count; i += 1) {
    const src = i * 7;
    const dst = i * 6;
    const x = Math.round(buf[src] * 100) / 100;
    const y = Math.round(buf[src + 1] * 100) / 100;
    const f = flags[i];
    out[dst] = x;
    out[dst + 1] = y;
    out[dst + 2] = f & 1 ? Math.round(buf[src + 2] * 100) / 100 : x;
    out[dst + 3] = f & 1 ? Math.round(buf[src + 3] * 100) / 100 : y;
    out[dst + 4] = f & 2 ? Math.round(buf[src + 4] * 100) / 100 : x;
    out[dst + 5] = f & 2 ? Math.round(buf[src + 5] * 100) / 100 : y;
  }
  return out;
}

function packPointTypes(types: ReadonlyArray<'c' | 's' | 'y'>): Array<'c' | 's' | 'y'> {
  return Array.from(types);
}

function packCornerRadii(buf: Float64Array, flags: Uint8Array, count: number): number[] | undefined {
  const radii = new Array<number>(count);
  let hasRadius = false;
  for (let i = 0; i < count; i += 1) {
    const value = flags[i] & FLAG_CR ? buf[i * 7 + 6] : 0;
    const radius = typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value * 100) / 100) : 0;
    radii[i] = radius;
    if (radius > 0.01) hasRadius = true;
  }
  return hasRadius ? radii : undefined;
}

/**
 * Single canonical compiler for page + component-instance `pathMorph` animation clips.
 * Shared by Live Preview, standalone HTML5 export, AND React TSX runtime export so
 * all three targets produce 1:1 identical single-contour and multi-contour Bezier motion.
 */
/**
 * Compiles one Shape Morph track into the same normalized Bézier segments used by
 * Live Preview and HTML/React exports. State Machine codegen consumes this helper
 * so morph topology matching and easing stay identical across playback targets.
 */
export function compileMorphTrack(
  clipId: string,
  track: AnimationTrack,
  durationMs: number,
): CompiledMorphTrack | null {
  if (track.property !== 'pathMorph' || track.keyframes.length === 0) return null;
  const sorted = sortKeyframes(track.keyframes);
  const segments: CompiledMorphSegment[] = [];

  if (sorted.length === 1) {
    const snapStr = String(sorted[0].value);
    const pair = prepareMorphPair(snapStr, snapStr);
    if (pair && pair.compatible && pair.pointCount >= 2) {
      const packed = packBuffer6(pair.fromBuf, pair.flags, pair.pointCount);
      const pointTypes = packPointTypes(pair.fromTypes);
      const radii = packCornerRadii(pair.fromBuf, pair.flags, pair.pointCount);
      const subpaths: CompiledMorphContour[] | undefined =
        pair.subpathPairs && pair.subpathPairs.length > 0
          ? pair.subpathPairs.map((sp) => {
              const spPacked = packBuffer6(sp.fromBuf, sp.flags, sp.pointCount);
              const spPointTypes = packPointTypes(sp.fromTypes);
              const spRadii = packCornerRadii(sp.fromBuf, sp.flags, sp.pointCount);
              return {
                n: sp.pointCount,
                closed: sp.closed,
                from: spPacked,
                to: spPacked,
                pointTypesFrom: spPointTypes,
                pointTypesTo: spPointTypes,
                ...(spRadii ? { cornerRadiiFrom: spRadii, cornerRadiiTo: spRadii } : {}),
              };
            })
          : undefined;
      segments.push({
        t0: 0,
        t1: Math.max(1, durationMs),
        easing: 'linear',
        n: pair.pointCount,
        closed: pair.closed,
        from: packed,
        to: packed,
        pointTypesFrom: pointTypes,
        pointTypesTo: pointTypes,
        ...(radii ? { cornerRadiiFrom: radii, cornerRadiiTo: radii } : {}),
        ...(subpaths ? { subpaths } : {}),
      });
    }
  } else {
    for (let i = 0; i < sorted.length - 1; i += 1) {
      const a = sorted[i];
      const b = sorted[i + 1];
      const pair = prepareMorphPair(String(a.value), String(b.value));
      if (!pair || !pair.compatible || pair.pointCount < 2) continue;
      const pointTypesFrom = packPointTypes(pair.fromTypes);
      const pointTypesTo = packPointTypes(pair.toTypes);
      const radiiFrom = packCornerRadii(pair.fromBuf, pair.flags, pair.pointCount);
      const radiiTo = packCornerRadii(pair.toBuf, pair.flags, pair.pointCount);
      const subpaths: CompiledMorphContour[] | undefined =
        pair.subpathPairs && pair.subpathPairs.length > 0
          ? pair.subpathPairs.map((sp) => {
              const spPointTypesFrom = packPointTypes(sp.fromTypes);
              const spPointTypesTo = packPointTypes(sp.toTypes);
              const spRadiiFrom = packCornerRadii(sp.fromBuf, sp.flags, sp.pointCount);
              const spRadiiTo = packCornerRadii(sp.toBuf, sp.flags, sp.pointCount);
              return {
                n: sp.pointCount,
                closed: sp.closed,
                from: packBuffer6(sp.fromBuf, sp.flags, sp.pointCount),
                to: packBuffer6(sp.toBuf, sp.flags, sp.pointCount),
                pointTypesFrom: spPointTypesFrom,
                pointTypesTo: spPointTypesTo,
                ...(spRadiiFrom ? { cornerRadiiFrom: spRadiiFrom } : {}),
                ...(spRadiiTo ? { cornerRadiiTo: spRadiiTo } : {}),
              };
            })
          : undefined;
      segments.push({
        t0: Math.round(a.timeMs),
        t1: Math.round(b.timeMs),
        easing: compileMorphEasing(b.easing),
        n: pair.pointCount,
        closed: pair.closed,
        from: packBuffer6(pair.fromBuf, pair.flags, pair.pointCount),
        to: packBuffer6(pair.toBuf, pair.flags, pair.pointCount),
        pointTypesFrom,
        pointTypesTo,
        ...(radiiFrom ? { cornerRadiiFrom: radiiFrom } : {}),
        ...(radiiTo ? { cornerRadiiTo: radiiTo } : {}),
        ...(subpaths ? { subpaths } : {}),
      });
    }
  }

  if (segments.length === 0) return null;
  return {
    nodeId: track.targetNodeId,
    kfName: getKeyframesName(clipId, track.targetNodeId),
    segments,
  };
}

/**
 * Single canonical compiler for page + component-instance `pathMorph` animation clips.
 * Shared by Live Preview, standalone HTML5 export, AND React TSX runtime export so
 * all three targets produce 1:1 identical single-contour and multi-contour Bezier motion.
 */
export function compilePageMorphClips(
  project: FolioProject,
  page: FolioPage,
): CompiledMorphClip[] {
  const pageClips = (project.animations ?? []).filter((clip) => clip.pageId === page.id);
  const { scopedClips } = collectPageComponentInstanceAnimations(project, page);
  const clips = [...pageClips, ...scopedClips];
  const compiledClips: CompiledMorphClip[] = [];

  for (const clip of clips) {
    const morphTracks: CompiledMorphTrack[] = [];
    for (const track of clip.tracks) {
      const compiledTrack = compileMorphTrack(clip.id, track, clip.durationMs);
      if (compiledTrack) morphTracks.push(compiledTrack);
    }
    if (morphTracks.length > 0) {
      compiledClips.push({
        id: clip.id,
        className: getClipCssClassName(clip),
        kfPrefix: `folio-kf-${slugifyMotionId(clip.id)}-`,
        durationMs: Math.max(1, clip.durationMs),
        loop: clip.loop,
        autoplay: clip.autoplay && !clip.scrollTrigger?.enabled,
        tracks: morphTracks,
      });
    }
  }

  return compiledClips;
}

/**
 * Generates a compact, zero-`eval`, CSP-safe inline `<script>` that drives real
 * cubic Bezier Native Shape Morph animations (single-contour and multi-contour/holes)
 * inside Live Preview and HTML5 exports, with exact Folio easing parity
 * (`cubic-bezier`, `spring`, `bounce-out`, `elastic-out`, `multi-point`) and live
 * Web Animations clock synchronization against CSS `@keyframes`.
 * Returns `''` when the page has no `pathMorph` tracks.
 */
export function buildLivePreviewMorphScript(
  project: FolioProject,
  page: FolioPage,
): string {
  const compiledClips = compilePageMorphClips(project, page);
  if (compiledClips.length === 0) return '';

  const serialized = JSON.stringify(compiledClips).replace(/</g, '\\u003c');
  return [
    '(function(){',
    `  var CLIPS=${serialized};`,
    '  var reduced=typeof window!=="undefined"&&window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches;',
    '  function solveBezier(b,x){',
    '    if(x<=0)return 0;if(x>=1)return 1;',
    '    var x1=Math.max(0,Math.min(1,b[0])),y1=b[1],x2=Math.max(0,Math.min(1,b[2])),y2=b[3];',
    '    if(Math.abs(x1-y1)<1e-6&&Math.abs(x2-y2)<1e-6)return x;',
    '    var cx=3*x1,bx=3*(x2-x1)-cx,ax=1-cx-bx;',
    '    var cy=3*y1,by=3*(y2-y1)-cy,ay=1-cy-by;',
    '    var u=x;',
    '    for(var i=0;i<8;i++){',
    '      var xe=((ax*u+bx)*u+cx)*u-x;',
    '      if(Math.abs(xe)<1e-6)return((ay*u+by)*u+cy)*u;',
    '      var dx=(3*ax*u+2*bx)*u+cx;',
    '      if(Math.abs(dx)<1e-6)break;',
    '      u-=xe/dx;',
    '    }',
    '    var lo=0,hi=1;u=x;',
    '    for(var k=0;k<18;k++){',
    '      var xv=((ax*u+bx)*u+cx)*u;',
    '      if(Math.abs(xv-x)<1e-6)break;',
    '      if(x>xv)lo=u;else hi=u;u=0.5*(lo+hi);',
    '    }',
    '    return((ay*u+by)*u+cy)*u;',
    '  }',
    '  function evalEasing(e,x){',
    '    if(x<=0)return 0;if(x>=1)return 1;',
    '    if(e==="linear")return x;',
    '    if(e==="spring")return 1-Math.exp(-6*x)*Math.cos(x*Math.PI*2.5);',
    '    if(e==="elastic-out")return Math.pow(2,-10*x)*Math.sin((x*10-0.75)*(2*Math.PI/3))+1;',
    '    if(e==="bounce-out"){',
    '      var n1=7.5625,d1=2.75;',
    '      if(x<1/d1)return n1*x*x;',
    '      if(x<2/d1){x-=1.5/d1;return n1*x*x+0.75;}',
    '      if(x<2.5/d1){x-=2.25/d1;return n1*x*x+0.9375;}',
    '      x-=2.625/d1;return n1*x*x+0.984375;',
    '    }',
    '    if(e&&e.t==="cb")return solveBezier(e.b,x);',
    '    if(e&&e.t==="lut"&&e.y&&e.y.length>1){',
    '      var idx=x*(e.y.length-1),lo=Math.floor(idx),hi=Math.min(e.y.length-1,lo+1),f=idx-lo;',
    '      return e.y[lo]+(e.y[hi]-e.y[lo])*f;',
    '    }',
    '    return x;',
    '  }',
    "  function morphSerializeContour(parts,points,closed){",
    "    if(!points.length)return;",
    "    var first=points[0],d=\"M \"+morphRound(first.x)+\" \"+morphRound(first.y);",
    "    var segments=closed?points.length:points.length-1;",
    "    for(var i=0;i<segments;i++){",
    "      var a=points[i],b=points[(i+1)%points.length],c1=a.handleOut||a,c2=b.handleIn||b;",
    "      d+=\" C \"+morphRound(c1.x)+\" \"+morphRound(c1.y)+\" \"+morphRound(c2.x)+\" \"+morphRound(c2.y)+\" \"+morphRound(b.x)+\" \"+morphRound(b.y);",
    "    }",
    "    if(closed)d+=\" Z\";",
    "    parts.push(d);",
    "  }",
    "  function morphRound(value){return Math.round(value*100)/100;}",
    "  function morphExpandCorners(points,closed){",
    "    var count=points.length,expanded=[];",
    "    for(var i=0;i<count;i++){",
    "      var current=points[i],radius=typeof current.cornerRadius===\"number\"&&Number.isFinite(current.cornerRadius)?current.cornerRadius:0;",
    "      var openEndpoint=!closed&&(i===0||i===count-1);",
    "      var hasHandles=Boolean(current.handleIn||current.handleOut);",
    "      if(radius<=0.01||openEndpoint||hasHandles||current.pointType!==\"corner\"){",
    "        expanded.push(current);",
    "        continue;",
    "      }",
    "      var previous=points[(i-1+count)%count],next=points[(i+1)%count];",
    "      var vx=previous.x-current.x,vy=previous.y-current.y,nx=next.x-current.x,ny=next.y-current.y;",
    "      var previousLength=Math.hypot(vx,vy),nextLength=Math.hypot(nx,ny);",
    "      if(previousLength<0.1||nextLength<0.1){",
    "        expanded.push(current);",
    "        continue;",
    "      }",
    "      var distance=Math.min(radius,previousLength*0.48,nextLength*0.48);",
    "      if(distance<=0.05){",
    "        expanded.push(current);",
    "        continue;",
    "      }",
    "      var entryX=current.x+(vx/previousLength)*distance,entryY=current.y+(vy/previousLength)*distance;",
    "      var exitX=current.x+(nx/nextLength)*distance,exitY=current.y+(ny/nextLength)*distance,kappa=0.5522847498307936;",
    "      expanded.push({x:morphRound(entryX),y:morphRound(entryY),handleOut:{x:morphRound(entryX+(current.x-entryX)*kappa),y:morphRound(entryY+(current.y-entryY)*kappa)}});",
    "      expanded.push({x:morphRound(exitX),y:morphRound(exitY),handleIn:{x:morphRound(exitX+(current.x-exitX)*kappa),y:morphRound(exitY+(current.y-exitY)*kappa)}});",
    "    }",
    "    return expanded;",
    "  }",
    "  function appendContourD(rawParts,roundedParts,n,closed,a,b,t,radiiFrom,radiiTo,typesFrom,typesTo,cornerRadii,pointTypes){",
    "    if(n<2)return;",
    "    var points=[];",
    "    for(var i=0;i<n;i++){",
    "      var offset=i*6,x=a[offset]+(b[offset]-a[offset])*t,y=a[offset+1]+(b[offset+1]-a[offset+1])*t;",
    "      var hiX=a[offset+2]+(b[offset+2]-a[offset+2])*t,hiY=a[offset+3]+(b[offset+3]-a[offset+3])*t;",
    "      var hoX=a[offset+4]+(b[offset+4]-a[offset+4])*t,hoY=a[offset+5]+(b[offset+5]-a[offset+5])*t;",
    "      var fromRadius=radiiFrom&&typeof radiiFrom[i]===\"number\"?radiiFrom[i]:0,toRadius=radiiTo&&typeof radiiTo[i]===\"number\"?radiiTo[i]:0;",
    "      var radius=Math.max(0,fromRadius+(toRadius-fromRadius)*t),typeCode=t>=0.5?(typesTo&&typesTo[i]||\"c\"):(typesFrom&&typesFrom[i]||\"c\"),point={id:\"morph-\"+i,x:x,y:y,pointType:typeCode===\"s\"?\"smooth\":typeCode===\"y\"?\"symmetric\":\"corner\"};",
    "      if(Math.hypot(hiX-x,hiY-y)>0.02)point.handleIn={x:hiX,y:hiY};",
    "      if(Math.hypot(hoX-x,hoY-y)>0.02)point.handleOut={x:hoX,y:hoY};",
    "      if(radius>0.01)point.cornerRadius=radius;",
    "      points.push(point);cornerRadii.push(radius);pointTypes.push(typeCode);",
    "    }",
    "    morphSerializeContour(rawParts,points,closed);",
    "    morphSerializeContour(roundedParts,morphExpandCorners(points,closed),closed);",
    "  }",
    "  function buildPathD(seg,t){",
    "    var rawParts=[],roundedParts=[],cornerRadii=[],pointTypes=[];",
    "    appendContourD(rawParts,roundedParts,seg.n,seg.closed,seg.from,seg.to,t,seg.cornerRadiiFrom,seg.cornerRadiiTo,seg.pointTypesFrom,seg.pointTypesTo,cornerRadii,pointTypes);",
    "    if(seg.subpaths&&seg.subpaths.length){",
    "      for(var s=0;s<seg.subpaths.length;s++){",
    "        var sp=seg.subpaths[s];",
    "        appendContourD(rawParts,roundedParts,sp.n,sp.closed,sp.from,sp.to,t,sp.cornerRadiiFrom,sp.cornerRadiiTo,sp.pointTypesFrom,sp.pointTypesTo,cornerRadii,pointTypes);",
    "      }",
    "    }",
    "    return {rawD:rawParts.join(\" \"),roundedD:roundedParts.join(\" \"),cornerRadii:cornerRadii,pointTypes:pointTypes};",
    "  }",
    "  function evalTrack(tr,timeMs){",
    "    var segs=tr.segments;if(!segs.length)return null;",
    "    if(timeMs<=segs[0].t0)return buildPathD(segs[0],0);",
    "    var last=segs[segs.length-1];",
    "    if(timeMs>=last.t1)return buildPathD(last,1);",
    "    for(var i=0;i<segs.length;i++){",
    "      var s=segs[i];",
    "      if(timeMs>=s.t0&&timeMs<=s.t1){",
    "        var span=s.t1-s.t0,raw=span>0?(timeMs-s.t0)/span:1;",
    "        return buildPathD(s,evalEasing(s.easing,raw));",
    "      }",
    "    }",
    "    return buildPathD(last,1);",
    "  }",
    '  function findWrapEl(nodeId){',
    '    var esc=nodeId.replace(/"/g,"\\\\\\"");',
    '    return document.querySelector("[data-folio-id=\\""+esc+"\\"]");',
    '  }',
    '  function findPathEls(nodeId){',
    '    var wrap=findWrapEl(nodeId);',
    '    if(!wrap)return[];',
    '    var tagged=wrap.querySelectorAll("svg path[data-folio-morph-path]");',
    '    if(tagged&&tagged.length)return tagged;',
    '    var p=wrap.querySelector("svg path");',
    '    return p?[p]:[];',
    '  }',
    '  function readSyncedCssTime(st){',
    '    for(var i=0;i<st.clip.tracks.length;i++){',
    '      var tr=st.clip.tracks[i];',
    '      var wrap=findWrapEl(tr.nodeId);',
    '      if(!wrap||typeof wrap.getAnimations!=="function")continue;',
    '      var anims=wrap.getAnimations();',
    '      for(var j=0;j<anims.length;j++){',
    '        var an=anims[j];',
    '        if(an&&an.animationName===tr.kfName&&an.currentTime!==null&&typeof an.currentTime==="number"&&isFinite(an.currentTime)){',
    '          return{time:an.currentTime,state:an.playState};',
    '        }',
    '      }',
    '    }',
    '    if(st.clip.kfPrefix&&typeof document.getAnimations==="function"){',
    '      var allAnims=document.getAnimations();',
    '      for(var m=0;m<allAnims.length;m++){',
    '        var a=allAnims[m];',
    '        if(a&&typeof a.animationName==="string"&&a.animationName.indexOf(st.clip.kfPrefix)===0&&a.currentTime!==null&&typeof a.currentTime==="number"&&isFinite(a.currentTime)){',
    '          return{time:a.currentTime,state:a.playState};',
    '        }',
    '      }',
    '    }',
    '    return null;',
    '  }',
    '  var states=CLIPS.map(function(clip){',
    '    return{clip:clip,playing:Boolean(clip.autoplay)&&!reduced,startAt:0,elapsed:0,reverse:false};',
    '  });',
    '  function trackHasSubpaths(tr){',
    '    for(var i=0;i<tr.segments.length;i++){if(tr.segments[i].subpaths&&tr.segments[i].subpaths.length)return true;}',
    '    return false;',
    '  }',
    '  function renderAt(st,timeMs){',
    '    var t=st.reverse?(st.clip.durationMs-timeMs):timeMs;',
    '    if(t<0)t=0;if(t>st.clip.durationMs)t=st.clip.durationMs;',
    '    for(var i=0;i<st.clip.tracks.length;i++){',
    '      var tr=st.clip.tracks[i];',
    '      var els=findPathEls(tr.nodeId);',
    '      if(!els.length)continue;',
    '      var geometry=evalTrack(tr,t);',
    '      var multi=trackHasSubpaths(tr),pathSkinBound=false;',
    '      for(var k=0;k<els.length;k++){if(els[k].getAttribute&&els[k].getAttribute("data-folio-path-skin-bound")==="true"){pathSkinBound=true;break;}}',
    '      if(geometry){var d=pathSkinBound?geometry.rawD:geometry.roundedD;for(var k=0;k<els.length;k++){els[k].__folioPathSkinSourceD=geometry.rawD;els[k].__folioPathSkinCornerRadii=geometry.cornerRadii;els[k].__folioPathSkinPointTypes=geometry.pointTypes;els[k].setAttribute("d",d);if(multi&&!els[k].getAttribute("fill-rule"))els[k].setAttribute("fill-rule","evenodd");}}',
    '    }',
    '  }',
    '  document.addEventListener("folio-scroll-progress",function(event){',
    '    var detail=event&&event.detail;if(!detail||typeof detail.clipId!=="string"||!isFinite(detail.timeMs))return;',
    '    for(var i=0;i<states.length;i++){var st=states[i];if(st.clip.id===detail.clipId&&!st.clip.autoplay){st.playing=false;st.elapsed=detail.timeMs;renderAt(st,detail.timeMs);}}',
    '  });',
    '  function syncClassState(){',
    '    var root=document.documentElement;',
    '    if(!root)return;',
    '    for(var i=0;i<states.length;i++){',
    '      var st=states[i],cls=st.clip.className;',
    '      var hasPlay=root.classList.contains(cls);',
    '      var hasRev=root.classList.contains(cls+"--reverse");',
    '      var hasPause=root.classList.contains(cls+"--paused");',
    '      var hasStop=root.classList.contains(cls+"--stopped");',
    '      st.reverse=hasRev;',
    '      if(hasStop){st.playing=false;st.elapsed=0;renderAt(st,0);continue;}',
    '      if(hasPause){st.playing=false;continue;}',
    '      if((hasPlay||st.clip.autoplay)&&!reduced){',
    '        if(!st.playing){st.playing=true;st.startAt=performance.now()-st.elapsed;}',
    '      }',
    '    }',
    '  }',
    '  function tick(now){',
    '    var anyActive=false;',
    '    for(var i=0;i<states.length;i++){',
    '      var st=states[i];',
    '      if(!st.playing)continue;',
    '      var synced=readSyncedCssTime(st);',
    '      var elapsed;',
    '      if(synced){',
    '        var ct=synced.time;',
    '        if(st.clip.loop){elapsed=((ct%st.clip.durationMs)+st.clip.durationMs)%st.clip.durationMs;anyActive=true;}',
    '        else if(ct>=st.clip.durationMs||synced.state==="finished"){elapsed=st.clip.durationMs;st.playing=false;}',
    '        else{elapsed=Math.max(0,ct);anyActive=true;}',
    '      }else{',
    '        if(!st.startAt)st.startAt=now;',
    '        elapsed=now-st.startAt;',
    '        if(st.clip.loop){elapsed=elapsed%st.clip.durationMs;anyActive=true;}',
    '        else if(elapsed>=st.clip.durationMs){elapsed=st.clip.durationMs;st.playing=false;}',
    '        else{anyActive=true;}',
    '      }',
    '      st.elapsed=elapsed;',
    '      renderAt(st,elapsed);',
    '    }',
    '    if(anyActive)requestAnimationFrame(tick);',
    '  }',
    '  function start(){',
    '    for(var i=0;i<states.length;i++)renderAt(states[i],0);',
    '    syncClassState();',
    '    if(!reduced&&states.some(function(s){return s.playing;})){requestAnimationFrame(tick);}',
    '    if(typeof MutationObserver!=="undefined"&&document.documentElement){',
    '      new MutationObserver(function(){',
    '        var wasPlaying=states.some(function(s){return s.playing;});',
    '        syncClassState();',
    '        if(!wasPlaying&&!reduced&&states.some(function(s){return s.playing;})){requestAnimationFrame(tick);}',
    '      }).observe(document.documentElement,{attributes:true,attributeFilter:["class"]});',
    '    }',
    '  }',
    '  if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",start);}else{start();}',
    '})();',
  ].join('\n');
}

/**
 * React hook version of the exact Live Preview scroll driver. Geometry, nested
 * scrollers, pin/release, scene rails, ResizeObserver, and MutationObserver all
 * share the same implementation and emit the same folio-scroll-progress event.
 */
export function buildReactScrollHookSource(): string {
  const script = buildLivePreviewScrollRuntime('[]');
  const opening = '(function(){\n';
  const closing = '\n})();';
  if (!script.startsWith(opening) || !script.endsWith(closing)) {
    throw new Error('Unexpected Live Preview scroll runtime wrapper.');
  }

  let body = script.slice(opening.length, -closing.length);
  const replacements: Array<[string, string]> = [
    ['  var CLIPS=[];', '  var CLIPS=clips;'],
    ['  var scheduled=false;', '  var scheduled=false;\n  var disposed=false;'],
    [
      '  function schedule(){if(scheduled)return;scheduled=true;requestAnimationFrame(applyScrollProgress);}',
      '  function schedule(){if(disposed||scheduled)return;scheduled=true;requestAnimationFrame(function(){if(disposed){scheduled=false;return;}applyScrollProgress();});}',
    ],
    [
      '    if(measureScheduled)return;',
      '    if(disposed||measureScheduled)return;',
    ],
    [
      '      measureScheduled=false;',
      '      measureScheduled=false;\n      if(disposed)return;',
    ],
    [
      '  if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",start,{once:true});}else{start();}',
      `  start();
  return function cleanup(){
    disposed=true;
    window.removeEventListener("scroll",schedule);
    window.removeEventListener("resize",scheduleMeasure);
    window.removeEventListener("orientationchange",scheduleMeasure);
    document.removeEventListener("load",scheduleMeasure,true);
    document.removeEventListener("error",scheduleMeasure,true);
    document.removeEventListener("DOMContentLoaded",start);
    for(var i=0;i<observedScrollContainers.length;i++)observedScrollContainers[i].removeEventListener("scroll",schedule);
    observedScrollContainers=[];
    if(geometryResizeObserver)geometryResizeObserver.disconnect();
    if(geometryMutationObserver)geometryMutationObserver.disconnect();
    if(document.fonts&&typeof document.fonts.removeEventListener==="function")document.fonts.removeEventListener("loadingdone",scheduleMeasure);
    if(window.visualViewport)window.visualViewport.removeEventListener("resize",scheduleMeasure);
    restorePinMeasurements();
    for(var j=0;j<CLIPS.length;j++){root.classList.remove(CLIPS[j].className,CLIPS[j].className+"--paused");}
  };`,
    ],
  ];

  for (const [before, after] of replacements) {
    const count = body.split(before).length - 1;
    if (count !== 1) throw new Error('Scroll hook source transform expected one match: ' + before.slice(0, 80));
    body = body.replace(before, after);
  }

  return [
    '// Generated by FOLIO Native Scroll Motion Runtime (React Hook).',
    '// @ts-nocheck -- runtime source is shared verbatim with the CSP-safe browser driver.',
    "import { useEffect } from 'react';",
    '',
    'export type FolioScrollClip = Readonly<Record<string, any>>;',
    '',
    'export function useFolioScroll(clips: readonly FolioScrollClip[]): void {',
    '  useEffect(() => {',
    '    if (!Array.isArray(clips) || clips.length === 0) return;',
    '    return (function(){',
    ...body.split('\n').map((line) => `      ${line}`),
    '    })();',
    '  }, [clips]);',
    '}',
    '',
  ].join('\n');
}


export interface LivePreviewScrollClipDescriptor {
  id: string;
  className: string;
  keyframePrefix: string;
  durationMs: number;
  componentId?: string;
  instanceId?: string;
  scrollTrigger: ScrollTriggerConfig;
}

/**
 * Builds a compact, CSP-safe scroll driver for existing Motion keyframes.
 * The browser runtime only reads page geometry and scrubs CSS Animation.currentTime;
 * all interpolation, easing and DOM keyframe construction stay in the canonical
 * Animation compiler. Shape Morph receives the same clip-local time event.
 */
export function compilePageScrollClipDescriptors(
  project: FolioProject,
  page: FolioPage,
): LivePreviewScrollClipDescriptor[] {
  const index = resolvePageMotionClipIndex(project, page, { includeBoneOnlyClips: true });
  return index.allResolved
    .filter((entry) => entry.clip.scrollTrigger?.enabled)
    .map((entry) => ({
      id: entry.scopedClipId,
      className: entry.cssClassName,
      keyframePrefix: `folio-kf-${slugifyMotionId(entry.scopedClipId)}-`,
      durationMs: entry.clip.durationMs,
      ...(entry.owner.componentId ? { componentId: entry.owner.componentId } : {}),
      ...(entry.owner.instanceId ? { instanceId: entry.owner.instanceId } : {}),
      scrollTrigger: entry.clip.scrollTrigger!,
    }));
}

export function buildLivePreviewScrollScript(
  project: FolioProject,
  page: FolioPage,
): string {
  const clips = compilePageScrollClipDescriptors(project, page);
  if (clips.length === 0) return '';
  const serialized = JSON.stringify(clips).replace(/</g, '\\u003c');
  return buildLivePreviewScrollRuntime(serialized);
}

function buildLivePreviewScrollRuntime(serialized: string): string {
  return [
    '(function(){',
    `  var CLIPS=${serialized};`,
    '  var reduced=typeof window!=="undefined"&&window.matchMedia&&window.matchMedia("(prefers-reduced-motion: reduce)").matches;',
    '  if(reduced||!CLIPS.length)return;',
    '  var root=document.documentElement;',
    '  var boundsByClip=Object.create(null);',
    '  var sceneBoundsByClip=Object.create(null);',
    '  var pinStates=Object.create(null);',
    '  var pageStates=Object.create(null);',
    '  var scheduled=false;',
    '  function edgeFactor(edge){return edge==="center"?0.5:edge==="end"?1:0;}',
    '  function axisData(axis,containerId){',
    '    var customScroller=containerId?findFolioNode(containerId):null;',
    '    if(containerId&&!customScroller)return{offset:NaN,viewport:0,content:0,scroller:null,custom:true};',
    '    if(customScroller){',
    '      if(axis==="horizontal")return{offset:customScroller.scrollLeft||0,viewport:customScroller.clientWidth||0,content:customScroller.scrollWidth||0,scroller:customScroller,custom:true};',
    '      return{offset:customScroller.scrollTop||0,viewport:customScroller.clientHeight||0,content:customScroller.scrollHeight||0,scroller:customScroller,custom:true};',
    '    }',
    '    var scroller=document.scrollingElement||root;',
    '    if(axis==="horizontal"){',
    '      return{offset:window.pageXOffset||scroller.scrollLeft||0,viewport:root.clientWidth||window.innerWidth||0,content:Math.max(scroller.scrollWidth||0,root.scrollWidth||0,document.body?document.body.scrollWidth:0),scroller:scroller,custom:false};',
    '    }',
    '    return{offset:window.pageYOffset||scroller.scrollTop||0,viewport:root.clientHeight||window.innerHeight||0,content:Math.max(scroller.scrollHeight||0,root.scrollHeight||0,document.body?document.body.scrollHeight:0),scroller:scroller,custom:false};',
    '  }',
    '  function restoreAttribute(el,name,value){if(!el)return;if(value===null)el.removeAttribute(name);else el.setAttribute(name,value);}',
    '  function restorePinState(state,after){',
    '    if(!state||!state.el)return;',
    '    if(state.scope==="element"&&state.originalParent&&state.el.parentNode!==state.originalParent){try{state.originalParent.insertBefore(state.el,state.originalNextSibling&&state.originalNextSibling.parentNode===state.originalParent?state.originalNextSibling:null);}catch(_e){}}',
     '    restoreAttribute(state.el,"style",state.originalStyle);',
    '    if(after&&state.releaseOffset){var parentScaleY=Number.isFinite(state.parentScaleY)&&state.parentScaleY>0?state.parentScaleY:1;state.el.style.top=(state.baseTop+state.distance/parentScaleY)+"px";}',
    '    state.el.setAttribute("data-folio-pin-state",after?"released":"before");',
    '    if(state.scope)state.el.setAttribute("data-folio-pin-scope",state.scope);',
    '  }',
    '  function restorePinMeasurements(){',
    '    for(var id in pinStates){if(Object.prototype.hasOwnProperty.call(pinStates,id))restorePinState(pinStates[id],false);}',
    '    for(var pageId in pageStates){if(Object.prototype.hasOwnProperty.call(pageStates,pageId)){var ps=pageStates[pageId];restoreAttribute(ps.el,"style",ps.originalStyle);}}',
    '    pinStates=Object.create(null);pageStates=Object.create(null);sceneBoundsByClip=Object.create(null);',
    '  }',
    '  function measureBounds(){',
    '    restorePinMeasurements();',
    '    var classes=[];',
    '    for(var i=0;i<CLIPS.length;i++){classes.push(CLIPS[i].className,CLIPS[i].className+"--paused");}',
    '    for(var j=0;j<classes.length;j++)root.classList.remove(classes[j]);',
    '    void root.offsetHeight;',
    '    for(var k=0;k<CLIPS.length;k++){',
    '      var c=CLIPS[k],id=c.scrollTrigger.triggerNodeId;',
    '      if(!id){boundsByClip[c.id]=null;sceneBoundsByClip[c.id]=false;continue;}',
    '      var esc=String(id).replace(/"/g,"\\\\\\"");',
    '      var el=document.querySelector("[data-folio-id=\\""+esc+"\\"]");',
    '      if(!el){boundsByClip[c.id]=false;sceneBoundsByClip[c.id]=false;continue;}',
    '      var d=axisData(c.scrollTrigger.axis,c.scrollTrigger.scrollContainerNodeId),rect=el.getBoundingClientRect();',
    '      var page=el.closest?el.closest("main[data-folio-page]"):null;',
    '      var pageRect=page?page.getBoundingClientRect():null;',
    '      var isHorizontal=c.scrollTrigger.axis==="horizontal";',
    '      var axisScale=page?(isHorizontal?(page.offsetWidth>0?pageRect.width/page.offsetWidth:1):(page.offsetHeight>0?pageRect.height/page.offsetHeight:1)):1;',
    '      var scrollerRect=d.custom&&d.scroller?d.scroller.getBoundingClientRect():null;',
    '      if(d.custom&&d.scroller){axisScale=isHorizontal?(d.scroller.offsetWidth>0?scrollerRect.width/d.scroller.offsetWidth:1):(d.scroller.offsetHeight>0?scrollerRect.height/d.scroller.offsetHeight:1);}',
    '      if(!Number.isFinite(axisScale)||axisScale<=0)axisScale=1;',
    '      var rectOrigin=isHorizontal?rect.left:rect.top;',
    '      var pageRectOrigin=pageRect?(isHorizontal?pageRect.left:pageRect.top):0;',
    '      var pageOrigin=pageRect?d.offset+pageRectOrigin:d.offset;',
    '      var start,size;',
    '      if(d.custom){',
    '        if(!d.scroller||!d.scroller.contains(el)){boundsByClip[c.id]=false;sceneBoundsByClip[c.id]=false;continue;}',
    '        var containerOrigin=isHorizontal?scrollerRect.left+d.scroller.clientLeft*axisScale:scrollerRect.top+d.scroller.clientTop*axisScale;',
    '        start=d.offset+(rectOrigin-containerOrigin)/axisScale;',
    '        size=(isHorizontal?rect.width:rect.height)/axisScale;',
    '      }else{',
    '        start=pageOrigin+(rectOrigin-pageRectOrigin)/axisScale;',
    '        size=(isHorizontal?rect.width:rect.height)/axisScale;',
    '      }',
    '      boundsByClip[c.id]=Number.isFinite(start)&&Number.isFinite(size)&&size>0?{start:start,size:size}:false;',
    '      var scene=c.scrollTrigger.sceneTransition;',
    '      if(scene&&scene.type==="horizontal-rail"&&c.scrollTrigger.axis==="vertical"){',
    '      var railEsc=String(scene.railNodeId).replace(/"/g,"\\\\\\"");',
    '      var railEl=document.querySelector("[data-folio-id=\\""+railEsc+"\\"]");',
    '        if(railEl&&el.contains(railEl)){var railRect=railEl.getBoundingClientRect(),travel=(railRect.width-rect.width)/axisScale;sceneBoundsByClip[c.id]=Number.isFinite(travel)&&travel>0?{travel:travel}:false;}',
    '        else sceneBoundsByClip[c.id]=false;',
    '      }else{sceneBoundsByClip[c.id]=null;}',
    '      var pin=c.scrollTrigger.pin;',
    '      if(pin&&pin.enabled&&c.scrollTrigger.axis==="vertical"&&c.scrollTrigger.triggerNodeId){',
    '        var pinEsc=String(pin.targetNodeId).replace(/"/g,"\\\\\\\"");',
    '        var target=document.querySelector("[data-folio-id=\\\""+pinEsc+"\\\"]");',
    '        var page=target&&target.closest("main[data-folio-page]");',
    '        var pinScope=pin.scope==="element"?"element":"section";',
    '        if(target&&page&&target.parentElement&&(pinScope==="element"||target.parentElement===page)){',
    '          var targetStyle=getComputedStyle(target),targetRect=target.getBoundingClientRect();',
    '          var baseTop=parseFloat(targetStyle.top);',
    '          var pageStyle=getComputedStyle(page);',
    '          if(targetStyle.position==="absolute"&&Number.isFinite(baseTop)&&targetRect.width>0&&targetRect.height>0){',
    '            var offsetParent=target.offsetParent||page,offsetParentRect=offsetParent.getBoundingClientRect();',
    '            var parentScaleY=offsetParent.offsetHeight>0?offsetParentRect.height/offsetParent.offsetHeight:1;',
    '            if(!Number.isFinite(parentScaleY)||parentScaleY<=0)parentScaleY=1;',
    '            var pinRange=resolveRange(c,d);',
    '            if(pinRange&&pinRange.end>pinRange.start){',
    '              var pageId=page.getAttribute("data-folio-page")||c.id;',

    '              var releaseDistance=pinRange.end-pinRange.start;',
    '              var releaseSpacing=pinScope==="section"&&pin.releaseSpacing!==false;',
    '              var releaseOffset=pinScope==="element"||releaseSpacing;',
    '              pinStates[c.id]={el:target,page:page,pageId:pageId,originalParent:target.parentNode,originalNextSibling:target.nextSibling,originalStyle:target.getAttribute("style"),baseTop:baseTop,parentScaleY:parentScaleY,baseRect:{left:targetRect.left,width:targetRect.width,height:targetRect.height},topPx:Number.isFinite(pin.topPx)?pin.topPx:0,zIndex:Number.isFinite(pin.zIndex)?pin.zIndex:1000,scope:pinScope,releaseSpacing:releaseSpacing,releaseOffset:releaseOffset,distance:releaseDistance};',
    '              if(releaseSpacing){if(!pageStates[pageId])pageStates[pageId]={el:page,originalStyle:page.getAttribute("style"),baseHeight:Math.max(page.scrollHeight||0,page.offsetHeight||0,parseFloat(pageStyle.minHeight)||0),extra:0};pageStates[pageId].extra+=releaseDistance;}',
    '            }',
    '          }',
    '        }',
    '      }',
    '    }',
    '    for(var pageId in pageStates){if(Object.prototype.hasOwnProperty.call(pageStates,pageId)){var ps=pageStates[pageId];if(ps.extra>0)ps.el.style.minHeight=(ps.baseHeight+ps.extra)+"px";}}',
    '    for(var n=0;n<CLIPS.length;n++){root.classList.add(CLIPS[n].className,CLIPS[n].className+"--paused");}',
    '    void root.offsetHeight;',
    '  }',
    '  function resolveRange(c,d){',
    '    var b=boundsByClip[c.id],triggerStart=0,triggerSize=d.content;',
    '    if(c.scrollTrigger.triggerNodeId){if(!b)return null;triggerStart=b.start;triggerSize=b.size;}',
    '    if(!Number.isFinite(triggerStart)||!Number.isFinite(triggerSize)||triggerSize<=0||d.viewport<=0||d.content<=0)return null;',
    '    var a=c.scrollTrigger.start,z=c.scrollTrigger.end;',
    '    var start=triggerStart+edgeFactor(a.triggerEdge)*triggerSize-edgeFactor(a.viewportEdge)*d.viewport+(a.offsetPx||0);',
    '    var scene=c.scrollTrigger.sceneTransition,end;',
    '    if(scene&&scene.type==="horizontal-rail"){var measured=sceneBoundsByClip[c.id];if(!measured||!Number.isFinite(measured.travel)||measured.travel<=0)return null;end=start+measured.travel;}',
    '    else{end=triggerStart+edgeFactor(z.triggerEdge)*triggerSize-edgeFactor(z.viewportEdge)*d.viewport+(z.offsetPx||0);}',
    '    if(!Number.isFinite(start)||!Number.isFinite(end)||Math.abs(end-start)<0.001)return null;',
    '    return{start:start,end:end};',
    '  }',
    '  function preservePinInheritedStyles(state){',
     '    var computed=getComputedStyle(state.el),props=["color","direction","font-family","font-size","font-style","font-weight","font-kerning","font-optical-sizing","font-stretch","font-variant","letter-spacing","line-height","text-align","text-indent","text-transform","visibility","white-space","word-spacing","writing-mode"];',
     '    for(var i=0;i<props.length;i++){var value=computed.getPropertyValue(props[i]);if(value)state.el.style.setProperty(props[i],value);}',
     '    for(var j=0;j<computed.length;j++){var name=computed[j];if(name&&name.indexOf("--")===0){var custom=computed.getPropertyValue(name);if(custom)state.el.style.setProperty(name,custom);}}',
     '  }',
     '  function applyPin(c,range,scrollOffset){',
    '    var state=pinStates[c.id];if(!state)return;',
    '    if(scrollOffset<range.start){restorePinState(state,false);return;}',
    '    if(scrollOffset>range.end){restorePinState(state,true);return;}',
    '    var el=state.el;',
     '    if(state.scope==="element"&&el.parentNode!==document.body){preservePinInheritedStyles(state);document.body.appendChild(el);}',
    '    el.style.position="fixed";el.style.left=state.baseRect.left+"px";el.style.top=state.topPx+"px";',
    '    el.style.boxSizing="border-box";el.style.width=state.baseRect.width+"px";el.style.height=state.baseRect.height+"px";',
    '    el.style.margin="0";el.style.zIndex=String(state.zIndex);',
    '    el.setAttribute("data-folio-pin-state","pinned");',
    '    if(state.scope)el.setAttribute("data-folio-pin-scope",state.scope);',
    '  }',
    '  function applyScrollProgress(){',
    '    scheduled=false;',
    '    if(!root)return;',
    '    var animations=typeof document.getAnimations==="function"?document.getAnimations():[];',
    '    for(var i=0;i<CLIPS.length;i++){',
    '      var c=CLIPS[i],d=axisData(c.scrollTrigger.axis,c.scrollTrigger.scrollContainerNodeId),range=resolveRange(c,d);',
    '      if(!range)continue;',
    '      if(c.scrollTrigger.pin&&c.scrollTrigger.pin.enabled&&c.scrollTrigger.axis==="vertical"&&range.end>range.start)applyPin(c,range,d.offset);',
    '      var progress=(d.offset-range.start)/(range.end-range.start);',
    '      if(!Number.isFinite(progress))continue;',
    '      progress=Math.max(0,Math.min(1,progress));',
    '      var timeMs=progress*c.durationMs;',
    '      for(var j=0;j<animations.length;j++){',
    '        var an=animations[j];',
    '        if(!an||typeof an.animationName!=="string"||an.animationName.indexOf(c.keyframePrefix)!==0)continue;',
    '        try{an.pause();an.currentTime=timeMs;}catch(_e){}',
    '      }',
    '      var progressDetail={clipId:c.id,sectionId:c.scrollTrigger.triggerNodeId||null,componentId:c.componentId||null,instanceId:c.instanceId||null,progress:progress,timeMs:timeMs};',
    '      try{document.dispatchEvent(new CustomEvent("folio-scroll-progress",{detail:progressDetail}));}catch(_e){}',
    '      try{if(window.parent&&window.parent!==window)window.parent.postMessage({type:"folio-scroll-progress",detail:progressDetail},"*");}catch(_e){}',
    '    }',
    '  }',
    '  var measureScheduled=false;',
    '  var geometryResizeObserver=null;',
    '  var geometryMutationObserver=null;',
    '  var observedGeometryElements=[];',
    '  var observedScrollContainers=[];',
    '  function refreshScrollListeners(){',
    '    var next=[];',
    '    for(var i=0;i<CLIPS.length;i++){',
    '      var id=CLIPS[i].scrollTrigger.scrollContainerNodeId;',
    '      var el=id?findFolioNode(id):null;',
    '      if(el&&next.indexOf(el)<0)next.push(el);',
    '    }',
    '    for(var old=0;old<observedScrollContainers.length;old++){',
    '      if(next.indexOf(observedScrollContainers[old])<0)observedScrollContainers[old].removeEventListener("scroll",schedule);',
    '    }',
    '    for(var j=0;j<next.length;j++){',
    '      if(observedScrollContainers.indexOf(next[j])<0)next[j].addEventListener("scroll",schedule,{passive:true});',
    '    }',
    '    observedScrollContainers=next;',
    '  }',
    '  function schedule(){if(scheduled)return;scheduled=true;requestAnimationFrame(applyScrollProgress);}',
    '  function findFolioNode(id){',
    '    if(!id)return null;',
    '    var nodes=document.querySelectorAll("[data-folio-id]");',
    '    for(var i=0;i<nodes.length;i++){if(nodes[i].getAttribute("data-folio-id")===id)return nodes[i];}',
    '    return null;',
    '  }',
    '  function scheduleMeasure(){',
    '    if(measureScheduled)return;',
    '    measureScheduled=true;',
    '    requestAnimationFrame(function(){',
    '      measureScheduled=false;',
    '      measureBounds();',
    '      refreshGeometryResizeObserver();',
    '      refreshScrollListeners();',
    '      refreshGeometryMutationObserver();',
    '      schedule();',
    '    });',
    '  }',
    '  function refreshGeometryResizeObserver(){',
    '    if(typeof window.ResizeObserver!=="function")return;',
    '    if(!geometryResizeObserver)geometryResizeObserver=new window.ResizeObserver(function(entries){',
    '      for(var i=0;i<entries.length;i++){',
    '        if(isActivelyPinnedSectionNode(entries[i].target))continue;',
    '        scheduleMeasure();return;',
    '      }',
    '    });',
    '    var next=[];',
    '    function add(el){',
    '      if(!el||el.nodeType!==1||el===document.body||el===root)return;',
    '      for(var i=0;i<next.length;i++){if(next[i]===el)return;}',
    '      next.push(el);',
    '      for(var j=0;j<observedGeometryElements.length;j++){if(observedGeometryElements[j]===el)return;}',
    '      try{geometryResizeObserver.observe(el,{box:"border-box"});}catch(_e){try{geometryResizeObserver.observe(el);}catch(_e2){}}',
    '    }',
    '    for(var i=0;i<CLIPS.length;i++){',
    '      var c=CLIPS[i],config=c.scrollTrigger;',
    '      var trigger=config.triggerNodeId?findFolioNode(config.triggerNodeId):null;',
    '      var scrollContainer=config.scrollContainerNodeId?findFolioNode(config.scrollContainerNodeId):null;',
    '      add(scrollContainer);',
    '      var pin=config.pin&&config.pin.enabled?config.pin:null;',
    '      var pinTarget=pin?findFolioNode(pin.targetNodeId):null;',
    '      var scene=config.sceneTransition;',
    '      var rail=scene?findFolioNode(scene.railNodeId):null;',
    '      var sectionPin=Boolean(pin&&pin.scope!=="element");',
    '      if(!(sectionPin&&trigger===pinTarget)&&!(pin&&pin.scope==="element"&&config.triggerNodeId===pin.targetNodeId))add(trigger);',
    '      if(sectionPin&&pinTarget){',
    '        for(var child=0;child<pinTarget.children.length;child++)add(pinTarget.children[child]);',
    '      }else if(!(pin&&pin.scope==="element"))add(pinTarget);',
    '      add(rail);',
    '      if(trigger&&!(pin&&pin.scope==="element")){',
    '        var cursor=trigger;',
    '        while(cursor&&cursor!==document.body&&cursor!==root){',
    '          var parent=cursor.parentElement;',
    '          if(!parent)break;',
    '          var pageWithPin=parent.matches&&parent.matches("main[data-folio-page]")&&pin;',
    '          if(!pageWithPin)add(parent);',
    '          var siblings=parent.children;',
    '          for(var s=0;s<siblings.length;s++){if(siblings[s]===cursor)break;add(siblings[s]);}',
    '          cursor=parent;',
    '        }',
    '      }else if(!trigger){',
    '        var pages=document.querySelectorAll("main[data-folio-page]");',
    '        for(var p=0;p<pages.length;p++){',
    '          var page=pages[p];',
    '          if(!(pin&&pin.enabled&&pin.releaseSpacing!==false))add(page);',
    '          for(var child=0;child<page.children.length;child++)add(page.children[child]);',
    '        }',
    '      }',
    '      if(rail){',
    '        var scenes=rail.querySelectorAll("[data-folio-id]");',
    '        for(var n=0;n<scenes.length;n++)add(scenes[n]);',
    '      }',
    '    }',
    '    for(var old=0;old<observedGeometryElements.length;old++){',
    '      var retained=false;',
    '      for(var current=0;current<next.length;current++){if(observedGeometryElements[old]===next[current]){retained=true;break;}}',
    '      if(!retained){try{geometryResizeObserver.unobserve(observedGeometryElements[old]);}catch(_e){}}',
    '    }',
    '    observedGeometryElements=next;',
    '  }',
    '  function isPinnedElementNode(node){',
    '    if(!node)return false;',
    '    for(var id in pinStates){if(Object.prototype.hasOwnProperty.call(pinStates,id)&&pinStates[id]&&pinStates[id].el===node)return true;}',
    '    return false;',
    '  }',
    '  function isActivelyPinnedSectionNode(node){',
    '    if(!node)return false;',
    '    for(var id in pinStates){',
    '      var state=pinStates[id];',
    '      if(Object.prototype.hasOwnProperty.call(pinStates,id)&&state&&state.el===node&&state.scope==="section"&&state.el.style.position==="fixed")return true;',
    '    }',
    '    return false;',
    '  }',
    '  function refreshGeometryMutationObserver(){',
    '    if(typeof window.MutationObserver!=="function")return;',
    '    if(!geometryMutationObserver)geometryMutationObserver=new window.MutationObserver(function(records){',
    '      for(var i=0;i<records.length;i++){',
    '        var record=records[i];',
    '        if(record.type==="attributes"){if(record.target!==root){scheduleMeasure();return;}continue;}',
    '        if(record.type==="childList"){',
    '          for(var a=0;a<record.addedNodes.length;a++){if(!isPinnedElementNode(record.addedNodes[a])){scheduleMeasure();return;}}',
    '          for(var r=0;r<record.removedNodes.length;r++){if(!isPinnedElementNode(record.removedNodes[r])){scheduleMeasure();return;}}',
    '        }',
    '      }',
    '    });',
    '    geometryMutationObserver.disconnect();',
    '    if(document.body)geometryMutationObserver.observe(document.body,{childList:true});',
    '    var pages=document.querySelectorAll("main[data-folio-page]");',
    '    for(var i=0;i<pages.length;i++){',
    '      geometryMutationObserver.observe(pages[i],{subtree:true,childList:true,attributes:true,attributeFilter:["class","hidden","width","height"]});',
    '    }',
    '  }',
    '  function start(){',
    '    measureBounds();',
    '    refreshGeometryResizeObserver();',
    '    refreshScrollListeners();',
    '    refreshGeometryMutationObserver();',
    '    applyScrollProgress();',
    '    window.addEventListener("scroll",schedule,{passive:true});',
    '    window.addEventListener("resize",scheduleMeasure,{passive:true});',
    '    window.addEventListener("orientationchange",scheduleMeasure,{passive:true});',
    '    document.addEventListener("load",scheduleMeasure,true);',
    '    document.addEventListener("error",scheduleMeasure,true);',
    '    if(document.fonts){',
    '      if(document.fonts.ready&&typeof document.fonts.ready.then==="function")document.fonts.ready.then(scheduleMeasure).catch(function(){});',
    '      if(typeof document.fonts.addEventListener==="function")document.fonts.addEventListener("loadingdone",scheduleMeasure);',
    '    }',
    '    if(window.visualViewport)window.visualViewport.addEventListener("resize",scheduleMeasure,{passive:true});',
    '  }',
    '  if(document.readyState==="loading"){document.addEventListener("DOMContentLoaded",start,{once:true});}else{start();}',
    '})();',
  ].join('\n');
}
