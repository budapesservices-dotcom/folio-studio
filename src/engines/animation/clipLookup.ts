import type { AnimationClip } from '../../core/document/types';

const EMPTY_CLIP_LOOKUP: ReadonlyMap<string, AnimationClip> = new Map();
const clipLookupCache = new WeakMap<object, ReadonlyMap<string, AnimationClip>>();

/**
 * Animation clip arrays are immutable project snapshots. Reuse their ID lookup
 * across playback ticks instead of constructing a new Map on each frame.
 */
export function getPreparedAnimationClipLookup(
  clips: readonly AnimationClip[] | undefined,
): ReadonlyMap<string, AnimationClip> {
  if (!clips || clips.length === 0) return EMPTY_CLIP_LOOKUP;
  const key = clips as object;
  const cached = clipLookupCache.get(key);
  if (cached) return cached;
  const byId = new Map<string, AnimationClip>();
  for (let i = 0; i < clips.length; i += 1) byId.set(clips[i].id, clips[i]);
  clipLookupCache.set(key, byId);
  return byId;
}
