import { describe, expect, it } from 'vitest';
import {
  createInitialProject,
  createRectNode,
  createTextNode,
  createTriangleNode,
} from '../src/core/document/factory';
import { isNodeSurface3D, validateProject } from '../src/core/document/validation';
import { hasExtendedNodeChange } from '../src/core/document/nodeChanges';
import type { NodeSurface3D, PathNode, RectNode, TextNode } from '../src/core/document/types';
import {
  SURFACE_3D_LIMITS,
  SURFACE_3D_PRESETS,
  buildSurface3DFilterId,
  buildSurface3DSpecularOverlayRule,
  clampSurface3D,
  composeBoxShadow,
  computeLightingVector,
  createSurface3DFromPreset,
  emitSurface3DCss,
  emitSurface3DSvgFilterMarkup,
  isSurface3DActive,
  mergeSurface3DBoxShadowIntoDeclarations,
} from '../src/engines/effects3d';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';
import { compileReactProjectFiles } from '../src/engines/codegen/reactCompiler';
import { isVisualStyleOnlyNodeChange, nodeHasStyleDefs } from '../src/engines/canvas/sceneDiff';

import typesSource from '../src/engines/effects3d/types.ts?raw';
import presetsSource from '../src/engines/effects3d/presets.ts?raw';
import lightingMathSource from '../src/engines/effects3d/lightingMath.ts?raw';
import cssEmitterSource from '../src/engines/effects3d/css3dEmitter.ts?raw';
import svgEmitterSource from '../src/engines/effects3d/svgFilter3dEmitter.ts?raw';
import dialUiSource from '../src/app/inspector/effects3d/LightDirectionDial.tsx?raw';
import sectionUiSource from '../src/app/inspector/effects3d/Surface3DSection.tsx?raw';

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

  it('produces valid, non-NaN CSS and SVG filter output for all 5 modern presets', () => {
    expect(SURFACE_3D_PRESETS.map((p) => p.id)).toEqual([
      'soft-clay',
      'glass-rim',
      'tactile-button',
      'hard-emboss',
      'matte-pillow',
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
    ]) {
      expect(ui.src, `${ui.name} must not use type="number"`).not.toMatch(/type=["']number["']/);
      expect(ui.src, `${ui.name} must not use <textarea`).not.toMatch(/<textarea\b/);
    }

    const rangeInputs = sectionUiSource.match(/<input(?![^>]*type="color")[\s\S]*?type="range"[\s\S]*?\/>/g) ?? [];
    expect(rangeInputs.length).toBeGreaterThanOrEqual(6);
    for (const tag of rangeInputs) {
      expect(tag).toContain('onInput=');
      expect(tag).not.toContain('onChange=');
    }
  });
});
