import { describe, expect, it, vi } from 'vitest';
import { NumericInput } from '../src/app/workspace/NumericInput';

interface InputVNode {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

interface MockInputEvent {
  currentTarget: {
    value: string;
    dataset: Record<string, string | undefined>;
  };
  preventDefault: ReturnType<typeof vi.fn>;
  defaultPrevented: boolean;
}

interface MockInputElement {
  type: string;
  inputMode: string;
  dataset: Record<string, string>;
  value: string;
}

function getInput(tree: unknown): InputVNode {
  const vnode = tree as InputVNode;
  if (vnode.type !== 'input') throw new Error('NumericInput should render a single input element.');
  return vnode;
}

function dispatch(handler: unknown, value: string): MockInputEvent {
  const event: MockInputEvent = {
    currentTarget: { value, dataset: {} },
    preventDefault: vi.fn(),
    defaultPrevented: false,
  };
  (handler as (event: MockInputEvent) => void)(event);
  return event;
}

describe('NumericInput decimal editing', () => {
  it('keeps legacy number-field metadata and switches the mounted DOM control to text', () => {
    const tree = NumericInput({ value: 0, min: 0, max: 1, step: 'any' });
    const input = getInput(tree);
    expect(input.props.type).toBe('number');
    expect(input.props.value).toBe(0);
    expect(input.props.min).toBe(0);
    expect(input.props.max).toBe(1);
    expect(input.props.inputMode).toBe('decimal');

    const element: MockInputElement = {
      type: 'number',
      inputMode: '',
      dataset: { folioNumericEditing: 'true', folioNumericDraft: '0.' },
      value: '0',
    };
    const ref = (input as unknown as { ref?: (element: MockInputElement) => void }).ref;
    expect(typeof ref).toBe('function');
    ref?.(element);
    expect(element.type).toBe('text');
    expect(element.inputMode).toBe('decimal');
    expect(element.value).toBe('0.');
  });

  it('does not dispatch incomplete "." or "0." drafts but accepts 0.5', () => {
    const onInput = vi.fn();
    const input = getInput(NumericInput({ value: 0, onInput }));
    const dot = dispatch(input.props.onInput, '.');
    const partial = dispatch(input.props.onInput, '0.');
    expect(onInput).not.toHaveBeenCalled();
    expect(dot.currentTarget.dataset.folioNumericDraft).toBe('.');
    expect(partial.currentTarget.dataset.folioNumericDraft).toBe('0.');

    const complete = dispatch(input.props.onInput, '0.5');
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onInput.mock.calls[0][0]).toBe(complete);
    expect(complete.currentTarget.dataset.folioNumericLastDispatched).toBe('0.5');
  });

  it('accepts leading-dot decimals and preserves the onChange callback contract', () => {
    const onChange = vi.fn();
    const input = getInput(NumericInput({ value: 0, onChange, min: 0, max: 1 }));
    const event = dispatch(input.props.onInput, '.25');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toBe(event);
  });

  it('restores the last committed value if an unfinished dot is blurred', () => {
    const onInput = vi.fn();
    const input = getInput(NumericInput({ value: 12, onInput }));
    const inputEvent = dispatch(input.props.onInput, '.');
    const blurEvent = {
      currentTarget: {
        value: '.',
        dataset: inputEvent.currentTarget.dataset,
      },
    };
    (input.props.onBlur as (event: typeof blurEvent) => void)(blurEvent);
    expect(blurEvent.currentTarget.value).toBe('12');
    expect(onInput).not.toHaveBeenCalled();
    expect(blurEvent.currentTarget.dataset.folioNumericEditing).toBeUndefined();
  });
});
