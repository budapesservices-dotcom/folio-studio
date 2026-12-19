import { readdirSync, readFileSync, statSync, appendFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = process.cwd();
const PACKAGE_FILE = join(ROOT, 'package.json');
const LOCK_FILE = join(ROOT, 'package-lock.json');
const DIST_DIR = join(ROOT, 'dist');
const SOURCE_DIRS = [join(ROOT, 'src'), join(ROOT, 'functions')];
const ALLOWED_DIRECT_PRODUCTION_DEPENDENCIES = new Set(['preact']);
const ALLOWED_WASM_ASSETS = new Set([]);

const FORBIDDEN_PACKAGE_RULES = [
  { id: 'z3-smt', test: (name) => name === 'z3' || name.startsWith('z3-solver') || name.startsWith('@z3prover/') || name === 'smtlib' },
  { id: 'lean', test: (name) => name === 'lean' || name === 'lean4' || name.startsWith('@leanprover/') || name.startsWith('lean4-') },
  { id: 'k-framework', test: (name) => name === 'kframework' || name === 'k-framework' || name.startsWith('@kframework/') },
  { id: 'prolog-clp', test: (name) => ['swipl', 'swi-prolog', 'swi-prolog-wasm', 'gnu-prolog', 'gprolog', 'tau-prolog', 'scryer-prolog', 'trealla-prolog', 'prolog', 'prolog-interpreter', 'prolog-runtime'].includes(name) },
  { id: 'array-research-runtime', test: (name) => ['apl', 'bqn', 'ngn-apl', 'futhark', 'mercury', 'mercury-lang', 'julia', 'julia-wasm'].includes(name) },
];

const FORBIDDEN_BUNDLE_SIGNATURES = [
  { id: 'z3-smt', pattern: /\bz3-solver\b|\b@z3prover\//i },
  { id: 'lean', pattern: /\blean4\b|\b@leanprover\//i },
  { id: 'k-framework', pattern: /\bkframework\b|\bk-framework\b|\b@kframework\//i },
  { id: 'prolog-clp', pattern: /\bswipl\b|\bswi-prolog\b|\bswi-prolog-wasm\b|\bgnu-prolog\b|\bgprolog\b|\btau-prolog\b|\bscryer-prolog\b|\btrealla-prolog\b|\bprolog-interpreter\b|\bprolog-runtime\b/i },
  { id: 'array-research-runtime', pattern: /\bngn-apl\b|\bapl-runtime\b|\bfuthark\b|\bmercury-lang\b|\bjulia-wasm\b|\bbqn\b/i },
  { id: 'smt-runtime', pattern: /\bsmtlib\b|\bz3\.wasm\b/i },
];

const TEXT_ASSET_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.css', '.html', '.json', '.map', '.svg', '.txt',
]);
const SOURCE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);

function listFilesRecursively(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listFilesRecursively(absolutePath));
    else if (entry.isFile()) files.push(absolutePath);
  }
  return files;
}

function packageRootFromSpecifier(specifier) {
  if (!specifier || specifier.startsWith('.') || specifier.startsWith('/') ||
      specifier.startsWith('#') || /^[a-z]+:/i.test(specifier)) return null;
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

export function extractBareModuleSpecifiers(source) {
  const found = new Set();
  const patterns = [
    /\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) found.add(match[1]);
  }
  return [...found].filter((specifier) => packageRootFromSpecifier(specifier) !== null);
}

export function forbiddenPackageRule(name) {
  const normalized = String(name || '').toLowerCase();
  return FORBIDDEN_PACKAGE_RULES.find((rule) => rule.test(normalized))?.id ?? null;
}

export function findForbiddenBundleSignatures(source) {
  return FORBIDDEN_BUNDLE_SIGNATURES
    .filter((entry) => entry.pattern.test(source))
    .map((entry) => entry.id);
}

export function validateDirectProductionDependencies(packageJson, packageLock) {
  const violations = [];
  const dependencies = packageJson.dependencies ?? {};
  const lockDependencies = packageLock.packages?.['']?.dependencies ?? {};
  const names = Object.keys(dependencies).sort();
  const lockNames = Object.keys(lockDependencies).sort();

  for (const requiredName of ALLOWED_DIRECT_PRODUCTION_DEPENDENCIES) {
    if (!Object.hasOwn(dependencies, requiredName)) {
      violations.push('Required direct production dependency missing from package.json: ' + requiredName + '.');
    }
    if (!Object.hasOwn(lockDependencies, requiredName)) {
      violations.push('Required direct production dependency missing from package-lock.json: ' + requiredName + '.');
    }
  }
  for (const name of names) {
    if (!ALLOWED_DIRECT_PRODUCTION_DEPENDENCIES.has(name)) {
      violations.push('Unapproved direct production dependency: ' + name);
    }
  }
  for (const name of lockNames) {
    if (!ALLOWED_DIRECT_PRODUCTION_DEPENDENCIES.has(name)) {
      violations.push('Unapproved direct production dependency in lockfile: ' + name);
    }
  }
  if (JSON.stringify(names) !== JSON.stringify(lockNames)) {
    violations.push('package.json and package-lock.json production dependency names do not match.');
  }
  for (const name of names) {
    if (dependencies[name] !== lockDependencies[name]) {
      violations.push('Production dependency version mismatch for ' + name + '.');
    }
  }
  return { violations, names };
}

export function collectDependencyNames(dependencies, output = []) {
  if (!dependencies || typeof dependencies !== 'object') return output;
  for (const [name, entry] of Object.entries(dependencies)) {
    output.push(name);
    collectDependencyNames(entry?.dependencies, output);
  }
  return output;
}

function scanSourceImports(sourceDirectories) {
  const violations = [];
  for (const directory of sourceDirectories) {
    let files = [];
    try {
      files = listFilesRecursively(directory);
    } catch (error) {
      if (error && error.code === 'ENOENT') continue;
      throw error;
    }
    for (const absolutePath of files) {
      if (!SOURCE_EXTENSIONS.has(extname(absolutePath).toLowerCase())) continue;
      const content = readFileSync(absolutePath, 'utf8');
      for (const specifier of extractBareModuleSpecifiers(content)) {
        const packageName = packageRootFromSpecifier(specifier);
        const ruleId = forbiddenPackageRule(packageName);
        if (ruleId) {
          violations.push(relative(ROOT, absolutePath) + ' imports ' + specifier + ' [' + ruleId + ']');
        }
      }
    }
  }
  return violations;
}

function inspectProductionDependencyTree(npmCli) {
  const command = npmCli ? process.execPath : (process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const args = npmCli
    ? [npmCli, 'ls', '--omit=dev', '--all', '--json']
    : ['ls', '--omit=dev', '--all', '--json'];
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    env: process.env,
  });
  if (result.error) throw result.error;
  let parsed;
  try {
    parsed = JSON.parse(result.stdout || '');
  } catch {
    throw new Error(
      'Could not parse npm production dependency graph. Exit=' + result.status +
      '\n' + (result.stderr || result.stdout || 'No npm output'),
    );
  }
  if (result.status !== 0) {
    throw new Error(
      'npm ls --omit=dev failed with exit ' + result.status + ': ' +
      JSON.stringify(parsed.problems ?? result.stderr ?? []),
    );
  }
  return parsed;
}

function inspectDistDirectory(distDirectory) {
  const violations = [];
  const files = listFilesRecursively(distDirectory);
  if (files.length === 0) violations.push('Production dist directory is empty.');

  let totalBytes = 0;
  const assets = [];
  const wasmAssets = [];

  for (const absolutePath of files) {
    const relativePath = relative(distDirectory, absolutePath).replaceAll('\\', '/');
    const extension = extname(absolutePath).toLowerCase();
    const sizeBytes = statSync(absolutePath).size;
    totalBytes += sizeBytes;
    assets.push({ path: relativePath, sizeBytes, extension });

    if (extension === '.wasm') {
      wasmAssets.push(relativePath);
      if (!ALLOWED_WASM_ASSETS.has(relativePath)) {
        violations.push('Unapproved WebAssembly artifact in dist: ' + relativePath);
      }
    }
    const fileNameSignatures = findForbiddenBundleSignatures(relativePath);
    for (const signature of fileNameSignatures) {
      violations.push('Forbidden runtime signature in emitted asset filename: ' + relativePath + ' [' + signature + ']');
    }
    if (TEXT_ASSET_EXTENSIONS.has(extension)) {
      const content = readFileSync(absolutePath, 'utf8');
      for (const signature of findForbiddenBundleSignatures(content)) {
        violations.push('Forbidden runtime signature in emitted asset: ' + relativePath + ' [' + signature + ']');
      }
    }
  }

  assets.sort((a, b) => b.sizeBytes - a.sizeBytes);
  return {
    violations,
    assets,
    totalBytes,
    wasmAssets,
    textAssetCount: assets.filter((asset) => TEXT_ASSET_EXTENSIONS.has(asset.extension)).length,
    largestAssets: assets.slice(0, 8),
  };
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KiB';
  return (bytes / (1024 * 1024)).toFixed(2) + ' MiB';
}

export function buildProductionAuditSummary({
  directDependencies,
  transitiveDependencies,
  assetReport,
  sourceImportViolations,
  dependencyViolations,
}) {
  const extensionCounts = new Map();
  for (const asset of assetReport.assets) {
    const extension = asset.extension || '[no extension]';
    extensionCounts.set(extension, (extensionCounts.get(extension) ?? 0) + 1);
  }
  const rows = [
    '## FOLIO production dependency and bundle audit',
    '',
    '| Check | Result |',
    '|---|---|',
    '| Direct production dependencies | ' + (directDependencies.join(', ') || '(none)') + ' |',
    '| Transitive production packages inspected | ' + transitiveDependencies.length + ' |',
    '| Source import violations | ' + sourceImportViolations.length + ' |',
    '| Dependency policy violations | ' + dependencyViolations.length + ' |',
    '| Emitted assets | ' + assetReport.assets.length + ' files / ' + formatBytes(assetReport.totalBytes) + ' |',
    '| Text assets inspected | ' + assetReport.textAssetCount + ' |',
    '| WebAssembly assets | ' + (assetReport.wasmAssets.join(', ') || 'none') + ' |',
    '',
    '### Largest emitted assets',
    '',
    '| Asset | Size |',
    '|---|---:|',
    ...assetReport.largestAssets.map((asset) => '| ' + asset.path + ' | ' + formatBytes(asset.sizeBytes) + ' |'),
    '',
    '### Asset types',
    '',
    '| Extension | Count |',
    '|---|---:|',
    ...[...extensionCounts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([extension, count]) => '| ' + extension + ' | ' + count + ' |'),
    '',
    'Tier 2/3 runtimes and unapproved WASM artifacts are prohibited in this user-facing bundle. Asset sizes are telemetry in this checkpoint; no new size threshold is asserted until an approved baseline and budget are recorded.',
  ];
  return rows.join('\n');
}

export async function verifyProductionBundle(options = {}) {
  const packageJson = JSON.parse(readFileSync(options.packageFile ?? PACKAGE_FILE, 'utf8'));
  const packageLock = JSON.parse(readFileSync(options.lockFile ?? LOCK_FILE, 'utf8'));
  const dependencyPolicy = validateDirectProductionDependencies(packageJson, packageLock);
  const dependencyTree = inspectProductionDependencyTree(process.env.npm_execpath);
  const transitiveNames = collectDependencyNames(dependencyTree.dependencies);
  const transitiveViolations = transitiveNames
    .map((name) => ({ name, rule: forbiddenPackageRule(name) }))
    .filter((entry) => entry.rule)
    .map((entry) => 'Forbidden production package: ' + entry.name + ' [' + entry.rule + ']');
  const sourceImportViolations = scanSourceImports(options.sourceDirectories ?? SOURCE_DIRS);
  const assetReport = inspectDistDirectory(options.distDirectory ?? DIST_DIR);
  const violations = [
    ...dependencyPolicy.violations,
    ...transitiveViolations,
    ...sourceImportViolations,
    ...assetReport.violations,
  ];
  const summary = buildProductionAuditSummary({
    directDependencies: dependencyPolicy.names,
    transitiveDependencies: [...new Set(transitiveNames)].sort(),
    assetReport,
    sourceImportViolations,
    dependencyViolations: [...dependencyPolicy.violations, ...transitiveViolations],
  });

  console.log(summary);
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) appendFileSync(summaryPath, summary + '\n');

  if (violations.length > 0) {
    console.error('\nProduction bundle policy FAILED:');
    for (const violation of violations) console.error(' - ' + violation);
    throw new Error(violations.length + ' production bundle policy violation(s).');
  }
  console.log('\nProduction bundle policy passed.');
  return { summary, violations, transitiveNames, assetReport };
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && fileURLToPath(import.meta.url) === invokedPath) {
  verifyProductionBundle().catch((error) => {
    console.error('FOLIO production bundle verification failed:', error);
    process.exitCode = 1;
  });
}
