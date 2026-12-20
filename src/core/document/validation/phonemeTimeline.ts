import { ANIMATION_PHONEME_SYMBOLS } from '../types';
import { isFiniteNumber, isRecord, isString } from './primitives';

/** Validates one clip's optional per-rig phoneme timeline without coupling it to animation track validation. */
export function isFacialPhonemeTracks(value: unknown, durationMs: number): boolean {
  if (!Array.isArray(value) || value.length > 32) return false;
  const trackIds = new Set<string>();
  const rigIds = new Set<string>();
  const supportedPhonemes = new Set<string>(ANIMATION_PHONEME_SYMBOLS);

  for (const track of value) {
    if (
      !isRecord(track) ||
      !isString(track.id) || track.id.trim().length === 0 || track.id.length > 128 ||
      !isString(track.rigId) || track.rigId.trim().length === 0 || track.rigId.length > 128 ||
      !Array.isArray(track.tokens) || track.tokens.length > 512 ||
      (track.coarticulationMs !== undefined &&
        (!isFiniteNumber(track.coarticulationMs) || track.coarticulationMs < 0 || track.coarticulationMs > 250))
    ) {
      return false;
    }
    if (trackIds.has(track.id) || rigIds.has(track.rigId)) return false;
    trackIds.add(track.id);
    rigIds.add(track.rigId);

    const tokenIds = new Set<string>();
    for (const token of track.tokens) {
      if (
        !isRecord(token) ||
        !isString(token.id) || token.id.trim().length === 0 || token.id.length > 128 ||
        !isString(token.phoneme) || !supportedPhonemes.has(token.phoneme) ||
        !isFiniteNumber(token.startMs) || token.startMs < 0 || token.startMs >= durationMs ||
        !isFiniteNumber(token.endMs) || token.endMs <= token.startMs || token.endMs > durationMs
      ) {
        return false;
      }
      if (tokenIds.has(token.id)) return false;
      tokenIds.add(token.id);
    }
  }
  return true;
}
