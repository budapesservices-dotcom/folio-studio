import { describe, expect, it } from "vitest";
import { buildLivePreviewStateMachineScript } from "../src/engines/animation";
import { createDefaultDesignTokens } from "../src/core/document/tokens";
import { createInitialProject, createLineNode, createRectNode } from "../src/core/document/factory";
import { buildInlineSvgMarkup } from "../src/engines/codegen/inlineSvgCompiler";
import { buildInlineJsxSvgLines } from "../src/engines/codegen/reactSvgMarkup";
import { STATE_MACHINE_SCHEMA_VERSION } from "../src/core/document/types";
import { createMorphPresetSnapshot } from "../src/core/document/pathMorph";
import { findChromium, launchChromiumHtml } from "./helpers/chromiumHarness.mjs";

const chromium = findChromium();
const BASE_D = "M 0 0 L 200 0 L 200 120 L 0 120 Z";
const MORPH_RAW_RECT_D = "M 0 0 C 0 0 200 0 200 0 C 200 0 200 120 200 120 C 200 120 0 120 0 120 C 0 120 0 0 0 0 Z";

// Keep a different anchor count per clip. Shape Morph normalizes each keyframe
// pair internally, so built-in presets can converge on identical SVG command
// signatures and accidentally fail to exercise incompatible N-way stacks.
function createDistinctMorphSnapshot(anchorCount, scale = 1, phase = 0, cornerRadius = 0) {
  const points = Array.from({ length: anchorCount }, (_, index) => {
    const angle = -Math.PI / 2 + (index * Math.PI * 2) / anchorCount + phase;
    return {
      x: Number((100 + Math.cos(angle) * 84 * scale).toFixed(2)),
      y: Number((60 + Math.sin(angle) * 48 * scale).toFixed(2)),
      pt: "c",
      ...(index === 1 && cornerRadius > 0 ? { cr: cornerRadius } : {}),
    };
  });
  return JSON.stringify({
    v: 1,
    closed: true,
    points,
    w: 200,
    h: 120,
    morph: { matchMode: "index" },
  });
}

function createCompoundMorphSnapshot(anchorCount, scale, phase, holePoints) {
  const primary = JSON.parse(createDistinctMorphSnapshot(anchorCount, scale, phase));
  return JSON.stringify({
    ...primary,
    subpaths: [{ closed: true, points: holePoints.map((point) => ({ ...point })) }],
  });
}

function createCornerRadiusMorphSnapshot(radius) {
  const points = [
    { x: 0, y: 0, pt: "c" },
    { x: 200, y: 0, pt: "c", ...(radius > 0 ? { cr: radius } : {}) },
    { x: 200, y: 120, pt: "c" },
    { x: 0, y: 120, pt: "c" },
  ];
  return JSON.stringify({ v: 1, closed: true, points, w: 200, h: 120, morph: { matchMode: "index" } });
}

function buildMorphBrowserFixture(layerWeight, layerCount = 1, blendMode = "override", cornerRadiusMorph = false) {
  const baseProject = createInitialProject("State Machine Morph Browser");
  const sourcePage = baseProject.pages[0];
  const page = {
    ...sourcePage,
    document: {
      ...sourcePage.document,
      nodes: [{
        ...createRectNode(0),
        id: "sm-browser-morph-target",
        name: "Morph Target",
        x: 80,
        y: 70,
        width: 200,
        height: 120,
        style: { fill: "#2563EB", stroke: "#1D4ED8", strokeWidth: 3, radius: 0 },
      }],
    },
  };
  const snapshots = {
    square: JSON.parse(createMorphPresetSnapshot("square", 200, 120)),
    triangle: JSON.parse(createMorphPresetSnapshot("triangle", 200, 120)),
    circle: JSON.parse(createMorphPresetSnapshot("circle", 200, 120)),
    rounded: JSON.parse(createMorphPresetSnapshot("rounded-rect", 200, 120)),
    arrow: JSON.parse(createMorphPresetSnapshot("arrow", 200, 120)),
    star: JSON.parse(createMorphPresetSnapshot("star", 200, 120)),
  };
  const shapePairs = cornerRadiusMorph
    ? [[createCornerRadiusMorphSnapshot(0), createCornerRadiusMorphSnapshot(8)]]
    : [
    [
      createCompoundMorphSnapshot(3, 0.68, 0, snapshots.circle.points),
      createCompoundMorphSnapshot(3, 0.94, 0.06, snapshots.circle.points),
    ],
    [
      createCompoundMorphSnapshot(4, 0.68, 0, snapshots.circle.points),
      createCompoundMorphSnapshot(4, 0.94, 0.06, snapshots.circle.points),
    ],
    [
      createCompoundMorphSnapshot(5, 0.68, 0, snapshots.circle.points),
      createCompoundMorphSnapshot(5, 0.94, 0.06, snapshots.circle.points),
    ],
  ];
  const createdAt = "2026-12-14T00:00:00.000Z";
  const restClipBase = {
    name: "Rest",
    pageId: page.id,
    durationMs: 1000,
    loop: false,
    autoplay: false,
    createdAt,
    updatedAt: createdAt,
    tracks: [],
  };
  const machineBase = {
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    pageId: page.id,
    enabled: true,
    exitBehavior: "hold-last-pose",
    createdAt,
    updatedAt: createdAt,
    parameters: [{ id: "open", name: "open", type: "boolean", defaultValue: false }],
    defaultStateId: "morph",
    transitions: [{
      id: "to-rest",
      fromStateId: "morph",
      toStateId: "rest",
      conditions: [{ id: "open-condition", parameterId: "open", op: "isTrue" }],
      durationMs: 200,
      easing: "linear",
      hasExitTime: false,
      priority: 1,
      interruptionPolicy: "any",
    }],
  };
  const count = Math.max(1, Math.min(shapePairs.length, Math.floor(layerCount) || 1));
  const effectiveWeight = typeof layerWeight === "number" ? layerWeight : (count > 1 ? 0.35 : undefined);
  const animations = [];
  const machines = [];
  for (let index = 0; index < count; index += 1) {
    const clipId = index === 0 ? "sm-browser-idle-clip" : `sm-browser-idle-clip-${index}`;
    const restId = index === 0 ? "sm-browser-rest-clip" : `sm-browser-rest-clip-${index}`;
    const morphTrack = {
      id: `sm-browser-morph-track-${index}`,
      targetNodeId: "sm-browser-morph-target",
      property: "pathMorph",
      keyframes: [
        { id: `sm-browser-kf-from-${index}`, timeMs: 0, value: shapePairs[index][0], easing: "linear" },
        { id: `sm-browser-kf-to-${index}`, timeMs: 1000, value: shapePairs[index][1], easing: "linear" },
      ],
    };
    const morphClip = {
      id: clipId,
      name: `Morphing ${index + 1}`,
      pageId: page.id,
      durationMs: 1000,
      loop: true,
      autoplay: false,
      createdAt,
      updatedAt: createdAt,
      tracks: [morphTrack],
    };
    const restClip = { ...restClipBase, id: restId };
    const machine = {
      ...machineBase,
      id: index === 0 ? "sm-browser-morph-machine" : `sm-browser-morph-machine-${index}`,
      name: `Morph Transition ${index + 1}`,
      states: [
        { id: "morph", name: "Morph", clipId, playbackMode: "loop", speed: 1 },
        { id: "rest", name: "Rest", clipId: restId, playbackMode: "hold", speed: 1 },
      ],
      ...(typeof effectiveWeight === "number" || blendMode !== "override" || count > 1
        ? { layer: { weight: effectiveWeight ?? 1, priority: index, blendMode } }
        : {}),
      transitions: [{
        ...machineBase.transitions[0],
        id: `to-rest-${index}`,
        conditions: [{ id: `open-condition-${index}`, parameterId: "open", op: "isTrue" }],
      }],
    };
    animations.push(morphClip, restClip);
    machines.push(machine);
  }
  const project = {
    ...baseProject,
    pages: baseProject.pages.map((candidate) => candidate.id === page.id ? page : candidate),
    animations,
    stateMachines: machines,
  };
  const runtime = buildLivePreviewStateMachineScript(project, page);
  if (!runtime) throw new Error("State Machine browser runtime was not generated.");
  return runtime;
}
function buildMorph2DBrowserFixture(cornerRadiusMorph = false) {
  const project = createInitialProject("State Machine Morph 2D Blend Browser");
  const sourcePage = project.pages[0];
  const page = {
    ...sourcePage,
    document: {
      ...sourcePage.document,
      nodes: [{
        ...createRectNode(0),
        id: "sm-browser-morph-target",
        name: "Morph Target",
        x: 80,
        y: 70,
        width: 200,
        height: 120,
        style: { fill: "#2563EB", stroke: "#1D4ED8", strokeWidth: 3, radius: 0 },
      }],
    },
  };
  const morphSnapshot = (count, scale, phase, radius) =>
    createDistinctMorphSnapshot(count, scale, phase, cornerRadiusMorph ? radius : 0);
  const pairs = [
    [morphSnapshot(3, 0.58, 0, 0), morphSnapshot(3, 0.96, 0.06, 8)],
    [morphSnapshot(4, 0.58, 0, 0), morphSnapshot(4, 0.96, 0.06, 8)],
    [morphSnapshot(5, 0.58, 0, 0), morphSnapshot(5, 0.96, 0.06, 8)],
  ];
  const createdAt = "2026-12-14T00:00:00.000Z";
  const animations = pairs.map(([from, to], index) => ({
    id: `sm-browser-blend-clip-${index}`,
    name: `Morph Blend ${index + 1}`,
    pageId: page.id,
    durationMs: 1000,
    loop: true,
    autoplay: false,
    createdAt,
    updatedAt: createdAt,
    tracks: [{
      id: `sm-browser-blend-track-${index}`,
      targetNodeId: "sm-browser-morph-target",
      property: "pathMorph",
      keyframes: [
        { id: `sm-browser-blend-from-${index}`, timeMs: 0, value: from, easing: "linear" },
        { id: `sm-browser-blend-to-${index}`, timeMs: 1000, value: to, easing: "linear" },
      ],
    }],
  }));
  const machine = {
    id: "sm-browser-morph-machine",
    schemaVersion: STATE_MACHINE_SCHEMA_VERSION,
    name: "Morph 2D Blend",
    pageId: page.id,
    enabled: true,
    exitBehavior: "hold-last-pose",
    createdAt,
    updatedAt: createdAt,
    parameters: [
      { id: "morph-x", name: "Morph X", type: "number", defaultValue: 5, min: 0, max: 10 },
      { id: "morph-y", name: "Morph Y", type: "number", defaultValue: 5, min: 0, max: 10 },
    ],
    states: [{
      id: "blend",
      name: "Blend",
      clipId: null,
      playbackMode: "loop",
      speed: 1,
      blend2D: {
        parameterXId: "morph-x",
        parameterYId: "morph-y",
        entries: [
          { id: "blend-square", clipId: animations[0].id, x: 0, y: 0 },
          { id: "blend-rounded", clipId: animations[1].id, x: 10, y: 0 },
          { id: "blend-star", clipId: animations[2].id, x: 0, y: 10 },
        ],
      },
    }],
    defaultStateId: "blend",
    transitions: [],
  };
  const blendProject = {
    ...project,
    pages: project.pages.map((candidate) => candidate.id === page.id ? page : candidate),
    animations,
    stateMachines: [machine],
  };
  const runtime = buildLivePreviewStateMachineScript(blendProject, page);
  if (!runtime) throw new Error("State Machine Morph 2D Blend runtime was not generated.");
  return runtime;
}

describe("State Machine Path Morph browser runtime", () => {
  it.skipIf(!chromium)("interpolates State Machine corner radii and preserves raw Path Skinning topology", async () => {
    const runtime = buildMorphBrowserFixture(undefined, 1, "override", true);
    const markup = `
<svg viewBox="0 0 200 120" width="200" height="120">
  <path data-folio-morph-path="true" d="M 0 0 L 200 0 L 200 120 L 0 120 Z"></path>
  <path data-folio-morph-path="true" data-folio-path-skin-bound="true" d="M 0 0 L 200 0 L 200 120 L 0 120 Z"></path>
</svg>`;
    const html = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div data-folio-id="sm-browser-morph-target">${markup}</div>
<script>window.requestAnimationFrame = undefined; window.__folioSmErrors = []; window.addEventListener("error", (event) => window.__folioSmErrors.push(String(event.message || event.error || event)));</script>
<script>${runtime}</script>
</body></html>`;
    const browser = await launchChromiumHtml(html, {
      chromiumBin: chromium,
      profilePrefix: "folio-sm-morph-corner-radius-",
      commandTimeoutMs: 15000,
    });
    try {
      await browser.evaluate("(() => { for (let i = 0; i < 5; i += 1) window.__FOLIO_SM__.step(100); })()");
      const result = await browser.evaluate(`(() => {
        const paths = Array.from(document.querySelectorAll("[data-folio-morph-path]"));
        const visible = paths[0], skinned = paths[1];
        return {
          visibleD: visible.getAttribute("d"),
          rawD: skinned.getAttribute("d"),
          sourceD: skinned.__folioPathSkinSourceD,
          radii: skinned.__folioPathSkinCornerRadii,
          types: skinned.__folioPathSkinPointTypes,
          errors: window.__folioSmErrors,
        };
      })()`);
      expect(result.visibleD.match(/ C /g)).toHaveLength(5);
      expect(result.rawD.match(/ C /g)).toHaveLength(4);
      expect(result.sourceD).toBe(result.rawD);
      expect(result.radii).toHaveLength(4);
      expect(result.radii[1]).toBeCloseTo(4, 1);
      expect(result.types).toEqual(["c", "c", "c", "c"]);
      expect(result.errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 45000);

  it.skipIf(!chromium)("blends Morph corner-radius metadata through State Machine transitions while preserving Path Skinning topology", async () => {
    const runtime = buildMorphBrowserFixture(undefined, 1, "override", true);
    const markup = `
<svg viewBox="0 0 200 120" width="200" height="120">
  <path data-folio-morph-path="true" d="${MORPH_RAW_RECT_D}"></path>
  <path data-folio-morph-path="true" data-folio-path-skin-bound="true" d="${MORPH_RAW_RECT_D}"></path>
</svg>`;
    const html = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div data-folio-id="sm-browser-morph-target">${markup}</div>
<script>window.requestAnimationFrame = undefined; window.__folioSmErrors = []; window.addEventListener("error", (event) => window.__folioSmErrors.push(String(event.message || event.error || event)));</script>
<script>${runtime}</script>
</body></html>`;
    const browser = await launchChromiumHtml(html, {
      chromiumBin: chromium,
      profilePrefix: "folio-sm-morph-radius-transition-",
      commandTimeoutMs: 15000,
    });
    try {
      await browser.evaluate("(() => { for (let i = 0; i < 5; i += 1) window.__FOLIO_SM__.step(100); })()");
      const initial = await browser.evaluate(`(() => {
        const paths = Array.from(document.querySelectorAll("[data-folio-morph-path]"));
        return {
          visibleD: paths[0].getAttribute("d"),
          rawD: paths[1].getAttribute("d"),
          sourceD: paths[1].__folioPathSkinSourceD,
          radii: paths[1].__folioPathSkinCornerRadii,
          types: paths[1].__folioPathSkinPointTypes,
        };
      })()`);
      expect(initial.visibleD.match(/ C /g)).toHaveLength(5);
      expect(initial.rawD.match(/ C /g)).toHaveLength(4);
      expect(initial.sourceD).toBe(initial.rawD);
      expect(initial.radii[1]).toBeCloseTo(4, 1);

      // setParameter dispatches tickAll(0, true), which starts the transition immediately.
      // One 100ms step therefore samples the 200ms transition at its midpoint.
      await browser.evaluate("window.__FOLIO_SM__.setParameter(\"sm-browser-morph-machine\", \"open\", true)");
      await browser.evaluate("window.__FOLIO_SM__.step(100)");
      const transition = await browser.evaluate(`(() => {
        const paths = Array.from(document.querySelectorAll("[data-folio-morph-path]"));
        return {
          visibleD: paths[0].getAttribute("d"),
          visibleFadeD: paths[0].__folioSmMorphFade && paths[0].__folioSmMorphFade.clone.getAttribute("d"),
          visibleOpacity: paths[0].style.opacity,
          fadeOpacity: paths[0].__folioSmMorphFade && paths[0].__folioSmMorphFade.clone.style.opacity,
          rawD: paths[1].getAttribute("d"),
          sourceD: paths[1].__folioPathSkinSourceD,
          radii: paths[1].__folioPathSkinCornerRadii,
          types: paths[1].__folioPathSkinPointTypes,
          errors: window.__folioSmErrors,
        };
      })()`);
      const transitionSegmentCounts = [transition.visibleD, transition.visibleFadeD]
        .filter((pathD) => typeof pathD === "string")
        .map((pathD) => (pathD.match(/ C /g) || []).length)
        .sort((a, b) => a - b);
      expect(transitionSegmentCounts, JSON.stringify(transition)).toEqual([4, 5]);
      expect(Number(transition.visibleOpacity)).toBeCloseTo(0.5, 1);
      expect(Number(transition.fadeOpacity)).toBeCloseTo(0.5, 1);
      expect(transition.rawD.match(/ C /g)).toHaveLength(4);
      expect(transition.sourceD).toBe(transition.rawD);
      expect(transition.radii[1]).toBeCloseTo(2.4, 1);
      expect(transition.types).toEqual(["c", "c", "c", "c"]);
      expect(transition.errors).toEqual([]);

      await browser.evaluate("window.__FOLIO_SM__.step(100)");
      const restored = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        const paths = Array.from(root.querySelectorAll("[data-folio-morph-path]"));
        return {
          visibleD: paths[0].getAttribute("d"),
          skinnedD: paths[1].getAttribute("d"),
          cloneCount: root.querySelectorAll("[data-folio-morph-fade]").length,
        };
      })()`);
      expect(restored.visibleD).toBe(MORPH_RAW_RECT_D);
      expect(restored.skinnedD).toBe(MORPH_RAW_RECT_D);
      expect(restored.cloneCount).toBe(0);
    } finally {
      await browser.close();
    }
  }, 45000);

  it("emits a dedicated Morph geometry carrier for stroke-only paths with Trim", () => {
    const line = {
      ...createLineNode(0, 0, 180, 36),
      id: "stroke-only-morph",
      style: { ...createLineNode(0, 0, 180, 36).style, trimStart: 12, trimEnd: 84 },
    };
    const markup = buildInlineSvgMarkup(line, createDefaultDesignTokens(), "", true, "stroke-only", false, true).join("\n");
    const geometry = markup.match(/<path[^>]*data-folio-morph-geometry="true"[^>]*>/)?.[0];

    expect(geometry).toBeDefined();
    expect(geometry).toContain('data-folio-morph-path="true"');
    expect(geometry).toContain('fill="none"');
    expect(geometry).toContain('stroke="none"');
    expect(markup).toContain('data-folio-trim-contour="0"');
  });

  it("emits a dedicated React Morph geometry carrier for stroke-only Trim paths", () => {
    const line = createLineNode(0, 0, 180, 36);
    const strokeOnly = {
      ...line,
      style: {
        ...line.style,
        fill: "none",
        stroke: "#2563EB",
        strokeWidth: 3,
        trimStart: 12,
        trimEnd: 84,
      },
    };
    const markup = buildInlineJsxSvgLines(
      strokeOnly,
      createDefaultDesignTokens(),
      "",
      undefined,
      { isMorphTarget: true, isTrimTarget: true },
    ).join("\n");
    const geometry = markup.match(/<path[^>]*data-folio-morph-geometry="true"[^>]*>/)?.[0];

    expect(geometry).toBeDefined();
    expect(geometry).toContain('data-folio-morph-path="true"');
    expect(geometry).toContain('fill="none"');
    expect(geometry).toContain('stroke="none"');
    expect(markup).toContain('data-folio-trim-contour="0"');
  });

  it("emits Morph geometry for a media-only SVG fill", () => {
    const line = createLineNode(0, 0, 180, 36);
    const mediaPath = {
      ...line,
      id: "media-only-morph",
      style: {
        ...line.style,
        fills: [{ id: "media-fill", type: "image", url: "https://example.com/morph-fill.png", fit: "cover" }],
      },
    };
    const markup = buildInlineSvgMarkup(mediaPath, createDefaultDesignTokens(), "", true, "media-only").join("\n");
    const geometry = markup.match(/<path[^>]*data-folio-morph-geometry="true"[^>]*>/)?.[0];

    expect(geometry).toBeDefined();
    expect(geometry).toContain('data-folio-morph-path="true"');
    expect(markup).toContain('data-folio-morph-clip="true"');
    expect(markup).toContain('clip-path="url(#media-only--mediaclip--media-only-morph)"');
  });

  it.skipIf(!chromium)("cross-fades the actual compiler-emitted media SVG and its clipPath in Chromium", async () => {
    const sourceLine = createLineNode(0, 0, 200, 120);
    const mediaPath = {
      ...sourceLine,
      id: "sm-browser-morph-target",
      width: 200,
      height: 120,
      style: {
        ...sourceLine.style,
        fills: [{
          id: "sm-browser-media-fill",
          type: "image",
          url: "https://example.com/folio-morph-media-fill.png",
          fit: "cover",
          opacity: 1,
        }],
      },
    };
    const markup = buildInlineSvgMarkup(
      mediaPath,
      createDefaultDesignTokens(),
      "  ",
      true,
      "sm-browser-media",
    ).join("\n");
    expect(markup).toContain('data-folio-morph-clip="true"');
    expect(markup).toContain('data-folio-morph-geometry="true"');
    expect(markup).toContain('<image href="https://example.com/folio-morph-media-fill.png"');

    const runtime = buildMorphBrowserFixture();
    const html = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div data-folio-id="sm-browser-morph-target">
${markup}
</div>
<script>window.requestAnimationFrame = undefined; window.__folioSmErrors = []; window.addEventListener("error", (event) => window.__folioSmErrors.push(String(event.message || event.error || event)));</script>
<script>${runtime}</script>
</body></html>`;
    const browser = await launchChromiumHtml(html, {
      chromiumBin: chromium,
      profilePrefix: "folio-sm-morph-media-integration-",
      commandTimeoutMs: 15000,
    });
    try {
      const originalD = await browser.evaluate('document.querySelector("[data-folio-morph-geometry]").getAttribute("d")');
      // The State Machine runtime clamps each call to 100ms; advance four bounded ticks for 400ms.
      for (let tick = 0; tick < 4; tick += 1) {
        await browser.evaluate("window.__FOLIO_SM__.step(100)");
      }
      const animated = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        const geometry = root.querySelector("[data-folio-morph-geometry]");
        const clip = root.querySelector("[data-folio-morph-clip]");
        const media = root.querySelector("g[clip-path]");
        return {
          geometryD: geometry && geometry.getAttribute("d"),
          clipD: clip && clip.querySelector("path")?.getAttribute("d"),
          mediaRef: media && media.getAttribute("clip-path"),
        };
      })()`);
      expect(animated.geometryD).not.toBe(originalD);
      expect(animated.clipD).toBe(animated.geometryD);
      expect(animated.mediaRef).toBe("url(#sm-browser-media--mediaclip--sm-browser-morph-target)");

      await browser.evaluate("window.__FOLIO_SM__.setParameter(\"sm-browser-morph-machine\", \"open\", true); window.__FOLIO_SM__.step(100)");
      const crossFade = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        const baseMedia = root.querySelector("g[clip-path]");
        const fadeMedia = root.querySelector("[data-folio-morph-fade-group]");
        const baseClip = root.querySelector("[data-folio-morph-clip] path");
        const fadeClip = root.querySelector("[data-folio-morph-fade-clip] path");
        const skinPaths = Array.from(root.querySelectorAll("[data-folio-path-skin-main]"))
          .filter((path) => !path.closest("defs") && !path.closest("clipPath"));
        const baseSkinPath = skinPaths.find((path) => !path.hasAttribute("data-folio-morph-fade"));
        const fadeSkinPath = skinPaths.find((path) => path.hasAttribute("data-folio-morph-fade"));
        return {
          baseMediaRef: baseMedia && baseMedia.getAttribute("clip-path"),
          fadeMediaRef: fadeMedia && fadeMedia.getAttribute("clip-path"),
          baseMediaOpacity: Number(baseMedia && baseMedia.style.opacity || 1),
          fadeMediaOpacity: Number(fadeMedia && fadeMedia.style.opacity || 0),
          baseClipD: baseClip && baseClip.getAttribute("d"),
          fadeClipD: fadeClip && fadeClip.getAttribute("d"),
          baseSkinD: baseSkinPath && baseSkinPath.getAttribute("d"),
          fadeSkinD: fadeSkinPath && fadeSkinPath.getAttribute("d"),
          baseSkinSourceD: baseSkinPath && baseSkinPath.__folioPathSkinSourceD,
          fadeSkinSourceD: fadeSkinPath && fadeSkinPath.__folioPathSkinSourceD,
          clipCloneCount: root.querySelectorAll("[data-folio-morph-fade-clip]").length,
          runtimeErrors: window.__folioSmErrors,
        };
      })()`);
      expect(crossFade.baseMediaRef).toBe(animated.mediaRef);
      expect(crossFade.fadeMediaRef).toContain("--folio-morph-fade-");
      expect(crossFade.baseMediaOpacity).toBeGreaterThan(0);
      expect(crossFade.baseMediaOpacity).toBeLessThan(1);
      expect(crossFade.fadeMediaOpacity).toBeGreaterThan(0);
      expect(crossFade.fadeMediaOpacity).toBeLessThan(1);
      expect(crossFade.baseClipD).not.toBe(crossFade.fadeClipD);
      expect(crossFade.baseSkinSourceD).toBe(crossFade.baseSkinD);
      expect(crossFade.fadeSkinSourceD).toBe(crossFade.fadeSkinD);
      expect(crossFade.baseSkinSourceD).not.toBe(crossFade.fadeSkinSourceD);
      expect(crossFade.clipCloneCount).toBe(1);
      expect(crossFade.runtimeErrors).toEqual([]);

      await browser.evaluate("window.__FOLIO_SM__.step(100)");
      const cleaned = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        const media = root.querySelector("g[clip-path]");
        return {
          fadeGroups: root.querySelectorAll("[data-folio-morph-fade-group]").length,
          fadeClips: root.querySelectorAll("[data-folio-morph-fade-clip]").length,
          mediaOpacity: media.style.opacity,
          mediaClip: media.getAttribute("clip-path"),
        };
      })()`);
      expect(cleaned.fadeGroups).toBe(0);
      expect(cleaned.fadeClips).toBe(0);
      expect(cleaned.mediaOpacity).toBe("");
      expect(cleaned.mediaClip).toBe(animated.mediaRef);
    } finally {
      await browser.close();
    }
  }, 45000);

  it.skipIf(!chromium)("applies additive Morph as a weighted delta from the base path geometry", async () => {
    const overrideRuntime = buildMorphBrowserFixture(1, 1, "override");
    const additiveRuntime = buildMorphBrowserFixture(0.25, 1, "additive");
    const html = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div data-folio-id="sm-browser-morph-target">
  <svg width="200" height="120" viewBox="0 0 200 120">
    <path data-folio-morph-path="true" d="${BASE_D}" fill="#2563EB"></path>
  </svg>
</div>
<script>window.requestAnimationFrame = undefined; window.__folioSmErrors = []; window.addEventListener("error", (event) => window.__folioSmErrors.push(String(event.message || event.error || event)));</script>
<script>${overrideRuntime}</script>
<script>
  window.__FOLIO_SM__.step(0);
  const sourcePath = document.querySelector("[data-folio-morph-path]");
  sourcePath.__folioSmMorphOriginal.d = sourcePath.getAttribute("d");
  window.__folioSmMorphBaseD = sourcePath.getAttribute("d");
</script>
<script>${additiveRuntime}</script>
</body></html>`;
    const browser = await launchChromiumHtml(html, {
      chromiumBin: chromium,
      profilePrefix: "folio-sm-morph-additive-",
      commandTimeoutMs: 15000,
    });
    try {
      // The State Machine runtime clamps each call to 100ms; advance four bounded ticks for 400ms.
      for (let tick = 0; tick < 4; tick += 1) {
        await browser.evaluate("window.__FOLIO_SM__.step(100)");
      }
      const additiveResult = await browser.evaluate(`(() => ({
        baseD: window.__folioSmMorphBaseD,
        resultD: document.querySelector("[data-folio-morph-path]").getAttribute("d"),
        runtimeErrors: window.__folioSmErrors,
      }))()`);
      expect(additiveResult.resultD).not.toBe(additiveResult.baseD);
      expect(additiveResult.runtimeErrors).toEqual([]);

      const injected = `(() => { const script = document.createElement("script"); script.textContent = ${JSON.stringify(overrideRuntime)}; document.body.appendChild(script); })()`;
      await browser.evaluate(injected);
      // Match the four 100ms ticks used by the additive runtime above.
      for (let tick = 0; tick < 4; tick += 1) {
        await browser.evaluate("window.__FOLIO_SM__.step(100)");
      }
      const expected = await browser.evaluate(`(() => {
        const baseD = window.__folioSmMorphBaseD;
        const targetD = document.querySelector("[data-folio-morph-path]").getAttribute("d");
        const pattern = /[-+]?(?:\\d*\\.?\\d+)(?:[eE][-+]?\\d+)?/g;
        const baseValues = baseD.match(pattern) || [];
        const targetValues = targetD.match(pattern) || [];
        if (baseValues.length !== targetValues.length || baseD.replace(pattern, "#") !== targetD.replace(pattern, "#")) return null;
        let index = 0;
        return baseD.replace(pattern, () => {
          const value = Number(baseValues[index]) + (Number(targetValues[index]) - Number(baseValues[index])) * 0.25;
          index += 1;
          return String(Math.round(value * 100) / 100);
        });
      })()`);
      expect(expected).toBeTruthy();
      expect(additiveResult.resultD).toBe(expected);
    } finally {
      await browser.close();
    }
  }, 45000);

  it.skipIf(!chromium)("honors a fractional Morph State Machine layer weight from rest geometry", async () => {
    const runtime = buildMorphBrowserFixture(0.25);
    const html = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div data-folio-id="sm-browser-morph-target">
  <svg width="200" height="120" viewBox="0 0 200 120">
    <defs><clipPath id="morph-clip" data-folio-morph-clip="true"><path d="${BASE_D}" clip-rule="nonzero"></path></clipPath></defs>
    <path data-folio-morph-path="true" d="${BASE_D}" fill="#2563EB" clip-path="url(#morph-clip)"></path>
    <path data-folio-trim-contour="0" d="${BASE_D}" fill="none" stroke="#1D4ED8" stroke-width="3"></path>
  </svg>
</div>
<script>window.requestAnimationFrame = undefined; window.__folioSmErrors = []; window.addEventListener("error", (event) => window.__folioSmErrors.push(String(event.message || event.error || event)));</script>
<script>${runtime}</script>
</body></html>`;
    const browser = await launchChromiumHtml(html, {
      chromiumBin: chromium,
      profilePrefix: "folio-sm-morph-layer-weight-",
      commandTimeoutMs: 15000,
    });
    try {
      await browser.evaluate("window.__FOLIO_SM__.step(400)");
      const state = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        const base = root.querySelector("[data-folio-morph-path]");
        const fade = root.querySelector("[data-folio-morph-fade]");
        const baseTrim = root.querySelector("[data-folio-trim-contour]");
        const fadeTrim = root.querySelector("[data-folio-morph-fade-trim]");
        const baseClip = root.querySelector("[data-folio-morph-clip] path");
        const fadeClip = root.querySelector("[data-folio-morph-fade-clip] path");
        return {
          baseD: base.getAttribute("d"),
          fadeD: fade && fade.getAttribute("d"),
          baseOpacity: Number(base.style.opacity),
          fadeOpacity: fade ? Number(fade.style.opacity) : NaN,
          baseTrimOpacity: Number(baseTrim.style.opacity),
          fadeTrimOpacity: fadeTrim ? Number(fadeTrim.style.opacity) : NaN,
          baseClipD: baseClip.getAttribute("d"),
          fadeClipD: fadeClip && fadeClip.getAttribute("d"),
          runtimeErrors: window.__folioSmErrors,
        };
      })()`);
      expect(state.baseD).toBe(BASE_D);
      expect(state.fadeD).not.toBe(BASE_D);
      expect(state.baseOpacity).toBeCloseTo(0.75, 2);
      expect(state.fadeOpacity).toBeCloseTo(0.25, 2);
      expect(state.baseTrimOpacity).toBeCloseTo(0.75, 2);
      expect(state.fadeTrimOpacity).toBeCloseTo(0.25, 2);
      expect(state.baseClipD).toBe(BASE_D);
      expect(state.fadeClipD).not.toBe(BASE_D);
      expect(state.runtimeErrors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 45000);

  it.skipIf(!chromium)("preserves N-way Morph layers produced inside a 2D Blend State", async () => {
    const runtime = buildMorph2DBrowserFixture();
    const html = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div data-folio-id="sm-browser-morph-target">
  <svg width="200" height="120" viewBox="0 0 200 120">
    <path data-folio-morph-path="true" d="${BASE_D}" fill="#2563EB"></path>
  </svg>
</div>
<script>window.requestAnimationFrame = undefined; window.__folioSmErrors = []; window.addEventListener("error", (event) => window.__folioSmErrors.push(String(event.message || event.error || event)));</script>
<script>${runtime}</script>
</body></html>`;
    const browser = await launchChromiumHtml(html, {
      chromiumBin: chromium,
      profilePrefix: "folio-sm-morph-blend2d-",
      commandTimeoutMs: 15000,
    });
    try {
      await browser.evaluate("window.__FOLIO_SM__.step(400)");
      const state = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        const base = root.querySelector("[data-folio-morph-path]");
        const layers = [base, ...root.querySelectorAll("[data-folio-morph-fade]")];
        return {
          pathCount: layers.length,
          paths: layers.map((path) => path.getAttribute("d")),
          opacityTotal: layers.reduce((sum, path) => sum + Number(path.style.opacity || 1), 0),
          errors: window.__folioSmErrors,
        };
      })()`);
      expect(state.pathCount).toBe(3);
      expect(new Set(state.paths).size).toBe(3);
      expect(state.opacityTotal).toBeCloseTo(1, 2);
      expect(state.errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 45000);

  it.skipIf(!chromium)("preserves per-layer corner radii and point types in an N-way 2D Morph Blend while retaining raw Path Skinning geometry", async () => {
    const runtime = buildMorph2DBrowserFixture(true);
    const html = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div data-folio-id="sm-browser-morph-target">
  <svg width="200" height="120" viewBox="0 0 200 120">
    <path data-folio-morph-path="true" d="${BASE_D}" fill="#2563EB"></path>
    <path data-folio-morph-path="true" data-folio-path-skin-bound="true" d="${BASE_D}" fill="#1D4ED8"></path>
  </svg>
</div>
<script>window.requestAnimationFrame = undefined; window.__folioSmErrors = []; window.addEventListener("error", (event) => window.__folioSmErrors.push(String(event.message || event.error || event)));</script>
<script>${runtime}</script>
</body></html>`;
    const browser = await launchChromiumHtml(html, {
      chromiumBin: chromium,
      profilePrefix: "folio-sm-morph-blend2d-rounded-sidecars-",
      commandTimeoutMs: 15000,
    });
    try {
      // The browser runtime caps a single step at 100ms; advance to the intended 400ms sample.
      for (let tick = 0; tick < 4; tick += 1) {
        await browser.evaluate("window.__FOLIO_SM__.step(100)");
      }
      const state = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        const targets = Array.from(root.querySelectorAll("[data-folio-morph-path]"));
        const visibleBase = targets.find((path) => path.getAttribute("data-folio-path-skin-bound") !== "true");
        const skinnedBase = targets.find((path) => path.getAttribute("data-folio-path-skin-bound") === "true");
        const collect = (base) => base ? [base, ...(base.__folioSmMorphStackState?.clones || [])] : [];
        const visibleLayers = collect(visibleBase);
        const skinnedLayers = collect(skinnedBase);
        const countSegments = (d) => (typeof d === "string" ? (d.match(/ C /g) || []).length : -1);
        return {
          visibleSegmentCounts: visibleLayers.map((path) => countSegments(path.getAttribute("d"))).sort((a, b) => a - b),
          visibleOpacityTotal: visibleLayers.reduce((sum, path) => sum + Number(path.style.opacity || 1), 0),
          skinnedSegmentCounts: skinnedLayers.map((path) => countSegments(path.getAttribute("d"))).sort((a, b) => a - b),
          skinnedSourceSegmentCounts: skinnedLayers.map((path) => countSegments(path.__folioPathSkinSourceD)).sort((a, b) => a - b),
          skinnedRadii: skinnedLayers.map((path) => path.__folioPathSkinCornerRadii),
          skinnedPointTypes: skinnedLayers.map((path) => path.__folioPathSkinPointTypes),
          skinnedOpacityTotal: skinnedLayers.reduce((sum, path) => sum + Number(path.style.opacity || 1), 0),
          runtimeErrors: window.__folioSmErrors,
        };
      })()`);
      expect(state.visibleSegmentCounts).toEqual([4, 5, 6]);
      expect(state.visibleOpacityTotal).toBeCloseTo(1, 2);
      expect(state.skinnedSegmentCounts).toEqual([3, 4, 5]);
      expect(state.skinnedSourceSegmentCounts).toEqual([3, 4, 5]);
      expect(state.skinnedRadii.map((radii) => radii?.length).sort((a, b) => a - b)).toEqual([3, 4, 5]);
      expect(state.skinnedRadii.every((radii) => Array.isArray(radii) && Math.abs(radii[1] - 3.2) < 0.15), JSON.stringify(state.skinnedRadii)).toBe(true);
      expect(state.skinnedPointTypes.map((types) => types?.length).sort((a, b) => a - b)).toEqual([3, 4, 5]);
      expect(state.skinnedPointTypes.every((types) => Array.isArray(types) && types.every((type) => type === "c")), JSON.stringify(state.skinnedPointTypes)).toBe(true);
      expect(state.skinnedOpacityTotal).toBeCloseTo(1, 2);
      expect(state.runtimeErrors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 45000);
  it.skipIf(!chromium)("preserves three incompatible weighted Morph layers and cleans every generated path, clip, Trim, and media clone", async () => {
    const runtime = buildMorphBrowserFixture(0.35, 3);
    const mediaProbeRuntime = runtime
      .replace(
        'var baseTargets = el.querySelectorAll("[clip-path]");',
        'var baseTargets = el.querySelectorAll("[clip-path]"); el.__folioSmMorphMediaProbe = { targetCount: baseTargets.length, candidates: [] };',
      )
      .replace(
        "var target = baseTargets[ti];",
        'var target = baseTargets[ti]; var probe = { tag: target && target.tagName, id: target && target.id, clipPath: target && target.getAttribute("clip-path"), stackClone: target && target.getAttribute("data-folio-sm-morph-stack-clone"), morphPath: target && target.getAttribute("data-folio-morph-path"), fadePath: target && target.getAttribute("data-folio-morph-fade") }; el.__folioSmMorphMediaProbe.candidates.push(probe);',
      )
      .replace(
        'if (!target || target.getAttribute("data-folio-sm-morph-stack-clone") != null || target.getAttribute("data-folio-morph-path") != null || target.getAttribute("data-folio-morph-fade") != null) continue;',
        'if (!target || target.getAttribute("data-folio-sm-morph-stack-clone") != null || target.getAttribute("data-folio-morph-path") != null || target.getAttribute("data-folio-morph-fade") != null) { probe.skip = "generated-or-missing"; continue; }',
      )
      .replace(
        'if (!refMatch || !clipMap[refMatch[1]]) continue;',
        'if (!refMatch || !clipMap[refMatch[1]]) { probe.skip = "clip-map-miss"; probe.ref = ref; probe.mapKeys = Object.keys(clipMap); continue; } probe.matched = true; probe.mapCloneCount = clipMap[refMatch[1]].clones.length;',
      )
      .replace(
        "mediaState.clones.push(mediaClone);",
        "mediaState.clones.push(mediaClone); probe.cloneCount = mediaState.clones.length;",
      );
    if (mediaProbeRuntime === runtime || !mediaProbeRuntime.includes("__folioSmMorphMediaProbe")) {
      throw new Error("Morph media probe could not instrument the generated runtime.");
    }
    const html = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div data-folio-id="sm-browser-morph-target">
  <svg width="200" height="120" viewBox="0 0 200 120">
    <defs><clipPath id="morph-clip" data-folio-morph-clip="true"><path d="${BASE_D}" clip-rule="nonzero"></path></clipPath></defs>
    <path data-folio-morph-path="true" d="${BASE_D}" fill="#2563EB" clip-path="url(#morph-clip)"></path>
    <path data-folio-trim-contour="0" d="${BASE_D}" fill="none" stroke="#1D4ED8" stroke-width="3"></path>
    <g id="morph-media" clip-path="url(#morph-clip)"><rect x="0" y="0" width="200" height="120" fill="#38BDF8"></rect></g>
  </svg>
</div>
<script>window.requestAnimationFrame = undefined; window.__folioSmErrors = []; window.addEventListener("error", (event) => window.__folioSmErrors.push(String(event.message || event.error || event)));</script>
<script>${mediaProbeRuntime}</script>
</body></html>`;
    const browser = await launchChromiumHtml(html, {
      chromiumBin: chromium,
      profilePrefix: "folio-sm-morph-layer-stack-",
      commandTimeoutMs: 15000,
    });
    try {
      await browser.evaluate("window.__FOLIO_SM__.step(400)");
      const composed = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        const path = root.querySelector("[data-folio-morph-path]");
        const pathLayers = [path, ...root.querySelectorAll("[data-folio-morph-fade]")];
        const trimLayers = [...root.querySelectorAll("[data-folio-trim-contour]"), ...root.querySelectorAll("[data-folio-morph-fade-trim]")];
        const mediaLayers = [root.querySelector("#morph-media"), ...root.querySelectorAll("[data-folio-morph-fade-group]")];
        return {
          pathCount: pathLayers.length,
          pathDs: pathLayers.map((item) => item.getAttribute("d")),
          pathOpacityTotal: pathLayers.reduce((sum, item) => sum + Number(item.style.opacity || 1), 0),
          clipCloneCount: root.querySelectorAll("[data-folio-morph-fade-clip]").length,
          trimCloneCount: root.querySelectorAll("[data-folio-morph-fade-trim]").length,
          mediaCount: mediaLayers.length,
          mediaOpacityTotal: mediaLayers.reduce((sum, item) => sum + Number(item.style.opacity || 1), 0),
          mediaProbe: root.__folioSmMorphMediaProbe ?? null,
          mediaCandidates: [...root.querySelectorAll("[clip-path]")].map((item) => {
            const clipPath = item.getAttribute("clip-path") || "";
            const clipMatch = clipPath.match(/url\\(#([^)]*)\\)/);
            const clipId = clipMatch?.[1] ?? null;
            const clipEntry = clipId ? root.__folioSmMorphStackClipMap?.[clipId] : null;
            return {
            tag: item.tagName,
            id: item.id,
            clipPath,
            clipId,
            clipMapHit: Boolean(clipEntry),
            clipMapCloneCount: clipEntry?.clones?.length ?? null,
            stackClone: item.getAttribute("data-folio-sm-morph-stack-clone"),
            morphPath: item.getAttribute("data-folio-morph-path"),
            fadePath: item.getAttribute("data-folio-morph-fade"),
            stateCloneCount: item.__folioSmMorphStackState?.clones?.length ?? null,
            cloneParents: item.__folioSmMorphStackState?.clones?.map((clone) => clone?.parentNode?.nodeName ?? null) ?? null,
            };
          }),
          morphClipMap: root.__folioSmMorphStackClipMap
            ? Object.fromEntries(Object.entries(root.__folioSmMorphStackClipMap).map(([id, item]) => [id, {
                baseAttached: Boolean(item.base?.parentNode),
                cloneCount: item.clones?.length ?? 0,
                cloneIds: item.clones?.map((clone) => clone?.id ?? clone?.node?.id ?? null) ?? [],
              }]))
            : null,
          stackCloneCount: root.querySelectorAll("[data-folio-sm-morph-stack-clone]").length,
          runtimeErrors: window.__folioSmErrors,
          stateMachines: window.__FOLIO_SM__.getSnapshots(),
          machineDiagnostics: window.__FOLIO_SM__.getTrackDiagnostics(),
          morphSource: root.querySelector("[data-folio-morph-path]").getAttribute("d"),
        };
      })()`);
      expect(composed.pathCount, JSON.stringify(composed)).toBe(4);
      expect(new Set(composed.pathDs).size).toBe(4);
      expect(composed.pathOpacityTotal).toBeCloseTo(1, 2);
      expect(composed.clipCloneCount).toBe(3);
      expect(composed.trimCloneCount).toBeGreaterThanOrEqual(3);
      expect(composed.mediaCount, JSON.stringify(composed)).toBe(4);
      expect(composed.mediaOpacityTotal).toBeCloseTo(1, 2);
      expect(composed.stackCloneCount).toBeGreaterThanOrEqual(9);
      expect(composed.runtimeErrors).toEqual([]);

      for (const machineId of ["sm-browser-morph-machine", "sm-browser-morph-machine-1", "sm-browser-morph-machine-2"]) {
        await browser.evaluate(`window.__FOLIO_SM__.setParameter("${machineId}", "open", true); window.__FOLIO_SM__.step(200)`);
      }
      const restored = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        return {
          morphD: root.querySelector("[data-folio-morph-path]").getAttribute("d"),
          trimD: root.querySelector("[data-folio-trim-contour]").getAttribute("d"),
          mediaRef: root.querySelector("#morph-media").getAttribute("clip-path"),
          pathClones: root.querySelectorAll("[data-folio-morph-fade]").length,
          clipClones: root.querySelectorAll("[data-folio-morph-fade-clip]").length,
          trimClones: root.querySelectorAll("[data-folio-morph-fade-trim]").length,
          mediaClones: root.querySelectorAll("[data-folio-morph-fade-group]").length,
          stackClones: root.querySelectorAll("[data-folio-sm-morph-stack-clone]").length,
          runtimeErrors: window.__folioSmErrors,
        };
      })()`);
      expect(restored.morphD).toBe(BASE_D);
      expect(restored.trimD).toBe(BASE_D);
      expect(restored.mediaRef).toBe("url(#morph-clip)");
      expect(restored.pathClones).toBe(0);
      expect(restored.clipClones).toBe(0);
      expect(restored.trimClones).toBe(0);
      expect(restored.mediaClones).toBe(0);
      expect(restored.stackClones).toBe(0);
      expect(restored.runtimeErrors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 45000);

  it.skipIf(!chromium)("cross-fades incompatible state geometry and keeps compound Trim + SVG clips synchronized", async () => {
    const runtime = buildMorphBrowserFixture();
    const html = `<!doctype html>
<html><head><meta charset="utf-8"></head><body>
<div data-folio-id="sm-browser-morph-target">
  <svg width="200" height="120" viewBox="0 0 200 120">
    <defs><clipPath id="morph-clip" data-folio-morph-clip="true"><path d="${BASE_D}" clip-rule="nonzero"></path></clipPath></defs>
    <path data-folio-morph-path="true" d="${BASE_D}" fill="#2563EB" fill-rule="nonzero" clip-path="url(#morph-clip)"></path>
    <path data-folio-trim-contour="0" d="${BASE_D}" fill="none" stroke="#1D4ED8" stroke-width="3"></path>
  </svg>
</div>
<script>window.requestAnimationFrame = undefined; window.__folioSmErrors = []; window.addEventListener("error", (event) => window.__folioSmErrors.push(String(event.message || event.error || event)));</script>
<script>${runtime}</script>
</body></html>`;
    const browser = await launchChromiumHtml(html, {
      chromiumBin: chromium,
      profilePrefix: "folio-sm-morph-browser-",
      commandTimeoutMs: 15000,
    });
    try {
      const ready = await browser.evaluate('Boolean(window.__FOLIO_SM__ && document.querySelector("[data-folio-id=sm-browser-morph-target]"))');
      expect(ready).toBe(true);
      await browser.evaluate("window.__FOLIO_SM__.step(400)");
      const animated = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        return {
          morphD: root.querySelector("[data-folio-morph-path]").getAttribute("d"),
          fillRule: root.querySelector("[data-folio-morph-path]").getAttribute("fill-rule"),
          clipD: root.querySelector("[data-folio-morph-clip] path").getAttribute("d"),
          clipRule: root.querySelector("[data-folio-morph-clip] path").getAttribute("clip-rule"),
          trimDs: Array.from(root.querySelectorAll("[data-folio-trim-contour]")).map((path) => path.getAttribute("d")),
          morphSubpathCount: (root.querySelector("[data-folio-morph-path]").getAttribute("d").match(/M /g) || []).length,
        };
      })()`);
      expect(animated.morphD).not.toBe(BASE_D);
      expect(animated.fillRule).toBe("evenodd");
      expect(animated.clipD).toBe(animated.morphD);
      expect(animated.clipRule).toBe("evenodd");
      expect(animated.morphSubpathCount).toBe(2);
      expect(animated.trimDs).toHaveLength(2);
      expect(animated.trimDs.every((path) => path && path !== BASE_D)).toBe(true);

      await browser.evaluate("window.__FOLIO_SM__.setParameter(\"sm-browser-morph-machine\", \"open\", true); window.__FOLIO_SM__.step(100)");
      const crossFade = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        const path = root.querySelector("[data-folio-morph-path]");
        return {
          opacity: Number(path.style.opacity),
          fillRule: path.getAttribute("fill-rule"),
          cloneFillRule: root.querySelector("[data-folio-morph-fade]")?.getAttribute("fill-rule"),
          cloneCount: root.querySelectorAll("[data-folio-morph-fade]").length,
          clipD: root.querySelector("[data-folio-morph-clip] path").getAttribute("d"),
          clipCloneD: root.querySelector("[data-folio-morph-fade-clip] path")?.getAttribute("d"),
          clipCloneCount: root.querySelectorAll("[data-folio-morph-fade-clip]").length,
          baseClipRef: path.getAttribute("clip-path"),
          fadeClipRef: root.querySelector("[data-folio-morph-fade]")?.getAttribute("clip-path"),
          trimCloneDs: Array.from(root.querySelectorAll("[data-folio-morph-fade-trim]")).map((item) => item.getAttribute("d")),
        };
      })()`);
      expect(crossFade.opacity).toBeGreaterThan(0);
      expect(crossFade.opacity).toBeLessThan(1);
      expect(crossFade.fillRule).toBe("evenodd");
      expect(crossFade.cloneFillRule).toBe("nonzero");
      expect(crossFade.cloneCount).toBe(1);
      expect(crossFade.clipD).not.toBe(BASE_D);
      expect(crossFade.clipCloneD).toBe(BASE_D);
      expect(crossFade.clipCloneCount).toBe(1);
      expect(crossFade.baseClipRef).toBe("url(#morph-clip)");
      expect(crossFade.fadeClipRef).toContain("--folio-morph-fade-");
      expect(crossFade.trimCloneDs).toHaveLength(2);
      expect(crossFade.trimCloneDs[0]).toBe(BASE_D);

      await browser.evaluate("window.__FOLIO_SM__.step(100)");
      const restored = await browser.evaluate(`(() => {
        const root = document.querySelector("[data-folio-id=sm-browser-morph-target]");
        const path = root.querySelector("[data-folio-morph-path]");
        return {
          morphD: path.getAttribute("d"),
          fillRule: path.getAttribute("fill-rule"),
          clipD: root.querySelector("[data-folio-morph-clip] path").getAttribute("d"),
          clipRule: root.querySelector("[data-folio-morph-clip] path").getAttribute("clip-rule"),
          trimDs: Array.from(root.querySelectorAll("[data-folio-trim-contour]")).map((item) => item.getAttribute("d")),
          opacity: path.style.opacity,
          cloneCount: root.querySelectorAll("[data-folio-morph-fade]").length,
          clipCloneCount: root.querySelectorAll("[data-folio-morph-fade-clip]").length,
          trimCloneCount: root.querySelectorAll("[data-folio-morph-fade-trim]").length,
          runtimeErrors: window.__folioSmErrors,
        };
      })()`);
      expect(restored.morphD).toBe(BASE_D);
      expect(restored.fillRule).toBe("nonzero");
      expect(restored.clipD).toBe(BASE_D);
      expect(restored.clipRule).toBe("nonzero");
      expect(restored.trimDs).toEqual([BASE_D]);
      expect(restored.opacity).toBe("");
      expect(restored.cloneCount).toBe(0);
      expect(restored.clipCloneCount).toBe(0);
      expect(restored.trimCloneCount).toBe(0);
      expect(restored.runtimeErrors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 45000);
});
