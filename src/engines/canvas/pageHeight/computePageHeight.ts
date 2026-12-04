import type { DesignNode, FolioDocument } from '../../../core/document/types';
import type {
  ComputeAutoPageHeightOptions,
  NodeAabb,
  PageHeightMetrics,
  PageHeightMode,
} from './types';

export const DEFAULT_PAGE_MIN_HEIGHT = 900;
export const MIN_PAGE_HEIGHT_FLOOR = 64;
export const DEFAULT_MAX_AUTO_PAGE_HEIGHT = 32768;

/**
 * Resolves the effective page height mode.
 * Omitted/undefined defaults to 'fixed' for 100% backward compatibility.
 */
export function resolveDocumentHeightMode(
  doc: Pick<FolioDocument, 'heightMode'>,
): PageHeightMode {
  return doc.heightMode === 'auto' ? 'auto' : 'fixed';
}

/**
 * Resolves the viewport/floor minimum height for a document.
 */
export function resolveDocumentMinHeight(
  doc: Pick<FolioDocument, 'height' | 'minHeight'>,
  overrideMinHeight?: number,
): number {
  const candidate =
    typeof overrideMinHeight === 'number' && Number.isFinite(overrideMinHeight) && overrideMinHeight > 0
      ? overrideMinHeight
      : typeof doc.minHeight === 'number' && Number.isFinite(doc.minHeight) && doc.minHeight > 0
        ? doc.minHeight
        : typeof doc.height === 'number' && Number.isFinite(doc.height) && doc.height > 0
          ? doc.height
          : DEFAULT_PAGE_MIN_HEIGHT;
  return Math.max(MIN_PAGE_HEIGHT_FLOOR, Math.round(candidate));
}

/**
 * Computes the axis-aligned bounding box (AABB) of a node after applying its
 * center-based rotation (in degrees). Never mutates the input node.
 */
export function computeNodeRotatedAabb(
  node: Pick<DesignNode, 'x' | 'y' | 'width' | 'height' | 'rotation'>,
): NodeAabb | null {
  if (
    !Number.isFinite(node.x) ||
    !Number.isFinite(node.y) ||
    !Number.isFinite(node.width) ||
    !Number.isFinite(node.height)
  ) {
    return null;
  }

  const w = Math.max(0, node.width);
  const h = Math.max(0, node.height);
  const rot = Number.isFinite(node.rotation) ? node.rotation : 0;

  if (Math.abs(rot % 360) < 1e-6) {
    return {
      minX: node.x,
      minY: node.y,
      maxX: node.x + w,
      maxY: node.y + h,
    };
  }

  const cx = node.x + w * 0.5;
  const cy = node.y + h * 0.5;
  const hw = w * 0.5;
  const hh = h * 0.5;
  const rad = (rot * Math.PI) / 180;
  const absCos = Math.abs(Math.cos(rad));
  const absSin = Math.abs(Math.sin(rad));
  const rx = hw * absCos + hh * absSin;
  const ry = hw * absSin + hh * absCos;

  return {
    minX: cx - rx,
    minY: cy - ry,
    maxX: cx + rx,
    maxY: cy + ry,
  };
}

function isExcludedBySelfOrAncestor(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
): boolean {
  let current: DesignNode | undefined = node;
  const visited = new Set<string>();

  while (current) {
    if (visited.has(current.id)) break;
    visited.add(current.id);

    if (current.onCanvas === false) return true;
    if (current.visible === false) return true;
    if (current.layoutChild?.position === 'fixed') return true;
    if (current.excludeFromAutoHeight === true) return true;

    const parentId: string | null | undefined = current.parentId;
    current = parentId ? nodeById.get(parentId) : undefined;
  }

  return false;
}

/**
 * Determines whether a node qualifies to contribute to Smart Auto-Growing Page Height.
 */
export function isQualifyingAutoHeightNode(
  node: DesignNode,
  nodeById: ReadonlyMap<string, DesignNode>,
  docWidth: number,
): NodeAabb | null {
  if (isExcludedBySelfOrAncestor(node, nodeById)) {
    return null;
  }

  const aabb = computeNodeRotatedAabb(node);
  if (!aabb) return null;

  // Exclude off-canvas staging elements completely to the left or right of [0, docWidth].
  if (aabb.maxX <= 0 || aabb.minX >= docWidth) {
    return null;
  }

  // Exclude elements completely above the top edge (y <= 0).
  if (aabb.maxY <= 0) {
    return null;
  }

  return aabb;
}

/**
 * Pure, framework-independent calculation of page height metrics.
 * Never mutates `doc` or any node coordinates — origin (0, 0) stays locked and
 * expansion/contraction occurs solely at the bottom edge.
 */
export function computePageHeightMetrics(
  doc: Pick<FolioDocument, 'width' | 'height' | 'heightMode' | 'minHeight' | 'nodes'>,
  options: ComputeAutoPageHeightOptions = {},
): PageHeightMetrics {
  const mode = resolveDocumentHeightMode(doc);
  const minHeight = resolveDocumentMinHeight(doc, options.minHeight);
  const docWidth =
    typeof options.docWidth === 'number' && Number.isFinite(options.docWidth) && options.docWidth > 0
      ? options.docWidth
      : Math.max(1, Number.isFinite(doc.width) ? doc.width : 1440);
  const bottomPadding =
    typeof options.bottomPadding === 'number' && Number.isFinite(options.bottomPadding) && options.bottomPadding > 0
      ? options.bottomPadding
      : 0;
  const maxHeight =
    typeof options.maxHeight === 'number' && Number.isFinite(options.maxHeight) && options.maxHeight >= minHeight
      ? Math.round(options.maxHeight)
      : DEFAULT_MAX_AUTO_PAGE_HEIGHT;

  const nodes = options.nodes ?? doc.nodes ?? [];
  const nodeById = new Map<string, DesignNode>();
  for (let i = 0; i < nodes.length; i += 1) {
    nodeById.set(nodes[i].id, nodes[i]);
  }

  let contentBottom = 0;
  let qualifyingNodeCount = 0;

  for (let i = 0; i < nodes.length; i += 1) {
    const aabb = isQualifyingAutoHeightNode(nodes[i], nodeById, docWidth);
    if (!aabb) continue;
    qualifyingNodeCount += 1;
    if (aabb.maxY > contentBottom) {
      contentBottom = aabb.maxY;
    }
  }

  if (mode === 'fixed') {
    const fixedHeight = Math.max(
      MIN_PAGE_HEIGHT_FLOOR,
      Math.round(Number.isFinite(doc.height) && doc.height > 0 ? doc.height : DEFAULT_PAGE_MIN_HEIGHT),
    );
    return {
      effectiveHeight: fixedHeight,
      contentBottom,
      minHeight,
      mode,
      exceedsMinHeight: false,
      qualifyingNodeCount,
    };
  }

  const rawTarget =
    qualifyingNodeCount > 0
      ? Math.max(minHeight, Math.ceil(contentBottom + bottomPadding))
      : minHeight;

  let effectiveHeight = Math.min(maxHeight, rawTarget);

  // Grow-only stability during active drag/resize: never shrink until pointer-up.
  if (
    options.isDragging === true &&
    typeof options.previousHeight === 'number' &&
    Number.isFinite(options.previousHeight) &&
    options.previousHeight > effectiveHeight
  ) {
    effectiveHeight = Math.min(maxHeight, Math.round(options.previousHeight));
  }

  return {
    effectiveHeight,
    contentBottom,
    minHeight,
    mode,
    exceedsMinHeight: effectiveHeight > minHeight,
    qualifyingNodeCount,
  };
}

/**
 * Computes the effective page height for a document.
 * - In 'fixed' mode (or when heightMode is omitted): returns doc.height (100% backward compatible).
 * - In 'auto' mode: returns max(minHeight, lowest qualifying node bottom + bottomPadding),
 *   respecting grow-only drag stabilization when `options.isDragging` is true.
 */
export function computeAutoPageHeight(
  doc: Pick<FolioDocument, 'width' | 'height' | 'heightMode' | 'minHeight' | 'nodes'>,
  options: ComputeAutoPageHeightOptions = {},
): number {
  return computePageHeightMetrics(doc, options).effectiveHeight;
}

/**
 * Computes the tight content-fit height for the 1-click "Fit" action.
 * Falls back to resolved minHeight when there are no qualifying nodes on canvas.
 */
export function computeContentFitHeight(
  doc: Pick<FolioDocument, 'width' | 'height' | 'heightMode' | 'minHeight' | 'nodes'>,
  options: Omit<ComputeAutoPageHeightOptions, 'isDragging' | 'previousHeight'> = {},
): number {
  const metrics = computePageHeightMetrics(doc, options);
  const bottomPadding =
    typeof options.bottomPadding === 'number' && Number.isFinite(options.bottomPadding) && options.bottomPadding > 0
      ? options.bottomPadding
      : 0;
  const maxHeight =
    typeof options.maxHeight === 'number' && Number.isFinite(options.maxHeight) && options.maxHeight >= MIN_PAGE_HEIGHT_FLOOR
      ? Math.round(options.maxHeight)
      : 8192;

  if (metrics.qualifyingNodeCount === 0 || metrics.contentBottom <= 0) {
    return Math.min(maxHeight, metrics.minHeight);
  }

  return Math.max(
    MIN_PAGE_HEIGHT_FLOOR,
    Math.min(maxHeight, Math.ceil(metrics.contentBottom + bottomPadding)),
  );
}
