import type {
  NodeSurface3D,
  Surface3DBevel,
  Surface3DBevelStyle,
  Surface3DLighting,
  Surface3DPresetId,
} from '../../core/document/types';

export type {
  NodeSurface3D,
  Surface3DBevel,
  Surface3DBevelStyle,
  Surface3DLighting,
  Surface3DPresetId,
};

export interface LightingVector {
  /** Normalized azimuth in [0, 360) degrees (0=right, 90=bottom, 180=left, 270=top). */
  readonly azimuth: number;
  /** Clamped elevation in [5, 85] degrees. */
  readonly elevation: number;
  /** Azimuth in radians. */
  readonly azimuthRad: number;
  /** Elevation in radians. */
  readonly elevationRad: number;
  /** Unit 3D light vector pointing toward the light source (lx² + ly² + lz² = 1). */
  readonly lx: number;
  readonly ly: number;
  readonly lz: number;
  /** CSS linear-gradient angle (deg) sweeping from light-facing side to shadow side. */
  readonly specularAngleDeg: number;
  /** Unit direction for CSS inset highlight (positive pushes highlight from left/top). */
  readonly highlightOffsetX: number;
  readonly highlightOffsetY: number;
  /** Unit direction for CSS inset shadow (opposite highlight). */
  readonly shadowOffsetX: number;
  readonly shadowOffsetY: number;
  /** Unit direction for outer cast shadow (away from light). */
  readonly outerShadowOffsetX: number;
  readonly outerShadowOffsetY: number;
  /** Grazing factor cos(elevation) in (0, 1] — higher when light is lower/more directional. */
  readonly horizonFactor: number;
}

export interface Surface3DCssOutput {
  readonly active: boolean;
  readonly boxShadowLayers: readonly string[];
  readonly specularOverlayGradient: string | null;
}

export interface Surface3DSpecularOverlayRule {
  readonly selector: string;
  readonly declarations: readonly string[];
}

export interface Surface3DSvgFilterRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Surface3DSvgFilterParams {
  readonly active: boolean;
  readonly bevelStyle: Surface3DBevelStyle;
  readonly azimuth: number;
  readonly elevation: number;
  readonly blurStdDev: number;
  readonly surfaceScale: number;
  readonly diffuseConstant: number;
  readonly specularConstant: number;
  readonly specularExponent: number;
  readonly lightColor: string;
  readonly shadowColor: string;
  readonly highlightColorRgba: string;
  readonly shadowColorRgba: string;
  readonly specularOpacity: number;
  readonly diffuseOpacity: number;
  readonly bevelHighlightDx: number;
  readonly bevelHighlightDy: number;
  readonly bevelShadowDx: number;
  readonly bevelShadowDy: number;
  readonly bevelBlurStdDev: number;
  readonly outerShadow: {
    readonly dx: number;
    readonly dy: number;
    readonly blurStdDev: number;
    readonly colorRgba: string;
  } | null;
  readonly outerHighlight: {
    readonly dx: number;
    readonly dy: number;
    readonly blurStdDev: number;
    readonly colorRgba: string;
  } | null;
}

export interface Surface3DPresetDefinition {
  readonly id: Exclude<Surface3DPresetId, 'custom'>;
  readonly label: string;
  readonly description: string;
  readonly lighting: Readonly<Surface3DLighting>;
  readonly bevel: Readonly<Surface3DBevel>;
}

export const SURFACE_3D_LIMITS = Object.freeze({
  azimuthMin: 0,
  azimuthMax: 360,
  elevationMin: 5,
  elevationMax: 85,
  percentMin: 0,
  percentMax: 100,
  depthMin: 0,
  depthMax: 32,
});

export const DEFAULT_SURFACE_3D_LIGHTING: Readonly<Surface3DLighting> = Object.freeze({
  azimuth: 225,
  elevation: 50,
  intensity: 62,
  specular: 34,
  ambient: 42,
  lightColor: '#FFFFFF',
  shadowColor: '#0F172A',
});

export const DEFAULT_SURFACE_3D_BEVEL: Readonly<Surface3DBevel> = Object.freeze({
  style: 'inner',
  depth: 8,
  softness: 56,
  strength: 52,
});

export const DEFAULT_SURFACE_3D: Readonly<NodeSurface3D> = Object.freeze({
  enabled: false,
  preset: 'soft-clay',
  lighting: DEFAULT_SURFACE_3D_LIGHTING,
  bevel: DEFAULT_SURFACE_3D_BEVEL,
});

const VALID_BEVEL_STYLES = new Set<Surface3DBevelStyle>(['inner', 'outer', 'pillow', 'glass-rim']);
const VALID_PRESET_IDS = new Set<Surface3DPresetId>([
  'custom',
  'soft-clay',
  'glass-rim',
  'tactile-button',
  'hard-emboss',
  'matte-pillow',
]);
const STRICT_COLOR_PATTERN =
  /^(?:#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|rgba?\(\s*[0-9.%\s,/+]+\)|hsla?\(\s*[0-9.%\s,/+a-zA-Z]+\))$/;

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

export function round3d(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function normalizeAzimuth(value: unknown, fallback = DEFAULT_SURFACE_3D_LIGHTING.azimuth): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const mod = ((value % 360) + 360) % 360;
  return round3d(mod);
}

export function clampElevation(value: unknown, fallback = DEFAULT_SURFACE_3D_LIGHTING.elevation): number {
  return round3d(
    clampNumber(value, SURFACE_3D_LIMITS.elevationMin, SURFACE_3D_LIMITS.elevationMax, fallback),
  );
}

export function sanitizeSurface3DColor(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw.replace(/[\r\n;{}<>\\]/g, '').trim();
  if (!cleaned || cleaned.length > 128) return fallback;
  if (/\/\*|\*\/|@import|\b(?:expression|url|javascript|vbscript|data|behavior)\s*[:(]/i.test(cleaned)) {
    return fallback;
  }
  if (!STRICT_COLOR_PATTERN.test(cleaned)) return fallback;
  return cleaned;
}

export function clampSurface3D(input: Partial<NodeSurface3D> | NodeSurface3D | undefined): NodeSurface3D {
  const lighting = input?.lighting;
  const bevel = input?.bevel;
  const preset =
    input?.preset && VALID_PRESET_IDS.has(input.preset) ? input.preset : 'custom';
  const bevelStyle: Surface3DBevelStyle =
    bevel?.style && VALID_BEVEL_STYLES.has(bevel.style)
      ? bevel.style
      : DEFAULT_SURFACE_3D_BEVEL.style;

  return {
    enabled: Boolean(input?.enabled),
    preset,
    lighting: {
      azimuth: normalizeAzimuth(lighting?.azimuth, DEFAULT_SURFACE_3D_LIGHTING.azimuth),
      elevation: clampElevation(lighting?.elevation, DEFAULT_SURFACE_3D_LIGHTING.elevation),
      intensity: round3d(clampNumber(lighting?.intensity, 0, 100, DEFAULT_SURFACE_3D_LIGHTING.intensity)),
      specular: round3d(clampNumber(lighting?.specular, 0, 100, DEFAULT_SURFACE_3D_LIGHTING.specular)),
      ambient: round3d(clampNumber(lighting?.ambient, 0, 100, DEFAULT_SURFACE_3D_LIGHTING.ambient)),
      lightColor: sanitizeSurface3DColor(lighting?.lightColor, DEFAULT_SURFACE_3D_LIGHTING.lightColor),
      shadowColor: sanitizeSurface3DColor(lighting?.shadowColor, DEFAULT_SURFACE_3D_LIGHTING.shadowColor),
    },
    bevel: {
      style: bevelStyle,
      depth: round3d(
        clampNumber(bevel?.depth, SURFACE_3D_LIMITS.depthMin, SURFACE_3D_LIMITS.depthMax, DEFAULT_SURFACE_3D_BEVEL.depth),
      ),
      softness: round3d(clampNumber(bevel?.softness, 0, 100, DEFAULT_SURFACE_3D_BEVEL.softness)),
      strength: round3d(clampNumber(bevel?.strength, 0, 100, DEFAULT_SURFACE_3D_BEVEL.strength)),
    },
  };
}

export function isSurface3DActive(surface3d: NodeSurface3D | undefined): surface3d is NodeSurface3D {
  return Boolean(surface3d && surface3d.enabled === true);
}
