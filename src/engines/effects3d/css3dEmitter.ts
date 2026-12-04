import type { DesignNode } from '../../core/document/types';
import { computeLightingVector, toAlphaRgba } from './lightingMath';
import {
  clampSurface3D,
  isSurface3DActive,
  round3d,
  type NodeSurface3D,
  type Surface3DCssOutput,
  type Surface3DSpecularOverlayRule,
} from './types';

const EMPTY_CSS_OUTPUT: Surface3DCssOutput = Object.freeze({
  active: false,
  boxShadowLayers: Object.freeze([]),
  specularOverlayGradient: null,
});

/**
 * Returns true when a node type can take the fast-path CSS `box-shadow` + specular
 * overlay emitter (standard rectangular, rounded, frame, ellipse, and image boxes).
 * Vector `path` and `text` nodes use the deterministic SVG `<filter>` emitter instead.
 */
export function shouldUseCssSurface3D(nodeType: DesignNode['type']): boolean {
  return nodeType === 'frame' || nodeType === 'rect' || nodeType === 'ellipse' || nodeType === 'image';
}

/**
 * Emits composable CSS `box-shadow` layers and an optional directional specular
 * sheen gradient for standard box/rounded/ellipse shapes without touching existing
 * `node.effects` shadows or base `background` fills.
 */
export function emitSurface3DCss(surface3d: NodeSurface3D | undefined): Surface3DCssOutput {
  if (!isSurface3DActive(surface3d)) {
    return EMPTY_CSS_OUTPUT;
  }

  const cfg = clampSurface3D(surface3d);
  const { lighting, bevel } = cfg;
  const vec = computeLightingVector(lighting.azimuth, lighting.elevation);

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

  const primaryHighlightAlpha = Math.min(0.88, (0.22 + strengthNorm * 0.46 + specularNorm * 0.22) * intensityNorm);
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

  const boxShadowLayers: string[] = [];

  if (bevel.depth > 0.01 && intensityNorm > 0.005 && strengthNorm > 0.005) {
    if (bevel.style === 'inner') {
      // Crisp micro catchlight on the light-facing rim
      const microX = round3d(vec.highlightOffsetX * Math.max(1, bevel.depth * 0.22));
      const microY = round3d(vec.highlightOffsetY * Math.max(1, bevel.depth * 0.22));
      boxShadowLayers.push(`inset ${microX}px ${microY}px ${crispBlur}px 0px ${rimColor}`);
      // Broad soft directional highlight
      boxShadowLayers.push(`inset ${hiX}px ${hiY}px ${softBlur}px 0px ${hiColor}`);
      // Opposing directional bevel shadow
      boxShadowLayers.push(`inset ${shX}px ${shY}px ${softBlur}px 0px ${shColor}`);
      if (ambientTintAlpha > 0.01) {
        boxShadowLayers.push(`inset 0px 0px ${round3d(softBlur * 1.25)}px 0px ${ambientColor}`);
      }
    } else if (bevel.style === 'outer') {
      // Tactile raised profile: crisp top inner lip + directional grounded outer shadow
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

      boxShadowLayers.push(`inset ${lipX}px ${lipY}px ${crispBlur}px 0px ${rimColor}`);
      boxShadowLayers.push(
        `inset ${underX}px ${underY}px ${round3d(crispBlur * 1.25)}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.65, 'shadow')}`,
      );
      boxShadowLayers.push(
        `${contactX}px ${contactY}px ${contactBlur}px 0px ${toAlphaRgba(lighting.shadowColor, contactShadowAlpha, 'shadow')}`,
      );
      boxShadowLayers.push(
        `${outX}px ${outY}px ${outBlur}px 0px ${toAlphaRgba(lighting.shadowColor, outerShadowAlpha, 'shadow')}`,
      );
    } else if (bevel.style === 'pillow') {
      // Soft plush dual-bevel: inner cushion + subtle recessed outer perimeter halo
      const outerHiX = round3d(-vec.outerShadowOffsetX * Math.max(1, offsetMag * 0.55));
      const outerHiY = round3d(-vec.outerShadowOffsetY * Math.max(1, offsetMag * 0.55));
      const outerShX = round3d(vec.outerShadowOffsetX * Math.max(1, offsetMag * 0.65));
      const outerShY = round3d(vec.outerShadowOffsetY * Math.max(1, offsetMag * 0.65));
      const pillowBlur = round3d(Math.max(2, softBlur * 1.25));

      boxShadowLayers.push(`inset ${hiX}px ${hiY}px ${pillowBlur}px 0px ${hiColor}`);
      boxShadowLayers.push(`inset ${shX}px ${shY}px ${pillowBlur}px 0px ${shColor}`);
      boxShadowLayers.push(
        `${outerHiX}px ${outerHiY}px ${round3d(pillowBlur * 0.85)}px 0px ${toAlphaRgba(lighting.lightColor, primaryHighlightAlpha * 0.48, 'light')}`,
      );
      boxShadowLayers.push(
        `${outerShX}px ${outerShY}px ${pillowBlur}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.55, 'shadow')}`,
      );
    } else if (bevel.style === 'glass-rim') {
      // Refined contemporary glass edge: sharp 1px specular rim + soft translucent inner glow + delicate outer depth
      const rimX = round3d(vec.highlightOffsetX * Math.max(1, Math.min(3, bevel.depth * 0.35)));
      const rimY = round3d(vec.highlightOffsetY * Math.max(1, Math.min(3, bevel.depth * 0.35)));
      const oppX = round3d(vec.shadowOffsetX * Math.max(1, Math.min(3, bevel.depth * 0.32)));
      const oppY = round3d(vec.shadowOffsetY * Math.max(1, Math.min(3, bevel.depth * 0.32)));
      const outX = round3d(vec.outerShadowOffsetX * Math.max(1, bevel.depth * 0.9));
      const outY = round3d(vec.outerShadowOffsetY * Math.max(1, bevel.depth * 0.9));

      boxShadowLayers.push(`inset ${rimX}px ${rimY}px ${round3d(Math.max(0.5, crispBlur * 0.85))}px 0px ${rimColor}`);
      boxShadowLayers.push(
        `inset ${oppX}px ${oppY}px ${round3d(Math.max(1, crispBlur * 1.1))}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.52, 'shadow')}`,
      );
      boxShadowLayers.push(
        `inset 0px 0px ${round3d(Math.max(3, softBlur * 1.5))}px 0px ${toAlphaRgba(lighting.lightColor, primaryHighlightAlpha * 0.35, 'light')}`,
      );
      boxShadowLayers.push(
        `${outX}px ${outY}px ${round3d(Math.max(4, softBlur * 1.6))}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.38, 'shadow')}`,
      );
    }
  }

  let specularOverlayGradient: string | null = null;
  const sheenAlpha = round3d(Math.min(0.46, specularNorm * intensityNorm * (0.14 + vec.lz * 0.28)));
  const shadowSweepAlpha = round3d(
    Math.min(0.24, intensityNorm * (0.08 + strengthNorm * 0.12) * (1 - ambientNorm * 0.55)),
  );

  if (sheenAlpha >= 0.01 || shadowSweepAlpha >= 0.01) {
    const startHi = toAlphaRgba(lighting.lightColor, sheenAlpha, 'light');
    const midHi = toAlphaRgba(lighting.lightColor, sheenAlpha * 0.28, 'light');
    const endSh = toAlphaRgba(lighting.shadowColor, shadowSweepAlpha, 'shadow');
    specularOverlayGradient = `linear-gradient(${round3d(vec.specularAngleDeg)}deg, ${startHi} 0%, ${midHi} 32%, rgba(255, 255, 255, 0) 58%, ${endSh} 100%)`;
  }

  return {
    active: true,
    boxShadowLayers,
    specularOverlayGradient,
  };
}

/**
 * Composes emitted 3D `box-shadow` layers alongside an existing CSS `box-shadow`
 * value without ever clobbering existing drop-shadow or inner-shadow layers.
 */
export function composeBoxShadow(
  existingBoxShadow: string | undefined,
  surface3dLayers: readonly string[],
): string | null {
  const cleanedExisting = existingBoxShadow?.trim() ?? '';
  const hasExisting = cleanedExisting.length > 0 && cleanedExisting.toLowerCase() !== 'none';
  if (surface3dLayers.length === 0) {
    return hasExisting ? cleanedExisting : null;
  }
  if (!hasExisting) {
    return surface3dLayers.join(', ');
  }
  return `${cleanedExisting}, ${surface3dLayers.join(', ')}`;
}

/**
 * Merges 3D `box-shadow` layers into a CSS declarations array in place,
 * preserving any existing `box-shadow:` declaration emitted by `node.effects`.
 */
export function mergeSurface3DBoxShadowIntoDeclarations(
  declarations: string[],
  surface3dLayers: readonly string[],
): void {
  if (surface3dLayers.length === 0) return;
  const existingIdx = declarations.findIndex((decl) => /^box-shadow\s*:/i.test(decl.trim()));
  if (existingIdx >= 0) {
    const existingVal = declarations[existingIdx]
      .replace(/^box-shadow\s*:/i, '')
      .replace(/;\s*$/, '')
      .trim();
    const merged = composeBoxShadow(existingVal, surface3dLayers);
    if (merged) {
      declarations[existingIdx] = `box-shadow: ${merged};`;
    }
  } else {
    declarations.push(`box-shadow: ${surface3dLayers.join(', ')};`);
  }
}

/**
 * Builds a non-destructive `::after` overlay CSS rule for the directional
 * specular sheen so base solid/gradient/multi-fill `background` declarations
 * are never altered or overwritten.
 */
export function buildSurface3DSpecularOverlayRule(
  selector: string,
  surface3d: NodeSurface3D | undefined,
  nodeType: DesignNode['type'],
): Surface3DSpecularOverlayRule | null {
  // Replaced elements (`<img>`) do not render CSS pseudo-elements reliably across browsers.
  if (nodeType === 'image' || !shouldUseCssSurface3D(nodeType)) {
    return null;
  }
  const css = emitSurface3DCss(surface3d);
  if (!css.active || !css.specularOverlayGradient) {
    return null;
  }
  return {
    selector: `${selector}::after`,
    declarations: [
      'content: "";',
      'position: absolute;',
      'inset: 0;',
      'border-radius: inherit;',
      'pointer-events: none;',
      `background: ${css.specularOverlayGradient};`,
    ],
  };
}
