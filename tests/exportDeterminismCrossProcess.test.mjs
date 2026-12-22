import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createInitialProject } from '../src/core/document/factory';

function createFixture() {
  const project = createInitialProject('Cross Process Determinism Fixture');
  project.metadata.updatedAt = '2026-12-22T00:00:00.000Z';
  project.codeModules = [
    {
      id: 'module-cross-process-script',
      path: 'scripts/site.js',
      language: 'js',
      mapping: 'custom',
      content: 'window.FOLIO_CROSS_PROCESS_FIXTURE = "stable";\n',
      description: 'Cross-process determinism fixture.',
      updatedAt: '2026-12-22T00:00:00.000Z',
    },
  ];
  return project;
}

describe('Cross-process export determinism', () => {
  it('emits byte-identical compiler outputs and ZIP packages from separate Node processes', () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), 'folio-export-cross-process-'));
    const inputPath = join(tempDirectory, 'project.json');
    const workerPath = resolve(process.cwd(), 'tests/exportDeterminismWorker.test.mjs');
    const vitestPath = resolve(process.cwd(), 'node_modules/vitest/vitest.mjs');
    writeFileSync(inputPath, JSON.stringify(createFixture()), 'utf8');

    const runWorker = (outputName) => {
      const outputPath = join(tempDirectory, outputName);
      const child = spawnSync(
        process.execPath,
        [vitestPath, 'run', workerPath, '--reporter=dot'],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
          timeout: 120000,
          maxBuffer: 16 * 1024 * 1024,
          env: {
            ...process.env,
            FOLIO_EXPORT_DETERMINISM_WORKER: '1',
            FOLIO_EXPORT_DETERMINISM_INPUT: inputPath,
            FOLIO_EXPORT_DETERMINISM_OUTPUT: outputPath,
          },
        },
      );
      if (child.error) throw child.error;
      if (child.status !== 0) {
        throw new Error(
          `Cross-process export worker failed (status=${String(child.status)}).` +
            `\nstdout:\n${child.stdout}\nstderr:\n${child.stderr}`,
        );
      }
      return JSON.parse(readFileSync(outputPath, 'utf8'));
    };

    try {
      const firstProcess = runWorker('first-process.json');
      const secondProcess = runWorker('second-process.json');
      expect(secondProcess).toEqual(firstProcess);
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  }, 150000);
});
