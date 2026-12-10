import {
  clampSurface3D,
  type NodeSurface3D,
  type Surface3DPresetDefinition,
  type Surface3DPresetId,
} from './types';

/**
 * Curated contemporary 3D & Surface Relief presets tuned for clean modern UI,
 * raised emboss, carved deboss/recessed cavities, machined grooves, and 3D spatial cards.
 */
export const SURFACE_3D_PRESETS: readonly Surface3DPresetDefinition[] = Object.freeze([
  {
    id: 'soft-clay',
    label: 'Soft Clay',
    description: 'Smooth sculpted clay depth with warm top-left diffuse shading.',
    lighting: Object.freeze({
      azimuth: 225,
      elevation: 52,
      intensity: 64,
      specular: 26,
      ambient: 46,
      lightColor: '#FFFFFF',
      shadowColor: '#0F172A',
    }),
    bevel: Object.freeze({
      style: 'inner',
      depth: 11,
      softness: 68,
      strength: 50,
    }),
  },
  {
    id: 'glass-rim',
    label: 'Glass Rim',
    description: 'Crisp specular edge catchlight with translucent frosted rim.',
    lighting: Object.freeze({
      azimuth: 220,
      elevation: 40,
      intensity: 74,
      specular: 78,
      ambient: 26,
      lightColor: '#F8FAFC',
      shadowColor: '#0B1324',
    }),
    bevel: Object.freeze({
      style: 'glass-rim',
      depth: 4,
      softness: 26,
      strength: 66,
    }),
  },
  {
    id: 'tactile-button',
    label: 'Tactile Button',
    description: 'Elevated pressable control with crisp top lip and grounded drop.',
    lighting: Object.freeze({
      azimuth: 250,
      elevation: 46,
      intensity: 70,
      specular: 44,
      ambient: 34,
      lightColor: '#FFFFFF',
      shadowColor: '#090D16',
    }),
    bevel: Object.freeze({
      style: 'outer',
      depth: 6,
      softness: 38,
      strength: 62,
    }),
  },
  {
    id: 'hard-emboss',
    label: 'Hard Emboss',
    description: 'Defined architectural chamfer with high-contrast directional rim.',
    lighting: Object.freeze({
      azimuth: 225,
      elevation: 32,
      intensity: 82,
      specular: 58,
      ambient: 20,
      lightColor: '#FFFFFF',
      shadowColor: '#020617',
    }),
    bevel: Object.freeze({
      style: 'inner',
      depth: 5,
      softness: 16,
      strength: 78,
    }),
  },
  {
    id: 'matte-pillow',
    label: 'Matte Pillow',
    description: 'Velvety dual-bevel cushion with low glare and plush perimeter depth.',
    lighting: Object.freeze({
      azimuth: 230,
      elevation: 58,
      intensity: 56,
      specular: 16,
      ambient: 54,
      lightColor: '#F8FAFC',
      shadowColor: '#1E293B',
    }),
    bevel: Object.freeze({
      style: 'pillow',
      depth: 12,
      softness: 76,
      strength: 52,
    }),
  },
  {
    id: 'soft-deboss',
    label: 'Soft Deboss',
    description: 'Pressed letterpress stamp with inverted inner shadow and warm far-rim catchlight.',
    lighting: Object.freeze({
      azimuth: 225,
      elevation: 48,
      intensity: 68,
      specular: 24,
      ambient: 38,
      lightColor: '#FFFFFF',
      shadowColor: '#0F172A',
    }),
    bevel: Object.freeze({
      style: 'deboss',
      depth: 8,
      softness: 58,
      strength: 58,
    }),
  },
  {
    id: 'recessed-well',
    label: 'Recessed Well',
    description: 'Deep sunken socket with interior ambient occlusion and machined outer lip.',
    lighting: Object.freeze({
      azimuth: 225,
      elevation: 44,
      intensity: 74,
      specular: 18,
      ambient: 28,
      lightColor: '#F8FAFC',
      shadowColor: '#020617',
    }),
    bevel: Object.freeze({
      style: 'recessed',
      depth: 11,
      softness: 66,
      strength: 66,
    }),
  },
  {
    id: 'engraved-metal',
    label: 'Engraved Metal',
    description: 'Razor-crisp etched groove with sharp opposing catchlight for metal or stone.',
    lighting: Object.freeze({
      azimuth: 225,
      elevation: 36,
      intensity: 80,
      specular: 64,
      ambient: 22,
      lightColor: '#FFFFFF',
      shadowColor: '#020617',
    }),
    bevel: Object.freeze({
      style: 'engraved',
      depth: 4,
      softness: 14,
      strength: 82,
    }),
  },
  {
    id: 'milled-groove',
    label: 'Milled Groove',
    description: 'CNC-routed double-bevel perimeter channel framing a raised center plateau.',
    lighting: Object.freeze({
      azimuth: 225,
      elevation: 42,
      intensity: 72,
      specular: 42,
      ambient: 32,
      lightColor: '#FFFFFF',
      shadowColor: '#0B1324',
    }),
    bevel: Object.freeze({
      style: 'groove',
      depth: 7,
      softness: 34,
      strength: 68,
    }),
  },
  {
    id: 'chisel-cut',
    label: 'Chisel Cut',
    description: 'Precision-machined 45° faceted chamfer with crisp stepped light and shadow edges.',
    lighting: Object.freeze({
      azimuth: 225,
      elevation: 34,
      intensity: 82,
      specular: 62,
      ambient: 20,
      lightColor: '#FFFFFF',
      shadowColor: '#020617',
    }),
    bevel: Object.freeze({
      style: 'chisel',
      depth: 6,
      softness: 14,
      strength: 80,
    }),
  },
  {
    id: 'isometric-card',
    label: 'Isometric Card',
    description: 'Perspective-tilted showcase card with grounded auto-shaded side thickness.',
    lighting: Object.freeze({
      azimuth: 225,
      elevation: 44,
      intensity: 68,
      specular: 48,
      ambient: 38,
      lightColor: '#FFFFFF',
      shadowColor: '#0F172A',
    }),
    bevel: Object.freeze({
      style: 'inner',
      depth: 6,
      softness: 45,
      strength: 52,
    }),
    tilt: Object.freeze({
      enabled: true,
      perspective: 900,
      rotateX: 18,
      rotateY: -22,
    }),
    extrusion: Object.freeze({
      enabled: true,
      depth: 10,
      color: '#334155',
      autoShade: true,
      shadeStrength: 56,
    }),
  },
  {
    id: 'extruded-badge',
    label: '3D Extruded Badge',
    description: 'Bold sculptural badge with deep physical side walls and subtle perspective.',
    lighting: Object.freeze({
      azimuth: 235,
      elevation: 42,
      intensity: 74,
      specular: 54,
      ambient: 30,
      lightColor: '#FFFFFF',
      shadowColor: '#090D16',
    }),
    bevel: Object.freeze({
      style: 'outer',
      depth: 5,
      softness: 32,
      strength: 64,
    }),
    tilt: Object.freeze({
      enabled: true,
      perspective: 850,
      rotateX: 10,
      rotateY: -12,
    }),
    extrusion: Object.freeze({
      enabled: true,
      depth: 16,
      color: '#334155',
      autoShade: true,
      shadeStrength: 64,
    }),
  },
  {
    id: 'holographic-card',
    label: 'Holographic Card',
    description: 'Interactive pointer-follow 3D card with cursor-tracking specular glare and crisp glass rim.',
    lighting: Object.freeze({
      azimuth: 220,
      elevation: 44,
      intensity: 72,
      specular: 66,
      ambient: 34,
      lightColor: '#F8FAFC',
      shadowColor: '#0B1324',
    }),
    bevel: Object.freeze({
      style: 'glass-rim',
      depth: 5,
      softness: 30,
      strength: 62,
    }),
    extrusion: Object.freeze({
      enabled: true,
      depth: 6,
      color: '#334155',
      autoShade: true,
      shadeStrength: 52,
    }),
    interactive: Object.freeze({
      enabled: true,
      maxTilt: 16,
      perspective: 900,
      scaleOnHover: 1.04,
      glare: true,
      glareOpacity: 42,
      speedMs: 220,
      reverse: false,
    }),
  },
]);

const PRESET_BY_ID = new Map<Exclude<Surface3DPresetId, 'custom'>, Surface3DPresetDefinition>(
  SURFACE_3D_PRESETS.map((preset) => [preset.id, preset]),
);

export function getSurface3DPreset(
  presetId: Exclude<Surface3DPresetId, 'custom'>,
): Surface3DPresetDefinition {
  return PRESET_BY_ID.get(presetId) ?? SURFACE_3D_PRESETS[0];
}

export function createSurface3DFromPreset(
  presetId: Exclude<Surface3DPresetId, 'custom'>,
  enabled = true,
): NodeSurface3D {
  const preset = getSurface3DPreset(presetId);
  return clampSurface3D({
    enabled,
    preset: preset.id,
    lighting: { ...preset.lighting },
    bevel: { ...preset.bevel },
    ...(preset.tilt ? { tilt: { ...preset.tilt } } : {}),
    ...(preset.extrusion ? { extrusion: { ...preset.extrusion } } : {}),
    ...(preset.interactive ? { interactive: { ...preset.interactive } } : {}),
  });
}

export function applySurface3DPreset(
  presetId: Exclude<Surface3DPresetId, 'custom'>,
  current?: NodeSurface3D,
): NodeSurface3D {
  return createSurface3DFromPreset(presetId, current?.enabled ?? true);
}
