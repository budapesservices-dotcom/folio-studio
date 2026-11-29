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
  LayoutDirection,
  NodePadding,
  ResponsiveNodeOverride,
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
  readonly gridColumns: ResponsiveFieldSnapshot<number>;
  readonly gap: ResponsiveFieldSnapshot<number>;
  readonly padding: ResponsiveFieldSnapshot<NodePadding>;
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
  const baseGridColumns = Math.max(1, Math.round(node.layout?.gridColumns ?? 2));
  const baseGap = Math.max(0, node.layout?.gap ?? 12);
  const basePadding: NodePadding = node.layout?.padding
    ? { ...node.layout.padding }
    : { ...DEFAULT_PADDING };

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
    gridColumns: resolveField(bp, baseGridColumns, tablet?.gridColumns, mobile?.gridColumns),
    gap: resolveField(bp, baseGap, tablet?.gap, mobile?.gap),
    padding: resolveField(
      bp,
      basePadding,
      tablet?.padding ? { ...tablet.padding } : undefined,
      mobile?.padding ? { ...mobile.padding } : undefined,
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
