import { describe, expect, it } from 'vitest';
import {
  SEMANTIC_HTML_TAGS,
  freezeImmutableGraph,
  isAnimationClip,
  isAnimationClipList,
  isAnimationEasing,
  isAnimationStateMachine,
  isAnimationStateMachineList,
  isBorderSideStyle,
  isBorderSidesConfig,
  isCodeModuleList,
  isCodeModuleRecord,
  isComponentSlotsList,
  isComponentVariantsList,
  isCornerRadiiConfig,
  isCustomEasingPresetList,
  isDeeplyFrozenGraph,
  isDesignTokenCollection,
  isLogicFrame,
  isLogicFramePreset,
  isLogicGraph,
  isLogicNetworkSettings,
  isLogicVariableDefinition,
  isNodeCssFilters,
  isNodeLayoutChildConfig,
  isNodeLayoutConfig,
  isNodeStateOverrides,
  isNodeTokenBindings,
  isNodeTransitionConfig,
  isResponsiveOverrides,
  isRigDefinition,
  isRigList,
  isSafeAnimationColorValue,
  markValidatedFrozenProject,
  requireValidProject,
  requireValidProjectV1,
  validateComponentGraphAcyclic,
  validateProject,
  validateProjectIncremental,
  validateProjectV1,
} from '../src/core/document/validation';
import { createInitialProject } from '../src/core/document/factory';

const RAW_VALIDATION_FILES = import.meta.glob<string>('../src/core/document/{validation.ts,validation/*.ts}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const EXPECTED_SUBMODULES = [
  'primitives.ts',
  'layoutAndStyle.ts',
  'rig.ts',
  'logic.ts',
  'assetsAndCode.ts',
  'nodesAndDocument.ts',
  'componentCollections.ts',
  'animation.ts',
  'phonemeTimeline.ts',
  'stateMachine.ts',
  'stateMachineInput.ts',
  'crossChecks.ts',
] as const;

describe('core/document/validation modularization', () => {
  it('keeps validation.ts focused and every validation submodule bounded in size', () => {
    const entry = RAW_VALIDATION_FILES['../src/core/document/validation.ts'];
    expect(entry).toBeTypeOf('string');
    expect(entry.split('\n').length).toBeLessThan(700);

    for (const file of EXPECTED_SUBMODULES) {
      const subSource = RAW_VALIDATION_FILES[`../src/core/document/validation/${file}`];
      expect(subSource, `Expected validator module src/core/document/validation/${file}`).toBeTypeOf('string');
      expect(subSource.split('\n').length).toBeLessThan(460);
    }
  });

  it('keeps every validation submodule framework-independent and strictly acyclic', () => {
    const graph = new Map<string, string[]>();

    for (const file of EXPECTED_SUBMODULES) {
      const source = RAW_VALIDATION_FILES[`../src/core/document/validation/${file}`];
      expect(source).not.toMatch(/from\s+['"]preact/);
      expect(source).not.toMatch(/from\s+['"]react/);
      expect(source).not.toMatch(/engines\/|app\//);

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
      expect(hasCycle(file), `Circular dependency detected at validation/${file}`).toBe(false);
    }
  });

  it('preserves all public validator exports and incremental frozen validation parity', () => {
    const exportedFunctions = [
      freezeImmutableGraph,
      isDeeplyFrozenGraph,
      markValidatedFrozenProject,
      isBorderSideStyle,
      isBorderSidesConfig,
      isCornerRadiiConfig,
      isNodeTransitionConfig,
      isNodeStateOverrides,
      isNodeCssFilters,
      isNodeLayoutConfig,
      isNodeLayoutChildConfig,
      isResponsiveOverrides,
      isNodeTokenBindings,
      isDesignTokenCollection,
      isComponentVariantsList,
      isComponentSlotsList,
      isRigDefinition,
      isRigList,
      isLogicVariableDefinition,
      isLogicNetworkSettings,
      isLogicGraph,
      isLogicFrame,
      isLogicFramePreset,
      isCodeModuleRecord,
      isCodeModuleList,
      isAnimationEasing,
      isCustomEasingPresetList,
      isSafeAnimationColorValue,
      isAnimationClip,
      isAnimationClipList,
      isAnimationStateMachine,
      isAnimationStateMachineList,
      validateComponentGraphAcyclic,
      validateProjectV1,
      validateProject,
      validateProjectIncremental,
      requireValidProject,
      requireValidProjectV1,
    ];

    expect(SEMANTIC_HTML_TAGS.has('section')).toBe(true);
    for (const fn of exportedFunctions) {
      expect(typeof fn).toBe('function');
    }

    const project = freezeImmutableGraph(createInitialProject('Validation Split Smoke'));
    expect(isDeeplyFrozenGraph(project)).toBe(true);
    const fullResult = validateProject(project);
    expect(fullResult.ok).toBe(true);
    const incResult = validateProjectIncremental(project, project);
    expect(incResult.ok).toBe(true);
    expect(requireValidProject(project)).toBe(project);
  });
});
