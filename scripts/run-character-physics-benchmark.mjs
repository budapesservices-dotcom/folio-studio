import os from 'node:os';
import { createServer } from 'vite';

function parseArgs(argv) {
  const options = { scale: 'standard', samples: 100, json: false };
  for (const raw of argv) {
    if (raw === '--json') options.json = true;
    else if (raw.startsWith('--scale=')) {
      const value = raw.slice('--scale='.length);
      if (!['small', 'medium', 'large', 'stress', 'standard', 'all'].includes(value)) {
        throw new Error('Unsupported Character Physics benchmark scale: ' + value);
      }
      options.scale = value;
    } else if (raw.startsWith('--samples=')) {
      const value = Number(raw.slice('--samples='.length));
      if (!Number.isInteger(value) || value < 5 || value > 500) {
        throw new Error('Samples must be an integer from 5 to 500.');
      }
      options.samples = value;
    }
  }
  return options;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const server = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });
  try {
    const mod = await server.ssrLoadModule('/scripts/characterPhysicsBenchmark.ts');
    const report = mod.runCharacterPhysicsBenchmark(options);
    const cpus = os.cpus();
    const environment = {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      cpuModel: cpus[0]?.model ?? 'unknown',
      cpuCores: cpus.length,
      totalMemoryBytes: os.totalmem(),
      nodeVersion: process.version,
    };
    if (options.json) {
      console.log(JSON.stringify({ environment, ...report }, null, 2));
    } else {
      console.log(
        'Environment: ' + environment.platform + ' ' + environment.release +
        ' (' + environment.arch + ') | CPU: ' + environment.cpuModel +
        ' (' + environment.cpuCores + ' cores) | RAM: ' +
        Math.round(environment.totalMemoryBytes / (1024 * 1024)) + ' MiB | Node ' +
        environment.nodeVersion,
      );
      console.log(mod.formatCharacterPhysicsBenchmarkReport(report));
    }
    if (report.scenarios.some((scenario) => !scenario.finiteState || !scenario.deterministicMatch)) {
      process.exitCode = 1;
    }
  } finally {
    await server.close();
  }
}
main().catch((error) => {
  console.error('FOLIO Character Physics benchmark failed:', error);
  process.exitCode = 1;
});
