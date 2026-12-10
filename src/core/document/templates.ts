/**
 * Template search & highlight utilities.
 * Built-in starter templates have been removed; user-created native templates
 * are authored and stored via the Template Package V1 system (`src/core/templates/*`).
 */

export const STUDIO_TEMPLATE_CATALOG: readonly never[] = Object.freeze([]);

export function tokenizeTemplateSearch(query: string): string[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [];
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const part of normalized.split(/\s+/)) {
    if (!part || seen.has(part)) continue;
    seen.add(part);
    tokens.push(part);
  }
  return tokens;
}

export interface HighlightSegment {
  readonly text: string;
  readonly match: boolean;
}

export function splitHighlightSegments(text: string, tokens: readonly string[]): HighlightSegment[] {
  if (!text || tokens.length === 0) {
    return [{ text, match: false }];
  }
  const lower = text.toLowerCase();
  const ranges: Array<[number, number]> = [];
  for (const rawToken of tokens) {
    const token = rawToken.toLowerCase();
    if (!token) continue;
    let startIndex = 0;
    while (startIndex < lower.length) {
      const found = lower.indexOf(token, startIndex);
      if (found === -1) break;
      ranges.push([found, found + token.length]);
      startIndex = found + token.length;
    }
  }

  if (ranges.length === 0) {
    return [{ text, match: false }];
  }

  ranges.sort((a, b) => (a[0] - b[0]) || (b[1] - a[1]));
  const merged: Array<[number, number]> = [ranges[0]];
  for (let i = 1; i < ranges.length; i += 1) {
    const [start, end] = ranges[i];
    const last = merged[merged.length - 1];
    if (start <= last[1]) {
      last[1] = Math.max(last[1], end);
    } else {
      merged.push([start, end]);
    }
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), match: false });
    }
    segments.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), match: false });
  }
  return segments;
}
