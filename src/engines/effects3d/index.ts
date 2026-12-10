export {
  DEFAULT_SURFACE_3D,
  DEFAULT_SURFACE_3D_BEVEL,
  DEFAULT_SURFACE_3D_EXTRUSION,
  DEFAULT_SURFACE_3D_INTERACTIVE,
  DEFAULT_SURFACE_3D_LIGHTING,
  DEFAULT_SURFACE_3D_TILT,
  SURFACE_3D_LIMITS,
  clampElevation,
  clampNumber,
  clampSurface3D,
  clampSurface3DExtrusion,
  clampSurface3DInteractive,
  clampSurface3DTilt,
  isSurface3DActive,
  isSurface3DInteractiveActive,
  normalizeAzimuth,
  round3d,
  sanitizeSurface3DColor,
  type ExtrusionCastShadow,
  type ExtrusionGeometry,
  type ExtrusionStep,
  type LightingVector,
  type NodeSurface3D,
  type Surface3DBevel,
  type Surface3DBevelStyle,
  type Surface3DBevelStyleMeta,
  type Surface3DCssOutput,
  type Surface3DExtrusion,
  type Surface3DInteractive,
  type Surface3DLighting,
  type Surface3DPresetDefinition,
  type Surface3DPresetId,
  type Surface3DSpecularOverlayRule,
  type Surface3DSvgFilterParams,
  type Surface3DSvgFilterRegion,
  type Surface3DTilt,
} from './types';

export {
  SURFACE_3D_BEVEL_STYLES,
  computeCssBevelRelief,
  computeSvgBevelRelief,
  isInvertedReliefStyle,
  type CssBevelReliefResult,
  type SvgBevelReliefResult,
} from './bevelReliefMath';

export {
  SURFACE_3D_PRESETS,
  applySurface3DPreset,
  createSurface3DFromPreset,
  getSurface3DPreset,
} from './presets';

export {
  computeLightingVector,
  parseColorRgb,
  toAlphaRgba,
  toSvgLightingHex,
  type RgbChannels,
} from './lightingMath';

export {
  computeAutoShadedExtrusionColor,
  computeExtrusionGeometry,
  isSurface3DExtrusionActive,
  resolveNodeSolidFillColor,
} from './extrusionMath';

export {
  buildSurface3DInteractiveActiveRule,
  composeTransformWith3D,
  computeCanvasTiltTransformProps,
  emitSurface3DTransformFragment,
  isSurface3DTiltActive,
  mergeSurface3DTransformIntoDeclarations,
} from './transform3dEmitter';

export {
  buildFolioInteractive3DHookSource,
  buildInteractive3DTiltScriptLines,
  buildSurface3DInteractiveAttrMap,
  buildSurface3DInteractiveMarkupAttrs,
  hasAnyInteractive3DNode,
  resolveInteractive3DConfig,
  type Surface3DInteractiveAttrMap,
} from './interactive3dCodegen';

export {
  buildSurface3DSpecularOverlayRule,
  composeBoxShadow,
  composeTextShadow,
  emitSurface3DCss,
  mergeSurface3DBoxShadowIntoDeclarations,
  mergeSurface3DTextShadowIntoDeclarations,
  shouldUseCssSurface3D,
  type EmitSurface3DCssOptions,
} from './css3dEmitter';

export {
  buildSurface3DFilterId,
  buildSurface3DSvgFilterDefsLines,
  collectSurface3DSvgFilterIdsByNodeId,
  computeSurface3DFilterBleed,
  computeSurface3DSvgFilterParams,
  emitSurface3DSvgFilterMarkup,
  hasSurface3DSvgFilterEffects,
  nodeNeedsExportSvgSurface3DFilter,
  type ComputeSurface3DSvgFilterOptions,
  type EmitSurface3DSvgFilterOptions,
} from './svgFilter3dEmitter';
