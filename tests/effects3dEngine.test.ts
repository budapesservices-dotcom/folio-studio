import { describe, expect, it } from 'vitest';
import {
  createFrameNode,
  createInitialProject,
  createRectNode,
  createTextNode,
  createTriangleNode,
} from '../src/core/document/factory';
import { isNodeSurface3D, validateProject } from '../src/core/document/validation';
import { hasExtendedNodeChange } from '../src/core/document/nodeChanges';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  FrameNode,
  GroupNode,
  ImageNode,
  NodeSurface3D,
  PathNode,
  RectNode,
  TextNode,
} from '../src/core/document/types';
import {
  SURFACE_3D_BEVEL_STYLES,
  SURFACE_3D_LIMITS,
  SURFACE_3D_PRESETS,
  buildFolioInteractive3DHookSource,
  buildInteractive3DTiltScriptLines,
  buildSurface3DFilterId,
  buildSurface3DInteractiveActiveRule,
  buildSurface3DInteractiveMarkupAttrs,
  buildSurface3DSpecularOverlayRule,
  clampSurface3D,
  clampSurface3DInteractive,
  composeBoxShadow,
  composeTextShadow,
  composeTransformWith3D,
  computeAutoShadedExtrusionColor,
  computeCanvasTiltTransformProps,
  computeExtrusionGeometry,
  computeLightingVector,
  computeSurface3DFilterBleed,
  computeSurface3DSvgFilterParams,
  createSurface3DFromPreset,
  emitSurface3DCss,
  emitSurface3DSvgFilterMarkup,
  emitSurface3DTransformFragment,
  hasAnyInteractive3DNode,
  hasSurface3DSvgFilterEffects,
  isInvertedReliefStyle,
  isSurface3DActive,
  isSurface3DExtrusionActive,
  isSurface3DInteractiveActive,
  isSurface3DTiltActive,
  mergeSurface3DBoxShadowIntoDeclarations,
  mergeSurface3DTransformIntoDeclarations,
  nodeNeedsExportSvgSurface3DFilter,
  resolveNodeSolidFillColor,
  shouldUseCssSurface3D,
} from '../src/engines/effects3d';
import { compilePageAnimationsCss } from '../src/engines/animation/codegen';
import { needsClipHostWrapper } from '../src/engines/codegen/clipMaskCompiler';
import { buildLivePreviewHtml, compilePageHtmlCss, getNodeBorderInset } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import {
  buildCompositeGroupRenderPlan,
  computeSurface3DNodeFilterBounds,
  stripInheritedClipIds,
} from '../src/engines/canvas/groupSurface3d';
import { isVisualStyleOnlyNodeChange, nodeHasStyleDefs } from '../src/engines/canvas/sceneDiff';
import { getAncestorGroupSvgTransforms } from '../src/engines/canvas/transformUtils';

import groupSurface3dSource from '../src/engines/canvas/groupSurface3d.ts?raw';

import typesSource from '../src/engines/effects3d/types.ts?raw';
import bevelReliefMathSource from '../src/engines/effects3d/bevelReliefMath.ts?raw';
import presetsSource from '../src/engines/effects3d/presets.ts?raw';
import lightingMathSource from '../src/engines/effects3d/lightingMath.ts?raw';
import extrusionMathSource from '../src/engines/effects3d/extrusionMath.ts?raw';
import transform3dEmitterSource from '../src/engines/effects3d/transform3dEmitter.ts?raw';
import interactive3dCodegenSource from '../src/engines/effects3d/interactive3dCodegen.ts?raw';
import cssEmitterSource from '../src/engines/effects3d/css3dEmitter.ts?raw';
import svgEmitterSource from '../src/engines/effects3d/svgFilter3dEmitter.ts?raw';
import dialUiSource from '../src/app/inspector/effects3d/LightDirectionDial.tsx?raw';
import sectionUiSource from '../src/app/inspector/effects3d/Surface3DSection.tsx?raw';
import tiltExtrusionUiSource from '../src/app/inspector/effects3d/TiltExtrusionControls.tsx?raw';
import interactiveUiSource from '../src/app/inspector/effects3d/Interactive3DControls.tsx?raw';

describe('Wave A — 3D & Lighting Pure Engine (src/engines/effects3d)', () => {
  it('computes unit 3D light vectors accurately across all 4 quadrants and clamps angles safely', () => {
    const cases: Array<{ az: number; el: number; expectLxSign: number; expectLySign: number }> = [
      { az: 0, el: 45, expectLxSign: 1, expectLySign: 0 },
      { az: 90, el: 45, expectLxSign: 0, expectLySign: 1 },
      { az: 180, el: 45, expectLxSign: -1, expectLySign: 0 },
      { az: 270, el: 45, expectLxSign: 0, expectLySign: -1 },
      { az: 225, el: 50, expectLxSign: -1, expectLySign: -1 },
    ];

    for (const c of cases) {
      const vec = computeLightingVector(c.az, c.el);
      const lenSq = vec.lx * vec.lx + vec.ly * vec.ly + vec.lz * vec.lz;
      expect(lenSq).toBeCloseTo(1, 3);
      expect(vec.lz).toBeGreaterThan(0);

      if (c.expectLxSign > 0) expect(vec.lx).toBeGreaterThan(0.5);
      if (c.expectLxSign < 0) expect(vec.lx).toBeLessThan(-0.4);
      if (c.expectLxSign === 0) expect(Math.abs(vec.lx)).toBeLessThan(1e-3);

      if (c.expectLySign > 0) expect(vec.ly).toBeGreaterThan(0.5);
      if (c.expectLySign < 0) expect(vec.ly).toBeLessThan(-0.4);
      if (c.expectLySign === 0) expect(Math.abs(vec.ly)).toBeLessThan(1e-3);

      // Outer shadow always casts away from light source
      const signZeroSafe = (n: number) => (Math.abs(n) < 1e-6 ? 0 : Math.sign(n));
      expect(signZeroSafe(vec.outerShadowOffsetX)).toBe(signZeroSafe(-vec.lx));
      expect(signZeroSafe(vec.outerShadowOffsetY)).toBe(signZeroSafe(-vec.ly));
    }

    // Azimuth wrap-around & elevation clamping
    const wrappedNeg = computeLightingVector(-45, 2);
    expect(wrappedNeg.azimuth).toBe(315);
    expect(wrappedNeg.elevation).toBe(SURFACE_3D_LIMITS.elevationMin);

    const wrappedHigh = computeLightingVector(405, 130);
    expect(wrappedHigh.azimuth).toBe(45);
    expect(wrappedHigh.elevation).toBe(SURFACE_3D_LIMITS.elevationMax);

    const nanSafe = computeLightingVector(Number.NaN, Number.POSITIVE_INFINITY);
    expect(Number.isFinite(nanSafe.lx)).toBe(true);
    expect(Number.isFinite(nanSafe.ly)).toBe(true);
    expect(Number.isFinite(nanSafe.lz)).toBe(true);
    expect(nanSafe.elevation).toBeGreaterThanOrEqual(SURFACE_3D_LIMITS.elevationMin);
    expect(nanSafe.elevation).toBeLessThanOrEqual(SURFACE_3D_LIMITS.elevationMax);
  });

  it('produces valid, non-NaN CSS and SVG filter output for all 13 modern presets', () => {
    expect(SURFACE_3D_PRESETS.map((p) => p.id)).toEqual([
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

    for (const preset of SURFACE_3D_PRESETS) {
      const cfg = createSurface3DFromPreset(preset.id, true);
      expect(isSurface3DActive(cfg)).toBe(true);
      expect(isNodeSurface3D(cfg)).toBe(true);

      const css = emitSurface3DCss(cfg);
      expect(css.active).toBe(true);
      expect(css.boxShadowLayers.length).toBeGreaterThanOrEqual(2);
      for (const layer of css.boxShadowLayers) {
        expect(layer).not.toContain('NaN');
        expect(layer).not.toContain('undefined');
      }
      if (css.specularOverlayGradient) {
        expect(css.specularOverlayGradient).toContain('linear-gradient(');
        expect(css.specularOverlayGradient).not.toContain('NaN');
      }

      const filterId = buildSurface3DFilterId('page-1', `node-${preset.id}`);
      const svgXml = emitSurface3DSvgFilterMarkup(cfg, filterId, undefined, false);
      expect(svgXml).toBeTruthy();
      expect(svgXml!).not.toContain('NaN');
      expect(svgXml!).toContain(`<filter id="${filterId}"`);
      expect(svgXml!).toContain('<feDistantLight ');
      expect(svgXml!).toContain(`azimuth="${cfg.lighting.azimuth}"`);
      expect(svgXml!).toContain(`elevation="${cfg.lighting.elevation}"`);
      expect(svgXml!).toContain('in2="SourceAlpha" operator="in"');
    }
  });

  it('composes box-shadow alongside existing shadows without clobbering and guards ::after overlays', () => {
    const clay = createSurface3DFromPreset('soft-clay', true);
    const css = emitSurface3DCss(clay);
    const existingShadow = '0px 12px 28px rgba(0, 0, 0, 0.25)';

    const composed = composeBoxShadow(existingShadow, css.boxShadowLayers);
    expect(composed).toContain(existingShadow);
    expect(composed).toContain(css.boxShadowLayers[0]);

    const decls = ['position: absolute;', `box-shadow: ${existingShadow};`, 'border-radius: 16px;'];
    mergeSurface3DBoxShadowIntoDeclarations(decls, css.boxShadowLayers);
    const shadowDecl = decls.find((d) => d.startsWith('box-shadow:'));
    expect(shadowDecl).toBeTruthy();
    expect(shadowDecl!).toContain(existingShadow);
    expect(shadowDecl!).toContain(css.boxShadowLayers[0]);

    const rectOverlay = buildSurface3DSpecularOverlayRule('.folio-card', clay, 'rect');
    expect(rectOverlay?.selector).toBe('.folio-card::after');
    expect(rectOverlay?.declarations).toContain('pointer-events: none;');
    expect(rectOverlay?.declarations).toContain('border-radius: inherit;');

    // Void image elements and SVG vector/text elements must not emit ::after box overlays
    expect(buildSurface3DSpecularOverlayRule('.folio-img', clay, 'image')).toBeNull();
    expect(buildSurface3DSpecularOverlayRule('.folio-path', clay, 'path')).toBeNull();
    expect(buildSurface3DSpecularOverlayRule('.folio-text', clay, 'text')).toBeNull();
    expect(buildSurface3DSpecularOverlayRule('.folio-card', { ...clay, enabled: false }, 'rect')).toBeNull();
  });

  it('validates surface3d schema strictly and updates Canvas sceneDiff and change detection', () => {
    const valid = createSurface3DFromPreset('glass-rim', true);
    expect(isNodeSurface3D(valid)).toBe(true);
    expect(isNodeSurface3D({ ...valid, bevel: { ...valid.bevel, style: 'invalid' as 'inner' } })).toBe(false);
    expect(isNodeSurface3D({ ...valid, lighting: { ...valid.lighting, azimuth: Number.NaN } })).toBe(false);
    expect(isNodeSurface3D(null)).toBe(false);

    const clamped = clampSurface3D({
      enabled: true,
      preset: 'custom',
      lighting: {
        azimuth: 765,
        elevation: 999,
        intensity: 150,
        specular: -20,
        ambient: 40,
        lightColor: 'not-a-color',
        shadowColor: '#000',
      },
      bevel: {
        style: 'outer',
        depth: 120,
        softness: -10,
        strength: 200,
      },
    });
    expect(clamped.lighting.azimuth).toBe(45);
    expect(clamped.lighting.elevation).toBe(SURFACE_3D_LIMITS.elevationMax);
    expect(clamped.lighting.intensity).toBe(100);
    expect(clamped.lighting.specular).toBe(0);
    expect(clamped.lighting.lightColor).toBe('#FFFFFF');
    expect(clamped.bevel.depth).toBe(SURFACE_3D_LIMITS.depthMax);
    expect(clamped.bevel.softness).toBe(0);
    expect(clamped.bevel.strength).toBe(100);

    const baseRect = createRectNode(0);
    const litRect: RectNode = { ...baseRect, surface3d: valid };
    expect(nodeHasStyleDefs(baseRect)).toBe(false);
    expect(nodeHasStyleDefs(litRect)).toBe(true);
    expect(isVisualStyleOnlyNodeChange(baseRect, litRect)).toBe(true);
    expect(hasExtendedNodeChange(baseRect, litRect)).toBe(true);
  });

  it('compiles HTML/CSS and React cleanly with zero output diff when surface3d is omitted or disabled', () => {
    const projectBase = createInitialProject('3D Lighting Test');
    const pageBase = projectBase.pages[0];
    const baseline = compilePageHtmlCss(projectBase, pageBase);

    // Disabled surface3d must produce 100% byte-for-byte identical HTML and CSS
    const disabledSurface: NodeSurface3D = createSurface3DFromPreset('tactile-button', false);
    const projectDisabled = {
      ...projectBase,
      pages: projectBase.pages.map((p, idx) =>
        idx === 0
          ? {
              ...p,
              document: {
                ...p.document,
                nodes: p.document.nodes.map((n, nodeIdx) =>
                  nodeIdx === 0 ? { ...n, surface3d: disabledSurface } : n,
                ),
              },
            }
          : p,
      ),
    };
    expect(validateProject(projectDisabled).ok).toBe(true);
    const disabledResult = compilePageHtmlCss(projectDisabled, projectDisabled.pages[0]);
    expect(disabledResult.htmlFile.content).toBe(baseline.htmlFile.content);
    expect(disabledResult.cssFile.content).toBe(baseline.cssFile.content);

    // Active surface3d on rect (with existing drop-shadow) + path + text
    const rectWithShadow: RectNode = {
      ...createRectNode(0),
      id: 'lit-card',
      name: 'Lit Card',
      effects: [{ id: 'fx-1', type: 'drop-shadow', x: 0, y: 10, blur: 20, spread: 0, color: 'rgba(0,0,0,0.2)', visible: true }],
      surface3d: createSurface3DFromPreset('tactile-button', true),
    };
    const pathNode: PathNode = {
      ...createTriangleNode(120, 120, 160, 140),
      id: 'lit-vector',
      name: 'Lit Vector',
      surface3d: createSurface3DFromPreset('hard-emboss', true),
    };
    const textNode: TextNode = {
      ...createTextNode(2),
      id: 'lit-heading',
      name: 'Lit Heading',
      surface3d: createSurface3DFromPreset('glass-rim', true),
    };

    const activeProject = {
      ...projectBase,
      pages: [
        {
          ...pageBase,
          document: {
            ...pageBase.document,
            nodes: [rectWithShadow, pathNode, textNode],
          },
        },
      ],
    };
    expect(validateProject(activeProject).ok).toBe(true);

    const compiled = compilePageHtmlCss(activeProject, activeProject.pages[0]);
    // Rect uses CSS box-shadow composed with existing drop-shadow + ::after specular overlay
    expect(compiled.cssFile.content).toContain('0px 10px 20px rgba(0,0,0,0.2)');
    expect(compiled.cssFile.content).toContain('inset ');
    expect(compiled.cssFile.content).toContain('::after {');
    expect(compiled.cssFile.content).toContain('linear-gradient(');

    // Path & Text use SVG <filter> defs + CSS filter: url(#...)
    const pathFilterId = buildSurface3DFilterId('index', 'lit-vector');
    const textFilterId = buildSurface3DFilterId('index', 'lit-heading');
    expect(compiled.htmlFile.content).toContain(`id="${pathFilterId}"`);
    expect(compiled.htmlFile.content).toContain(`id="${textFilterId}"`);
    expect(compiled.htmlFile.content).toContain('<feDistantLight ');
    expect(compiled.cssFile.content).toContain(`filter: url(#${pathFilterId});`);
    expect(compiled.cssFile.content).toContain(`filter: url(#${textFilterId});`);

    // React compiler also emits valid JSX filter defs (camelCase SVG attributes)
    const reactFiles = compileReactProjectFiles(activeProject);
    const pageTsx = reactFiles.find((f) => f.path.endsWith('.tsx') && f.content.includes(pathFilterId));
    expect(pageTsx).toBeTruthy();
    expect(pageTsx!.content).toContain('colorInterpolationFilters="sRGB"');
    expect(pageTsx!.content).toContain('lightingColor=');
  });

  it('enforces framework-independent engine purity and Zero-Typing UI standards', () => {
    const engineFiles = [
      { name: 'types.ts', src: typesSource },
      { name: 'bevelReliefMath.ts', src: bevelReliefMathSource },
      { name: 'presets.ts', src: presetsSource },
      { name: 'lightingMath.ts', src: lightingMathSource },
      { name: 'extrusionMath.ts', src: extrusionMathSource },
      { name: 'transform3dEmitter.ts', src: transform3dEmitterSource },
      { name: 'css3dEmitter.ts', src: cssEmitterSource },
      { name: 'svgFilter3dEmitter.ts', src: svgEmitterSource },
    ];
    for (const file of engineFiles) {
      expect(file.src, `${file.name} must not import preact/react`).not.toMatch(/from ['"](?:preact|react)/);
      expect(file.src, `${file.name} must not reference window/document`).not.toMatch(/\b(?:window|document)\./);
    }
    const interactiveImportHeader = interactive3dCodegenSource.split(/\nexport\b/)[0] ?? '';
    expect(interactiveImportHeader, 'interactive3dCodegen.ts must not import preact/react').not.toMatch(
      /from ['"](?:preact|react)/,
    );

    for (const ui of [
      { name: 'LightDirectionDial.tsx', src: dialUiSource },
      { name: 'Surface3DSection.tsx', src: sectionUiSource },
      { name: 'TiltExtrusionControls.tsx', src: tiltExtrusionUiSource },
      { name: 'Interactive3DControls.tsx', src: interactiveUiSource },
    ]) {
      expect(ui.src, `${ui.name} must not use type="number"`).not.toMatch(/type=["']number["']/);
      expect(ui.src, `${ui.name} must not use <textarea`).not.toMatch(/<textarea\b/);
    }

    for (const src of [sectionUiSource, tiltExtrusionUiSource, interactiveUiSource]) {
      const rangeInputs = src.match(/<input(?![^>]*type="color")[\s\S]*?type="range"[\s\S]*?\/>/g) ?? [];
      expect(rangeInputs.length).toBeGreaterThanOrEqual(4);
      for (const tag of rangeInputs) {
        expect(tag).toContain('onInput=');
        expect(tag).not.toContain('onChange=');
      }
    }
  });
});

describe('Wave B — 3D Tilt/Perspective, 3D Extrusion & Wave A Self-Audit', () => {
  it('routes image nodes to the SVG filter path so specular sheen renders on replaced <img> elements', () => {
    expect(shouldUseCssSurface3D('image')).toBe(false);
    expect(shouldUseCssSurface3D('rect')).toBe(true);
    expect(shouldUseCssSurface3D('frame')).toBe(true);
    expect(shouldUseCssSurface3D('ellipse')).toBe(true);

    const project = createInitialProject('Image 3D Audit');
    const imgNode: ImageNode = {
      id: 'lit-photo',
      type: 'image',
      name: 'Lit Photo',
      x: 120,
      y: 120,
      width: 240,
      height: 160,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      assetId: 'asset-hero',
      alt: 'Hero',
      style: {
        fit: 'cover',
        radius: 16,
      },
      surface3d: createSurface3DFromPreset('glass-rim', true),
    };
    expect(nodeNeedsExportSvgSurface3DFilter(imgNode)).toBe(true);

    const auditedProject = {
      ...project,
      pages: [
        {
          ...project.pages[0],
          document: {
            ...project.pages[0].document,
            nodes: [imgNode],
          },
        },
      ],
    };
    expect(validateProject(auditedProject).ok).toBe(true);

    const htmlCompiled = compilePageHtmlCss(auditedProject, auditedProject.pages[0]);
    const imgFilterId = buildSurface3DFilterId('index', 'lit-photo');
    expect(htmlCompiled.htmlFile.content).toContain(`id="${imgFilterId}"`);
    expect(htmlCompiled.cssFile.content).toContain(`filter: url(#${imgFilterId});`);
    expect(htmlCompiled.cssFile.content).not.toContain('.f-lit-photo--photo::after');

    const reactFiles = compileReactProjectFiles(auditedProject);
    const pageTsx = reactFiles.find((f) => f.path.endsWith('.tsx') && f.content.includes(imgFilterId));
    expect(pageTsx).toBeTruthy();
  });

  it('computes deterministic extrusion geometry, depth clamping, and auto-shade colors across fill types', () => {
    const iso = createSurface3DFromPreset('isometric-card', true);
    expect(isSurface3DExtrusionActive(iso)).toBe(true);

    // Direction away from top-left light (azimuth 225 -> vector points bottom-right: +x, +y)
    const lightOnly: NodeSurface3D = {
      ...iso,
      tilt: { enabled: false, perspective: 900, rotateX: 0, rotateY: 0 },
      extrusion: { enabled: true, depth: 12, color: '#334155', autoShade: true, shadeStrength: 60 },
    };
    const geom = computeExtrusionGeometry(lightOnly, '#6366F1');
    expect(geom.active).toBe(true);
    expect(geom.ex).toBeGreaterThan(0.5);
    expect(geom.ey).toBeGreaterThan(0.5);
    expect(geom.steps.length).toBe(12);
    expect(geom.steps[geom.steps.length - 1].dx).toBeCloseTo(geom.ex * 12, 1);
    expect(geom.castShadow).not.toBeNull();

    // Depth clamping (0..48)
    const extreme = clampSurface3D({
      ...lightOnly,
      extrusion: { enabled: true, depth: 999, color: 'javascript:alert(1)', autoShade: true, shadeStrength: 200 },
    });
    expect(extreme.extrusion?.depth).toBe(SURFACE_3D_LIMITS.extrusionDepthMax);
    expect(extreme.extrusion?.shadeStrength).toBe(100);
    expect(extreme.extrusion?.color).toBe('#334155');

    // Auto-shade darkens light fills, lifts very dark fills, and falls back cleanly when fill is undefined/gradient
    const lightShaded = computeAutoShadedExtrusionColor('#E2E8F0', lightOnly.lighting, 60, true, '#334155');
    expect(lightShaded.nearHex).not.toBe('#e2e8f0');
    expect(lightShaded.farHex).not.toBe(lightShaded.nearHex);

    const darkShaded = computeAutoShadedExtrusionColor('#0A0E17', lightOnly.lighting, 60, true, '#334155');
    expect(darkShaded.nearHex).not.toBe('#0a0e17');

    const fallbackShaded = computeAutoShadedExtrusionColor(undefined, lightOnly.lighting, 60, true, '#475569');
    expect(fallbackShaded.nearHex).toMatch(/^#[0-9a-f]{6}$/);

    const customShaded = computeAutoShadedExtrusionColor('#E2E8F0', lightOnly.lighting, 50, false, '#FF5500');
    expect(customShaded.nearHex).toBe('#ff5500');

    // Solid fill extraction returns undefined for gradient fills
    const gradRect: RectNode = {
      ...createRectNode(0),
      style: {
        ...createRectNode(0).style,
        fills: [
          {
            id: 'grad-1',
            type: 'linear-gradient',
            angle: 135,
            stops: [
              { offset: 0, color: '#6366F1' },
              { offset: 1, color: '#EC4899' },
            ],
            visible: true,
          },
        ],
      },
    };
    expect(resolveNodeSolidFillColor(gradRect)).toBeUndefined();
    expect(resolveNodeSolidFillColor(createRectNode(0))).toBeTruthy();

    // Filter bleed expands when extrusion is active
    const baseBleed = computeSurface3DFilterBleed({ ...lightOnly, extrusion: { ...lightOnly.extrusion!, enabled: false } });
    const extBleed = computeSurface3DFilterBleed({ ...lightOnly, extrusion: { ...lightOnly.extrusion!, depth: 36 } });
    expect(extBleed).toBeGreaterThan(baseBleed);
  });

  it('emits and composes 3D tilt transforms non-destructively with existing 2D transforms', () => {
    const iso = createSurface3DFromPreset('isometric-card', true);
    expect(isSurface3DTiltActive(iso)).toBe(true);

    const frag = emitSurface3DTransformFragment(iso);
    expect(frag).toBe('perspective(900px) rotateX(18deg) rotateY(-22deg)');

    // Composes with existing rotate / translate (perspective comes first!)
    expect(composeTransformWith3D('rotate(12deg)', frag)).toBe(
      'perspective(900px) rotateX(18deg) rotateY(-22deg) rotate(12deg)',
    );
    expect(composeTransformWith3D('translate(10px, 20px)', frag)).toBe(
      'perspective(900px) rotateX(18deg) rotateY(-22deg) translate(10px, 20px)',
    );
    expect(composeTransformWith3D(undefined, frag)).toBe(frag);
    expect(composeTransformWith3D('rotate(12deg)', null)).toBe('rotate(12deg)');

    // Disabled or flat tilt emits null and leaves declarations untouched
    const flatTilt: NodeSurface3D = {
      ...iso,
      tilt: { enabled: true, perspective: 900, rotateX: 0, rotateY: 0 },
    };
    expect(isSurface3DTiltActive(flatTilt)).toBe(false);
    expect(emitSurface3DTransformFragment(flatTilt)).toBeNull();
    expect(computeCanvasTiltTransformProps(flatTilt, 100, 100)).toBeNull();

    const decls = ['position: absolute;', 'transform: rotate(15deg);'];
    expect(mergeSurface3DTransformIntoDeclarations(decls, iso)).toBe(true);
    expect(decls).toContain('transform: perspective(900px) rotateX(18deg) rotateY(-22deg) rotate(15deg);');
    expect(decls).toContain('transform-origin: center;');

    const canvasProps = computeCanvasTiltTransformProps(iso, 250, 180);
    expect(canvasProps).toBeTruthy();
    expect(canvasProps!.cssTransform).toBe('perspective(900px) rotateX(18deg) rotateY(-22deg)');
    expect(canvasProps!.transformOrigin).toBe('250px 180px');
    expect(canvasProps!.svgTransform).toMatch(/^matrix\(-?\d+(\.\d+)?\s-?\d+(\.\d+)?\s0\s-?\d+(\.\d+)?\s-?\d+(\.\d+)?\s-?\d+(\.\d+)?\)$/);
    expect(canvasProps!.svgTransform).not.toContain('NaN');
  });

  it('composes bevel + extrusion + user drop-shadow + text-shadow and preserves zero diff when Wave B is disabled', () => {
    const projectBase = createInitialProject('Wave B Codegen');
    const pageBase = projectBase.pages[0];

    // Wave A only vs Wave B explicitly disabled -> byte-for-byte identical HTML & CSS!
    const waveACard: RectNode = {
      ...createRectNode(0),
      id: 'card-parity',
      name: 'Card Parity',
      rotation: 8,
      surface3d: createSurface3DFromPreset('soft-clay', true),
    };
    const waveBDisabledCard: RectNode = {
      ...waveACard,
      surface3d: {
        ...waveACard.surface3d!,
        tilt: { enabled: false, perspective: 900, rotateX: 18, rotateY: -22 },
        extrusion: { enabled: false, depth: 12, color: '#334155', autoShade: true, shadeStrength: 58 },
      },
    };
    const projA = { ...projectBase, pages: [{ ...pageBase, document: { ...pageBase.document, nodes: [waveACard] } }] };
    const projBOff = { ...projectBase, pages: [{ ...pageBase, document: { ...pageBase.document, nodes: [waveBDisabledCard] } }] };
    expect(validateProject(projBOff).ok).toBe(true);
    const outA = compilePageHtmlCss(projA, projA.pages[0]);
    const outBOff = compilePageHtmlCss(projBOff, projBOff.pages[0]);
    expect(outBOff.htmlFile.content).toBe(outA.htmlFile.content);
    expect(outBOff.cssFile.content).toBe(outA.cssFile.content);

    // Active Isometric Card (bevel + tilt + extrusion + existing 2D rotation + user drop-shadow)
    const isoCard: RectNode = {
      ...createRectNode(0),
      id: 'iso-card',
      name: 'Iso Card',
      rotation: 6,
      effects: [{ id: 'fx-u1', type: 'drop-shadow', x: 0, y: 18, blur: 32, spread: 0, color: 'rgba(0,0,0,0.28)', visible: true }],
      surface3d: createSurface3DFromPreset('isometric-card', true),
    };
    // Purely extruded text node (bevel depth 0 -> CSS text-shadow fast-path)
    const extrudedText: TextNode = {
      ...createTextNode(1),
      id: 'ext-heading',
      name: 'Extruded Heading',
      surface3d: {
        enabled: true,
        preset: 'custom',
        lighting: { azimuth: 225, elevation: 45, intensity: 0, specular: 0, ambient: 40, lightColor: '#FFFFFF', shadowColor: '#0F172A' },
        bevel: { style: 'inner', depth: 0, softness: 40, strength: 0 },
        extrusion: { enabled: true, depth: 6, color: '#1E293B', autoShade: false, shadeStrength: 50 },
      },
    };
    // Extruded vector path -> SVG filter with stepped s3d_ext_ layers
    const extrudedPath: PathNode = {
      ...createTriangleNode(100, 100, 140, 120),
      id: 'ext-badge',
      name: 'Extruded Badge',
      surface3d: createSurface3DFromPreset('extruded-badge', true),
    };

    const activeProj = {
      ...projectBase,
      pages: [
        {
          ...pageBase,
          document: {
            ...pageBase.document,
            nodes: [isoCard, extrudedText, extrudedPath],
          },
        },
      ],
    };
    expect(validateProject(activeProj).ok).toBe(true);

    const compiled = compilePageHtmlCss(activeProj, activeProj.pages[0]);
    // Isometric Card preserves 2D rotate(6deg) composed with 3D perspective/tilt, bevel inset, extrusion steps, and user drop-shadow
    expect(compiled.cssFile.content).toContain('transform: perspective(900px) rotateX(18deg) rotateY(-22deg) rotate(6deg);');
    expect(compiled.cssFile.content).toContain('transform-origin: center;');
    expect(compiled.cssFile.content).toContain('0px 0px #');
    expect(compiled.cssFile.content).toContain('0px 18px 32px rgba(0,0,0,0.28)');

    // Purely extruded text uses crisp CSS text-shadow
    expect(compiled.cssFile.content).toContain('text-shadow:');
    expect(composeTextShadow('0px 2px 4px rgba(0,0,0,0.3)', ['1px 1px 0px #1e293b'])).toBe(
      '1px 1px 0px #1e293b, 0px 2px 4px rgba(0,0,0,0.3)',
    );

    // Extruded vector path emits stepped SVG extrusion layers inside filter
    const badgeFilterId = buildSurface3DFilterId('index', 'ext-badge');
    expect(compiled.htmlFile.content).toContain(`id="${badgeFilterId}"`);
    expect(compiled.htmlFile.content).toContain('result="s3d_ext_0_layer"');
    expect(compiled.htmlFile.content).toContain('result="s3d_ext_cast_layer"');

    // React compiler also emits valid JSX extrusion filter & imports page stylesheet with 3D tilt/extrusion CSS
    const reactFiles = compileReactProjectFiles(activeProj);
    const pageTsx = reactFiles.find((f) => f.path.endsWith('.tsx') && f.content.includes(badgeFilterId));
    expect(pageTsx).toBeTruthy();
    expect(pageTsx!.content).toContain('result="s3d_ext_0_layer"');
    expect(pageTsx!.content).toContain("import '../styles/");
  });

  it('preserves 3D tilt inside motion @keyframes and :hover pseudo-state transforms', () => {
    const projectBase = createInitialProject('Animated 3D Tilt');
    const pageBase = projectBase.pages[0];

    const animatedIsoCard: RectNode = {
      ...createRectNode(0),
      id: 'anim-iso-card',
      name: 'Animated Iso Card',
      x: 200,
      y: 120,
      width: 320,
      height: 220,
      stateOverrides: {
        hover: {
          translateY: -6,
          scale: 1.03,
        },
      },
      surface3d: createSurface3DFromPreset('isometric-card', true),
    };

    const projectWithAnim = {
      ...projectBase,
      animations: [
        {
          id: 'clip-entrance',
          name: 'Hero Entrance',
          pageId: pageBase.id,
          durationMs: 1000,
          autoplay: true,
          loop: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          tracks: [
            {
              id: 'tr-y',
              targetNodeId: 'anim-iso-card',
              property: 'y' as const,
              keyframes: [
                { id: 'kf-0', timeMs: 0, value: 156, easing: 'ease-out' as const },
                { id: 'kf-1', timeMs: 1000, value: 120, easing: 'ease-out' as const },
              ],
            },
          ],
        },
      ],
      pages: [
        {
          ...pageBase,
          document: {
            ...pageBase.document,
            nodes: [animatedIsoCard],
          },
        },
      ],
    };

    const compiled = compilePageHtmlCss(projectWithAnim, projectWithAnim.pages[0]);
    const css = compiled.cssFile.content;
    const motionCss = compilePageAnimationsCss(projectWithAnim, projectWithAnim.pages[0]);
    // Keyframes compose perspective/rotateX/rotateY with animated translate and settle on 3D tilt (never `transform: none`)
    expect(motionCss).toContain('transform: perspective(900px) rotateX(18deg) rotateY(-22deg) translate(0px, 36px);');
    expect(motionCss).toContain('100% { transform: perspective(900px) rotateX(18deg) rotateY(-22deg); }');
    // Hover rule preserves 3D tilt alongside hover lift & scale
    expect(css).toContain('transform: perspective(900px) rotateX(18deg) rotateY(-22deg) translateY(-6px) scale(1.03);');
  });
});

describe('Wave C — Interactive 3D Pointer-Follow Tilt, Dynamic Glare & Group 3D Tilt Parity', () => {
  it('validates and clamps Surface3DInteractive bounds and supports Holographic Card preset', () => {
    const holo = createSurface3DFromPreset('holographic-card', true);
    expect(holo.preset).toBe('holographic-card');
    expect(isSurface3DInteractiveActive(holo)).toBe(true);
    expect(isNodeSurface3D(holo)).toBe(true);
    expect(holo.interactive?.maxTilt).toBe(16);
    expect(holo.interactive?.scaleOnHover).toBe(1.04);
    expect(holo.interactive?.glare).toBe(true);

    // Clamping extreme values safely
    const clamped = clampSurface3DInteractive({
      enabled: true,
      maxTilt: 120,
      perspective: 50,
      scaleOnHover: 2.5,
      glare: true,
      glareOpacity: 180,
      speedMs: 5,
      reverse: true,
    });
    expect(clamped).toEqual({
      enabled: true,
      maxTilt: SURFACE_3D_LIMITS.interactiveMaxTiltMax,
      perspective: SURFACE_3D_LIMITS.perspectiveMin,
      scaleOnHover: SURFACE_3D_LIMITS.interactiveScaleMax,
      glare: true,
      glareOpacity: 100,
      speedMs: SURFACE_3D_LIMITS.interactiveSpeedMin,
      reverse: true,
    });

    // Validator rejects out-of-range interactive values
    expect(
      isNodeSurface3D({
        ...holo,
        interactive: { ...holo.interactive!, maxTilt: 60 },
      }),
    ).toBe(false);
    expect(
      isNodeSurface3D({
        ...holo,
        interactive: { ...holo.interactive!, scaleOnHover: 1.5 },
      }),
    ).toBe(false);
    expect(
      isNodeSurface3D({
        ...holo,
        interactive: { ...holo.interactive!, speedMs: 10 },
      }),
    ).toBe(false);
    expect(
      isNodeSurface3D({
        ...holo,
        interactive: { ...holo.interactive!, glareOpacity: -5 },
      }),
    ).toBe(false);
  });

  it('emits non-destructive CSS variable transforms, dynamic glare overlay, and safe rAF/reduced-motion runtime code', () => {
    const holo = createSurface3DFromPreset('holographic-card', true);

    // Interactive-only transform uses --f3d-rx / --f3d-ry / --f3d-sc
    expect(emitSurface3DTransformFragment(holo)).toBe(
      'perspective(900px) rotateX(var(--f3d-rx, 0deg)) rotateY(var(--f3d-ry, 0deg)) scale(var(--f3d-sc, 1))',
    );

    // Combined static tilt + interactive tilt uses calc()
    const combined: NodeSurface3D = {
      ...holo,
      tilt: { enabled: true, perspective: 800, rotateX: 10, rotateY: -12 },
    };
    expect(emitSurface3DTransformFragment(combined)).toBe(
      'perspective(800px) rotateX(calc(10deg + var(--f3d-rx, 0deg))) rotateY(calc(-12deg + var(--f3d-ry, 0deg))) scale(var(--f3d-sc, 1))',
    );

    // Specular overlay layers cursor-tracking radial-gradient over static linear-gradient
    const overlay = buildSurface3DSpecularOverlayRule('.card', holo, 'rect');
    expect(overlay).toBeTruthy();
    const bgDecl = overlay!.declarations.find((d) => d.startsWith('background:'));
    expect(bgDecl).toContain('radial-gradient(circle at var(--f3d-gx, 50%) var(--f3d-gy, 50%)');
    expect(bgDecl).toContain('rgba(255, 255, 255, var(--f3d-go, 0))');
    expect(bgDecl).toContain('linear-gradient(');

    // Active pointer rule uses fast 65ms ease-out tracking transition
    const activeRule = buildSurface3DInteractiveActiveRule('.card', holo);
    expect(activeRule).toEqual({
      selector: '.card[data-folio-tilt3d-active="true"]',
      declarations: ['transition: transform 65ms ease-out;'],
    });

    // Data attributes emit cleanly
    expect(buildSurface3DInteractiveMarkupAttrs(holo)).toEqual([
      'data-folio-tilt3d="1"',
      'data-folio-tilt3d-max="16"',
      'data-folio-tilt3d-scale="1.04"',
      'data-folio-tilt3d-glare="0.42"',
    ]);

    // Vanilla script and React hook guard prefers-reduced-motion, use rAF, and NEVER touch el.style.transform
    const scriptText = buildInteractive3DTiltScriptLines('  ').join('\n');
    const hookText = buildFolioInteractive3DHookSource();
    for (const runtimeSrc of [scriptText, hookText]) {
      expect(runtimeSrc).toContain('prefers-reduced-motion: reduce');
      expect(runtimeSrc).toContain('requestAnimationFrame');
      expect(runtimeSrc).toContain('--f3d-rx');
      expect(runtimeSrc).toContain('--f3d-ry');
      expect(runtimeSrc).toContain('--f3d-sc');
      expect(runtimeSrc).toContain('--f3d-gx');
      expect(runtimeSrc).toContain('--f3d-gy');
      expect(runtimeSrc).toContain('--f3d-go');
      expect(runtimeSrc).toContain('pointerleave');
      expect(runtimeSrc).not.toMatch(/\.style\.transform\b/);
    }
    expect(hookText).toContain('export function useFolioInteractive3D()');
  });

  it('compiles HTML/CSS, Live Preview, and React with interactive 3D runtime AND guarantees byte-for-byte zero diff when disabled', () => {
    const projectBase = createInitialProject('Wave C Codegen');
    const pageBase = projectBase.pages[0];

    const waveACard: RectNode = {
      ...createRectNode(0),
      id: 'card-zero-diff',
      name: 'Card Zero Diff',
      surface3d: createSurface3DFromPreset('soft-clay', true),
    };
    const interactiveOffCard: RectNode = {
      ...waveACard,
      surface3d: {
        ...waveACard.surface3d!,
        interactive: {
          enabled: false,
          maxTilt: 16,
          perspective: 900,
          scaleOnHover: 1.04,
          glare: true,
          glareOpacity: 40,
          speedMs: 220,
        },
      },
    };
    const projOffOmitted = {
      ...projectBase,
      pages: [{ ...pageBase, document: { ...pageBase.document, nodes: [waveACard] } }],
    };
    const projOffExplicit = {
      ...projectBase,
      pages: [{ ...pageBase, document: { ...pageBase.document, nodes: [interactiveOffCard] } }],
    };

    // Byte-for-byte zero diff in HTML, CSS, Live Preview, and React when interactive is disabled
    const htmlOmitted = compilePageHtmlCss(projOffOmitted, projOffOmitted.pages[0]);
    const htmlDisabled = compilePageHtmlCss(projOffExplicit, projOffExplicit.pages[0]);
    expect(htmlDisabled.htmlFile.content).toBe(htmlOmitted.htmlFile.content);
    expect(htmlDisabled.cssFile.content).toBe(htmlOmitted.cssFile.content);
    expect(htmlOmitted.htmlFile.content).not.toContain('data-folio-tilt3d');
    expect(htmlOmitted.htmlFile.content).not.toContain('<script>');

    const previewOmitted = buildLivePreviewHtml(projOffOmitted);
    const previewDisabled = buildLivePreviewHtml(projOffExplicit);
    expect(previewDisabled).toBe(previewOmitted);
    expect(previewOmitted).not.toContain('data-folio-tilt3d');

    const reactOmitted = compileReactProjectFiles(projOffOmitted);
    const reactDisabled = compileReactProjectFiles(projOffExplicit);
    expect(reactOmitted.some((f) => f.path.includes('useFolioInteractive3D'))).toBe(false);
    expect(reactDisabled.map((f) => [f.path, f.content])).toEqual(
      reactOmitted.map((f) => [f.path, f.content]),
    );

    // Active Holographic Card emits attributes, CSS custom property transform, glare, script, and React hook
    const holoCard: RectNode = {
      ...createRectNode(0),
      id: 'holo-hero',
      name: 'Holo Hero',
      surface3d: createSurface3DFromPreset('holographic-card', true),
    };
    const projActive = {
      ...projectBase,
      pages: [{ ...pageBase, document: { ...pageBase.document, nodes: [holoCard] } }],
    };
    expect(validateProject(projActive).ok).toBe(true);
    expect(hasAnyInteractive3DNode(projActive.pages[0].document.nodes)).toBe(true);

    const htmlActive = compilePageHtmlCss(projActive, projActive.pages[0]);
    expect(htmlActive.htmlFile.content).toContain('data-folio-tilt3d="1"');
    expect(htmlActive.htmlFile.content).toContain('<script>');
    expect(htmlActive.htmlFile.content).toContain('--f3d-rx');
    expect(htmlActive.cssFile.content).toContain('rotateX(var(--f3d-rx, 0deg))');
    expect(htmlActive.cssFile.content).toContain('will-change: transform;');
    expect(htmlActive.cssFile.content).toContain('[data-folio-tilt3d-active="true"]');
    expect(htmlActive.cssFile.content).toContain('radial-gradient(circle at var(--f3d-gx, 50%) var(--f3d-gy, 50%)');

    const previewActive = buildLivePreviewHtml(projActive);
    expect(previewActive).toContain('data-folio-tilt3d="1"');
    expect(previewActive).toContain('prefers-reduced-motion: reduce');

    const reactActive = compileReactProjectFiles(projActive);
    const hookFile = reactActive.find((f) => f.path === 'src/motion/useFolioInteractive3D.ts');
    expect(hookFile).toBeTruthy();
    expect(hookFile!.content).toContain('export function useFolioInteractive3D()');
    const pageTsx = reactActive.find((f) => f.path.startsWith('src/pages/'));
    expect(pageTsx).toBeTruthy();
    expect(pageTsx!.content).toContain("import { useFolioInteractive3D } from '../motion/useFolioInteractive3D';");
    expect(pageTsx!.content).toContain('useFolioInteractive3D();');
    expect(pageTsx!.content).toContain('data-folio-tilt3d="1"');
  });

  it('wraps clipped nodes with active interactive 3D in a clip-host and applies group 3D tilt parity on Main Canvas without mutating child AST coordinates', () => {
    const maskBase: RectNode = {
      ...createRectNode(0),
      id: 'mask-base',
      name: 'Mask Base',
      x: 100,
      y: 100,
      width: 240,
      height: 180,
    };
    const clippedHolo: RectNode = {
      ...createRectNode(1),
      id: 'clipped-holo',
      name: 'Clipped Holo',
      x: 120,
      y: 120,
      width: 200,
      height: 140,
      clipMaskBaseId: 'mask-base',
      surface3d: createSurface3DFromPreset('holographic-card', true),
    };
    const clipMap = new Map<string, RectNode>([
      [maskBase.id, maskBase],
      [clippedHolo.id, clippedHolo],
    ]);
    expect(needsClipHostWrapper(clippedHolo, clipMap)).toBe(true);

    // Group 3D tilt parity: child inherits group's 3D tilt SVG matrix centered on the group center
    const tiltedGroup: GroupNode = {
      id: 'grp-3d',
      type: 'group',
      name: 'Tilted Group',
      x: 100,
      y: 200,
      width: 300,
      height: 200,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      surface3d: {
        enabled: true,
        preset: 'custom',
        lighting: {
          azimuth: 225,
          elevation: 50,
          intensity: 50,
          specular: 30,
          ambient: 40,
          lightColor: '#FFFFFF',
          shadowColor: '#0F172A',
        },
        bevel: { style: 'inner', depth: 0, softness: 40, strength: 0 },
        tilt: { enabled: true, perspective: 900, rotateX: 16, rotateY: -20 },
      },
    };
    const childCard: RectNode = {
      ...createRectNode(2),
      id: 'grp-child',
      name: 'Group Child',
      parentId: tiltedGroup.id,
      x: 130,
      y: 230,
      width: 120,
      height: 80,
    };
    const nodeById = new Map<string, GroupNode | RectNode>([
      [tiltedGroup.id, tiltedGroup],
      [childCard.id, childCard],
    ]);

    const ancestorTransforms = getAncestorGroupSvgTransforms(childCard, nodeById);
    const expectedGroupTilt = computeCanvasTiltTransformProps(
      tiltedGroup.surface3d,
      tiltedGroup.x + tiltedGroup.width / 2,
      tiltedGroup.y + tiltedGroup.height / 2,
    );
    expect(expectedGroupTilt).toBeTruthy();
    expect(ancestorTransforms).toEqual([expectedGroupTilt!.svgTransform]);
    // Child AST coordinates remain completely untouched
    expect(childCard.x).toBe(130);
    expect(childCard.y).toBe(230);
  });
});

describe('Composite 3D & Lighting — Group, Component Instance, and Masked Layers', () => {
  it('keeps groupSurface3d.ts strictly framework-independent and exposes full Inspector 3D UI for groups & components', () => {
    expect(groupSurface3dSource).not.toMatch(/from\s+['"]preact/);
    expect(groupSurface3dSource).not.toMatch(/from\s+['"]react/);
    expect(groupSurface3dSource).not.toMatch(/\b(window|document)\./);

    // Surface3DSection must not hide presets, lighting, bevel, or extrusion behind isGroup checks
    expect(sectionUiSource).not.toContain('hideExtrusion={isGroup}');
    expect(sectionUiSource).not.toContain('{!isGroup &&');
    expect(sectionUiSource).toContain("selectedNode.type === 'group'");
    expect(sectionUiSource).toContain("selectedNode.type === 'component-instance'");
  });

  it('routes group and component-instance with bevel/lighting/extrusion to composite SVG filters while skipping tilt-only zero-light groups', () => {
    const groupFull: GroupNode = {
      id: 'grp-full',
      type: 'group',
      name: '3D Group',
      x: 40,
      y: 40,
      width: 240,
      height: 160,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      surface3d: createSurface3DFromPreset('extruded-badge', true),
    };
    expect(hasSurface3DSvgFilterEffects(groupFull.surface3d)).toBe(true);
    expect(nodeNeedsExportSvgSurface3DFilter(groupFull)).toBe(true);
    expect(nodeHasStyleDefs(groupFull)).toBe(true);

    // Group with ONLY tilt (depth=0, intensity=0, extrusion disabled) skips SVG filter overhead
    const groupTiltOnly: GroupNode = {
      ...groupFull,
      id: 'grp-tilt-only',
      surface3d: {
        enabled: true,
        preset: 'custom',
        lighting: {
          azimuth: 225,
          elevation: 50,
          intensity: 0,
          specular: 0,
          ambient: 50,
          lightColor: '#FFFFFF',
          shadowColor: '#0F172A',
        },
        bevel: { style: 'inner', depth: 0, softness: 40, strength: 0 },
        tilt: { enabled: true, perspective: 900, rotateX: 12, rotateY: -12 },
        interactive: {
          enabled: true,
          maxTilt: 14,
          perspective: 900,
          scaleOnHover: 1.03,
          glare: true,
          glareOpacity: 35,
          speedMs: 220,
        },
      },
    };
    expect(hasSurface3DSvgFilterEffects(groupTiltOnly.surface3d)).toBe(false);
    expect(nodeNeedsExportSvgSurface3DFilter(groupTiltOnly)).toBe(false);
    // Tilt-only group can safely use ::after dynamic glare without interfering with SVG SourceAlpha
    const tiltOnlyGlare = buildSurface3DSpecularOverlayRule('.grp-tilt', groupTiltOnly.surface3d, 'group');
    expect(tiltOnlyGlare).not.toBeNull();
    expect(tiltOnlyGlare!.declarations.join('\n')).toContain('radial-gradient');
    // Filtered group must NOT emit rectangular ::after glare that would pollute SourceAlpha
    expect(buildSurface3DSpecularOverlayRule('.grp-full', groupFull.surface3d, 'group')).toBeNull();

    const compInst: ComponentInstanceNode = {
      id: 'comp-inst-3d',
      type: 'component-instance',
      name: '3D Card Instance',
      componentId: 'comp-master-1',
      x: 100,
      y: 100,
      width: 260,
      height: 180,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: {},
      surface3d: createSurface3DFromPreset('isometric-card', true),
    };
    expect(hasSurface3DSvgFilterEffects(compInst.surface3d)).toBe(true);
    expect(nodeNeedsExportSvgSurface3DFilter(compInst)).toBe(true);
    expect(nodeHasStyleDefs(compInst)).toBe(true);
  });

  it('builds nested composite group render plans and conservative union filter bounds without mutating nodes', () => {
    const plainGroup: GroupNode = {
      id: 'g-plain',
      type: 'group',
      name: 'Plain Group',
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
    };
    const childA: RectNode = { ...createRectNode(0), id: 'child-a', parentId: plainGroup.id, x: 10, y: 10, width: 80, height: 80 };
    const plainMap = new Map<string, GroupNode | RectNode>([
      [plainGroup.id, plainGroup],
      [childA.id, childA],
    ]);
    // Fast path returns null when no group has active 3D SVG filter
    expect(buildCompositeGroupRenderPlan([plainGroup, childA], plainMap)).toBeNull();

    // Nested 3D groups partition cleanly into a composite hierarchy
    const outerGroup: GroupNode = {
      ...plainGroup,
      id: 'g-outer',
      x: 50,
      y: 50,
      width: 200,
      height: 200,
      surface3d: createSurface3DFromPreset('soft-clay', true),
    };
    const innerGroup: GroupNode = {
      ...plainGroup,
      id: 'g-inner',
      parentId: outerGroup.id,
      x: 80,
      y: 80,
      width: 100,
      height: 100,
      surface3d: createSurface3DFromPreset('extruded-badge', true),
    };
    const deepChild: RectNode = {
      ...createRectNode(1),
      id: 'deep-child',
      parentId: innerGroup.id,
      x: 90,
      y: 90,
      width: 260,
      height: 180,
    };
    const siblingOutside: RectNode = {
      ...createRectNode(2),
      id: 'outside-rect',
      x: 400,
      y: 40,
      width: 100,
      height: 100,
    };
    const allNodes = [outerGroup, innerGroup, deepChild, siblingOutside];
    const nodeById = new Map(allNodes.map((n) => [n.id, n]));
    const plan = buildCompositeGroupRenderPlan(allNodes, nodeById);
    expect(plan).not.toBeNull();
    expect(plan).toHaveLength(2);
    expect(plan![0].kind).toBe('filtered-group');
    expect(plan![1].kind).toBe('node');
    if (plan![0].kind === 'filtered-group') {
      expect(plan![0].group.id).toBe('g-outer');
      expect(plan![0].entries).toHaveLength(1);
      const innerEntry = plan![0].entries[0];
      expect(innerEntry.kind).toBe('filtered-group');
      if (innerEntry.kind === 'filtered-group') {
        expect(innerEntry.group.id).toBe('g-inner');
        expect(innerEntry.stopAtAncestorId).toBe('g-outer');
        expect(innerEntry.entries).toHaveLength(1);
        expect(innerEntry.entries[0]).toMatchObject({
          kind: 'node',
          stopAtAncestorId: 'g-inner',
        });
      }
    }

    // Union bounds expand to include descendants extending beyond stored group box + bleed
    const bounds = computeSurface3DNodeFilterBounds(outerGroup, allNodes, nodeById);
    expect(bounds.x).toBeLessThan(50);
    expect(bounds.y).toBeLessThan(50);
    expect(bounds.x + bounds.width).toBeGreaterThan(deepChild.x + deepChild.width);
    expect(bounds.y + bounds.height).toBeGreaterThan(deepChild.y + deepChild.height);

    expect(stripInheritedClipIds(['mask-group', 'mask-child'], ['mask-group'])).toEqual(['mask-child']);
  });

  it('emits composite SVG <filter> defs and CSS filter: url(#...) for group and component-instance in HTML/CSS, Live Preview, and React TSX', () => {
    const projectBase = createInitialProject();
    const pageBase = projectBase.pages[0];

    const masterRect: RectNode = {
      ...createRectNode(0),
      id: 'master-bg',
      name: 'Master Bg',
      x: 0,
      y: 0,
      width: 200,
      height: 120,
    };
    const masterComp: ComponentDefinition = {
      id: 'comp-badge',
      name: 'Badge Card',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      document: {
        id: 'doc-comp-badge',
        name: 'Badge Card',
        width: 200,
        height: 120,
        background: 'transparent',
        nodes: [masterRect],
      },
    };

    const group3d: GroupNode = {
      id: 'grp-hero-3d',
      type: 'group',
      name: 'Hero Cluster',
      x: 40,
      y: 40,
      width: 220,
      height: 160,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      surface3d: createSurface3DFromPreset('extruded-badge', true),
    };
    const groupChildMaskBase: RectNode = {
      ...createRectNode(1),
      id: 'mask-base-in-grp',
      name: 'Mask Base',
      parentId: group3d.id,
      x: 50,
      y: 50,
      width: 140,
      height: 100,
    };
    const groupChildClipped: RectNode = {
      ...createRectNode(2),
      id: 'clipped-in-grp',
      name: 'Clipped Layer',
      parentId: group3d.id,
      clipMaskBaseId: groupChildMaskBase.id,
      x: 60,
      y: 60,
      width: 140,
      height: 100,
    };
    const compInstance3d: ComponentInstanceNode = {
      id: 'inst-badge-3d',
      type: 'component-instance',
      name: 'Badge Instance',
      componentId: masterComp.id,
      x: 320,
      y: 40,
      width: 200,
      height: 120,
      rotation: 0,
      opacity: 1,
      visible: true,
      locked: false,
      overrides: {},
      surface3d: createSurface3DFromPreset('isometric-card', true),
    };

    const projActive = {
      ...projectBase,
      components: [masterComp],
      pages: [
        {
          ...pageBase,
          document: {
            ...pageBase.document,
            nodes: [group3d, groupChildMaskBase, groupChildClipped, compInstance3d],
          },
        },
      ],
    };
    expect(validateProject(projActive).ok).toBe(true);

    // HTML / CSS export
    const htmlOut = compilePageHtmlCss(projActive, projActive.pages[0]);
    const groupFilterId = buildSurface3DFilterId('index', group3d.id);
    const instFilterId = buildSurface3DFilterId('index', compInstance3d.id);
    expect(htmlOut.htmlFile.content).toContain(`id="${groupFilterId}"`);
    expect(htmlOut.htmlFile.content).toContain(`id="${instFilterId}"`);
    expect(htmlOut.cssFile.content).toContain(`filter: url(#${groupFilterId});`);
    expect(htmlOut.cssFile.content).toContain(`filter: url(#${instFilterId});`);
    expect(htmlOut.cssFile.content).toContain('rotateX(');

    // Live Preview
    const liveHtml = buildLivePreviewHtml(projActive);
    expect(liveHtml).toContain(`id="${groupFilterId}"`);
    expect(liveHtml).toContain(`id="${instFilterId}"`);
    expect(liveHtml).toContain(`filter: url(#${groupFilterId});`);
    expect(liveHtml).toContain(`filter: url(#${instFilterId});`);

    // React TSX export wraps component-instance in dedicated container div + emits filter defs
    const reactFiles = compileReactProjectFiles(projActive);
    const pageTsx = reactFiles.find((f) => f.path.startsWith('src/pages/') && f.path.endsWith('.tsx'));
    expect(pageTsx).toBeTruthy();
    expect(pageTsx!.content).toContain(`id="${groupFilterId}"`);
    expect(pageTsx!.content).toContain(`id="${instFilterId}"`);
    expect(pageTsx!.content).toContain(`data-folio-id="${compInstance3d.id}"`);
    expect(pageTsx!.content).toContain(`data-folio-component="${masterComp.id}"`);

    // Zero output diff when surface3d is disabled on group and component-instance
    const projDisabled = {
      ...projActive,
      pages: [
        {
          ...pageBase,
          document: {
            ...pageBase.document,
            nodes: [
              { ...group3d, surface3d: { ...group3d.surface3d!, enabled: false } },
              groupChildMaskBase,
              groupChildClipped,
              { ...compInstance3d, surface3d: { ...compInstance3d.surface3d!, enabled: false } },
            ],
          },
        },
      ],
    };
    const projOmitted = {
      ...projActive,
      pages: [
        {
          ...pageBase,
          document: {
            ...pageBase.document,
            nodes: [
              { ...group3d, surface3d: undefined },
              groupChildMaskBase,
              groupChildClipped,
              { ...compInstance3d, surface3d: undefined },
            ],
          },
        },
      ],
    };
    const htmlDis = compilePageHtmlCss(projDisabled, projDisabled.pages[0]);
    const htmlOm = compilePageHtmlCss(projOmitted, projOmitted.pages[0]);
    expect(htmlDis.htmlFile.content).toBe(htmlOm.htmlFile.content);
    expect(htmlDis.cssFile.content).toBe(htmlOm.cssFile.content);
    expect(htmlOm.htmlFile.content).not.toContain('--s3d--');
  });
});

describe('Surface Relief Family — Deboss, Recessed, Engraved, Groove & Chisel', () => {
  it('exposes all 9 relief bevel styles in catalog and classifies inverted carved relief accurately', () => {
    expect(SURFACE_3D_BEVEL_STYLES.map((s) => s.id)).toEqual([
      'inner',
      'outer',
      'pillow',
      'deboss',
      'recessed',
      'engraved',
      'groove',
      'chisel',
      'glass-rim',
    ]);

    expect(isInvertedReliefStyle('deboss')).toBe(true);
    expect(isInvertedReliefStyle('recessed')).toBe(true);
    expect(isInvertedReliefStyle('engraved')).toBe(true);
    expect(isInvertedReliefStyle('inner')).toBe(false);
    expect(isInvertedReliefStyle('outer')).toBe(false);
    expect(isInvertedReliefStyle('pillow')).toBe(false);
    expect(isInvertedReliefStyle('groove')).toBe(false);
    expect(isInvertedReliefStyle('chisel')).toBe(false);
    expect(isInvertedReliefStyle('glass-rim')).toBe(false);
  });

  it('inverts optical light/shadow geometry for deboss, recessed, and engraved while keeping inner/chisel raised and groove dual-beveled', () => {
    const baseConfig = createSurface3DFromPreset('soft-clay', true);
    const sharedLighting = {
      ...baseConfig.lighting,
      azimuth: 225,
      elevation: 45,
      intensity: 75,
      specular: 40,
      ambient: 30,
      lightColor: '#FFFFFF',
      shadowColor: '#0F172A',
    };
    const makeCfg = (style: NodeSurface3D['bevel']['style']): NodeSurface3D => ({
      enabled: true,
      preset: 'custom',
      lighting: sharedLighting,
      bevel: { style, depth: 10, softness: 50, strength: 65 },
    });

    const innerSvg = computeSurface3DSvgFilterParams(makeCfg('inner'));
    const debossSvg = computeSurface3DSvgFilterParams(makeCfg('deboss'));
    const recessedSvg = computeSurface3DSvgFilterParams(makeCfg('recessed'));
    const engravedSvg = computeSurface3DSvgFilterParams(makeCfg('engraved'));
    const grooveSvg = computeSurface3DSvgFilterParams(makeCfg('groove'));
    const chiselSvg = computeSurface3DSvgFilterParams(makeCfg('chisel'));

    // Raised inner emboss: positive surfaceScale, highlight at top-left (+dx, +dy), shadow at bottom-right (-dx, -dy)
    expect(innerSvg.surfaceScale).toBeGreaterThan(0);
    expect(innerSvg.bevelHighlightDx).toBeGreaterThan(0);
    expect(innerSvg.bevelHighlightDy).toBeGreaterThan(0);
    expect(innerSvg.bevelShadowDx).toBeLessThan(0);
    expect(innerSvg.bevelShadowDy).toBeLessThan(0);
    expect(innerSvg.interiorTintRgba).toBeNull();

    // Deboss, Recessed, Engraved: negative surfaceScale (carved inward), shadow on light-facing top-left (+dx, +dy),
    // highlight on far bottom-right wall (-dx, -dy), plus outer catchlight on bottom-right (+dx, +dy)
    for (const carved of [debossSvg, recessedSvg, engravedSvg]) {
      expect(carved.surfaceScale).toBeLessThan(0);
      expect(carved.bevelShadowDx).toBeGreaterThan(0);
      expect(carved.bevelShadowDy).toBeGreaterThan(0);
      expect(carved.bevelHighlightDx).toBeLessThan(0);
      expect(carved.bevelHighlightDy).toBeLessThan(0);
      expect(carved.outerHighlight).not.toBeNull();
      expect(carved.outerHighlight!.dx).toBeGreaterThan(0);
      expect(carved.outerHighlight!.dy).toBeGreaterThan(0);
    }

    // Recessed adds interior ambient occlusion darkening tint & deeper inner shadow than deboss
    expect(recessedSvg.interiorTintRgba).toBeTruthy();
    expect(debossSvg.interiorTintRgba).toBeNull();
    expect(recessedSvg.bevelShadowDx).toBeGreaterThan(debossSvg.bevelShadowDx);
    const recessedXml = emitSurface3DSvgFilterMarkup(makeCfg('recessed'), 'f-recessed');
    expect(recessedXml).toContain('result="s3d_tint_layer"');
    const innerXml = emitSurface3DSvgFilterMarkup(makeCfg('inner'), 'f-inner');
    expect(innerXml).not.toContain('s3d_tint_layer');

    // Engraved is sharper (smaller blurStdDev & higher specularExponent) than deboss
    expect(engravedSvg.bevelBlurStdDev).toBeLessThan(debossSvg.bevelBlurStdDev);
    expect(engravedSvg.specularExponent).toBeGreaterThan(debossSvg.specularExponent);

    // Groove: raised inner plateau (+surfaceScale, +hi) framed by sunken outer trench (-outerShadow, +outerHighlight)
    expect(grooveSvg.surfaceScale).toBeGreaterThan(0);
    expect(grooveSvg.bevelHighlightDx).toBeGreaterThan(0);
    expect(grooveSvg.outerShadow).not.toBeNull();
    expect(grooveSvg.outerShadow!.dx).toBeLessThan(0);
    expect(grooveSvg.outerHighlight).not.toBeNull();
    expect(grooveSvg.outerHighlight!.dx).toBeGreaterThan(0);

    // Chisel: steeper raised chamfer with sharper bevel blur than inner emboss
    expect(chiselSvg.surfaceScale).toBeGreaterThan(innerSvg.surfaceScale);
    expect(chiselSvg.bevelBlurStdDev).toBeLessThan(innerSvg.bevelBlurStdDev);
    expect(chiselSvg.outerShadow).not.toBeNull();

    // CSS parity: deboss/recessed/engraved flip specular gradient angle by 180deg (225deg light -> 135deg raised, 315deg carved)
    const innerCss = emitSurface3DCss(makeCfg('inner'));
    const debossCss = emitSurface3DCss(makeCfg('deboss'));
    const recessedCss = emitSurface3DCss(makeCfg('recessed'));
    const grooveCss = emitSurface3DCss(makeCfg('groove'));
    expect(innerCss.specularOverlayGradient).toContain('linear-gradient(135deg,');
    expect(debossCss.specularOverlayGradient).toContain('linear-gradient(315deg,');
    expect(recessedCss.specularOverlayGradient).toContain('linear-gradient(315deg,');
    expect(grooveCss.specularOverlayGradient).toContain('linear-gradient(135deg,');
    // Recessed emits at least 4 inset shadows (AO crease + deep cast + bounce + cavity wash) + outer catchlight lip
    expect(recessedCss.boxShadowLayers.filter((l) => l.startsWith('inset ')).length).toBeGreaterThanOrEqual(4);
    expect(recessedCss.boxShadowLayers.some((l) => !l.startsWith('inset '))).toBe(true);
  });

  it('validates and compiles all 5 new relief presets cleanly across HTML/CSS, Live Preview, and React', () => {
    const projectBase = createInitialProject('Relief Family Export');
    const pageBase = projectBase.pages[0];

    const debossCard: RectNode = {
      ...createRectNode(0),
      id: 'relief-deboss-card',
      name: 'Deboss Card',
      surface3d: createSurface3DFromPreset('soft-deboss', true),
    };
    const recessedWell: RectNode = {
      ...createRectNode(1),
      id: 'relief-recessed-well',
      name: 'Recessed Well',
      surface3d: createSurface3DFromPreset('recessed-well', true),
    };
    const engravedText: TextNode = {
      ...createTextNode(2),
      id: 'relief-engraved-title',
      name: 'Engraved Title',
      surface3d: createSurface3DFromPreset('engraved-metal', true),
    };
    const groovedPath: PathNode = {
      ...createTriangleNode(100, 100, 140, 120),
      id: 'relief-grooved-tri',
      name: 'Grooved Triangle',
      surface3d: createSurface3DFromPreset('milled-groove', true),
    };
    const chiselBadge: RectNode = {
      ...createRectNode(3),
      id: 'relief-chisel-badge',
      name: 'Chisel Badge',
      surface3d: createSurface3DFromPreset('chisel-cut', true),
    };

    const project = {
      ...projectBase,
      pages: [
        {
          ...pageBase,
          document: {
            ...pageBase.document,
            nodes: [debossCard, recessedWell, engravedText, groovedPath, chiselBadge],
          },
        },
      ],
    };

    expect(validateProject(project).ok).toBe(true);

    const compiled = compilePageHtmlCss(project, project.pages[0]);
    expect(compiled.cssFile.content).toContain('box-shadow:');
    expect(compiled.cssFile.content).toContain('linear-gradient(315deg,');
    expect(compiled.htmlFile.content).toContain(buildSurface3DFilterId('index', engravedText.id));
    expect(compiled.htmlFile.content).toContain(buildSurface3DFilterId('index', groovedPath.id));

    const previewHtml = buildLivePreviewHtml(project);
    expect(previewHtml).toContain(buildSurface3DFilterId('index', engravedText.id));

    const reactFiles = compileReactProjectFiles(project);
    const pageTsx = reactFiles.find((f) => f.path.endsWith('.tsx') && f.content.includes('relief-engraved-title'));
    expect(pageTsx).toBeTruthy();
    expect(pageTsx!.content).toContain(buildSurface3DFilterId('index', groovedPath.id));
  });
});

describe('Canvas ↔ Live Preview stroke & bevel visual parity regressions', () => {
  it('never emits CSS border/outline or border inset for transparent strokes on shapes and flex frames', () => {
    const projectBase = createInitialProject();
    const pageBase = projectBase.pages[0];

    const transparentRect: RectNode = {
      ...createRectNode(1),
      id: 'parity-transp-hex-rect',
      name: 'Transp Hex Rect',
      style: {
        ...createRectNode(1).style,
        fill: '#60A5FA',
        stroke: '#00000000',
        strokeWidth: 2,
        radius: 18,
      },
      surface3d: createSurface3DFromPreset('soft-clay', true),
    };
    const transparentRgbaFlex: FrameNode = {
      ...createFrameNode(2),
      id: 'parity-transp-rgba-flex',
      name: 'Transp RGBA Flex',
      style: {
        ...createFrameNode(2).style,
        fill: '#8B7CF6',
        stroke: 'rgba(212, 207, 199, 0)',
        strokeWidth: 2,
        radius: 16,
      },
      layout: {
        mode: 'flex',
        direction: 'row',
        gap: 12,
        padding: { top: 16, right: 16, bottom: 16, left: 16 },
        justifyContent: 'start',
        alignItems: 'center',
      },
      surface3d: createSurface3DFromPreset('recessed-well', true),
    };
    const visibleStrokeRect: RectNode = {
      ...createRectNode(3),
      id: 'parity-visible-stroke-rect',
      name: 'Visible Stroke Rect',
      style: {
        ...createRectNode(3).style,
        fill: '#FFFFFF',
        stroke: '#D4CFC7',
        strokeWidth: 1,
      },
    };

    expect(getNodeBorderInset(transparentRect)).toEqual({ top: 0, left: 0 });
    expect(getNodeBorderInset(transparentRgbaFlex)).toEqual({ top: 0, left: 0 });
    expect(getNodeBorderInset(visibleStrokeRect)).toEqual({ top: 1, left: 1 });

    const project = {
      ...projectBase,
      pages: [
        {
          ...pageBase,
          document: {
            ...pageBase.document,
            nodes: [transparentRect, transparentRgbaFlex, visibleStrokeRect],
          },
        },
      ],
    };

    const compiled = compilePageHtmlCss(project, project.pages[0]);
    const html = compiled.htmlFile.content;
    const css = compiled.cssFile.content;
    const extractRuleForNode = (node: { id: string; name: string }): string => {
      const idEscaped = node.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const tagMatch = html.match(new RegExp(`<[^>]*data-folio-id="${idEscaped}"[^>]*>`));
      expect(tagMatch, `expected compiled tag for ${node.id}`).toBeTruthy();
      const clsMatch = tagMatch![0].match(/class="([^"\s]+)/);
      expect(clsMatch, `expected class attribute for ${node.id}`).toBeTruthy();
      const escapedCls = clsMatch![1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return css.match(new RegExp(`\\.${escapedCls}\\s*\\{[^}]*\\}`))?.[0] ?? '';
    };

    const transpRectRule = extractRuleForNode(transparentRect);
    const transpFlexRule = extractRuleForNode(transparentRgbaFlex);
    const visibleRule = extractRuleForNode(visibleStrokeRect);

    expect(transpRectRule).toBeTruthy();
    expect(transpRectRule).not.toMatch(/\bborder\s*:/);
    expect(transpRectRule).not.toMatch(/\boutline\s*:/);

    expect(transpFlexRule).toBeTruthy();
    expect(transpFlexRule).not.toMatch(/\bborder\s*:/);
    expect(transpFlexRule).not.toMatch(/\boutline\s*:/);

    expect(visibleRule).toContain('border: 1px solid #D4CFC7;');

    const previewHtml = buildLivePreviewHtml(project);
    expect(previewHtml).toContain('input { font: inherit; color: inherit; background: none; border: none; padding: 0; }');
  });

  it('keeps CSS box-shadow bevel blur radii >= 1.4px across all 9 styles so Preview never draws razor 1px strokes', () => {
    const presets = [
      'soft-clay',
      'hard-emboss',
      'matte-pillow',
      'glass-rim',
      'soft-deboss',
      'recessed-well',
      'engraved-metal',
      'milled-groove',
      'chisel-cut',
    ] as const;

    for (const presetId of presets) {
      const cfg = createSurface3DFromPreset(presetId, true);
      const css = emitSurface3DCss(cfg);
      expect(css.active).toBe(true);
      expect(css.boxShadowLayers.length).toBeGreaterThanOrEqual(2);
      for (const layer of css.boxShadowLayers) {
        const match = /^(?:inset\s+)?-?[\d.]+px\s+-?[\d.]+px\s+([\d.]+)px\s+-?[\d.]+px\s+/.exec(layer);
        expect(match, `unexpected box-shadow format for ${presetId}: ${layer}`).not.toBeNull();
        const blurPx = Number(match![1]);
        expect(blurPx, `sub-pixel stroke-like blur (${blurPx}px) on ${presetId}: ${layer}`).toBeGreaterThanOrEqual(1.4);
      }
    }
  });
});
