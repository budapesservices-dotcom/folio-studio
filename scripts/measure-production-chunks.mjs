import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const distDirectory = resolve(process.argv[2] ?? 'dist');
const outputPath = process.argv[3] ? resolve(process.argv[3]) : null;
const assetsDirectory = join(distDirectory, 'assets');

function listJavaScriptFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return listJavaScriptFiles(path);
    return entry.isFile() && entry.name.endsWith('.js') ? [path] : [];
  });
}

const files = listJavaScriptFiles(assetsDirectory);
const groups = [
  { key: 'index', prefixes: ['index-', 'index~'] },
  { key: 'canvas-engine', prefixes: ['canvas-engine-', 'canvas-engine~'] },
];
const report = {};

for (const group of groups) {
  const matches = files.filter((path) =>
    group.prefixes.some((prefix) => basename(path).startsWith(prefix)),
  );
  if (matches.length === 0) {
    throw new Error(
      'Missing ' + group.prefixes.join(' or ') + ' JavaScript assets under ' + assetsDirectory + '.',
    );
  }
  report[group.key] = {
    files: matches.map((path) => basename(path)).sort(),
    rawBytes: matches.reduce((total, path) => total + statSync(path).size, 0),
    gzipBytes: matches.reduce((total, path) => total + gzipSync(readFileSync(path)).byteLength, 0),
  };
}

const serialized = JSON.stringify(report, null, 2);
console.log(serialized);
if (outputPath) writeFileSync(outputPath, serialized + '\n');
