import type { DesignNode } from '../../core/document/types';
import { computeCssBevelRelief } from './bevelReliefMath';
import { computeExtrusionGeometry, isSurface3DExtrusionActive } from './extrusionMath';
import { computeLightingVector } from './lightingMath';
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
 * Emits composable CSS `box-shadow` layers (bevel/relief + stepped 3D extrusion),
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
  const vec = computeLightingVector(cfg.lighting.azimuth, cfg.lighting.elevation);
  const relief = computeCssBevelRelief(cfg, vec);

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

  const boxShadowLayers: string[] = [
    ...relief.insetLayers,
    ...extrusionBoxLayers,
    ...relief.outerLayers,
  ];

  return {
    active: true,
    boxShadowLayers,
    textShadowLayers,
    specularOverlayGradient: relief.specularOverlayGradient,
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
