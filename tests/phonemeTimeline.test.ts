import { describe, expect, it } from 'vitest';
import type { AnimationClip, FacialPhonemeTrack } from '../src/core/document/types';
import {
  createPhonemeTimelineToken,
  deletePhonemeTokenFromClip,
  sampleFacialPhonemeTracksAtTime,
  updatePhonemeTrackCoarticulationInClip,
  upsertPhonemeTokenInClip,
} from '../src/engines/animation/phonemeTimeline';
import { isAnimationClip } from '../src/core/document/validation';

function makeClip(overrides: Partial<AnimationClip> = {}): AnimationClip {
  return {
    id: 'clip-lipsync',
    name: 'Lip Sync',
    pageId: 'page-main',
    durationMs: 1000,
    loop: false,
    autoplay: false,
    tracks: [],
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

describe('Facial phoneme timeline', () => {
  it('stores sorted intervals without mutating the source clip', () => {
    const clip = makeClip();
    const later = createPhonemeTimelineToken('M', 240, 360);
    const earlier = createPhonemeTimelineToken('AA', 80, 220);
    const withLater = upsertPhonemeTokenInClip(clip, 'face-rig', later);
    const result = upsertPhonemeTokenInClip(withLater, 'face-rig', earlier);

    expect(clip.facialPhonemeTracks).toBeUndefined();
    expect(result.facialPhonemeTracks?.[0].tokens.map((token) => token.phoneme)).toEqual(['AA', 'M']);
    expect(result.facialPhonemeTracks?.[0].coarticulationMs).toBe(55);
  });

  it('samples co-articulated visemes from overlapping phoneme intervals', () => {
    const tokens = [
      { id: 'aa', phoneme: 'AA' as const, startMs: 100, endMs: 220 },
      { id: 'm', phoneme: 'M' as const, startMs: 200, endMs: 320 },
    ];
    const clip = {
      ...makeClip(),
      facialPhonemeTracks: [{ id: 'face-track', rigId: 'face-rig', tokens, coarticulationMs: 55 }],
    };
    const inputs = sampleFacialPhonemeTracksAtTime(clip.facialPhonemeTracks, 230);

    expect(inputs['face-rig'].visemes?.AA).toBeGreaterThan(0);
    expect(inputs['face-rig'].visemes?.MBP).toBeGreaterThan(0);
  });

  it('supports zero co-articulation and clamps the authored window to 250ms', () => {
    const token = createPhonemeTimelineToken('AA', 100, 200);
    let clip = upsertPhonemeTokenInClip(makeClip(), 'face-rig', token);
    clip = updatePhonemeTrackCoarticulationInClip(clip, 'face-rig', 300);
    expect(clip.facialPhonemeTracks?.[0].coarticulationMs).toBe(250);
    clip = updatePhonemeTrackCoarticulationInClip(clip, 'face-rig', 0);
    expect(clip.facialPhonemeTracks?.[0].coarticulationMs).toBe(0);
    expect(sampleFacialPhonemeTracksAtTime(clip.facialPhonemeTracks, 50)['face-rig']).toBeUndefined();
  });

  it('deletes one interval while retaining other authored phonemes', () => {
    const first = createPhonemeTimelineToken('AA', 0, 100);
    const second = createPhonemeTimelineToken('M', 100, 200);
    let clip = upsertPhonemeTokenInClip(makeClip(), 'face-rig', first);
    clip = upsertPhonemeTokenInClip(clip, 'face-rig', second);
    const result = deletePhonemeTokenFromClip(clip, 'face-rig', first.id);
    expect(result.facialPhonemeTracks?.[0].tokens).toEqual([second]);
    expect(clip.facialPhonemeTracks?.[0].tokens).toHaveLength(2);
  });

  it('validates persisted phoneme tracks and deliberately allows overlap', () => {
    const validTrack: FacialPhonemeTrack = {
      id: 'face-track',
      rigId: 'face-rig',
      coarticulationMs: 55,
      tokens: [
        { id: 'aa', phoneme: 'AA', startMs: 100, endMs: 240 },
        { id: 'm', phoneme: 'M', startMs: 200, endMs: 320 },
      ],
    };
    expect(isAnimationClip(makeClip({ facialPhonemeTracks: [validTrack] }))).toBe(true);
    expect(isAnimationClip(makeClip({
      facialPhonemeTracks: [{ ...validTrack, tokens: [{ ...validTrack.tokens[0], phoneme: 'ZZ' as never }] }],
    }))).toBe(false);
    expect(isAnimationClip(makeClip({
      facialPhonemeTracks: [{ ...validTrack, coarticulationMs: 251 }],
    }))).toBe(false);
    expect(isAnimationClip(makeClip({
      facialPhonemeTracks: [{ ...validTrack, tokens: [{ ...validTrack.tokens[0], endMs: 1001 }] }],
    }))).toBe(false);
  });
});
