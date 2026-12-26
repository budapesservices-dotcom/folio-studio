import { resolve } from 'node:path';
import { build, loadConfigFromFile, mergeConfig } from 'vite';

const baselineArgument = process.argv[2];
if (!baselineArgument) {
  throw new Error('Usage: node scripts/build-baseline-for-chunk-audit.mjs <baseline-worktree>');
}

const baselineRoot = resolve(baselineArgument);
const previousDirectory = process.cwd();
const baselineConfigPath = resolve(baselineRoot, 'vite.config.ts');

try {
  // Match the production mode used by `npm run build` in the historical baseline.
  process.chdir(baselineRoot);
  process.env.NODE_ENV = 'production';

  const loaded = await loadConfigFromFile(
    { command: 'build', mode: 'production' },
    baselineConfigPath,
    baselineRoot,
  );
  if (!loaded) {
    throw new Error('Could not load pinned baseline Vite config: ' + baselineConfigPath);
  }

  // This worktree exists only to measure the pre-PR bundle. Its known 963 KB
  // entry chunk predates the PR's decomposition. Raise the reporter threshold
  // for this historical snapshot only; emitted bytes and the size comparison
  // are unchanged. The actual PR build still uses Vite's normal 500 KB limit.
  const auditConfig = mergeConfig(loaded.config, {
    root: baselineRoot,
    configFile: false,
    build: {
      outDir: resolve(baselineRoot, 'dist'),
      chunkSizeWarningLimit: 1024,
    },
  });

  console.info(
    'Building pinned historical baseline for raw/gzip comparison; ' +
    'baseline-only warning threshold: 1024 KB (candidate limit remains 500 KB).',
  );
  await build(auditConfig);
} finally {
  process.chdir(previousDirectory);
}
