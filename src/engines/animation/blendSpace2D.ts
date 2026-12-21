import type {
  AnimationBlend2D,
  AnimationBlend2DEntry,
  StateMachineParameter,
} from '../../core/document/types';

export interface WeightedBlend2DEntry {
  entry: AnimationBlend2DEntry;
  weight: number;
}

const EXACT_POINT_EPSILON_SQ = 1e-12;

function writeWeightedBlend2DEntry(
  output: WeightedBlend2DEntry[],
  index: number,
  entry: AnimationBlend2DEntry,
  weight: number,
): void {
  const record = output[index];
  if (record) {
    record.entry = entry;
    record.weight = weight;
  } else {
    output[index] = { entry, weight };
  }
}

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
  reusableOutput?: WeightedBlend2DEntry[],
): WeightedBlend2DEntry[] {
  const output = reusableOutput ?? [];
  if (entries.length === 0) {
    output.length = 0;
    return output;
  }

  let parameterX: Extract<StateMachineParameter, { type: 'number' }> | undefined;
  let parameterY: Extract<StateMachineParameter, { type: 'number' }> | undefined;
  for (let i = 0; i < parameterDefinitions.length; i += 1) {
    const parameter = parameterDefinitions[i];
    if (parameter.type !== 'number') continue;
    if (parameter.id === blend.parameterXId) parameterX = parameter;
    else if (parameter.id === blend.parameterYId) parameterY = parameter;
    if (parameterX && parameterY) break;
  }

  const rawX = parameterValues[blend.parameterXId];
  const rawY = parameterValues[blend.parameterYId];
  const queryX = typeof rawX === 'number' && Number.isFinite(rawX)
    ? rawX
    : parameterX?.defaultValue ?? entries[0].x;
  const queryY = typeof rawY === 'number' && Number.isFinite(rawY)
    ? rawY
    : parameterY?.defaultValue ?? entries[0].y;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.x < minX) minX = entry.x;
    if (entry.x > maxX) maxX = entry.x;
    if (entry.y < minY) minY = entry.y;
    if (entry.y > maxY) maxY = entry.y;
  }

  const declaredRangeX = parameterX?.min !== undefined && parameterX.max !== undefined
    ? parameterX.max - parameterX.min : 0;
  const declaredRangeY = parameterY?.min !== undefined && parameterY.max !== undefined
    ? parameterY.max - parameterY.min : 0;
  const rangeX = declaredRangeX > 0 ? declaredRangeX : Math.max(1, maxX - minX);
  const rangeY = declaredRangeY > 0 ? declaredRangeY : Math.max(1, maxY - minY);

  let exactIndex = -1;
  let totalWeight = 0;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const dx = (queryX - entry.x) / rangeX;
    const dy = (queryY - entry.y) / rangeY;
    const distance = dx * dx + dy * dy;
    if (distance <= EXACT_POINT_EPSILON_SQ) {
      exactIndex = i;
      break;
    }
    totalWeight += 1 / Math.max(EXACT_POINT_EPSILON_SQ, distance);
  }

  if (exactIndex >= 0) {
    writeWeightedBlend2DEntry(output, 0, entries[exactIndex], 1);
    output.length = 1;
    return output;
  }

  if (!Number.isFinite(totalWeight) || totalWeight <= 0) {
    const equalWeight = 1 / entries.length;
    for (let i = 0; i < entries.length; i += 1) {
      writeWeightedBlend2DEntry(output, i, entries[i], equalWeight);
    }
    output.length = entries.length;
    return output;
  }

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const dx = (queryX - entry.x) / rangeX;
    const dy = (queryY - entry.y) / rangeY;
    const distance = dx * dx + dy * dy;
    writeWeightedBlend2DEntry(output, i, entry, (1 / Math.max(EXACT_POINT_EPSILON_SQ, distance)) / totalWeight);
  }
  output.length = entries.length;
  return output;
}
