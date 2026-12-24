import { appendFileSync, readFileSync } from 'node:fs';

const beforePath = process.argv[2];
const afterPath = process.argv[3];
if (!beforePath || !afterPath) {
  throw new Error('Usage: node scripts/compare-production-chunks.mjs <before.json> <after.json>');
}
const before = JSON.parse(readFileSync(beforePath, 'utf8'));
const after = JSON.parse(readFileSync(afterPath, 'utf8'));

function format(bytes) {
  return (bytes / 1024).toFixed(1) + ' KB';
}
function formatDelta(oldBytes, newBytes) {
  const delta = newBytes - oldBytes;
  const sign = delta > 0 ? '+' : '';
  const percent = oldBytes > 0 ? (delta / oldBytes) * 100 : 0;
  return sign + format(delta) + ' (' + sign + percent.toFixed(1) + '%)';
}

const rows = ['index', 'canvas-engine'].map((key) => {
  const oldChunk = before[key];
  const newChunk = after[key];
  if (!oldChunk || !newChunk) throw new Error('Missing ' + key + ' chunk measurement.');
  return '| ' + key + ' | ' + format(oldChunk.rawBytes) + ' | ' + format(newChunk.rawBytes) +
    ' | ' + formatDelta(oldChunk.rawBytes, newChunk.rawBytes) + ' | ' +
    format(oldChunk.gzipBytes) + ' | ' + format(newChunk.gzipBytes) + ' | ' +
    formatDelta(oldChunk.gzipBytes, newChunk.gzipBytes) + ' |';
});

const report = [
  '## Phase 1 production bundle comparison',
  '',
  '| Chunk | Before raw | After raw | Raw delta | Before gzip | After gzip | Gzip delta |',
  '|---|---:|---:|---:|---:|---:|---:|',
  ...rows,
  '',
  '**Before**: ' + (process.env.BASELINE_SHA ?? 'pinned baseline') + ' (post-PR #46 baseline).',
  '**After**: current verified commit.',
  '',
  '**Emitted files**',
  ...['index', 'canvas-engine'].flatMap((key) => [
    '- ' + key + ' before: ' + before[key].files.join(', '),
    '- ' + key + ' after: ' + after[key].files.join(', '),
  ]),
].join('\n');

console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, report + '\n');
