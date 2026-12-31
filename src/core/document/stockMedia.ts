import type { AssetProvenance, AssetProvenanceProvider } from './types';

export type StockMediaKind = 'image' | 'video';

export interface StockMediaSearchItem {
  readonly provider: AssetProvenanceProvider;
  readonly providerAssetId: string;
  readonly mediaKind: StockMediaKind;
  readonly name: string;
  readonly mimeType: string;
  readonly thumbnailUrl: string;
  readonly sourceUrl: string;
  readonly downloadTrackingUrl?: string;
  readonly assetPageUrl: string;
  readonly creatorName?: string;
  readonly creatorUrl?: string;
  readonly licenseName: string;
  readonly licenseUrl: string;
  readonly licenseVersion?: string;
  readonly attributionText: string;
  readonly attributionRequired: boolean;
  readonly apiGuidelinesUrl?: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationSec?: number;
}

function isHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function isStockMediaSearchItem(value: unknown): value is StockMediaSearchItem {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  const validProvider = item.provider === 'pexels' || item.provider === 'unsplash'
    || item.provider === 'pixabay' || item.provider === 'wikimedia-commons';
  const validKind = item.mediaKind === 'image' || item.mediaKind === 'video';
  return validProvider && validKind &&
    typeof item.providerAssetId === 'string' && item.providerAssetId.length > 0 && item.providerAssetId.length <= 256 &&
    typeof item.name === 'string' && item.name.length > 0 && item.name.length <= 512 &&
    typeof item.mimeType === 'string' && item.mimeType.length <= 128 &&
    isHttpsUrl(item.thumbnailUrl) && isHttpsUrl(item.sourceUrl) && isHttpsUrl(item.assetPageUrl) &&
    (item.downloadTrackingUrl === undefined || isHttpsUrl(item.downloadTrackingUrl)) &&
    (item.creatorName === undefined || (typeof item.creatorName === 'string' && item.creatorName.length <= 512)) &&
    (item.creatorUrl === undefined || isHttpsUrl(item.creatorUrl)) &&
    typeof item.licenseName === 'string' && item.licenseName.length > 0 && item.licenseName.length <= 256 &&
    isHttpsUrl(item.licenseUrl) &&
    (item.licenseVersion === undefined || (typeof item.licenseVersion === 'string' && item.licenseVersion.length <= 80)) &&
    (item.mediaKind === 'image'
      ? ['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif', 'image/avif', 'image/svg+xml'].includes(String(item.mimeType).toLowerCase())
      : ['video/mp4', 'video/webm'].includes(String(item.mimeType).toLowerCase())) &&
    typeof item.attributionText === 'string' && item.attributionText.length > 0 && item.attributionText.length <= 1024 &&
    typeof item.attributionRequired === 'boolean' &&
    (item.apiGuidelinesUrl === undefined || isHttpsUrl(item.apiGuidelinesUrl)) &&
    (item.width === undefined || (typeof item.width === 'number' && Number.isFinite(item.width) && item.width > 0)) &&
    (item.height === undefined || (typeof item.height === 'number' && Number.isFinite(item.height) && item.height > 0)) &&
    (item.durationSec === undefined || (typeof item.durationSec === 'number' && Number.isFinite(item.durationSec) && item.durationSec >= 0));
}

export function createAssetProvenanceSnapshot(item: StockMediaSearchItem, retrievedAt = new Date().toISOString()): AssetProvenance {
  return {
    provider: item.provider,
    providerAssetId: item.providerAssetId,
    sourceUrl: item.sourceUrl,
    assetPageUrl: item.assetPageUrl,
    ...(item.creatorName ? { creatorName: item.creatorName } : {}),
    ...(item.creatorUrl ? { creatorUrl: item.creatorUrl } : {}),
    licenseName: item.licenseName,
    licenseUrl: item.licenseUrl,
    ...(item.licenseVersion ? { licenseVersion: item.licenseVersion } : {}),
    attributionText: item.attributionText,
    attributionRequired: item.attributionRequired,
    ...(item.apiGuidelinesUrl ? { apiGuidelinesUrl: item.apiGuidelinesUrl } : {}),
    retrievedAt,
  };
}

export function isAllowedStockMediaWorkerUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    const localDevelopment =
      url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    const secureProduction = url.protocol === 'https:';
    return (
      (secureProduction || localDevelopment) &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

export function normalizeStockMediaWorkerUrl(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  return trimmed && isAllowedStockMediaWorkerUrl(trimmed) ? trimmed : null;
}
