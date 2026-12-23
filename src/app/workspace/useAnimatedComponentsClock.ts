import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentDefinition, DesignNode, FolioDocument } from '../../core/document/types';
import { getCanvasAnimationFrameScopeKey, publishCanvasAnimationFrame } from '../../engines/canvas/animationFrameBridge';
import {
  componentAnimationsNeedPreactFrameFallback,
  documentHasAnyAnimations,
} from '../../engines/canvas/componentAnimationPolicy';
import {
  prefersReducedMotion,
  subscribePrefersReducedMotionChange,
  createMotionRuntimeClock,
} from '../../engines/animation/runtimeClock';
import { resolveComponentClipsPlaybackPolicy } from '../../engines/animation/clipResolver';
import type { EditorTarget } from '../editorContext';

export interface UseAnimatedComponentsClockOptions {
  document: FolioDocument;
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
    document,
    nodes,
    components,
    activeEditorId,
    animationWorkspaceOpen = false,
    motionOpen,
    motionPlaying,
    motionPreviewActive,
    motionPlayheadMs,
  } = options;

  const canvasFrameScopeKey = getCanvasAnimationFrameScopeKey('main', document.id);
  const latestDocumentRef = useRef(document);
  latestDocumentRef.current = document;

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
  const [componentAnimRenderTimeMs, setComponentAnimRenderTimeMs] = useState(0);
  const [prefersReducedMotionEnabled, setPrefersReducedMotionEnabled] = useState(prefersReducedMotion());
  const componentAnimTimeMsRef = useRef(0);

  useEffect(
    () => subscribePrefersReducedMotionChange(setPrefersReducedMotionEnabled),
    [],
  );
  const needsPreactFrameFallback = useMemo(
    () => componentAnimationsNeedPreactFrameFallback(nodes, components),
    [nodes, components],
  );

  // Suspend main-canvas component clock whenever Main Canvas is hidden behind
  // Animation Workspace, Component Editor, an active main timeline playback, or reduced motion.
  const isMainCanvasClockSuppressed =
    animationWorkspaceOpen ||
    activeEditorId !== 'main' ||
    (motionOpen && (motionPlaying || motionPreviewActive)) ||
    prefersReducedMotionEnabled;

  useEffect(() => {
    if (!hasAnimatedComponentsOnMain || !componentAnimPlaying || isMainCanvasClockSuppressed) {
      return;
    }
    componentAnimTimeMsRef.current = 0;
    setComponentAnimRenderTimeMs(0);
    const publishAt = (timeMs: number) => {
      publishCanvasAnimationFrame(canvasFrameScopeKey, 'component', {
        document: latestDocumentRef.current,
        rigs: null,
        animationTimeMs: timeMs,
      });
    };
    if (!needsPreactFrameFallback) publishAt(0);
    const clock = createMotionRuntimeClock({
      maxDeltaMs: 100,
      pauseWhenHidden: true,
      onTick: (dt) => {
        if (dt > 0) {
          componentAnimTimeMsRef.current += dt;
          if (needsPreactFrameFallback) {
            // Advanced SVG channels without a dedicated DOM patcher retain the
            // previous render path until their renderer is implemented.
            setComponentAnimRenderTimeMs(componentAnimTimeMsRef.current);
          } else {
            publishAt(componentAnimTimeMsRef.current);
          }
        }
        return true;
      },
    });
    clock.start();
    return () => {
      clock.dispose();
      if (!needsPreactFrameFallback) {
        // Restore the deterministic entry pose before revealing any lower-priority source.
        publishAt(0);
        publishCanvasAnimationFrame(canvasFrameScopeKey, 'component', null);
      }
      componentAnimTimeMsRef.current = 0;
      setComponentAnimRenderTimeMs(0);
    };
  }, [
    canvasFrameScopeKey,
    hasAnimatedComponentsOnMain,
    componentAnimPlaying,
    isMainCanvasClockSuppressed,
    needsPreactFrameFallback,
  ]);

  const effectiveMainAnimationTimeMs = hasAnimatedComponentsOnMain
    ? (activeEditorId === 'main' && motionOpen && (motionPlaying || motionPreviewActive)
      ? motionPlayheadMs
      : (needsPreactFrameFallback ? componentAnimRenderTimeMs : 0))
    : undefined;

  return {
    hasAnimatedComponentsOnMain,
    componentAnimPlaying,
    toggleComponentAnimPlaying: () => setComponentAnimPlaying((playing) => !playing),
    effectiveMainAnimationTimeMs,
  };
}
