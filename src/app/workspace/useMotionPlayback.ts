import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AnimatableProperty,
  AnimationClip,
  BonePose,
  ComponentDefinition,
  CustomEasingPreset,
  DesignNode,
  DesignTokenCollection,
  DocumentRigPoseInput,
  FolioDocument,
  FolioPage,
  FolioProjectV2,
} from '../../core/document/types';
import {
  applyAutoKeyFromNodeChange,
  captureNodeKeyframeSnapshot,
  hasKeyframeAtTime,
  togglePropertyKeyframeInClip,
} from '../../engines/animation/evaluator/keyframeCapture';
import {
  buildPresetClipForPage,
  type MotionPresetDefinition,
} from '../../engines/animation/evaluator/presets';
import {
  createAnimationClip,
  upsertKeyframeInClip,
} from '../../engines/animation/evaluator/clipCrud';
import {
  clipHasBoneKeyframes,
  evaluateClipBonePosesAtTime,
  mergeDocumentRigPoses,
  recordRigPoseSnapshotInClip,
  upsertBoneKeyframeInClip,
} from '../../engines/animation/boneAnimation';
import { createMotionRuntimeClock } from '../../engines/animation/runtimeClock';
import { extractMorphSequenceFromComponent } from '../../engines/animation/componentMorphImport';
import { evaluateDocumentClipsAtTime } from '../../engines/animation/evaluator/clipEvaluation';
import type { DocumentRigsEvaluationResult } from '../../engines/rig';
import { getCanvasAnimationFrameScopeKey, publishCanvasAnimationFrame } from '../../engines/canvas/animationFrameBridge';
import {
  checkNodeMorphSupport,
  createMorphPresetSnapshot,
  extractMorphSnapshotFromNode,
  type MorphShapePresetId,
} from '../../core/document/pathMorph';
import { isAutoLayoutContainerNode } from '../../core/document/layers';
import { computeAutoLayoutNodes } from '../../engines/layout/autoLayout';
import type { WorkspaceCommandClient } from '../mainCanvasCommandClient';

export interface UseMotionPlaybackOptions {
  workspaceScope?: 'main' | 'component';
  /** Stable identifier for the active scope owner (e.g. active Component ID) to isolate clip state on switch. */
  scopeContextId?: string | null;
  /** External full-workspace animation surface (e.g. Component Animation Workspace) that activates playback without opening the bottom dock. */
  externalSurfaceOpen?: boolean;
  project: FolioProjectV2;
  activePage: FolioPage;
  selectedNodeIds: readonly string[];
  /** Optional runtime bone pose overrides keyed by rigId -> boneId -> BonePose. */
  rigPosesByRigId?: Readonly<DocumentRigPoseInput>;
  /** Clears transient live Pose Tool overrides on playback/stop/seek/recording/workspace exit. */
  onClearTransientRigPoses?: (filter?: { rigId?: string; boneId?: string }) => void;
  commandClient?: WorkspaceCommandClient;
  /** @deprecated Use `commandClient`. Kept for backward compatibility with older call sites. */
  mainCommandClient?: WorkspaceCommandClient;
  onNotice: (message: string) => void;
}

const EMPTY_RIG_POSES: Readonly<DocumentRigPoseInput> = Object.freeze({});

export interface EvaluateWorkspacePlaybackDocumentParams {
  readonly document: FolioDocument;
  readonly activeClip: AnimationClip | null;
  readonly playheadMs: number;
  readonly isMotionSurfaceActive: boolean;
  readonly isPlaying: boolean;
  readonly previewActive: boolean;
  readonly rigPosesByRigId?: Readonly<DocumentRigPoseInput>;
}

export interface EvaluatedWorkspacePlaybackResult {
  readonly document: FolioDocument;
  readonly rigs: DocumentRigsEvaluationResult | null;
}

/**
 * Single-pass playback + Native Rig FK evaluator returning both the composed
 * document AND the evaluated rig bone world coordinates so visual overlays can
 * reuse the exact same FK evaluation without recomputing per frame.
 */
type RigEvaluationRuntime = typeof import('../../engines/animation/evaluator/runtimeEvaluation');
let rigEvaluationRuntime: RigEvaluationRuntime | null = null;
let rigEvaluationRuntimePromise: Promise<RigEvaluationRuntime> | null = null;

export function preloadWorkspaceRigAnimationRuntime(): Promise<void> {
  if (rigEvaluationRuntime) return Promise.resolve();
  if (!rigEvaluationRuntimePromise) {
    rigEvaluationRuntimePromise = import('../../engines/animation/evaluator/runtimeEvaluation')
      .then((runtime) => {
        rigEvaluationRuntime = runtime;
        return runtime;
      })
      .catch((error: unknown) => {
        rigEvaluationRuntimePromise = null;
        throw error;
      });
  }
  return rigEvaluationRuntimePromise.then(() => undefined);
}

export function evaluateWorkspacePlaybackDocumentWithRigs({
  document,
  activeClip,
  playheadMs,
  isMotionSurfaceActive,
  isPlaying,
  previewActive,
  rigPosesByRigId = EMPTY_RIG_POSES,
}: EvaluateWorkspacePlaybackDocumentParams): EvaluatedWorkspacePlaybackResult {
  const shouldEvaluateClips = Boolean(
    isMotionSurfaceActive && activeClip && (isPlaying || previewActive),
  );
  const hasDocumentRigs = Boolean(document.rigs && document.rigs.length > 0);
  if (!shouldEvaluateClips && !hasDocumentRigs) {
    return { document, rigs: null };
  }
  // Layout is resolved before motion composition, matching the rig evaluator path.
  const baseDoc: FolioDocument = document.nodes.some(isAutoLayoutContainerNode)
    ? { ...document, nodes: computeAutoLayoutNodes(document.nodes) }
    : document;
  const clips = shouldEvaluateClips && activeClip ? [activeClip] : undefined;
  if (!hasDocumentRigs) {
    return {
      document: clips
        ? evaluateDocumentClipsAtTime(baseDoc, clips, playheadMs, { exactTime: true })
        : baseDoc,
      rigs: null,
    };
  }
  if (!rigEvaluationRuntime) {
    void preloadWorkspaceRigAnimationRuntime();
    return {
      document: clips
        ? evaluateDocumentClipsAtTime(baseDoc, clips, playheadMs, { exactTime: true })
        : baseDoc,
      rigs: null,
    };
  }
  const evaluated = rigEvaluationRuntime.evaluateDocumentWithRigsAtTime(
    baseDoc,
    clips,
    playheadMs,
    rigPosesByRigId,
    { exactTime: true },
  );
  return { document: evaluated.document, rigs: evaluated.rigs };
}

/**
 * Unified playback evaluation bridge for Main Canvas, Component Master Canvas,
 * and Animation Workspace. Evaluates Base AST -> Keyframe Clip -> Native Rig FK ->
 * Pose Composition in a single non-destructive pass via `evaluateDocumentWithRigsAtTime`.
 *
 * When a document has no rigs and playback/preview is inactive, returns the exact
 * input `document` reference (100% Phase 1 parity, zero overhead).
 */
export function evaluateWorkspacePlaybackDocument(
  params: EvaluateWorkspacePlaybackDocumentParams,
): FolioDocument {
  return evaluateWorkspacePlaybackDocumentWithRigs(params).document;
}

export interface AutoKeyCaptureResult {
  readonly captured: boolean;
  readonly keepCanonicalUnchanged: boolean;
}

export interface MotionPlaybackController {
  motionOpen: boolean;
  /** True whenever either the bottom Motion Timeline dock OR a dedicated Animation Workspace is active. */
  isMotionSurfaceActive?: boolean;
  autoKeyEnabled: boolean;
  pageClips: readonly AnimationClip[];
  activeClip: AnimationClip | null;
  playheadMs: number;
  isPlaying: boolean;
  previewActive: boolean;
  animatedMainDocument: FolioDocument;
  evaluatedRigs?: DocumentRigsEvaluationResult | null;
  toggleMotionOpen: () => void;
  toggleAutoKey: () => void;
  closeMotion: () => void;
  selectClip: (clipId: string) => void;
  play: () => void;
  pause: () => void;
  exitPreview: () => void;
  togglePlay: () => void;
  stop: () => void;
  goToStart?: () => void;
  seek: (ms: number) => void;
  createNewClip: () => void;
  applyPreset: (presetId: MotionPresetDefinition['id']) => void;
  deleteActiveClip: () => void;
  updateClip: (nextClip: AnimationClip, description?: string, coalesceKey?: string) => void;
  commitTimelineEdit?: (description?: string) => void;
  recordBoneKeyframe?: (rigId: string, boneId: string, poseOverride?: BonePose) => void;
  recordRigKeyframe?: (rigId: string) => void;
  updateCustomEasings: (customEasings: readonly CustomEasingPreset[], description?: string) => void;
  keyframeSelectedLayers: (properties?: readonly AnimatableProperty[]) => void;
  keyframeShapeMorph: (presetId?: MorphShapePresetId) => void;
  importShapeMorphFromComponent: (
    component: ComponentDefinition,
    designTokens?: DesignTokenCollection,
    options?: { targetNodeId?: string; atTimeMs?: number },
  ) => void;
  togglePropertyKeyframe: (nodeId: string, property: AnimatableProperty) => void;
  isPropertyKeyedAtPlayhead: (nodeId: string, property: AnimatableProperty) => boolean;
  recordAutoKeyNodes: (
    afterNodes: readonly DesignNode[],
    description?: string,
    coalesceKey?: string,
  ) => AutoKeyCaptureResult;
}

export function useMotionPlayback({
  workspaceScope = 'main',
  scopeContextId = null,
  externalSurfaceOpen = false,
  project,
  activePage,
  selectedNodeIds,
  rigPosesByRigId = EMPTY_RIG_POSES,
  onClearTransientRigPoses,
  commandClient: explicitCommandClient,
  mainCommandClient,
  onNotice,
}: UseMotionPlaybackOptions): MotionPlaybackController {
  const commandClient = explicitCommandClient ?? mainCommandClient!;
  const [rigRuntimeReady, setRigRuntimeReady] = useState(false);
  useEffect(() => {
    if (!activePage.document.rigs?.length) {
      setRigRuntimeReady(false);
      return;
    }
    let cancelled = false;
    void preloadWorkspaceRigAnimationRuntime()
      .then(() => {
        if (!cancelled) setRigRuntimeReady(true);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          const detail = error instanceof Error ? error.message : 'Unknown rig runtime loading error.';
          onNotice(`Rig animation runtime could not be loaded. ${detail}`);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activePage.document, onNotice]);

  const [motionOpen, setMotionOpen] = useState(false);
  const isMotionSurfaceActive = motionOpen || externalSurfaceOpen;
  const [autoKeyEnabled, setAutoKeyEnabled] = useState(true);
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [playheadMs, setPlayheadMs] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [previewActive, setPreviewActive] = useState(false);
  const [playbackFrameSnapshot, setPlaybackFrameSnapshot] = useState<EvaluatedWorkspacePlaybackResult | null>(null);
  const playheadRef = useRef(0);
  playheadRef.current = playheadMs;
  const isPlayingRef = useRef(false);
  isPlayingRef.current = isPlaying;
  const playbackClockRef = useRef<ReturnType<typeof createMotionRuntimeClock> | null>(null);
  const canvasFrameScopeKey = getCanvasAnimationFrameScopeKey(workspaceScope, activePage.document.id);

  const disposePlaybackClock = useCallback(() => {
    isPlayingRef.current = false;
    publishCanvasAnimationFrame(canvasFrameScopeKey, 'motion', null);
    if (playbackClockRef.current) {
      playbackClockRef.current.dispose();
      playbackClockRef.current = null;
    }
  }, [canvasFrameScopeKey]);

  const pageClips = useMemo(
    () => (project.animations ?? []).filter((clip) => clip.pageId === activePage.id),
    [project.animations, activePage.id],
  );

  const activeClip = useMemo(() => {
    if (pageClips.length === 0) return null;
    if (activeClipId) {
      const matched = pageClips.find((clip) => clip.id === activeClipId);
      if (matched) return matched;
    }
    return pageClips[0];
  }, [pageClips, activeClipId]);

  const latestPlaybackInputsRef = useRef({
    document: activePage.document,
    activeClip,
    isMotionSurfaceActive,
    previewActive,
    rigPosesByRigId,
  });
  latestPlaybackInputsRef.current = {
    document: activePage.document,
    activeClip,
    isMotionSurfaceActive,
    previewActive,
    rigPosesByRigId,
  };

  // Keep activeClipId aligned with page clips & reset playback synchronously on page, component master, or workspace switch.
  const prevScopePageRef = useRef(`${workspaceScope}:${scopeContextId ?? ''}:${activePage.id}:${activePage.document.id}`);
  useLayoutEffect(() => {
    const key = `${workspaceScope}:${scopeContextId ?? ''}:${activePage.id}:${activePage.document.id}`;
    if (prevScopePageRef.current !== key) {
      prevScopePageRef.current = key;
      disposePlaybackClock();
      setActiveClipId(null);
      setIsPlaying(false);
      setPreviewActive(false);
      setPlaybackFrameSnapshot(null);
      setPlayheadMs(0);
      playheadRef.current = 0;
      onClearTransientRigPoses?.();
    }
  }, [workspaceScope, scopeContextId, activePage.id, activePage.document.id, onClearTransientRigPoses]);

  useEffect(() => {
    if (!activeClip) {
      if (activeClipId !== null) setActiveClipId(null);
      disposePlaybackClock();
      setIsPlaying(false);
      setPreviewActive(false);
      return;
    }
    if (activeClipId !== activeClip.id) {
      setActiveClipId(activeClip.id);
    }
    setPlayheadMs((current) => Math.min(current, activeClip.durationMs));
  }, [activeClip, activeClipId]);

  // Stop playback & clear transient rig poses synchronously when leaving an active motion/rig surface
  const wasMotionSurfaceActiveRef = useRef(isMotionSurfaceActive);
  useLayoutEffect(() => {
    if (!isMotionSurfaceActive) {
      disposePlaybackClock();
      setIsPlaying(false);
      setPreviewActive(false);
      if (wasMotionSurfaceActiveRef.current) {
        onClearTransientRigPoses?.();
      }
    }
    wasMotionSurfaceActiveRef.current = isMotionSurfaceActive;
  }, [isMotionSurfaceActive, onClearTransientRigPoses]);

  // Evaluate every visual frame in the clock and publish it directly to Canvas.
  // React/Preact only receives a lower-frequency snapshot for timeline and inspector UI.
  useEffect(() => {
    if (!isMotionSurfaceActive || !isPlaying || !activeClip) {
      disposePlaybackClock();
      return;
    }
    if (activePage.document.rigs?.length && !rigRuntimeReady) {
      void preloadWorkspaceRigAnimationRuntime().catch((error: unknown) => {
        const detail = error instanceof Error ? error.message : 'Unknown rig runtime loading error.';
        onNotice(`Rig animation runtime could not be loaded. ${detail}`);
      });
      return;
    }
    const duration = Math.max(100, activeClip.durationMs);
    const loop = activeClip.loop;
    let currentMs = playheadRef.current >= duration ? 0 : playheadRef.current;
    let uiSnapshotElapsedMs = 0;
    if (currentMs !== playheadRef.current) {
      playheadRef.current = currentMs;
      setPlayheadMs(currentMs);
    }

    const publishAt = (timeMs: number): EvaluatedWorkspacePlaybackResult => {
      const latest = latestPlaybackInputsRef.current;
      const evaluated = evaluateWorkspacePlaybackDocumentWithRigs({
        document: latest.document,
        activeClip: latest.activeClip,
        playheadMs: timeMs,
        isMotionSurfaceActive: latest.isMotionSurfaceActive,
        isPlaying: true,
        previewActive: latest.previewActive,
        rigPosesByRigId: latest.rigPosesByRigId,
      });
      publishCanvasAnimationFrame(canvasFrameScopeKey, 'motion', {
        document: evaluated.document,
        rigs: evaluated.rigs,
        animationTimeMs: timeMs,
      });
      return evaluated;
    };

    const initialFrame = publishAt(currentMs);
    setPlaybackFrameSnapshot(initialFrame);
    isPlayingRef.current = true;
    const clock = createMotionRuntimeClock({
      maxDeltaMs: 100,
      pauseWhenHidden: true,
      onTick: (delta) => {
        if (!isPlayingRef.current) return false;
        const next = currentMs + delta;
        if (next >= duration && !loop) {
          currentMs = duration;
          playheadRef.current = duration;
          const finalFrame = publishAt(duration);
          setPlaybackFrameSnapshot(finalFrame);
          setPlayheadMs(duration);
          isPlayingRef.current = false;
          setIsPlaying(false);
          return false;
        }
        currentMs = next >= duration
          ? Math.round(next % duration)
          : Math.round(next);
        playheadRef.current = currentMs;
        const evaluated = publishAt(currentMs);
        uiSnapshotElapsedMs += delta;
        if (uiSnapshotElapsedMs >= 100) {
          uiSnapshotElapsedMs = 0;
          setPlaybackFrameSnapshot(evaluated);
          setPlayheadMs(currentMs);
        }
        return true;
      },
    });

    playbackClockRef.current = clock;
    clock.start();
    return () => {
      clock.dispose();
      publishCanvasAnimationFrame(canvasFrameScopeKey, 'motion', null);
      if (playbackClockRef.current === clock) {
        playbackClockRef.current = null;
      }
    };
  }, [
    isMotionSurfaceActive,
    isPlaying,
    activeClip?.id,
    activeClip?.durationMs,
    activeClip?.loop,
    activePage.document.rigs?.length,
    rigRuntimeReady,
    canvasFrameScopeKey,
    disposePlaybackClock,
  ]);

  const playbackEvaluation = useMemo(
    () => {
      if (isMotionSurfaceActive && isPlaying && playbackFrameSnapshot) {
        return playbackFrameSnapshot;
      }
      return evaluateWorkspacePlaybackDocumentWithRigs({
        document: activePage.document,
        activeClip,
        playheadMs,
        isMotionSurfaceActive,
        isPlaying,
        previewActive,
        rigPosesByRigId,
      });
    },
    [
      activePage.document,
      activeClip,
      playheadMs,
      isMotionSurfaceActive,
      isPlaying,
      previewActive,
      rigPosesByRigId,
      playbackFrameSnapshot,
      rigRuntimeReady,
    ],
  );
  const animatedMainDocument = playbackEvaluation.document;
  const evaluatedRigs = playbackEvaluation.rigs;

  const toggleMotionOpen = useCallback(() => {
    setMotionOpen((open) => {
      if (open) {
        disposePlaybackClock();
        setIsPlaying(false);
        setPreviewActive(false);
        return false;
      }
      return true;
    });
  }, [disposePlaybackClock]);

  const toggleAutoKey = useCallback(() => {
    setAutoKeyEnabled((enabled) => !enabled);
  }, []);

  const closeMotion = useCallback(() => {
    disposePlaybackClock();
    setIsPlaying(false);
    setPreviewActive(false);
    setMotionOpen(false);
  }, [disposePlaybackClock]);

  const selectClip = useCallback((clipId: string) => {
    disposePlaybackClock();
    setActiveClipId(clipId);
    setIsPlaying(false);
    playheadRef.current = 0;
    setPlayheadMs(0);
    setPreviewActive(false);
    onClearTransientRigPoses?.();
  }, [onClearTransientRigPoses, disposePlaybackClock]);

  const play = useCallback(() => {
    if (!activeClip) return;
    onClearTransientRigPoses?.();
    setPreviewActive(true);
    if (playheadRef.current >= activeClip.durationMs) {
      playheadRef.current = 0;
      setPlayheadMs(0);
    }
    isPlayingRef.current = true;
    setIsPlaying(true);
  }, [activeClip, onClearTransientRigPoses]);

  const pause = useCallback(() => {
    disposePlaybackClock();
    setIsPlaying(false);
  }, [disposePlaybackClock]);

  const togglePlay = useCallback(() => {
    if (isPlaying) pause();
    else play();
  }, [isPlaying, pause, play]);

  const stop = useCallback(() => {
    disposePlaybackClock();
    setIsPlaying(false);
    playheadRef.current = 0;
    setPlayheadMs(0);
    setPreviewActive(false);
    onClearTransientRigPoses?.();
  }, [onClearTransientRigPoses, disposePlaybackClock]);

  const goToStart = useCallback(() => {
    disposePlaybackClock();
    setIsPlaying(false);
    playheadRef.current = 0;
    setPlayheadMs(0);
    if (activeClip) {
      setPreviewActive(true);
    }
    onClearTransientRigPoses?.();
  }, [activeClip, onClearTransientRigPoses, disposePlaybackClock]);

  const exitPreview = useCallback(() => {
    disposePlaybackClock();
    setIsPlaying(false);
    setPreviewActive(false);
    onClearTransientRigPoses?.();
  }, [onClearTransientRigPoses, disposePlaybackClock]);

  const seek = useCallback((ms: number) => {
    disposePlaybackClock();
    const duration = activeClip?.durationMs ?? 1200;
    const clamped = Math.max(0, Math.min(duration, Math.round(ms)));
    setIsPlaying(false);
    playheadRef.current = clamped;
    setPlayheadMs(clamped);
    setPreviewActive(true);
    if (activeClip && clipHasBoneKeyframes(activeClip)) {
      onClearTransientRigPoses?.();
    }
  }, [activeClip, onClearTransientRigPoses, disposePlaybackClock]);

  const createNewClip = useCallback(() => {
    const name = `Clip ${pageClips.length + 1}`;
    const clip = createAnimationClip({
      pageId: activePage.id,
      name,
      durationMs: 1200,
      autoplay: true,
      loop: workspaceScope === 'component',
    });
    const result = commandClient.createAnimationClip(clip, `Create animation clip "${name}"`);
    if (result.status === 'applied') {
      setActiveClipId(clip.id);
      setPlayheadMs(0);
      setIsPlaying(false);
      setPreviewActive(false);
      onNotice(`Created animation clip "${name}".`);
    }
  }, [activePage.id, pageClips.length, workspaceScope, commandClient, onNotice]);

  const applyPreset = useCallback((presetId: MotionPresetDefinition['id']) => {
    const presetClip = { ...buildPresetClipForPage(activePage, presetId, selectedNodeIds), autoplay: true };
    const existingCount = pageClips.filter((c) => c.name.startsWith(presetClip.name)).length;
    const namedClip: AnimationClip = existingCount > 0
      ? { ...presetClip, name: `${presetClip.name} ${existingCount + 1}` }
      : presetClip;

    const result = commandClient.createAnimationClip(namedClip, `Apply ${namedClip.name} preset`);
    if (result.status === 'applied') {
      setActiveClipId(namedClip.id);
      setPlayheadMs(0);
      setPreviewActive(true);
      setIsPlaying(true);
      onNotice(`Applied "${namedClip.name}" motion preset.`);
    }
  }, [activePage, selectedNodeIds, pageClips, commandClient, onNotice]);

  const deleteActiveClip = useCallback(() => {
    if (!activeClip) return;
    const removedName = activeClip.name;
    const result = commandClient.deleteAnimationClip(activeClip.id, `Delete animation clip "${removedName}"`);
    if (result.status === 'applied') {
      setIsPlaying(false);
      setPlayheadMs(0);
      setPreviewActive(false);
      onNotice(`Deleted animation clip "${removedName}".`);
    }
  }, [activeClip, commandClient, onNotice]);

  const updateClip = useCallback(
    (nextClip: AnimationClip, description = 'Update animation clip', coalesceKey?: string) => {
      const exists = (project.animations ?? []).some((c) => c.id === nextClip.id);
      if (!exists) {
        const result = commandClient.createAnimationClip(nextClip, description);
        if (result.status === 'applied') {
          setActiveClipId(nextClip.id);
          setPreviewActive(true);
        }
        return;
      }
      const result = commandClient.updateAnimationClip(nextClip, description, coalesceKey);
      if (
        result.status === 'applied' &&
        ((nextClip.motionPaths && nextClip.motionPaths.length > 0) ||
          (nextClip.boneTracks && nextClip.boneTracks.length > 0) ||
          nextClip.tracks.length > 0)
      ) {
        setPreviewActive(true);
      }
    },
    [project.animations, commandClient],
  );

  const commitTimelineEdit = useCallback(
    (description = 'Commit timeline edit') => {
      commandClient.commitEdit(description);
    },
    [commandClient],
  );

  const recordBoneKeyframe = useCallback(
    (rigId: string, boneId: string, poseOverride?: BonePose) => {
      const rig = (activePage.document.rigs ?? []).find((entry) => entry.id === rigId);
      const bone = rig?.bones.find((entry) => entry.id === boneId);
      if (!rig || !bone) {
        onNotice('Select a valid rig bone before recording a keyframe.');
        return;
      }

      if (isPlaying) {
        setIsPlaying(false);
      }

      let clip = activeClip;
      let isNewClip = false;
      if (!clip) {
        clip = createAnimationClip({
          pageId: activePage.id,
          name: `Clip ${pageClips.length + 1}`,
          durationMs: Math.max(1200, playheadMs),
          autoplay: true,
          loop: workspaceScope === 'component',
        });
        isNewClip = true;
      }

      const clipPosesAtPlayhead = activeClip
        ? evaluateClipBonePosesAtTime(activeClip, playheadMs, { exactTime: true })
        : {};
      const mergedPoses = mergeDocumentRigPoses(clipPosesAtPlayhead, rigPosesByRigId);
      const effectivePose: BonePose = poseOverride ?? mergedPoses[rigId]?.[boneId] ?? {};

      const { clip: nextClip } = upsertBoneKeyframeInClip(
        clip,
        rigId,
        boneId,
        playheadMs,
        effectivePose,
        'ease-in-out',
      );

      const label = `Record bone keyframe for "${bone.name}" at ${(playheadMs / 1000).toFixed(2)}s`;
      const result = isNewClip
        ? commandClient.createAnimationClip(nextClip, label)
        : commandClient.updateAnimationClip(nextClip, label);

      if (result.status === 'applied') {
        if (isNewClip) setActiveClipId(nextClip.id);
        setPreviewActive(true);
        onClearTransientRigPoses?.({ rigId, boneId });
        onNotice(`Recorded keyframe for "${bone.name}" at ${(playheadMs / 1000).toFixed(2)}s.`);
      }
    },
    [
      activePage.document.rigs,
      activePage.id,
      activeClip,
      pageClips.length,
      playheadMs,
      isPlaying,
      rigPosesByRigId,
      workspaceScope,
      commandClient,
      onClearTransientRigPoses,
      onNotice,
    ],
  );

  const recordRigKeyframe = useCallback(
    (rigId: string) => {
      const rig = (activePage.document.rigs ?? []).find((entry) => entry.id === rigId);
      if (!rig || rig.bones.length === 0) {
        onNotice('Create a rig with at least one bone before recording a rig keyframe.');
        return;
      }

      if (isPlaying) {
        setIsPlaying(false);
      }

      let clip = activeClip;
      let isNewClip = false;
      if (!clip) {
        clip = createAnimationClip({
          pageId: activePage.id,
          name: `Clip ${pageClips.length + 1}`,
          durationMs: Math.max(1200, playheadMs),
          autoplay: true,
          loop: workspaceScope === 'component',
        });
        isNewClip = true;
      }

      const clipPosesAtPlayhead = activeClip
        ? evaluateClipBonePosesAtTime(activeClip, playheadMs, { exactTime: true })
        : {};
      const mergedPoses = mergeDocumentRigPoses(clipPosesAtPlayhead, rigPosesByRigId);

      const nextClip = recordRigPoseSnapshotInClip(
        clip,
        rig,
        playheadMs,
        mergedPoses,
        { easing: 'ease-in-out' },
      );

      const recordedCount = rig.bones.length;
      const label = `Record rig pose "${rig.name}" (${recordedCount} bones) at ${(playheadMs / 1000).toFixed(2)}s`;
      const result = isNewClip
        ? commandClient.createAnimationClip(nextClip, label)
        : commandClient.updateAnimationClip(nextClip, label);

      if (result.status === 'applied') {
        if (isNewClip) setActiveClipId(nextClip.id);
        setPreviewActive(true);
        onClearTransientRigPoses?.({ rigId });
        onNotice(
          `Recorded ${recordedCount} bone keyframe${recordedCount === 1 ? '' : 's'} for "${rig.name}" at ${(playheadMs / 1000).toFixed(2)}s.`,
        );
      }
    },
    [
      activePage.document.rigs,
      activePage.id,
      activeClip,
      pageClips.length,
      playheadMs,
      isPlaying,
      rigPosesByRigId,
      workspaceScope,
      commandClient,
      onClearTransientRigPoses,
      onNotice,
    ],
  );

  const updateCustomEasings = useCallback(
    (customEasings: readonly CustomEasingPreset[], description = 'Update custom easing presets') => {
      commandClient.updateCustomEasings(customEasings, description);
    },
    [commandClient],
  );

  const isPropertyKeyedAtPlayhead = useCallback(
    (nodeId: string, property: AnimatableProperty): boolean => {
      if (!activeClip) return false;
      return hasKeyframeAtTime(activeClip, nodeId, property, playheadMs);
    },
    [activeClip, playheadMs],
  );

  const togglePropertyKeyframe = useCallback(
    (nodeId: string, property: AnimatableProperty) => {
      const animatedNode = animatedMainDocument.nodes.find((n) => n.id === nodeId);
      const canonicalNode = activePage.document.nodes.find((n) => n.id === nodeId);
      const targetNode = animatedNode ?? canonicalNode;
      if (!targetNode) return;

      let clip = activeClip;
      let isNewClip = false;
      if (!clip) {
        clip = createAnimationClip({
          pageId: activePage.id,
          name: `Clip ${pageClips.length + 1}`,
          durationMs: Math.max(1200, playheadMs),
          autoplay: true,
          loop: workspaceScope === 'component',
        });
        isNewClip = true;
      }

      const toggled = togglePropertyKeyframeInClip(clip, targetNode, property, playheadMs, {
        baselineNode: canonicalNode ?? targetNode,
        easing: 'ease-out',
      });

      if (toggled.action === 'blocked') {
        onNotice(
          'Position (X/Y) is controlled by Motion Path. Edit path anchors on Canvas, or keyframe rotation, size, color, and effects.',
        );
        return;
      }

      const actionLabel = toggled.action === 'added'
        ? `Add ${property} keyframe at ${(playheadMs / 1000).toFixed(2)}s`
        : `Remove ${property} keyframe at ${(playheadMs / 1000).toFixed(2)}s`;

      const result = isNewClip
        ? commandClient.createAnimationClip(toggled.clip, actionLabel)
        : commandClient.updateAnimationClip(toggled.clip, actionLabel);

      if (result.status === 'applied') {
        if (isNewClip) setActiveClipId(toggled.clip.id);
        if (!externalSurfaceOpen) setMotionOpen(true);
        setPreviewActive(true);
        onNotice(`${toggled.action === 'added' ? 'Keyframed' : 'Removed keyframe for'} ${property} at ${(playheadMs / 1000).toFixed(2)}s.`);
      }
    },
    [animatedMainDocument.nodes, activePage, activeClip, pageClips.length, playheadMs, commandClient, onNotice, workspaceScope, externalSurfaceOpen],
  );

  const keyframeSelectedLayers = useCallback((properties?: readonly AnimatableProperty[]) => {
    const animatedById = new Map(animatedMainDocument.nodes.map((node) => [node.id, node]));
    const canonicalById = new Map(activePage.document.nodes.map((node) => [node.id, node]));
    const targetNodes = selectedNodeIds
      .map((id) => animatedById.get(id) ?? canonicalById.get(id))
      .filter((n): n is DesignNode => Boolean(n));

    if (targetNodes.length === 0) {
      onNotice('Select one or more layers on the canvas to insert keyframes.');
      return;
    }

    let clip = activeClip;
    let isNewClip = false;
    if (!clip) {
      clip = createAnimationClip({
        pageId: activePage.id,
        name: `Clip ${pageClips.length + 1}`,
        durationMs: 1200,
        autoplay: true,
        loop: workspaceScope === 'component',
      });
      isNewClip = true;
    }

    let nextClip = clip;
    let totalCaptured = 0;
    for (const node of targetNodes) {
      const canonicalNode = canonicalById.get(node.id) ?? node;
      const snap = captureNodeKeyframeSnapshot(nextClip, node, playheadMs, {
        baselineNode: canonicalNode,
        properties,
        easing: 'ease-out',
      });
      nextClip = snap.clip;
      totalCaptured += snap.capturedProperties.length;
    }

    const result = isNewClip
      ? commandClient.createAnimationClip(nextClip, 'Create clip & keyframe selection')
      : commandClient.updateAnimationClip(nextClip, 'Keyframe all properties for selection');

    if (result.status === 'applied') {
      if (isNewClip) setActiveClipId(nextClip.id);
      setPreviewActive(true);
      onNotice(
        `Keyframed ${targetNodes.length} layer${targetNodes.length === 1 ? '' : 's'} (${totalCaptured} properties) at ${(playheadMs / 1000).toFixed(2)}s.`,
      );
    }
  }, [selectedNodeIds, animatedMainDocument.nodes, activePage, activeClip, pageClips.length, playheadMs, commandClient, onNotice]);

  const keyframeShapeMorph = useCallback((presetId?: MorphShapePresetId) => {
    const animatedById = new Map(animatedMainDocument.nodes.map((node) => [node.id, node]));
    const canonicalById = new Map(activePage.document.nodes.map((node) => [node.id, node]));
    const selectedNodes = selectedNodeIds
      .map((id) => animatedById.get(id) ?? canonicalById.get(id))
      .filter((node): node is DesignNode => Boolean(node));

    if (selectedNodes.length === 0) {
      onNotice('Select a closed vector shape (Circle, Rectangle, Frame, or closed Path) to enable Shape Morph.');
      return;
    }

    const supportedNodes: DesignNode[] = [];
    let firstUnsupportedReason: string | null = null;
    for (const node of selectedNodes) {
      const check = checkNodeMorphSupport(node);
      if (check.supported) {
        supportedNodes.push(node);
      } else if (!firstUnsupportedReason) {
        firstUnsupportedReason = check.message;
      }
    }

    if (supportedNodes.length === 0) {
      onNotice(firstUnsupportedReason ?? 'Selected layer does not support Shape Morph.');
      return;
    }

    let clip = activeClip;
    let isNewClip = false;
    if (!clip) {
      clip = createAnimationClip({
        pageId: activePage.id,
        name: `Clip ${pageClips.length + 1}`,
        durationMs: Math.max(1200, playheadMs),
        autoplay: true,
        loop: workspaceScope === 'component',
      });
      isNewClip = true;
    }

    let nextClip = clip;
    for (const node of supportedNodes) {
      const canonicalNode = canonicalById.get(node.id) ?? node;
      const snapshotValue = presetId
        ? createMorphPresetSnapshot(presetId, node.width, node.height)
        : extractMorphSnapshotFromNode(node);
      if (!snapshotValue) continue;

      const existingTrack = nextClip.tracks.find(
        (track) => track.targetNodeId === node.id && track.property === 'pathMorph',
      );
      if (!existingTrack) {
        const baselineSnap = extractMorphSnapshotFromNode(canonicalNode) ?? snapshotValue;
        const seeded = captureNodeKeyframeSnapshot(nextClip, node, playheadMs, {
          baselineNode: canonicalNode,
          properties: ['pathMorph'],
          easing: 'ease-out',
        });
        nextClip = seeded.clip;
        const createdTrack = nextClip.tracks.find(
          (track) => track.targetNodeId === node.id && track.property === 'pathMorph',
        );
        if (createdTrack && presetId) {
          nextClip = upsertKeyframeInClip(
            nextClip,
            createdTrack.id,
            playheadMs,
            snapshotValue,
            playheadMs === 0 ? 'linear' : 'ease-out',
          ).clip;
          if (playheadMs > 0) {
            nextClip = upsertKeyframeInClip(
              nextClip,
              createdTrack.id,
              0,
              baselineSnap,
              'linear',
            ).clip;
          }
        }
      } else {
        nextClip = upsertKeyframeInClip(
          nextClip,
          existingTrack.id,
          playheadMs,
          snapshotValue,
          playheadMs === 0 ? 'linear' : 'ease-out',
        ).clip;
      }
    }

    const description = presetId
      ? `Morph shape to ${presetId} at ${(playheadMs / 1000).toFixed(2)}s`
      : `Add Shape Morph keyframe at ${(playheadMs / 1000).toFixed(2)}s`;

    const result = isNewClip
      ? commandClient.createAnimationClip(nextClip, description)
      : commandClient.updateAnimationClip(nextClip, description);

    if (result.status === 'applied') {
      if (isNewClip) setActiveClipId(nextClip.id);
      setPreviewActive(true);
      onNotice(
        `Shape Morph keyframed on ${supportedNodes.length} shape${supportedNodes.length === 1 ? '' : 's'} at ${(playheadMs / 1000).toFixed(2)}s (same node ID preserved).`,
      );
    }
  }, [
    selectedNodeIds,
    animatedMainDocument.nodes,
    activePage,
    activeClip,
    pageClips.length,
    playheadMs,
    commandClient,
    onNotice,
  ]);

  const importShapeMorphFromComponent = useCallback((
    component: ComponentDefinition,
    designTokens?: DesignTokenCollection,
    options?: { targetNodeId?: string; atTimeMs?: number },
  ) => {
    const animatedById = new Map(animatedMainDocument.nodes.map((node) => [node.id, node]));
    const canonicalById = new Map(activePage.document.nodes.map((node) => [node.id, node]));
    const targetIds = options?.targetNodeId ? [options.targetNodeId] : selectedNodeIds;
    const candidateNodes = targetIds
      .map((id) => animatedById.get(id) ?? canonicalById.get(id))
      .filter((node): node is DesignNode => Boolean(node));

    if (candidateNodes.length === 0) {
      onNotice('Select a closed vector shape (Circle, Rectangle, Frame, or closed Path) to morph from a component.');
      return;
    }

    const supportedNodes: DesignNode[] = [];
    let firstUnsupportedReason: string | null = null;
    for (const node of candidateNodes) {
      const check = checkNodeMorphSupport(node);
      if (check.supported) {
        supportedNodes.push(node);
      } else if (!firstUnsupportedReason) {
        firstUnsupportedReason = check.message;
      }
    }

    if (supportedNodes.length === 0) {
      onNotice(firstUnsupportedReason ?? 'Selected layer does not support Shape Morph.');
      return;
    }

    const startTimeMs = Math.max(0, Math.round(options?.atTimeMs ?? playheadMs));
    const extractions = supportedNodes.map((node) => ({
      node,
      canonicalNode: canonicalById.get(node.id) ?? node,
      result: extractMorphSequenceFromComponent(component, node.width, node.height, designTokens),
    }));

    const firstSuccess = extractions.find((entry) => entry.result.ok);
    if (!firstSuccess || !firstSuccess.result.ok) {
      const firstError = extractions.find((entry) => !entry.result.ok);
      onNotice(
        firstError && !firstError.result.ok
          ? firstError.result.message
          : `Component “${component.name}” has no supported closed vector shape to morph into.`,
      );
      return;
    }

    const importedSpanMs = firstSuccess.result.durationMs;
    const requiredDurationMs = Math.min(60000, Math.max(1200, startTimeMs + importedSpanMs));

    let clip = activeClip;
    let isNewClip = false;
    if (!clip) {
      clip = createAnimationClip({
        pageId: activePage.id,
        name: `Clip ${pageClips.length + 1}`,
        durationMs: requiredDurationMs,
        autoplay: true,
        loop: workspaceScope === 'component',
      });
      isNewClip = true;
    }

    let nextClip: AnimationClip =
      requiredDurationMs > clip.durationMs
        ? { ...clip, durationMs: requiredDurationMs, updatedAt: new Date().toISOString() }
        : clip;

    let importedKeyframeCount = 0;
    let importedKind = firstSuccess.result.sourceKind;
    let appliedNodeCount = 0;

    for (const { node, canonicalNode, result } of extractions) {
      if (!result.ok || result.keyframes.length === 0) continue;
      appliedNodeCount += 1;
      importedKeyframeCount = result.keyframes.length;
      importedKind = result.sourceKind;

      let track = nextClip.tracks.find(
        (candidate) => candidate.targetNodeId === node.id && candidate.property === 'pathMorph',
      );
      if (!track) {
        const baselineSnap = extractMorphSnapshotFromNode(canonicalNode) ?? result.keyframes[0].value;
        const seeded = captureNodeKeyframeSnapshot(nextClip, node, startTimeMs, {
          baselineNode: canonicalNode,
          properties: ['pathMorph'],
          easing: 'ease-out',
        });
        nextClip = seeded.clip;
        track = nextClip.tracks.find(
          (candidate) => candidate.targetNodeId === node.id && candidate.property === 'pathMorph',
        );
        if (track && startTimeMs > 0) {
          nextClip = upsertKeyframeInClip(nextClip, track.id, 0, baselineSnap, 'linear').clip;
        }
      }
      if (!track) continue;

      for (let idx = 0; idx < result.keyframes.length; idx += 1) {
        const kf = result.keyframes[idx];
        const targetTime = Math.min(nextClip.durationMs, startTimeMs + kf.offsetMs);
        const easing =
          idx === 0 && startTimeMs > 0
            ? 'ease-out'
            : targetTime === 0
              ? 'linear'
              : kf.easing;
        nextClip = upsertKeyframeInClip(nextClip, track.id, targetTime, kf.value, easing).clip;
      }
    }

    if (appliedNodeCount === 0) return;

    const isAnimatedImport = importedKind !== 'static' && importedKeyframeCount > 1;
    const description = isAnimatedImport
      ? `Import animated SVG morph from component “${component.name}” (${importedKeyframeCount} keyframes)`
      : `Morph shape from component “${component.name}” at ${(startTimeMs / 1000).toFixed(2)}s`;

    const commitResult = isNewClip
      ? commandClient.createAnimationClip(nextClip, description)
      : commandClient.updateAnimationClip(nextClip, description);

    if (commitResult.status === 'applied') {
      if (isNewClip) setActiveClipId(nextClip.id);
      setPreviewActive(true);
      onNotice(
        isAnimatedImport
          ? `Imported animated SVG morph from “${component.name}” (${importedKeyframeCount} keyframes) at ${(startTimeMs / 1000).toFixed(2)}s (same node ID preserved).`
          : `Imported shape from component “${component.name}” at ${(startTimeMs / 1000).toFixed(2)}s (same node ID preserved).`,
      );
    }
  }, [
    selectedNodeIds,
    animatedMainDocument.nodes,
    activePage,
    activeClip,
    pageClips.length,
    playheadMs,
    workspaceScope,
    commandClient,
    onNotice,
  ]);

  const recordAutoKeyNodes = useCallback((
    afterNodes: readonly DesignNode[],
    description = 'Auto-keyframe layer change',
    coalesceKey?: string,
  ): AutoKeyCaptureResult => {
    if (!isMotionSurfaceActive || !autoKeyEnabled || afterNodes.length === 0) {
      return { captured: false, keepCanonicalUnchanged: false };
    }
    if (isPlaying) {
      setIsPlaying(false);
    }

    const animatedById = new Map(animatedMainDocument.nodes.map((node) => [node.id, node]));
    const canonicalById = new Map(activePage.document.nodes.map((node) => [node.id, node]));

    // At 0ms: keep normal editing friction-free; only sync 0ms keyframes for layers that already have tracks.
    // Protect canonical primitive nodes (ellipse/rect/frame) from being overwritten by transient projected PathNodes.
    if (playheadMs <= 0) {
      if (!activeClip) return { captured: false, keepCanonicalUnchanged: false };
      let nextClip = activeClip;
      let anyUpdated = false;
      let protectCanonicalType = false;
      for (const afterNode of afterNodes) {
        const hasTracks = nextClip.tracks.some((track) => track.targetNodeId === afterNode.id);
        if (!hasTracks) continue;
        const canonicalNode = canonicalById.get(afterNode.id);
        const beforeNode = animatedById.get(afterNode.id) ?? canonicalNode;
        if (!beforeNode) continue;
        if (canonicalNode && canonicalNode.type !== afterNode.type) {
          protectCanonicalType = true;
        }
        const auto = applyAutoKeyFromNodeChange(nextClip, beforeNode, afterNode, 0, {
          baselineNode: canonicalNode ?? beforeNode,
          easing: 'linear',
        });
        if (auto.recorded) {
          nextClip = auto.clip;
          anyUpdated = true;
        }
      }
      if (anyUpdated) {
        commandClient.updateAnimationClip(nextClip, `${description} (0.00s)`, coalesceKey);
      }
      return { captured: anyUpdated, keepCanonicalUnchanged: anyUpdated && protectCanonicalType };
    }

    // At playheadMs > 0: Auto-Key captures full object state at playheadMs and preserves 0ms canonical pose!
    let clip = activeClip;
    let isNewClip = false;
    if (!clip) {
      clip = createAnimationClip({
        pageId: activePage.id,
        name: `Clip ${pageClips.length + 1}`,
        durationMs: Math.max(1200, playheadMs),
        autoplay: true,
        loop: workspaceScope === 'component',
      });
      isNewClip = true;
    }

    let nextClip = clip;
    let anyRecorded = false;
    let lastChangedCount = 0;

    for (const afterNode of afterNodes) {
      const beforeNode = animatedById.get(afterNode.id) ?? canonicalById.get(afterNode.id);
      const baselineNode = canonicalById.get(afterNode.id) ?? beforeNode;
      if (!beforeNode || !baselineNode) continue;
      const auto = applyAutoKeyFromNodeChange(nextClip, beforeNode, afterNode, playheadMs, {
        baselineNode,
        easing: 'ease-out',
      });
      if (auto.recorded) {
        nextClip = auto.clip;
        anyRecorded = true;
        lastChangedCount += auto.changedProperties.length;
      }
    }

    if (!anyRecorded) {
      return { captured: false, keepCanonicalUnchanged: false };
    }

    const result = isNewClip
      ? commandClient.createAnimationClip(nextClip, description)
      : commandClient.updateAnimationClip(nextClip, description, coalesceKey);

    if (result.status === 'applied') {
      if (isNewClip) setActiveClipId(nextClip.id);
      setPreviewActive(true);
      if (!coalesceKey) {
        onNotice(
          `Auto-keyed at ${(playheadMs / 1000).toFixed(2)}s (${lastChangedCount} changed · full object state saved).`,
        );
      }
      return { captured: true, keepCanonicalUnchanged: true };
    }

    return { captured: false, keepCanonicalUnchanged: false };
  }, [
    isMotionSurfaceActive,
    autoKeyEnabled,
    isPlaying,
    playheadMs,
    animatedMainDocument.nodes,
    activePage.document.nodes,
    activePage.id,
    activeClip,
    pageClips.length,
    commandClient,
    onNotice,
  ]);

  return {
    motionOpen,
    isMotionSurfaceActive,
    autoKeyEnabled,
    pageClips,
    activeClip,
    playheadMs,
    isPlaying,
    previewActive,
    animatedMainDocument,
    evaluatedRigs,
    toggleMotionOpen,
    toggleAutoKey,
    closeMotion,
    selectClip,
    play,
    pause,
    exitPreview,
    togglePlay,
    stop,
    goToStart,
    seek,
    createNewClip,
    applyPreset,
    deleteActiveClip,
    updateClip,
    commitTimelineEdit,
    recordBoneKeyframe,
    recordRigKeyframe,
    updateCustomEasings,
    keyframeSelectedLayers,
    keyframeShapeMorph,
    importShapeMorphFromComponent,
    togglePropertyKeyframe,
    isPropertyKeyedAtPlayhead,
    recordAutoKeyNodes,
  };
}
