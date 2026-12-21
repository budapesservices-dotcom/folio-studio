/**
 * Deduplicated Binary Asset Pipeline for Folio Studio.
 *
 * - Supports PNG, JPG, WebP, and sanitized SVG uploads (drag-and-drop or file picker)
 * - Content-addressed SHA-256 deduplication stored in dedicated IndexedDB
 *   (`folio-studio-assets` v1, `blobs` object store keyed by `sha256`) so the main
 *   project store (`folio-studio` v2) never suffers VersionError or snapshot bloat
 * - Sanitizes uploaded SVG markup before storing (strips scripts, foreignObject,
 *   event handler attributes, and dangerous URI protocols)
 * - Automatically bundles binary assets into `.flop` (portable data URLs) and
 *   Export ZIP archives (`assets/<slug>-<shortHash>.<ext>`)
 */

import type { AssetReference, FolioProject, ImageNode } from '../document/types';
import {
  INTERNAL_ASSET_URI_PREFIX,
  MissingExportAssetsError,
  evaluateProjectAssetPortabilityBudget,
  type MissingExportAssetInfo,
  type ProjectAssetBudgetReport,
} from './projectPortability';

export { MissingExportAssetsError, evaluateProjectAssetPortabilityBudget };
export type { MissingExportAssetInfo, ProjectAssetBudgetReport };

export const ASSET_DB_NAME = 'folio-studio-assets';
export const ASSET_DB_VERSION = 1;
export const ASSET_BLOB_STORE = 'blobs';
export const MAX_BINARY_ASSET_BYTES = 10 * 1024 * 1024; // 10 MB per image/font asset
export const MAX_VIDEO_ASSET_BYTES = 25 * 1024 * 1024; // 25 MB per video asset

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/svg+xml',
  'image/gif',
  'image/avif',
]);

export const ALLOWED_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/webm',
]);

export const ALLOWED_FONT_MIME_TYPES = new Set([
  'font/woff2',
  'font/woff',
  'font/ttf',
  'font/otf',
]);

const EXTENSION_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'font/woff2': 'woff2',
  'font/woff': 'woff',
  'font/ttf': 'ttf',
  'font/otf': 'otf',
};

export interface StoredAssetBlobRecord {
  readonly sha256: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly blob: Blob;
  readonly width?: number;
  readonly height?: number;
  readonly createdAt: string;
}

/** Bounded in-memory LRU cache mapping sha256 -> displayable URL and raw bytes. */
const MAX_MEMORY_ASSET_ENTRIES = 128;
const MAX_MEMORY_ASSET_BYTES = 64 * 1024 * 1024;
const INLINE_ASSET_BYTE_THRESHOLD = 16 * 1024;
const memoryUrlByHash = new Map<string, string>();
const memoryBytesByHash = new Map<string, { bytes: Uint8Array; mimeType: string }>();
let memoryCachedByteTotal = 0;
let assetCacheRevision = 0;
let assetCacheBatchDepth = 0;
let assetCacheBatchDirty = false;
const assetCacheListeners = new Set<() => void>();

function notifyAssetCacheUpdated(): void {
  if (assetCacheBatchDepth > 0) {
    assetCacheBatchDirty = true;
    return;
  }
  assetCacheRevision += 1;
  for (const listener of assetCacheListeners) {
    try {
      listener();
    } catch {
      // Keep cache notifications resilient to individual listener errors.
    }
  }
}

/** Monotonic counter incremented whenever in-memory hydrated asset URLs/bytes change. */
export function getAssetCacheRevision(): number {
  return assetCacheRevision;
}

/** Subscribes UI renderers (Canvas SVG, GPU tile cache, Live Preview) to async asset hydration updates. */
export function subscribeAssetCacheUpdates(listener: () => void): () => void {
  assetCacheListeners.add(listener);
  return () => {
    assetCacheListeners.delete(listener);
  };
}

function evictAssetMemoryCacheIfNeeded(): void {
  while (
    memoryBytesByHash.size > MAX_MEMORY_ASSET_ENTRIES ||
    memoryCachedByteTotal > MAX_MEMORY_ASSET_BYTES
  ) {
    const oldestKey = memoryBytesByHash.keys().next().value;
    if (oldestKey === undefined) break;
    const evictedBytes = memoryBytesByHash.get(oldestKey);
    if (evictedBytes) {
      memoryCachedByteTotal = Math.max(0, memoryCachedByteTotal - evictedBytes.bytes.byteLength);
      memoryBytesByHash.delete(oldestKey);
    }
    const evictedUrl = memoryUrlByHash.get(oldestKey);
    if (evictedUrl) {
      if (evictedUrl.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(evictedUrl);
      }
      memoryUrlByHash.delete(oldestKey);
    }
  }
}

/** Clears the in-memory LRU blob/URL cache and revokes any object URLs. */
export function clearAssetMemoryCache(): void {
  const hadEntries = memoryUrlByHash.size > 0 || memoryBytesByHash.size > 0;
  for (const url of memoryUrlByHash.values()) {
    if (url.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  }
  memoryUrlByHash.clear();
  memoryBytesByHash.clear();
  memoryCachedByteTotal = 0;
  if (hadEntries) {
    notifyAssetCacheUpdated();
  }
}

const DISALLOWED_ACTIVE_BLOB_MIMES = new Set([
  'text/html',
  'application/xhtml+xml',
  'text/javascript',
  'application/javascript',
  'text/ecmascript',
  'application/ecmascript',
  'text/xml',
  'application/xml',
]);

function normalizeSafeBlobMimeType(rawMimeType: string | undefined, fallback = 'application/octet-stream'): string {
  const base = (rawMimeType ?? '').trim().toLowerCase().split(';')[0].trim();
  if (!base || DISALLOWED_ACTIVE_BLOB_MIMES.has(base) || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(base)) {
    return fallback;
  }
  return base;
}

function setMemoryAssetCache(sha256: string, bytes: Uint8Array, mimeType: string): string {
  const safeMimeType = normalizeSafeBlobMimeType(mimeType);
  const existingBytes = memoryBytesByHash.get(sha256);
  if (existingBytes) {
    memoryCachedByteTotal = Math.max(0, memoryCachedByteTotal - existingBytes.bytes.byteLength);
    memoryBytesByHash.delete(sha256);
  }
  const existingUrl = memoryUrlByHash.get(sha256);
  if (existingUrl) {
    memoryUrlByHash.delete(sha256);
    memoryBytesByHash.set(sha256, { bytes, mimeType: safeMimeType });
    memoryCachedByteTotal += bytes.byteLength;
    memoryUrlByHash.set(sha256, existingUrl);
    evictAssetMemoryCacheIfNeeded();
    return existingUrl;
  }

  let displayUrl: string;
  if (
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    typeof Blob !== 'undefined' &&
    typeof window !== 'undefined'
  ) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    displayUrl = URL.createObjectURL(new Blob([copy.buffer], { type: safeMimeType }));
  } else {
    displayUrl = bytesToDataUrl(bytes, safeMimeType);
  }

  memoryBytesByHash.set(sha256, { bytes, mimeType: safeMimeType });
  memoryCachedByteTotal += bytes.byteLength;
  memoryUrlByHash.set(sha256, displayUrl);
  evictAssetMemoryCacheIfNeeded();
  notifyAssetCacheUpdated();
  return displayUrl;
}

/**
 * Pure deterministic SHA-256 implementation (FIPS 180-4) used as a reliable
 * fallback when `crypto.subtle` is unavailable (e.g. non-secure HTTP origins).
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256FallbackHex(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) & ~63);
  const padded = new Uint8Array(padLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  view.setUint32(padLen - 8, hi, false);
  view.setUint32(padLen - 4, lo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < padLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0; let b = h1; let c = h2; let d = h3;
    let e = h4; let f = h5; let g = h6; let h = h7;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((val) => val.toString(16).padStart(8, '0'))
    .join('');
}

export async function computeBytesSha256(bytes: Uint8Array): Promise<string> {
  if (globalThis.crypto?.subtle?.digest) {
    try {
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // Fallback below
    }
  }
  return sha256FallbackHex(bytes);
}

const DISALLOWED_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'meta',
  'link',
  'style',
  'animate',
  'animatetransform',
  'animatemotion',
  'set',
  'handler',
  'listener',
]);

const SVG_PRESENTATION_REFERENCE_ATTRIBUTES = new Set([
  'fill',
  'stroke',
  'filter',
  'mask',
  'clip-path',
  'marker-start',
  'marker-mid',
  'marker-end',
]);

function decodeBasicHtmlEntities(value: string): string {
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

function isSafeSvgHref(rawValue: string): boolean {
  const decoded = decodeBasicHtmlEntities(rawValue)
    .replace(/[\u0000-\u0020\u007f-\u009f]+/g, '')
    .toLowerCase();
  if (!decoded || decoded.startsWith('#')) return true;
  if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(decoded)) return true;
  return false;
}

function normalizeSvgCssValue(rawValue: string): string {
  return decodeBasicHtmlEntities(rawValue)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (_match, hex: string) => {
      const codePoint = parseInt(hex, 16);
      return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : '';
    })
    .replace(/\\([^\r\n])/g, '$1')
    .replace(/[\u0000-\u0020\u007f-\u009f]+/g, '')
    .toLowerCase();
}

function isSafeSvgStyleValue(rawStyle: string): boolean {
  const normalized = normalizeSvgCssValue(rawStyle);
  if (/(?:javascript|vbscript|https?|data|blob|file|ftp):|expression\s*\(|@import|behavior\s*:/i.test(normalized)) {
    return false;
  }
  if (/(?:^|[,(])\/\//i.test(normalized)) return false;

  const urlTokens = normalized.match(/url\(/gi) ?? [];
  const urlReferences = Array.from(normalized.matchAll(/url\(([^)]*)\)/gi));
  if (urlTokens.length !== urlReferences.length) return false;
  for (const match of urlReferences) {
    const rawReference = match[1].trim();
    const reference = /^(['"])(.*)\1$/.test(rawReference)
      ? rawReference.slice(1, -1)
      : rawReference;
    if (!reference.startsWith('#')) return false;
  }
  return true;
}

/**
 * Strictly sanitizes uploaded SVG markup so embedded scripts, foreignObject HTML,
 * SMIL animation attribute overrides, style injection, inline event handlers
 * (including slash-separated `<svg/onload=...>`), XML namespace-prefixed active tags,
 * and dangerous/entity-encoded URIs cannot execute.
 */
export function sanitizeSvgMarkup(rawSvg: string): string {
  if (typeof DOMParser !== 'undefined' && typeof XMLSerializer !== 'undefined') {
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(rawSvg, 'image/svg+xml');
      const parserError = doc.querySelector('parsererror');
      const root = doc.documentElement;
      if (!parserError && root && root.localName.toLowerCase() === 'svg') {
        const walk = (el: Element) => {
          const children = Array.from(el.children);
          for (const child of children) {
            if (DISALLOWED_SVG_TAGS.has(child.localName.toLowerCase())) {
              child.remove();
              continue;
            }
            walk(child);
          }
          for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            const localName = attr.localName.toLowerCase();
            if (name.startsWith('on') || localName.startsWith('on')) {
              el.removeAttribute(attr.name);
              continue;
            }
            if (localName === 'href' || localName === 'src' || name === 'xlink:href') {
              if (!isSafeSvgHref(attr.value)) {
                el.removeAttribute(attr.name);
              }
              continue;
            }
            if (localName === 'style' || SVG_PRESENTATION_REFERENCE_ATTRIBUTES.has(localName)) {
              if (!isSafeSvgStyleValue(attr.value)) {
                el.removeAttribute(attr.name);
              }
            }
          }
        };
        walk(root);
        return new XMLSerializer().serializeToString(root).trim();
      }
    } catch {
      // Fall through to hardened string sanitizer below
    }
  }

  const stripDisallowedSvgBlocks = (source: string): string => {
    const blockedTags = new Set([
      'script',
      'foreignobject',
      'iframe',
      'object',
      'embed',
      'applet',
      'meta',
      'link',
      'style',
      'animate',
      'animatetransform',
      'animatemotion',
      'set',
      'handler',
      'listener',
    ]);
    const lower = source.toLowerCase();
    const missingCloseTag = new Set<string>();
    const out: string[] = [];
    let cursor = 0;

    while (cursor < source.length) {
      const openIdx = source.indexOf('<', cursor);
      if (openIdx === -1) {
        out.push(source.slice(cursor));
        break;
      }

      // Check if `<` starts a disallowed opening or closing tag (including XML namespace prefixes)
      let nameStart = openIdx + 1;
      while (nameStart < source.length && /\s/.test(source[nameStart])) {
        nameStart += 1;
      }
      const isClosing = source[nameStart] === '/';
      if (isClosing) {
        nameStart += 1;
        while (nameStart < source.length && /\s/.test(source[nameStart])) {
          nameStart += 1;
        }
      }
      let nameEnd = nameStart;
      while (nameEnd < source.length && /[a-zA-Z0-9_.:-]/.test(source[nameEnd])) {
        nameEnd += 1;
      }
      const tagName = lower.slice(nameStart, nameEnd);
      const localTagName = tagName.includes(':') ? tagName.slice(tagName.lastIndexOf(':') + 1) : tagName;
      const boundaryChar = source[nameEnd] ?? '';
      const isTagBoundary =
        nameEnd > nameStart &&
        (boundaryChar === '' || /[\s/>]/.test(boundaryChar));

      if (!isTagBoundary || !blockedTags.has(localTagName)) {
        out.push(source.slice(cursor, openIdx + 1));
        cursor = openIdx + 1;
        continue;
      }

      out.push(source.slice(cursor, openIdx));

      // Scan to end of the opening/closing tag `>` respecting quoted attribute values
      let tagClose = nameEnd;
      let quote: '"' | "'" | null = null;
      while (tagClose < source.length) {
        const c = source[tagClose];
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '>') {
          break;
        }
        tagClose += 1;
      }
      if (tagClose >= source.length) {
        // Unterminated disallowed tag at EOF -> drop rest
        break;
      }

      const selfClosing = !isClosing && source[tagClose - 1] === '/';
      cursor = tagClose + 1;

      if (isClosing || selfClosing || missingCloseTag.has(tagName)) {
        continue;
      }

      // Skip inner body linearly until matching `</tagName ...>` if present
      const closeNeedle = `</${tagName}`;
      let searchPos = cursor;
      let matchedCloseEnd = -1;
      while (searchPos < lower.length) {
        const found = lower.indexOf(closeNeedle, searchPos);
        if (found === -1) {
          missingCloseTag.add(tagName);
          break;
        }
        const afterName = found + closeNeedle.length;
        const nextCh = lower[afterName] ?? '';
        if (nextCh === '>' || /\s/.test(nextCh)) {
          const gt = source.indexOf('>', afterName);
          if (gt !== -1) {
            matchedCloseEnd = gt + 1;
          }
          break;
        }
        searchPos = found + 1;
      }
      if (matchedCloseEnd !== -1) {
        cursor = matchedCloseEnd;
      }
    }

    return out.join('');
  };

  let clean = stripDisallowedSvgBlocks(rawSvg)
    // Strip inline on* event handlers separated by whitespace OR slash (`<svg/onload=...>`)
    .replace(/(?:[\s/]+)(?:[a-z_][a-z0-9_.-]*:)?on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s/>]+)/gi, '')
    // Neutralize dangerous href/xlink:href/src (quoted OR unquoted, including namespace prefixes and HTML entities)
    .replace(
      /(?:[\s/]+)((?:[a-z_][a-z0-9_.-]*:)?(?:href|src))\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/gi,
      (_match, attr: string, dq?: string, sq?: string, uq?: string) => {
        const val = dq ?? sq ?? uq ?? '';
        if (!isSafeSvgHref(val)) {
          return '';
        }
        return ` ${attr}="${val.replace(/"/g, '&quot;')}"`;
      },
    )
    // Strip dangerous URI / url() references from SVG presentation attributes.
    .replace(
      /(?:[\s/]+)((?:[a-z_][a-z0-9_.-]*:)?(?:fill|stroke|filter|mask|clip-path|marker-start|marker-mid|marker-end))\s*=\s*("[^"]*"|'[^']*'|[^\s/>]+)/gi,
      (full, _attribute: string, rawValue: string) => {
        const value = rawValue.startsWith('"') || rawValue.startsWith("'")
          ? rawValue.slice(1, -1)
          : rawValue;
        return isSafeSvgStyleValue(value) ? full : '';
      },
    )
    // Strip dangerous CSS expressions / external url() inside inline style attributes.
    .replace(
      /(?:[\s/]+)style\s*=\s*("[^"]*"|'[^']*'|[^\s/>]+)/gi,
      (full, rawValue: string) => {
        const value = rawValue.startsWith('"') || rawValue.startsWith("'")
          ? rawValue.slice(1, -1)
          : rawValue;
        return isSafeSvgStyleValue(value) ? full : '';
      },
    );
  clean = clean.trim();
  return clean;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function bytesToDataUrl(bytes: Uint8Array, mimeType: string): string {
  return `data:${mimeType};base64,${bytesToBase64(bytes)}`;
}

export function dataUrlToBytes(dataUrl: string): { bytes: Uint8Array; mimeType: string } | null {
  const match = /^data:([a-zA-Z0-9.+/-]+)(;base64)?,(.*)$/s.exec(dataUrl.trim());
  if (!match) return null;
  const mimeType = match[1].toLowerCase();
  const isBase64 = Boolean(match[2]);
  const payload = match[3];
  try {
    const bytes = isBase64
      ? base64ToBytes(payload)
      : new TextEncoder().encode(decodeURIComponent(payload));
    return { bytes, mimeType };
  } catch {
    return null;
  }
}

export function inferImageMimeType(fileName: string, providedMime?: string): string | null {
  const normalized = (providedMime ?? '').toLowerCase().trim();
  if (ALLOWED_IMAGE_MIME_TYPES.has(normalized)) return normalized;
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.avif')) return 'image/avif';
  return null;
}

const IMAGE_FILE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/webp': ['webp'],
  'image/svg+xml': ['svg'],
  'image/gif': ['gif'],
  'image/avif': ['avif'],
};

const FONT_FILE_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  'font/woff2': ['woff2'],
  'font/woff': ['woff'],
  'font/ttf': ['ttf'],
  'font/otf': ['otf'],
};

function canonicalAssetMimeType(rawMimeType: string): string {
  const mime = rawMimeType.trim().toLowerCase().split(';')[0].trim();
  if (mime === 'image/jpg') return 'image/jpeg';
  if (mime === 'application/font-woff2') return 'font/woff2';
  if (mime === 'application/font-woff') return 'font/woff';
  if (mime === 'font/sfnt' || mime === 'application/x-font-ttf' || mime === 'application/x-font-truetype' || mime === 'application/font-sfnt') return 'font/ttf';
  if (mime === 'application/x-font-opentype' || mime === 'application/vnd.ms-opentype') return 'font/otf';
  return mime;
}

function hasBytePrefix(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) return false;
  return prefix.every((value, index) => bytes[index] === value);
}

/**
 * Rejects spoofed image/font imports by matching the declared MIME, filename
 * extension, and payload signature before sanitization or persistence.
 */
export function assertAssetMagicBytes(bytes: Uint8Array, rawMimeType: string, fileName: string): void {
  const mimeType = canonicalAssetMimeType(rawMimeType);
  const extension = /\.([a-z0-9]+)$/i.exec(fileName.trim())?.[1]?.toLowerCase();
  const supportedExtensions = IMAGE_FILE_EXTENSIONS[mimeType] ?? FONT_FILE_EXTENSIONS[mimeType];
  if (!supportedExtensions) {
    throw new Error('Unsupported image/font MIME type: ' + rawMimeType + '.');
  }
  if (extension && !supportedExtensions.includes(extension)) {
    throw new Error('Asset extension does not match declared MIME type: ' + fileName + ' (' + rawMimeType + ').');
  }

  let valid = false;
  switch (mimeType) {
    case 'image/png':
      valid = hasBytePrefix(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      break;
    case 'image/jpeg':
      valid = hasBytePrefix(bytes, [0xff, 0xd8, 0xff]);
      break;
    case 'image/webp':
      valid = bytes.byteLength >= 12 &&
        hasBytePrefix(bytes, [0x52, 0x49, 0x46, 0x46]) &&
        bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
      break;
    case 'image/gif':
      valid = hasBytePrefix(bytes, [0x47, 0x49, 0x46, 0x38]) &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61;
      break;
    case 'image/avif':
      valid = bytes.byteLength >= 12 &&
        bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70 &&
        (new TextDecoder().decode(bytes.subarray(8, 12)) === 'avif' ||
          new TextDecoder().decode(bytes.subarray(8, 12)) === 'avis');
      break;
    case 'image/svg+xml': {
      try {
        let source = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '').trimStart();
        if (source.startsWith('<?xml')) {
          const declarationEnd = source.indexOf('?>');
          if (declarationEnd < 0) break;
          source = source.slice(declarationEnd + 2).trimStart();
        }
        while (source.startsWith('<!--')) {
          const commentEnd = source.indexOf('-->');
          if (commentEnd < 0) break;
          source = source.slice(commentEnd + 3).trimStart();
        }
        valid = /^<svg(?:\s|>)/i.test(source);
      } catch {
        valid = false;
      }
      break;
    }
    case 'font/woff':
      valid = hasBytePrefix(bytes, [0x77, 0x4f, 0x46, 0x46]);
      break;
    case 'font/woff2':
      valid = hasBytePrefix(bytes, [0x77, 0x4f, 0x46, 0x32]);
      break;
    case 'font/ttf':
      valid = hasBytePrefix(bytes, [0x00, 0x01, 0x00, 0x00]) ||
        hasBytePrefix(bytes, [0x74, 0x72, 0x75, 0x65]);
      break;
    case 'font/otf':
      valid = hasBytePrefix(bytes, [0x4f, 0x54, 0x54, 0x4f]);
      break;
  }
  if (!valid) {
    throw new Error('Asset magic bytes do not match declared MIME type: ' + rawMimeType + '.');
  }
}

function openAssetDatabase(): Promise<IDBDatabase | null> {
  if (!('indexedDB' in globalThis)) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(ASSET_DB_NAME, ASSET_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(ASSET_BLOB_STORE)) {
          db.createObjectStore(ASSET_BLOB_STORE, { keyPath: 'sha256' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Stores a binary asset blob in the deduplicated IndexedDB store (`folio-studio-assets`)
 * keyed by SHA-256 content hash. If the hash already exists, returns `{ deduplicated: true }`
 * without rewriting redundant bytes.
 */
export async function putDeduplicatedAssetBlob(input: {
  sha256: string;
  bytes: Uint8Array;
  mimeType: string;
  width?: number;
  height?: number;
}): Promise<{ deduplicated: boolean; persistedInIdb: boolean }> {
  const alreadyInMemory = memoryBytesByHash.has(input.sha256);
  setMemoryAssetCache(input.sha256, input.bytes, input.mimeType);

  const db = await openAssetDatabase();
  if (!db) {
    return { deduplicated: alreadyInMemory, persistedInIdb: false };
  }

  try {
    const existing = await new Promise<StoredAssetBlobRecord | null>((resolve) => {
      const tx = db.transaction(ASSET_BLOB_STORE, 'readonly');
      const req = tx.objectStore(ASSET_BLOB_STORE).get(input.sha256);
      req.onsuccess = () => resolve((req.result as StoredAssetBlobRecord | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
    if (existing) {
      return { deduplicated: true, persistedInIdb: true };
    }

    const blobCopy = new Uint8Array(input.bytes.byteLength);
    blobCopy.set(input.bytes);
    const record: StoredAssetBlobRecord = {
      sha256: input.sha256,
      mimeType: input.mimeType,
      byteLength: input.bytes.byteLength,
      blob: new Blob([blobCopy.buffer], { type: input.mimeType }),
      ...(input.width ? { width: input.width } : {}),
      ...(input.height ? { height: input.height } : {}),
      createdAt: new Date().toISOString(),
    };
    const saved = await new Promise<boolean>((resolve) => {
      const tx = db.transaction(ASSET_BLOB_STORE, 'readwrite');
      tx.objectStore(ASSET_BLOB_STORE).put(record);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
    return { deduplicated: false, persistedInIdb: saved };
  } finally {
    db.close();
  }
}

export async function getAssetBlobRecord(sha256: string): Promise<StoredAssetBlobRecord | null> {
  const db = await openAssetDatabase();
  if (!db) return null;
  try {
    return await new Promise<StoredAssetBlobRecord | null>((resolve) => {
      const tx = db.transaction(ASSET_BLOB_STORE, 'readonly');
      const req = tx.objectStore(ASSET_BLOB_STORE).get(sha256);
      req.onsuccess = () => resolve((req.result as StoredAssetBlobRecord | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  } finally {
    db.close();
  }
}

export async function getAssetBytesByHash(sha256: string): Promise<{ bytes: Uint8Array; mimeType: string } | null> {
  const cached = memoryBytesByHash.get(sha256);
  if (cached) return cached;
  const record = await getAssetBlobRecord(sha256);
  if (!record) return null;
  const buffer = await record.blob.arrayBuffer();
  const entry = { bytes: new Uint8Array(buffer), mimeType: record.mimeType };
  setMemoryAssetCache(sha256, entry.bytes, entry.mimeType);
  return entry;
}

const SAFE_INLINE_IMAGE_DATA_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/svg+xml',
]);
const SAFE_DISPLAY_BLOB_URL_PATTERN = /^blob:(?:https?:\/\/[a-zA-Z0-9.:\[\]-]+|null)\/[a-zA-Z0-9._-]+$/i;

function sanitizeSvgBytesIfNeeded(bytes: Uint8Array, mimeType: string): Uint8Array | null {
  if (mimeType.trim().toLowerCase() !== 'image/svg+xml') {
    return bytes;
  }
  const sanitized = sanitizeSvgMarkup(new TextDecoder().decode(bytes));
  if (!/<svg\b/i.test(sanitized)) return null;
  return new TextEncoder().encode(sanitized);
}

function resolveSafeInlineAssetDataUrl(
  src: string,
  kind: AssetReference['kind'],
  declaredMime?: string,
): string | null {
  if (!/^data:/i.test(src)) return null;
  const decoded = dataUrlToBytes(src);
  if (!decoded) return null;
  const dataMime = decoded.mimeType.trim().toLowerCase();
  const normalizedDeclared = (declaredMime ?? '').trim().toLowerCase();

  if (kind === 'font') {
    if (
      /^data:(?:font\/(?:woff2|woff|ttf|otf|sfnt)|application\/(?:font-woff2|font-woff|x-font-ttf|x-font-truetype|x-font-opentype|vnd\.ms-opentype|font-sfnt|octet-stream));base64,/i.test(
        src,
      )
    ) {
      return src;
    }
    return null;
  }

  if (kind === 'video') {
    return ALLOWED_VIDEO_MIME_TYPES.has(dataMime) ? src : null;
  }

  if (!SAFE_INLINE_IMAGE_DATA_MIMES.has(dataMime)) {
    return null;
  }
  if (dataMime === 'image/svg+xml' || normalizedDeclared === 'image/svg+xml') {
    if (dataMime !== 'image/svg+xml') return null;
    const safeBytes = sanitizeSvgBytesIfNeeded(decoded.bytes, 'image/svg+xml');
    if (!safeBytes) return null;
    return bytesToDataUrl(safeBytes, 'image/svg+xml');
  }
  return src;
}

/** Synchronously resolves an AssetReference into a safe displayable URL for in-tab Canvas/Preview rendering. */
export function resolveAssetDisplayUrl(asset: AssetReference | undefined): string | null {
  if (!asset) return null;
  if (asset.sha256) {
    const cached = memoryUrlByHash.get(asset.sha256);
    if (cached) return cached;
  }
  const src = asset.source.trim();
  if (/^data:/i.test(src)) {
    return resolveSafeInlineAssetDataUrl(src, asset.kind, asset.mimeType);
  }
  if (
    SAFE_DISPLAY_BLOB_URL_PATTERN.test(src) ||
    src.startsWith('https://') ||
    src.startsWith('http://')
  ) {
    return src;
  }
  if (src.startsWith(INTERNAL_ASSET_URI_PREFIX)) {
    const hash = src.slice(INTERNAL_ASSET_URI_PREFIX.length).trim();
    return hash ? (memoryUrlByHash.get(hash) ?? null) : null;
  }
  return null;
}

/**
 * Synchronously resolves an AssetReference into a self-contained portable URL (`data:` or `https:`)
 * for standalone exports (SVG, PNG rasterization, standalone HTML). Never returns ephemeral `blob:` URLs.
 */
export function resolvePortableAssetUrl(asset: AssetReference | undefined): string | null {
  if (!asset) return null;
  const src = asset.source.trim();
  if (/^data:/i.test(src)) {
    return resolveSafeInlineAssetDataUrl(src, asset.kind, asset.mimeType);
  }
  if (src.startsWith('https://') || src.startsWith('http://')) {
    return src;
  }
  const hash = (
    asset.sha256 ??
    (src.startsWith(INTERNAL_ASSET_URI_PREFIX) ? src.slice(INTERNAL_ASSET_URI_PREFIX.length) : '')
  ).trim();
  if (hash) {
    const cached = memoryBytesByHash.get(hash);
    if (cached) {
      const safeMime = normalizeSafeBlobMimeType(asset.mimeType || cached.mimeType);
      const safeBytes = sanitizeSvgBytesIfNeeded(cached.bytes, safeMime);
      if (!safeBytes) return null;
      return bytesToDataUrl(safeBytes, safeMime);
    }
  }
  return null;
}

function probeImageDimensionsInBrowser(dataUrl: string): Promise<{ width: number; height: number } | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      resolve(w > 0 && h > 0 ? { width: w, height: h } : null);
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function parseSvgIntrinsicDimensions(svgText: string): { width: number; height: number } | null {
  const vbMatch = /viewBox\s*=\s*["']\s*[-0-9.]+\s+[-0-9.]+\s+([0-9.]+)\s+([0-9.]+)\s*["']/i.exec(svgText);
  if (vbMatch) {
    const w = Number(vbMatch[1]);
    const h = Number(vbMatch[2]);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      return { width: Math.round(w), height: Math.round(h) };
    }
  }
  const wMatch = /\bwidth\s*=\s*["']\s*([0-9.]+)(?:px)?\s*["']/i.exec(svgText);
  const hMatch = /\bheight\s*=\s*["']\s*([0-9.]+)(?:px)?\s*["']/i.exec(svgText);
  if (wMatch && hMatch) {
    const w = Number(wMatch[1]);
    const h = Number(hMatch[1]);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      return { width: Math.round(w), height: Math.round(h) };
    }
  }
  return null;
}

export interface IngestedImageResult {
  readonly asset: AssetReference;
  readonly deduplicated: boolean;
  readonly existingAssetId?: string;
  readonly budgetReport: ProjectAssetBudgetReport;
  readonly portabilityWarning?: string;
}

/**
 * Validates, sanitizes (for SVG), SHA-256 hashes, deduplicates, and stores raw
 * image bytes into IndexedDB + memory cache, returning a valid `AssetReference`
 * along with cumulative `.flop` export portability budget feedback.
 */
export async function ingestImageBytes(
  input: {
    name: string;
    mimeType: string;
    bytes: Uint8Array;
    width?: number;
    height?: number;
  },
  existingAssets: readonly AssetReference[] = [],
): Promise<IngestedImageResult> {
  const mimeType = inferImageMimeType(input.name, input.mimeType);
  if (!mimeType) {
    throw new Error('Unsupported image format. Please use PNG, JPG, WebP, or SVG.');
  }
  if (input.bytes.byteLength === 0) {
    throw new Error('The image file is empty.');
  }
  if (input.bytes.byteLength > MAX_BINARY_ASSET_BYTES) {
    throw new Error(`Image exceeds the ${Math.round(MAX_BINARY_ASSET_BYTES / (1024 * 1024))} MB per-asset safety limit.`);
  }
  assertAssetMagicBytes(input.bytes, mimeType, input.name);

  let finalBytes = input.bytes;
  let detectedSize: { width: number; height: number } | null =
    input.width && input.height ? { width: input.width, height: input.height } : null;

  if (mimeType === 'image/svg+xml') {
    const rawText = new TextDecoder().decode(input.bytes);
    const sanitized = sanitizeSvgMarkup(rawText);
    if (!/<svg\b/i.test(sanitized)) {
      throw new Error('The uploaded SVG file does not contain a valid <svg> root element.');
    }
    finalBytes = new TextEncoder().encode(sanitized);
    detectedSize ??= parseSvgIntrinsicDimensions(sanitized);
  }

  const sha256 = await computeBytesSha256(finalBytes);
  const dataUrl = bytesToDataUrl(finalBytes, mimeType);
  if (!detectedSize) {
    detectedSize = await probeImageDimensionsInBrowser(dataUrl);
  }

  const stored = await putDeduplicatedAssetBlob({
    sha256,
    bytes: finalBytes,
    mimeType,
    width: detectedSize?.width,
    height: detectedSize?.height,
  });

  // Deduplicate against project.assets by SHA-256 content hash
  const existing = existingAssets.find((item) => item.kind === 'image' && item.sha256 === sha256);
  if (existing) {
    const budgetReport = evaluateProjectAssetPortabilityBudget(existingAssets);
    return {
      asset: existing,
      deduplicated: true,
      existingAssetId: existing.id,
      budgetReport,
      ...(budgetReport.warningMessage ? { portabilityWarning: budgetReport.warningMessage } : {}),
    };
  }

  // When persisted in IndexedDB blob store and above the small-inline threshold,
  // reference by content-addressed URI to prevent multi-MB base64 duplication in autosaves.
  // Export pipelines materialize `folio-asset://` into portable data URLs automatically.
  const persistedSource =
    stored.persistedInIdb && finalBytes.byteLength > INLINE_ASSET_BYTE_THRESHOLD
      ? `${INTERNAL_ASSET_URI_PREFIX}${sha256}`
      : dataUrl;

  const asset: AssetReference = {
    id: `asset-${sha256.slice(0, 12)}`,
    name: input.name.trim() || `image.${EXTENSION_BY_MIME[mimeType] ?? 'png'}`,
    kind: 'image',
    mimeType,
    source: persistedSource,
    sha256,
    byteLength: finalBytes.byteLength,
    ...(detectedSize ? { width: detectedSize.width, height: detectedSize.height } : {}),
    createdAt: new Date().toISOString(),
  };

  const budgetReport = evaluateProjectAssetPortabilityBudget([...existingAssets, asset]);
  return {
    asset,
    deduplicated: false,
    budgetReport,
    ...(budgetReport.warningMessage ? { portabilityWarning: budgetReport.warningMessage } : {}),
  };
}

export async function ingestImageFile(
  file: File,
  existingAssets: readonly AssetReference[] = [],
): Promise<IngestedImageResult> {
  if (file.size > MAX_BINARY_ASSET_BYTES) {
    throw new Error(`Image "${file.name}" exceeds the ${Math.round(MAX_BINARY_ASSET_BYTES / (1024 * 1024))} MB per-asset limit.`);
  }
  const buffer = await file.arrayBuffer();
  return ingestImageBytes(
    {
      name: file.name,
      mimeType: file.type,
      bytes: new Uint8Array(buffer),
    },
    existingAssets,
  );
}

export interface IngestedVideoResult {
  readonly asset: AssetReference;
  readonly deduplicated: boolean;
  readonly existingAssetId?: string;
  readonly budgetReport: ProjectAssetBudgetReport;
  readonly portabilityWarning?: string;
}

export function inferVideoMimeType(fileName: string, rawMimeType: string): string | null {
  const lowerMime = rawMimeType.trim().toLowerCase().split(';')[0].trim();
  if (ALLOWED_VIDEO_MIME_TYPES.has(lowerMime)) return lowerMime;
  const lowerName = fileName.trim().toLowerCase();
  if (lowerName.endsWith('.mp4') || lowerName.endsWith('.m4v')) return 'video/mp4';
  if (lowerName.endsWith('.webm')) return 'video/webm';
  return null;
}

function looksLikeTextMarkupPrefix(bytes: Uint8Array): boolean {
  const sampleLen = Math.min(bytes.byteLength, 256);
  const head = new TextDecoder().decode(bytes.subarray(0, sampleLen)).trimStart().toLowerCase();
  return (
    head.startsWith('<!doctype') ||
    head.startsWith('<html') ||
    head.startsWith('<script') ||
    head.startsWith('<svg') ||
    head.startsWith('<?xml')
  );
}

function probeVideoMetadataInBrowser(
  url: string,
): Promise<{ width?: number; height?: number; durationSec?: number } | null> {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const video = document.createElement('video');
    let settled = false;
    const finish = (result: { width?: number; height?: number; durationSec?: number } | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), 2500);
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    video.onloadedmetadata = () => {
      const width = video.videoWidth > 0 ? Math.round(video.videoWidth) : undefined;
      const height = video.videoHeight > 0 ? Math.round(video.videoHeight) : undefined;
      const durationSec =
        Number.isFinite(video.duration) && video.duration > 0
          ? Math.round(video.duration * 100) / 100
          : undefined;
      finish(width || height || durationSec ? { width, height, durationSec } : null);
    };
    video.onerror = () => finish(null);
    video.src = url;
  });
}

/**
 * Validates, SHA-256 hashes, deduplicates, and stores raw MP4/WebM video bytes
 * into IndexedDB + memory cache, returning a valid `AssetReference` (`kind: 'video'`).
 */
export async function ingestVideoBytes(
  input: {
    name: string;
    mimeType: string;
    bytes: Uint8Array;
    width?: number;
    height?: number;
    durationSec?: number;
  },
  existingAssets: readonly AssetReference[] = [],
): Promise<IngestedVideoResult> {
  const mimeType = inferVideoMimeType(input.name, input.mimeType);
  if (!mimeType) {
    throw new Error('Unsupported video format. Please use MP4 or WebM.');
  }
  if (input.bytes.byteLength === 0) {
    throw new Error('The video file is empty.');
  }
  if (input.bytes.byteLength > MAX_VIDEO_ASSET_BYTES) {
    throw new Error(
      `Video exceeds the ${Math.round(MAX_VIDEO_ASSET_BYTES / (1024 * 1024))} MB per-asset safety limit.`,
    );
  }
  if (looksLikeTextMarkupPrefix(input.bytes)) {
    throw new Error('The uploaded file does not appear to be valid binary video data.');
  }

  const sha256 = await computeBytesSha256(input.bytes);
  const stored = await putDeduplicatedAssetBlob({
    sha256,
    bytes: input.bytes,
    mimeType,
    width: input.width,
    height: input.height,
  });

  const existing = existingAssets.find((item) => item.kind === 'video' && item.sha256 === sha256);
  if (existing) {
    const budgetReport = evaluateProjectAssetPortabilityBudget(existingAssets);
    return {
      asset: existing,
      deduplicated: true,
      existingAssetId: existing.id,
      budgetReport,
      ...(budgetReport.warningMessage ? { portabilityWarning: budgetReport.warningMessage } : {}),
    };
  }

  const cachedDisplayUrl = memoryUrlByHash.get(sha256);
  const probed =
    input.width && input.height && input.durationSec !== undefined
      ? { width: input.width, height: input.height, durationSec: input.durationSec }
      : cachedDisplayUrl
        ? await probeVideoMetadataInBrowser(cachedDisplayUrl)
        : null;

  const width = input.width ?? probed?.width;
  const height = input.height ?? probed?.height;
  const durationSec = input.durationSec ?? probed?.durationSec;

  const persistedSource =
    stored.persistedInIdb && input.bytes.byteLength > INLINE_ASSET_BYTE_THRESHOLD
      ? `${INTERNAL_ASSET_URI_PREFIX}${sha256}`
      : bytesToDataUrl(input.bytes, mimeType);

  const asset: AssetReference = {
    id: `asset-vid-${sha256.slice(0, 12)}`,
    name: input.name.trim() || `video.${EXTENSION_BY_MIME[mimeType] ?? 'mp4'}`,
    kind: 'video',
    mimeType,
    source: persistedSource,
    sha256,
    byteLength: input.bytes.byteLength,
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    createdAt: new Date().toISOString(),
  };

  const budgetReport = evaluateProjectAssetPortabilityBudget([...existingAssets, asset]);
  return {
    asset,
    deduplicated: false,
    budgetReport,
    ...(budgetReport.warningMessage ? { portabilityWarning: budgetReport.warningMessage } : {}),
  };
}

export async function ingestVideoFile(
  file: File,
  existingAssets: readonly AssetReference[] = [],
): Promise<IngestedVideoResult> {
  if (file.size > MAX_VIDEO_ASSET_BYTES) {
    throw new Error(
      `Video "${file.name}" exceeds the ${Math.round(MAX_VIDEO_ASSET_BYTES / (1024 * 1024))} MB per-asset limit.`,
    );
  }
  const buffer = await file.arrayBuffer();
  return ingestVideoBytes(
    {
      name: file.name,
      mimeType: file.type,
      bytes: new Uint8Array(buffer),
    },
    existingAssets,
  );
}

export interface IngestedFontResult {
  readonly asset: AssetReference;
  readonly familyName: string;
  readonly deduplicated: boolean;
  readonly existingAssetId?: string;
  readonly budgetReport: ProjectAssetBudgetReport;
  readonly portabilityWarning?: string;
}

export function inferFontMimeType(fileName: string, rawMimeType: string): string | null {
  const lowerMime = rawMimeType.trim().toLowerCase().split(';')[0].trim();
  if (lowerMime === 'font/woff2' || lowerMime === 'application/font-woff2') return 'font/woff2';
  if (lowerMime === 'font/woff' || lowerMime === 'application/font-woff') return 'font/woff';
  if (
    lowerMime === 'font/otf' ||
    lowerMime === 'application/x-font-opentype' ||
    lowerMime === 'application/vnd.ms-opentype'
  ) {
    return 'font/otf';
  }
  if (
    lowerMime === 'font/ttf' ||
    lowerMime === 'font/sfnt' ||
    lowerMime === 'application/x-font-ttf' ||
    lowerMime === 'application/x-font-truetype' ||
    lowerMime === 'application/font-sfnt'
  ) {
    return 'font/ttf';
  }
  const lowerName = fileName.trim().toLowerCase();
  if (lowerName.endsWith('.woff2')) return 'font/woff2';
  if (lowerName.endsWith('.woff')) return 'font/woff';
  if (lowerName.endsWith('.otf')) return 'font/otf';
  if (lowerName.endsWith('.ttf')) return 'font/ttf';
  return null;
}

function sanitizeImportedFontBaseName(fileName: string): string {
  const withoutExt = fileName.replace(/\.(woff2?|ttf|otf)$/i, '');
  const clean = withoutExt
    .replace(/[_]+/g, ' ')
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[^a-zA-Z0-9]+/, '')
    .slice(0, 60)
    .trim();
  return clean || 'Custom Font';
}

function containsDisallowedMarkupPrefix(bytes: Uint8Array): boolean {
  const prefix = new TextDecoder().decode(bytes.subarray(0, 64)).trim().toLowerCase();
  return (
    prefix.startsWith('<!doctype') ||
    prefix.startsWith('<html') ||
    prefix.startsWith('<script') ||
    prefix.startsWith('<svg') ||
    prefix.startsWith('<?xml')
  );
}

/**
 * Validates, SHA-256 hashes, deduplicates, and stores custom font bytes
 * (.woff2, .woff, .ttf, .otf) into IndexedDB + memory cache as an `AssetReference`
 * (`kind: 'font'`).
 */
export async function ingestFontBytes(
  input: {
    name: string;
    mimeType: string;
    bytes: Uint8Array;
  },
  existingAssets: readonly AssetReference[] = [],
): Promise<IngestedFontResult> {
  const mimeType = inferFontMimeType(input.name, input.mimeType);
  if (!mimeType) {
    throw new Error('Unsupported font format. Please upload a .woff2, .woff, .ttf, or .otf file.');
  }
  if (input.bytes.byteLength === 0) {
    throw new Error('The font file is empty.');
  }
  if (input.bytes.byteLength > MAX_BINARY_ASSET_BYTES) {
    throw new Error(
      `Font exceeds the ${Math.round(MAX_BINARY_ASSET_BYTES / (1024 * 1024))} MB per-asset safety limit.`,
    );
  }
  assertAssetMagicBytes(input.bytes, mimeType, input.name);
  if (containsDisallowedMarkupPrefix(input.bytes)) {
    throw new Error('Invalid font binary payload.');
  }

  const sha256 = await computeBytesSha256(input.bytes);
  const dataUrl = bytesToDataUrl(input.bytes, mimeType);
  const stored = await putDeduplicatedAssetBlob({
    sha256,
    bytes: input.bytes,
    mimeType,
  });

  const existing = existingAssets.find((item) => item.kind === 'font' && item.sha256 === sha256);
  if (existing) {
    const budgetReport = evaluateProjectAssetPortabilityBudget(existingAssets);
    return {
      asset: existing,
      familyName: sanitizeImportedFontBaseName(existing.name),
      deduplicated: true,
      existingAssetId: existing.id,
      budgetReport,
      ...(budgetReport.warningMessage ? { portabilityWarning: budgetReport.warningMessage } : {}),
    };
  }

  const familyName = sanitizeImportedFontBaseName(input.name);
  const ext = EXTENSION_BY_MIME[mimeType] ?? 'woff2';
  const persistedSource =
    stored.persistedInIdb && input.bytes.byteLength > INLINE_ASSET_BYTE_THRESHOLD
      ? `${INTERNAL_ASSET_URI_PREFIX}${sha256}`
      : dataUrl;

  const asset: AssetReference = {
    id: `font-${sha256.slice(0, 12)}`,
    name: `${familyName}.${ext}`,
    kind: 'font',
    mimeType,
    source: persistedSource,
    sha256,
    byteLength: input.bytes.byteLength,
    createdAt: new Date().toISOString(),
  };

  const budgetReport = evaluateProjectAssetPortabilityBudget([...existingAssets, asset]);
  return {
    asset,
    familyName,
    deduplicated: false,
    budgetReport,
    ...(budgetReport.warningMessage ? { portabilityWarning: budgetReport.warningMessage } : {}),
  };
}

export async function ingestFontFile(
  file: File,
  existingAssets: readonly AssetReference[] = [],
): Promise<IngestedFontResult> {
  if (file.size > MAX_BINARY_ASSET_BYTES) {
    throw new Error(
      `Font "${file.name}" exceeds the ${Math.round(MAX_BINARY_ASSET_BYTES / (1024 * 1024))} MB per-asset limit.`,
    );
  }
  const buffer = await file.arrayBuffer();
  return ingestFontBytes(
    {
      name: file.name,
      mimeType: file.type,
      bytes: new Uint8Array(buffer),
    },
    existingAssets,
  );
}

/** Creates an ImageNode neatly fitted within maxDimension (or exact bounds when specified) while preserving aspect ratio. */
export function createImageNodeFromAsset(
  asset: AssetReference,
  options: {
    x: number;
    y: number;
    width?: number;
    height?: number;
    fit?: ImageNode['style']['fit'];
    parentId?: string;
    preserveExactGeometry?: boolean;
    maxDimension?: number;
    id?: string;
    name?: string;
  },
): ImageNode {
  const natW = Math.max(1, asset.width ?? 360);
  const natH = Math.max(1, asset.height ?? 240);
  const hasExplicitDimensions =
    typeof options.width === 'number' &&
    Number.isFinite(options.width) &&
    options.width > 0 &&
    typeof options.height === 'number' &&
    Number.isFinite(options.height) &&
    options.height > 0;
  let width: number;
  let height: number;
  if (hasExplicitDimensions) {
    width = options.preserveExactGeometry
      ? Math.max(1, Math.round(options.width! * 100) / 100)
      : Math.max(1, Math.round(options.width!));
    height = options.preserveExactGeometry
      ? Math.max(1, Math.round(options.height! * 100) / 100)
      : Math.max(1, Math.round(options.height!));
  } else {
    const maxDim = options.maxDimension ?? 480;
    const scale = Math.min(1, maxDim / Math.max(natW, natH));
    width = Math.max(24, Math.round(natW * scale));
    height = Math.max(24, Math.round(natH * scale));
  }
  const baseName = (options.name ?? asset.name).replace(/\.[^.]+$/, '').trim() || 'Image';

  return {
    id: options.id ?? (globalThis.crypto?.randomUUID?.() ?? `image-${Date.now()}`),
    type: 'image',
    name: baseName,
    ...(options.parentId ? { parentId: options.parentId } : {}),
    assetId: asset.id,
    alt: baseName,
    naturalWidth: natW,
    naturalHeight: natH,
    x: options.preserveExactGeometry ? Math.round(options.x * 100) / 100 : Math.round(options.x),
    y: options.preserveExactGeometry ? Math.round(options.y * 100) / 100 : Math.round(options.y),
    width,
    height,
    rotation: 0,
    opacity: 1,
    visible: true,
    locked: false,
    onCanvas: true,
    style: {
      fit: options.fit ?? 'cover',
      radius: 0,
      stroke: 'none',
      strokeWidth: 0,
    },
  };
}

/** Deterministic relative bundle path for an asset in Export ZIP (`assets/<slug>-<hash>.<ext>`). */
export function getAssetBundlePath(asset: AssetReference): string {
  const ext = EXTENSION_BY_MIME[asset.mimeType.toLowerCase()] ?? 'bin';
  const base = asset.name
    .replace(/\.[^.]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || 'asset';
  const suffix = (asset.sha256 ?? asset.id).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || '0000';
  return `assets/${base}-${suffix}.${ext}`;
}

/** Extracts raw binary bytes from an AssetReference (inline data URL or in-memory hash cache), sanitizing SVGs. */
export function extractAssetBinaryBytesSync(asset: AssetReference): Uint8Array | null {
  const src = asset.source.trim();
  const declaredMime = (asset.mimeType ?? '').trim().toLowerCase();
  const hash = (
    asset.sha256 ??
    (src.startsWith(INTERNAL_ASSET_URI_PREFIX) ? src.slice(INTERNAL_ASSET_URI_PREFIX.length) : '')
  ).trim();
  if (hash) {
    const cached = memoryBytesByHash.get(hash);
    if (cached) {
      const effectiveMime = declaredMime || cached.mimeType;
      return sanitizeSvgBytesIfNeeded(cached.bytes, effectiveMime);
    }
  }
  const decoded = dataUrlToBytes(src);
  if (!decoded) return null;
  const effectiveMime = declaredMime === 'image/svg+xml' || decoded.mimeType === 'image/svg+xml'
    ? 'image/svg+xml'
    : (declaredMime || decoded.mimeType);
  return sanitizeSvgBytesIfNeeded(decoded.bytes, effectiveMime);
}

/**
 * Hydrates embedded `data:` assets and `folio-asset://<sha256>` references from a loaded
 * project into the deduplicated IndexedDB blob store & memory cache, then emits one batched
 * cache update notification so Canvas, GPU tiles, and Live Preview repaint immediately.
 */
export async function hydrateProjectAssetsToStore(project: FolioProject): Promise<void> {
  if (project.assets.length === 0) return;
  assetCacheBatchDepth += 1;
  try {
    for (const asset of project.assets) {
      const src = asset.source.trim();
      if (src.startsWith('data:')) {
        const decoded = dataUrlToBytes(src);
        if (!decoded) continue;
        const declaredMime = (asset.mimeType || '').trim().toLowerCase().split(';')[0].trim();
        const decodedMime = (decoded.mimeType || '').trim().toLowerCase().split(';')[0].trim();
        if (DISALLOWED_ACTIVE_BLOB_MIMES.has(declaredMime) || DISALLOWED_ACTIVE_BLOB_MIMES.has(decodedMime)) {
          continue;
        }
        const effectiveMime = normalizeSafeBlobMimeType(declaredMime || decodedMime);
        let safeBytes = decoded.bytes;
        if (effectiveMime === 'image/svg+xml' || decodedMime === 'image/svg+xml') {
          const sanitized = sanitizeSvgMarkup(new TextDecoder().decode(decoded.bytes));
          if (!/<svg\b/i.test(sanitized)) continue;
          safeBytes = new TextEncoder().encode(sanitized);
        }
        const sha256 = asset.sha256 ?? (await computeBytesSha256(safeBytes));
        await putDeduplicatedAssetBlob({
          sha256,
          bytes: safeBytes,
          mimeType: effectiveMime,
          width: asset.width,
          height: asset.height,
        });
      } else {
        const hash = (
          asset.sha256 ??
          (src.startsWith(INTERNAL_ASSET_URI_PREFIX) ? src.slice(INTERNAL_ASSET_URI_PREFIX.length) : '')
        ).trim();
        if (hash) {
          await getAssetBytesByHash(hash);
        }
      }
    }
  } finally {
    assetCacheBatchDepth = Math.max(0, assetCacheBatchDepth - 1);
    if (assetCacheBatchDepth === 0 && assetCacheBatchDirty) {
      assetCacheBatchDirty = false;
      notifyAssetCacheUpdated();
    }
  }
}

/**
 * Ensures every internal `AssetReference` in a `.flop` export snapshot carries a
 * portable self-contained `data:` URL (hydrating any `folio-asset://<sha256>` or
 * ephemeral `blob:` reference from IndexedDB / memory cache).
 *
 * Fail-closed by default: if any internal asset blob cannot be resolved, throws
 * a structured `MissingExportAssetsError` listing every missing asset so broken
 * `folio-asset://` references never leak silently into exported `.flop` files.
 */
export async function materializeProjectAssetsForExport(project: FolioProject): Promise<FolioProject> {
  if (project.assets.length === 0) return project;
  let changed = false;
  const nextAssets: AssetReference[] = [];
  const missingAssets: MissingExportAssetInfo[] = [];

  for (const asset of project.assets) {
    const trimmedSource = asset.source.trim();
    const isInternalUri = trimmedSource.startsWith(INTERNAL_ASSET_URI_PREFIX);
    const isEphemeralBlobUri = trimmedSource.startsWith('blob:');
    const needsMaterialization =
      isInternalUri || isEphemeralBlobUri || (!trimmedSource.startsWith('data:') && Boolean(asset.sha256));

    if (needsMaterialization) {
      const hash = (
        asset.sha256 ??
        (isInternalUri ? trimmedSource.slice(INTERNAL_ASSET_URI_PREFIX.length) : '')
      ).trim();
      const entry = hash ? await getAssetBytesByHash(hash) : null;
      if (entry) {
        const safeMime = normalizeSafeBlobMimeType(asset.mimeType || entry.mimeType);
        let exportBytes = entry.bytes;
        if (safeMime === 'image/svg+xml') {
          const sanitized = sanitizeSvgMarkup(new TextDecoder().decode(entry.bytes));
          exportBytes = new TextEncoder().encode(sanitized);
        }
        changed = true;
        nextAssets.push({
          ...asset,
          sha256: hash,
          mimeType: safeMime,
          byteLength: exportBytes.byteLength,
          source: bytesToDataUrl(exportBytes, safeMime),
        });
        continue;
      }

      if (isInternalUri || isEphemeralBlobUri) {
        missingAssets.push({
          id: asset.id,
          name: asset.name,
          sha256: hash || null,
          source: asset.source,
          kind: asset.kind,
        });
        continue;
      }
    }

    if (/^data:/i.test(trimmedSource)) {
      const decoded = dataUrlToBytes(trimmedSource);
      const declaredMime = (asset.mimeType || '').trim().toLowerCase();
      if (decoded && (declaredMime === 'image/svg+xml' || decoded.mimeType === 'image/svg+xml')) {
        const safeBytes = sanitizeSvgBytesIfNeeded(decoded.bytes, 'image/svg+xml');
        if (safeBytes) {
          const sanitizedUrl = bytesToDataUrl(safeBytes, 'image/svg+xml');
          if (sanitizedUrl !== asset.source) {
            changed = true;
            nextAssets.push({
              ...asset,
              mimeType: 'image/svg+xml',
              byteLength: safeBytes.byteLength,
              source: sanitizedUrl,
            });
            continue;
          }
        }
      }
    }

    nextAssets.push(asset);
  }

  if (missingAssets.length > 0) {
    throw new MissingExportAssetsError(missingAssets);
  }

  return changed ? { ...project, assets: nextAssets } : project;
}
