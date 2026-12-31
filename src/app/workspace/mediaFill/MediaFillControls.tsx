import { NumericInput } from '../NumericInput';
import { useRef, useState } from 'preact/hooks';
import {
  formatAssetByteSize,
  formatMediaDuration,
  isSafeMediaFillUrl,
  resolveMediaFillSourceUrl,
} from '../../../core/document/mediaFill';
import type {
  AssetReference,
  MediaFillFitMode,
  MediaFillPaint,
} from '../../../core/document/types';
import { resolveAssetDisplayUrl } from '../../../core/persistence/assetStore';
import {
  ProjectAssetPicker,
  type UploadMediaAssetResult,
} from './ProjectAssetPicker';
import type { StockMediaSearchItem } from '../../../core/document/stockMedia';

export interface MediaFillControlsProps {
  paint: MediaFillPaint;
  assets: readonly AssetReference[];
  onChange: (nextPaint: MediaFillPaint, commit?: boolean) => void;
  onCommitEdit: () => void;
  onUploadMediaAsset?: (file: File, kind: 'image' | 'video') => Promise<UploadMediaAssetResult>;
  onImportStockMedia?: (item: StockMediaSearchItem, workerUrl: string) => Promise<UploadMediaAssetResult>;
}

const FOCAL_GRID: readonly { x: number; y: number; label: string }[] = [
  { x: 0, y: 0, label: 'Top Left' },
  { x: 50, y: 0, label: 'Top Center' },
  { x: 100, y: 0, label: 'Top Right' },
  { x: 0, y: 50, label: 'Center Left' },
  { x: 50, y: 50, label: 'Center' },
  { x: 100, y: 50, label: 'Center Right' },
  { x: 0, y: 100, label: 'Bottom Left' },
  { x: 50, y: 100, label: 'Bottom Center' },
  { x: 100, y: 100, label: 'Bottom Right' },
];

export function MediaFillControls({
  paint,
  assets,
  onChange,
  onCommitEdit,
  onUploadMediaAsset,
  onImportStockMedia,
}: MediaFillControlsProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isVideo = paint.type === 'video';
  const assetById = new Map(assets.map((asset) => [asset.id, asset]));
  const linkedAsset = paint.assetId ? assetById.get(paint.assetId) : undefined;
  const resolvedUrl = resolveMediaFillSourceUrl(paint, {
    assetById,
    resolveAssetUrl: (asset) => resolveAssetDisplayUrl(asset) ?? '',
  });

  const fit: MediaFillFitMode = paint.fit ?? 'cover';
  const posX = Math.round(paint.positionX ?? 50);
  const posY = Math.round(paint.positionY ?? 50);
  const opacityPct = Math.round((paint.opacity ?? 1) * 100);

  const acceptAttr = isVideo
    ? 'video/mp4,video/webm,.mp4,.webm'
    : 'image/png,image/jpeg,image/webp,image/svg+xml';

  const handleUploadFile = async (file: File | undefined) => {
    if (!file || !onUploadMediaAsset) return;
    setUploadBusy(true);
    setUploadError(null);
    setUrlError(null);
    try {
      const result = await onUploadMediaAsset(file, isVideo ? 'video' : 'image');
      if (result.asset) {
        onChange({ ...paint, assetId: result.asset.id, url: undefined }, true);
        setUrlDraft(null);
      } else if (result.error) {
        setUploadError(result.error);
      }
    } finally {
      setUploadBusy(false);
    }
  };

  const handleCommitUrl = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setUrlError(null);
      setUrlDraft(null);
      if (paint.url) {
        onChange({ ...paint, url: undefined }, true);
      }
      return;
    }
    if (!isSafeMediaFillUrl(trimmed)) {
      setUrlError('Use a valid https:// or http:// URL.');
      return;
    }
    setUrlError(null);
    setUrlDraft(null);
    onChange({ ...paint, assetId: undefined, url: trimmed }, true);
  };

  const handleSelectAsset = (asset: AssetReference) => {
    setUrlError(null);
    setUploadError(null);
    setUrlDraft(null);
    onChange({ ...paint, assetId: asset.id, url: undefined }, true);
  };

  const sourceCaption = linkedAsset
    ? [
        linkedAsset.name,
        linkedAsset.width && linkedAsset.height ? `${linkedAsset.width}×${linkedAsset.height}` : '',
        isVideo ? formatMediaDuration(linkedAsset.durationSec) : '',
        formatAssetByteSize(linkedAsset.byteLength),
      ]
        .filter(Boolean)
        .join(' · ')
    : paint.url
      ? paint.url
      : isVideo
        ? 'No video selected'
        : 'No image selected';

  return (
    <div class="folio-media-fill-controls" data-testid="media-fill-controls">
      {/* Preview Card */}
      <div class="folio-media-fill-preview">
        {resolvedUrl ? (
          isVideo ? (
            <video
              src={resolvedUrl}
              autoPlay={paint.autoplay !== false}
              loop={paint.loop !== false}
              muted
              playsInline
              class="folio-media-fill-preview-el"
              style={{
                objectFit: fit,
                objectPosition: `${posX}% ${posY}%`,
                opacity: paint.opacity ?? 1,
              }}
            />
          ) : (
            <img
              src={resolvedUrl}
              alt={linkedAsset?.name ?? 'Image fill preview'}
              class="folio-media-fill-preview-el"
              style={{
                objectFit: fit,
                objectPosition: `${posX}% ${posY}%`,
                opacity: paint.opacity ?? 1,
              }}
            />
          )
        ) : (
          <div class="folio-media-fill-empty-preview">
            <span>{isVideo ? 'Upload MP4/WebM or paste URL' : 'Upload image or choose from library'}</span>
          </div>
        )}
        <div class="folio-media-fill-preview-footer" title={sourceCaption}>
          <span class="folio-media-fill-source-badge">
            {linkedAsset ? (isVideo ? 'LOCAL VID' : 'ASSET') : paint.url ? 'URL' : 'EMPTY'}
          </span>
          <span class="folio-media-fill-source-text">{sourceCaption}</span>
        </div>
      </div>

      {/* Upload + Library Actions */}
      <div class="folio-media-fill-actions">
        {onUploadMediaAsset && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept={acceptAttr}
              style={{ display: 'none' }}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = '';
                void handleUploadFile(file);
              }}
            />
            <button
              type="button"
              class="folio-mini-btn folio-media-fill-action-btn"
              disabled={uploadBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              {uploadBusy
                ? 'Uploading…'
                : isVideo
                  ? 'Upload MP4/WebM'
                  : 'Upload Image'}
            </button>
          </>
        )}
        <button
          type="button"
          class={`folio-mini-btn folio-media-fill-action-btn${pickerOpen ? ' is-active' : ''}`}
          data-testid="open-asset-picker-btn"
          onClick={() => setPickerOpen((open) => !open)}
        >
          {pickerOpen ? 'Hide Library' : 'Project Assets'}
        </button>
      </div>

      {uploadError && (
        <div class="folio-media-fill-error" role="alert">
          {uploadError}
        </div>
      )}

      {pickerOpen && (
        <ProjectAssetPicker
          assets={assets}
          kindFilter={isVideo ? 'video' : 'image'}
          selectedAssetId={paint.assetId}
          onSelectAsset={handleSelectAsset}
          onUploadMediaAsset={onUploadMediaAsset}
          onImportStockMedia={onImportStockMedia}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {/* External Media URL Input */}
      <div class="folio-media-fill-url-group">
        <span class="folio-mini-label">{isVideo ? 'Video URL (MP4 / WebM)' : 'Image URL (HTTPS)'}</span>
        <div class="folio-media-fill-url-row">
          <input
            type="url"
            class="folio-color-paste-input"
            aria-label={isVideo ? 'Video fill URL' : 'Image fill URL'}
            placeholder={isVideo ? 'https://example.com/hero.mp4' : 'https://example.com/photo.jpg'}
            value={urlDraft ?? paint.url ?? ''}
            onFocus={(event) => setUrlDraft(event.currentTarget.value)}
            onInput={(event) => {
              setUrlDraft(event.currentTarget.value);
              if (urlError) setUrlError(null);
            }}
            onBlur={(event) => handleCommitUrl(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                handleCommitUrl(event.currentTarget.value);
                event.currentTarget.blur();
              } else if (event.key === 'Escape') {
                setUrlDraft(null);
                setUrlError(null);
                event.currentTarget.blur();
              }
            }}
          />
          {(paint.assetId || paint.url) && (
            <button
              type="button"
              class="folio-mini-icon-btn"
              title="Clear media source"
              aria-label="Clear media source"
              onClick={() => {
                setUrlDraft(null);
                setUrlError(null);
                onChange({ ...paint, assetId: undefined, url: undefined }, true);
              }}
            >
              ×
            </button>
          )}
        </div>
        {urlError && (
          <div class="folio-media-fill-error" role="alert">
            {urlError}
          </div>
        )}
      </div>

      {/* Fit Mode */}
      <div class="folio-media-fill-row">
        <span class="folio-mini-label">Fit</span>
        <div class="folio-mini-seg" role="group" aria-label="Media fit mode">
          {(['cover', 'contain', 'fill'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              class={`folio-mini-seg-btn${fit === mode ? ' is-active' : ''}`}
              onClick={() => onChange({ ...paint, fit: mode }, true)}
            >
              {mode === 'cover' ? 'Cover' : mode === 'contain' ? 'Contain' : 'Fill'}
            </button>
          ))}
        </div>
      </div>

      {/* Focal Point 3x3 Grid + X/Y Inputs */}
      <div class="folio-media-focal-section">
        <div class="folio-media-fill-row">
          <span class="folio-mini-label">Focal Point</span>
          {(posX !== 50 || posY !== 50) && (
            <button
              type="button"
              class="folio-link-reset-btn"
              onClick={() => onChange({ ...paint, positionX: 50, positionY: 50 }, true)}
            >
              Reset
            </button>
          )}
        </div>
        <div class="folio-media-focal-layout">
          <div class="folio-focal-grid" role="group" aria-label="Focal point presets">
            {FOCAL_GRID.map((pt) => {
              const active = posX === pt.x && posY === pt.y;
              return (
                <button
                  key={`${pt.x}-${pt.y}`}
                  type="button"
                  class={`folio-focal-cell${active ? ' is-active' : ''}`}
                  title={`${pt.label} (${pt.x}%, ${pt.y}%)`}
                  aria-label={`Focal point ${pt.label}`}
                  onClick={() => onChange({ ...paint, positionX: pt.x, positionY: pt.y }, true)}
                />
              );
            })}
          </div>
          <div class="folio-focal-inputs">
            <label class="folio-focal-field">
              <span>X</span>
              <NumericInput
                class="number-field"
                min="0"
                max="100"
                aria-label="Focal point X percent"
                value={posX}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  if (Number.isFinite(val)) {
                    onChange({ ...paint, positionX: Math.max(0, Math.min(100, val)) }, false);
                  }
                }}
                onBlur={onCommitEdit}
              />
              <span class="folio-unit-suffix">%</span>
            </label>
            <label class="folio-focal-field">
              <span>Y</span>
              <NumericInput
                class="number-field"
                min="0"
                max="100"
                aria-label="Focal point Y percent"
                value={posY}
                onInput={(event) => {
                  const val = Number(event.currentTarget.value);
                  if (Number.isFinite(val)) {
                    onChange({ ...paint, positionY: Math.max(0, Math.min(100, val)) }, false);
                  }
                }}
                onBlur={onCommitEdit}
              />
              <span class="folio-unit-suffix">%</span>
            </label>
          </div>
        </div>
      </div>

      {/* Opacity Slider */}
      <div class="folio-slider-inline-row">
        <span class="folio-mini-label">Media Opacity</span>
        <input
          type="range"
          min="0"
          max="100"
          value={opacityPct}
          aria-label="Media fill opacity"
          onInput={(event) => {
            const pct = Number(event.currentTarget.value);
            if (Number.isFinite(pct)) {
              onChange({ ...paint, opacity: Math.max(0, Math.min(1, pct / 100)) }, false);
            }
          }}
          onPointerUp={onCommitEdit}
          onBlur={onCommitEdit}
        />
        <span class="folio-slider-val">{opacityPct}%</span>
      </div>

      {/* Video Playback Toggles */}
      {paint.type === 'video' && (
        <div class="folio-video-playback-group">
          <span class="folio-mini-label">Playback</span>
          <div class="folio-video-toggle-row" role="group" aria-label="Video playback options">
            <button
              type="button"
              class={`folio-toggle-chip${paint.autoplay !== false ? ' is-active' : ''}`}
              aria-pressed={paint.autoplay !== false}
              onClick={() => {
                const nextAutoplay = paint.autoplay === false;
                onChange(
                  {
                    ...paint,
                    autoplay: nextAutoplay,
                    ...(nextAutoplay && paint.muted === false ? { muted: true } : {}),
                  },
                  true,
                );
              }}
            >
              Autoplay
            </button>
            <button
              type="button"
              class={`folio-toggle-chip${paint.loop !== false ? ' is-active' : ''}`}
              aria-pressed={paint.loop !== false}
              onClick={() => onChange({ ...paint, loop: paint.loop === false }, true)}
            >
              Loop
            </button>
            <button
              type="button"
              class={`folio-toggle-chip${paint.muted !== false ? ' is-active' : ''}`}
              aria-pressed={paint.muted !== false}
              onClick={() => onChange({ ...paint, muted: paint.muted === false }, true)}
            >
              Muted
            </button>
          </div>
          {paint.autoplay !== false && paint.muted === false && (
            <span class="folio-field-hint">
              Browsers may block unmuted autoplay until user interaction.
            </span>
          )}
        </div>
      )}
    </div>
  );
}
