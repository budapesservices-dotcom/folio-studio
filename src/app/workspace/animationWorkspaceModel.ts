import type { AnimationClip, ComponentDefinition } from '../../core/document/types';

export type AnimationWorkspaceStateKind =
  | 'no-components'
  | 'no-active-component'
  | 'active-no-animations'
  | 'active-with-animations';

export interface AnimationWorkspaceViewModel {
  readonly stateKind: AnimationWorkspaceStateKind;
  readonly componentCount: number;
  readonly activeComponentId: string | null;
  readonly activeComponentName: string | null;
  readonly layerCount: number;
  readonly clipCount: number;
  readonly canAnimate: boolean;
  readonly hasLayers: boolean;
}

export interface ComponentAnimationSummary {
  readonly clipCount: number;
  readonly trackCount: number;
  readonly maxDurationMs: number;
  readonly label: string;
}

export interface AnimationWorkspaceBreadcrumb {
  readonly scopeLabel: string;
  readonly ownerName: string;
  readonly workspaceLabel: string;
}

/**
 * Derives the canonical UI state of the Component-Based Animation Workspace.
 *
 * Product hierarchy invariant:
 *   Project -> Component Rack -> Component -> { Design (Component Canvas), Animation }
 *
 * Animations authored in this workspace always belong to an active Component.
 */
export function resolveAnimationWorkspaceState(
  components: readonly ComponentDefinition[],
  editingComponent: ComponentDefinition | null,
  activeComponentClips: readonly AnimationClip[],
  liveLayerCount?: number,
): AnimationWorkspaceViewModel {
  if (components.length === 0) {
    return {
      stateKind: 'no-components',
      componentCount: 0,
      activeComponentId: null,
      activeComponentName: null,
      layerCount: 0,
      clipCount: 0,
      canAnimate: false,
      hasLayers: false,
    };
  }

  if (!editingComponent) {
    return {
      stateKind: 'no-active-component',
      componentCount: components.length,
      activeComponentId: null,
      activeComponentName: null,
      layerCount: 0,
      clipCount: 0,
      canAnimate: false,
      hasLayers: false,
    };
  }

  const savedLayerCount = Array.isArray(editingComponent.document?.nodes)
    ? editingComponent.document.nodes.length
    : 0;
  const layerCount = typeof liveLayerCount === 'number' && Number.isFinite(liveLayerCount)
    ? Math.max(0, liveLayerCount)
    : savedLayerCount;
  const clipCount = activeComponentClips.length;

  return {
    stateKind: clipCount === 0 ? 'active-no-animations' : 'active-with-animations',
    componentCount: components.length,
    activeComponentId: editingComponent.id,
    activeComponentName: editingComponent.name,
    layerCount,
    clipCount,
    canAnimate: true,
    hasLayers: layerCount > 0,
  };
}

/**
 * Summarizes the persisted animations stored inside a ComponentDefinition.
 */
export function getComponentAnimationSummary(
  component: Pick<ComponentDefinition, 'animations'>,
): ComponentAnimationSummary {
  const clips = component.animations ?? [];
  const clipCount = clips.length;
  if (clipCount === 0) {
    return {
      clipCount: 0,
      trackCount: 0,
      maxDurationMs: 0,
      label: 'No animations yet',
    };
  }
  let trackCount = 0;
  let maxDurationMs = 0;
  for (const clip of clips) {
    trackCount += clip.tracks.length + (clip.boneTracks?.length ?? 0);
    if (clip.durationMs > maxDurationMs) {
      maxDurationMs = clip.durationMs;
    }
  }
  const durationLabel = `${(maxDurationMs / 1000).toFixed(1)}s`;
  return {
    clipCount,
    trackCount,
    maxDurationMs,
    label: `${clipCount} clip${clipCount === 1 ? '' : 's'} · ${durationLabel}`,
  };
}

/**
 * Formats the workspace header breadcrumb following Node Logic workspace conventions.
 */
export function formatAnimationWorkspaceBreadcrumb(
  editingComponent: Pick<ComponentDefinition, 'name'> | null,
): AnimationWorkspaceBreadcrumb {
  return {
    scopeLabel: 'Component',
    ownerName: editingComponent ? editingComponent.name : 'Select Component',
    workspaceLabel: 'Animation',
  };
}

/**
 * Returns whether the Component Animation Workspace currently has a valid Component
 * target that should activate live animation playback, pose evaluation, and Auto-Key.
 */
export function isComponentAnimationContextActive(
  animationWorkspaceOpen: boolean,
  editingComponentId: string | null | undefined,
): boolean {
  return Boolean(animationWorkspaceOpen && editingComponentId);
}

/**
 * Unified Animation Workspace layout ratio contract:
 *   - Default: 90% Component Stage / 10% integrated Motion Timeline
 *   - Draggable splitter lets users temporarily expand Timeline up to 65%
 *     for detailed keyframe/curve editing; reopening resets to 90:10.
 */
export const DEFAULT_ANIMATION_TIMELINE_RATIO = 0.1;
export const MIN_ANIMATION_TIMELINE_RATIO = 0.08;
export const MAX_ANIMATION_TIMELINE_RATIO = 0.65;
export const MIN_ANIMATION_TIMELINE_HEIGHT_PX = 68;
export const MIN_ANIMATION_STAGE_HEIGHT_PX = 160;
export const ANIMATION_SPLIT_KEYBOARD_STEP = 0.05;

export interface AnimationSplitHeights {
  readonly stageHeightPx: number;
  readonly timelineHeightPx: number;
  readonly effectiveTimelineRatio: number;
}

export function clampAnimationTimelineRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) {
    return DEFAULT_ANIMATION_TIMELINE_RATIO;
  }
  return Math.min(
    MAX_ANIMATION_TIMELINE_RATIO,
    Math.max(MIN_ANIMATION_TIMELINE_RATIO, Number(ratio.toFixed(4))),
  );
}

export function stepAnimationTimelineRatio(
  currentRatio: number,
  direction: 'expand' | 'shrink' | 'reset',
): number {
  if (direction === 'reset') {
    return DEFAULT_ANIMATION_TIMELINE_RATIO;
  }
  const delta = direction === 'expand'
    ? ANIMATION_SPLIT_KEYBOARD_STEP
    : -ANIMATION_SPLIT_KEYBOARD_STEP;
  return clampAnimationTimelineRatio(currentRatio + delta);
}

export function computeAnimationSplitHeights(
  containerHeightPx: number,
  timelineRatio: number = DEFAULT_ANIMATION_TIMELINE_RATIO,
  splitterHeightPx = 6,
): AnimationSplitHeights {
  const safeContainer = Math.max(
    MIN_ANIMATION_STAGE_HEIGHT_PX + MIN_ANIMATION_TIMELINE_HEIGHT_PX + splitterHeightPx,
    Number.isFinite(containerHeightPx) ? containerHeightPx : 0,
  );
  const availablePx = Math.max(1, safeContainer - splitterHeightPx);
  const clampedRatio = clampAnimationTimelineRatio(timelineRatio);
  const maxTimelinePx = Math.max(
    MIN_ANIMATION_TIMELINE_HEIGHT_PX,
    availablePx - MIN_ANIMATION_STAGE_HEIGHT_PX,
  );
  const desiredTimelinePx = Math.round(availablePx * clampedRatio);
  const timelineHeightPx = Math.min(
    maxTimelinePx,
    Math.max(MIN_ANIMATION_TIMELINE_HEIGHT_PX, desiredTimelinePx),
  );
  const stageHeightPx = Math.max(MIN_ANIMATION_STAGE_HEIGHT_PX, availablePx - timelineHeightPx);
  return {
    stageHeightPx,
    timelineHeightPx,
    effectiveTimelineRatio: Number((timelineHeightPx / availablePx).toFixed(4)),
  };
}

