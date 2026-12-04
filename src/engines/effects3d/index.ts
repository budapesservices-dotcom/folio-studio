export {
  DEFAULT_SURFACE_3D,
  DEFAULT_SURFACE_3D_BEVEL,
  DEFAULT_SURFACE_3D_LIGHTING,
  SURFACE_3D_LIMITS,
  clampElevation,
  clampNumber,
  clampSurface3D,
  isSurface3DActive,
  normalizeAzimuth,
  round3d,
  sanitizeSurface3DColor,
  type LightingVector,
  type NodeSurface3D,
  type Surface3DBevel,
  type Surface3DBevelStyle,
  type Surface3DCssOutput,
  type Surface3DLighting,
  type Surface3DPresetDefinition,
  type Surface3DPresetId,
  type Surface3DSpecularOverlayRule,
  type Surface3DSvgFilterParams,
  type Surface3DSvgFilterRegion,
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
  buildSurface3DSpecularOverlayRule,
  composeBoxShadow,
  emitSurface3DCss,
  mergeSurface3DBoxShadowIntoDeclarations,
  shouldUseCssSurface3D,
} from './css3dEmitter';

export {
  buildSurface3DFilterId,
  buildSurface3DSvgFilterDefsLines,
  computeSurface3DFilterBleed,
  computeSurface3DSvgFilterParams,
  emitSurface3DSvgFilterMarkup,
  nodeNeedsExportSvgSurface3DFilter,
} from './svgFilter3dEmitter';
