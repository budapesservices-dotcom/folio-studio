import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { build } from 'vite';

const rootDirectory = resolve(process.argv[2] ?? process.cwd());
const reportPath = resolve(process.argv[3] ?? resolve(rootDirectory, '.folio-chunk-audit.json'));
const configFile = resolve(rootDirectory, 'vite.config.ts');

function normalizeModuleId(id) {
  const normalized = id.replaceAll(String.fromCharCode(92), '/');
  return normalized.startsWith(rootDirectory)
    ? relative(rootDirectory, normalized).replaceAll(String.fromCharCode(92), '/')
    : normalized;
}

const auditPlugin = {
  name: 'folio-production-chunk-audit',
  apply: 'build',
  generateBundle(_options, bundle) {
    const chunks = Object.values(bundle)
      .filter((output) => output.type === 'chunk')
      .map((chunk) => ({
        fileName: chunk.fileName,
        name: chunk.name,
        isEntry: chunk.isEntry,
        isDynamicEntry: chunk.isDynamicEntry,
        imports: [...chunk.imports],
        dynamicImports: [...chunk.dynamicImports],
        modules: Object.entries(chunk.modules)
          .map(([id, metadata]) => {
            const info = this.getModuleInfo(id);
            return {
              id: normalizeModuleId(id),
              originalLength: metadata.originalLength,
              renderedLength: metadata.renderedLength,
              importedIds: (info?.importedIds ?? []).map(normalizeModuleId),
              dynamicallyImportedIds: (info?.dynamicallyImportedIds ?? []).map(normalizeModuleId),
            };
          })
          .sort((left, right) => (right.renderedLength ?? 0) - (left.renderedLength ?? 0)),
      }));

    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify({ rootDirectory, chunks }, null, 2) + String.fromCharCode(10));
  },
};

await build({
  root: rootDirectory,
  configFile,
  plugins: [auditPlugin],
  build: {
    manifest: true,
    outDir: resolve(rootDirectory, 'dist'),
  },
});

console.log('FOLIO chunk audit written to ' + reportPath);
