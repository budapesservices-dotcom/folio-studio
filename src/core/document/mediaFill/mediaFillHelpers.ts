import type { AssetReference, DesignNode, FillPaint } from '../types';
import type {
  ComputedMediaImageRect,
  ImageFillPaint,
  MediaFillFitMode,
  MediaFillPaint,
  VideoFillPaint,
} from './types';

const VALID_MEDIA_FIT_MODES = new Set<MediaFillFitMode>(['cover', 'contain', 'fill']);
const MAX_MEDIA_URL_LENGTH = 2048;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function roundNum(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Validates external URLs for Image/Video fills.
 * Only permits well-formed `https://` or `http://` URLs with no whitespace or control characters.
 * Rejects `javascript:`, `vbscript:`, `data:`, `file:`, protocol-relative `//`, etc.
 */
export function isSafeMediaFillUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_MEDIA_URL_LENGTH) return false;
  if (/[\u0000-\u0020\u007F"'<>`\\]/.test(trimmed)) return false;
  if (trimmed.startsWith('//')) return false;
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function isMediaFillFitMode(value: unknown): value is MediaFillFitMode {
  return typeof value === 'string' && VALID_MEDIA_FIT_MODES.has(value as MediaFillFitMode);
}

function isValidOptionalAssetId(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && value.trim().length > 0 && value.length <= 256);
}

function isValidOptionalMediaUrl(value: unknown): boolean {
  return value === undefined || value === '' || isSafeMediaFillUrl(value);
}

function isValidOptionalFocalPercent(value: unknown): boolean {
  return value === undefined || (isFiniteNumber(value) && value >= 0 && value <= 100);
}

export function isImageFillPaint(value: unknown): value is ImageFillPaint {
  if (!isRecord(value) || value.type !== 'image') return false;
  if (typeof value.id !== 'string' || !value.id.trim()) return false;
  if (value.opacity !== undefined && (!isFiniteNumber(value.opacity) || value.opacity < 0 || value.opacity > 1)) {
    return false;
  }
  if (value.visible !== undefined && typeof value.visible !== 'boolean') return false;
  if (!isValidOptionalAssetId(value.assetId)) return false;
  if (!isValidOptionalMediaUrl(value.url)) return false;
  if (value.fit !== undefined && !isMediaFillFitMode(value.fit)) return false;
  if (!isValidOptionalFocalPercent(value.positionX)) return false;
  if (!isValidOptionalFocalPercent(value.positionY)) return false;
  return true;
}

export function isVideoFillPaint(value: unknown): value is VideoFillPaint {
  if (!isRecord(value) || value.type !== 'video') return false;
  if (typeof value.id !== 'string' || !value.id.trim()) return false;
  if (value.opacity !== undefined && (!isFiniteNumber(value.opacity) || value.opacity < 0 || value.opacity > 1)) {
    return false;
  }
  if (value.visible !== undefined && typeof value.visible !== 'boolean') return false;
  if (!isValidOptionalAssetId(value.assetId)) return false;
  if (!isValidOptionalAssetId(value.posterAssetId)) return false;
  if (!isValidOptionalMediaUrl(value.url)) return false;
  if (value.fit !== undefined && !isMediaFillFitMode(value.fit)) return false;
  if (!isValidOptionalFocalPercent(value.positionX)) return false;
  if (!isValidOptionalFocalPercent(value.positionY)) return false;
  if (value.autoplay !== undefined && typeof value.autoplay !== 'boolean') return false;
  if (value.loop !== undefined && typeof value.loop !== 'boolean') return false;
  if (value.muted !== undefined && typeof value.muted !== 'boolean') return false;
  return true;
}

export function isMediaFillPaint(paint: FillPaint): paint is MediaFillPaint {
  return paint.type === 'image' || paint.type === 'video';
}

export function createDefaultImageFill(
  id = `fill-img-${Math.random().toString(36).slice(2, 7)}`,
  patch?: Partial<Omit<ImageFillPaint, 'id' | 'type'>>,
): ImageFillPaint {
  return {
    id,
    type: 'image',
    fit: 'cover',
    positionX: 50,
    positionY: 50,
    opacity: 1,
    visible: true,
    ...patch,
  };
}

export function createDefaultVideoFill(
  id = `fill-vid-${Math.random().toString(36).slice(2, 7)}`,
  patch?: Partial<Omit<VideoFillPaint, 'id' | 'type'>>,
): VideoFillPaint {
  return {
    id,
    type: 'video',
    fit: 'cover',
    positionX: 50,
    positionY: 50,
    autoplay: true,
    loop: true,
    muted: true,
    opacity: 1,
    visible: true,
    ...patch,
  };
}

export function nodeSupportsMediaFill(
  node: DesignNode,
): node is Extract<DesignNode, { type: 'frame' | 'rect' | 'ellipse' | 'path' }> {
  return node.type === 'frame' || node.type === 'rect' || node.type === 'ellipse' || node.type === 'path';
}

export function nodeHasMediaFill(node: DesignNode): boolean {
  if (!nodeSupportsMediaFill(node)) return false;
  const fills = node.style.fills;
  if (!Array.isArray(fills) || fills.length === 0) return false;
  return fills.some((paint) => paint.visible !== false && (paint.type === 'image' || paint.type === 'video'));
}

export function nodeHasVideoFill(node: DesignNode): boolean {
  if (!nodeSupportsMediaFill(node)) return false;
  const fills = node.style.fills;
  if (!Array.isArray(fills) || fills.length === 0) return false;
  return fills.some((paint) => paint.visible !== false && paint.type === 'video');
}

export function collectNodeMediaFillAssetIds(node: DesignNode): string[] {
  if (!nodeSupportsMediaFill(node)) return [];
  const fills = node.style.fills;
  if (!Array.isArray(fills) || fills.length === 0) return [];
  const ids: string[] = [];
  for (const paint of fills) {
    if (paint.type === 'image') {
      if (paint.assetId) ids.push(paint.assetId);
    } else if (paint.type === 'video') {
      if (paint.assetId) ids.push(paint.assetId);
      if (paint.posterAssetId) ids.push(paint.posterAssetId);
    }
  }
  return ids;
}

export function collectNodesMediaFillAssetIds(nodes: readonly DesignNode[]): Set<string> {
  const result = new Set<string>();
  for (const node of nodes) {
    for (const id of collectNodeMediaFillAssetIds(node)) {
      result.add(id);
    }
  }
  return result;
}

export function remapNodeMediaFillAssetIds(
  node: DesignNode,
  assetIdMap: Readonly<Record<string, string>>,
): DesignNode {
  if (!nodeSupportsMediaFill(node)) return node;
  const fills = node.style.fills;
  if (!Array.isArray(fills) || fills.length === 0) return node;

  let changed = false;
  const nextFills = fills.map((paint) => {
    if (paint.type === 'image' && paint.assetId && assetIdMap[paint.assetId]) {
      changed = true;
      return { ...paint, assetId: assetIdMap[paint.assetId] };
    }
    if (paint.type === 'video') {
      const nextAssetId = paint.assetId ? (assetIdMap[paint.assetId] ?? paint.assetId) : undefined;
      const nextPosterId = paint.posterAssetId ? (assetIdMap[paint.posterAssetId] ?? paint.posterAssetId) : undefined;
      if (nextAssetId !== paint.assetId || nextPosterId !== paint.posterAssetId) {
        changed = true;
        return {
          ...paint,
          ...(nextAssetId ? { assetId: nextAssetId } : {}),
          ...(nextPosterId ? { posterAssetId: nextPosterId } : {}),
        };
      }
    }
    return paint;
  });

  if (!changed) return node;
  return {
    ...node,
    style: {
      ...node.style,
      fills: nextFills,
    },
  } as DesignNode;
}

/**
 * Resolves the active display or export URL for an ImageFillPaint or VideoFillPaint.
 * Prefers `assetId` when bound to a known project asset; falls back to validated `url`.
 */
export function resolveMediaFillSourceUrl(
  paint: MediaFillPaint,
  options?: {
    assetById?: ReadonlyMap<string, AssetReference>;
    resolveAssetUrl?: (asset: AssetReference) => string;
  },
): string {
  if (paint.assetId && options?.assetById) {
    const asset = options.assetById.get(paint.assetId);
    if (asset) {
      return options.resolveAssetUrl ? options.resolveAssetUrl(asset) : asset.source;
    }
  }
  if (paint.url && isSafeMediaFillUrl(paint.url)) {
    return paint.url.trim();
  }
  return '';
}

/**
 * Computes exact rendered rectangle `{ x, y, width, height }` for an image drawn inside
 * `[boxX, boxY, boxW, boxH]` matching CSS `object-fit` (`cover` | `contain` | `fill`)
 * and `object-position` (`positionX%`, `positionY%`).
 */
export function computeMediaFillImageRect(
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  naturalW: number | undefined,
  naturalH: number | undefined,
  fit: MediaFillFitMode = 'cover',
  positionX = 50,
  positionY = 50,
): ComputedMediaImageRect {
  const safeW = Math.max(0, boxW);
  const safeH = Math.max(0, boxH);
  if (fit === 'fill' || !naturalW || !naturalH || naturalW <= 0 || naturalH <= 0 || safeW <= 0 || safeH <= 0) {
    return { x: boxX, y: boxY, width: safeW, height: safeH };
  }

  const px = clamp(positionX, 0, 100) / 100;
  const py = clamp(positionY, 0, 100) / 100;
  const scaleX = safeW / naturalW;
  const scaleY = safeH / naturalH;
  const scale = fit === 'contain' ? Math.min(scaleX, scaleY) : Math.max(scaleX, scaleY);

  const drawW = naturalW * scale;
  const drawH = naturalH * scale;
  const offsetX = (safeW - drawW) * px;
  const offsetY = (safeH - drawH) * py;

  return {
    x: roundNum(boxX + offsetX),
    y: roundNum(boxY + offsetY),
    width: roundNum(drawW),
    height: roundNum(drawH),
  };
}

/**
 * Maps focal coordinates `(positionX%, positionY%)` to SVG `preserveAspectRatio`
 * as a clean fallback when natural dimensions are unknown.
 */
export function mediaFillToSvgPreserveAspectRatio(
  fit: MediaFillFitMode = 'cover',
  positionX = 50,
  positionY = 50,
): string {
  if (fit === 'fill') return 'none';
  const alignX = positionX <= 33 ? 'xMin' : positionX >= 67 ? 'xMax' : 'xMid';
  const alignY = positionY <= 33 ? 'YMin' : positionY >= 67 ? 'YMax' : 'YMid';
  const meetOrSlice = fit === 'contain' ? 'meet' : 'slice';
  return `${alignX}${alignY} ${meetOrSlice}`;
}

/** Safely quotes a URL for use inside a CSS `url("...")` function. */
export function escapeCssUrl(url: string): string {
  return url.replace(/[\r\n\f]/g, '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Formats an ImageFillPaint with a resolved URL into a single CSS `background` layer string:
 * `url("...") 50% 50% / cover no-repeat`
 */
export function buildImageFillCssBackgroundLayer(
  paint: ImageFillPaint,
  resolvedUrl: string,
): string | null {
  if (!resolvedUrl) return null;
  const fit = paint.fit ?? 'cover';
  const bgSize = fit === 'fill' ? '100% 100%' : fit;
  const px = roundNum(clamp(paint.positionX ?? 50, 0, 100));
  const py = roundNum(clamp(paint.positionY ?? 50, 0, 100));
  return `url("${escapeCssUrl(resolvedUrl)}") ${px}% ${py}% / ${bgSize} no-repeat`;
}

export function formatAssetByteSize(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatMediaDuration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
