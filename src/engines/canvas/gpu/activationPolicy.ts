import type { ViewportRendererMode } from './types';
import { GPU_HYBRID_AUTO_THRESHOLD } from './types';

export const GPU_HYBRID_DYNAMIC_AUTO_THRESHOLD = 64;

export interface GpuHybridActivationInput {
  readonly rendererMode: ViewportRendererMode;
  readonly nodeCount: number;
  readonly hasPasteboardNodes: boolean;
  readonly hasAnimatedComponentInstance: boolean;
  readonly hasRuntimeOverrides: boolean;
  /** Runtime CSS/numeric transforms must use SVG DOM until the GPU packer projects them. */
  readonly hasRuntimeTransformOverrides?: boolean;
  readonly hasMediaFillNodes: boolean;
}

/**
 * Keep pasteboard scenes on SVG because the current GPU surface is projected
 * strictly inside the document. Runtime Node Logic transforms also stay on SVG DOM
 * until the GPU scene packer projects them with identical transform-origin semantics.
 * Otherwise, explicit GPU mode is authoritative, while auto mode lowers its threshold
 * for animation, media, and non-transform live overrides.
 */
export function shouldActivateHybridGpu(input: GpuHybridActivationInput): boolean {
  if (input.rendererMode === 'svg-dom' || input.hasPasteboardNodes || input.hasRuntimeTransformOverrides) return false;
  if (input.rendererMode === 'gpu-hybrid') return true;

  const hasDynamicWorkload =
    input.hasAnimatedComponentInstance ||
    input.hasRuntimeOverrides ||
    input.hasMediaFillNodes;
  const threshold = hasDynamicWorkload
    ? GPU_HYBRID_DYNAMIC_AUTO_THRESHOLD
    : GPU_HYBRID_AUTO_THRESHOLD;
  return Number.isFinite(input.nodeCount) && Math.max(0, input.nodeCount) >= threshold;
}
