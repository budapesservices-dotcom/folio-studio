import { useEffect, useRef, useState } from 'preact/hooks';

export interface NumericTextInputProps {
  readonly value: number | null | undefined;
  readonly onValueChange: (value: number | null) => void;
  readonly ariaLabel: string;
  readonly class?: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly placeholder?: string;
  readonly allowEmpty?: boolean;
  readonly disabled?: boolean;
  readonly testId?: string;
}

function formatNumericDraft(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function normalizeNumericValue(
  value: number,
  min?: number,
  max?: number,
): number {
  const lower = min ?? Number.NEGATIVE_INFINITY;
  const upper = max ?? Number.POSITIVE_INFINITY;
  return Math.max(lower, Math.min(upper, value));
}

/**
 * Locale-stable numeric text input.
 *
 * Unlike input[type=number], this keeps intermediate drafts such as "0." while
 * the user is entering "0.1". Valid numbers are emitted immediately; empty or
 * partial drafts are committed/reverted on blur without losing the decimal dot.
 */
export function NumericTextInput({
  value,
  onValueChange,
  ariaLabel,
  class: className = 'nl-input nl-tabular',
  min,
  max,
  step,
  placeholder,
  allowEmpty = false,
  disabled = false,
  testId,
}: NumericTextInputProps) {
  const [draft, setDraft] = useState(() => formatNumericDraft(value));
  const [isEditing, setIsEditing] = useState(false);
  const lastExternalValueRef = useRef(value);

  useEffect(() => {
    if (Object.is(value, lastExternalValueRef.current)) return;
    lastExternalValueRef.current = value;
    if (!isEditing) setDraft(formatNumericDraft(value));
  }, [value, isEditing]);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (allowEmpty) {
        lastExternalValueRef.current = null;
        onValueChange(null);
        setDraft('');
      } else {
        setDraft(formatNumericDraft(value));
      }
      setIsEditing(false);
      return;
    }

    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setDraft(formatNumericDraft(value));
      setIsEditing(false);
      return;
    }

    const normalized = normalizeNumericValue(parsed, min, max);
    lastExternalValueRef.current = normalized;
    onValueChange(normalized);
    setDraft(String(normalized));
    setIsEditing(false);
  };

  return (
    <input
      class={className}
      type="text"
      inputMode="decimal"
      spellcheck={false}
      autocomplete="off"
      aria-label={ariaLabel}
      data-testid={testId}
      min={min}
      max={max}
      step={step}
      placeholder={placeholder}
      disabled={disabled}
      value={draft}
      onFocus={() => setIsEditing(true)}
      onInput={(event) => {
        const raw = event.currentTarget.value;
        setIsEditing(true);
        setDraft(raw);

        const trimmed = raw.trim();
        // Keep incomplete decimal/sign drafts editable until the next character or blur.
        if (!trimmed || /[.+\-]$/.test(trimmed) || trimmed === '+' || trimmed === '-') return;
        const parsed = Number(trimmed);
        if (!Number.isFinite(parsed)) return;

        const normalized = normalizeNumericValue(parsed, min, max);
        lastExternalValueRef.current = normalized;
        onValueChange(normalized);
      }}
      onBlur={(event) => commit(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit(event.currentTarget.value);
          event.currentTarget.blur();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          setDraft(formatNumericDraft(value));
          setIsEditing(false);
          event.currentTarget.blur();
        }
      }}
    />
  );
}
