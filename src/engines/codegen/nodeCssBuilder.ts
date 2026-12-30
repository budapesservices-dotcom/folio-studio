import {
  formatCssLengthValue,
  isSafeCssGridTemplate,
  normalizeCssAspectRatio,
} from '../../core/document/cssUnits';
import {
  buildCssEffectsAndBlendDeclarations,
  buildNodeTransitionCss,
  resolveShadowPresetCss,
} from '../../core/document/styling';
import type {
  AssetReference,
  BorderSidesConfig,
  CornerRadiiConfig,
  CssLengthUnit,
  DesignNode,
  DesignTokenCollection,
  NodeLayoutConfig,
  NodePadding,
} from '../../core/document/types';
import { isAutoLayoutContainerNode } from '../../core/document/layers';
import {
  computeChildCssRelativePlacement,
  formatNodeCssTransformOrigin,
  hasPersistentVisualTransform,
  roundTransformNum,
} from '../../core/transform';
import { hasActiveTrimPath } from '../../core/document/pathStudio';
import { sanitizeCssValue } from './sanitize';
import {
  getNodeBorderInset,
  isTransparentStrokeColor,
  mapAlignItems,
  mapJustifyContent,
  PSEUDO_STATE_ORDER,
  resolveSemanticTag,
  resolveTokenCssVar,
  roundCss,
} from './compilerSharedUtils';
import {
  buildSurface3DSpecularOverlayRule,
  composeTransformWith3D,
  emitSurface3DCss,
  emitSurface3DTransformFragment,
  isSurface3DActive,
  mergeSurface3DBoxShadowIntoDeclarations,
  mergeSurface3DTextShadowIntoDeclarations,
  mergeSurface3DTransformIntoDeclarations,
  nodeNeedsExportSvgSurface3DFilter,
  resolveNodeSolidFillColor,
  shouldUseCssSurface3D,
} from '../effects3d';
import {
  buildVectorMaskId,
  isAnyClipMaskBaseHidden,
  isAnyClipMaskBaseVisibilityDynamic,
  isMaskBaseDynamicallyTransformed,
  needsClipHostWrapper,
  needsSvgMaskForClip,
  resolveNodeClipMaskChain,
  type DynamicTransformTargets,
  type DynamicVisibilityTargets,
} from './clipMaskCompiler';
import { buildShapeContainerClipId } from './inlineSvgCompiler';
import {
  buildCssBackgroundWithMediaFills,
  nodeRequiresDomMediaLayers,
  type CodegenMediaAssetMode,
} from './mediaFillCompiler';

function mapGridJustifyItems(value: NodeLayoutConfig['justifyContent']): string | null {
  switch (value) {
    case 'center': return 'center';
    case 'end': return 'end';
    case 'start': return 'start';
    default:
      return null;
  }
}

function resolveCssBorderStyle(strokeDasharray?: string): 'solid' | 'dashed' | 'dotted' {
  const trimmed = strokeDasharray?.trim();
  if (!trimmed) return 'solid';
  const firstToken = Number(trimmed.split(/[\s,]+/)[0]);
  if (Number.isFinite(firstToken) && firstToken > 0 && firstToken <= 3) {
    return 'dotted';
  }
  return 'dashed';
}

function emitOverflowAndScrollSnap(layout: NodeLayoutConfig, declarations: string[]): void {
  if (layout.overflow === 'scroll' || layout.overflow === 'auto') {
    declarations.push('overflow: auto;');
  } else if (layout.overflow === 'scroll-y') {
    declarations.push('overflow-y: auto;');
    declarations.push('overflow-x: hidden;');
  } else if (layout.overflow === 'scroll-x') {
    declarations.push('overflow-x: auto;');
    declarations.push('overflow-y: hidden;');
  } else if (layout.overflow === 'clip') {
    declarations.push('overflow: clip;');
  } else if (layout.overflow === 'hidden') {
    declarations.push('overflow: hidden;');
  } else if (layout.overflow === 'visible') {
    declarations.push('overflow: visible;');
  }

  if (layout.scrollSnapType === 'x') {
    declarations.push('scroll-snap-type: x mandatory;');
  } else if (layout.scrollSnapType === 'y') {
    declarations.push('scroll-snap-type: y mandatory;');
  }
}

function formatPaddingWithUnit(padding: NodePadding, unit: CssLengthUnit = 'px'): string {
  const t = roundCss(padding.top);
  const r = roundCss(padding.right);
  const b = roundCss(padding.bottom);
  const l = roundCss(padding.left);
  if (t === r && r === b && b === l) return `${t}${unit}`;
  if (t === b && l === r) return `${t}${unit} ${r}${unit}`;
  return `${t}${unit} ${r}${unit} ${b}${unit} ${l}${unit}`;
}

function emitBorderSidesCss(borderSides: BorderSidesConfig, declarations: string[]): boolean {
  let emitted = false;
  const sideEntries: Array<['top' | 'right' | 'bottom' | 'left', BorderSidesConfig['top']]> = [
    ['top', borderSides.top],
    ['right', borderSides.right],
    ['bottom', borderSides.bottom],
    ['left', borderSides.left],
  ];
  for (const [side, cfg] of sideEntries) {
    if (!cfg || cfg.width <= 0 || isTransparentStrokeColor(cfg.color)) continue;
    const unit = cfg.widthUnit ?? 'px';
    const style = cfg.style ?? 'solid';
    const color = sanitizeCssValue(cfg.color, 'transparent');
    declarations.push(`border-${side}: ${roundCss(cfg.width)}${unit} ${style} ${color};`);
    emitted = true;
  }
  return emitted;
}

function formatCornerRadiiCss(radii: CornerRadiiConfig, unit: CssLengthUnit = 'px'): string {
  const tl = roundCss(radii.topLeft);
  const tr = roundCss(radii.topRight);
  const br = roundCss(radii.bottomRight);
  const bl = roundCss(radii.bottomLeft);
  if (tl === tr && tr === br && br === bl) return `${tl}${unit}`;
  return `${tl}${unit} ${tr}${unit} ${br}${unit} ${bl}${unit}`;
}

export interface PseudoStateCssRule {
  readonly selector: string;
  readonly declarations: string[];
}

/**
 * Generates deterministic CSS pseudo-state rules (:hover, :focus, :active, :disabled)
 * shared across HTML/CSS Compiler, Live Preview, and React TSX Compiler.
 */
export function buildNodePseudoStateCssRules(
  node: DesignNode,
  selector: string,
): PseudoStateCssRule[] {
  const overrides = node.stateOverrides;
  if (!overrides) return [];
  const rules: PseudoStateCssRule[] = [];

  for (const stateKey of PSEUDO_STATE_ORDER) {
    const patch = overrides[stateKey];
    if (!patch) continue;
    const decls: string[] = [];
    if (patch.fill) {
      const safeFill = sanitizeCssValue(patch.fill, 'transparent');
      if (node.type === 'text') {
        decls.push(`color: ${safeFill};`);
      } else {
        decls.push(`background: ${safeFill};`);
      }
    }
    if (patch.stroke) {
      decls.push(`border-color: ${sanitizeCssValue(patch.stroke, 'transparent')};`);
    }
    if (patch.strokeWidth !== undefined) {
      decls.push(`border-width: ${roundCss(patch.strokeWidth)}px;`);
      if (!patch.stroke) {
        decls.push('border-style: solid;');
      }
    }
    if (patch.opacity !== undefined) {
      decls.push(`opacity: ${roundCss(patch.opacity)};`);
    }
    if (patch.radius !== undefined) {
      decls.push(`border-radius: ${roundCss(patch.radius)}px;`);
    }
    const transforms: string[] = [];
    if (hasPersistentVisualTransform(node)) {
      const vx = roundCss(node.visualOffset?.x ?? 0);
      const vy = roundCss((node.visualOffset?.y ?? 0) + (patch.translateY ?? 0));
      if (Math.abs(vx) > 0.005 && Math.abs(vy) > 0.005) {
        transforms.push(`translate(${vx}px, ${vy}px)`);
      } else if (Math.abs(vx) > 0.005) {
        transforms.push(`translateX(${vx}px)`);
      } else if (Math.abs(vy) > 0.005) {
        transforms.push(`translateY(${vy}px)`);
      }
      if (node.type !== 'group' && Math.abs(node.rotation) > 0.01) {
        transforms.push(`rotate(${roundCss(node.rotation)}deg)`);
      }
      const effSx = roundTransformNum((node.scaleX ?? 1) * (patch.scale ?? 1), 4);
      const effSy = roundTransformNum((node.scaleY ?? 1) * (patch.scale ?? 1), 4);
      if (Math.abs(effSx - 1) > 0.0001 || Math.abs(effSy - 1) > 0.0001) {
        transforms.push(Math.abs(effSx - effSy) <= 0.0001 ? `scale(${effSx})` : `scale(${effSx}, ${effSy})`);
      }
    } else {
      if (Math.abs(node.rotation) > 0.01) {
        transforms.push(`rotate(${roundCss(node.rotation)}deg)`);
      }
      if (patch.translateY !== undefined && Math.abs(patch.translateY) > 0.01) {
        transforms.push(`translateY(${roundCss(patch.translateY)}px)`);
      }
      if (patch.scale !== undefined && Math.abs(patch.scale - 1) > 0.001) {
        transforms.push(`scale(${roundCss(patch.scale)})`);
      }
    }
    if (transforms.length > 0 && (patch.translateY !== undefined || patch.scale !== undefined)) {
      const tiltFragment = emitSurface3DTransformFragment(node.surface3d);
      const composed = composeTransformWith3D(transforms.join(' '), tiltFragment);
      if (composed) {
        decls.push(`transform: ${composed};`);
      }
    }
    if (patch.shadowPreset) {
      const shadowVal = resolveShadowPresetCss(patch.shadowPreset);
      if (shadowVal) decls.push(`box-shadow: ${shadowVal};`);
    }
    if (decls.length > 0) {
      const stateSelector =
        stateKey === 'disabled'
          ? `${selector}:disabled, ${selector}[aria-disabled="true"]`
          : `${selector}:${stateKey}`;
      rules.push({ selector: stateSelector, declarations: decls });
    }
  }
  return rules;
}

export function buildNodeCssDeclarations(
  node: DesignNode,
  tokens: DesignTokenCollection,
  options: {
    parent: DesignNode | null;
    isChildOfAutoLayout: boolean;
    isInstanceChild: boolean;
    hasRootAutoLayout: boolean;
    originOffset: { x: number; y: number };
    nodeById?: ReadonlyMap<string, DesignNode>;
    allNodes?: readonly DesignNode[];
    maskPrefix?: string;
    idPrefix?: string;
    dynamicTransformTargets?: DynamicTransformTargets;
    dynamicVisibilityTargets?: DynamicVisibilityTargets;
    morphNodeIds?: ReadonlySet<string>;
    trimNodeIds?: ReadonlySet<string>;
    emittedId?: string;
    omitVectorMaskCss?: boolean;
    omitShapeClipCss?: boolean;
    surface3dSvgFilterId?: string;
    omitSurface3DSvgFilterCss?: boolean;
    assetsById?: ReadonlyMap<string, AssetReference>;
    assetMode?: CodegenMediaAssetMode;
  },
): string[] {
  const {
    parent,
    isChildOfAutoLayout,
    isInstanceChild,
    hasRootAutoLayout,
    originOffset,
    nodeById,
    allNodes,
    maskPrefix,
    idPrefix,
    dynamicTransformTargets,
    dynamicVisibilityTargets,
    morphNodeIds,
    trimNodeIds,
    emittedId,
    omitVectorMaskCss,
    omitShapeClipCss,
    surface3dSvgFilterId,
    omitSurface3DSvgFilterCss,
    assetsById,
    assetMode,
  } = options;
  const declarations: string[] = [];

  const clipMaskChain = node.clipMaskBaseId && nodeById ? resolveNodeClipMaskChain(node, nodeById) : [];
  const hiddenByMaskBase = isAnyClipMaskBaseHidden(clipMaskChain, allNodes, nodeById);

  const nodeIsAutoLayoutContainer = isAutoLayoutContainerNode(node);

  if (!node.visible || hiddenByMaskBase) {
    declarations.push('display: none;');
  } else if (nodeIsAutoLayoutContainer && node.layout.mode === 'flex') {
    declarations.push('display: flex;');
    declarations.push(`flex-direction: ${node.layout.direction};`);
    if (node.layout.wrap === 'wrap') {
      declarations.push('flex-wrap: wrap;');
      declarations.push('align-content: flex-start;');
    }
    declarations.push(`justify-content: ${mapJustifyContent(node.layout.justifyContent)};`);
    declarations.push(`align-items: ${mapAlignItems(node.layout.alignItems)};`);
    const gapVar = resolveTokenCssVar(tokens, node.tokenBindings?.gap);
    if (gapVar) {
      declarations.push(`gap: ${gapVar};`);
    } else {
      const rowGap = roundCss(node.layout.rowGap ?? node.layout.gap);
      const colGap = roundCss(node.layout.columnGap ?? node.layout.gap);
      const rowUnit = node.layout.rowGapUnit ?? node.layout.gapUnit ?? 'px';
      const colUnit = node.layout.columnGapUnit ?? node.layout.gapUnit ?? 'px';
      declarations.push(
        rowGap === colGap && rowUnit === colUnit
          ? `gap: ${rowGap}${rowUnit};`
          : `gap: ${rowGap}${rowUnit} ${colGap}${colUnit};`,
      );
    }
    const padVar = resolveTokenCssVar(tokens, node.tokenBindings?.padding);
    declarations.push(
      `padding: ${padVar ?? formatPaddingWithUnit(node.layout.padding, node.layout.paddingUnit ?? 'px')};`,
    );
    emitOverflowAndScrollSnap(node.layout, declarations);
  } else if (nodeIsAutoLayoutContainer && node.layout.mode === 'grid') {
    declarations.push('display: grid;');
    const colMode = node.layout.gridColumnsMode ?? 'fixed';
    if (colMode === 'auto-fit') {
      const minW = formatCssLengthValue(node.layout.gridMinColumnWidth ?? { value: 220, unit: 'px' });
      declarations.push(`grid-template-columns: repeat(auto-fit, minmax(${minW}, 1fr));`);
    } else if (colMode === 'custom' && node.layout.gridTemplateColumns && isSafeCssGridTemplate(node.layout.gridTemplateColumns)) {
      declarations.push(`grid-template-columns: ${node.layout.gridTemplateColumns.trim()};`);
    } else {
      const cols = Math.max(1, Math.round(node.layout.gridColumns ?? 2));
      declarations.push(`grid-template-columns: repeat(${cols}, minmax(0, 1fr));`);
    }

    if (node.layout.gridRowsMode === 'fixed' && node.layout.gridRows && node.layout.gridRows >= 1) {
      declarations.push(`grid-template-rows: repeat(${Math.round(node.layout.gridRows)}, minmax(0, 1fr));`);
    } else if (
      node.layout.gridRowsMode === 'custom'
      && node.layout.gridTemplateRows
      && isSafeCssGridTemplate(node.layout.gridTemplateRows)
    ) {
      declarations.push(`grid-template-rows: ${node.layout.gridTemplateRows.trim()};`);
    } else {
      declarations.push('align-content: start;');
    }

    if (node.layout.justifyContent && node.layout.justifyContent !== 'start') {
      const gridJustifyItems = mapGridJustifyItems(node.layout.justifyContent);
      if (gridJustifyItems) {
        declarations.push(`justify-items: ${gridJustifyItems};`);
      } else {
        declarations.push(`justify-content: ${mapJustifyContent(node.layout.justifyContent)};`);
      }
    }
    if (node.layout.alignItems && node.layout.alignItems !== 'stretch') {
      declarations.push(`align-items: ${mapAlignItems(node.layout.alignItems)};`);
    }

    const gapVar = resolveTokenCssVar(tokens, node.tokenBindings?.gap);
    if (gapVar) {
      declarations.push(`gap: ${gapVar};`);
    } else {
      const rowGap = roundCss(node.layout.rowGap ?? node.layout.gap);
      const colGap = roundCss(node.layout.columnGap ?? node.layout.gap);
      const rowUnit = node.layout.rowGapUnit ?? node.layout.gapUnit ?? 'px';
      const colUnit = node.layout.columnGapUnit ?? node.layout.gapUnit ?? 'px';
      declarations.push(
        rowGap === colGap && rowUnit === colUnit
          ? `gap: ${rowGap}${rowUnit};`
          : `gap: ${rowGap}${rowUnit} ${colGap}${colUnit};`,
      );
    }
    const padVar = resolveTokenCssVar(tokens, node.tokenBindings?.padding);
    declarations.push(
      `padding: ${padVar ?? formatPaddingWithUnit(node.layout.padding, node.layout.paddingUnit ?? 'px')};`,
    );
    emitOverflowAndScrollSnap(node.layout, declarations);
  } else if (node.type !== 'group' && node.layout && node.layout.mode === 'none') {
    emitOverflowAndScrollSnap(node.layout, declarations);
  }

  const explicitPosition = node.layoutChild?.position;
  const isOutOfFlowInAutoLayout =
    isChildOfAutoLayout && (explicitPosition === 'absolute' || explicitPosition === 'fixed');
  const resolvedFixedWidth = node.layoutChild?.widthValue
    ? formatCssLengthValue(node.layoutChild.widthValue)
    : `${roundCss(node.width)}px`;
  const resolvedFixedHeight = node.layoutChild?.heightValue
    ? formatCssLengthValue(node.layoutChild.heightValue)
    : `${roundCss(node.height)}px`;

  const emitBoundsAndPositionExtras = () => {
    const cfg = node.layoutChild;
    if (!cfg) return;
    if (cfg.minWidthValue) declarations.push(`min-width: ${formatCssLengthValue(cfg.minWidthValue)};`);
    else if (cfg.minWidth !== undefined) declarations.push(`min-width: ${roundCss(cfg.minWidth)}px;`);
    if (cfg.maxWidthValue) declarations.push(`max-width: ${formatCssLengthValue(cfg.maxWidthValue)};`);
    else if (cfg.maxWidth !== undefined) declarations.push(`max-width: ${roundCss(cfg.maxWidth)}px;`);
    if (cfg.minHeightValue) declarations.push(`min-height: ${formatCssLengthValue(cfg.minHeightValue)};`);
    else if (cfg.minHeight !== undefined) declarations.push(`min-height: ${roundCss(cfg.minHeight)}px;`);
    if (cfg.maxHeightValue) declarations.push(`max-height: ${formatCssLengthValue(cfg.maxHeightValue)};`);
    else if (cfg.maxHeight !== undefined) declarations.push(`max-height: ${roundCss(cfg.maxHeight)}px;`);
    if (cfg.aspectRatio) {
      const normalized = normalizeCssAspectRatio(cfg.aspectRatio);
      if (normalized && normalized !== 'auto') {
        declarations.push(`aspect-ratio: ${normalized};`);
      }
    }
    if (cfg.scrollSnapAlign && cfg.scrollSnapAlign !== 'none') {
      declarations.push(`scroll-snap-align: ${cfg.scrollSnapAlign};`);
    }
  };

  const emitExplicitInsets = () => {
    const inset = node.layoutChild?.inset;
    if (!inset) return false;
    let hasInset = false;
    if (inset.top) { declarations.push(`top: ${formatCssLengthValue(inset.top)};`); hasInset = true; }
    if (inset.right) { declarations.push(`right: ${formatCssLengthValue(inset.right)};`); hasInset = true; }
    if (inset.bottom) { declarations.push(`bottom: ${formatCssLengthValue(inset.bottom)};`); hasInset = true; }
    if (inset.left) { declarations.push(`left: ${formatCssLengthValue(inset.left)};`); hasInset = true; }
    return hasInset;
  };

  const transformParts: string[] = [];
  let resolvedLocalRotation = node.type === 'group' ? 0 : roundCss(node.rotation || 0);
  let resolvedVisualOffset: { readonly x: number; readonly y: number } | undefined = node.visualOffset;
  const hasExplicitMinW = node.layoutChild?.minWidthValue !== undefined || node.layoutChild?.minWidth !== undefined;
  const hasExplicitMinH = node.layoutChild?.minHeightValue !== undefined || node.layoutChild?.minHeight !== undefined;

  if (isChildOfAutoLayout && !isOutOfFlowInAutoLayout) {
    declarations.push(`position: ${explicitPosition === 'sticky' ? 'sticky' : 'relative'};`);
    if (explicitPosition === 'sticky') {
      if (!emitExplicitInsets()) {
        declarations.push('top: 0px;');
      }
    }
    const parentMode = parent?.layout?.mode ?? 'flex';
    const widthMode = node.layoutChild?.widthMode ?? (parentMode === 'grid' ? 'fill' : 'fixed');
    const heightMode = node.layoutChild?.heightMode ?? 'fixed';
    const parentIsRow =
      parentMode === 'flex'
      && (parent?.layout?.direction === 'row' || parent?.layout?.direction === 'row-reverse' || !parent?.layout?.direction);
    const growWeight = Math.max(1, roundCss(node.layoutChild?.flexGrow ?? 1));

    if (widthMode === 'fill') {
      declarations.push('width: 100%;');
      if (parentIsRow) {
        declarations.push(`flex: ${growWeight} 1 0%;`);
        if (!hasExplicitMinW) declarations.push('min-width: 0;');
      } else if (parentMode === 'flex') {
        declarations.push('align-self: stretch;');
      }
    } else if (widthMode === 'relative') {
      declarations.push(`width: ${roundCss(node.layoutChild?.widthPercent ?? 100)}%;`);
      if (parentIsRow) declarations.push('flex-shrink: 0;');
    } else if (widthMode === 'hug') {
      declarations.push('width: fit-content;');
      if (parentIsRow) declarations.push('flex-shrink: 0;');
    } else {
      declarations.push(`width: ${resolvedFixedWidth};`);
      if (parentIsRow) declarations.push('flex-shrink: 0;');
    }

    if (heightMode === 'fill') {
      declarations.push('height: 100%;');
      if (!parentIsRow && parentMode === 'flex') {
        declarations.push(`flex: ${growWeight} 1 0%;`);
        if (!hasExplicitMinH) declarations.push('min-height: 0;');
      } else {
        declarations.push('align-self: stretch;');
      }
    } else if (heightMode === 'relative') {
      declarations.push(`height: ${roundCss(node.layoutChild?.heightPercent ?? 100)}%;`);
      if (!parentIsRow && parentMode === 'flex') declarations.push('flex-shrink: 0;');
    } else if (heightMode === 'hug') {
      declarations.push('height: fit-content;');
      if (!parentIsRow && parentMode === 'flex') declarations.push('flex-shrink: 0;');
    } else if (node.type === 'text') {
      declarations.push(`min-height: ${resolvedFixedHeight};`);
      if (!parentIsRow && parentMode === 'flex') declarations.push('flex-shrink: 0;');
    } else {
      declarations.push(`height: ${resolvedFixedHeight};`);
      if (!parentIsRow && parentMode === 'flex') declarations.push('flex-shrink: 0;');
    }

    if (parentMode === 'grid') {
      if (node.layoutChild?.gridColumnSpanFull) {
        declarations.push('grid-column: 1 / -1;');
      } else if (node.layoutChild?.gridColumnSpan && node.layoutChild.gridColumnSpan > 1) {
        declarations.push(`grid-column: span ${Math.round(node.layoutChild.gridColumnSpan)};`);
      }
      if (node.layoutChild?.gridRowSpan && node.layoutChild.gridRowSpan > 1) {
        declarations.push(`grid-row: span ${Math.round(node.layoutChild.gridRowSpan)};`);
      }
    }
    emitBoundsAndPositionExtras();
    if (node.layoutChild?.alignSelf && node.layoutChild.alignSelf !== 'auto') {
      declarations.push(`align-self: ${mapAlignItems(node.layoutChild.alignSelf)};`);
    }
    if (node.layoutChild?.zIndex !== undefined) {
      declarations.push(`z-index: ${Math.round(node.layoutChild.zIndex)};`);
    }
  } else {
    void hasRootAutoLayout;
    const borderInset = parent ? getNodeBorderInset(parent) : { left: 0, top: 0 };
    const relativePlacement = computeChildCssRelativePlacement({
      node,
      parent,
      originOffset,
      borderInset,
      isChildOfAutoLayout,
    });
    resolvedLocalRotation = roundCss(relativePlacement.localRotationDeg);
    resolvedVisualOffset = relativePlacement.localVisualOffset;
    const relX = roundCss(relativePlacement.left);
    const relY = roundCss(relativePlacement.top);
    const isExplicitRelative = !parent && !isInstanceChild && explicitPosition === 'relative';
    const pos = isExplicitRelative
      ? 'relative'
      : explicitPosition === 'fixed' || explicitPosition === 'sticky'
        ? explicitPosition
        : 'absolute';
    declarations.push(`position: ${pos};`);
    const hasExplicitInsets = emitExplicitInsets();
    const constraints = isOutOfFlowInAutoLayout ? node.layoutChild?.constraints : undefined;
    const parentPad = parent?.layout?.padding ?? { top: 0, right: 0, bottom: 0, left: 0 };
    const pinnedHStretch = Boolean(constraints?.horizontal === 'left-right' && !hasExplicitInsets);
    const pinnedVStretch = Boolean(constraints?.vertical === 'top-bottom' && !hasExplicitInsets);

    if (!hasExplicitInsets && pos !== 'relative') {
      if (constraints?.horizontal === 'left') {
        declarations.push(`left: ${roundCss(parentPad.left)}px;`);
      } else if (constraints?.horizontal === 'right') {
        declarations.push(`right: ${roundCss(parentPad.right)}px;`);
      } else if (constraints?.horizontal === 'left-right') {
        declarations.push(`left: ${roundCss(parentPad.left)}px;`);
        declarations.push(`right: ${roundCss(parentPad.right)}px;`);
      } else if (constraints?.horizontal === 'center') {
        declarations.push('left: 50%;');
        transformParts.push('translateX(-50%)');
      } else {
        declarations.push(`left: ${relX}px;`);
      }

      if (constraints?.vertical === 'top') {
        declarations.push(`top: ${roundCss(parentPad.top)}px;`);
      } else if (constraints?.vertical === 'bottom') {
        declarations.push(`bottom: ${roundCss(parentPad.bottom)}px;`);
      } else if (constraints?.vertical === 'top-bottom') {
        declarations.push(`top: ${roundCss(parentPad.top)}px;`);
        declarations.push(`bottom: ${roundCss(parentPad.bottom)}px;`);
      } else if (constraints?.vertical === 'center') {
        declarations.push('top: 50%;');
        transformParts.push('translateY(-50%)');
      } else {
        declarations.push(`top: ${relY}px;`);
      }
    } else if (pos === 'sticky' && !hasExplicitInsets) {
      declarations.push('top: 0px;');
    }

    if (pinnedHStretch) {
      declarations.push('width: auto;');
    } else if (node.layoutChild?.widthMode === 'relative') {
      declarations.push(`width: ${roundCss(node.layoutChild.widthPercent ?? 100)}%;`);
    } else if (node.layoutChild?.widthMode === 'hug') {
      declarations.push('width: fit-content;');
    } else if (node.layoutChild?.widthMode === 'fill') {
      declarations.push('width: 100%;');
    } else {
      declarations.push(`width: ${resolvedFixedWidth};`);
    }

    if (pinnedVStretch) {
      declarations.push('height: auto;');
    } else if (node.layoutChild?.heightMode === 'relative') {
      declarations.push(`height: ${roundCss(node.layoutChild.heightPercent ?? 100)}%;`);
    } else if (node.layoutChild?.heightMode === 'hug') {
      declarations.push('height: fit-content;');
    } else if (node.layoutChild?.heightMode === 'fill') {
      declarations.push('height: 100%;');
    } else if (node.type !== 'text') {
      declarations.push(`height: ${resolvedFixedHeight};`);
    }
    emitBoundsAndPositionExtras();
    if (node.layoutChild?.zIndex !== undefined) {
      declarations.push(`z-index: ${Math.round(node.layoutChild.zIndex)};`);
    }
  }

  // V2.3 Canonical CSS Transform Order: translate(visualOffset) -> rotate -> scale(scaleX, scaleY)
  // Flow children inside Flex/Stack or Grid keep `position: relative` and apply `visualOffset` purely via CSS `transform`.
  const vx = roundCss(resolvedVisualOffset?.x ?? 0);
  const vy = roundCss(resolvedVisualOffset?.y ?? 0);
  if (Math.abs(vx) > 0.005 && Math.abs(vy) > 0.005) {
    transformParts.push(`translate(${vx}px, ${vy}px)`);
  } else if (Math.abs(vx) > 0.005) {
    transformParts.push(`translateX(${vx}px)`);
  } else if (Math.abs(vy) > 0.005) {
    transformParts.push(`translateY(${vy}px)`);
  }

  if (Math.abs(resolvedLocalRotation) > 0.01) {
    transformParts.push(`rotate(${resolvedLocalRotation}deg)`);
  }

  const sx = roundTransformNum(node.scaleX ?? 1, 4);
  const sy = roundTransformNum(node.scaleY ?? 1, 4);
  if (Math.abs(sx - 1) > 0.0001 || Math.abs(sy - 1) > 0.0001) {
    transformParts.push(Math.abs(sx - sy) <= 0.0001 ? `scale(${sx})` : `scale(${sx}, ${sy})`);
  }

  if (transformParts.length > 0) {
    declarations.push(`transform: ${transformParts.join(' ')};`);
  }
  const cssTransformOrigin = formatNodeCssTransformOrigin(node);
  if (cssTransformOrigin !== '50% 50%') {
    declarations.push(`transform-origin: ${cssTransformOrigin};`);
  }
  if (node.opacity < 0.999) {
    declarations.push(`opacity: ${roundCss(node.opacity)};`);
  }
  if (node.cursor && node.cursor !== 'default') {
    declarations.push(`cursor: ${node.cursor};`);
  }
  if (node.pointerEvents === 'none') {
    declarations.push('pointer-events: none;');
  }
  if (node.userSelect === 'none') {
    declarations.push('user-select: none;');
  }
  const transitionCss = buildNodeTransitionCss(node.transition);
  if (transitionCss) {
    declarations.push(`transition: ${transitionCss};`);
  }

  const isMorphRenderedAsSvg =
    (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') &&
    Boolean(morphNodeIds?.has(emittedId ?? node.id));

  if ((node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') && !isMorphRenderedAsSvg) {
    const fillVar = resolveTokenCssVar(tokens, node.tokenBindings?.fill);
    const strokeVar = resolveTokenCssVar(tokens, node.tokenBindings?.stroke);
    const radiusVar = resolveTokenCssVar(tokens, node.tokenBindings?.radius);
    const hasExplicitFills = Array.isArray(node.style.fills) && node.style.fills.length > 0;
    const usesDomMediaLayers = hasExplicitFills && nodeRequiresDomMediaLayers(node);
    if (usesDomMediaLayers) {
      declarations.push('isolation: isolate;');
      if (!declarations.some((d) => d.startsWith('overflow:'))) {
        declarations.push('overflow: hidden;');
      }
      if (!declarations.some((d) => d.startsWith('position:'))) {
        declarations.push('position: relative;');
      }
    } else {
      const multiFillBg = hasExplicitFills
        ? buildCssBackgroundWithMediaFills(
            node.style.fills,
            node.style.fill,
            assetsById,
            assetMode ?? 'bundle',
          )
        : null;
      const fillVal =
        multiFillBg && (!fillVar || (node.style.fills?.length ?? 0) > 1 || node.style.fills?.[0]?.type !== 'solid')
          ? multiFillBg
          : (fillVar ?? sanitizeCssValue(node.style.fill, 'transparent'));
      if (fillVal && fillVal !== 'none') {
        declarations.push(`background: ${fillVal};`);
      }
    }
    const isTrimRenderedAsSvgStroke =
      Boolean(trimNodeIds?.has(emittedId ?? node.id)) || hasActiveTrimPath(node.style);
    const emittedPerSide = node.style.borderSides
      ? emitBorderSidesCss(node.style.borderSides, declarations)
      : false;
    if (
      !emittedPerSide
      && !isTrimRenderedAsSvgStroke
      && node.style.strokeWidth > 0
      && (Boolean(strokeVar) || !isTransparentStrokeColor(node.style.stroke))
    ) {
      const strokeVal = strokeVar ?? sanitizeCssValue(node.style.stroke, 'transparent');
      const borderStyle = node.style.strokeStyle ?? resolveCssBorderStyle(node.style.strokeDasharray);
      const sw = roundCss(node.style.strokeWidth);
      const swUnit = node.style.strokeWidthUnit ?? 'px';
      if (node.style.strokeAlign === 'outside') {
        declarations.push(`outline: ${sw}${swUnit} ${borderStyle} ${strokeVal};`);
        declarations.push('outline-offset: 0;');
      } else if (node.style.strokeAlign === 'inside') {
        declarations.push('box-sizing: border-box;');
        declarations.push(`border: ${sw}${swUnit} ${borderStyle} ${strokeVal};`);
      } else {
        declarations.push(`border: ${sw}${swUnit} ${borderStyle} ${strokeVal};`);
      }
    }
    if (node.type === 'ellipse') {
      declarations.push('border-radius: 50%;');
    } else if (radiusVar) {
      declarations.push(`border-radius: ${radiusVar};`);
    } else if (node.style.cornerRadii) {
      declarations.push(`border-radius: ${formatCornerRadiiCss(node.style.cornerRadii, node.style.radiusUnit ?? 'px')};`);
    } else if (node.style.radius !== undefined && node.style.radius > 0) {
      declarations.push(`border-radius: ${roundCss(node.style.radius)}${node.style.radiusUnit ?? 'px'};`);
    }
    const isShapeContainer = (node.type === 'rect' || node.type === 'ellipse') && node.isContainer === true;
    const frameClipsChildren =
      (node.type === 'frame' || isShapeContainer)
      && !node.layout?.overflow
      && node.clipContent === true;
    if (frameClipsChildren) {
      declarations.push('overflow: hidden;');
      declarations.push('isolation: isolate;');
    }
    if (isShapeContainer && node.pointerEvents !== 'none') {
      declarations.push('pointer-events: auto;');
    }
  } else if (node.type === 'path' && node.isContainer === true) {
    if (node.clipContent === true && !omitShapeClipCss) {
      const clipId = buildShapeContainerClipId(maskPrefix ?? 'page', node.id);
      declarations.push(`clip-path: url(#${clipId});`);
      declarations.push(`-webkit-clip-path: url(#${clipId});`);
    }
    if (node.pointerEvents !== 'none') {
      declarations.push('pointer-events: auto;');
    }
  } else if (node.type === 'image') {
    const strokeVar = resolveTokenCssVar(tokens, node.tokenBindings?.stroke);
    const radiusVar = resolveTokenCssVar(tokens, node.tokenBindings?.radius);
    declarations.push('display: block;');
    declarations.push(`object-fit: ${node.style.fit};`);
    if (
      (node.style.objectPositionX !== undefined && Math.abs(node.style.objectPositionX - 50) > 0.01) ||
      (node.style.objectPositionY !== undefined && Math.abs(node.style.objectPositionY - 50) > 0.01)
    ) {
      const posX = Math.max(0, Math.min(100, node.style.objectPositionX ?? 50));
      const posY = Math.max(0, Math.min(100, node.style.objectPositionY ?? 50));
      declarations.push(`object-position: ${roundCss(posX)}% ${roundCss(posY)}%;`);
    }
    const emittedPerSide = node.style.borderSides
      ? emitBorderSidesCss(node.style.borderSides, declarations)
      : false;
    const imgStrokeWidth = node.style.strokeWidth ?? 0;
    if (!emittedPerSide && imgStrokeWidth > 0 && (Boolean(strokeVar) || !isTransparentStrokeColor(node.style.stroke))) {
      const strokeVal = strokeVar ?? sanitizeCssValue(node.style.stroke ?? '', 'transparent');
      const dasharray =
        'strokeDasharray' in node.style && typeof node.style.strokeDasharray === 'string'
          ? node.style.strokeDasharray
          : undefined;
      const borderStyle = node.style.strokeStyle ?? resolveCssBorderStyle(dasharray);
      const swUnit = node.style.strokeWidthUnit ?? 'px';
      declarations.push(`border: ${roundCss(imgStrokeWidth)}${swUnit} ${borderStyle} ${strokeVal};`);
    }
    if (radiusVar) {
      declarations.push(`border-radius: ${radiusVar};`);
    } else if (node.style.cornerRadii) {
      declarations.push(`border-radius: ${formatCornerRadiiCss(node.style.cornerRadii, node.style.radiusUnit ?? 'px')};`);
    } else if (node.style.radius !== undefined && node.style.radius > 0) {
      declarations.push(`border-radius: ${roundCss(node.style.radius)}${node.style.radiusUnit ?? 'px'};`);
    }
  } else if (node.type === 'text') {
    const fillVar = resolveTokenCssVar(tokens, node.tokenBindings?.fill);
    const fontSizeVar = resolveTokenCssVar(tokens, node.tokenBindings?.fontSize);
    const fsUnit = node.style.fontSizeUnit ?? 'px';
    const lhUnit = node.style.lineHeightUnit ?? '';
    const lsUnit = node.style.letterSpacingUnit ?? 'px';
    declarations.push(`color: ${fillVar ?? sanitizeCssValue(node.style.fill, '#111827')};`);
    declarations.push(`font-family: ${sanitizeCssValue(node.style.fontFamily, 'system-ui, sans-serif')};`);
    declarations.push(`font-size: ${fontSizeVar ?? `${roundCss(node.style.fontSize)}${fsUnit}`};`);
    declarations.push(`font-weight: ${Math.round(node.style.fontWeight)};`);
    declarations.push(`line-height: ${roundCss(node.style.lineHeight)}${lhUnit};`);
    if (Math.abs(node.style.letterSpacing) > 0.001) {
      declarations.push(`letter-spacing: ${roundCss(node.style.letterSpacing)}${lsUnit};`);
    }
    const resolvedTag = resolveSemanticTag(node);
    if (node.style.textAlign && node.style.textAlign !== 'left') {
      declarations.push(`text-align: ${node.style.textAlign};`);
    } else if (resolvedTag === 'button') {
      declarations.push('text-align: left;');
    }
    if (node.style.verticalAlign === 'middle' || node.style.verticalAlign === 'bottom') {
      declarations.push('display: flex;');
      declarations.push('flex-direction: column;');
      declarations.push(`justify-content: ${node.style.verticalAlign === 'middle' ? 'center' : 'flex-end'};`);
      const hMode = node.layoutChild?.heightMode;
      if (!hMode || hMode === 'fixed') {
        declarations.push(`height: ${roundCss(node.height)}px;`);
      }
    } else if (node.visible && (resolvedTag === 'span' || resolvedTag === 'a')) {
      declarations.push('display: block;');
    }
    if (node.style.textTransform && node.style.textTransform !== 'none') {
      declarations.push(`text-transform: ${node.style.textTransform};`);
    }
    if (node.style.textDecoration && node.style.textDecoration !== 'none') {
      declarations.push(`text-decoration: ${node.style.textDecoration};`);
    }
    declarations.push('margin: 0;');
    if (node.style.textWrap === 'nowrap') {
      declarations.push('white-space: pre;');
    } else {
      declarations.push('white-space: pre-wrap;');
      declarations.push('overflow-wrap: break-word;');
    }
  } else if (node.type === 'group') {
    declarations.push('overflow: visible;');
  } else if (node.type === 'component-instance') {
    declarations.push('overflow: visible;');
  }

  const isClipMaskVisibilityDynamic = isAnyClipMaskBaseVisibilityDynamic(
    clipMaskChain,
    nodeById ?? new Map<string, DesignNode>(),
    idPrefix ?? '',
    dynamicVisibilityTargets,
  );
  if (clipMaskChain.length > 0 && (!hiddenByMaskBase || isClipMaskVisibilityDynamic) && nodeById) {
    const base = clipMaskChain[0].base;
    const mode: 'inside' | 'outside' = clipMaskChain[0].mode;
    const usesClipHost = needsClipHostWrapper(node, nodeById, {
      idPrefix: idPrefix ?? '',
      dynamicTransformTargets,
      dynamicVisibilityTargets,
      allNodes,
    });
    if (usesClipHost) {
      // Mask lives on the stationary `.className__clip-host` wrapper so runtime
      // CSS transforms on `node` move freely inside the fixed clip mask boundary.
      // Restore pointer events on `node` since the clip-host uses `pointer-events: none`.
      if (node.pointerEvents !== 'none' && !declarations.includes('pointer-events: auto;')) {
        declarations.push('pointer-events: auto;');
      }
    } else {
      const isDynamicTransform = isMaskBaseDynamicallyTransformed(
        node,
        base,
        nodeById,
        allNodes,
        idPrefix ?? '',
        dynamicTransformTargets,
      );
      if (needsSvgMaskForClip(node, base, { isDynamicTransform: isDynamicTransform || isClipMaskVisibilityDynamic, chainLength: clipMaskChain.length })) {
        if (!omitVectorMaskCss) {
          const maskId = buildVectorMaskId(maskPrefix ?? 'page', node.id, mode);
          declarations.push(`mask: url(#${maskId});`);
          declarations.push(`-webkit-mask: url(#${maskId});`);
          declarations.push('mask-clip: no-clip;');
          declarations.push('-webkit-mask-clip: no-clip;');
        }
      } else if (base.type === 'ellipse') {
        const rx = roundCss(Math.max(0.5, base.width / 2));
        const ry = roundCss(Math.max(0.5, base.height / 2));
        const cx = roundCss(base.x - node.x + base.width / 2);
        const cy = roundCss(base.y - node.y + base.height / 2);
        declarations.push(`clip-path: ellipse(${rx}px ${ry}px at ${cx}px ${cy}px);`);
      } else {
        const top = roundCss(base.y - node.y);
        const left = roundCss(base.x - node.x);
        const right = roundCss(node.x + node.width - (base.x + base.width));
        const bottom = roundCss(node.y + node.height - (base.y + base.height));
        let roundPart = '';
        if (base.type === 'rect' || base.type === 'frame' || base.type === 'image') {
          if (base.style.cornerRadii) {
            roundPart = ` round ${formatCornerRadiiCss(base.style.cornerRadii, base.style.radiusUnit ?? 'px')}`;
          } else if (base.style.radius && base.style.radius > 0) {
            roundPart = ` round ${roundCss(Math.max(0, base.style.radius))}${base.style.radiusUnit ?? 'px'}`;
          }
        }
        declarations.push(`clip-path: inset(${top}px ${right}px ${bottom}px ${left}px${roundPart});`);
      }
    }
  }

  const effectAndBlendDecls = buildCssEffectsAndBlendDeclarations(node, {
    forceVectorShadow: isMorphRenderedAsSvg,
  });
  if (effectAndBlendDecls.length > 0) {
    declarations.push(...effectAndBlendDecls);
  }

  if (isSurface3DActive(node.surface3d)) {
    const baseFillColor = resolveNodeSolidFillColor(node);
    const usesSvg3DFilter = nodeNeedsExportSvgSurface3DFilter(node, { isMorphRenderedAsSvg });
    if (shouldUseCssSurface3D(node.type) && !isMorphRenderedAsSvg) {
      const s3dCss = emitSurface3DCss(node.surface3d, { baseFillColor });
      if (s3dCss.boxShadowLayers.length > 0) {
        mergeSurface3DBoxShadowIntoDeclarations(declarations, s3dCss.boxShadowLayers);
      }
      if (
        buildSurface3DSpecularOverlayRule('._', node.surface3d, node.type) &&
        !declarations.some((d) => /^position\s*:/i.test(d.trim()))
      ) {
        declarations.push('position: relative;');
      }
    } else if (node.type === 'text' && !usesSvg3DFilter) {
      const s3dCss = emitSurface3DCss(node.surface3d, { baseFillColor });
      if (s3dCss.textShadowLayers.length > 0) {
        mergeSurface3DTextShadowIntoDeclarations(declarations, s3dCss.textShadowLayers);
      }
    }

    if (usesSvg3DFilter && surface3dSvgFilterId && !omitSurface3DSvgFilterCss) {
      const filterUrlToken = `url(#${surface3dSvgFilterId})`;
      const existingFilterIdx = declarations.findIndex((d) => /^filter\s*:/i.test(d.trim()));
      if (existingFilterIdx >= 0) {
        const existingVal = declarations[existingFilterIdx]
          .replace(/^filter\s*:/i, '')
          .replace(/;\s*$/, '')
          .trim();
        declarations[existingFilterIdx] =
          existingVal && existingVal.toLowerCase() !== 'none'
            ? `filter: ${filterUrlToken} ${existingVal};`
            : `filter: ${filterUrlToken};`;
      } else {
        declarations.push(`filter: ${filterUrlToken};`);
      }
    }

    mergeSurface3DTransformIntoDeclarations(declarations, node.surface3d);
  }

  return declarations;
}
