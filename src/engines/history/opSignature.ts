import type { AnchorRef } from '../../core/document/types';

export type OpCoalesceKind =
  | 'node-nudge'
  | 'anchor-nudge'
  | 'inspector-scrub'
  | 'timeline-scrub'
  | 'other';

export interface OpSignature {
  readonly documentId: string;
  readonly kind: OpCoalesceKind;
  readonly nodeIds?: readonly string[];
  readonly anchorRefs?: readonly AnchorRef[];
  readonly axisOrModifier?: string;
}

function encodeSegment(value: string): string {
  return encodeURIComponent(value);
}

function anchorTuple(ref: AnchorRef): string {
  return `${encodeSegment(ref.nodeId)}:${encodeSegment(ref.contourId)}:${encodeSegment(ref.pointId)}`;
}

/**
 * Produces a deterministic, runtime-only canonical `OpSignature`:
 * - `nodeIds` are deduplicated and sorted lexicographically.
 * - `anchorRefs` are deduplicated and sorted lexicographically by `nodeId:contourId:pointId`.
 * Never persisted into `.flop` documents.
 */
export function buildCanonicalOpSignature(input: OpSignature): OpSignature {
  const nodeIds = input.nodeIds
    ? Array.from(new Set(input.nodeIds)).sort()
    : undefined;

  let anchorRefs: AnchorRef[] | undefined;
  if (input.anchorRefs && input.anchorRefs.length > 0) {
    const byTuple = new Map<string, AnchorRef>();
    for (const ref of input.anchorRefs) {
      byTuple.set(anchorTuple(ref), ref);
    }
    anchorRefs = Array.from(byTuple.entries())
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, ref]) => ref);
  } else if (input.anchorRefs) {
    anchorRefs = [];
  }

  return {
    documentId: input.documentId,
    kind: input.kind,
    ...(nodeIds !== undefined ? { nodeIds } : {}),
    ...(anchorRefs !== undefined ? { anchorRefs } : {}),
    ...(input.axisOrModifier !== undefined ? { axisOrModifier: input.axisOrModifier } : {}),
  };
}

const MAX_READABLE_COALESCE_KEY_LENGTH = 200;

function fnv1a32(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Serializes an `OpSignature` into a deterministic `coalesceKey` string
 * for `deltaHistory.ts` (`pushProjectDelta` / `mergeCoalescedProjectDelta`).
 * Keys longer than 200 chars are compacted via deterministic dual 32-bit FNV-1a
 * so they always stay well within the 256-char command validation limit.
 */
export function serializeOpCoalesceKey(signature: OpSignature): string {
  const canonical = buildCanonicalOpSignature(signature);
  const nodesPart = canonical.nodeIds ? canonical.nodeIds.map(encodeSegment).join(',') : '';
  const anchorsPart = canonical.anchorRefs
    ? canonical.anchorRefs.map(anchorTuple).join(',')
    : '';
  const modPart = canonical.axisOrModifier ? `|m:${encodeSegment(canonical.axisOrModifier)}` : '';
  const raw = `op:${encodeSegment(canonical.documentId)}|${canonical.kind}|n:${nodesPart}|a:${anchorsPart}${modPart}`;
  if (raw.length <= MAX_READABLE_COALESCE_KEY_LENGTH) {
    return raw;
  }
  const docHash = fnv1a32(canonical.documentId, 0x811c9dc5);
  const hash16 = `${fnv1a32(raw, 0x811c9dc5)}${fnv1a32(raw, 0x9e3779b9)}`;
  return `op:h:${docHash}|${canonical.kind}|${hash16}`;
}
