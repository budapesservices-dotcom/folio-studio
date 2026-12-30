import type { AssetProvenanceProvider } from '../../../core/document/types';
import {
  isAllowedStockMediaWorkerUrl,
  isStockMediaSearchItem,
  type StockMediaSearchItem,
  type StockMediaKind,
} from '../../../core/document/stockMedia';

export type StockMediaSearchProvider = AssetProvenanceProvider;

function readExtMetadata(metadata: Record<string, unknown>, key: string): string {
  const item = metadata[key];
  if (typeof item !== 'object' || item === null) return '';
  const value = (item as Record<string, unknown>).value;
  return typeof value === 'string' ? value : '';
}

function stripMarkup(value: string): string {
  return value.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/\s+/g, ' ').trim();
}

function readCommonsResults(payload: unknown, kind: StockMediaKind): StockMediaSearchItem[] {
  if (typeof payload !== 'object' || payload === null) return [];
  const query = (payload as Record<string, unknown>).query;
  if (typeof query !== 'object' || query === null) return [];
  const pages = (query as Record<string, unknown>).pages;
  if (!Array.isArray(pages)) return [];

  const results: StockMediaSearchItem[] = [];
  for (const rawPage of pages) {
    if (typeof rawPage !== 'object' || rawPage === null) continue;
    const page = rawPage as Record<string, unknown>;
    const infoList = page.imageinfo;
    if (!Array.isArray(infoList) || !infoList[0] || typeof infoList[0] !== 'object') continue;
    const info = infoList[0] as Record<string, unknown>;
    const mimeType = typeof info.mime === 'string' ? info.mime.toLowerCase() : '';
    const isImage = mimeType.startsWith('image/');
    const isSupportedVideo = mimeType === 'video/webm' || mimeType === 'video/mp4';
    if ((kind === 'image' && !isImage) || (kind === 'video' && !isSupportedVideo)) continue;

    const metadata = typeof info.extmetadata === 'object' && info.extmetadata !== null
      ? info.extmetadata as Record<string, unknown>
      : {};
    const licenseName = stripMarkup(readExtMetadata(metadata, 'LicenseShortName'));
    const rawLicenseUrl = readExtMetadata(metadata, 'LicenseUrl');
    const licenseUrl = rawLicenseUrl.trim();
    const sourceUrl = typeof info.url === 'string' ? info.url : '';
    const thumbnailUrl = typeof info.thumburl === 'string' ? info.thumburl : sourceUrl;
    const assetPageUrl = typeof info.descriptionurl === 'string' ? info.descriptionurl : '';
    if (!licenseName || !/^https:\/\//i.test(licenseUrl) ||
        !/^https:\/\//i.test(sourceUrl) || !/^https:\/\//i.test(thumbnailUrl) ||
        !/^https:\/\//i.test(assetPageUrl)) continue;

    const creator = stripMarkup(readExtMetadata(metadata, 'Artist')) || undefined;
    const credit = stripMarkup(readExtMetadata(metadata, 'Credit'));
    const required = readExtMetadata(metadata, 'AttributionRequired').toLowerCase() === 'true'
      || /creative commons attribution|cc[\s-]*by(?:[\s-]*sa)?/i.test(licenseName);
    const versionMatch = licenseName.match(/\b[0-9]+\.[0-9]+\b/);
    const title = typeof page.title === 'string' ? page.title.replace(/^File:/, '') : 'Wikimedia Commons media';
    const pageId = typeof page.pageid === 'number' ? String(page.pageid) : sourceUrl;

    results.push({
      provider: 'wikimedia-commons',
      providerAssetId: pageId,
      mediaKind: kind,
      name: title,
      mimeType,
      thumbnailUrl,
      sourceUrl,
      assetPageUrl,
      ...(creator ? { creatorName: creator } : {}),
      licenseName,
      licenseUrl,
      ...(versionMatch ? { licenseVersion: versionMatch[0] } : {}),
      attributionText: credit || (creator ? `${title} by ${creator}` : title),
      attributionRequired: required,
      apiGuidelinesUrl: 'https://commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia',
      ...(typeof info.width === 'number' ? { width: info.width } : {}),
      ...(typeof info.height === 'number' ? { height: info.height } : {}),
      ...(typeof info.duration === 'number' ? { durationSec: info.duration } : {}),
    });
  }
  return results;
}

export async function searchStockMedia(
  query: string,
  kind: StockMediaKind,
  provider: StockMediaSearchProvider,
  workerUrl: string,
): Promise<StockMediaSearchItem[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) throw new Error('Enter at least 2 characters to search stock media.');

  if (provider === 'wikimedia-commons') {
    const url = new URL('https://commons.wikimedia.org/w/api.php');
    url.searchParams.set('action', 'query');
    url.searchParams.set('generator', 'search');
    url.searchParams.set('gsrsearch', `${trimmed} filemime:${kind === 'image' ? 'image' : 'video'}`);
    url.searchParams.set('gsrnamespace', '6');
    url.searchParams.set('gsrlimit', '24');
    url.searchParams.set('prop', 'imageinfo');
    url.searchParams.set('iiprop', 'url|size|mime|extmetadata');
    url.searchParams.set('iiurlwidth', '480');
    url.searchParams.set('format', 'json');
    url.searchParams.set('formatversion', '2');
    url.searchParams.set('origin', '*');
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Wikimedia Commons returned HTTP ${response.status}.`);
    const items = readCommonsResults(await response.json(), kind);
    if (items.length === 0) {
      throw new Error('No Wikimedia files with a supported media type and explicit license URL were found.');
    }
    return items;
  }

  const normalizedWorkerUrl = workerUrl.trim().replace(/\/+$/, '');
  if (!normalizedWorkerUrl || !isAllowedStockMediaWorkerUrl(normalizedWorkerUrl)) {
    throw new Error('Set a valid HTTPS FOLIO Stock Media Worker URL to search this provider.');
  }
  if (provider === 'unsplash' && kind === 'video') return [];

  const url = new URL(`${normalizedWorkerUrl}/v1/search`);
  url.searchParams.set('provider', provider);
  url.searchParams.set('kind', kind);
  url.searchParams.set('q', trimmed);
  const response = await fetch(url);
  const payload = await response.json().catch(() => null) as { items?: unknown; error?: string } | null;
  if (!response.ok) throw new Error(payload?.error ?? `${provider} search failed (HTTP ${response.status}).`);
  const rawItems = Array.isArray(payload?.items) ? payload.items : [];
  const results = rawItems.filter(isStockMediaSearchItem);
  if (results.length === 0) {
    throw new Error(payload?.error ?? `No licensed ${kind} results were returned by ${provider}.`);
  }
  return results;
}
