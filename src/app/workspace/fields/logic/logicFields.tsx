import type { JSX } from 'preact';
import { analyzeRegexPattern } from '../../../../engines/codegen/sanitize';
import { LOGIC_COMPARE_OPERATORS } from '../../../../engines/prototype';
import { renderScopedDataPicker } from '../shared/sharedControls';
import type { NodeLogicFieldContext } from '../shared/types';

function parseLooseValue(raw: string): string | number {
  const trimmed = raw.trim();
  if (trimmed !== '' && Number.isFinite(Number(trimmed))) {
    return Number(trimmed);
  }
  return raw;
}

export function renderLogicNodeFields(ctx: NodeLogicFieldContext): JSX.Element | null {
  const { node, onUpdateNodeData } = ctx;

  switch (node.type) {
    case 'logic.branch': {
      const mode = typeof node.data.mode === 'string' ? node.data.mode : 'if-else';
      return (
        <>
          <label class="nl-field">
            <span>Branch mode</span>
            <select
              class="select-field"
              value={mode}
              onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
            >
              <option value="if-else">If / Else</option>
              <option value="else-if">If / Else If / Else</option>
              <option value="switch-case">Switch / Case</option>
            </select>
          </label>
          {renderScopedDataPicker(
            ctx,
            mode === 'switch-case'
              ? 'Switch value from Pipeline (Scoped)'
              : 'Condition from Pipeline (Scoped)',
            'pipelineRef',
            mode === 'switch-case' ? undefined : ['boolean'],
          )}
          {mode === 'switch-case' ? (
            <div class="nl-field-grid nl-field-grid-2">
              <label class="nl-field">
                <span>Case A match</span>
                <input
                  class="nl-input"
                  type="text"
                  placeholder="e.g. admin"
                  value={typeof node.data.caseA === 'string' ? node.data.caseA : ''}
                  onInput={(event) => onUpdateNodeData(node.id, { caseA: event.currentTarget.value })}
                />
              </label>
              <label class="nl-field">
                <span>Case B match</span>
                <input
                  class="nl-input"
                  type="text"
                  placeholder="e.g. editor"
                  value={typeof node.data.caseB === 'string' ? node.data.caseB : ''}
                  onInput={(event) => onUpdateNodeData(node.id, { caseB: event.currentTarget.value })}
                />
              </label>
            </div>
          ) : (
            <label class="nl-field">
              <span>Fallback condition (when Pipeline &amp; Condition port are unset)</span>
              <select
                class="select-field"
                value={String(Boolean(node.data.condition))}
                onChange={(event) => onUpdateNodeData(node.id, { condition: event.currentTarget.value === 'true' })}
              >
                <option value="true">True</option>
                <option value="false">False</option>
              </select>
            </label>
          )}
        </>
      );
    }

    case 'logic.condition': {
      const mode = typeof node.data.mode === 'string' ? node.data.mode : 'compare';
      return (
        <>
          <label class="nl-field">
            <span>Evaluation mode</span>
            <select
              class="select-field"
              value={mode}
              onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
            >
              <option value="compare">Compare (==, !=, &gt;, &lt;…)</option>
              <option value="and">AND (Left &amp;&amp; Right)</option>
              <option value="or">OR (Left || Right)</option>
              <option value="not">NOT (!Left)</option>
              <option value="is-empty">Is Empty</option>
              <option value="regex">Regex Match</option>
            </select>
          </label>
          {mode === 'compare' && (
            <label class="nl-field">
              <span>Operator</span>
              <select
                class="select-field"
                value={String(node.data.operator ?? '==')}
                onChange={(event) => onUpdateNodeData(node.id, { operator: event.currentTarget.value })}
              >
                {LOGIC_COMPARE_OPERATORS.map((op) => (
                  <option key={op} value={op}>{op}</option>
                ))}
              </select>
            </label>
          )}
          {renderScopedDataPicker(ctx, 'Left / A from Pipeline (Scoped)', 'leftRef')}
          {mode !== 'not' && mode !== 'is-empty' && mode !== 'regex' && (
            renderScopedDataPicker(ctx, 'Right / B from Pipeline (Scoped)', 'rightRef')
          )}
          {mode === 'regex' ? (
            <>
              <label class="nl-field">
                <span>Regex pattern</span>
                <input
                  class="nl-input"
                  type="text"
                  placeholder="e.g. ^[^@]+@[^@]+\.[^@]+$"
                  value={typeof node.data.pattern === 'string' ? node.data.pattern : ''}
                  onInput={(event) => onUpdateNodeData(node.id, { pattern: event.currentTarget.value })}
                />
                {typeof node.data.pattern === 'string' && node.data.pattern.length > 0 && (() => {
                  const regexCheck = analyzeRegexPattern(node.data.pattern);
                  if (regexCheck.ok) return null;
                  return (
                    <span class="nl-field-error" role="alert">
                      {regexCheck.reason ?? 'Invalid or unsafe regular expression.'}
                    </span>
                  );
                })()}
              </label>
              <label class="nl-field">
                <span>Left / A fallback</span>
                <input
                  class="nl-input"
                  type="text"
                  placeholder="Value to test when no pipeline source is connected"
                  value={node.data.left === null || node.data.left === undefined ? '' : String(node.data.left)}
                  onInput={(event) => onUpdateNodeData(node.id, { left: event.currentTarget.value })}
                />
              </label>
            </>
          ) : (
            <div class="nl-field-grid nl-field-grid-2">
              <label class="nl-field">
                <span>Left / A fallback</span>
                <input
                  class="nl-input"
                  type="text"
                  value={node.data.left === null || node.data.left === undefined ? '' : String(node.data.left)}
                  onInput={(event) => onUpdateNodeData(node.id, { left: parseLooseValue(event.currentTarget.value) })}
                />
              </label>
              {mode !== 'not' && mode !== 'is-empty' && (
                <label class="nl-field">
                  <span>Right / B fallback</span>
                  <input
                    class="nl-input"
                    type="text"
                    value={node.data.right === null || node.data.right === undefined ? '' : String(node.data.right)}
                    onInput={(event) => onUpdateNodeData(node.id, { right: parseLooseValue(event.currentTarget.value) })}
                  />
                </label>
              )}
            </div>
          )}
        </>
      );
    }

    case 'logic.math': {
      const op = typeof node.data.operation === 'string' ? node.data.operation : '+';
      return (
        <>
          <label class="nl-field">
            <span>Operation</span>
            <select
              class="select-field"
              value={op}
              onChange={(event) => onUpdateNodeData(node.id, { operation: event.currentTarget.value })}
            >
              <option value="+">Add (A + B)</option>
              <option value="-">Subtract (A - B)</option>
              <option value="*">Multiply (A * B)</option>
              <option value="/">Divide (A / B)</option>
              <option value="%">Modulo (A % B)</option>
              <option value="clamp">Clamp (Min – Max)</option>
              <option value="map-range">Map Range</option>
            </select>
          </label>
          <div class="nl-field-grid nl-field-grid-2">
            <label class="nl-field">
              <span>A fallback</span>
              <input
                class="nl-input nl-tabular"
                type="number"
                value={typeof node.data.a === 'number' ? node.data.a : 0}
                onInput={(event) => onUpdateNodeData(node.id, { a: Number(event.currentTarget.value) || 0 })}
              />
            </label>
            {op !== 'clamp' && op !== 'map-range' && (
              <label class="nl-field">
                <span>B fallback</span>
                <input
                  class="nl-input nl-tabular"
                  type="number"
                  value={typeof node.data.b === 'number' ? node.data.b : 1}
                  onInput={(event) => onUpdateNodeData(node.id, { b: Number(event.currentTarget.value) || 0 })}
                />
              </label>
            )}
          </div>
          {op === 'clamp' && (
            <div class="nl-field-grid nl-field-grid-2">
              <label class="nl-field">
                <span>Min</span>
                <input
                  class="nl-input nl-tabular"
                  type="number"
                  value={typeof node.data.min === 'number' ? node.data.min : 0}
                  onInput={(event) => onUpdateNodeData(node.id, { min: Number(event.currentTarget.value) || 0 })}
                />
              </label>
              <label class="nl-field">
                <span>Max</span>
                <input
                  class="nl-input nl-tabular"
                  type="number"
                  value={typeof node.data.max === 'number' ? node.data.max : 100}
                  onInput={(event) => onUpdateNodeData(node.id, { max: Number(event.currentTarget.value) || 0 })}
                />
              </label>
            </div>
          )}
          {op === 'map-range' && (
            <>
              <div class="nl-field-grid nl-field-grid-2">
                <label class="nl-field">
                  <span>In Min</span>
                  <input
                    class="nl-input nl-tabular"
                    type="number"
                    value={typeof node.data.inMin === 'number' ? node.data.inMin : 0}
                    onInput={(event) => onUpdateNodeData(node.id, { inMin: Number(event.currentTarget.value) || 0 })}
                  />
                </label>
                <label class="nl-field">
                  <span>In Max</span>
                  <input
                    class="nl-input nl-tabular"
                    type="number"
                    value={typeof node.data.inMax === 'number' ? node.data.inMax : 100}
                    onInput={(event) => onUpdateNodeData(node.id, { inMax: Number(event.currentTarget.value) || 0 })}
                  />
                </label>
              </div>
              <div class="nl-field-grid nl-field-grid-2">
                <label class="nl-field">
                  <span>Out Min</span>
                  <input
                    class="nl-input nl-tabular"
                    type="number"
                    value={typeof node.data.outMin === 'number' ? node.data.outMin : 0}
                    onInput={(event) => onUpdateNodeData(node.id, { outMin: Number(event.currentTarget.value) || 0 })}
                  />
                </label>
                <label class="nl-field">
                  <span>Out Max</span>
                  <input
                    class="nl-input nl-tabular"
                    type="number"
                    value={typeof node.data.outMax === 'number' ? node.data.outMax : 1}
                    onInput={(event) => onUpdateNodeData(node.id, { outMax: Number(event.currentTarget.value) || 0 })}
                  />
                </label>
              </div>
            </>
          )}
        </>
      );
    }

    case 'logic.text': {
      const mode = typeof node.data.mode === 'string' ? node.data.mode : 'template';
      return (
        <>
          <label class="nl-field">
            <span>Text mode</span>
            <select
              class="select-field"
              value={mode}
              onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
            >
              <option value="template">Template ({'{{variable}}'})</option>
              <option value="format-number">Format Number</option>
              <option value="format-currency">Format Currency</option>
            </select>
          </label>
          {renderScopedDataPicker(ctx, 'Input value from Pipeline (Scoped)', 'pipelineRef')}
          {mode === 'template' ? (
            <label class="nl-field">
              <span>Template string</span>
              <input
                class="nl-input"
                type="text"
                value={typeof node.data.template === 'string' ? node.data.template : '{{value}}'}
                onInput={(event) => onUpdateNodeData(node.id, { template: event.currentTarget.value })}
              />
            </label>
          ) : (
            <div class="nl-field-grid nl-field-grid-2">
              <label class="nl-field">
                <span>Locale</span>
                <input
                  class="nl-input"
                  type="text"
                  placeholder="en-US or id-ID"
                  value={typeof node.data.locale === 'string' ? node.data.locale : 'en-US'}
                  onInput={(event) => onUpdateNodeData(node.id, { locale: event.currentTarget.value })}
                />
              </label>
              {mode === 'format-currency' ? (
                <label class="nl-field">
                  <span>Currency</span>
                  <input
                    class="nl-input"
                    type="text"
                    placeholder="USD, IDR, EUR"
                    value={typeof node.data.currency === 'string' ? node.data.currency : 'USD'}
                    onInput={(event) => onUpdateNodeData(node.id, { currency: event.currentTarget.value })}
                  />
                </label>
              ) : (
                <label class="nl-field">
                  <span>Decimals</span>
                  <input
                    class="nl-input nl-tabular"
                    type="number"
                    min={0}
                    max={6}
                    value={typeof node.data.decimals === 'number' ? node.data.decimals : 2}
                    onInput={(event) => onUpdateNodeData(node.id, { decimals: Math.max(0, Math.min(6, Number(event.currentTarget.value) || 0)) })}
                  />
                </label>
              )}
            </div>
          )}
        </>
      );
    }

    case 'logic.list': {
      const op = typeof node.data.operation === 'string' ? node.data.operation : 'filter';
      return (
        <>
          <label class="nl-field">
            <span>List operation</span>
            <select
              class="select-field"
              value={op}
              onChange={(event) => onUpdateNodeData(node.id, { operation: event.currentTarget.value })}
            >
              <option value="filter">Filter</option>
              <option value="sort">Sort</option>
              <option value="count">Count</option>
              <option value="map">Map (extract field)</option>
            </select>
          </label>
          {op !== 'count' && (
            <label class="nl-field">
              <span>Item field (optional for primitives)</span>
              <input
                class="nl-input"
                type="text"
                placeholder="e.g. title, price, category"
                value={typeof node.data.field === 'string' ? node.data.field : ''}
                onInput={(event) => onUpdateNodeData(node.id, { field: event.currentTarget.value })}
              />
            </label>
          )}
          {op === 'filter' && (
            <label class="nl-field">
              <span>Match value (fallback if Query unwired)</span>
              <input
                class="nl-input"
                type="text"
                placeholder="Substring or exact match"
                value={typeof node.data.matchValue === 'string' ? node.data.matchValue : ''}
                onInput={(event) => onUpdateNodeData(node.id, { matchValue: event.currentTarget.value })}
              />
            </label>
          )}
          {op === 'sort' && (
            <label class="nl-field">
              <span>Sort order</span>
              <select
                class="select-field"
                value={node.data.sortOrder === 'desc' ? 'desc' : 'asc'}
                onChange={(event) => onUpdateNodeData(node.id, { sortOrder: event.currentTarget.value })}
              >
                <option value="asc">Ascending (A → Z / 0 → 9)</option>
                <option value="desc">Descending (Z → A / 9 → 0)</option>
              </select>
            </label>
          )}
        </>
      );
    }

    // Legacy v1 logic nodes
    case 'logic.compare':
      return (
        <>
          <label class="nl-field">
            <span>Operator</span>
            <select
              class="select-field"
              value={String(node.data.operator ?? '==')}
              onChange={(event) => onUpdateNodeData(node.id, { operator: event.currentTarget.value })}
            >
              {LOGIC_COMPARE_OPERATORS.map((op) => (
                <option key={op} value={op}>{op}</option>
              ))}
            </select>
          </label>
          {renderScopedDataPicker(ctx, 'Left / A from Pipeline (Scoped)', 'leftRef')}
          {renderScopedDataPicker(ctx, 'Right / B from Pipeline (Scoped)', 'rightRef')}
        </>
      );

    case 'logic.template':
      return (
        <>
          {renderScopedDataPicker(ctx, 'Value from Pipeline (Scoped)', 'pipelineRef')}
          <label class="nl-field">
            <span>Template</span>
            <input
              class="nl-input"
              type="text"
              value={typeof node.data.template === 'string' ? node.data.template : '{{value}}'}
              onInput={(event) => onUpdateNodeData(node.id, { template: event.currentTarget.value })}
            />
          </label>
        </>
      );

    default:
      return null;
  }
}
