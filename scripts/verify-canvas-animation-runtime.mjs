import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const [beforeRootArg, afterRootArg, beforeAuditArg, afterAuditArg] = process.argv.slice(2);
if (!beforeRootArg || !afterRootArg || !beforeAuditArg || !afterAuditArg) {
  throw new Error(
    'Usage: node scripts/verify-canvas-animation-runtime.mjs <before-root> <after-root> <before-audit.json> <after-audit.json>',
  );
}

function readBuild(rootArg, auditArg) {
  const root = resolve(rootArg);
  const dist = join(root, 'dist');
  const manifestPath = join(dist, '.vite', 'manifest.json');
  if (!existsSync(manifestPath)) throw new Error('Missing Vite manifest: ' + manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const audit = JSON.parse(readFileSync(resolve(auditArg), 'utf8'));
  return { root, dist, manifest, audit };
}

function measureFiles(dist, files) {
  let rawBytes = 0;
  let gzipBytes = 0;
  for (const file of files) {
    const absolute = join(dist, file);
    if (!existsSync(absolute)) throw new Error('Manifest references a missing asset: ' + absolute);
    const bytes = readFileSync(absolute);
    rawBytes += statSync(absolute).size;
    gzipBytes += gzipSync(bytes).byteLength;
  }
  return { files, rawBytes, gzipBytes };
}

function staticJavaScriptClosure(build) {
  const chunksByFile = new Map(build.audit.chunks.map((chunk) => [chunk.fileName, chunk]));
  const entryChunks = build.audit.chunks.filter((chunk) =>
    chunk.name === 'index' || basename(chunk.fileName).startsWith('index-'),
  );
  if (entryChunks.length === 0) throw new Error('Could not identify the production index entry chunk.');
  const visited = new Set();
  const visit = (fileName) => {
    if (visited.has(fileName)) return;
    visited.add(fileName);
    const chunk = chunksByFile.get(fileName);
    if (!chunk) return;
    for (const dependency of chunk.imports) visit(dependency);
  };
  for (const chunk of entryChunks) visit(chunk.fileName);
  return [...visited].filter((file) => file.endsWith('.js') || file.endsWith('.mjs')).sort();
}

function measureGroup(build, name) {
  const chunks = build.audit.chunks.filter((chunk) =>
    chunk.name === name || basename(chunk.fileName).startsWith(name + '-'),
  );
  const files = [...new Set(chunks.map((chunk) => chunk.fileName))].sort();
  return {
    files,
    rawBytes: measureFiles(build.dist, files).rawBytes,
    gzipBytes: measureFiles(build.dist, files).gzipBytes,
  };
}

function lazyChunks(build, staticFiles) {
  const chunksByFile = new Map(build.audit.chunks.map((chunk) => [chunk.fileName, chunk]));
  const staticSet = new Set(staticFiles);
  const visited = new Set();
  const queue = [];
  for (const file of staticFiles) {
    const chunk = chunksByFile.get(file);
    if (chunk) queue.push(...chunk.dynamicImports);
  }
  while (queue.length > 0) {
    const fileName = queue.shift();
    if (!fileName || visited.has(fileName) || staticSet.has(fileName)) continue;
    visited.add(fileName);
    const chunk = chunksByFile.get(fileName);
    if (!chunk) continue;
    queue.push(...chunk.imports, ...chunk.dynamicImports);
  }
  return [...visited]
    .map((file) => {
      const chunk = chunksByFile.get(file);
      return {
        name: chunk?.name ?? basename(file).replace(/-[^/]+\.js$/, ''),
        file,
        ...measureFiles(build.dist, [file]),
      };
    })
    .sort((left, right) => left.name.localeCompare(right.name) || left.file.localeCompare(right.file));
}

function topContributors(build, name, limit = 10) {
  const chunks = build.audit.chunks.filter((chunk) =>
    chunk.name === name || basename(chunk.fileName).startsWith(name + '-'),
  );
  const totals = new Map();
  for (const chunk of chunks) {
    for (const module of chunk.modules) {
      const previous = totals.get(module.id) ?? 0;
      totals.set(module.id, previous + (module.renderedLength ?? 0));
    }
  }
  return [...totals.entries()]
    .map(([id, renderedLength]) => ({ id, renderedLength }))
    .sort((left, right) => right.renderedLength - left.renderedLength)
    .slice(0, limit);
}

function staticOptionalRuntimeModules(build, staticFiles) {
  const optionalSourcePaths = [
    'src/engines/canvas/animationFrameDom.ts',
    'src/engines/canvas/componentAnimationFrames.ts',
    'src/engines/animation/stateMachine.ts',
    'src/engines/animation/stateMachineEvaluator.ts',
    'src/engines/animation/characterRuntime.ts',
    'src/engines/animation/facialAnimation.ts',
    'src/engines/animation/phonemeTimeline.ts',
    'src/engines/animation/secondaryMotionBaker.ts',
    'src/engines/animation/scroll.ts',
    'src/engines/physics/characterPhysics.ts',
    'src/engines/physics/characterPhysicsKernel.ts',
    'src/engines/physics/characterPhysicsWorld.ts',
    'src/engines/rig/fkEvaluator.ts',
    'src/engines/rig/ikSolver.ts',
    'src/engines/rig/pathSkinningKernel.ts',
    'src/engines/rig/pathSkinningRuntime.ts',
    'src/engines/rig/secondaryMotionKernel.ts',
  ];
  const staticFileSet = new Set(staticFiles);
  const leaks = [];
  for (const chunk of build.audit.chunks) {
    if (!staticFileSet.has(chunk.fileName)) continue;
    for (const module of chunk.modules) {
      const normalizedId = module.id.replaceAll(String.fromCharCode(92), '/');
      if (optionalSourcePaths.some((sourcePath) => normalizedId.endsWith(sourcePath))) {
        leaks.push({ chunk: chunk.fileName, module: module.id, renderedLength: module.renderedLength ?? 0 });
      }
    }
  }
  return leaks.sort((left, right) => right.renderedLength - left.renderedLength);
}

function format(bytes) {
  return (bytes / 1024).toFixed(1) + ' KB';
}

function delta(before, after) {
  const difference = after - before;
  const sign = difference > 0 ? '+' : '';
  return sign + format(difference) + ' (' + sign + (before ? (difference / before) * 100 : 0).toFixed(1) + '%)';
}

const before = readBuild(beforeRootArg, beforeAuditArg);
const after = readBuild(afterRootArg, afterAuditArg);
const staticBefore = measureFiles(before.dist, staticJavaScriptClosure(before));
const staticAfter = measureFiles(after.dist, staticJavaScriptClosure(after));
const groups = ['index', 'canvas-engine', 'canvas-animation-runtime'];
const groupReports = Object.fromEntries(groups.map((name) => [
  name,
  { before: measureGroup(before, name), after: measureGroup(after, name) },
]));
const lazyBefore = lazyChunks(before, staticBefore.files);
const lazyAfter = lazyChunks(after, staticAfter.files);
const requiredLazySources = [
  'src/engines/canvas/animationFrameDom.ts',
  'src/engines/canvas/componentAnimationFrames.ts',
];
const staticAfterFiles = new Set(staticAfter.files);
const missingDynamicBoundaries = requiredLazySources.filter((source) => {
  const moduleChunk = after.audit.chunks.find((chunk) =>
    chunk.modules.some((module) => module.id.replaceAll(String.fromCharCode(92), '/').endsWith(source)),
  );
  return !moduleChunk || staticAfterFiles.has(moduleChunk.fileName);
});
const optionalRuntimeLeaks = staticOptionalRuntimeModules(after, staticAfter.files);
const baselineTop = topContributors(before, 'canvas-animation-runtime');
const afterTop = topContributors(after, 'canvas-animation-runtime');
const baselineCanvasTop = topContributors(before, 'canvas-engine', 15);
const afterCanvasTop = topContributors(after, 'canvas-engine', 15);

function incomingStaticEdges(build, staticFiles) {
  const staticSet = new Set(staticFiles);
  return build.audit.chunks
    .filter((chunk) => staticSet.has(chunk.fileName))
    .flatMap((chunk) => chunk.imports
      .filter((dependency) => staticSet.has(dependency))
      .map((dependency) => ({ from: chunk.fileName, to: dependency })))
    .sort((left, right) => left.to.localeCompare(right.to) || left.from.localeCompare(right.from));
}

const rows = groups.map((name) => {
  const old = groupReports[name].before;
  const next = groupReports[name].after;
  return '| ' + name + ' | ' + format(old.rawBytes) + ' / ' + format(old.gzipBytes) +
    ' | ' + format(next.rawBytes) + ' / ' + format(next.gzipBytes) +
    ' | ' + delta(old.rawBytes, next.rawBytes) + ' | ' + delta(old.gzipBytes, next.gzipBytes) + ' |';
});
const lazyRows = [...new Set([...lazyBefore.map((entry) => entry.name), ...lazyAfter.map((entry) => entry.name)])]
  .sort()
  .map((name) => {
    const old = lazyBefore.filter((entry) => entry.name === name);
    const next = lazyAfter.filter((entry) => entry.name === name);
    const oldRaw = old.reduce((sum, entry) => sum + entry.rawBytes, 0);
    const oldGzip = old.reduce((sum, entry) => sum + entry.gzipBytes, 0);
    const nextRaw = next.reduce((sum, entry) => sum + entry.rawBytes, 0);
    const nextGzip = next.reduce((sum, entry) => sum + entry.gzipBytes, 0);
    return '| ' + name + ' | ' + (old.length ? format(oldRaw) + ' / ' + format(oldGzip) : '—') +
      ' | ' + (next.length ? format(nextRaw) + ' / ' + format(nextGzip) : '—') + ' |';
  });
const topRows = (items) => items.map((item) =>
  '| ' + item.id + ' | ' + format(item.renderedLength) + ' |',
);
const report = [
  '## Canvas Animation Runtime Decomposition — measured bundle report',
  '',
  '**Baseline:** cdf1f2a8c156778cef0a0c36069fca789493059a.',
  '**Candidate:** current PR build.',
  '',
  '| Chunk | Before raw / gzip | After raw / gzip | Raw delta | Gzip delta |',
  '|---|---:|---:|---:|---:|',
  ...rows,
  '',
  '| Estimated initial JS load | Before raw / gzip | After raw / gzip | Raw delta | Gzip delta |',
  '|---|---:|---:|---:|---:|',
  '| Static manifest import closure | ' + format(staticBefore.rawBytes) + ' / ' + format(staticBefore.gzipBytes) +
    ' | ' + format(staticAfter.rawBytes) + ' / ' + format(staticAfter.gzipBytes) +
    ' | ' + delta(staticBefore.rawBytes, staticAfter.rawBytes) + ' | ' + delta(staticBefore.gzipBytes, staticAfter.gzipBytes) + ' |',
  '',
  '### Lazy chunks reachable from initial load (before vs after)',
  '',
  '| Lazy chunk | Before raw / gzip | After raw / gzip |',
  '|---|---:|---:|',
  ...lazyRows,
  '',
  '### Largest modules inside baseline canvas-animation-runtime',
  '',
  '| Module | Rollup rendered length |',
  '|---|---:|',
  ...topRows(baselineTop),
  '',
  '### Largest modules inside candidate canvas-animation-runtime',
  '',
  '| Module | Rollup rendered length |',
  '|---|---:|',
  ...topRows(afterTop),
  '',
  '### Largest modules inside baseline canvas-engine',
  '',
  '| Module | Rollup rendered length |',
  '|---|---:|',
  ...topRows(baselineCanvasTop),
  '',
  '### Largest modules inside candidate canvas-engine',
  '',
  '| Module | Rollup rendered length |',
  '|---|---:|',
  ...topRows(afterCanvasTop),
  '',
  '### Static import edges into runtime chunks',
  '',
  '| Build | Importing chunk | Imported runtime chunk |',
  '|---|---|---|',
  ...incomingStaticEdges(before, staticBefore.files)
    .filter((edge) => edge.to.includes('canvas-animation-runtime'))
    .map((edge) => '| baseline | ' + edge.from + ' | ' + edge.to + ' |'),
  ...incomingStaticEdges(after, staticAfter.files)
    .filter((edge) => edge.to.includes('canvas-animation-runtime'))
    .map((edge) => '| candidate | ' + edge.from + ' | ' + edge.to + ' |'),
  '',
  '### Static-load inspection',
  '',
  '- Animation DOM patcher / component evaluator boundaries missing from lazy graph: ' +
    (missingDynamicBoundaries.join(', ') || 'none') + '.',
  '- Optional rig/physics/state-machine modules still in static JS closure: ' +
    (optionalRuntimeLeaks.length
      ? optionalRuntimeLeaks.map((entry) => entry.module + ' (' + entry.chunk + ')').join('; ')
      : 'none') + '.',
  '',
  '**Measured candidate lazy chunks:**',
  ...lazyAfter.map((entry) => '- ' + entry.name + ': ' + entry.file + ' — ' + format(entry.rawBytes) + ' raw / ' + format(entry.gzipBytes) + ' gzip.'),
  '',
  '**Candidate static JS files:**',
  ...staticAfter.files.map((file) => '- ' + file),
].join(String.fromCharCode(10));

console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import('node:fs');
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + String.fromCharCode(10));
}

if (missingDynamicBoundaries.length > 0) {
  throw new Error('Canvas animation modules leaked into the initial static JS graph.');
}
if (optionalRuntimeLeaks.length > 0) {
  throw new Error(
    'Optional rig/physics/state-machine runtime is still in the static JS graph: ' +
    optionalRuntimeLeaks.map((entry) => entry.module).join(', '),
  );
}
if (groupReports['canvas-animation-runtime'].after.rawBytes >= groupReports['canvas-animation-runtime'].before.rawBytes) {
  throw new Error('canvas-animation-runtime raw size did not decrease versus cdf1f2a8.');
}
if (staticAfter.rawBytes > staticBefore.rawBytes || staticAfter.gzipBytes > staticBefore.gzipBytes) {
  throw new Error('Estimated static initial JS load increased versus cdf1f2a8.');
}
