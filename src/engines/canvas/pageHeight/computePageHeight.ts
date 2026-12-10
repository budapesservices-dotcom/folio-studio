import { getEffectiveLayerStates } from '../../../core/document/layers';
import type { DesignNode, DocumentHeightMode, FolioDocument } from '../../../core/document/types';
import { computeAutoLayoutNodes } from '../../layout/autoLayout';
import type {
  AutoPageHeightOptions,
  AutoPageHeightResult,
  NodeAxisBounds,
} from './types';

export const DEFAULT_MIN_PAGE_HEIGHT = 900;
export const MIN_PAGE_HEIGHT = 64;
export const MIN_PAGE_HEIGHT_FLOOR = MIN_PAGE_HEIGHT;
export const MAX_DOCUMENT_HEIGHT = 8192;
export const MAX_AUTO_PAGE_HEIGHT = 32768;

/** Resolves a document's heightMode, defaulting omitted/undefined to 'fixed' for backward compatibility. */
export function resolveDocumentHeightMode(
  doc: Pick<FolioDocument, 'heightMode'>,
): DocumentHeightMode {
  return doc.heightMode === 'auto' ? 'auto' : 'fixed';
}

/** Resolves a document's floor/viewport height, falling back to document.height or DEFAULT_MIN_PAGE_HEIGHT. */
export function resolveDocumentMinHeight(
  doc: Pick<FolioDocument, 'height' | 'minHeight'>,
): number {
  if (typeof doc.minHeight === 'number' && Number.isFinite(doc.minHeight) && doc.minHeight > 0) {
    return doc.minHeight;
  }
  if (typeof doc.height === 'number' && Number.isFinite(doc.height) && doc.height > 0) {
    return doc.height;
  }
  return DEFAULT_MIN_PAGE_HEIGHT;
}

/**
 * Computes the axis-aligned bounding box (AABB) of a node in artboard coordinates,
 * accurately accounting for rotation around the node's center without mutating the node.
 */
export function computeNodeRotatedAabb(
  node: Pick<DesignNode, 'x' | 'y' | 'width' | 'height' | 'rotation'>,
): NodeAxisBounds {
  const x = Number.isFinite(node.x) ? node.x : 0;
  const y = Number.isFinite(node.y) ? node.y : 0;
  const width = Number.isFinite(node.width) && node.width >= 0 ? node.width : 0;
  const height = Number.isFinite(node.height) && node.height >= 0 ? node.height : 0;
  const rotation = Number.isFinite(node.rotation) ? node.rotation : 0;

  const normalizedAngle = ((rotation % 360) + 360) % 360;
  if (normalizedAngle < 1e-6 || Math.abs(normalizedAngle - 360) < 1e-6) {
    return {
      minX: x,
      minY: y,
      maxX: x + width,
      maxY: y + height,
    };
  }

  const cx = x + width / 2;
  const cy = y + height / 2;
  const rad = (rotation * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = width / 2;
  const hh = height / 2;

  // Extents of a rotated rectangle around its center:
  // halfExtentX = |hw * cos| + |hh * sin|
  // halfExtentY = |hw * sin| + |hh * cos|
  const halfExtentX = Math.abs(hw * cos) + Math.abs(hh * sin);
  const halfExtentY = Math.abs(hw * sin) + Math.abs(hh * cos);

  return {
    minX: cx - halfExtentX,
    minY: cy - halfExtentY,
    maxX: cx + halfExtentX,
    maxY: cy + halfExtentY,
  };
}

/**
 * Smart Filter that excludes staging, fixed, hidden, off-canvas, and explicitly opted-out nodes
 * so intentionally placed auxiliary elements never inflate page height.
 */
export function isNodeExcludedFromAutoHeight(
  node: DesignNode,
  effectiveVisible: boolean,
  aabb: NodeAxisBounds,
  docWidth: number,
): boolean {
  if (node.onCanvas === false) return true;
  if (!effectiveVisible) return true;
  if (node.layoutChild?.position === 'fixed') return true;
  if (node.excludeFromAutoHeight === true) return true;
  if (aabb.maxX <= 0 || aabb.minX >= docWidth) return true;
  if (aabb.maxY <= 0) return true;
  return false;
}

function hasExcludedAncestor(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): boolean {
  let currentParentId = node.parentId;
  const visited = new Set<string>([node.id]);
  while (currentParentId && !visited.has(currentParentId)) {
    visited.add(currentParentId);
    const parent = nodeById.get(currentParentId);
    if (!parent) break;
    if (
      parent.onCanvas === false
      || parent.visible === false
      || parent.layoutChild?.position === 'fixed'
      || parent.excludeFromAutoHeight === true
    ) {
      return true;
    }
    currentParentId = parent.parentId;
  }
  return false;
}

/**
 * Computes full auto-growing page height metrics without mutating the document or any node.
 * Origin (0, 0) stays locked; height only expands/contracts downward.
 */
export function computeAutoPageHeightDetails(
  doc: FolioDocument,
  options: AutoPageHeightOptions = {},
): AutoPageHeightResult {
  const mode = resolveDocumentHeightMode(doc);
  const minHeight = resolveDocumentMinHeight(doc);
  const docWidth =
    typeof options.docWidthOverride === 'number' &&
    Number.isFinite(options.docWidthOverride) &&
    options.docWidthOverride > 0
      ? options.docWidthOverride
      : doc.width;
  const nodes =
    options.nodesOverride ??
    options.nodes ??
    computeAutoLayoutNodes(doc.nodes, { canvasWidth: docWidth });
  const bottomPadding =
    typeof options.bottomPadding === 'number' &&
    Number.isFinite(options.bottomPadding) &&
    options.bottomPadding > 0
      ? options.bottomPadding
      : 0;
  const maxHeight =
    typeof options.maxHeight === 'number' &&
    Number.isFinite(options.maxHeight) &&
    options.maxHeight >= MIN_PAGE_HEIGHT
      ? options.maxHeight
      : MAX_AUTO_PAGE_HEIGHT;

  const effectiveStates = getEffectiveLayerStates(nodes as DesignNode[]);
  const nodeById = new Map<string, DesignNode>();
  for (let i = 0; i < nodes.length; i += 1) {
    nodeById.set(nodes[i].id, nodes[i]);
  }
  let contentBottom = 0;
  let qualifyingNodeCount = 0;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (hasExcludedAncestor(node, nodeById)) {
      continue;
    }
    const effectiveVisible = effectiveStates.get(node.id)?.visible ?? node.visible !== false;
    const aabb = computeNodeRotatedAabb(node);
    if (isNodeExcludedFromAutoHeight(node, effectiveVisible, aabb, docWidth)) {
      continue;
    }
    qualifyingNodeCount += 1;
    if (aabb.maxY > contentBottom) {
      contentBottom = aabb.maxY;
    }
  }

  if (mode === 'fixed') {
    const fixedHeight =
      typeof doc.height === 'number' && Number.isFinite(doc.height) && doc.height > 0
        ? doc.height
        : DEFAULT_MIN_PAGE_HEIGHT;
    return {
      mode,
      minHeight,
      contentBottom,
      effectiveHeight: fixedHeight,
      isExpanded: false,
      exceedsMinHeight: false,
      qualifyingNodeCount,
    };
  }

  const contentTarget = contentBottom > 0 ? Math.ceil(contentBottom + bottomPadding) : 0;
  const rawHeight = Math.max(minHeight, contentTarget);
  const clampedHeight = Math.max(MIN_PAGE_HEIGHT, Math.min(maxHeight, Math.ceil(rawHeight)));

  const effectiveHeight =
    options.isDragging &&
    typeof options.previousHeight === 'number' &&
    Number.isFinite(options.previousHeight)
      ? Math.max(options.previousHeight, clampedHeight)
      : clampedHeight;

  const isExpanded = effectiveHeight > minHeight;
  return {
    mode,
    minHeight,
    contentBottom,
    effectiveHeight,
    isExpanded,
    exceedsMinHeight: isExpanded,
    qualifyingNodeCount,
  };
}

/**
 * Pure framework-independent calculation of effective canvas page height.
 * Returns `doc.height` unchanged in `'fixed'` mode (or when `heightMode` is undefined).
 */
export function computeAutoPageHeight(
  doc: FolioDocument,
  options?: AutoPageHeightOptions,
): number {
  return computeAutoPageHeightDetails(doc, options).effectiveHeight;
}

/**
 * Computes a clean 1-click "Fit Height" target for the document based on qualifying nodes.
 * Falls back to `resolveDocumentMinHeight(doc)` when there are no qualifying nodes.
 */
export function computeFitPageHeight(
  doc: FolioDocument,
  options: Omit<AutoPageHeightOptions, 'isDragging' | 'previousHeight'> & {
    minFloor?: number;
  } = {},
): number {
  const minFloor =
    typeof options.minFloor === 'number' && Number.isFinite(options.minFloor) && options.minFloor >= MIN_PAGE_HEIGHT
      ? options.minFloor
      : MIN_PAGE_HEIGHT;
  const maxHeight =
    typeof options.maxHeight === 'number' && Number.isFinite(options.maxHeight)
      ? options.maxHeight
      : MAX_DOCUMENT_HEIGHT;
  const bottomPadding =
    typeof options.bottomPadding === 'number' &&
    Number.isFinite(options.bottomPadding) &&
    options.bottomPadding > 0
      ? options.bottomPadding
      : 0;

  const details = computeAutoPageHeightDetails(doc, { ...options, isDragging: false });
  if (details.qualifyingNodeCount === 0 || details.contentBottom <= 0) {
    return Math.max(minFloor, Math.min(maxHeight, Math.round(details.minHeight)));
  }
  const fitted = Math.ceil(details.contentBottom + bottomPadding);
  return Math.max(minFloor, Math.min(maxHeight, fitted));
}

export const computePageHeightMetrics = computeAutoPageHeightDetails;
export const computeContentFitHeight = computeFitPageHeight;
