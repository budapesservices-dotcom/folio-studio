import { describe, expect, it, vi } from 'vitest';
import type { AnimationBlend2DEntry, StateMachineNumberParameter } from '../src/core/document/types';
import { StateMachineBlend2DPad } from '../src/app/workspace/StateMachineBlend2DPad';
import {
  BLEND2D_PAD_LAYOUT,
  projectBlend2DPoint,
  resolveBlend2DAxisBounds,
  unprojectBlend2DPoint,
} from '../src/app/workspace/stateMachineBlend2DGeometry';

interface VNodeLike {
  type?: unknown;
  props?: Record<string, unknown>;
}

function collectVNodes(node: unknown, output: VNodeLike[] = []): VNodeLike[] {
  if (!node || typeof node !== 'object') return output;
  if (Array.isArray(node)) {
    for (const child of node) collectVNodes(child, output);
    return output;
  }
  const vnode = node as VNodeLike;
  output.push(vnode);
  if (vnode.props && 'children' in vnode.props) collectVNodes(vnode.props.children, output);
  return output;
}

const axisX: StateMachineNumberParameter = {
  id: 'param-speed',
  name: 'Speed',
  type: 'number',
  defaultValue: 5,
  min: 0,
  max: 10,
};
const axisY: StateMachineNumberParameter = {
  id: 'param-depth',
  name: 'Depth',
  type: 'number',
  defaultValue: 5,
  min: -5,
  max: 5,
};
const entries: AnimationBlend2DEntry[] = [
  { id: 'point-idle', clipId: 'clip-idle', x: 0, y: -5 },
  { id: 'point-walk', clipId: 'clip-walk', x: 10, y: -5 },
  { id: 'point-jump', clipId: 'clip-jump', x: 0, y: 5 },
];

describe('State Machine 2D Blend Pad', () => {
  it('projects parameter points to the pad and clamps inverse pointer projection to axis bounds', () => {
    expect(resolveBlend2DAxisBounds(axisX)).toEqual({ min: 0, max: 10 });
    expect(projectBlend2DPoint({ x: 0, y: -5 }, axisX, axisY)).toEqual({
      x: BLEND2D_PAD_LAYOUT.left,
      y: BLEND2D_PAD_LAYOUT.height - BLEND2D_PAD_LAYOUT.bottom,
    });
    expect(projectBlend2DPoint({ x: 10, y: 5 }, axisX, axisY)).toEqual({
      x: BLEND2D_PAD_LAYOUT.width - BLEND2D_PAD_LAYOUT.right,
      y: BLEND2D_PAD_LAYOUT.top,
    });
    expect(unprojectBlend2DPoint(-100, 999, axisX, axisY)).toEqual({ x: 0, y: -5 });
    expect(unprojectBlend2DPoint(999, -100, axisX, axisY)).toEqual({ x: 10, y: 5 });
  });

  it('renders labeled accessible clip points and maps pointer drag into parameter coordinates', () => {
    const onMoveEntry = vi.fn();
    const tree = StateMachineBlend2DPad({
      entries,
      parameterX: axisX,
      parameterY: axisY,
      clips: [
        { id: 'clip-idle', name: 'Idle' },
        { id: 'clip-walk', name: 'Walk' },
        { id: 'clip-jump', name: 'Jump' },
      ],
      onMoveEntry,
    });
    const nodes = collectVNodes(tree);
    const pad = nodes.find((node) => node.props?.['data-testid'] === 'sm-blend2d-pad');
    const walkPoint = nodes.find((node) => node.props?.['data-testid'] === 'sm-blend2d-pad-point-point-walk');
    expect(pad?.props?.['aria-label']).toBe('2D Blend Space map for Speed and Depth');
    expect(walkPoint?.props?.['aria-label']).toBe('Walk, X 10, Y -5');

    const setPointerCapture = vi.fn();
    const releasePointerCapture = vi.fn();
    const svg = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: BLEND2D_PAD_LAYOUT.width, height: BLEND2D_PAD_LAYOUT.height }),
    };
    const currentTarget = {
      ownerSVGElement: svg,
      setPointerCapture,
      hasPointerCapture: () => true,
      releasePointerCapture,
    };
    const down = walkPoint?.props?.onPointerDown as (event: unknown) => void;
    const move = walkPoint?.props?.onPointerMove as (event: unknown) => void;
    const up = walkPoint?.props?.onPointerUp as (event: unknown) => void;
    const pointerEvent = (clientX: number, clientY: number, buttons: number) => ({
      currentTarget,
      clientX,
      clientY,
      pointerId: 7,
      buttons,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    });
    down(pointerEvent(
      BLEND2D_PAD_LAYOUT.left + (BLEND2D_PAD_LAYOUT.width - BLEND2D_PAD_LAYOUT.left - BLEND2D_PAD_LAYOUT.right) / 2,
      BLEND2D_PAD_LAYOUT.top + (BLEND2D_PAD_LAYOUT.height - BLEND2D_PAD_LAYOUT.top - BLEND2D_PAD_LAYOUT.bottom) / 2,
      1,
    ));
    expect(setPointerCapture).toHaveBeenCalledWith(7);
    expect(onMoveEntry).toHaveBeenLastCalledWith('point-walk', { x: 5, y: 0 });
    move(pointerEvent(BLEND2D_PAD_LAYOUT.width - BLEND2D_PAD_LAYOUT.right, BLEND2D_PAD_LAYOUT.top, 1));
    expect(onMoveEntry).toHaveBeenLastCalledWith('point-walk', { x: 10, y: 5 });
    up(pointerEvent(200, 100, 0));
    expect(releasePointerCapture).toHaveBeenCalledWith(7);
  });

  it('supports keyboard nudging with fine and coarse modifier steps', () => {
    const onMoveEntry = vi.fn();
    const tree = StateMachineBlend2DPad({
      entries,
      parameterX: axisX,
      parameterY: axisY,
      clips: [{ id: 'clip-idle', name: 'Idle' }],
      onMoveEntry,
    });
    const walkPoint = collectVNodes(tree).find((node) => node.props?.['data-testid'] === 'sm-blend2d-pad-point-point-walk');
    const keyDown = walkPoint?.props?.onKeyDown as (event: unknown) => void;
    const preventDefault = vi.fn();
    keyDown({ currentTarget: {}, key: 'ArrowLeft', shiftKey: false, preventDefault });
    expect(onMoveEntry).toHaveBeenLastCalledWith('point-walk', { x: 9.9, y: -5 });
    keyDown({ currentTarget: {}, key: 'ArrowUp', shiftKey: true, preventDefault });
    expect(onMoveEntry).toHaveBeenLastCalledWith('point-walk', { x: 10, y: -4 });
    expect(preventDefault).toHaveBeenCalledTimes(2);
  });
});
