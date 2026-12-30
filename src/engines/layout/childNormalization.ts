import { isShapeContainerNode } from '../../core/document/layers';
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
 * Detects strictly unmodified factory-default text boxes created by the Text tool
 * (`560x100`) or starter component presets (`180x56`, `110x56`, `120x56`) before the user
 * has manually resized the text box or configured explicit Auto-Layout child sizing.
 * Any text node with custom user-adjusted dimensions is treated as manually sized.
 */
export function isUnconfiguredDefaultTextNode(node: DesignNode): boolean {
  if (node.type !== 'text') return false;
  return (
    (node.width === 560 && node.height === 100) ||
    (node.width === 180 && node.height === 56) ||
    (node.width === 110 && node.height === 56) ||
    (node.width === 120 && node.height === 56)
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

export type OutOfFlowClassificationRole =
  | 'in-flow'
  | 'explicit-absolute'
  | 'background-decoration'
  | 'floating-decoration'
  | 'corner-badge';

export interface ChildFlowClassification {
  readonly nodeId: string;
  readonly isOutOfFlow: boolean;
  readonly role: OutOfFlowClassificationRole;
}

const DECORATION_NAME_PATTERN =
  /\b(bg|background|backdrop|deco|decoration|dekorasi|ornament|glow|blob|orb|watermark)\b/i;
const BADGE_NAME_PATTERN =
  /\b(badge|tag|pill|dot|indicator|status|notification|ribbon|pin)\b/i;

function computeIntersectionArea(a: DesignNode, b: DesignNode): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return xOverlap * yOverlap;
}

function containsPoint(box: DesignNode, px: number, py: number): boolean {
  return (
    px >= box.x &&
    px <= box.x + box.width &&
    py >= box.y &&
    py <= box.y + box.height
  );
}

/**
 * Classifies direct children of a container into in-flow participants vs out-of-flow
 * (`position: 'absolute'`) layers such as explicit absolute nodes, full-bleed background
 * decorations, overlapping floating decorations, and corner/overlay badges.
 */
export function classifyChildrenFlowRoles(
  container: DesignNode,
  children: readonly DesignNode[],
): Map<string, ChildFlowClassification> {
  const result = new Map<string, ChildFlowClassification>();
  const visibleChildren = children.filter((c) => c.visible && c.onCanvas !== false);

  for (const child of children) {
    const position = child.layoutChild?.position;
    if (isOutOfFlowPosition(position)) {
      result.set(child.id, {
        nodeId: child.id,
        isOutOfFlow: true,
        role: 'explicit-absolute',
      });
    } else if (position === 'relative' || position === 'sticky') {
      // Explicit flow positioning wins over overlap/name-based decoration heuristics.
      result.set(child.id, {
        nodeId: child.id,
        isOutOfFlow: false,
        role: 'in-flow',
      });
    }
  }

  const candidates = visibleChildren.filter((c) => !result.has(c.id));
  if (candidates.length < 2) {
    for (const c of candidates) {
      result.set(c.id, { nodeId: c.id, isOutOfFlow: false, role: 'in-flow' });
    }
    return result;
  }

  const containerArea = Math.max(1, container.width * container.height);

  // Pass 1: Detect full-bleed / backdrop decorations that sit behind or enclose siblings
  for (const candidate of candidates) {
    if (result.has(candidate.id)) continue;
    const area = Math.max(1, candidate.width * candidate.height);
    const others = candidates.filter((o) => o.id !== candidate.id && !result.has(o.id));
    if (others.length === 0) continue;

    const enclosedCenters = others.filter((o) =>
      containsPoint(candidate, o.x + o.width / 2, o.y + o.height / 2),
    ).length;

    const isBackdropGeometry =
      candidate.type !== 'text' &&
      ((area >= containerArea * 0.65 && enclosedCenters >= 1) ||
        (others.length >= 2 && enclosedCenters >= Math.min(2, others.length) && area >= containerArea * 0.4));

    const isNamedDecorationOverlapping =
      DECORATION_NAME_PATTERN.test(candidate.name) &&
      others.some((o) => computeIntersectionArea(candidate, o) > 0);

    if (isBackdropGeometry || isNamedDecorationOverlapping) {
      result.set(candidate.id, {
        nodeId: candidate.id,
        isOutOfFlow: true,
        role: 'background-decoration',
      });
    }
  }

  // Pass 2: Detect overlapping badges & floating decorations on remaining candidates
  const remainingAfterBackdrop = candidates.filter((c) => !result.has(c.id));
  if (remainingAfterBackdrop.length >= 2) {
    for (const candidate of remainingAfterBackdrop) {
      if (result.has(candidate.id)) continue;
      const area = Math.max(1, candidate.width * candidate.height);
      const isNamedBadge = BADGE_NAME_PATTERN.test(candidate.name);
      const isNamedDeco = DECORATION_NAME_PATTERN.test(candidate.name);
      const isCompactBadgeSize = candidate.width <= 110 && candidate.height <= 44;

      let overlapsLargerSibling = false;
      for (const other of remainingAfterBackdrop) {
        if (other.id === candidate.id || result.has(other.id)) continue;
        // Skip unconfigured 560x100 text boxes when testing physical overlap
        const isThinVectorPath =
          (candidate.type === 'path' && Math.min(candidate.width, candidate.height) <= 2.5) ||
          (other.type === 'path' && Math.min(other.width, other.height) <= 2.5);
        if (
          (isUnconfiguredDefaultTextNode(other) || isUnconfiguredDefaultTextNode(candidate)) &&
          !isThinVectorPath
        ) {
          continue;
        }
        const otherArea = Math.max(1, other.width * other.height);
        const intersection = computeIntersectionArea(candidate, other);
        if (intersection <= 0) continue;

        const overlapRatioSelf = intersection / area;
        if (area <= otherArea * 0.55 && overlapRatioSelf >= 0.2) {
          overlapsLargerSibling = true;
          break;
        }
        if ((isNamedBadge || isNamedDeco) && area < otherArea && overlapRatioSelf >= 0.1) {
          overlapsLargerSibling = true;
          break;
        }
      }

      if (overlapsLargerSibling) {
        result.set(candidate.id, {
          nodeId: candidate.id,
          isOutOfFlow: true,
          role:
            (isNamedDeco && !isNamedBadge) ||
            (candidate.type === 'path' && Math.min(candidate.width, candidate.height) <= 2.5)
              ? 'floating-decoration'
              : 'corner-badge',
        });
        continue;
      }

      // Check for a floating corner badge or decoration displaced off to the corner
      // of an otherwise aligned column of >= 2 content items
      const flowPeers = remainingAfterBackdrop.filter(
        (o) => o.id !== candidate.id && !result.has(o.id),
      );
      if (flowPeers.length >= 2 && (isNamedBadge || isNamedDeco || isCompactBadgeSize)) {
        const peerLefts = flowPeers.map((p) => p.x);
        const peerLeftSpread = Math.max(...peerLefts) - Math.min(...peerLefts);
        const peerTops = flowPeers.map((p) => p.y);
        const peerVerticalSpan = Math.max(...peerTops) - Math.min(...peerTops);

        const isPeerColumn = peerVerticalSpan > 24 && peerLeftSpread <= 28;
        const candidateFarRightOfColumn =
          candidate.x >= Math.min(...peerLefts) + 64 &&
          candidate.x + candidate.width >= container.x + container.width - 48;
        const overlapsPeerYBand = flowPeers.some((p) => {
          const yOverlap =
            Math.min(candidate.y + candidate.height, p.y + p.height) -
            Math.max(candidate.y, p.y);
          return yOverlap > -8;
        });

        if (isPeerColumn && candidateFarRightOfColumn && overlapsPeerYBand && (isNamedBadge || isNamedDeco)) {
          result.set(candidate.id, {
            nodeId: candidate.id,
            isOutOfFlow: true,
            role: isNamedDeco ? 'floating-decoration' : 'corner-badge',
          });
        }
      }
    }
  }

  for (const c of children) {
    if (!result.has(c.id)) {
      result.set(c.id, { nodeId: c.id, isOutOfFlow: false, role: 'in-flow' });
    }
  }

  return result;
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
  /** Optional token-resolved text style used strictly for measurement without mutating literal node style. */
  readonly measureStyleOverride?: Extract<DesignNode, { type: 'text' }>['style'];
}

export interface ManualTextContentOverflow {
  readonly nodeId: string;
  readonly nodeName: string;
  readonly containerId: string;
  readonly containerName: string;
  readonly manualWidth: number;
  readonly manualHeight: number;
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly overflowsWidth: boolean;
  readonly overflowsHeight: boolean;
  readonly containerClipsOverflow: boolean;
}

/**
 * Checks whether a container clips overflowing descendants (via explicit `layout.overflow`
 * or `clipContent`), so callers can detect silent clipping of manually-sized children.
 */
export function doesContainerClipOverflow(container: DesignNode): boolean {
  if (container.layout?.overflow) {
    return container.layout.overflow !== 'visible';
  }
  if (container.type === 'frame') {
    return container.clipContent !== false;
  }
  if (isShapeContainerNode(container)) {
    return container.clipContent === true;
  }
  return false;
}

/**
 * Detects when an in-flow, manually-sized TextNode cannot fit inside a Flex container's
 * content area without overflow or visual clipping (ignoring axes where the container hugs
 * its children and will automatically expand).
 */
export function detectManualTextContentOverflow(
  node: DesignNode,
  container: DesignNode,
  contentWidth: number,
  contentHeight: number,
): ManualTextContentOverflow | null {
  if (node.type !== 'text') return null;
  if (isOutOfFlowPosition(node.layoutChild?.position)) return null;
  if (!container.layout || container.layout.mode !== 'flex') return null;

  const childWidthMode = node.layoutChild?.widthMode ?? 'fixed';
  const childHeightMode = node.layoutChild?.heightMode ?? 'fixed';
  const containerWidthMode = container.layoutChild?.widthMode ?? 'fixed';
  const containerHeightMode = container.layoutChild?.heightMode ?? 'fixed';

  const overflowsWidth =
    childWidthMode === 'fixed' &&
    containerWidthMode !== 'hug' &&
    node.width > contentWidth + 0.5;
  const overflowsHeight =
    childHeightMode === 'fixed' &&
    containerHeightMode !== 'hug' &&
    node.height > contentHeight + 0.5;

  if (!overflowsWidth && !overflowsHeight) {
    return null;
  }

  return {
    nodeId: node.id,
    nodeName: node.name,
    containerId: container.id,
    containerName: container.name,
    manualWidth: Math.round(node.width * 100) / 100,
    manualHeight: Math.round(node.height * 100) / 100,
    contentWidth: Math.round(contentWidth * 100) / 100,
    contentHeight: Math.round(contentHeight * 100) / 100,
    overflowsWidth,
    overflowsHeight,
    containerClipsOverflow: doesContainerClipOverflow(container),
  };
}

/**
 * Preserves the container's user-configured clipping and overflow rules (`clipContent` and
 * `layout.overflow`) intact instead of disabling clipping across the entire container when a
 * manually-sized text child overflows—preventing clipped badges, ornaments, images, and
 * background decorations from leaking outside the container.
 */
export function applySafeManualTextOverflowHandling(container: DesignNode): DesignNode {
  return container;
}

/**
 * Normalizes a child node when inserted into a Flex (`Stack`) container or when
 * its parent Frame is converted to Flex mode:
 * 1. Explicit out-of-flow layers (`position: 'absolute' | 'fixed'`) preserve their
 *    `position` and `constraints` so floating badges, overlays, and pinned items
 *    never get pulled into flow or disrupt sibling spacing.
 * 2. Unconfigured factory-default `TextNode`s (`560x100`, `180x56`, `110x56`, `120x56`)
 *    are normalized to intrinsic text bounds with `widthMode: 'hug', heightMode: 'hug'`:
 *    - Short single-line and multiline labels hug tightly to their widest line.
 *    - Long paragraphs (`paragraf panjang`) wrap cleanly within `min(node.width, maxMeasureWidth)`
 *      and continue re-wrapping safely if padding or container width later changes.
 * 3. Manually resized `TextNode`s (`!isUnconfiguredDefaultTextNode`) preserve their
 *    user-authored width (`widthMode: 'fixed'`); if they contain a long paragraph
 *    whose wrapped height at that manual width exceeds the current box height, their
 *    height expands with `heightMode: 'hug'` so multi-line text never clips or collides,
 *    otherwise their manual height is preserved intact.
 * 4. Stale Grid span properties (`gridColumnSpan`, `gridRowSpan`, `gridColumnSpanFull`)
 *    are stripped.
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

  // Preserve explicit out-of-flow (position: 'absolute' | 'fixed') objects and their constraints
  if (isOutOfFlowPosition(nextLayoutChild?.position)) {
    return nextNode;
  }

  // A moved in-flow child must start from its new Stack slot, not inherit a freeform
  // visual translation from its previous parent. Keep x/y intact: they are world-space
  // geometry used to preserve descendant offsets until the Auto-Layout solver re-slots it.
  if (options.fromDifferentParent) {
    if (nextNode.visualOffset) {
      nextNode = { ...nextNode, visualOffset: undefined };
    }
    if (!nextLayoutChild?.position) {
      nextLayoutChild = { ...(nextLayoutChild ?? {}), position: 'relative' };
      nextNode = { ...nextNode, layoutChild: nextLayoutChild };
    }
  }

  if (nextNode.type === 'text' && !hasExplicitChildSizing(nextNode)) {
    const maxW =
      options.maxMeasureWidth !== undefined && options.maxMeasureWidth > 0
        ? options.maxMeasureWidth
        : undefined;
    const measureStyle = options.measureStyleOverride ?? nextNode.style;

    if (isUnconfiguredDefaultTextNode(nextNode)) {
      const wrapLimit = maxW ? Math.min(nextNode.width, maxW) : nextNode.width;
      const wrapped = measureTextIntrinsicBounds(nextNode.text, {
        ...measureStyle,
        maxWidth: wrapLimit,
      });
      const resolvedW = Math.max(
        1,
        Math.round(Math.min(wrapLimit, wrapped.width) * 100) / 100,
      );
      const resolvedH = Math.max(1, Math.round(wrapped.height * 100) / 100);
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
    } else {
      // Manually resized text node: preserve the user's manual width!
      // Only expand height if it holds a long wrapping paragraph that exceeds its box height.
      const singleLine = measureTextIntrinsicBounds(nextNode.text, measureStyle);
      const wrappedAtManualW = measureTextIntrinsicBounds(nextNode.text, {
        ...measureStyle,
        maxWidth: nextNode.width,
      });
      const isWrappingLongParagraph =
        (singleLine.width > nextNode.width * 1.05 || nextNode.text.includes('\n')) &&
        wrappedAtManualW.height > nextNode.height + 2;

      if (isWrappingLongParagraph) {
        nextLayoutChild = {
          ...(nextLayoutChild ?? {}),
          widthMode: 'fixed',
          heightMode: 'hug',
        };
        nextNode = {
          ...nextNode,
          height: Math.max(nextNode.height, Math.round(wrappedAtManualW.height * 100) / 100),
          layoutChild: nextLayoutChild,
        };
      } else {
        nextLayoutChild = {
          ...(nextLayoutChild ?? {}),
          widthMode: 'fixed',
          heightMode: 'fixed',
        };
        nextNode = {
          ...nextNode,
          layoutChild: nextLayoutChild,
        };
      }
    }
  }

  return nextNode;
}

export interface NormalizeChildForGridOptions {
  readonly fromDifferentParent?: boolean;
  readonly previousParentMode?: LayoutMode;
}

/**
 * Normalizes a child node when inserted into a Grid container:
 * - Preserves out-of-flow positioning (`position: 'absolute' | 'fixed'`) and constraints.
 * - Normalizes unconfigured default `TextNode` height to `'hug'` with tight
 *   intrinsic height so `560x100` text boxes don't inflate Grid row heights.
 * - Preserves manually resized `TextNode` dimensions.
 */
export function normalizeChildForGrid(
  node: DesignNode,
  options: NormalizeChildForGridOptions = {},
): DesignNode {
  let nextLayoutChild = node.layoutChild;
  let nextNode = node;

  if (isOutOfFlowPosition(nextLayoutChild?.position)) {
    return nextNode;
  }

  // Match Flex reparent semantics: in-flow Grid children begin at their solved cell,
  // while out-of-flow children retain their explicit visual positioning.
  if (options.fromDifferentParent) {
    if (nextNode.visualOffset) {
      nextNode = { ...nextNode, visualOffset: undefined };
    }
    if (!nextLayoutChild?.position) {
      nextLayoutChild = { ...(nextLayoutChild ?? {}), position: 'relative' };
      nextNode = { ...nextNode, layoutChild: nextLayoutChild };
    }
  }

  if (
    nextNode.type === 'text' &&
    !hasExplicitChildSizing(nextNode) &&
    isUnconfiguredDefaultTextNode(nextNode)
  ) {
    const intrinsic = measureTextIntrinsicBounds(nextNode.text, {
      ...nextNode.style,
      maxWidth: nextNode.width,
    });
    nextLayoutChild = {
      ...(nextLayoutChild ?? {}),
      heightMode: 'hug',
    };
    nextNode = {
      ...nextNode,
      width: Math.max(1, Math.round(Math.min(nextNode.width, intrinsic.width) * 100) / 100),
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
