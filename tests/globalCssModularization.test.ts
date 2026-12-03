import { describe, expect, it } from 'vitest';

const GLOBAL_CSS_URL = new URL('../src/styles/global.css', import.meta.url);
const GLOBAL_PARTIALS_DIR_URL = new URL('../src/styles/global/', import.meta.url);

async function loadFs() {
  const fsSpec = 'node:fs/promises';
  return (await import(/* @vite-ignore */ fsSpec)) as {
    readFile: (path: URL, encoding: 'utf8') => Promise<string>;
    readdir: (path: URL) => Promise<string[]>;
  };
}

function parseLocalImports(cssSource: string): string[] {
  const matches = [...cssSource.matchAll(/^@import\s+['"](\.[^'"]+)['"]\s*;/gm)];
  return matches.map((m) => m[1]!);
}

function hasBalancedBraces(cssSource: string): boolean {
  let depth = 0;
  let inComment = false;
  for (let i = 0; i < cssSource.length; i += 1) {
    if (!inComment && cssSource[i] === '/' && cssSource[i + 1] === '*') {
      inComment = true;
      i += 1;
      continue;
    }
    if (inComment && cssSource[i] === '*' && cssSource[i + 1] === '/') {
      inComment = false;
      i += 1;
      continue;
    }
    if (!inComment) {
      if (cssSource[i] === '{') depth += 1;
      else if (cssSource[i] === '}') {
        depth -= 1;
        if (depth < 0) return false;
      }
    }
  }
  return !inComment && depth === 0;
}

describe('global.css modular architecture', () => {
  it('imports every partial in src/styles/global/ without duplicates or orphaned files', async () => {
    const { readFile, readdir } = await loadFs();
    const entrySource = await readFile(GLOBAL_CSS_URL, 'utf8');
    const imports = parseLocalImports(entrySource);

    expect(imports.length).toBeGreaterThanOrEqual(15);
    expect(new Set(imports).size).toBe(imports.length);

    const importedBasenames = imports.map((rel) => {
      expect(rel.startsWith('./global/')).toBe(true);
      return rel.slice('./global/'.length);
    });

    const filesOnDisk = (await readdir(GLOBAL_PARTIALS_DIR_URL))
      .filter((name: string) => name.endsWith('.css'))
      .sort();

    expect([...importedBasenames].sort()).toEqual(filesOnDisk);
  });

  it('keeps each partial compact, syntax-balanced, and preserves core studio selectors', async () => {
    const { readFile } = await loadFs();
    const entrySource = await readFile(GLOBAL_CSS_URL, 'utf8');
    const imports = parseLocalImports(entrySource);

    const combinedParts = await Promise.all(
      imports.map(async (relPath) => {
        const content = await readFile(new URL(relPath, GLOBAL_CSS_URL), 'utf8');
        const lineCount = content.split('\n').length;

        expect(lineCount, `${relPath} should stay compact (< 1050 lines)`).toBeLessThan(1050);
        expect(hasBalancedBraces(content), `${relPath} must have balanced braces/comments`).toBe(true);
        return content;
      }),
    );

    const resolvedCss = combinedParts.join('\n');
    expect(resolvedCss).toContain(':root {');
    expect(resolvedCss).toContain('.app-shell {');
    expect(resolvedCss).toContain('.pages-rack-panel');
    expect(resolvedCss).toContain('.nl-studio {');
    expect(resolvedCss).toContain('.motion-timeline-dock');
    expect(resolvedCss).toContain('.inspector-panel');
    expect(resolvedCss).toContain('.motion-timeline-dock.is-state-machine-mode');
    expect(resolvedCss).toContain('.live-preview-sm-toggle-btn');
  });
});

const STUDIO_THEME_CSS_URL = new URL('../src/styles/studioTheme.css', import.meta.url);
const STUDIO_THEME_PARTIALS_DIR_URL = new URL('../src/styles/theme/', import.meta.url);

describe('studioTheme.css modular architecture', () => {
  it('imports every partial in src/styles/theme/ without duplicates or orphaned files', async () => {
    const { readFile, readdir } = await loadFs();
    const entrySource = await readFile(STUDIO_THEME_CSS_URL, 'utf8');
    const imports = parseLocalImports(entrySource);

    expect(imports.length).toBeGreaterThanOrEqual(15);
    expect(new Set(imports).size).toBe(imports.length);

    const importedBasenames = imports.map((rel) => {
      expect(rel.startsWith('./theme/')).toBe(true);
      return rel.slice('./theme/'.length);
    });

    const filesOnDisk = (await readdir(STUDIO_THEME_PARTIALS_DIR_URL))
      .filter((name: string) => name.endsWith('.css'))
      .sort();

    expect([...importedBasenames].sort()).toEqual(filesOnDisk);
  });

  it('keeps each theme partial compact, syntax-balanced, and preserves core studio theme selectors', async () => {
    const { readFile } = await loadFs();
    const entrySource = await readFile(STUDIO_THEME_CSS_URL, 'utf8');
    const imports = parseLocalImports(entrySource);

    const combinedParts = await Promise.all(
      imports.map(async (relPath) => {
        const content = await readFile(new URL(relPath, STUDIO_THEME_CSS_URL), 'utf8');
        const lineCount = content.split('\n').length;

        expect(lineCount, `${relPath} should stay compact (< 1050 lines)`).toBeLessThan(1050);
        expect(hasBalancedBraces(content), `${relPath} must have balanced braces/comments`).toBe(true);
        return content;
      }),
    );

    const resolvedCss = combinedParts.join('\n');
    expect(resolvedCss).toContain('[data-studio-theme="light"]');
    expect(resolvedCss).toContain('.framer-layout-stack');
    expect(resolvedCss).toContain('.template-studio-backdrop');
    expect(resolvedCss).toContain('.mt-path-studio-btn');
    expect(resolvedCss).toContain('.workspace.animation-workspace-docked');
    expect(resolvedCss).toContain('.animation-split-resizer');
  });
});
