/**
 * Pure helpers for Desktop / Tablet / Mobile responsive overrides,
 * inheritance inspection, and non-destructive per-field / per-breakpoint resets.
 *
 * Inheritance model (matches `resolveEffectiveNodeForBreakpoint` in autoLayout.ts):
 * - Desktop is the canonical base.
 * - Tablet inherits from Desktop.
 * - Mobile inherits from Tablet, then Desktop.
 */

import type {
  BreakpointId,
  DesignNode,
  ImageFitMode,
  LayoutAlignItems,
  LayoutDirection,
  LayoutJustifyContent,
  LayoutSizingMode,
  LayoutWrap,
  NodePadding,
  ResponsiveNodeOverride,
  TextAlign,
  TextWrapMode,
} from '../../core/document/types';

export type EditableBreakpointId = Exclude<BreakpointId, 'desktop'>;
export type ResponsiveOverrideField = keyof ResponsiveNodeOverride;
export type ResponsiveFieldSource = 'base' | 'overridden' | 'inherited-tablet' | 'inherited-desktop';

export interface ResponsiveFieldSnapshot<T> {
  readonly value: T;
  readonly source: ResponsiveFieldSource;
  readonly isOverriddenHere: boolean;
}

export interface EffectiveResponsiveSnapshot {
  readonly breakpoint: BreakpointId;
  readonly visible: ResponsiveFieldSnapshot<boolean>;
  readonly width: ResponsiveFieldSnapshot<number>;
  readonly height: ResponsiveFieldSnapshot<number>;
  readonly layoutDirection: ResponsiveFieldSnapshot<LayoutDirection>;
  readonly layoutWrap: ResponsiveFieldSnapshot<LayoutWrap>;
  readonly justifyContent: ResponsiveFieldSnapshot<LayoutJustifyContent>;
  readonly alignItems: ResponsiveFieldSnapshot<LayoutAlignItems>;
  readonly gridColumns: ResponsiveFieldSnapshot<number>;
  readonly gap: ResponsiveFieldSnapshot<number>;
  readonly padding: ResponsiveFieldSnapshot<NodePadding>;
  readonly widthMode: ResponsiveFieldSnapshot<LayoutSizingMode>;
  readonly heightMode: ResponsiveFieldSnapshot<LayoutSizingMode>;
  readonly alignSelf: ResponsiveFieldSnapshot<'auto' | LayoutAlignItems>;
  readonly flexGrow: ResponsiveFieldSnapshot<number>;
  readonly gridColumnSpan: ResponsiveFieldSnapshot<number>;
  readonly gridRowSpan: ResponsiveFieldSnapshot<number>;
  readonly fontSize: ResponsiveFieldSnapshot<number>;
  readonly lineHeight: ResponsiveFieldSnapshot<number>;
  readonly letterSpacing: ResponsiveFieldSnapshot<number>;
  readonly textAlign: ResponsiveFieldSnapshot<TextAlign>;
  readonly textWrap: ResponsiveFieldSnapshot<TextWrapMode>;
  readonly objectFit: ResponsiveFieldSnapshot<ImageFitMode>;
  readonly objectPositionX: ResponsiveFieldSnapshot<number>;
  readonly objectPositionY: ResponsiveFieldSnapshot<number>;
}

const DEFAULT_PADDING: NodePadding = { top: 16, right: 16, bottom: 16, left: 16 };

function resolveField<T>(
  bp: BreakpointId,
  baseValue: T,
  tabletVal: T | undefined,
  mobileVal: T | undefined,
): ResponsiveFieldSnapshot<T> {
  if (bp === 'desktop') {
    return { value: baseValue, source: 'base', isOverriddenHere: false };
  }
  if (bp === 'tablet') {
    if (tabletVal !== undefined) {
      return { value: tabletVal, source: 'overridden', isOverriddenHere: true };
    }
    return { value: baseValue, source: 'inherited-desktop', isOverriddenHere: false };
  }
  // Mobile
  if (mobileVal !== undefined) {
    return { value: mobileVal, source: 'overridden', isOverriddenHere: true };
  }
  if (tabletVal !== undefined) {
    return { value: tabletVal, source: 'inherited-tablet', isOverriddenHere: false };
  }
  return { value: baseValue, source: 'inherited-desktop', isOverriddenHere: false };
}

export function getEffectiveResponsiveSnapshot(
  node: DesignNode,
  bp: BreakpointId,
): EffectiveResponsiveSnapshot {
  const tablet = node.responsive?.tablet;
  const mobile = node.responsive?.mobile;

  const baseDirection: LayoutDirection = node.layout?.direction ?? 'column';
  const baseWrap: LayoutWrap = node.layout?.wrap ?? 'nowrap';
  const baseJustify: LayoutJustifyContent = node.layout?.justifyContent ?? 'start';
  const baseAlign: LayoutAlignItems = node.layout?.alignItems ?? 'stretch';
  const baseGridColumns = Math.max(1, Math.round(node.layout?.gridColumns ?? 2));
  const baseGap = Math.max(0, node.layout?.gap ?? 12);
  const basePadding: NodePadding = node.layout?.padding
    ? { ...node.layout.padding }
    : { ...DEFAULT_PADDING };

  const baseWidthMode: LayoutSizingMode = node.layoutChild?.widthMode ?? 'fixed';
  const baseHeightMode: LayoutSizingMode = node.layoutChild?.heightMode ?? 'fixed';
  const baseAlignSelf: 'auto' | LayoutAlignItems = node.layoutChild?.alignSelf ?? 'auto';
  const baseFlexGrow = Math.max(0, node.layoutChild?.flexGrow ?? 0);
  const baseGridColumnSpan = Math.max(1, Math.round(node.layoutChild?.gridColumnSpan ?? 1));
  const baseGridRowSpan = Math.max(1, Math.round(node.layoutChild?.gridRowSpan ?? 1));

  const baseFontSize = node.type === 'text' ? node.style.fontSize : 16;
  const baseLineHeight = node.type === 'text' ? (node.style.lineHeight ?? 1.4) : 1.4;
  const baseLetterSpacing = node.type === 'text' ? (node.style.letterSpacing ?? 0) : 0;
  const baseTextAlign: TextAlign = node.type === 'text' ? (node.style.textAlign ?? 'left') : 'left';
  const baseTextWrap: TextWrapMode = node.type === 'text' ? (node.style.textWrap ?? 'wrap') : 'wrap';

  const baseObjectFit: ImageFitMode = node.type === 'image' ? node.style.fit : 'cover';
  const baseObjectPositionX = node.type === 'image' ? (node.style.objectPositionX ?? 50) : 50;
  const baseObjectPositionY = node.type === 'image' ? (node.style.objectPositionY ?? 50) : 50;

  return {
    breakpoint: bp,
    visible: resolveField(bp, node.visible, tablet?.visible, mobile?.visible),
    width: resolveField(bp, Math.round(node.width), tablet?.width, mobile?.width),
    height: resolveField(bp, Math.round(node.height), tablet?.height, mobile?.height),
    layoutDirection: resolveField(
      bp,
      baseDirection,
      tablet?.layoutDirection,
      mobile?.layoutDirection,
    ),
    layoutWrap: resolveField(bp, baseWrap, tablet?.layoutWrap, mobile?.layoutWrap),
    justifyContent: resolveField(
      bp,
      baseJustify,
      tablet?.justifyContent,
      mobile?.justifyContent,
    ),
    alignItems: resolveField(bp, baseAlign, tablet?.alignItems, mobile?.alignItems),
    gridColumns: resolveField(bp, baseGridColumns, tablet?.gridColumns, mobile?.gridColumns),
    gap: resolveField(bp, baseGap, tablet?.gap, mobile?.gap),
    padding: resolveField(
      bp,
      basePadding,
      tablet?.padding ? { ...tablet.padding } : undefined,
      mobile?.padding ? { ...mobile.padding } : undefined,
    ),
    widthMode: resolveField(bp, baseWidthMode, tablet?.widthMode, mobile?.widthMode),
    heightMode: resolveField(bp, baseHeightMode, tablet?.heightMode, mobile?.heightMode),
    alignSelf: resolveField(bp, baseAlignSelf, tablet?.alignSelf, mobile?.alignSelf),
    flexGrow: resolveField(bp, baseFlexGrow, tablet?.flexGrow, mobile?.flexGrow),
    gridColumnSpan: resolveField(
      bp,
      baseGridColumnSpan,
      tablet?.gridColumnSpan,
      mobile?.gridColumnSpan,
    ),
    gridRowSpan: resolveField(bp, baseGridRowSpan, tablet?.gridRowSpan, mobile?.gridRowSpan),
    fontSize: resolveField(bp, baseFontSize, tablet?.fontSize, mobile?.fontSize),
    lineHeight: resolveField(bp, baseLineHeight, tablet?.lineHeight, mobile?.lineHeight),
    letterSpacing: resolveField(
      bp,
      baseLetterSpacing,
      tablet?.letterSpacing,
      mobile?.letterSpacing,
    ),
    textAlign: resolveField(bp, baseTextAlign, tablet?.textAlign, mobile?.textAlign),
    textWrap: resolveField(bp, baseTextWrap, tablet?.textWrap, mobile?.textWrap),
    objectFit: resolveField(bp, baseObjectFit, tablet?.objectFit, mobile?.objectFit),
    objectPositionX: resolveField(
      bp,
      baseObjectPositionX,
      tablet?.objectPositionX,
      mobile?.objectPositionX,
    ),
    objectPositionY: resolveField(
      bp,
      baseObjectPositionY,
      tablet?.objectPositionY,
      mobile?.objectPositionY,
    ),
  };
}

function cleanOverrideObject(override: ResponsiveNodeOverride): ResponsiveNodeOverride | undefined {
  const cleaned: ResponsiveNodeOverride = {};
  if (override.visible !== undefined) cleaned.visible = override.visible;
  if (override.width !== undefined && Number.isFinite(override.width) && override.width > 0) {
    cleaned.width = Math.max(1, Math.round(override.width));
  }
  if (override.height !== undefined && Number.isFinite(override.height) && override.height > 0) {
    cleaned.height = Math.max(1, Math.round(override.height));
  }
  if (override.layoutDirection !== undefined) {
    cleaned.layoutDirection = override.layoutDirection;
  }
  if (override.layoutWrap !== undefined) {
    cleaned.layoutWrap = override.layoutWrap;
  }
  if (override.justifyContent !== undefined) {
    cleaned.justifyContent = override.justifyContent;
  }
  if (override.alignItems !== undefined) {
    cleaned.alignItems = override.alignItems;
  }
  if (
    override.gridColumns !== undefined &&
    Number.isFinite(override.gridColumns) &&
    override.gridColumns >= 1
  ) {
    cleaned.gridColumns = Math.max(1, Math.min(24, Math.round(override.gridColumns)));
  }
  if (override.gap !== undefined && Number.isFinite(override.gap) && override.gap >= 0) {
    cleaned.gap = Math.max(0, Math.round(override.gap));
  }
  if (override.padding !== undefined) {
    cleaned.padding = {
      top: Math.max(0, Math.round(override.padding.top)),
      right: Math.max(0, Math.round(override.padding.right)),
      bottom: Math.max(0, Math.round(override.padding.bottom)),
      left: Math.max(0, Math.round(override.padding.left)),
    };
  }
  if (override.widthMode !== undefined) {
    cleaned.widthMode = override.widthMode;
  }
  if (override.heightMode !== undefined) {
    cleaned.heightMode = override.heightMode;
  }
  if (override.alignSelf !== undefined) {
    cleaned.alignSelf = override.alignSelf;
  }
  if (override.flexGrow !== undefined && Number.isFinite(override.flexGrow) && override.flexGrow >= 0) {
    cleaned.flexGrow = Math.max(0, Math.min(24, Math.round(override.flexGrow * 100) / 100));
  }
  if (
    override.gridColumnSpan !== undefined &&
    Number.isFinite(override.gridColumnSpan) &&
    override.gridColumnSpan >= 1
  ) {
    cleaned.gridColumnSpan = Math.max(1, Math.min(24, Math.round(override.gridColumnSpan)));
  }
  if (
    override.gridRowSpan !== undefined &&
    Number.isFinite(override.gridRowSpan) &&
    override.gridRowSpan >= 1
  ) {
    cleaned.gridRowSpan = Math.max(1, Math.min(24, Math.round(override.gridRowSpan)));
  }
  if (override.fontSize !== undefined && Number.isFinite(override.fontSize) && override.fontSize > 0) {
    cleaned.fontSize = Math.max(1, Math.min(512, Math.round(override.fontSize * 100) / 100));
  }
  if (override.lineHeight !== undefined && Number.isFinite(override.lineHeight) && override.lineHeight > 0) {
    cleaned.lineHeight = Math.max(0.5, Math.min(10, Math.round(override.lineHeight * 100) / 100));
  }
  if (override.letterSpacing !== undefined && Number.isFinite(override.letterSpacing)) {
    cleaned.letterSpacing = Math.max(-20, Math.min(100, Math.round(override.letterSpacing * 100) / 100));
  }
  if (override.textAlign !== undefined) {
    cleaned.textAlign = override.textAlign;
  }
  if (override.textWrap !== undefined) {
    cleaned.textWrap = override.textWrap;
  }
  if (override.objectFit !== undefined) {
    cleaned.objectFit = override.objectFit;
  }
  if (override.objectPositionX !== undefined && Number.isFinite(override.objectPositionX)) {
    cleaned.objectPositionX = Math.max(0, Math.min(100, Math.round(override.objectPositionX)));
  }
  if (override.objectPositionY !== undefined && Number.isFinite(override.objectPositionY)) {
    cleaned.objectPositionY = Math.max(0, Math.min(100, Math.round(override.objectPositionY)));
  }
  return Object.keys(cleaned).length > 0 ? cleaned : undefined;
}

/**
 * Updates one or more responsive override properties on `bp` (tablet or mobile)
 * without mutating Desktop base values or the other breakpoint's overrides.
 */
export function patchBreakpointOverride(
  currentResponsive: DesignNode['responsive'],
  bp: EditableBreakpointId,
  patch: Partial<ResponsiveNodeOverride>,
): DesignNode['responsive'] {
  const nextAll: Partial<Record<BreakpointId, ResponsiveNodeOverride>> = {
    ...(currentResponsive ?? {}),
  };
  const merged: ResponsiveNodeOverride = {
    ...(nextAll[bp] ?? {}),
    ...patch,
  };
  const cleaned = cleanOverrideObject(merged);
  if (cleaned) {
    nextAll[bp] = cleaned;
  } else {
    delete nextAll[bp];
  }
  return Object.keys(nextAll).length > 0 ? nextAll : undefined;
}

/**
 * Resets a single override property on `bp` back to Inherit, preserving all other
 * properties on `bp` as well as all overrides on other breakpoints.
 */
export function resetBreakpointField(
  currentResponsive: DesignNode['responsive'],
  bp: EditableBreakpointId,
  field: ResponsiveOverrideField,
): DesignNode['responsive'] {
  if (!currentResponsive?.[bp]) return currentResponsive;
  const nextBp: ResponsiveNodeOverride = { ...currentResponsive[bp] };
  delete nextBp[field];
  const nextAll: Partial<Record<BreakpointId, ResponsiveNodeOverride>> = {
    ...currentResponsive,
  };
  const cleaned = cleanOverrideObject(nextBp);
  if (cleaned) {
    nextAll[bp] = cleaned;
  } else {
    delete nextAll[bp];
  }
  return Object.keys(nextAll).length > 0 ? nextAll : undefined;
}

/**
 * Resets ALL overrides for a single breakpoint (`tablet` OR `mobile`) without
 * touching Desktop base properties or the other breakpoint's overrides.
 */
export function resetSingleBreakpoint(
  currentResponsive: DesignNode['responsive'],
  bp: EditableBreakpointId,
): DesignNode['responsive'] {
  if (!currentResponsive?.[bp]) return currentResponsive;
  const nextAll: Partial<Record<BreakpointId, ResponsiveNodeOverride>> = {
    ...currentResponsive,
  };
  delete nextAll[bp];
  return Object.keys(nextAll).length > 0 ? nextAll : undefined;
}

export function countBreakpointOverrides(
  responsive: DesignNode['responsive'],
  bp: EditableBreakpointId,
): number {
  const ov = responsive?.[bp];
  if (!ov) return 0;
  return Object.values(ov).filter((v) => v !== undefined).length;
}

export function countTotalResponsiveOverrides(responsive: DesignNode['responsive']): number {
  return (
    countBreakpointOverrides(responsive, 'tablet') +
    countBreakpointOverrides(responsive, 'mobile')
  );
}
