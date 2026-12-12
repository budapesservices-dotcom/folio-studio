import type {
  AnimationBlend2D,
  AnimationBlend2DEntry,
  StateMachineParameter,
} from '../../core/document/types';

export interface WeightedBlend2DEntry {
  readonly entry: AnimationBlend2DEntry;
  readonly weight: number;
}

const EXACT_POINT_EPSILON_SQ = 1e-12;

/**
 * Resolves normalized inverse-distance weights for a 2D Blend Space.
 * An exact point match selects one clip exclusively. The weights are
 * deterministic, finite, non-negative, and sum to one.
 */
export function resolveBlend2DWeights(
  blend: AnimationBlend2D,
  parameterDefinitions: readonly StateMachineParameter[],
  parameterValues: Readonly<Record<string, boolean | number>>,
  entries: readonly AnimationBlend2DEntry[] = blend.entries,
): WeightedBlend2DEntry[] {
  if (entries.length === 0) return [];

  const parameterX = parameterDefinitions.find(
    (parameter) => parameter.id === blend.parameterXId && parameter.type === 'number',
  );
  const parameterY = parameterDefinitions.find(
    (parameter) => parameter.id === blend.parameterYId && parameter.type === 'number',
  );
  const rawX = parameterValues[blend.parameterXId];
  const rawY = parameterValues[blend.parameterYId];
  const queryX = typeof rawX === 'number' && Number.isFinite(rawX)
    ? rawX
    : parameterX?.type === 'number' ? parameterX.defaultValue : entries[0].x;
  const queryY = typeof rawY === 'number' && Number.isFinite(rawY)
    ? rawY
    : parameterY?.type === 'number' ? parameterY.defaultValue : entries[0].y;

  const minX = Math.min(...entries.map((entry) => entry.x));
  const maxX = Math.max(...entries.map((entry) => entry.x));
  const minY = Math.min(...entries.map((entry) => entry.y));
  const maxY = Math.max(...entries.map((entry) => entry.y));
  const declaredRangeX = parameterX?.type === 'number' && parameterX.min !== undefined && parameterX.max !== undefined
    ? parameterX.max - parameterX.min : 0;
  const declaredRangeY = parameterY?.type === 'number' && parameterY.min !== undefined && parameterY.max !== undefined
    ? parameterY.max - parameterY.min : 0;
  const rangeX = declaredRangeX > 0 ? declaredRangeX : Math.max(1, maxX - minX);
  const rangeY = declaredRangeY > 0 ? declaredRangeY : Math.max(1, maxY - minY);

  const distances = entries.map((entry) => {
    const dx = (queryX - entry.x) / rangeX;
    const dy = (queryY - entry.y) / rangeY;
    return dx * dx + dy * dy;
  });
  const exactIndex = distances.findIndex((distance) => distance <= EXACT_POINT_EPSILON_SQ);
  if (exactIndex >= 0) return [{ entry: entries[exactIndex], weight: 1 }];

  const rawWeights = distances.map((distance) => 1 / Math.max(EXACT_POINT_EPSILON_SQ, distance));
  const totalWeight = rawWeights.reduce((sum, weight) => sum + weight, 0);
  if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
    const equalWeight = 1 / entries.length;
    return entries.map((entry) => ({ entry, weight: equalWeight }));
  }
  return entries.map((entry, index) => ({ entry, weight: rawWeights[index] / totalWeight }));
}
