import { describe, expect, it } from 'vitest';
import { createBrowserCharacterInputAdapter } from '../src/app/workspace/characterInputAdapter';

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<EventListener>>();

  addEventListener(type: string, listener: EventListener): void {
    const listeners = this.listeners.get(type) ?? new Set<EventListener>();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, init: Record<string, unknown> = {}): void {
    const event = new Event(type);
    for (const [key, value] of Object.entries(init)) {
      Object.defineProperty(event, key, { configurable: true, value });
    }
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

describe('browser character input adapter', () => {
  it('captures keyboard/gamepad snapshots and clears held keys on blur, hidden, and pagehide', () => {
    const windowTarget = new FakeEventTarget();
    const documentTarget = Object.assign(
      new FakeEventTarget(),
      { visibilityState: 'visible' as DocumentVisibilityState },
    );
    const gamepad = {
      index: 2,
      connected: true,
      axes: [0.5, Number.NaN],
      buttons: [{ pressed: true, value: 1 }, { pressed: false, value: 0.35 }],
    } as unknown as Gamepad;
    let gamepadReads = 0;

    const adapter = createBrowserCharacterInputAdapter({
      eventTarget: windowTarget,
      documentTarget,
      getGamepads: () => {
        gamepadReads += 1;
        return [gamepad, null];
      },
    });

    windowTarget.dispatch('keydown', { code: 'KeyD', target: null });
    windowTarget.dispatch('keydown', { code: 'Space', target: null });
    expect([...adapter.readFrame().keyboardCodes].sort()).toEqual(['KeyD', 'Space']);
    expect(adapter.readFrame().gamepads).toEqual([{
      index: 2,
      connected: true,
      axes: [0.5, 0],
      buttons: [{ pressed: true, value: 1 }, { pressed: false, value: 0.35 }],
    }]);

    windowTarget.dispatch('keyup', { code: 'KeyD' });
    expect([...adapter.readFrame().keyboardCodes]).toEqual(['Space']);

    windowTarget.dispatch('blur');
    expect(adapter.readFrame().keyboardCodes.size).toBe(0);

    windowTarget.dispatch('keydown', { code: 'KeyA', target: null });
    Object.assign(documentTarget, { visibilityState: 'hidden' });
    documentTarget.dispatch('visibilitychange');
    expect(adapter.readFrame().keyboardCodes.size).toBe(0);

    windowTarget.dispatch('keydown', { code: 'KeyB', target: null });
    windowTarget.dispatch('pagehide');
    expect(adapter.readFrame().keyboardCodes.size).toBe(0);

    adapter.dispose();
    adapter.dispose();
    expect(windowTarget.listenerCount('keydown')).toBe(0);
    expect(windowTarget.listenerCount('keyup')).toBe(0);
    expect(windowTarget.listenerCount('blur')).toBe(0);
    expect(windowTarget.listenerCount('pagehide')).toBe(0);
    expect(documentTarget.listenerCount('visibilitychange')).toBe(0);
    const readsBeforeDisposedFrame = gamepadReads;
    expect(adapter.readFrame()).toEqual({ keyboardCodes: new Set(), gamepads: [] });
    expect(gamepadReads).toBe(readsBeforeDisposedFrame);
  });

  it('does not capture editable input fields', () => {
    const windowTarget = new FakeEventTarget();
    const adapter = createBrowserCharacterInputAdapter({
      eventTarget: windowTarget,
      getGamepads: () => [],
    });

    windowTarget.dispatch('keydown', { code: 'KeyA', target: { tagName: 'INPUT' } });
    windowTarget.dispatch('keydown', { code: 'KeyB', target: { isContentEditable: true } });
    windowTarget.dispatch('keydown', {
      code: 'KeyC',
      target: { getAttribute: (name: string) => name === 'contenteditable' ? 'true' : null },
    });
    expect(adapter.readFrame().keyboardCodes.size).toBe(0);
    adapter.dispose();
  });

  it('keeps keyboard input alive when gamepad polling fails', () => {
    const windowTarget = new FakeEventTarget();
    const adapter = createBrowserCharacterInputAdapter({
      eventTarget: windowTarget,
      getGamepads: () => { throw new Error('Gamepad API unavailable'); },
    });
    windowTarget.dispatch('keydown', { code: 'KeyD', target: null });
    expect(adapter.readFrame().gamepads).toEqual([]);
    expect([...adapter.readFrame().keyboardCodes]).toEqual(['KeyD']);
    adapter.dispose();
  });
});
