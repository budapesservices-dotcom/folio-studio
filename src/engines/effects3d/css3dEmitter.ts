import type { DesignNode } from '../../core/document/types';
import { computeExtrusionGeometry, isSurface3DExtrusionActive } from './extrusionMath';
import { computeLightingVector, toAlphaRgba } from './lightingMath';
import {
  clampSurface3D,
  clampSurface3DInteractive,
  isSurface3DActive,
  isSurface3DInteractiveActive,
  round3d,
  type NodeSurface3D,
  type Surface3DCssOutput,
  type Surface3DSpecularOverlayRule,
} from './types';

const EMPTY_CSS_OUTPUT: Surface3DCssOutput = Object.freeze({
  active: false,
  boxShadowLayers: Object.freeze([]),
  textShadowLayers: Object.freeze([]),
  specularOverlayGradient: null,
});

/**
 * Returns true when a node type can take the fast-path CSS `box-shadow` + `::after`
 * specular overlay emitter (`frame`, `rect`, `ellipse`).
 * Replaced `<img>` elements (`image`), vector `path`, and `text` nodes use the
 * deterministic SVG `<filter>` emitter so specular sheen, bevel, and extrusion
 * render reliably across browsers.
 */
export function shouldUseCssSurface3D(nodeType: DesignNode['type']): boolean {
  return nodeType === 'frame' || nodeType === 'rect' || nodeType === 'ellipse';
}

export interface EmitSurface3DCssOptions {
  readonly baseFillColor?: string;
}

/**
 * Emits composable CSS `box-shadow` layers (bevel + stepped 3D extrusion),
 * optional `text-shadow` extrusion layers, and an optional directional specular
 * sheen gradient without touching existing `node.effects` shadows or base fills.
 */
export function emitSurface3DCss(
  surface3d: NodeSurface3D | undefined,
  options?: EmitSurface3DCssOptions,
): Surface3DCssOutput {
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

      insetLayers.push(`inset ${rimX}px ${rimY}px ${round3d(Math.max(0.5, crispBlur * 0.85))}px 0px ${rimColor}`);
      insetLayers.push(
        `inset ${oppX}px ${oppY}px ${round3d(Math.max(1, crispBlur * 1.1))}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.52, 'shadow')}`,
      );
      insetLayers.push(
        `inset 0px 0px ${round3d(Math.max(3, softBlur * 1.5))}px 0px ${toAlphaRgba(lighting.lightColor, primaryHighlightAlpha * 0.35, 'light')}`,
      );
      outerLayers.push(
        `${outX}px ${outY}px ${round3d(Math.max(4, softBlur * 1.6))}px 0px ${toAlphaRgba(lighting.shadowColor, primaryShadowAlpha * 0.38, 'shadow')}`,
      );
    }
  }

  // Stepped 3D extrusion layers (nearest step first so CSS box-shadow paints front-to-back)
  const extrusionBoxLayers: string[] = [];
  const textShadowLayers: string[] = [];
  if (isSurface3DExtrusionActive(cfg)) {
    const geom = computeExtrusionGeometry(cfg, options?.baseFillColor);
    for (const step of geom.steps) {
      extrusionBoxLayers.push(`${step.dx}px ${step.dy}px 0px 0px ${step.color}`);
      textShadowLayers.push(`${step.dx}px ${step.dy}px 0px ${step.color}`);
    }
    if (geom.castShadow) {
      const castBlur = round3d(Math.max(3, geom.castShadow.blurStdDev * 2.1));
      extrusionBoxLayers.push(
        `${geom.castShadow.dx}px ${geom.castShadow.dy}px ${castBlur}px 0px ${geom.castShadow.colorRgba}`,
      );
      textShadowLayers.push(
        `${geom.castShadow.dx}px ${geom.castShadow.dy}px ${castBlur}px ${geom.castShadow.colorRgba}`,
      );
    }
  }

  const boxShadowLayers: string[] = [...insetLayers, ...extrusionBoxLayers, ...outerLayers];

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
    textShadowLayers,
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
  // Place 3D bevel/extrusion layers ahead of existing drop-shadows so extrusion
  // stays cleanly attached to the element face while user drop-shadows sit beneath.
  return `${surface3dLayers.join(', ')}, ${cleanedExisting}`;
}

/**
 * Composes emitted 3D `text-shadow` extrusion layers alongside an existing CSS
 * `text-shadow` value without clobbering existing shadows.
 */
export function composeTextShadow(
  existingTextShadow: string | undefined,
  surface3dTextLayers: readonly string[],
): string | null {
  const cleanedExisting = existingTextShadow?.trim() ?? '';
  const hasExisting = cleanedExisting.length > 0 && cleanedExisting.toLowerCase() !== 'none';
  if (surface3dTextLayers.length === 0) {
    return hasExisting ? cleanedExisting : null;
  }
  if (!hasExisting) {
    return surface3dTextLayers.join(', ');
  }
  return `${surface3dTextLayers.join(', ')}, ${cleanedExisting}`;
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
 * Merges 3D `text-shadow` extrusion layers into a CSS declarations array in place,
 * preserving any existing `text-shadow:` declaration.
 */
export function mergeSurface3DTextShadowIntoDeclarations(
  declarations: string[],
  surface3dTextLayers: readonly string[],
): void {
  if (surface3dTextLayers.length === 0) return;
  const existingIdx = declarations.findIndex((decl) => /^text-shadow\s*:/i.test(decl.trim()));
  if (existingIdx >= 0) {
    const existingVal = declarations[existingIdx]
      .replace(/^text-shadow\s*:/i, '')
      .replace(/;\s*$/, '')
      .trim();
    const merged = composeTextShadow(existingVal, surface3dTextLayers);
    if (merged) {
      declarations[existingIdx] = `text-shadow: ${merged};`;
    }
  } else {
    declarations.push(`text-shadow: ${surface3dTextLayers.join(', ')};`);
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
  const isCssSurface = shouldUseCssSurface3D(nodeType);
  const isCompositeContainer = nodeType === 'group' || nodeType === 'component-instance';
  if (!isCssSurface && !isCompositeContainer) {
    return null;
  }
  const css = emitSurface3DCss(surface3d);
  if (!css.active) {
    return null;
  }

  const interactiveCfg = isSurface3DInteractiveActive(surface3d)
    ? clampSurface3DInteractive(surface3d.interactive)
    : null;
  const hasDynamicGlare = Boolean(
    interactiveCfg && interactiveCfg.glare && interactiveCfg.glareOpacity > 0,
  );

  // For group/component-instance containers, static lighting & bevel are rendered
  // via composite SVG <filter> on the true child silhouette. Only emit ::after
  // dynamic glare when no SVG filter is active (tilt-only + interactive hover),
  // avoiding any rectangular ::after alpha feeding into SVG SourceAlpha.
  if (isCompositeContainer) {
    const cfg = clampSurface3D(surface3d!);
    const hasSvgFilter =
      isSurface3DExtrusionActive(cfg) ||
      (cfg.bevel.depth > 0.01 && cfg.bevel.strength > 0.01) ||
      cfg.lighting.intensity > 0.01;
    if (hasSvgFilter || !hasDynamicGlare) {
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
        'background: radial-gradient(circle at var(--f3d-gx, 50%) var(--f3d-gy, 50%), rgba(255, 255, 255, var(--f3d-go, 0)) 0%, rgba(255, 255, 255, 0) 68%);',
      ],
    };
  }

  const bgLayers: string[] = [];
  if (hasDynamicGlare) {
    bgLayers.push(
      'radial-gradient(circle at var(--f3d-gx, 50%) var(--f3d-gy, 50%), rgba(255, 255, 255, var(--f3d-go, 0)) 0%, rgba(255, 255, 255, 0) 68%)',
    );
  }
  if (css.specularOverlayGradient) {
    bgLayers.push(css.specularOverlayGradient);
  }
  if (bgLayers.length === 0) {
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
      `background: ${bgLayers.join(', ')};`,
    ],
  };
}
