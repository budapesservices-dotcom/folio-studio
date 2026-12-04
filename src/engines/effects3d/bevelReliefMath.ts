import { toAlphaRgba } from './lightingMath';
import {
  normalizeAzimuth,
  round3d,
  type LightingVector,
  type NodeSurface3D,
  type Surface3DBevelStyle,
  type Surface3DBevelStyleMeta,
  type Surface3DSvgFilterParams,
} from './types';

/**
 * Complete catalog of 9 tactile 3D surface relief & bevel styles,
 * organized across Raised Emboss, Carved/Sunken, and Architectural families.
 */
export const SURFACE_3D_BEVEL_STYLES: readonly Surface3DBevelStyleMeta[] = Object.freeze([
  {
    id: 'inner',
    label: 'Inner',
    category: 'raised',
    description: 'Raised inner emboss with directional highlight on the light-facing edge.',
    invertedRelief: false,
  },
  {
    id: 'outer',
    label: 'Outer',
    category: 'raised',
    description: 'Elevated outer lip with crisp top rim and grounded drop shadow.',
    invertedRelief: false,
  },
  {
    id: 'pillow',
    label: 'Pillow',
    category: 'raised',
    description: 'Soft dual-bevel cushion with plush inner and outer perimeter depth.',
    invertedRelief: false,
  },
  {
    id: 'deboss',
    label: 'Deboss',
    category: 'carved',
    description: 'Stamped inward deboss — optical inverse of inner emboss with subtle far-rim catchlight.',
    invertedRelief: true,
  },
  {
    id: 'recessed',
    label: 'Recessed',
    category: 'carved',
    description: 'Deep sunken cavity well with inner ambient occlusion shadow and surrounding rim lip.',
    invertedRelief: true,
  },
  {
    id: 'engraved',
    label: 'Engraved',
    category: 'carved',
    description: 'Razor-crisp etched groove with tight dark cut and bright opposing rim catchlight.',
    invertedRelief: true,
  },
  {
    id: 'groove',
    label: 'Groove',
    category: 'architectural',
    description: 'Milled perimeter channel — carved trench framing a raised inner surface plateau.',
    invertedRelief: false,
  },
  {
    id: 'chisel',
    label: 'Chisel',
    category: 'architectural',
    description: 'Hard machined 45° faceted bevel with crisp stepped highlight and shadow ridges.',
    invertedRelief: false,
  },
  {
    id: 'glass-rim',
    label: 'Glass',
    category: 'architectural',
    description: 'Translucent specular glass rim with fine edge catchlight.',
    invertedRelief: false,
  },
]);

const INVERTED_RELIEF_STYLES = new Set<Surface3DBevelStyle>(['deboss', 'recessed', 'engraved']);

export function isInvertedReliefStyle(style: Surface3DBevelStyle): boolean {
  return INVERTED_RELIEF_STYLES.has(style);
}

export interface CssBevelReliefResult {
  readonly insetLayers: readonly string[];
  readonly outerLayers: readonly string[];
  readonly specularOverlayGradient: string | null;
}

/**
 * Computes deterministic CSS `box-shadow` bevel/relief layers and specular
 * sheen gradient for all 9 `Surface3DBevelStyle` profiles.
 */
export function computeCssBevelRelief(
  cfg: NodeSurface3D,
  vec: LightingVector,
): CssBevelReliefResult {
  const { lighting, bevel } = cfg;

  const intensityNorm = lighting.intensity / 100;
  const specularNorm = lighting.specular / 100;
  const ambientNorm = lighting.ambient / 100;
  const strengthNorm = bevel.strength / 100;
  const softnessNorm = bevel.softness / 100;

  // Effective directional reach scales with bevel depth and grazing angle (horizonFactor),
  // retaining a subtle minimum directional presence even at steep overhead elevations.
  const directionalReach = Math.max(0.28, vec.horizonFactor);
  const offsetMag = Math.max(0.5, bevel.depth * (0.45 + directionalReach * 0.75));
  const softBlur = round3d(Math.max(0.5, bevel.depth * (0.35 + softnessNorm * 1.9)));
  const crispBlur = round3d(Math.max(0.5, bevel.depth * (0.14 + softnessNorm * 0.45)));

  const hiX = round3d(vec.highlightOffsetX * offsetMag);
  const hiY = round3d(vec.highlightOffsetY * offsetMag);
  const shX = round3d(vec.shadowOffsetX * offsetMag);
  const shY = round3d(vec.shadowOffsetY * offsetMag);

  const primaryHighlightAlpha = Math.min(
    0.88,
    (0.22 + strengthNorm * 0.46 + specularNorm * 0.22) * intensityNorm,
  );
  const primaryShadowAlpha = Math.min(
    0.72,
    (0.18 + strengthNorm * 0.44) * intensityNorm * (1.12 - ambientNorm * 0.48),
  );
  const rimHighlightAlpha = Math.min(0.92, (0.28 + specularNorm * 0.56) * intensityNorm);
  const ambientTintAlpha = Math.min(0.22, ambientNorm * 0.16 * intensityNorm);

  const hiColor = toAlphaRgba(lighting.lightColor, primaryHighlightAlpha, 'light');
  const rimColor = toAlphaRgba(lighting.lightColor, rimHighlightAlpha, 'light');
  const shColor = toAlphaRgba(lighting.shadowColor, primaryShadowAlpha, 'shadow');
  const ambientColor = toAlphaRgba(lighting.lightColor, ambientTintAlpha, 'light');

  const insetLayers: string[] = [];
  const outerLayers: string[] = [];

  if (bevel.depth > 0.01 && intensityNorm > 0.005 && strengthNorm > 0.005) {
    if (bevel.style === 'inner') {
      const microX = round3d(vec.highlightOffsetX * Math.max(1, bevel.depth * 0.22));
      const microY = round3d(vec.highlightOffsetY * Math.max(1, bevel.depth * 0.22));
      insetLayers.push(`inset ${microX}px ${microY}px ${crispBlur}px 0px ${rimColor}`);
      insetLayers.push(`inset ${hiX}px ${hiY}px ${softBlur}px 0px ${hiColor}`);
      insetLayers.push(`inset ${shX}px ${shY}px ${softBlur}px 0px ${shColor}`);
      if (ambientTintAlpha > 0.01) {
        insetLayers.push(`inset 0px 0px ${round3d(softBlur * 1.25)}px 0px ${ambientColor}`);
      }
    } else if (bevel.style === 'outer') {
      const lipX = round3d(vec.highlightOffsetX * Math.max(1, bevel.depth * 0.24));
      const lipY = round3d(vec.highlightOffsetY * Math.max(1, bevel.depth * 0.24));
      const underX = round3d(vec.shadowOffsetX * Math.max(1, bevel.depth * 0.26));
      const underY = round3d(vec.shadowOffsetY * Math.max(1, bevel.depth * 0.26));
      const outX = round3d(vec.outerShadowOffsetX * Math.max(1.5, offsetMag * 1.15));
      const outY = round3d(vec.outerShadowOffsetY * Math.max(1.5, offsetMag * 1.15));
      const outBlur = round3d(Math.max(2, softBlur * 1.45));
      const contactX = round3d(vec.outerShadowOffsetX * Math.max(1, bevel.depth * 0.32));
      const contactY = round3d(vec.outerShadowOffsetY * Math.max(1, bevel.depth * 0.32));
      const contactBlur = round3d(Math.max(1, crispBlur * 1.1));
      const outerShadowAlpha = Math.min(0.62, primaryShadowAlpha * 0.85);
      const contactShadowAlpha = Math.min(0.55, primaryShadowAlpha * 0.65);

      insetLayers.push(`inset ${lipX}px ${lipY}px ${crispBlur}px 0px ${rimColor}`);
      insetLayers.push(
        `inset ${underX}px ${underY}px ${round3d(crispBlur * 1.25)}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.65, 'shadow')}`,
      );
      outerLayers.push(
        `${contactX}px ${contactY}px ${contactBlur}px 0px ${toAlphaRgba(lighting.shadowColor, contactShadowAlpha, 'shadow')}`,
      );
      outerLayers.push(
        `${outX}px ${outY}px ${outBlur}px 0px ${toAlphaRgba(lighting.shadowColor, outerShadowAlpha, 'shadow')}`,
      );
    } else if (bevel.style === 'pillow') {
      const outerHiX = round3d(-vec.outerShadowOffsetX * Math.max(1, offsetMag * 0.55));
      const outerHiY = round3d(-vec.outerShadowOffsetY * Math.max(1, offsetMag * 0.55));
      const outerShX = round3d(vec.outerShadowOffsetX * Math.max(1, offsetMag * 0.65));
      const outerShY = round3d(vec.outerShadowOffsetY * Math.max(1, offsetMag * 0.65));
      const pillowBlur = round3d(Math.max(2, softBlur * 1.25));

      insetLayers.push(`inset ${hiX}px ${hiY}px ${pillowBlur}px 0px ${hiColor}`);
      insetLayers.push(`inset ${shX}px ${shY}px ${pillowBlur}px 0px ${shColor}`);
      outerLayers.push(
        `${outerHiX}px ${outerHiY}px ${round3d(pillowBlur * 0.85)}px 0px ${toAlphaRgba(lighting.lightColor, primaryHighlightAlpha * 0.48, 'light')}`,
      );
      outerLayers.push(
        `${outerShX}px ${outerShY}px ${pillowBlur}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.55, 'shadow')}`,
      );
    } else if (bevel.style === 'glass-rim') {
      const rimX = round3d(vec.highlightOffsetX * Math.max(1, Math.min(3, bevel.depth * 0.35)));
      const rimY = round3d(vec.highlightOffsetY * Math.max(1, Math.min(3, bevel.depth * 0.35)));
      const oppX = round3d(vec.shadowOffsetX * Math.max(1, Math.min(3, bevel.depth * 0.32)));
      const oppY = round3d(vec.shadowOffsetY * Math.max(1, Math.min(3, bevel.depth * 0.32)));
      const outX = round3d(vec.outerShadowOffsetX * Math.max(1, bevel.depth * 0.9));
      const outY = round3d(vec.outerShadowOffsetY * Math.max(1, bevel.depth * 0.9));

      insetLayers.push(
        `inset ${rimX}px ${rimY}px ${round3d(Math.max(0.5, crispBlur * 0.85))}px 0px ${rimColor}`,
      );
      insetLayers.push(
        `inset ${oppX}px ${oppY}px ${round3d(Math.max(1, crispBlur * 1.1))}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.52, 'shadow')}`,
      );
      insetLayers.push(
        `inset 0px 0px ${round3d(Math.max(3, softBlur * 1.5))}px 0px ${toAlphaRgba(lighting.lightColor, primaryHighlightAlpha * 0.35, 'light')}`,
      );
      outerLayers.push(
        `${outX}px ${outY}px ${round3d(Math.max(4, softBlur * 1.6))}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.38, 'shadow')}`,
      );
    } else if (bevel.style === 'deboss') {
      // Optical inverse of inner emboss: light-facing inner wall falls into shadow,
      // far inner wall catches light, and the far outer rim catches a subtle lip glint.
      const creaseX = round3d(vec.highlightOffsetX * Math.max(1, bevel.depth * 0.24));
      const creaseY = round3d(vec.highlightOffsetY * Math.max(1, bevel.depth * 0.24));
      const farRimX = round3d(vec.outerShadowOffsetX * Math.max(1, bevel.depth * 0.22));
      const farRimY = round3d(vec.outerShadowOffsetY * Math.max(1, bevel.depth * 0.22));
      const debossShadowAlpha = Math.min(0.8, primaryShadowAlpha * 1.1);
      const debossCreaseColor = toAlphaRgba(lighting.shadowColor, debossShadowAlpha, 'shadow');
      const debossHiColor = toAlphaRgba(lighting.lightColor, primaryHighlightAlpha * 0.86, 'light');
      const outerLipColor = toAlphaRgba(lighting.lightColor, rimHighlightAlpha * 0.58, 'light');

      insetLayers.push(`inset ${creaseX}px ${creaseY}px ${crispBlur}px 0px ${debossCreaseColor}`);
      insetLayers.push(`inset ${hiX}px ${hiY}px ${softBlur}px 0px ${shColor}`);
      insetLayers.push(`inset ${shX}px ${shY}px ${softBlur}px 0px ${debossHiColor}`);
      outerLayers.push(
        `${farRimX}px ${farRimY}px ${round3d(Math.max(0.5, crispBlur * 0.9))}px 0px ${outerLipColor}`,
      );
    } else if (bevel.style === 'recessed') {
      // Deep sunken cavity / pressed well: tight AO crease, broad deep inner cast shadow,
      // soft far-wall bounce highlight, interior cavity shadow wash, and crisp outer catchlight lip.
      const aoX = round3d(vec.highlightOffsetX * Math.max(1, bevel.depth * 0.28));
      const aoY = round3d(vec.highlightOffsetY * Math.max(1, bevel.depth * 0.28));
      const deepX = round3d(vec.highlightOffsetX * Math.max(1.5, offsetMag * 1.35));
      const deepY = round3d(vec.highlightOffsetY * Math.max(1.5, offsetMag * 1.35));
      const bounceX = round3d(vec.shadowOffsetX * Math.max(1, offsetMag * 1.05));
      const bounceY = round3d(vec.shadowOffsetY * Math.max(1, offsetMag * 1.05));
      const lipOutX = round3d(vec.outerShadowOffsetX * Math.max(1, bevel.depth * 0.28));
      const lipOutY = round3d(vec.outerShadowOffsetY * Math.max(1, bevel.depth * 0.28));

      const aoBlur = round3d(Math.max(1, crispBlur * 1.15));
      const deepBlur = round3d(Math.max(2, softBlur * 1.45));
      const bounceBlur = round3d(Math.max(1.5, softBlur * 1.25));
      const washBlur = round3d(Math.max(3, softBlur * 1.65));

      const aoShadow = toAlphaRgba(
        lighting.shadowColor,
        Math.min(0.86, primaryShadowAlpha * 1.22),
        'shadow',
      );
      const deepShadow = toAlphaRgba(
        lighting.shadowColor,
        Math.min(0.78, primaryShadowAlpha * 1.04),
        'shadow',
      );
      const bounceHi = toAlphaRgba(lighting.lightColor, primaryHighlightAlpha * 0.72, 'light');
      const cavityWash = toAlphaRgba(
        lighting.shadowColor,
        Math.min(0.32, primaryShadowAlpha * 0.36),
        'shadow',
      );
      const rimOutHi = toAlphaRgba(lighting.lightColor, rimHighlightAlpha * 0.68, 'light');

      insetLayers.push(`inset ${aoX}px ${aoY}px ${aoBlur}px 0px ${aoShadow}`);
      insetLayers.push(`inset ${deepX}px ${deepY}px ${deepBlur}px 0px ${deepShadow}`);
      insetLayers.push(`inset ${bounceX}px ${bounceY}px ${bounceBlur}px 0px ${bounceHi}`);
      insetLayers.push(`inset 0px 0px ${washBlur}px 0px ${cavityWash}`);
      outerLayers.push(
        `${lipOutX}px ${lipOutY}px ${round3d(Math.max(0.5, crispBlur * 0.95))}px 0px ${rimOutHi}`,
      );
    } else if (bevel.style === 'engraved') {
      // Razor-sharp etched/carved groove: tight dark inner cut on light side paired with
      // crisp bright catchlight on the opposite outer rim.
      const cutMag = Math.max(1, Math.min(bevel.depth * 0.55, offsetMag * 0.68));
      const cutX = round3d(vec.highlightOffsetX * cutMag);
      const cutY = round3d(vec.highlightOffsetY * cutMag);
      const innerBounceX = round3d(vec.shadowOffsetX * Math.max(0.75, cutMag * 0.7));
      const innerBounceY = round3d(vec.shadowOffsetY * Math.max(0.75, cutMag * 0.7));
      const outerEdgeX = round3d(vec.outerShadowOffsetX * Math.max(1, cutMag * 0.75));
      const outerEdgeY = round3d(vec.outerShadowOffsetY * Math.max(1, cutMag * 0.75));

      const razorBlur = round3d(Math.max(0.25, bevel.depth * (0.05 + softnessNorm * 0.22)));
      const tightBlur = round3d(Math.max(0.5, bevel.depth * (0.1 + softnessNorm * 0.42)));

      const cutDark = toAlphaRgba(
        lighting.shadowColor,
        Math.min(0.88, primaryShadowAlpha * 1.24),
        'shadow',
      );
      const innerGlint = toAlphaRgba(lighting.lightColor, primaryHighlightAlpha * 0.58, 'light');
      const outerGlint = toAlphaRgba(
        lighting.lightColor,
        Math.min(0.95, rimHighlightAlpha * 0.96),
        'light',
      );

      insetLayers.push(`inset ${cutX}px ${cutY}px ${razorBlur}px 0px ${cutDark}`);
      insetLayers.push(
        `inset ${round3d(cutX * 1.45)}px ${round3d(cutY * 1.45)}px ${tightBlur}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.58, 'shadow')}`,
      );
      insetLayers.push(`inset ${innerBounceX}px ${innerBounceY}px ${tightBlur}px 0px ${innerGlint}`);
      outerLayers.push(`${outerEdgeX}px ${outerEdgeY}px ${razorBlur}px 0px ${outerGlint}`);
    } else if (bevel.style === 'groove') {
      // Milled double-bevel perimeter channel: sunken outer trench (dark toward light,
      // bright away from light) framing a raised central plateau (bright toward light, dark away).
      const trenchMag = Math.max(1, offsetMag * 0.62);
      const innerMag = Math.max(1, offsetMag * 0.72);
      const outerDarkX = round3d(-vec.outerShadowOffsetX * trenchMag);
      const outerDarkY = round3d(-vec.outerShadowOffsetY * trenchMag);
      const outerLightX = round3d(vec.outerShadowOffsetX * trenchMag);
      const outerLightY = round3d(vec.outerShadowOffsetY * trenchMag);
      const innerHiX = round3d(vec.highlightOffsetX * innerMag);
      const innerHiY = round3d(vec.highlightOffsetY * innerMag);
      const innerShX = round3d(vec.shadowOffsetX * innerMag);
      const innerShY = round3d(vec.shadowOffsetY * innerMag);

      const grooveBlur = round3d(Math.max(0.75, bevel.depth * (0.16 + softnessNorm * 0.85)));
      const innerRimBlur = round3d(Math.max(0.5, crispBlur * 0.9));

      insetLayers.push(`inset ${innerHiX}px ${innerHiY}px ${innerRimBlur}px 0px ${rimColor}`);
      insetLayers.push(`inset ${innerShX}px ${innerShY}px ${grooveBlur}px 0px ${shColor}`);
      outerLayers.push(
        `${outerDarkX}px ${outerDarkY}px ${grooveBlur}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.78, 'shadow')}`,
      );
      outerLayers.push(
        `${outerLightX}px ${outerLightY}px ${grooveBlur}px 0px ${toAlphaRgba(lighting.lightColor, primaryHighlightAlpha * 0.76, 'light')}`,
      );
    } else if (bevel.style === 'chisel') {
      // Hard machined 45° faceted bevel with tight crisp stepped ridge lines.
      const step1Mag = Math.max(1, bevel.depth * 0.35);
      const step2Mag = Math.max(1.5, offsetMag * 0.85);
      const hi1X = round3d(vec.highlightOffsetX * step1Mag);
      const hi1Y = round3d(vec.highlightOffsetY * step1Mag);
      const hi2X = round3d(vec.highlightOffsetX * step2Mag);
      const hi2Y = round3d(vec.highlightOffsetY * step2Mag);
      const sh1X = round3d(vec.shadowOffsetX * step1Mag);
      const sh1Y = round3d(vec.shadowOffsetY * step1Mag);
      const sh2X = round3d(vec.shadowOffsetX * step2Mag);
      const sh2Y = round3d(vec.shadowOffsetY * step2Mag);
      const contactX = round3d(vec.outerShadowOffsetX * Math.max(1, bevel.depth * 0.35));
      const contactY = round3d(vec.outerShadowOffsetY * Math.max(1, bevel.depth * 0.35));

      const ridgeBlur = round3d(Math.max(0.25, bevel.depth * (0.04 + softnessNorm * 0.18)));
      const facetBlur = round3d(Math.max(0.5, bevel.depth * (0.12 + softnessNorm * 0.42)));

      insetLayers.push(`inset ${hi1X}px ${hi1Y}px ${ridgeBlur}px 0px ${rimColor}`);
      insetLayers.push(`inset ${hi2X}px ${hi2Y}px ${facetBlur}px 0px ${hiColor}`);
      insetLayers.push(
        `inset ${sh1X}px ${sh1Y}px ${ridgeBlur}px 0px ${toAlphaRgba(lighting.shadowColor, Math.min(0.84, primaryShadowAlpha * 1.15), 'shadow')}`,
      );
      insetLayers.push(`inset ${sh2X}px ${sh2Y}px ${facetBlur}px 0px ${shColor}`);
      outerLayers.push(
        `${contactX}px ${contactY}px ${facetBlur}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.62, 'shadow')}`,
      );
    }
  }

  let specularOverlayGradient: string | null = null;
  const sheenAlpha = round3d(
    Math.min(0.46, specularNorm * intensityNorm * (0.14 + vec.lz * 0.28)),
  );
  const shadowSweepAlpha = round3d(
    Math.min(0.24, intensityNorm * (0.08 + strengthNorm * 0.12) * (1 - ambientNorm * 0.55)),
  );

  if (sheenAlpha >= 0.01 || shadowSweepAlpha >= 0.01) {
    if (bevel.style === 'recessed') {
      // Sunken cavity floor: darker shadow sweep near the light-blocking lip,
      // gently darkening the cavity floor and rising into subtle bounce light on the far wall.
      const invAngle = normalizeAzimuth(vec.specularAngleDeg + 180);
      const cavityDarkAlpha = round3d(Math.min(0.28, shadowSweepAlpha * 1.28 + 0.04 * intensityNorm));
      const floorTintAlpha = round3d(Math.min(0.14, cavityDarkAlpha * 0.48));
      const bounceAlpha = round3d(Math.min(0.32, sheenAlpha * 0.72));
      const farHi = toAlphaRgba(lighting.lightColor, bounceAlpha, 'light');
      const floorTint = toAlphaRgba(lighting.shadowColor, floorTintAlpha, 'shadow');
      const lipShadow = toAlphaRgba(lighting.shadowColor, cavityDarkAlpha, 'shadow');
      specularOverlayGradient = `linear-gradient(${round3d(invAngle)}deg, ${farHi} 0%, rgba(255, 255, 255, 0) 36%, ${floorTint} 68%, ${lipShadow} 100%)`;
    } else if (isInvertedReliefStyle(bevel.style)) {
      // Deboss & Engraved: flipped specular sweep (far edge catches subtle light, near edge shaded).
      const invAngle = normalizeAzimuth(vec.specularAngleDeg + 180);
      const startHi = toAlphaRgba(lighting.lightColor, sheenAlpha * 0.78, 'light');
      const midHi = toAlphaRgba(lighting.lightColor, sheenAlpha * 0.22, 'light');
      const endSh = toAlphaRgba(lighting.shadowColor, Math.min(0.28, shadowSweepAlpha * 1.15), 'shadow');
      specularOverlayGradient = `linear-gradient(${round3d(invAngle)}deg, ${startHi} 0%, ${midHi} 32%, rgba(255, 255, 255, 0) 58%, ${endSh} 100%)`;
    } else {
      const startHi = toAlphaRgba(lighting.lightColor, sheenAlpha, 'light');
      const midHi = toAlphaRgba(lighting.lightColor, sheenAlpha * 0.28, 'light');
      const endSh = toAlphaRgba(lighting.shadowColor, shadowSweepAlpha, 'shadow');
      specularOverlayGradient = `linear-gradient(${round3d(vec.specularAngleDeg)}deg, ${startHi} 0%, ${midHi} 32%, rgba(255, 255, 255, 0) 58%, ${endSh} 100%)`;
    }
  }

  return {
    insetLayers,
    outerLayers,
    specularOverlayGradient,
  };
}

export interface SvgBevelReliefResult {
  readonly blurStdDev: number;
  readonly surfaceScale: number;
  readonly diffuseConstant: number;
  readonly specularConstant: number;
  readonly specularExponent: number;
  readonly highlightColorRgba: string;
  readonly shadowColorRgba: string;
  readonly specularOpacity: number;
  readonly diffuseOpacity: number;
  readonly bevelHighlightDx: number;
  readonly bevelHighlightDy: number;
  readonly bevelShadowDx: number;
  readonly bevelShadowDy: number;
  readonly bevelBlurStdDev: number;
  readonly interiorTintRgba: string | null;
  readonly outerShadow: Surface3DSvgFilterParams['outerShadow'];
  readonly outerHighlight: Surface3DSvgFilterParams['outerHighlight'];
}

/**
 * Computes deterministic SVG `<filter>` relief optics for all 9 `Surface3DBevelStyle`
 * profiles so Canvas SVG rendering and HTML/CSS/React SVG export share identical math.
 */
export function computeSvgBevelRelief(
  cfg: NodeSurface3D,
  vec: LightingVector,
): SvgBevelReliefResult {
  const { lighting, bevel } = cfg;

  const intensityNorm = lighting.intensity / 100;
  const specularNorm = lighting.specular / 100;
  const ambientNorm = lighting.ambient / 100;
  const strengthNorm = bevel.strength / 100;
  const softnessNorm = bevel.softness / 100;
  const hasBevel = bevel.depth > 0.01 && bevel.strength > 0.01;
  const isInverted = isInvertedReliefStyle(bevel.style);

  const baseBlurStdDev = Math.max(0.6, bevel.depth * (0.22 + softnessNorm * 0.52));
  const baseSurfaceScale = Math.max(0.5, bevel.depth * (0.28 + strengthNorm * 0.55));

  const blurStdDev = round3d(
    bevel.style === 'engraved' || bevel.style === 'chisel'
      ? Math.max(0.45, baseBlurStdDev * 0.48)
      : bevel.style === 'recessed'
        ? Math.max(0.8, baseBlurStdDev * 1.18)
        : baseBlurStdDev,
  );

  const rawSurfaceScale =
    bevel.style === 'chisel'
      ? baseSurfaceScale * 1.25
      : bevel.style === 'recessed'
        ? baseSurfaceScale * 1.15
        : baseSurfaceScale;
  // Negative surfaceScale carves height Z(x,y) = surfaceScale * alpha inward below the surface plane,
  // keeping <feDistantLight azimuth/elevation> faithful to the physical key light source.
  const surfaceScale = round3d(isInverted ? -rawSurfaceScale : rawSurfaceScale);

  const diffuseConstant = round3d(Math.max(0.2, 0.55 + intensityNorm * 0.65));
  const specularConstant = round3d(Math.max(0.05, specularNorm * intensityNorm * 1.15));
  const baseSpecExp = Math.max(6, Math.min(64, 10 + (1 - softnessNorm) * 38));
  const specularExponent = round3d(
    bevel.style === 'engraved' || bevel.style === 'chisel'
      ? Math.min(72, baseSpecExp * 1.35)
      : baseSpecExp,
  );

  const directionalReach = Math.max(0.28, vec.horizonFactor);
  const offsetMag = Math.max(0.75, bevel.depth * (0.38 + directionalReach * 0.65));

  const baseBevelBlur = Math.max(0.5, bevel.depth * (0.16 + softnessNorm * 0.72));
  const bevelBlurStdDev = round3d(
    bevel.style === 'engraved'
      ? Math.max(0.35, baseBevelBlur * 0.42)
      : bevel.style === 'chisel'
        ? Math.max(0.35, baseBevelBlur * 0.38)
        : bevel.style === 'recessed'
          ? Math.max(0.75, baseBevelBlur * 1.26)
          : baseBevelBlur,
  );

  // For inverted carved styles (deboss, recessed, engraved), the light-facing inner wall
  // (+highlightOffset) is occluded in shadow and the far inner wall (shadowOffset) catches light.
  const hiReach =
    bevel.style === 'recessed'
      ? offsetMag * 1.05
      : bevel.style === 'engraved'
        ? offsetMag * 0.62
        : bevel.style === 'groove'
          ? offsetMag * 0.72
          : offsetMag;
  const shReach =
    bevel.style === 'recessed'
      ? offsetMag * 1.32
      : bevel.style === 'engraved'
        ? offsetMag * 0.68
        : bevel.style === 'groove'
          ? offsetMag * 0.72
          : offsetMag;

  const bevelHighlightDx = round3d(
    (isInverted ? vec.shadowOffsetX : vec.highlightOffsetX) * hiReach,
  );
  const bevelHighlightDy = round3d(
    (isInverted ? vec.shadowOffsetY : vec.highlightOffsetY) * hiReach,
  );
  const bevelShadowDx = round3d(
    (isInverted ? vec.highlightOffsetX : vec.shadowOffsetX) * shReach,
  );
  const bevelShadowDy = round3d(
    (isInverted ? vec.highlightOffsetY : vec.shadowOffsetY) * shReach,
  );

  const baseHiAlpha = hasBevel
    ? Math.min(0.84, (0.2 + strengthNorm * 0.42 + specularNorm * 0.22) * intensityNorm)
    : 0;
  const baseShAlpha = hasBevel
    ? Math.min(
        0.72,
        (0.18 + strengthNorm * 0.44) * intensityNorm * (1.12 - ambientNorm * 0.48),
      )
    : 0;

  const hiAlpha =
    bevel.style === 'recessed'
      ? baseHiAlpha * 0.76
      : bevel.style === 'engraved'
        ? baseHiAlpha * 0.68
        : baseHiAlpha;
  const shAlpha =
    bevel.style === 'recessed'
      ? Math.min(0.86, baseShAlpha * 1.24)
      : bevel.style === 'engraved'
        ? Math.min(0.86, baseShAlpha * 1.2)
        : bevel.style === 'deboss'
          ? Math.min(0.8, baseShAlpha * 1.1)
          : bevel.style === 'chisel'
            ? Math.min(0.82, baseShAlpha * 1.12)
            : baseShAlpha;

  const specularOpacity = round3d(
    Math.min(
      0.82,
      specularNorm *
        intensityNorm *
        (bevel.style === 'glass-rim'
          ? 0.92
          : bevel.style === 'recessed'
            ? 0.44
            : bevel.style === 'deboss'
              ? 0.52
              : 0.68),
    ),
  );
  const diffuseOpacity = round3d(Math.min(0.45, intensityNorm * strengthNorm * 0.38));

  // Interior cavity darkening tint for recessed wells (strictly null for all other styles -> zero diff)
  const interiorTintRgba =
    hasBevel && bevel.style === 'recessed'
      ? toAlphaRgba(
          lighting.shadowColor,
          Math.min(0.24, baseShAlpha * 0.3 + 0.04 * intensityNorm),
          'shadow',
        )
      : null;

  let outerShadow: Surface3DSvgFilterParams['outerShadow'] = null;
  if (hasBevel) {
    if (bevel.style === 'outer' || bevel.style === 'pillow' || bevel.style === 'glass-rim') {
      const mult = bevel.style === 'outer' ? 1.1 : bevel.style === 'pillow' ? 0.65 : 0.85;
      outerShadow = {
        dx: round3d(vec.outerShadowOffsetX * Math.max(1, offsetMag * mult)),
        dy: round3d(vec.outerShadowOffsetY * Math.max(1, offsetMag * mult)),
        blurStdDev: round3d(
          Math.max(1.2, bevelBlurStdDev * (bevel.style === 'outer' ? 1.2 : 1.35)),
        ),
        colorRgba: toAlphaRgba(
          lighting.shadowColor,
          baseShAlpha * (bevel.style === 'outer' ? 0.78 : bevel.style === 'pillow' ? 0.52 : 0.36),
          'shadow',
        ),
      };
    } else if (bevel.style === 'groove') {
      // Outer trench drops down on the light-facing side (-outerShadowOffset)
      outerShadow = {
        dx: round3d(-vec.outerShadowOffsetX * Math.max(1, offsetMag * 0.6)),
        dy: round3d(-vec.outerShadowOffsetY * Math.max(1, offsetMag * 0.6)),
        blurStdDev: round3d(Math.max(0.8, bevelBlurStdDev * 0.85)),
        colorRgba: toAlphaRgba(lighting.shadowColor, baseShAlpha * 0.74, 'shadow'),
      };
    } else if (bevel.style === 'chisel') {
      outerShadow = {
        dx: round3d(vec.outerShadowOffsetX * Math.max(1, bevel.depth * 0.36)),
        dy: round3d(vec.outerShadowOffsetY * Math.max(1, bevel.depth * 0.36)),
        blurStdDev: round3d(Math.max(0.75, bevelBlurStdDev * 1.1)),
        colorRgba: toAlphaRgba(lighting.shadowColor, baseShAlpha * 0.62, 'shadow'),
      };
    }
  }

  let outerHighlight: Surface3DSvgFilterParams['outerHighlight'] = null;
  if (hasBevel) {
    if (bevel.style === 'pillow') {
      outerHighlight = {
        dx: round3d(-vec.outerShadowOffsetX * Math.max(1, offsetMag * 0.55)),
        dy: round3d(-vec.outerShadowOffsetY * Math.max(1, offsetMag * 0.55)),
        blurStdDev: round3d(Math.max(1, bevelBlurStdDev * 0.9)),
        colorRgba: toAlphaRgba(lighting.lightColor, baseHiAlpha * 0.46, 'light'),
      };
    } else if (bevel.style === 'deboss' || bevel.style === 'recessed') {
      // Surrounding surface lip catches light on the far side (+outerShadowOffset)
      const mult = bevel.style === 'recessed' ? 0.42 : 0.34;
      outerHighlight = {
        dx: round3d(vec.outerShadowOffsetX * Math.max(1, offsetMag * mult)),
        dy: round3d(vec.outerShadowOffsetY * Math.max(1, offsetMag * mult)),
        blurStdDev: round3d(Math.max(0.6, bevelBlurStdDev * 0.55)),
        colorRgba: toAlphaRgba(
          lighting.lightColor,
          baseHiAlpha * (bevel.style === 'recessed' ? 0.68 : 0.56),
          'light',
        ),
      };
    } else if (bevel.style === 'engraved') {
      // Bright razor catchlight on the opposing etched rim
      outerHighlight = {
        dx: round3d(vec.outerShadowOffsetX * Math.max(1, offsetMag * 0.44)),
        dy: round3d(vec.outerShadowOffsetY * Math.max(1, offsetMag * 0.44)),
        blurStdDev: round3d(Math.max(0.35, bevelBlurStdDev * 0.5)),
        colorRgba: toAlphaRgba(lighting.lightColor, Math.min(0.92, baseHiAlpha * 0.96), 'light'),
      };
    } else if (bevel.style === 'groove') {
      // Outer trench rises up on the far side (+outerShadowOffset)
      outerHighlight = {
        dx: round3d(vec.outerShadowOffsetX * Math.max(1, offsetMag * 0.6)),
        dy: round3d(vec.outerShadowOffsetY * Math.max(1, offsetMag * 0.6)),
        blurStdDev: round3d(Math.max(0.8, bevelBlurStdDev * 0.85)),
        colorRgba: toAlphaRgba(lighting.lightColor, baseHiAlpha * 0.72, 'light'),
      };
    }
  }

  return {
    blurStdDev,
    surfaceScale,
    diffuseConstant,
    specularConstant,
    specularExponent,
    highlightColorRgba: toAlphaRgba(lighting.lightColor, hiAlpha, 'light'),
    shadowColorRgba: toAlphaRgba(lighting.shadowColor, shAlpha, 'shadow'),
    specularOpacity,
    diffuseOpacity,
    bevelHighlightDx,
    bevelHighlightDy,
    bevelShadowDx,
    bevelShadowDy,
    bevelBlurStdDev,
    interiorTintRgba,
    outerShadow,
    outerHighlight,
  };
}
