import { describe, expect, it } from 'vitest';
import type { NodeLayoutConfig } from '../src/core/document/types';
import {
  resolveGridCellPlacements,
  resolveGridColumnWidths,
  resolveGridRowHeights,
} from '../src/engines/layout/gridGeometry';

const customGridLayout: NodeLayoutConfig = {
  mode: 'grid',
  direction: 'row',
  wrap: 'nowrap',
  justifyContent: 'start',
  alignItems: 'stretch',
  gap: 20,
  columnGap: 20,
  rowGap: 20,
  gridColumnsMode: 'custom',
  gridTemplateColumns: '100px 2fr 1fr',
  gridRowsMode: 'custom',
  gridTemplateRows: '80px 1fr',
  padding: { top: 0, right: 0, bottom: 0, left: 0 },
};

describe('shared Grid geometry', () => {
  it('resolves custom, fractional, and fallback columns through one sizing function', () => {
    expect(resolveGridColumnWidths(customGridLayout, 500, 20)).toEqual([100, 240, 120]);
  });

  it('uses one auto-placement pass for column spans and row spans', () => {
    const children = [
      { id: 'wide', layoutChild: { gridColumnSpan: 2 } },
      { id: 'side', layoutChild: {} },
      { id: 'tall', layoutChild: { gridRowSpan: 2 } },
    ];
    const result = resolveGridCellPlacements(children, 3);

    expect(result.placements.map(({ child, rowStart, colStart, colSpan, rowSpan }) => ({
      id: child.id, rowStart, colStart, colSpan, rowSpan,
    }))).toEqual([
      { id: 'wide', rowStart: 0, colStart: 0, colSpan: 2, rowSpan: 1 },
      { id: 'side', rowStart: 0, colStart: 2, colSpan: 1, rowSpan: 1 },
      { id: 'tall', rowStart: 1, colStart: 0, colSpan: 1, rowSpan: 2 },
    ]);
    expect(result.occupiedRowCount).toBe(3);
  });

  it('shares natural, spanning, and custom row track sizing', () => {
    const placements = [
      { rowStart: 0, rowSpan: 1, naturalHeight: 30 },
      { rowStart: 0, rowSpan: 1, naturalHeight: 50 },
      { rowStart: 1, rowSpan: 2, naturalHeight: 120 },
    ];
    const rows = resolveGridRowHeights(customGridLayout, {
      placements,
      occupiedRowCount: 3,
      innerHeight: 320,
      rowGap: 20,
    });

    expect(rows.totalRows).toBe(3);
    expect(rows.heights[0]).toBe(80);
    expect(rows.heights[1]).toBeCloseTo(174.5, 4);
    expect(rows.heights[2]).toBeCloseTo(25.5, 4);
  });

  it('keeps fixed-row distribution and empty-Grid snapping behavior explicit', () => {
    const fixedLayout: NodeLayoutConfig = {
      ...customGridLayout,
      gridRowsMode: 'fixed',
      gridRows: 2,
      gridTemplateRows: undefined,
    };
    const fixed = resolveGridRowHeights(fixedLayout, {
      placements: [
        { rowStart: 0, rowSpan: 1, naturalHeight: 60 },
        { rowStart: 1, rowSpan: 1, naturalHeight: 80 },
      ],
      occupiedRowCount: 2,
      innerHeight: 260,
      rowGap: 20,
    });
    expect(fixed.heights).toEqual([120, 120]);

    const empty = resolveGridRowHeights(
      { ...customGridLayout, gridRowsMode: undefined, gridTemplateRows: undefined },
      {
        placements: [],
        occupiedRowCount: 0,
        innerHeight: 280,
        rowGap: 20,
        emptyImplicitRowHeight: 280,
      },
    );
    expect(empty.heights).toEqual([280]);
  });
});
