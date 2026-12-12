import type {
  AnimationBlend1D,
  AnimationBlend2D,
  AnimationStateMachine,
  AnimationStateNode,
  StateMachineNumberParameter,
} from '../../core/document/types';
import { STATE_MACHINE_LIMITS } from '../../core/document/stateMachineModel';
import { StateMachineBlend2DPad } from './StateMachineBlend2DPad';
import { resolveBlend2DAxisBounds } from './stateMachineBlend2DGeometry';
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

function makeBlend2DEntryId(entries: AnimationBlend2D['entries']): string {
  const used = new Set(entries.map((entry) => entry.id));
  let index = 1;
  while (used.has(`blend-2d-entry-${index}`)) index += 1;
  return `blend-2d-entry-${index}`;
}

function getBlendAxisBounds(parameter: StateMachineNumberParameter): [number, number] {
  const bounds = resolveBlend2DAxisBounds(parameter);
  return [bounds.min, bounds.max];
}

export function createInitialBlend2D(
  parameterX: StateMachineNumberParameter,
  parameterY: StateMachineNumberParameter,
  clips: StateMachineBlendInspectorProps['pageClips'],
  preferredClipId?: string | null,
): AnimationBlend2D {
  const [minX, maxX] = getBlendAxisBounds(parameterX);
  const [minY, maxY] = getBlendAxisBounds(parameterY);
  const first = clips.find((clip) => clip.id === preferredClipId) ?? clips[0];
  const selected = [first, ...clips.filter((clip) => clip.id !== first?.id)].slice(0, 3);
  const points = [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: minX, y: maxY },
  ];
  return {
    parameterXId: parameterX.id,
    parameterYId: parameterY.id,
    entries: selected.map((clip, index) => ({
      id: `blend-2d-entry-${index + 1}`,
      clipId: clip.id,
      ...points[index],
    })),
  };
}

function getNextBlend2DPosition(
  parameterX: StateMachineNumberParameter,
  parameterY: StateMachineNumberParameter,
  entries: AnimationBlend2D['entries'],
): { x: number; y: number } | null {
  const [minX, maxX] = getBlendAxisBounds(parameterX);
  const [minY, maxY] = getBlendAxisBounds(parameterY);
  const occupied = new Set(entries.map((entry) => `${entry.x}|${entry.y}`));
  const fractions = [
    [0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75],
    [0.5, 0.25], [0.5, 0.75], [0.25, 0.5], [0.75, 0.5],
  ];
  for (const [fx, fy] of fractions) {
    const x = minX + (maxX - minX) * fx;
    const y = minY + (maxY - minY) * fy;
    if (!occupied.has(`${x}|${y}`)) return { x, y };
  }
  return null;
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
  const blend2D = state.blend2D;
  const selectedParameter = numericParameters.find((parameter) => parameter.id === blend?.parameterId);
  const selectedParameterX = numericParameters.find((parameter) => parameter.id === blend2D?.parameterXId);
  const selectedParameterY = numericParameters.find((parameter) => parameter.id === blend2D?.parameterYId);

  const patchBlend = (nextBlend: AnimationBlend1D, description: string) => {
    const next = updateStateInMachine(machine, state.id, {
      clipId: null,
      blend1D: nextBlend,
      blend2D: undefined,
    });
    onUpdateMachine(next, description);
  };

  const patchBlend2D = (nextBlend: AnimationBlend2D, description: string, coalesceKey?: string) => {
    const next = updateStateInMachine(machine, state.id, {
      clipId: null,
      blend1D: undefined,
      blend2D: nextBlend,
    });
    onUpdateMachine(next, description, coalesceKey);
  };

  const switchStateType = (nextType: string) => {
    if (nextType === 'single') {
      const firstClipId = blend2D?.entries[0]?.clipId ?? blend?.entries[0]?.clipId ?? state.clipId ?? pageClips[0]?.id ?? null;
      const next = updateStateInMachine(machine, state.id, {
        clipId: firstClipId,
        blend1D: undefined,
        blend2D: undefined,
      });
      onUpdateMachine(next, `Convert "${state.name}" to Single Clip state`);
      return;
    }
    if (nextType === 'blend2D') {
      if (numericParameters.length < 2 || pageClips.length < 3) return;
      const parameterX = selectedParameterX ?? numericParameters[0];
      const parameterY = selectedParameterY && selectedParameterY.id !== parameterX.id
        ? selectedParameterY
        : numericParameters.find((parameter) => parameter.id !== parameterX.id);
      if (!parameterY) return;
      const next = updateStateInMachine(machine, state.id, {
        clipId: null,
        blend1D: undefined,
        blend2D: createInitialBlend2D(parameterX, parameterY, pageClips, state.clipId),
      });
      onUpdateMachine(next, `Convert "${state.name}" to 2D Blend Space`);
      return;
    }
    const parameter = numericParameters[0];
    if (!parameter || pageClips.length < 2) return;
    const next = updateStateInMachine(machine, state.id, {
      clipId: null,
      blend1D: createInitialBlend(parameter, pageClips, state.clipId),
      blend2D: undefined,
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

  const updateBlend2DEntry = (
    entryId: string,
    patch: { clipId?: string; x?: number; y?: number },
  ) => {
    if (!blend2D || !selectedParameterX || !selectedParameterY) return;
    const current = blend2D.entries.find((entry) => entry.id === entryId);
    if (!current) return;
    const x = patch.x === undefined ? current.x : Math.min(
      selectedParameterX.max ?? Number.POSITIVE_INFINITY,
      Math.max(selectedParameterX.min ?? Number.NEGATIVE_INFINITY, patch.x),
    );
    const y = patch.y === undefined ? current.y : Math.min(
      selectedParameterY.max ?? Number.POSITIVE_INFINITY,
      Math.max(selectedParameterY.min ?? Number.NEGATIVE_INFINITY, patch.y),
    );
    if (blend2D.entries.some((entry) => entry.id !== entryId && entry.x === x && entry.y === y)) return;
    const coalesceKey = patch.clipId === undefined && (patch.x !== undefined || patch.y !== undefined)
      ? `sm-blend2d-point:${state.id}:${entryId}`
      : undefined;
    patchBlend2D(
      { ...blend2D, entries: blend2D.entries.map((entry) => entry.id === entryId ? { ...entry, ...patch, x, y } : entry) },
      `Update 2D Blend entry in "${state.name}"`,
      coalesceKey,
    );
  };

  const addBlend2DEntry = () => {
    if (!blend2D || !selectedParameterX || !selectedParameterY || blend2D.entries.length >= STATE_MACHINE_LIMITS.MAX_BLEND_2D_ENTRIES) return;
    const usedClipIds = new Set(blend2D.entries.map((entry) => entry.clipId));
    const clip = pageClips.find((candidate) => !usedClipIds.has(candidate.id));
    const position = getNextBlend2DPosition(selectedParameterX, selectedParameterY, blend2D.entries);
    if (!clip || !position) return;
    patchBlend2D({
      ...blend2D,
      entries: [...blend2D.entries, { id: makeBlend2DEntryId(blend2D.entries), clipId: clip.id, ...position }],
    }, `Add 2D Blend entry to "${state.name}"`);
  };

  const removeBlend2DEntry = (entryId: string) => {
    if (!blend2D || blend2D.entries.length <= 3) return;
    patchBlend2D({
      ...blend2D,
      entries: blend2D.entries.filter((entry) => entry.id !== entryId),
    }, `Remove 2D Blend entry from "${state.name}"`);
  };

  const canAddBlend2DEntry = Boolean(
    blend2D &&
    selectedParameterX &&
    selectedParameterY &&
    blend2D.entries.length < STATE_MACHINE_LIMITS.MAX_BLEND_2D_ENTRIES &&
    blend2D.entries.length < pageClips.length &&
    getNextBlend2DPosition(selectedParameterX, selectedParameterY, blend2D.entries),
  );

  return (
    <>
      <label class="sm-field">
        <span class="sm-field-label">State Type</span>
        <select
          class="sm-select"
          aria-label="State type"
          data-testid="sm-state-type-select"
          value={blend2D ? 'blend2D' : blend ? 'blend1D' : 'single'}
          onChange={(event) => switchStateType(event.currentTarget.value)}
        >
          <option value="single">Single Clip</option>
          <option value="blend1D" disabled={numericParameters.length === 0 || pageClips.length < 2}>
            1D Blend State
          </option>
          <option value="blend2D" disabled={numericParameters.length < 2 || pageClips.length < 3}>
            2D Blend Space
          </option>
        </select>
        {!blend && !blend2D && (numericParameters.length === 0 || pageClips.length < 2) && (
          <span class="sm-field-hint">
            1D Blend needs one Number parameter and at least two clips.
          </span>
        )}
      </label>

      {!blend && !blend2D ? (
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
      ) : blend2D ? (
        <>
          <div class="sm-field-row">
            <label class="sm-field">
              <span class="sm-field-label">Parameter X</span>
              <select
                class="sm-select"
                aria-label="2D Blend X parameter"
                data-testid="sm-blend2d-parameter-x"
                value={blend2D.parameterXId}
                onChange={(event) => {
                  const parameter = numericParameters.find((candidate) => candidate.id === event.currentTarget.value);
                  if (!parameter || parameter.id === blend2D.parameterYId || !selectedParameterY) return;
                  const entries = blend2D.entries.map((entry) => ({
                    ...entry,
                    x: Math.min(parameter.max ?? Number.POSITIVE_INFINITY, Math.max(parameter.min ?? Number.NEGATIVE_INFINITY, entry.x)),
                  }));
                  const unique = entries.filter((entry, index) =>
                    entries.findIndex((candidate) => candidate.x === entry.x && candidate.y === entry.y) === index,
                  );
                  if (unique.length < 3) return;
                  patchBlend2D({ ...blend2D, parameterXId: parameter.id, entries: unique }, `Change X axis for "${state.name}"`);
                }}
              >
                {numericParameters.filter((parameter) => parameter.id !== blend2D.parameterYId).map((parameter) => (
                  <option key={parameter.id} value={parameter.id}>{parameter.name}</option>
                ))}
              </select>
            </label>
            <label class="sm-field">
              <span class="sm-field-label">Parameter Y</span>
              <select
                class="sm-select"
                aria-label="2D Blend Y parameter"
                data-testid="sm-blend2d-parameter-y"
                value={blend2D.parameterYId}
                onChange={(event) => {
                  const parameter = numericParameters.find((candidate) => candidate.id === event.currentTarget.value);
                  if (!parameter || parameter.id === blend2D.parameterXId || !selectedParameterX) return;
                  const entries = blend2D.entries.map((entry) => ({
                    ...entry,
                    y: Math.min(parameter.max ?? Number.POSITIVE_INFINITY, Math.max(parameter.min ?? Number.NEGATIVE_INFINITY, entry.y)),
                  }));
                  const unique = entries.filter((entry, index) =>
                    entries.findIndex((candidate) => candidate.x === entry.x && candidate.y === entry.y) === index,
                  );
                  if (unique.length < 3) return;
                  patchBlend2D({ ...blend2D, parameterYId: parameter.id, entries: unique }, `Change Y axis for "${state.name}"`);
                }}
              >
                {numericParameters.filter((parameter) => parameter.id !== blend2D.parameterXId).map((parameter) => (
                  <option key={parameter.id} value={parameter.id}>{parameter.name}</option>
                ))}
              </select>
            </label>
          </div>
          {selectedParameterX && selectedParameterY && (
            <StateMachineBlend2DPad
              entries={blend2D.entries}
              parameterX={selectedParameterX}
              parameterY={selectedParameterY}
              clips={pageClips}
              onMoveEntry={updateBlend2DEntry}
            />
          )}
          <div class="sm-blend-entries sm-blend2d-entries" data-testid="sm-blend2d-entries">
            <div class="sm-blend-entries-header">
              <span>X</span><span>Y</span><span>Animation Clip</span><span aria-hidden="true" />
            </div>
            {blend2D.entries.map((entry) => {
              const usedByOthers = new Set(blend2D.entries.filter((candidate) => candidate.id !== entry.id).map((candidate) => candidate.clipId));
              return (
                <div class="sm-blend-entry" key={entry.id} data-testid="sm-blend2d-entry">
                  <input
                    type="number"
                    class="sm-input sm-input-num"
                    aria-label={`Blend 2D X for ${entry.id}`}
                    value={entry.x}
                    onChange={(event) => {
                      const x = Number.parseFloat(event.currentTarget.value);
                      if (Number.isFinite(x)) updateBlend2DEntry(entry.id, { x });
                    }}
                  />
                  <input
                    type="number"
                    class="sm-input sm-input-num"
                    aria-label={`Blend 2D Y for ${entry.id}`}
                    value={entry.y}
                    onChange={(event) => {
                      const y = Number.parseFloat(event.currentTarget.value);
                      if (Number.isFinite(y)) updateBlend2DEntry(entry.id, { y });
                    }}
                  />
                  <select
                    class="sm-select"
                    aria-label={`Blend 2D clip for ${entry.id}`}
                    value={entry.clipId}
                    onChange={(event) => updateBlend2DEntry(entry.id, { clipId: event.currentTarget.value })}
                  >
                    {pageClips.filter((clip) => !usedByOthers.has(clip.id) || clip.id === entry.clipId).map((clip) => (
                      <option key={clip.id} value={clip.id}>{clip.name}</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    class="mt-btn sm-btn-danger"
                    aria-label={`Remove 2D blend entry ${entry.id}`}
                    disabled={blend2D.entries.length <= 3}
                    onClick={() => removeBlend2DEntry(entry.id)}
                  >×</button>
                </div>
              );
            })}
          </div>
          <div class="sm-inspector-actions">
            <button
              type="button"
              class="mt-btn"
              data-testid="sm-blend2d-add-entry"
              disabled={!canAddBlend2DEntry}
              onClick={addBlend2DEntry}
            >+ Add Clip</button>
          </div>
          <span class="sm-field-hint">
            X and Y parameters locate the motion point. The 2D runtime normalizes distances and blends the nearby clip poses on one shared timeline.
          </span>
        </>
      ) : blend ? (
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
      ) : null}
    </>
  );
}
