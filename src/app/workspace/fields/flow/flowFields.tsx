import type { JSX } from 'preact';
import type { NodeLogicFieldContext } from '../shared/types';

export function renderFlowNodeFields(ctx: NodeLogicFieldContext): JSX.Element | null {
  const { node, onUpdateNodeData } = ctx;

  switch (node.type) {
    case 'flow.delay':
      return (
        <>
          <div class="nl-field-grid nl-field-grid-2">
            <label class="nl-field">
              <span>Duration</span>
              <input
                class="nl-input nl-tabular"
                type="number"
                min={0}
                value={typeof node.data.duration === 'number' ? node.data.duration : 300}
                onInput={(event) => {
                  const next = Math.max(0, Number(event.currentTarget.value));
                  onUpdateNodeData(node.id, { duration: Number.isFinite(next) ? next : 0 });
                }}
              />
            </label>
            <label class="nl-field">
              <span>Unit</span>
              <select
                class="select-field"
                value={node.data.unit === 's' ? 's' : 'ms'}
                onChange={(event) => onUpdateNodeData(node.id, { unit: event.currentTarget.value })}
              >
                <option value="ms">Milliseconds (ms)</option>
                <option value="s">Seconds (s)</option>
              </select>
            </label>
          </div>
          <label class="nl-checkbox-row">
            <input
              type="checkbox"
              checked={Boolean(node.data.cancelPrevious)}
              onChange={(event) => onUpdateNodeData(node.id, { cancelPrevious: event.currentTarget.checked })}
            />
            <span>Cancel previous pending timer</span>
          </label>
        </>
      );

    case 'flow.loop-timer': {
      const mode = typeof node.data.mode === 'string' ? node.data.mode : 'for-each';
      return (
        <>
          <label class="nl-field">
            <span>Mode</span>
            <select
              class="select-field"
              value={mode}
              onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
            >
              <option value="for-each">For Each (List)</option>
              <option value="interval-start">Interval — Start</option>
              <option value="interval-stop">Interval — Stop</option>
            </select>
          </label>
          {mode === 'for-each' ? (
            <label class="nl-field">
              <span>Max iterations safety cap</span>
              <input
                class="nl-input nl-tabular"
                type="number"
                min={1}
                max={200}
                value={typeof node.data.maxIterations === 'number' ? node.data.maxIterations : 50}
                onInput={(event) => onUpdateNodeData(node.id, { maxIterations: Math.max(1, Math.min(200, Number(event.currentTarget.value) || 50)) })}
              />
            </label>
          ) : (
            <div class="nl-field-grid nl-field-grid-2">
              <label class="nl-field">
                <span>Timer ID</span>
                <input
                  class="nl-input"
                  type="text"
                  value={typeof node.data.timerId === 'string' ? node.data.timerId : 'timer-1'}
                  onInput={(event) => onUpdateNodeData(node.id, { timerId: event.currentTarget.value })}
                />
              </label>
              {mode === 'interval-start' && (
                <label class="nl-field">
                  <span>Interval (ms)</span>
                  <input
                    class="nl-input nl-tabular"
                    type="number"
                    min={50}
                    step={50}
                    value={typeof node.data.intervalMs === 'number' ? node.data.intervalMs : 1000}
                    onInput={(event) => onUpdateNodeData(node.id, { intervalMs: Math.max(50, Number(event.currentTarget.value) || 1000) })}
                  />
                </label>
              )}
            </div>
          )}
        </>
      );
    }

    case 'flow.control':
      return (
        <label class="nl-field">
          <span>Execution strategy</span>
          <select
            class="select-field"
            value={node.data.mode === 'parallel' ? 'parallel' : 'sequence'}
            onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
          >
            <option value="sequence">Sequence (Branch 1 → Branch 2 → Done)</option>
            <option value="parallel">Parallel / Wait All</option>
          </select>
        </label>
      );

    default:
      return null;
  }
}
