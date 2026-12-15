import { createPortal } from 'preact/compat';
import type { JSX, RefObject } from 'preact';
import type {
  AnimatableProperty,
  AnimationClip,
  AnimationEasing,
  ComponentDefinition,
  DesignNode,
} from '../../core/document/types';
import {
  ANIMATABLE_PROPERTIES,
  ANIMATABLE_PROPERTY_META,
  MOTION_PRESETS,
  formatEasingLabel,
  type MotionPresetDefinition,
} from '../../engines/animation';
import {
  EasingCurveMiniSvg,
  MotionGraphEditor,
  type MotionGraphEditorProps,
} from './MotionGraphEditor';
import { useStudioPortalContainer } from '../../shared/ui/portalHost';
import {
  MotionTimelineMorphInspector,
  type MotionTimelineMorphInspectorProps,
} from './MotionTimelineMorphInspector';
import {
  MotionTimelineTrackLanes,
  type MotionTimelineTrackLanesProps,
} from './MotionTimelineTrackLanes';
import { PathStudioControls, type PathStudioControlsProps } from './PathStudioControls';
import {
  StudioContextMenu,
  type StudioContextMenuEntry,
  type StudioContextMenuPosition,
} from './StudioContextMenu';
import { StudioIcon } from './StudioIcon';
import { MotionTimelineScrollControls } from './MotionTimelineScrollControls';
import type { BoneTimelineModeSwitcherProps } from './BoneAnimationTimeline';

export interface MotionTimelineTickMark {
  ms: number;
  pct: number;
  label: string;
}

export interface MotionTimelineHeaderComponentMorphOption {
  component: Pick<ComponentDefinition, 'id' | 'name'>;
  info: {
    supported: boolean;
    isAnimated: boolean;
    keyframeCount: number;
    reason?: string;
  };
}

export interface MotionTimelineDockProps {
  pathStudioOpen: boolean;
  onKeyDown: (event: JSX.TargetedKeyboardEvent<HTMLElement>) => void;
  onFocusStudio?: () => void;
  onContextMenu: (event: JSX.TargetedMouseEvent<HTMLElement>) => void;
}

export interface MotionTimelineHeaderProps {
  workspaceScope: 'main' | 'component';
  activePageName: string;
  modeSwitcher?: BoneTimelineModeSwitcherProps;
  pageClips: readonly AnimationClip[];
  activeClip: AnimationClip | null;
  presetsAnchorRef?: RefObject<HTMLDivElement>;
  presetsMenuRef?: RefObject<HTMLDivElement>;
  presetsOpen: boolean;
  presetsCoords: { x: number; y: number } | null;
  presets?: readonly MotionPresetDefinition[];
  autoKeyEnabled: boolean;
  isPlaying: boolean;
  formattedPlayhead: string;
  formattedDuration: string;
  pathStudioOpen: boolean;
  hasPathStudioContent: boolean;
  canKeyframePathMorph: boolean;
  selectedMorphInfo: { supported: boolean; message: string };
  canImportMorphFromComponent: boolean;
  componentMorphOptions: readonly MotionTimelineHeaderComponentMorphOption[];
  hasSelectedNodes: boolean;
  canOpenMotionExport: boolean;
  moreAnchorRef?: RefObject<HTMLDivElement>;
  moreMenuRef?: RefObject<HTMLDivElement>;
  moreOpen: boolean;
  moreCoords: { x: number; y: number } | null;
  onSelectClip: (clipId: string) => void;
  onCreateClip: () => void;
  onTogglePresets: () => void;
  onApplyPreset: (presetId: MotionPresetDefinition['id']) => void;
  onToggleAutoKey: () => void;
  onTogglePlay: () => void;
  onStop: () => void;
  onToggleLoop: () => void;
  onDurationChange: (rawValue: string) => void;
  onTogglePathStudio: () => void;
  scrollSettingsOpen?: boolean;
  onToggleScrollSettings?: () => void;
  onKeyframePathMorph?: () => void;
  onImportMorphFromComponentById?: (componentId: string) => void;
  onKeyframeSelected: () => void;
  onOpenMotionExport?: () => void;
  onToggleMore: () => void;
  onToggleAutoplay: () => void;
  onOpenLivePreview: () => void;
  onDeleteClip: () => void;
  onClose: () => void;
}

export interface MotionTimelineAddTrackProps {
  nodes: readonly DesignNode[];
  hasActiveClip: boolean;
  selectedNodeId: string;
  selectedProperty: AnimatableProperty;
  nodeHasMotionPath: boolean;
  onSelectNodeId: (nodeId: string) => void;
  onSelectProperty: (property: AnimatableProperty) => void;
  onAddTrack: () => void;
}

export interface MotionTimelineRulerProps {
  rulerRef?: RefObject<HTMLDivElement>;
  rulerTrackRef?: RefObject<HTMLDivElement>;
  durationMs: number;
  playheadMs: number;
  playheadPct: number;
  tickMarks: readonly MotionTimelineTickMark[];
  onPointerDown: (event: JSX.TargetedPointerEvent<HTMLDivElement>) => void;
  onContextMenu: (event: JSX.TargetedMouseEvent<HTMLDivElement>) => void;
  onKeyDown: (event: JSX.TargetedKeyboardEvent<HTMLDivElement>) => void;
}

export type MotionTimelineInspectorState =
  | {
      kind: 'track';
      targetName: string;
      propertyLabel: string;
      propertyKind: 'morph' | 'color' | 'number';
      propertyMeta: {
        step?: number;
        min?: number;
        max?: number;
        unit?: string;
      };
      keyframeTimeMs: number;
      keyframeValue: number | string;
      keyframeEasing: AnimationEasing;
      morphInspectorProps: MotionTimelineMorphInspectorProps | null;
      onTimeChange: (timeMs: number) => void;
      onColorInput: (value: string) => void;
      onColorTextChange: (value: string) => void;
      onNumberValueChange: (value: number) => void;
    }
  | {
      kind: 'layer';
      targetName: string;
      trackCount: number;
      timeMs: number;
      easing: AnimationEasing;
      onTimeChange: (timeMs: number) => void;
    }
  | {
      kind: 'path-shape';
      targetName: string;
      pointCount: number;
      timeMs: number;
      easing: AnimationEasing;
      onTimeChange: (timeMs: number) => void;
    }
  | {
      kind: 'empty';
    };

export interface MotionTimelineInspectorProps {
  state: MotionTimelineInspectorState;
  durationMs: number;
  autoKeyEnabled: boolean;
  graphEditorOpen: boolean;
  onToggleGraphEditor: () => void;
  onDeleteSelectedKeyframe: () => void;
}

export interface MotionTimelineContextMenuViewProps {
  position: StudioContextMenuPosition | null;
  entries: readonly StudioContextMenuEntry[];
  onClose: () => void;
}

export interface MotionTimelineViewProps {
  dock: MotionTimelineDockProps;
  header: MotionTimelineHeaderProps;
  pathStudio: {
    open: boolean;
    props: PathStudioControlsProps;
  };
  addTrack: MotionTimelineAddTrackProps;
  ruler: MotionTimelineRulerProps;
  trackLanes: MotionTimelineTrackLanesProps;
  inspector: MotionTimelineInspectorProps;
  scrollControls?: {
    open: boolean;
    activeClip: AnimationClip | null;
    nodes: readonly DesignNode[];
    selectedNodeIds: readonly string[];
    onUpdateClip: (nextClip: AnimationClip, description?: string, coalesceKey?: string) => void;
    onClose: () => void;
  };
  graphEditor: MotionGraphEditorProps | null;
  contextMenu: MotionTimelineContextMenuViewProps;
}

export function MotionTimelineView({
  dock,
  header,
  pathStudio,
  addTrack,
  ruler,
  trackLanes,
  inspector,
  scrollControls,
  graphEditor,
  contextMenu,
}: MotionTimelineViewProps) {
  const portalHost = useStudioPortalContainer();
  const presetsList = header.presets ?? MOTION_PRESETS;
  const inspectorState = inspector.state;

  return (
    <section
      class={`motion-timeline-dock${dock.pathStudioOpen ? ' has-path-studio' : ''}`}
      aria-label="Motion Timeline Studio"
      data-testid="motion-timeline"
      tabIndex={-1}
      onKeyDown={dock.onKeyDown}
      onPointerDown={() => dock.onFocusStudio?.()}
      onFocus={() => dock.onFocusStudio?.()}
      onContextMenu={dock.onContextMenu}
    >
      <header class="mt-header">
        <div class="mt-header-group mt-clip-controls">
          {header.modeSwitcher && (
            <div class="mt-mode-switch" role="tablist" aria-label="Timeline mode">
              <button
                type="button"
                role="tab"
                aria-selected={header.modeSwitcher.activeMode === 'motion'}
                class={`mt-mode-tab${header.modeSwitcher.activeMode === 'motion' ? ' is-active' : ''}`}
                data-testid="timeline-tab-motion"
                onClick={() => header.modeSwitcher?.onChangeMode('motion')}
              >
                Motion
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={header.modeSwitcher.activeMode === 'bones'}
                class={`mt-mode-tab${header.modeSwitcher.activeMode === 'bones' ? ' is-active' : ''}`}
                data-testid="timeline-tab-bones"
                onClick={() => header.modeSwitcher?.onChangeMode('bones')}
              >
                Bones{header.modeSwitcher.rigCount > 0 ? ` (${header.modeSwitcher.rigCount})` : ''}
              </button>
              {header.modeSwitcher.hasStateMachine !== false && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={header.modeSwitcher.activeMode === 'state-machine'}
                  class={`mt-mode-tab${header.modeSwitcher.activeMode === 'state-machine' ? ' is-active' : ''}`}
                  data-testid="timeline-tab-state-machine"
                  onClick={() => header.modeSwitcher?.onChangeMode('state-machine')}
                >
                  State Machine{header.modeSwitcher.stateMachineCount ? ` (${header.modeSwitcher.stateMachineCount})` : ''}
                </button>
              )}
            </div>
          )}
          <span class="mt-brand-label">
            <StudioIcon name="motion" />
            <span>Motion</span>
            {header.workspaceScope === 'component' && (
              <span class="mt-scope-badge" data-testid="motion-component-badge" title="Component Master Animation">
                COMP
              </span>
            )}
          </span>

          <select
            class="mt-select mt-clip-select"
            aria-label="Active animation clip"
            value={header.activeClip?.id ?? ''}
            disabled={header.pageClips.length === 0}
            onChange={(event) => header.onSelectClip(event.currentTarget.value)}
          >
            {header.pageClips.length === 0 ? (
              <option value="">No clips on {header.activePageName}</option>
            ) : (
              header.pageClips.map((clip) => (
                <option key={clip.id} value={clip.id}>
                  {clip.name} ({clip.tracks.length})
                </option>
              ))
            )}
          </select>

          <button type="button" class="mt-btn" onClick={header.onCreateClip} title="Create a new empty animation clip">
            + Clip
          </button>

          <div class="mt-presets-anchor" ref={header.presetsAnchorRef}>
            <button
              type="button"
              class={`mt-btn ${header.presetsOpen ? 'active' : ''}`}
              aria-haspopup="menu"
              aria-expanded={header.presetsOpen}
              data-testid="motion-presets-btn"
              onClick={header.onTogglePresets}
              title="Create a clip from a built-in motion preset"
            >
              Presets ▾
            </button>
            {header.presetsOpen && (() => {
              const menu = (
                <div
                  ref={header.presetsMenuRef}
                  class="mt-presets-menu"
                  role="menu"
                  aria-label="Motion presets"
                  data-testid="motion-presets-menu"
                  style={
                    header.presetsCoords
                      ? { position: 'fixed', left: `${header.presetsCoords.x}px`, top: `${header.presetsCoords.y}px` }
                      : { position: 'fixed', left: '-9999px', top: '-9999px' }
                  }
                >
                  {presetsList.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      role="menuitem"
                      class="mt-preset-item"
                      onClick={() => header.onApplyPreset(preset.id)}
                    >
                      <strong>{preset.name}</strong>
                      <span>{preset.description}</span>
                    </button>
                  ))}
                </div>
              );
              return portalHost ? createPortal(menu, portalHost) : menu;
            })()}
          </div>
        </div>

        <div class="mt-header-group mt-transport" role="group" aria-label="Playback transport">
          <button
            type="button"
            class={`mt-toggle-btn mt-autokey-btn ${header.autoKeyEnabled ? 'is-recording' : ''}`}
            aria-pressed={header.autoKeyEnabled}
            data-testid="motion-autokey-toggle"
            title={
              header.autoKeyEnabled
                ? 'Auto-Key ON: Scrub the playhead, then move, resize, rotate, or recolor objects directly on Canvas or Inspector to automatically add keyframes.'
                : 'Auto-Key OFF: Enable to automatically record keyframes when editing objects on Canvas or Inspector.'
            }
            onClick={header.onToggleAutoKey}
          >
            <span class="mt-autokey-dot" aria-hidden="true" />
            <span>Auto-Key</span>
          </button>

          <button
            type="button"
            class={`mt-icon-btn mt-play-btn ${header.isPlaying ? 'playing' : ''}`}
            disabled={!header.activeClip}
            aria-label={header.isPlaying ? 'Pause animation' : 'Play animation'}
            title={header.isPlaying ? 'Pause (Space)' : 'Play (Space)'}
            onClick={header.onTogglePlay}
          >
            <StudioIcon name={header.isPlaying ? 'pause' : 'play'} />
          </button>
          <button
            type="button"
            class="mt-icon-btn"
            disabled={!header.activeClip}
            aria-label="Stop and rewind"
            title="Stop & reset canvas pose (Home)"
            onClick={header.onStop}
          >
            <StudioIcon name="stop" />
          </button>
          <button
            type="button"
            class={`mt-icon-btn ${header.activeClip?.loop ? 'active' : ''}`}
            disabled={!header.activeClip}
            aria-pressed={Boolean(header.activeClip?.loop)}
            aria-label="Toggle loop playback"
            title="Loop playback"
            onClick={header.onToggleLoop}
          >
            <StudioIcon name="loop" />
          </button>

          <span class="mt-timecode" data-testid="motion-timecode">
            {header.formattedPlayhead} / {header.formattedDuration}
          </span>

          {header.activeClip && (
            <label class="mt-duration-field" title="Clip duration in milliseconds">
              <span>Dur</span>
              <input
                type="number"
                min={100}
                max={60000}
                step={100}
                aria-label="Clip duration (ms)"
                value={header.activeClip.durationMs}
                onChange={(event) => header.onDurationChange(event.currentTarget.value)}
              />
              <span>ms</span>
            </label>
          )}
        </div>

        <div class="mt-header-group mt-header-actions">
          <button
            type="button"
            class={`mt-btn mt-path-studio-btn${header.pathStudioOpen ? ' active' : ''}`}
            aria-pressed={header.pathStudioOpen}
            data-testid="timeline-path-studio-btn"
            title="Open FOLIO Path Studio (Motion Path, Shape Morph, Trim Path)"
            onClick={header.onTogglePathStudio}
          >
            Path Studio
            {header.hasPathStudioContent && <span class="ps-header-dot" aria-hidden="true" />}
          </button>
          <button
            type="button"
            class={`mt-btn mt-scroll-trigger-btn${header.scrollSettingsOpen || header.activeClip?.scrollTrigger?.enabled ? ' active' : ''}`}
            disabled={!header.activeClip}
            aria-expanded={Boolean(header.scrollSettingsOpen)}
            aria-pressed={Boolean(header.activeClip?.scrollTrigger?.enabled)}
            data-testid="timeline-scroll-trigger-btn"
            title="Connect this Motion clip to page scrolling"
            onClick={() => header.onToggleScrollSettings?.()}
          >
            Scroll Link
          </button>
          {header.canKeyframePathMorph && header.onKeyframePathMorph && (
            <button
              type="button"
              class="mt-btn mt-morph-btn"
              data-testid="timeline-keyframe-morph-btn"
              disabled={!header.selectedMorphInfo.supported}
              title={header.selectedMorphInfo.message}
              onClick={header.onKeyframePathMorph}
            >
              + Morph
            </button>
          )}
          {header.canImportMorphFromComponent &&
            header.onImportMorphFromComponentById &&
            header.componentMorphOptions.length > 0 && (
              <select
                class="mt-select mt-morph-component-select"
                aria-label="Add Shape Morph from Component"
                data-testid="timeline-morph-from-component-select"
                value=""
                disabled={!header.selectedMorphInfo.supported}
                title={
                  header.selectedMorphInfo.supported
                    ? 'Import a static shape or animated SVG morph sequence from a saved component into the selected object (same node ID preserved)'
                    : header.selectedMorphInfo.message
                }
                onChange={(event) => {
                  const componentId = event.currentTarget.value;
                  event.currentTarget.value = '';
                  if (!componentId) return;
                  header.onImportMorphFromComponentById?.(componentId);
                }}
              >
                <option value="">From Comp…</option>
                {header.componentMorphOptions.map(({ component, info }) => (
                  <option
                    key={component.id}
                    value={component.id}
                    disabled={!info.supported}
                    title={info.reason}
                  >
                    {!info.supported
                      ? `${component.name} (no vector shape)`
                      : info.isAnimated
                        ? `✦ ${component.name} (Anim SVG · ${info.keyframeCount} kf)`
                        : `◇ ${component.name}`}
                  </option>
                ))}
              </select>
            )}
          <button
            type="button"
            class="mt-btn"
            disabled={!header.hasSelectedNodes}
            title={
              header.hasSelectedNodes
                ? 'Keyframe all properties of selected layers at the current playhead (K)'
                : 'Select a layer on the canvas first'
            }
            onClick={header.onKeyframeSelected}
          >
            + Key
          </button>
          {header.canOpenMotionExport && header.onOpenMotionExport && (
            <button
              type="button"
              class="mt-btn mt-export-btn"
              data-testid="motion-export-btn"
              onClick={header.onOpenMotionExport}
              title="Export animation as MP4, MOV (H.264 / Alpha), WebM, GIF, PNG Sequence ZIP, Animated SVG, HTML5, CSS, or JSON"
            >
              Export…
            </button>
          )}
          <div class="mt-more-anchor" ref={header.moreAnchorRef}>
            <button
              type="button"
              class={`mt-btn${header.moreOpen ? ' active' : ''}`}
              aria-haspopup="menu"
              aria-expanded={header.moreOpen}
              data-testid="motion-more-btn"
              title="More clip actions (Autoplay, Live Preview, Delete Clip)"
              onClick={header.onToggleMore}
            >
              More ▾
            </button>
            {header.moreOpen && (() => {
              const menu = (
                <div
                  ref={header.moreMenuRef}
                  class="mt-more-menu"
                  role="menu"
                  aria-label="More motion clip actions"
                  data-testid="motion-more-menu"
                  style={
                    header.moreCoords
                      ? {
                          position: 'fixed',
                          left: `${header.moreCoords.x}px`,
                          top: `${header.moreCoords.y}px`,
                          right: 'auto',
                          bottom: 'auto',
                        }
                      : {
                          position: 'fixed',
                          left: '-9999px',
                          top: '-9999px',
                          right: 'auto',
                          bottom: 'auto',
                        }
                  }
                >
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={Boolean(header.activeClip?.autoplay)}
                    disabled={!header.activeClip}
                    class={`studio-opt-popover-item${header.activeClip?.autoplay ? ' is-active' : ''}`}
                    onClick={header.onToggleAutoplay}
                  >
                    <span>Autoplay on Page Load</span>
                    {header.activeClip?.autoplay && <span aria-hidden="true">✓</span>}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    class="studio-opt-popover-item"
                    onClick={header.onOpenLivePreview}
                  >
                    <span>Test in Live Preview</span>
                  </button>
                  {header.activeClip && (
                    <>
                      <div class="studio-opt-popover-divider" role="separator" />
                      <button
                        type="button"
                        role="menuitem"
                        class="studio-opt-popover-item is-danger"
                        onClick={header.onDeleteClip}
                      >
                        <span>Delete Active Clip</span>
                      </button>
                    </>
                  )}
                </div>
              );
              return portalHost ? createPortal(menu, portalHost) : menu;
            })()}
          </div>
          <button
            type="button"
            class="mt-icon-btn"
            aria-label="Close Motion Timeline"
            title="Close Motion Timeline"
            onClick={header.onClose}
          >
            ✕
          </button>
        </div>
      </header>

      {scrollControls?.open && (
        <MotionTimelineScrollControls
          activeClip={scrollControls.activeClip}
          nodes={scrollControls.nodes}
          selectedNodeIds={scrollControls.selectedNodeIds}
          onUpdateClip={scrollControls.onUpdateClip}
          onClose={scrollControls.onClose}
        />
      )}

      {pathStudio.open && <PathStudioControls {...pathStudio.props} />}

      <div class="mt-body">
        <div class="mt-grid-header">
          <div class="mt-add-track-bar">
            <select
              class="mt-select mt-node-select"
              aria-label="Target layer for new track"
              value={addTrack.selectedNodeId}
              disabled={!addTrack.hasActiveClip || addTrack.nodes.length === 0}
              onChange={(event) => addTrack.onSelectNodeId(event.currentTarget.value)}
            >
              {addTrack.nodes.map((node) => (
                <option key={node.id} value={node.id}>
                  {node.name}
                </option>
              ))}
            </select>
            <select
              class="mt-select mt-prop-select"
              aria-label="Animatable property"
              value={addTrack.selectedProperty}
              disabled={!addTrack.hasActiveClip}
              onChange={(event) => addTrack.onSelectProperty(event.currentTarget.value as AnimatableProperty)}
            >
              {ANIMATABLE_PROPERTIES.map((prop) => {
                const lockedByPath = addTrack.nodeHasMotionPath && (prop === 'x' || prop === 'y');
                return (
                  <option key={prop} value={prop} disabled={lockedByPath}>
                    {lockedByPath
                      ? `${ANIMATABLE_PROPERTY_META[prop].label} (Motion Path)`
                      : ANIMATABLE_PROPERTY_META[prop].label}
                  </option>
                );
              })}
            </select>
            <button
              type="button"
              class="mt-btn mt-add-track-btn"
              disabled={
                !addTrack.hasActiveClip ||
                !addTrack.selectedNodeId ||
                (addTrack.nodeHasMotionPath && (addTrack.selectedProperty === 'x' || addTrack.selectedProperty === 'y'))
              }
              onClick={addTrack.onAddTrack}
              title="Add property animation track"
            >
              + Track
            </button>
          </div>

          <div
            ref={ruler.rulerRef}
            class="mt-ruler"
            role="slider"
            aria-label="Timeline playhead"
            aria-valuemin={0}
            aria-valuemax={ruler.durationMs}
            aria-valuenow={ruler.playheadMs}
            tabIndex={0}
            onPointerDown={ruler.onPointerDown}
            onContextMenu={ruler.onContextMenu}
            onKeyDown={ruler.onKeyDown}
          >
            <div ref={ruler.rulerTrackRef} class="mt-ruler-track">
              {ruler.tickMarks.map((tick, idx) => (
                <div
                  key={tick.ms}
                  class={`mt-ruler-tick ${idx === ruler.tickMarks.length - 1 ? 'is-end' : ''}`}
                  style={{ left: `${tick.pct}%` }}
                >
                  <span>{tick.label}</span>
                </div>
              ))}
              <div class="mt-playhead-cap" style={{ left: `${ruler.playheadPct}%` }} />
            </div>
          </div>
        </div>

        <MotionTimelineTrackLanes {...trackLanes} />
      </div>

      <footer class="mt-inspector-strip" aria-label="Selected keyframe inspector">
        {inspectorState.kind === 'track' ? (
          <>
            <span class="mt-inspector-target">
              <strong>{inspectorState.targetName}</strong>
              <span>· {inspectorState.propertyLabel}</span>
            </span>

            <label class="mt-inspector-field">
              <span>Time</span>
              <input
                type="number"
                min={0}
                max={inspector.durationMs}
                step={10}
                aria-label="Keyframe time (ms)"
                value={inspectorState.keyframeTimeMs}
                onChange={(event) => {
                  const val = Number.parseInt(event.currentTarget.value, 10);
                  if (Number.isFinite(val)) inspectorState.onTimeChange(val);
                }}
              />
              <span>ms</span>
            </label>

            {inspectorState.propertyKind === 'morph' && inspectorState.morphInspectorProps ? (
              <MotionTimelineMorphInspector {...inspectorState.morphInspectorProps} />
            ) : inspectorState.propertyKind === 'color' ? (
              <label class="mt-inspector-field">
                <span>{inspectorState.propertyLabel}</span>
                <input
                  type="color"
                  aria-label="Keyframe color"
                  value={
                    typeof inspectorState.keyframeValue === 'string' &&
                    /^#[0-9a-fA-F]{6}$/.test(inspectorState.keyframeValue)
                      ? inspectorState.keyframeValue
                      : '#7c6ff7'
                  }
                  onInput={(event) => inspectorState.onColorInput(event.currentTarget.value)}
                />
                <input
                  type="text"
                  class="mt-hex-input"
                  aria-label="Keyframe hex color"
                  value={String(inspectorState.keyframeValue)}
                  onChange={(event) => inspectorState.onColorTextChange(event.currentTarget.value.trim())}
                />
              </label>
            ) : (
              <label class="mt-inspector-field">
                <span>Value</span>
                <input
                  type="number"
                  step={inspectorState.propertyMeta.step}
                  min={inspectorState.propertyMeta.min}
                  max={inspectorState.propertyMeta.max}
                  aria-label="Keyframe value"
                  value={Number(inspectorState.keyframeValue)}
                  onChange={(event) => {
                    const val = Number.parseFloat(event.currentTarget.value);
                    if (Number.isFinite(val)) inspectorState.onNumberValueChange(val);
                  }}
                />
                {inspectorState.propertyMeta.unit && <span>{inspectorState.propertyMeta.unit}</span>}
              </label>
            )}

            <div class="mt-inspector-field">
              <span>Easing</span>
              <button
                type="button"
                class={`mt-easing-curve-btn${inspector.graphEditorOpen ? ' is-active' : ''}`}
                aria-label="Keyframe easing curve"
                title="Open Easing Graph Editor (Bezier & Multi-Point)"
                aria-expanded={inspector.graphEditorOpen}
                data-testid="motion-easing-curve-btn"
                onClick={inspector.onToggleGraphEditor}
              >
                <EasingCurveMiniSvg easing={inspectorState.keyframeEasing} width={28} height={18} />
                <span>{formatEasingLabel(inspectorState.keyframeEasing)}</span>
              </button>
            </div>

            <button
              type="button"
              class="mt-btn mt-danger-btn mt-inspector-delete"
              onClick={inspector.onDeleteSelectedKeyframe}
            >
              Delete Keyframe
            </button>
          </>
        ) : inspectorState.kind === 'layer' ? (
          <>
            <span class="mt-inspector-target">
              <strong>{inspectorState.targetName}</strong>
              <span>· Full Pose ({inspectorState.trackCount} props)</span>
            </span>

            <label class="mt-inspector-field">
              <span>Time</span>
              <input
                type="number"
                min={0}
                max={inspector.durationMs}
                step={10}
                aria-label="Layer keyframe time (ms)"
                value={inspectorState.timeMs}
                onChange={(event) => {
                  const val = Number.parseInt(event.currentTarget.value, 10);
                  if (Number.isFinite(val)) inspectorState.onTimeChange(val);
                }}
              />
              <span>ms</span>
            </label>

            <div class="mt-inspector-field">
              <span>Easing</span>
              <button
                type="button"
                class={`mt-easing-curve-btn${inspector.graphEditorOpen ? ' is-active' : ''}`}
                aria-label="Keyframe easing curve"
                title="Open Easing Graph Editor (Bezier & Multi-Point)"
                aria-expanded={inspector.graphEditorOpen}
                data-testid="motion-easing-curve-btn"
                onClick={inspector.onToggleGraphEditor}
              >
                <EasingCurveMiniSvg easing={inspectorState.easing} width={28} height={18} />
                <span>{formatEasingLabel(inspectorState.easing)}</span>
              </button>
            </div>

            <button
              type="button"
              class="mt-btn mt-danger-btn mt-inspector-delete"
              onClick={inspector.onDeleteSelectedKeyframe}
            >
              Delete Pose
            </button>
          </>
        ) : inspectorState.kind === 'path-shape' ? (
          <>
            <span class="mt-inspector-target">
              <strong>{inspectorState.targetName}</strong>
              <span>· Path Shape ({inspectorState.pointCount} pts)</span>
            </span>

            <label class="mt-inspector-field">
              <span>Time</span>
              <input
                type="number"
                min={0}
                max={inspector.durationMs}
                step={10}
                aria-label="Path Shape keyframe time (ms)"
                value={inspectorState.timeMs}
                onChange={(event) => {
                  const val = Number.parseInt(event.currentTarget.value, 10);
                  if (Number.isFinite(val)) inspectorState.onTimeChange(val);
                }}
              />
              <span>ms</span>
            </label>

            <div class="mt-inspector-field">
              <span>Easing</span>
              <button
                type="button"
                class={`mt-easing-curve-btn${inspector.graphEditorOpen ? ' is-active' : ''}`}
                aria-label="Path Shape keyframe easing curve"
                title="Open Easing Graph Editor"
                aria-expanded={inspector.graphEditorOpen}
                data-testid="motion-easing-curve-btn"
                onClick={inspector.onToggleGraphEditor}
              >
                <EasingCurveMiniSvg easing={inspectorState.easing} width={28} height={18} />
                <span>{formatEasingLabel(inspectorState.easing)}</span>
              </button>
            </div>

            <button
              type="button"
              class="mt-btn mt-danger-btn mt-inspector-delete"
              onClick={inspector.onDeleteSelectedKeyframe}
            >
              Delete Path Key
            </button>
          </>
        ) : (
          <span class="mt-inspector-hint">
            {inspector.autoKeyEnabled
              ? 'Auto-Key ON · Scrub the ruler, edit any object or Modern Effect, or click a segment bar between keyframes to shape its Easing Curve.'
              : 'Scrub the ruler to preview · Click ◆ or any segment bar between keyframes to open the Easing Graph Editor'}
          </span>
        )}
      </footer>

      {graphEditor && <MotionGraphEditor {...graphEditor} />}

      <StudioContextMenu
        position={contextMenu.position}
        ariaLabel="Motion timeline actions"
        entries={contextMenu.entries}
        testId="motion-context-menu"
        onClose={contextMenu.onClose}
      />
    </section>
  );
}
