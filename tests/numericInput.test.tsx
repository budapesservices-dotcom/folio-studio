import { describe, expect, it, vi } from 'vitest';

vi.mock('preact/hooks', () => ({
  useEffect: () => undefined,
  useRef: <T,>(current: T) => ({ current }),
  useState: <T,>(initial: T | (() => T)) => [
    typeof initial === 'function' ? (initial as () => T)() : initial,
    () => undefined,
  ],
}));

import { NumericInput } from '../src/app/workspace/NumericInput';

interface InputVNode {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

function getInput(tree: unknown): InputVNode {
  const vnode = tree as InputVNode;
  if (vnode.type !== 'input') throw new Error('NumericInput should render a single input element.');
  return vnode;
}

interface MockInputEvent {
  currentTarget: { value: string };
  preventDefault: ReturnType<typeof vi.fn>;
  defaultPrevented: boolean;
}

function dispatch(handler: unknown, value: string): MockInputEvent {
  const event: MockInputEvent = {
    currentTarget: { value },
    preventDefault: vi.fn(),
    defaultPrevented: false,
  };
  (handler as (event: MockInputEvent) => void)(event);
  return event;
}

describe('NumericInput decimal editing', () => {
  it('keeps unfinished decimal drafts out of project state', () => {
    const onInput = vi.fn();
    const tree = NumericInput({ value: 0, onInput });
    const input = getInput(tree);

    expect(input.props.type).toBe('text');
    expect(input.props.inputMode).toBe('decimal');
    expect(input.props.role).toBe('spinbutton');

    dispatch(input.props.onInput, '.');
    dispatch(input.props.onInput, '0.');
    expect(onInput).not.toHaveBeenCalled();

    dispatch(input.props.onInput, '0.5');
    expect(onInput).toHaveBeenCalledTimes(1);
    expect((onInput.mock.calls[0][0] as { currentTarget: { value: string } }).currentTarget.value).toBe('0.5');
  });

  it('accepts leading-dot decimals and preserves the onChange callback contract', () => {
    const onChange = vi.fn();
    const tree = NumericInput({ value: 0, onChange, min: 0, max: 1 });
    const input = getInput(tree);

    dispatch(input.props.onInput, '.25');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect((onChange.mock.calls[0][0] as { currentTarget: { value: string } }).currentTarget.value).toBe('.25');
  });

  it('reverts an incomplete dot on blur instead of committing zero', () => {
    const onInput = vi.fn();
    const tree = NumericInput({ value: 12, onInput });
    const input = getInput(tree);
    dispatch(input.props.onInput, '.');
    const blurEvent = { currentTarget: { value: '.' } };
    (input.props.onBlur as (event: { currentTarget: { value: string } }) => void)(blurEvent);

    expect(blurEvent.currentTarget.value).toBe('12');
    expect(onInput).not.toHaveBeenCalled();
  });
});
