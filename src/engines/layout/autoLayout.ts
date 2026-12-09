import type {
  BreakpointId,
  CssLengthValue,
  DesignNode,
  DesignTokenCollection,
  LayoutMode,
  NodeLayoutConfig,
  NodePadding,
} from '../../core/document/types';
import { parseAspectRatioNumeric } from '../../core/document/cssUnits';
import { isAutoLayoutContainerNode } from '../../core/document/layers';
import { resolveNodeWithTokens } from '../../core/document/tokens';
import { measureTextIntrinsicBounds } from '../../core/document/typography';
import {
  applySolvedGeometryToNode,
  isOutOfFlowPosition,
  isUnconfiguredDefaultTextNode,
} from './childNormalization';
import {
  computeFrameModeConversionWithSolver,
  type FrameModeConversionResult,
} from './frameConversion';

export { isUnconfiguredDefaultTextNode, type FrameModeConversionResult };

export const BREAKPOINT_PRESETS: Record<BreakpointId, { id: BreakpointId; label: string; width: number }> = {
  desktop: { id: 'desktop', label: 'Desktop', width: 1440 },
  tablet: { id: 'tablet', label: 'Tablet', width: 768 },
  mobile: { id: 'mobile', label: 'Mobile', width: 390 },
};

export const DEFAULT_NODE_PADDING: NodePadding = {
  top: 16,
  right: 16,
  bottom: 16,
  left: 16,
};

export function createDefaultAutoLayout(mode: 'flex' | 'grid' = 'flex'): NodeLayoutConfig {
  return {
    mode,
    direction: 'row',
    wrap: 'nowrap',
    justifyContent: 'start',
    alignItems: 'start',
    gap: 16,
    ...(mode === 'grid' ? { gridColumns: 2, columnGap: 16, rowGap: 16 } : {}),
    padding: { ...DEFAULT_NODE_PADDING },
  };
}

export function getBreakpointCanvasWidth(documentWidth: number, breakpoint: BreakpointId): number {
  if (breakpoint === 'desktop') return documentWidth;
  return Math.min(documentWidth, BREAKPOINT_PRESETS[breakpoint].width);
}

/**
 * Applies per-breakpoint responsive overrides non-destructively.
 * Tablet inherits from Desktop; Mobile inherits from Tablet then Desktop.
 */
export function resolveEffectiveNodeForBreakpoint<T extends DesignNode>(
  node: T,
  breakpoint: BreakpointId,
): T {
  if (breakpoint === 'desktop' || !node.responsive) return node;

  const tabletOverride = node.responsive.tablet;
  const mobileOverride = breakpoint === 'mobile' ? node.responsive.mobile : undefined;

  const merged = {
    ...(tabletOverride ?? {}),
    ...(mobileOverride ?? {}),
  };

  if (Object.keys(merged).length === 0) return node;

  const nextLayout = node.layout
    ? {
        ...node.layout,
        ...(merged.layoutDirection !== undefined ? { direction: merged.layoutDirection } : {}),
        ...(merged.layoutWrap !== undefined ? { wrap: merged.layoutWrap } : {}),
        ...(merged.justifyContent !== undefined ? { justifyContent: merged.justifyContent } : {}),
        ...(merged.alignItems !== undefined ? { alignItems: merged.alignItems } : {}),
        ...(merged.gridColumns !== undefined ? { gridColumns: Math.max(1, Math.round(merged.gridColumns)) } : {}),
        ...(merged.gap !== undefined ? { gap: Math.max(0, merged.gap) } : {}),
        ...(merged.padding !== undefined ? { padding: { ...merged.padding } } : {}),
      }
    : undefined;

  const hasChildOverrides =
    merged.widthMode !== undefined ||
    merged.heightMode !== undefined ||
    merged.alignSelf !== undefined ||
    merged.flexGrow !== undefined ||
    merged.gridColumnSpan !== undefined ||
    merged.gridRowSpan !== undefined;

  const nextLayoutChild = hasChildOverrides
    ? {
        ...(node.layoutChild ?? {}),
        ...(merged.widthMode !== undefined ? { widthMode: merged.widthMode } : {}),
        ...(merged.heightMode !== undefined ? { heightMode: merged.heightMode } : {}),
        ...(merged.alignSelf !== undefined ? { alignSelf: merged.alignSelf } : {}),
        ...(merged.flexGrow !== undefined ? { flexGrow: Math.max(0, merged.flexGrow) } : {}),
        ...(merged.gridColumnSpan !== undefined
          ? { gridColumnSpan: Math.max(1, Math.round(merged.gridColumnSpan)) }
          : {}),
        ...(merged.gridRowSpan !== undefined
          ? { gridRowSpan: Math.max(1, Math.round(merged.gridRowSpan)) }
          : {}),
      }
    : node.layoutChild;

  const baseResult: DesignNode = {
    ...node,
    ...(merged.visible !== undefined ? { visible: merged.visible } : {}),
    ...(merged.width !== undefined ? { width: Math.max(1, merged.width) } : {}),
    ...(merged.height !== undefined ? { height: Math.max(1, merged.height) } : {}),
    ...(nextLayout ? { layout: nextLayout } : {}),
    ...(hasChildOverrides ? { layoutChild: nextLayoutChild } : {}),
  };

  if (
    baseResult.type === 'text' &&
    (merged.fontSize !== undefined ||
      merged.lineHeight !== undefined ||
      merged.letterSpacing !== undefined ||
      merged.textAlign !== undefined ||
      merged.textWrap !== undefined)
  ) {
    return {
      ...baseResult,
      style: {
        ...baseResult.style,
        ...(merged.fontSize !== undefined ? { fontSize: Math.max(1, merged.fontSize) } : {}),
        ...(merged.lineHeight !== undefined ? { lineHeight: Math.max(0.1, merged.lineHeight) } : {}),
        ...(merged.letterSpacing !== undefined ? { letterSpacing: merged.letterSpacing } : {}),
        ...(merged.textAlign !== undefined ? { textAlign: merged.textAlign } : {}),
        ...(merged.textWrap !== undefined ? { textWrap: merged.textWrap } : {}),
      },
    } as T;
  }

  if (
    baseResult.type === 'image' &&
    (merged.objectFit !== undefined ||
      merged.objectPositionX !== undefined ||
      merged.objectPositionY !== undefined)
  ) {
    return {
      ...baseResult,
      style: {
        ...baseResult.style,
        ...(merged.objectFit !== undefined ? { fit: merged.objectFit } : {}),
        ...(merged.objectPositionX !== undefined
          ? { objectPositionX: Math.max(0, Math.min(100, merged.objectPositionX)) }
          : {}),
        ...(merged.objectPositionY !== undefined
          ? { objectPositionY: Math.max(0, Math.min(100, merged.objectPositionY)) }
          : {}),
      },
    } as T;
  }

  return baseResult as T;
}

export interface AutoLayoutComputeOptions {
  breakpoint?: BreakpointId;
  tokens?: DesignTokenCollection;
  canvasWidth?: number;
  /** When set, only solve layout for the specified container ID and its descendants. */
  onlyContainerId?: string;
}

function roundPx(value: number): number {
  return Math.round(value * 100) / 100;
}

function clampSize(value: number, min?: number, max?: number): number {
  let result = Math.max(1, value);
  if (min !== undefined && Number.isFinite(min)) result = Math.max(min, result);
  if (max !== undefined && Number.isFinite(max)) result = Math.min(max, result);
  return roundPx(result);
}

function shiftSubtree(
  nodeById: Map<string, DesignNode>,
  childrenByParent: Map<string, string[]>,
  rootId: string,
  dx: number,
  dy: number,
  visited: Set<string> = new Set([rootId]),
): void {
  if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return;
  const childIds = childrenByParent.get(rootId);
  if (!childIds) return;
  for (const childId of childIds) {
    if (visited.has(childId)) continue;
    visited.add(childId);
    const child = nodeById.get(childId);
    if (!child) continue;
    nodeById.set(childId, {
      ...child,
      x: roundPx(child.x + dx),
      y: roundPx(child.y + dy),
    });
    shiftSubtree(nodeById, childrenByParent, childId, dx, dy, visited);
  }
}

function resolveAbsolutePinnedChildren(
  container: DesignNode,
  absoluteChildren: readonly DesignNode[],
  nodeById: Map<string, DesignNode>,
  childrenByParent: Map<string, string[]>,
): void {
  if (absoluteChildren.length === 0) return;
  const pad = container.layout?.padding ?? { top: 0, right: 0, bottom: 0, left: 0 };
  const innerW = Math.max(1, container.width - pad.left - pad.right);
  const innerH = Math.max(1, container.height - pad.top - pad.bottom);

  for (const child of absoluteChildren) {
    const prev = nodeById.get(child.id) ?? child;
    const cfg = prev.layoutChild;
    const widthMode = cfg?.widthMode ?? 'fixed';
    const heightMode = cfg?.heightMode ?? 'fixed';
    const hPin = cfg?.constraints?.horizontal;
    const vPin = cfg?.constraints?.vertical;

    let nextW = prev.width;
    if (widthMode === 'fill' || hPin === 'left-right') {
      nextW = clampSize(innerW, cfg?.minWidth, cfg?.maxWidth);
    } else if (widthMode === 'relative') {
      const pct = Math.max(1, cfg?.widthPercent ?? 100) / 100;
      nextW = clampSize(innerW * pct, cfg?.minWidth, cfg?.maxWidth);
    } else {
      nextW = clampSize(prev.width, cfg?.minWidth, cfg?.maxWidth);
    }

    let nextH = prev.height;
    if (heightMode === 'fill' || vPin === 'top-bottom') {
      nextH = clampSize(innerH, cfg?.minHeight, cfg?.maxHeight);
    } else if (heightMode === 'relative') {
      const pct = Math.max(1, cfg?.heightPercent ?? 100) / 100;
      nextH = clampSize(innerH * pct, cfg?.minHeight, cfg?.maxHeight);
    } else {
      nextH = clampSize(prev.height, cfg?.minHeight, cfg?.maxHeight);
    }

    let nextX = prev.x;
    if (hPin === 'left' || hPin === 'left-right') {
      nextX = roundPx(container.x + pad.left);
    } else if (hPin === 'right') {
      nextX = roundPx(container.x + container.width - pad.right - nextW);
    } else if (hPin === 'center') {
      nextX = roundPx(container.x + (container.width - nextW) / 2);
    }

    let nextY = prev.y;
    if (vPin === 'top' || vPin === 'top-bottom') {
      nextY = roundPx(container.y + pad.top);
    } else if (vPin === 'bottom') {
      nextY = roundPx(container.y + container.height - pad.bottom - nextH);
    } else if (vPin === 'center') {
      nextY = roundPx(container.y + (container.height - nextH) / 2);
    }

    const dx = nextX - prev.x;
    const dy = nextY - prev.y;
    if (dx !== 0 || dy !== 0 || nextW !== prev.width || nextH !== prev.height) {
      nodeById.set(
        prev.id,
        applySolvedGeometryToNode(prev, nextX, nextY, Math.max(1, nextW), Math.max(1, nextH)),
      );
      shiftSubtree(nodeById, childrenByParent, prev.id, dx, dy);
    }
  }
}

function resolveCssLengthToPx(val: CssLengthValue | undefined, referencePx: number, fallbackPx: number): number {
  if (!val || !Number.isFinite(val.value)) return fallbackPx;
  switch (val.unit) {
    case 'px':
      return val.value;
    case '%':
      return (val.value / 100) * referencePx;
    case 'rem':
    case 'em':
      return val.value * 16;
    case 'vw':
      return (val.value / 100) * 1440;
    case 'vh':
    case 'dvh':
      return (val.value / 100) * 900;
    default:
      return val.value;
  }
}

function parseCustomGridTrackWidths(
  template: string | undefined,
  innerWidth: number,
  colGap: number,
): number[] | null {
  if (!template) return null;
  const trimmed = template.trim();
  if (!trimmed) return null;

  // Handle repeat(N, track) shorthand
  const repeatMatch = /^repeat\(\s*(\d+)\s*,\s*([^)]+)\)$/.exec(trimmed);
  const rawTokens = repeatMatch
    ? Array.from({ length: Math.max(1, Math.min(24, Number(repeatMatch[1]))) }, () => repeatMatch[2].trim())
    : trimmed.split(/\s+/).filter(Boolean);

  if (rawTokens.length === 0 || rawTokens.length > 24) return null;

  const totalGap = Math.max(0, rawTokens.length - 1) * colGap;
  const available = Math.max(1, innerWidth - totalGap);

  const fixedPx: Array<number | null> = [];
  const frWeights: number[] = [];
  let usedFixed = 0;
  let totalFr = 0;

  for (const token of rawTokens) {
    if (token.endsWith('fr')) {
      const weight = Number(token.slice(0, -2));
      const safeWeight = Number.isFinite(weight) && weight > 0 ? weight : 1;
      fixedPx.push(null);
      frWeights.push(safeWeight);
      totalFr += safeWeight;
    } else if (token.endsWith('px')) {
      const px = Math.max(1, Number(token.slice(0, -2)) || 100);
      fixedPx.push(px);
      frWeights.push(0);
      usedFixed += px;
    } else if (token.endsWith('%')) {
      const pct = Math.max(1, Number(token.slice(0, -1)) || 50);
      const px = Math.max(1, (pct / 100) * available);
      fixedPx.push(px);
      frWeights.push(0);
      usedFixed += px;
    } else if (token.endsWith('rem') || token.endsWith('em')) {
      const val = Math.max(0.5, Number(token.replace(/r?em$/, '')) || 10);
      const px = val * 16;
      fixedPx.push(px);
      frWeights.push(0);
      usedFixed += px;
    } else {
      // auto / minmax(...) fallback -> 1fr share
      fixedPx.push(null);
      frWeights.push(1);
      totalFr += 1;
    }
  }

  const remaining = Math.max(1, available - usedFixed);
  return rawTokens.map((_, idx) => {
    const fixed = fixedPx[idx];
    if (fixed !== null) return fixed;
    return Math.max(1, (remaining * frWeights[idx]) / Math.max(1, totalFr));
  });
}

function parseCustomGridRowHeights(
  template: string | undefined,
  innerHeight: number,
  rowGap: number,
  naturalHeights: readonly number[],
): number[] | null {
  if (!template) return null;
  const trimmed = template.trim();
  if (!trimmed) return null;

  const repeatMatch = /^repeat\(\s*(\d+)\s*,\s*([^)]+)\)$/.exec(trimmed);
  const rawTokens = repeatMatch
    ? Array.from({ length: Math.max(1, Math.min(24, Number(repeatMatch[1]))) }, () => repeatMatch[2].trim())
    : trimmed.split(/\s+/).filter(Boolean);

  if (rawTokens.length === 0 || rawTokens.length > 24) return null;

  const rowCount = Math.max(rawTokens.length, naturalHeights.length);
  const totalGap = Math.max(0, rowCount - 1) * rowGap;
  const available = Math.max(1, innerHeight - totalGap);

  const fixedPx: Array<number | null> = [];
  const frWeights: number[] = [];
  let usedFixed = 0;
  let totalFr = 0;

  for (let r = 0; r < rowCount; r += 1) {
    const token = rawTokens[r] ?? 'auto';
    const natural = Math.max(1, naturalHeights[r] ?? 1);
    if (token.endsWith('fr')) {
      const weight = Number(token.slice(0, -2));
      const safeWeight = Number.isFinite(weight) && weight > 0 ? weight : 1;
      fixedPx.push(null);
      frWeights.push(safeWeight);
      totalFr += safeWeight;
    } else if (token.endsWith('px')) {
      const px = Math.max(1, Number(token.slice(0, -2)) || natural);
      fixedPx.push(px);
      frWeights.push(0);
      usedFixed += px;
    } else if (token.endsWith('%')) {
      const pct = Math.max(1, Number(token.slice(0, -1)) || 50);
      const px = Math.max(1, (pct / 100) * available);
      fixedPx.push(px);
      frWeights.push(0);
      usedFixed += px;
    } else if (token.endsWith('rem') || token.endsWith('em')) {
      const val = Math.max(0.5, Number(token.replace(/r?em$/, '')) || 2);
      const px = val * 16;
      fixedPx.push(px);
      frWeights.push(0);
      usedFixed += px;
    } else if (token === 'auto' || token.startsWith('minmax(')) {
      fixedPx.push(natural);
      frWeights.push(0);
      usedFixed += natural;
    } else {
      fixedPx.push(null);
      frWeights.push(1);
      totalFr += 1;
    }
  }

  const remaining = Math.max(0, available - usedFixed);
  return Array.from({ length: rowCount }, (_, r) => {
    const fixed = fixedPx[r];
    if (fixed !== null) return fixed;
    const share = totalFr > 0 ? (remaining * frWeights[r]) / totalFr : 0;
    return Math.max(naturalHeights[r] ?? 1, share, 1);
  });
}

/**
 * Deterministic bounded water-filling allocator: solves `sum(clamp(t, floors[i], caps[i])) = budget`
 * in closed form across piecewise-linear breakpoints. Guarantees every item stays within
 * `[floors[i], caps[i]]` and the floored sum never exceeds `budget` whenever `sum(floors) <= budget`.
 */
function solveBoundedWaterFill(
  floors: readonly number[],
  caps: readonly number[],
  budget: number,
): number[] {
  const n = floors.length;
  if (n === 0) return [];
  const floorSum = floors.reduce((sum, v) => sum + v, 0);
  if (budget <= floorSum + 1e-6) {
    return [...floors];
  }
  const capSum = caps.reduce((sum, v) => sum + v, 0);
  if (budget >= capSum - 1e-6) {
    return [...caps];
  }

  const breakpoints = Array.from(new Set([...floors, ...caps])).sort((a, b) => a - b);
  let targetLevel = breakpoints[0];
  for (let i = 0; i < breakpoints.length - 1; i += 1) {
    const b0 = breakpoints[i];
    const b1 = breakpoints[i + 1];
    let sumAtB0 = 0;
    let sumAtB1 = 0;
    let activeCount = 0;
    for (let j = 0; j < n; j += 1) {
      const v0 = Math.max(floors[j], Math.min(caps[j], b0));
      const v1 = Math.max(floors[j], Math.min(caps[j], b1));
      sumAtB0 += v0;
      sumAtB1 += v1;
      if (floors[j] <= b0 + 1e-9 && caps[j] >= b1 - 1e-9 && b1 > b0 + 1e-9) {
        activeCount += 1;
      }
    }
    if (budget >= sumAtB0 - 1e-6 && budget <= sumAtB1 + 1e-6) {
      targetLevel = activeCount > 0 ? b0 + (budget - sumAtB0) / activeCount : b0;
      break;
    }
  }

  return floors.map((fl, j) => {
    const raw = Math.max(fl, Math.min(caps[j], targetLevel));
    const floored = Math.floor((raw + 1e-9) * 100) / 100;
    return Math.max(fl, Math.min(caps[j], floored));
  });
}

/**
 * Deterministic weighted Fill water-filling allocator following CSS Flexbox §9.7:
 * 1. Computes total active weight from the start of each pass before mutating remaining space.
 * 2. Computes all proposed shares before freezing any item or subtracting from `remaining`.
 * 3. Freezes min-violating or max-violating items according to net violation sign, then
 *    subtracts frozen sizes once per pass so remaining space is redistributed fairly to
 *    unfrozen items that can still grow.
 * 4. Guarantees non-negative finite outputs, honors all feasible min/max constraints,
 *    preserves user minimums when `sum(mins) >= budget`, stops once all items hit `max`
 *    or space is consumed, and floors unfrozen shares to 2 decimals so rounding never
 *    pushes total allocation past `budget`.
 */
function allocateWeightedFillSizes(
  weights: readonly number[],
  mins: readonly number[],
  maxes: readonly number[],
  budget: number,
): number[] {
  const n = weights.length;
  if (n === 0) return [];

  const safeBudget = Number.isFinite(budget) && budget > 0 ? budget : 0;
  const safeMins = mins.map((m) => (Number.isFinite(m) && m > 0 ? m : 1));
  const safeMaxes = maxes.map((mx, i) =>
    mx !== undefined && Number.isFinite(mx) ? Math.max(safeMins[i], mx) : Infinity,
  );
  const safeWeights = weights.map((w) => (Number.isFinite(w) && w > 0 ? w : 1));

  const totalMin = safeMins.reduce((sum, v) => sum + v, 0);
  if (safeBudget <= totalMin + 1e-6) {
    return [...safeMins];
  }

  const allFiniteMax = safeMaxes.every((m) => Number.isFinite(m));
  if (allFiniteMax) {
    const totalMax = safeMaxes.reduce((sum, v) => sum + v, 0);
    if (safeBudget >= totalMax - 1e-6) {
      return [...safeMaxes];
    }
  }

  const resolved = new Array<number>(n).fill(0);
  const frozen = new Array<boolean>(n).fill(false);
  let remaining = safeBudget;

  for (let pass = 0; pass < n; pass += 1) {
    let weightSum = 0;
    let unfrozenCount = 0;
    for (let i = 0; i < n; i += 1) {
      if (!frozen[i]) {
        weightSum += safeWeights[i];
        unfrozenCount += 1;
      }
    }
    if (unfrozenCount === 0) break;

    const shares = new Array<number>(n).fill(0);
    const clamped = new Array<number>(n).fill(0);
    let totalViolation = 0;
    for (let i = 0; i < n; i += 1) {
      if (frozen[i]) continue;
      const share =
        weightSum > 0 ? (remaining * safeWeights[i]) / weightSum : remaining / unfrozenCount;
      const bounded = Math.max(safeMins[i], Math.min(safeMaxes[i], share));
      shares[i] = share;
      clamped[i] = bounded;
      totalViolation += bounded - share;
    }

    if (Math.abs(totalViolation) <= 1e-6) {
      for (let i = 0; i < n; i += 1) {
        if (!frozen[i]) {
          const floored = Math.floor((clamped[i] + 1e-9) * 100) / 100;
          resolved[i] = Math.max(safeMins[i], Math.min(safeMaxes[i], floored));
          frozen[i] = true;
        }
      }
      break;
    }

    let frozenSumThisPass = 0;
    let frozeAny = false;
    if (totalViolation > 0) {
      for (let i = 0; i < n; i += 1) {
        if (!frozen[i] && shares[i] < safeMins[i] - 1e-9) {
          resolved[i] = safeMins[i];
          frozen[i] = true;
          frozenSumThisPass += safeMins[i];
          frozeAny = true;
        }
      }
    } else {
      for (let i = 0; i < n; i += 1) {
        if (!frozen[i] && shares[i] > safeMaxes[i] + 1e-9) {
          resolved[i] = safeMaxes[i];
          frozen[i] = true;
          frozenSumThisPass += safeMaxes[i];
          frozeAny = true;
        }
      }
    }

    if (!frozeAny) {
      for (let i = 0; i < n; i += 1) {
        if (!frozen[i]) {
          const floored = Math.floor((clamped[i] + 1e-9) * 100) / 100;
          resolved[i] = Math.max(safeMins[i], Math.min(safeMaxes[i], floored));
          frozen[i] = true;
        }
      }
      break;
    }

    remaining = Math.max(0, remaining - frozenSumThisPass);
  }

  return resolved;
}

function solveFlexContainer(
  container: DesignNode,
  allVisibleChildren: DesignNode[],
  nodeById: Map<string, DesignNode>,
  childrenByParent: Map<string, string[]>,
): void {
  const layout = container.layout;
  if (!layout || layout.mode !== 'flex') return;

  const rawFlowChildren = allVisibleChildren.filter((c) => !isOutOfFlowPosition(c.layoutChild?.position));
  const absoluteChildren = allVisibleChildren.filter((c) => isOutOfFlowPosition(c.layoutChild?.position));

  const isRow = layout.direction === 'row' || layout.direction === 'row-reverse';
  const isReverse = layout.direction === 'row-reverse' || layout.direction === 'column-reverse';
  const flowChildren = isReverse ? [...rawFlowChildren].reverse() : rawFlowChildren;
  const wrap = layout.wrap === 'wrap';
  const justify = layout.justifyContent ?? 'start';
  const align = layout.alignItems ?? 'start';
  const mainGap = Math.max(0, isRow ? (layout.columnGap ?? layout.gap) : (layout.rowGap ?? layout.gap));
  const crossGap = Math.max(0, isRow ? (layout.rowGap ?? layout.gap) : (layout.columnGap ?? layout.gap));
  const pad = layout.padding;

  const contentX = container.x + pad.left;
  const contentY = container.y + pad.top;
  const innerWidth = Math.max(1, container.width - pad.left - pad.right);
  const innerHeight = Math.max(1, container.height - pad.top - pad.bottom);
  const mainAvailable = isRow ? innerWidth : innerHeight;
  const crossAvailable = isRow ? innerHeight : innerWidth;

  const containerWidthMode = container.layoutChild?.widthMode ?? 'fixed';
  const containerHeightMode = container.layoutChild?.heightMode ?? 'fixed';

  interface FlexItem {
    node: DesignNode;
    mainSize: number;
    crossSize: number;
    isFillMain: boolean;
    isFillCross: boolean;
    isTextWidthHug: boolean;
    isTextHeightHug: boolean;
    initialResolvedWidth: number;
    grow: number;
  }

  const items: FlexItem[] = flowChildren.map((child) => {
    const latestChild = nodeById.get(child.id) ?? child;
    const childCfg = latestChild.layoutChild;
    const widthMode = childCfg?.widthMode ?? 'fixed';
    const heightMode = childCfg?.heightMode ?? 'fixed';
    const isFillMain = isRow ? widthMode === 'fill' : heightMode === 'fill';
    const isFillCross = isRow ? heightMode === 'fill' : widthMode === 'fill';
    const grow = Math.max(0, childCfg?.flexGrow ?? (isFillMain ? 1 : 0));
    const isTextWidthHug =
      latestChild.type === 'text' &&
      (widthMode === 'hug' ||
        (childCfg?.widthMode === undefined &&
          childCfg?.widthValue === undefined &&
          isUnconfiguredDefaultTextNode(latestChild)));
    const isTextHeightHug =
      latestChild.type === 'text' &&
      (heightMode === 'hug' ||
        (childCfg?.heightMode === undefined &&
          childCfg?.heightValue === undefined &&
          isUnconfiguredDefaultTextNode(latestChild)));

    let baseWidth = latestChild.width;
    if (widthMode === 'relative') {
      const pct = Math.max(1, childCfg?.widthPercent ?? 100) / 100;
      baseWidth = clampSize(innerWidth * pct, childCfg?.minWidth, childCfg?.maxWidth);
    } else if (isTextWidthHug && latestChild.type === 'text') {
      const hugMaxW =
        containerWidthMode === 'hug'
          ? container.layoutChild?.maxWidth !== undefined
            ? Math.max(1, container.layoutChild.maxWidth - pad.left - pad.right)
            : undefined
          : innerWidth;
      const intrinsic = measureTextIntrinsicBounds(latestChild.text, {
        ...latestChild.style,
        ...(hugMaxW !== undefined ? { maxWidth: hugMaxW } : {}),
      });
      const boundedW = hugMaxW !== undefined ? Math.min(hugMaxW, intrinsic.width) : intrinsic.width;
      baseWidth = clampSize(boundedW, childCfg?.minWidth, childCfg?.maxWidth);
    } else if (widthMode === 'hug') {
      baseWidth = clampSize(latestChild.width, childCfg?.minWidth, childCfg?.maxWidth);
    } else if (widthMode === 'fixed') {
      const rawW = childCfg?.widthValue?.unit === 'px' ? childCfg.widthValue.value : latestChild.width;
      baseWidth = clampSize(rawW, childCfg?.minWidth, childCfg?.maxWidth);
    }

    let baseHeight = latestChild.height;
    const ratio = parseAspectRatioNumeric(childCfg?.aspectRatio);
    if (heightMode === 'relative') {
      const pct = Math.max(1, childCfg?.heightPercent ?? 100) / 100;
      baseHeight = clampSize(innerHeight * pct, childCfg?.minHeight, childCfg?.maxHeight);
    } else if (ratio && heightMode === 'fixed') {
      baseHeight = clampSize(baseWidth / ratio, childCfg?.minHeight, childCfg?.maxHeight);
    } else if (isTextHeightHug && latestChild.type === 'text') {
      const intrinsic = measureTextIntrinsicBounds(latestChild.text, {
        ...latestChild.style,
        maxWidth: baseWidth,
      });
      baseHeight = clampSize(intrinsic.height, childCfg?.minHeight, childCfg?.maxHeight);
    } else if (heightMode === 'hug') {
      baseHeight = clampSize(latestChild.height, childCfg?.minHeight, childCfg?.maxHeight);
    } else if (heightMode === 'fixed') {
      const rawH = childCfg?.heightValue?.unit === 'px' ? childCfg.heightValue.value : latestChild.height;
      baseHeight = clampSize(rawH, childCfg?.minHeight, childCfg?.maxHeight);
    }

    return {
      node: latestChild,
      mainSize: isRow ? baseWidth : baseHeight,
      crossSize: isRow ? baseHeight : baseWidth,
      isFillMain,
      isFillCross,
      isTextWidthHug,
      isTextHeightHug,
      initialResolvedWidth: baseWidth,
      grow,
    };
  });

  // Partition into lines (single line when nowrap)
  const lines: FlexItem[][] = [];
  if (!wrap) {
    if (items.length > 0) lines.push(items);
  } else {
    let currentLine: FlexItem[] = [];
    let lineMain = 0;
    for (const item of items) {
      const nextMain = currentLine.length === 0 ? item.mainSize : lineMain + mainGap + item.mainSize;
      if (currentLine.length > 0 && nextMain > mainAvailable + 0.5) {
        lines.push(currentLine);
        currentLine = [item];
        lineMain = item.mainSize;
      } else {
        currentLine.push(item);
        lineMain = nextMain;
      }
    }
    if (currentLine.length > 0) lines.push(currentLine);
  }

  const isCrossHug = isRow ? containerHeightMode === 'hug' : containerWidthMode === 'hug';

  interface ResolvedFlexLine {
    readonly line: FlexItem[];
    readonly totalGaps: number;
    readonly lineMainSum: number;
    readonly lineActualCross: number;
  }

  const resolvedLines: ResolvedFlexLine[] = [];
  let totalUsedMainMax = 0;

  for (const line of lines) {
    const totalGaps = Math.max(0, line.length - 1) * mainGap;

    if (isRow) {
      // 1. In a bounded horizontal Flex container (fixed-width, or hug-width with maxWidth),
      // allocate remaining content width across width-hug text items using exact bounded
      // water-filling after accounting for fixed siblings, fill minimums, gaps, and each
      // child's minWidth/maxWidth. When space is genuinely insufficient (rawBudget < totalFloorW),
      // never force minReadableW past bounds, never crush text to 1px, and never silently shrink
      // fixed siblings—existing layouts keep FOLIO's overflow semantics while new transactions
      // are rejected atomically by `planLayerMoveTransaction()`.
      const rowMaxAvailable =
        containerWidthMode !== 'hug'
          ? mainAvailable
          : container.layoutChild?.maxWidth !== undefined &&
              Number.isFinite(container.layoutChild.maxWidth)
            ? Math.max(1, container.layoutChild.maxWidth - pad.left - pad.right)
            : undefined;
      if (rowMaxAvailable !== undefined) {
        const hugTextItems = line.filter(
          (item) => item.isTextWidthHug && !item.isFillMain && item.node.type === 'text',
        );
        if (hugTextItems.length > 0) {
          const nonHugNonFillMain = line.reduce(
            (sum, item) =>
              sum +
              (item.isFillMain || (item.isTextWidthHug && item.node.type === 'text')
                ? 0
                : item.mainSize),
            0,
          );
          const fillMinMain = line.reduce(
            (sum, item) =>
              sum +
              (item.isFillMain
                ? clampSize(1, item.node.layoutChild?.minWidth, item.node.layoutChild?.maxWidth)
                : 0),
            0,
          );
          const totalHugNatural = hugTextItems.reduce((sum, item) => sum + item.mainSize, 0);
          const rawBudget = rowMaxAvailable - nonHugNonFillMain - fillMinMain - totalGaps;
          if (
            nonHugNonFillMain + fillMinMain + totalHugNatural + totalGaps >
            rowMaxAvailable + 0.5
          ) {
            const floors: number[] = [];
            const caps: number[] = [];
            for (const item of hugTextItems) {
              const cfg = item.node.layoutChild;
              const naturalW = item.mainSize;
              const explicitMinW =
                cfg?.minWidth !== undefined && Number.isFinite(cfg.minWidth) && cfg.minWidth > 0
                  ? clampSize(cfg.minWidth, cfg.minWidth, cfg.maxWidth)
                  : 0;
              const fontSize = item.node.type === 'text' ? item.node.style.fontSize || 16 : 16;
              const isTextNowrap = item.node.type === 'text' && item.node.style.textWrap === 'nowrap';
              const readableFloorW = isTextNowrap
                ? naturalW
                : Math.min(naturalW, Math.max(explicitMinW, Math.ceil(fontSize * 1.5)));
              const floorW = Math.min(naturalW, Math.max(explicitMinW, readableFloorW));
              floors.push(floorW);
              caps.push(naturalW);
            }
            const totalFloorW = floors.reduce((sum, v) => sum + v, 0);
            if (totalFloorW > 0 && rawBudget >= totalFloorW - 0.5) {
              const allocatedWidths = solveBoundedWaterFill(
                floors,
                caps,
                Math.min(rawBudget, totalHugNatural),
              );
              for (let idx = 0; idx < hugTextItems.length; idx += 1) {
                const item = hugTextItems[idx];
                if (item.node.type !== 'text') continue;
                const cfg = item.node.layoutChild;
                const allocatedW = allocatedWidths[idx];
                const wrapped = measureTextIntrinsicBounds(item.node.text, {
                  ...item.node.style,
                  maxWidth: allocatedW,
                });
                item.mainSize = clampSize(
                  Math.min(allocatedW, wrapped.width),
                  cfg?.minWidth,
                  cfg?.maxWidth,
                );
                item.initialResolvedWidth = item.mainSize;
                if (item.isTextHeightHug && !item.isFillCross) {
                  item.crossSize = clampSize(wrapped.height, cfg?.minHeight, cfg?.maxHeight);
                }
              }
            }
          }
        }
      }

      // 2. Distribute remaining horizontal main-axis space to Fill items deterministically
      const fillItems = line.filter((item) => item.isFillMain);
      if (fillItems.length > 0) {
        const fixedMain = line.reduce((sum, item) => sum + (item.isFillMain ? 0 : item.mainSize), 0);
        const remainingForFill = Math.max(0, mainAvailable - fixedMain - totalGaps);
        const weights = fillItems.map((item) => (item.grow > 0 ? item.grow : 1));
        const mins = fillItems.map((item) =>
          clampSize(1, item.node.layoutChild?.minWidth, item.node.layoutChild?.maxWidth),
        );
        const maxes = fillItems.map((item, idx) => {
          const mx = item.node.layoutChild?.maxWidth;
          return mx !== undefined && Number.isFinite(mx) ? Math.max(mins[idx], mx) : Infinity;
        });
        const allocatedFill = allocateWeightedFillSizes(weights, mins, maxes, remainingForFill);
        for (let i = 0; i < fillItems.length; i += 1) {
          const cfg = fillItems[i].node.layoutChild;
          fillItems[i].mainSize = clampSize(allocatedFill[i], cfg?.minWidth, cfg?.maxWidth);
        }
      }

      // 3. Re-measure Hug-height text nodes whose width changed (e.g. Fill-width text) before computing line cross height
      for (const item of line) {
        const effectiveAlign =
          item.node.layoutChild?.alignSelf && item.node.layoutChild.alignSelf !== 'auto'
            ? item.node.layoutChild.alignSelf
            : align;
        if (item.isTextHeightHug && item.node.type === 'text') {
          const resolvedW = Math.max(1, item.mainSize);
          if (Math.abs(resolvedW - item.initialResolvedWidth) > 0.5) {
            const cfg = item.node.layoutChild;
            const intrinsicH = measureTextIntrinsicBounds(item.node.text, {
              ...item.node.style,
              maxWidth: resolvedW,
            }).height;
            item.initialResolvedWidth = resolvedW;
            if (!item.isFillCross && effectiveAlign !== 'stretch') {
              item.crossSize = clampSize(intrinsicH, cfg?.minHeight, cfg?.maxHeight);
            }
          }
        }
      }

      // 4. Resolve cross-axis (vertical) stretch / fill heights on the row
      const lineCrossTarget =
        lines.length === 1 && !isCrossHug
          ? crossAvailable
          : Math.max(...line.map((item) => item.crossSize), 1);

      for (const item of line) {
        const effectiveAlign =
          item.node.layoutChild?.alignSelf && item.node.layoutChild.alignSelf !== 'auto'
            ? item.node.layoutChild.alignSelf
            : align;
        if (item.isFillCross || effectiveAlign === 'stretch') {
          const cfg = item.node.layoutChild;
          item.crossSize = clampSize(lineCrossTarget, cfg?.minHeight, cfg?.maxHeight);
        }
      }
    } else {
      // Vertical Flex (column / column-reverse):
      // 1. Resolve cross-axis (horizontal) widths FIRST so Hug-height text nodes re-measure
      // their wrapped height at the final column width before main-axis heights are summed.
      const lineCrossTarget =
        lines.length === 1 && !isCrossHug
          ? crossAvailable
          : Math.max(...line.map((item) => item.crossSize), 1);

      for (const item of line) {
        const effectiveAlign =
          item.node.layoutChild?.alignSelf && item.node.layoutChild.alignSelf !== 'auto'
            ? item.node.layoutChild.alignSelf
            : align;
        const cfg = item.node.layoutChild;
        if (item.isFillCross || effectiveAlign === 'stretch') {
          item.crossSize = clampSize(lineCrossTarget, cfg?.minWidth, cfg?.maxWidth);
        } else if (
          item.isTextWidthHug &&
          containerWidthMode !== 'hug' &&
          item.crossSize > crossAvailable
        ) {
          item.crossSize = clampSize(crossAvailable, cfg?.minWidth, cfg?.maxWidth);
        }

        if (item.isTextHeightHug && item.node.type === 'text' && !item.isFillMain) {
          const resolvedW = Math.max(1, item.crossSize);
          if (Math.abs(resolvedW - item.initialResolvedWidth) > 0.5) {
            const intrinsicH = measureTextIntrinsicBounds(item.node.text, {
              ...item.node.style,
              maxWidth: resolvedW,
            }).height;
            item.mainSize = clampSize(intrinsicH, cfg?.minHeight, cfg?.maxHeight);
            item.initialResolvedWidth = resolvedW;
          }
        }
      }

      // 2. Distribute remaining vertical main-axis space to Fill-height items deterministically
      const fillItems = line.filter((item) => item.isFillMain);
      if (fillItems.length > 0) {
        const fixedMain = line.reduce((sum, item) => sum + (item.isFillMain ? 0 : item.mainSize), 0);
        const remainingForFill = Math.max(0, mainAvailable - fixedMain - totalGaps);
        const weights = fillItems.map((item) => (item.grow > 0 ? item.grow : 1));
        const mins = fillItems.map((item) =>
          clampSize(1, item.node.layoutChild?.minHeight, item.node.layoutChild?.maxHeight),
        );
        const maxes = fillItems.map((item, idx) => {
          const mx = item.node.layoutChild?.maxHeight;
          return mx !== undefined && Number.isFinite(mx) ? Math.max(mins[idx], mx) : Infinity;
        });
        const allocatedFill = allocateWeightedFillSizes(weights, mins, maxes, remainingForFill);
        for (let i = 0; i < fillItems.length; i += 1) {
          const cfg = fillItems[i].node.layoutChild;
          fillItems[i].mainSize = clampSize(allocatedFill[i], cfg?.minHeight, cfg?.maxHeight);
        }
      }
    }

    const lineMainSum = line.reduce((sum, item) => sum + item.mainSize, 0) + totalGaps;
    const lineActualCross = Math.max(...line.map((item) => item.crossSize), 0);
    totalUsedMainMax = Math.max(totalUsedMainMax, lineMainSum);
    resolvedLines.push({ line, totalGaps, lineMainSum, lineActualCross });
  }

  // Hug-contents (Fit Content) container size MUST be resolved BEFORE aligning and placing children
  // so center/end alignments inside a hugged Flex container align within its final content box
  // instead of pushing children outside clipped bounds using stale pre-hug dimensions.
  const totalCrossUsed =
    resolvedLines.length > 0
      ? resolvedLines.reduce((sum, l) => sum + l.lineActualCross, 0) +
        Math.max(0, resolvedLines.length - 1) * crossGap
      : 0;

  let nextContainerW = container.width;
  let nextContainerH = container.height;
  if (containerWidthMode === 'hug' && flowChildren.length > 0) {
    const contentW = isRow ? totalUsedMainMax : totalCrossUsed;
    nextContainerW = clampSize(
      contentW + pad.left + pad.right,
      container.layoutChild?.minWidth,
      container.layoutChild?.maxWidth,
    );
  }
  if (containerHeightMode === 'hug' && flowChildren.length > 0) {
    const contentH = isRow ? totalCrossUsed : totalUsedMainMax;
    nextContainerH = clampSize(
      contentH + pad.top + pad.bottom,
      container.layoutChild?.minHeight,
      container.layoutChild?.maxHeight,
    );
  }

  const effectiveInnerW = Math.max(1, nextContainerW - pad.left - pad.right);
  const effectiveInnerH = Math.max(1, nextContainerH - pad.top - pad.bottom);
  const effectiveMainAvailable = isRow ? effectiveInnerW : effectiveInnerH;
  const effectiveCrossAvailable = isRow ? effectiveInnerH : effectiveInnerW;

  let crossCursor = 0;
  for (const { line, lineMainSum, lineActualCross } of resolvedLines) {
    const freeSpace = Math.max(0, effectiveMainAvailable - lineMainSum);

    let mainCursor = 0;
    let itemStepGap = mainGap;

    if (justify === 'center') {
      mainCursor = freeSpace / 2;
    } else if (justify === 'end') {
      mainCursor = freeSpace;
    } else if (justify === 'space-between' && line.length > 1) {
      itemStepGap = mainGap + freeSpace / (line.length - 1);
    } else if (justify === 'space-around' && line.length > 0) {
      const extra = freeSpace / line.length;
      mainCursor = extra / 2;
      itemStepGap = mainGap + extra;
    } else if (justify === 'space-evenly' && line.length > 0) {
      const extra = freeSpace / (line.length + 1);
      mainCursor = extra;
      itemStepGap = mainGap + extra;
    }

    const alignBoxCross = resolvedLines.length === 1 ? effectiveCrossAvailable : lineActualCross;

    for (const item of line) {
      const effectiveAlign = item.node.layoutChild?.alignSelf && item.node.layoutChild.alignSelf !== 'auto'
        ? item.node.layoutChild.alignSelf
        : align;
      let crossOffset = 0;
      if (effectiveAlign === 'center') {
        crossOffset = Math.max(0, (alignBoxCross - item.crossSize) / 2);
      } else if (effectiveAlign === 'end') {
        crossOffset = Math.max(0, alignBoxCross - item.crossSize);
      }

      const nextX = roundPx(isRow ? contentX + mainCursor : contentX + crossCursor + crossOffset);
      const nextY = roundPx(isRow ? contentY + crossCursor + crossOffset : contentY + mainCursor);
      const nextW = roundPx(isRow ? item.mainSize : item.crossSize);
      const nextH = roundPx(isRow ? item.crossSize : item.mainSize);

      const prev = nodeById.get(item.node.id) ?? item.node;
      const dx = nextX - prev.x;
      const dy = nextY - prev.y;
      nodeById.set(
        prev.id,
        applySolvedGeometryToNode(prev, nextX, nextY, Math.max(1, nextW), Math.max(1, nextH)),
      );
      shiftSubtree(nodeById, childrenByParent, prev.id, dx, dy);

      mainCursor += item.mainSize + itemStepGap;
    }

    crossCursor += lineActualCross + crossGap;
  }

  const latestContainer = nodeById.get(container.id) ?? container;
  const resolvedContainer =
    nextContainerW !== container.width || nextContainerH !== container.height
      ? applySolvedGeometryToNode(latestContainer, latestContainer.x, latestContainer.y, nextContainerW, nextContainerH)
      : latestContainer;
  if (resolvedContainer !== latestContainer) {
    nodeById.set(container.id, resolvedContainer);
  }

  // Pin absolute children against the resolved container bounds without affecting flow siblings
  resolveAbsolutePinnedChildren(resolvedContainer, absoluteChildren, nodeById, childrenByParent);
}

function solveGridContainer(
  container: DesignNode,
  allVisibleChildren: DesignNode[],
  nodeById: Map<string, DesignNode>,
  childrenByParent: Map<string, string[]>,
): void {
  const layout = container.layout;
  if (!layout || layout.mode !== 'grid') return;

  const flowChildren = allVisibleChildren.filter((c) => !isOutOfFlowPosition(c.layoutChild?.position));
  const absoluteChildren = allVisibleChildren.filter((c) => isOutOfFlowPosition(c.layoutChild?.position));

  const colGap = Math.max(0, layout.columnGap ?? layout.gap);
  const rowGap = Math.max(0, layout.rowGap ?? layout.gap);
  const pad = layout.padding;
  const innerWidth = Math.max(1, container.width - pad.left - pad.right);

  const columnsMode = layout.gridColumnsMode ?? 'fixed';
  let trackWidths: number[];
  if (columnsMode === 'auto-fit') {
    const minCardPx = Math.max(
      40,
      resolveCssLengthToPx(layout.gridMinColumnWidth, innerWidth, 220),
    );
    const autoCols = Math.max(1, Math.min(24, Math.floor((innerWidth + colGap) / (minCardPx + colGap))));
    const cellW = Math.max(1, (innerWidth - colGap * (autoCols - 1)) / autoCols);
    trackWidths = Array.from({ length: autoCols }, () => cellW);
  } else if (columnsMode === 'custom') {
    const parsed = parseCustomGridTrackWidths(layout.gridTemplateColumns, innerWidth, colGap);
    if (parsed && parsed.length > 0) {
      trackWidths = parsed;
    } else {
      const fallbackCols = Math.max(1, Math.round(layout.gridColumns ?? 2));
      const cellW = Math.max(1, (innerWidth - colGap * (fallbackCols - 1)) / fallbackCols);
      trackWidths = Array.from({ length: fallbackCols }, () => cellW);
    }
  } else {
    const cols = Math.max(1, Math.round(layout.gridColumns ?? 2));
    const cellW = Math.max(1, (innerWidth - colGap * (cols - 1)) / cols);
    trackWidths = Array.from({ length: cols }, () => cellW);
  }

  const cols = trackWidths.length;
  const trackOffsets: number[] = [];
  let xAcc = 0;
  for (let c = 0; c < cols; c += 1) {
    trackOffsets.push(xAcc);
    xAcc += trackWidths[c] + colGap;
  }

  const align = layout.alignItems ?? 'stretch';
  const justify = layout.justifyContent ?? 'start';

  // 2D occupancy grid supporting both gridColumnSpan (including full) and gridRowSpan (Bento grids)
  interface GridCellPlacement {
    child: DesignNode;
    rowStart: number;
    colStart: number;
    colSpan: number;
    rowSpan: number;
    spanWidth: number;
    nextW: number;
    intrinsicH: number;
  }
  const occupied: boolean[][] = [];
  const placements: GridCellPlacement[] = [];

  const ensureRow = (r: number) => {
    while (occupied.length <= r) {
      occupied.push(Array.from({ length: cols }, () => false));
    }
  };

  const canPlace = (row: number, col: number, colSpan: number, rowSpan: number): boolean => {
    if (col + colSpan > cols) return false;
    for (let dr = 0; dr < rowSpan; dr += 1) {
      ensureRow(row + dr);
      for (let dc = 0; dc < colSpan; dc += 1) {
        if (occupied[row + dr][col + dc]) return false;
      }
    }
    return true;
  };

  const markOccupied = (row: number, col: number, colSpan: number, rowSpan: number): void => {
    for (let dr = 0; dr < rowSpan; dr += 1) {
      ensureRow(row + dr);
      for (let dc = 0; dc < colSpan; dc += 1) {
        occupied[row + dr][col + dc] = true;
      }
    }
  };

  let scanRow = 0;
  let scanCol = 0;
  const maxPlacementRows = Math.max(256, flowChildren.length * 6 + 16);

  for (const rawChild of flowChildren) {
    const child = nodeById.get(rawChild.id) ?? rawChild;
    const childCfg = child.layoutChild;
    const colSpan = childCfg?.gridColumnSpanFull
      ? cols
      : Math.max(1, Math.min(cols, Math.round(childCfg?.gridColumnSpan ?? 1)));
    const rowSpan = Math.max(1, Math.min(6, Math.round(childCfg?.gridRowSpan ?? 1)));

    let placed = false;
    let r = scanRow;
    let c = scanCol;
    while (!placed && r < maxPlacementRows) {
      if (canPlace(r, c, colSpan, rowSpan)) {
        markOccupied(r, c, colSpan, rowSpan);

        let spanWidth = 0;
        for (let dc = 0; dc < colSpan; dc += 1) {
          spanWidth += trackWidths[c + dc] ?? 1;
        }
        spanWidth = Math.max(1, spanWidth + colGap * (colSpan - 1));

        const widthMode = childCfg?.widthMode ?? 'fill';
        const heightMode = childCfg?.heightMode ?? 'fixed';
        const isTextWidthHug = child.type === 'text' && widthMode === 'hug';
        const isTextHeightHug =
          child.type === 'text' &&
          (heightMode === 'hug' ||
            (childCfg?.heightMode === undefined &&
              childCfg?.heightValue === undefined &&
              isUnconfiguredDefaultTextNode(child)));

        let nextW: number;
        if (widthMode === 'fixed') {
          const rawW = childCfg?.widthValue
            ? resolveCssLengthToPx(childCfg.widthValue, spanWidth, child.width)
            : child.width;
          nextW = clampSize(rawW, childCfg?.minWidth, childCfg?.maxWidth);
        } else if (widthMode === 'relative') {
          const pct = Math.max(1, childCfg?.widthPercent ?? 100) / 100;
          nextW = clampSize(spanWidth * pct, childCfg?.minWidth, childCfg?.maxWidth);
        } else if (widthMode === 'hug') {
          if (isTextWidthHug && child.type === 'text') {
            const intrinsic = measureTextIntrinsicBounds(child.text, {
              ...child.style,
              maxWidth: spanWidth,
            });
            nextW = clampSize(Math.min(spanWidth, intrinsic.width), childCfg?.minWidth, childCfg?.maxWidth);
          } else {
            nextW = clampSize(Math.min(spanWidth, child.width), childCfg?.minWidth, childCfg?.maxWidth);
          }
        } else {
          nextW = clampSize(spanWidth, childCfg?.minWidth, childCfg?.maxWidth);
        }

        const innerHeight = Math.max(1, container.height - pad.top - pad.bottom);
        const ratio = parseAspectRatioNumeric(childCfg?.aspectRatio);
        let intrinsicH: number;
        if (ratio && heightMode !== 'fill') {
          intrinsicH = clampSize(nextW / ratio, childCfg?.minHeight, childCfg?.maxHeight);
        } else if (isTextHeightHug && child.type === 'text') {
          const intrinsic = measureTextIntrinsicBounds(child.text, {
            ...child.style,
            maxWidth: nextW,
          });
          intrinsicH = clampSize(intrinsic.height, childCfg?.minHeight, childCfg?.maxHeight);
        } else if (heightMode === 'fixed' && childCfg?.heightValue) {
          const rawH = resolveCssLengthToPx(childCfg.heightValue, innerHeight, child.height);
          intrinsicH = clampSize(rawH, childCfg?.minHeight, childCfg?.maxHeight);
        } else {
          intrinsicH = clampSize(child.height, childCfg?.minHeight, childCfg?.maxHeight);
        }

        placements.push({ child, rowStart: r, colStart: c, colSpan, rowSpan, spanWidth, nextW, intrinsicH });
        scanRow = r;
        scanCol = c + colSpan;
        if (scanCol >= cols) {
          scanRow += 1;
          scanCol = 0;
        }
        placed = true;
      } else {
        c += 1;
        if (c >= cols) {
          r += 1;
          c = 0;
        }
      }
    }
  }

  const innerHeight = Math.max(1, container.height - pad.top - pad.bottom);
  const customRowTokenCount =
    layout.gridRowsMode === 'custom' && layout.gridTemplateRows
      ? (parseCustomGridRowHeights(layout.gridTemplateRows, innerHeight, rowGap, [])?.length ?? 0)
      : 0;
  const totalRows = Math.max(
    occupied.length,
    layout.gridRowsMode === 'fixed' && layout.gridRows ? Math.round(layout.gridRows) : 0,
    customRowTokenCount,
  );
  let rowHeights: number[] = Array.from({ length: totalRows }, () => 1);

  // Pass A: single-row children establish natural row heights (including aspectRatio and hug text heights)
  for (const p of placements) {
    if (p.rowSpan === 1) {
      rowHeights[p.rowStart] = Math.max(rowHeights[p.rowStart] ?? 1, p.intrinsicH);
    }
  }
  // Pass B: multi-row children expand rows proportionally if taller than summed rows
  for (const p of placements) {
    if (p.rowSpan > 1) {
      let spanH = 0;
      for (let dr = 0; dr < p.rowSpan; dr += 1) {
        spanH += rowHeights[p.rowStart + dr] ?? 1;
      }
      spanH += Math.max(0, p.rowSpan - 1) * rowGap;
      if (p.intrinsicH > spanH) {
        const deficit = (p.intrinsicH - spanH) / p.rowSpan;
        for (let dr = 0; dr < p.rowSpan; dr += 1) {
          rowHeights[p.rowStart + dr] = (rowHeights[p.rowStart + dr] ?? 1) + deficit;
        }
      }
    }
  }

  // Pass C: resolve explicit fixed or custom row tracks when container height is not hug
  if (container.layoutChild?.heightMode !== 'hug' && totalRows > 0) {
    if (layout.gridRowsMode === 'custom' && layout.gridTemplateRows) {
      const parsedRows = parseCustomGridRowHeights(
        layout.gridTemplateRows,
        innerHeight,
        rowGap,
        rowHeights,
      );
      if (parsedRows && parsedRows.length > 0) {
        rowHeights = parsedRows;
      }
    } else if (layout.gridRowsMode === 'fixed' && (layout.gridRows ?? 0) >= 1) {
      const totalRowGaps = Math.max(0, totalRows - 1) * rowGap;
      const availableRowH = Math.max(1, innerHeight - totalRowGaps);
      const equalRowH = Math.max(1, availableRowH / totalRows);
      const naturalSum = rowHeights.reduce((sum, h) => sum + h, 0);
      if (naturalSum < availableRowH) {
        rowHeights = rowHeights.map((h) => Math.max(h, equalRowH));
      }
    }
  }

  const rowOffsets: number[] = [];
  let yAcc = 0;
  for (let r = 0; r < totalRows; r += 1) {
    rowOffsets.push(yAcc);
    yAcc += rowHeights[r] + rowGap;
  }

  for (const { child, rowStart, colStart, rowSpan, spanWidth, nextW, intrinsicH } of placements) {
    const childCfg = child.layoutChild;

    let spanHeight = 0;
    for (let dr = 0; dr < rowSpan; dr += 1) {
      spanHeight += rowHeights[rowStart + dr] ?? 1;
    }
    spanHeight = Math.max(1, spanHeight + rowGap * (rowSpan - 1));

    const heightMode = childCfg?.heightMode ?? 'fixed';
    const effectiveAlign =
      childCfg?.alignSelf && childCfg.alignSelf !== 'auto' ? childCfg.alignSelf : align;
    const ratio = parseAspectRatioNumeric(childCfg?.aspectRatio);
    let nextH: number;
    if (ratio && heightMode !== 'fill') {
      nextH = clampSize(nextW / ratio, childCfg?.minHeight, childCfg?.maxHeight);
    } else if (heightMode === 'fill' || effectiveAlign === 'stretch' || rowSpan > 1) {
      nextH = clampSize(spanHeight, childCfg?.minHeight, childCfg?.maxHeight);
    } else if (heightMode === 'relative') {
      const pct = Math.max(1, childCfg?.heightPercent ?? 100) / 100;
      nextH = clampSize(spanHeight * pct, childCfg?.minHeight, childCfg?.maxHeight);
    } else {
      nextH = intrinsicH;
    }

    let cellX = container.x + pad.left + (trackOffsets[colStart] ?? 0);
    if (nextW < spanWidth) {
      if (justify === 'center') cellX += (spanWidth - nextW) / 2;
      else if (justify === 'end') cellX += spanWidth - nextW;
    }

    const rowY = container.y + pad.top + (rowOffsets[rowStart] ?? 0);
    let nextY = rowY;
    if (effectiveAlign === 'center') nextY = rowY + (spanHeight - nextH) / 2;
    else if (effectiveAlign === 'end') nextY = rowY + (spanHeight - nextH);

    const prev = nodeById.get(child.id) ?? child;
    const nextCellX = roundPx(cellX);
    const nextCellY = roundPx(nextY);
    const dx = nextCellX - prev.x;
    const dy = nextCellY - prev.y;
    nodeById.set(
      prev.id,
      applySolvedGeometryToNode(prev, nextCellX, nextCellY, nextW, nextH),
    );
    shiftSubtree(nodeById, childrenByParent, prev.id, dx, dy);
  }

  const latest = nodeById.get(container.id) ?? container;
  let nextContainerW = latest.width;
  let nextContainerH = latest.height;
  if (container.layoutChild?.widthMode === 'hug' && placements.length > 0) {
    const maxUsedRight = Math.max(
      ...placements.map((p) => (trackOffsets[p.colStart] ?? 0) + p.nextW),
      1,
    );
    nextContainerW = clampSize(
      maxUsedRight + pad.left + pad.right,
      container.layoutChild?.minWidth,
      container.layoutChild?.maxWidth,
    );
  }
  if (container.layoutChild?.heightMode === 'hug' && totalRows > 0) {
    const usedH = yAcc - rowGap + pad.top + pad.bottom;
    nextContainerH = clampSize(
      usedH,
      container.layoutChild?.minHeight,
      container.layoutChild?.maxHeight,
    );
  }

  const resolvedContainer =
    nextContainerW !== latest.width || nextContainerH !== latest.height
      ? applySolvedGeometryToNode(latest, latest.x, latest.y, nextContainerW, nextContainerH)
      : latest;
  if (resolvedContainer !== latest) {
    nodeById.set(container.id, resolvedContainer);
  }

  resolveAbsolutePinnedChildren(resolvedContainer, absoluteChildren, nodeById, childrenByParent);
}

/**
 * Pure, framework-independent deterministic 2-Pass Framer Auto-Layout + Responsive + Token solver.
 * Pass 1 (Bottom-Up): resolves nested `hug` (Fit Content) intrinsic bounds from leaf containers upward.
 * Pass 2 (Top-Down): distributes `fill` (fr), `relative` (%), `space-evenly`, and `absolute` pins downward.
 *
 * V2.3 CSS-Native Visual Transform Contract (Slot Sizing Rule):
 * Persistent visual transforms (`scaleX`, `scaleY`, `visualOffset`, `rotation`) operate strictly on
 * Visual Layer 2 and intentionally do NOT alter normal-flow slot dimensions (`width`, `height`, `gap`,
 * or `padding`) reserved by parent Stack/Grid containers. This guarantees 1:1 layout parity with native
 * CSS `transform: scale()` / `translate()` across Canvas, Live Preview, HTML/CSS, and React TSX.
 */
export function computeAutoLayoutNodes(
  nodes: readonly DesignNode[],
  options: AutoLayoutComputeOptions = {},
): DesignNode[] {
  const breakpoint = options.breakpoint ?? 'desktop';
  const tokens = options.tokens;

  // Fast scan: check whether any node actually requires token resolution,
  // responsive overrides, or flex/grid auto-layout solving.
  let hasAnyLayout = false;
  let hasAnyTokenOrResponsive = false;
  const checkResponsive = breakpoint !== 'desktop';
  for (let i = 0; i < nodes.length; i += 1) {
    const raw = nodes[i];
    if (!hasAnyLayout && isAutoLayoutContainerNode(raw)) {
      hasAnyLayout = true;
    }
    if (!hasAnyTokenOrResponsive) {
      if ((tokens && raw.tokenBindings) || (checkResponsive && raw.responsive)) {
        hasAnyTokenOrResponsive = true;
      }
    }
    if (hasAnyLayout && hasAnyTokenOrResponsive) break;
  }

  if (!hasAnyLayout && !hasAnyTokenOrResponsive) {
    return nodes as DesignNode[];
  }

  const working: DesignNode[] = nodes.map((raw) => {
    const withTokens = tokens && raw.tokenBindings ? resolveNodeWithTokens(raw, tokens) : raw;
    const withResponsive = checkResponsive && withTokens.responsive
      ? resolveEffectiveNodeForBreakpoint(withTokens, breakpoint)
      : withTokens;
    // Clamp top-level Auto-Layout containers to active preview width on tablet/mobile
    if (
      options.canvasWidth !== undefined &&
      breakpoint !== 'desktop' &&
      !withResponsive.parentId &&
      isAutoLayoutContainerNode(withResponsive) &&
      withResponsive.width > options.canvasWidth - 32
    ) {
      return {
        ...withResponsive,
        x: Math.min(withResponsive.x, 16),
        width: Math.max(120, options.canvasWidth - 32),
      };
    }
    return withResponsive;
  });

  if (!hasAnyLayout) {
    return working;
  }

  const nodeById = new Map<string, DesignNode>(working.map((node) => [node.id, node]));
  const childrenByParent = new Map<string, string[]>();

  for (const node of working) {
    if (node.parentId && nodeById.has(node.parentId)) {
      const list = childrenByParent.get(node.parentId) ?? [];
      list.push(node.id);
      childrenByParent.set(node.parentId, list);
    }
  }

  const solveContainerNode = (containerId: string) => {
    const container = nodeById.get(containerId);
    if (!isAutoLayoutContainerNode(container)) return;
    const childIds = childrenByParent.get(containerId) ?? [];
    const visibleChildren = childIds
      .map((id) => nodeById.get(id))
      .filter((child): child is DesignNode => child !== undefined && child.visible && child.onCanvas !== false);
    if (visibleChildren.length === 0) return;

    if (container.layout.mode === 'flex') {
      solveFlexContainer(container, visibleChildren, nodeById, childrenByParent);
    } else if (container.layout.mode === 'grid') {
      solveGridContainer(container, visibleChildren, nodeById, childrenByParent);
    }
  };

  // Pass 1 (Bottom-Up): measure nested Fit-Content (hug) containers first so parents see accurate intrinsic sizes
  const solveIntrinsicBottomUp = (containerId: string, visited: Set<string>) => {
    if (visited.has(containerId)) return;
    visited.add(containerId);
    const childIds = childrenByParent.get(containerId) ?? [];
    for (const childId of childIds) {
      solveIntrinsicBottomUp(childId, visited);
    }
    const container = nodeById.get(containerId);
    if (
      isAutoLayoutContainerNode(container) &&
      (container.layoutChild?.widthMode === 'hug' || container.layoutChild?.heightMode === 'hug')
    ) {
      solveContainerNode(containerId);
    }
  };

  // Pass 2 (Top-Down): distribute Fill (fr), Relative (%), alignment, and Absolute pins downward
  const solveTopDown = (containerId: string, visited: Set<string>) => {
    if (visited.has(containerId)) return;
    visited.add(containerId);
    solveContainerNode(containerId);
    const childIds = childrenByParent.get(containerId) ?? [];
    if (childIds.length === 0) return;

    const preChildSizes = childIds.map((childId) => {
      const child = nodeById.get(childId);
      return child ? { id: childId, width: child.width, height: child.height } : null;
    });

    for (const childId of childIds) {
      solveTopDown(childId, visited);
    }

    const childSizeChanged = preChildSizes.some((before) => {
      if (!before) return false;
      const after = nodeById.get(before.id);
      if (!after) return false;
      return (
        Math.abs(after.width - before.width) > 0.5 ||
        Math.abs(after.height - before.height) > 0.5
      );
    });

    if (childSizeChanged) {
      solveContainerNode(containerId);
    }
  };

  const roots = options.onlyContainerId
    ? [options.onlyContainerId]
    : working
        .filter((node) => !node.parentId || !nodeById.has(node.parentId))
        .map((node) => node.id);

  const visitedBottomUp = new Set<string>();
  for (const rootId of roots) {
    solveIntrinsicBottomUp(rootId, visitedBottomUp);
  }

  const visitedTopDown = new Set<string>();
  for (const rootId of roots) {
    solveTopDown(rootId, visitedTopDown);
  }

  return nodes.map((original) => nodeById.get(original.id) ?? original);
}

/**
 * Computes canonical desktop Auto-Layout coordinates for committing to the AST
 * via Native Command Engine (`node.update-many`).
 */
export function applyAutoLayoutToNodes(
  nodes: readonly DesignNode[],
  containerId?: string,
  tokens?: DesignTokenCollection,
): DesignNode[] {
  const solved = computeAutoLayoutNodes(nodes, {
    breakpoint: 'desktop',
    tokens,
    onlyContainerId: containerId,
  });
  // Preserve original tokenBindings & literal styles while committing solved x/y/width/height
  // and scaled PathNode vector geometry when dimensions change.
  return nodes.map((original, index) => {
    const computed = solved[index];
    return applySolvedGeometryToNode(
      original,
      computed.x,
      computed.y,
      computed.width,
      computed.height,
    );
  });
}

/**
 * Pure deterministic converter for switching a Frame between Freeform ('none'),
 * Stack ('flex'), and Grid ('grid').
 */
export function computeFrameModeConversion(
  nodes: readonly DesignNode[],
  containerId: string,
  targetMode: LayoutMode,
  tokens?: DesignTokenCollection,
): FrameModeConversionResult | null {
  return computeFrameModeConversionWithSolver(
    nodes,
    containerId,
    targetMode,
    applyAutoLayoutToNodes,
    tokens,
  );
}
