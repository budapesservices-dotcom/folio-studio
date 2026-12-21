import { describe, expect, it } from 'vitest';
import { shouldActivateHybridGpu } from '../src/engines/canvas/gpu/activationPolicy';

const base = {
  rendererMode: 'auto' as const,
  nodeCount: 249,
  hasPasteboardNodes: false,
  hasAnimatedComponentInstance: false,
  hasRuntimeOverrides: false,
  hasRuntimeTransformOverrides: false,
  hasMediaFillNodes: false,
};

describe('hybrid GPU activation policy', () => {
  it('keeps small static scenes on SVG DOM', () => {
    expect(shouldActivateHybridGpu(base)).toBe(false);
  });

  it('keeps the established threshold for static scenes', () => {
    expect(shouldActivateHybridGpu({ ...base, nodeCount: 250 })).toBe(true);
  });

  it('engages earlier for animated component workloads', () => {
    expect(shouldActivateHybridGpu({
      ...base,
      nodeCount: 64,
      hasAnimatedComponentInstance: true,
    })).toBe(true);
  });

  it('engages earlier for media fills and runtime overrides', () => {
    expect(shouldActivateHybridGpu({
      ...base,
      nodeCount: 64,
      hasMediaFillNodes: true,
    })).toBe(true);
    expect(shouldActivateHybridGpu({
      ...base,
      nodeCount: 64,
      hasRuntimeOverrides: true,
    })).toBe(true);
  });

  it('allows explicit GPU mode below the automatic threshold', () => {
    expect(shouldActivateHybridGpu({
      ...base,
      rendererMode: 'gpu-hybrid',
      nodeCount: 1,
    })).toBe(true);
  });

  it('keeps Node Logic transform overrides on SVG DOM even when GPU mode is explicitly selected', () => {
    expect(shouldActivateHybridGpu({
      ...base,
      rendererMode: 'auto',
      nodeCount: 500,
      hasRuntimeOverrides: true,
      hasRuntimeTransformOverrides: true,
    })).toBe(false);
    expect(shouldActivateHybridGpu({
      ...base,
      rendererMode: 'gpu-hybrid',
      nodeCount: 1,
      hasRuntimeTransformOverrides: true,
    })).toBe(false);
    expect(shouldActivateHybridGpu({
      ...base,
      rendererMode: 'gpu-hybrid',
      nodeCount: 1,
      hasRuntimeOverrides: true,
      hasRuntimeTransformOverrides: false,
    })).toBe(true);
  });

  it('preserves SVG mode and the pasteboard safety fallback', () => {
    expect(shouldActivateHybridGpu({
      ...base,
      rendererMode: 'svg-dom',
      nodeCount: 1000,
    })).toBe(false);
    expect(shouldActivateHybridGpu({
      ...base,
      rendererMode: 'gpu-hybrid',
      hasPasteboardNodes: true,
    })).toBe(false);
  });
});
