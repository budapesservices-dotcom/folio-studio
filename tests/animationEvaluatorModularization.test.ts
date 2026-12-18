import { describe, expect, it } from 'vitest';
import {
  ANIMATABLE_PROPERTIES,
  ANIMATABLE_PROPERTY_META,
  MODERN_EFFECT_ANIMATABLE_PROPERTIES,
  MOTION_PATH_POSITION_PROPERTIES,
  MOTION_PRESETS,
  addTrackToClip,
  applyAnimatedPosesToDocument,
  applyAutoKeyFromNodeChange,
  applyMorphPresetInClip,
  applyStaggeredMotionPathInClip,
  applyStaggeredTrimPathInClip,
  buildPresetClipForPage,
  canConvertXYTracksToMotionPath,
  captureNodeKeyframeSnapshot,
  createAnimationClip,
  createMotionPathFromXYTracks,
  createStarterHeroEntranceClip,
  deleteKeyframeFromClip,
  deleteLayerKeyframesAtTimeInClip,
  enableTrimPathInClip,
  evaluateClipAtTime,
  evaluateClipsAtTime,
  evaluateComponentDocumentAtTime,
  evaluateComponentInstanceWithRigsAtTime,
  evaluateComponentPosesAtTime,
  evaluateDocumentClipsAtTime,
  evaluateDocumentWithRigsAtTime,
  evaluateTrackAtTime,
  getAnimatablePropertiesForNode,
  getCoreAnimatablePropertiesForNode,
  getDefaultNodePropertyValue,
  groupClipTracksByNode,
  hasActiveMotionPathForNode,
  hasKeyframeAtTime,
  interpolateColor,
  interpolateHexColor,
  isPropertyLockedByMotionPath,
  moveLayerKeyframesInClip,
  removeLayerTracksFromClip,
  removeMotionPathFromClip,
  removeTrackFromClip,
  setNodeTrimModeInClip,
  setSingleChannelKeyframeInClip,
  sortKeyframes,
  togglePropertyKeyframeInClip,
  updateClipSettings,
  updateKeyframeInClip,
  updateLayerKeyframesEasingInClip,
  upsertKeyframeInClip,
  upsertMotionPathInClip,
} from '../src/engines/animation/evaluator';
import { createInitialProject } from '../src/core/document/factory';

const RAW_EVALUATOR_FILES = import.meta.glob<string>(
  '../src/engines/animation/{evaluator.ts,evaluator/*.ts}',
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

const EXPECTED_SUBMODULES = [
  'math.ts',
  'properties.ts',
  'interpolation.ts',
  'poseApplication.ts',
  'clipCrud.ts',
  'keyframeCapture.ts',
  'layerOperations.ts',
  'motionPathAuthoring.ts',
  'trimPathAuthoring.ts',
  'presets.ts',
  'runtimeEvaluation.ts',
  'componentInstanceRuntimeEvaluation.ts',
  'secondaryMotionRuntime.ts',
] as const;

describe('engines/animation/evaluator modularization', () => {
  it('keeps evaluator.ts as a compact barrel and bounds every submodule size', () => {
    const entry = RAW_EVALUATOR_FILES['../src/engines/animation/evaluator.ts'];
    expect(entry).toBeTypeOf('string');
    expect(entry.split('\n').length).toBeLessThan(120);

    for (const file of EXPECTED_SUBMODULES) {
      const subSource = RAW_EVALUATOR_FILES[`../src/engines/animation/evaluator/${file}`];
      expect(subSource, `Expected evaluator submodule src/engines/animation/evaluator/${file}`).toBeTypeOf('string');
      expect(subSource.split('\n').length).toBeLessThan(470);
    }
  });

  it('keeps every evaluator submodule UI-framework-independent and strictly acyclic', () => {
    const graph = new Map<string, string[]>();

    for (const file of EXPECTED_SUBMODULES) {
      const source = RAW_EVALUATOR_FILES[`../src/engines/animation/evaluator/${file}`];
      expect(source).not.toMatch(/from\s+['"]preact/);
      expect(source).not.toMatch(/from\s+['"]react/);
      expect(source).not.toMatch(/app\//);

      const localDeps = [...source.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)].map((m) => `${m[1]}.ts`);
      graph.set(file, localDeps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const hasCycle = (node: string): boolean => {
      if (visiting.has(node)) return true;
      if (visited.has(node)) return false;
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        if (hasCycle(dep)) return true;
      }
      visiting.delete(node);
      visited.add(node);
      return false;
    };

    for (const file of EXPECTED_SUBMODULES) {
      expect(hasCycle(file), `Circular dependency detected at evaluator/${file}`).toBe(false);
    }
  });

  it('preserves all public evaluator exports and unified evaluation parity', () => {
    const exportedFunctions = [
      addTrackToClip,
      applyAnimatedPosesToDocument,
      applyAutoKeyFromNodeChange,
      applyMorphPresetInClip,
      applyStaggeredMotionPathInClip,
      applyStaggeredTrimPathInClip,
      buildPresetClipForPage,
      canConvertXYTracksToMotionPath,
      captureNodeKeyframeSnapshot,
      createAnimationClip,
      createMotionPathFromXYTracks,
      createStarterHeroEntranceClip,
      deleteKeyframeFromClip,
      deleteLayerKeyframesAtTimeInClip,
      enableTrimPathInClip,
      evaluateClipAtTime,
      evaluateClipsAtTime,
      evaluateComponentDocumentAtTime,
      evaluateComponentInstanceWithRigsAtTime,
      evaluateComponentPosesAtTime,
      evaluateDocumentClipsAtTime,
      evaluateDocumentWithRigsAtTime,
      evaluateTrackAtTime,
      getAnimatablePropertiesForNode,
      getCoreAnimatablePropertiesForNode,
      getDefaultNodePropertyValue,
      groupClipTracksByNode,
      hasActiveMotionPathForNode,
      hasKeyframeAtTime,
      interpolateColor,
      interpolateHexColor,
      isPropertyLockedByMotionPath,
      moveLayerKeyframesInClip,
      removeLayerTracksFromClip,
      removeMotionPathFromClip,
      removeTrackFromClip,
      setNodeTrimModeInClip,
      setSingleChannelKeyframeInClip,
      sortKeyframes,
      togglePropertyKeyframeInClip,
      updateClipSettings,
      updateKeyframeInClip,
      updateLayerKeyframesEasingInClip,
      upsertKeyframeInClip,
      upsertMotionPathInClip,
    ];

    expect(ANIMATABLE_PROPERTIES.length).toBeGreaterThan(20);
    expect(MODERN_EFFECT_ANIMATABLE_PROPERTIES.length).toBe(11);
    expect(MOTION_PATH_POSITION_PROPERTIES).toEqual(['x', 'y']);
    expect(MOTION_PRESETS.length).toBe(5);
    expect(ANIMATABLE_PROPERTY_META.opacity.kind).toBe('number');

    for (const fn of exportedFunctions) {
      expect(typeof fn).toBe('function');
    }

    const project = createInitialProject('Evaluator Split Smoke');
    const page = project.pages[0];
    const clip = buildPresetClipForPage(page, 'hero-entrance');
    const result = evaluateDocumentWithRigsAtTime(page.document, [clip], 300);
    expect(result.timeMs).toBe(300);
    expect(result.document.nodes.length).toBe(page.document.nodes.length);
  });
});
