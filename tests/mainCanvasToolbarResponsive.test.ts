import { describe, expect, it } from 'vitest';

const CANVAS_WINDOWS_URL = new URL('../src/app/workspace/CanvasWindows.tsx', import.meta.url);
const STUDIO_THEME_URL = new URL('../src/styles/studioTheme.css', import.meta.url);
const WORKSPACE_WINDOW_STYLE_URL = new URL('../src/styles/global/racks-and-workspace-windows.css', import.meta.url);

async function readSource(url: URL): Promise<string> {
  const fsSpec = 'node:fs/promises';
  const fs = (await import(/* @vite-ignore */ fsSpec)) as {
    readFile: (path: URL, encoding: 'utf8') => Promise<string>;
  };
  return fs.readFile(url, 'utf8');
}

describe('Main Canvas responsive toolbar', () => {
  it('keeps every compact action reachable when the workspace is narrowed by sidebars', async () => {
    const [windowsSource, themeSource, workspaceWindowStyleSource] = await Promise.all([
      readSource(CANVAS_WINDOWS_URL),
      readSource(STUDIO_THEME_URL),
      readSource(WORKSPACE_WINDOW_STYLE_URL),
    ]);

    expect(windowsSource).toContain('main-canvas-window');
    expect(windowsSource).toContain('component-canvas-toolbar');
    expect(windowsSource).toContain('prototype-canvas-workspace-toggle');
    expect(windowsSource).toContain('data-window-id={windowId}');
    expect(windowsSource).not.toContain('PrototypeCanvasVisibilityPortal');
    expect(windowsSource).not.toContain('prototype-canvas-toggle-portal');
    expect(windowsSource).toContain('main-canvas-breakpoint-select');
    expect(windowsSource).toContain('main-canvas-alignment-menu');
    expect(windowsSource).toContain('main-canvas-extra-menu');
    expect(windowsSource).toContain('main-canvas-view-menu');
    expect(windowsSource).toContain('main-canvas-menu-action');
    expect(windowsSource).toContain('canvas-bg-compact-trigger');
    expect(windowsSource).toContain('main-prototype-edit-mode');
    expect(windowsSource).toContain('main-prototype-interact-mode');
    expect(windowsSource).toContain('component-prototype-edit-mode');
    expect(windowsSource).toContain('component-prototype-interact-mode');
    expect(windowsSource).toContain('main-reset-prototype-state');
    expect(windowsSource).toContain('component-reset-prototype-state');

    expect(themeSource).toContain('container-name: main-canvas-window');
    expect(themeSource).toContain('@container main-canvas-window (max-width: 940px)');
    expect(themeSource).toContain('@container main-canvas-window (max-width: 760px)');
    expect(themeSource).toContain('main-canvas-alignment-full');
    expect(themeSource).toContain('main-canvas-view-tools');
    expect(themeSource).toContain('main-canvas-compact-menu');
    expect(workspaceWindowStyleSource).toContain('.workspace-toolbar > .breadcrumb { flex-wrap: wrap; row-gap: 6px; }');
    expect(workspaceWindowStyleSource).not.toContain('.prototype-canvas-toggle-portal');
  });

  it('uses workspace-width container queries rather than the browser viewport for compact states', async () => {
    const themeSource = await readSource(STUDIO_THEME_URL);

    expect(themeSource).not.toContain('@media (max-width: 760px)');
    expect(themeSource).not.toContain('@media (max-width: 940px)');
    expect(themeSource).toContain('@container main-canvas-window (max-width: 560px)');
  });
});
