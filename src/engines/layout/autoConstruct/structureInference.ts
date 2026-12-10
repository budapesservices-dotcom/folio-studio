import type {
  DesignNode,
  LayoutAlignItems,
  LayoutDirection,
  LayoutJustifyContent,
} from '../../../core/document/types';
import { hasExplicitChildSizing } from '../childNormalization';
import { computeNodeListBounds } from './spatialAnalyzer';
import {
  AUTO_LAYOUT_NUMERIC_EPSILON_PX,
  DEFAULT_AUTO_LAYOUT_TOLERANCE_PX,
} from './types';
import type {
  AutoLayoutBounds,
  InferredFlexGroup,
  InferredFreeformGroup,
  InferredGridGroup,
  InferredLayoutNode,
  InferredLeafNode,
  InferredOverlayGroup,
  StructureInferenceOptions,
} from './types';

function roundPx(value: number): number {
  return Math.round(value * 100) / 100;
}

export function computeBoundsUnion(boxes: readonly AutoLayoutBounds[]): AutoLayoutBounds {
  if (boxes.length === 0) {
    return { x: 0, y: 0, width: 1, height: 1 };
  }
  const minX = Math.min(...boxes.map((b) => b.x));
  const minY = Math.min(...boxes.map((b) => b.y));
  const maxRight = Math.max(...boxes.map((b) => b.x + b.width));
  const maxBottom = Math.max(...boxes.map((b) => b.y + b.height));
  return {
    x: roundPx(minX),
    y: roundPx(minY),
    width: Math.max(1, roundPx(maxRight - minX)),
    height: Math.max(1, roundPx(maxBottom - minY)),
  };
}

function getStrictOverlapArea(a: AutoLayoutBounds, b: AutoLayoutBounds): {
  overlapX: number;
  overlapY: number;
  area: number;
} {
  const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (overlapX <= 2 || overlapY <= 2) {
    return { overlapX: Math.max(0, overlapX), overlapY: Math.max(0, overlapY), area: 0 };
  }
  return { overlapX, overlapY, area: overlapX * overlapY };
}

function getUnitKey(unit: InferredLayoutNode, fallbackIndex: number): string {
  if (unit.kind === 'leaf') return unit.nodeId;
  if (unit.kind === 'overlay') return `overlay:${unit.baseNodeId}`;
  return `${unit.kind}:${fallbackIndex}`;
}

export function collectInferredLeafNodes(node: InferredLayoutNode): InferredLeafNode[] {
  if (node.kind === 'leaf') return [node];
  if (node.kind === 'overlay') return [...node.children];
  return node.children.flatMap((child) => collectInferredLeafNodes(child));
}

/**
 * Groups strictly overlapping sibling nodes into atomic local Overlay or Freeform units
 * while preserving exact original paint/Z-order.
 *
 * Conservative Overlay rule:
 * - A component is classified as `'overlay'` ONLY when a single visual base layer covers
 *   every other member directly (no chained A-B-C where A and C are disjoint) with
 *   meaningful containment (>= 45% of each member's area, or >= 35% for a small badge
 *   <= 35% of base area) and `baseArea >= memberArea * 0.8`.
 * - Slight grazing overlaps or chained overlaps stay `'freeform'` so FOLIO never
 *   fabricates an Overlay from incidental touch or partial overlap.
 */
function groupOverlappingLeaves(
  items: readonly DesignNode[],
): Array<InferredLeafNode | InferredOverlayGroup | InferredFreeformGroup> {
  const leaves: InferredLeafNode[] = items.map((node) => ({
    kind: 'leaf',
    nodeId: node.id,
    node,
    bounds: {
      x: node.x,
      y: node.y,
      width: node.width,
      height: node.height,
    },
  }));

  const n = leaves.length;
  if (n <= 1) return leaves;

  const visited = new Array<boolean>(n).fill(false);
  const units: Array<InferredLeafNode | InferredOverlayGroup | InferredFreeformGroup> = [];

  for (let start = 0; start < n; start += 1) {
    if (visited[start]) continue;
    visited[start] = true;
    const queue = [start];
    const componentIndices = [start];

    while (queue.length > 0) {
      const curr = queue.shift()!;
      for (let next = 0; next < n; next += 1) {
        if (visited[next]) continue;
        const { area } = getStrictOverlapArea(leaves[curr].bounds, leaves[next].bounds);
        if (area > 0) {
          visited[next] = true;
          queue.push(next);
          componentIndices.push(next);
        }
      }
    }

    // Preserve exact original paint order (Z-order) inside every component
    componentIndices.sort((a, b) => a - b);

    if (componentIndices.length === 1) {
      units.push(leaves[componentIndices[0]]);
      continue;
    }

    const compLeaves = componentIndices.map((idx) => leaves[idx]);
    // Pick the visual base layer: largest-area non-text node (preferring earlier paint order on ties)
    let baseLeaf = compLeaves[0];
    let bestScore = -1;
    for (let idx = 0; idx < compLeaves.length; idx += 1) {
      const candidate = compLeaves[idx];
      const area = Math.max(1, candidate.bounds.width * candidate.bounds.height);
      const nonTextBonus = candidate.node.type === 'text' ? 0.5 : 1.0;
      const paintOrderBonus = 1 + (compLeaves.length - idx) * 0.001;
      const score = area * nonTextBonus * paintOrderBonus;
      if (score > bestScore) {
        bestScore = score;
        baseLeaf = candidate;
      }
    }

    const bounds = computeBoundsUnion(compLeaves.map((l) => l.bounds));
    const baseArea = Math.max(1, baseLeaf.bounds.width * baseLeaf.bounds.height);

    let isClearOverlay = true;
    for (const member of compLeaves) {
      if (member.nodeId === baseLeaf.nodeId) continue;
      const memberArea = Math.max(1, member.bounds.width * member.bounds.height);
      const overlap = getStrictOverlapArea(baseLeaf.bounds, member.bounds);
      if (overlap.area <= 0) {
        // Chained overlap: member does not directly overlap the base layer
        isClearOverlay = false;
        break;
      }
      if (baseArea < memberArea * 0.8) {
        isClearOverlay = false;
        break;
      }
      const containmentRatio = overlap.area / memberArea;
      const isSmallBadge = memberArea <= baseArea * 0.35;
      const minRequiredContainment = isSmallBadge ? 0.35 : 0.45;
      if (containmentRatio < minRequiredContainment) {
        isClearOverlay = false;
        break;
      }
    }

    if (isClearOverlay) {
      units.push({
        kind: 'overlay',
        bounds,
        baseNodeId: baseLeaf.nodeId,
        children: compLeaves,
        confidence: 0.9,
        reason: `Preserved ${compLeaves.length} overlapping layers as a local overlay composition over "${baseLeaf.node.name}".`,
      });
    } else {
      units.push({
        kind: 'freeform',
        bounds,
        children: compLeaves,
        confidence: 0.35,
        reason: `Preserved ${compLeaves.length} partially or chained overlapping layers safely as local Freeform without forcing an Overlay or Flex.`,
      });
    }
  }

  return units;
}

function partitionUnitsIntoRowBands(units: readonly InferredLayoutNode[]): InferredLayoutNode[][] {
  if (units.length === 0) return [];
  const sorted = [...units].sort((a, b) => a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x);
  const bands: Array<{ minY: number; maxY: number; items: InferredLayoutNode[] }> = [];

  for (const unit of sorted) {
    const top = unit.bounds.y;
    const bottom = unit.bounds.y + unit.bounds.height;
    const last = bands[bands.length - 1];

    if (!last) {
      bands.push({ minY: top, maxY: bottom, items: [unit] });
      continue;
    }

    const overlapY = Math.min(last.maxY, bottom) - Math.max(last.minY, top);
    const minH = Math.max(1, Math.min(last.maxY - last.minY, unit.bounds.height));
    const sharesBand = overlapY >= Math.min(6, minH * 0.35) || overlapY > 2;

    if (sharesBand) {
      last.items.push(unit);
      last.minY = Math.min(last.minY, top);
      last.maxY = Math.max(last.maxY, bottom);
    } else {
      bands.push({ minY: top, maxY: bottom, items: [unit] });
    }
  }

  return bands.map((b) => [...b.items].sort((a, b2) => a.bounds.x - b2.bounds.x || a.bounds.y - b2.bounds.y));
}

function partitionUnitsIntoColumnBands(units: readonly InferredLayoutNode[]): InferredLayoutNode[][] {
  if (units.length === 0) return [];
  const sorted = [...units].sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  const bands: Array<{ minX: number; maxX: number; items: InferredLayoutNode[] }> = [];

  for (const unit of sorted) {
    const left = unit.bounds.x;
    const right = unit.bounds.x + unit.bounds.width;
    const last = bands[bands.length - 1];

    if (!last) {
      bands.push({ minX: left, maxX: right, items: [unit] });
      continue;
    }

    const overlapX = Math.min(last.maxX, right) - Math.max(last.minX, left);
    const minW = Math.max(1, Math.min(last.maxX - last.minX, unit.bounds.width));
    const sharesBand = overlapX >= Math.min(6, minW * 0.35) || overlapX > 2;

    if (sharesBand) {
      last.items.push(unit);
      last.minX = Math.min(last.minX, left);
      last.maxX = Math.max(last.maxX, right);
    } else {
      bands.push({ minX: left, maxX: right, items: [unit] });
    }
  }

  return bands.map((b) => [...b.items].sort((a, b2) => a.bounds.y - b2.bounds.y || a.bounds.x - b2.bounds.x));
}

function detectRegular2DGrid(
  rowBands: readonly (readonly InferredLayoutNode[])[],
  colBands: readonly (readonly InferredLayoutNode[])[],
  tolerancePx: number,
): InferredGridGroup | null {
  if (rowBands.length < 2 || colBands.length < 2) return null;
  const cols = rowBands[0].length;
  if (cols < 2) return null;

  const alignTol = Math.max(4, tolerancePx);
  const gapTol = Math.max(6, tolerancePx * 1.5);

  const colGaps: number[] = [];
  for (let r = 0; r < rowBands.length; r += 1) {
    const row = rowBands[r];
    if (r < rowBands.length - 1 && row.length !== cols) return null;
    if (r === rowBands.length - 1 && (row.length < 1 || row.length > cols)) return null;

    const heights = row.map((item) => item.bounds.height);
    if (Math.max(...heights) - Math.min(...heights) > alignTol) return null;

    for (let c = 1; c < row.length; c += 1) {
      const gap = row[c].bounds.x - (row[c - 1].bounds.x + row[c - 1].bounds.width);
      if (gap < -1) return null;
      colGaps.push(gap);
    }
  }

  if (colGaps.length > 0 && Math.max(...colGaps) - Math.min(...colGaps) > gapTol) {
    return null;
  }

  // Verify column X and width alignment across rows AND uniform column width across tracks
  // (FOLIO fixed-column Grid divides content width into equal 1fr tracks).
  const columnWidths: number[] = [];
  for (let c = 0; c < cols; c += 1) {
    const colItems = rowBands
      .map((row) => row[c])
      .filter((item): item is InferredLayoutNode => item !== undefined);
    if (colItems.length === 0) continue;
    const ws = colItems.map((item) => item.bounds.width);
    columnWidths.push(ws.reduce((sum, w) => sum + w, 0) / ws.length);
    if (colItems.length < 2) continue;
    const xs = colItems.map((item) => item.bounds.x);
    if (Math.max(...xs) - Math.min(...xs) > alignTol || Math.max(...ws) - Math.min(...ws) > alignTol) {
      return null;
    }
  }
  if (columnWidths.length >= 2 && Math.max(...columnWidths) - Math.min(...columnWidths) > alignTol) {
    return null;
  }

  const rowGaps: number[] = [];
  for (let r = 1; r < rowBands.length; r += 1) {
    const prevBottom = Math.max(...rowBands[r - 1].map((it) => it.bounds.y + it.bounds.height));
    const currTop = Math.min(...rowBands[r].map((it) => it.bounds.y));
    const gap = currTop - prevBottom;
    if (gap < -1) return null;
    rowGaps.push(gap);
  }
  if (rowGaps.length > 0 && Math.max(...rowGaps) - Math.min(...rowGaps) > gapTol) {
    return null;
  }

  const columnGap =
    colGaps.length > 0
      ? Math.max(0, Math.round(colGaps.reduce((s, g) => s + g, 0) / colGaps.length))
      : 16;
  const rowGap =
    rowGaps.length > 0
      ? Math.max(0, Math.round(rowGaps.reduce((s, g) => s + g, 0) / rowGaps.length))
      : 16;

  const flatChildren = rowBands.flatMap((row) => row);
  const bounds = computeBoundsUnion(flatChildren.map((c) => c.bounds));

  return {
    kind: 'grid',
    bounds,
    columns: cols,
    rows: rowBands.length,
    columnGap,
    rowGap,
    children: flatChildren,
    confidence: 0.95,
    reason: `Detected uniform ${cols}-column × ${rowBands.length}-row Grid (columnGap ${columnGap}px, rowGap ${rowGap}px).`,
  };
}

interface EvaluatedFlexResult {
  readonly group: InferredFlexGroup;
  readonly maxErrorPx: number;
  readonly wrapperCount: number;
}

function countSynthesizedWrappers(node: InferredLayoutNode): number {
  if (node.kind === 'leaf') return 0;
  if (node.kind === 'overlay' || node.kind === 'freeform') return 1;
  return (
    1 +
    node.children.reduce((sum, child) => sum + countSynthesizedWrappers(child), 0)
  );
}

/** Counts only useful local structures, not a fallback Freeform made of unrelated leaves. */
function countMeaningfulNestedStructures(node: InferredLayoutNode): number {
  if (node.kind === 'leaf') return 0;
  if (node.kind === 'overlay') return 1;
  if (node.kind === 'freeform') {
    const nested = node.children.reduce(
      (sum, child) => sum + countMeaningfulNestedStructures(child),
      0,
    );
    const isIntentionalOverlapComposition = node.reason.includes(
      'partially or chained overlapping layers',
    );
    return nested + (isIntentionalOverlapComposition || nested > 0 ? 1 : 0);
  }
  return (
    1 +
    node.children.reduce(
      (sum, child) => sum + countMeaningfulNestedStructures(child),
      0,
    )
  );
}

function evaluateFlexSequence(
  rawChildren: readonly InferredLayoutNode[],
  direction: LayoutDirection,
  options: Required<Pick<StructureInferenceOptions, 'allowNestedConstruction' | 'maxDepth' | 'tolerancePx'>> & {
    readonly parentContentBounds?: AutoLayoutBounds;
  },
  depth: number,
): EvaluatedFlexResult | null {
  if (rawChildren.length < 2) return null;
  const isRow = direction === 'row' || direction === 'row-reverse';
  const ordered = [...rawChildren].sort((a, b) =>
    isRow
      ? a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y
      : a.bounds.y - b.bounds.y || a.bounds.x - b.bounds.x,
  );

  const mainStart = (b: AutoLayoutBounds) => (isRow ? b.x : b.y);
  const mainSize = (b: AutoLayoutBounds) => (isRow ? b.width : b.height);
  const crossStart = (b: AutoLayoutBounds) => (isRow ? b.y : b.x);
  const crossSize = (b: AutoLayoutBounds) => (isRow ? b.height : b.width);

  // Pairwise main-axis gaps
  const gaps: number[] = [];
  for (let i = 1; i < ordered.length; i += 1) {
    const prev = ordered[i - 1].bounds;
    const curr = ordered[i].bounds;
    const g = mainStart(curr) - (mainStart(prev) + mainSize(prev));
    if (g < -2) {
      return null;
    }
    gaps.push(Math.max(0, g));
  }

  // Gap-clustering sub-grouping: e.g. Navbar [Logo, ...240px..., Link1, 16px, Link2]
  // or Hero left column [Title, 12px, Paragraph, 28px, Buttons]
  if (options.allowNestedConstruction && depth < options.maxDepth && ordered.length >= 3) {
    const minGap = Math.min(...gaps);
    const maxGap = Math.max(...gaps);
    if (maxGap - minGap >= 12 && maxGap >= Math.max(16, minGap * 1.8)) {
      const splitThreshold = Math.max(minGap + 10, (minGap + maxGap) / 2);
      const clusters: InferredLayoutNode[][] = [[ordered[0]]];
      for (let i = 1; i < ordered.length; i += 1) {
        if (gaps[i - 1] >= splitThreshold) {
          clusters.push([ordered[i]]);
        } else {
          clusters[clusters.length - 1].push(ordered[i]);
        }
      }
      if (clusters.length >= 2 && clusters.length < ordered.length) {
        const builtClusters: InferredLayoutNode[] = [];
        let allSubValid = true;
        for (const cluster of clusters) {
          if (cluster.length === 1) {
            builtClusters.push(cluster[0]);
          } else {
            const sub = evaluateFlexSequence(cluster, direction, options, depth + 1);
            if (!sub) {
              allSubValid = false;
              break;
            }
            builtClusters.push(sub.group);
          }
        }
        if (allSubValid) {
          const outerClustered = evaluateFlexSequence(builtClusters, direction, options, depth + 1);
          if (outerClustered && outerClustered.maxErrorPx <= options.tolerancePx) {
            return outerClustered;
          }
        }
      }
    }
  }

  const unionBounds = computeBoundsUnion(ordered.map((c) => c.bounds));
  const unionMainStart = mainStart(unionBounds);
  const unionMainSpan = mainSize(unionBounds);
  const unionCrossStart = crossStart(unionBounds);
  const unionCrossSpan = crossSize(unionBounds);

  // Guard against diagonal pairs with zero cross-axis overlap (2 items completely offset on both axes)
  if (ordered.length === 2) {
    const a = ordered[0].bounds;
    const b = ordered[1].bounds;
    const crossOverlap =
      Math.min(crossStart(a) + crossSize(a), crossStart(b) + crossSize(b)) -
      Math.max(crossStart(a), crossStart(b));
    if (crossOverlap <= 0) {
      return null;
    }
  }

  // Evaluate main-axis placement: 'start' with uniform gap vs 'space-between'
  const avgGap =
    gaps.length > 0
      ? Math.max(0, Math.round(gaps.reduce((s, g) => s + g, 0) / gaps.length))
      : 0;

  let startCursor = unionMainStart;
  let startMainMaxErr = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    const err = Math.abs(startCursor - mainStart(ordered[i].bounds));
    if (err > startMainMaxErr) startMainMaxErr = err;
    startCursor += mainSize(ordered[i].bounds) + avgGap;
  }

  let bestJustify: LayoutJustifyContent = 'start';
  let bestGap = avgGap;
  let bestMainErr = startMainMaxErr;

  if (ordered.length >= 2) {
    const totalChildMain = ordered.reduce((s, c) => s + mainSize(c.bounds), 0);
    const totalFree = Math.max(0, unionMainSpan - totalChildMain);
    const stepBetween = totalFree / (ordered.length - 1);
    let sbCursor = unionMainStart;
    let sbMaxErr = 0;
    for (let i = 0; i < ordered.length; i += 1) {
      const err = Math.abs(sbCursor - mainStart(ordered[i].bounds));
      if (err > sbMaxErr) sbMaxErr = err;
      sbCursor += mainSize(ordered[i].bounds) + stepBetween;
    }
    const spansParentMain =
      options.parentContentBounds !== undefined &&
      Math.abs(unionMainStart - mainStart(options.parentContentBounds)) <= 2 &&
      Math.abs(unionMainStart + unionMainSpan - (mainStart(options.parentContentBounds) + mainSize(options.parentContentBounds))) <= 2;

    if (
      sbMaxErr <= options.tolerancePx &&
      (sbMaxErr < bestMainErr - 0.5 ||
        (spansParentMain && ordered.length === 2 && avgGap >= 40))
    ) {
      bestJustify = 'space-between';
      bestGap = Math.min(16, Math.max(0, Math.round(Math.min(...gaps))));
      bestMainErr = sbMaxErr;
    }
  }

  if (bestMainErr > options.tolerancePx) {
    return null;
  }

  // Evaluate cross-axis alignment ('start' | 'center' | 'end') + optional per-item alignSelf
  const alignmentCandidates: readonly LayoutAlignItems[] = ['start', 'center', 'end'];
  const getExpectedCrossStart = (align: LayoutAlignItems, itemCrossSize: number): number => {
    if (align === 'center') return unionCrossStart + Math.max(0, (unionCrossSpan - itemCrossSize) / 2);
    if (align === 'end') return unionCrossStart + Math.max(0, unionCrossSpan - itemCrossSize);
    return unionCrossStart;
  };

  let bestAlign: LayoutAlignItems = 'start';
  let bestAlignMaxErr = Infinity;
  let bestAlignedCount = -1;

  for (const candidate of alignmentCandidates) {
    let maxErr = 0;
    let alignedCount = 0;
    for (const child of ordered) {
      const expected = getExpectedCrossStart(candidate, crossSize(child.bounds));
      const err = Math.abs(expected - crossStart(child.bounds));
      if (err > maxErr) maxErr = err;
      if (err <= options.tolerancePx) alignedCount += 1;
    }
    const candidateFitsAll = maxErr <= options.tolerancePx;
    const currentFitsAll = bestAlignMaxErr <= options.tolerancePx;
    if (candidateFitsAll && !currentFitsAll) {
      bestAlign = candidate;
      bestAlignMaxErr = maxErr;
      bestAlignedCount = alignedCount;
    } else if (candidateFitsAll && currentFitsAll) {
      if (maxErr < bestAlignMaxErr - 0.25) {
        bestAlign = candidate;
        bestAlignMaxErr = maxErr;
        bestAlignedCount = alignedCount;
      }
    } else if (!currentFitsAll) {
      // Neither fits all without alignSelf: prefer highest alignedCount, keeping start->center->end order on ties
      if (alignedCount > bestAlignedCount) {
        bestAlign = candidate;
        bestAlignMaxErr = maxErr;
        bestAlignedCount = alignedCount;
      }
    }
  }

  let childAlignSelf: Record<string, LayoutAlignItems> | undefined;
  let effectiveCrossMaxErr = bestAlignMaxErr;

  if (bestAlignMaxErr > options.tolerancePx) {
    // Allow per-item alignSelf overrides only when >= 2 siblings already conform to the group's primary alignment
    if (ordered.length >= 3 && bestAlignedCount >= 2) {
      const overrides: Record<string, LayoutAlignItems> = {};
      let resolvedMaxErr = 0;
      let allMatched = true;
      for (let i = 0; i < ordered.length; i += 1) {
        const child = ordered[i];
        const baseErr = Math.abs(
          getExpectedCrossStart(bestAlign, crossSize(child.bounds)) - crossStart(child.bounds),
        );
        if (baseErr <= options.tolerancePx) {
          if (baseErr > resolvedMaxErr) resolvedMaxErr = baseErr;
          continue;
        }
        let matchedAlign: LayoutAlignItems | null = null;
        let matchedErr = Infinity;
        for (const alt of alignmentCandidates) {
          if (alt === bestAlign) continue;
          const err = Math.abs(
            getExpectedCrossStart(alt, crossSize(child.bounds)) - crossStart(child.bounds),
          );
          if (err <= options.tolerancePx && err < matchedErr) {
            matchedAlign = alt;
            matchedErr = err;
          }
        }
        if (!matchedAlign) {
          allMatched = false;
          break;
        }
        overrides[getUnitKey(child, i)] = matchedAlign;
        if (matchedErr > resolvedMaxErr) resolvedMaxErr = matchedErr;
      }
      if (allMatched) {
        childAlignSelf = overrides;
        effectiveCrossMaxErr = resolvedMaxErr;
      }
    }
  }

  if (effectiveCrossMaxErr > options.tolerancePx) {
    return null;
  }

  const maxErrorPx = roundPx(Math.max(bestMainErr, effectiveCrossMaxErr));
  const confidence = roundPx(Math.max(0.55, 1 - maxErrorPx / Math.max(10, options.tolerancePx * 4)));
  const group: InferredFlexGroup = {
    kind: 'flex',
    direction,
    bounds: unionBounds,
    gap: bestGap,
    alignItems: bestAlign,
    justifyContent: bestJustify,
    ...(childAlignSelf && Object.keys(childAlignSelf).length > 0 ? { childAlignSelf } : {}),
    children: ordered,
    confidence,
    reason: `Inferred ${isRow ? 'horizontal' : 'vertical'} Flex (${ordered.length} items, gap ${bestGap}px, align ${bestAlign}${bestJustify === 'space-between' ? ', space-between' : ''}).`,
  };

  return {
    group,
    maxErrorPx,
    wrapperCount: countSynthesizedWrappers(group),
  };
}

function makeFreeformFallback(
  units: readonly InferredLayoutNode[],
  reason: string,
): InferredFreeformGroup {
  return {
    kind: 'freeform',
    bounds: computeBoundsUnion(units.map((u) => u.bounds)),
    children: units,
    confidence: 0.25,
    reason,
  };
}

interface WhitespacePartition {
  readonly direction: LayoutDirection;
  readonly first: readonly InferredLayoutNode[];
  readonly second: readonly InferredLayoutNode[];
  readonly gap: number;
}

/**
 * Finds deterministic, full-span whitespace cuts between spatial clusters.
 * Unlike row/column bands, a cut does not require every item in a cluster to
 * share the same baseline or row. This is useful for mixed Bento-like layouts.
 */
function findWhitespacePartitions(
  units: readonly InferredLayoutNode[],
  tolerancePx: number,
): WhitespacePartition[] {
  if (units.length < 2) return [];
  const minGapPx = Math.max(4, Math.min(12, tolerancePx * 0.5));
  const partitions: WhitespacePartition[] = [];

  for (const direction of ['row', 'column'] as const) {
    const isRow = direction === 'row';
    const positioned = units
      .map((unit) => ({
        unit,
        start: isRow ? unit.bounds.x : unit.bounds.y,
        end: isRow
          ? unit.bounds.x + unit.bounds.width
          : unit.bounds.y + unit.bounds.height,
      }))
      .sort((a, b) => a.start - b.start || a.end - b.end);

    let prefixMaxEnd = positioned[0].end;
    for (let splitIndex = 1; splitIndex < positioned.length; splitIndex += 1) {
      const nextStart = positioned[splitIndex].start;
      const gap = nextStart - prefixMaxEnd;
      if (gap >= minGapPx) {
        partitions.push({
          direction,
          first: positioned.slice(0, splitIndex).map((entry) => entry.unit),
          second: positioned.slice(splitIndex).map((entry) => entry.unit),
          gap,
        });
      }
      prefixMaxEnd = Math.max(prefixMaxEnd, positioned[splitIndex].end);
    }
  }

  // Prefer clear separators, then balanced partitions. The hard cap bounds
  // recursive work on large selections without depending on object paint order.
  return partitions
    .sort(
      (a, b) =>
        b.gap - a.gap ||
        Math.min(b.first.length, b.second.length) -
          Math.min(a.first.length, a.second.length) ||
        (a.direction === 'row' ? -1 : 1),
    )
    .slice(0, 12);
}

interface WhitespaceInferenceResult {
  readonly flex?: EvaluatedFlexResult;
  readonly partialFreeform?: InferredFreeformGroup;
}

/**
 * Recovers useful local Frames from irregular overall compositions. A root
 * Flex is returned only when the two spatial clusters also align as a valid
 * outer sequence. Otherwise, already-valid inner structures are retained
 * beneath a Freeform root rather than being discarded.
 */
function inferFromWhitespacePartitions(
  units: readonly InferredLayoutNode[],
  options: Required<
    Pick<StructureInferenceOptions, 'allowNestedConstruction' | 'maxDepth' | 'tolerancePx'>
  > & { readonly parentContentBounds?: AutoLayoutBounds },
  depth: number,
): WhitespaceInferenceResult {
  if (!options.allowNestedConstruction || depth >= options.maxDepth) return {};

  let bestFlex: EvaluatedFlexResult | undefined;
  let bestPartial:
    | { readonly group: InferredFreeformGroup; readonly wrapperCount: number; readonly gap: number }
    | undefined;

  for (const partition of findWhitespacePartitions(units, options.tolerancePx)) {
    const firstBounds = computeBoundsUnion(partition.first.map((unit) => unit.bounds));
    const secondBounds = computeBoundsUnion(partition.second.map((unit) => unit.bounds));
    const first =
      partition.first.length === 1
        ? partition.first[0]
        : inferRecursive(
            partition.first,
            { ...options, parentContentBounds: firstBounds },
            depth + 1,
          );
    const second =
      partition.second.length === 1
        ? partition.second[0]
        : inferRecursive(
            partition.second,
            { ...options, parentContentBounds: secondBounds },
            depth + 1,
          );
    const children = [first, second];
    const firstHasCoherentStructure =
      partition.first.length === 1 ||
      first.kind === 'flex' ||
      first.kind === 'grid' ||
      first.kind === 'overlay' ||
      countMeaningfulNestedStructures(first) > 0;
    const secondHasCoherentStructure =
      partition.second.length === 1 ||
      second.kind === 'flex' ||
      second.kind === 'grid' ||
      second.kind === 'overlay' ||
      countMeaningfulNestedStructures(second) > 0;

    // A whitespace cut alone must never turn two or more unrelated scattered
    // leaves into a fake "single item" for an outer Flex row/column.
    if (!firstHasCoherentStructure || !secondHasCoherentStructure) continue;

    const outer = evaluateFlexSequence(children, partition.direction, options, depth);

    if (outer) {
      if (
        !bestFlex ||
        outer.maxErrorPx < bestFlex.maxErrorPx - 0.25 ||
        (Math.abs(outer.maxErrorPx - bestFlex.maxErrorPx) <= 0.25 &&
          outer.wrapperCount < bestFlex.wrapperCount)
      ) {
        bestFlex = outer;
      }
      continue;
    }

    const nestedWrapperCount = children.reduce(
      (sum, child) => sum + countMeaningfulNestedStructures(child),
      0,
    );
    if (nestedWrapperCount === 0) continue;

    const partial = makeFreeformFallback(
      children,
      `Outer composition remains Freeform, but preserved ${nestedWrapperCount} locally structured cluster(s) as nested Frames.`,
    );
    const candidate = {
      group: {
        ...partial,
        confidence: Math.min(0.7, 0.35 + nestedWrapperCount * 0.05),
      },
      wrapperCount: nestedWrapperCount,
      gap: partition.gap,
    };
    if (
      !bestPartial ||
      candidate.wrapperCount > bestPartial.wrapperCount ||
      (candidate.wrapperCount === bestPartial.wrapperCount &&
        candidate.gap > bestPartial.gap)
    ) {
      bestPartial = candidate;
    }
  }

  return {
    ...(bestFlex ? { flex: bestFlex } : {}),
    ...(bestPartial ? { partialFreeform: bestPartial.group } : {}),
  };
}

function inferRecursive(
  units: readonly InferredLayoutNode[],
  options: Required<Pick<StructureInferenceOptions, 'allowNestedConstruction' | 'maxDepth' | 'tolerancePx'>> & {
    readonly parentContentBounds?: AutoLayoutBounds;
  },
  depth: number,
): InferredLayoutNode {
  if (units.length === 0) {
    return makeFreeformFallback([], 'No in-flow layers to structure.');
  }
  if (units.length === 1) {
    return units[0];
  }

  const rowBands = partitionUnitsIntoRowBands(units);
  const colBands = partitionUnitsIntoColumnBands(units);

  // 1. Check strict regular 2D Grid (only at top/container level or clean grid sub-blocks)
  const grid = detectRegular2DGrid(rowBands, colBands, options.tolerancePx);
  if (grid) {
    return grid;
  }

  // 2. If neither axis can partition cleanly into >= 2 bands, layout is interlocked/ambiguous
  if (rowBands.length <= 1 && colBands.length <= 1) {
    return makeFreeformFallback(
      units,
      'Elements are interlocked without a clean horizontal or vertical cut; preserved as local Freeform.',
    );
  }

  // 3. Pure 1D horizontal sequence
  if (colBands.length === units.length && rowBands.length === 1) {
    const evaluated = evaluateFlexSequence(units, 'row', options, depth);
    if (evaluated) return evaluated.group;
    // Keep exploring local whitespace clusters before giving up on this 1D-looking arrangement.
  }

  // 4. Pure 1D vertical sequence
  if (rowBands.length === units.length && colBands.length === 1) {
    const evaluated = evaluateFlexSequence(units, 'column', options, depth);
    if (evaluated) return evaluated.group;
    // Keep exploring local whitespace clusters before giving up on this 1D-looking arrangement.
  }

  // 5. Flat mode requested (`allowNestedConstruction === false`): try single-axis Flex only
  if (!options.allowNestedConstruction || depth >= options.maxDepth) {
    const rowEval = evaluateFlexSequence(units, 'row', options, depth);
    const colEval = evaluateFlexSequence(units, 'column', options, depth);
    if (rowEval && colEval) {
      return rowEval.maxErrorPx < colEval.maxErrorPx ? rowEval.group : colEval.group;
    }
    if (rowEval) return rowEval.group;
    if (colEval) return colEval.group;
    return makeFreeformFallback(
      units,
      'Multi-dimensional arrangement cannot be flattened into 1D Flex without shifting layers.',
    );
  }

  // 6. Recursive XY-Cut for Multi-Level Nested Flex
  const tryPartition = (
    bands: readonly (readonly InferredLayoutNode[])[],
    outerDirection: LayoutDirection,
  ): EvaluatedFlexResult | null => {
    if (bands.length < 2) return null;
    const resolvedChildren: InferredLayoutNode[] = [];
    for (const band of bands) {
      if (band.length === 1) {
        resolvedChildren.push(band[0]);
      } else {
        const subBounds = computeBoundsUnion(band.map((u) => u.bounds));
        const sub = inferRecursive(
          band,
          { ...options, parentContentBounds: subBounds },
          depth + 1,
        );
        // Never accept an XY-cut that had to dump a multi-unit band into an ambiguous Freeform bucket
        if (sub.kind === 'freeform') {
          return null;
        }
        resolvedChildren.push(sub);
      }
    }
    return evaluateFlexSequence(resolvedChildren, outerDirection, options, depth);
  };

  const columnOfRows = tryPartition(rowBands, 'column');
  const rowOfColumns = tryPartition(colBands, 'row');

  if (columnOfRows && rowOfColumns) {
    // Prefer candidate with zero/lower error, fewer nested freeform fallbacks, then fewer wrappers
    const countFreeform = (n: InferredLayoutNode): number =>
      n.kind === 'freeform'
        ? 1
        : n.kind === 'leaf' || n.kind === 'overlay'
          ? 0
          : n.children.reduce((s, c) => s + countFreeform(c), 0);

    const colFreeforms = countFreeform(columnOfRows.group);
    const rowFreeforms = countFreeform(rowOfColumns.group);
    if (colFreeforms !== rowFreeforms) {
      return colFreeforms < rowFreeforms ? columnOfRows.group : rowOfColumns.group;
    }
    if (Math.abs(columnOfRows.maxErrorPx - rowOfColumns.maxErrorPx) > 0.5) {
      return columnOfRows.maxErrorPx < rowOfColumns.maxErrorPx
        ? columnOfRows.group
        : rowOfColumns.group;
    }
    if (columnOfRows.wrapperCount !== rowOfColumns.wrapperCount) {
      return columnOfRows.wrapperCount < rowOfColumns.wrapperCount
        ? columnOfRows.group
        : rowOfColumns.group;
    }
    return columnOfRows.group;
  }

  if (columnOfRows) return columnOfRows.group;
  if (rowOfColumns) return rowOfColumns.group;

  const whitespaceInference = inferFromWhitespacePartitions(units, options, depth);
  if (whitespaceInference.flex) {
    return whitespaceInference.flex.group;
  }
  if (whitespaceInference.partialFreeform) {
    return whitespaceInference.partialFreeform;
  }

  return makeFreeformFallback(
    units,
    'Layout pattern is ambiguous across both horizontal and vertical axes; preserved safely as Freeform.',
  );
}

/**
 * Pure, deterministic geometric Structure Inference Engine.
 * Analyzes sibling nodes' positions, sizes, spacing, centerlines, alignment, grid
 * regularity, and overlap relationships to infer an optimal layout tree:
 * - Horizontal Flex
 * - Vertical Flex
 * - Arbitrary-depth Nested Flex
 * - Strict 2D Grid
 * - Local Overlay composition
 * - Ambiguous Freeform fallback
 */
export function inferSpatialLayoutTree(
  items: readonly DesignNode[],
  options: StructureInferenceOptions = {},
): InferredLayoutNode {
  const resolvedOpts = {
    allowNestedConstruction: options.allowNestedConstruction !== false,
    maxDepth: Math.max(1, options.maxDepth ?? 4),
    tolerancePx: Math.max(
      AUTO_LAYOUT_NUMERIC_EPSILON_PX,
      options.tolerancePx ?? DEFAULT_AUTO_LAYOUT_TOLERANCE_PX,
    ),
    parentContentBounds: options.parentContentBounds ?? computeNodeListBounds(items),
  };

  if (items.length === 0) {
    return makeFreeformFallback([], 'No layers provided.');
  }

  const units = groupOverlappingLeaves(items);
  return inferRecursive(units, resolvedOpts, 0);
}

/**
 * Conservatively decides whether an unconfigured direct child in a Flex column
 * provably spans the full content width and can be promoted to `widthMode: 'fill'`
 * without altering its pixel dimensions or distorting icons, images, or rotated layers.
 */
export function shouldPromoteChildToFillWidth(
  node: DesignNode,
  parentDirection: LayoutDirection,
  parentContentBounds: AutoLayoutBounds,
  siblingCount: number,
  hasNarrowerSibling: boolean,
): boolean {
  if (parentDirection !== 'column' && parentDirection !== 'column-reverse') return false;
  if (siblingCount < 2 || !hasNarrowerSibling) return false;
  if (hasExplicitChildSizing(node)) return false;
  if (node.aspectRatioLocked) return false;
  if (Math.abs(node.rotation || 0) > 0.01) return false;
  if (node.type === 'text' || node.type === 'image' || node.type === 'ellipse' || node.type === 'path' || node.type === 'component-instance') {
    return false;
  }
  if (node.type === 'group' && node.layout?.mode !== 'flex' && node.layout?.mode !== 'grid') {
    return false;
  }
  if (node.width <= 64 && node.height <= 64) return false;

  const touchesLeft = Math.abs(node.x - parentContentBounds.x) <= 2;
  const touchesRight =
    Math.abs(node.x + node.width - (parentContentBounds.x + parentContentBounds.width)) <= 2;
  return touchesLeft && touchesRight;
}
