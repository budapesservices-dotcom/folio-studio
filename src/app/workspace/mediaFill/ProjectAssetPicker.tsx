import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  formatAssetByteSize,
  formatMediaDuration,
} from '../../../core/document/mediaFill';
import type { AssetReference } from '../../../core/document/types';
import { resolveAssetDisplayUrl } from '../../../core/persistence/assetStore';
import {
  isAllowedStockMediaWorkerUrl,
  type StockMediaSearchItem,
} from '../../../core/document/stockMedia';
import { searchStockMedia, type StockMediaSearchProvider } from './stockMediaSearch';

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
  onImportStockMedia?: (item: StockMediaSearchItem, workerUrl: string) => Promise<UploadMediaAssetResult>;
  onClose?: () => void;
}

export function ProjectAssetPicker({
  assets,
  kindFilter,
  selectedAssetId,
  onSelectAsset,
  onUploadMediaAsset,
  onImportStockMedia,
  onClose,
}: ProjectAssetPickerProps) {
  const [search, setSearch] = useState('');
  const [activeTab, setActiveTab] = useState<'all' | 'image' | 'video'>(
    kindFilter === 'all' ? 'all' : kindFilter,
  );
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [sourceTab, setSourceTab] = useState<'project' | 'stock'>('project');
  const [stockProvider, setStockProvider] = useState<StockMediaSearchProvider>('wikimedia-commons');
  const [stockMediaKind, setStockMediaKind] = useState<'image' | 'video'>(kindFilter === 'video' ? 'video' : 'image');
  const [workerUrl, setWorkerUrl] = useState('');
  const [workerUrlDraft, setWorkerUrlDraft] = useState('');
  const [stockResults, setStockResults] = useState<StockMediaSearchItem[]>([]);
  const [stockSearching, setStockSearching] = useState(false);
  const [stockError, setStockError] = useState<string | null>(null);
  const [importingStockId, setImportingStockId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('folio.stockMediaWorkerUrl') ?? '';
      setWorkerUrl(saved);
      setWorkerUrlDraft(saved);
    } catch {
      // Stock search remains available for Wikimedia Commons even when storage is unavailable.
    }
  }, []);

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
  const stockKind: 'image' | 'video' = effectiveFilter === 'all' ? stockMediaKind : effectiveFilter;
  const acceptAttr =
    effectiveFilter === 'video'
      ? 'video/mp4,video/webm,.mp4,.webm'
      : effectiveFilter === 'image'
        ? 'image/png,image/jpeg,image/webp,image/svg+xml'
        : 'image/png,image/jpeg,image/webp,image/svg+xml,video/mp4,video/webm,.mp4,.webm';

  const handleStockSearch = async () => {
    setStockSearching(true);
    setStockError(null);
    try {
      const results = await searchStockMedia(search, stockKind, stockProvider, workerUrl);
      setStockResults(results);
    } catch (error) {
      setStockResults([]);
      setStockError(error instanceof Error ? error.message : 'Stock media search failed.');
    } finally {
      setStockSearching(false);
    }
  };

  const handleImportStockItem = async (item: StockMediaSearchItem) => {
    if (!onImportStockMedia) {
      setStockError('Stock media import is not connected to the active workspace.');
      return;
    }
    setImportingStockId(item.providerAssetId);
    setStockError(null);
    try {
      const result = await onImportStockMedia(item, workerUrl);
      if (result.asset) {
        onSelectAsset(result.asset);
        onClose?.();
      } else if (result.error) {
        setStockError(result.error);
      }
    } catch (error) {
      setStockError(error instanceof Error ? error.message : 'Could not import this stock media item.');
    } finally {
      setImportingStockId(null);
    }
  };

  const saveWorkerUrl = () => {
    const next = workerUrlDraft.trim().replace(/\/+$/, '');
    if (next && !isAllowedStockMediaWorkerUrl(next)) {
      setStockError('Use an HTTPS Worker URL (or localhost for development).');
      return;
    }
    setWorkerUrl(next);
    setStockError(null);
    try {
      window.localStorage.setItem('folio.stockMediaWorkerUrl', next);
    } catch {
      // The setting is session-local if browser storage is unavailable.
    }
  };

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
          {sourceTab === 'project' ? 'Project Assets' : 'Stock Media'}
          <span class="folio-asset-picker-count">{sourceTab === 'project' ? filteredAssets.length : stockResults.length}</span>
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

      <div class="folio-mini-seg folio-asset-picker-tabs" role="tablist" aria-label="Media source">
        <button
          type="button"
          role="tab"
          aria-selected={sourceTab === 'project'}
          class={`folio-mini-seg-btn${sourceTab === 'project' ? ' is-active' : ''}`}
          onClick={() => setSourceTab('project')}
        >
          Project
        </button>
        {onImportStockMedia && (
          <button
            type="button"
            role="tab"
            aria-selected={sourceTab === 'stock'}
            class={`folio-mini-seg-btn${sourceTab === 'stock' ? ' is-active' : ''}`}
            onClick={() => setSourceTab('stock')}
          >
            Stock Media
          </button>
        )}
      </div>

      {sourceTab === 'project' && kindFilter === 'all' && (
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

      {sourceTab === 'stock' ? (
        <div class="folio-stock-media-panel" data-testid="stock-media-picker">
          <div class="folio-stock-media-provider-row">
            <label class="folio-mini-label" for="folio-stock-provider">Provider</label>
            <select
              id="folio-stock-provider"
              class="folio-asset-picker-search"
              value={stockProvider}
              onChange={(event) => setStockProvider(event.currentTarget.value as StockMediaSearchProvider)}
            >
              <option value="wikimedia-commons">Wikimedia Commons</option>
              <option value="pexels">Pexels (photo + video)</option>
              <option value="unsplash" disabled={stockKind === 'video'}>Unsplash (photo)</option>
              <option value="pixabay">Pixabay (photo + video)</option>
            </select>
            <button type="button" class="folio-mini-btn" disabled={stockSearching || search.trim().length < 2} onClick={() => void handleStockSearch()}>
              {stockSearching ? 'Searching…' : 'Search'}
            </button>
          </div>

          {stockProvider !== 'wikimedia-commons' && (
            <div class="folio-stock-media-worker-config">
              <label class="folio-mini-label" for="folio-stock-worker-url">Your FOLIO Stock Worker URL</label>
              <div class="folio-stock-media-worker-row">
                <input
                  id="folio-stock-worker-url"
                  class="folio-asset-picker-search"
                  type="url"
                  value={workerUrlDraft}
                  placeholder="https://folio-stock-media.example.workers.dev"
                  onInput={(event) => setWorkerUrlDraft(event.currentTarget.value)}
                />
                <button type="button" class="folio-mini-btn" onClick={saveWorkerUrl}>Save</button>
              </div>
              <span class="folio-stock-media-help">API keys stay in Worker secrets. This URL is saved only in this browser, never in the project.</span>
            </div>
          )}

          {kindFilter === 'all' && (
            <div class="folio-mini-seg folio-asset-picker-tabs" role="tablist" aria-label="Stock media type">
              <button type="button" role="tab" aria-selected={stockMediaKind === 'image'} class={`folio-mini-seg-btn${stockMediaKind === 'image' ? ' is-active' : ''}`} onClick={() => { setStockMediaKind('image'); setStockResults([]); }}>Photos</button>
              <button type="button" role="tab" aria-selected={stockMediaKind === 'video'} class={`folio-mini-seg-btn${stockMediaKind === 'video' ? ' is-active' : ''}`} onClick={() => { setStockMediaKind('video'); setStockResults([]); }}>Videos</button>
            </div>
          )}
          {stockProvider === 'unsplash' && stockKind === 'video' && (
            <div class="folio-media-fill-error" role="status">Unsplash API provides photos only. Choose another provider for video.</div>
          )}
          {stockError && <div class="folio-media-fill-error" role="alert">{stockError}</div>}
          {stockResults.length === 0 && !stockSearching && !stockError && (
            <div class="folio-asset-picker-empty">Search photos or videos. Each import must include a source page and license URL.</div>
          )}
          {stockResults.length > 0 && (
            <div class="folio-asset-picker-grid">
              {stockResults.map((item) => (
                <div class="folio-asset-card folio-stock-media-card" key={`${item.provider}:${item.providerAssetId}`}>
                  <div class="folio-asset-card-thumb">
                    {item.thumbnailUrl ? (
                      item.mediaKind === 'video'
                        ? <video src={item.thumbnailUrl} muted playsInline preload="metadata" class="folio-asset-card-media" />
                        : <img src={item.thumbnailUrl} alt="" class="folio-asset-card-media" loading="lazy" />
                    ) : <span class="folio-asset-card-fallback">{item.mediaKind === 'video' ? 'VIDEO' : 'PHOTO'}</span>}
                    <span class="folio-asset-card-badge">{item.provider.toUpperCase()}</span>
                  </div>
                  <span class="folio-asset-card-name" title={item.name}>{item.name}</span>
                  <span class="folio-asset-card-meta">{item.creatorName ?? item.provider} · {item.licenseName}</span>
                  <a class="folio-stock-media-license-link" href={item.licenseUrl} target="_blank" rel="noopener noreferrer">View license</a>
                  <button
                    type="button"
                    class="folio-mini-btn folio-stock-media-import-btn"
                    disabled={Boolean(importingStockId)}
                    onClick={() => void handleImportStockItem(item)}
                  >
                    {importingStockId === item.providerAssetId ? 'Importing…' : 'Import with license'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
      <>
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
            const provenanceLabel = asset.provenance ? `${asset.provenance.provider} · ${asset.provenance.licenseName}` : '';
            const metaParts = [dims, duration, sizeText, provenanceLabel].filter(Boolean).join(' · ');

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
      </>
      )}
    </div>
  );
}
