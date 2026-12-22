import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInitialProject } from '../src/core/document/factory';
import { compileFolioProject } from '../src/engines/codegen';
import { buildCompiledProjectBundle } from '../src/engines/codegen/projectBundle';
import {
  FOLIO_INTEGRITY_MANIFEST_PATH,
  verifyFolioIntegrityManifest,
} from '../src/engines/codegen/integrityManifest';
import { parseZipArchive, type ZipArchiveEntry } from '../src/engines/codegen/zipArchive';

const textEncoder = new TextEncoder();

function entryBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === 'string' ? textEncoder.encode(content) : new Uint8Array(content);
}

function expectCompiledFilesIdentical(
  left: readonly { path: string; content: string | Uint8Array }[],
  right: readonly { path: string; content: string | Uint8Array }[],
): void {
  expect(left.map((file) => file.path)).toEqual(right.map((file) => file.path));
  for (let index = 0; index < left.length; index += 1) {
    expect(Array.from(entryBytes(left[index].content))).toEqual(
      Array.from(entryBytes(right[index].content)),
    );
  }
}

function createDeterministicFixture() {
  const project = createInitialProject('Deterministic Export Fixture');
  project.metadata.updatedAt = '2026-12-22T00:00:00.000Z';
  project.codeModules = [
    {
      id: 'module-deterministic-script',
      path: 'scripts/site.js',
      language: 'js',
      mapping: 'custom',
      content: [
        '// A developer-authored script is preserved as a package file.',
        'window.FOLIO_EXPORT_FIXTURE = "stable";',
        '',
      ].join('\n'),
      description: 'Determinism test fixture.',
      updatedAt: '2026-12-22T00:00:00.000Z',
    },
  ];
  return project;
}

describe('Deterministic HTML/CSS/JS and React export integrity', () => {
  it('emits byte-identical compiler files and ZIP packages for the same .flop project', async () => {
    const project = createDeterministicFixture();
    const originalProjectJson = JSON.stringify(project);

    for (const target of ['html-css', 'react'] as const) {
      const firstCompiled = compileFolioProject(project, { target, includeAllPages: true });
      const secondCompiled = compileFolioProject(project, { target, includeAllPages: true });
      expectCompiledFilesIdentical(firstCompiled.files, secondCompiled.files);

      const firstBundle = await buildCompiledProjectBundle(project, { target });
      const secondBundle = await buildCompiledProjectBundle(project, { target });
      expect(firstBundle.fileName).toBe(secondBundle.fileName);
      expect(firstBundle.entries.map((entry) => entry.path)).toEqual(
        secondBundle.entries.map((entry) => entry.path),
      );
      expect(Array.from(firstBundle.zipBytes)).toEqual(Array.from(secondBundle.zipBytes));
    }

    expect(JSON.stringify(project)).toBe(originalProjectJson);
  });

  it('writes a sorted SHA-256 manifest and verifies the actual bytes read back from the ZIP', async () => {
    const project = createDeterministicFixture();
    const bundle = await buildCompiledProjectBundle(project, { target: 'html-css' });
    const manifestEntry = bundle.entries.find((entry) => entry.path === FOLIO_INTEGRITY_MANIFEST_PATH);
    expect(manifestEntry).toBeDefined();
    expect(typeof manifestEntry?.content).toBe('string');

    const manifest = JSON.parse(String(manifestEntry?.content)) as {
      schemaVersion: number;
      algorithm: string;
      rootHash: string;
      files: Array<{ path: string; sha256: string }>;
    };
    const packagePaths = bundle.entries
      .filter((entry) => entry.path !== FOLIO_INTEGRITY_MANIFEST_PATH)
      .map((entry) => entry.path)
      .sort((left, right) => left < right ? -1 : left > right ? 1 : 0);

    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.algorithm).toBe('SHA-256');
    expect(manifest.rootHash).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.files.map((file) => file.path)).toEqual(packagePaths);
    expect(manifest.files.every((file) => /^[a-f0-9]{64}$/.test(file.sha256))).toBe(true);
    expect(manifest.files.some((file) => file.path === FOLIO_INTEGRITY_MANIFEST_PATH)).toBe(false);

    const zipEntries = parseZipArchive(bundle.zipBytes);
    const packageEntries: ZipArchiveEntry[] = zipEntries.map((entry) => ({
      path: entry.path,
      content: entry.data,
    }));
    const verification = await verifyFolioIntegrityManifest(packageEntries);
    expect(verification).toMatchObject({
      valid: true,
      rootHashValid: true,
      fileCount: manifest.files.length,
      mismatchedPaths: [],
      missingPaths: [],
      unexpectedPaths: [],
    });

    const tamperedEntries = packageEntries.map((entry) => {
      if (entry.path !== 'README.md') return entry;
      const bytes = entryBytes(entry.content);
      const changed = new Uint8Array(bytes.length + 1);
      changed.set(bytes);
      changed[changed.length - 1] = 0x21;
      return { path: entry.path, content: changed };
    });
    const tamperedVerification = await verifyFolioIntegrityManifest(tamperedEntries);
    expect(tamperedVerification.valid).toBe(false);
    expect(tamperedVerification.rootHashValid).toBe(true);
    expect(tamperedVerification.mismatchedPaths).toContain('README.md');
  });

  it('keeps a simple static page free of runtime scripts and keeps the integrity manifest outside page HTML', async () => {
    const project = createInitialProject('Static Integrity Fixture');
    const compiled = compileFolioProject(project, { target: 'html-css', includeAllPages: true });
    const pageHtml = compiled.files.find((file) => file.path.startsWith('pages/') && file.path.endsWith('.html'));
    expect(pageHtml).toBeDefined();
    expect(String(pageHtml?.content)).not.toContain('<script');

    const bundle = await buildCompiledProjectBundle(project, { target: 'html-css' });
    const packagedPageHtml = bundle.entries.find((entry) => entry.path.startsWith('pages/') && entry.path.endsWith('.html'));
    expect(String(packagedPageHtml?.content)).not.toContain('<script');
    expect(bundle.entries.some((entry) => entry.path === FOLIO_INTEGRITY_MANIFEST_PATH)).toBe(true);
  });

  it('detects a manifest root hash that was altered independently of its file list', async () => {
    const project = createDeterministicFixture();
    const bundle = await buildCompiledProjectBundle(project, { target: 'react' });
    const entries = bundle.entries.map((entry) => {
      if (entry.path !== FOLIO_INTEGRITY_MANIFEST_PATH || typeof entry.content !== 'string') return entry;
      const manifest = JSON.parse(entry.content) as { rootHash: string };
      return {
        path: entry.path,
        content: entry.content.replace(manifest.rootHash, '0'.repeat(64)),
      };
    });
    const verification = await verifyFolioIntegrityManifest(entries);
    expect(verification.valid).toBe(false);
    expect(verification.rootHashValid).toBe(false);
  });
  it('emits byte-identical compiler files and ZIP bytes across separate Node processes', () => {
    const tempDirectory = mkdtempSync(join(tmpdir(), 'folio-export-determinism-'));
    const inputPath = join(tempDirectory, 'project.json');
    const workerPath = resolve(process.cwd(), 'tests/exportDeterminismWorker.test.ts');
    const vitestPath = resolve(process.cwd(), 'node_modules/vitest/vitest.mjs');
    writeFileSync(inputPath, JSON.stringify(createDeterministicFixture()), 'utf8');

    const runWorker = (outputName: string) => {
      const outputPath = join(tempDirectory, outputName);
      const child = spawnSync(
        process.execPath,
        [vitestPath, 'run', workerPath, '--reporter=dot'],
        {
          cwd: process.cwd(),
          encoding: 'utf8',
          timeout: 120_000,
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
      return JSON.parse(readFileSync(outputPath, 'utf8')) as unknown;
    };

    try {
      const firstProcess = runWorker('first-process.json');
      const secondProcess = runWorker('second-process.json');
      expect(secondProcess).toEqual(firstProcess);
    } finally {
      rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

});
