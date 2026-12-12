import type {
  AnimationBlend1D,
  AnimationStateMachine,
  AnimationStateNode,
  StateMachineNumberParameter,
  StateBlendMode,
} from '../../core/document/types';
import { STATE_MACHINE_LIMITS } from '../../core/document/stateMachineModel';
import {
  fitBlendEntriesToNumberParameter,
  updateStateInMachine,
} from './stateMachineEditorModel';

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

export function createInitialBlend(
  parameter: StateMachineNumberParameter,
  clips: StateMachineBlendInspectorProps['pageClips'],
  preferredClipId?: string | null,
): AnimationBlend1D {
  let lower = parameter.min ?? parameter.defaultValue - 1;
  let upper = parameter.max ?? parameter.defaultValue + 1;
  if (upper <= lower) {
    lower = Math.min(parameter.defaultValue - 1, upper - 1);
    upper = Math.max(parameter.defaultValue + 1, lower + 1);
  }

  const firstClip = clips.find((clip) => clip.id === preferredClipId) ?? clips[0];
  const secondClip = clips.find((clip) => clip.id !== firstClip?.id);
  const selectedClips = [firstClip, secondClip].filter(
    (clip): clip is StateMachineBlendInspectorProps['pageClips'][number] => Boolean(clip),
  );

  return {
    parameterId: parameter.id,
    entries: selectedClips.map((clip, index) => ({
      id: `blend-entry-${index + 1}`,
      clipId: clip.id,
      threshold: index === 0 ? lower : upper,
    })),
  };
}

export function getNextBlend1DThreshold(
  parameter: StateMachineNumberParameter,
  entries: AnimationBlend1D['entries'],
): number | null {
  if (entries.length < 2) return null;
  const lower = parameter.min ?? entries[0].threshold;
  const upper = parameter.max ?? entries[entries.length - 1].threshold;
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || upper <= lower) return null;

  const points = [...new Set([lower, ...entries.map((entry) => entry.threshold), upper])]
    .filter((point) => point >= lower && point <= upper)
    .sort((a, b) => a - b);
  let bestThreshold: number | null = null;
  let widestGap = 0;
  for (let index = 0; index < points.length - 1; index += 1) {
    const left = points[index];
    const right = points[index + 1];
    const midpoint = left + (right - left) / 2;
    if (right - left > widestGap && midpoint > left && midpoint < right) {
      widestGap = right - left;
      bestThreshold = midpoint;
    }
  }
  return bestThreshold;
}

export function StateMachineBlendInspector({
  machine,
  state,
  pageClips,
  onUpdateMachine,
}: StateMachineBlendInspectorProps) {
  const numericParameters = machine.parameters.filter(
    (parameter): parameter is StateMachineNumberParameter =>
      parameter.type === 'number' &&
      !(parameter.min !== undefined && parameter.max !== undefined && parameter.min >= parameter.max),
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
      blend1D: createInitialBlend(parameter, pageClips, state.clipId),
    });
    onUpdateMachine(next, `Convert "${state.name}" to 1D Blend state`);
  };

  const updateEntry = (entryId: string, patch: { clipId?: string; threshold?: number }) => {
    if (!blend) return;
    const normalizedPatch = { ...patch };
    if (patch.threshold !== undefined && selectedParameter) {
      let threshold = patch.threshold;
      if (selectedParameter.min !== undefined) threshold = Math.max(selectedParameter.min, threshold);
      if (selectedParameter.max !== undefined) threshold = Math.min(selectedParameter.max, threshold);
      normalizedPatch.threshold = threshold;
    }
    const entries = blend.entries.map((entry) =>
      entry.id === entryId ? { ...entry, ...normalizedPatch } : entry,
    );
    if (normalizedPatch.threshold !== undefined) {
      const threshold = normalizedPatch.threshold;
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
    if (!selectedParameter) return;
    const nextThreshold = getNextBlend1DThreshold(selectedParameter, blend.entries);
    if (nextThreshold === null) return;
    patchBlend({
      ...blend,
      entries: [...blend.entries, {
        id: makeEntryId(blend.entries),
        clipId: clip.id,
        threshold: nextThreshold,
      }].sort((a, b) => a.threshold - b.threshold),
    }, `Add 1D Blend entry to "${state.name}"`);
  };

  const canAddEntry = Boolean(
    blend &&
    selectedParameter &&
    blend.entries.length < STATE_MACHINE_LIMITS.MAX_BLEND_1D_ENTRIES &&
    blend.entries.length < pageClips.length &&
    getNextBlend1DThreshold(selectedParameter, blend.entries) !== null,
  );

  const removeEntry = (entryId: string) => {
    if (!blend || blend.entries.length <= 2) return;
    const entries = blend.entries.filter((entry) => entry.id !== entryId);
    patchBlend({ ...blend, entries }, `Remove 1D Blend entry from "${state.name}"`);
  };

  return (
    <>
      <label class="sm-field">
        <span class="sm-field-label">Blend Mode</span>
        <select
          class="sm-select"
          aria-label="State blend mode"
          data-testid="sm-state-blend-mode"
          value={state.blendMode ?? 'override'}
          onChange={(event) => {
            const blendMode = event.currentTarget.value as StateBlendMode;
            const next = updateStateInMachine(machine, state.id, { blendMode });
            onUpdateMachine(
              next,
              `Set "${state.name}" to ${blendMode === 'additive' ? 'Additive' : 'Override'} blend mode`,
            );
          }}
        >
          <option value="override">Override</option>
          <option value="additive">Additive</option>
        </select>
        <span class="sm-field-hint">
          {state.blendMode === 'additive'
            ? 'Adds numeric animation offsets over lower-priority motion layers. Discrete color and path-morph channels are not applied in additive mode.'
            : 'Uses the sampled animation values as the active pose.'}
        </span>
      </label>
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
                const parameter = numericParameters.find((candidate) => candidate.id === event.currentTarget.value);
                if (!parameter) return;
                const fittedEntries = fitBlendEntriesToNumberParameter(blend.entries, parameter);
                if (!fittedEntries) return;
                patchBlend(
                  { ...blend, parameterId: parameter.id, entries: fittedEntries },
                  `Change 1D Blend parameter for "${state.name}"`,
                );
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
              disabled={!canAddEntry}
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
