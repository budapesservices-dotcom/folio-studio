import type {
  AnimationClip,
  FacialPhonemeTrack,
  FacialAnimationTrack,
  PhonemeTimelineToken,
} from '../../core/document/types';
import type { FacialAnimationInput, VisemeId } from './facialAnimation';
import { sampleVisemesFromPhonemes } from './facialAnimation';

function createTimelineId(prefix: string): string {
  const random = globalThis.crypto?.randomUUID?.()?.slice(0, 8)
    ?? Math.random().toString(36).slice(2, 10);
  return `${prefix}-${random}`;
}

function sortTokens(tokens: readonly PhonemeTimelineToken[]): PhonemeTimelineToken[] {
  return [...tokens].sort((a, b) =>
    a.startMs - b.startMs || a.endMs - b.endMs || a.id.localeCompare(b.id),
  );
}

/** Samples all per-rig phoneme tracks and resolves their intervals into viseme weights. */
export function sampleFacialPhonemeTracksAtTime(
  tracks: readonly FacialPhonemeTrack[] | undefined,
  timeMs: number,
): Readonly<Record<string, FacialAnimationInput>> {
  if (!tracks?.length || !Number.isFinite(timeMs)) return {};
  const output: Record<string, { visemes: Partial<Record<VisemeId, number>> }> = {};
  for (const track of tracks) {
    const sampled = sampleVisemesFromPhonemes(
      track.tokens,
      timeMs,
      track.coarticulationMs ?? 55,
    );
    const current = output[track.rigId] ?? { visemes: {} };
    for (const [viseme, weight] of Object.entries(sampled) as [VisemeId, number][]) {
      if (weight <= 0) continue;
      current.visemes[viseme] = Math.max(current.visemes[viseme] ?? 0, weight);
    }
    if (Object.keys(current.visemes).length > 0) output[track.rigId] = current;
  }
  return output;
}

/** Adds or replaces one stable phoneme interval without mutating the source clip. */
export function upsertPhonemeTokenInClip(
  clip: AnimationClip,
  rigId: string,
  token: PhonemeTimelineToken,
): AnimationClip {
  const tracks = [...(clip.facialPhonemeTracks ?? [])];
  const index = tracks.findIndex((track) => track.rigId === rigId);
  if (index < 0) {
    tracks.push({
      id: createTimelineId('facial-phoneme-track'),
      rigId,
      tokens: [token],
      coarticulationMs: 55,
    });
  } else {
    const track = tracks[index];
    const nextTokens = track.tokens.filter((item) => item.id !== token.id);
    nextTokens.push(token);
    tracks[index] = { ...track, tokens: sortTokens(nextTokens) };
  }
  return {
    ...clip,
    facialPhonemeTracks: tracks.map((track) => ({
      ...track,
      tokens: sortTokens(track.tokens),
    })),
  };
}

/** Updates co-articulation settings for one rig's facial phoneme track. */
export function updatePhonemeTrackCoarticulationInClip(
  clip: AnimationClip,
  rigId: string,
  coarticulationMs: number,
): AnimationClip {
  if (!Number.isFinite(coarticulationMs)) return clip;
  const bounded = Math.min(250, Math.max(0, coarticulationMs));
  const tracks = clip.facialPhonemeTracks ?? [];
  if (!tracks.some((track) => track.rigId === rigId)) return clip;
  return {
    ...clip,
    facialPhonemeTracks: tracks.map((track) =>
      track.rigId === rigId ? { ...track, coarticulationMs: bounded } : track,
    ),
  };
}

/** Removes one phoneme interval while preserving the remaining rig timeline. */
export function deletePhonemeTokenFromClip(
  clip: AnimationClip,
  rigId: string,
  tokenId: string,
): AnimationClip {
  const tracks = clip.facialPhonemeTracks;
  if (!tracks?.length) return clip;
  const nextTracks = tracks.map((track) =>
    track.rigId === rigId
      ? { ...track, tokens: track.tokens.filter((token) => token.id !== tokenId) }
      : track,
  );
  return { ...clip, facialPhonemeTracks: nextTracks };
}

/** Creates a unique interval token suitable for an authored .flop timeline. */
export function createPhonemeTimelineToken(
  phoneme: PhonemeTimelineToken['phoneme'],
  startMs: number,
  endMs: number,
): PhonemeTimelineToken {
  return {
    id: createTimelineId('phoneme'),
    phoneme,
    startMs,
    endMs,
  };
}
