import { describe, expect, it } from 'vitest';
import { STUDIO_KEYBOARD_SHORTCUTS } from '../src/app/keyboardShortcuts';
import {
  getLoadedStudioTool,
  isStudioToolLoaded,
  loadStudioTool,
} from '../src/engines/canvas/tools/studioRegistry';

describe('on-demand Studio Canvas tool modules', () => {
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
    expect(isStudioToolLoaded('draw-star')).toBe(true);
    expect(isStudioToolLoaded('rotate')).toBe(true);
  });
});
