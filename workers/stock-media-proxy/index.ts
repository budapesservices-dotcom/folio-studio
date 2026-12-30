export interface Env {
  PEXELS_API_KEY?: string;
  UNSPLASH_ACCESS_KEY?: string;
  PIXABAY_API_KEY?: string;
  ALLOWED_ORIGINS?: string;
}

type Provider = 'pexels' | 'unsplash' | 'pixabay';
type MediaKind = 'image' | 'video';

interface StockItem {
  provider: Provider;
  providerAssetId: string;
  mediaKind: MediaKind;
  name: string;
  mimeType: string;
  thumbnailUrl: string;
  sourceUrl: string;
  downloadTrackingUrl?: string;
  assetPageUrl: string;
  creatorName?: string;
  creatorUrl?: string;
  licenseName: string;
  licenseUrl: string;
  attributionText: string;
  attributionRequired: boolean;
  apiGuidelinesUrl: string;
  width?: number;
  height?: number;
  durationSec?: number;
}

const API_GUIDELINES: Record<Provider, string> = {
  pexels: 'https://www.pexels.com/api/documentation/',
  unsplash: 'https://unsplash.com/documentation',
  pixabay: 'https://pixabay.com/api/docs/',
};

const LICENSES = {
  pexels: { name: 'Pexels License', url: 'https://www.pexels.com/license/', attributionRequired: false },
  unsplash: { name: 'Unsplash License + API Guidelines', url: 'https://unsplash.com/license', attributionRequired: true },
  pixabay: { name: 'Pixabay Content License', url: 'https://pixabay.com/service/license-summary/', attributionRequired: false },
} as const;

function json(data: unknown, status: number, headers: HeadersInit = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers },
  });
}

function allowedOrigin(request: Request, env: Env): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return '*';
  const allowlist = (env.ALLOWED_ORIGINS ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
  if (allowlist.length > 0 && !allowlist.includes(origin)) return null;
  return origin;
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Expose-Headers': 'Content-Type, Content-Length, X-Folio-File-Name',
    'Vary': 'Origin',
  };
}

function fileNameFromUrl(raw: string, fallback: string): string {
  try {
    const url = new URL(raw);
    const final = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '');
    const clean = final.replace(/[^a-zA-Z0-9._-]/g, '-').slice(-120);
    return clean || fallback;
  } catch {
    return fallback;
  }
}

function safeCreatorName(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, 300) : undefined;
}

function normalizePexelsPhoto(raw: any): StockItem {
  const creator = safeCreatorName(raw.photographer);
  const sourceUrl = String(raw.src?.large2x ?? raw.src?.large ?? raw.src?.original ?? '');
  return {
    provider: 'pexels',
    providerAssetId: String(raw.id),
    mediaKind: 'image',
    name: safeCreatorName(raw.alt) ?? (creator ? `Photo by ${creator}` : `Pexels photo ${raw.id}`),
    mimeType: 'image/jpeg',
    thumbnailUrl: String(raw.src?.medium ?? raw.src?.small ?? sourceUrl),
    sourceUrl,
    assetPageUrl: String(raw.url ?? 'https://www.pexels.com'),
    ...(creator ? { creatorName: creator } : {}),
    ...(typeof raw.photographer_url === 'string' ? { creatorUrl: raw.photographer_url } : {}),
    ...LICENSES.pexels,
    attributionText: creator ? `Photo by ${creator} on Pexels` : 'Photo from Pexels',
    apiGuidelinesUrl: API_GUIDELINES.pexels,
    ...(Number.isFinite(raw.width) ? { width: raw.width } : {}),
    ...(Number.isFinite(raw.height) ? { height: raw.height } : {}),
  };
}

function normalizePexelsVideo(raw: any): StockItem | null {
  const file = Array.isArray(raw.video_files)
    ? raw.video_files.find((item: any) => typeof item.link === 'string' && /video\/(mp4|webm)/i.test(String(item.file_type ?? '')))
      ?? raw.video_files.find((item: any) => typeof item.link === 'string' && /\.mp4(?:\?|$)/i.test(item.link))
    : null;
  if (!file?.link) return null;
  const creator = safeCreatorName(raw.user?.name);
  return {
    provider: 'pexels',
    providerAssetId: String(raw.id),
    mediaKind: 'video',
    name: creator ? `Video by ${creator}` : `Pexels video ${raw.id}`,
    mimeType: /webm/i.test(String(file.file_type ?? file.link)) ? 'video/webm' : 'video/mp4',
    thumbnailUrl: String(raw.image ?? ''),
    sourceUrl: String(file.link),
    assetPageUrl: String(raw.url ?? 'https://www.pexels.com/videos/'),
    ...(creator ? { creatorName: creator } : {}),
    ...(typeof raw.user?.url === 'string' ? { creatorUrl: raw.user.url } : {}),
    ...LICENSES.pexels,
    attributionText: creator ? `Video by ${creator} on Pexels` : 'Video from Pexels',
    apiGuidelinesUrl: API_GUIDELINES.pexels,
    ...(Number.isFinite(raw.width) ? { width: raw.width } : {}),
    ...(Number.isFinite(raw.height) ? { height: raw.height } : {}),
    ...(Number.isFinite(raw.duration) ? { durationSec: raw.duration } : {}),
  };
}

function normalizeUnsplashPhoto(raw: any): StockItem {
  const creator = safeCreatorName(raw.user?.name);
  const sourceUrl = String(raw.urls?.regular ?? raw.urls?.small ?? '');
  const profileUrl = typeof raw.user?.links?.html === 'string'
    ? `${raw.user.links.html}?utm_source=folio_studio&utm_medium=referral`
    : undefined;
  return {
    provider: 'unsplash',
    providerAssetId: String(raw.id),
    mediaKind: 'image',
    name: safeCreatorName(raw.alt_description) ?? (creator ? `Photo by ${creator}` : `Unsplash photo ${raw.id}`),
    mimeType: 'image/jpeg',
    thumbnailUrl: String(raw.urls?.small ?? sourceUrl),
    sourceUrl,
    downloadTrackingUrl: String(raw.links?.download_location ?? ''),
    assetPageUrl: typeof raw.links?.html === 'string'
      ? `${raw.links.html}?utm_source=folio_studio&utm_medium=referral`
      : 'https://unsplash.com',
    ...(creator ? { creatorName: creator } : {}),
    ...(profileUrl ? { creatorUrl: profileUrl } : {}),
    ...LICENSES.unsplash,
    attributionText: creator
      ? `Photo by ${creator} on Unsplash (via FOLIO)`
      : 'Photo from Unsplash (via FOLIO)',
    apiGuidelinesUrl: API_GUIDELINES.unsplash,
    ...(Number.isFinite(raw.width) ? { width: raw.width } : {}),
    ...(Number.isFinite(raw.height) ? { height: raw.height } : {}),
  };
}

function normalizePixabayImage(raw: any): StockItem {
  const creator = safeCreatorName(raw.user);
  const sourceUrl = String(raw.largeImageURL ?? raw.webformatURL ?? raw.previewURL ?? '');
  return {
    provider: 'pixabay',
    providerAssetId: String(raw.id),
    mediaKind: 'image',
    name: creator ? `Photo by ${creator}` : `Pixabay image ${raw.id}`,
    mimeType: 'image/jpeg',
    thumbnailUrl: String(raw.previewURL ?? raw.webformatURL ?? sourceUrl),
    sourceUrl,
    assetPageUrl: String(raw.pageURL ?? 'https://pixabay.com'),
    ...(creator ? { creatorName: creator } : {}),
    ...LICENSES.pixabay,
    attributionText: creator ? `Image by ${creator} on Pixabay` : 'Image from Pixabay',
    apiGuidelinesUrl: API_GUIDELINES.pixabay,
    ...(Number.isFinite(raw.imageWidth) ? { width: raw.imageWidth } : {}),
    ...(Number.isFinite(raw.imageHeight) ? { height: raw.imageHeight } : {}),
  };
}

function normalizePixabayVideo(raw: any): StockItem | null {
  const video = raw.videos?.large ?? raw.videos?.medium ?? raw.videos?.small ?? raw.videos?.tiny;
  if (!video?.url) return null;
  const creator = safeCreatorName(raw.user);
  return {
    provider: 'pixabay',
    providerAssetId: String(raw.id),
    mediaKind: 'video',
    name: creator ? `Video by ${creator}` : `Pixabay video ${raw.id}`,
    mimeType: 'video/mp4',
    thumbnailUrl: String(raw.picture_id ? `https://i.vimeocdn.com/video/${raw.picture_id}_640x360.jpg` : ''),
    sourceUrl: String(video.url),
    assetPageUrl: String(raw.pageURL ?? 'https://pixabay.com/videos/'),
    ...(creator ? { creatorName: creator } : {}),
    ...LICENSES.pixabay,
    attributionText: creator ? `Video by ${creator} on Pixabay` : 'Video from Pixabay',
    apiGuidelinesUrl: API_GUIDELINES.pixabay,
    ...(Number.isFinite(video.width) ? { width: video.width } : {}),
    ...(Number.isFinite(video.height) ? { height: video.height } : {}),
    ...(Number.isFinite(raw.duration) ? { durationSec: raw.duration } : {}),
  };
}

async function searchPexels(url: URL, env: Env, kind: MediaKind): Promise<StockItem[]> {
  if (!env.PEXELS_API_KEY) throw new Error('PEXELS_API_KEY is not configured on the Worker.');
  const endpoint = kind === 'video' ? 'https://api.pexels.com/videos/search' : 'https://api.pexels.com/v1/search';
  const target = new URL(endpoint);
  target.searchParams.set('query', url.searchParams.get('q') ?? '');
  target.searchParams.set('per_page', '24');
  target.searchParams.set('page', String(Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)));
  const response = await fetch(target, { headers: { Authorization: env.PEXELS_API_KEY } });
  if (!response.ok) throw new Error(`Pexels API returned HTTP ${response.status}.`);
  const data = await response.json() as any;
  return (data.photos ?? data.videos ?? []).map((item: any) => kind === 'video' ? normalizePexelsVideo(item) : normalizePexelsPhoto(item)).filter(Boolean);
}

async function searchUnsplash(url: URL, env: Env, kind: MediaKind): Promise<StockItem[]> {
  if (kind === 'video') return [];
  if (!env.UNSPLASH_ACCESS_KEY) throw new Error('UNSPLASH_ACCESS_KEY is not configured on the Worker.');
  const target = new URL('https://api.unsplash.com/search/photos');
  target.searchParams.set('query', url.searchParams.get('q') ?? '');
  target.searchParams.set('per_page', '24');
  target.searchParams.set('page', String(Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)));
  const response = await fetch(target, {
    headers: { Authorization: `Client-ID ${env.UNSPLASH_ACCESS_KEY}` },
  });
  if (!response.ok) throw new Error(`Unsplash API returned HTTP ${response.status}.`);
  const data = await response.json() as any;
  return (data.results ?? []).map(normalizeUnsplashPhoto);
}

async function searchPixabay(url: URL, env: Env, kind: MediaKind): Promise<StockItem[]> {
  if (!env.PIXABAY_API_KEY) throw new Error('PIXABAY_API_KEY is not configured on the Worker.');
  const target = new URL(kind === 'video' ? 'https://pixabay.com/api/videos/' : 'https://pixabay.com/api/');
  target.searchParams.set('key', env.PIXABAY_API_KEY);
  target.searchParams.set('q', url.searchParams.get('q') ?? '');
  target.searchParams.set('per_page', '24');
  target.searchParams.set('page', String(Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)));
  target.searchParams.set('safesearch', 'true');
  const response = await fetch(target);
  if (!response.ok) throw new Error(`Pixabay API returned HTTP ${response.status}.`);
  const data = await response.json() as any;
  return (data.hits ?? []).map((item: any) => kind === 'video' ? normalizePixabayVideo(item) : normalizePixabayImage(item)).filter(Boolean);
}

function validateMediaUrl(provider: string, raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return null;
    const host = url.hostname.toLowerCase();
    if (url.username || url.password || (url.port && url.port !== '443') || url.hash) return null;
    const allowed =
      (provider === 'pexels' && (host === 'images.pexels.com' || host === 'videos.pexels.com')) ||
      (provider === 'pixabay' && (host === 'cdn.pixabay.com' || (host === 'pixabay.com' && url.pathname.startsWith('/get/'))) ||
      (provider === 'wikimedia-commons' && (host === 'upload.wikimedia.org'));
    return allowed ? url : null;
  } catch {
    return null;
  }
}

async function importProviderMedia(request: Request): Promise<Response> {
  let payload: any;
  try { payload = await request.json(); } catch { return json({ error: 'Request body must be valid JSON.' }, 400); }
  const provider = String(payload?.provider ?? '');
  if (provider !== 'pexels' && provider !== 'pixabay' && provider !== 'wikimedia-commons') {
    return json({ error: 'This provider does not use the media download endpoint.' }, 400);
  }
  const url = validateMediaUrl(provider, payload?.sourceUrl);
  if (!url) return json({ error: 'The media URL host is not allowed for this provider.' }, 400);
  const response = await fetch(url, { redirect: 'manual' });
  if (!response.ok) return json({ error: `Media host returned HTTP ${response.status}. Check the source or try another result.` }, 502);
  const finalUrl = new URL(response.url || url.toString());
  if (finalUrl.hostname !== url.hostname) return json({ error: 'Media redirects to a different host and was blocked.' }, 502);
  const mime = (response.headers.get('Content-Type') ?? '').split(';')[0].trim().toLowerCase();
  const allowedMime = provider === 'wikimedia-commons'
    ? mime.startsWith('image/') || mime.startsWith('video/')
    : mime.startsWith('image/') || mime === 'video/mp4' || mime === 'video/webm';
  if (!allowedMime) return json({ error: 'The provider returned an unsupported media type.' }, 415);
  const declaredLength = Number(response.headers.get('Content-Length') ?? 0);
  const maxBytes = 18 * 1024 * 1024;
  if (declaredLength > maxBytes) return json({ error: 'This asset exceeds the 18 MiB stock import limit.' }, 413);
  const reader = response.body?.getReader();
  if (!reader) return json({ error: 'The media response had no readable body.' }, 502);
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return json({ error: 'This asset exceeds the 18 MiB stock import limit.' }, 413);
      }
      chunks.push(value);
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const fileName = fileNameFromUrl(url.toString(), `stock-media.${mime.split('/')[1] ?? 'bin'}`);
  return new Response(bytes, {
    headers: {
      'Content-Type': mime,
      'Content-Length': String(total),
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'X-Folio-File-Name': fileName,
      'Cache-Control': 'no-store',
    },
  });
}

async function trackUnsplashDownload(request: Request, env: Env): Promise<Response> {
  if (!env.UNSPLASH_ACCESS_KEY) return json({ error: 'UNSPLASH_ACCESS_KEY is not configured on the Worker.' }, 503);
  let payload: any;
  try { payload = await request.json(); } catch { return json({ error: 'Request body must be valid JSON.' }, 400); }
  if (typeof payload?.downloadTrackingUrl !== 'string') return json({ error: 'downloadTrackingUrl is required.' }, 400);
  let trackingUrl: URL;
  try { trackingUrl = new URL(payload.downloadTrackingUrl); } catch { return json({ error: 'Invalid Unsplash tracking URL.' }, 400); }
  if (
    trackingUrl.protocol !== 'https:' || trackingUrl.hostname !== 'api.unsplash.com' ||
    trackingUrl.username || trackingUrl.password || trackingUrl.hash ||
    !/^\/photos\/[A-Za-z0-9_-]+\/download\/?$/.test(trackingUrl.pathname)
  ) {
    return json({ error: 'Only Unsplash API download-tracking URLs are accepted.' }, 400);
  }
  const target = new URL(trackingUrl.toString());
  target.searchParams.set('client_id', env.UNSPLASH_ACCESS_KEY);
  const response = await fetch(target);
  if (!response.ok) return json({ error: `Unsplash download tracking returned HTTP ${response.status}.` }, 502);
  return json({ tracked: true }, 200);
}

async function handleSearch(url: URL, env: Env): Promise<Response> {
  const provider = url.searchParams.get('provider') ?? '';
  const kind = (url.searchParams.get('kind') ?? 'image') as MediaKind;
  const query = (url.searchParams.get('q') ?? '').trim();
  if (query.length < 2 || query.length > 160) return json({ error: 'Enter a search term between 2 and 160 characters.' }, 400);
  if (kind !== 'image' && kind !== 'video') return json({ error: 'kind must be image or video.' }, 400);
  if (provider === 'unsplash' && kind === 'video') return json({ items: [] }, 200);
  if (provider !== 'pexels' && provider !== 'unsplash' && provider !== 'pixabay') return json({ error: 'Unknown stock provider.' }, 400);

  const perform = provider === 'pexels'
    ? searchPexels(url, env, kind)
    : provider === 'unsplash'
      ? searchUnsplash(url, env, kind)
      : searchPixabay(url, env, kind);

  try {
    const items = await perform;
    // Pixabay requires cached API search results; use a 24-hour Cloudflare edge cache.
    const headers: HeadersInit = provider === 'pixabay' ? { 'Cache-Control': 'public, max-age=86400' } : {};
    return json({ items }, 200, headers);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : 'Stock provider request failed.' }, 502);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = allowedOrigin(request, env);
    if (origin === null) return json({ error: 'This origin is not allowed by ALLOWED_ORIGINS.' }, 403);
    const cors = corsHeaders(origin);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = new URL(request.url);
    let response: Response;
    if (request.method === 'GET' && url.pathname === '/v1/search') {
      if (url.searchParams.get('provider') === 'pixabay') {
        const cacheKey = new Request(url.toString(), { method: 'GET' });
        const cacheStorage = caches as CacheStorage & { default: Cache };
        const cache = cacheStorage.default;
        const cached = await cache.match(cacheKey);
        if (cached) {
          response = cached;
        } else {
          response = await handleSearch(url, env);
          if (response.ok) await cache.put(cacheKey, response.clone());
        }
      } else {
        response = await handleSearch(url, env);
      }
    } else if (request.method === 'POST' && url.pathname === '/v1/import') {
      response = await importProviderMedia(request);
    } else if (request.method === 'POST' && url.pathname === '/v1/track-unsplash-download') {
      response = await trackUnsplashDownload(request, env);
    } else {
      response = json({ error: 'Not found.' }, 404);
    }
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(cors)) headers.set(key, String(value));
    return new Response(response.body, { status: response.status, headers });
  },
};
