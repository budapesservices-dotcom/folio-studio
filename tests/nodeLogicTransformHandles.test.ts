import { describe, expect, it } from 'vitest';
import { createRectNode } from '../src/core/document/factory';
import { applyMatrixToPoint } from '../src/core/transform';
import {
  buildNodeLogicPreviewMatrix,
  solveTransformPreviewScaleDrag,
} from '../src/app/workspace/nodeLogicTransformHandles';

describe('Node Logic transform edge handles', () => {
  const targetNode = {
    ...createRectNode(0),
    id: 'edge-resize-target',
    x: 10,
    y: 20,
    width: 80,
    height: 40,
  };

  it('resizes only the left edge and keeps the opposite right edge fixed', () => {
    const startValues = {
      translateX: 0, translateY: 0, rotate: 0,
      scaleX: 1, scaleY: 1, uniformScale: true,
    };
    const next = solveTransformPreviewScaleDrag({
      targetNode, startValues, origin: 'center', handle: 'w',
      startWorldPoint: { x: 10, y: 40 }, currentWorldPoint: { x: 0, y: 40 },
      shiftKey: false,
    });
    const matrix = buildNodeLogicPreviewMatrix(targetNode, next, 'center');
    const rightAnchor = applyMatrixToPoint(matrix, { x: 90, y: 40 });
    const newLeft = applyMatrixToPoint(matrix, { x: 10, y: 40 });

    expect(rightAnchor.x).toBeCloseTo(90, 3);
    expect(rightAnchor.y).toBeCloseTo(40, 3);
    expect(newLeft.x).toBeCloseTo(0, 3);
    expect(next.scaleX).toBeCloseTo(1.125, 3);
    expect(next.scaleY).toBe(1);
    expect(next.uniformScale).toBe(false);
  });

  it('resizes only the right edge and keeps the opposite left edge fixed', () => {
    const startValues = {
      translateX: 0, translateY: 0, rotate: 0,
      scaleX: 1, scaleY: 1, uniformScale: true,
    };
    const next = solveTransformPreviewScaleDrag({
      targetNode, startValues, origin: 'center', handle: 'e',
      startWorldPoint: { x: 90, y: 40 }, currentWorldPoint: { x: 110, y: 40 },
      shiftKey: false,
    });
    const matrix = buildNodeLogicPreviewMatrix(targetNode, next, 'center');
    const leftAnchor = applyMatrixToPoint(matrix, { x: 10, y: 40 });
    const newRight = applyMatrixToPoint(matrix, { x: 90, y: 40 });

    expect(leftAnchor.x).toBeCloseTo(10, 3);
    expect(leftAnchor.y).toBeCloseTo(40, 3);
    expect(newRight.x).toBeCloseTo(110, 3);
    expect(next.scaleX).toBeCloseTo(1.25, 3);
    expect(next.scaleY).toBe(1);
  });

  it('holds the opposite edge fixed when the layer has rotation and translation', () => {
    const startValues = {
      translateX: 17, translateY: -9, rotate: 28,
      scaleX: 1.2, scaleY: 0.8, uniformScale: false,
    };
    const startMatrix = buildNodeLogicPreviewMatrix(targetNode, startValues, 'center');
    const fixedAnchor = applyMatrixToPoint(startMatrix, { x: 90, y: 40 });
    const startHandle = applyMatrixToPoint(startMatrix, { x: 10, y: 40 });
    const angle = (startValues.rotate * Math.PI) / 180;
    const currentHandle = {
      x: fixedAnchor.x + Math.cos(angle) * -120,
      y: fixedAnchor.y + Math.sin(angle) * -120,
    };
    const next = solveTransformPreviewScaleDrag({
      targetNode, startValues, origin: 'center', handle: 'w',
      startWorldPoint: startHandle, currentWorldPoint: currentHandle,
      shiftKey: false,
    });
    const nextMatrix = buildNodeLogicPreviewMatrix(targetNode, next, 'center');
    const actualAnchor = applyMatrixToPoint(nextMatrix, { x: 90, y: 40 });

    expect(next.scaleX).toBeCloseTo(1.5, 3);
    expect(next.scaleY).toBeCloseTo(0.8, 3);
    expect(actualAnchor.x).toBeCloseTo(fixedAnchor.x, 3);
    expect(actualAnchor.y).toBeCloseTo(fixedAnchor.y, 3);
  });
});
