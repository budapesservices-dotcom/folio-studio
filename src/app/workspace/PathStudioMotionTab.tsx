import type { JSX } from 'preact';
import type {
  AnimatableProperty,
  MotionPathBinding,
  MotionPathLoopMode,
  PathNode,
  VectorPointType,
} from '../../core/document/types';
import type { MotionPathPointSelection } from '../../engines/canvas/MotionPathOverlay';

export interface PathStudioLabelScrubOptions {
  value: number;
  min: number;
  max: number;
  step: number;
  pixelsPerStep?: number;
  onValue: (nextVal: number) => void;
}

export interface PathStudioMotionTabProps {
  targetNodeName: string;
  motionBinding: MotionPathBinding | null;
  evaluatedMotionBinding: MotionPathBinding | null;
  canConvertFromXY: boolean;
  pathLayerSources: readonly PathNode[];
  hasShapeKeyAtPlayhead: boolean;
  motionPathShapeKeyCount: number;
  liveMpStartVal: number;
  liveMpEndVal: number;
  liveMpOffsetVal: number;
  hasStartKeyframe: boolean;
  hasEndKeyframe: boolean;
  hasOffsetKeyframe: boolean;
  activePointIndex: number;
  activePoint: MotionPathBinding['points'][number] | null;
  selectedLayerCount: number;
  staggerMs: number;
  staggerOrder: 'selection' | 'reverse';
  onStartLabelScrub: (
    event: JSX.TargetedPointerEvent<HTMLSpanElement>,
    options: PathStudioLabelScrubOptions,
  ) => void;
  onAddMotionPath: () => void;
  onUsePathLayer: (sourcePathId: string) => void;
  onRemoveMotionPath: () => void;
  onAddOrUpdatePathShapeKey: () => void;
  onRemovePathShapeKey: () => void;
  onCommitMotionBinding: (
    nextBinding: MotionPathBinding,
    description: string,
    coalesceKey?: string,
  ) => void;
  onOpenSpeedCurve?: (
    nodeId: string,
    preferredProp?: AnimatableProperty,
    preferredView?: 'easing' | 'value' | 'speed',
  ) => void;
  onSetMotionPathChannelValue: (
    property: 'motionPathStart' | 'motionPathEnd' | 'motionPathOffset',
    rawValue: number,
    coalesceKey: string,
  ) => void;
  onToggleMotionPathChannelKey: (
    property: 'motionPathStart' | 'motionPathEnd' | 'motionPathOffset',
  ) => void;
  onSelectMotionPathPoint?: (selection: MotionPathPointSelection | null) => void;
  onSetPointType: (pointType: VectorPointType) => void;
  onInsertPoint: () => void;
  onRemovePoint: () => void;
  onChangeStaggerMs: (nextMs: number) => void;
  onToggleStaggerOrder: () => void;
  onApplyMotionPathStagger: () => void;
}

export function PathStudioMotionTab({
  targetNodeName,
  motionBinding,
  evaluatedMotionBinding,
  canConvertFromXY,
  pathLayerSources,
  hasShapeKeyAtPlayhead,
  motionPathShapeKeyCount,
  liveMpStartVal,
  liveMpEndVal,
  liveMpOffsetVal,
  hasStartKeyframe,
  hasEndKeyframe,
  hasOffsetKeyframe,
  activePointIndex,
  activePoint,
  selectedLayerCount,
  staggerMs,
  staggerOrder,
  onStartLabelScrub,
  onAddMotionPath,
  onUsePathLayer,
  onRemoveMotionPath,
  onAddOrUpdatePathShapeKey,
  onRemovePathShapeKey,
  onCommitMotionBinding,
  onOpenSpeedCurve,
  onSetMotionPathChannelValue,
  onToggleMotionPathChannelKey,
  onSelectMotionPathPoint,
  onSetPointType,
  onInsertPoint,
  onRemovePoint,
  onChangeStaggerMs,
  onToggleStaggerOrder,
  onApplyMotionPathStagger,
}: PathStudioMotionTabProps) {
  return (
    <div class="ps-groups" data-testid="path-studio-motion-content">
      {/* Group 1: Source & Trajectory Shape Keys */}
      <div class="ps-group">
        <span class="ps-group-label">Trajectory</span>
        <span class="ps-target-label" title={targetNodeName}>
          {targetNodeName}
        </span>

        {!motionBinding ? (
          <>
            <button
              type="button"
              class="ps-btn ps-btn-accent"
              data-testid="ps-add-motion-path-btn"
              data-convert-xy={canConvertFromXY ? 'true' : undefined}
              onClick={onAddMotionPath}
              title={
                canConvertFromXY
                  ? 'Convert existing X/Y position keyframes into an editable Bézier Motion Path while preserving timing'
                  : 'Attach an editable Bézier Motion Path directly on Canvas'
              }
            >
              {canConvertFromXY ? '✦ Convert X/Y → Path' : '+ Add Motion Path'}
            </button>
            {pathLayerSources.length > 0 && (
              <select
                class="ps-select"
                aria-label="Create Motion Path from existing Path layer"
                data-testid="ps-use-path-layer-select"
                value=""
                onChange={(event) => {
                  const id = event.currentTarget.value;
                  event.currentTarget.value = '';
                  onUsePathLayer(id);
                }}
              >
                <option value="">Use Path Layer…</option>
                {pathLayerSources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.name} ({src.points.length} pts)
                  </option>
                ))}
              </select>
            )}
          </>
        ) : (
          <>
            <button
              type="button"
              class={`ps-btn${hasShapeKeyAtPlayhead ? ' is-active' : ''}`}
              data-testid="ps-mp-path-key-btn"
              title="Keyframe the Motion Path curve geometry at the current playhead so the path itself animates over time"
              onClick={onAddOrUpdatePathShapeKey}
            >
              ◆ {hasShapeKeyAtPlayhead ? 'Update Path Key' : '+ Path Key'}
              {motionPathShapeKeyCount > 0 ? ` (${motionPathShapeKeyCount})` : ''}
            </button>
            {hasShapeKeyAtPlayhead && motionPathShapeKeyCount > 0 && (
              <button
                type="button"
                class="ps-btn"
                data-testid="ps-mp-path-key-del-btn"
                title="Remove Motion Path shape keyframe at playhead"
                onClick={onRemovePathShapeKey}
              >
                × Key
              </button>
            )}
            <button
              type="button"
              class={`ps-toggle${motionBinding.closed ? ' is-active' : ''}`}
              aria-pressed={motionBinding.closed}
              data-testid="ps-mp-closed-btn"
              title="Close path into a continuous loop"
              onClick={() =>
                onCommitMotionBinding(
                  { ...motionBinding, closed: !motionBinding.closed },
                  'Toggle Closed Motion Path',
                )
              }
            >
              Closed
            </button>
            <button
              type="button"
              class={`ps-toggle${motionBinding.visible !== false ? ' is-active' : ''}`}
              aria-pressed={motionBinding.visible !== false}
              data-testid="ps-mp-guide-btn"
              title="Show or hide path guide overlay on Canvas"
              onClick={() =>
                onCommitMotionBinding(
                  { ...motionBinding, visible: motionBinding.visible === false },
                  'Toggle Motion Path guide visibility',
                )
              }
            >
              Guide
            </button>
            {pathLayerSources.length > 0 && (
              <select
                class="ps-select"
                aria-label="Replace Motion Path from Path layer"
                value=""
                onChange={(event) => {
                  const id = event.currentTarget.value;
                  event.currentTarget.value = '';
                  onUsePathLayer(id);
                }}
              >
                <option value="">From Path…</option>
                {pathLayerSources.map((src) => (
                  <option key={src.id} value={src.id}>
                    {src.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              class="ps-btn ps-btn-danger"
              data-testid="ps-mp-remove-btn"
              title="Remove Motion Path from layer"
              onClick={onRemoveMotionPath}
            >
              Remove
            </button>
          </>
        )}
      </div>

      {motionBinding && (
        <>
          {/* Group 2: Travel & Speed Graph */}
          <div class="ps-group">
            <span class="ps-group-label">Motion &amp; Speed</span>
            <button
              type="button"
              class={`ps-toggle${motionBinding.autoOrient ? ' is-active' : ''}`}
              aria-pressed={motionBinding.autoOrient}
              data-testid="ps-auto-orient-btn"
              title="Automatically rotate object tangent to the curve direction"
              onClick={() =>
                onCommitMotionBinding(
                  { ...motionBinding, autoOrient: !motionBinding.autoOrient },
                  'Toggle Motion Path Auto Orient',
                )
              }
            >
              Auto Orient
            </button>

            {motionBinding.autoOrient && (
              <label class="ps-field" title="Rotation angle offset in degrees (drag label to scrub)">
                <span
                  class="ps-scrub-label"
                  data-testid="ps-scrub-orient-offset"
                  onPointerDown={(event) =>
                    onStartLabelScrub(event, {
                      value: Math.round(motionBinding.orientOffsetDeg ?? 0),
                      min: -360,
                      max: 360,
                      step: 5,
                      pixelsPerStep: 5,
                      onValue: (val) =>
                        onCommitMotionBinding(
                          { ...motionBinding, orientOffsetDeg: val },
                          'Update Auto Orient offset',
                          `mp-orient:${motionBinding.id}`,
                        ),
                    })
                  }
                >
                  Rot
                </span>
                <input
                  type="number"
                  class="ps-num"
                  step={5}
                  min={-360}
                  max={360}
                  aria-label="Auto Orient angle offset (degrees)"
                  data-testid="ps-orient-offset-input"
                  value={Math.round(motionBinding.orientOffsetDeg ?? 0)}
                  onInput={(event) => {
                    const val = Number(event.currentTarget.value);
                    if (Number.isFinite(val)) {
                      onCommitMotionBinding(
                        { ...motionBinding, orientOffsetDeg: val },
                        'Update Auto Orient offset',
                        `mp-orient:${motionBinding.id}`,
                      );
                    }
                  }}
                />
                <span>°</span>
              </label>
            )}

            <button
              type="button"
              class={`ps-toggle${motionBinding.reverse ? ' is-active' : ''}`}
              aria-pressed={motionBinding.reverse}
              data-testid="ps-reverse-path-btn"
              title="Reverse travel direction along the path"
              onClick={() =>
                onCommitMotionBinding(
                  { ...motionBinding, reverse: !motionBinding.reverse },
                  'Toggle Reverse Motion Path',
                )
              }
            >
              Reverse
            </button>

            <button
              type="button"
              class={`ps-toggle${motionBinding.constantSpeed ? ' is-active' : ''}`}
              aria-pressed={motionBinding.constantSpeed}
              data-testid="ps-constant-speed-btn"
              title="Arc-length parameterized constant speed across curved segments"
              onClick={() =>
                onCommitMotionBinding(
                  { ...motionBinding, constantSpeed: !motionBinding.constantSpeed },
                  'Toggle Constant Speed',
                )
              }
            >
              Const Speed
            </button>

            <div class="ps-seg" role="group" aria-label="Motion Path loop mode">
              {([
                { id: 'none', label: 'Once' },
                { id: 'loop', label: 'Loop' },
                { id: 'ping-pong', label: 'Ping-Pong' },
              ] as const).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  class={`ps-seg-btn${motionBinding.loopMode === item.id ? ' is-active' : ''}`}
                  data-testid={`ps-loop-${item.id}`}
                  aria-pressed={motionBinding.loopMode === item.id}
                  onClick={() =>
                    onCommitMotionBinding(
                      { ...motionBinding, loopMode: item.id as MotionPathLoopMode },
                      `Set Motion Path loop mode to ${item.label}`,
                    )
                  }
                >
                  {item.label}
                </button>
              ))}
            </div>

            {onOpenSpeedCurve && (
              <div class="ps-seg" role="group" aria-label="Motion Path Graph Editor">
                <button
                  type="button"
                  class="ps-seg-btn"
                  data-testid="ps-mp-speed-curve-btn"
                  title="Open Speed Graph (velocity curve in %/s with influence handles)"
                  onClick={() => onOpenSpeedCurve(motionBinding.targetNodeId, 'motionPathProgress', 'speed')}
                >
                  Speed Graph
                </button>
                <button
                  type="button"
                  class="ps-seg-btn"
                  data-testid="ps-mp-value-graph-btn"
                  title="Open Value Graph (draggable keyframes and tangent handles)"
                  onClick={() => onOpenSpeedCurve(motionBinding.targetNodeId, 'motionPathProgress', 'value')}
                >
                  Value Graph
                </button>
              </div>
            )}
          </div>

          {/* Group 3: Animatable Range & Offset Channels */}
          <div class="ps-group">
            <span class="ps-group-label">Range &amp; Offset</span>

            <label class="ps-field" title="Start percent along path (0–100%). Drag label to scrub or click ◆ to animate.">
              <span
                class="ps-scrub-label"
                data-testid="ps-scrub-mp-start"
                onPointerDown={(event) =>
                  onStartLabelScrub(event, {
                    value: liveMpStartVal,
                    min: 0,
                    max: 100,
                    step: 1,
                    pixelsPerStep: 3,
                    onValue: (val) =>
                      onSetMotionPathChannelValue('motionPathStart', val, `mp-start:${motionBinding.id}`),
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
                aria-label="Motion Path Start percent"
                data-testid="ps-mp-start-input"
                value={liveMpStartVal}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  if (Number.isFinite(val)) {
                    onSetMotionPathChannelValue('motionPathStart', val, `mp-start:${motionBinding.id}`);
                  }
                }}
              />
              <span>%</span>
              <button
                type="button"
                class={`ps-kf-btn${hasStartKeyframe ? ' is-keyed' : ''}`}
                aria-label="Toggle Motion Path Start keyframe"
                data-testid="ps-mp-start-kf-btn"
                title="Toggle animatable Motion Path Start keyframe at playhead"
                onClick={() => onToggleMotionPathChannelKey('motionPathStart')}
              >
                ◆
              </button>
            </label>

            <label class="ps-field" title="End percent along path (0–100%). Drag label to scrub or click ◆ to animate.">
              <span
                class="ps-scrub-label"
                data-testid="ps-scrub-mp-end"
                onPointerDown={(event) =>
                  onStartLabelScrub(event, {
                    value: liveMpEndVal,
                    min: 0,
                    max: 100,
                    step: 1,
                    pixelsPerStep: 3,
                    onValue: (val) =>
                      onSetMotionPathChannelValue('motionPathEnd', val, `mp-end:${motionBinding.id}`),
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
                aria-label="Motion Path End percent"
                data-testid="ps-mp-end-input"
                value={liveMpEndVal}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  if (Number.isFinite(val)) {
                    onSetMotionPathChannelValue('motionPathEnd', val, `mp-end:${motionBinding.id}`);
                  }
                }}
              />
              <span>%</span>
              <button
                type="button"
                class={`ps-kf-btn${hasEndKeyframe ? ' is-keyed' : ''}`}
                aria-label="Toggle Motion Path End keyframe"
                data-testid="ps-mp-end-kf-btn"
                title="Toggle animatable Motion Path End keyframe at playhead"
                onClick={() => onToggleMotionPathChannelKey('motionPathEnd')}
              >
                ◆
              </button>
            </label>

            <label class="ps-field" title="Perpendicular offset from path in pixels. Drag label to scrub or click ◆ to animate.">
              <span
                class="ps-scrub-label"
                data-testid="ps-scrub-mp-offset"
                onPointerDown={(event) =>
                  onStartLabelScrub(event, {
                    value: liveMpOffsetVal,
                    min: -1000,
                    max: 1000,
                    step: 2,
                    pixelsPerStep: 3,
                    onValue: (val) =>
                      onSetMotionPathChannelValue('motionPathOffset', val, `mp-offset:${motionBinding.id}`),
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
                step={4}
                aria-label="Motion Path perpendicular offset (px)"
                data-testid="ps-mp-offset-input"
                value={liveMpOffsetVal}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  if (Number.isFinite(val)) {
                    onSetMotionPathChannelValue('motionPathOffset', val, `mp-offset:${motionBinding.id}`);
                  }
                }}
              />
              <span>px</span>
              <button
                type="button"
                class={`ps-kf-btn${hasOffsetKeyframe ? ' is-keyed' : ''}`}
                aria-label="Toggle Motion Path Offset keyframe"
                data-testid="ps-mp-offset-kf-btn"
                title="Toggle animatable Motion Path Offset keyframe at playhead"
                onClick={() => onToggleMotionPathChannelKey('motionPathOffset')}
              >
                ◆
              </button>
            </label>
          </div>

          {/* Group 4: Anchor Point Editing */}
          {evaluatedMotionBinding && (
            <div class="ps-group">
              <span class="ps-group-label">Anchor Point</span>
              <div class="ps-point-group" role="group" aria-label="Selected anchor point">
                <button
                  type="button"
                  class="ps-mini-btn"
                  aria-label="Previous anchor point"
                  title="Previous anchor point"
                  onClick={() =>
                    onSelectMotionPathPoint?.({
                      nodeId: motionBinding.targetNodeId,
                      pointIndex:
                        (activePointIndex - 1 + evaluatedMotionBinding.points.length) %
                        evaluatedMotionBinding.points.length,
                    })
                  }
                >
                  ‹
                </button>
                <span class="ps-point-label" data-testid="ps-mp-point-label">
                  Pt {activePointIndex + 1}/{evaluatedMotionBinding.points.length}
                </span>
                <button
                  type="button"
                  class="ps-mini-btn"
                  aria-label="Next anchor point"
                  title="Next anchor point"
                  onClick={() =>
                    onSelectMotionPathPoint?.({
                      nodeId: motionBinding.targetNodeId,
                      pointIndex: (activePointIndex + 1) % evaluatedMotionBinding.points.length,
                    })
                  }
                >
                  ›
                </button>
              </div>

              {activePoint && (
                <div class="ps-seg" role="group" aria-label="Anchor point type">
                  {(['corner', 'smooth', 'symmetric'] as const).map((ptType) => (
                    <button
                      key={ptType}
                      type="button"
                      class={`ps-seg-btn${activePoint.pointType === ptType ? ' is-active' : ''}`}
                      data-testid={`ps-point-type-${ptType}`}
                      aria-pressed={activePoint.pointType === ptType}
                      onClick={() => onSetPointType(ptType)}
                    >
                      {ptType === 'corner' ? 'Corner' : ptType === 'smooth' ? 'Smooth' : 'Sym'}
                    </button>
                  ))}
                </div>
              )}

              <button
                type="button"
                class="ps-btn"
                data-testid="ps-mp-add-point-btn"
                title="Insert anchor point on segment (or Alt+Click / Double-Click curve on Canvas)"
                onClick={onInsertPoint}
              >
                + Pt
              </button>

              <button
                type="button"
                class="ps-btn"
                data-testid="ps-mp-del-point-btn"
                disabled={evaluatedMotionBinding.points.length <= 2}
                title="Remove selected anchor point (minimum 2 points)"
                onClick={onRemovePoint}
              >
                − Pt
              </button>
            </div>
          )}
        </>
      )}

      {/* Group 5: Multi-Object Stagger (appears whenever 2+ layers are selected) */}
      {selectedLayerCount >= 2 && (
        <div class="ps-group ps-group-stagger" data-testid="ps-mp-stagger-group">
          <span class="ps-group-label">Multi-Object Stagger</span>
          <span class="ps-status-tag" data-testid="ps-mp-stagger-count">
            {selectedLayerCount} layers
          </span>
          <label class="ps-field" title="Sequential delay between each layer in milliseconds (drag label to scrub)">
            <span
              class="ps-scrub-label"
              data-testid="ps-scrub-mp-stagger"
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
              aria-label="Motion Path stagger step (ms)"
              data-testid="ps-mp-stagger-ms-input"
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
            data-testid="ps-mp-stagger-order-btn"
            aria-pressed={staggerOrder === 'reverse'}
            title="Toggle stagger order between Selection order and Reverse order"
            onClick={onToggleStaggerOrder}
          >
            {staggerOrder === 'selection' ? 'Forward' : 'Reverse'}
          </button>
          <button
            type="button"
            class="ps-btn ps-btn-accent"
            data-testid="ps-mp-apply-stagger-btn"
            title="Attach Motion Paths to all selected layers with sequential stagger timing"
            onClick={onApplyMotionPathStagger}
          >
            Apply Stagger Path
          </button>
        </div>
      )}
    </div>
  );
}
