import { describe, expect, it } from 'vitest';
import { getPrototypeNodePathDelta } from '../src/engines/canvas/canvasTypes';

describe('Prototype Canvas pointer path boundaries', () => {
  it('filters containing nodes when the pointer remains inside one instance', () => {
    expect(getPrototypeNodePathDelta(
      ['button', 'navigation'],
      ['icon', 'button', 'navigation'],
      'page:home/hero-a',
      'page:home/hero-a',
    )).toEqual([]);
    expect(getPrototypeNodePathDelta(
      ['button', 'navigation'],
      ['icon', 'navigation'],
      'page:home/hero-a',
      'page:home/hero-a',
    )).toEqual(['button']);
  });

  it('treats equal master node IDs in different Component Instances as distinct targets', () => {
    expect(getPrototypeNodePathDelta(
      ['button', 'navigation'],
      ['button', 'navigation'],
      'page:home/hero-a',
      'page:home/hero-b',
    )).toEqual(['button', 'navigation']);
  });

  it('treats crossing between a page node and an embedded instance as a boundary', () => {
    expect(getPrototypeNodePathDelta(
      ['button', 'navigation'],
      ['navigation'],
      'page:home/hero-a',
      undefined,
    )).toEqual(['button', 'navigation']);
  });

  it('preserves normal root-scope bubbling when neither target belongs to a Component Instance', () => {
    expect(getPrototypeNodePathDelta(
      ['child', 'parent'],
      ['other-child', 'parent'],
    )).toEqual(['child']);
  });
});
