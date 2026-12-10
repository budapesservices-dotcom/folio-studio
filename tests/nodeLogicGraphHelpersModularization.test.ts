import { describe, expect, it } from 'vitest';
import * as helpers from '../src/app/workspace/nodeLogicGraphHelpers';
import { createInitialProject } from '../src/core/document/factory';

const RAW_HELPER_FILES = import.meta.glob<string>(
  '../src/app/workspace/{nodeLogicGraphHelpers.ts,nodeLogic/*.ts}',
  {
    query: '?raw',
    import: 'default',
    eager: true,
  },
);

const SUBMODULES = [
  'geometry.ts',
  'connections.ts',
  'mutations.ts',
  'summaries.ts',
  'presets.ts',
  'autoArrange.ts',
  'ownership.ts',
] as const;

describe('Node Logic graph helpers modularization', () => {
  it('keeps nodeLogicGraphHelpers.ts as a compact barrel and bounds every submodule', () => {
    const entry = RAW_HELPER_FILES['../src/app/workspace/nodeLogicGraphHelpers.ts'];
    expect(entry).toBeTypeOf('string');
    expect(entry.split('\n').length).toBeLessThan(140);

    for (const file of SUBMODULES) {
      const content = RAW_HELPER_FILES[`../src/app/workspace/nodeLogic/${file}`];
      expect(content, `Expected submodule src/app/workspace/nodeLogic/${file}`).toBeTypeOf('string');
      expect(content.split('\n').length, `${file} should stay bounded`).toBeLessThan(560);
    }
  });

  it('keeps all nodeLogic submodules UI-framework-independent and free of local cycles', () => {
    const graph = new Map<string, string[]>();

    for (const file of SUBMODULES) {
      const content = RAW_HELPER_FILES[`../src/app/workspace/nodeLogic/${file}`];
      expect(content, `${file} must not import preact or react`).not.toMatch(
        /from\s+['"](?:preact|react)(?:\/[^'"]*)?['"]/
      );
      expect(content, `${file} must not import the barrel`).not.toMatch(
        /from\s+['"]\.\.\/nodeLogicGraphHelpers['"]/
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

    for (const file of SUBMODULES) {
      expect(hasCycle(file), `${file} must not participate in a cycle`).toBe(false);
    }
  });

  it('preserves all public exports and core preset/auto-arrange/connection behavior', () => {
    const expectedExports = [
      'LOGIC_NODE_WIDTH',
      'LOGIC_NODE_HEADER_HEIGHT',
      'LOGIC_NODE_SUBTITLE_HEIGHT',
      'LOGIC_SOURCE_PICKER_HEIGHT',
      'LOGIC_PORT_ROW_HEIGHT',
      'LOGIC_NODE_BODY_PAD_Y',
      'LOGIC_PRESETS',
      'LOGIC_CATALOG_LIST',
      'isSourceLogicNodeType',
      'getUsedSourceReferenceIds',
      'createLogicId',
      'touchLogicGraph',
      'getLogicNodePorts',
      'getLogicNodeCategory',
      'getLogicNodeSubheaderHeight',
      'getLogicNodeHeight',
      'getLogicPortLocalPosition',
      'getLogicPortWorldPosition',
      'buildLogicWirePath',
      'getLogicWireMidpoint',
      'getLogicPortDataType',
      'getBakedFrameNodeHeight',
      'getBakedFramePortWorldPosition',
      'resolveLogicPortWorldPosition',
      'normalizeLogicMarqueeRect',
      'getLogicNodeIdsInMarquee',
      'computeFitViewTransform',
      'canConnectLogicPorts',
      'findSnapLogicPort',
      'addConnectionToGraph',
      'removeConnectionFromGraph',
      'repatchConnectionInGraph',
      'computeNextNodePosition',
      'addNodeToGraph',
      'moveNodeInGraph',
      'moveNodesInGraph',
      'updateNodeDataInGraph',
      'removeNodesFromGraph',
      'removeNodeFromGraph',
      'createFrameInGraph',
      'updateFrameInGraph',
      'moveFrameWithChildrenInGraph',
      'syncNodeFrameMembershipAfterDrag',
      'removeFrameFromGraph',
      'getDefaultInitialValueForType',
      'addVariableToGraph',
      'updateVariableInGraph',
      'removeVariableFromGraph',
      'updateNetworkSettingsInGraph',
      'migrateLegacyNodeInGraph',
      'getLogicNodeSummary',
      'createLogicPresetGraph',
      'autoArrangeLogicGraph',
      'resolveOwnerScopedLogicGraphs',
      'resolveActiveLogicGraphForOwner',
      'deriveOwnerContextFromLogicGraph',
      'formatNodeLogicOwnerBreadcrumb',
      'createOwnerScopedEmptyLogicGraph',
      'createComponentVariantToggleStarterGraph',
      'createStarterMainPageLogicGraph',
      'createInteractiveStarterProject',
    ] as const;

    for (const symbol of expectedExports) {
      expect(helpers[symbol], `Missing export ${symbol}`).toBeDefined();
    }

    const project = createInitialProject('Node Logic Split Smoke');
    const firstPage = project.pages[0];
    const presetGraph = helpers.createLogicPresetGraph('click-counter', project, firstPage);
    expect(presetGraph.nodes.length).toBeGreaterThan(0);
    expect(presetGraph.connections.length).toBeGreaterThan(0);

    const arranged = helpers.autoArrangeLogicGraph(presetGraph);
    expect(arranged.nodes.length).toBe(presetGraph.nodes.length);

    const summary = helpers.getLogicNodeSummary(
      arranged.nodes[0],
      firstPage.document.nodes,
      arranged.variables ?? [],
      [],
      [],
      [],
      [],
      arranged,
    );
    expect(summary.length).toBeGreaterThan(0);

    const firstConn = arranged.connections[0];
    const compat = helpers.canConnectLogicPorts(
      arranged,
      firstConn.sourceNodeId,
      firstConn.sourcePortId,
      firstConn.targetNodeId,
      firstConn.targetPortId,
      firstConn.id,
    );
    expect(compat.ok).toBe(true);
  });
});
