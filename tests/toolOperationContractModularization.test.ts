import { describe, expect, it } from 'vitest';
import * as contract from '../src/core/tools/operationContract';
import { createInitialProject } from '../src/core/document/factory';

const RAW_CONTRACT_FILES = import.meta.glob<string>(
  '../src/core/tools/{operationContract.ts,operationContract/*.ts}',
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

const EXPECTED_SUBMODULES = [
  'types.ts',
  'primitives.ts',
  'styleValidation.ts',
  'nodeValidation.ts',
  'factory.ts',
  'envelopeValidation.ts',
] as const;

describe('core/tools/operationContract modularization', () => {
  it('keeps operationContract.ts as a compact barrel and bounds every submodule', () => {
    const entry = RAW_CONTRACT_FILES['../src/core/tools/operationContract.ts'];
    expect(entry).toBeTypeOf('string');
    expect(entry.split('\n').length).toBeLessThan(110);

    for (const file of EXPECTED_SUBMODULES) {
      const content = RAW_CONTRACT_FILES[`../src/core/tools/operationContract/${file}`];
      expect(content, `Expected submodule src/core/tools/operationContract/${file}`).toBeTypeOf('string');
      expect(content.split('\n').length, `${file} should stay bounded`).toBeLessThan(530);
    }
  });

  it('keeps all operationContract submodules framework-independent and strictly acyclic', () => {
    const graph = new Map<string, string[]>();

    for (const file of EXPECTED_SUBMODULES) {
      const content = RAW_CONTRACT_FILES[`../src/core/tools/operationContract/${file}`];
      expect(content, `${file} must not import preact or react`).not.toMatch(
        /from\s+['"](?:preact|react)(?:\/[^'"]*)?['"]/,
      );
      expect(content, `${file} must not import app/ or engines/`).not.toMatch(
        /from\s+['"][^'"]*(?:app|engines)\//,
      );
      expect(content, `${file} must not import the barrel`).not.toMatch(
        /from\s+['"]\.\.\/operationContract['"]/,
      );

      const localDeps = [...content.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)].map(
        (m) => `${m[1]}.ts`,
      );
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
      expect(hasCycle(file), `Circular dependency detected at operationContract/${file}`).toBe(false);
    }
  });

  it('preserves all public exports and envelope creation/validation parity', () => {
    const expectedExports = [
      'TOOL_OPERATION_PROTOCOL',
      'TOOL_OPERATION_VERSION',
      'DESIGN_CANVAS_TOOL_IDS',
      'ANIMATION_CANVAS_TOOL_IDS',
      'CANVAS_TOOL_IDS',
      'isCanvasToolId',
      'isAnimationCanvasToolId',
      'DEFAULT_CANVAS_TOOL_OPTIONS',
      'TOOL_OPERATION_LIMITS',
      'validateDesignNodePayload',
      'getToolOperationCategory',
      'getExpectedCategoryForKind',
      'isDocumentMutationOperation',
      'createToolOperation',
      'extractToolOperationsFromTransition',
      'validateToolOperationPayload',
      'validateToolOperationEnvelope',
      'isToolOperation',
    ] as const;

    for (const symbol of expectedExports) {
      expect(contract[symbol], `Missing export ${symbol}`).toBeDefined();
    }

    const project = createInitialProject('Tool Contract Split Smoke');
    const firstNode = project.pages[0].document.nodes[0];

    const op = contract.createToolOperation('select', 'main', {
      kind: 'transform-nodes',
      nodes: [firstNode],
    });
    expect(contract.isDocumentMutationOperation(op)).toBe(true);
    expect(contract.isToolOperation(op)).toBe(true);
    expect(contract.validateToolOperationEnvelope(op)).toEqual({ ok: true });

    const extracted = contract.extractToolOperationsFromTransition('draw-rect', 'main', {
      createNodes: [firstNode],
      selection: [firstNode.id],
      nextToolId: 'select',
    });
    expect(extracted.map((item) => item.payload.kind)).toEqual([
      'create-nodes',
      'select-nodes',
      'switch-tool',
    ]);
    for (const item of extracted) {
      expect(contract.validateToolOperationEnvelope(item).ok).toBe(true);
    }
  });
});
