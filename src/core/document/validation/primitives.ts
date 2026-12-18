import type { FolioProject } from '../types';

/**
 * Shared registry of objects deeply frozen by Folio's canonical freeze helper.
 * Only objects present in this WeakSet are trusted for O(1) incremental
 * validation memoization — unfrozen or shallowly frozen candidates always run
 * full structural validation.
 */
export const deeplyFrozenObjects = new WeakSet<object>();
export const validatedFrozenNodes = new WeakSet<object>();
export const validatedFrozenDocuments = new WeakSet<object>();
export const validatedFrozenTokens = new WeakSet<object>();
export const validatedFrozenCodeModules = new WeakSet<object>();
export const validatedFrozenLogicGraphsContext = new WeakMap<object, { pages: unknown; components: unknown }>();
export const validatedFrozenAnimationsContext = new WeakMap<object, unknown>();
export const validatedFrozenStateMachinesContext = new WeakMap<object, { pages: unknown; animations: unknown }>();
export const validatedFrozenAssets = new WeakSet<object>();
export const validatedFrozenComponentsContext = new WeakMap<object, { tokens: unknown; components: unknown }>();
export const validatedFrozenPagesContext = new WeakMap<object, { tokens: unknown; components: unknown }>();
export const validatedFrozenProjects = new WeakSet<object>();

export function isDeeplyFrozenGraph(value: unknown): boolean {
  return value !== null && typeof value === 'object' && deeplyFrozenObjects.has(value as object);
}

/**
 * Registers an already-validated, deeply frozen FolioProject in the shared
 * validation WeakSet so subsequent store/autosave guards bypass O(N) re-validation.
 */
export function markValidatedFrozenProject(project: FolioProject): void {
  if (deeplyFrozenObjects.has(project as unknown as object)) {
    validatedFrozenProjects.add(project as unknown as object);
  }
}

/**
 * Recursively freezes an immutable state/project graph while short-circuiting
 * on subgraphs already registered in deeplyFrozenObjects (O(changed objects)).
 */
export function freezeImmutableGraph<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const object = value as unknown as object;
  if (deeplyFrozenObjects.has(object) || seen.has(object)) return value;
  seen.add(object);
  if (Array.isArray(object)) {
    for (let i = 0; i < object.length; i += 1) {
      freezeImmutableGraph(object[i], seen);
    }
  } else {
    for (const key in object) {
      if (Object.prototype.hasOwnProperty.call(object, key)) {
        freezeImmutableGraph((object as Record<string, unknown>)[key], seen);
      }
    }
  }
  Object.freeze(object);
  deeplyFrozenObjects.add(object);
  return value;
}

export const SEMANTIC_HTML_TAGS = new Set([
  'div', 'section', 'header', 'footer', 'nav', 'main', 'article', 'aside',
  'button', 'a', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'span', 'ul', 'li', 'form', 'input', 'img',
]);

export const TEXT_ALIGN_VALUES = new Set(['left', 'center', 'right', 'justify']);
export const TEXT_WRAP_VALUES = new Set(['wrap', 'nowrap']);
export const IMAGE_FIT_VALUES = new Set(['cover', 'contain', 'fill']);
export const BORDER_LINE_STYLES = new Set(['solid', 'dashed', 'dotted']);
export const TRIM_PATH_MODES = new Set(['simultaneous', 'sequential']);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isString(value: unknown): value is string {
  return typeof value === 'string';
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || isFiniteNumber(value);
}

export function isValidPhysicsColliderTerrain(value: unknown): boolean {
  if (!Array.isArray(value) || value.length < 2 || value.length > 16) return false;
  let previousX = -1;
  for (const point of value) {
    if (!isRecord(point) || !isFiniteNumber(point.x) || !isFiniteNumber(point.y)) return false;
    if (point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1 || point.x <= previousX) return false;
    previousX = point.x;
  }
  return value[0].x === 0 && value[value.length - 1].x === 1;
}
