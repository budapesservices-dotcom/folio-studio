import type {
  DocumentAddress,
  NativeNodeRef,
} from '../../document/ast';
import type { LayerDropPosition } from '../../document/layers';

export type ValidationOutcome<T> =
  | { ok: true; value: T }
  | { ok: false; code: string; message: string };

const STANDARD_OBJECT_PROTOTYPE_KEYS = new Set(Reflect.ownKeys(Object.prototype));
const STANDARD_ARRAY_PROTOTYPE_KEYS = new Set(Reflect.ownKeys(Array.prototype));

/** Limits apply to one input graph: depth 64, 4,096 object/array nodes, 16,384 own properties,
 * 4,096 aggregate dense array elements and 1,000 elements per array. Shared objects are cloned once,
 * but every traversal path is checked against the cached object's maximum remaining depth.
 */
export const NATIVE_COMMAND_RUNTIME_LIMITS = Object.freeze({
  maxDepth: 64, maxObjects: 4096, maxProperties: 16384, maxArrayElements: 4096, maxArrayLength: 1000,
});

export type RuntimeCloneResult = { ok: true; value: unknown; height: number } | { ok: false };

interface RuntimeCloneBudget {
  readonly memo: WeakMap<object, unknown>;
  readonly heights: WeakMap<object, number>;
  readonly active: WeakSet<object>;
  objects: number;
  properties: number;
  arrayElements: number;
}

export function cloneRuntimeData(
  value: unknown,
  budget: RuntimeCloneBudget = {
    memo: new WeakMap<object, unknown>(), heights: new WeakMap<object, number>(),
    active: new WeakSet<object>(), objects: 0, properties: 0, arrayElements: 0,
  },
  depth = 0,
): RuntimeCloneResult {
  if (depth > NATIVE_COMMAND_RUNTIME_LIMITS.maxDepth) return { ok: false };
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
    return { ok: true, value, height: 0 };
  }
  if (typeof value !== 'object') return { ok: false };
  try {
    if (budget.active.has(value)) return { ok: false };
    const memoized = budget.memo.get(value);
    if (memoized !== undefined) {
      const height = budget.heights.get(value);
      if (height === undefined || depth + height > NATIVE_COMMAND_RUNTIME_LIMITS.maxDepth) return { ok: false };
      return { ok: true, value: memoized, height };
    }
    budget.active.add(value); budget.objects += 1;
    if (budget.objects > NATIVE_COMMAND_RUNTIME_LIMITS.maxObjects) return { ok: false };
    if (Array.isArray(value)) {
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Array.prototype || Reflect.ownKeys(prototype).some((key) => !STANDARD_ARRAY_PROTOTYPE_KEYS.has(key))) return { ok: false };
      const keys = Reflect.ownKeys(value);
      const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
      if (!lengthDescriptor || !('value' in lengthDescriptor) || lengthDescriptor.enumerable ||
          !Number.isSafeInteger(lengthDescriptor.value) || lengthDescriptor.value < 0 ||
          lengthDescriptor.value > NATIVE_COMMAND_RUNTIME_LIMITS.maxArrayLength ||
          keys.length !== lengthDescriptor.value + 1) return { ok: false };
      budget.arrayElements += lengthDescriptor.value;
      budget.properties += lengthDescriptor.value;
      if (budget.arrayElements > NATIVE_COMMAND_RUNTIME_LIMITS.maxArrayElements || budget.properties > NATIVE_COMMAND_RUNTIME_LIMITS.maxProperties) return { ok: false };
      const output: unknown[] = new Array(lengthDescriptor.value);
      budget.memo.set(value, output);
      let height = 0;
      for (let index = 0; index < lengthDescriptor.value; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return { ok: false };
        const child = cloneRuntimeData(descriptor.value, budget, depth + 1);
        if (!child.ok) return { ok: false };
        height = Math.max(height, child.height + 1);
        output[index] = child.value;
      }
      budget.heights.set(value, height);
      return { ok: true, value: output, height };
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) return { ok: false };
    if (prototype === Object.prototype && Reflect.ownKeys(prototype).some((key) => !STANDARD_OBJECT_PROTOTYPE_KEYS.has(key))) return { ok: false };
    const keys = Reflect.ownKeys(value);
    budget.properties += keys.length;
    if (budget.properties > NATIVE_COMMAND_RUNTIME_LIMITS.maxProperties) return { ok: false };
    const output: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    budget.memo.set(value, output);
    let height = 0;
    for (const key of keys) {
      if (typeof key !== 'string') return { ok: false };
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return { ok: false };
      const child = cloneRuntimeData(descriptor.value, budget, depth + 1);
      if (!child.ok) return { ok: false };
      height = Math.max(height, child.height + 1);
      output[key] = child.value;
    }
    budget.heights.set(value, height);
    return { ok: true, value: output, height };
  } catch {
    return { ok: false };
  } finally { budget.active.delete(value); }
}

export function isRuntimeCommandDataWithinLimits(value: unknown): boolean {
  return cloneRuntimeData(value).ok;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  try {
    if (Array.isArray(value)) return false;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) return false;
    if (prototype === Object.prototype &&
        Reflect.ownKeys(prototype).some((key) => !STANDARD_OBJECT_PROTOTYPE_KEYS.has(key))) {
      return false;
    }
    return Reflect.ownKeys(value).every((key) => {
      if (typeof key !== 'string') return false;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return Boolean(descriptor && descriptor.enumerable && 'value' in descriptor);
    });
  } catch {
    return false;
  }
}

export function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  try {
    return Reflect.ownKeys(value).every((key) => typeof key === 'string' && allowed.includes(key));
  } catch {
    return false;
  }
}

export function isNonEmptyString(value: unknown, maxLength = 256): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?(Z|[+-](\d{2}):(\d{2}))$/.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const [, year, month, day, hour, minute, second, zone, offsetHour, offsetMinute] = match;
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (m < 1 || m > 12 || d < 1 || d > maxDay) return false;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return false;
  if (zone !== 'Z' && (Number(offsetHour) > 23 || Number(offsetMinute) > 59)) return false;
  return true;
}

export function isDocumentAddressData(value: unknown): value is DocumentAddress {
  if (!isRecord(value) || !hasOnlyKeys(value, ['projectId', 'owner', 'documentId'])) return false;
  if (!isNonEmptyString(value.projectId) || !isNonEmptyString(value.documentId) || !isRecord(value.owner)) return false;
  if (!hasOnlyKeys(value.owner, ['kind', 'id']) || !isNonEmptyString(value.owner.id)) return false;
  return value.owner.kind === 'page' || value.owner.kind === 'component';
}

export function isNativeNodeRefData(value: unknown): value is NativeNodeRef {
  return isRecord(value) &&
    hasOnlyKeys(value, ['document', 'nodeId']) &&
    isDocumentAddressData(value.document) &&
    isNonEmptyString(value.nodeId);
}

export function isDocumentAddress(value: unknown): value is DocumentAddress {
  const normalized = cloneRuntimeData(value);
  return normalized.ok && isDocumentAddressData(normalized.value);
}

export function isNativeNodeRef(value: unknown): value is NativeNodeRef {
  const normalized = cloneRuntimeData(value);
  return normalized.ok && isNativeNodeRefData(normalized.value);
}

export function invalid<T>(code: string, message: string): ValidationOutcome<T> {
  return { ok: false, code, message };
}

export function nodeRefKey(ref: NativeNodeRef): string {
  return [
    ref.document.projectId,
    ref.document.owner.kind,
    ref.document.owner.id,
    ref.document.documentId,
    ref.nodeId,
  ].join('\u0000');
}

export function hasUniqueNodeRefs(refs: readonly NativeNodeRef[]): boolean {
  return new Set(refs.map(nodeRefKey)).size === refs.length;
}

export function isLayerDropPosition(value: unknown): value is LayerDropPosition {
  return value === 'before' || value === 'inside' || value === 'after';
}

export function validateUniqueNodeRefList(
  value: unknown,
  label: string,
): ValidationOutcome<NativeNodeRef[]> {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) {
    return invalid('INVALID_PAYLOAD', `${label} requires between 1 and 100 node references.`);
  }
  const refs: NativeNodeRef[] = [];
  for (const ref of value) {
    if (!isNativeNodeRefData(ref)) {
      return invalid('INVALID_REFERENCE', 'Every target must be a complete node reference.');
    }
    refs.push(ref);
  }
  if (!hasUniqueNodeRefs(refs)) {
    return invalid('INVALID_REFERENCE', 'A node may appear only once in one command.');
  }
  return { ok: true, value: refs };
}
