import type {
  DesignNode,
  LayoutMode,
  NodeLayoutChildConfig,
} from '../../core/document/types';
import { measureTextIntrinsicBounds } from '../../core/document/typography';
import { scalePathNodeGeometry } from '../../core/document/vector';

export function isOutOfFlowPosition(position: string | undefined): boolean {
  return position === 'absolute' || position === 'fixed';
}

/**
 * Detects factory-default text boxes created by the Text tool or starter templates
 * before they have been given explicit user dimensions or Auto-Layout sizing modes.
 */
export function isUnconfiguredDefaultTextNode(node: DesignNode): boolean {
  if (node.type !== 'text') return false;
  return (
    (node.width === 560 && node.height === 100) ||
    (node.width === 560 && node.height === 64) ||
    (node.width === 180 && node.height === 56) ||
    (node.width === 180 && node.height === 64) ||
    (node.width === 110 && node.height === 56) ||
    (node.width === 120 && node.height === 56) ||
    (node.width === 220 && node.height === 60) ||
    (node.width === 240 && node.height === 56) ||
    (node.width === 260 && node.height === 96) ||
    (node.height === 64 && node.width >= 110 && node.width <= 560)
  );
}

/**
 * Returns true if the node already carries explicit Auto-Layout child sizing
 * configuration on either axis.
 */
export function hasExplicitChildSizing(node: DesignNode): boolean {
  const lc = node.layoutChild;
  if (!lc) return false;
  return (
    lc.widthMode !== undefined ||
    lc.widthValue !== undefined ||
    lc.widthPercent !== undefined ||
    lc.heightMode !== undefined ||
    lc.heightValue !== undefined ||
    lc.heightPercent !== undefined
  );
}

/**
 * Strips Grid-only span properties from a `NodeLayoutChildConfig` when a node
 * is normalized for Flex or Freeform participation.
 */
function stripGridPlacementProps(
  layoutChild: NodeLayoutChildConfig | undefined,
): NodeLayoutChildConfig | undefined {
  if (!layoutChild) return undefined;
  if (
    layoutChild.gridColumnSpan === undefined &&
    layoutChild.gridRowSpan === undefined &&
    layoutChild.gridColumnSpanFull === undefined
  ) {
    return layoutChild;
  }
  const next: NodeLayoutChildConfig = { ...layoutChild };
  delete next.gridColumnSpan;
  delete next.gridRowSpan;
  delete next.gridColumnSpanFull;
  return Object.keys(next).length > 0 ? next : undefined;
}

export interface NormalizeChildForFlexOptions {
  /** True when the child is being reparented into this Flex container from another parent. */
  readonly fromDifferentParent?: boolean;
  /** The layout mode of the parent the child came from (`'none'`, `'flex'`, `'grid'`). */
  readonly previousParentMode?: LayoutMode;
  /** Optional inner content width of the target Flex container for text wrapping measurement. */
  readonly maxMeasureWidth?: number;
}

/**
 * Normalizes a child node when inserted into a Flex (`Stack`) container or when
 * its parent Frame is converted to Flex mode:
 * 1. Unconfigured default `TextNode`s (or unconfigured `TextNode`s reparented from
 *    Freeform/root) are normalized to `widthMode: 'hug', heightMode: 'hug'` and have
 *    their bounding box immediately measured to tight intrinsic text dimensions so
 *    oversized Freeform boxes (`560x100`) never distort Flex direction, gap, or alignment.
 * 2. Stale Grid span properties (`gridColumnSpan`, `gridRowSpan`, `gridColumnSpanFull`)
 *    are stripped.
 * 3. Children reparented from a Freeform/root parent (`previousParentMode === 'none'`)
 *    that had `position: 'absolute' | 'fixed'` are normalized to in-flow participation.
 */
export function normalizeChildForFlex(
  node: DesignNode,
  options: NormalizeChildForFlexOptions = {},
): DesignNode {
  let nextLayoutChild = stripGridPlacementProps(node.layoutChild);
  let nextNode: DesignNode =
    nextLayoutChild === node.layoutChild
      ? node
      : { ...node, layoutChild: nextLayoutChild };

  const fromFreeformParent =
    options.fromDifferentParent === true &&
    (options.previousParentMode === undefined || options.previousParentMode === 'none');

  if (fromFreeformParent && isOutOfFlowPosition(nextLayoutChild?.position)) {
    const cleaned: NodeLayoutChildConfig = { ...(nextLayoutChild ?? {}) };
    delete cleaned.position;
    delete cleaned.constraints;
    nextLayoutChild = Object.keys(cleaned).length > 0 ? cleaned : undefined;
    nextNode = { ...nextNode, layoutChild: nextLayoutChild };
  }

  // If moving from Grid to Flex, a child that had Grid span props and widthMode: 'fill'
  // without explicit widthPercent/widthValue should remain clean in Flex.
  const shouldHugUnconfiguredText =
    nextNode.type === 'text' &&
    !hasExplicitChildSizing(nextNode) &&
    (isUnconfiguredDefaultTextNode(nextNode) || fromFreeformParent);

  if (shouldHugUnconfiguredText && nextNode.type === 'text') {
    const maxW =
      options.maxMeasureWidth !== undefined && options.maxMeasureWidth > 0
        ? options.maxMeasureWidth
        : undefined;
    const intrinsic = measureTextIntrinsicBounds(nextNode.text, {
      ...nextNode.style,
      ...(maxW ? { maxWidth: maxW } : {}),
    });
    const resolvedW = Math.max(
      1,
      Math.round((maxW ? Math.min(maxW, intrinsic.width) : intrinsic.width) * 100) / 100,
    );
    const resolvedH = Math.max(1, Math.round(intrinsic.height * 100) / 100);
    nextLayoutChild = {
      ...(nextLayoutChild ?? {}),
      widthMode: 'hug',
      heightMode: 'hug',
    };
    nextNode = {
      ...nextNode,
      width: resolvedW,
      height: resolvedH,
      layoutChild: nextLayoutChild,
    };
  }

  return nextNode;
}

export interface NormalizeChildForGridOptions {
  readonly fromDifferentParent?: boolean;
  readonly previousParentMode?: LayoutMode;
}

/**
 * Normalizes a child node when inserted into a Grid container:
 * - Resets out-of-flow positioning if dragged in from a Freeform/root parent.
 * - Normalizes unconfigured default `TextNode` height to `'hug'` with tight
 *   intrinsic height so `560x100` text boxes don't inflate Grid row heights.
 */
export function normalizeChildForGrid(
  node: DesignNode,
  options: NormalizeChildForGridOptions = {},
): DesignNode {
  let nextLayoutChild = node.layoutChild;
  let nextNode = node;

  const fromFreeformParent =
    options.fromDifferentParent === true &&
    (options.previousParentMode === undefined || options.previousParentMode === 'none');

  if (fromFreeformParent && isOutOfFlowPosition(nextLayoutChild?.position)) {
    const cleaned: NodeLayoutChildConfig = { ...(nextLayoutChild ?? {}) };
    delete cleaned.position;
    delete cleaned.constraints;
    nextLayoutChild = Object.keys(cleaned).length > 0 ? cleaned : undefined;
    nextNode = { ...nextNode, layoutChild: nextLayoutChild };
  }

  if (
    nextNode.type === 'text' &&
    !hasExplicitChildSizing(nextNode) &&
    (isUnconfiguredDefaultTextNode(nextNode) || fromFreeformParent)
  ) {
    const intrinsic = measureTextIntrinsicBounds(nextNode.text, nextNode.style);
    nextLayoutChild = {
      ...(nextLayoutChild ?? {}),
      heightMode: 'hug',
    };
    nextNode = {
      ...nextNode,
      width: Math.max(1, Math.round(intrinsic.width * 100) / 100),
      height: Math.max(1, Math.round(intrinsic.height * 100) / 100),
      layoutChild: nextLayoutChild,
    };
  }

  return nextNode;
}

/**
 * Normalizes a child node when reparented out of an Auto-Layout container (`flex` or `grid`)
 * into a Freeform container (`mode === 'none'`) or the root canvas artboard:
 * - Preserves the child's pre-move solved visual position and dimensions (`solvedBefore`)
 *   so it does not jump back to stale pre-layout coordinates.
 * - Strips stale Grid placement spans (`gridColumnSpan`, `gridRowSpan`, `gridColumnSpanFull`).
 * - Converts container-dependent `'fill'` / `'relative'` sizing modes to `'fixed'` at the
 *   solved pixel size so the Freeform layer remains stable and directly resizable.
 */
export function normalizeChildForFreeform(
  node: DesignNode,
  solvedBefore?: DesignNode,
): DesignNode {
  const visualSource = solvedBefore ?? node;
  let nextNode = applySolvedGeometryToNode(
    node,
    visualSource.x,
    visualSource.y,
    visualSource.width,
    visualSource.height,
  );

  let nextLayoutChild = stripGridPlacementProps(nextNode.layoutChild);
  if (nextLayoutChild) {
    const updated: NodeLayoutChildConfig = { ...nextLayoutChild };
    let mutated = false;
    if (updated.widthMode === 'fill' || updated.widthMode === 'relative') {
      updated.widthMode = 'fixed';
      delete updated.widthValue;
      delete updated.widthPercent;
      mutated = true;
    }
    if (updated.heightMode === 'fill' || updated.heightMode === 'relative') {
      updated.heightMode = 'fixed';
      delete updated.heightValue;
      delete updated.heightPercent;
      mutated = true;
    }
    if (mutated) {
      nextLayoutChild = updated;
    }
  }

  if (nextLayoutChild !== nextNode.layoutChild) {
    nextNode = { ...nextNode, layoutChild: nextLayoutChild };
  }

  return nextNode;
}

/**
 * Applies solved `x, y, width, height` to a `DesignNode`, scaling vector anchor points
 * and subpaths proportionally whenever a `PathNode` changes width or height.
 */
export function applySolvedGeometryToNode(
  node: DesignNode,
  nextX: number,
  nextY: number,
  nextWidth: number,
  nextHeight: number,
): DesignNode {
  const safeW = Math.max(1, nextWidth);
  const safeH = Math.max(1, nextHeight);
  if (
    node.x === nextX &&
    node.y === nextY &&
    node.width === safeW &&
    node.height === safeH
  ) {
    return node;
  }
  if (
    node.type === 'path' &&
    (Math.abs(safeW - node.width) > 1e-4 || Math.abs(safeH - node.height) > 1e-4)
  ) {
    return scalePathNodeGeometry(node, nextX, nextY, safeW, safeH);
  }
  return {
    ...node,
    x: nextX,
    y: nextY,
    width: safeW,
    height: safeH,
  };
}
