import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { STUDIO_KEYBOARD_SHORTCUTS } from '../src/app/keyboardShortcuts';
import {
  getLoadedStudioTool,
  getStudioToolGroupsForWorkspace,
  getStudioToolMetadata,
  isStudioToolLoaded,
  loadStudioTool,
} from '../src/engines/canvas/tools/studioRegistry';

describe('on-demand Studio Canvas tool modules', () => {
  it('keeps Canvas color sampling outside the lazy utility-tool handler module', () => {
    const source = readFileSync(
      new URL('../src/engines/canvas/useCanvasOverlayDerivatives.ts', import.meta.url),
      'utf8',
    );
    expect(source).toContain("from './tools/colorSampling'");
    expect(source).not.toContain("from './tools/utility-tools'");
  });
  it('keeps selection, navigation, and rig handlers synchronous while optional tools remain unloaded', () => {
    expect(isStudioToolLoaded('select')).toBe(true);
    expect(isStudioToolLoaded('direct-selection')).toBe(true);
    expect(isStudioToolLoaded('hand')).toBe(true);
    expect(isStudioToolLoaded('bone-create')).toBe(true);
    expect(isStudioToolLoaded('pen')).toBe(false);
    expect(STUDIO_KEYBOARD_SHORTCUTS.some((entry) => entry.toolId === 'lasso-selection')).toBe(true);
    expect(isStudioToolLoaded('lasso-selection')).toBe(false);
    expect(isStudioToolLoaded('draw-rect')).toBe(false);
    expect(getLoadedStudioTool('pen')).toBeNull();
  });

  it('resolves all Tool Rack metadata without loading behavior modules', () => {
    const groups = [
      ...getStudioToolGroupsForWorkspace('main', 'design'),
      ...getStudioToolGroupsForWorkspace('component', 'design'),
      ...getStudioToolGroupsForWorkspace('main', 'animation'),
    ];

    for (const group of groups) {
      for (const toolId of group.tools) {
        const metadata = getStudioToolMetadata(toolId);
        expect(metadata.id).toBe(toolId);
        expect(metadata.label.length).toBeGreaterThan(0);
        expect(metadata.description.length).toBeGreaterThan(0);
        expect(metadata.icon.length).toBeGreaterThan(0);
      }
    }

    expect(getStudioToolMetadata('frame').label).toBe('Frame');
    expect(getStudioToolMetadata('pen').shortcut).toBe('P');
    expect(isStudioToolLoaded('frame')).toBe(false);
    expect(isStudioToolLoaded('pen')).toBe(false);
  });

  it('does not register a lazy tool synchronously before its module has resolved', async () => {
    expect(isStudioToolLoaded('frame')).toBe(false);

    const pending = loadStudioTool('frame');
    // Native ESM dynamic imports settle asynchronously; UI selection must await this promise.
    expect(isStudioToolLoaded('frame')).toBe(false);

    const frame = await pending;
    expect(frame.id).toBe('frame');
    expect(isStudioToolLoaded('frame')).toBe(true);
  });

  it('deduplicates parallel loads for tools in the same vector module', async () => {
    const [pen, pencil] = await Promise.all([loadStudioTool('pen'), loadStudioTool('pencil')]);
    expect(pen.id).toBe('pen');
    expect(pencil.id).toBe('pencil');
    expect(getLoadedStudioTool('pen')).toBe(pen);
    expect(getLoadedStudioTool('pencil')).toBe(pencil);
    expect(await loadStudioTool('pen')).toBe(pen);
  });

  it('loads drawing and utility families only when requested', async () => {
    const [rect, text, eyedropper] = await Promise.all([
      loadStudioTool('draw-rect'),
      loadStudioTool('draw-text'),
      loadStudioTool('eyedropper'),
    ]);
    expect(rect.id).toBe('draw-rect');
    expect(text.id).toBe('draw-text');
    expect(eyedropper.id).toBe('eyedropper');
    expect(getStudioToolMetadata('draw-rect').label).toBe(rect.label);
    expect(getStudioToolMetadata('draw-text').label).toBe(text.label);
    expect(getStudioToolMetadata('eyedropper').label).toBe(eyedropper.label);
    expect(isStudioToolLoaded('draw-star')).toBe(true);
    expect(isStudioToolLoaded('rotate')).toBe(true);
  });
});
