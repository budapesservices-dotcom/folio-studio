import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentDefinition, DesignNode, DesignTokenCollection, FolioDocument } from '../../core/document/types';
import { getCanvasAnimationFrameScopeKey, publishCanvasAnimationFrame } from '../../engines/canvas/animationFrameBridge';
import {
  createMotionRuntimeClock,
  documentHasAnyAnimations,
  prefersReducedMotion,
  resolveComponentClipsPlaybackPolicy,
} from '../../engines/animation';
import type { EditorTarget } from '../editorContext';

export interface UseAnimatedComponentsClockOptions {
  document: FolioDocument;
  nodes: readonly DesignNode[];
  components: readonly ComponentDefinition[];
  designTokens?: DesignTokenCollection;
  activeEditorId: EditorTarget;
  /** True when the dedicated Animation Workspace overlay is open (suspends main-canvas background rAF loop). */
  animationWorkspaceOpen?: boolean;
  motionOpen: boolean;
  motionPlaying: boolean;
  motionPreviewActive: boolean;
  motionPlayheadMs: number;
  stateMachinePlaying?: boolean;
}

export function useAnimatedComponentsClock(options: UseAnimatedComponentsClockOptions) {
  const {
    document,
    nodes,
    components,
    designTokens,
    activeEditorId,
    animationWorkspaceOpen = false,
    motionOpen,
    motionPlaying,
    motionPreviewActive,
    motionPlayheadMs,
    stateMachinePlaying = false,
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
  const componentAnimTimeMsRef = useRef(0);

  // Suspend main-canvas component clock whenever Main Canvas is hidden behind
  // Animation Workspace, Component Editor, an active main timeline playback, or reduced motion.
  const isMainCanvasClockSuppressed =
    animationWorkspaceOpen ||
    activeEditorId !== 'main' ||
    (motionOpen && (motionPlaying || motionPreviewActive)) ||
    stateMachinePlaying ||
    prefersReducedMotion();

  useEffect(() => {
    if (!hasAnimatedComponentsOnMain || !componentAnimPlaying || isMainCanvasClockSuppressed) {
      return;
    }
    componentAnimTimeMsRef.current = 0;
    const publishAt = (timeMs: number) => {
      publishCanvasAnimationFrame(canvasFrameScopeKey, 'component', {
        document: latestDocumentRef.current,
        rigs: null,
        animationTimeMs: timeMs,
      });
    };
    publishAt(0);
    const clock = createMotionRuntimeClock({
      maxDeltaMs: 100,
      pauseWhenHidden: true,
      onTick: (dt) => {
        if (dt > 0) {
          componentAnimTimeMsRef.current += dt;
          publishAt(componentAnimTimeMsRef.current);
        }
        return true;
      },
    });
    clock.start();
    return () => {
      clock.dispose();
      // Restore the deterministic entry pose before revealing any lower-priority source.
      publishAt(0);
      publishCanvasAnimationFrame(canvasFrameScopeKey, 'component', null);
      componentAnimTimeMsRef.current = 0;
    };
  }, [canvasFrameScopeKey, hasAnimatedComponentsOnMain, componentAnimPlaying, isMainCanvasClockSuppressed]);

  const effectiveMainAnimationTimeMs = hasAnimatedComponentsOnMain
    ? (activeEditorId === 'main' && motionOpen && (motionPlaying || motionPreviewActive)
      ? motionPlayheadMs
      : 0)
    : undefined;

  return {
    hasAnimatedComponentsOnMain,
    componentAnimPlaying,
    toggleComponentAnimPlaying: () => setComponentAnimPlaying((playing) => !playing),
    effectiveMainAnimationTimeMs,
  };
}
