import { describe, expect, it } from 'vitest';
import { createRectNode } from '../src/core/document/factory';
import { computeEditorPasteboardInsets } from '../src/engines/canvas/canvasHelpers';

describe('Editor pasteboard bounds', () => {
  it('reserves visible pasteboard space for off-canvas nodes on every side', () => {
    const left = {
      ...createRectNode(0),
      id: 'off-left',
      x: -120,
      y: -60,
      width: 20,
      height: 40,
      onCanvas: false,
    };
    const rightBottom = {
      ...createRectNode(1),
      id: 'off-right-bottom',
      x: 140,
      y: 80,
      width: 30,
      height: 20,
      rotation: 90,
    };
    const hidden = {
      ...createRectNode(2),
      id: 'hidden-outside',
      x: -900,
      y: -900,
      visible: false,
    };

    expect(computeEditorPasteboardInsets([left, rightBottom, hidden], 100, 100)).toEqual({
      left: 168,
      top: 108,
      right: 113,
      bottom: 53,
    });
  });

  it('keeps a consistent minimum editor margin when all visible nodes stay inside the artboard', () => {
    expect(computeEditorPasteboardInsets([createRectNode(0)], 1440, 900)).toEqual({
      left: 48,
      top: 48,
      right: 48,
      bottom: 48,
    });
  });
});
