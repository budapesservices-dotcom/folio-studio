import type {
  AnimationBlend1D,
  AnimationStateMachine,
  AnimationStateNode,
  StateMachineNumberParameter,
} from '../../core/document/types';
import { STATE_MACHINE_LIMITS } from '../../core/document/stateMachineModel';
import { updateStateInMachine } from './stateMachineEditorModel';

interface StateMachineBlendInspectorProps {
  machine: AnimationStateMachine;
  state: AnimationStateNode;
  pageClips: readonly { id: string; name: string; durationMs: number }[];
  onUpdateMachine: (nextMachine: AnimationStateMachine, description?: string, coalesceKey?: string) => void;
}

function makeEntryId(entries: AnimationBlend1D['entries']): string {
  const used = new Set(entries.map((entry) => entry.id));
  let index = 1;
  while (used.has(`blend-entry-${index}`)) index += 1;
  return `blend-entry-${index}`;
}

function createInitialBlend(
  parameter: StateMachineNumberParameter,
  clips: StateMachineBlendInspectorProps['pageClips'],
): AnimationBlend1D {
  const lower = parameter.min !== undefined ? parameter.min : parameter.defaultValue - 1;
  const upper = parameter.max !== undefined && parameter.max > lower
    ? parameter.max
    : Math.max(lower + 1, parameter.defaultValue + 1);
  return {
    parameterId: parameter.id,
    entries: clips.slice(0, 2).map((clip, index) => ({
      id: `blend-entry-${index + 1}`,
      clipId: clip.id,
      threshold: index === 0 ? lower : upper,
    })),
  };
}

export function StateMachineBlendInspector({
  machine,
  state,
  pageClips,
  onUpdateMachine,
}: StateMachineBlendInspectorProps) {
  const numericParameters = machine.parameters.filter(
    (parameter): parameter is StateMachineNumberParameter => parameter.type === 'number',
  );
  const blend = state.blend1D;
  const selectedParameter = numericParameters.find((parameter) => parameter.id === blend?.parameterId);

  const patchBlend = (nextBlend: AnimationBlend1D, description: string) => {
    const next = updateStateInMachine(machine, state.id, {
      clipId: null,
      blend1D: nextBlend,
    });
    onUpdateMachine(next, description);
  };

  const switchStateType = (nextType: string) => {
    if (nextType === 'single') {
      const next = updateStateInMachine(machine, state.id, {
        clipId: blend?.entries[0]?.clipId ?? pageClips[0]?.id ?? null,
        blend1D: undefined,
      });
      onUpdateMachine(next, `Convert "${state.name}" to Single Clip state`);
      return;
    }
    const parameter = numericParameters[0];
    if (!parameter || pageClips.length < 2) return;
    const next = updateStateInMachine(machine, state.id, {
      clipId: null,
      blend1D: createInitialBlend(parameter, pageClips),
    });
    onUpdateMachine(next, `Convert "${state.name}" to 1D Blend state`);
  };

  const updateEntry = (entryId: string, patch: { clipId?: string; threshold?: number }) => {
    if (!blend) return;
    const entries = blend.entries.map((entry) =>
      entry.id === entryId ? { ...entry, ...patch } : entry,
    );
    if (patch.threshold !== undefined) {
      const threshold = patch.threshold;
      if (entries.some((entry) => entry.id !== entryId && entry.threshold === threshold)) return;
      entries.sort((a, b) => a.threshold - b.threshold);
    }
    patchBlend({ ...blend, entries }, `Update 1D Blend entry in "${state.name}"`);
  };

  const addEntry = () => {
    if (!blend || blend.entries.length >= STATE_MACHINE_LIMITS.MAX_BLEND_1D_ENTRIES) return;
    const usedClipIds = new Set(blend.entries.map((entry) => entry.clipId));
    const clip = pageClips.find((candidate) => !usedClipIds.has(candidate.id));
    if (!clip) return;
    const last = blend.entries[blend.entries.length - 1];
    const nextThreshold = Math.max(last.threshold + 1, selectedParameter?.defaultValue ?? last.threshold + 1);
    patchBlend({
      ...blend,
      entries: [...blend.entries, {
        id: makeEntryId(blend.entries),
        clipId: clip.id,
        threshold: nextThreshold,
      }],
    }, `Add 1D Blend entry to "${state.name}"`);
  };

  const removeEntry = (entryId: string) => {
    if (!blend || blend.entries.length <= 2) return;
    const entries = blend.entries.filter((entry) => entry.id !== entryId);
    patchBlend({ ...blend, entries }, `Remove 1D Blend entry from "${state.name}"`);
  };

  return (
    <>
      <label class="sm-field">
        <span class="sm-field-label">State Type</span>
        <select
          class="sm-select"
          aria-label="State type"
          data-testid="sm-state-type-select"
          value={blend ? 'blend1D' : 'single'}
          onChange={(event) => switchStateType(event.currentTarget.value)}
        >
          <option value="single">Single Clip</option>
          <option value="blend1D" disabled={numericParameters.length === 0 || pageClips.length < 2}>
            1D Blend State
          </option>
        </select>
        {!blend && (numericParameters.length === 0 || pageClips.length < 2) && (
          <span class="sm-field-hint">
            1D Blend needs one Number parameter and at least two clips.
          </span>
        )}
      </label>

      {!blend ? (
        <label class="sm-field">
          <span class="sm-field-label">Animation Clip</span>
          <select
            class="sm-select"
            aria-label="Bound animation clip"
            data-testid="sm-state-clip-select"
            value={state.clipId ?? ''}
            onChange={(event) => {
              const raw = event.currentTarget.value;
              const next = updateStateInMachine(machine, state.id, {
                clipId: raw === '' ? null : raw,
              });
              onUpdateMachine(next, `Bind clip to state "${state.name}"`);
            }}
          >
            <option value="">None (Rest Pose)</option>
            {pageClips.map((clip) => (
              <option key={clip.id} value={clip.id}>
                {clip.name} ({(clip.durationMs / 1000).toFixed(2)}s)
              </option>
            ))}
          </select>
        </label>
      ) : (
        <>
          <label class="sm-field">
            <span class="sm-field-label">Blend Parameter</span>
            <select
              class="sm-select"
              aria-label="1D Blend parameter"
              data-testid="sm-blend-parameter-select"
              value={blend.parameterId}
              onChange={(event) => {
                const parameterId = event.currentTarget.value;
                if (!numericParameters.some((parameter) => parameter.id === parameterId)) return;
                patchBlend({ ...blend, parameterId }, `Change 1D Blend parameter for "${state.name}"`);
              }}
            >
              {numericParameters.map((parameter) => (
                <option key={parameter.id} value={parameter.id}>{parameter.name}</option>
              ))}
            </select>
          </label>
          <div class="sm-blend-entries" data-testid="sm-blend-entries">
            <div class="sm-blend-entries-header">
              <span>Threshold</span>
              <span>Animation Clip</span>
              <span aria-hidden="true" />
            </div>
            {blend.entries.map((entry) => {
              const usedByOthers = new Set(blend.entries.filter((candidate) => candidate.id !== entry.id).map((candidate) => candidate.clipId));
              return (
                <div class="sm-blend-entry" key={entry.id} data-testid="sm-blend-entry">
                  <input
                    type="number"
                    class="sm-input sm-input-num"
                    aria-label={`Blend threshold for ${entry.id}`}
                    data-testid={`sm-blend-threshold-${entry.id}`}
                    value={entry.threshold}
                    step="0.1"
                    onChange={(event) => {
                      const threshold = Number.parseFloat(event.currentTarget.value);
                      if (Number.isFinite(threshold)) updateEntry(entry.id, { threshold });
                    }}
                  />
                  <select
                    class="sm-select"
                    aria-label={`Blend clip for ${entry.id}`}
                    value={entry.clipId}
                    onChange={(event) => updateEntry(entry.id, { clipId: event.currentTarget.value })}
                  >
                    {pageClips.filter((clip) => !usedByOthers.has(clip.id) || clip.id === entry.clipId).map((clip) => (
                      <option key={clip.id} value={clip.id}>{clip.name}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    class="mt-btn sm-btn-danger"
                    aria-label={`Remove blend entry ${entry.id}`}
                    disabled={blend.entries.length <= 2}
                    onClick={() => removeEntry(entry.id)}
                  >
                    ×
                  </button>
                </div>
              );
            })}
          </div>
          <div class="sm-inspector-actions">
            <button
              type="button"
              class="mt-btn"
              data-testid="sm-blend-add-entry"
              disabled={blend.entries.length >= STATE_MACHINE_LIMITS.MAX_BLEND_1D_ENTRIES || blend.entries.length >= pageClips.length}
              onClick={addEntry}
            >
              + Add Clip
            </button>
          </div>
          <span class="sm-field-hint">
            Clips are sampled together on a normalized timeline. Values between thresholds blend smoothly.
          </span>
        </>
      )}
    </>
  );
}
