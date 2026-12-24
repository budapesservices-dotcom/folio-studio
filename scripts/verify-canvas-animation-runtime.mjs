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

function buildModuleGraph(build) {
  const modules = new Map();
  const chunksByModule = new Map();
  const chunksByFile = new Map();
  // The rollup metadata may retain stale dynamic-import aliases when several
  // output builds are emitted during one verification job. Only emitted files
  // under this build's dist directory are authoritative for byte measurement.
  const emittedChunks = build.audit.chunks.filter((chunk) =>
    existsSync(join(build.dist, chunk.fileName)),
  );
  for (const chunk of emittedChunks) {
    chunksByFile.set(chunk.fileName, chunk);
    for (const module of chunk.modules) {
      modules.set(module.id, module);
      chunksByModule.set(module.id, chunk.fileName);
    }
  }
  return { modules, chunksByModule, chunksByFile };
}

function visitModuleGraph(build) {
  const graph = buildModuleGraph(build);
  const entryChunks = build.audit.chunks.filter((chunk) =>
    chunk.name === 'index' || basename(chunk.fileName).startsWith('index-'),
  );
  if (entryChunks.length === 0) throw new Error('Could not identify the production index entry chunk.');

  const staticModules = new Set();
  const parentByModule = new Map();
  const staticQueue = entryChunks.flatMap((chunk) => chunk.modules.map((module) => module.id));
  while (staticQueue.length > 0) {
    const id = staticQueue.shift();
    if (!id || staticModules.has(id)) continue;
    staticModules.add(id);
    const module = graph.modules.get(id);
    if (!module) continue;
    for (const dependency of module.importedIds ?? []) {
      if (!parentByModule.has(dependency)) parentByModule.set(dependency, id);
      if (!staticModules.has(dependency)) staticQueue.push(dependency);
    }
  }

  const lazyModules = new Set();
  const lazyParentByModule = new Map();
  const lazyQueue = [];
  for (const id of staticModules) {
    const module = graph.modules.get(id);
    for (const dependency of module?.dynamicallyImportedIds ?? []) {
      if (!lazyParentByModule.has(dependency)) lazyParentByModule.set(dependency, id);
      lazyQueue.push(dependency);
    }
  }
  while (lazyQueue.length > 0) {
    const id = lazyQueue.shift();
    if (!id || staticModules.has(id) || lazyModules.has(id)) continue;
    lazyModules.add(id);
    const module = graph.modules.get(id);
    if (!module) continue;
    for (const dependency of module.importedIds ?? []) {
      if (!lazyParentByModule.has(dependency)) lazyParentByModule.set(dependency, id);
      lazyQueue.push(dependency);
    }
    for (const dependency of module.dynamicallyImportedIds ?? []) {
      if (!lazyParentByModule.has(dependency)) lazyParentByModule.set(dependency, id);
      lazyQueue.push(dependency);
    }
  }

  function pathToRoot(id, parents) {
    const path = [id];
    let current = id;
    const seen = new Set(path);
    while (parents.has(current) && path.length < 10) {
      current = parents.get(current);
      if (seen.has(current)) break;
      seen.add(current);
      path.push(current);
    }
    return path.reverse();
  }

  // Resolve output assets from Rollup's finalized chunk graph, not by mapping
  // individual module IDs to a single chunk. A module may be shared by more
  // than one output chunk; last-write-wins module maps can otherwise report a
  // stale lazy asset name that is not part of the emitted graph.
  const staticChunkFiles = new Set();
  const staticChunkQueue = entryChunks.map((chunk) => chunk.fileName);
  while (staticChunkQueue.length > 0) {
    const file = staticChunkQueue.shift();
    if (!file || staticChunkFiles.has(file)) continue;
    const chunk = graph.chunksByFile.get(file);
    if (!chunk) continue;
    staticChunkFiles.add(file);
    for (const dependency of chunk.imports ?? []) {
      if (!staticChunkFiles.has(dependency)) staticChunkQueue.push(dependency);
    }
  }

  const lazyChunkFiles = new Set();
  const lazyChunkQueue = [...staticChunkFiles]
    .flatMap((file) => graph.chunksByFile.get(file)?.dynamicImports ?? []);
  while (lazyChunkQueue.length > 0) {
    const file = lazyChunkQueue.shift();
    if (!file || staticChunkFiles.has(file) || lazyChunkFiles.has(file)) continue;
    const chunk = graph.chunksByFile.get(file);
    if (!chunk) continue;
    lazyChunkFiles.add(file);
    for (const dependency of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) {
      if (!staticChunkFiles.has(dependency) && !lazyChunkFiles.has(dependency)) lazyChunkQueue.push(dependency);
    }
  }

  const emittedJavaScriptFiles = (files) => [...files]
    .filter((file) => file.endsWith('.js') || file.endsWith('.mjs'))
    .sort();

  return {
    ...graph,
    staticModules,
    lazyModules,
    staticFiles: emittedJavaScriptFiles(staticChunkFiles),
    lazyFiles: emittedJavaScriptFiles(lazyChunkFiles),
    staticParentByModule: parentByModule,
    lazyParentByModule,
    pathToRoot,
  };
}

function measureGroup(build, name) {
  const chunks = build.audit.chunks.filter((chunk) =>
    chunk.name === name ||
    chunk.name.startsWith(name + '-') ||
    chunk.name.startsWith(name + '~') ||
    basename(chunk.fileName).startsWith(name + '-'),
  );
  const files = [...new Set(chunks.map((chunk) => chunk.fileName))].sort();
  return {
    files,
    rawBytes: measureFiles(build.dist, files).rawBytes,
    gzipBytes: measureFiles(build.dist, files).gzipBytes,
  };
}


function measureModuleClosure(build, analysis, sourcePaths) {
  const requestedSources = Array.isArray(sourcePaths) ? sourcePaths : [sourcePaths];
  const rootIds = requestedSources.map((sourcePath) => {
    const moduleId = [...analysis.modules.keys()].find((id) =>
      id.replaceAll(String.fromCharCode(92), '/').endsWith(sourcePath),
    );
    if (!moduleId) throw new Error('Missing runtime entry module: ' + sourcePath);
    return moduleId;
  });

  const visited = new Set();
  const queue = [...rootIds];
  while (queue.length > 0) {
    const id = queue.shift();
    if (!id || visited.has(id) || analysis.staticModules.has(id)) continue;
    visited.add(id);
    const module = analysis.modules.get(id);
    if (!module) continue;
    for (const dependency of module.importedIds ?? []) {
      if (!visited.has(dependency) && !analysis.staticModules.has(dependency)) queue.push(dependency);
    }
    for (const dependency of module.dynamicallyImportedIds ?? []) {
      if (!visited.has(dependency) && !analysis.staticModules.has(dependency)) queue.push(dependency);
    }
  }

  const files = [...new Set([...analysis.chunksByFile.values()]
    .filter((chunk) => chunk.modules.some((module) => visited.has(module.id)))
    .map((chunk) => chunk.fileName)
    .filter((file) => !analysis.staticFiles.includes(file)))].sort();

  return {
    ...measureFiles(build.dist, files),
    moduleCount: visited.size,
  };
}

function lazyChunks(build, analysis) {
  const chunksByFile = analysis.chunksByFile;
  return analysis.lazyFiles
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
    chunk.name === name ||
    chunk.name.startsWith(name + '-') ||
    chunk.name.startsWith(name + '~') ||
    basename(chunk.fileName).startsWith(name + '-'),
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
  'src/engines/prototype/scopeEventEvaluator.ts',
  'src/engines/prototype/scopeTransitionAnimation.ts',
  'src/engines/prototype/prototypeScrollExperienceBridge.ts',
  'src/engines/prototype/prototypeInteractionBridge.ts',
  'src/app/workspace/PrototypeCanvasWorkspace.tsx',
  'src/app/workspace/prototypeActionDispatcher.ts',
  'src/app/workspace/PrototypeStateGraph.tsx',
  'src/app/workspace/PrototypeEdgeNodeLogicProjection.tsx',
  'src/app/workspace/prototypeScopeRuntimeMemory.ts',
];

function staticOptionalRuntimeModules(analysis) {
  const leaks = [];
  for (const id of analysis.staticModules) {
    const normalizedId = id.replaceAll(String.fromCharCode(92), '/');
    if (!optionalSourcePaths.some((sourcePath) => normalizedId.endsWith(sourcePath))) continue;
    leaks.push({
      module: id,
      chunk: analysis.chunksByModule.get(id) ?? 'unassigned',
      importPath: analysis.pathToRoot(id, analysis.staticParentByModule),
    });
  }
  return leaks.sort((left, right) => left.module.localeCompare(right.module));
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
const beforeGraph = visitModuleGraph(before);
const afterGraph = visitModuleGraph(after);
const staticBefore = measureFiles(before.dist, beforeGraph.staticFiles);
const staticAfter = measureFiles(after.dist, afterGraph.staticFiles);
const animationRuntimeSources = [
  'src/engines/canvas/animationFrameDom.ts',
  'src/engines/canvas/componentAnimationFrames.ts',
];
const groups = [
  'index',
  'canvas-engine',
  'canvas-animation-runtime',
  'canvas-component-animation-runtime',
  'animation-runtime-total',
];
const runtimeEntrySources = {
  'canvas-animation-runtime': animationRuntimeSources[0],
  'canvas-component-animation-runtime': animationRuntimeSources[1],
};
const groupReports = Object.fromEntries(groups.map((name) => [
  name,
  {
    before: name === 'animation-runtime-total'
      ? measureGroup(before, 'canvas-animation-runtime')
      : measureGroup(before, name),
    after: name === 'animation-runtime-total'
      ? measureModuleClosure(after, afterGraph, animationRuntimeSources)
      : runtimeEntrySources[name]
        ? measureModuleClosure(after, afterGraph, runtimeEntrySources[name])
        : measureGroup(after, name),
  },
]));
const lazyBefore = lazyChunks(before, beforeGraph);
const lazyAfter = lazyChunks(after, afterGraph);
const requiredLazySources = [
  'src/engines/canvas/animationFrameDom.ts',
  'src/engines/canvas/componentAnimationFrames.ts',
  'src/app/workspace/PrototypeCanvasPhase2Host.tsx',
  'src/app/workspace/PrototypeCanvasWorkspace.tsx',
  'src/app/workspace/prototypeScopeUiMemory.ts',
  'src/app/workspace/prototypeScopeRuntimeMemory.ts',
  'src/app/workspace/PrototypeStateGraph.tsx',
  'src/app/workspace/PrototypeEdgeNodeLogicProjection.tsx',
  'src/app/workspace/prototypeActionDispatcher.ts',
  'src/engines/prototype/prototypeInteractionBridge.ts',
  'src/engines/prototype/prototypeScrollExperienceBridge.ts',
  'src/engines/prototype/scopeEventEvaluator.ts',
  'src/engines/prototype/scopeTransitionAnimation.ts',
];
const missingDynamicBoundaries = requiredLazySources.filter((source) => {
  const moduleId = [...afterGraph.modules.keys()].find((id) =>
    id.replaceAll(String.fromCharCode(92), '/').endsWith(source),
  );
  if (!moduleId || afterGraph.staticModules.has(moduleId) || !afterGraph.lazyModules.has(moduleId)) {
    return true;
  }
  // A dynamic module is not truly lazy if Rollup co-locates it with another module
  // in an output file already referenced by the initial static import graph.
  const outputFiles = [...afterGraph.chunksByFile.values()]
    .filter((chunk) => chunk.modules.some((module) => module.id === moduleId))
    .map((chunk) => chunk.fileName);
  return outputFiles.length === 0 || outputFiles.some((file) => staticAfter.files.includes(file));
});
const dynamicBoundaryChunkDetails = requiredLazySources.map((source) => {
  const moduleId = [...afterGraph.modules.keys()].find((id) =>
    id.replaceAll(String.fromCharCode(92), '/').endsWith(source),
  );
  const outputChunks = moduleId
    ? [...afterGraph.chunksByFile.values()]
      .filter((chunk) => chunk.modules.some((module) => module.id === moduleId))
      .map((chunk) => chunk.fileName)
      .sort()
    : [];
  const staticModulesSharingChunks = outputChunks.flatMap((outputChunk) => [
    ...afterGraph.staticModules,
  ].filter((id) => afterGraph.chunksByFile.get(outputChunk)?.modules.some((module) => module.id === id)));
  return {
    source,
    outputChunks,
    staticModulesSharingChunks: [...new Set(staticModulesSharingChunks)].sort(),
  };
});
const optionalRuntimeLeaks = staticOptionalRuntimeModules(afterGraph);
const staticModuleChanges = [...new Set([
  ...beforeGraph.staticModules,
  ...afterGraph.staticModules,
])]
  .map((id) => ({
    id: id.replaceAll(String.fromCharCode(92), '/'),
    before: beforeGraph.modules.get(id)?.renderedLength ?? 0,
    after: afterGraph.modules.get(id)?.renderedLength ?? 0,
    beforeStatic: beforeGraph.staticModules.has(id),
    afterStatic: afterGraph.staticModules.has(id),
  }))
  .map((item) => ({ ...item, delta: item.after - item.before }))
  .filter((item) => item.delta !== 0)
  .sort((a, b) => b.delta - a.delta)
  .slice(0, 30);
const staticModuleRows = staticModuleChanges.map((item) =>
  '| ' + item.id + ' | ' + format(item.before) + ' | ' + format(item.after) +
  ' | ' + (item.delta > 0 ? '+' : '') + format(item.delta) + ' |',
);
const baselineRuntimeTop = topContributors(before, 'canvas-animation-runtime');
const afterRuntimeTop = topContributors(after, 'canvas-animation-runtime');
const baselineCanvasTop = topContributors(before, 'canvas-engine', 15);
const afterCanvasTop = topContributors(after, 'canvas-engine', 15);

function staticChunkGroups(build, graph) {
  const groups = new Map();
  for (const file of graph.staticFiles) {
    const chunk = graph.chunksByFile.get(file);
    if (!chunk) continue;
    const name = (chunk.name || file).split('~')[0];
    const files = groups.get(name) ?? [];
    files.push(file);
    groups.set(name, files);
  }
  return new Map([...groups].map(([name, files]) => [
    name,
    measureFiles(build.dist, [...new Set(files)].sort()),
  ]));
}
const baselineStaticChunks = staticChunkGroups(before, beforeGraph);
const candidateStaticChunks = staticChunkGroups(after, afterGraph);
const staticChunkDeltas = [...new Set([
  ...baselineStaticChunks.keys(),
  ...candidateStaticChunks.keys(),
])]
  .map((name) => {
    const old = baselineStaticChunks.get(name) ?? { rawBytes: 0, gzipBytes: 0 };
    const next = candidateStaticChunks.get(name) ?? { rawBytes: 0, gzipBytes: 0 };
    return {
      name,
      beforeRaw: old.rawBytes,
      beforeGzip: old.gzipBytes,
      afterRaw: next.rawBytes,
      afterGzip: next.gzipBytes,
      rawDelta: next.rawBytes - old.rawBytes,
      gzipDelta: next.gzipBytes - old.gzipBytes,
    };
  })
  .sort((a, b) => Math.abs(b.gzipDelta) - Math.abs(a.gzipDelta))
  .slice(0, 24);
const staticChunkRows = staticChunkDeltas.map((item) =>
  '| ' + item.name + ' | ' + format(item.beforeRaw) + ' / ' + format(item.beforeGzip) +
  ' | ' + format(item.afterRaw) + ' / ' + format(item.afterGzip) +
  ' | ' + (item.rawDelta > 0 ? '+' : '') + format(item.rawDelta) +
  ' | ' + (item.gzipDelta > 0 ? '+' : '') + format(item.gzipDelta) + ' |',
);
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
  '**Baseline:** f9d8701af5a499fa6c7320826e65f69beafcf81a (post-PR #46 main).',
  '**Candidate:** current PR build.',
  '',
  '| Chunk | Before raw / gzip | After raw / gzip | Raw delta | Gzip delta |',
  '|---|---:|---:|---:|---:|',
  ...rows,
  '',
  '| Estimated initial JS load | Before raw / gzip | After raw / gzip | Raw delta | Gzip delta |',
  '|---|---:|---:|---:|---:|',
  '| Static module graph | ' + format(staticBefore.rawBytes) + ' / ' + format(staticBefore.gzipBytes) +
    ' | ' + format(staticAfter.rawBytes) + ' / ' + format(staticAfter.gzipBytes) +
    ' | ' + delta(staticBefore.rawBytes, staticAfter.rawBytes) + ' | ' + delta(staticBefore.gzipBytes, staticAfter.gzipBytes) + ' |',
  '',
  '### Lazy chunks reachable from the initial static graph (before vs after)',
  '',
  '| Lazy chunk | Before raw / gzip | After raw / gzip |',
  '|---|---:|---:|',
  ...lazyRows,
  '',
  '### Largest modules inside baseline canvas-animation-runtime',
  '',
  '| Module | Rollup rendered length |',
  '|---|---:|',
  ...topRows(baselineRuntimeTop),
  '',
  '### Largest modules inside candidate canvas-animation-runtime',
  '',
  '| Module | Rollup rendered length |',
  '|---|---:|',
  ...topRows(afterRuntimeTop),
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

  '### Static output chunk breakdown (baseline vs candidate)',
  '',
  '| Static chunk | Baseline raw / gzip | Candidate raw / gzip | Raw delta | Gzip delta |',
  '|---|---:|---:|---:|---:|',
  ...staticChunkRows,
  '',
  '### Static module contributors (baseline vs candidate)',
  '',
  '| Module | Baseline | Candidate | Rendered delta | Baseline static | Candidate static |',
  '|---|---:|---:|---:|:---:|:---:|',
  ...staticModuleChanges.map((item) =>
    '| ' + item.id + ' | ' + format(item.before) + ' | ' + format(item.after) +
    ' | ' + (item.delta > 0 ? '+' : '') + format(item.delta) +
    ' | ' + (item.beforeStatic ? 'yes' : 'no') + ' | ' + (item.afterStatic ? 'yes' : 'no') + ' |',
  ),
  '',
  '### Static-load inspection',
  '',
  '- Canvas animation boundaries not exclusively lazy: ' +
    (missingDynamicBoundaries.join(', ') || 'none') + '.',
  '- Optional rig/physics/state-machine modules reachable via static imports: ' +
    (optionalRuntimeLeaks.length
      ? optionalRuntimeLeaks.map((entry) => entry.module + ' [' + entry.chunk + ']; path: ' + entry.importPath.join(' -> ')).join('\n')
      : 'none') + '.',
  '',
  '### Dynamic-boundary output chunk sharing',
  '',
  ...dynamicBoundaryChunkDetails.map((entry) =>
    '- ' + entry.source + ' -> ' + (entry.outputChunks.length ? entry.outputChunks.join(', ') : 'unassigned') +
    '; static modules sharing chunk: ' +
    (entry.staticModulesSharingChunks.length ? entry.staticModulesSharingChunks.join(', ') : 'none') + '.',
  ),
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
  throw new Error('Canvas animation modules are not isolated behind exclusive dynamic imports.');
}
if (optionalRuntimeLeaks.length > 0) {
  throw new Error(
    'Optional rig/physics/state-machine runtime is still in the static module graph: ' +
    optionalRuntimeLeaks.map((entry) => entry.module).join(', '),
  );
}
const indexGzipGrowth = groupReports.index.after.gzipBytes - groupReports.index.before.gzipBytes;
const staticGzipGrowth = staticAfter.gzipBytes - staticBefore.gzipBytes;
const MAX_INDEX_GZIP_GROWTH_BYTES = 5 * 1024;
const MAX_STATIC_GRAPH_GZIP_GROWTH_BYTES = 5 * 1024;
if (indexGzipGrowth > MAX_INDEX_GZIP_GROWTH_BYTES) {
  throw new Error('index entry gzip growth exceeded the 5 KB Phase 3 budget versus post-PR #46 main.');
}
if (staticAfter.rawBytes > staticBefore.rawBytes + 20 * 1024 ||
    staticGzipGrowth > MAX_STATIC_GRAPH_GZIP_GROWTH_BYTES) {
  throw new Error('Initial static JS graph growth exceeded the 20 KB raw / 5 KB gzip Phase 3 budget versus post-PR #46 main.');
}
// Lazy runtime code may grow with Phase 3 capability additions; every optional
// runtime must still remain outside the initial static graph and behind dynamic imports.
