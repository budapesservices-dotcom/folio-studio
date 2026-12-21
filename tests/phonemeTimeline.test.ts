import { describe, expect, it } from 'vitest';
import type { AnimationClip, ComponentDefinition, FacialPhonemeTrack, RigDefinition } from '../src/core/document/types';
import { createEmptyDocument, createInitialProject } from '../src/core/document/factory';
import { parseFlopZipArchive, serializeProjectToFlopZip } from '../src/core/persistence/flopArchive';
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

  it('round-trips authored phoneme intervals and rig references through a native .flop archive', async () => {
    const source = createInitialProject('Phoneme Archive Round Trip');
    const rig: RigDefinition = {
      id: 'face-rig',
      name: 'Face Rig',
      schemaVersion: 1,
      rootBoneId: 'face-root',
      rootAnchor: { x: 0, y: 0 },
      bones: [{
        id: 'face-root',
        name: 'Face Root',
        parentBoneId: null,
        restPose: { x: 0, y: 0, rotationDeg: 0, length: 24 },
        joint: { type: 'fixed' },
        capabilities: {},
      }],
      bindings: [],
    };
    const track: FacialPhonemeTrack = {
      id: 'face-speech-track',
      rigId: rig.id,
      coarticulationMs: 85,
      tokens: [
        { id: 'token-aa', phoneme: 'AA', startMs: 100, endMs: 240 },
        { id: 'token-m', phoneme: 'M', startMs: 220, endMs: 360 },
      ],
    };
    const page = source.pages.find((entry) => entry.id === source.activePageId);
    if (!page) throw new Error('Initial project page is missing.');
    const clip = makeClip({
      pageId: page.id,
      facialPhonemeTracks: [track],
    });
    const componentRig: RigDefinition = {
      ...rig,
      id: 'component-face-rig',
      name: 'Component Face Rig',
      rootBoneId: 'component-face-root',
      bones: [{
        ...rig.bones[0],
        id: 'component-face-root',
      }],
    };
    const componentTrack: FacialPhonemeTrack = {
      ...track,
      id: 'component-face-speech-track',
      rigId: componentRig.id,
      tokens: [
        { id: 'component-token-aa', phoneme: 'AA', startMs: 40, endMs: 180 },
        { id: 'component-token-m', phoneme: 'M', startMs: 160, endMs: 300 },
      ],
    };
    const component: ComponentDefinition = {
      id: 'component-phoneme',
      name: 'Phoneme Component',
      scope: 'global',
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
      document: {
        ...createEmptyDocument('Phoneme Component Document'),
        id: 'phoneme-component-document',
        rigs: [componentRig],
      },
      animations: [makeClip({
        id: 'component-lipsync',
        name: 'Component Lip Sync',
        pageId: 'component',
        facialPhonemeTracks: [componentTrack],
      })],
    };
    const project = {
      ...source,
      pages: source.pages.map((entry) => entry.id === page.id
        ? { ...entry, document: { ...entry.document, rigs: [rig] } }
        : entry),
      components: [component],
      animations: [clip],
    };

    const restored = await parseFlopZipArchive(await serializeProjectToFlopZip(project));

    expect(restored.formatVersion).toBe(2);
    expect(restored.pages.find((entry) => entry.id === page.id)?.document.rigs?.[0]?.id).toBe(rig.id);
    expect(restored.animations?.[0]?.facialPhonemeTracks).toEqual([track]);
    const restoredComponent = restored.components.find((entry) => entry.id === component.id);
    expect(restoredComponent?.document.rigs?.[0]?.id).toBe(componentRig.id);
    expect(restoredComponent?.animations?.[0]?.facialPhonemeTracks).toEqual([componentTrack]);
  });

});
