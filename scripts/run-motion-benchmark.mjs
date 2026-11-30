import { createServer } from 'vite';

async function main() {
  const json = process.argv.includes('--json');
  const server = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  try {
    const mod = await server.ssrLoadModule('/scripts/motionBenchmark.ts');
    const report = mod.runMotionBenchmark();
    if (json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(mod.formatMotionBenchmarkReport(report));
    }
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error('Folio Motion benchmark failed:', error);
  process.exitCode = 1;
});
