import os from 'node:os';
import { createServer } from 'vite';

async function main() {
  const json = process.argv.includes('--json');
  const server = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  try {
    const mod = await server.ssrLoadModule('/scripts/stateMachineBenchmark.ts');
    const report = mod.runStateMachineBenchmark();
    const cpus = os.cpus();
    const environment = {
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
      cpuModel: cpus[0]?.model ?? 'unknown',
      cpuCores: cpus.length,
      nodeVersion: process.version,
    };
    if (json) {
      console.log(JSON.stringify({ environment, ...report }, null, 2));
    } else {
      console.log(
        `Environment: ${environment.platform} ${environment.release} (${environment.arch}) | CPU: ${environment.cpuModel} (${environment.cpuCores} cores) | Node ${environment.nodeVersion}`,
      );
      console.log(mod.formatStateMachineBenchmarkReport(report));
    }
    if (!report.logicBenchmark.withinBudget || !report.crossFadeRigBenchmark.withinBudget) {
      process.exitCode = 1;
    }
    if (!report.logicBenchmark.deterministicMatch || !report.crossFadeRigBenchmark.deterministicMatch) {
      process.exitCode = 1;
    }
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error('Folio State Machine benchmark failed:', error);
  process.exitCode = 1;
});
