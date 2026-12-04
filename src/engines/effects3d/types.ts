import type {
  NodeSurface3D,
  Surface3DBevel,
  Surface3DBevelStyle,
  Surface3DExtrusion,
  Surface3DInteractive,
  Surface3DLighting,
  Surface3DPresetId,
  Surface3DTilt,
} from '../../core/document/types';

export type {
  NodeSurface3D,
  Surface3DBevel,
  Surface3DBevelStyle,
  Surface3DExtrusion,
  Surface3DInteractive,
  Surface3DLighting,
  Surface3DPresetId,
  Surface3DTilt,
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

export interface ExtrusionStep {
  readonly dx: number;
  readonly dy: number;
  readonly color: string;
}

export interface ExtrusionCastShadow {
  readonly dx: number;
  readonly dy: number;
  readonly blurStdDev: number;
  readonly colorRgba: string;
}

export interface ExtrusionGeometry {
  readonly active: boolean;
  readonly ex: number;
  readonly ey: number;
  readonly depth: number;
  readonly baseSideColor: string;
  readonly steps: readonly ExtrusionStep[];
  readonly castShadow: ExtrusionCastShadow | null;
}

export interface Surface3DCssOutput {
  readonly active: boolean;
  readonly boxShadowLayers: readonly string[];
  readonly textShadowLayers: readonly string[];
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
  /** Optional interior ambient-occlusion tint composited inside SourceAlpha (e.g. recessed well). */
  readonly interiorTintRgba: string | null;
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
  readonly extrusion: {
    readonly steps: readonly ExtrusionStep[];
    readonly castShadow: ExtrusionCastShadow | null;
  } | null;
}

export interface Surface3DBevelStyleMeta {
  readonly id: Surface3DBevelStyle;
  readonly label: string;
  readonly category: 'raised' | 'carved' | 'architectural';
  readonly description: string;
  /** True when geometry carves inward below the surrounding plane (deboss, recessed, engraved). */
  readonly invertedRelief: boolean;
}

export interface Surface3DPresetDefinition {
  readonly id: Exclude<Surface3DPresetId, 'custom'>;
  readonly label: string;
  readonly description: string;
  readonly lighting: Readonly<Surface3DLighting>;
  readonly bevel: Readonly<Surface3DBevel>;
  readonly tilt?: Readonly<Surface3DTilt>;
  readonly extrusion?: Readonly<Surface3DExtrusion>;
  readonly interactive?: Readonly<Surface3DInteractive>;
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
  perspectiveMin: 200,
  perspectiveMax: 2500,
  rotateMin: -65,
  rotateMax: 65,
  extrusionDepthMin: 0,
  extrusionDepthMax: 48,
  interactiveMaxTiltMin: 2,
  interactiveMaxTiltMax: 35,
  interactiveScaleMin: 1,
  interactiveScaleMax: 1.15,
  interactiveSpeedMin: 80,
  interactiveSpeedMax: 800,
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

export const DEFAULT_SURFACE_3D_TILT: Readonly<Surface3DTilt> = Object.freeze({
  enabled: false,
  perspective: 900,
  rotateX: 0,
  rotateY: 0,
});

export const DEFAULT_SURFACE_3D_EXTRUSION: Readonly<Surface3DExtrusion> = Object.freeze({
  enabled: false,
  depth: 10,
  color: '#334155',
  autoShade: true,
  shadeStrength: 58,
});

export const DEFAULT_SURFACE_3D_INTERACTIVE: Readonly<Surface3DInteractive> = Object.freeze({
  enabled: false,
  maxTilt: 14,
  perspective: 900,
  scaleOnHover: 1.03,
  glare: true,
  glareOpacity: 35,
  speedMs: 220,
  reverse: false,
});

export const DEFAULT_SURFACE_3D: Readonly<NodeSurface3D> = Object.freeze({
  enabled: false,
  preset: 'soft-clay',
  lighting: DEFAULT_SURFACE_3D_LIGHTING,
  bevel: DEFAULT_SURFACE_3D_BEVEL,
});

const VALID_BEVEL_STYLES = new Set<Surface3DBevelStyle>([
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
const VALID_PRESET_IDS = new Set<Surface3DPresetId>([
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

export function clampSurface3DTilt(
  input: Partial<Surface3DTilt> | Surface3DTilt | undefined,
): Surface3DTilt {
  return {
    enabled: Boolean(input?.enabled),
    perspective: Math.round(
      clampNumber(
        input?.perspective,
        SURFACE_3D_LIMITS.perspectiveMin,
        SURFACE_3D_LIMITS.perspectiveMax,
        DEFAULT_SURFACE_3D_TILT.perspective,
      ),
    ),
    rotateX: round3d(
      clampNumber(
        input?.rotateX,
        SURFACE_3D_LIMITS.rotateMin,
        SURFACE_3D_LIMITS.rotateMax,
        DEFAULT_SURFACE_3D_TILT.rotateX,
      ),
    ),
    rotateY: round3d(
      clampNumber(
        input?.rotateY,
        SURFACE_3D_LIMITS.rotateMin,
        SURFACE_3D_LIMITS.rotateMax,
        DEFAULT_SURFACE_3D_TILT.rotateY,
      ),
    ),
  };
}

export function clampSurface3DExtrusion(
  input: Partial<Surface3DExtrusion> | Surface3DExtrusion | undefined,
): Surface3DExtrusion {
  const result: Surface3DExtrusion = {
    enabled: Boolean(input?.enabled),
    depth: round3d(
      clampNumber(
        input?.depth,
        SURFACE_3D_LIMITS.extrusionDepthMin,
        SURFACE_3D_LIMITS.extrusionDepthMax,
        DEFAULT_SURFACE_3D_EXTRUSION.depth,
      ),
    ),
    autoShade: input?.autoShade !== undefined ? Boolean(input.autoShade) : DEFAULT_SURFACE_3D_EXTRUSION.autoShade,
    shadeStrength: round3d(
      clampNumber(
        input?.shadeStrength,
        SURFACE_3D_LIMITS.percentMin,
        SURFACE_3D_LIMITS.percentMax,
        DEFAULT_SURFACE_3D_EXTRUSION.shadeStrength,
      ),
    ),
  };
  if (input?.color !== undefined) {
    result.color = sanitizeSurface3DColor(input.color, DEFAULT_SURFACE_3D_EXTRUSION.color ?? '#334155');
  }
  return result;
}

export function clampSurface3DInteractive(
  input: Partial<Surface3DInteractive> | Surface3DInteractive | undefined,
): Surface3DInteractive {
  return {
    enabled: Boolean(input?.enabled),
    maxTilt: round3d(
      clampNumber(
        input?.maxTilt,
        SURFACE_3D_LIMITS.interactiveMaxTiltMin,
        SURFACE_3D_LIMITS.interactiveMaxTiltMax,
        DEFAULT_SURFACE_3D_INTERACTIVE.maxTilt,
      ),
    ),
    perspective: Math.round(
      clampNumber(
        input?.perspective,
        SURFACE_3D_LIMITS.perspectiveMin,
        SURFACE_3D_LIMITS.perspectiveMax,
        DEFAULT_SURFACE_3D_INTERACTIVE.perspective,
      ),
    ),
    scaleOnHover: round3d(
      clampNumber(
        input?.scaleOnHover,
        SURFACE_3D_LIMITS.interactiveScaleMin,
        SURFACE_3D_LIMITS.interactiveScaleMax,
        DEFAULT_SURFACE_3D_INTERACTIVE.scaleOnHover,
      ),
    ),
    glare: input?.glare !== undefined ? Boolean(input.glare) : DEFAULT_SURFACE_3D_INTERACTIVE.glare,
    glareOpacity: round3d(
      clampNumber(
        input?.glareOpacity,
        SURFACE_3D_LIMITS.percentMin,
        SURFACE_3D_LIMITS.percentMax,
        DEFAULT_SURFACE_3D_INTERACTIVE.glareOpacity,
      ),
    ),
    speedMs: Math.round(
      clampNumber(
        input?.speedMs,
        SURFACE_3D_LIMITS.interactiveSpeedMin,
        SURFACE_3D_LIMITS.interactiveSpeedMax,
        DEFAULT_SURFACE_3D_INTERACTIVE.speedMs,
      ),
    ),
    reverse: input?.reverse !== undefined ? Boolean(input.reverse) : Boolean(DEFAULT_SURFACE_3D_INTERACTIVE.reverse),
  };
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

  const clamped: NodeSurface3D = {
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

  if (input?.tilt !== undefined) {
    clamped.tilt = clampSurface3DTilt(input.tilt);
  }
  if (input?.extrusion !== undefined) {
    clamped.extrusion = clampSurface3DExtrusion(input.extrusion);
  }
  if (input?.interactive !== undefined) {
    clamped.interactive = clampSurface3DInteractive(input.interactive);
  }

  return clamped;
}

export function isSurface3DActive(surface3d: NodeSurface3D | undefined): surface3d is NodeSurface3D {
  return Boolean(surface3d && surface3d.enabled === true);
}

export function isSurface3DInteractiveActive(
  surface3d: NodeSurface3D | undefined,
): surface3d is NodeSurface3D & { interactive: Surface3DInteractive } {
  return Boolean(isSurface3DActive(surface3d) && surface3d.interactive && surface3d.interactive.enabled === true);
}
