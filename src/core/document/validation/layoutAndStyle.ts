import type { DesignTokenCollection } from '../types';
import {
  isCssLengthUnit,
  isCssLengthValue,
  isSafeCssAspectRatio,
  isSafeCssGridTemplate,
} from '../cssUnits';
import { validateDesignTokenCollection } from '../tokens';
import {
  BORDER_LINE_STYLES,
  IMAGE_FIT_VALUES,
  TEXT_ALIGN_VALUES,
  TEXT_WRAP_VALUES,
  isFiniteNumber,
  isRecord,
  isString,
} from './primitives';

const BREAKPOINT_IDS = new Set(['desktop', 'tablet', 'mobile']);
const LAYOUT_MODES = new Set(['none', 'flex', 'grid']);
const STRUCTURED_ORIGIN_KINDS = new Set(['flex', 'grid', 'overlay', 'freeform']);
const LAYOUT_DIRECTIONS = new Set(['row', 'column', 'row-reverse', 'column-reverse']);
const LAYOUT_WRAPS = new Set(['nowrap', 'wrap']);
const LAYOUT_JUSTIFY = new Set(['start', 'center', 'end', 'space-between', 'space-around', 'space-evenly']);
const LAYOUT_ALIGN = new Set(['start', 'center', 'end', 'stretch']);
const LAYOUT_OVERFLOW_VALUES = new Set(['visible', 'clip', 'hidden', 'scroll', 'scroll-y', 'scroll-x', 'auto']);
const LAYOUT_PADDING_MODES = new Set(['uniform', 'per-side']);
const GRID_COLUMNS_MODES = new Set(['fixed', 'auto-fit', 'custom']);
const GRID_ROWS_MODES = new Set(['auto', 'fixed', 'custom']);
const SCROLL_SNAP_TYPES = new Set(['none', 'x', 'y']);
const SCROLL_SNAP_ALIGNS = new Set(['none', 'start', 'center', 'end']);
const LAYOUT_SIZING_MODES = new Set(['fixed', 'hug', 'fill', 'relative']);
const LAYOUT_CHILD_POSITIONS = new Set(['relative', 'absolute', 'fixed', 'sticky']);
const ALIGN_SELF_VALUES = new Set(['auto', 'start', 'center', 'end', 'stretch']);
const HORIZONTAL_CONSTRAINTS = new Set(['left', 'right', 'left-right', 'center', 'scale']);
const VERTICAL_CONSTRAINTS = new Set(['top', 'bottom', 'top-bottom', 'center', 'scale']);
const TRANSITION_PRESETS = new Set(['none', 'fast', 'smooth', 'bouncy']);
const PSEUDO_STATE_KEYS = new Set(['hover', 'active', 'focus', 'disabled']);
const SHADOW_PRESET_VALUES = new Set(['none', 'soft', 'medium', 'hard', 'neon-glow']);
const TOKEN_LAYERS = new Set(['primitive', 'semantic']);
const TOKEN_CATEGORIES = new Set(['color', 'spacing', 'radius', 'typography']);
const TOKEN_UNITS = new Set(['px', 'rem', '%', 'em']);

function isNodePadding(value: unknown): boolean {
  return (
    isRecord(value) &&
    isFiniteNumber(value.top) && value.top >= 0 &&
    isFiniteNumber(value.right) && value.right >= 0 &&
    isFiniteNumber(value.bottom) && value.bottom >= 0 &&
    isFiniteNumber(value.left) && value.left >= 0
  );
}

function isNodeInsetOffsets(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    (value.top === undefined || isCssLengthValue(value.top)) &&
    (value.right === undefined || isCssLengthValue(value.right)) &&
    (value.bottom === undefined || isCssLengthValue(value.bottom)) &&
    (value.left === undefined || isCssLengthValue(value.left))
  );
}

export function isBorderSideStyle(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.width) && value.width >= 0 && value.width <= 128 &&
    (value.widthUnit === undefined || isCssLengthUnit(value.widthUnit)) &&
    isString(value.color) && value.color.length <= 128 &&
    (value.style === undefined || BORDER_LINE_STYLES.has(String(value.style)))
  );
}

export function isBorderSidesConfig(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    (value.top === undefined || isBorderSideStyle(value.top)) &&
    (value.right === undefined || isBorderSideStyle(value.right)) &&
    (value.bottom === undefined || isBorderSideStyle(value.bottom)) &&
    (value.left === undefined || isBorderSideStyle(value.left))
  );
}

export function isCornerRadiiConfig(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    isFiniteNumber(value.topLeft) && value.topLeft >= 0 &&
    isFiniteNumber(value.topRight) && value.topRight >= 0 &&
    isFiniteNumber(value.bottomRight) && value.bottomRight >= 0 &&
    isFiniteNumber(value.bottomLeft) && value.bottomLeft >= 0
  );
}

export function isNodeTransitionConfig(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    TRANSITION_PRESETS.has(String(value.preset)) &&
    (value.durationMs === undefined || (isFiniteNumber(value.durationMs) && value.durationMs >= 0 && value.durationMs <= 10000)) &&
    (value.durationUnit === undefined || value.durationUnit === 'ms' || value.durationUnit === 's')
  );
}

export function isNodeStateOverrides(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return Object.entries(value).every(([stateKey, override]) => {
    if (!PSEUDO_STATE_KEYS.has(stateKey) || !isRecord(override)) return false;
    return (
      (override.fill === undefined || (isString(override.fill) && override.fill.length <= 128)) &&
      (override.stroke === undefined || (isString(override.stroke) && override.stroke.length <= 128)) &&
      (override.strokeWidth === undefined || (isFiniteNumber(override.strokeWidth) && override.strokeWidth >= 0 && override.strokeWidth <= 128)) &&
      (override.opacity === undefined || (isFiniteNumber(override.opacity) && override.opacity >= 0 && override.opacity <= 1)) &&
      (override.radius === undefined || (isFiniteNumber(override.radius) && override.radius >= 0 && override.radius <= 9999)) &&
      (override.scale === undefined || (isFiniteNumber(override.scale) && override.scale >= 0.1 && override.scale <= 5)) &&
      (override.translateY === undefined || (isFiniteNumber(override.translateY) && override.translateY >= -500 && override.translateY <= 500)) &&
      (override.shadowPreset === undefined || SHADOW_PRESET_VALUES.has(String(override.shadowPreset)))
    );
  });
}

export function isNodeCssFilters(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    (value.brightness === undefined || (isFiniteNumber(value.brightness) && value.brightness >= 0 && value.brightness <= 300)) &&
    (value.contrast === undefined || (isFiniteNumber(value.contrast) && value.contrast >= 0 && value.contrast <= 300)) &&
    (value.saturate === undefined || (isFiniteNumber(value.saturate) && value.saturate >= 0 && value.saturate <= 300)) &&
    (value.grayscale === undefined || (isFiniteNumber(value.grayscale) && value.grayscale >= 0 && value.grayscale <= 100))
  );
}

export function isNodeLayoutConfig(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    LAYOUT_MODES.has(String(value.mode)) &&
    LAYOUT_DIRECTIONS.has(String(value.direction)) &&
    (value.wrap === undefined || LAYOUT_WRAPS.has(String(value.wrap))) &&
    (value.justifyContent === undefined || LAYOUT_JUSTIFY.has(String(value.justifyContent))) &&
    (value.alignItems === undefined || LAYOUT_ALIGN.has(String(value.alignItems))) &&
    isFiniteNumber(value.gap) && value.gap >= 0 &&
    (value.columnGap === undefined || (isFiniteNumber(value.columnGap) && value.columnGap >= 0)) &&
    (value.rowGap === undefined || (isFiniteNumber(value.rowGap) && value.rowGap >= 0)) &&
    (value.gridColumns === undefined || (isFiniteNumber(value.gridColumns) && value.gridColumns >= 1 && value.gridColumns <= 24)) &&
    (value.gridColumnsMode === undefined || GRID_COLUMNS_MODES.has(String(value.gridColumnsMode))) &&
    (value.gridMinColumnWidth === undefined || (isCssLengthValue(value.gridMinColumnWidth) && value.gridMinColumnWidth.value > 0)) &&
    (value.gridTemplateColumns === undefined || (isString(value.gridTemplateColumns) && (value.gridTemplateColumns.trim() === '' || isSafeCssGridTemplate(value.gridTemplateColumns)))) &&
    (value.gridRowsMode === undefined || GRID_ROWS_MODES.has(String(value.gridRowsMode))) &&
    (value.gridRows === undefined || (isFiniteNumber(value.gridRows) && value.gridRows >= 1 && value.gridRows <= 24)) &&
    (value.gridTemplateRows === undefined || (isString(value.gridTemplateRows) && (value.gridTemplateRows.trim() === '' || isSafeCssGridTemplate(value.gridTemplateRows)))) &&
    (value.overflow === undefined || LAYOUT_OVERFLOW_VALUES.has(String(value.overflow))) &&
    (value.scrollSnapType === undefined || SCROLL_SNAP_TYPES.has(String(value.scrollSnapType))) &&
    (value.paddingMode === undefined || LAYOUT_PADDING_MODES.has(String(value.paddingMode))) &&
    (value.gapUnit === undefined || isCssLengthUnit(value.gapUnit)) &&
    (value.columnGapUnit === undefined || isCssLengthUnit(value.columnGapUnit)) &&
    (value.rowGapUnit === undefined || isCssLengthUnit(value.rowGapUnit)) &&
    (value.paddingUnit === undefined || isCssLengthUnit(value.paddingUnit)) &&
    (value.structuredOrigin === undefined || STRUCTURED_ORIGIN_KINDS.has(String(value.structuredOrigin))) &&
    isNodePadding(value.padding)
  );
}

export function isNodeLayoutChildConfig(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    (value.position === undefined || LAYOUT_CHILD_POSITIONS.has(String(value.position))) &&
    (value.widthMode === undefined || LAYOUT_SIZING_MODES.has(String(value.widthMode))) &&
    (value.heightMode === undefined || LAYOUT_SIZING_MODES.has(String(value.heightMode))) &&
    (value.widthValue === undefined || (isCssLengthValue(value.widthValue) && value.widthValue.value >= 0)) &&
    (value.heightValue === undefined || (isCssLengthValue(value.heightValue) && value.heightValue.value >= 0)) &&
    (value.widthPercent === undefined || (isFiniteNumber(value.widthPercent) && value.widthPercent > 0 && value.widthPercent <= 1000)) &&
    (value.heightPercent === undefined || (isFiniteNumber(value.heightPercent) && value.heightPercent > 0 && value.heightPercent <= 1000)) &&
    (value.alignSelf === undefined || ALIGN_SELF_VALUES.has(String(value.alignSelf))) &&
    (value.flexGrow === undefined || (isFiniteNumber(value.flexGrow) && value.flexGrow >= 0)) &&
    (value.gridColumnSpan === undefined || (isFiniteNumber(value.gridColumnSpan) && value.gridColumnSpan >= 1 && value.gridColumnSpan <= 24)) &&
    (value.gridColumnSpanFull === undefined || typeof value.gridColumnSpanFull === 'boolean') &&
    (value.gridRowSpan === undefined || (isFiniteNumber(value.gridRowSpan) && value.gridRowSpan >= 1 && value.gridRowSpan <= 12)) &&
    (value.scrollSnapAlign === undefined || SCROLL_SNAP_ALIGNS.has(String(value.scrollSnapAlign))) &&
    (value.zIndex === undefined || (isFiniteNumber(value.zIndex) && value.zIndex >= -9999 && value.zIndex <= 9999)) &&
    (value.minWidth === undefined || (isFiniteNumber(value.minWidth) && value.minWidth >= 0)) &&
    (value.maxWidth === undefined || (isFiniteNumber(value.maxWidth) && value.maxWidth >= 0)) &&
    (value.minHeight === undefined || (isFiniteNumber(value.minHeight) && value.minHeight >= 0)) &&
    (value.maxHeight === undefined || (isFiniteNumber(value.maxHeight) && value.maxHeight >= 0)) &&
    (value.minWidthValue === undefined || (isCssLengthValue(value.minWidthValue) && value.minWidthValue.value >= 0)) &&
    (value.maxWidthValue === undefined || (isCssLengthValue(value.maxWidthValue) && value.maxWidthValue.value >= 0)) &&
    (value.minHeightValue === undefined || (isCssLengthValue(value.minHeightValue) && value.minHeightValue.value >= 0)) &&
    (value.maxHeightValue === undefined || (isCssLengthValue(value.maxHeightValue) && value.maxHeightValue.value >= 0)) &&
    (value.aspectRatio === undefined || (isString(value.aspectRatio) && (value.aspectRatio.trim() === '' || isSafeCssAspectRatio(value.aspectRatio)))) &&
    (value.inset === undefined || isNodeInsetOffsets(value.inset)) &&
    (value.constraints === undefined || (
      isRecord(value.constraints) &&
      HORIZONTAL_CONSTRAINTS.has(String(value.constraints.horizontal)) &&
      VERTICAL_CONSTRAINTS.has(String(value.constraints.vertical))
    ))
  );
}

export function isResponsiveOverrides(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return Object.entries(value).every(([bp, override]) => {
    if (!BREAKPOINT_IDS.has(bp) || !isRecord(override)) return false;
    return (
      (override.visible === undefined || typeof override.visible === 'boolean') &&
      (override.width === undefined || (isFiniteNumber(override.width) && override.width > 0)) &&
      (override.height === undefined || (isFiniteNumber(override.height) && override.height > 0)) &&
      (override.layoutDirection === undefined || LAYOUT_DIRECTIONS.has(String(override.layoutDirection))) &&
      (override.layoutWrap === undefined || LAYOUT_WRAPS.has(String(override.layoutWrap))) &&
      (override.justifyContent === undefined || LAYOUT_JUSTIFY.has(String(override.justifyContent))) &&
      (override.alignItems === undefined || LAYOUT_ALIGN.has(String(override.alignItems))) &&
      (override.gridColumns === undefined || (isFiniteNumber(override.gridColumns) && override.gridColumns >= 1 && override.gridColumns <= 24)) &&
      (override.gap === undefined || (isFiniteNumber(override.gap) && override.gap >= 0)) &&
      (override.padding === undefined || isNodePadding(override.padding)) &&
      (override.widthMode === undefined || LAYOUT_SIZING_MODES.has(String(override.widthMode))) &&
      (override.heightMode === undefined || LAYOUT_SIZING_MODES.has(String(override.heightMode))) &&
      (override.alignSelf === undefined || ALIGN_SELF_VALUES.has(String(override.alignSelf))) &&
      (override.flexGrow === undefined || (isFiniteNumber(override.flexGrow) && override.flexGrow >= 0 && override.flexGrow <= 24)) &&
      (override.gridColumnSpan === undefined || (isFiniteNumber(override.gridColumnSpan) && override.gridColumnSpan >= 1 && override.gridColumnSpan <= 24)) &&
      (override.gridRowSpan === undefined || (isFiniteNumber(override.gridRowSpan) && override.gridRowSpan >= 1 && override.gridRowSpan <= 12)) &&
      (override.fontSize === undefined || (isFiniteNumber(override.fontSize) && override.fontSize > 0 && override.fontSize <= 1000)) &&
      (override.lineHeight === undefined || (isFiniteNumber(override.lineHeight) && override.lineHeight > 0 && override.lineHeight <= 1000)) &&
      (override.letterSpacing === undefined || (isFiniteNumber(override.letterSpacing) && override.letterSpacing >= -200 && override.letterSpacing <= 200)) &&
      (override.textAlign === undefined || TEXT_ALIGN_VALUES.has(String(override.textAlign))) &&
      (override.textWrap === undefined || TEXT_WRAP_VALUES.has(String(override.textWrap))) &&
      (override.objectFit === undefined || IMAGE_FIT_VALUES.has(String(override.objectFit))) &&
      (override.objectPositionX === undefined || (isFiniteNumber(override.objectPositionX) && override.objectPositionX >= 0 && override.objectPositionX <= 100)) &&
      (override.objectPositionY === undefined || (isFiniteNumber(override.objectPositionY) && override.objectPositionY >= 0 && override.objectPositionY <= 100))
    );
  });
}

export function isNodeTokenBindings(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const allowed = new Set(['fill', 'stroke', 'radius', 'gap', 'padding', 'fontSize']);
  return Object.entries(value).every(([key, tokenId]) =>
    allowed.has(key) && (tokenId === undefined || (isString(tokenId) && tokenId.length > 0)),
  );
}

function isDesignTokenValue(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (value.kind === 'alias') {
    return isString(value.tokenId) && value.tokenId.trim().length > 0;
  }
  if (value.kind === 'literal') {
    const validRaw = isString(value.value) || isFiniteNumber(value.value);
    const validUnit = value.unit === undefined || TOKEN_UNITS.has(String(value.unit));
    return validRaw && validUnit;
  }
  return false;
}

export function isDesignTokenCollection(value: unknown): value is DesignTokenCollection {
  if (!isRecord(value)) return false;
  if (!isString(value.activeThemeId) || !value.activeThemeId.trim()) return false;
  if (!Array.isArray(value.themes) || value.themes.length === 0) return false;
  if (!Array.isArray(value.tokens)) return false;

  for (const theme of value.themes) {
    if (!isRecord(theme) || !isString(theme.id) || !theme.id.trim() || !isString(theme.name) || !theme.name.trim()) {
      return false;
    }
  }

  for (const token of value.tokens) {
    if (
      !isRecord(token) ||
      !isString(token.id) || !token.id.trim() ||
      !isString(token.name) || !token.name.trim() ||
      !TOKEN_LAYERS.has(String(token.layer)) ||
      !TOKEN_CATEGORIES.has(String(token.category)) ||
      !isDesignTokenValue(token.value) ||
      (token.description !== undefined && !isString(token.description))
    ) {
      return false;
    }
    if (token.themeValues !== undefined) {
      if (!isRecord(token.themeValues)) return false;
      for (const themeVal of Object.values(token.themeValues)) {
        if (!isDesignTokenValue(themeVal)) return false;
      }
    }
  }

  return validateDesignTokenCollection(value as unknown as DesignTokenCollection).ok;
}

const SURFACE_3D_BEVEL_STYLES = new Set([
  'inner',
  'outer',
  'pillow',
  'glass-rim',
  'deboss',
  'recessed',
  'engraved',
  'groove',
  'chisel',
]);

const SURFACE_3D_PRESET_IDS = new Set([
  'custom',
  'soft-clay',
  'glass-rim',
  'tactile-button',
  'hard-emboss',
  'matte-pillow',
  'soft-deboss',
  'recessed-well',
  'engraved-metal',
  'milled-groove',
  'chisel-cut',
  'isometric-card',
  'extruded-badge',
  'holographic-card',
]);

export function isNodeSurface3D(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (typeof value.enabled !== 'boolean') return false;
  if (value.preset !== undefined && !SURFACE_3D_PRESET_IDS.has(String(value.preset))) return false;

  const lighting = value.lighting;
  if (
    !isRecord(lighting) ||
    !isFiniteNumber(lighting.azimuth) ||
    !isFiniteNumber(lighting.elevation) || lighting.elevation < 5 || lighting.elevation > 85 ||
    !isFiniteNumber(lighting.intensity) || lighting.intensity < 0 || lighting.intensity > 100 ||
    !isFiniteNumber(lighting.specular) || lighting.specular < 0 || lighting.specular > 100 ||
    !isFiniteNumber(lighting.ambient) || lighting.ambient < 0 || lighting.ambient > 100 ||
    !isString(lighting.lightColor) || lighting.lightColor.length === 0 || lighting.lightColor.length > 128 ||
    !isString(lighting.shadowColor) || lighting.shadowColor.length === 0 || lighting.shadowColor.length > 128
  ) {
    return false;
  }

  const bevel = value.bevel;
  if (
    !isRecord(bevel) ||
    !SURFACE_3D_BEVEL_STYLES.has(String(bevel.style)) ||
    !isFiniteNumber(bevel.depth) || bevel.depth < 0 || bevel.depth > 32 ||
    !isFiniteNumber(bevel.softness) || bevel.softness < 0 || bevel.softness > 100 ||
    !isFiniteNumber(bevel.strength) || bevel.strength < 0 || bevel.strength > 100
  ) {
    return false;
  }

  if (value.tilt !== undefined) {
    const tilt = value.tilt;
    if (
      !isRecord(tilt) ||
      typeof tilt.enabled !== 'boolean' ||
      !isFiniteNumber(tilt.perspective) || tilt.perspective < 200 || tilt.perspective > 2500 ||
      !isFiniteNumber(tilt.rotateX) || tilt.rotateX < -65 || tilt.rotateX > 65 ||
      !isFiniteNumber(tilt.rotateY) || tilt.rotateY < -65 || tilt.rotateY > 65
    ) {
      return false;
    }
  }

  if (value.extrusion !== undefined) {
    const extrusion = value.extrusion;
    if (
      !isRecord(extrusion) ||
      typeof extrusion.enabled !== 'boolean' ||
      !isFiniteNumber(extrusion.depth) || extrusion.depth < 0 || extrusion.depth > 48 ||
      (extrusion.color !== undefined && (!isString(extrusion.color) || extrusion.color.length > 128)) ||
      typeof extrusion.autoShade !== 'boolean' ||
      !isFiniteNumber(extrusion.shadeStrength) || extrusion.shadeStrength < 0 || extrusion.shadeStrength > 100
    ) {
      return false;
    }
  }

  if (value.interactive !== undefined) {
    const interactive = value.interactive;
    if (
      !isRecord(interactive) ||
      typeof interactive.enabled !== 'boolean' ||
      !isFiniteNumber(interactive.maxTilt) || interactive.maxTilt < 2 || interactive.maxTilt > 35 ||
      !isFiniteNumber(interactive.perspective) || interactive.perspective < 200 || interactive.perspective > 2500 ||
      !isFiniteNumber(interactive.scaleOnHover) || interactive.scaleOnHover < 1 || interactive.scaleOnHover > 1.15 ||
      typeof interactive.glare !== 'boolean' ||
      !isFiniteNumber(interactive.glareOpacity) || interactive.glareOpacity < 0 || interactive.glareOpacity > 100 ||
      !isFiniteNumber(interactive.speedMs) || interactive.speedMs < 80 || interactive.speedMs > 800 ||
      (interactive.reverse !== undefined && typeof interactive.reverse !== 'boolean')
    ) {
      return false;
    }
  }

  return true;
}

