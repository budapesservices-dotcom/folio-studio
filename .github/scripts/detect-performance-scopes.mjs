import { appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const eventName = process.env.GITHUB_EVENT_NAME ?? '';
const eventPath = process.env.GITHUB_EVENT_PATH;
const outputPath = process.env.GITHUB_OUTPUT;

if (!eventPath || !outputPath) {
  throw new Error('GitHub event/output paths are unavailable; performance scope cannot be determined safely.');
}

const event = JSON.parse(readFileSync(eventPath, 'utf8'));

const PERFORMANCE_SCOPE_COMMANDS = [
  { scope: 'skinning', command: 'npm run benchmark:path-skinning -- --scale=standard --samples=20' },
  { scope: 'perf-tests', command: 'npm run test:perf' },
  { scope: 'physics', command: 'npm run benchmark:physics -- --scale=all --samples=100' },
  { scope: 'character-rig', command: 'npm run benchmark:character-rig -- --scale=all --samples=100' },
];

function writeOutputs(values) {
  appendFileSync(
    outputPath,
    Object.entries(values)
      .map(([key, value]) => `${key}=${typeof value === 'boolean' ? (value ? 'true' : 'false') : value}`)
      .join('\n') + '\n',
  );
}

function writePerformanceScopes(outputs) {
  const selectedScopes = PERFORMANCE_SCOPE_COMMANDS
    .filter(({ scope }) => outputs[scope === 'perf-tests' ? 'perf_tests' : scope === 'character-rig' ? 'character_rig' : scope]);
  writeOutputs({
    ...outputs,
    run_any: selectedScopes.length > 0,
    matrix: JSON.stringify({ include: selectedScopes }),
  });
}

function allScopes() {
  writePerformanceScopes({
    run_all: true,
    skinning: true,
    perf_tests: true,
    physics: true,
    character_rig: true,
  });
}

function changedFiles(base, rangeOperator) {
  execFileSync('git', ['fetch', '--no-tags', '--depth=1', 'origin', base], { stdio: 'inherit' });
  const output = execFileSync(
    'git',
    ['diff', '--name-only', `${base}${rangeOperator}HEAD`],
    { encoding: 'utf8' },
  );
  return output.split(/\r?\n/).map((file) => file.trim()).filter(Boolean);
}

try {
  if (eventName === 'schedule' || eventName === 'workflow_dispatch') {
    allScopes();
  } else {
    let files = [];

    if (eventName === 'pull_request' && event.pull_request?.base?.sha) {
      files = changedFiles(event.pull_request.base.sha, '..');
    } else if (eventName === 'push' && event.before && event.after) {
      if (/^0+$/.test(event.before)) {
        allScopes();
        process.exit(0);
      }
      files = changedFiles(event.before, '..');
    } else {
      allScopes();
      process.exit(0);
    }

    const matches = (pattern) => files.some((file) => pattern.test(file));
    const broadRuntimeChange = matches(
      /^(src\/engines\/(canvas|animation)|src\/core)\//i,
    ) || matches(
      /^(package\.json|package-lock\.json|vite\.config\.ts)$/i,
    ) || matches(
      /^\.github\/scripts\/detect-performance-scopes\.mjs$/i,
    );

    const outputs = {
      run_all: false,
      skinning: broadRuntimeChange || matches(/path.?skinning|skin.?weights/i),
      perf_tests: broadRuntimeChange || matches(/\.perf\.test\.|snapp/i),
      physics: broadRuntimeChange || matches(/character.?physics|physics/i),
      character_rig: broadRuntimeChange || matches(/character.?rig|bone|rig|secondary.?motion/i),
    };

    console.info('Changed files considered for performance validation:');
    for (const file of files) console.info(`- ${file}`);
    console.info('Selected performance scopes:', outputs);
    writePerformanceScopes(outputs);
  }
} catch (error) {
  console.error('Could not safely determine changed performance scopes. Running all benchmarks instead.', error);
  allScopes();
}
