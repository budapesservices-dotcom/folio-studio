import type { JSX } from 'preact';
import type { Dispatch, StateUpdater } from 'preact/hooks';
import {
  REFERENCE_ORIGIN_LIST,
  compensateLocalTransformForOriginSwitch,
  getReferenceOriginLabel,
  normalizeReferenceOrigin,
  type Bounds2D,
  type ReferenceOrigin,
} from '../../../../core/transform';
import {
  parseCssTransformForVisual,
  serializeVisualTransformToCss,
  validateAndSanitizeTransform,
  type SetLayerPropertyAction,
  type TransformVisualValues,
} from '../../../../engines/prototype';

export interface SetLayerTransformEditorParams {
  readonly groupId: string;
  readonly propItem: SetLayerPropertyAction;
  readonly isPrimaryRow: boolean;
  readonly modeStateKey: string;
  readonly previewKey: string;
  readonly transformModeByNodeId: Record<string, 'visual' | 'css'>;
  readonly setTransformModeByNodeId: Dispatch<StateUpdater<Record<string, 'visual' | 'css'>>>;
  readonly activeTransformPreviewNodeId?: string | null;
  readonly targetNodeBounds?: Bounds2D;
  readonly targetNodeTransformOrigin?: ReferenceOrigin;
  readonly onToggleTransformPreview?: (logicNodeId: string | null) => void;
  readonly onUpdateProperty: (patch: Partial<SetLayerPropertyAction>) => void;
}

export function renderSetLayerTransformEditor({
  groupId,
  propItem,
  isPrimaryRow,
  modeStateKey,
  previewKey,
  transformModeByNodeId,
  setTransformModeByNodeId,
  activeTransformPreviewNodeId,
  targetNodeBounds,
  targetNodeTransformOrigin,
  onToggleTransformPreview,
  onUpdateProperty,
}: SetLayerTransformEditorParams): JSX.Element {
  const rawTransform =
    typeof propItem.transform === 'string' ? propItem.transform : 'scale(1)';
  const parsedTransform = parseCssTransformForVisual(rawTransform);
  const preferredMode =
    transformModeByNodeId[modeStateKey]
    ?? (parsedTransform.supported ? 'visual' : 'css');
  const effectiveMode =
    !parsedTransform.supported && preferredMode === 'visual' ? 'css' : preferredMode;
  const visualVals = parsedTransform.values;
  const previewOpen = activeTransformPreviewNodeId === previewKey;

  const commitVisualTransform = (patch: Partial<TransformVisualValues>) => {
    const next: TransformVisualValues = {
      ...visualVals,
      ...patch,
    };
    onUpdateProperty({
      transform: serializeVisualTransformToCss(next),
    });
  };

  return (
    <div
      class="nl-transform-editor"
      data-testid={isPrimaryRow ? 'nl-transform-editor' : `nl-transform-editor-${groupId}`}
    >
      <div class="nl-transform-header">
        <span class="nl-transform-label">Transform</span>
        <div class="nl-transform-mode-toggle" role="group" aria-label="Transform editing mode">
          <button
            type="button"
            class={`nl-transform-mode-btn${effectiveMode === 'visual' ? ' is-active' : ''}`}
            data-testid={isPrimaryRow ? 'nl-transform-mode-visual' : `nl-transform-mode-visual-${groupId}`}
            aria-pressed={effectiveMode === 'visual'}
            title={
              parsedTransform.supported
                ? 'Edit Move, Rotate, and Scale visually'
                : 'Switch to Visual Mode (replaces custom CSS transform on edit)'
            }
            onClick={() => {
              setTransformModeByNodeId((prev) => ({
                ...prev,
                [modeStateKey]: 'visual',
              }));
              if (!parsedTransform.supported) {
                onUpdateProperty({
                  transform: 'scale(1)',
                });
              }
            }}
          >
            Visual
          </button>
          <button
            type="button"
            class={`nl-transform-mode-btn${effectiveMode === 'css' ? ' is-active' : ''}`}
            data-testid={isPrimaryRow ? 'nl-transform-mode-css' : `nl-transform-mode-css-${groupId}`}
            aria-pressed={effectiveMode === 'css'}
            title="Edit raw CSS transform string manually"
            onClick={() =>
              setTransformModeByNodeId((prev) => ({
                ...prev,
                [modeStateKey]: 'css',
              }))
            }
          >
            CSS
          </button>
        </div>
      </div>

      {effectiveMode === 'visual' ? (
        <div
          class="nl-transform-visual-body"
          data-testid={isPrimaryRow ? 'nl-transform-visual-panel' : `nl-transform-visual-panel-${groupId}`}
        >
          {onToggleTransformPreview && (
            <button
              type="button"
              class={`nl-transform-canvas-btn${previewOpen ? ' is-active' : ''}`}
              data-testid={isPrimaryRow ? 'nl-transform-set-in-canvas-btn' : `nl-transform-set-in-canvas-btn-${groupId}`}
              aria-pressed={previewOpen}
              onClick={() => onToggleTransformPreview(previewOpen ? null : previewKey)}
            >
              {previewOpen ? 'Close Canvas Preview' : 'Set in Canvas'}
            </button>
          )}

          <div class="nl-field-grid nl-field-grid-2">
            <label class="nl-field">
              <span>Move X (px)</span>
              <input
                class="nl-input nl-tabular"
                type="number"
                step={1}
                data-testid={isPrimaryRow ? 'nl-transform-move-x' : `nl-transform-move-x-${groupId}`}
                value={visualVals.translateX}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  commitVisualTransform({ translateX: Number.isFinite(val) ? val : 0 });
                }}
              />
            </label>
            <label class="nl-field">
              <span>Move Y (px)</span>
              <input
                class="nl-input nl-tabular"
                type="number"
                step={1}
                data-testid={isPrimaryRow ? 'nl-transform-move-y' : `nl-transform-move-y-${groupId}`}
                value={visualVals.translateY}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  commitVisualTransform({ translateY: Number.isFinite(val) ? val : 0 });
                }}
              />
            </label>
          </div>

          <div class="nl-field-grid nl-field-grid-2">
            <label class="nl-field">
              <span>Rotate (deg)</span>
              <input
                class="nl-input nl-tabular"
                type="number"
                step={1}
                data-testid={isPrimaryRow ? 'nl-transform-rotate' : `nl-transform-rotate-${groupId}`}
                value={visualVals.rotate}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  commitVisualTransform({ rotate: Number.isFinite(val) ? val : 0 });
                }}
              />
            </label>
            <label class="nl-field">
              <span>{visualVals.uniformScale ? 'Scale' : 'Scale X'}</span>
              <input
                class="nl-input nl-tabular"
                type="number"
                step={0.05}
                data-testid={isPrimaryRow ? 'nl-transform-scale-x' : `nl-transform-scale-x-${groupId}`}
                value={visualVals.scaleX}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  const safe = Number.isFinite(val) ? val : 1;
                  commitVisualTransform(
                    visualVals.uniformScale
                      ? { scaleX: safe, scaleY: safe }
                      : { scaleX: safe },
                  );
                }}
              />
            </label>
          </div>

          {!visualVals.uniformScale && (
            <label class="nl-field">
              <span>Scale Y</span>
              <input
                class="nl-input nl-tabular"
                type="number"
                step={0.05}
                data-testid={isPrimaryRow ? 'nl-transform-scale-y' : `nl-transform-scale-y-${groupId}`}
                value={visualVals.scaleY}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  commitVisualTransform({ scaleY: Number.isFinite(val) ? val : 1 });
                }}
              />
            </label>
          )}

          <div class="nl-transform-origin-row" role="group" aria-label="Transform Reference Origin">
            <span class="nl-transform-origin-label">Origin</span>
            <div class="nl-transform-origin-grid">
              {REFERENCE_ORIGIN_LIST.map((originKey) => {
                const activeOrigin = normalizeReferenceOrigin(
    propItem.transformOrigin ?? targetNodeTransformOrigin,
    'center',
  );
                const isSelected = activeOrigin === originKey;
                return (
                  <button
                    key={originKey}
                    type="button"
                    class={`nl-transform-origin-dot${isSelected ? ' is-active' : ''}`}
                    data-testid={
                      isPrimaryRow
                        ? `nl-transform-origin-${originKey}`
                        : `nl-transform-origin-${groupId}-${originKey}`
                    }
                    title={`Reference Origin: ${getReferenceOriginLabel(originKey)}`}
                    aria-label={`Reference Origin ${getReferenceOriginLabel(originKey)}`}
                    aria-pressed={isSelected}
                    onClick={() => {
                      if (originKey === activeOrigin) return;
                      const hasNonIdentityTransform =
                        Math.abs(visualVals.rotate) > 1e-4 ||
                        Math.abs(visualVals.scaleX - 1) > 1e-4 ||
                        Math.abs(visualVals.scaleY - 1) > 1e-4;
                      if (targetNodeBounds && hasNonIdentityTransform) {
                        const compensated = compensateLocalTransformForOriginSwitch({
                          bounds: targetNodeBounds,
                          translateX: visualVals.translateX,
                          translateY: visualVals.translateY,
                          rotationDeg: visualVals.rotate,
                          scaleX: visualVals.scaleX,
                          scaleY: visualVals.scaleY,
                          fromOrigin: activeOrigin,
                          toOrigin: originKey,
                        });
                        onUpdateProperty({
                          transform: serializeVisualTransformToCss({
                            ...visualVals,
                            translateX: compensated.translateX,
                            translateY: compensated.translateY,
                          }),
                          transformOrigin: originKey,
                        });
                        return;
                      }
                      onUpdateProperty({ transformOrigin: originKey });
                    }}
                  />
                );
              })}
            </div>
            <span class="nl-transform-origin-value">
              {getReferenceOriginLabel(propItem.transformOrigin ?? targetNodeTransformOrigin, 'center')}
            </span>
          </div>

          <div class="nl-transform-footer-row">
            <label class="nl-checkbox-row">
              <input
                type="checkbox"
                data-testid={isPrimaryRow ? 'nl-transform-uniform-scale' : `nl-transform-uniform-scale-${groupId}`}
                checked={visualVals.uniformScale}
                onChange={(event) => {
                  const nextUniform = event.currentTarget.checked;
                  commitVisualTransform({
                    uniformScale: nextUniform,
                    ...(nextUniform ? { scaleY: visualVals.scaleX } : {}),
                  });
                }}
              />
              <span>Lock X/Y scale</span>
            </label>
            <button
              type="button"
              class="nl-inline-reset-btn"
              data-testid={isPrimaryRow ? 'nl-transform-reset-btn' : `nl-transform-reset-btn-${groupId}`}
              onClick={() =>
                onUpdateProperty({
                  transform: 'scale(1)',
                  transformOrigin: 'center',
                })
              }
            >
              Reset
            </button>
          </div>

          <div
            class="nl-transform-css-preview nl-tabular"
            data-testid={isPrimaryRow ? 'nl-transform-css-readout' : `nl-transform-css-readout-${groupId}`}
          >
            {rawTransform || 'scale(1)'}
          </div>
        </div>
      ) : (
        <label class="nl-field">
          <span>CSS Transform</span>
          <input
            class="nl-input"
            type="text"
            data-testid={isPrimaryRow ? 'nl-transform-css-input' : `nl-transform-css-input-${groupId}`}
            placeholder="e.g. translate(40px, -20px) rotate(15deg) scale(1.05)"
            value={rawTransform}
            onInput={(event) =>
              onUpdateProperty({
                transform: event.currentTarget.value,
              })
            }
          />
          {!parsedTransform.supported && (() => {
            const check = validateAndSanitizeTransform(rawTransform);
            return check.valid ? (
              <span class="nl-field-hint">
                Custom CSS syntax detected · preserved directly in CSS Mode.
              </span>
            ) : (
              <span class="nl-field-error">
                {check.reason ?? 'Enter a valid CSS transform like translateX(40px) rotate(15deg) scale(1.1).'}
              </span>
            );
          })()}
        </label>
      )}
    </div>
  );
}
