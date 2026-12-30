import { describe, expect, it, vi } from 'vitest';
import { NumericInput } from '../src/app/workspace/NumericInput';

interface MockInputElement {
  type: string;
  inputMode: string;
  value: string;
}

interface MockInputEvent {
  currentTarget: MockInputElement;
  preventDefault: ReturnType<typeof vi.fn>;
  defaultPrevented: boolean;
}

interface InputVNode {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
  readonly ref?: (element: MockInputElement | null) => void;
}

function getInput(tree: unknown): InputVNode {
  const vnode = tree as InputVNode;
  if (vnode.type !== 'input') throw new Error('NumericInput should render a single input element.');
  return vnode;
}

function createInput(value = '0'): MockInputElement {
  return { type: 'number', inputMode: '', value };
}

function dispatch(handler: unknown, currentTarget: MockInputElement, value: string): MockInputEvent {
  currentTarget.value = value;
  const event: MockInputEvent = {
    currentTarget,
    preventDefault: vi.fn(),
    defaultPrevented: false,
  };
  (handler as (event: MockInputEvent) => void)(event);
  return event;
}

describe('NumericInput decimal editing', () => {
  it('switches the mounted control to text and restores an unfinished decimal draft after rerender', () => {
    const tree = NumericInput({ value: 0, min: 0, max: 1, step: 'any' });
    const input = getInput(tree);
    expect(input.props.type).toBe('number');
    expect(input.props.value).toBe(0);
    expect(input.props.min).toBe(0);
    expect(input.props.max).toBe(1);
    expect(input.props.inputMode).toBe('decimal');

    const element = createInput();
    expect(typeof input.ref).toBe('function');
    input.ref?.(element);
    expect(element.type).toBe('text');
    expect(element.inputMode).toBe('decimal');

    dispatch(input.props.onInput, element, '0.');
    element.value = '0'; // Simulate a controlled rerender from the last committed number.
    input.ref?.(element);
    expect(element.value).toBe('0.');
  });

  it('does not dispatch incomplete "." or "0." drafts but accepts 0.5', () => {
    const onInput = vi.fn();
    const input = getInput(NumericInput({ value: 0, onInput }));
    const element = createInput();
    dispatch(input.props.onInput, element, '.');
    dispatch(input.props.onInput, element, '0.');
    expect(onInput).not.toHaveBeenCalled();
    expect(element.value).toBe('0.');

    const complete = dispatch(input.props.onInput, element, '0.5');
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onInput.mock.calls[0][0]).toBe(complete);
    expect(element.value).toBe('0.5');
  });

  it('accepts leading-dot decimals and preserves the onChange callback contract', () => {
    const onChange = vi.fn();
    const input = getInput(NumericInput({ value: 0, onChange, min: 0, max: 1 }));
    const element = createInput();
    const event = dispatch(input.props.onInput, element, '.25');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toBe(event);
  });

  it('restores the last committed value if an unfinished dot is blurred', () => {
    const onInput = vi.fn();
    const input = getInput(NumericInput({ value: 12, onInput }));
    const element = createInput('12');
    dispatch(input.props.onInput, element, '.');
    const blurEvent = {
      currentTarget: element,
    };
    (input.props.onBlur as (event: typeof blurEvent) => void)(blurEvent);
    expect(element.value).toBe('12');
    expect(onInput).not.toHaveBeenCalled();
  });

  it('dispatches an empty value so legacy form handlers can clear it to null', () => {
    const onInput = vi.fn();
    const input = getInput(NumericInput({ value: 2, onInput }));
    const element = createInput('2');
    const event = dispatch(input.props.onInput, element, '');
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onInput.mock.calls[0][0]).toBe(event);
    expect(element.value).toBe('');
  });
});
