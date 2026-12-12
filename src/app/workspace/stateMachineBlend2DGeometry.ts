import type { StateMachineNumberParameter } from '../../core/document/types';

export interface Blend2DAxisBounds {
  readonly min: number;
  readonly max: number;
}

export interface Blend2DPoint {
  readonly x: number;
  readonly y: number;
}

/** Stable SVG viewBox geometry shared by the Blend Space editor and its tests. */
export const BLEND2D_PAD_LAYOUT = {
  width: 300,
  height: 210,
  left: 32,
  right: 14,
  top: 18,
  bottom: 32,
} as const;

export function resolveBlend2DAxisBounds(
  parameter: StateMachineNumberParameter,
): Blend2DAxisBounds {
  let min = parameter.min ?? parameter.defaultValue - 1;
  let max = parameter.max ?? parameter.defaultValue + 1;
  if (!Number.isFinite(min)) min = parameter.defaultValue - 1;
  if (!Number.isFinite(max)) max = parameter.defaultValue + 1;
  if (max <= min) {
    min = parameter.defaultValue - 1;
    max = parameter.defaultValue + 1;
  }
  return { min, max };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

export function projectBlend2DPoint(
  point: Blend2DPoint,
  parameterX: StateMachineNumberParameter,
  parameterY: StateMachineNumberParameter,
): { x: number; y: number } {
  const xBounds = resolveBlend2DAxisBounds(parameterX);
  const yBounds = resolveBlend2DAxisBounds(parameterY);
  const plotWidth = BLEND2D_PAD_LAYOUT.width - BLEND2D_PAD_LAYOUT.left - BLEND2D_PAD_LAYOUT.right;
  const plotHeight = BLEND2D_PAD_LAYOUT.height - BLEND2D_PAD_LAYOUT.top - BLEND2D_PAD_LAYOUT.bottom;
  const nx = clamp01((point.x - xBounds.min) / (xBounds.max - xBounds.min));
  const ny = clamp01((point.y - yBounds.min) / (yBounds.max - yBounds.min));
  return {
    x: BLEND2D_PAD_LAYOUT.left + nx * plotWidth,
    y: BLEND2D_PAD_LAYOUT.top + (1 - ny) * plotHeight,
  };
}

export function unprojectBlend2DPoint(
  svgX: number,
  svgY: number,
  parameterX: StateMachineNumberParameter,
  parameterY: StateMachineNumberParameter,
): Blend2DPoint {
  const xBounds = resolveBlend2DAxisBounds(parameterX);
  const yBounds = resolveBlend2DAxisBounds(parameterY);
  const plotWidth = BLEND2D_PAD_LAYOUT.width - BLEND2D_PAD_LAYOUT.left - BLEND2D_PAD_LAYOUT.right;
  const plotHeight = BLEND2D_PAD_LAYOUT.height - BLEND2D_PAD_LAYOUT.top - BLEND2D_PAD_LAYOUT.bottom;
  const nx = clamp01((svgX - BLEND2D_PAD_LAYOUT.left) / plotWidth);
  const ny = clamp01(1 - (svgY - BLEND2D_PAD_LAYOUT.top) / plotHeight);
  return {
    x: xBounds.min + nx * (xBounds.max - xBounds.min),
    y: yBounds.min + ny * (yBounds.max - yBounds.min),
  };
}
