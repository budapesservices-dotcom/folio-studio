import type { FolioDocument, PrototypeStateDef } from '../../core/document/types';

export const PROTOTYPE_DOCK_FRAME = Object.freeze({ width: 88, height: 56, padding: 4 });
export type PrototypeDockSnapshotMode = 'normal' | 'tall-page' | 'wide-thin-strip';

export interface PrototypeDockSnapshotGeometry {
  mode: PrototypeDockSnapshotMode;
  viewBox: { x: number; y: number; width: number; height: number };
  fadeBottom: boolean;
  letterboxGrid: boolean;
}

export interface PrototypeDockSnapshotInput {
  width: number;
  height: number;
  viewportHeight: number;
  focusBounds?: { x: number; y: number; width: number; height: number } | null;
}

const finitePositive = (value: number, fallback: number): number =>
  Number.isFinite(value) && value > 0 ? value : fallback;

export function classifyPrototypeDockSnapshot(
  width: number,
  height: number,
  viewportHeight: number,
): PrototypeDockSnapshotMode {
  const safeWidth = finitePositive(width, 1);
  const safeHeight = finitePositive(height, 1);
  const safeViewportHeight = finitePositive(viewportHeight, 720);
  const ratio = safeWidth / safeHeight;

  if (ratio < 0.5 || safeHeight > safeViewportHeight * 2) return 'tall-page';
  // Small controls such as the canonical 160×44 button example remain normal;
  // wide-strip treatment is reserved for genuinely broad bars (navbar/ticker).
  if (ratio > 3.2 && safeWidth > 320) return 'wide-thin-strip';
  return 'normal';
}

/** Produces a crop window; the SVG renderer uses preserveAspectRatio="xMidYMid meet". */
export function getPrototypeDockSnapshotGeometry(
  input: PrototypeDockSnapshotInput,
): PrototypeDockSnapshotGeometry {
  const width = finitePositive(input.width, 1);
  const height = finitePositive(input.height, 1);
  const viewportHeight = finitePositive(input.viewportHeight, 720);
  const mode = classifyPrototypeDockSnapshot(width, height, viewportHeight);

  if (mode === 'tall-page') {
    const cropHeight = Math.min(height, viewportHeight);
    const focus = input.focusBounds;
    let y = 0;
    if (focus && [focus.x, focus.y, focus.width, focus.height].every(Number.isFinite)) {
      const focusCenter = focus.y + Math.max(0, focus.height) / 2;
      y = Math.max(0, Math.min(height - cropHeight, focusCenter - cropHeight / 2));
    }
    return {
      mode,
      viewBox: { x: 0, y, width, height: cropHeight },
      fadeBottom: true,
      letterboxGrid: false,
    };
  }

  return {
    mode,
    viewBox: { x: 0, y: 0, width, height },
    fadeBottom: false,
    letterboxGrid: mode === 'wide-thin-strip',
  };
}

const referenceRevisionIds = new WeakMap<object, number>();
let nextReferenceRevisionId = 1;

function getReferenceRevision(value: unknown): string {
  if ((typeof value === 'object' && value !== null) || typeof value === 'function') {
    const reference = value as object;
    let id = referenceRevisionIds.get(reference);
    if (!id) {
      id = nextReferenceRevisionId++;
      referenceRevisionIds.set(reference, id);
    }
    return 'r' + id;
  }
  return typeof value + ':' + String(value);
}

/** Reference-based cache identity avoids serializing a full project on each editor render. */
export function createPrototypeDockSnapshotCacheKey(
  scopeId: string,
  stateId: string,
  revision: unknown,
  viewportHeight: number,
): string {
  const revisionKey = Array.isArray(revision)
    ? revision.map(getReferenceRevision).join('.')
    : getReferenceRevision(revision);
  return scopeId + ':' + stateId + ':' + revisionKey + ':' + Math.round(finitePositive(viewportHeight, 720));
}

export function getPrototypeDockStateFocusBounds(
  document: FolioDocument,
  state: PrototypeStateDef,
): { x: number; y: number; width: number; height: number } | null {
  const nodesById = new Map(document.nodes.map((node) => [node.id, node]));
  const changed = Object.entries(state.propertyOverrides).flatMap(([nodeId, override]) => {
    const node = nodesById.get(nodeId);
    if (!node) return [];

    // Crop around the effective geometry, not the master's old position. A state
    // that moves/resizes a layer on a long page must bring that changed region into
    // the fixed snapshot viewport.
    const readOverrideNumber = (property: string, fallback: number): number => {
      const value = override[property];
      return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    };
    return [{
      x: readOverrideNumber('x', node.x),
      y: readOverrideNumber('y', node.y),
      width: Math.max(1, readOverrideNumber('width', node.width)),
      height: Math.max(1, readOverrideNumber('height', node.height)),
    }];
  });
  if (changed.length === 0) return null;

  const minX = Math.min(...changed.map((node) => node.x));
  const minY = Math.min(...changed.map((node) => node.y));
  const maxX = Math.max(...changed.map((node) => node.x + node.width));
  const maxY = Math.max(...changed.map((node) => node.y + node.height));
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}


export interface PrototypeArtboardSvgSnapshotOptions {
  width: number;
  height: number;
  viewBox: string;
  preserveAspectRatio?: string;
}

/**
 * Serializes a rendered artboard into a self-contained SVG image.
 * Presentation styles are inlined before detaching the SVG from the editor DOM,
 * so snapshots do not depend on the workspace stylesheet or live renderer.
 */
export function serializePrototypeArtboardSvg(
  source: SVGSVGElement,
  options: PrototypeArtboardSvgSnapshotOptions,
): string {
  const width = finitePositive(options.width, 1);
  const height = finitePositive(options.height, 1);
  const clone = source.cloneNode(true) as SVGSVGElement;
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  clone.setAttribute('viewBox', options.viewBox);
  clone.setAttribute('preserveAspectRatio', options.preserveAspectRatio ?? 'none');

  const sourceElements: Element[] = [source, ...Array.from(source.querySelectorAll('*'))];
  const cloneElements: Element[] = [clone, ...Array.from(clone.querySelectorAll('*'))];
  const styleProperties = [
    'color', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width',
    'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray',
    'stroke-dashoffset', 'paint-order', 'vector-effect', 'opacity', 'font-family',
    'font-size', 'font-style', 'font-weight', 'font-stretch', 'font-kerning',
    'letter-spacing', 'word-spacing', 'text-anchor', 'dominant-baseline',
    'alignment-baseline', 'white-space', 'visibility', 'display', 'filter',
    'clip-path', 'mask', 'mix-blend-mode', 'stop-color', 'stop-opacity',
    'flood-color', 'flood-opacity', 'marker-start', 'marker-mid', 'marker-end',
    'transform', 'transform-origin', 'shape-rendering', 'text-rendering',
  ];

  for (let index = 0; index < Math.min(sourceElements.length, cloneElements.length); index += 1) {
    const computed = window.getComputedStyle(sourceElements[index]);
    const declarations = styleProperties
      .map((property) => property + ':' + computed.getPropertyValue(property))
      .filter((entry) => !entry.endsWith(':'));
    const existingStyle = cloneElements[index].getAttribute('style') ?? '';
    if (declarations.length > 0) {
      cloneElements[index].setAttribute(
        'style',
        [existingStyle, declarations.join(';')].filter(Boolean).join(';'),
      );
    }
  }

  const markup = new XMLSerializer().serializeToString(clone);
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup);
}
export const PROTOTYPE_DOCK_SNAPSHOT_MAX_ENTRIES = 32;
export const PROTOTYPE_DOCK_SNAPSHOT_MAX_BYTES = 2_500_000;

function measureSnapshotStringBytes(value: string | null | undefined): number {
  if (!value) return 0;
  return typeof TextEncoder !== 'undefined'
    ? new TextEncoder().encode(value).byteLength
    : value.length * 2;
}

/**
 * Retains the most recently touched snapshots within both count and byte
 * budgets. Object insertion order is the LRU order; updating a record moves
 * it to the newest position before calling this function.
 */
export function limitPrototypeDockSnapshotRecords<T extends {
  dataUrl: string | null;
  artboardDataUrl?: string | null;
}>(
  records: Readonly<Record<string, T>>,
  maxEntries = PROTOTYPE_DOCK_SNAPSHOT_MAX_ENTRIES,
  maxBytes = PROTOTYPE_DOCK_SNAPSHOT_MAX_BYTES,
): Record<string, T> {
  const safeEntryLimit = Number.isFinite(maxEntries) ? Math.max(0, Math.floor(maxEntries)) : PROTOTYPE_DOCK_SNAPSHOT_MAX_ENTRIES;
  const safeByteLimit = Number.isFinite(maxBytes) ? Math.max(0, Math.floor(maxBytes)) : PROTOTYPE_DOCK_SNAPSHOT_MAX_BYTES;
  const retained: Array<[string, T]> = [];
  let usedBytes = 0;

  for (const [stateId, record] of Object.entries(records).reverse()) {
    if (retained.length >= safeEntryLimit) break;
    const recordBytes = measureSnapshotStringBytes(record.dataUrl)
      + measureSnapshotStringBytes(record.artboardDataUrl);
    if (recordBytes > safeByteLimit - usedBytes) continue;
    retained.push([stateId, record]);
    usedBytes += recordBytes;
  }
  return Object.fromEntries(retained.reverse());
}

