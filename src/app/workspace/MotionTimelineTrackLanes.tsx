import type { JSX, RefObject } from 'preact';
import type {
  AnimationKeyframe,
  AnimationTrack,
  DesignNode,
  MotionPathBinding,
  MotionPathShapeKeyframe,
} from '../../core/document/types';
import {
  ANIMATABLE_PROPERTY_META,
  formatEasingLabel,
  type GroupedAnimationLayer,
} from '../../engines/animation';

export type MotionTimelineSelectionTarget =
  | { kind: 'track'; trackId: string; keyframeId: string }
  | { kind: 'layer'; targetNodeId: string; timeMs: number }
  | { kind: 'path-shape'; targetNodeId: string; keyframeId: string };

export type MotionTimelineContextMenuTarget =
  | { kind: 'stage' }
  | { kind: 'layer'; targetNodeId: string }
  | { kind: 'track'; track: AnimationTrack }
  | { kind: 'keyframe'; track: AnimationTrack; keyframe: AnimationKeyframe }
  | { kind: 'master-keyframe'; targetNodeId: string; timeMs: number }
  | { kind: 'path-shape-keyframe'; binding: MotionPathBinding; keyframe: MotionPathShapeKeyframe };

export interface MotionTimelineContextMenuState {
  x: number;
  y: number;
  target: MotionTimelineContextMenuTarget;
}

export interface MotionTimelineTrackLanesProps {
  lanesContainerRef?: RefObject<HTMLDivElement>;
  hasActiveClip: boolean;
  autoKeyEnabled: boolean;
  groupedLayers: readonly GroupedAnimationLayer[];
  nodeById: ReadonlyMap<string, DesignNode>;
  selectedNodeIds: readonly string[];
  durationMs: number;
  playheadPct: number;
  formattedPlayhead: string;
  isPlaying: boolean;
  previewActive: boolean;
  graphEditorOpen: boolean;
  activeLayerSelection: { targetNodeId: string; timeMs: number } | null;
  activeTrackSelection: {
    track: Pick<AnimationTrack, 'id'>;
    keyframe: Pick<AnimationKeyframe, 'id'>;
  } | null;
  activePathShapeSelection: {
    binding: Pick<MotionPathBinding, 'targetNodeId'>;
    keyframe: Pick<MotionPathShapeKeyframe, 'id'>;
  } | null;
  isLayerGroupExpanded: (targetNodeId: string, subRowCount: number) => boolean;
  hasActiveMotionPath: (targetNodeId: string) => boolean;
  getTrackDisplayValue: (track: AnimationTrack) => string;
  onToggleExpandLayer: (targetNodeId: string, subRowCount: number) => void;
  onSelectCanvasNode: (nodeId: string) => void;
  onQuickKeyframeLayer: (targetNodeId: string) => void;
  onRemoveLayerTracks: (targetNodeId: string) => void;
  onMasterLaneDoubleClick: (
    event: JSX.TargetedMouseEvent<HTMLDivElement>,
    targetNodeId: string,
  ) => void;
  onMasterKeyframePointerDown: (
    event: JSX.TargetedPointerEvent<HTMLButtonElement>,
    targetNodeId: string,
    timeMs: number,
  ) => void;
  onQuickKeyframeTrack: (track: AnimationTrack) => void;
  onRemoveTrack: (track: AnimationTrack) => void;
  onLaneDoubleClick: (
    event: JSX.TargetedMouseEvent<HTMLDivElement>,
    track: AnimationTrack,
  ) => void;
  onKeyframePointerDown: (
    event: JSX.TargetedPointerEvent<HTMLButtonElement>,
    track: AnimationTrack,
    keyframe: AnimationKeyframe,
  ) => void;
  onQuickKeyframePathShape: (binding: MotionPathBinding) => void;
  onClearPathShapeKeyframes: (binding: MotionPathBinding) => void;
  onPathShapeLaneDoubleClick: (
    event: JSX.TargetedMouseEvent<HTMLDivElement>,
    binding: MotionPathBinding,
  ) => void;
  onPathShapeKeyframePointerDown: (
    event: JSX.TargetedPointerEvent<HTMLButtonElement>,
    binding: MotionPathBinding,
    keyframe: MotionPathShapeKeyframe,
  ) => void;
  onOpenGraphEditor: (target: MotionTimelineSelectionTarget) => void;
  onOpenContextMenu: (menu: MotionTimelineContextMenuState) => void;
}

export function MotionTimelineTrackLanes({
  lanesContainerRef,
  hasActiveClip,
  autoKeyEnabled,
  groupedLayers,
  nodeById,
  selectedNodeIds,
  durationMs,
  playheadPct,
  formattedPlayhead,
  isPlaying,
  previewActive,
  graphEditorOpen,
  activeLayerSelection,
  activeTrackSelection,
  activePathShapeSelection,
  isLayerGroupExpanded,
  hasActiveMotionPath,
  getTrackDisplayValue,
  onToggleExpandLayer,
  onSelectCanvasNode,
  onQuickKeyframeLayer,
  onRemoveLayerTracks,
  onMasterLaneDoubleClick,
  onMasterKeyframePointerDown,
  onQuickKeyframeTrack,
  onRemoveTrack,
  onLaneDoubleClick,
  onKeyframePointerDown,
  onQuickKeyframePathShape,
  onClearPathShapeKeyframes,
  onPathShapeLaneDoubleClick,
  onPathShapeKeyframePointerDown,
  onOpenGraphEditor,
  onOpenContextMenu,
}: MotionTimelineTrackLanesProps) {
  return (
    <div
      ref={lanesContainerRef}
      class="mt-tracks-scroll"
      role="list"
      aria-label="Animation tracks"
      onContextMenu={(event) => {
        event.preventDefault();
        onOpenContextMenu({ x: event.clientX, y: event.clientY, target: { kind: 'stage' } });
      }}
    >
      {!hasActiveClip || groupedLayers.length === 0 ? (
        <div class="mt-empty-tracks">
          {autoKeyEnabled
            ? 'Scrub the ruler to any time, then move, resize, or recolor any object on Canvas or Inspector — keyframes record automatically!'
            : hasActiveClip
              ? 'No tracks yet. Turn on Auto-Key, click + Keyframe All, or pick a layer and property above.'
              : 'Scrub the ruler and edit an object on Canvas (Auto-Key), or create a clip / preset.'}
        </div>
      ) : (
        <div class="mt-tracks-inner">
          <div class="mt-playhead-overlay" aria-hidden="true">
            <div class="mt-playhead-track">
              <div
                class={`mt-playhead-line ${isPlaying || previewActive ? 'active' : ''}`}
                style={{ left: `${playheadPct}%` }}
              />
            </div>
          </div>
          {groupedLayers.map((group) => {
            const targetNode = nodeById.get(group.targetNodeId);
            const pathShapeKeyframes = group.motionPath?.pathKeyframes ?? [];
            const totalSubRowCount = group.tracks.length + (pathShapeKeyframes.length > 0 ? 1 : 0);
            const isExpanded = isLayerGroupExpanded(group.targetNodeId, totalSubRowCount);
            const isLayerSelected =
              activeLayerSelection?.targetNodeId === group.targetNodeId
              || activePathShapeSelection?.binding.targetNodeId === group.targetNodeId
              || selectedNodeIds.includes(group.targetNodeId);

            return (
              <div key={group.targetNodeId} class="mt-layer-group">
                <div
                  role="listitem"
                  class={`mt-track-grid-row mt-layer-master-row ${isLayerSelected ? 'selected' : ''}`}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onOpenContextMenu({
                      x: event.clientX,
                      y: event.clientY,
                      target: { kind: 'layer', targetNodeId: group.targetNodeId },
                    });
                  }}
                >
                  <div class="mt-track-row">
                    <button
                      type="button"
                      class="mt-mini-btn mt-layer-expand-btn"
                      aria-expanded={isExpanded}
                      aria-label={`${isExpanded ? 'Collapse' : 'Expand'} property tracks for ${targetNode?.name ?? group.targetNodeId}`}
                      title={isExpanded ? 'Collapse property tracks' : 'Expand individual property tracks'}
                      onClick={() => onToggleExpandLayer(group.targetNodeId, totalSubRowCount)}
                    >
                      {isExpanded ? '▾' : '▸'}
                    </button>
                    <button
                      type="button"
                      class="mt-track-target"
                      onClick={() => targetNode && onSelectCanvasNode(targetNode.id)}
                      title={targetNode ? `Select "${targetNode.name}" on canvas` : 'Missing layer'}
                    >
                      <span class="mt-track-node-name">{targetNode?.name ?? 'Missing layer'}</span>
                      {hasActiveMotionPath(group.targetNodeId) && (
                        <span
                          class="mt-layer-path-tag"
                          data-testid="mt-layer-path-badge"
                          title="Position (X/Y) is controlled by Motion Path — rotation, size, color, and effects remain freely keyframeable"
                        >
                          PATH
                        </span>
                      )}
                      <span class="mt-layer-prop-count" title="Animated properties in this layer">
                        {totalSubRowCount} {totalSubRowCount === 1 ? 'prop' : 'props'}
                      </span>
                    </button>
                    <button
                      type="button"
                      class="mt-mini-btn"
                      aria-label={`Insert full keyframe for ${targetNode?.name ?? group.targetNodeId}`}
                      title={`Keyframe all properties at ${formattedPlayhead}`}
                      onClick={() => onQuickKeyframeLayer(group.targetNodeId)}
                    >
                      ◆
                    </button>
                    <button
                      type="button"
                      class="mt-mini-btn mt-danger-btn"
                      aria-label={`Remove all tracks for ${targetNode?.name ?? group.targetNodeId}`}
                      title="Remove all tracks for this layer"
                      onClick={() => onRemoveLayerTracks(group.targetNodeId)}
                    >
                      ×
                    </button>
                  </div>

                  <div
                    class="mt-lane"
                    onDblClick={(event) => onMasterLaneDoubleClick(event, group.targetNodeId)}
                    title="Double-click to insert a full object keyframe"
                  >
                    <div class="mt-lane-track">
                      {group.keyframeTimes.length >= 2 &&
                        group.keyframeTimes.slice(0, -1).map((startMs, segIdx) => {
                          const endMs = group.keyframeTimes[segIdx + 1];
                          const segLeft = (startMs / Math.max(1, durationMs)) * 100;
                          const segWidth = ((endMs - startMs) / Math.max(1, durationMs)) * 100;
                          const isSegSelected =
                            graphEditorOpen &&
                            activeLayerSelection?.targetNodeId === group.targetNodeId &&
                            Math.abs(activeLayerSelection.timeMs - endMs) <= 1;
                          return (
                            <button
                              key={`mseg-${startMs}-${endMs}`}
                              type="button"
                              class={`mt-lane-segment mt-lane-segment-master${isSegSelected ? ' is-active' : ''}`}
                              style={{ left: `${segLeft}%`, width: `${segWidth}%` }}
                              aria-label={`Edit easing curve for ${targetNode?.name ?? group.targetNodeId} segment ${startMs}ms to ${endMs}ms`}
                              title={`Click to open Easing Graph Editor (${startMs}ms → ${endMs}ms)`}
                              onClick={(event) => {
                                event.stopPropagation();
                                onOpenGraphEditor({ kind: 'layer', targetNodeId: group.targetNodeId, timeMs: endMs });
                              }}
                            />
                          );
                        })}
                      {group.keyframeTimes.map((timeMs) => {
                        const leftPct = (timeMs / Math.max(1, durationMs)) * 100;
                        const isSelected =
                          activeLayerSelection?.targetNodeId === group.targetNodeId
                          && Math.abs(activeLayerSelection.timeMs - timeMs) <= 1;
                        return (
                          <button
                            key={timeMs}
                            type="button"
                            class={`mt-keyframe mt-keyframe-master ${isSelected ? 'selected' : ''}`}
                            style={{ left: `${leftPct}%` }}
                            aria-label={`Layer keyframe ${targetNode?.name ?? group.targetNodeId} at ${timeMs}ms (${group.tracks.length} properties)`}
                            title={`${targetNode?.name ?? 'Layer'} · All ${group.tracks.length} properties @ ${timeMs}ms — drag to re-time`}
                            onPointerDown={(event) => onMasterKeyframePointerDown(event, group.targetNodeId, timeMs)}
                            onContextMenu={(event) => {
                              event.preventDefault();
                              event.stopPropagation();
                              onOpenContextMenu({
                                x: event.clientX,
                                y: event.clientY,
                                target: { kind: 'master-keyframe', targetNodeId: group.targetNodeId, timeMs },
                              });
                            }}
                          />
                        );
                      })}
                    </div>
                  </div>
                </div>

                {isExpanded && group.tracks.map((track) => {
                  const isSelectedTrack = activeTrackSelection?.track.id === track.id;
                  return (
                    <div
                      key={track.id}
                      role="listitem"
                      class={`mt-track-grid-row mt-subtrack-row ${isSelectedTrack ? 'selected' : ''}`}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        event.stopPropagation();
                        onOpenContextMenu({
                          x: event.clientX,
                          y: event.clientY,
                          target: { kind: 'track', track },
                        });
                      }}
                    >
                      <div class="mt-track-row mt-subtrack-label-cell">
                        <button
                          type="button"
                          class="mt-track-target"
                          onClick={() => targetNode && onSelectCanvasNode(targetNode.id)}
                          title={targetNode ? `Select "${targetNode.name}" on canvas` : 'Missing layer'}
                        >
                          <span class="mt-track-prop-code">{ANIMATABLE_PROPERTY_META[track.property].label}</span>
                          {track.property === 'rotation' && group.motionPath?.autoOrient && (
                            <span
                              class="mt-rot-auto-orient-tag"
                              data-testid="mt-rot-auto-orient-badge"
                              title="Additive offset on top of Motion Path Auto-Orient angle"
                            >
                              +Auto
                            </span>
                          )}
                        </button>
                        <span class="mt-track-value" title="Evaluated value at playhead">
                          {getTrackDisplayValue(track)}
                        </span>
                        <button
                          type="button"
                          class="mt-mini-btn"
                          aria-label={`Insert keyframe on ${targetNode?.name ?? track.targetNodeId} ${track.property}`}
                          title={`Insert ${track.property} keyframe at ${formattedPlayhead}`}
                          onClick={() => onQuickKeyframeTrack(track)}
                        >
                          ◆
                        </button>
                        <button
                          type="button"
                          class="mt-mini-btn mt-danger-btn"
                          aria-label={`Remove ${track.property} track`}
                          title="Remove property track"
                          onClick={() => onRemoveTrack(track)}
                        >
                          ×
                        </button>
                      </div>

                      <div
                        class="mt-lane"
                        onDblClick={(event) => onLaneDoubleClick(event, track)}
                        title="Double-click to insert a keyframe"
                      >
                        <div class="mt-lane-track">
                          {track.keyframes.length >= 2 &&
                            track.keyframes.slice(0, -1).map((startKf, segIdx) => {
                              const endKf = track.keyframes[segIdx + 1];
                              const segLeft = (startKf.timeMs / Math.max(1, durationMs)) * 100;
                              const segWidth = ((endKf.timeMs - startKf.timeMs) / Math.max(1, durationMs)) * 100;
                              const isSegSelected =
                                graphEditorOpen &&
                                activeTrackSelection?.track.id === track.id &&
                                activeTrackSelection.keyframe.id === endKf.id;
                              return (
                                <button
                                  key={`seg-${startKf.id}-${endKf.id}`}
                                  type="button"
                                  class={`mt-lane-segment${isSegSelected ? ' is-active' : ''}`}
                                  style={{ left: `${segLeft}%`, width: `${segWidth}%` }}
                                  aria-label={`Edit ${track.property} easing curve from ${startKf.timeMs}ms to ${endKf.timeMs}ms (${formatEasingLabel(endKf.easing)})`}
                                  title={`${track.property} easing: ${formatEasingLabel(endKf.easing)} — click to open Graph Editor`}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onOpenGraphEditor({ kind: 'track', trackId: track.id, keyframeId: endKf.id });
                                  }}
                                />
                              );
                            })}
                          {track.keyframes.map((kf) => {
                            const leftPct = (kf.timeMs / Math.max(1, durationMs)) * 100;
                            const isSelected = activeTrackSelection?.track.id === track.id
                              && activeTrackSelection.keyframe.id === kf.id;
                            return (
                              <button
                                key={kf.id}
                                type="button"
                                class={`mt-keyframe ${isSelected ? 'selected' : ''}`}
                                style={{ left: `${leftPct}%` }}
                                aria-label={`Keyframe ${targetNode?.name ?? track.targetNodeId} ${track.property} at ${kf.timeMs}ms (${kf.value})`}
                                title={`${track.property}: ${kf.value} @ ${kf.timeMs}ms (${formatEasingLabel(kf.easing)}) — drag to re-time`}
                                onPointerDown={(event) => onKeyframePointerDown(event, track, kf)}
                                onContextMenu={(event) => {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  onOpenContextMenu({
                                    x: event.clientX,
                                    y: event.clientY,
                                    target: { kind: 'keyframe', track, keyframe: kf },
                                  });
                                }}
                              />
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })}
                {isExpanded && group.motionPath && pathShapeKeyframes.length > 0 && (() => {
                  const mpBinding = group.motionPath!;
                  const isSelectedPathShape =
                    activePathShapeSelection?.binding.targetNodeId === mpBinding.targetNodeId;
                  return (
                    <div
                      key={`path-shape-${mpBinding.id}`}
                      role="listitem"
                      class={`mt-track-grid-row mt-subtrack-row mt-path-shape-subtrack ${isSelectedPathShape ? 'selected' : ''}`}
                      data-testid="mt-path-shape-subtrack"
                    >
                      <div class="mt-track-row mt-subtrack-label-cell">
                        <button
                          type="button"
                          class="mt-track-target"
                          onClick={() => targetNode && onSelectCanvasNode(targetNode.id)}
                          title="Animated Motion Path geometry keyframes"
                        >
                          <span class="mt-track-prop-code mt-path-shape-prop-label">Path Shape</span>
                        </button>
                        <span class="mt-track-value" title="Number of Motion Path shape keyframes">
                          {pathShapeKeyframes.length} {pathShapeKeyframes.length === 1 ? 'key' : 'keys'}
                        </span>
                        <button
                          type="button"
                          class="mt-mini-btn"
                          aria-label={`Insert Motion Path shape keyframe for ${targetNode?.name ?? group.targetNodeId}`}
                          title={`Capture Motion Path shape key at ${formattedPlayhead}`}
                          onClick={() => onQuickKeyframePathShape(mpBinding)}
                        >
                          ◆
                        </button>
                        <button
                          type="button"
                          class="mt-mini-btn mt-danger-btn"
                          aria-label={`Clear Motion Path shape keyframes for ${targetNode?.name ?? group.targetNodeId}`}
                          title="Clear all Motion Path shape keyframes"
                          onClick={() => onClearPathShapeKeyframes(mpBinding)}
                        >
                          ×
                        </button>
                      </div>

                      <div
                        class="mt-lane"
                        onDblClick={(event) => onPathShapeLaneDoubleClick(event, mpBinding)}
                        title="Double-click to insert a Motion Path shape keyframe"
                      >
                        <div class="mt-lane-track">
                          {pathShapeKeyframes.length >= 2 &&
                            pathShapeKeyframes.slice(0, -1).map((startKf, segIdx) => {
                              const endKf = pathShapeKeyframes[segIdx + 1];
                              const segLeft = (startKf.timeMs / Math.max(1, durationMs)) * 100;
                              const segWidth = ((endKf.timeMs - startKf.timeMs) / Math.max(1, durationMs)) * 100;
                              const isSegSelected =
                                graphEditorOpen &&
                                activePathShapeSelection?.binding.targetNodeId === mpBinding.targetNodeId &&
                                activePathShapeSelection.keyframe.id === endKf.id;
                              return (
                                <button
                                  key={`pseg-${startKf.id}-${endKf.id}`}
                                  type="button"
                                  class={`mt-lane-segment mt-lane-segment-path-shape${isSegSelected ? ' is-active' : ''}`}
                                  style={{ left: `${segLeft}%`, width: `${segWidth}%` }}
                                  aria-label={`Edit Path Shape easing curve from ${startKf.timeMs}ms to ${endKf.timeMs}ms (${formatEasingLabel(endKf.easing ?? 'ease-in-out')})`}
                                  title={`Path Shape easing: ${formatEasingLabel(endKf.easing ?? 'ease-in-out')} — click to open Graph Editor`}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onOpenGraphEditor({
                                      kind: 'path-shape',
                                      targetNodeId: mpBinding.targetNodeId,
                                      keyframeId: endKf.id,
                                    });
                                  }}
                                />
                              );
                            })}
                          {pathShapeKeyframes.map((pkf) => {
                            const leftPct = (pkf.timeMs / Math.max(1, durationMs)) * 100;
                            const isSelected =
                              activePathShapeSelection?.binding.targetNodeId === mpBinding.targetNodeId &&
                              activePathShapeSelection.keyframe.id === pkf.id;
                            return (
                              <button
                                key={pkf.id}
                                type="button"
                                class={`mt-keyframe mt-keyframe-path-shape ${isSelected ? 'selected' : ''}`}
                                data-testid="mt-path-shape-keyframe"
                                style={{ left: `${leftPct}%` }}
                                aria-label={`Path Shape keyframe ${targetNode?.name ?? mpBinding.targetNodeId} at ${pkf.timeMs}ms (${pkf.points.length} anchors)`}
                                title={`Path Shape (${pkf.points.length} pts) @ ${pkf.timeMs}ms (${formatEasingLabel(pkf.easing ?? 'ease-in-out')}) — drag to re-time`}
                                onPointerDown={(event) => onPathShapeKeyframePointerDown(event, mpBinding, pkf)}
                                onContextMenu={(event) => {
                                  event.preventDefault();
                                  event.stopPropagation();
                                  onOpenContextMenu({
                                    x: event.clientX,
                                    y: event.clientY,
                                    target: { kind: 'path-shape-keyframe', binding: mpBinding, keyframe: pkf },
                                  });
                                }}
                              />
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
