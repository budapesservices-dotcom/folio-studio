import { NumericInput } from './NumericInput';
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { FolioDocument } from '../../core/document/types';
import {
  MIN_PAGE_HEIGHT,
  MIN_PAGE_HEIGHT_FLOOR,
  computeAutoPageHeightDetails,
  computeFitPageHeight,
  type PageHeightMode,
  type PageHeightUpdatePatch,
} from '../../engines/canvas/pageHeight';

const MAX_PAGE_DIMENSION = 8192;

export interface InspectorPageSettingsSectionProps {
  readonly document: FolioDocument;
  readonly onUpdatePageHeight: (patch: PageHeightUpdatePatch) => void;
  readonly onCommitEdit?: () => void;
}

function clampPageDimension(raw: number, fallback: number): number {
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(MIN_PAGE_HEIGHT, Math.min(MAX_PAGE_DIMENSION, Math.round(raw)));
}

/**
 * Page & Canvas Settings section shown in the Main Page Inspector when no layer is selected.
 * Controls document width, Smart Auto-Growing Page Height mode ('fixed' | 'auto'),
 * height / min-height floor, and 1-click Fit Height.
 */
export function InspectorPageSettingsSection({
  document,
  onUpdatePageHeight,
  onCommitEdit,
}: InspectorPageSettingsSectionProps) {
  const metrics = useMemo(() => computeAutoPageHeightDetails(document), [document]);
  const fitHeight = useMemo(() => computeFitPageHeight(document), [document]);

  const activeHeightValue = metrics.mode === 'auto' ? metrics.minHeight : document.height;

  const [widthDraft, setWidthDraft] = useState(String(Math.round(document.width)));
  const [heightDraft, setHeightDraft] = useState(String(Math.round(activeHeightValue)));

  useEffect(() => {
    setWidthDraft(String(Math.round(document.width)));
  }, [document.id, document.width]);

  useEffect(() => {
    setHeightDraft(String(Math.round(activeHeightValue)));
  }, [document.id, activeHeightValue, metrics.mode]);

  const commitWidth = (raw: string) => {
    const nextWidth = clampPageDimension(Number(raw), Math.round(document.width));
    setWidthDraft(String(nextWidth));
    if (nextWidth !== Math.round(document.width)) {
      onUpdatePageHeight({ width: nextWidth });
      onCommitEdit?.();
    }
  };

  const commitHeight = (raw: string) => {
    const nextHeight = clampPageDimension(Number(raw), Math.round(activeHeightValue));
    setHeightDraft(String(nextHeight));
    if (nextHeight === Math.round(activeHeightValue)) return;
    if (metrics.mode === 'auto') {
      onUpdatePageHeight({ heightMode: 'auto', minHeight: nextHeight });
    } else {
      onUpdatePageHeight({ heightMode: 'fixed', height: nextHeight });
    }
    onCommitEdit?.();
  };

  const handleModeChange = (nextMode: PageHeightMode) => {
    if (nextMode === metrics.mode) return;
    if (nextMode === 'auto') {
      onUpdatePageHeight({
        heightMode: 'auto',
        minHeight: clampPageDimension(metrics.minHeight || document.height, 900),
      });
    } else {
      onUpdatePageHeight({
        heightMode: 'fixed',
        height: clampPageDimension(metrics.effectiveHeight, document.height),
      });
    }
    onCommitEdit?.();
  };

  const handleFitHeight = () => {
    const target = clampPageDimension(fitHeight, activeHeightValue);
    if (metrics.mode === 'auto') {
      onUpdatePageHeight({ heightMode: 'auto', minHeight: target });
    } else {
      onUpdatePageHeight({ heightMode: 'fixed', height: target });
    }
    onCommitEdit?.();
  };

  return (
    <section
      class="property-section inspector-page-settings"
      data-testid="inspector-page-settings"
      aria-label="Page Settings"
    >
      <div class="section-title-row">
        <span class="section-title">Page Canvas</span>
        <span class="inspector-type-tag" data-testid="inspector-page-height-badge">
          {metrics.mode === 'auto' ? 'AUTO' : 'FIXED'}
        </span>
      </div>

      <div class="folio-prop-group">
        <div class="folio-prop-header-row">
          <span class="folio-prop-label">Page Height Mode</span>
        </div>
        <div class="framer-seg-row cols-2" role="group" aria-label="Page height mode">
          <button
            type="button"
            class={`framer-seg-btn${metrics.mode === 'fixed' ? ' is-active' : ''}`}
            data-testid="inspector-page-height-mode-fixed"
            aria-pressed={metrics.mode === 'fixed'}
            onClick={() => handleModeChange('fixed')}
          >
            Fixed
          </button>
          <button
            type="button"
            class={`framer-seg-btn${metrics.mode === 'auto' ? ' is-active' : ''}`}
            data-testid="inspector-page-height-mode-auto"
            aria-pressed={metrics.mode === 'auto'}
            onClick={() => handleModeChange('auto')}
          >
            Auto-Grow
          </button>
        </div>
      </div>

      <div class="inspector-page-dim-grid">
        <label class="field-label">
          <span>Width (px)</span>
          <NumericInput
            class="text-field"
            min={MIN_PAGE_HEIGHT}
            max={MAX_PAGE_DIMENSION}
            step={10}
            aria-label="Page width"
            data-testid="inspector-page-width-input"
            value={widthDraft}
            onInput={(event) => setWidthDraft(event.currentTarget.value)}
            onBlur={(event) => commitWidth(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitWidth(event.currentTarget.value);
                event.currentTarget.blur();
              } else if (event.key === 'Escape') {
                setWidthDraft(String(Math.round(document.width)));
                event.currentTarget.blur();
              }
            }}
          />
        </label>

        <label class="field-label">
          <span>{metrics.mode === 'auto' ? 'Min Height (px)' : 'Height (px)'}</span>
          <NumericInput
            class="text-field"
            min={MIN_PAGE_HEIGHT_FLOOR}
            max={MAX_PAGE_DIMENSION}
            step={10}
            aria-label={metrics.mode === 'auto' ? 'Minimum page height' : 'Fixed page height'}
            data-testid="inspector-page-height-input"
            value={heightDraft}
            onInput={(event) => setHeightDraft(event.currentTarget.value)}
            onBlur={(event) => commitHeight(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitHeight(event.currentTarget.value);
                event.currentTarget.blur();
              } else if (event.key === 'Escape') {
                setHeightDraft(String(Math.round(activeHeightValue)));
                event.currentTarget.blur();
              }
            }}
          />
        </label>
      </div>

      <div class="inspector-page-height-footer">
        <span class="inspector-page-height-summary" data-testid="inspector-page-effective-height">
          {metrics.mode === 'auto' && metrics.exceedsMinHeight
            ? `Effective: ${Math.round(metrics.effectiveHeight)}px (fold ${Math.round(metrics.minHeight)}px)`
            : `Effective: ${Math.round(metrics.effectiveHeight)}px`}
        </span>
        <button
          type="button"
          class="inspector-mini-btn"
          data-testid="inspector-page-height-fit-btn"
          title={`Fit height to on-canvas content (${Math.round(fitHeight)}px)`}
          onClick={handleFitHeight}
        >
          Fit Height
        </button>
      </div>
    </section>
  );
}
