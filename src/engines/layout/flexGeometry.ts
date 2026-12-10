export interface FlexLineItem {
  readonly mainSize: number;
}

/**
 * Partitions Flex items using the same available-main-size and gap threshold
 * used by layout and snapping. Callers provide items in the solver's flow order.
 */
export function partitionFlexLines<T extends FlexLineItem>(
  items: readonly T[],
  mainAvailable: number,
  mainGap: number,
  wrap: boolean,
): T[][] {
  if (items.length === 0) return [];
  if (!wrap) return [[...items]];

  const safeAvailable = Number.isFinite(mainAvailable) ? Math.max(1, mainAvailable) : 1;
  const safeGap = Number.isFinite(mainGap) ? Math.max(0, mainGap) : 0;
  const lines: T[][] = [];
  let currentLine: T[] = [];
  let lineMain = 0;

  for (const item of items) {
    const itemMain = Number.isFinite(item.mainSize) ? Math.max(0, item.mainSize) : 0;
    const nextMain = currentLine.length === 0 ? itemMain : lineMain + safeGap + itemMain;
    if (currentLine.length > 0 && nextMain > safeAvailable + 0.5) {
      lines.push(currentLine);
      currentLine = [item];
      lineMain = itemMain;
    } else {
      currentLine.push(item);
      lineMain = nextMain;
    }
  }

  if (currentLine.length > 0) lines.push(currentLine);
  return lines;
}
