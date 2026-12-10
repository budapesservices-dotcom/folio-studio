import type { ComponentDefinition } from '../../core/document/types';
import {
  MORPH_SHAPE_PRESETS,
  type MorphShapePresetId,
} from '../../core/document/pathMorph';

export interface MotionTimelineMorphComponentOption {
  component: Pick<ComponentDefinition, 'id' | 'name'>;
  info: {
    supported: boolean;
    isAnimated: boolean;
    keyframeCount: number;
  };
}

export interface MotionTimelineMorphInspectorProps {
  summaryLabel: string;
  presets?: ReadonlyArray<{ id: MorphShapePresetId; label: string }>;
  canImportFromComponent: boolean;
  componentMorphOptions: readonly MotionTimelineMorphComponentOption[];
  canEditPoints: boolean;
  canRecapture: boolean;
  matchMode: 'auto' | 'index';
  isReversed: boolean;
  startOffset: number;
  onSelectMorphChoice: (rawChoice: string) => void;
  onEditPoints?: () => void;
  onRecapture?: () => void;
  onToggleMatchMode: () => void;
  onToggleReverse: () => void;
  onShiftStartPrev: () => void;
  onShiftStartNext: () => void;
}

export function MotionTimelineMorphInspector({
  summaryLabel,
  presets = MORPH_SHAPE_PRESETS,
  canImportFromComponent,
  componentMorphOptions,
  canEditPoints,
  canRecapture,
  matchMode,
  isReversed,
  startOffset,
  onSelectMorphChoice,
  onEditPoints,
  onRecapture,
  onToggleMatchMode,
  onToggleReverse,
  onShiftStartPrev,
  onShiftStartNext,
}: MotionTimelineMorphInspectorProps) {
  return (
    <div class="mt-inspector-field mt-morph-inspector-group" data-testid="morph-keyframe-inspector">
      <span class="mt-morph-summary" data-testid="morph-shape-summary">
        {summaryLabel}
      </span>
      <select
        class="mt-select mt-morph-preset-select"
        aria-label="Morph shape preset or component"
        data-testid="morph-preset-select"
        value=""
        title="Transform this keyframe into a built-in closed shape or import a static/animated SVG from a saved component while keeping the same object ID"
        onChange={(event) => {
          const rawChoice = event.currentTarget.value;
          event.currentTarget.value = '';
          if (!rawChoice) return;
          onSelectMorphChoice(rawChoice);
        }}
      >
        <option value="">Morph into…</option>
        <optgroup label="Built-in Shapes">
          {presets.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
        </optgroup>
        {canImportFromComponent && componentMorphOptions.length > 0 && (
          <optgroup label="From Component (Shape / Animated SVG)">
            {componentMorphOptions.map(({ component, info }) => (
              <option
                key={component.id}
                value={`component:${component.id}`}
                disabled={!info.supported}
              >
                {!info.supported
                  ? `${component.name} (unsupported)`
                  : info.isAnimated
                    ? `✦ ${component.name} (Anim SVG · ${info.keyframeCount} kf)`
                    : `◇ ${component.name}`}
              </option>
            ))}
          </optgroup>
        )}
      </select>
      {canEditPoints && onEditPoints && (
        <button
          type="button"
          class="mt-btn"
          data-testid="morph-edit-points-btn"
          title="Edit this keyframe's Bezier anchors and curve handles directly on the canvas (Direct Selection A)"
          onClick={onEditPoints}
        >
          Edit Points
        </button>
      )}
      {canRecapture && onRecapture && (
        <button
          type="button"
          class="mt-btn"
          title="Recapture the selected layer's current geometry into this keyframe"
          onClick={onRecapture}
        >
          Recapture
        </button>
      )}
      <button
        type="button"
        class={`mt-btn${matchMode === 'index' ? ' active' : ''}`}
        data-testid="morph-match-mode-btn"
        title="Toggle between automatic start/winding alignment (Auto) and strict vertex index correspondence (Index)"
        onClick={onToggleMatchMode}
      >
        {matchMode === 'auto' ? 'Auto Match' : 'Index Match'}
      </button>
      <button
        type="button"
        class={`mt-btn${isReversed ? ' active' : ''}`}
        data-testid="morph-reverse-btn"
        title="Reverse contour traversal direction to fix twisting or fold-overs"
        onClick={onToggleReverse}
      >
        Reverse
      </button>
      <span class="mt-morph-shift-controls" title="Shift start-anchor correspondence around the contour">
        <button
          type="button"
          class="mt-btn"
          data-testid="morph-shift-prev-btn"
          aria-label="Shift morph start point backward"
          onClick={onShiftStartPrev}
        >
          Start −
        </button>
        <button
          type="button"
          class="mt-btn"
          data-testid="morph-shift-next-btn"
          aria-label="Shift morph start point forward"
          onClick={onShiftStartNext}
        >
          Start +{startOffset !== 0 ? ` (${startOffset > 0 ? `+${startOffset}` : startOffset})` : ''}
        </button>
      </span>
    </div>
  );
}
