import { describe, expect, it } from 'vitest';
import type { AnimationClip } from '../src/core/document/types';
import { getPreparedAnimationClipLookup } from '../src/engines/animation/clipLookup';

const clip = (id: string) => ({ id }) as AnimationClip;

describe('prepared animation clip lookup', () => {
  it('reuses a stable lookup for the same immutable clip array', () => {
    const clips = [clip('idle'), clip('walk')];
    const first = getPreparedAnimationClipLookup(clips);
    expect(getPreparedAnimationClipLookup(clips)).toBe(first);
    expect(first.get('walk')).toBe(clips[1]);
  });

  it('isolates replaced clip arrays', () => {
    const first = [clip('idle')];
    const second = [clip('run')];
    expect(getPreparedAnimationClipLookup(first)).not.toBe(getPreparedAnimationClipLookup(second));
    expect(getPreparedAnimationClipLookup(first).has('run')).toBe(false);
  });

  it('uses one stable empty lookup for absent/empty clip lists', () => {
    expect(getPreparedAnimationClipLookup(undefined)).toBe(getPreparedAnimationClipLookup([]));
  });
});
