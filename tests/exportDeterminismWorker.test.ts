import { readFileSync, writeFileSync } from 'node:fs';
import { describe, it } from 'vitest';
import type { FolioProject } from '../src/core/document/types';
import { compileFolioProject } from '../src/engines/codegen';
import { buildCompiledProjectBundle } from '../src/engines/codegen/projectBundle';

const enabled = process.env.FOLIO_EXPORT_DETERMINISM_WORKER === '1';

describe.skipIf(!enabled)('cross-process export determinism worker', () => {
  it('writes canonical compiler and package bytes for the supplied .flop fixture', async () => {
    const inputPath = process.env.FOLIO_EXPORT_DETERMINISM_INPUT;
    const outputPath = process.env.FOLIO_EXPORT_DETERMINISM_OUTPUT;
    if (!inputPath || !outputPath) {
      throw new Error('Cross-process determinism worker paths were not provided.');
    }

    const project = JSON.parse(readFileSync(inputPath, 'utf8')) as FolioProject;
    const encodeBytes = (content: string | Uint8Array) =>
      Buffer.from(typeof content === 'string' ? new TextEncoder().encode(content) : content).toString('base64');
    const output: Record<string, {
      files: Array<{ path: string; bytesBase64: string }>;
      zipBase64: string;
    }> = {};

    for (const target of ['html-css', 'react'] as const) {
      const compiled = compileFolioProject(project, { target, includeAllPages: true });
      const bundle = await buildCompiledProjectBundle(project, { target });
      output[target] = {
        files: compiled.files.map((file) => ({
          path: file.path,
          bytesBase64: encodeBytes(file.content),
        })),
        zipBase64: Buffer.from(bundle.zipBytes).toString('base64'),
      };
    }

    writeFileSync(outputPath, JSON.stringify(output), 'utf8');
  });
});
