import { createServer } from 'vite';

const scales = [50, 100, 250, 500, 1000];

async function main() {
  const server = await createServer({
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'error',
  });

  try {
    const mod = await server.ssrLoadModule('/scripts/colorEditBenchmark.ts');
    const results = [];
    for (const count of scales) {
      results.push(mod.runColorAuditForScale(count, 40));
    }
    console.log(JSON.stringify(results, null, 2));
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error('Color edit benchmark failed:', error);
  process.exitCode = 1;
});
