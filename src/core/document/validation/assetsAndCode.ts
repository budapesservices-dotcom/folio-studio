import type { AssetProvenance, CodeModuleRecord } from '../types';
import { isFiniteNumber, isRecord, isString } from './primitives';

const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i;

const SAFE_IMAGE_ASSET_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/svg+xml',
]);

const SAFE_VIDEO_ASSET_MIMES = new Set([
  'video/mp4',
  'video/webm',
]);

const SAFE_FONT_ASSET_MIMES = new Set([
  'font/woff2',
  'font/woff',
  'font/ttf',
  'font/otf',
  'application/font-woff',
  'application/font-woff2',
  'application/x-font-ttf',
  'application/x-font-otf',
  'application/octet-stream',
]);

const SAFE_FILE_ASSET_MIMES = new Set([
  'application/octet-stream',
  'application/pdf',
  'application/json',
  'text/plain',
  'text/csv',
]);

const DISALLOWED_ACTIVE_ASSET_MIMES = new Set([
  'text/html',
  'application/xhtml+xml',
  'text/javascript',
  'application/javascript',
  'text/ecmascript',
  'application/ecmascript',
  'text/xml',
  'application/xml',
]);

function decodeSvgEntitiesSafe(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);?/g, (_m, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n');
}

const SAFE_SVG_HREF_DATA_PATTERN = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i;
const SAFE_ASSET_BLOB_URL_PATTERN = /^blob:(?:https?:\/\/[a-zA-Z0-9.:\[\]-]+|null)\/[a-zA-Z0-9._-]+$/i;
const SAFE_FOLIO_ASSET_URI_PATTERN = /^(?:folio-)?asset:\/\/[a-zA-Z0-9._-]+$/i;

function isSafeSvgAttributeHref(rawValue: string): boolean {
  const decoded = decodeSvgEntitiesSafe(rawValue)
    .replace(/[\u0000-\u0020\u007f-\u009f]+/g, '')
    .toLowerCase();
  if (!decoded || decoded.startsWith('#')) return true;
  if (SAFE_SVG_HREF_DATA_PATTERN.test(decoded)) return true;
  return false;
}

function isSafeSvgDataUri(trimmed: string): boolean {
  const commaIdx = trimmed.indexOf(',');
  if (commaIdx < 0) return false;
  const header = trimmed.slice(0, commaIdx).toLowerCase();
  const payload = trimmed.slice(commaIdx + 1);
  let decoded = '';
  try {
    if (header.includes(';base64')) {
      const normalized = payload.replace(/\s+/g, '');
      decoded = atob(normalized);
    } else {
      decoded = decodeURIComponent(payload);
    }
  } catch {
    return false;
  }

  const entityDecoded = decodeSvgEntitiesSafe(decoded);
  const disallowedTagPattern =
    /<\s*\/?\s*(?:[a-z_][a-z0-9_.-]*:)?(?:script|foreignobject|iframe|object|embed|applet|meta|link|style|animate|animatetransform|animatemotion|set|handler|listener)\b/i;
  const eventHandlerPattern = /(?:[\s/]+)(?:[a-z_][a-z0-9_.-]*:)?on[a-z0-9_-]+\s*=/i;

  if (
    disallowedTagPattern.test(decoded) ||
    disallowedTagPattern.test(entityDecoded) ||
    eventHandlerPattern.test(decoded) ||
    eventHandlerPattern.test(entityDecoded)
  ) {
    return false;
  }

  const hrefAttrPattern = /(?:[\s/]+)(?:[a-z_][a-z0-9_.-]*:)?(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/gi;
  for (const sourceText of [decoded, entityDecoded]) {
    hrefAttrPattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = hrefAttrPattern.exec(sourceText)) !== null) {
      const val = match[1] ?? match[2] ?? match[3] ?? '';
      if (!isSafeSvgAttributeHref(val)) {
        return false;
      }
    }
  }

  const collapsed = entityDecoded.replace(/[\u0000-\u0020\u007f-\u009f]+/g, '');
  if (
    /(?:javascript|vbscript):/i.test(collapsed) ||
    /data:(?:text\/html|application\/xhtml\+xml|text\/javascript|application\/javascript|image\/svg\+xml)/i.test(collapsed) ||
    /(?:expression\s*\(|@import|behavior\s*:)/i.test(collapsed) ||
    /url\s*\(\s*['"]?(?!#)/i.test(collapsed)
  ) {
    return false;
  }

  return true;
}

function isSafeAssetMimeType(kind: string, rawMimeType: string): boolean {
  const trimmed = rawMimeType.trim();
  if (!trimmed || trimmed.length > 128) return false;
  if (/[\u0000-\u001F\u007F;,\s]/.test(trimmed)) return false;
  const normalized = trimmed.toLowerCase();
  if (DISALLOWED_ACTIVE_ASSET_MIMES.has(normalized)) return false;
  if (kind === 'image') return SAFE_IMAGE_ASSET_MIMES.has(normalized);
  if (kind === 'video') return SAFE_VIDEO_ASSET_MIMES.has(normalized);
  if (kind === 'font') return SAFE_FONT_ASSET_MIMES.has(normalized);
  if (kind === 'file') return SAFE_FILE_ASSET_MIMES.has(normalized);
  return false;
}

function isSafeAssetSource(source: string, kind: string, declaredMimeType: string): boolean {
  const trimmed = source.replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (!trimmed) return true;
  if (trimmed.startsWith('//')) return false;

  if (/^data:/i.test(trimmed)) {
    const dataMatch = /^data:\s*([^;,]*)(?:;[^,]*)?,/i.exec(trimmed);
    if (!dataMatch) return false;
    const dataMime = (dataMatch[1].trim() || 'text/plain').toLowerCase();
    const declaredMime = declaredMimeType.trim().toLowerCase();

    if (DISALLOWED_ACTIVE_ASSET_MIMES.has(dataMime)) {
      return false;
    }
    if (!isSafeAssetMimeType(kind, dataMime)) {
      return false;
    }
    if (declaredMime === 'image/svg+xml' && dataMime !== 'image/svg+xml') {
      return false;
    }
    if (dataMime === 'image/svg+xml' || declaredMime === 'image/svg+xml') {
      return isSafeSvgDataUri(trimmed);
    }
    return true;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    return !/\s/.test(trimmed);
  }
  if (SAFE_FOLIO_ASSET_URI_PATTERN.test(trimmed)) {
    return true;
  }
  if (SAFE_ASSET_BLOB_URL_PATTERN.test(trimmed)) {
    return true;
  }

  // Reject any non-allowlisted URI scheme (e.g., javascript:, vbscript:, file:, ftp:, filesystem:, blob:javascript:)
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return false;
  }
  // Allow only clean relative paths without path traversal or backslashes
  if (trimmed.includes('..') || trimmed.includes('\\') || /\s/.test(trimmed)) {
    return false;
  }
  return true;
}


const ASSET_PROVENANCE_PROVIDERS = new Set([
  'pexels',
  'unsplash',
  'pixabay',
  'wikimedia-commons',
]);

function isHttpsUrl(value: unknown): value is string {
  if (!isString(value) || value.length > 2048 || !/^https:\/\//i.test(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function isAssetProvenance(value: unknown): value is AssetProvenance {
  if (!isRecord(value)) return false;
  return (
    isString(value.provider) && ASSET_PROVENANCE_PROVIDERS.has(value.provider) &&
    isString(value.providerAssetId) && value.providerAssetId.length > 0 && value.providerAssetId.length <= 256 &&
    isHttpsUrl(value.sourceUrl) &&
    isHttpsUrl(value.assetPageUrl) &&
    (value.creatorName === undefined || (isString(value.creatorName) && value.creatorName.length <= 512)) &&
    (value.creatorUrl === undefined || isHttpsUrl(value.creatorUrl)) &&
    isString(value.licenseName) && value.licenseName.trim().length > 0 && value.licenseName.length <= 256 &&
    isHttpsUrl(value.licenseUrl) &&
    (value.licenseVersion === undefined || (isString(value.licenseVersion) && value.licenseVersion.length <= 80)) &&
    isString(value.attributionText) && value.attributionText.trim().length > 0 && value.attributionText.length <= 1024 &&
    typeof value.attributionRequired === 'boolean' &&
    (value.apiGuidelinesUrl === undefined || isHttpsUrl(value.apiGuidelinesUrl)) &&
    isString(value.retrievedAt) && value.retrievedAt.length <= 64 && !Number.isNaN(Date.parse(value.retrievedAt))
  );
}

export function isAssetReference(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const kind = String(value.kind);
  return (
    isString(value.id) && value.id.trim().length > 0 &&
    isString(value.name) &&
    (kind === 'image' || kind === 'video' || kind === 'font' || kind === 'file') &&
    isString(value.mimeType) && isSafeAssetMimeType(kind, value.mimeType) &&
    isString(value.source) && isSafeAssetSource(value.source, kind, value.mimeType) &&
    isString(value.createdAt) &&
    (value.sha256 === undefined || (isString(value.sha256) && SHA256_HEX_PATTERN.test(value.sha256))) &&
    (value.byteLength === undefined || (isFiniteNumber(value.byteLength) && value.byteLength >= 0)) &&
    (value.width === undefined || (isFiniteNumber(value.width) && value.width > 0)) &&
    (value.height === undefined || (isFiniteNumber(value.height) && value.height > 0)) &&
    (value.durationSec === undefined || (isFiniteNumber(value.durationSec) && value.durationSec >= 0)) &&
    (value.provenance === undefined || isAssetProvenance(value.provenance))
  );
}

const CODE_MODULE_LANGUAGES = new Set(['html', 'css', 'tsx', 'ts', 'js']);
const CODE_MODULE_PATH_PATTERN = /^[a-zA-Z0-9._/-]+$/;

export function isCodeModuleRecord(value: unknown): value is CodeModuleRecord {
  if (!isRecord(value)) return false;
  if (
    !isString(value.id) || value.id.trim().length === 0 || value.id.length > 128 ||
    !isString(value.path) || value.path.trim().length === 0 || value.path.length > 240 ||
    value.path.includes('..') || value.path.startsWith('/') || !CODE_MODULE_PATH_PATTERN.test(value.path) ||
    !isString(value.language) || !CODE_MODULE_LANGUAGES.has(value.language) ||
    (value.mapping !== 'custom' && value.mapping !== 'extension') ||
    !isString(value.content) || value.content.length > 200_000 ||
    !isString(value.updatedAt) || value.updatedAt.trim().length === 0
  ) {
    return false;
  }
  if (value.targetNodeId !== undefined && (!isString(value.targetNodeId) || value.targetNodeId.trim().length === 0)) {
    return false;
  }
  if (value.targetPageId !== undefined && (!isString(value.targetPageId) || value.targetPageId.trim().length === 0)) {
    return false;
  }
  if (value.description !== undefined && (!isString(value.description) || value.description.length > 512)) {
    return false;
  }
  return true;
}

export function isCodeModuleList(value: unknown): value is CodeModuleRecord[] {
  if (!Array.isArray(value) || value.length > 100) return false;
  const ids = new Set<string>();
  const paths = new Set<string>();
  for (const item of value) {
    if (!isCodeModuleRecord(item)) return false;
    if (ids.has(item.id) || paths.has(item.path)) return false;
    ids.add(item.id);
    paths.add(item.path);
  }
  return true;
}
