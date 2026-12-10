import { describe, expect, it } from 'vitest';
import { partitionFlexLines } from '../src/engines/layout/flexGeometry';

describe('Flex line partitioning shared by layout and snapping', () => {
  it('keeps all items together when wrapping is disabled', () => {
    const items = [{ id: 'a', mainSize: 80 }, { id: 'b', mainSize: 120 }];
    expect(partitionFlexLines(items, 100, 16, false).map((line) => line.map((item) => item.id)))
      .toEqual([['a', 'b']]);
  });

  it('uses the exact available-size plus main-gap threshold for wrapped lines', () => {
    const items = [
      { id: 'a', mainSize: 80 },
      { id: 'b', mainSize: 80 },
      { id: 'c', mainSize: 81 },
      { id: 'd', mainSize: 40 },
    ];
    expect(partitionFlexLines(items, 180, 20, true).map((line) => line.map((item) => item.id)))
      .toEqual([['a', 'b'], ['c', 'd']]);
  });

  it('returns no line for an empty Flex container', () => {
    expect(partitionFlexLines([], 300, 16, true)).toEqual([]);
  });
});
