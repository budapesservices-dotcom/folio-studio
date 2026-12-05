import { useMemo, useRef, useState } from 'preact/hooks';
import {
  formatAssetByteSize,
  formatMediaDuration,
} from '../../../core/document/mediaFill';
import type { AssetReference } from '../../../core/document/types';
import { resolveAssetDisplayUrl } from '../../../core/persistence/assetStore';

export type AssetPickerKindFilter = 'image' | 'video' | 'all';

export interface UploadMediaAssetResult {
  readonly asset: AssetReference | null;
  readonly error?: string;
}

export interface ProjectAssetPickerProps {
  assets: readonly AssetReference[];
  kindFilter: AssetPickerKindFilter;
  selectedAssetId?: string;
  onSelectAsset: (asset: AssetReference) => void;
  onUploadMediaAsset?: (file: File, kind: 'image' | 'video') => Promise<UploadMediaAssetResult>;
  onClose?: () => void;
}

export function ProjectAssetPicker({
  assets,
  kindFilter,
  selectedAssetId,
  onSelectAsset,
  onUploadMediaAsset,
  onClose,
}: ProjectAssetPickerProps) {
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'all' | 'image' | 'video'>(
    kindFilter === 'all' ? 'all' : kindFilter,
  );
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const effectiveFilter = kindFilter === 'all' ? activeTab : kindFilter;

  const filteredAssets = useMemo(() => {
    const query = search.trim().toLowerCase();
    return assets.filter((asset) => {
      if (asset.kind !== 'image' && asset.kind !== 'video') return false;
      if (effectiveFilter !== 'all' && asset.kind !== effectiveFilter) return false;
      if (!query) return true;
      return (
        asset.name.toLowerCase().includes(query) ||
        asset.mimeType.toLowerCase().includes(query)
      );
    });
  }, [assets, effectiveFilter, search]);

  const uploadKind: 'image' | 'video' = effectiveFilter === 'video' ? 'video' : 'image';
  const acceptAttr =
    effectiveFilter === 'video'
      ? 'video/mp4,video/webm,.mp4,.webm'
      : effectiveFilter === 'image'
        ? 'image/png,image/jpeg,image/webp,image/svg+xml'
        : 'image/png,image/jpeg,image/webp,image/svg+xml,video/mp4,video/webm,.mp4,.webm';

  const handleFileChange = async (file: File | undefined) => {
    if (!file || !onUploadMediaAsset) return;
    setUploading(true);
    setUploadError(null);
    try {
      const inferredKind: 'image' | 'video' =
        file.type.startsWith('video/') || /\.(mp4|m4v|webm)$/i.test(file.name)
          ? 'video'
          : uploadKind;
      const result = await onUploadMediaAsset(file, inferredKind);
      if (result.asset) {
        onSelectAsset(result.asset);
        onClose?.();
      } else if (result.error) {
        setUploadError(result.error);
      }
    } finally {
      setUploading(false);
    }
  };

  return (
    <div class="folio-asset-picker" data-testid="project-asset-picker">
      <div class="folio-asset-picker-header">
        <span class="folio-asset-picker-title">
          Project Assets
          <span class="folio-asset-picker-count">{filteredAssets.length}</span>
        </span>
        <div class="folio-asset-picker-header-actions">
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
                  void handleFileChange(file);
                }}
              />
              <button
                type="button"
                class="folio-mini-btn"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? 'Uploading…' : '+ Upload'}
              </button>
            </>
          )}
          {onClose && (
            <button
              type="button"
              class="folio-mini-icon-btn"
              title="Close asset library"
              aria-label="Close asset library"
              onClick={onClose}
            >
              ×
            </button>
          )}
        </div>
      </div>

      {kindFilter === 'all' && (
        <div class="folio-mini-seg folio-asset-picker-tabs" role="tablist">
          {(['all', 'image', 'video'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              class={`folio-mini-seg-btn${activeTab === tab ? ' is-active' : ''}`}
              onClick={() => setActiveTab(tab)}
            >
              {tab === 'all' ? 'All' : tab === 'image' ? 'Images' : 'Videos'}
            </button>
          ))}
        </div>
      )}

      <input
        type="text"
        class="folio-asset-picker-search"
        placeholder={`Filter ${effectiveFilter === 'video' ? 'videos' : effectiveFilter === 'image' ? 'images' : 'media'}...`}
        aria-label="Filter project assets"
        value={search}
        onInput={(event) => setSearch(event.currentTarget.value)}
      />

      {uploadError && (
        <div class="folio-media-fill-error" role="alert">
          {uploadError}
        </div>
      )}

      {filteredAssets.length === 0 ? (
        <div class="folio-asset-picker-empty">
          <span>
            {search.trim()
              ? 'No matching project assets.'
              : effectiveFilter === 'video'
                ? 'No video assets in this project yet.'
                : 'No image assets in this project yet.'}
          </span>
        </div>
      ) : (
        <div class="folio-asset-picker-grid">
          {filteredAssets.map((asset) => {
            const displayUrl = resolveAssetDisplayUrl(asset) ?? '';
            const isSelected = selectedAssetId === asset.id;
            const dims = asset.width && asset.height ? `${asset.width}×${asset.height}` : '';
            const duration = asset.kind === 'video' ? formatMediaDuration(asset.durationSec) : '';
            const sizeText = formatAssetByteSize(asset.byteLength);
            const metaParts = [dims, duration, sizeText].filter(Boolean).join(' · ');

            return (
              <button
                key={asset.id}
                type="button"
                class={`folio-asset-card${isSelected ? ' is-selected' : ''}`}
                title={`${asset.name}${metaParts ? ` (${metaParts})` : ''}`}
                onClick={() => {
                  onSelectAsset(asset);
                  onClose?.();
                }}
              >
                <div class="folio-asset-card-thumb">
                  {displayUrl ? (
                    asset.kind === 'video' ? (
                      <video
                        src={displayUrl}
                        muted
                        playsInline
                        preload="metadata"
                        class="folio-asset-card-media"
                      />
                    ) : (
                      <img
                        src={displayUrl}
                        alt={asset.name}
                        class="folio-asset-card-media"
                        loading="lazy"
                      />
                    )
                  ) : (
                    <span class="folio-asset-card-fallback">
                      {asset.kind === 'video' ? 'MP4' : 'IMG'}
                    </span>
                  )}
                  <span class="folio-asset-card-badge">
                    {asset.kind === 'video' ? (duration || 'VID') : 'IMG'}
                  </span>
                </div>
                <span class="folio-asset-card-name">{asset.name}</span>
                {metaParts && <span class="folio-asset-card-meta">{metaParts}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
