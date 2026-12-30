import { describe, expect, it } from 'vitest';
import {
  MAX_DOCUMENT_DIMENSION,
  MIN_DOCUMENT_DIMENSION,
  NATIVE_COMMAND_RUNTIME_LIMITS,
  isDocumentAddress,
  isNativeNodeRef,
  isRecord,
  isRuntimeCommandDataWithinLimits,
  validateAnimationCreateClipPayload,
  validateAnimationDeleteClipPayload,
  validateAnimationUpdateClipPayload,
  validateAnimationUpdateCustomEasingsPayload,
  validateAppCreatePayload,
  validateAppRenamePayload,
  validateAppSetActivePayload,
  validateAssetUpsertPayload,
  validateCodeUpdateModulesPayload,
  validateComponentCreatePayload,
  validateComponentDeletePayload,
  validateComponentRenamePayload,
  validateComponentSetScopePayload,
  validateComponentSyncDocumentPayload,
  validateComponentUpdateContractPayload,
  validateDocumentSetBackgroundPayload,
  validateDocumentSetSizePayload,
  validateEmptyCommandPayload,
  validateLayerClippingMaskPayload,
  validateLayerGroupPayload,
  validateLayerMoveManyPayload,
  validateLayerMovePayload,
  validateLayerUngroupPayload,
  validateLogicCreateGraphPayload,
  validateLogicDeleteGraphPayload,
  validateLogicUpdateGraphPayload,
  validateNativeCommandEnvelope,
  validateNodeCreatePayload,
  validateNodeDeletePayload,
  validateNodeEditPayload,
  validateNodeRenamePayload,
  validateNodeReplaceManyPayload,
  validateNodeReplacePayload,
  validateNodeSetCanvasStatePayload,
  validateNodeSetPropertiesPayload,
  validateNodeSplitPayload,
  validateNodeTransformPayload,
  validateNodeUpdateManyPayload,
  validatePageCreatePayload,
  validatePageSetActivePayload,
  validateProjectRenamePayload,
  validateProjectReplacePayload,
  validateRigCreatePayload,
  validateRigDeletePayload,
  validateRigUpdatePayload,
  validateSelectionSelectSimilarPayload,
  validateSelectionSetPayload,
  validateStateMachineCreatePayload,
  validateStateMachineDeletePayload,
  validateStateMachineUpdatePayload,
  validateTokensUpdatePayload,
  validatePrototypeScopeUpdatePayload,
} from '../src/core/commands/validation';

const RAW_COMMAND_VALIDATION_FILES = import.meta.glob<string>(
  '../src/core/commands/{validation.ts,validation/*.ts}',
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

const EXPECTED_SUBMODULES = [
  'runtime.ts',
  'envelope.ts',
  'nodeSchema.ts',
  'nodesAndLayers.ts',
  'projectAndComponents.ts',
  'systemsAndAssets.ts',
  'prototypeScope.ts',
] as const;

describe('core/commands/validation modularization', () => {
  it('keeps validation.ts as a compact barrel and bounds every submodule size', () => {
    const entry = RAW_COMMAND_VALIDATION_FILES['../src/core/commands/validation.ts'];
    expect(entry).toBeTypeOf('string');
    expect(entry.split('\n').length).toBeLessThan(120);

    for (const file of EXPECTED_SUBMODULES) {
      const subSource = RAW_COMMAND_VALIDATION_FILES[`../src/core/commands/validation/${file}`];
      expect(subSource, `Expected command validator module src/core/commands/validation/${file}`).toBeTypeOf('string');
      expect(subSource.split('\n').length).toBeLessThan(500);
    }
  });

  it('keeps every command validation submodule framework-independent and strictly acyclic', () => {
    const graph = new Map<string, string[]>();

    for (const file of EXPECTED_SUBMODULES) {
      const source = RAW_COMMAND_VALIDATION_FILES[`../src/core/commands/validation/${file}`];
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
      expect(hasCycle(file), `Circular dependency detected at commands/validation/${file}`).toBe(false);
    }
  });

  it('preserves all public command validator functions, limits, and basic payload validation parity', () => {
    const exportedFunctions = [
      isRuntimeCommandDataWithinLimits,
      isRecord,
      isDocumentAddress,
      isNativeNodeRef,
      validateNativeCommandEnvelope,
      validateProjectRenamePayload,
      validateNodeCreatePayload,
      validateNodeReplacePayload,
      validateNodeTransformPayload,
      validateNodeSetPropertiesPayload,
      validateNodeRenamePayload,
      validateNodeDeletePayload,
      validateNodeSetCanvasStatePayload,
      validateLayerMovePayload,
      validateLayerMoveManyPayload,
      validateLayerGroupPayload,
      validateLayerUngroupPayload,
      validateLayerClippingMaskPayload,
      validateProjectReplacePayload,
      validatePageCreatePayload,
      validatePageSetActivePayload,
      validateAppCreatePayload,
      validateAppSetActivePayload,
      validateAppRenamePayload,
      validateComponentSetScopePayload,
      validateComponentCreatePayload,
      validateDocumentSetBackgroundPayload,
      validateDocumentSetSizePayload,
      validateComponentSyncDocumentPayload,
      validateComponentRenamePayload,
      validateComponentDeletePayload,
      validateNodeReplaceManyPayload,
      validateNodeSplitPayload,
      validateNodeUpdateManyPayload,
      validateNodeEditPayload,
      validateSelectionSetPayload,
      validateSelectionSelectSimilarPayload,
      validateEmptyCommandPayload,
      validateTokensUpdatePayload,
      validatePrototypeScopeUpdatePayload,
      validateComponentUpdateContractPayload,
      validateCodeUpdateModulesPayload,
      validateLogicCreateGraphPayload,
      validateLogicUpdateGraphPayload,
      validateLogicDeleteGraphPayload,
      validateAnimationCreateClipPayload,
      validateAnimationUpdateClipPayload,
      validateAnimationDeleteClipPayload,
      validateAnimationUpdateCustomEasingsPayload,
      validateStateMachineCreatePayload,
      validateStateMachineUpdatePayload,
      validateStateMachineDeletePayload,
      validateRigCreatePayload,
      validateRigUpdatePayload,
      validateRigDeletePayload,
      validateAssetUpsertPayload,
    ];

    expect(NATIVE_COMMAND_RUNTIME_LIMITS.maxDepth).toBe(64);
    expect(MIN_DOCUMENT_DIMENSION).toBe(64);
    expect(MAX_DOCUMENT_DIMENSION).toBe(8192);

    for (const fn of exportedFunctions) {
      expect(typeof fn).toBe('function');
    }

    expect(validateProjectRenamePayload({ name: '  Folio Modular  ' })).toEqual({
      ok: true,
      value: { name: 'Folio Modular' },
    });
    expect(validateDocumentSetSizePayload({ width: 1440.4, height: 900.2 })).toEqual({
      ok: true,
      value: { width: 1440, height: 900 },
    });
    expect(validateEmptyCommandPayload({})).toEqual({ ok: true, value: {} });
  });
});
