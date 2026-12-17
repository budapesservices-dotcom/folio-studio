import type {
  AnimationClip,
  ComponentDefinition,
  DesignNode,
  FolioPage,
  FolioProject,
} from '../../core/document/types';
import { resolveComponentInstanceNodes } from '../../core/document/components';
import { getProjectDesignTokens } from '../../core/document/tokens';
import { applyAutoLayoutToNodes } from '../layout/autoLayout';
import type { ResolvedMotionClip } from './runtimeContracts';

const MAX_COMPONENT_ANIM_DEPTH = 8;

export function slugifyMotionId(input: string): string {
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'clip';
}

export function getClipCssClassName(clip: Pick<AnimationClip, 'id' | 'name'>): string {
  return `folio-anim-play-${slugifyMotionId(clip.id)}`;
}

/**
 * Deterministic instance-scoped clip ID:
 *   - Top-level instance: `inst-1__clip-1`
 *   - Nested instance:    `outer__inner__clip-1`
 *
 * Guarantees that:
 *   1. Component animations NEVER get copied into `project.animations`.
 *   2. Two different Components with the exact same clip ID (`clip-1`) NEVER collide.
 *   3. Sibling instances of the same Component stay strictly isolated.
 */
export function buildScopedComponentClipId(instancePathId: string, sourceClipId: string): string {
  return `${instancePathId}__${sourceClipId}`;
}

function collectClipTargetNodeIds(clip: AnimationClip): string[] {
  const ids = new Set<string>();
  for (let i = 0; i < clip.tracks.length; i += 1) {
    ids.add(clip.tracks[i].targetNodeId);
  }
  if (clip.motionPaths) {
    for (let i = 0; i < clip.motionPaths.length; i += 1) {
      ids.add(clip.motionPaths[i].targetNodeId);
    }
  }
  return Array.from(ids);
}

function clipHasPlayableData(clip: AnimationClip): boolean {
  return (
    clip.tracks.some((track) => track.keyframes.length > 0) ||
    Boolean(clip.motionPaths && clip.motionPaths.some((mp) => mp.points.length >= 2)) ||
    Boolean(clip.boneTracks && clip.boneTracks.some((track) => track.keyframes.length > 0))
  );
}

export interface ResolvedComponentClipPlayback {
  readonly clip: AnimationClip;
  readonly effectiveAutoplay: boolean;
  readonly effectiveLoop: boolean;
  readonly usesLegacySingleClipFallback: boolean;
}

export interface ComponentClipPlaybackPolicyOptions {
  /**
   * True when the owning Component has Node Logic enabled (`component.nodeLogicEnabled`).
   * Logic-controlled components ALWAYS respect stored `clip.autoplay` and `clip.loop`.
   */
  readonly hasLogicControl?: boolean;
  /**
   * When true, strictly respects stored `clip.autoplay` and `clip.loop` even for
   * legacy passive single-clip components.
   */
  readonly preserveAuthorFlags?: boolean;
}

/**
 * Maps an external playback timestamp `timeMs` into a clip's local `[0, durationMs]`
 * range using deterministic loop/clamp semantics shared across Canvas, Video, SVG,
 * Live Preview, and React exports:
 *   - `loop === true`:  negative-safe modulo wrap `((t % d) + d) % d` (matches CSS `infinite`).
 *   - `loop === false`: clamp to `[0, durationMs]` (matches CSS `1 both` & SMIL `fill="freeze"`).
 */
export function resolveClipSampleTimeMs(
  durationMs: number,
  timeMs: number,
  loop: boolean,
): number {
  const safeDuration = Math.max(1, durationMs);
  if (loop) {
    return ((timeMs % safeDuration) + safeDuration) % safeDuration;
  }
  return Math.max(0, Math.min(safeDuration, timeMs));
}

/**
 * Canonical Component multi-clip playback policy shared by Canvas (`artwork.tsx`),
 * Video/SVG Export (`visualExport.ts` / `svgExport.ts`), Live Preview (`codegen.ts`),
 * React TSX Export (`reactCompiler.ts`), and `useAnimatedComponentsClock.ts`.
 *
 * Rules:
 *   1. Playable clips (`durationMs > 0` with >=1 non-empty track or >=2-point motion path)
 *      are returned in their exact canonical array order in `ComponentDefinition.animations`.
 *   2. Standard Author-Intent Rule (applies to ALL multi-clip components, ALL Logic-controlled
 *      components, and ALL components where any clip explicitly sets `autoplay: true`):
 *        - `effectiveAutoplay = clip.autoplay`
 *        - `effectiveLoop = clip.loop`
 *      Stored flags are NEVER silently mutated to `autoplay: true` or `loop: true`.
 *   3. Narrow Legacy Single-Clip Ambient Contract (explicit backwards-compatibility rule):
 *        - ONLY when a passive component (`!hasLogicControl && !preserveAuthorFlags`) has
 *          EXACTLY ONE playable clip whose stored `autoplay` is `false` (matching legacy
 *          `createAnimationClip` defaults from pre-Animation-Workspace components), that
 *          single clip defaults to ambient playback (`effectiveAutoplay: true, effectiveLoop: true`).
 *   4. Multi-Clip Conflict Resolution:
 *        - Active clips compose in canonical `ComponentDefinition.animations` order via
 *          `composeMotionPoseLayers` (`blendMode: 'override', weight: 1`).
 *        - Non-conflicting nodes and non-conflicting properties compose together.
 *        - When two active clips modify the same property on the same node, the LATER clip
 *          in `ComponentDefinition.animations` deterministically wins (matching CSS
 *          comma-separated `animation:` list precedence).
 */
export function resolveComponentClipsPlaybackPolicy(
  animations: readonly AnimationClip[] | undefined,
  options?: ComponentClipPlaybackPolicyOptions,
): readonly ResolvedComponentClipPlayback[] {
  if (!animations || animations.length === 0) return [];
  const playable = animations.filter(
    (clip) => clip.durationMs > 0 && clipHasPlayableData(clip),
  );
  if (playable.length === 0) return [];

  const ambientPlayable = playable.filter((clip) => !clip.scrollTrigger?.enabled);
  const hasAnyExplicitAutoplay = ambientPlayable.some((clip) => clip.autoplay);
  const useLegacySingleClipFallback =
    !options?.preserveAuthorFlags &&
    !options?.hasLogicControl &&
    ambientPlayable.length === 1 &&
    playable.length === 1 &&
    !hasAnyExplicitAutoplay;

  return playable.map((clip) => ({
    clip,
    // Scroll-driven clips are sampled from scroll position, never by the ambient clock.
    effectiveAutoplay: clip.scrollTrigger?.enabled
      ? false
      : (useLegacySingleClipFallback ? true : clip.autoplay),
    effectiveLoop: clip.scrollTrigger?.enabled
      ? false
      : (useLegacySingleClipFallback ? true : clip.loop),
    usesLegacySingleClipFallback: !clip.scrollTrigger?.enabled && useLegacySingleClipFallback,
  }));
}

export interface ScopedComponentInstanceAnimationsResult {
  readonly scopedClips: AnimationClip[];
  readonly scopedNodesById: Map<string, DesignNode>;
  readonly resolvedClips: ResolvedMotionClip[];
}

/**
 * Recursively collects all embedded `ComponentDefinition.animations` for every
 * `component-instance` placed inside `rootNodes` (page or component master),
 * rewriting each child's `targetNodeId` to `${emittedInstanceId}__${childNodeId}`
 * and each clip ID to `${emittedInstanceId}__${clip.id}`.
 *
 * Preserves canonical ownership: `project.animations` and `component.animations`
 * are NEVER mutated or merged.
 */
export function collectScopedComponentAnimationsFromNodes(
  project: FolioProject,
  rootNodes: readonly DesignNode[],
  ownerPageId: string,
  options?: {
    /** Skip re-entering this component ID (prevents cycles when resolving inside a Component master). */
    initialVisitedComponentIds?: ReadonlySet<string>;
    /** Preserve source autoplay/loop flags instead of defaulting embedded instances to continuous autoplay. */
    preserveAuthorAutoplay?: boolean;
    /** Include playable component clips whose only animation data is `boneTracks` (used by export capability inspection). */
    includeBoneOnlyClips?: boolean;
  },
): ScopedComponentInstanceAnimationsResult {
  const scopedClips: AnimationClip[] = [];
  const scopedNodesById = new Map<string, DesignNode>();
  const resolvedClips: ResolvedMotionClip[] = [];

  if (!project.components || project.components.length === 0) {
    return { scopedClips, scopedNodesById, resolvedClips };
  }

  const componentsById = new Map<string, ComponentDefinition>(
    project.components.map((component) => [component.id, component]),
  );
  const tokens = getProjectDesignTokens(project);
  const preserveAuthorAutoplay = options?.preserveAuthorAutoplay ?? false;
  const includeBoneOnlyClips = options?.includeBoneOnlyClips ?? false;

  const visitNodes = (
    nodes: readonly DesignNode[],
    idPrefix: string,
    visitedComponentIds: ReadonlySet<string>,
    depth: number,
  ) => {
    if (depth >= MAX_COMPONENT_ANIM_DEPTH) return;
    const nodeById = new Map<string, DesignNode>(nodes.map((item) => [item.id, item]));
    const isEffectivelyOnCanvas = (item: DesignNode): boolean => {
      let cursor: DesignNode | undefined = item;
      const seen = new Set<string>();
      while (cursor) {
        if (cursor.onCanvas === false) return false;
        if (!cursor.parentId || seen.has(cursor.parentId)) break;
        seen.add(cursor.parentId);
        cursor = nodeById.get(cursor.parentId);
      }
      return true;
    };
    for (const node of nodes) {
      if (node.type !== 'component-instance' || !isEffectivelyOnCanvas(node)) continue;
      const master = componentsById.get(node.componentId);
      if (!master || visitedComponentIds.has(master.id)) continue;

      const emittedInstanceId = idPrefix ? `${idPrefix}${node.id}` : node.id;
      const childPrefix = `${emittedInstanceId}__`;
      const resolvedRaw = resolveComponentInstanceNodes(node, master, tokens);
      const resolvedChildren = resolvedRaw.some((child) => child.layout && child.layout.mode !== 'none')
        ? applyAutoLayoutToNodes(resolvedRaw, undefined, tokens)
        : resolvedRaw;

      const childIdSet = new Set(resolvedChildren.map((child) => child.id));
      for (const child of resolvedChildren) {
        const scopedId = `${childPrefix}${child.id}`;
        const scopedParentId =
          child.parentId && childIdSet.has(child.parentId)
            ? `${childPrefix}${child.parentId}`
            : undefined;
        const scopedClipMaskBaseId =
          child.clipMaskBaseId && childIdSet.has(child.clipMaskBaseId)
            ? `${childPrefix}${child.clipMaskBaseId}`
            : undefined;
        scopedNodesById.set(scopedId, {
          ...child,
          id: scopedId,
          ...(scopedParentId ? { parentId: scopedParentId } : { parentId: undefined }),
          ...(scopedClipMaskBaseId ? { clipMaskBaseId: scopedClipMaskBaseId } : { clipMaskBaseId: undefined }),
        });
      }

      if (master.animations && master.animations.length > 0) {
        const policyEntries = resolveComponentClipsPlaybackPolicy(master.animations, {
          hasLogicControl: Boolean(master.nodeLogicEnabled),
          preserveAuthorFlags: preserveAuthorAutoplay,
        });
        for (const { clip, effectiveAutoplay, effectiveLoop } of policyEntries) {
          const mappedTracks = clip.tracks
            .filter((track) => track.keyframes.length > 0 && childIdSet.has(track.targetNodeId))
            .map((track) => ({
              ...track,
              id: `${childPrefix}${track.id}`,
              targetNodeId: `${childPrefix}${track.targetNodeId}`,
            }));
          const mappedMotionPaths = (clip.motionPaths ?? [])
            .filter((mp) => mp.points.length >= 2 && childIdSet.has(mp.targetNodeId))
            .map((mp) => ({
              ...mp,
              id: `${childPrefix}${mp.id}`,
              targetNodeId: `${childPrefix}${mp.targetNodeId}`,
            }));
          const activeBoneTracks = (clip.boneTracks ?? []).filter((bt) => bt.keyframes.length > 0);
          if (
            mappedTracks.length > 0 ||
            mappedMotionPaths.length > 0 ||
            (includeBoneOnlyClips && activeBoneTracks.length > 0)
          ) {
            const scopedClipId = buildScopedComponentClipId(emittedInstanceId, clip.id);
            const scopedClip: AnimationClip = {
              ...clip,
              id: scopedClipId,
              pageId: ownerPageId,
              autoplay: effectiveAutoplay,
              loop: effectiveLoop,
              tracks: mappedTracks,
              ...(clip.scrollTrigger
                ? { scrollTrigger: {
                    ...clip.scrollTrigger,
                    ...(clip.scrollTrigger.triggerNodeId && childIdSet.has(clip.scrollTrigger.triggerNodeId)
                      ? { triggerNodeId: `${childPrefix}${clip.scrollTrigger.triggerNodeId}` }
                      : {}),
                    ...(clip.scrollTrigger.scrollContainerNodeId && childIdSet.has(clip.scrollTrigger.scrollContainerNodeId)
                      ? { scrollContainerNodeId: `${childPrefix}${clip.scrollTrigger.scrollContainerNodeId}` }
                      : {}),
                    ...(clip.scrollTrigger.pin
                      ? { pin: {
                          ...clip.scrollTrigger.pin,
                          ...(childIdSet.has(clip.scrollTrigger.pin.targetNodeId)
                            ? { targetNodeId: `${childPrefix}${clip.scrollTrigger.pin.targetNodeId}` }
                            : {}),
                        } }
                      : {}),
                  } }
                : {}),
              ...(mappedMotionPaths.length > 0 ? { motionPaths: mappedMotionPaths } : {}),
              ...(activeBoneTracks.length > 0 ? { boneTracks: activeBoneTracks } : {}),
            };
            scopedClips.push(scopedClip);
            resolvedClips.push({
              scopedClipId,
              cssClassName: getClipCssClassName(scopedClip),
              clip: scopedClip,
              owner: {
                scope: 'component-instance',
                pageId: ownerPageId,
                componentId: master.id,
                instanceId: emittedInstanceId,
                sourceClipId: clip.id,
              },
              targetNodeIds: collectClipTargetNodeIds(scopedClip),
            });
          }
        }
      }

      const nextVisited = new Set(visitedComponentIds);
      nextVisited.add(master.id);
      visitNodes(resolvedChildren, childPrefix, nextVisited, depth + 1);
    }
  };

  visitNodes(
    rootNodes,
    '',
    options?.initialVisitedComponentIds ?? new Set<string>(),
    0,
  );

  return { scopedClips, scopedNodesById, resolvedClips };
}

export interface PageMotionClipIndex {
  readonly pageId: string;
  readonly pageClips: readonly ResolvedMotionClip[];
  readonly componentInstanceClips: readonly ResolvedMotionClip[];
  readonly allResolved: readonly ResolvedMotionClip[];
  /** Flat list of page + scoped component instance clips for pipeline & CSS/Runtime consumers. */
  readonly allClips: readonly AnimationClip[];
  readonly scopedNodesById: ReadonlyMap<string, DesignNode>;
  readonly byScopedId: ReadonlyMap<string, ResolvedMotionClip>;
  readonly byInstanceId: ReadonlyMap<string, readonly ResolvedMotionClip[]>;
  readonly byTargetNodeId: ReadonlyMap<string, readonly ResolvedMotionClip[]>;
}

const pageClipIndexCache = new WeakMap<FolioProject, WeakMap<FolioPage, PageMotionClipIndex>>();
const pageClipIndexWithBoneOnlyCache = new WeakMap<FolioProject, WeakMap<FolioPage, PageMotionClipIndex>>();

/**
 * Builds (and caches per immutable `(project, page)` object reference pair) the complete
 * scope-aware motion clip index for a page:
 *   - Page-owned clips from `project.animations` matching `page.id`
 *   - Component-instance clips from every `component-instance` on `page` (including nested instances)
 *
 * Cache Invalidation Contract:
 *   Relies on FOLIO's immutable AST invariant — any edit via Native Command Engine,
 *   Undo/Redo, or document switch creates a new `FolioProject` reference, yielding an
 *   instant O(1) WeakMap cache miss without per-frame deep scanning. In-place mutation
 *   of a cached `FolioProject` object is unsupported by design.
 */
export function resolvePageMotionClipIndex(
  project: FolioProject,
  page: FolioPage,
  options?: { readonly includeBoneOnlyClips?: boolean },
): PageMotionClipIndex {
  const includeBoneOnlyClips = options?.includeBoneOnlyClips === true;
  const cache = includeBoneOnlyClips ? pageClipIndexWithBoneOnlyCache : pageClipIndexCache;
  let byPage = cache.get(project);
  if (byPage) {
    const cached = byPage.get(page);
    if (cached) return cached;
  } else {
    byPage = new WeakMap<FolioPage, PageMotionClipIndex>();
    cache.set(project, byPage);
  }

  const pageClips: ResolvedMotionClip[] = [];
  for (const clip of project.animations ?? []) {
    if (clip.pageId !== page.id) continue;
    pageClips.push({
      scopedClipId: clip.id,
      cssClassName: getClipCssClassName(clip),
      clip,
      owner: {
        scope: 'page',
        pageId: page.id,
        sourceClipId: clip.id,
      },
      targetNodeIds: collectClipTargetNodeIds(clip),
    });
  }

  const { resolvedClips: componentInstanceClips, scopedNodesById } =
    collectScopedComponentAnimationsFromNodes(project, page.document.nodes, page.id, {
      includeBoneOnlyClips,
    });

  const allResolved: ResolvedMotionClip[] = [...pageClips, ...componentInstanceClips];
  const allClips: AnimationClip[] = allResolved.map((entry) => entry.clip);

  const byScopedId = new Map<string, ResolvedMotionClip>();
  const byInstanceId = new Map<string, ResolvedMotionClip[]>();
  const byTargetNodeId = new Map<string, ResolvedMotionClip[]>();

  for (const entry of allResolved) {
    byScopedId.set(entry.scopedClipId, entry);

    if (entry.owner.instanceId) {
      let bucket = byInstanceId.get(entry.owner.instanceId);
      if (!bucket) {
        bucket = [];
        byInstanceId.set(entry.owner.instanceId, bucket);
      }
      bucket.push(entry);

      // Also index under every ancestor instance prefix (e.g. `outer` for `outer__inner`)
      // so clicking/targeting an outer component instance can discover nested clips too.
      let sepIdx = entry.owner.instanceId.indexOf('__');
      while (sepIdx > 0) {
        const ancestorInstanceId = entry.owner.instanceId.slice(0, sepIdx);
        let ancBucket = byInstanceId.get(ancestorInstanceId);
        if (!ancBucket) {
          ancBucket = [];
          byInstanceId.set(ancestorInstanceId, ancBucket);
        }
        ancBucket.push(entry);
        sepIdx = entry.owner.instanceId.indexOf('__', sepIdx + 2);
      }
    }

    for (const targetId of entry.targetNodeIds) {
      let targetBucket = byTargetNodeId.get(targetId);
      if (!targetBucket) {
        targetBucket = [];
        byTargetNodeId.set(targetId, targetBucket);
      }
      targetBucket.push(entry);
    }
  }

  const index: PageMotionClipIndex = {
    pageId: page.id,
    pageClips,
    componentInstanceClips,
    allResolved,
    allClips,
    scopedNodesById,
    byScopedId,
    byInstanceId,
    byTargetNodeId,
  };

  byPage.set(page, index);
  return index;
}

export interface ComponentMasterMotionClipIndex {
  readonly componentId: string;
  readonly masterClips: readonly ResolvedMotionClip[];
  readonly nestedInstanceClips: readonly ResolvedMotionClip[];
  readonly allResolved: readonly ResolvedMotionClip[];
  readonly allClips: readonly AnimationClip[];
  readonly byId: ReadonlyMap<string, ResolvedMotionClip>;
}

/**
 * Resolves clips accessible inside a `ComponentDefinition` master authoring scope:
 *   - Clips directly owned by `component.animations` (using their raw `clip.id`)
 *   - Clips from nested component instances placed inside `component.document` (using `${nestedInstanceId}__${clip.id}`)
 *
 * Strictly isolated: clips belonging to unrelated Components are NEVER visible here.
 */
export function resolveComponentMasterMotionClips(
  project: FolioProject,
  componentId: string,
): ComponentMasterMotionClipIndex {
  const component = (project.components ?? []).find((c) => c.id === componentId);
  if (!component) {
    return {
      componentId,
      masterClips: [],
      nestedInstanceClips: [],
      allResolved: [],
      allClips: [],
      byId: new Map(),
    };
  }

  const masterClips: ResolvedMotionClip[] = (component.animations ?? []).map((clip) => ({
    scopedClipId: clip.id,
    cssClassName: getClipCssClassName(clip),
    clip,
    owner: {
      scope: 'component-master',
      componentId: component.id,
      sourceClipId: clip.id,
    },
    targetNodeIds: collectClipTargetNodeIds(clip),
  }));

  const { resolvedClips: nestedInstanceClips } = collectScopedComponentAnimationsFromNodes(
    project,
    component.document.nodes,
    'component-master',
    {
      initialVisitedComponentIds: new Set<string>([component.id]),
    },
  );

  const allResolved: ResolvedMotionClip[] = [...masterClips, ...nestedInstanceClips];
  const allClips: AnimationClip[] = allResolved.map((entry) => entry.clip);
  const byId = new Map<string, ResolvedMotionClip>();
  for (const entry of allResolved) {
    byId.set(entry.scopedClipId, entry);
  }

  return {
    componentId,
    masterClips,
    nestedInstanceClips,
    allResolved,
    allClips,
    byId,
  };
}

/**
 * Rewrites a clip reference inside a Component master's Logic Graph when expanding that
 * graph for a concrete page instance `instanceId`.
 *
 *   - Master's own clip `clip-1`          -> `${instanceId}__clip-1`
 *   - Nested instance clip `child__clip-1` -> `${instanceId}__child__clip-1`
 *   - Empty / unknown / page-level clip   -> unchanged (so validator / runtime handles cleanly)
 */
export function rewriteComponentClipIdForInstance(
  project: FolioProject,
  component: ComponentDefinition,
  instanceId: string,
  clipId: string | undefined,
): string | undefined {
  if (!clipId) return clipId;
  const masterOwnIds = new Set((component.animations ?? []).map((clip) => clip.id));
  if (masterOwnIds.has(clipId)) {
    return buildScopedComponentClipId(instanceId, clipId);
  }
  const masterIndex = resolveComponentMasterMotionClips(project, component.id);
  if (masterIndex.byId.has(clipId)) {
    return buildScopedComponentClipId(instanceId, clipId);
  }
  return clipId;
}

export interface ClipResolutionRequest {
  readonly scope: 'page' | 'component' | 'project';
  readonly pageId?: string;
  readonly componentId?: string;
  /** Concrete instance path when evaluating an expanded component graph or targeting an instance. */
  readonly instanceId?: string;
  /** Optional target node ID (page node, component instance ID, or scoped child ID `inst__child`). */
  readonly targetNodeId?: string;
}

export interface ClipResolutionOutcome {
  readonly resolved: ResolvedMotionClip | null;
  readonly reason: 'ok' | 'missing' | 'ambiguous';
}

/**
 * Extracts the owning component instance prefix from a target node ID when applicable.
 * E.g. if `inst-1` is a component instance on `page`, returns `inst-1` for both `inst-1`
 * and `inst-1__child-a` (or `outer__inner` for `outer__inner__leaf`).
 */
function inferInstanceIdFromTargetNode(
  pageIndex: PageMotionClipIndex,
  targetNodeId: string | undefined,
): string | undefined {
  if (!targetNodeId) return undefined;
  if (pageIndex.byInstanceId.has(targetNodeId)) {
    return targetNodeId;
  }
  // Walk `__` prefixes from most-specific to least-specific
  let idx = targetNodeId.lastIndexOf('__');
  while (idx > 0) {
    const candidate = targetNodeId.slice(0, idx);
    if (pageIndex.byInstanceId.has(candidate)) {
      return candidate;
    }
    idx = targetNodeId.lastIndexOf('__', idx - 1);
  }
  return undefined;
}

/**
 * Unified, scope-aware clip resolver shared by:
 *   - Logic Validator (`validator.ts`)
 *   - Headless Prototype Runtime (`runtime.ts`)
 *   - Live Preview & React Export Parity (`parity.ts`, `codegen.ts`)
 *
 * Guarantees:
 *   1. Component master graphs ONLY resolve their own clips (and nested component clips).
 *   2. Expanded component instance graphs resolve `${instanceId}__${clipId}` strictly.
 *   3. Page graphs resolve page clips, explicit scoped IDs (`inst__clip`), or
 *      `targetNodeId`-disambiguated component clips without ever confusing two
 *      Components that share the same raw `clip.id`.
 */
export function resolveAnimationClipInContext(
  project: FolioProject,
  clipId: string,
  request: ClipResolutionRequest,
): ClipResolutionOutcome {
  if (!clipId) return { resolved: null, reason: 'missing' };

  if (request.scope === 'component') {
    if (!request.componentId) return { resolved: null, reason: 'missing' };
    const masterIndex = resolveComponentMasterMotionClips(project, request.componentId);
    const direct = masterIndex.byId.get(clipId);
    if (direct) return { resolved: direct, reason: 'ok' };
    return { resolved: null, reason: 'missing' };
  }

  const candidatePages =
    request.scope === 'page' && request.pageId
      ? project.pages.filter((page) => page.id === request.pageId)
      : project.pages;

  for (const page of candidatePages) {
    const index = resolvePageMotionClipIndex(project, page);

    // 1. If executing inside an expanded component instance context, prefer exact instance scope first
    if (request.instanceId) {
      const exactScoped =
        index.byScopedId.get(clipId) ??
        index.byScopedId.get(buildScopedComponentClipId(request.instanceId, clipId));
      if (exactScoped) {
        return { resolved: exactScoped, reason: 'ok' };
      }
    }

    // 2. Exact match on page clip ID or explicit scoped ID (`inst-1__clip-1`, `outer__inner__clip-1`)
    const exact = index.byScopedId.get(clipId);
    if (exact) {
      return { resolved: exact, reason: 'ok' };
    }

    // 3. Target-node disambiguated component clip (`targetNodeId: 'inst-1'` + `clipId: 'clip-1'`)
    const inferredInstanceId = inferInstanceIdFromTargetNode(index, request.targetNodeId);
    if (inferredInstanceId) {
      const targetScoped = index.byScopedId.get(
        buildScopedComponentClipId(inferredInstanceId, clipId),
      );
      if (targetScoped) {
        return { resolved: targetScoped, reason: 'ok' };
      }
    }
  }

  // Fallback for project-level graphs referencing a page clip on another page
  if (request.scope === 'page') {
    for (const page of project.pages) {
      if (page.id === request.pageId) continue;
      const index = resolvePageMotionClipIndex(project, page);
      const exact = index.byScopedId.get(clipId);
      if (exact) return { resolved: exact, reason: 'ok' };
    }
  }

  return { resolved: null, reason: 'missing' };
}

/**
 * Returns whether a clip has at least one playable track or valid motion path.
 */
export { clipHasPlayableData };
