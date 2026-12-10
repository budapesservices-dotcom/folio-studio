import type { CssLengthValue, NodeLayoutConfig } from '../../core/document/types';

export interface GridPlacementChild {
  readonly layoutChild?: {
    readonly gridColumnSpan?: number;
    readonly gridColumnSpanFull?: boolean;
    readonly gridRowSpan?: number;
  };
}

export interface GridCellPlacement<T> {
  readonly child: T;
  readonly rowStart: number;
  readonly colStart: number;
  readonly colSpan: number;
  readonly rowSpan: number;
}

export interface GridRowSizingPlacement {
  readonly rowStart: number;
  readonly rowSpan: number;
  readonly naturalHeight: number;
}

export interface GridRowSizingOptions {
  readonly placements: readonly GridRowSizingPlacement[];
  readonly occupiedRowCount: number;
  readonly innerHeight: number;
  readonly rowGap: number;
  readonly isHugHeight?: boolean;
  /** Optional synthetic row used only to provide snapping inside an empty Grid. */
  readonly emptyImplicitRowHeight?: number;
}

export interface ResolvedGridRows {
  readonly heights: number[];
  readonly totalRows: number;
}

function resolveCssLengthToPx(
  value: CssLengthValue | undefined,
  referencePx: number,
  fallbackPx: number,
): number {
  if (!value || !Number.isFinite(value.value)) return fallbackPx;
  switch (value.unit) {
    case 'px': return value.value;
    case '%': return (value.value / 100) * referencePx;
    case 'rem':
    case 'em': return value.value * 16;
    case 'vw': return (value.value / 100) * 1440;
    case 'vh':
    case 'dvh': return (value.value / 100) * 900;
    default: return value.value;
  }
}

export function expandGridTrackTokens(template: string | undefined): string[] | null {
  const trimmed = template?.trim();
  if (!trimmed) return null;
  const repeatMatch = /^repeat\\(\\s*(\\d+)\\s*,\\s*([^)]+)\\)$/.exec(trimmed);
  const tokens = repeatMatch
    ? Array.from({ length: Math.max(1, Math.min(24, Number(repeatMatch[1]))) }, () => repeatMatch[2].trim())
    : trimmed.split(/\\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.length <= 24 ? tokens : null;
}

/** Canonical Grid column sizing shared by layout solving and canvas snapping. */
export function resolveGridColumnWidths(
  layout: Pick<NodeLayoutConfig, 'gridColumnsMode' | 'gridMinColumnWidth' | 'gridTemplateColumns' | 'gridColumns'>,
  innerWidth: number,
  colGap: number,
): number[] {
  const columnsMode = layout.gridColumnsMode ?? 'fixed';
  if (columnsMode === 'auto-fit') {
    const minCardPx = Math.max(40, resolveCssLengthToPx(layout.gridMinColumnWidth, innerWidth, 220));
    const cols = Math.max(1, Math.min(24, Math.floor((innerWidth + colGap) / (minCardPx + colGap))));
    const width = Math.max(1, (innerWidth - colGap * (cols - 1)) / cols);
    return Array.from({ length: cols }, () => width);
  }

  if (columnsMode === 'custom') {
    const tokens = expandGridTrackTokens(layout.gridTemplateColumns);
    if (tokens) {
      const available = Math.max(1, innerWidth - Math.max(0, tokens.length - 1) * colGap);
      const fixed: Array<number | null> = [];
      const weights: number[] = [];
      let usedFixed = 0;
      let totalWeight = 0;
      for (const token of tokens) {
        if (token.endsWith('fr')) {
          const raw = Number(token.slice(0, -2));
          const weight = Number.isFinite(raw) && raw > 0 ? raw : 1;
          fixed.push(null);
          weights.push(weight);
          totalWeight += weight;
        } else if (token.endsWith('px')) {
          const width = Math.max(1, Number(token.slice(0, -2)) || 100);
          fixed.push(width);
          weights.push(0);
          usedFixed += width;
        } else if (token.endsWith('%')) {
          const width = Math.max(1, (Math.max(1, Number(token.slice(0, -1)) || 50) / 100) * available);
          fixed.push(width);
          weights.push(0);
          usedFixed += width;
        } else if (token.endsWith('rem') || token.endsWith('em')) {
          const width = Math.max(0.5, Number(token.replace(/r?em$/, '')) || 10) * 16;
          fixed.push(width);
          weights.push(0);
          usedFixed += width;
        } else {
          fixed.push(null);
          weights.push(1);
          totalWeight += 1;
        }
      }
      const remaining = Math.max(1, available - usedFixed);
      return tokens.map((_, index) => {
        const width = fixed[index];
        return width !== null ? width : Math.max(1, (remaining * weights[index]) / Math.max(1, totalWeight));
      });
    }
  }

  const cols = Math.max(1, Math.min(24, Math.round(layout.gridColumns ?? 2)));
  const width = Math.max(1, (innerWidth - colGap * (cols - 1)) / cols);
  return Array.from({ length: cols }, () => width);
}

/** Canonical CSS Grid-style auto placement shared by the solver and snapping. */
export function resolveGridCellPlacements<T extends GridPlacementChild>(
  children: readonly T[],
  columnCount: number,
): { placements: GridCellPlacement<T>[]; occupiedRowCount: number } {
  const cols = Math.max(1, Math.min(24, Math.round(columnCount) || 1));
  const occupied: boolean[][] = [];
  const placements: GridCellPlacement<T>[] = [];
  const ensureRow = (row: number) => {
    while (occupied.length <= row) occupied.push(Array.from({ length: cols }, () => false));
  };
  const canPlace = (row: number, col: number, colSpan: number, rowSpan: number) => {
    if (col + colSpan > cols) return false;
    for (let dr = 0; dr < rowSpan; dr += 1) {
      ensureRow(row + dr);
      for (let dc = 0; dc < colSpan; dc += 1) {
        if (occupied[row + dr][col + dc]) return false;
      }
    }
    return true;
  };
  const markOccupied = (row: number, col: number, colSpan: number, rowSpan: number) => {
    for (let dr = 0; dr < rowSpan; dr += 1) {
      ensureRow(row + dr);
      for (let dc = 0; dc < colSpan; dc += 1) occupied[row + dr][col + dc] = true;
    }
  };

  let scanRow = 0;
  let scanCol = 0;
  const maxRows = Math.max(256, children.length * 6 + 16);
  for (const child of children) {
    const colSpan = child.layoutChild?.gridColumnSpanFull
      ? cols
      : Math.max(1, Math.min(cols, Math.round(child.layoutChild?.gridColumnSpan ?? 1)));
    const rowSpan = Math.max(1, Math.min(6, Math.round(child.layoutChild?.gridRowSpan ?? 1)));
    let placed = false;
    let row = scanRow;
    let col = scanCol;
    while (!placed && row < maxRows) {
      if (canPlace(row, col, colSpan, rowSpan)) {
        markOccupied(row, col, colSpan, rowSpan);
        placements.push({ child, rowStart: row, colStart: col, colSpan, rowSpan });
        scanRow = row;
        scanCol = col + colSpan;
        if (scanCol >= cols) {
          scanRow += 1;
          scanCol = 0;
        }
        placed = true;
      } else {
        col += 1;
        if (col >= cols) {
          row += 1;
          col = 0;
        }
      }
    }
  }

  return { placements, occupiedRowCount: occupied.length };
}

/** Resolves natural, spanning, custom, and fixed Grid row tracks from canonical placements. */
export function resolveGridRowHeights(
  layout: Pick<NodeLayoutConfig, 'gridRowsMode' | 'gridRows' | 'gridTemplateRows'>,
  options: GridRowSizingOptions,
): ResolvedGridRows {
  const {
    placements,
    occupiedRowCount,
    innerHeight,
    rowGap,
    isHugHeight = false,
    emptyImplicitRowHeight,
  } = options;
  const customTokens = layout.gridRowsMode === 'custom'
    ? expandGridTrackTokens(layout.gridTemplateRows)
    : null;
  const totalRows = Math.max(
    occupiedRowCount,
    layout.gridRowsMode === 'fixed' && layout.gridRows ? Math.round(layout.gridRows) : 0,
    customTokens?.length ?? 0,
    emptyImplicitRowHeight !== undefined ? 1 : 0,
  );
  const heights = Array.from({ length: totalRows }, () => 1);
  if (emptyImplicitRowHeight !== undefined && placements.length === 0 && totalRows === 1) {
    heights[0] = emptyImplicitRowHeight;
  }

  for (const placement of placements) {
    if (placement.rowSpan !== 1) continue;
    heights[placement.rowStart] = Math.max(
      heights[placement.rowStart] ?? 1,
      placement.naturalHeight,
    );
  }
  for (const placement of placements) {
    if (placement.rowSpan <= 1) continue;
    let spanHeight = 0;
    for (let offset = 0; offset < placement.rowSpan; offset += 1) {
      spanHeight += heights[placement.rowStart + offset] ?? 1;
    }
    spanHeight += Math.max(0, placement.rowSpan - 1) * rowGap;
    if (placement.naturalHeight > spanHeight) {
      const deficit = (placement.naturalHeight - spanHeight) / placement.rowSpan;
      for (let offset = 0; offset < placement.rowSpan; offset += 1) {
        heights[placement.rowStart + offset] = (heights[placement.rowStart + offset] ?? 1) + deficit;
      }
    }
  }

  if (!isHugHeight && totalRows > 0) {
    if (layout.gridRowsMode === 'custom' && layout.gridTemplateRows) {
      const tokens = customTokens ?? [];
      const rowCount = Math.max(tokens.length, heights.length);
      const available = Math.max(1, innerHeight - Math.max(0, rowCount - 1) * rowGap);
      const fixed: Array<number | null> = [];
      const weights: number[] = [];
      let usedFixed = 0;
      let totalWeight = 0;
      for (let row = 0; row < rowCount; row += 1) {
        const token = tokens[row] ?? 'auto';
        const natural = Math.max(1, heights[row] ?? 1);
        if (token.endsWith('fr')) {
          const raw = Number(token.slice(0, -2));
          const weight = Number.isFinite(raw) && raw > 0 ? raw : 1;
          fixed.push(null);
          weights.push(weight);
          totalWeight += weight;
        } else if (token.endsWith('px')) {
          const px = Math.max(1, Number(token.slice(0, -2)) || natural);
          fixed.push(px);
          weights.push(0);
          usedFixed += px;
        } else if (token.endsWith('%')) {
          const px = Math.max(1, (Math.max(1, Number(token.slice(0, -1)) || 50) / 100) * available);
          fixed.push(px);
          weights.push(0);
          usedFixed += px;
        } else if (token.endsWith('rem') || token.endsWith('em')) {
          const px = Math.max(0.5, Number(token.replace(/r?em$/, '')) || 2) * 16;
          fixed.push(px);
          weights.push(0);
          usedFixed += px;
        } else if (token === 'auto' || token.startsWith('minmax(')) {
          fixed.push(natural);
          weights.push(0);
          usedFixed += natural;
        } else {
          fixed.push(null);
          weights.push(1);
          totalWeight += 1;
        }
      }
      const remaining = Math.max(0, available - usedFixed);
      return {
        heights: Array.from({ length: rowCount }, (_, row) => {
          const fixedHeight = fixed[row];
          return fixedHeight !== null
            ? fixedHeight
            : Math.max(heights[row] ?? 1, (remaining * weights[row]) / Math.max(1, totalWeight), 1);
        }),
        totalRows: rowCount,
      };
    }
    if (layout.gridRowsMode === 'fixed' && (layout.gridRows ?? 0) >= 1) {
      const available = Math.max(1, innerHeight - Math.max(0, totalRows - 1) * rowGap);
      const equalHeight = Math.max(1, available / totalRows);
      const naturalSum = heights.reduce((sum, value) => sum + value, 0);
      if (naturalSum < available) {
        for (let row = 0; row < heights.length; row += 1) {
          heights[row] = Math.max(heights[row], equalHeight);
        }
      }
    }
  }
  return { heights, totalRows };
}
