import type { JSX } from 'preact';
import type { DesignNode } from '../../../../core/document/types';
import { renderVariablePicker } from '../shared/sharedControls';
import type { NodeLogicFieldContext } from '../shared/types';

function renderAstTargetPicker(
  ctx: NodeLogicFieldContext,
  label: string,
  candidates: readonly DesignNode[],
): JSX.Element {
  const { node, targetNodeId, onUpdateNodeData } = ctx;
  return (
    <label class="nl-field">
      <span>{label}</span>
      <select
        class="select-field"
        value={targetNodeId}
        onChange={(event) => onUpdateNodeData(node.id, { targetNodeId: event.currentTarget.value })}
      >
        <option value="">Select layer…</option>
        {candidates.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name} ({item.type})
          </option>
        ))}
      </select>
    </label>
  );
}

/** Built-in controls shared across all 9 Event nodes (+ legacy On Page Load): Once, Debounce (ms), Throttle (ms). */
function renderEventControls(ctx: NodeLogicFieldContext): JSX.Element {
  const { node, onUpdateNodeData } = ctx;
  return (
    <div class="nl-event-common-box" data-testid="nl-event-common-controls">
      <div class="nl-section-label">Event Controls</div>
      <p class="nl-inspector-hint">
        Debounce runs after input settles for the selected delay. Throttle runs the first event immediately and ignores repeats until its interval ends. When both are set, Debounce takes precedence.
      </p>
      <label class="nl-checkbox-row">
        <input
          type="checkbox"
          checked={Boolean(node.data.once)}
          onChange={(event) => onUpdateNodeData(node.id, { once: event.currentTarget.checked })}
        />
        <span>
          {node.type === 'event.on-hover'
            ? 'Once (fire on first entry; leave always restores)'
            : 'Once (fire only on first trigger)'}
        </span>
      </label>
      <div class="nl-field-grid nl-field-grid-2">
        <label class="nl-field">
          <span>Debounce (ms)</span>
          <input
            class="nl-input nl-tabular"
            type="number"
            min={0}
            max={60000}
            step={1}
            aria-label="Debounce milliseconds"
            value={typeof node.data.debounceMs === 'number' ? node.data.debounceMs : 0}
            onInput={(event) => {
              const next = Math.max(0, Number(event.currentTarget.value));
              onUpdateNodeData(node.id, { debounceMs: Number.isFinite(next) ? next : 0 });
            }}
          />
        </label>
        <label class="nl-field">
          <span>Throttle (ms)</span>
          <input
            class="nl-input nl-tabular"
            type="number"
            min={0}
            max={60000}
            step={1}
            aria-label="Throttle milliseconds"
            value={typeof node.data.throttleMs === 'number' ? node.data.throttleMs : 0}
            onInput={(event) => {
              const next = Math.max(0, Number(event.currentTarget.value));
              onUpdateNodeData(node.id, { throttleMs: Number.isFinite(next) ? next : 0 });
            }}
          />
        </label>
      </div>
    </div>
  );
}

export function renderEventNodeFields(ctx: NodeLogicFieldContext): JSX.Element | null {
  const { node, scopedAstNodes, animations, onUpdateNodeData } = ctx;

  switch (node.type) {
    case 'event.on-click':
      return (
        <>
          {renderAstTargetPicker(ctx, 'Target layer', scopedAstNodes)}
          <label class="nl-field">
            <span>Click mode</span>
            <select
              class="select-field"
              value={typeof node.data.mode === 'string' ? node.data.mode : 'click'}
              onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
            >
              <option value="click">Click</option>
              <option value="double-click">Double Click</option>
              <option value="click-outside">Click Outside</option>
            </select>
          </label>
          {renderEventControls(ctx)}
        </>
      );

    case 'event.on-hover':
      return (
        <>
          {renderAstTargetPicker(ctx, 'Target layer', scopedAstNodes)}
          <p class="nl-inspector-hint" data-testid="nl-hover-auto-restore-hint">
            Connected actions run on pointer enter. Their visual changes are restored automatically on pointer leave.
          </p>
          {renderEventControls(ctx)}
        </>
      );

    case 'event.on-input':
      return (
        <>
          {renderAstTargetPicker(ctx, 'Target input / form layer', scopedAstNodes)}
          <label class="nl-field">
            <span>Input event</span>
            <select
              class="select-field"
              value={typeof node.data.mode === 'string' ? node.data.mode : 'change'}
              onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
            >
              <option value="change">Change</option>
              <option value="focus">Focus</option>
              <option value="blur">Blur</option>
              <option value="submit">Submit</option>
            </select>
          </label>
          {renderEventControls(ctx)}
        </>
      );

    case 'event.on-key-press':
      return (
        <>
          <label class="nl-field">
            <span>Key / Shortcut combo</span>
            <input
              class="nl-input"
              type="text"
              placeholder="e.g. Enter, Escape, Ctrl+K"
              value={typeof node.data.keyCombo === 'string' ? node.data.keyCombo : 'Enter'}
              onInput={(event) => onUpdateNodeData(node.id, { keyCombo: event.currentTarget.value })}
            />
          </label>
          <label class="nl-field">
            <span>Key phase</span>
            <select
              class="select-field"
              value={node.data.phase === 'up' || node.data.direction === 'up' ? 'up' : 'down'}
              onChange={(event) => onUpdateNodeData(node.id, {
                phase: event.currentTarget.value,
                direction: event.currentTarget.value,
              })}
            >
              <option value="down">Key Down</option>
              <option value="up">Key Up</option>
            </select>
          </label>
          {renderEventControls(ctx)}
        </>
      );

    case 'event.on-drag':
      return (
        <>
          {renderAstTargetPicker(ctx, 'Draggable layer', scopedAstNodes)}
          <label class="nl-field">
            <span>Drag phase</span>
            <select
              class="select-field"
              value={typeof node.data.phase === 'string' ? node.data.phase : 'start'}
              onChange={(event) => onUpdateNodeData(node.id, { phase: event.currentTarget.value })}
            >
              <option value="start">Drag Start</option>
              <option value="move">Drag Move</option>
              <option value="drop">Drop</option>
            </select>
          </label>
          {renderEventControls(ctx)}
        </>
      );

    case 'event.on-pointer-move':
      return (
        <>
          <p class="nl-inspector-hint" data-testid="nl-pointer-move-hint">
            Tracks the global mouse, pen, or touch pointer. Choose a character root or layer to also receive local coordinates that account for nested 2D rotation, scale, and transforms.
          </p>
          {renderAstTargetPicker(ctx, 'Tracked character / root layer (optional)', scopedAstNodes)}
          <div class="nl-event-common-box" data-testid="nl-pointer-move-outputs">
            <div class="nl-section-label">Pointer outputs</div>
            <div class="nl-inspector-hint">
              <div><strong>X / Y</strong> — viewport CSS pixels.</div>
              <div><strong>Normalized / Centered X / Y</strong> — viewport values (0–1 / -1–1).</div>
              <div><strong>Local X / Y</strong> — pixels from the tracked layer's top-left, in its own transformed coordinate space.</div>
              <div><strong>Local Normalized / Centered X / Y</strong> — position relative to the tracked layer (not clamped, so values can go outside 0–1).</div>
              <div><strong>Local Angle</strong> — degrees from the layer center; positive values rotate clockwise.</div>
              <div><strong>Local Target Available</strong> — false when no layer is selected or its transform cannot be mapped safely.</div>
              <div><strong>Pointer details</strong> — viewport size, device type, primary pointer, and pressed buttons.</div>
            </div>
          </div>
          {renderEventControls(ctx)}
        </>
      );

    case 'event.on-scroll-view': {
      const mode = typeof node.data.mode === 'string' ? node.data.mode : 'enter-view';
      return (
        <>
          <label class="nl-field">
            <span>Scroll trigger</span>
            <select
              class="select-field"
              value={mode}
              onChange={(event) => onUpdateNodeData(node.id, { mode: event.currentTarget.value })}
            >
              <option value="page-scroll">Page Scroll</option>
              <option value="enter-view">Enter View</option>
              <option value="leave-view">Leave View</option>
            </select>
          </label>
          {mode !== 'page-scroll' && renderAstTargetPicker(ctx, 'Observed layer', scopedAstNodes)}
          <label class="nl-field">
            <span>Visibility threshold (0 – 1)</span>
            <input
              class="nl-input nl-tabular"
              type="number"
              min={0}
              max={1}
              step={0.1}
              value={typeof node.data.threshold === 'number' ? node.data.threshold : 0.2}
              onInput={(event) => {
                const next = Math.max(0, Math.min(1, Number(event.currentTarget.value)));
                onUpdateNodeData(node.id, { threshold: Number.isFinite(next) ? next : 0.2 });
              }}
            />
          </label>
          {renderEventControls(ctx)}
        </>
      );
    }

    case 'event.on-lifecycle': {
      const trigger = typeof node.data.trigger === 'string' ? node.data.trigger : 'page-load';
      return (
        <>
          <label class="nl-field">
            <span>Lifecycle trigger</span>
            <select
              class="select-field"
              value={trigger}
              onChange={(event) => onUpdateNodeData(node.id, { trigger: event.currentTarget.value })}
            >
              <option value="page-load">Page Load</option>
              <option value="route-change">Route Change</option>
              <option value="resize">Viewport Resize</option>
              <option value="animation-end">Animation End</option>
            </select>
          </label>
          {trigger === 'animation-end' && (
            <label class="nl-field">
              <span>Watched animation clip</span>
              <select
                class="select-field"
                value={typeof node.data.clipId === 'string' ? node.data.clipId : ''}
                onChange={(event) => onUpdateNodeData(node.id, { clipId: event.currentTarget.value })}
              >
                <option value="">Any animation clip</option>
                {animations.map((clip) => (
                  <option key={clip.id} value={clip.id}>{clip.name}</option>
                ))}
              </select>
            </label>
          )}
          {renderEventControls(ctx)}
        </>
      );
    }

    case 'event.on-state-change':
      return (
        <>
          {renderVariablePicker(ctx)}
          {renderEventControls(ctx)}
        </>
      );

    // Legacy v1 event node
    case 'event.on-page-load':
      return (
        <>
          <p class="nl-inspector-hint">Legacy Page Load trigger. Runs once when this page mounts.</p>
          {renderEventControls(ctx)}
        </>
      );

    default:
      return null;
  }
}
