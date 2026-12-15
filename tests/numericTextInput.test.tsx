import { describe, expect, it, vi } from 'vitest';

vi.mock('preact/hooks', () => ({
  useEffect: () => undefined,
  useRef: <T,>(current: T) => ({ current }),
  useState: <T,>(initial: T | (() => T)) => [
    typeof initial === 'function' ? (initial as () => T)() : initial,
    () => undefined,
  ],
}));

import { NumericTextInput } from '../src/app/workspace/NumericTextInput';

interface InputVNode {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

function getInput(tree: unknown): InputVNode {
  const vnode = tree as InputVNode;
  if (vnode.type !== 'input') {
    throw new Error('NumericTextInput should render a single input element.');
  }
  return vnode;
}

describe('NumericTextInput decimal editing', () => {
  it('preserves a trailing decimal point while the user is entering a fractional number', () => {
    const onValueChange = vi.fn();
    const tree = NumericTextInput({
      value: 0,
      onValueChange,
      ariaLabel: 'Opacity',
      min: 0,
      max: 1,
      step: 0.1,
    });
    const input = getInput(tree);
    const onInput = input.props.onInput as (event: { currentTarget: { value: string } }) => void;

    expect(input.props.type).toBe('text');
    expect(input.props.inputMode).toBe('decimal');

    onInput({ currentTarget: { value: '0.' } });
    expect(onValueChange).not.toHaveBeenCalled();

    onInput({ currentTarget: { value: '0.1' } });
    expect(onValueChange).toHaveBeenCalledTimes(1);
    expect(onValueChange).toHaveBeenCalledWith(0.1);
  });

  it('accepts a decimal typed with a leading dot and clamps only valid committed numbers', () => {
    const onValueChange = vi.fn();
    const tree = NumericTextInput({
      value: 0,
      onValueChange,
      ariaLabel: 'Layer weight',
      min: 0,
      max: 1,
    });
    const input = getInput(tree);
    const onInput = input.props.onInput as (event: { currentTarget: { value: string } }) => void;

    onInput({ currentTarget: { value: '.25' } });
    expect(onValueChange).toHaveBeenCalledWith(0.25);

    onInput({ currentTarget: { value: '1.25' } });
    expect(onValueChange).toHaveBeenLastCalledWith(1);
  });
});
