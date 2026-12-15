import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import {
  computePlayheadPercent,
  computeTimelineScrubMs,
  resolveTimelineTrackBounds,
} from './motionTimelineMath';
import type {
  AnimatableProperty,
  AnimationClip,
  AnimationEasing,
  AnimationKeyframe,
  AnimationTrack,
  ComponentDefinition,
  CustomEasingPreset,
  DesignNode,
  DesignTokenCollection,
  DocumentRigPoseInput,
  FolioPage,
  MotionPathBinding,
  MotionPathShapeKeyframe,
  RigDefinition,
} from '../../core/document/types';
import {
  evaluateMotionPathBindingAtTime,
  removeMotionPathShapeKeyframe,
  updateMotionPathShapeKeyframe,
  upsertMotionPathShapeKeyframe,
} from '../../core/document/pathStudio';
import {
  checkNodeMorphSupport,
  createMorphPresetSnapshot,
  extractMorphSnapshotFromNode,
  parsePathMorphSnapshot,
  updateMorphSnapshotOptions,
  type MorphShapePresetId,
} from '../../core/document/pathMorph';
import {
  ANIMATABLE_PROPERTY_META,
  addTrackToClip,
  captureNodeKeyframeSnapshot,
  deleteKeyframeFromClip,
  deleteLayerKeyframesAtTimeInClip,
  evaluateEasing,
  evaluateTrackAtTime,
  getDefaultNodePropertyValue,
  groupClipTracksByNode,
  hasActiveMotionPathForNode,
  inspectComponentMorphSource,
  moveLayerKeyframesInClip,
  removeLayerTracksFromClip,
  removeTrackFromClip,
  updateClipSettings,
  updateKeyframeInClip,
  updateLayerKeyframesEasingInClip,
  upsertKeyframeInClip,
  upsertMotionPathInClip,
  type MotionPresetDefinition,
} from '../../engines/animation';
import type { MotionGraphEditorProps, MotionGraphViewMode } from './MotionGraphEditor';
import type { MotionTimelineMorphInspectorProps } from './MotionTimelineMorphInspector';
import type {
  MotionTimelineContextMenuState,
  MotionTimelineSelectionTarget,
} from './MotionTimelineTrackLanes';
import {
  MotionTimelineView,
  type MotionTimelineInspectorState,
} from './MotionTimelineView';
import type { MotionPathPointSelection } from '../../engines/canvas/MotionPathOverlay';
import { BoneAnimationTimeline, type TimelineWorkspaceMode } from './BoneAnimationTimeline';
import { StateMachinePanel } from './StateMachinePanel';
import type { StateMachinePlaybackController } from './useStateMachinePlayback';
import { clampContextMenuPosition, type StudioContextMenuEntry } from './StudioContextMenu';

export interface MotionTimelineBoneConfig {
  rigs: readonly RigDefinition[];
  selectedRigId: string | null;
  selectedBoneId: string | null;
  activePosesByRigId?: Readonly<DocumentRigPoseInput>;
  onSelectRigAndBone: (rigId: string | null, boneId: string | null) => void;
  onCreateNewRig: () => void;
  onCommitEdit?: (description?: string) => void;
  onRecordBoneKeyframe: (rigId: string, boneId: string) => void;
  onRecordRigKeyframe: (rigId: string) => void;
  onGoToStart: () => void;
}

export interface MotionTimelinePanelProps {
  workspaceScope?: 'main' | 'component';
  activePage: FolioPage;
  pageClips: readonly AnimationClip[];
  activeClip: AnimationClip | null;
  components?: readonly ComponentDefinition[];
  designTokens?: DesignTokenCollection;
  customEasings?: readonly CustomEasingPreset[];
  selectedNodeIds: readonly string[];
  playheadMs: number;
  isPlaying: boolean;
  previewActive: boolean;
  autoKeyEnabled: boolean;
  onToggleAutoKey: () => void;
  onSelectClip: (clipId: string) => void;
  onCreateClip: () => void;
  onApplyPreset: (presetId: MotionPresetDefinition['id']) => void;
  onDeleteClip: () => void;
  onUpdateClip: (nextClip: AnimationClip, description?: string, coalesceKey?: string) => void;
  onUpdateCustomEasings?: (nextCustomEasings: readonly CustomEasingPreset[], description?: string) => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onSeek: (ms: number) => void;
  onKeyframeSelected: () => void;
  onKeyframePathMorph?: () => void;
  onImportMorphFromComponent?: (
    component: ComponentDefinition,
    options?: { targetNodeId?: string; atTimeMs?: number },
  ) => void;
  onEditMorphPoints?: (nodeId: string) => void;
  onOpenLivePreview: (pageId?: string) => void;
  onOpenMotionExport?: () => void;
  onSelectCanvasNode: (nodeId: string) => void;
  onFocusStudio?: () => void;
  selectedMotionPathPoint?: MotionPathPointSelection | null;
  onSelectMotionPathPoint?: (selection: MotionPathPointSelection | null) => void;
  showMorphCorrespondence?: boolean;
  onToggleMorphCorrespondence?: () => void;
  boneTimeline?: MotionTimelineBoneConfig;
  stateMachine?: StateMachinePlaybackController;
  onTimelineModeChange?: (mode: TimelineWorkspaceMode) => void;
  onClose: () => void;
}

type TimelineSelection = MotionTimelineSelectionTarget;

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatTrackValue(property: AnimatableProperty, value: number | string | undefined): string {
  if (value === undefined) return '—';
  if (property === 'pathMorph' && typeof value === 'string') {
    const snap = parsePathMorphSnapshot(value);
    if (!snap) return 'Shape';
    return snap.label ? `${snap.label} (${snap.points.length})` : `${snap.points.length} pts`;
  }
  if (typeof value === 'string') return value;
  const meta = ANIMATABLE_PROPERTY_META[property];
  const rounded = property === 'opacity' || property === 'shadowOpacity' || property === 'scale'
    ? value.toFixed(2)
    : Math.round(value).toString();
  return meta.unit ? `${rounded}${meta.unit}` : rounded;
}

export function MotionTimelinePanel({
  workspaceScope = 'main',
  activePage,
  pageClips,
  activeClip,
  components = [],
  designTokens,
  customEasings = [],
  selectedNodeIds,
  playheadMs,
  isPlaying,
  previewActive,
  autoKeyEnabled,
  onToggleAutoKey,
  onSelectClip,
  onCreateClip,
  onApplyPreset,
  onDeleteClip,
  onUpdateClip,
  onUpdateCustomEasings,
  onTogglePlay,
  onStop,
  onSeek,
  onKeyframeSelected,
  onKeyframePathMorph,
  onImportMorphFromComponent,
  onEditMorphPoints,
  onOpenLivePreview,
  onOpenMotionExport,
  onSelectCanvasNode,
  onFocusStudio,
  selectedMotionPathPoint = null,
  onSelectMotionPathPoint,
  showMorphCorrespondence = false,
  onToggleMorphCorrespondence,
  boneTimeline,
  stateMachine,
  onTimelineModeChange,
  onClose,
}: MotionTimelinePanelProps) {
  const nodes = activePage.document.nodes;
  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const componentMorphOptions = useMemo(
    () =>
      components.map((component) => ({
        component,
        info: inspectComponentMorphSource(component, designTokens),
      })),
    [components, designTokens],
  );
  const componentById = useMemo(
    () => new Map(components.map((component) => [component.id, component])),
    [components],
  );
  const selectedMorphInfo = useMemo(() => {
    const selectedNodes = selectedNodeIds
      .map((id) => nodeById.get(id))
      .filter((n): n is DesignNode => Boolean(n));
    if (selectedNodes.length === 0) {
      return {
        supported: false,
        message: 'Select a vector shape (Circle, Rectangle, Frame, or open/closed Path) to enable Shape Morph.',
      };
    }
    const supportedNode = selectedNodes.find((n) => checkNodeMorphSupport(n).supported);
    if (supportedNode) {
      return {
        supported: true,
        message: 'Enable Shape Morph or add a geometry keyframe at the current playhead (preserves exact object ID)',
      };
    }
    const firstCheck = checkNodeMorphSupport(selectedNodes[0]);
    return {
      supported: false,
      message: firstCheck.message,
    };
  }, [selectedNodeIds, nodeById]);

  const [selection, setSelection] = useState<TimelineSelection | null>(null);
  const [graphEditorOpen, setGraphEditorOpen] = useState(false);
  const [graphEditorView, setGraphEditorView] = useState<MotionGraphViewMode>('easing');
  const [pathStudioOpen, setPathStudioOpen] = useState(false);
  const [scrollSettingsOpen, setScrollSettingsOpen] = useState(false);
  const [expandedOverrides, setExpandedOverrides] = useState<Readonly<Record<string, boolean>>>(() => ({}));
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [presetsCoords, setPresetsCoords] = useState<{ x: number; y: number } | null>(null);
  const [moreCoords, setMoreCoords] = useState<{ x: number; y: number } | null>(null);
  const [newTrackNodeId, setNewTrackNodeId] = useState<string>('');
  const [newTrackProperty, setNewTrackProperty] = useState<AnimatableProperty>('y');
  const newTrackNodeHasMotionPath = useMemo(
    () => Boolean(activeClip && newTrackNodeId && hasActiveMotionPathForNode(activeClip, newTrackNodeId)),
    [activeClip, newTrackNodeId],
  );

  useEffect(() => {
    if (newTrackNodeHasMotionPath && (newTrackProperty === 'x' || newTrackProperty === 'y')) {
      setNewTrackProperty('rotation');
    }
  }, [newTrackNodeHasMotionPath, newTrackProperty]);
  const [contextMenu, setContextMenu] = useState<MotionTimelineContextMenuState | null>(null);

  const boneRigCount = boneTimeline?.rigs.length ?? 0;
  const stateMachineCount = stateMachine?.scopeMachines.length ?? 0;
  const [timelineMode, setTimelineMode] = useState<TimelineWorkspaceMode>(() =>
    boneTimeline && boneRigCount > 0 ? 'bones' : 'motion',
  );
  const handleChangeTimelineMode = (nextMode: TimelineWorkspaceMode) => {
    if (nextMode !== 'state-machine' && stateMachine?.isLivePlaying) {
      stateMachine.stopLivePlay();
    }
    setTimelineMode(nextMode);
    onTimelineModeChange?.(nextMode);
  };
  const prevBoneRigCountRef = useRef(boneRigCount);
  useEffect(() => {
    if (boneTimeline && prevBoneRigCountRef.current === 0 && boneRigCount > 0) {
      setTimelineMode('bones');
      onTimelineModeChange?.('bones');
    }
    prevBoneRigCountRef.current = boneRigCount;
  }, [boneTimeline, boneRigCount, onTimelineModeChange]);

  const rulerRef = useRef<HTMLDivElement | null>(null);
  const rulerTrackRef = useRef<HTMLDivElement | null>(null);
  const lanesContainerRef = useRef<HTMLDivElement | null>(null);
  const presetsAnchorRef = useRef<HTMLDivElement | null>(null);
  const presetsMenuRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const pendingMorphAutoSelectRef = useRef<{ nodeIds: readonly string[]; timeMs: number } | null>(null);
  const activeClipRef = useRef<AnimationClip | null>(activeClip);
  activeClipRef.current = activeClip;

  useEffect(() => {
    const pending = pendingMorphAutoSelectRef.current;
    if (!pending || !activeClip) return;
    const morphTrack = activeClip.tracks.find(
      (t) => t.property === 'pathMorph' && pending.nodeIds.includes(t.targetNodeId),
    );
    if (!morphTrack || morphTrack.keyframes.length === 0) return;
    const targetKf =
      morphTrack.keyframes.find((kf) => Math.abs(kf.timeMs - pending.timeMs) <= 20) ??
      morphTrack.keyframes[morphTrack.keyframes.length - 1];
    if (targetKf) {
      pendingMorphAutoSelectRef.current = null;
      setSelection({ kind: 'track', trackId: morphTrack.id, keyframeId: targetKf.id });
    }
  }, [activeClip]);

  useLayoutEffect(() => {
    if (!presetsOpen || !presetsAnchorRef.current) {
      setPresetsCoords(null);
      return;
    }
    const updatePosition = () => {
      if (!presetsAnchorRef.current) return;
      const rect = presetsAnchorRef.current.getBoundingClientRect();
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
      const menuW = presetsMenuRef.current?.offsetWidth || 248;
      const menuH = presetsMenuRef.current?.offsetHeight || 260;
      const preferAbove = rect.bottom + menuH + 12 > vh;
      const rawY = preferAbove ? rect.top - menuH - 6 : rect.bottom + 6;
      setPresetsCoords(clampContextMenuPosition(rect.left, rawY, menuW, menuH, vw, vh));
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('fullscreenchange', updatePosition);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('fullscreenchange', updatePosition);
    };
  }, [presetsOpen]);

  useEffect(() => {
    if (!presetsOpen) return;
    const handleOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node) {
        if (presetsAnchorRef.current?.contains(target)) return;
        if (presetsMenuRef.current?.contains(target)) return;
      }
      setPresetsOpen(false);
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPresetsOpen(false);
    };
    window.addEventListener('pointerdown', handleOutside, true);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('pointerdown', handleOutside, true);
      window.removeEventListener('keydown', handleKey);
    };
  }, [presetsOpen]);

  useLayoutEffect(() => {
    if (!moreOpen || !moreRef.current) {
      setMoreCoords(null);
      return;
    }
    const updatePosition = () => {
      if (!moreRef.current) return;
      const rect = moreRef.current.getBoundingClientRect();
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1440;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 900;
      const menuW = moreMenuRef.current?.offsetWidth || 216;
      const menuH = moreMenuRef.current?.offsetHeight || 132;
      const rawY = rect.top - menuH - 6;
      setMoreCoords(clampContextMenuPosition(rect.right - menuW, rawY, menuW, menuH, vw, vh));
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    document.addEventListener('fullscreenchange', updatePosition);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
      document.removeEventListener('fullscreenchange', updatePosition);
    };
  }, [moreOpen]);

  useEffect(() => {
    if (!moreOpen) return;
    const handleOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node) {
        if (moreRef.current?.contains(target)) return;
        if (moreMenuRef.current?.contains(target)) return;
      }
      setMoreOpen(false);
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('pointerdown', handleOutside, true);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.removeEventListener('pointerdown', handleOutside, true);
      window.removeEventListener('keydown', handleKey);
    };
  }, [moreOpen]);

  // Keep selected add-track target synced with canvas selection or first visible node
  useEffect(() => {
    if (selectedNodeIds.length > 0 && nodeById.has(selectedNodeIds[0])) {
      setNewTrackNodeId(selectedNodeIds[0]);
      return;
    }
    if (!newTrackNodeId || !nodeById.has(newTrackNodeId)) {
      const first = nodes.find((n) => n.visible && n.onCanvas !== false) ?? nodes[0];
      setNewTrackNodeId(first?.id ?? '');
    }
  }, [selectedNodeIds, nodes, nodeById, newTrackNodeId]);

  const groupedLayers = useMemo(
    () => (activeClip ? groupClipTracksByNode(activeClip) : []),
    [activeClip],
  );

  // Validate active selection against current clip
  const activeTrackSelection = useMemo<{ track: AnimationTrack; keyframe: AnimationKeyframe } | null>(() => {
    if (!activeClip || !selection || selection.kind !== 'track') return null;
    const track = activeClip.tracks.find((t) => t.id === selection.trackId);
    if (!track) return null;
    const keyframe = track.keyframes.find((k) => k.id === selection.keyframeId);
    if (!keyframe) return null;
    return { track, keyframe };
  }, [activeClip, selection]);

  const activePathShapeSelection = useMemo<{
    binding: MotionPathBinding;
    keyframe: MotionPathShapeKeyframe;
  } | null>(() => {
    if (!activeClip || !selection || selection.kind !== 'path-shape') return null;
    const binding = activeClip.motionPaths?.find((mp) => mp.targetNodeId === selection.targetNodeId);
    if (!binding?.pathKeyframes) return null;
    const keyframe = binding.pathKeyframes.find((k) => k.id === selection.keyframeId);
    if (!keyframe) return null;
    return { binding, keyframe };
  }, [activeClip, selection]);

  const activeLayerSelection = useMemo<{
    targetNodeId: string;
    timeMs: number;
    trackCount: number;
    easing: AnimationEasing;
  } | null>(() => {
    if (!activeClip || !selection || selection.kind !== 'layer') return null;
    const group = groupedLayers.find((g) => g.targetNodeId === selection.targetNodeId);
    if (!group || !group.keyframeTimes.some((t) => Math.abs(t - selection.timeMs) <= 1)) return null;
    let easing: AnimationEasing = 'ease-out';
    for (const track of group.tracks) {
      const kf = track.keyframes.find((k) => Math.abs(k.timeMs - selection.timeMs) <= 1);
      if (kf) {
        easing = kf.easing;
        break;
      }
    }
    return {
      targetNodeId: selection.targetNodeId,
      timeMs: selection.timeMs,
      trackCount: group.tracks.length,
      easing,
    };
  }, [activeClip, selection, groupedLayers]);

  const durationMs = activeClip?.durationMs ?? 1200;
  const playheadPct = computePlayheadPercent(playheadMs, durationMs);

  const tickMarks = useMemo(() => {
    const stepCount = durationMs <= 1200 ? 4 : durationMs <= 2400 ? 6 : 8;
    const marks: Array<{ ms: number; pct: number; label: string }> = [];
    for (let i = 0; i <= stepCount; i += 1) {
      const ms = Math.round((durationMs * i) / stepCount);
      marks.push({
        ms,
        pct: (i / stepCount) * 100,
        label: `${(ms / 1000).toFixed(durationMs < 1000 ? 2 : 1)}s`,
      });
    }
    return marks;
  }, [durationMs]);

  const computeTimeForElement = (
    clientX: number,
    containerEl: HTMLElement,
    trackEl?: HTMLElement | null,
  ): number => {
    const bounds = resolveTimelineTrackBounds(containerEl, trackEl);
    return computeTimelineScrubMs({
      clientX,
      trackLeft: bounds.left,
      trackWidth: bounds.width,
      durationMs,
      snapMs: 10,
    });
  };

  const isLayerGroupExpanded = (targetNodeId: string, trackCount: number): boolean => {
    const key = `${activeClip?.id ?? ''}:${targetNodeId}`;
    const override = expandedOverrides[key];
    if (override !== undefined) return override;
    // Compact hand-authored or preset layers (<= 4 animated properties) expand
    // by default so individual property tracks are immediately inspectable;
    // dense full-pose Auto-Key snapshots stay collapsed until expanded.
    return trackCount <= 4;
  };

  const toggleExpandLayer = (targetNodeId: string, trackCount: number) => {
    const key = `${activeClip?.id ?? ''}:${targetNodeId}`;
    setExpandedOverrides((prev) => {
      const current = prev[key] ?? trackCount <= 4;
      return { ...prev, [key]: !current };
    });
  };

  const handleRulerPointerDown = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const target = event.currentTarget;
    try {
      target.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic or already-cancelled pointer IDs throw NotFoundError in Chromium.
    }
    const seekFromClientX = (clientX: number) => {
      onSeek(computeTimeForElement(clientX, target, rulerTrackRef.current));
    };
    seekFromClientX(event.clientX);

    const handleMove = (moveEvent: PointerEvent) => {
      seekFromClientX(moveEvent.clientX);
    };
    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const handleKeyframePointerDown = (
    event: JSX.TargetedPointerEvent<HTMLButtonElement>,
    track: AnimationTrack,
    kf: AnimationKeyframe,
  ) => {
    event.stopPropagation();
    setSelection({ kind: 'track', trackId: track.id, keyframeId: kf.id });
    onSeek(kf.timeMs);

    const startClip = activeClipRef.current;
    if (!startClip) return;
    const laneEl = (event.currentTarget as HTMLElement).parentElement;
    if (!laneEl) return;
    const rect = laneEl.getBoundingClientRect();
    const startX = event.clientX;
    const origTimeMs = kf.timeMs;

    const handleMove = (moveEvent: PointerEvent) => {
      const currentClip = activeClipRef.current;
      if (!currentClip || rect.width <= 0) return;
      const dx = moveEvent.clientX - startX;
      if (Math.abs(dx) < 3) return;
      const deltaMs = (dx / rect.width) * currentClip.durationMs;
      const nextTime = Math.max(
        0,
        Math.min(currentClip.durationMs, Math.round((origTimeMs + deltaMs) / 10) * 10),
      );
      const updated = updateKeyframeInClip(currentClip, track.id, kf.id, { timeMs: nextTime });
      onUpdateClip(updated, 'Move keyframe');
      onSeek(nextTime);
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const handleMasterKeyframePointerDown = (
    event: JSX.TargetedPointerEvent<HTMLButtonElement>,
    targetNodeId: string,
    timeMs: number,
  ) => {
    event.stopPropagation();
    setSelection({ kind: 'layer', targetNodeId, timeMs });
    onSeek(timeMs);

    const startClip = activeClipRef.current;
    if (!startClip) return;
    const laneEl = (event.currentTarget as HTMLElement).parentElement;
    if (!laneEl) return;
    const rect = laneEl.getBoundingClientRect();
    const startX = event.clientX;
    let currentTimeMs = timeMs;

    const handleMove = (moveEvent: PointerEvent) => {
      const currentClip = activeClipRef.current;
      if (!currentClip || rect.width <= 0) return;
      const dx = moveEvent.clientX - startX;
      if (Math.abs(dx) < 3) return;
      const deltaMs = (dx / rect.width) * currentClip.durationMs;
      const nextTime = Math.max(
        0,
        Math.min(currentClip.durationMs, Math.round((timeMs + deltaMs) / 10) * 10),
      );
      if (nextTime === currentTimeMs) return;
      const updated = moveLayerKeyframesInClip(currentClip, targetNodeId, currentTimeMs, nextTime);
      currentTimeMs = nextTime;
      onUpdateClip(updated, 'Move layer keyframe pose');
      setSelection({ kind: 'layer', targetNodeId, timeMs: nextTime });
      onSeek(nextTime);
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const handlePathShapeKeyframePointerDown = (
    event: JSX.TargetedPointerEvent<HTMLButtonElement>,
    binding: MotionPathBinding,
    pkf: MotionPathShapeKeyframe,
  ) => {
    event.stopPropagation();
    setSelection({ kind: 'path-shape', targetNodeId: binding.targetNodeId, keyframeId: pkf.id });
    onSeek(pkf.timeMs);

    const startClip = activeClipRef.current;
    if (!startClip) return;
    const laneEl = (event.currentTarget as HTMLElement).parentElement;
    if (!laneEl) return;
    const rect = laneEl.getBoundingClientRect();
    const startX = event.clientX;
    const origTimeMs = pkf.timeMs;

    const handleMove = (moveEvent: PointerEvent) => {
      const currentClip = activeClipRef.current;
      if (!currentClip || rect.width <= 0) return;
      const dx = moveEvent.clientX - startX;
      if (Math.abs(dx) < 3) return;
      const deltaMs = (dx / rect.width) * currentClip.durationMs;
      const nextTime = Math.max(
        0,
        Math.min(currentClip.durationMs, Math.round((origTimeMs + deltaMs) / 10) * 10),
      );
      const currentBinding = currentClip.motionPaths?.find((mp) => mp.targetNodeId === binding.targetNodeId);
      if (!currentBinding) return;
      const nextBinding = updateMotionPathShapeKeyframe(
        currentBinding,
        pkf.id,
        { timeMs: nextTime },
        currentClip.durationMs,
      );
      const updated = upsertMotionPathInClip(currentClip, nextBinding, { ensureProgressTrack: false });
      onUpdateClip(updated, 'Move Motion Path shape keyframe', `move-path-shape-kf:${pkf.id}`);
      onSeek(nextTime);
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
  };

  const handleQuickKeyframePathShape = (binding: MotionPathBinding, atTimeMs = playheadMs) => {
    if (!activeClip) return;
    const evaluated = evaluateMotionPathBindingAtTime(binding, atTimeMs, evaluateEasing);
    const { binding: nextBinding, keyframeId } = upsertMotionPathShapeKeyframe(
      binding,
      atTimeMs,
      evaluated.points,
      'ease-in-out',
      evaluateEasing,
    );
    const nextClip = upsertMotionPathInClip(activeClip, nextBinding, { ensureProgressTrack: false });
    onUpdateClip(nextClip, `Insert Motion Path shape keyframe at ${Math.round(atTimeMs)}ms`);
    setSelection({ kind: 'path-shape', targetNodeId: binding.targetNodeId, keyframeId });
  };

  const handleClearPathShapeKeyframes = (binding: MotionPathBinding) => {
    if (!activeClip) return;
    const nextBinding: MotionPathBinding = { ...binding };
    delete nextBinding.pathKeyframes;
    const nextClip = upsertMotionPathInClip(activeClip, nextBinding, { ensureProgressTrack: false });
    if (selection?.kind === 'path-shape' && selection.targetNodeId === binding.targetNodeId) {
      setSelection(null);
    }
    onUpdateClip(nextClip, 'Clear Motion Path shape keyframes');
  };

  const handlePathShapeLaneDoubleClick = (
    event: JSX.TargetedMouseEvent<HTMLDivElement>,
    binding: MotionPathBinding,
  ) => {
    const laneTrackEl = event.currentTarget.querySelector<HTMLElement>('.mt-lane-track');
    const clickedMs = computeTimeForElement(event.clientX, event.currentTarget, laneTrackEl);
    handleQuickKeyframePathShape(binding, clickedMs);
    onSeek(clickedMs);
  };

  const handleOpenTrackLaneContextMenu = (menu: MotionTimelineContextMenuState) => {
    if (menu.target.kind === 'master-keyframe') {
      setSelection({
        kind: 'layer',
        targetNodeId: menu.target.targetNodeId,
        timeMs: menu.target.timeMs,
      });
    } else if (menu.target.kind === 'keyframe') {
      setSelection({
        kind: 'track',
        trackId: menu.target.track.id,
        keyframeId: menu.target.keyframe.id,
      });
    } else if (menu.target.kind === 'path-shape-keyframe') {
      setSelection({
        kind: 'path-shape',
        targetNodeId: menu.target.binding.targetNodeId,
        keyframeId: menu.target.keyframe.id,
      });
    }
    setContextMenu(menu);
  };

  const handleLaneDoubleClick = (
    event: JSX.TargetedMouseEvent<HTMLDivElement>,
    track: AnimationTrack,
  ) => {
    if (!activeClip) return;
    const laneTrackEl = event.currentTarget.querySelector<HTMLElement>('.mt-lane-track');
    const clickedMs = computeTimeForElement(event.clientX, event.currentTarget, laneTrackEl);
    const node = nodeById.get(track.targetNodeId);
    const evaluated = evaluateTrackAtTime(track, clickedMs)
      ?? (node ? getDefaultNodePropertyValue(node, track.property) : 0);
    const added = upsertKeyframeInClip(activeClip, track.id, clickedMs, evaluated, 'ease-out');
    onUpdateClip(added.clip, `Insert ${track.property} keyframe`);
    setSelection({ kind: 'track', trackId: track.id, keyframeId: added.keyframeId });
    onSeek(clickedMs);
  };

  const handleMasterLaneDoubleClick = (
    event: JSX.TargetedMouseEvent<HTMLDivElement>,
    targetNodeId: string,
  ) => {
    if (!activeClip) return;
    const node = nodeById.get(targetNodeId);
    if (!node) return;
    const laneTrackEl = event.currentTarget.querySelector<HTMLElement>('.mt-lane-track');
    const clickedMs = computeTimeForElement(event.clientX, event.currentTarget, laneTrackEl);
    const group = groupedLayers.find((g) => g.targetNodeId === targetNodeId);
    let nextClip = activeClip;
    if (group && group.tracks.length > 0) {
      for (const track of group.tracks) {
        const evaluated = evaluateTrackAtTime(track, clickedMs)
          ?? getDefaultNodePropertyValue(node, track.property);
        nextClip = upsertKeyframeInClip(nextClip, track.id, clickedMs, evaluated, 'ease-out').clip;
      }
    } else {
      nextClip = captureNodeKeyframeSnapshot(activeClip, node, clickedMs, {
        baselineNode: node,
        easing: 'ease-out',
      }).clip;
    }
    onUpdateClip(nextClip, `Insert full keyframe for ${node.name}`);
    setSelection({ kind: 'layer', targetNodeId, timeMs: clickedMs });
    onSeek(clickedMs);
  };

  const handleQuickKeyframeLayer = (targetNodeId: string) => {
    if (!activeClip) return;
    const node = nodeById.get(targetNodeId);
    if (!node) return;
    const group = groupedLayers.find((g) => g.targetNodeId === targetNodeId);
    let nextClip = activeClip;
    if (group && group.tracks.length > 0) {
      for (const track of group.tracks) {
        const val = evaluateTrackAtTime(track, playheadMs)
          ?? getDefaultNodePropertyValue(node, track.property);
        nextClip = upsertKeyframeInClip(nextClip, track.id, playheadMs, val, 'ease-out').clip;
      }
    } else {
      nextClip = captureNodeKeyframeSnapshot(activeClip, node, playheadMs, {
        baselineNode: node,
        easing: 'ease-out',
      }).clip;
    }
    onUpdateClip(nextClip, `Insert full keyframe for ${node.name}`);
    setSelection({ kind: 'layer', targetNodeId, timeMs: playheadMs });
  };

  const handleRemoveLayerTracks = (targetNodeId: string) => {
    if (!activeClip) return;
    const node = nodeById.get(targetNodeId);
    const nextClip = removeLayerTracksFromClip(activeClip, targetNodeId);
    if (selection?.kind === 'layer' && selection.targetNodeId === targetNodeId) {
      setSelection(null);
    }
    onUpdateClip(nextClip, `Remove all tracks for ${node?.name ?? targetNodeId}`);
  };

  const handleAddTrack = () => {
    if (!activeClip) return;
    const node: DesignNode | undefined = nodeById.get(newTrackNodeId);
    if (!node) return;
    const { clip: nextClip, trackId } = addTrackToClip(activeClip, node, newTrackProperty);
    if (nextClip !== activeClip) {
      onUpdateClip(nextClip, `Add ${newTrackProperty} track for ${node.name}`);
      const expandKey = `${activeClip.id}:${node.id}`;
      setExpandedOverrides((prev) => ({ ...prev, [expandKey]: true }));
      const addedTrack = nextClip.tracks.find((t) => t.id === trackId);
      if (addedTrack && addedTrack.keyframes[0]) {
        setSelection({ kind: 'track', trackId: addedTrack.id, keyframeId: addedTrack.keyframes[0].id });
      }
    }
  };

  const handleQuickKeyframeTrack = (track: AnimationTrack) => {
    if (!activeClip) return;
    const node = nodeById.get(track.targetNodeId);
    const value = evaluateTrackAtTime(track, playheadMs)
      ?? (node ? getDefaultNodePropertyValue(node, track.property) : 0);
    const added = upsertKeyframeInClip(activeClip, track.id, playheadMs, value, 'ease-out');
    onUpdateClip(added.clip, `Insert ${track.property} keyframe`);
    setSelection({ kind: 'track', trackId: track.id, keyframeId: added.keyframeId });
  };

  const handleRemoveTrack = (track: AnimationTrack) => {
    if (!activeClip) return;
    const nextClip = removeTrackFromClip(activeClip, track.id);
    if (selection?.kind === 'track' && selection.trackId === track.id) setSelection(null);
    onUpdateClip(nextClip, `Remove ${track.property} track`);
  };

  const handleDurationChange = (raw: string) => {
    if (!activeClip) return;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 100) return;
    const clamped = Math.min(60_000, Math.max(100, parsed));
    onUpdateClip(updateClipSettings(activeClip, { durationMs: clamped }), 'Update clip duration');
  };

  const handleToggleLoop = () => {
    if (!activeClip) return;
    onUpdateClip(updateClipSettings(activeClip, { loop: !activeClip.loop }), 'Toggle clip loop');
  };

  const handleToggleAutoplay = () => {
    if (!activeClip) return;
    onUpdateClip(updateClipSettings(activeClip, { autoplay: !activeClip.autoplay }), 'Toggle clip autoplay');
  };

  const handleInspectorPatch = (
    patch: Partial<Pick<AnimationKeyframe, 'timeMs' | 'value' | 'easing'>>,
    coalesceKey?: string,
  ) => {
    if (!activeClip || !activeTrackSelection) return;
    const nextClip = updateKeyframeInClip(
      activeClip,
      activeTrackSelection.track.id,
      activeTrackSelection.keyframe.id,
      patch,
    );
    onUpdateClip(nextClip, 'Update keyframe', coalesceKey);
    if (patch.timeMs !== undefined) {
      onSeek(patch.timeMs);
    }
  };

  const handleGraphEasingChange = (nextEasing: AnimationEasing, coalesceKey?: string) => {
    if (!activeClip) return;
    if (activeTrackSelection) {
      handleInspectorPatch(
        { easing: nextEasing },
        coalesceKey ? `easing:${activeTrackSelection.keyframe.id}:${coalesceKey}` : undefined,
      );
      return;
    }
    if (activePathShapeSelection) {
      const nextBinding = updateMotionPathShapeKeyframe(
        activePathShapeSelection.binding,
        activePathShapeSelection.keyframe.id,
        { easing: nextEasing },
        activeClip.durationMs,
      );
      const nextClip = upsertMotionPathInClip(activeClip, nextBinding, { ensureProgressTrack: false });
      onUpdateClip(
        nextClip,
        'Update Motion Path shape keyframe easing',
        coalesceKey ? `easing-path-shape:${activePathShapeSelection.keyframe.id}:${coalesceKey}` : undefined,
      );
      return;
    }
    if (activeLayerSelection) {
      const nextClip = updateLayerKeyframesEasingInClip(
        activeClip,
        activeLayerSelection.targetNodeId,
        activeLayerSelection.timeMs,
        nextEasing,
      );
      onUpdateClip(
        nextClip,
        'Update layer keyframe easing',
        coalesceKey ? `easing-layer:${activeLayerSelection.targetNodeId}:${activeLayerSelection.timeMs}:${coalesceKey}` : undefined,
      );
    }
  };

  const handleDeleteSelectedKeyframe = () => {
    if (!activeClip) return;
    if (activeTrackSelection) {
      const nextClip = deleteKeyframeFromClip(
        activeClip,
        activeTrackSelection.track.id,
        activeTrackSelection.keyframe.id,
      );
      setSelection(null);
      onUpdateClip(nextClip, 'Delete keyframe');
      return;
    }
    if (activePathShapeSelection) {
      const nextBinding = removeMotionPathShapeKeyframe(
        activePathShapeSelection.binding,
        activePathShapeSelection.keyframe.id,
      );
      const nextClip = upsertMotionPathInClip(activeClip, nextBinding, { ensureProgressTrack: false });
      setSelection(null);
      onUpdateClip(nextClip, 'Delete Motion Path shape keyframe');
      return;
    }
    if (activeLayerSelection) {
      const nextClip = deleteLayerKeyframesAtTimeInClip(
        activeClip,
        activeLayerSelection.targetNodeId,
        activeLayerSelection.timeMs,
      );
      setSelection(null);
      onUpdateClip(nextClip, 'Delete layer keyframe pose');
    }
  };

  const buildMotionContextEntries = (): StudioContextMenuEntry[] => {
    if (!contextMenu) return [];
    const { target } = contextMenu;
    const presetEasings: readonly { id: AnimationEasing; label: string }[] = [
      { id: 'linear', label: 'Linear' },
      { id: 'ease-in', label: 'Ease In' },
      { id: 'ease-out', label: 'Ease Out' },
      { id: 'ease-in-out', label: 'Ease In-Out' },
    ];

    if (target.kind === 'keyframe' && activeClip) {
      const layerName = nodeById.get(target.track.targetNodeId)?.name ?? 'Layer';
      const propLabel = ANIMATABLE_PROPERTY_META[target.track.property].label;
      return [
        { kind: 'header', id: 'hdr-kf', label: `${layerName} · ${propLabel}`, meta: `${target.keyframe.timeMs}ms` },
        {
          kind: 'item',
          id: 'kf-graph',
          label: 'Open Easing Graph Editor',
          onSelect: () => {
            setSelection({ kind: 'track', trackId: target.track.id, keyframeId: target.keyframe.id });
            setGraphEditorOpen(true);
          },
        },
        { kind: 'divider', id: 'div-kf-ease' },
        { kind: 'header', id: 'hdr-kf-ease', label: 'Easing Curve' },
        ...presetEasings.map((item) => ({
          kind: 'item' as const,
          id: `kf-ease-${String(item.id)}`,
          label: item.label,
          active: target.keyframe.easing === item.id,
          onSelect: () => {
            const nextClip = updateKeyframeInClip(activeClip, target.track.id, target.keyframe.id, { easing: item.id });
            onUpdateClip(nextClip, 'Update keyframe easing');
          },
        })),
        { kind: 'divider', id: 'div-kf-del' },
        {
          kind: 'item',
          id: 'kf-del',
          label: 'Delete Keyframe',
          shortcut: ['Delete'],
          tone: 'danger',
          onSelect: () => {
            const nextClip = deleteKeyframeFromClip(activeClip, target.track.id, target.keyframe.id);
            setSelection(null);
            onUpdateClip(nextClip, 'Delete keyframe');
          },
        },
      ];
    }

    if (target.kind === 'master-keyframe' && activeClip) {
      const layerName = nodeById.get(target.targetNodeId)?.name ?? 'Layer';
      return [
        { kind: 'header', id: 'hdr-mkf', label: `${layerName} · Pose`, meta: `${target.timeMs}ms` },
        {
          kind: 'item',
          id: 'mkf-graph',
          label: 'Open Easing Graph Editor',
          onSelect: () => {
            setSelection({ kind: 'layer', targetNodeId: target.targetNodeId, timeMs: target.timeMs });
            setGraphEditorOpen(true);
          },
        },
        { kind: 'divider', id: 'div-mkf-ease' },
        { kind: 'header', id: 'hdr-mkf-ease', label: 'Pose Easing' },
        ...presetEasings.map((item) => ({
          kind: 'item' as const,
          id: `mkf-ease-${String(item.id)}`,
          label: item.label,
          onSelect: () => {
            const nextClip = updateLayerKeyframesEasingInClip(activeClip, target.targetNodeId, target.timeMs, item.id);
            onUpdateClip(nextClip, 'Update layer pose easing');
          },
        })),
        { kind: 'divider', id: 'div-mkf-del' },
        {
          kind: 'item',
          id: 'mkf-del',
          label: 'Delete Layer Pose',
          shortcut: ['Delete'],
          tone: 'danger',
          onSelect: () => {
            const nextClip = deleteLayerKeyframesAtTimeInClip(activeClip, target.targetNodeId, target.timeMs);
            setSelection(null);
            onUpdateClip(nextClip, 'Delete layer keyframe pose');
          },
        },
      ];
    }

    if (target.kind === 'path-shape-keyframe' && activeClip) {
      const layerName = nodeById.get(target.binding.targetNodeId)?.name ?? 'Layer';
      const currentEasing = target.keyframe.easing ?? 'ease-in-out';
      return [
        { kind: 'header', id: 'hdr-pskf', label: `${layerName} · Path Shape`, meta: `${target.keyframe.timeMs}ms` },
        {
          kind: 'item',
          id: 'pskf-graph',
          label: 'Open Easing Graph Editor',
          onSelect: () => {
            setSelection({
              kind: 'path-shape',
              targetNodeId: target.binding.targetNodeId,
              keyframeId: target.keyframe.id,
            });
            setGraphEditorOpen(true);
          },
        },
        { kind: 'divider', id: 'div-pskf-ease' },
        { kind: 'header', id: 'hdr-pskf-ease', label: 'Easing Curve' },
        ...presetEasings.map((item) => ({
          kind: 'item' as const,
          id: `pskf-ease-${String(item.id)}`,
          label: item.label,
          active: currentEasing === item.id,
          onSelect: () => {
            const nextBinding = updateMotionPathShapeKeyframe(
              target.binding,
              target.keyframe.id,
              { easing: item.id },
              activeClip.durationMs,
            );
            onUpdateClip(
              upsertMotionPathInClip(activeClip, nextBinding, { ensureProgressTrack: false }),
              'Update Motion Path shape keyframe easing',
            );
          },
        })),
        { kind: 'divider', id: 'div-pskf-del' },
        {
          kind: 'item',
          id: 'pskf-del',
          label: 'Delete Path Shape Key',
          shortcut: ['Delete'],
          tone: 'danger',
          onSelect: () => {
            const nextBinding = removeMotionPathShapeKeyframe(target.binding, target.keyframe.id);
            setSelection(null);
            onUpdateClip(
              upsertMotionPathInClip(activeClip, nextBinding, { ensureProgressTrack: false }),
              'Delete Motion Path shape keyframe',
            );
          },
        },
      ];
    }

    if (target.kind === 'track') {
      const layerName = nodeById.get(target.track.targetNodeId)?.name ?? 'Layer';
      const propLabel = ANIMATABLE_PROPERTY_META[target.track.property].label;
      return [
        { kind: 'header', id: 'hdr-trk', label: `${layerName} · ${propLabel}` },
        {
          kind: 'item',
          id: 'trk-kf',
          label: `Add Keyframe at ${formatSeconds(playheadMs)}`,
          onSelect: () => handleQuickKeyframeTrack(target.track),
        },
        {
          kind: 'item',
          id: 'trk-sel',
          label: 'Select Layer on Canvas',
          onSelect: () => onSelectCanvasNode(target.track.targetNodeId),
        },
        { kind: 'divider', id: 'div-trk-del' },
        {
          kind: 'item',
          id: 'trk-del',
          label: `Remove ${propLabel} Track`,
          tone: 'danger',
          onSelect: () => handleRemoveTrack(target.track),
        },
      ];
    }

    if (target.kind === 'layer') {
      const targetNode = nodeById.get(target.targetNodeId);
      const isPath = targetNode?.type === 'path';
      const layerMp = activeClip?.motionPaths?.find(
        (mp) => mp.targetNodeId === target.targetNodeId && mp.points.length >= 2,
      );
      return [
        { kind: 'header', id: 'hdr-lyr', label: targetNode?.name ?? 'Layer Track' },
        {
          kind: 'item',
          id: 'lyr-kf',
          label: `Keyframe All Properties at ${formatSeconds(playheadMs)}`,
          shortcut: ['K'],
          onSelect: () => handleQuickKeyframeLayer(target.targetNodeId),
        },
        ...(layerMp && activeClip
          ? [
              {
                kind: 'item' as const,
                id: 'lyr-path-shape-key',
                label: `Capture Path Shape Key at ${formatSeconds(playheadMs)}`,
                onSelect: () => {
                  const evaluated = evaluateMotionPathBindingAtTime(layerMp, playheadMs, evaluateEasing);
                  const { binding: nextBinding, keyframeId } = upsertMotionPathShapeKeyframe(
                    layerMp,
                    playheadMs,
                    evaluated.points,
                    'ease-in-out',
                    evaluateEasing,
                  );
                  const nextClip = upsertMotionPathInClip(activeClip, nextBinding, {
                    ensureProgressTrack: true,
                  });
                  onUpdateClip(nextClip, `Capture Motion Path shape key at ${Math.round(playheadMs)}ms`);
                  setExpandedOverrides((prev) => ({
                    ...prev,
                    [`${activeClip.id}:${target.targetNodeId}`]: true,
                  }));
                  setSelection({
                    kind: 'path-shape',
                    targetNodeId: target.targetNodeId,
                    keyframeId,
                  });
                },
              },
            ]
          : []),
        ...(isPath && onKeyframePathMorph
          ? [
              {
                kind: 'item' as const,
                id: 'lyr-morph',
                label: 'Keyframe Shape Points & Curves',
                onSelect: () => {
                  onSelectCanvasNode(target.targetNodeId);
                  onKeyframePathMorph();
                },
              },
            ]
          : []),
        {
          kind: 'item',
          id: 'lyr-sel',
          label: 'Select Layer on Canvas',
          onSelect: () => onSelectCanvasNode(target.targetNodeId),
        },
        { kind: 'divider', id: 'div-lyr-del' },
        {
          kind: 'item',
          id: 'lyr-del',
          label: 'Remove All Tracks for Layer',
          tone: 'danger',
          onSelect: () => handleRemoveLayerTracks(target.targetNodeId),
        },
      ];
    }

    // Stage / ruler context menu
    return [
      { kind: 'header', id: 'hdr-stage', label: 'Motion Timeline', meta: formatSeconds(playheadMs) },
      {
        kind: 'item',
        id: 'stg-play',
        label: isPlaying ? 'Pause Playback' : 'Play Animation',
        shortcut: ['Space'],
        disabled: !activeClip,
        onSelect: onTogglePlay,
      },
      {
        kind: 'item',
        id: 'stg-home',
        label: 'Jump to Start (0.00s)',
        shortcut: ['Home'],
        disabled: !activeClip,
        onSelect: () => onSeek(0),
      },
      {
        kind: 'item',
        id: 'stg-loop',
        label: 'Loop Playback',
        active: Boolean(activeClip?.loop),
        disabled: !activeClip,
        onSelect: handleToggleLoop,
      },
      {
        kind: 'item',
        id: 'stg-autokey',
        label: 'Auto-Key Recording',
        active: autoKeyEnabled,
        onSelect: onToggleAutoKey,
      },
      { kind: 'divider', id: 'div-stg' },
      {
        kind: 'item',
        id: 'stg-kf',
        label: 'Keyframe Selected Layer',
        shortcut: ['K'],
        disabled: selectedNodeIds.length === 0,
        onSelect: onKeyframeSelected,
      },
      ...(onKeyframePathMorph
        ? [
            {
              kind: 'item' as const,
              id: 'stg-morph',
              label: 'Enable / Add Shape Morph Keyframe',
              disabled: !selectedMorphInfo.supported,
              onSelect: onKeyframePathMorph,
            },
          ]
        : []),
      {
        kind: 'item',
        id: 'stg-new',
        label: 'Create New Clip',
        onSelect: onCreateClip,
      },
    ];
  };

  const handleDockKeyDown = (event: JSX.TargetedKeyboardEvent<HTMLElement>) => {
    if (event.defaultPrevented) return;
    const target = event.target as HTMLElement | null;
    if (target?.matches('input, textarea, select')) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.code === 'Space' && activeClip) {
      event.preventDefault();
      onTogglePlay();
    } else if (event.key === 'Home' && activeClip) {
      event.preventDefault();
      onSeek(0);
    } else if (event.key === 'ArrowRight' && activeClip) {
      event.preventDefault();
      onSeek(Math.min(durationMs, playheadMs + (event.shiftKey ? 200 : 50)));
    } else if (event.key === 'ArrowLeft' && activeClip) {
      event.preventDefault();
      onSeek(Math.max(0, playheadMs - (event.shiftKey ? 200 : 50)));
    } else if (event.key.toLowerCase() === 'k' && selectedNodeIds.length > 0) {
      event.preventDefault();
      onKeyframeSelected();
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && (activeTrackSelection || activeLayerSelection)) {
      event.preventDefault();
      handleDeleteSelectedKeyframe();
    }
  };

  const handleDockContextMenu = (event: JSX.TargetedMouseEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null;
    if (target?.matches('input, textarea, select')) return;
    if (event.defaultPrevented) return;
    event.preventDefault();
    setContextMenu({ x: event.clientX, y: event.clientY, target: { kind: 'stage' } });
  };

  const handleRulerContextMenu = (event: JSX.TargetedMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setContextMenu({ x: event.clientX, y: event.clientY, target: { kind: 'stage' } });
  };

  const handleRulerKeyDown = (event: JSX.TargetedKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      event.stopPropagation();
      onSeek(Math.min(durationMs, playheadMs + (event.shiftKey ? 100 : 20)));
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      event.stopPropagation();
      onSeek(Math.max(0, playheadMs - (event.shiftKey ? 100 : 20)));
    } else if (event.key === 'Home') {
      event.preventDefault();
      event.stopPropagation();
      onSeek(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      event.stopPropagation();
      onSeek(durationMs);
    } else if (event.key === ' ') {
      event.preventDefault();
      event.stopPropagation();
      onTogglePlay();
    }
  };

  const hasPathStudioContent = Boolean(
    activeClip &&
      ((activeClip.motionPaths && activeClip.motionPaths.length > 0) ||
        activeClip.tracks.some(
          (t) =>
            t.property === 'pathMorph' ||
            t.property === 'trimStart' ||
            t.property === 'trimEnd' ||
            t.property === 'trimOffset',
        )),
  );

  const buildInspectorState = (): MotionTimelineInspectorState => {
    if (activeTrackSelection) {
      const meta = ANIMATABLE_PROPERTY_META[activeTrackSelection.track.property];
      let morphInspectorProps: MotionTimelineMorphInspectorProps | null = null;

      if (meta.kind === 'morph') {
        const rawVal = typeof activeTrackSelection.keyframe.value === 'string'
          ? activeTrackSelection.keyframe.value
          : '';
        const snap = rawVal ? parsePathMorphSnapshot(rawVal) : null;
        const targetNode = nodeById.get(activeTrackSelection.track.targetNodeId);
        const targetSupport = checkNodeMorphSupport(targetNode);
        const matchMode = snap?.morph?.matchMode ?? 'auto';
        const isReversed = Boolean(snap?.morph?.reverse);
        const startOffset = snap?.morph?.startOffset ?? 0;

        const applyMorphOptionPatch = (patch: {
          matchMode?: 'auto' | 'index';
          reverse?: boolean;
          startOffset?: number;
        }) => {
          if (!rawVal) return;
          const updated = updateMorphSnapshotOptions(rawVal, patch);
          if (updated) {
            handleInspectorPatch({ value: updated });
          }
        };

        morphInspectorProps = {
          summaryLabel: snap ? `${snap.label ?? 'Shape'} · ${snap.points.length} pts` : 'Shape Morph',
          canImportFromComponent: Boolean(onImportMorphFromComponent),
          componentMorphOptions,
          canEditPoints: Boolean(onEditMorphPoints && targetNode),
          canRecapture: Boolean(targetNode && targetSupport.supported),
          matchMode,
          isReversed,
          startOffset,
          onSelectMorphChoice: (rawChoice) => {
            if (rawChoice.startsWith('component:')) {
              const componentId = rawChoice.slice('component:'.length);
              const component = componentById.get(componentId);
              if (component && onImportMorphFromComponent) {
                onImportMorphFromComponent(component, {
                  targetNodeId: activeTrackSelection.track.targetNodeId,
                  atTimeMs: activeTrackSelection.keyframe.timeMs,
                });
              }
              return;
            }
            const preset = rawChoice as MorphShapePresetId;
            const w = targetNode?.width ?? snap?.w ?? 120;
            const h = targetNode?.height ?? snap?.h ?? 120;
            const nextSnap = createMorphPresetSnapshot(preset, w, h, snap?.morph);
            handleInspectorPatch({ value: nextSnap });
          },
          onEditPoints: onEditMorphPoints && targetNode ? () => onEditMorphPoints(targetNode.id) : undefined,
          onRecapture:
            targetNode && targetSupport.supported
              ? () => {
                  const freshValue = extractMorphSnapshotFromNode(targetNode);
                  if (freshValue) {
                    handleInspectorPatch({ value: freshValue });
                  }
                }
              : undefined,
          onToggleMatchMode: () =>
            applyMorphOptionPatch({ matchMode: matchMode === 'auto' ? 'index' : 'auto' }),
          onToggleReverse: () => applyMorphOptionPatch({ reverse: !isReversed }),
          onShiftStartPrev: () => applyMorphOptionPatch({ startOffset: startOffset - 1 }),
          onShiftStartNext: () => applyMorphOptionPatch({ startOffset: startOffset + 1 }),
        };
      }

      return {
        kind: 'track',
        targetName: nodeById.get(activeTrackSelection.track.targetNodeId)?.name ?? 'Layer',
        propertyLabel: meta.label,
        propertyKind: meta.kind,
        propertyMeta: {
          step: meta.step,
          min: meta.min,
          max: meta.max,
          unit: meta.unit,
        },
        keyframeTimeMs: activeTrackSelection.keyframe.timeMs,
        keyframeValue: activeTrackSelection.keyframe.value,
        keyframeEasing: activeTrackSelection.keyframe.easing,
        morphInspectorProps,
        onTimeChange: (val) => handleInspectorPatch({ timeMs: val }),
        onColorInput: (val) => handleInspectorPatch({ value: val }),
        onColorTextChange: (val) => handleInspectorPatch({ value: val }),
        onNumberValueChange: (val) => handleInspectorPatch({ value: val }),
      };
    }

    if (activeLayerSelection && activeClip) {
      return {
        kind: 'layer',
        targetName: nodeById.get(activeLayerSelection.targetNodeId)?.name ?? 'Layer',
        trackCount: activeLayerSelection.trackCount,
        timeMs: activeLayerSelection.timeMs,
        easing: activeLayerSelection.easing,
        onTimeChange: (val) => {
          const nextClip = moveLayerKeyframesInClip(
            activeClip,
            activeLayerSelection.targetNodeId,
            activeLayerSelection.timeMs,
            val,
          );
          onUpdateClip(nextClip, 'Re-time layer keyframe pose');
          setSelection({ kind: 'layer', targetNodeId: activeLayerSelection.targetNodeId, timeMs: val });
          onSeek(val);
        },
      };
    }

    if (activePathShapeSelection && activeClip) {
      return {
        kind: 'path-shape',
        targetName: nodeById.get(activePathShapeSelection.binding.targetNodeId)?.name ?? 'Layer',
        pointCount: activePathShapeSelection.keyframe.points.length,
        timeMs: activePathShapeSelection.keyframe.timeMs,
        easing: activePathShapeSelection.keyframe.easing ?? 'ease-in-out',
        onTimeChange: (val) => {
          const nextBinding = updateMotionPathShapeKeyframe(
            activePathShapeSelection.binding,
            activePathShapeSelection.keyframe.id,
            { timeMs: val },
            durationMs,
          );
          onUpdateClip(
            upsertMotionPathInClip(activeClip, nextBinding, { ensureProgressTrack: false }),
            'Re-time Motion Path shape keyframe',
          );
          onSeek(Math.max(0, Math.min(durationMs, val)));
        },
      };
    }

    return { kind: 'empty' };
  };

  const graphEditorProps: MotionGraphEditorProps | null =
    graphEditorOpen && activeClip && (activeTrackSelection || activeLayerSelection || activePathShapeSelection)
      ? {
          value: activeTrackSelection
            ? activeTrackSelection.keyframe.easing
            : activePathShapeSelection
              ? (activePathShapeSelection.keyframe.easing ?? 'ease-in-out')
              : (activeLayerSelection?.easing ?? 'ease-out'),
          title: activeTrackSelection
            ? `${nodeById.get(activeTrackSelection.track.targetNodeId)?.name ?? 'Layer'} · ${ANIMATABLE_PROPERTY_META[activeTrackSelection.track.property].label}`
            : activePathShapeSelection
              ? `${nodeById.get(activePathShapeSelection.binding.targetNodeId)?.name ?? 'Layer'} · Path Shape @ ${activePathShapeSelection.keyframe.timeMs}ms`
              : `${nodeById.get(activeLayerSelection?.targetNodeId ?? '')?.name ?? 'Layer'} · Pose @ ${activeLayerSelection?.timeMs ?? 0}ms`,
          customEasings,
          track: activeTrackSelection?.track,
          selectedKeyframeId: activeTrackSelection?.keyframe.id,
          clipDurationMs: activeClip.durationMs,
          playheadMs,
          propertyUnit: activeTrackSelection
            ? ANIMATABLE_PROPERTY_META[activeTrackSelection.track.property]?.unit
            : undefined,
          initialGraphView: graphEditorView,
          onChange: handleGraphEasingChange,
          onUpdateTrack: (nextTrack, description, coalesceKey) => {
            const nextClip: AnimationClip = {
              ...activeClip,
              tracks: activeClip.tracks.map((tr) => (tr.id === nextTrack.id ? nextTrack : tr)),
              updatedAt: new Date().toISOString(),
            };
            onUpdateClip(nextClip, description ?? 'Edit track in Graph Editor', coalesceKey);
          },
          onSelectKeyframe: (kfId) => {
            if (activeTrackSelection) {
              setSelection({
                kind: 'track',
                trackId: activeTrackSelection.track.id,
                keyframeId: kfId,
              });
            }
          },
          onUpdateCustomEasings: (next, desc) => onUpdateCustomEasings?.(next, desc),
          onClose: () => {
            setGraphEditorOpen(false);
            setGraphEditorView('easing');
          },
        }
      : null;

  if (stateMachine && timelineMode === 'state-machine') {
    return (
      <section
        class="motion-timeline-dock is-state-machine-mode"
        aria-label="Animation State Machine Studio"
        data-testid="motion-timeline"
      >
        <StateMachinePanel
          workspaceScope={workspaceScope}
          pageClips={pageClips}
          rigs={boneTimeline?.rigs ?? []}
          controller={stateMachine}
          modeSwitcher={{
            activeMode: 'state-machine',
            onChangeMode: handleChangeTimelineMode,
            rigCount: boneRigCount,
            stateMachineCount,
            hasStateMachine: true,
          }}
          onBeforeStartLivePlay={() => {
            if (isPlaying) {
              onTogglePlay();
            }
          }}
          onFocusStudio={onFocusStudio}
          onClose={onClose}
        />
      </section>
    );
  }

  if (boneTimeline && timelineMode === 'bones') {
    return (
      <section
        class="motion-timeline-dock is-bone-mode"
        aria-label="Bone Animation Timeline"
        data-testid="motion-timeline"
      >
        <BoneAnimationTimeline
          workspaceScope={workspaceScope}
          rigs={boneTimeline.rigs}
          selectedRigId={boneTimeline.selectedRigId}
          selectedBoneId={boneTimeline.selectedBoneId}
          activePosesByRigId={boneTimeline.activePosesByRigId}
          pageClips={pageClips}
          activeClip={activeClip}
          playheadMs={playheadMs}
          isPlaying={isPlaying}
          previewActive={previewActive}
          onSelectRigAndBone={boneTimeline.onSelectRigAndBone}
          onCreateNewRig={boneTimeline.onCreateNewRig}
          onSelectClip={onSelectClip}
          onCreateClip={onCreateClip}
          onDeleteClip={onDeleteClip}
          onUpdateClip={onUpdateClip}
          onCommitEdit={boneTimeline.onCommitEdit}
          onRecordBoneKeyframe={boneTimeline.onRecordBoneKeyframe}
          onRecordRigKeyframe={boneTimeline.onRecordRigKeyframe}
          onTogglePlay={onTogglePlay}
          onStop={onStop}
          onGoToStart={boneTimeline.onGoToStart}
          onSeek={onSeek}
          onFocusStudio={onFocusStudio}
          onClose={onClose}
          modeSwitcher={{
            activeMode: 'bones',
            onChangeMode: handleChangeTimelineMode,
            rigCount: boneRigCount,
            stateMachineCount,
            hasStateMachine: Boolean(stateMachine),
          }}
        />
      </section>
    );
  }

  return (
    <MotionTimelineView
      dock={{
        pathStudioOpen,
        onKeyDown: handleDockKeyDown,
        onFocusStudio,
        onContextMenu: handleDockContextMenu,
      }}
      header={{
        workspaceScope,
        activePageName: activePage.name,
        modeSwitcher: boneTimeline || stateMachine
          ? {
              activeMode: 'motion',
              onChangeMode: handleChangeTimelineMode,
              rigCount: boneRigCount,
              stateMachineCount,
              hasStateMachine: Boolean(stateMachine),
            }
          : undefined,
        pageClips,
        activeClip,
        presetsAnchorRef,
        presetsMenuRef,
        presetsOpen,
        presetsCoords,
        autoKeyEnabled,
        isPlaying,
        formattedPlayhead: formatSeconds(playheadMs),
        formattedDuration: formatSeconds(durationMs),
        pathStudioOpen,
        hasPathStudioContent,
        canKeyframePathMorph: Boolean(onKeyframePathMorph),
        selectedMorphInfo,
        canImportMorphFromComponent: Boolean(onImportMorphFromComponent),
        componentMorphOptions,
        hasSelectedNodes: selectedNodeIds.length > 0,
        canOpenMotionExport: Boolean(onOpenMotionExport),
        moreAnchorRef: moreRef,
        moreMenuRef,
        moreOpen,
        moreCoords,
        onSelectClip,
        onCreateClip,
        onTogglePresets: () => {
          setMoreOpen(false);
          setPresetsOpen((open) => !open);
        },
        onApplyPreset: (presetId) => {
          setPresetsOpen(false);
          onApplyPreset(presetId);
        },
        onToggleAutoKey,
        onTogglePlay,
        onStop,
        onToggleLoop: handleToggleLoop,
        onDurationChange: handleDurationChange,
        onTogglePathStudio: () => setPathStudioOpen((open) => !open),
        scrollSettingsOpen,
        onToggleScrollSettings: () => setScrollSettingsOpen((open) => !open),
        onKeyframePathMorph: onKeyframePathMorph
          ? () => {
              pendingMorphAutoSelectRef.current = { nodeIds: selectedNodeIds, timeMs: playheadMs };
              onKeyframePathMorph();
            }
          : undefined,
        onImportMorphFromComponentById: onImportMorphFromComponent
          ? (componentId) => {
              const component = componentById.get(componentId);
              if (!component) return;
              pendingMorphAutoSelectRef.current = { nodeIds: selectedNodeIds, timeMs: playheadMs };
              onImportMorphFromComponent(component);
            }
          : undefined,
        onKeyframeSelected,
        onOpenMotionExport: onOpenMotionExport
          ? () => {
              setPresetsOpen(false);
              setMoreOpen(false);
              onOpenMotionExport();
            }
          : undefined,
        onToggleMore: () => {
          setPresetsOpen(false);
          setMoreOpen((open) => !open);
        },
        onToggleAutoplay: () => {
          handleToggleAutoplay();
          setMoreOpen(false);
        },
        onOpenLivePreview: () => {
          setMoreOpen(false);
          onOpenLivePreview(activePage.id);
        },
        onDeleteClip: () => {
          setMoreOpen(false);
          onDeleteClip();
        },
        onClose,
      }}
      pathStudio={{
        open: pathStudioOpen,
        props: {
          workspaceScope,
          activePage,
          activeClip,
          pageClipsCount: pageClips.length,
          selectedNodeIds,
          playheadMs,
          components,
          designTokens,
          selectedMotionPathPoint,
          onSelectMotionPathPoint,
          onUpdateClip,
          onKeyframePathMorph,
          onImportMorphFromComponent,
          onEditMorphPoints,
          showMorphCorrespondence,
          onToggleMorphCorrespondence,
          onOpenSpeedCurve: (nodeId, preferredProp = 'motionPathProgress', preferredView = 'speed') => {
            if (!activeClip) return;
            const targetTrack =
              activeClip.tracks.find(
                (t) => t.targetNodeId === nodeId && t.property === preferredProp,
              ) ??
              activeClip.tracks.find(
                (t) => t.targetNodeId === nodeId && ANIMATABLE_PROPERTY_META[t.property]?.kind === 'number',
              );
            const targetKf =
              targetTrack && targetTrack.keyframes.length >= 2
                ? targetTrack.keyframes[targetTrack.keyframes.length - 1]
                : targetTrack?.keyframes[0];
            if (targetTrack && targetKf) {
              setSelection({ kind: 'track', trackId: targetTrack.id, keyframeId: targetKf.id });
              setGraphEditorView(preferredView);
              setGraphEditorOpen(true);
            }
          },
          onPathShapeKeyAdded: (nodeId) => {
            if (!activeClip) return;
            setExpandedOverrides((prev) => ({
              ...prev,
              [`${activeClip.id}:${nodeId}`]: true,
            }));
          },
          onSeek,
        },
      }}
      addTrack={{
        nodes,
        hasActiveClip: Boolean(activeClip),
        selectedNodeId: newTrackNodeId,
        selectedProperty: newTrackProperty,
        nodeHasMotionPath: newTrackNodeHasMotionPath,
        onSelectNodeId: setNewTrackNodeId,
        onSelectProperty: setNewTrackProperty,
        onAddTrack: handleAddTrack,
      }}
      ruler={{
        rulerRef,
        rulerTrackRef,
        durationMs,
        playheadMs,
        playheadPct,
        tickMarks,
        onPointerDown: handleRulerPointerDown,
        onContextMenu: handleRulerContextMenu,
        onKeyDown: handleRulerKeyDown,
      }}
      trackLanes={{
        lanesContainerRef,
        hasActiveClip: Boolean(activeClip),
        autoKeyEnabled,
        groupedLayers,
        nodeById,
        selectedNodeIds,
        durationMs,
        playheadPct,
        formattedPlayhead: formatSeconds(playheadMs),
        isPlaying,
        previewActive,
        graphEditorOpen,
        activeLayerSelection,
        activeTrackSelection,
        activePathShapeSelection,
        isLayerGroupExpanded,
        hasActiveMotionPath: (targetNodeId) => Boolean(activeClip && hasActiveMotionPathForNode(activeClip, targetNodeId)),
        getTrackDisplayValue: (track) => formatTrackValue(track.property, evaluateTrackAtTime(track, playheadMs)),
        onToggleExpandLayer: toggleExpandLayer,
        onSelectCanvasNode,
        onQuickKeyframeLayer: handleQuickKeyframeLayer,
        onRemoveLayerTracks: handleRemoveLayerTracks,
        onMasterLaneDoubleClick: handleMasterLaneDoubleClick,
        onMasterKeyframePointerDown: handleMasterKeyframePointerDown,
        onQuickKeyframeTrack: handleQuickKeyframeTrack,
        onRemoveTrack: handleRemoveTrack,
        onLaneDoubleClick: handleLaneDoubleClick,
        onKeyframePointerDown: handleKeyframePointerDown,
        onQuickKeyframePathShape: handleQuickKeyframePathShape,
        onClearPathShapeKeyframes: handleClearPathShapeKeyframes,
        onPathShapeLaneDoubleClick: handlePathShapeLaneDoubleClick,
        onPathShapeKeyframePointerDown: handlePathShapeKeyframePointerDown,
        onOpenGraphEditor: (target) => {
          setSelection(target);
          setGraphEditorOpen(true);
        },
        onOpenContextMenu: handleOpenTrackLaneContextMenu,
      }}
      scrollControls={{
        open: scrollSettingsOpen,
        activeClip,
        nodes,
        selectedNodeIds,
        onUpdateClip,
        onClose: () => setScrollSettingsOpen(false),
      }}
      inspector={{
        state: buildInspectorState(),
        durationMs,
        autoKeyEnabled,
        graphEditorOpen,
        onToggleGraphEditor: () => setGraphEditorOpen((open) => !open),
        onDeleteSelectedKeyframe: handleDeleteSelectedKeyframe,
      }}
      graphEditor={graphEditorProps}
      contextMenu={{
        position: contextMenu ? { x: contextMenu.x, y: contextMenu.y } : null,
        entries: buildMotionContextEntries(),
        onClose: () => setContextMenu(null),
      }}
    />
  );
}
