import type { JSX } from 'preact';
import type {
  AnimatableProperty,
  ComponentDefinition,
  TrimPathMode,
} from '../../core/document/types';
import {
  MORPH_SHAPE_PRESETS,
  type MorphShapePresetId,
} from '../../core/document/pathMorph';
import type { PathStudioLabelScrubOptions } from './PathStudioMotionTab';

export interface PathStudioComponentMorphOption {
  component: ComponentDefinition;
  info: {
    supported: boolean;
  };
}

export interface PathStudioMorphTabProps {
  targetNodeId: string;
  targetNodeName: string;
  playheadMs: number;
  morphTopologyBadge: string;
  morphSupported: boolean;
  morphSupportMessage?: string;
  componentMorphOptions: readonly PathStudioComponentMorphOption[];
  showMorphCorrespondence: boolean;
  hasActiveMorphKeyframe: boolean;
  activeMorphMatchMode: 'auto' | 'index';
  activeMorphReverse: boolean;
  startOffsetVal: number;
  onKeyframePathMorph?: () => void;
  onEditMorphPoints?: (nodeId: string) => void;
  onApplyMorphPreset: (presetId: MorphShapePresetId) => void;
  onImportMorphFromComponent?: (
    component: ComponentDefinition,
    options?: { targetNodeId?: string; atTimeMs?: number },
  ) => void;
  onToggleMorphCorrespondence?: () => void;
  onUpdateMorphOptions: (patch: {
    reverse?: boolean;
    startOffsetDelta?: number;
    matchMode?: 'auto' | 'index';
  }) => void;
}

export function PathStudioMorphTab({
  targetNodeId,
  targetNodeName,
  playheadMs,
  morphTopologyBadge,
  morphSupported,
  morphSupportMessage,
  componentMorphOptions,
  showMorphCorrespondence,
  hasActiveMorphKeyframe,
  activeMorphMatchMode,
  activeMorphReverse,
  startOffsetVal,
  onKeyframePathMorph,
  onEditMorphPoints,
  onApplyMorphPreset,
  onImportMorphFromComponent,
  onToggleMorphCorrespondence,
  onUpdateMorphOptions,
}: PathStudioMorphTabProps) {
  return (
    <div class="ps-groups" data-testid="path-studio-morph-content">
      {/* Group 1: Keyframes & Direct Point Editing */}
      <div class="ps-group">
        <span class="ps-group-label">Shape Keys</span>
        <span class="ps-target-label" title={targetNodeName}>
          {targetNodeName}
        </span>
        <span class="ps-status-tag" data-testid="ps-morph-topology">
          {morphTopologyBadge}
        </span>

        {!morphSupported ? (
          <span class="ps-hint">{morphSupportMessage}</span>
        ) : (
          <>
            {onKeyframePathMorph && (
              <button
                type="button"
                class="ps-btn ps-btn-accent"
                data-testid="ps-morph-add-key-btn"
                onClick={onKeyframePathMorph}
                title="Add a Shape Path geometry keyframe at the current playhead"
              >
                + Morph Key
              </button>
            )}

            {onEditMorphPoints && (
              <button
                type="button"
                class="ps-btn"
                data-testid="ps-morph-edit-points-btn"
                onClick={() => onEditMorphPoints(targetNodeId)}
                title="Switch to Direct Selection to animate individual anchor points and handles"
              >
                Edit Points
              </button>
            )}
          </>
        )}
      </div>

      {morphSupported && (
        <>
          {/* Group 2: Target Presets & Component Import */}
          <div class="ps-group">
            <span class="ps-group-label">Morph Target</span>
            <div class="ps-seg" role="group" aria-label="Shape morph target presets">
              {MORPH_SHAPE_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  class="ps-seg-btn"
                  data-testid={`ps-morph-preset-${preset.id}`}
                  title={`Morph into ${preset.label} at playhead`}
                  onClick={() => onApplyMorphPreset(preset.id)}
                >
                  {preset.label}
                </button>
              ))}
            </div>

            {onImportMorphFromComponent && componentMorphOptions.length > 0 && (
              <select
                class="ps-select"
                aria-label="Morph from saved component"
                value=""
                onChange={(event) => {
                  const compId = event.currentTarget.value;
                  event.currentTarget.value = '';
                  const entry = componentMorphOptions.find((c) => c.component.id === compId);
                  if (entry && entry.info.supported) {
                    onImportMorphFromComponent(entry.component, {
                      targetNodeId,
                      atTimeMs: playheadMs,
                    });
                  }
                }}
              >
                <option value="">From Comp…</option>
                {componentMorphOptions.map(({ component, info }) => (
                  <option key={component.id} value={component.id} disabled={!info.supported}>
                    {component.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Group 3: Correspondence & Winding */}
          <div class="ps-group">
            <span class="ps-group-label">Correspondence</span>

            {onToggleMorphCorrespondence && (
              <button
                type="button"
                class={`ps-toggle${showMorphCorrespondence ? ' is-active' : ''}`}
                aria-pressed={showMorphCorrespondence}
                data-testid="ps-morph-correspondence-toggle"
                title="Show numbered vertex indices (#1 green Start Vertex + winding direction arrow) on Canvas"
                onClick={onToggleMorphCorrespondence}
              >
                Vertex #
              </button>
            )}

            {hasActiveMorphKeyframe ? (
              <>
                <div class="ps-seg" role="group" aria-label="Vertex matching mode">
                  <button
                    type="button"
                    class={`ps-seg-btn${activeMorphMatchMode === 'auto' ? ' is-active' : ''}`}
                    data-testid="ps-morph-match-auto"
                    onClick={() => onUpdateMorphOptions({ matchMode: 'auto' })}
                  >
                    Auto Match
                  </button>
                  <button
                    type="button"
                    class={`ps-seg-btn${activeMorphMatchMode === 'index' ? ' is-active' : ''}`}
                    data-testid="ps-morph-match-index"
                    onClick={() => onUpdateMorphOptions({ matchMode: 'index' })}
                  >
                    Index
                  </button>
                </div>
                <button
                  type="button"
                  class={`ps-toggle${activeMorphReverse ? ' is-active' : ''}`}
                  aria-pressed={activeMorphReverse}
                  data-testid="ps-morph-reverse-btn"
                  title="Flip contour winding order (CW ↔ CCW) to prevent twist during morph"
                  onClick={() => onUpdateMorphOptions({ reverse: !activeMorphReverse })}
                >
                  Reverse
                </button>
                <div class="ps-seg" role="group" aria-label="Start vertex offset">
                  <button
                    type="button"
                    class="ps-seg-btn"
                    data-testid="ps-morph-start-prev"
                    title="Shift morph start vertex (#1) backward"
                    onClick={() => onUpdateMorphOptions({ startOffsetDelta: -1 })}
                  >
                    Start −
                  </button>
                  <button
                    type="button"
                    class="ps-seg-btn"
                    data-testid="ps-morph-start-next"
                    title="Shift morph start vertex (#1) forward"
                    onClick={() => onUpdateMorphOptions({ startOffsetDelta: 1 })}
                  >
                    Start +
                  </button>
                </div>
                {startOffsetVal !== 0 && (
                  <span class="ps-status-tag" data-testid="ps-morph-offset-badge">
                    Shift {startOffsetVal > 0 ? `+${startOffsetVal}` : startOffsetVal}
                  </span>
                )}
              </>
            ) : (
              <span class="ps-hint">Add a morph preset or keyframe to align start vertex &amp; winding.</span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export interface PathStudioTrimTabProps {
  targetNodeId: string;
  targetNodeName: string;
  trimSupported: boolean;
  activeTrimMode: TrimPathMode;
  trimStartVal: number;
  trimEndVal: number;
  trimOffsetVal: number;
  hasTrimTracks: boolean;
  preferredTrimGraphProp: AnimatableProperty;
  hasTrimStartKeyframe: boolean;
  hasTrimEndKeyframe: boolean;
  hasTrimOffsetKeyframe: boolean;
  hasStrokeWidthKeyframe: boolean;
  hasOpacityKeyframe: boolean;
  trimCapableCount: number;
  staggerMs: number;
  staggerOrder: 'selection' | 'reverse';
  onStartLabelScrub: (
    event: JSX.TargetedPointerEvent<HTMLSpanElement>,
    options: PathStudioLabelScrubOptions,
  ) => void;
  onApplyTrimPreset: (preset: 'draw-in' | 'draw-out' | 'traveling-dash') => void;
  onChangeTrimMode: (mode: TrimPathMode) => void;
  onSetTrimValue: (
    property: 'trimStart' | 'trimEnd' | 'trimOffset',
    rawValue: number,
    coalesceKey?: string,
  ) => void;
  onToggleTrimKeyframe: (property: AnimatableProperty) => void;
  onOpenSpeedCurve?: (
    nodeId: string,
    preferredProp?: AnimatableProperty,
    preferredView?: 'easing' | 'value' | 'speed',
  ) => void;
  onChangeStaggerMs: (nextMs: number) => void;
  onToggleStaggerOrder: () => void;
  onApplyTrimStagger: (preset: 'draw-in' | 'draw-out' | 'traveling-dash') => void;
}

export function PathStudioTrimTab({
  targetNodeId,
  targetNodeName,
  trimSupported,
  activeTrimMode,
  trimStartVal,
  trimEndVal,
  trimOffsetVal,
  hasTrimTracks,
  preferredTrimGraphProp,
  hasTrimStartKeyframe,
  hasTrimEndKeyframe,
  hasTrimOffsetKeyframe,
  hasStrokeWidthKeyframe,
  hasOpacityKeyframe,
  trimCapableCount,
  staggerMs,
  staggerOrder,
  onStartLabelScrub,
  onApplyTrimPreset,
  onChangeTrimMode,
  onSetTrimValue,
  onToggleTrimKeyframe,
  onOpenSpeedCurve,
  onChangeStaggerMs,
  onToggleStaggerOrder,
  onApplyTrimStagger,
}: PathStudioTrimTabProps) {
  return (
    <div class="ps-groups" data-testid="path-studio-trim-content">
      {/* Group 1: Trim Presets & Multi-Contour Mode */}
      <div class="ps-group">
        <span class="ps-group-label">Trim Presets</span>
        <span class="ps-target-label" title={targetNodeName}>
          {targetNodeName}
        </span>

        {!trimSupported ? (
          <span class="ps-hint">
            Select a Path, Rectangle, Frame, or Ellipse layer to animate Trim Path strokes.
          </span>
        ) : (
          <>
            <div class="ps-seg" role="group" aria-label="Trim Path presets">
              <button
                type="button"
                class="ps-seg-btn"
                data-testid="ps-trim-preset-draw-in"
                title="Progressively draw stroke from 0% to 100%"
                onClick={() => onApplyTrimPreset('draw-in')}
              >
                Draw In
              </button>
              <button
                type="button"
                class="ps-seg-btn"
                data-testid="ps-trim-preset-draw-out"
                title="Progressively erase stroke from 0% to 100%"
                onClick={() => onApplyTrimPreset('draw-out')}
              >
                Draw Out
              </button>
              <button
                type="button"
                class="ps-seg-btn"
                data-testid="ps-trim-preset-traveling-dash"
                title="Animate a 25% stroke segment gliding along the contour"
                onClick={() => onApplyTrimPreset('traveling-dash')}
              >
                Traveling Dash
              </button>
            </div>

            <div class="ps-seg" role="group" aria-label="Multi-contour trim mode">
              <button
                type="button"
                class={`ps-seg-btn${activeTrimMode === 'simultaneous' ? ' is-active' : ''}`}
                data-testid="ps-trim-mode-simultaneous"
                aria-pressed={activeTrimMode === 'simultaneous'}
                title="Trim all contours at the same time"
                onClick={() => onChangeTrimMode('simultaneous')}
              >
                Simultaneous
              </button>
              <button
                type="button"
                class={`ps-seg-btn${activeTrimMode === 'sequential' ? ' is-active' : ''}`}
                data-testid="ps-trim-mode-sequential"
                aria-pressed={activeTrimMode === 'sequential'}
                title="Trim compound subpaths one after another proportionally by length"
                onClick={() => onChangeTrimMode('sequential')}
              >
                Sequential
              </button>
            </div>
          </>
        )}
      </div>

      {trimSupported && (
        <>
          {/* Group 2: Animatable Trim Channels + Graph Editor */}
          <div class="ps-group">
            <span class="ps-group-label">Trim Channels</span>

            <label class="ps-field" title="Trim Start percentage (0–100%). Drag label to scrub.">
              <span
                class="ps-scrub-label"
                data-testid="ps-scrub-trim-start"
                onPointerDown={(event) =>
                  onStartLabelScrub(event, {
                    value: trimStartVal,
                    min: 0,
                    max: 100,
                    step: 1,
                    pixelsPerStep: 3,
                    onValue: (val) => onSetTrimValue('trimStart', val, `trim-start:${targetNodeId}`),
                  })
                }
              >
                Start
              </span>
              <input
                type="number"
                class="ps-num"
                min={0}
                max={100}
                step={5}
                aria-label="Trim Start percent"
                data-testid="ps-trim-start-input"
                value={trimStartVal}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  if (Number.isFinite(val)) {
                    onSetTrimValue('trimStart', val, `trim-start:${targetNodeId}`);
                  }
                }}
              />
              <span>%</span>
              <button
                type="button"
                class={`ps-kf-btn${hasTrimStartKeyframe ? ' is-keyed' : ''}`}
                aria-label="Toggle Trim Start keyframe"
                title="Toggle Trim Start keyframe at playhead"
                onClick={() => onToggleTrimKeyframe('trimStart')}
              >
                ◆
              </button>
            </label>

            <label class="ps-field" title="Trim End percentage (0–100%). Drag label to scrub.">
              <span
                class="ps-scrub-label"
                data-testid="ps-scrub-trim-end"
                onPointerDown={(event) =>
                  onStartLabelScrub(event, {
                    value: trimEndVal,
                    min: 0,
                    max: 100,
                    step: 1,
                    pixelsPerStep: 3,
                    onValue: (val) => onSetTrimValue('trimEnd', val, `trim-end:${targetNodeId}`),
                  })
                }
              >
                End
              </span>
              <input
                type="number"
                class="ps-num"
                min={0}
                max={100}
                step={5}
                aria-label="Trim End percent"
                data-testid="ps-trim-end-input"
                value={trimEndVal}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  if (Number.isFinite(val)) {
                    onSetTrimValue('trimEnd', val, `trim-end:${targetNodeId}`);
                  }
                }}
              />
              <span>%</span>
              <button
                type="button"
                class={`ps-kf-btn${hasTrimEndKeyframe ? ' is-keyed' : ''}`}
                aria-label="Toggle Trim End keyframe"
                title="Toggle Trim End keyframe at playhead"
                onClick={() => onToggleTrimKeyframe('trimEnd')}
              >
                ◆
              </button>
            </label>

            <label class="ps-field" title="Trim Offset shift (-1000% to 1000%). Drag label to scrub.">
              <span
                class="ps-scrub-label"
                data-testid="ps-scrub-trim-offset"
                onPointerDown={(event) =>
                  onStartLabelScrub(event, {
                    value: trimOffsetVal,
                    min: -1000,
                    max: 1000,
                    step: 5,
                    pixelsPerStep: 3,
                    onValue: (val) => onSetTrimValue('trimOffset', val, `trim-offset:${targetNodeId}`),
                  })
                }
              >
                Offset
              </span>
              <input
                type="number"
                class="ps-num"
                min={-1000}
                max={1000}
                step={10}
                aria-label="Trim Offset percent"
                data-testid="ps-trim-offset-input"
                value={trimOffsetVal}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  if (Number.isFinite(val)) {
                    onSetTrimValue('trimOffset', val, `trim-offset:${targetNodeId}`);
                  }
                }}
              />
              <span>%</span>
              <button
                type="button"
                class={`ps-kf-btn${hasTrimOffsetKeyframe ? ' is-keyed' : ''}`}
                aria-label="Toggle Trim Offset keyframe"
                title="Toggle Trim Offset keyframe at playhead"
                onClick={() => onToggleTrimKeyframe('trimOffset')}
              >
                ◆
              </button>
            </label>

            {onOpenSpeedCurve && hasTrimTracks && (
              <div class="ps-seg" role="group" aria-label="Trim Path Graph Editor">
                <button
                  type="button"
                  class="ps-seg-btn"
                  data-testid="ps-trim-speed-graph-btn"
                  title="Open Speed Graph for Trim Path velocity"
                  onClick={() => onOpenSpeedCurve(targetNodeId, preferredTrimGraphProp, 'speed')}
                >
                  Speed Graph
                </button>
                <button
                  type="button"
                  class="ps-seg-btn"
                  data-testid="ps-trim-value-graph-btn"
                  title="Open Value Graph for Trim Path keyframes"
                  onClick={() => onOpenSpeedCurve(targetNodeId, preferredTrimGraphProp, 'value')}
                >
                  Value Graph
                </button>
              </div>
            )}
          </div>

          {/* Group 3: Stroke Styling Keys */}
          <div class="ps-group">
            <span class="ps-group-label">Stroke Style</span>
            <button
              type="button"
              class={`ps-btn${hasStrokeWidthKeyframe ? ' is-active' : ''}`}
              data-testid="ps-trim-stroke-width-kf-btn"
              title="Toggle Stroke Width keyframe at playhead"
              onClick={() => onToggleTrimKeyframe('strokeWidth')}
            >
              ◆ Stroke W
            </button>
            <button
              type="button"
              class={`ps-btn${hasOpacityKeyframe ? ' is-active' : ''}`}
              data-testid="ps-trim-opacity-kf-btn"
              title="Toggle Opacity keyframe at playhead"
              onClick={() => onToggleTrimKeyframe('opacity')}
            >
              ◆ Opacity
            </button>
          </div>
        </>
      )}

      {/* Group 4: Multi-Object Trim Stagger */}
      {trimCapableCount >= 2 && (
        <div class="ps-group ps-group-stagger" data-testid="ps-trim-stagger-group">
          <span class="ps-group-label">Multi-Object Stagger</span>
          <span class="ps-status-tag" data-testid="ps-trim-stagger-count">
            {trimCapableCount} shapes
          </span>
          <label class="ps-field" title="Sequential delay between each shape in milliseconds (drag label to scrub)">
            <span
              class="ps-scrub-label"
              data-testid="ps-scrub-trim-stagger"
              onPointerDown={(event) =>
                onStartLabelScrub(event, {
                  value: staggerMs,
                  min: 0,
                  max: 5000,
                  step: 20,
                  pixelsPerStep: 5,
                  onValue: (v) => onChangeStaggerMs(Math.round(v)),
                })
              }
            >
              Step
            </span>
            <input
              type="number"
              class="ps-num"
              min={0}
              max={5000}
              step={20}
              aria-label="Trim Path stagger step (ms)"
              data-testid="ps-trim-stagger-ms-input"
              value={staggerMs}
              onInput={(event) => {
                const v = Number(event.currentTarget.value);
                if (Number.isFinite(v)) onChangeStaggerMs(Math.max(0, Math.min(5000, v)));
              }}
            />
            <span>ms</span>
          </label>
          <button
            type="button"
            class={`ps-toggle${staggerOrder === 'reverse' ? ' is-active' : ''}`}
            data-testid="ps-trim-stagger-order-btn"
            aria-pressed={staggerOrder === 'reverse'}
            title="Toggle stagger order between Selection order and Reverse order"
            onClick={onToggleStaggerOrder}
          >
            {staggerOrder === 'selection' ? 'Forward' : 'Reverse'}
          </button>
          <button
            type="button"
            class="ps-btn ps-btn-accent"
            data-testid="ps-trim-stagger-draw-in-btn"
            title="Stagger Draw In across all selected shapes"
            onClick={() => onApplyTrimStagger('draw-in')}
          >
            Stagger Draw In
          </button>
          <button
            type="button"
            class="ps-btn"
            data-testid="ps-trim-stagger-dash-btn"
            title="Stagger Traveling Dash across all selected shapes"
            onClick={() => onApplyTrimStagger('traveling-dash')}
          >
            Stagger Dash
          </button>
        </div>
      )}
    </div>
  );
}
