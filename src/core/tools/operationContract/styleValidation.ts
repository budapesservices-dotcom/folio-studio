import { isCssLengthUnit } from '../../document/cssUnits';
import { isFillPaint } from '../../document/styling';
import { isBorderSidesConfig } from '../../document/validation';
import {
  ANCHOR_POINT_KEYS,
  CORNER_RADII_KEYS,
  IMAGE_STYLE_KEYS,
  PATH_STYLE_KEYS,
  POINT_2D_KEYS,
  SHAPE_STYLE_KEYS,
  TEXT_STYLE_KEYS,
  VALID_BORDER_LINE_STYLES,
  VALID_FONT_SIZE_UNITS,
  VALID_IMAGE_FITS,
  VALID_LETTER_SPACING_UNITS,
  VALID_LINE_HEIGHT_UNITS,
  VALID_POINT_TYPES,
  VALID_STROKE_ALIGNS,
  VALID_STROKE_LINECAPS,
  VALID_STROKE_LINEJOINS,
  VALID_TEXT_ALIGNS,
  VALID_TEXT_DECORATIONS,
  VALID_TEXT_TRANSFORMS,
  VALID_TEXT_VERTICAL_ALIGNS,
  VALID_TEXT_WRAPS,
  fail,
  findUnexpectedKey,
  isDenseArray,
  isFiniteNumber,
  isNonEmptyString,
  isPlainRecord,
} from './primitives';
import {
  TOOL_OPERATION_LIMITS,
  type ToolOperationEnvelopeValidationResult,
} from './types';

export function validateVectorHandle(
  value: unknown,
  path: string,
): ToolOperationEnvelopeValidationResult | null {
  if (!isPlainRecord(value)) {
    return fail('INVALID_NODE', `${path} must be a plain coordinate object.`, path);
  }
  const extra = findUnexpectedKey(value, POINT_2D_KEYS);
  if (extra) {
    return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
  }
  if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y)) {
    return fail('INVALID_GEOMETRY', `${path} must contain finite x and y coordinates.`, path);
  }
  return null;
}

export function validateAnchorPoint(
  value: unknown,
  path: string,
): ToolOperationEnvelopeValidationResult | null {
  if (!isPlainRecord(value)) {
    return fail('INVALID_NODE', `${path} must be a plain anchor point object.`, path);
  }
  const extra = findUnexpectedKey(value, ANCHOR_POINT_KEYS);
  if (extra) {
    return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
  }
  if (!isNonEmptyString(value.id)) {
    return fail('INVALID_NODE', `${path}.id must be a non-empty string.`, `${path}.id`);
  }
  if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y)) {
    return fail('INVALID_GEOMETRY', `${path} must contain finite x and y coordinates.`, path);
  }
  if (typeof value.pointType !== 'string' || !VALID_POINT_TYPES.has(value.pointType)) {
    return fail(
      'INVALID_NODE',
      `${path}.pointType must be "corner", "smooth", or "symmetric".`,
      `${path}.pointType`,
    );
  }
  if (value.handleIn !== undefined) {
    const err = validateVectorHandle(value.handleIn, `${path}.handleIn`);
    if (err) return err;
  }
  if (value.handleOut !== undefined) {
    const err = validateVectorHandle(value.handleOut, `${path}.handleOut`);
    if (err) return err;
  }
  if (value.cornerRadius !== undefined && (!isFiniteNumber(value.cornerRadius) || value.cornerRadius < 0)) {
    return fail('INVALID_GEOMETRY', `${path}.cornerRadius must be a finite number >= 0.`, `${path}.cornerRadius`);
  }
  return null;
}

export function validateCornerRadii(
  value: unknown,
  path: string,
): ToolOperationEnvelopeValidationResult | null {
  if (!isPlainRecord(value)) {
    return fail('INVALID_NODE', `${path} must be a plain cornerRadii object.`, path);
  }
  const extra = findUnexpectedKey(value, CORNER_RADII_KEYS);
  if (extra) {
    return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
  }
  for (const key of CORNER_RADII_KEYS) {
    if (!isFiniteNumber(value[key]) || value[key] < 0) {
      return fail('INVALID_GEOMETRY', `${path}.${key} must be a finite number >= 0.`, `${path}.${key}`);
    }
  }
  return null;
}

export function validateShapeStyle(
  value: unknown,
  path: string,
): ToolOperationEnvelopeValidationResult | null {
  if (!isPlainRecord(value)) {
    return fail('INVALID_NODE', `${path} must be a plain shape style object.`, path);
  }
  const extra = findUnexpectedKey(value, SHAPE_STYLE_KEYS);
  if (extra) {
    return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
  }
  if (typeof value.fill !== 'string' || value.fill.length > TOOL_OPERATION_LIMITS.maxColorLength) {
    return fail('INVALID_NODE', `${path}.fill must be a string.`, `${path}.fill`);
  }
  if (value.fills !== undefined) {
    if (!isDenseArray(value.fills) || value.fills.length > 16 || !value.fills.every(isFillPaint)) {
      return fail('INVALID_NODE', `${path}.fills must contain up to 16 valid FillPaint entries.`, `${path}.fills`);
    }
  }
  if (typeof value.stroke !== 'string' || value.stroke.length > TOOL_OPERATION_LIMITS.maxColorLength) {
    return fail('INVALID_NODE', `${path}.stroke must be a string.`, `${path}.stroke`);
  }
  if (!isFiniteNumber(value.strokeWidth) || value.strokeWidth < 0) {
    return fail('INVALID_GEOMETRY', `${path}.strokeWidth must be a finite number >= 0.`, `${path}.strokeWidth`);
  }
  if (value.strokeWidthUnit !== undefined && !isCssLengthUnit(value.strokeWidthUnit)) {
    return fail('INVALID_NODE', `${path}.strokeWidthUnit is not a valid CSS length unit.`, `${path}.strokeWidthUnit`);
  }
  if (
    value.strokeStyle !== undefined &&
    (typeof value.strokeStyle !== 'string' || !VALID_BORDER_LINE_STYLES.has(value.strokeStyle))
  ) {
    return fail('INVALID_NODE', `${path}.strokeStyle must be "solid", "dashed", or "dotted".`, `${path}.strokeStyle`);
  }
  if (
    value.strokeDasharray !== undefined &&
    (typeof value.strokeDasharray !== 'string' || value.strokeDasharray.length > TOOL_OPERATION_LIMITS.maxColorLength)
  ) {
    return fail('INVALID_NODE', `${path}.strokeDasharray must be a string.`, `${path}.strokeDasharray`);
  }
  if (
    value.strokeAlign !== undefined &&
    (typeof value.strokeAlign !== 'string' || !VALID_STROKE_ALIGNS.has(value.strokeAlign))
  ) {
    return fail('INVALID_NODE', `${path}.strokeAlign must be "inside", "center", or "outside".`, `${path}.strokeAlign`);
  }
  if (value.borderSides !== undefined && !isBorderSidesConfig(value.borderSides)) {
    return fail('INVALID_NODE', `${path}.borderSides is not a valid border sides configuration.`, `${path}.borderSides`);
  }
  if (value.radius !== undefined && (!isFiniteNumber(value.radius) || value.radius < 0)) {
    return fail('INVALID_GEOMETRY', `${path}.radius must be a finite number >= 0.`, `${path}.radius`);
  }
  if (value.radiusUnit !== undefined && !isCssLengthUnit(value.radiusUnit)) {
    return fail('INVALID_NODE', `${path}.radiusUnit is not a valid CSS length unit.`, `${path}.radiusUnit`);
  }
  if (value.cornerRadii !== undefined) {
    const err = validateCornerRadii(value.cornerRadii, `${path}.cornerRadii`);
    if (err) return err;
  }
  return null;
}

export function validatePathStyle(
  value: unknown,
  path: string,
): ToolOperationEnvelopeValidationResult | null {
  if (!isPlainRecord(value)) {
    return fail('INVALID_NODE', `${path} must be a plain path style object.`, path);
  }
  const extra = findUnexpectedKey(value, PATH_STYLE_KEYS);
  if (extra) {
    return fail('INVALID_NODE', `Unexpected property "${extra}" on ${path}.`, `${path}.${extra}`);
  }
  if (typeof value.fill !== 'string' || value.fill.length > TOOL_OPERATION_LIMITS.maxColorLength) {
    return fail('INVALID_NODE', `${path}.fill must be a string.`, `${path}.fill`);
  }
  if (value.fills !== undefined) {
    if (!isDenseArray(value.fills) || value.fills.length > 16 || !value.fills.every(isFillPaint)) {
      return fail('INVALID_NODE', `${path}.fills must contain up to 16 valid FillPaint entries.`, `${path}.fills`);
    }
  }
  if (typeof value.stroke !== 'string' || value.stroke.length > TOOL_OPERATION_LIMITS.maxColorLength) {
    return fail('INVALID_NODE', `${path}.stroke must be a string.`, `${path}.stroke`);
  }
  if (!isFiniteNumber(value.strokeWidth) || value.strokeWidth < 0) {
    return fail('INVALID_GEOMETRY', `${path}.strokeWidth must be a finite number >= 0.`, `${path}.strokeWidth`);
  }
  if (
    value.strokeLinecap !== undefined &&
    (typeof value.strokeLinecap !== 'string' || !VALID_STROKE_LINECAPS.has(value.strokeLinecap))
  ) {
    return fail('INVALID_NODE', `${path}.strokeLinecap must be "butt", "round", or "square".`, `${path}.strokeLinecap`);
  }
  if (
    value.strokeLinejoin !== undefined &&
    (typeof value.strokeLinejoin !== 'string' || !VALID_STROKE_LINEJOINS.has(value.strokeLinejoin))
  ) {
    return fail('INVALID_NODE', `${path}.strokeLinejoin must be "miter", "round", or "bevel".`, `${path}.strokeLinejoin`);
  }
  if (
    value.strokeDasharray !== undefined &&
    (typeof value.strokeDasharray !== 'string' || value.strokeDasharray.length > TOOL_OPERATION_LIMITS.maxColorLength)
  ) {
    return fail('INVALID_NODE', `${path}.strokeDasharray must be a string.`, `${path}.strokeDasharray`);
  }
  if (
    value.strokeAlign !== undefined &&
    (typeof value.strokeAlign !== 'string' || !VALID_STROKE_ALIGNS.has(value.strokeAlign))
  ) {
    return fail('INVALID_NODE', `${path}.strokeAlign must be "inside", "center", or "outside".`, `${path}.strokeAlign`);
  }
  if (value.fillRule !== undefined && value.fillRule !== 'nonzero' && value.fillRule !== 'evenodd') {
    return fail('INVALID_NODE', `${path}.fillRule must be "nonzero" or "evenodd".`, `${path}.fillRule`);
  }
  if (value.arrowStart !== undefined && typeof value.arrowStart !== 'boolean') {
    return fail('INVALID_NODE', `${path}.arrowStart must be a boolean.`, `${path}.arrowStart`);
  }
  if (value.arrowEnd !== undefined && typeof value.arrowEnd !== 'boolean') {
    return fail('INVALID_NODE', `${path}.arrowEnd must be a boolean.`, `${path}.arrowEnd`);
  }
  return null;
}

export function validateTextStyle(
  value: unknown,
  nodeId: string,
  path: string,
): ToolOperationEnvelopeValidationResult | null {
  if (!isPlainRecord(value)) {
    return fail('INVALID_NODE', `${path} must be a plain text style object.`, path);
  }
  const styleExtra = findUnexpectedKey(value, TEXT_STYLE_KEYS);
  if (styleExtra) {
    return fail('INVALID_NODE', `Unexpected property "${styleExtra}" on ${path}.`, `${path}.${styleExtra}`);
  }
  if (typeof value.fill !== 'string' || value.fill.length > TOOL_OPERATION_LIMITS.maxColorLength) {
    return fail('INVALID_NODE', `${path}.fill must be a string.`, `${path}.fill`);
  }
  if (typeof value.fontFamily !== 'string' || value.fontFamily.length > TOOL_OPERATION_LIMITS.maxIdLength) {
    return fail('INVALID_NODE', `${path}.fontFamily must be a string.`, `${path}.fontFamily`);
  }
  if (!isFiniteNumber(value.fontSize) || value.fontSize <= 0) {
    return fail('INVALID_GEOMETRY', `Text node ${nodeId} has invalid fontSize.`, `${path}.fontSize`);
  }
  if (
    value.fontSizeUnit !== undefined &&
    (typeof value.fontSizeUnit !== 'string' || !VALID_FONT_SIZE_UNITS.has(value.fontSizeUnit))
  ) {
    return fail('INVALID_NODE', `${path}.fontSizeUnit is invalid.`, `${path}.fontSizeUnit`);
  }
  if (!isFiniteNumber(value.fontWeight)) {
    return fail('INVALID_GEOMETRY', `Text node ${nodeId} has non-finite fontWeight.`, `${path}.fontWeight`);
  }
  if (!isFiniteNumber(value.letterSpacing)) {
    return fail(
      'INVALID_GEOMETRY',
      `Text node ${nodeId} has non-finite letterSpacing.`,
      `${path}.letterSpacing`,
    );
  }
  if (
    value.letterSpacingUnit !== undefined &&
    (typeof value.letterSpacingUnit !== 'string' || !VALID_LETTER_SPACING_UNITS.has(value.letterSpacingUnit))
  ) {
    return fail('INVALID_NODE', `${path}.letterSpacingUnit is invalid.`, `${path}.letterSpacingUnit`);
  }
  if (!isFiniteNumber(value.lineHeight) || value.lineHeight <= 0) {
    return fail('INVALID_GEOMETRY', `Text node ${nodeId} has invalid lineHeight.`, `${path}.lineHeight`);
  }
  if (
    value.lineHeightUnit !== undefined &&
    (typeof value.lineHeightUnit !== 'string' || !VALID_LINE_HEIGHT_UNITS.has(value.lineHeightUnit))
  ) {
    return fail('INVALID_NODE', `${path}.lineHeightUnit is invalid.`, `${path}.lineHeightUnit`);
  }
  if (value.textAlign !== undefined && (typeof value.textAlign !== 'string' || !VALID_TEXT_ALIGNS.has(value.textAlign))) {
    return fail('INVALID_NODE', `${path}.textAlign must be "left", "center", "right", or "justify".`, `${path}.textAlign`);
  }
  if (
    value.verticalAlign !== undefined &&
    (typeof value.verticalAlign !== 'string' || !VALID_TEXT_VERTICAL_ALIGNS.has(value.verticalAlign))
  ) {
    return fail('INVALID_NODE', `${path}.verticalAlign must be "top", "middle", or "bottom".`, `${path}.verticalAlign`);
  }
  if (value.textWrap !== undefined && (typeof value.textWrap !== 'string' || !VALID_TEXT_WRAPS.has(value.textWrap))) {
    return fail('INVALID_NODE', `${path}.textWrap must be "wrap" or "nowrap".`, `${path}.textWrap`);
  }
  if (
    value.textTransform !== undefined &&
    (typeof value.textTransform !== 'string' || !VALID_TEXT_TRANSFORMS.has(value.textTransform))
  ) {
    return fail('INVALID_NODE', `${path}.textTransform is invalid.`, `${path}.textTransform`);
  }
  if (
    value.textDecoration !== undefined &&
    (typeof value.textDecoration !== 'string' || !VALID_TEXT_DECORATIONS.has(value.textDecoration))
  ) {
    return fail('INVALID_NODE', `${path}.textDecoration is invalid.`, `${path}.textDecoration`);
  }
  return null;
}

export function validateImageStyle(
  value: unknown,
  path: string,
): ToolOperationEnvelopeValidationResult | null {
  if (!isPlainRecord(value)) {
    return fail('INVALID_NODE', `${path} must be a plain image style object.`, path);
  }
  const styleExtra = findUnexpectedKey(value, IMAGE_STYLE_KEYS);
  if (styleExtra) {
    return fail('INVALID_NODE', `Unexpected property "${styleExtra}" on ${path}.`, `${path}.${styleExtra}`);
  }
  if (typeof value.fit !== 'string' || !VALID_IMAGE_FITS.has(value.fit)) {
    return fail('INVALID_NODE', `${path}.fit must be "cover", "contain", or "fill".`, `${path}.fit`);
  }
  if (
    value.objectPositionX !== undefined &&
    (!isFiniteNumber(value.objectPositionX) || value.objectPositionX < 0 || value.objectPositionX > 100)
  ) {
    return fail('INVALID_GEOMETRY', `${path}.objectPositionX must be between 0 and 100.`, `${path}.objectPositionX`);
  }
  if (
    value.objectPositionY !== undefined &&
    (!isFiniteNumber(value.objectPositionY) || value.objectPositionY < 0 || value.objectPositionY > 100)
  ) {
    return fail('INVALID_GEOMETRY', `${path}.objectPositionY must be between 0 and 100.`, `${path}.objectPositionY`);
  }
  if (value.radius !== undefined && (!isFiniteNumber(value.radius) || value.radius < 0)) {
    return fail('INVALID_GEOMETRY', `${path}.radius must be a finite number >= 0.`, `${path}.radius`);
  }
  if (value.radiusUnit !== undefined && !isCssLengthUnit(value.radiusUnit)) {
    return fail('INVALID_NODE', `${path}.radiusUnit is not a valid CSS length unit.`, `${path}.radiusUnit`);
  }
  if (value.cornerRadii !== undefined) {
    const err = validateCornerRadii(value.cornerRadii, `${path}.cornerRadii`);
    if (err) return err;
  }
  if (
    value.stroke !== undefined &&
    (typeof value.stroke !== 'string' || value.stroke.length > TOOL_OPERATION_LIMITS.maxColorLength)
  ) {
    return fail('INVALID_NODE', `${path}.stroke must be a string.`, `${path}.stroke`);
  }
  if (value.strokeWidth !== undefined && (!isFiniteNumber(value.strokeWidth) || value.strokeWidth < 0)) {
    return fail('INVALID_GEOMETRY', `${path}.strokeWidth must be a finite number >= 0.`, `${path}.strokeWidth`);
  }
  if (value.strokeWidthUnit !== undefined && !isCssLengthUnit(value.strokeWidthUnit)) {
    return fail('INVALID_NODE', `${path}.strokeWidthUnit is not a valid CSS length unit.`, `${path}.strokeWidthUnit`);
  }
  if (
    value.strokeStyle !== undefined &&
    (typeof value.strokeStyle !== 'string' || !VALID_BORDER_LINE_STYLES.has(value.strokeStyle))
  ) {
    return fail('INVALID_NODE', `${path}.strokeStyle must be "solid", "dashed", or "dotted".`, `${path}.strokeStyle`);
  }
  if (value.borderSides !== undefined && !isBorderSidesConfig(value.borderSides)) {
    return fail('INVALID_NODE', `${path}.borderSides is not a valid border sides configuration.`, `${path}.borderSides`);
  }
  return null;
}
