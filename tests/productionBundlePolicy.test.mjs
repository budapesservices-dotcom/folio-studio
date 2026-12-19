import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  buildProductionAuditSummary,
  collectDependencyNames,
  extractBareModuleSpecifiers,
  findForbiddenBundleSignatures,
  forbiddenPackageRule,
  validateDirectProductionDependencies,
} from '../scripts/verify-production-bundle.mjs';

describe('production dependency and bundle leakage policy', () => {
  it('keeps Canvas color sampling outside lazy utility-tool handlers', () => {
    const source = readFileSync(
      new URL('../src/engines/canvas/useCanvasOverlayDerivatives.ts', import.meta.url),
      'utf8',
    );
    expect(source).toContain("from './tools/colorSampling'");
    expect(source).not.toContain("from './tools/utility-tools'");
  });
  it('keeps Preact as the only direct production dependency and matches the lockfile', () => {
    const result = validateDirectProductionDependencies(
      { dependencies: { preact: '10.29.8' } },
      { packages: { '': { dependencies: { preact: '10.29.8' } } } },
    );
    expect(result.violations).toEqual([]);
    expect(result.names).toEqual(['preact']);
  });

  it('requires Preact to remain present in both production manifests', () => {
    const result = validateDirectProductionDependencies(
      { dependencies: {} },
      { packages: { '': { dependencies: {} } } },
    );
    expect(result.violations).toContain('Required direct production dependency missing from package.json: preact.');
    expect(result.violations).toContain('Required direct production dependency missing from package-lock.json: preact.');
  });

  it('rejects unapproved dependencies and lockfile version drift', () => {
    const result = validateDirectProductionDependencies(
      { dependencies: { preact: '10.29.8', 'z3-solver': '4.13.0' } },
      { packages: { '': { dependencies: { preact: '10.29.8', 'z3-solver': '4.12.0' } } } },
    );
    expect(result.violations).toContain('Unapproved direct production dependency: z3-solver');
    expect(result.violations).toContain('Unapproved direct production dependency in lockfile: z3-solver');
    expect(result.violations).toContain('Production dependency version mismatch for z3-solver.');
  });

  it('recognizes scoped research runtimes while allowing ordinary app dependencies', () => {
    expect(forbiddenPackageRule('@leanprover/lean4')).toBe('lean');
    expect(forbiddenPackageRule('@kframework/runtime')).toBe('k-framework');
    expect(forbiddenPackageRule('tau-prolog')).toBe('prolog-clp');
    expect(forbiddenPackageRule('swi-prolog')).toBe('prolog-clp');
    expect(forbiddenPackageRule('gnu-prolog')).toBe('prolog-clp');
    expect(forbiddenPackageRule('julia')).toBe('array-research-runtime');
    expect(forbiddenPackageRule('apl')).toBe('array-research-runtime');
    expect(forbiddenPackageRule('mercury')).toBe('array-research-runtime');
    expect(forbiddenPackageRule('futhark')).toBe('array-research-runtime');
    expect(forbiddenPackageRule('preact')).toBeNull();
    expect(forbiddenPackageRule('@preact/preset-vite')).toBeNull();
  });

  it('extracts static, side-effect, dynamic, and require imports', () => {
    const source = [
      "import { h } from 'preact';",
      "import '@leanprover/lean4';",
      "const smt = await import('z3-solver');",
      "const clp = require('tau-prolog');",
      "import './local-module.js';",
      "export { value } from './relative.js';",
    ].join('\n');
    expect(extractBareModuleSpecifiers(source).sort()).toEqual([
      '@leanprover/lean4',
      'preact',
      'tau-prolog',
      'z3-solver',
    ]);
  });

  it('detects prohibited runtime signatures in emitted bundle text', () => {
    expect(findForbiddenBundleSignatures('"scryer-prolog"')).toContain('prolog-clp');
    expect(findForbiddenBundleSignatures('"lean4"')).toContain('lean');
    expect(findForbiddenBundleSignatures('"futhark"')).toContain('array-research-runtime');
    expect(findForbiddenBundleSignatures('"ordinary-canvas"')).toEqual([]);
  });

  it('reports bundle inventory and total size in the release summary', () => {
    const summary = buildProductionAuditSummary({
      directDependencies: ['preact'],
      transitiveDependencies: ['preact'],
      sourceImportViolations: [],
      dependencyViolations: [],
      assetReport: {
        assets: [
          { path: 'index.js', extension: '.js', sizeBytes: 1024 },
          { path: 'styles.css', extension: '.css', sizeBytes: 512 },
        ],
        totalBytes: 1536,
        textAssetCount: 2,
        wasmAssets: [],
        largestAssets: [
          { path: 'index.js', sizeBytes: 1024 },
          { path: 'styles.css', sizeBytes: 512 },
        ],
      },
    });
    expect(summary).toContain('Direct production dependencies | preact');
    expect(summary).toContain('1.5 KiB');
    expect(summary).toContain('WebAssembly assets | none');
  });

  it('walks nested production dependency edges', () => {
    const graph = {
      preact: {
        dependencies: {
          nested: {
            version: '1.0.0',
            dependencies: { leaf: {} },
          },
        },
      },
    };
    expect(collectDependencyNames(graph)).toEqual(['preact', 'nested', 'leaf']);
  });
});
