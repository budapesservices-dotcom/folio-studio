import type { DesignNode, FrameNode } from '../../../core/document/types';
import { applySolvedGeometryToNode } from '../childNormalization';
import { computeBoundsUnion, inferSpatialLayoutTree } from './structureInference';
import type { AutoLayoutBounds, InferredGridGroup, InferredLayoutNode } from './types';

export interface IncrementalFreeformPlacementInput {
  readonly frameBounds: AutoLayoutBounds;
  readonly existingChildren: readonly DesignNode[];
  readonly enteringChildren: readonly DesignNode[];
  readonly tolerancePx: number;
}

export interface IncrementalFreeformPlacementCandidate {
  readonly dx: number;
  readonly dy: number;
  readonly shiftedEntering: DesignNode[];
  readonly inferred: InferredLayoutNode;
  readonly reason: string;
}

export interface AutoInferredFlexToGridUpgradeInput {
  readonly targetFrame: FrameNode;
  readonly existingChildren: readonly DesignNode[];
  readonly enteringChildren: readonly DesignNode[];
  readonly tolerancePx: number;
}

export interface AutoInferredFlexToGridUpgradeResult {
  readonly dx: number;
  readonly dy: number;
  readonly shiftedEntering: DesignNode[];
  readonly grid: InferredGridGroup;
}

function isBoxInsideBounds(
  box: AutoLayoutBounds,
  container: AutoLayoutBounds,
  tolerancePx: number,
): boolean {
  return (
    box.x >= container.x - tolerancePx &&
    box.y >= container.y - tolerancePx &&
    box.x + box.width <= container.x + container.width + tolerancePx &&
    box.y + box.height <= container.y + container.height + tolerancePx
  );
}

function measurePreferredAxisGap(
  items: readonly DesignNode[],
  axis: 'x' | 'y',
): number | null {
  if (items.length < 2) return null;
  const sorted = [...items].sort((a, b) =>
    axis === 'x' ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x,
  );
  const gaps: number[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const gap =
      axis === 'x'
        ? curr.x - (prev.x + prev.width)
        : curr.y - (prev.y + prev.height);
    if (gap >= 0 && gap <= 96) {
      gaps.push(gap);
    }
  }
  if (gaps.length === 0) return null;
  return Math.round(gaps.reduce((sum, g) => sum + g, 0) / gaps.length);
}

function resolveCrossAlignedCoordinate(
  existingStart: number,
  existingSize: number,
  enterStart: number,
  enterSize: number,
  minBound: number,
  maxBound: number,
  tolerancePx: number,
): number {
  const startErr = Math.abs(enterStart - existingStart);
  const centerTarget = existingStart + (existingSize - enterSize) / 2;
  const centerErr = Math.abs(enterStart - centerTarget);
  const endTarget = existingStart + (existingSize - enterSize);
  const endErr = Math.abs(enterStart - endTarget);

  let chosen = existingStart;
  if (startErr <= tolerancePx) {
    chosen = existingStart;
  } else if (centerErr <= tolerancePx && centerErr <= endErr) {
    chosen = centerTarget;
  } else if (endErr <= tolerancePx) {
    chosen = endTarget;
  }

  return Math.max(minBound, Math.min(maxBound - enterSize, Math.round(chosen * 100) / 100));
}

function haveUniformCardDimensions(
  items: readonly DesignNode[],
  tolerancePx: number,
): boolean {
  if (items.length < 2) return true;
  const ws = items.map((n) => n.width);
  const hs = items.map((n) => n.height);
  return (
    Math.max(...ws) - Math.min(...ws) <= Math.max(4, tolerancePx) &&
    Math.max(...hs) - Math.min(...hs) <= Math.max(4, tolerancePx)
  );
}

/**
 * Evaluates deterministic placement candidates for entering objects dropped from outside
 * into a Freeform Frame that ALREADY contains existing children.
 *
 * Invariants:
 * - Existing children are NEVER moved.
 * - Internal relative distances and order within `enteringChildren` are strictly preserved.
 * - Only accepts placements that fit cleanly inside `frameBounds` and infer a clear
 *   Row, Column, Grid, or Nested Flex structure (ambiguous diagonal drops return `null`).
 */
export function evaluateIncrementalFreeformPlacement(
  input: IncrementalFreeformPlacementInput,
): IncrementalFreeformPlacementCandidate | null {
  const { frameBounds, existingChildren, enteringChildren, tolerancePx } = input;
  if (existingChildren.length === 0 || enteringChildren.length === 0) return null;

  const existingUnion = computeBoundsUnion(
    existingChildren.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
  );
  const enterUnion = computeBoundsUnion(
    enteringChildren.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
  );

  const frameRight = frameBounds.x + frameBounds.width;
  const frameBottom = frameBounds.y + frameBounds.height;

  const inferredHorizGap =
    measurePreferredAxisGap(existingChildren, 'x') ??
    measurePreferredAxisGap(enteringChildren, 'x') ??
    16;
  const inferredVertGap =
    measurePreferredAxisGap(existingChildren, 'y') ??
    measurePreferredAxisGap(enteringChildren, 'y') ??
    16;

  const overlapY =
    Math.min(existingUnion.y + existingUnion.height, enterUnion.y + enterUnion.height) -
    Math.max(existingUnion.y, enterUnion.y);
  const overlapX =
    Math.min(existingUnion.x + existingUnion.width, enterUnion.x + enterUnion.width) -
    Math.max(existingUnion.x, enterUnion.x);

  const existingCenterX = existingUnion.x + existingUnion.width / 2;
  const existingCenterY = existingUnion.y + existingUnion.height / 2;
  const enterCenterX = enterUnion.x + enterUnion.width / 2;
  const enterCenterY = enterUnion.y + enterUnion.height / 2;

  const rawCandidates: Array<{ dx: number; dy: number; reason: string }> = [];

  // Candidate 1: Horizontal Row continuation (entering shares Y band with existing)
  const hasHorizontalAffinity =
    overlapY > 0 ||
    Math.abs(enterCenterY - existingCenterY) <=
      Math.max(existingUnion.height, enterUnion.height) * 0.5;
  const isRightOfExisting = enterUnion.x >= existingUnion.x + existingUnion.width - 2;
  const isLeftOfExisting = enterUnion.x + enterUnion.width <= existingUnion.x + 2;

  if (hasHorizontalAffinity && (isRightOfExisting || isLeftOfExisting)) {
    const rawGap = isRightOfExisting
      ? enterUnion.x - (existingUnion.x + existingUnion.width)
      : existingUnion.x - (enterUnion.x + enterUnion.width);
    const maxSlack = isRightOfExisting
      ? frameRight - (existingUnion.x + existingUnion.width + enterUnion.width)
      : existingUnion.x - frameBounds.x - enterUnion.width;
    if (maxSlack >= 0) {
      const gap =
        rawGap >= 0 && rawGap <= maxSlack && rawGap <= 64
          ? Math.round(rawGap)
          : Math.max(0, Math.min(inferredHorizGap, Math.floor(maxSlack)));
      const targetX = isRightOfExisting
        ? existingUnion.x + existingUnion.width + gap
        : existingUnion.x - gap - enterUnion.width;
      const targetY = resolveCrossAlignedCoordinate(
        existingUnion.y,
        existingUnion.height,
        enterUnion.y,
        enterUnion.height,
        frameBounds.y,
        frameBottom,
        tolerancePx,
      );
      rawCandidates.push({
        dx: targetX - enterUnion.x,
        dy: targetY - enterUnion.y,
        reason: `Placed entering layer(s) in horizontal Row continuation (gap ${gap}px).`,
      });
    }
  }

  // Candidate 2: Vertical Column continuation (entering shares X band with existing)
  const hasVerticalAffinity =
    overlapX > 0 ||
    Math.abs(enterCenterX - existingCenterX) <=
      Math.max(existingUnion.width, enterUnion.width) * 0.5;
  const isBelowExisting = enterUnion.y >= existingUnion.y + existingUnion.height - 2;
  const isAboveExisting = enterUnion.y + enterUnion.height <= existingUnion.y + 2;

  if (hasVerticalAffinity && (isBelowExisting || isAboveExisting)) {
    const rawGap = isBelowExisting
      ? enterUnion.y - (existingUnion.y + existingUnion.height)
      : existingUnion.y - (enterUnion.y + enterUnion.height);
    const maxSlack = isBelowExisting
      ? frameBottom - (existingUnion.y + existingUnion.height + enterUnion.height)
      : existingUnion.y - frameBounds.y - enterUnion.height;
    if (maxSlack >= 0) {
      const gap =
        rawGap >= 0 && rawGap <= maxSlack && rawGap <= 64
          ? Math.round(rawGap)
          : Math.max(0, Math.min(inferredVertGap, Math.floor(maxSlack)));
      const targetY = isBelowExisting
        ? existingUnion.y + existingUnion.height + gap
        : existingUnion.y - gap - enterUnion.height;
      const targetX = resolveCrossAlignedCoordinate(
        existingUnion.x,
        existingUnion.width,
        enterUnion.x,
        enterUnion.width,
        frameBounds.x,
        frameRight,
        tolerancePx,
      );
      rawCandidates.push({
        dx: targetX - enterUnion.x,
        dy: targetY - enterUnion.y,
        reason: `Placed entering layer(s) in vertical Column continuation (gap ${gap}px).`,
      });
    }
  }

  // Candidate 3: 2D Grid row continuation when uniform cards match existing row structure
  if (
    existingChildren.length >= 2 &&
    haveUniformCardDimensions([...existingChildren, ...enteringChildren], tolerancePx)
  ) {
    const maxVertSlack = frameBottom - (existingUnion.y + existingUnion.height + enterUnion.height);
    if (maxVertSlack >= 0) {
      const gap = Math.max(0, Math.min(inferredVertGap, Math.floor(maxVertSlack)));
      const targetX = existingUnion.x;
      const targetY = existingUnion.y + existingUnion.height + gap;
      if (targetX + enterUnion.width <= frameRight + tolerancePx) {
        rawCandidates.push({
          dx: targetX - enterUnion.x,
          dy: targetY - enterUnion.y,
          reason: `Placed entering uniform card(s) on next Grid row track (rowGap ${gap}px).`,
        });
      }
    }
  }

  let best: IncrementalFreeformPlacementCandidate | null = null;
  let bestScore = -Infinity;

  for (const cand of rawCandidates) {
    const shiftedUnion: AutoLayoutBounds = {
      x: enterUnion.x + cand.dx,
      y: enterUnion.y + cand.dy,
      width: enterUnion.width,
      height: enterUnion.height,
    };
    if (!isBoxInsideBounds(shiftedUnion, frameBounds, tolerancePx)) {
      continue;
    }

    const shiftedEntering = enteringChildren.map((node) =>
      applySolvedGeometryToNode(node, node.x + cand.dx, node.y + cand.dy, node.width, node.height),
    );
    const combined = [...existingChildren, ...shiftedEntering];
    const combinedUnion = computeBoundsUnion(
      combined.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
    );
    const inferred = inferSpatialLayoutTree(combined, {
      allowNestedConstruction: true,
      maxDepth: 4,
      tolerancePx,
      parentContentBounds: combinedUnion,
    });
    if (inferred.kind !== 'flex' && inferred.kind !== 'grid') {
      continue;
    }

    const gridBonus = inferred.kind === 'grid' ? 200 : 0;
    const confidenceScore = inferred.confidence * 100;
    const shiftPenalty = Math.hypot(cand.dx, cand.dy) * 0.01;
    const score = gridBonus + confidenceScore - shiftPenalty;

    if (score > bestScore) {
      bestScore = score;
      best = {
        dx: cand.dx,
        dy: cand.dy,
        shiftedEntering,
        inferred,
        reason: cand.reason,
      };
    }
  }

  return best;
}

/**
 * Checks whether dropping new uniform card(s) into a FOLIO auto-inferred Flex Frame
 * (`layout.structuredOrigin === 'flex'`) forms a strict 2D Grid (e.g. incremental 2×2,
 * 3×2, 4×3, or 4×4 Grid built card-by-card or row-by-row) without moving existing Row 0 cards.
 *
 * Strictly returns `null` for normal 1D Stack additions (e.g. adding a 3rd item to a Row
 * that still fits horizontally).
 */
export function tryUpgradeAutoInferredFlexToGrid(
  input: AutoInferredFlexToGridUpgradeInput,
): AutoInferredFlexToGridUpgradeResult | null {
  const { targetFrame, existingChildren, enteringChildren, tolerancePx } = input;
  const layout = targetFrame.layout;
  if (!layout || layout.mode !== 'flex' || layout.structuredOrigin !== 'flex') {
    return null;
  }
  const isRow = layout.direction === 'row' || layout.direction === 'row-reverse';
  if (!isRow) {
    return null;
  }
  if (existingChildren.length < 2 || enteringChildren.length === 0) {
    return null;
  }

  const allUniform = haveUniformCardDimensions(
    [...existingChildren, ...enteringChildren],
    tolerancePx,
  );
  if (!allUniform) {
    return null;
  }

  const pad = layout.padding;
  const innerLeft = targetFrame.x + pad.left;
  const innerTop = targetFrame.y + pad.top;
  const innerRight = targetFrame.x + targetFrame.width - pad.right;
  const innerBottom = targetFrame.y + targetFrame.height - pad.bottom;
  const innerBounds: AutoLayoutBounds = {
    x: innerLeft,
    y: innerTop,
    width: Math.max(1, innerRight - innerLeft),
    height: Math.max(1, innerBottom - innerTop),
  };

  const existingUnion = computeBoundsUnion(
    existingChildren.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
  );
  const enterUnion = computeBoundsUnion(
    enteringChildren.map((n) => ({ x: n.x, y: n.y, width: n.width, height: n.height })),
  );

  // Case 1: Entering card(s) are ALREADY visually positioned inside the Frame below Row 0
  if (isBoxInsideBounds(enterUnion, innerBounds, tolerancePx)) {
    const combined = [...existingChildren, ...enteringChildren];
    const inferred = inferSpatialLayoutTree(combined, {
      allowNestedConstruction: false,
      tolerancePx,
      parentContentBounds: innerBounds,
    });
    if (
      inferred.kind === 'grid' &&
      inferred.columns === existingChildren.length &&
      (inferred.rows ?? 0) >= 2
    ) {
      return {
        dx: 0,
        dy: 0,
        shiftedEntering: [...enteringChildren],
        grid: inferred,
      };
    }
    return null;
  }

  // Case 2: Entering card(s) come from OUTSIDE the Frame.
  // Upgrade to Grid ONLY when:
  // (a) Row 0 is already full (adding another card horizontally exceeds innerRight), OR
  // (b) Entering batch is a matching horizontal row of exact same length as Row 0 (>= 2 cards).
  const colGap = Math.max(0, layout.columnGap ?? layout.gap);
  const firstEnterW = enteringChildren[0].width;
  const row0IsFull = existingUnion.x + existingUnion.width + colGap + firstEnterW > innerRight + tolerancePx;
  const isMatchingRowBatch =
    enteringChildren.length >= 2 && enteringChildren.length === existingChildren.length;

  if (!row0IsFull && !isMatchingRowBatch) {
    return null;
  }

  // Verify entering batch itself has consistent horizontal spacing if >= 2 items
  if (enteringChildren.length >= 2) {
    const enterHorizGap = measurePreferredAxisGap(enteringChildren, 'x');
    if (enterHorizGap === null || Math.abs(enterHorizGap - colGap) > Math.max(6, tolerancePx * 1.5)) {
      return null;
    }
  }

  const rawVertGap = enterUnion.y - (existingUnion.y + existingUnion.height);
  const maxVertSlack = innerBottom - (existingUnion.y + existingUnion.height + enterUnion.height);
  if (maxVertSlack < -tolerancePx) {
    return null;
  }
  const preferredRowGap =
    rawVertGap >= 0 && rawVertGap <= Math.max(0, maxVertSlack) && rawVertGap <= 64
      ? Math.round(rawVertGap)
      : Math.max(0, Math.min(colGap, Math.max(0, Math.floor(maxVertSlack))));

  const dx = existingUnion.x - enterUnion.x;
  const dy = existingUnion.y + existingUnion.height + preferredRowGap - enterUnion.y;
  const shiftedUnion: AutoLayoutBounds = {
    x: enterUnion.x + dx,
    y: enterUnion.y + dy,
    width: enterUnion.width,
    height: enterUnion.height,
  };
  if (!isBoxInsideBounds(shiftedUnion, innerBounds, tolerancePx)) {
    return null;
  }

  const shiftedEntering = enteringChildren.map((node) =>
    applySolvedGeometryToNode(node, node.x + dx, node.y + dy, node.width, node.height),
  );
  const combined = [...existingChildren, ...shiftedEntering];
  const inferred = inferSpatialLayoutTree(combined, {
    allowNestedConstruction: false,
    tolerancePx,
    parentContentBounds: innerBounds,
  });

  if (
    inferred.kind === 'grid' &&
    inferred.columns === existingChildren.length &&
    (inferred.rows ?? 0) >= 2
  ) {
    return {
      dx,
      dy,
      shiftedEntering,
      grid: inferred,
    };
  }

  return null;
}
