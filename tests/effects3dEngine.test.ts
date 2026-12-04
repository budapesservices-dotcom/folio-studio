import { describe, expect, it } from 'vitest';
import {
  createInitialProject,
  createRectNode,
  createTextNode,
  createTriangleNode,
} from '../src/core/document/factory';
import { isNodeSurface3D, validateProject } from '../src/core/document/validation';
import { hasExtendedNodeChange } from '../src/core/document/nodeChanges';
import type { ImageNode, NodeSurface3D, PathNode, RectNode, TextNode } from '../src/core/document/types';
import {
  SURFACE_3D_LIMITS,
  SURFACE_3D_PRESETS,
  buildSurface3DFilterId,
  buildSurface3DSpecularOverlayRule,
  clampSurface3D,
  composeBoxShadow,
  composeTextShadow,
  composeTransformWith3D,
  computeAutoShadedExtrusionColor,
  computeCanvasTiltTransformProps,
  computeExtrusionGeometry,
  computeLightingVector,
  computeSurface3DFilterBleed,
  createSurface3DFromPreset,
  emitSurface3DCss,
  emitSurface3DSvgFilterMarkup,
  emitSurface3DTransformFragment,
  isSurface3DActive,
  isSurface3DExtrusionActive,
  isSurface3DTiltActive,
  mergeSurface3DBoxShadowIntoDeclarations,
  mergeSurface3DTransformIntoDeclarations,
  nodeNeedsExportSvgSurface3DFilter,
  resolveNodeSolidFillColor,
  shouldUseCssSurface3D,
} from '../src/engines/effects3d';
import { compilePageAnimationsCss } from '../src/engines/animation/codegen';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import { isVisualStyleOnlyNodeChange, nodeHasStyleDefs } from '../src/engines/canvas/sceneDiff';

import typesSource from '../src/engines/effects3d/types.ts?raw';
import presetsSource from '../src/engines/effects3d/presets.ts?raw';
import lightingMathSource from '../src/engines/effects3d/lightingMath.ts?raw';
import extrusionMathSource from '../src/engines/effects3d/extrusionMath.ts?raw';
import transform3dEmitterSource from '../src/engines/effects3d/transform3dEmitter.ts?raw';
import cssEmitterSource from '../src/engines/effects3d/css3dEmitter.ts?raw';
import svgEmitterSource from '../src/engines/effects3d/svgFilter3dEmitter.ts?raw';
import dialUiSource from '../src/app/inspector/effects3d/LightDirectionDial.tsx?raw';
import sectionUiSource from '../src/app/inspector/effects3d/Surface3DSection.tsx?raw';
import tiltExtrusionUiSource from '../src/app/inspector/effects3d/TiltExtrusionControls.tsx?raw';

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

  it('produces valid, non-NaN CSS and SVG filter output for all 7 modern presets', () => {
    expect(SURFACE_3D_PRESETS.map((p) => p.id)).toEqual([
      'soft-clay',
      'glass-rim',
      'tactile-button',
      'hard-emboss',
      'matte-pillow',
      'isometric-card',
      'extruded-badge',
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

    for (const ui of [
      { name: 'LightDirectionDial.tsx', src: dialUiSource },
      { name: 'Surface3DSection.tsx', src: sectionUiSource },
      { name: 'TiltExtrusionControls.tsx', src: tiltExtrusionUiSource },
    ]) {
      expect(ui.src, `${ui.name} must not use type="number"`).not.toMatch(/type=["']number["']/);
      expect(ui.src, `${ui.name} must not use <textarea`).not.toMatch(/<textarea\b/);
    }

    for (const src of [sectionUiSource, tiltExtrusionUiSource]) {
      const rangeInputs = src.match(/<input(?![^>]*type="color")[\s\S]*?type="range"[\s\S]*?\/>/g) ?? [];
      expect(rangeInputs.length).toBeGreaterThanOrEqual(5);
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

