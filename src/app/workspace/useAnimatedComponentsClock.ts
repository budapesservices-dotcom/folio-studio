import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ComponentDefinition, DesignNode } from '../../core/document/types';
import {
  createMotionRuntimeClock,
  documentHasAnyAnimations,
  prefersReducedMotion,
  resolveComponentClipsPlaybackPolicy,
} from '../../engines/animation';
import type { EditorTarget } from '../editorContext';

export interface UseAnimatedComponentsClockOptions {
  nodes: readonly DesignNode[];
  components: readonly ComponentDefinition[];
  activeEditorId: EditorTarget;
  /** True when the dedicated Animation Workspace overlay is open (suspends main-canvas background rAF loop). */
  animationWorkspaceOpen?: boolean;
  motionOpen: boolean;
  motionPlaying: boolean;
  motionPreviewActive: boolean;
  motionPlayheadMs: number;
}

export function useAnimatedComponentsClock(options: UseAnimatedComponentsClockOptions) {
  const {
    nodes,
    components,
    activeEditorId,
    animationWorkspaceOpen = false,
    motionOpen,
    motionPlaying,
    motionPreviewActive,
    motionPlayheadMs,
  } = options;

  const hasAnyAnimatedComponentDef = useMemo(
    () =>
      components.some((comp) =>
        Boolean(
          comp.animations &&
            resolveComponentClipsPlaybackPolicy(comp.animations, {
              hasLogicControl: Boolean(comp.nodeLogicEnabled),
            }).some((entry) => entry.effectiveAutoplay),
        ),
      ),
    [components],
  );

  const hasAnimatedComponentsOnMain = useMemo(
    () => (hasAnyAnimatedComponentDef ? documentHasAnyAnimations(nodes, components, null) : false),
    [hasAnyAnimatedComponentDef, nodes, components],
  );

  const [componentAnimPlaying, setComponentAnimPlaying] = useState(true);
  const [componentAnimTimeMs, setComponentAnimTimeMs] = useState(0);

  // Suspend main-canvas component clock whenever Main Canvas is hidden behind
  // Animation Workspace, Component Editor, an active main timeline playback, or reduced motion.
  const isMainCanvasClockSuppressed =
    animationWorkspaceOpen ||
    activeEditorId !== 'main' ||
    (motionOpen && (motionPlaying || motionPreviewActive)) ||
    prefersReducedMotion();

  useEffect(() => {
    if (!hasAnimatedComponentsOnMain || !componentAnimPlaying || isMainCanvasClockSuppressed) {
      return;
    }
    const clock = createMotionRuntimeClock({
      maxDeltaMs: 100,
      pauseWhenHidden: true,
      onTick: (dt) => {
        if (dt > 0) {
          setComponentAnimTimeMs((prev) => prev + dt);
        }
        return true;
      },
    });
    clock.start();
    return () => {
      clock.dispose();
    };
  }, [hasAnimatedComponentsOnMain, componentAnimPlaying, isMainCanvasClockSuppressed]);

  const effectiveMainAnimationTimeMs = hasAnimatedComponentsOnMain
    ? (activeEditorId === 'main' && motionOpen && (motionPlaying || motionPreviewActive)
      ? motionPlayheadMs
      : componentAnimTimeMs)
    : undefined;

  return {
    hasAnimatedComponentsOnMain,
    componentAnimPlaying,
    toggleComponentAnimPlaying: () => setComponentAnimPlaying((playing) => !playing),
    effectiveMainAnimationTimeMs,
  };
}
