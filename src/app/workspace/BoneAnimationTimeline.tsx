import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { JSX } from 'preact';
import type {
  AnimationClip,
  AnimationEasing,
  BoneAnimationKeyframe,
  BoneAnimationTrack,
  DocumentRigPoseInput,
  RigBone,
  RigDefinition,
} from '../../core/document/types';
import {
  deleteBoneKeyframeFromClip,
  moveBoneKeyframeInClip,
  updateBoneKeyframeInClip,
  updateClipSettings,
} from '../../engines/animation';
import { computePlayheadPercent, computeTimelineScrubMs } from './motionTimelineMath';
import { StudioIcon } from './StudioIcon';

export type TimelineWorkspaceMode = 'motion' | 'bones' | 'state-machine';

export interface BoneTimelineModeSwitcherProps {
  activeMode: TimelineWorkspaceMode;
  onChangeMode: (mode: TimelineWorkspaceMode) => void;
  rigCount: number;
  stateMachineCount?: number;
  hasStateMachine?: boolean;
  hideMotionTab?: boolean;
}

export interface BoneAnimationTimelineProps {
  workspaceScope: 'main' | 'component';
  rigs: readonly RigDefinition[];
  selectedRigId: string | null;
  selectedBoneId: string | null;
  activePosesByRigId?: Readonly<DocumentRigPoseInput>;
  pageClips: readonly AnimationClip[];
  activeClip: AnimationClip | null;
  playheadMs: number;
  isPlaying: boolean;
  previewActive: boolean;
  onSelectRigAndBone: (rigId: string | null, boneId: string | null) => void;
  onCreateNewRig: () => void;
  onSelectClip: (clipId: string) => void;
  onCreateClip: () => void;
  onDeleteClip?: () => void;
  onUpdateClip: (nextClip: AnimationClip, description?: string, coalesceKey?: string) => void;
  onCommitEdit?: (description?: string) => void;
  onRecordBoneKeyframe: (rigId: string, boneId: string) => void;
  onRecordRigKeyframe: (rigId: string) => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onGoToStart: () => void;
  onSeek: (ms: number) => void;
  onFocusStudio?: () => void;
  onClose?: () => void;
  /** Optional inline mode switcher when embedded inside MotionTimelinePanel (zero duplicate headers). */
  modeSwitcher?: BoneTimelineModeSwitcherProps;
}

interface SelectedBoneKeyframeRef {
  readonly rigId: string;
  readonly boneId: string;
  readonly trackId: string;
  readonly keyframeId: string;
}

interface OrderedBoneEntry {
  readonly bone: RigBone;
  readonly depth: number;
}

const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 3, 4] as const;
const EASING_OPTIONS: readonly { value: AnimationEasing; label: string }[] = [
  { value: 'linear', label: 'Linear' },
  { value: 'ease-in', label: 'Ease In' },
  { value: 'ease-out', label: 'Ease Out' },
  { value: 'ease-in-out', label: 'Ease In-Out' },
];

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

function buildOrderedBones(rig: RigDefinition): OrderedBoneEntry[] {
  const byId = new Map(rig.bones.map((bone) => [bone.id, bone]));
  const childrenByParent = new Map<string | null, RigBone[]>();
  for (const bone of rig.bones) {
    const parentKey = bone.parentBoneId && byId.has(bone.parentBoneId) ? bone.parentBoneId : null;
    const list = childrenByParent.get(parentKey);
    if (list) list.push(bone);
    else childrenByParent.set(parentKey, [bone]);
  }
  const result: OrderedBoneEntry[] = [];
  const visited = new Set<string>();
  const visit = (bone: RigBone, depth: number) => {
    if (visited.has(bone.id)) return;
    visited.add(bone.id);
    result.push({ bone, depth });
    const children = childrenByParent.get(bone.id) ?? [];
    for (const child of children) {
      visit(child, depth + 1);
    }
  };
  for (const root of childrenByParent.get(null) ?? []) {
    visit(root, 0);
  }
  for (const bone of rig.bones) {
    if (!visited.has(bone.id)) {
      visit(bone, 0);
    }
  }
  return result;
}

function resolveNextZoom(current: number, direction: 'in' | 'out'): number {
  const idx = ZOOM_STEPS.findIndex((step) => Math.abs(step - current) < 0.01);
  if (idx === -1) {
    return direction === 'in' ? 1.5 : 0.75;
  }
  const nextIdx = direction === 'in'
    ? Math.min(ZOOM_STEPS.length - 1, idx + 1)
    : Math.max(0, idx - 1);
  return ZOOM_STEPS[nextIdx];
}

export function BoneAnimationTimeline({
  workspaceScope,
  rigs,
  selectedRigId,
  selectedBoneId,
  pageClips,
  activeClip,
  playheadMs,
  isPlaying,
  onSelectRigAndBone,
  onCreateNewRig,
  onSelectClip,
  onCreateClip,
  onUpdateClip,
  onCommitEdit,
  onRecordBoneKeyframe,
  onRecordRigKeyframe,
  onTogglePlay,
  onStop,
  onGoToStart,
  onSeek,
  onFocusStudio,
  onClose,
  modeSwitcher,
}: BoneAnimationTimelineProps) {
  const [zoom, setZoom] = useState<number>(1);
  const [filterMode, setFilterMode] = useState<'all' | 'selected'>('all');
  const [selectedKfRef, setSelectedKfRef] = useState<SelectedBoneKeyframeRef | null>(null);

  const rulerTrackRef = useRef<HTMLDivElement | null>(null);
  const activeClipRef = useRef<AnimationClip | null>(activeClip);
  activeClipRef.current = activeClip;

  const activeRig = useMemo(() => {
    if (rigs.length === 0) return null;
    if (selectedRigId) {
      const matched = rigs.find((rig) => rig.id === selectedRigId);
      if (matched) return matched;
    }
    return rigs[0];
  }, [rigs, selectedRigId]);

  const activeBone = useMemo(() => {
    if (!activeRig || activeRig.bones.length === 0) return null;
    if (selectedBoneId) {
      const matched = activeRig.bones.find((bone) => bone.id === selectedBoneId);
      if (matched) return matched;
    }
    return activeRig.bones[0];
  }, [activeRig, selectedBoneId]);

  const orderedBones = useMemo(
    () => (activeRig ? buildOrderedBones(activeRig) : []),
    [activeRig],
  );

  const visibleBones = useMemo(() => {
    if (filterMode === 'selected' && activeBone) {
      const match = orderedBones.find((entry) => entry.bone.id === activeBone.id);
      return match ? [match] : orderedBones;
    }
    return orderedBones;
  }, [filterMode, activeBone, orderedBones]);

  const tracksByRigAndBone = useMemo(() => {
    const byRig = new Map<string, Map<string, BoneAnimationTrack>>();
    for (const track of activeClip?.boneTracks ?? []) {
      let byBone = byRig.get(track.rigId);
      if (!byBone) {
        byBone = new Map<string, BoneAnimationTrack>();
        byRig.set(track.rigId, byBone);
      }
      byBone.set(track.boneId, track);
    }
    return byRig;
  }, [activeClip?.boneTracks]);

  const selectedKeyframeContext = useMemo<{
    track: BoneAnimationTrack;
    keyframe: BoneAnimationKeyframe;
    boneName: string;
  } | null>(() => {
    if (!selectedKfRef || !activeClip?.boneTracks) return null;
    const track = activeClip.boneTracks.find((entry) => entry.id === selectedKfRef.trackId);
    if (!track) return null;
    const keyframe = track.keyframes.find((kf) => kf.id === selectedKfRef.keyframeId);
    if (!keyframe) return null;
    const boneName =
      rigs
        .find((rig) => rig.id === track.rigId)
        ?.bones.find((bone) => bone.id === track.boneId)?.name ?? 'Bone';
    return { track, keyframe, boneName };
  }, [selectedKfRef, activeClip?.boneTracks, rigs]);

  // Clear stale keyframe selection if the clip or track disappears
  useEffect(() => {
    if (selectedKfRef && !selectedKeyframeContext) {
      setSelectedKfRef(null);
    }
  }, [selectedKfRef, selectedKeyframeContext]);

  const durationMs = activeClip?.durationMs ?? 1200;
  const playheadPct = computePlayheadPercent(playheadMs, durationMs);

  const tickMarks = useMemo(() => {
    const baseSteps = durationMs <= 1200 ? 4 : durationMs <= 2400 ? 6 : 8;
    const stepCount = Math.min(24, Math.max(4, Math.round(baseSteps * zoom)));
    const marks: Array<{ ms: number; pct: number; label: string }> = [];
    for (let i = 0; i <= stepCount; i += 1) {
      const ms = Math.round((durationMs * i) / stepCount);
      marks.push({
        ms,
        pct: (i / stepCount) * 100,
        label: `${(ms / 1000).toFixed(durationMs < 1000 || zoom >= 2 ? 2 : 1)}s`,
      });
    }
    return marks;
  }, [durationMs, zoom]);

  const computeTimeFromTrackEl = (clientX: number, trackEl: HTMLElement): number => {
    const rect = trackEl.getBoundingClientRect();
    return computeTimelineScrubMs({
      clientX,
      trackLeft: rect.left,
      trackWidth: rect.width,
      durationMs,
      snapMs: 10,
    });
  };

  const handleRulerPointerDown = (event: JSX.TargetedPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const trackEl = rulerTrackRef.current ?? event.currentTarget;
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic pointer events without active capture IDs.
    }
    const seekAt = (clientX: number) => {
      onSeek(computeTimeFromTrackEl(clientX, trackEl));
    };
    seekAt(event.clientX);

    const handleMove = (moveEvent: PointerEvent) => {
      seekAt(moveEvent.clientX);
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
    track: BoneAnimationTrack,
    kf: BoneAnimationKeyframe,
  ) => {
    event.stopPropagation();
    setSelectedKfRef({
      rigId: track.rigId,
      boneId: track.boneId,
      trackId: track.id,
      keyframeId: kf.id,
    });
    onSelectRigAndBone(track.rigId, track.boneId);
    onSeek(kf.timeMs);

    const laneEl = (event.currentTarget as HTMLElement).parentElement;
    if (!laneEl) return;
    const rect = laneEl.getBoundingClientRect();
    const startX = event.clientX;
    const origTimeMs = kf.timeMs;
    const dragBaseClip = activeClipRef.current;
    let moved = false;

    const handleMove = (moveEvent: PointerEvent) => {
      const currentClip = dragBaseClip ?? activeClipRef.current;
      if (!currentClip || rect.width <= 0) return;
      const dx = moveEvent.clientX - startX;
      if (!moved && Math.abs(dx) < 3) return;
      moved = true;
      const deltaMs = (dx / rect.width) * currentClip.durationMs;
      const nextTime = Math.max(
        0,
        Math.min(currentClip.durationMs, Math.round((origTimeMs + deltaMs) / 10) * 10),
      );
      const updated = moveBoneKeyframeInClip(currentClip, track.id, kf.id, nextTime);
      onUpdateClip(updated, 'Move bone keyframe', `move-bone-kf:${track.id}:${kf.id}`);
      onSeek(nextTime);
    };

    const handleUp = () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
      if (moved) {
        onCommitEdit?.('Move bone keyframe');
      }
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
  };

  const handleDeleteSelectedKeyframe = () => {
    if (!activeClip || !selectedKeyframeContext) return;
    const updated = deleteBoneKeyframeFromClip(
      activeClip,
      selectedKeyframeContext.track.id,
      selectedKeyframeContext.keyframe.id,
    );
    setSelectedKfRef(null);
    onUpdateClip(updated, `Delete bone keyframe for "${selectedKeyframeContext.boneName}"`);
  };

  const handleDurationChange = (raw: string) => {
    if (!activeClip) return;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed < 100) return;
    const clamped = Math.min(60_000, Math.max(100, parsed));
    onUpdateClip(updateClipSettings(activeClip, { durationMs: clamped }), 'Update bone clip duration');
  };

  const handleToggleLoop = () => {
    if (!activeClip) return;
    onUpdateClip(updateClipSettings(activeClip, { loop: !activeClip.loop }), 'Toggle bone clip loop');
  };

  const handleTimelineKeyDown = (event: JSX.TargetedKeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')
    ) {
      return;
    }
    if (event.key === ' ') {
      event.preventDefault();
      onTogglePlay();
    } else if (event.key === 'Home') {
      event.preventDefault();
      onGoToStart();
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && selectedKeyframeContext) {
      event.preventDefault();
      handleDeleteSelectedKeyframe();
    }
  };

  const renderModeSwitcher = () => {
    if (!modeSwitcher) return null;
    return (
      <div class="mt-mode-switch" role="tablist" aria-label="Timeline mode">
        {!modeSwitcher.hideMotionTab && (
          <button
            type="button"
            role="tab"
            aria-selected={modeSwitcher.activeMode === 'motion'}
            class={`mt-mode-tab${modeSwitcher.activeMode === 'motion' ? ' is-active' : ''}`}
            data-testid="timeline-tab-motion"
            onClick={() => modeSwitcher.onChangeMode('motion')}
          >
            Motion
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={modeSwitcher.activeMode === 'bones'}
          class={`mt-mode-tab${modeSwitcher.activeMode === 'bones' ? ' is-active' : ''}`}
          data-testid="timeline-tab-bones"
          onClick={() => modeSwitcher.onChangeMode('bones')}
        >
          Bones{modeSwitcher.rigCount > 0 ? ` (${modeSwitcher.rigCount})` : ''}
        </button>
        {modeSwitcher.hasStateMachine !== false && (
          <button
            type="button"
            role="tab"
            aria-selected={modeSwitcher.activeMode === 'state-machine'}
            class={`mt-mode-tab${modeSwitcher.activeMode === 'state-machine' ? ' is-active' : ''}`}
            data-testid="timeline-tab-state-machine"
            onClick={() => modeSwitcher.onChangeMode('state-machine')}
          >
            State Machine{modeSwitcher.stateMachineCount ? ` (${modeSwitcher.stateMachineCount})` : ''}
          </button>
        )}
      </div>
    );
  };

  const scopeBadgeLabel = workspaceScope === 'component' ? 'COMP RIG' : 'PAGE RIG';

  return (
    <div
      class="bone-timeline"
      data-testid="bone-animation-timeline"
      data-scope={workspaceScope}
      tabIndex={-1}
      onKeyDown={handleTimelineKeyDown}
      onPointerDown={() => onFocusStudio?.()}
      onFocus={() => onFocusStudio?.()}
    >
      <header class="bone-timeline-header">
        <div class="bone-timeline-group">
          {renderModeSwitcher()}
          <span class="bone-timeline-brand">
            <StudioIcon name="bone" />
            <span class="bone-timeline-scope-badge" data-testid="bone-timeline-scope-badge">
              {scopeBadgeLabel}
            </span>
          </span>

          {rigs.length > 1 && activeRig && (
            <select
              class="mt-select bone-timeline-rig-select"
              aria-label="Active rig"
              data-testid="bone-timeline-rig-select"
              value={activeRig.id}
              onChange={(event) => {
                const nextRig = rigs.find((rig) => rig.id === event.currentTarget.value);
                if (nextRig) {
                  onSelectRigAndBone(nextRig.id, nextRig.bones[0]?.id ?? null);
                }
              }}
            >
              {rigs.map((rig) => (
                <option key={rig.id} value={rig.id}>
                  {rig.name}
                </option>
              ))}
            </select>
          )}

          {rigs.length > 0 && (
            <>
              <select
                class="mt-select mt-clip-select"
                aria-label="Active bone animation clip"
                data-testid="bone-timeline-clip-select"
                value={activeClip?.id ?? ''}
                disabled={pageClips.length === 0}
                onChange={(event) => onSelectClip(event.currentTarget.value)}
              >
                {pageClips.length === 0 ? (
                  <option value="">No clip yet</option>
                ) : (
                  pageClips.map((clip) => (
                    <option key={clip.id} value={clip.id}>
                      {clip.name} ({clip.boneTracks?.length ?? 0}b)
                    </option>
                  ))
                )}
              </select>
              <button
                type="button"
                class="mt-btn"
                data-testid="bone-timeline-create-clip-btn"
                title="Create a new animation clip"
                onClick={onCreateClip}
              >
                + Clip
              </button>
            </>
          )}
        </div>

        {rigs.length > 0 && (
          <div class="bone-timeline-group bone-timeline-transport" role="group" aria-label="Bone animation transport">
            <button
              type="button"
              class="mt-icon-btn"
              data-testid="bone-timeline-start-btn"
              disabled={!activeClip}
              aria-label="Go to start"
              title="Go to start (Home)"
              onClick={onGoToStart}
            >
              |◀
            </button>
            <button
              type="button"
              class={`mt-icon-btn mt-play-btn${isPlaying ? ' playing' : ''}`}
              data-testid="bone-timeline-play-btn"
              disabled={!activeClip}
              aria-label={isPlaying ? 'Pause bone animation' : 'Play bone animation'}
              title={isPlaying ? 'Pause (Space)' : 'Play (Space)'}
              onClick={onTogglePlay}
            >
              <StudioIcon name={isPlaying ? 'pause' : 'play'} />
            </button>
            <button
              type="button"
              class="mt-icon-btn"
              data-testid="bone-timeline-stop-btn"
              disabled={!activeClip}
              aria-label="Stop and reset pose"
              title="Stop playback and restore rest pose"
              onClick={onStop}
            >
              <StudioIcon name="stop" />
            </button>
            <button
              type="button"
              class={`mt-icon-btn${activeClip?.loop ? ' active' : ''}`}
              data-testid="bone-timeline-loop-btn"
              disabled={!activeClip}
              aria-pressed={Boolean(activeClip?.loop)}
              aria-label="Toggle loop playback"
              title="Loop playback"
              onClick={handleToggleLoop}
            >
              <StudioIcon name="loop" />
            </button>

            <span class="mt-timecode" data-testid="bone-timeline-timecode">
              {formatSeconds(playheadMs)} / {formatSeconds(durationMs)}
            </span>

            {activeClip && (
              <label class="mt-duration-field" title="Clip duration in milliseconds">
                <span>Dur</span>
                <input
                  type="number"
                  min={100}
                  max={60000}
                  step={100}
                  aria-label="Bone animation duration (ms)"
                  data-testid="bone-timeline-duration"
                  value={activeClip.durationMs}
                  onChange={(event) => handleDurationChange(event.currentTarget.value)}
                />
                <span>ms</span>
              </label>
            )}
          </div>
        )}

        <div class="bone-timeline-group bone-timeline-actions">
          {rigs.length > 0 && activeRig && (
            <>
              <div class="bone-timeline-zoom" role="group" aria-label="Timeline zoom">
                <button
                  type="button"
                  class="mt-icon-btn"
                  data-testid="bone-timeline-zoom-out"
                  disabled={zoom <= ZOOM_STEPS[0]}
                  aria-label="Zoom out timeline"
                  title="Zoom out timeline"
                  onClick={() => setZoom((z) => resolveNextZoom(z, 'out'))}
                >
                  −
                </button>
                <span class="bone-timeline-zoom-label" data-testid="bone-timeline-zoom-label">
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  class="mt-icon-btn"
                  data-testid="bone-timeline-zoom-in"
                  disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
                  aria-label="Zoom in timeline"
                  title="Zoom in timeline"
                  onClick={() => setZoom((z) => resolveNextZoom(z, 'in'))}
                >
                  +
                </button>
              </div>

              <button
                type="button"
                class={`mt-btn${filterMode === 'selected' ? ' active' : ''}`}
                data-testid="bone-timeline-filter-toggle"
                aria-pressed={filterMode === 'selected'}
                title={
                  filterMode === 'selected'
                    ? 'Showing selected bone only — click to show all bones in rig'
                    : 'Showing all bones in active rig — click to isolate selected bone'
                }
                onClick={() => setFilterMode((m) => (m === 'all' ? 'selected' : 'all'))}
              >
                {filterMode === 'selected' ? 'Selected Bone' : 'All Bones'}
              </button>

              <button
                type="button"
                class="mt-btn bone-timeline-key-btn"
                data-testid="bone-timeline-record-bone-btn"
                disabled={!activeBone}
                title={
                  activeBone
                    ? `Record keyframe for "${activeBone.name}" at ${formatSeconds(playheadMs)}`
                    : 'Select a bone first'
                }
                onClick={() => {
                  if (activeRig && activeBone) {
                    onRecordBoneKeyframe(activeRig.id, activeBone.id);
                  }
                }}
              >
                ◆ Key Bone
              </button>

              <button
                type="button"
                class="mt-btn"
                data-testid="bone-timeline-record-rig-btn"
                disabled={activeRig.bones.length === 0}
                title={`Record pose keyframes for all ${activeRig.bones.length} bone(s) in "${activeRig.name}" at ${formatSeconds(playheadMs)}`}
                onClick={() => onRecordRigKeyframe(activeRig.id)}
              >
                ◆ Key Rig
              </button>
            </>
          )}

          {selectedKeyframeContext && activeClip && (
            <div class="bone-timeline-kf-inline" data-testid="bone-timeline-kf-inspector">
              <label class="mt-inspector-field" title="Selected keyframe time in milliseconds">
                <span>Key</span>
                <input
                  type="number"
                  min={0}
                  max={activeClip.durationMs}
                  step={10}
                  aria-label="Selected bone keyframe time (ms)"
                  data-testid="bone-timeline-kf-time"
                  value={selectedKeyframeContext.keyframe.timeMs}
                  onChange={(event) => {
                    const val = Number.parseInt(event.currentTarget.value, 10);
                    if (!Number.isFinite(val)) return;
                    const updated = moveBoneKeyframeInClip(
                      activeClip,
                      selectedKeyframeContext.track.id,
                      selectedKeyframeContext.keyframe.id,
                      val,
                    );
                    onUpdateClip(updated, 'Update bone keyframe time');
                    onSeek(val);
                  }}
                />
                <span>ms</span>
              </label>
              <select
                class="mt-select bone-timeline-easing-select"
                aria-label="Selected bone keyframe easing"
                data-testid="bone-timeline-kf-easing"
                value={
                  typeof selectedKeyframeContext.keyframe.easing === 'string'
                    ? selectedKeyframeContext.keyframe.easing
                    : 'ease-in-out'
                }
                onChange={(event) => {
                  const nextEasing = event.currentTarget.value as AnimationEasing;
                  const updated = updateBoneKeyframeInClip(
                    activeClip,
                    selectedKeyframeContext.track.id,
                    selectedKeyframeContext.keyframe.id,
                    { easing: nextEasing },
                  );
                  onUpdateClip(updated, 'Update bone keyframe easing');
                }}
              >
                {EASING_OPTIONS.map((opt) => (
                  <option key={String(opt.value)} value={String(opt.value)}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                class="mt-btn mt-danger-btn"
                data-testid="bone-timeline-delete-kf-btn"
                title="Delete selected bone keyframe (Delete)"
                onClick={handleDeleteSelectedKeyframe}
              >
                Delete
              </button>
            </div>
          )}

          {onClose && (
            <button
              type="button"
              class="mt-icon-btn"
              aria-label="Close timeline"
              title="Close timeline"
              onClick={onClose}
            >
              ✕
            </button>
          )}
        </div>
      </header>

      {rigs.length === 0 ? (
        <div class="bone-timeline-empty" data-testid="bone-timeline-empty-no-rig" role="status">
          <span class="bone-timeline-empty-text">
            No rig exists in this {workspaceScope === 'component' ? 'component' : 'page'} yet. Create a rig first to animate bones and keyframes.
          </span>
          <button
            type="button"
            class="mt-btn bone-timeline-create-rig-btn"
            data-testid="bone-timeline-create-rig-btn"
            onClick={onCreateNewRig}
          >
            + Create Rig
          </button>
        </div>
      ) : (
        <div class="bone-timeline-body">
          <div class="bone-timeline-scroll" data-testid="bone-timeline-scroll">
            <div class="bone-timeline-canvas" style={{ width: `${Math.round(zoom * 100)}%` }}>
              <div class="bone-timeline-ruler-row">
                <div class="bone-timeline-label-col bone-timeline-label-header">
                  <span>{activeRig?.name ?? 'Rig'} · {visibleBones.length} bone{visibleBones.length === 1 ? '' : 's'}</span>
                </div>
                <div
                  class="bone-timeline-ruler"
                  data-testid="bone-timeline-ruler"
                  role="slider"
                  aria-label="Bone animation timeline playhead"
                  aria-valuemin={0}
                  aria-valuemax={durationMs}
                  aria-valuenow={playheadMs}
                  tabIndex={0}
                  onPointerDown={handleRulerPointerDown}
                  onKeyDown={(event) => {
                    if (event.key === 'ArrowRight') {
                      event.preventDefault();
                      onSeek(playheadMs + (event.shiftKey ? 100 : 20));
                    } else if (event.key === 'ArrowLeft') {
                      event.preventDefault();
                      onSeek(playheadMs - (event.shiftKey ? 100 : 20));
                    }
                  }}
                >
                  <div ref={rulerTrackRef} class="bone-timeline-ruler-track">
                    {tickMarks.map((tick, idx) => (
                      <div
                        key={tick.ms}
                        class={`mt-ruler-tick${idx === tickMarks.length - 1 ? ' is-end' : ''}`}
                        style={{ left: `${tick.pct}%` }}
                      >
                        <span>{tick.label}</span>
                      </div>
                    ))}
                    <div
                      class="mt-playhead-cap"
                      data-testid="bone-timeline-playhead"
                      style={{ left: `${playheadPct}%` }}
                    />
                  </div>
                </div>
              </div>

              <div class="bone-timeline-tracks" data-testid="bone-timeline-tracks">
                {visibleBones.map(({ bone, depth }) => {
                  if (!activeRig) return null;
                  const track = tracksByRigAndBone.get(activeRig.id)?.get(bone.id);
                  const isSelectedBone = activeBone?.id === bone.id;
                  const hasKeyAtPlayhead = Boolean(
                    track?.keyframes.some((kf) => Math.abs(kf.timeMs - playheadMs) <= 10),
                  );
                  return (
                    <div
                      key={bone.id}
                      class={`bone-timeline-row${isSelectedBone ? ' is-selected' : ''}`}
                      data-testid={`bone-track-row-${bone.id}`}
                    >
                      <div
                        class="bone-timeline-label-col bone-timeline-bone-label"
                        style={{ paddingLeft: `${10 + Math.min(depth, 5) * 12}px` }}
                        onClick={() => onSelectRigAndBone(activeRig.id, bone.id)}
                      >
                        <span class="bone-timeline-bone-name" title={`${bone.name} (${bone.joint.type})`}>
                          {bone.name}
                        </span>
                        <span class="bone-timeline-kf-count" title="Keyframes on this bone">
                          {track?.keyframes.length ?? 0}
                        </span>
                        <button
                          type="button"
                          class={`bone-timeline-row-key-btn${hasKeyAtPlayhead ? ' is-keyed' : ''}`}
                          data-testid={`bone-track-record-${bone.id}`}
                          aria-label={`Record keyframe for ${bone.name} at ${formatSeconds(playheadMs)}`}
                          title={`Record keyframe for "${bone.name}" at ${formatSeconds(playheadMs)}`}
                          onClick={(event) => {
                            event.stopPropagation();
                            onSelectRigAndBone(activeRig.id, bone.id);
                            onRecordBoneKeyframe(activeRig.id, bone.id);
                          }}
                        >
                          ◆
                        </button>
                      </div>

                      <div
                        class="bone-timeline-lane"
                        data-testid={`bone-track-lane-${bone.id}`}
                        onClick={(event) => {
                          onSelectRigAndBone(activeRig.id, bone.id);
                          const clickedMs = computeTimeFromTrackEl(event.clientX, event.currentTarget);
                          onSeek(clickedMs);
                        }}
                        onDblClick={(event) => {
                          event.stopPropagation();
                          const clickedMs = computeTimeFromTrackEl(event.clientX, event.currentTarget);
                          onSelectRigAndBone(activeRig.id, bone.id);
                          onSeek(clickedMs);
                        }}
                      >
                        <div class="bone-timeline-playhead-line" style={{ left: `${playheadPct}%` }} />
                        {track?.keyframes.map((kf) => {
                          const leftPct = computePlayheadPercent(kf.timeMs, durationMs);
                          const isSelectedKf =
                            selectedKfRef?.trackId === track.id && selectedKfRef?.keyframeId === kf.id;
                          return (
                            <button
                              key={kf.id}
                              type="button"
                              class={`bone-timeline-kf-diamond${isSelectedKf ? ' is-selected' : ''}`}
                              data-testid={`bone-kf-${bone.id}-${kf.id}`}
                              data-bone-id={bone.id}
                              data-time-ms={kf.timeMs}
                              data-easing={typeof kf.easing === 'string' ? kf.easing : 'custom'}
                              style={{ left: `${leftPct}%` }}
                              title={`${bone.name} · ${kf.timeMs}ms · rot ${(kf.pose.rotationDeg ?? 0).toFixed(1)}°`}
                              aria-label={`Keyframe for ${bone.name} at ${kf.timeMs}ms`}
                              onPointerDown={(event) => handleKeyframePointerDown(event, track, kf)}
                              onClick={(event) => {
                                event.stopPropagation();
                                setSelectedKfRef({
                                  rigId: track.rigId,
                                  boneId: track.boneId,
                                  trackId: track.id,
                                  keyframeId: kf.id,
                                });
                                onSelectRigAndBone(track.rigId, track.boneId);
                                onSeek(kf.timeMs);
                              }}
                            />
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
