import { describe, expect, it } from 'vitest';
import {
  FOLIO_FORMAT,
  FOLIO_FORMAT_VERSION,
  FOLIO_LEGACY_FORMAT_VERSION,
  STATE_MACHINE_ANY_STATE_ID,
  STATE_MACHINE_EXIT_STATE_ID,
  STATE_MACHINE_SCHEMA_VERSION,
  type AnimationClip,
  type AnimationStateMachine,
  type ComponentDefinition,
  type CssLengthUnit,
  type CssLengthValue,
  type DesignNode,
  type FolioDocument,
  type FolioProject,
  type LogicGraph,
  type NodeLayoutConfig,
  type RigDefinition,
  type ShapeStyle,
  type VectorAnchorPoint,
} from '../src/core/document/types';

const RAW_DOC_TYPE_FILES = import.meta.glob<string>('../src/core/document/{types.ts,types/*.ts}', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const EXPECTED_SUBMODULES = [
  'styling.ts',
  'vector.ts',
  'layout.ts',
  'rig.ts',
  'logic.ts',
  'nodes.ts',
  'animation.ts',
  'stateMachine.ts',
  'stateMachineInput.ts',
  'componentsAndTokens.ts',
  'project.ts',
] as const;

describe('core/document/types modularization', () => {
  it('keeps src/core/document/types.ts as a lean barrel re-exporting domain modules', () => {
    const barrel = RAW_DOC_TYPE_FILES['../src/core/document/types.ts'];
    expect(barrel).toBeTypeOf('string');
    const lineCount = barrel.trim().split('\n').length;
    expect(lineCount).toBeLessThanOrEqual(40);

    for (const file of EXPECTED_SUBMODULES) {
      const moduleName = file.replace(/\.ts$/, '');
      expect(barrel).toContain(`./types/${moduleName}`);
      const subSource = RAW_DOC_TYPE_FILES[`../src/core/document/types/${file}`];
      expect(subSource, `Expected modular type file src/core/document/types/${file}`).toBeTypeOf('string');
      expect(subSource.split('\n').length).toBeLessThan(350);
    }
  });

  it('keeps every domain type module framework-independent and free of circular imports', () => {
    const graph = new Map<string, string[]>();

    for (const file of EXPECTED_SUBMODULES) {
      const source = RAW_DOC_TYPE_FILES[`../src/core/document/types/${file}`];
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
      expect(hasCycle(file), `Circular dependency detected at ${file}`).toBe(false);
    }
  });

  it('preserves all runtime constants and core domain type exports through the barrel', () => {
    expect(FOLIO_FORMAT).toBe('folio-project');
    expect(FOLIO_LEGACY_FORMAT_VERSION).toBe(1);
    expect(FOLIO_FORMAT_VERSION).toBe(2);
    expect(STATE_MACHINE_ANY_STATE_ID).toBe('__any__');
    expect(STATE_MACHINE_EXIT_STATE_ID).toBe('__exit__');
    expect(STATE_MACHINE_SCHEMA_VERSION).toBe(1);

    // Compile-time smoke assertions ensuring key types from every domain submodule stay re-exported.
    const unit: CssLengthUnit = 'px';
    const len: CssLengthValue = { value: 16, unit };
    const anchor: VectorAnchorPoint = { id: 'pt-1', x: 0, y: 0, pointType: 'corner' };
    const style: ShapeStyle = { fill: '#111111', stroke: '#ffffff', strokeWidth: 1 };
    const layout: NodeLayoutConfig = {
      mode: 'flex',
      direction: 'row',
      gap: 8,
      padding: { top: 0, right: 0, bottom: 0, left: 0 },
    };

    expect(len.value).toBe(16);
    expect(anchor.pointType).toBe('corner');
    expect(style.strokeWidth).toBe(1);
    expect(layout.mode).toBe('flex');

    // Type-only references to verify exports remain wired without unused warnings.
    type _ExportChecks = [
      DesignNode,
      FolioDocument,
      FolioProject,
      ComponentDefinition,
      LogicGraph,
      AnimationClip,
      RigDefinition,
      AnimationStateMachine,
    ];
    const checkCount: _ExportChecks['length'] = 8;
    expect(checkCount).toBe(8);
  });
});
