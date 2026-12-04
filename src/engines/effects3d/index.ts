export {
  DEFAULT_SURFACE_3D,
  DEFAULT_SURFACE_3D_BEVEL,
  DEFAULT_SURFACE_3D_EXTRUSION,
  DEFAULT_SURFACE_3D_LIGHTING,
  DEFAULT_SURFACE_3D_TILT,
  SURFACE_3D_LIMITS,
  clampElevation,
  clampNumber,
  clampSurface3D,
  clampSurface3DExtrusion,
  clampSurface3DTilt,
  isSurface3DActive,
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
  type Surface3DCssOutput,
  type Surface3DExtrusion,
  type Surface3DLighting,
  type Surface3DPresetDefinition,
  type Surface3DPresetId,
  type Surface3DSpecularOverlayRule,
  type Surface3DSvgFilterParams,
  type Surface3DSvgFilterRegion,
  type Surface3DTilt,
} from './types';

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
  composeTransformWith3D,
  computeCanvasTiltTransformProps,
  emitSurface3DTransformFragment,
  isSurface3DTiltActive,
  mergeSurface3DTransformIntoDeclarations,
} from './transform3dEmitter';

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
  computeSurface3DFilterBleed,
  computeSurface3DSvgFilterParams,
  emitSurface3DSvgFilterMarkup,
  nodeNeedsExportSvgSurface3DFilter,
  type ComputeSurface3DSvgFilterOptions,
} from './svgFilter3dEmitter';
