import type { DesignNode } from '../../core/document/types';
import {
  computeExtrusionGeometry,
  isSurface3DExtrusionActive,
  resolveNodeSolidFillColor,
} from './extrusionMath';
import { computeLightingVector, toAlphaRgba, toSvgLightingHex } from './lightingMath';
import { shouldUseCssSurface3D } from './css3dEmitter';
import {
  clampSurface3D,
  isSurface3DActive,
  round3d,
  type NodeSurface3D,
  type Surface3DSvgFilterParams,
  type Surface3DSvgFilterRegion,
} from './types';

function sanitizeSvgIdSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Builds a deterministic, collision-free SVG `<filter>` ID for a node's 3D
 * lighting/bevel filter (strictly disjoint from `--fx--`, `--paint--`, and clip-mask IDs).
 */
export function buildSurface3DFilterId(prefix: string, nodeId: string): string {
  return `${sanitizeSvgIdSegment(prefix)}--s3d--${sanitizeSvgIdSegment(nodeId)}`;
}

/**
 * Returns true when a node's `surface3d` config actually contributes SVG filter
 * visuals (bevel/emboss, directional lighting, or physical 3D extrusion).
 * Strictly false when disabled or when ONLY tilt/interactive hover is active
 * with zero bevel depth, zero lighting intensity, and no extrusion.
 */
export function hasSurface3DSvgFilterEffects(
  surface3d: NodeSurface3D | undefined,
): boolean {
  if (!isSurface3DActive(surface3d)) return false;
  const cfg = clampSurface3D(surface3d);
  if (isSurface3DExtrusionActive(cfg)) return true;
  if (cfg.bevel.depth > 0.01 && cfg.bevel.strength > 0.01) return true;
  if (cfg.lighting.intensity > 0.01) return true;
  return false;
}

/**
 * Returns true if the node requires an SVG `<filter>` in HTML/CSS/React export
 * (i.e. `group`, `component-instance`, vector `path`, `image`, `text` with
 * bevel/lighting, or morph-rendered SVG shape).
 * Purely extruded `text` with bevel depth 0 and lighting intensity 0 uses crisp CSS `text-shadow`.
 */
export function nodeNeedsExportSvgSurface3DFilter(
  node: DesignNode,
  options?: { readonly isMorphRenderedAsSvg?: boolean },
): boolean {
  if (!isSurface3DActive(node.surface3d)) return false;
  if (node.type === 'group' || node.type === 'component-instance') {
    return hasSurface3DSvgFilterEffects(node.surface3d);
  }
  if (options?.isMorphRenderedAsSvg) return true;
  if (node.type === 'text') {
    const hasBevelOrLight =
      node.surface3d.bevel.depth > 0.01 && node.surface3d.lighting.intensity > 0.01;
    if (!hasBevelOrLight && isSurface3DExtrusionActive(node.surface3d)) {
      return false;
    }
    return true;
  }
  return !shouldUseCssSurface3D(node.type);
}

export interface ComputeSurface3DSvgFilterOptions {
  readonly baseFillColor?: string;
  readonly maxExtrusionSteps?: number;
}

/**
 * Computes pure, deterministic SVG filter parameters shared by both the Canvas
 * Preact SVG renderer and the HTML/CSS/React XML serializer.
 */
export function computeSurface3DSvgFilterParams(
  surface3d: NodeSurface3D | undefined,
  options?: ComputeSurface3DSvgFilterOptions,
): Surface3DSvgFilterParams {
  if (!isSurface3DActive(surface3d)) {
    return {
      active: false,
      bevelStyle: 'inner',
      azimuth: 225,
      elevation: 50,
      blurStdDev: 0,
      surfaceScale: 0,
      diffuseConstant: 0,
      specularConstant: 0,
      specularExponent: 20,
      lightColor: '#ffffff',
      shadowColor: '#0f172a',
      highlightColorRgba: 'rgba(255, 255, 255, 0)',
      shadowColorRgba: 'rgba(15, 23, 42, 0)',
      specularOpacity: 0,
      diffuseOpacity: 0,
      bevelHighlightDx: 0,
      bevelHighlightDy: 0,
      bevelShadowDx: 0,
      bevelShadowDy: 0,
      bevelBlurStdDev: 0,
      outerShadow: null,
      outerHighlight: null,
      extrusion: null,
    };
  }

  const cfg = clampSurface3D(surface3d);
  const { lighting, bevel } = cfg;
  const vec = computeLightingVector(lighting.azimuth, lighting.elevation);

  const intensityNorm = lighting.intensity / 100;
  const specularNorm = lighting.specular / 100;
  const ambientNorm = lighting.ambient / 100;
  const strengthNorm = bevel.strength / 100;
  const softnessNorm = bevel.softness / 100;
  const hasBevel = bevel.depth > 0.01 && bevel.strength > 0.01;

  const blurStdDev = round3d(Math.max(0.6, bevel.depth * (0.22 + softnessNorm * 0.52)));
  const surfaceScale = round3d(Math.max(0.5, bevel.depth * (0.28 + strengthNorm * 0.55)));
  const diffuseConstant = round3d(Math.max(0.2, 0.55 + intensityNorm * 0.65));
  const specularConstant = round3d(Math.max(0.05, specularNorm * intensityNorm * 1.15));
  const specularExponent = round3d(Math.max(6, Math.min(64, 10 + (1 - softnessNorm) * 38)));

  const directionalReach = Math.max(0.28, vec.horizonFactor);
  const offsetMag = Math.max(0.75, bevel.depth * (0.38 + directionalReach * 0.65));

  const bevelHighlightDx = round3d(vec.highlightOffsetX * offsetMag);
  const bevelHighlightDy = round3d(vec.highlightOffsetY * offsetMag);
  const bevelShadowDx = round3d(vec.shadowOffsetX * offsetMag);
  const bevelShadowDy = round3d(vec.shadowOffsetY * offsetMag);
  const bevelBlurStdDev = round3d(Math.max(0.5, bevel.depth * (0.16 + softnessNorm * 0.72)));

  const hiAlpha = hasBevel
    ? Math.min(0.84, (0.2 + strengthNorm * 0.42 + specularNorm * 0.22) * intensityNorm)
    : 0;
  const shAlpha = hasBevel
    ? Math.min(
        0.72,
        (0.18 + strengthNorm * 0.44) * intensityNorm * (1.12 - ambientNorm * 0.48),
      )
    : 0;

  const specularOpacity = round3d(
    Math.min(0.82, specularNorm * intensityNorm * (bevel.style === 'glass-rim' ? 0.92 : 0.68)),
  );
  const diffuseOpacity = round3d(Math.min(0.45, intensityNorm * strengthNorm * 0.38));

  const outerShadow =
    hasBevel && (bevel.style === 'outer' || bevel.style === 'pillow' || bevel.style === 'glass-rim')
      ? {
          dx: round3d(
            vec.outerShadowOffsetX *
              Math.max(1, offsetMag * (bevel.style === 'outer' ? 1.1 : bevel.style === 'pillow' ? 0.65 : 0.85)),
          ),
          dy: round3d(
            vec.outerShadowOffsetY *
              Math.max(1, offsetMag * (bevel.style === 'outer' ? 1.1 : bevel.style === 'pillow' ? 0.65 : 0.85)),
          ),
          blurStdDev: round3d(
            Math.max(1.2, bevelBlurStdDev * (bevel.style === 'outer' ? 1.2 : 1.35)),
          ),
          colorRgba: toAlphaRgba(
            lighting.shadowColor,
            shAlpha * (bevel.style === 'outer' ? 0.78 : bevel.style === 'pillow' ? 0.52 : 0.36),
            'shadow',
          ),
        }
      : null;

  const outerHighlight =
    hasBevel && bevel.style === 'pillow'
      ? {
          dx: round3d(-vec.outerShadowOffsetX * Math.max(1, offsetMag * 0.55)),
          dy: round3d(-vec.outerShadowOffsetY * Math.max(1, offsetMag * 0.55)),
          blurStdDev: round3d(Math.max(1, bevelBlurStdDev * 0.9)),
          colorRgba: toAlphaRgba(lighting.lightColor, hiAlpha * 0.46, 'light'),
        }
      : null;

  const extrusionGeom = isSurface3DExtrusionActive(cfg)
    ? computeExtrusionGeometry(cfg, options?.baseFillColor, options?.maxExtrusionSteps ?? 24)
    : null;
  const extrusion =
    extrusionGeom && extrusionGeom.active
      ? {
          steps: extrusionGeom.steps,
          castShadow: extrusionGeom.castShadow,
        }
      : null;

  return {
    active: true,
    bevelStyle: bevel.style,
    azimuth: vec.azimuth,
    elevation: vec.elevation,
    blurStdDev,
    surfaceScale,
    diffuseConstant,
    specularConstant,
    specularExponent,
    lightColor: toSvgLightingHex(lighting.lightColor, 'light'),
    shadowColor: toSvgLightingHex(lighting.shadowColor, 'shadow'),
    highlightColorRgba: toAlphaRgba(lighting.lightColor, hiAlpha, 'light'),
    shadowColorRgba: toAlphaRgba(lighting.shadowColor, shAlpha, 'shadow'),
    specularOpacity,
    diffuseOpacity,
    bevelHighlightDx,
    bevelHighlightDy,
    bevelShadowDx,
    bevelShadowDy,
    bevelBlurStdDev,
    outerShadow,
    outerHighlight,
    extrusion,
  };
}

/**
 * Computes conservative outward bleed margins (in px) for a node's 3D SVG filter
 * so outer bevel shadows and 3D extrusion layers never clip against the filter region.
 */
export function computeSurface3DFilterBleed(surface3d: NodeSurface3D | undefined): number {
  const params = computeSurface3DSvgFilterParams(surface3d);
  if (!params.active) return 0;
  let bleed = Math.ceil(params.blurStdDev * 3) + 12;
  if (params.outerShadow) {
    const reach =
      Math.max(Math.abs(params.outerShadow.dx), Math.abs(params.outerShadow.dy)) +
      Math.ceil(params.outerShadow.blurStdDev * 3.5);
    bleed = Math.max(bleed, reach);
  }
  if (params.outerHighlight) {
    const reach =
      Math.max(Math.abs(params.outerHighlight.dx), Math.abs(params.outerHighlight.dy)) +
      Math.ceil(params.outerHighlight.blurStdDev * 3.5);
    bleed = Math.max(bleed, reach);
  }
  if (params.extrusion) {
    const lastStep = params.extrusion.steps[params.extrusion.steps.length - 1];
    if (lastStep) {
      bleed = Math.max(bleed, Math.ceil(Math.max(Math.abs(lastStep.dx), Math.abs(lastStep.dy))) + 10);
    }
    if (params.extrusion.castShadow) {
      const cast = params.extrusion.castShadow;
      const castReach =
        Math.max(Math.abs(cast.dx), Math.abs(cast.dy)) + Math.ceil(cast.blurStdDev * 3.5);
      bleed = Math.max(bleed, castReach);
    }
  }
  return bleed;
}

/**
 * Emits a deterministic, valid SVG `<filter>` XML string using `feGaussianBlur`
 * on `SourceAlpha` -> `feSpecularLighting` / `feDiffuseLighting` with
 * `<feDistantLight>` -> `feComposite operator="in" in2="SourceAlpha"` so surface
 * lighting is strictly masked to the shape alpha and NEVER bleeds outside,
 * plus optional physical 3D extrusion layers composited strictly behind the lit face.
 */
export function emitSurface3DSvgFilterMarkup(
  surface3d: NodeSurface3D | undefined,
  filterId: string,
  region?: Surface3DSvgFilterRegion,
  asJsx = false,
  options?: ComputeSurface3DSvgFilterOptions,
): string | null {
  const p = computeSurface3DSvgFilterParams(surface3d, options);
  if (!p.active) return null;

  const idAttr = escapeXmlAttr(filterId);
  const colorInterpAttr = asJsx
    ? 'colorInterpolationFilters="sRGB"'
    : 'color-interpolation-filters="sRGB"';
  const lightingColorAttr = (hex: string) =>
    asJsx
      ? `lightingColor="${escapeXmlAttr(hex)}"`
      : `lighting-color="${escapeXmlAttr(hex)}"`;
  const floodColorAttr = (col: string) =>
    asJsx
      ? `floodColor="${escapeXmlAttr(col)}"`
      : `flood-color="${escapeXmlAttr(col)}"`;

  const defaultRegion = p.extrusion
    ? 'x="-50%" y="-50%" width="200%" height="200%"'
    : 'x="-35%" y="-35%" width="170%" height="170%"';
  const regionAttrs = region
    ? `filterUnits="userSpaceOnUse" x="${round3d(region.x)}" y="${round3d(region.y)}" width="${round3d(region.width)}" height="${round3d(region.height)}"`
    : defaultRegion;

  const primitives: string[] = [];

  // 1. Soft height-map from SourceAlpha
  primitives.push(
    `<feGaussianBlur in="SourceAlpha" stdDeviation="${p.blurStdDev}" result="s3d_blur" />`,
  );

  // 2. Diffuse surface lighting strictly clipped to SourceAlpha with controlled opacity
  primitives.push(
    `<feDiffuseLighting in="s3d_blur" surfaceScale="${p.surfaceScale}" diffuseConstant="${p.diffuseConstant}" ${lightingColorAttr(p.lightColor)} result="s3d_diff"><feDistantLight azimuth="${p.azimuth}" elevation="${p.elevation}" /></feDiffuseLighting>`,
    `<feComposite in="s3d_diff" in2="SourceAlpha" operator="in" result="s3d_diff_masked" />`,
    `<feComponentTransfer in="s3d_diff_masked" result="s3d_diff_soft"><feFuncA type="linear" slope="${p.diffuseOpacity}" /></feComponentTransfer>`,
  );

  // 3. Specular surface highlight strictly clipped to SourceAlpha
  primitives.push(
    `<feSpecularLighting in="s3d_blur" surfaceScale="${p.surfaceScale}" specularConstant="${p.specularConstant}" specularExponent="${p.specularExponent}" ${lightingColorAttr(p.lightColor)} result="s3d_spec"><feDistantLight azimuth="${p.azimuth}" elevation="${p.elevation}" /></feSpecularLighting>`,
    `<feComposite in="s3d_spec" in2="SourceAlpha" operator="in" result="s3d_spec_masked" />`,
    `<feComponentTransfer in="s3d_spec_masked" result="s3d_spec_soft"><feFuncA type="linear" slope="${p.specularOpacity}" /></feComponentTransfer>`,
  );

  // 4. Directional inner bevel highlight & inner shadow strictly clipped to SourceAlpha
  primitives.push(
    `<feGaussianBlur in="SourceAlpha" stdDeviation="${p.bevelBlurStdDev}" result="s3d_bev_blur" />`,
    `<feOffset in="s3d_bev_blur" dx="${p.bevelHighlightDx}" dy="${p.bevelHighlightDy}" result="s3d_hi_off" />`,
    `<feComposite in="SourceAlpha" in2="s3d_hi_off" operator="out" result="s3d_hi_edge" />`,
    `<feFlood ${floodColorAttr(p.highlightColorRgba)} result="s3d_hi_flood" />`,
    `<feComposite in="s3d_hi_flood" in2="s3d_hi_edge" operator="in" result="s3d_hi_layer" />`,
    `<feOffset in="s3d_bev_blur" dx="${p.bevelShadowDx}" dy="${p.bevelShadowDy}" result="s3d_sh_off" />`,
    `<feComposite in="SourceAlpha" in2="s3d_sh_off" operator="out" result="s3d_sh_edge" />`,
    `<feFlood ${floodColorAttr(p.shadowColorRgba)} result="s3d_sh_flood" />`,
    `<feComposite in="s3d_sh_flood" in2="s3d_sh_edge" operator="in" result="s3d_sh_layer" />`,
  );

  // 5. Blend directional diffuse light subtly over SourceGraphic (preserving base color), masked to SourceAlpha
  primitives.push(
    `<feBlend in="s3d_diff_soft" in2="SourceGraphic" mode="soft-light" result="s3d_lit_raw" />`,
    `<feComposite in="s3d_lit_raw" in2="SourceAlpha" operator="in" result="s3d_lit_masked" />`,
    `<feMerge result="s3d_surface_raw"><feMergeNode in="s3d_lit_masked" /><feMergeNode in="s3d_sh_layer" /><feMergeNode in="s3d_hi_layer" /><feMergeNode in="s3d_spec_soft" /></feMerge>`,
    `<feComposite in="s3d_surface_raw" in2="SourceAlpha" operator="in" result="s3d_surface_final" />`,
  );

  // 6. Optional grounded cast shadow, outer bevel shadows, and stepped 3D extrusion
  // placed strictly BEHIND the masked front surface (back-to-front in SVG feMerge order).
  const finalMergeNodes: string[] = [];

  if (p.extrusion?.castShadow) {
    const cast = p.extrusion.castShadow;
    primitives.push(
      `<feGaussianBlur in="SourceAlpha" stdDeviation="${cast.blurStdDev}" result="s3d_ext_cast_blur" />`,
      `<feOffset in="s3d_ext_cast_blur" dx="${cast.dx}" dy="${cast.dy}" result="s3d_ext_cast_off" />`,
      `<feFlood ${floodColorAttr(cast.colorRgba)} result="s3d_ext_cast_flood" />`,
      `<feComposite in="s3d_ext_cast_flood" in2="s3d_ext_cast_off" operator="in" result="s3d_ext_cast_layer" />`,
    );
    finalMergeNodes.push('<feMergeNode in="s3d_ext_cast_layer" />');
  }

  if (p.outerHighlight) {
    primitives.push(
      `<feGaussianBlur in="SourceAlpha" stdDeviation="${p.outerHighlight.blurStdDev}" result="s3d_ohi_blur" />`,
      `<feOffset in="s3d_ohi_blur" dx="${p.outerHighlight.dx}" dy="${p.outerHighlight.dy}" result="s3d_ohi_off" />`,
      `<feFlood ${floodColorAttr(p.outerHighlight.colorRgba)} result="s3d_ohi_flood" />`,
      `<feComposite in="s3d_ohi_flood" in2="s3d_ohi_off" operator="in" result="s3d_ohi_layer" />`,
    );
    finalMergeNodes.push('<feMergeNode in="s3d_ohi_layer" />');
  }

  if (p.outerShadow) {
    primitives.push(
      `<feGaussianBlur in="SourceAlpha" stdDeviation="${p.outerShadow.blurStdDev}" result="s3d_osh_blur" />`,
      `<feOffset in="s3d_osh_blur" dx="${p.outerShadow.dx}" dy="${p.outerShadow.dy}" result="s3d_osh_off" />`,
      `<feFlood ${floodColorAttr(p.outerShadow.colorRgba)} result="s3d_osh_flood" />`,
      `<feComposite in="s3d_osh_flood" in2="s3d_osh_off" operator="in" result="s3d_osh_layer" />`,
    );
    finalMergeNodes.push('<feMergeNode in="s3d_osh_layer" />');
  }

  if (p.extrusion) {
    // Emit far-to-near so nearer extrusion slices paint cleanly over farther slices.
    for (let idx = p.extrusion.steps.length - 1; idx >= 0; idx -= 1) {
      const step = p.extrusion.steps[idx];
      const tag = `s3d_ext_${idx}`;
      primitives.push(
        `<feOffset in="SourceAlpha" dx="${step.dx}" dy="${step.dy}" result="${tag}_off" />`,
        `<feFlood ${floodColorAttr(step.color)} result="${tag}_flood" />`,
        `<feComposite in="${tag}_flood" in2="${tag}_off" operator="in" result="${tag}_layer" />`,
      );
      finalMergeNodes.push(`<feMergeNode in="${tag}_layer" />`);
    }
  }

  if (finalMergeNodes.length > 0) {
    finalMergeNodes.push('<feMergeNode in="s3d_surface_final" />');
    primitives.push(`<feMerge>${finalMergeNodes.join('')}</feMerge>`);
  }

  return `<filter id="${idAttr}" ${regionAttrs} ${colorInterpAttr}>${primitives.join('')}</filter>`;
}

/**
 * Emits a hidden shared `<svg>` `<defs>` block containing deterministic 3D SVG
 * filters for nodes that require SVG filter rendering in HTML/CSS or React export
 * (`path`, `image`, `text`, or morph-rendered shapes). Returns `[]` when no nodes
 * need it so existing projects have zero output diff.
 */
export function buildSurface3DSvgFilterDefsLines(
  nodes: readonly DesignNode[],
  prefix: string,
  asJsx: boolean,
  indent: string,
  options?: { readonly morphNodeIds?: ReadonlySet<string>; readonly idPrefix?: string },
): string[] {
  const filterDefs: string[] = [];
  const emittedIds = new Set<string>();

  for (const node of nodes) {
    if (node.onCanvas === false) continue;
    const emittedId = options?.idPrefix ? `${options.idPrefix}${node.id}` : node.id;
    const isMorphRenderedAsSvg =
      (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') &&
      Boolean(options?.morphNodeIds?.has(emittedId));
    if (!nodeNeedsExportSvgSurface3DFilter(node, { isMorphRenderedAsSvg })) continue;

    const filterId = buildSurface3DFilterId(prefix, node.id);
    if (emittedIds.has(filterId)) continue;
    emittedIds.add(filterId);

    const baseFillColor = resolveNodeSolidFillColor(node);
    const markup = emitSurface3DSvgFilterMarkup(node.surface3d, filterId, undefined, asJsx, {
      baseFillColor,
    });
    if (markup) {
      filterDefs.push(`${indent}    ${markup}`);
    }
  }

  if (filterDefs.length === 0) return [];

  if (asJsx) {
    return [
      `${indent}<svg aria-hidden="true" focusable="false" style={{ position: "absolute", width: 0, height: 0, overflow: "hidden", pointerEvents: "none" }}>`,
      `${indent}  <defs>`,
      ...filterDefs,
      `${indent}  </defs>`,
      `${indent}</svg>`,
    ];
  }

  return [
    `${indent}<svg aria-hidden="true" focusable="false" style="position:absolute;width:0;height:0;overflow:hidden;pointer-events:none">`,
    `${indent}  <defs>`,
    ...filterDefs,
    `${indent}  </defs>`,
    `${indent}</svg>`,
  ];
}
