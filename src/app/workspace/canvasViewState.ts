import { getActivePage } from '../../core/document/project';
import type { DesignNode,
  FolioDocument, FolioProject } from '../../core/document/types';
import {
  computeNodesVisualWorldBounds,
  type VisualBoundsOptions,
} from '../../core/transform';
import type { EditorTarget } from '../editorContext';

export interface CanvasViewState {
  zoom: number;
  pan: { x: number; y: number };
}

export const MIN_CANVAS_ZOOM = 0.15;
export const MAX_CANVAS_ZOOM = 8;
export const DEFAULT_CANVAS_ZOOM = 0.82;
export const ZOOM_STEP_FACTOR = 1.2;

export const DEFAULT_CANVAS_VIEW: CanvasViewState = {
  zoom: DEFAULT_CANVAS_ZOOM,
  pan: { x: 0, y: 0 },
};

export function clampCanvasZoom(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_CANVAS_ZOOM;
  return Math.min(MAX_CANVAS_ZOOM, Math.max(MIN_CANVAS_ZOOM, value));
}

export function stepCanvasZoom(currentZoom: number, direction: 'in' | 'out'): number {
  const raw = direction === 'in'
    ? currentZoom * ZOOM_STEP_FACTOR
    : currentZoom / ZOOM_STEP_FACTOR;
  return clampCanvasZoom(Number(raw.toFixed(2)));
}

/**
 * Computes a centered, aspect-fitted CanvasViewState (`pan: { x: 0, y: 0 }`) so any
 * Component Master (tiny icon, square badge, tall card, or wide banner) opens dead-center
 * inside the Component Canvas viewport without overflowing vertically or horizontally.
 *
 * `.canvas-stage` uses `width: zoom * 100%` of `.canvas-scroll-area`, so:
 *   stageWidth  = zoom * availW
 *   stageHeight = stageWidth * (docHeight / docWidth)
 */
export function computeCenteredComponentView(
  docWidth: number,
  docHeight: number,
  viewportWidth = 900,
  viewportHeight = 560,
): CanvasViewState {
  const safeDocW = Math.max(1, Number.isFinite(docWidth) ? docWidth : 420);
  const safeDocH = Math.max(1, Number.isFinite(docHeight) ? docHeight : 280);
  const availW = Math.max(240, (Number.isFinite(viewportWidth) ? viewportWidth : 900) - 64);
  const availH = Math.max(200, (Number.isFinite(viewportHeight) ? viewportHeight : 560) - 116);
  const maxZoomByWidth = 0.78;
  const maxZoomByHeight = (0.74 * availH) / (availW * (safeDocH / safeDocW));
  const rawZoom = Math.min(maxZoomByWidth, maxZoomByHeight);
  return {
    zoom: clampCanvasZoom(Number(rawZoom.toFixed(2))),
    pan: { x: 0, y: 0 },
  };
}

/**
 * Computes a viewport-only `CanvasViewState` (`zoom` + `pan`) that frames and centers
 * all visible Component Canvas content using the Unified Transform Kernel's exact
 * transformed visual bounding box (accounting for rotation, scale, nested transforms,
 * off-center objects, and negative/outside-artboard coordinates).
 *
 * Pure & read-only: NEVER mutates artboard size, component dimensions, node coordinates,
 * or `.flop` state. Falls back to `computeCenteredComponentView` (Fit Artboard) when empty.
 */
/**
 * Builds `VisualBoundsOptions` from active runtime `PrototypeNodeOverride` records
 * (and optional `components`) so Fit Content frames persistent V2.3 transforms AND
 * active runtime transforms together without mutating AST slots.
 */
export function buildVisualBoundsOptionsFromOverrides(
  nodeOverrides?: Readonly<Record<string, { readonly transform?: string; readonly transformOrigin?: string }>>,
  components?: VisualBoundsOptions['components'],
): VisualBoundsOptions {
  const cssTransformsById: Record<string, string | undefined> = {};
  const transformOriginsById: Record<string, string | undefined> = {};
  if (nodeOverrides) {
    for (const [id, ov] of Object.entries(nodeOverrides)) {
      if (!ov) continue;
      if (typeof ov.transform === 'string' && ov.transform.trim() && ov.transform.trim().toLowerCase() !== 'none') {
        cssTransformsById[id] = ov.transform;
      }
      if (typeof ov.transformOrigin === 'string' && ov.transformOrigin.trim()) {
        transformOriginsById[id] = ov.transformOrigin;
      }
    }
  }
  return {
    ...(Object.keys(cssTransformsById).length > 0 ? { cssTransformsById } : {}),
    ...(Object.keys(transformOriginsById).length > 0
      ? { transformOriginsById: transformOriginsById as VisualBoundsOptions['transformOriginsById'] }
      : {}),
    ...(components ? { components } : {}),
  };
}

export function computeFitContentComponentView(
  document: Pick<FolioDocument, 'width' | 'height' | 'nodes'> | null | undefined,
  viewportWidth = 900,
  viewportHeight = 560,
  options?: VisualBoundsOptions,
): CanvasViewState {
  const safeDocW = Math.max(1, Number.isFinite(document?.width) ? document!.width : 420);
  const safeDocH = Math.max(1, Number.isFinite(document?.height) ? document!.height : 280);
  if (!document || !Array.isArray(document.nodes) || document.nodes.length === 0) {
    return computeCenteredComponentView(safeDocW, safeDocH, viewportWidth, viewportHeight);
  }

  const contentBounds = computeNodesVisualWorldBounds(document.nodes, options);
  if (!contentBounds) {
    return computeCenteredComponentView(safeDocW, safeDocH, viewportWidth, viewportHeight);
  }

  const availW = Math.max(240, (Number.isFinite(viewportWidth) ? viewportWidth : 900) - 64);
  const availH = Math.max(200, (Number.isFinite(viewportHeight) ? viewportHeight : 560) - 116);
  const contentW = Math.max(1, contentBounds.width);
  const contentH = Math.max(1, contentBounds.height);

  // `.canvas-stage` has width = zoom * availW, so pxPerDocUnit = (zoom * availW) / safeDocW.
  // Target: contentW * pxPerDocUnit <= 0.76 * availW and contentH * pxPerDocUnit <= 0.72 * availH.
  const zoomByWidth = (0.76 * safeDocW) / contentW;
  const zoomByHeight = (0.72 * availH * safeDocW) / (contentH * availW);
  const zoom = clampCanvasZoom(Number(Math.min(zoomByWidth, zoomByHeight).toFixed(2)));

  const pxPerDocUnit = (zoom * availW) / safeDocW;
  const contentCenterX = contentBounds.x + contentBounds.width / 2;
  const contentCenterY = contentBounds.y + contentBounds.height / 2;
  const artboardCenterX = safeDocW / 2;
  const artboardCenterY = safeDocH / 2;

  const panX = Math.round((artboardCenterX - contentCenterX) * pxPerDocUnit);
  const panY = Math.round((artboardCenterY - contentCenterY) * pxPerDocUnit);

  return {
    zoom,
    pan: {
      x: Object.is(panX, -0) ? 0 : panX,
      y: Object.is(panY, -0) ? 0 : panY,
    },
  };
}

export function parseCanvasViewState(raw: string | null): CanvasViewState {
  if (!raw) {
    return { zoom: DEFAULT_CANVAS_ZOOM, pan: { x: 0, y: 0 } };
  }
  try {
    const value = JSON.parse(raw) as { zoom?: unknown; pan?: { x?: unknown; y?: unknown } } | null;
    const zoom = typeof value?.zoom === 'number' && Number.isFinite(value.zoom)
      ? clampCanvasZoom(value.zoom)
      : DEFAULT_CANVAS_ZOOM;
    const panX = typeof value?.pan?.x === 'number' && Number.isFinite(value.pan.x) ? value.pan.x : 0;
    const panY = typeof value?.pan?.y === 'number' && Number.isFinite(value.pan.y) ? value.pan.y : 0;
    return { zoom, pan: { x: panX, y: panY } };
  } catch {
    return { zoom: DEFAULT_CANVAS_ZOOM, pan: { x: 0, y: 0 } };
  }
}

export function readCanvasViewState(key: string): CanvasViewState {
  try {
    return parseCanvasViewState(window.localStorage.getItem(key));
  } catch {
    return { zoom: DEFAULT_CANVAS_ZOOM, pan: { x: 0, y: 0 } };
  }
}

export interface ActiveExportTarget {
  document: FolioDocument;
  name: string;
}

export function resolveActiveExportTarget(
  activeEditorId: EditorTarget,
  project: FolioProject,
  componentDocument: FolioDocument,
  editingComponentId: string | null,
): ActiveExportTarget {
  if (activeEditorId === 'component') {
    const activeComp = editingComponentId
      ? project.components.find((component) => component.id === editingComponentId)
      : null;
    return {
      document: componentDocument,
      name: activeComp?.name ?? `${project.metadata.name}-component`,
    };
  }
  const activePage = getActivePage(project);
  return {
    document: activePage.document,
    name: `${project.metadata.name}-${activePage.name}`,
  };
}


export interface ComponentArtboardResizePlan {
  readonly width: number;
  readonly height: number;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly nodes: DesignNode[];
  readonly contentBounds: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  /** True when the fitted content plus margin cannot fit within the configured maximum. */
  readonly exceedsMaximum: boolean;
}

/**
 * Computes a resized Component Canvas artboard (`width` x `height`) tightly fitted around
 * the visual world bounds of all visible content (respecting rotation, Composition Scale,
 * visualOffset, customPivot, and nested children) plus a clean margin, and translates all
 * nodes uniformly so nothing is clipped and all proportions/transforms stay 100% intact.
 */
export function computeResizeArtboardToContent(
  document: Pick<FolioDocument, 'width' | 'height' | 'nodes'> | null | undefined,
  options: VisualBoundsOptions & {
    readonly margin?: number;
    readonly minWidth?: number;
    readonly minHeight?: number;
    readonly maxWidth?: number;
    readonly maxHeight?: number;
  } = {},
): ComponentArtboardResizePlan | null {
  if (!document || !Array.isArray(document.nodes) || document.nodes.length === 0) {
    return null;
  }
  const contentBounds = computeNodesVisualWorldBounds(document.nodes, options);
  if (!contentBounds) return null;

  const margin = Math.max(0, Math.round(options.margin ?? 24));
  const minW = Math.max(1, Math.round(options.minWidth ?? 64));
  const minH = Math.max(1, Math.round(options.minHeight ?? 64));
  const maxW = Math.max(minW, Math.round(options.maxWidth ?? 8192));
  const maxH = Math.max(minH, Math.round(options.maxHeight ?? 8192));

  const requestedWidth = Math.max(minW, Math.ceil(contentBounds.width + margin * 2));
  const requestedHeight = Math.max(minH, Math.ceil(contentBounds.height + margin * 2));
  const exceedsMaximum = requestedWidth > maxW || requestedHeight > maxH;
  const width = Math.min(maxW, requestedWidth);
  const height = Math.min(maxH, requestedHeight);

  const round2 = (v: number) => {
    const r = Math.round(v * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
  };

  const offsetX = round2((width - contentBounds.width) / 2 - contentBounds.x);
  const offsetY = round2((height - contentBounds.height) / 2 - contentBounds.y);

  const nodes = document.nodes.map((node) => ({
    ...node,
    x: round2(node.x + offsetX),
    y: round2(node.y + offsetY),
  }));

  return {
    width,
    height,
    offsetX,
    offsetY,
    nodes,
    contentBounds,
    exceedsMaximum,
  };
}
