import { ANIMATION_PHONEME_SYMBOLS, type AnimationClip, type AnimationPhonemeSymbol, type RigDefinition } from '../../core/document/types';
import { PhonemeTimelineLane } from './PhonemeTimelineLane';
export { PhonemeTimelineLane } from './PhonemeTimelineLane';
import {
  FACIAL_EXPRESSION_NAMES,
  VISEME_IDS,
  type FacialAnimationInput,
  type FacialAnimationInputsByRigId,
  type FacialChannels,
  type VisemeId,
  createPhonemeTimelineToken,
  deletePhonemeTokenFromClip,
  upsertPhonemeTokenInClip,
  updatePhonemeTrackCoarticulationInClip,
} from '../../engines/animation';

interface FacialChannelField {
  readonly key: keyof FacialChannels;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

const FACIAL_CHANNEL_FIELDS: readonly FacialChannelField[] = [
  { key: 'jawOpen', label: 'Jaw Open', min: 0, max: 1, step: 0.01 },
  { key: 'smile', label: 'Smile', min: -1, max: 1, step: 0.01 },
  { key: 'mouthWide', label: 'Mouth Wide', min: 0, max: 1, step: 0.01 },
  { key: 'mouthPucker', label: 'Mouth Pucker', min: 0, max: 1, step: 0.01 },
  { key: 'browRaise', label: 'Brow Raise', min: -1, max: 1, step: 0.01 },
  { key: 'browFurrow', label: 'Brow Furrow', min: 0, max: 1, step: 0.01 },
  { key: 'blinkLeft', label: 'Left Blink', min: 0, max: 1, step: 0.01 },
  { key: 'blinkRight', label: 'Right Blink', min: 0, max: 1, step: 0.01 },
  { key: 'eyeLookX', label: 'Eye Look X', min: -1, max: 1, step: 0.01 },
  { key: 'eyeLookY', label: 'Eye Look Y', min: -1, max: 1, step: 0.01 },
];

function clampChannel(value: number, field: FacialChannelField): number {
  return Math.min(field.max, Math.max(field.min, value));
}

const FACIAL_BLEND_EXPRESSIONS = FACIAL_EXPRESSION_NAMES.filter(
  (name) => name !== 'neutral',
);

function clampExpressionWeight(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function resolveActiveViseme(input: FacialAnimationInput): VisemeId {
  return VISEME_IDS.find((name) => (input.visemes?.[name] ?? 0) > 0) ?? 'silence';
}

export interface StateMachineFacialPreviewControlsProps {
  readonly rigs: readonly RigDefinition[];
  readonly inputsByRigId: FacialAnimationInputsByRigId;
  readonly isLivePlaying: boolean;
  readonly canRecordKeyframes?: boolean;
  readonly onRecordKeyframes?: (rigId: string) => boolean;
  readonly activeClip?: AnimationClip | null;
  readonly currentTimeMs?: number;
  readonly onUpdateClip?: (clip: AnimationClip, description: string) => boolean;
  readonly onChange: (rigId: string, input: FacialAnimationInput) => void;
}

/** Transient preview controls using the same facial pose layer as State Machine evaluation. */
export function StateMachineFacialPreviewControls({
  rigs,
  inputsByRigId,
  isLivePlaying,
  canRecordKeyframes = false,
  onRecordKeyframes = () => false,
  activeClip = null,
  currentTimeMs = 0,
  onUpdateClip,
  onChange,
}: StateMachineFacialPreviewControlsProps) {
  if (rigs.length === 0) {
    return (
      <section class="sm-facial-preview-controls" data-testid="sm-facial-preview-controls">
        <span class="sm-field-label">Facial Live Preview</span>
        <span class="sm-empty-hint">Add a Bone Rig to preview facial controls.</span>
      </section>
    );
  }

  return (
    <details class="sm-facial-preview-controls" data-testid="sm-facial-preview-controls">
      <summary>
        Facial Live Preview
        <span class="sm-pane-subtitle">{isLivePlaying ? ' · Live' : ' · Preview only'}</span>
      </summary>
      <p class="sm-facial-preview-copy">
        These controls feed the live facial pose layer. Record writes the evaluated facial pose to the active clip's bone tracks.
        Preview inputs stay transient until recorded.
      </p>
      {!canRecordKeyframes && (
        <span class="sm-field-hint">
          Assign an override clip to the active State Machine state and wait for transitions to finish before recording.
        </span>
      )}
      {rigs.map((rig, rigIndex) => {
        const input = inputsByRigId[rig.id] ?? {};
        const activeViseme = resolveActiveViseme(input);
        const phonemeTrack = activeClip?.facialPhonemeTracks?.find((track) => track.rigId === rig.id);
        return (
          <details
            key={rig.id}
            class="sm-facial-preview-rig"
            data-testid={`sm-facial-preview-rig-${rig.id}`}
            open={rigIndex === 0}
          >
            <summary>{rig.name}</summary>
            <div class="sm-field-label">Expression Blend</div>
            {FACIAL_BLEND_EXPRESSIONS.map((expression) => {
              const value = clampExpressionWeight(input.expressions?.[expression]);
              const label = expression.charAt(0).toUpperCase() + expression.slice(1);
              return (
                <label class="sm-facial-preview-channel" key={expression}>
                  <span class="sm-facial-preview-channel-head">
                    <span>{label}</span>
                    <output>{value.toFixed(2)}</output>
                  </span>
                  <input
                    type="range"
                    aria-label={`${label} expression ${rig.name}`}
                    data-testid={`sm-facial-expression-${expression}-${rig.id}`}
                    min={0}
                    max={1}
                    step={0.01}
                    value={value}
                    onInput={(event) => {
                      const nextValue = Number.parseFloat(event.currentTarget.value);
                      if (!Number.isFinite(nextValue)) return;
                      onChange(rig.id, {
                        ...input,
                        expressions: {
                          ...input.expressions,
                          [expression]: clampExpressionWeight(nextValue),
                        },
                      });
                    }}
                  />
                </label>
              );
            })}
            <label class="sm-field">
              <span class="sm-field-label">Viseme</span>
              <select
                class="sm-select"
                aria-label={`Facial viseme ${rig.name}`}
                data-testid={`sm-facial-viseme-${rig.id}`}
                value={activeViseme}
                onChange={(event) => {
                  const viseme = event.currentTarget.value as VisemeId;
                  onChange(rig.id, { ...input, visemes: { [viseme]: 1 } });
                }}
              >
                {VISEME_IDS.map((viseme) => (
                  <option key={viseme} value={viseme}>{viseme}</option>
                ))}
              </select>
            </label>
            <div class="sm-field-label">Facial Channels</div>
            {FACIAL_CHANNEL_FIELDS.map((field) => {
              const value = clampChannel(input.channels?.[field.key] ?? 0, field);
              return (
                <label class="sm-facial-preview-channel" key={field.key}>
                  <span class="sm-facial-preview-channel-head">
                    <span>{field.label}</span>
                    <output>{value.toFixed(2)}</output>
                  </span>
                  <input
                    type="range"
                    aria-label={`${field.label} ${rig.name}`}
                    data-testid={`sm-facial-channel-${field.key}-${rig.id}`}
                    min={field.min}
                    max={field.max}
                    step={field.step}
                    value={value}
                    onInput={(event) => {
                      const nextValue = Number.parseFloat(event.currentTarget.value);
                      if (!Number.isFinite(nextValue)) return;
                      onChange(rig.id, {
                        ...input,
                        channels: {
                          ...input.channels,
                          [field.key]: clampChannel(nextValue, field),
                        },
                      });
                    }}
                  />
                </label>
              );
            })}
            <section class="sm-phoneme-timeline" data-testid={`sm-phoneme-timeline-${rig.id}`}>
              <div class="sm-phoneme-timeline-heading">
                <span class="sm-field-label">Phoneme Timeline</span>
                <span class="sm-field-hint">{phonemeTrack?.tokens.length ?? 0} intervals</span>
              </div>
              {!activeClip || !onUpdateClip ? (
                <span class="sm-field-hint">Select a State Machine state with one clip to author timed phonemes.</span>
              ) : (
                <>
                  <label class="sm-field">
                    <span class="sm-field-label">Add phoneme at playhead</span>
                    <select
                      class="sm-select"
                      aria-label={`Add phoneme at playhead ${rig.name}`}
                      data-testid={`sm-phoneme-add-${rig.id}`}
                      value=""
                      onChange={(event) => {
                        const phoneme = event.currentTarget.value as AnimationPhonemeSymbol;
                        if (!phoneme || !ANIMATION_PHONEME_SYMBOLS.includes(phoneme)) return;
                        const startMs = Math.max(0, Math.min(
                          Math.floor(Number.isFinite(currentTimeMs) ? currentTimeMs : 0),
                          activeClip.durationMs - 1,
                        ));
                        const endMs = Math.min(activeClip.durationMs, startMs + 140);
                        if (endMs <= startMs) return;
                        const token = createPhonemeTimelineToken(phoneme, startMs, endMs);
                        const next = upsertPhonemeTokenInClip(activeClip, rig.id, token);
                        onUpdateClip(next, `Add ${phoneme} phoneme to ${rig.name}`);
                      }}
                    >
                      <option value="">Choose phoneme…</option>
                      {ANIMATION_PHONEME_SYMBOLS.map((phoneme) => (
                        <option key={phoneme} value={phoneme}>{phoneme}</option>
                      ))}
                    </select>
                  </label>
                  <PhonemeTimelineLane
                    rigId={rig.id}
                    rigName={rig.name}
                    durationMs={activeClip.durationMs}
                    currentTimeMs={currentTimeMs}
                    tokens={phonemeTrack?.tokens ?? []}
                    onCommit={(token, timing, mode) => {
                      const nextToken = { ...token, ...timing };
                      const action = mode === 'move' ? 'Move' : mode === 'start' ? 'Resize start of' : 'Resize end of';
                      const time = mode === 'end' ? timing.endMs : timing.startMs;
                      return onUpdateClip(
                        upsertPhonemeTokenInClip(activeClip, rig.id, nextToken),
                        `${action} ${token.phoneme} phoneme to ${Math.round(time)}ms`,
                      );
                    }}
                  />
                  {phonemeTrack && (
                    <label class="sm-facial-preview-channel">
                      <span class="sm-facial-preview-channel-head">
                        <span>Co-articulation</span>
                        <output>{(phonemeTrack.coarticulationMs ?? 55).toFixed(0)} ms</output>
                      </span>
                      <input
                        type="range"
                        aria-label={`Co-articulation ${rig.name}`}
                        data-testid={`sm-phoneme-coarticulation-${rig.id}`}
                        min={0}
                        max={250}
                        step={5}
                        value={phonemeTrack.coarticulationMs ?? 55}
                        onInput={(event) => {
                          const value = Number.parseFloat(event.currentTarget.value);
                          if (!Number.isFinite(value)) return;
                          onUpdateClip(
                            updatePhonemeTrackCoarticulationInClip(activeClip, rig.id, value),
                            `Update ${rig.name} co-articulation window`,
                          );
                        }}
                      />
                    </label>
                  )}
                  {(phonemeTrack?.tokens ?? []).map((token) => (
                    <div class="sm-phoneme-token-row" key={token.id} data-testid={`sm-phoneme-token-${token.id}`}>
                      <select
                        class="sm-select sm-phoneme-token-symbol"
                        aria-label={`Phoneme ${token.id}`}
                        value={token.phoneme}
                        onChange={(event) => {
                          const phoneme = event.currentTarget.value as AnimationPhonemeSymbol;
                          if (!ANIMATION_PHONEME_SYMBOLS.includes(phoneme)) return;
                          onUpdateClip(
                            upsertPhonemeTokenInClip(activeClip, rig.id, { ...token, phoneme }),
                            `Change phoneme at ${Math.round(token.startMs)}ms`,
                          );
                        }}
                      >
                        {ANIMATION_PHONEME_SYMBOLS.map((phoneme) => <option key={phoneme} value={phoneme}>{phoneme}</option>)}
                      </select>
                      <label class="sm-phoneme-time-field">
                        <span>Start</span>
                        <input
                          type="number"
                          min={0}
                          max={activeClip.durationMs}
                          step={1}
                          aria-label={`Phoneme start ${token.id}`}
                          value={token.startMs}
                          onChange={(event) => {
                            const value = Number.parseFloat(event.currentTarget.value);
                            if (!Number.isFinite(value) || value < 0 || value >= token.endMs) return;
                            onUpdateClip(
                              upsertPhonemeTokenInClip(activeClip, rig.id, { ...token, startMs: value }),
                              `Move phoneme start to ${Math.round(value)}ms`,
                            );
                          }}
                        />
                      </label>
                      <label class="sm-phoneme-time-field">
                        <span>End</span>
                        <input
                          type="number"
                          min={token.startMs + 0.01}
                          max={activeClip.durationMs}
                          step={1}
                          aria-label={`Phoneme end ${token.id}`}
                          value={token.endMs}
                          onChange={(event) => {
                            const value = Number.parseFloat(event.currentTarget.value);
                            if (!Number.isFinite(value) || value <= token.startMs || value > activeClip.durationMs) return;
                            onUpdateClip(
                              upsertPhonemeTokenInClip(activeClip, rig.id, { ...token, endMs: value }),
                              `Move phoneme end to ${Math.round(value)}ms`,
                            );
                          }}
                        />
                      </label>
                      <button
                        type="button"
                        class="sm-icon-btn"
                        aria-label={`Delete phoneme ${token.phoneme}`}
                        data-testid={`sm-phoneme-delete-${token.id}`}
                        onClick={() => onUpdateClip(
                          deletePhonemeTokenFromClip(activeClip, rig.id, token.id),
                          `Delete ${token.phoneme} phoneme`,
                        )}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                  <span class="sm-field-hint">Drag a block to move it; drag either edge to resize. Timing snaps to 10 ms; hold Alt for unsnapped precision. Overlapping intervals remain supported.</span>
                </>
              )}
            </section>
            <div class="sm-facial-preview-actions">
              <button
                type="button"
                class="mt-btn sm-btn-compact sm-facial-record-btn"
                data-testid={`sm-facial-record-${rig.id}`}
                disabled={!canRecordKeyframes}
                onClick={() => onRecordKeyframes(rig.id)}
              >
                Record Facial Keyframes
              </button>
              <button
                type="button"
                class="mt-btn sm-btn-compact"
                data-testid={`sm-facial-reset-${rig.id}`}
                onClick={() => onChange(rig.id, {})}
              >
                Reset Facial Preview
              </button>
            </div>
          </details>
        );
      })}
    </details>
  );
}
