import type { JSX } from 'preact';
import type { Dispatch, StateUpdater } from 'preact/hooks';
import type { ReferenceOrigin } from '../../../../core/transform';
import { isSafeCssColorValue } from '../../../../core/document/tokens';
import {
  DEFAULT_LAYER_SPRING_PARAMS,
  formatSetLayerPropertyCompactValue,
  getSetLayerPropertyLabel,
  isSetLayerPropertyKind,
  parsePipelineRef,
  SET_LAYER_EASING_OPTIONS,
  type SetLayerPropertyAction,
  type SetLayerPropertyKind,
  type UpstreamOutputOption,
} from '../../../../engines/prototype';
import { renderSetLayerTransformEditor } from './setLayerTransformFields';

export interface SetLayerPropertyCardProps {
  readonly nodeId: string;
  readonly groupId: string;
  readonly targetIndex: number;
  readonly propItem: SetLayerPropertyAction;
  readonly propIndex: number;
  readonly isLegacyMode: boolean;
  readonly isCollapsed: boolean;
  readonly canRemove: boolean;
  readonly usedPropKindsInGroup: ReadonlySet<SetLayerPropertyKind>;
  readonly upstreamOutputs: readonly UpstreamOutputOption[];
  readonly transformModeByNodeId: Record<string, 'visual' | 'css'>;
  readonly setTransformModeByNodeId: Dispatch<StateUpdater<Record<string, 'visual' | 'css'>>>;
  readonly activeTransformPreviewNodeId?: string | null;
  readonly targetNodeBounds?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly targetNodeTransformOrigin?: ReferenceOrigin;
  readonly onToggleTransformPreview?: (logicNodeId: string | null) => void;
  readonly onToggleCollapse: () => void;
  readonly onRemoveProperty: () => void;
  readonly onUpdateProperty: (patch: Partial<SetLayerPropertyAction>) => void;
}

export function renderSetLayerPropertyCard({
  nodeId,
  groupId,
  targetIndex,
  propItem,
  propIndex,
  isLegacyMode,
  isCollapsed,
  canRemove,
  usedPropKindsInGroup,
  upstreamOutputs,
  transformModeByNodeId,
  setTransformModeByNodeId,
  activeTransformPreviewNodeId,
  targetNodeBounds,
  targetNodeTransformOrigin,
  onToggleTransformPreview,
  onToggleCollapse,
  onRemoveProperty,
  onUpdateProperty,
}: SetLayerPropertyCardProps): JSX.Element {
  const propCollapseKey = `${nodeId}:${groupId}:${propItem.id}`;
  const property = propItem.property;
  const isPrimaryRow = targetIndex === 0 && propIndex === 0;
  const fillValue = typeof propItem.fill === 'string' ? propItem.fill : '#3B82F6';
  const isHex = /^#[0-9a-fA-F]{6}$/.test(fillValue);
  const currentRef = typeof propItem.pipelineRef === 'string' ? propItem.pipelineRef : '';
  const isRefDisconnected =
    currentRef !== '' && !upstreamOutputs.some((opt) => opt.refKey === currentRef);
  const parsedSavedRef = parsePipelineRef(currentRef);
  const transitionMsVal = typeof propItem.transitionMs === 'number' ? propItem.transitionMs : 0;
  const transitionEasingVal = typeof propItem.transitionEasing === 'string'
    ? propItem.transitionEasing
    : 'ease-out';
  const modeStateKey = isLegacyMode ? nodeId : propCollapseKey;
  const previewKey = isLegacyMode ? nodeId : `${nodeId}::${groupId}::${propItem.id}`;

  return (
    <div
      key={propItem.id}
      class={`nl-sl-prop-card${isCollapsed ? ' is-collapsed' : ''}`}
      data-testid={`nl-set-layer-prop-card-${groupId}-${propItem.id}`}
    >
      <div class="nl-sl-prop-header">
        <button
          type="button"
          class="nl-sl-prop-toggle"
          aria-expanded={!isCollapsed}
          data-testid={`nl-set-layer-prop-toggle-${groupId}-${propItem.id}`}
          onClick={onToggleCollapse}
        >
          <span class="nl-sl-chevron" aria-hidden="true">
            {isCollapsed ? '▸' : '▾'}
          </span>
          <span class="nl-sl-prop-name">{getSetLayerPropertyLabel(property)}</span>
          <span class="nl-sl-prop-summary nl-tabular">
            {formatSetLayerPropertyCompactValue(propItem)}
            {transitionMsVal > 0 ? ` · ${transitionMsVal}ms` : ''}
          </span>
        </button>
        {canRemove && (
          <button
            type="button"
            class="nl-sl-remove-btn"
            aria-label={`Remove ${getSetLayerPropertyLabel(property)} from Target ${targetIndex + 1}`}
            title="Remove property"
            data-testid={`nl-set-layer-remove-prop-${groupId}-${propItem.id}`}
            onClick={onRemoveProperty}
          >
            ×
          </button>
        )}
      </div>

      {!isCollapsed && (
        <div class="nl-sl-prop-body">
          <label class="nl-field">
            <span>Property to update</span>
            <select
              class="select-field"
              aria-label={`Target ${targetIndex + 1} property ${propIndex + 1} type`}
              data-testid={`nl-set-layer-prop-select-${groupId}-${propItem.id}`}
              value={property}
              onChange={(event) => {
                const nextVal = event.currentTarget.value;
                if (!isSetLayerPropertyKind(nextVal)) return;
                const patch: Partial<SetLayerPropertyAction> =
                  currentRef.trim().length > 0
                    ? { property: nextVal, pipelineRef: '' }
                    : { property: nextVal };
                onUpdateProperty(patch);
              }}
            >
              <option value="visible" disabled={property !== 'visible' && usedPropKindsInGroup.has('visible')}>
                Visible (Show / Hide / Toggle)
              </option>
              <option value="fill" disabled={property !== 'fill' && usedPropKindsInGroup.has('fill')}>
                Fill Color
              </option>
              <option value="opacity" disabled={property !== 'opacity' && usedPropKindsInGroup.has('opacity')}>
                Opacity (0 – 1)
              </option>
              <option value="transform" disabled={property !== 'transform' && usedPropKindsInGroup.has('transform')}>
                Transform (scale / rotate / translate)
              </option>
              <option value="text" disabled={property !== 'text' && usedPropKindsInGroup.has('text')}>
                Text Content
              </option>
              <option value="image" disabled={property !== 'image' && usedPropKindsInGroup.has('image')}>
                Image Source URL
              </option>
              <option value="disabled" disabled={property !== 'disabled' && usedPropKindsInGroup.has('disabled')}>
                Disabled State
              </option>
            </select>
          </label>

          <div
            class="nl-scoped-picker"
            data-testid={isPrimaryRow ? 'nl-scoped-picker-pipelineRef' : `nl-scoped-picker-${groupId}-${propItem.id}`}
          >
            <label class="nl-field">
              <span>Value from Pipeline (optional)</span>
              <select
                class={`select-field ${isRefDisconnected ? 'is-disconnected' : ''}`}
                aria-label={`Target ${targetIndex + 1} ${getSetLayerPropertyLabel(property)} value from pipeline`}
                value={currentRef}
                onChange={(event) =>
                  onUpdateProperty({
                    pipelineRef: event.currentTarget.value,
                  })
                }
              >
                <option value="">Manual / Literal (or wired port)</option>
                {upstreamOutputs.map((opt) => (
                  <option key={opt.refKey} value={opt.refKey}>
                    {opt.label} ({opt.valueType})
                  </option>
                ))}
                {isRefDisconnected && (
                  <option value={currentRef}>
                    ⚠ Disconnected ({parsedSavedRef ? parsedSavedRef.field : currentRef})
                  </option>
                )}
              </select>
            </label>
            {isRefDisconnected && (
              <span class="nl-scoped-disconnected">
                Referenced upstream node is disconnected. Reconnect wire or clear selection.
              </span>
            )}
          </div>

          {property === 'visible' && (
            <label class="nl-field">
              <span>Visibility mode</span>
              <select
                class="select-field"
                value={propItem.visibleMode ?? 'toggle'}
                onChange={(event) => {
                  const v = event.currentTarget.value;
                  if (v === 'show' || v === 'hide' || v === 'toggle') {
                    onUpdateProperty({ visibleMode: v });
                  }
                }}
              >
                <option value="toggle">Toggle</option>
                <option value="show">Show</option>
                <option value="hide">Hide</option>
              </select>
            </label>
          )}

          {property === 'fill' && (
            <div class="nl-field">
              <span>Fill color</span>
              <div class="nl-color-row">
                <input
                  type="color"
                  class="nl-color-swatch"
                  aria-label={`Pick Target ${targetIndex + 1} fill color`}
                  value={isHex ? fillValue : '#3B82F6'}
                  onInput={(event) =>
                    onUpdateProperty({
                      fill: event.currentTarget.value,
                    })
                  }
                />
                <input
                  class="nl-input nl-tabular"
                  type="text"
                  aria-label={`Target ${targetIndex + 1} fill color value`}
                  value={fillValue}
                  onInput={(event) =>
                    onUpdateProperty({
                      fill: event.currentTarget.value,
                    })
                  }
                />
              </div>
              {!isSafeCssColorValue(fillValue) && (
                <span class="nl-field-error">Enter a valid hex, rgb(), or hsl() color.</span>
              )}
            </div>
          )}

          {property === 'opacity' && (
            <label class="nl-field">
              <span>Opacity (0 – 1)</span>
              <input
                class="nl-input nl-tabular"
                type="number"
                min={0}
                max={1}
                step={0.05}
                value={typeof propItem.opacity === 'number' ? propItem.opacity : 1}
                onInput={(event) => {
                  const next = Math.max(0, Math.min(1, Number(event.currentTarget.value)));
                  onUpdateProperty({
                    opacity: Number.isFinite(next) ? next : 1,
                  });
                }}
              />
            </label>
          )}

          {property === 'transform' && renderSetLayerTransformEditor({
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
          })}

          {property === 'text' && (
            <label class="nl-field">
              <span>Fallback text (when Value port is unwired)</span>
              <input
                class="nl-input"
                type="text"
                value={typeof propItem.text === 'string' ? propItem.text : ''}
                onInput={(event) =>
                  onUpdateProperty({
                    text: event.currentTarget.value,
                  })
                }
              />
            </label>
          )}

          {property === 'image' && (
            <label class="nl-field">
              <span>Image URL</span>
              <input
                class="nl-input"
                type="text"
                placeholder="https://… or /assets/photo.png"
                value={typeof propItem.imageUrl === 'string' ? propItem.imageUrl : ''}
                onInput={(event) =>
                  onUpdateProperty({
                    imageUrl: event.currentTarget.value,
                  })
                }
              />
            </label>
          )}

          {property === 'disabled' && (
            <label class="nl-checkbox-row">
              <input
                type="checkbox"
                checked={Boolean(propItem.disabled)}
                onChange={(event) =>
                  onUpdateProperty({
                    disabled: event.currentTarget.checked,
                  })
                }
              />
              <span>Disable layer interaction</span>
            </label>
          )}

          <div class="nl-field-grid nl-field-grid-2">
            <label class="nl-field">
              <span>Transition (ms)</span>
              <input
                class="nl-input nl-tabular"
                type="number"
                min={0}
                max={5000}
                step={50}
                data-testid={isPrimaryRow ? 'nl-set-layer-transition-ms' : `nl-set-layer-transition-ms-${groupId}-${propItem.id}`}
                value={transitionMsVal}
                onInput={(event) => {
                  const next = Math.max(0, Math.min(5000, Number(event.currentTarget.value)));
                  onUpdateProperty({
                    transitionMs: Number.isFinite(next) ? next : 0,
                  });
                }}
              />
            </label>
            <label class="nl-field">
              <span>Easing</span>
              <select
                class="select-field"
                data-testid={isPrimaryRow ? 'nl-set-layer-transition-easing' : `nl-set-layer-transition-easing-${groupId}-${propItem.id}`}
                value={transitionEasingVal}
                onChange={(event) =>
                  onUpdateProperty({
                    transitionEasing: event.currentTarget.value,
                  })
                }
              >
                {SET_LAYER_EASING_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {transitionEasingVal === 'spring' && (
            <div
              class="nl-field-grid nl-field-grid-2"
              data-testid={isPrimaryRow ? 'nl-set-layer-spring-params' : `nl-set-layer-spring-params-${groupId}-${propItem.id}`}
            >
              <label class="nl-field">
                <span>Stiffness</span>
                <input
                  class="nl-input nl-tabular"
                  type="number"
                  min={10}
                  max={2000}
                  step={10}
                  data-testid={isPrimaryRow ? 'nl-spring-stiffness' : `nl-spring-stiffness-${groupId}-${propItem.id}`}
                  value={
                    typeof propItem.springStiffness === 'number'
                      ? propItem.springStiffness
                      : DEFAULT_LAYER_SPRING_PARAMS.stiffness
                  }
                  onInput={(event) => {
                    const next = Math.max(10, Math.min(2000, Number(event.currentTarget.value)));
                    onUpdateProperty({
                      springStiffness: Number.isFinite(next)
                        ? next
                        : DEFAULT_LAYER_SPRING_PARAMS.stiffness,
                    });
                  }}
                />
              </label>
              <label class="nl-field">
                <span>Damping</span>
                <input
                  class="nl-input nl-tabular"
                  type="number"
                  min={1}
                  max={200}
                  step={1}
                  data-testid={isPrimaryRow ? 'nl-spring-damping' : `nl-spring-damping-${groupId}-${propItem.id}`}
                  value={
                    typeof propItem.springDamping === 'number'
                      ? propItem.springDamping
                      : DEFAULT_LAYER_SPRING_PARAMS.damping
                  }
                  onInput={(event) => {
                    const next = Math.max(1, Math.min(200, Number(event.currentTarget.value)));
                    onUpdateProperty({
                      springDamping: Number.isFinite(next)
                        ? next
                        : DEFAULT_LAYER_SPRING_PARAMS.damping,
                    });
                  }}
                />
              </label>
              <label class="nl-field">
                <span>Mass</span>
                <input
                  class="nl-input nl-tabular"
                  type="number"
                  min={0.1}
                  max={20}
                  step={0.1}
                  data-testid={isPrimaryRow ? 'nl-spring-mass' : `nl-spring-mass-${groupId}-${propItem.id}`}
                  value={
                    typeof propItem.springMass === 'number'
                      ? propItem.springMass
                      : DEFAULT_LAYER_SPRING_PARAMS.mass
                  }
                  onInput={(event) => {
                    const next = Math.max(0.1, Math.min(20, Number(event.currentTarget.value)));
                    onUpdateProperty({
                      springMass: Number.isFinite(next)
                        ? next
                        : DEFAULT_LAYER_SPRING_PARAMS.mass,
                    });
                  }}
                />
              </label>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
