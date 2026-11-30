import type { JSX } from 'preact';
import {
  renderAstTargetPicker,
  renderEventControls,
  renderVariablePicker,
} from '../shared/sharedControls';
import type { NodeLogicFieldContext } from '../shared/types';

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
          <label class="nl-field">
            <span>Hover phase</span>
            <select
              class="select-field"
              value={node.data.phase === 'leave' ? 'leave' : 'enter'}
              onChange={(event) => onUpdateNodeData(node.id, { phase: event.currentTarget.value })}
            >
              <option value="enter">Enter</option>
              <option value="leave">Leave</option>
            </select>
          </label>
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
              value={node.data.phase === 'up' ? 'up' : 'down'}
              onChange={(event) => onUpdateNodeData(node.id, { phase: event.currentTarget.value })}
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
