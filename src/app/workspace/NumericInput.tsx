import type { JSX } from 'preact';

type NativeInputProps = JSX.IntrinsicElements['input'];
type InputEvent = Parameters<NonNullable<NativeInputProps['onInput']>>[0];
type BlurEvent = Parameters<NonNullable<NativeInputProps['onBlur']>>[0];
type FocusEvent = Parameters<NonNullable<NativeInputProps['onFocus']>>[0];
type KeyEvent = Parameters<NonNullable<NativeInputProps['onKeyDown']>>[0];

export type NumericInputProps = Omit<
  NativeInputProps,
  'type' | 'value' | 'defaultValue' | 'min' | 'max' | 'step'
> & {
  readonly value?: number | string | null;
  readonly defaultValue?: number | string | null;
  readonly min?: number | string;
  readonly max?: number | string;
  readonly step?: number | string;
};

interface NumericDraftState {
  editing?: boolean;
  draft?: string;
  lastDispatched?: string;
}

const numericDraftState = new WeakMap<object, NumericDraftState>();

function getDraftState(target: object): NumericDraftState {
  let state = numericDraftState.get(target);
  if (!state) {
    state = {};
    numericDraftState.set(target, state);
  }
  return state;
}

function formatValue(value: number | string | null | undefined): string {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  return typeof value === 'string' ? value : '';
}

function parseLimit(value: number | string | undefined): number | undefined {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function isCommittableDraft(value: string): boolean {
  const trimmed = value.trim();
  return trimmed === '' || (
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(trimmed)
    && Number.isFinite(Number(trimmed))
  );
}

function isLiveNumericDraft(value: string): boolean {
  const trimmed = value.trim();
  return trimmed !== '' && !/[.+\-eE]$/.test(trimmed) && isCommittableDraft(trimmed);
}

function clampValue(value: number, min?: number, max?: number): number {
  return Math.max(min ?? Number.NEGATIVE_INFINITY, Math.min(max ?? Number.POSITIVE_INFINITY, value));
}

/**
 * Shared decimal-safe numeric input. The VNode retains legacy number-field
 * metadata, while the mounted DOM element switches to text so intermediate
 * drafts such as "." and "0." remain editable. A WeakMap keeps drafts local
 * to the element without hooks or DOM-only assumptions in event handlers.
 */
export function NumericInput(props: NumericInputProps) {
  const {
    value,
    defaultValue,
    min,
    max,
    step,
    inputMode,
    onInput,
    onChange,
    onBlur,
    onFocus,
    onKeyDown,
    ref: forwardedRef,
    ...inputProps
  } = props;

  const formattedValue = formatValue(value ?? defaultValue ?? '');
  const vnodeValue = value === undefined ? undefined : (value ?? '');
  const vnodeDefaultValue = value === undefined ? (defaultValue ?? undefined) : undefined;

  const dispatchValue = (event: InputEvent) => {
    onInput?.(event);
    onChange?.(event);
  };

  const attachRef = (element: HTMLInputElement | null) => {
    if (element) {
      element.type = 'text';
      element.inputMode = typeof inputMode === 'string' ? inputMode : 'decimal';
      const state = numericDraftState.get(element);
      if (state?.editing) element.value = state.draft ?? element.value;
    }

    if (typeof forwardedRef === 'function') {
      forwardedRef(element);
    } else if (forwardedRef && typeof forwardedRef === 'object' && 'current' in forwardedRef) {
      (forwardedRef as { current: HTMLInputElement | null }).current = element;
    }
  };

  const handleInput = (event: InputEvent) => {
    const input = event.currentTarget;
    const state = getDraftState(input);
    const raw = input.value;
    state.editing = true;
    state.draft = raw;

    // Clearing a field is a meaningful edit too. Forward it immediately so
    // existing forms can map an empty string to null just like the old input.
    if (raw === '') {
      state.lastDispatched = '';
      dispatchValue(event);
      return;
    }

    if (!isLiveNumericDraft(raw)) return;
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed)) return;

    state.lastDispatched = String(parsed);
    dispatchValue(event);
  };

  const handleFocus = (event: FocusEvent) => {
    const state = getDraftState(event.currentTarget);
    state.editing = true;
    state.draft = event.currentTarget.value;
    state.lastDispatched = undefined;
    onFocus?.(event);
  };

  const handleBlur = (event: BlurEvent) => {
    const input = event.currentTarget;
    const state = getDraftState(input);
    const raw = input.value.trim();

    if (raw === '') {
      input.value = '';
      state.editing = false;
      state.draft = undefined;
      if (state.lastDispatched !== '') dispatchValue(event as unknown as InputEvent);
    } else if (isCommittableDraft(raw)) {
      const parsed = Number(raw);
      const normalized = clampValue(parsed, parseLimit(min), parseLimit(max));
      const normalizedText = String(normalized);
      const shouldDispatch = state.lastDispatched !== normalizedText;
      input.value = normalizedText;
      state.editing = false;
      state.draft = undefined;
      if (shouldDispatch) {
        state.lastDispatched = normalizedText;
        dispatchValue(event as unknown as InputEvent);
      }
    } else {
      input.value = formattedValue;
      state.editing = false;
      state.draft = undefined;
    }

    state.lastDispatched = undefined;
    onBlur?.(event);
  };

  const handleKeyDown = (event: KeyEvent) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;

    const raw = event.currentTarget.value.trim();
    const current = raw && isCommittableDraft(raw) ? Number(raw) : (Number(formattedValue) || 0);
    const stepValue = step === 'any' ? 1 : (parseLimit(step) ?? 1);
    const increment = (event.key === 'ArrowUp' ? 1 : -1) * stepValue * (event.shiftKey ? 10 : 1);
    const next = clampValue(current + increment, parseLimit(min), parseLimit(max));
    const nextText = String(next);
    const state = getDraftState(event.currentTarget);

    event.preventDefault();
    event.currentTarget.value = nextText;
    state.editing = true;
    state.draft = nextText;
    state.lastDispatched = nextText;
    dispatchValue(event as unknown as InputEvent);
  };

  const numericValue = formattedValue === '' ? undefined : Number(formattedValue);

  return (
    <input
      {...inputProps}
      ref={attachRef}
      type="number"
      inputMode={inputMode ?? 'decimal'}
      min={min}
      max={max}
      step={step}
      role={inputProps.role ?? 'spinbutton'}
      aria-valuemin={parseLimit(min)}
      aria-valuemax={parseLimit(max)}
      aria-valuenow={Number.isFinite(numericValue) ? numericValue : undefined}
      spellcheck={false}
      autocomplete="off"
      value={vnodeValue}
      defaultValue={vnodeDefaultValue}
      onInput={handleInput}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    />
  );
}
