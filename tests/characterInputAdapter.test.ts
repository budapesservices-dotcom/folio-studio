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

  dispatchEvent(event: Event): void {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function keyboardEvent(type: string, code: string, target?: object): Event {
  const event = Object.assign(new Event(type), { code });
  if (target) Object.defineProperty(event, 'target', { configurable: true, value: target });
  return event;
}

describe('browser character input adapter', () => {
  it('captures keyboard codes and connected multi-gamepad snapshots and cleans up listeners', () => {
    const windowTarget = new FakeEventTarget();
    const documentTarget = Object.assign(new FakeEventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
    const gamepad = {
      index: 2,
      connected: true,
      axes: [0.5, -0.25],
      buttons: [{ pressed: true, value: 1 }, { pressed: false, value: 0.35 }],
    } as unknown as Gamepad;

    const adapter = createBrowserCharacterInputAdapter({
      eventTarget: windowTarget,
      documentTarget,
      getGamepads: () => [gamepad, null],
    });

    windowTarget.dispatch('keydown', { code: 'KeyD', target: null });
    windowTarget.dispatch('keydown', { code: 'Space', target: null });
    const frame = adapter.readFrame();
    expect([...frame.keyboardCodes].sort()).toEqual(['KeyD', 'Space']);
    expect(frame.gamepads).toEqual([{
      index: 2,
      connected: true,
      axes: [0.5, -0.25],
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

    adapter.dispose();
    adapter.dispose();
    expect(windowTarget.listenerCount('keydown')).toBe(0);
    expect(windowTarget.listenerCount('keyup')).toBe(0);
    expect(windowTarget.listenerCount('blur')).toBe(0);
    expect(documentTarget.listenerCount('visibilitychange')).toBe(0);
  });

  it('does not capture text entry and can be safely used outside the browser with injected adapters', () => {
    const windowTarget = new FakeEventTarget();
    const adapter = createBrowserCharacterInputAdapter({
      eventTarget: windowTarget,
      getGamepads: () => [],
    });
    windowTarget.dispatchEvent(keyboardEvent('keydown', 'KeyA', { tagName: 'INPUT' }));
    expect(adapter.readFrame().keyboardCodes.size).toBe(0);
    adapter.dispose();
  });
});
