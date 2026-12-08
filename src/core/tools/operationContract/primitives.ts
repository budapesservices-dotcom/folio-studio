import {
  TOOL_OPERATION_LIMITS,
  type ToolOperationEnvelopeValidationResult,
  type ToolOperationValidationErrorCode,
} from './types';

export const ENVELOPE_ALLOWED_KEYS = [
  'protocol',
  'version',
  'operationId',
  'toolId',
  'workspace',
  'category',
  'payload',
  'metadata',
] as const;

export const METADATA_ALLOWED_KEYS = ['atomicHistoryStep', 'description'] as const;

export const COMMON_NODE_KEYS = [
  'id',
  'name',
  'type',
  'x',
  'y',
  'width',
  'height',
  'rotation',
  'opacity',
  'blendMode',
  'effects',
  'cssFilters',
  'visible',
  'locked',
  'aspectRatioLocked',
  'transformOrigin',
  'scaleX',
  'scaleY',
  'visualOffset',
  'customPivot',
  'layerColor',
  'parentId',
  'onCanvas',
  'clipMaskBaseId',
  'clipMaskMode',
  'drawMode',
  'semanticTag',
  'ariaLabel',
  'href',
  'linkTarget',
  'htmlId',
  'className',
  'cursor',
  'pointerEvents',
  'userSelect',
  'transition',
  'stateOverrides',
  'layout',
  'layoutChild',
  'responsive',
  'tokenBindings',
] as const;

export const FRAME_NODE_KEYS = [...COMMON_NODE_KEYS, 'style', 'clipContent', 'isSection'] as const;
export const SHAPE_NODE_KEYS = [...COMMON_NODE_KEYS, 'style', 'isContainer', 'clipContent'] as const;
export const PATH_NODE_KEYS = [
  ...COMMON_NODE_KEYS,
  'points',
  'closed',
  'style',
  'pathKind',
  'subpaths',
  'shapeMeta',
  'isContainer',
  'clipContent',
] as const;
export const TEXT_NODE_KEYS = [...COMMON_NODE_KEYS, 'text', 'style'] as const;
export const IMAGE_NODE_KEYS = [
  ...COMMON_NODE_KEYS,
  'assetId',
  'alt',
  'naturalWidth',
  'naturalHeight',
  'style',
] as const;
export const INSTANCE_NODE_KEYS = [
  ...COMMON_NODE_KEYS,
  'componentId',
  'overrides',
  'variantSelection',
  'slotAssignments',
] as const;

export const SHAPE_STYLE_KEYS = [
  'fill',
  'fills',
  'stroke',
  'strokeWidth',
  'strokeWidthUnit',
  'strokeStyle',
  'strokeDasharray',
  'strokeAlign',
  'borderSides',
  'radius',
  'radiusUnit',
  'cornerRadii',
] as const;
export const PATH_STYLE_KEYS = [
  'fill',
  'fills',
  'stroke',
  'strokeWidth',
  'strokeLinecap',
  'strokeLinejoin',
  'strokeDasharray',
  'strokeAlign',
  'fillRule',
  'arrowStart',
  'arrowEnd',
] as const;
export const TEXT_STYLE_KEYS = [
  'fill',
  'fontSize',
  'fontSizeUnit',
  'fontFamily',
  'fontWeight',
  'letterSpacing',
  'letterSpacingUnit',
  'lineHeight',
  'lineHeightUnit',
  'textAlign',
  'verticalAlign',
  'textWrap',
  'textTransform',
  'textDecoration',
] as const;
export const IMAGE_STYLE_KEYS = [
  'fit',
  'objectPositionX',
  'objectPositionY',
  'radius',
  'radiusUnit',
  'cornerRadii',
  'stroke',
  'strokeWidth',
  'strokeWidthUnit',
  'strokeStyle',
  'borderSides',
] as const;
export const ANCHOR_POINT_KEYS = [
  'id',
  'x',
  'y',
  'handleIn',
  'handleOut',
  'pointType',
  'cornerRadius',
] as const;
export const CORNER_RADII_KEYS = ['topLeft', 'topRight', 'bottomRight', 'bottomLeft'] as const;
export const POINT_2D_KEYS = ['x', 'y'] as const;
export const SUBPATH_KEYS = ['points', 'closed'] as const;
export const INSTANCE_OVERRIDE_KEYS = ['fill', 'stroke', 'text', 'visible'] as const;
export const SLOT_ASSIGNMENT_KEYS = ['text', 'fill', 'visible'] as const;

export const VALID_PATH_KINDS = new Set([
  'pen',
  'curvature',
  'pencil',
  'line',
  'arrow',
  'triangle',
  'polygon',
  'star',
  'boolean',
  'outline',
]);
export const VALID_STROKE_LINECAPS = new Set(['butt', 'round', 'square']);
export const VALID_STROKE_LINEJOINS = new Set(['miter', 'round', 'bevel']);
export const VALID_STROKE_ALIGNS = new Set(['inside', 'center', 'outside']);
export const VALID_BORDER_LINE_STYLES = new Set(['solid', 'dashed', 'dotted']);
export const VALID_CLIP_MASK_MODES = new Set(['inside', 'outside']);
export const VALID_DRAW_MODES = new Set(['normal', 'inside', 'outside']);
export const VALID_POINT_TYPES = new Set(['corner', 'smooth', 'symmetric']);
export const VALID_TEXT_ALIGNS = new Set(['left', 'center', 'right', 'justify']);
export const VALID_TEXT_VERTICAL_ALIGNS = new Set(['top', 'middle', 'bottom']);
export const VALID_TEXT_WRAPS = new Set(['wrap', 'nowrap']);
export const VALID_TEXT_TRANSFORMS = new Set(['none', 'uppercase', 'lowercase', 'capitalize']);
export const VALID_TEXT_DECORATIONS = new Set(['none', 'underline', 'line-through']);
export const VALID_IMAGE_FITS = new Set(['cover', 'contain', 'fill']);
export const VALID_LINK_TARGETS = new Set(['_self', '_blank']);
export const VALID_CURSORS = new Set(['default', 'pointer', 'grab', 'text', 'not-allowed']);
export const VALID_AUTO_NONE = new Set(['auto', 'none']);
export const VALID_FONT_SIZE_UNITS = new Set(['px', 'rem', 'em']);
export const VALID_LETTER_SPACING_UNITS = new Set(['px', 'em']);
export const VALID_LINE_HEIGHT_UNITS = new Set(['', 'px', '%']);

const STANDARD_OBJECT_PROTOTYPE_KEYS = new Set(Reflect.ownKeys(Object.prototype));
const STANDARD_ARRAY_PROTOTYPE_KEYS = new Set(Reflect.ownKeys(Array.prototype));

export function fail(
  code: ToolOperationValidationErrorCode,
  error: string,
  path?: string,
): ToolOperationEnvelopeValidationResult {
  return path ? { ok: false, code, path, error } : { ok: false, code, error };
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) return false;
    if (
      prototype === Object.prototype &&
      Reflect.ownKeys(prototype).some((key) => !STANDARD_OBJECT_PROTOTYPE_KEYS.has(key))
    ) {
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

export function isDenseArray(value: unknown): value is unknown[] {
  if (!Array.isArray(value)) return false;
  try {
    const prototype = Object.getPrototypeOf(value);
    if (
      prototype !== Array.prototype ||
      Reflect.ownKeys(prototype).some((key) => !STANDARD_ARRAY_PROTOTYPE_KEYS.has(key))
    ) {
      return false;
    }
    const keys = Reflect.ownKeys(value);
    const lengthDesc = Object.getOwnPropertyDescriptor(value, 'length');
    if (
      !lengthDesc ||
      !('value' in lengthDesc) ||
      lengthDesc.enumerable ||
      !Number.isSafeInteger(lengthDesc.value) ||
      lengthDesc.value < 0 ||
      keys.length !== lengthDesc.value + 1
    ) {
      return false;
    }
    for (let i = 0; i < lengthDesc.value; i += 1) {
      const desc = Object.getOwnPropertyDescriptor(value, String(i));
      if (!desc || !desc.enumerable || !('value' in desc)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function findUnexpectedKey(
  record: Record<string, unknown>,
  allowed: readonly string[],
): string | null {
  try {
    for (const key of Reflect.ownKeys(record)) {
      if (typeof key !== 'string' || !allowed.includes(key)) {
        return String(key);
      }
    }
    return null;
  } catch {
    return '<unreadable>';
  }
}

export function isNonEmptyString(
  value: unknown,
  maxLength: number = TOOL_OPERATION_LIMITS.maxIdLength,
): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function validateIdArray(
  value: unknown,
  path: string,
  options: { readonly allowEmpty: boolean; readonly maxLength: number },
): ToolOperationEnvelopeValidationResult | null {
  if (!isDenseArray(value)) {
    return fail('INVALID_PAYLOAD', `${path} must be a dense array of node IDs.`, path);
  }
  if (!options.allowEmpty && value.length === 0) {
    return fail('EMPTY_OPERATION', `${path} must contain at least one node ID.`, path);
  }
  if (value.length > options.maxLength) {
    return fail('INVALID_PAYLOAD', `${path} exceeds maximum allowed length (${options.maxLength}).`, path);
  }
  for (let i = 0; i < value.length; i += 1) {
    if (!isNonEmptyString(value[i])) {
      return fail('INVALID_PAYLOAD', `${path}[${i}] must be a non-empty string ID.`, `${path}[${i}]`);
    }
  }
  return null;
}
