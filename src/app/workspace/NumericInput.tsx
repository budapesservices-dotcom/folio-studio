import { useEffect, useRef, useState } from 'preact/hooks';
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
 * Decimal-safe replacement for input[type=number].
 * Incomplete drafts ("." / "0." / "-") stay local and are not written to state.
 */
export function NumericInput({ ...props }: NumericInputProps) {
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
    ...inputProps
  } = props;
  const controlledValue = value ?? defaultValue ?? '';
  const formattedValue = formatValue(controlledValue);
  const [draft, setDraft] = useState(formattedValue);
  const [isEditing, setIsEditing] = useState(false);
  const lastDispatchedRef = useRef<number | string | null>(null);

  useEffect(() => {
    if (!isEditing) setDraft(formattedValue);
  }, [formattedValue, isEditing]);

  const dispatchValue = (event: InputEvent) => {
    onInput?.(event);
    onChange?.(event);
  };

  const handleInput = (event: InputEvent) => {
    const raw = event.currentTarget.value;
    setIsEditing(true);
    setDraft(raw);

    if (!isLiveNumericDraft(raw)) return;
    const parsed = Number(raw.trim());
    if (!Number.isFinite(parsed)) return;

    lastDispatchedRef.current = parsed;
    dispatchValue(event);
  };

  const handleFocus = (event: FocusEvent) => {
    setIsEditing(true);
    setDraft(event.currentTarget.value);
    lastDispatchedRef.current = null;
    onFocus?.(event);
  };

  const handleBlur = (event: BlurEvent) => {
    const raw = event.currentTarget.value.trim();

    if (raw === '') {
      if (lastDispatchedRef.current !== '') {
        event.currentTarget.value = '';
        dispatchValue(event as unknown as InputEvent);
      }
      setDraft('');
    } else if (isCommittableDraft(raw)) {
      const parsed = Number(raw);
      const normalized = clampValue(parsed, parseLimit(min), parseLimit(max));
      const normalizedText = String(normalized);
      if (lastDispatchedRef.current !== normalized) {
        event.currentTarget.value = normalizedText;
        dispatchValue(event as unknown as InputEvent);
      }
      setDraft(normalizedText);
    } else {
      event.currentTarget.value = formattedValue;
      setDraft(formattedValue);
    }

    lastDispatchedRef.current = null;
    setIsEditing(false);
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

    event.preventDefault();
    event.currentTarget.value = nextText;
    setDraft(nextText);
    setIsEditing(true);
    lastDispatchedRef.current = next;
    dispatchValue(event as unknown as InputEvent);
  };

  const numericValue = formattedValue === '' ? undefined : Number(formattedValue);

  return (
    <input
      {...inputProps}
      type="text"
      inputMode={inputMode ?? 'decimal'}
      role={inputProps.role ?? 'spinbutton'}
      aria-valuemin={parseLimit(min)}
      aria-valuemax={parseLimit(max)}
      aria-valuenow={Number.isFinite(numericValue) ? numericValue : undefined}
      spellcheck={false}
      autocomplete="off"
      value={draft}
      onInput={handleInput}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onKeyDown={handleKeyDown}
    />
  );
}
