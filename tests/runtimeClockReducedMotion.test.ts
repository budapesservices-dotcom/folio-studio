import { afterEach, describe, expect, it, vi } from 'vitest';
import { subscribePrefersReducedMotionChange } from '../src/engines/animation/runtimeClock';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('prefers-reduced-motion subscription', () => {
  it('emits the current preference, forwards changes, and removes its listener', () => {
    let prefersReduced = false;
    let changeListener: ((event: MediaQueryListEvent) => void) | null = null;
    const mediaQuery = {
      get matches() {
        return prefersReduced;
      },
      addEventListener: vi.fn((_type: string, listener: (event: MediaQueryListEvent) => void) => {
        changeListener = listener;
      }),
      removeEventListener: vi.fn(),
    } as unknown as MediaQueryList;

    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => mediaQuery),
    });

    const values: boolean[] = [];
    const unsubscribe = subscribePrefersReducedMotionChange((value) => values.push(value));

    expect(values).toEqual([false]);
    expect(mediaQuery.addEventListener).toHaveBeenCalledTimes(1);

    prefersReduced = true;
    changeListener?.({ matches: true } as MediaQueryListEvent);
    expect(values).toEqual([false, true]);

    unsubscribe();
    expect(mediaQuery.removeEventListener).toHaveBeenCalledTimes(1);
    expect(mediaQuery.removeEventListener).toHaveBeenCalledWith('change', changeListener);
  });

  it('supports legacy MediaQueryList listeners and cleans them up', () => {
    let prefersReduced = true;
    let changeListener: ((event: MediaQueryListEvent) => void) | null = null;
    const addListener = vi.fn((listener: (event: MediaQueryListEvent) => void) => {
      changeListener = listener;
    });
    const removeListener = vi.fn();
    const mediaQuery = {
      get matches() {
        return prefersReduced;
      },
      addListener,
      removeListener,
    } as unknown as MediaQueryList;

    vi.stubGlobal('window', {
      matchMedia: vi.fn(() => mediaQuery),
    });

    const values: boolean[] = [];
    const unsubscribe = subscribePrefersReducedMotionChange((value) => values.push(value));

    expect(values).toEqual([true]);
    prefersReduced = false;
    changeListener?.({ matches: false } as MediaQueryListEvent);
    expect(values).toEqual([true, false]);

    unsubscribe();
    expect(addListener).toHaveBeenCalledTimes(1);
    expect(removeListener).toHaveBeenCalledWith(changeListener);
  });

  it('is safe when matchMedia is unavailable', () => {
    vi.stubGlobal('window', {});
    const listener = vi.fn();

    expect(() => subscribePrefersReducedMotionChange(listener)).not.toThrow();
    expect(listener).not.toHaveBeenCalled();
  });
});
