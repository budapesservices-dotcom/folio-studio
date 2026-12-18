import type {
  CharacterGamepadSnapshot,
  CharacterInputSnapshot,
} from './characterInput';

interface KeyboardEventTargetLike {
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
}

interface GamepadButtonLike {
  readonly pressed: boolean;
  readonly value: number;
}

interface GamepadLike {
  readonly id: string;
  readonly axes: ArrayLike<number>;
  readonly buttons: ArrayLike<GamepadButtonLike>;
}

interface GamepadSourceLike {
  getGamepads(): ArrayLike<GamepadLike | null>;
}

export interface CharacterInputDeviceBridge {
  /** Reads current keyboard keys and all connected browser gamepads. */
  readSnapshot(): CharacterInputSnapshot;
  /** Removes keyboard/blur listeners and releases retained key state. */
  dispose(): void;
}

/**
 * Browser adapter for the pure Character Input resolver.
 *
 * Pass window and navigator (or compatible test doubles) explicitly so the core
 * resolver never reads global browser APIs. Call readSnapshot once per simulation
 * frame; gamepad state is sampled live and hot-plugging is reflected automatically.
 */
export function createBrowserCharacterInputDeviceBridge(
  keyboardTarget: KeyboardEventTargetLike,
  gamepadSource: GamepadSourceLike,
): CharacterInputDeviceBridge {
  const keysDown = new Set<string>();

  const onKeyDown: EventListener = (rawEvent) => {
    const key = (rawEvent as KeyboardEvent).key;
    if (typeof key === 'string' && key.length > 0) keysDown.add(key);
  };
  const onKeyUp: EventListener = (rawEvent) => {
    const key = (rawEvent as KeyboardEvent).key;
    if (typeof key === 'string' && key.length > 0) keysDown.delete(key);
  };
  const onBlur: EventListener = () => keysDown.clear();

  keyboardTarget.addEventListener('keydown', onKeyDown);
  keyboardTarget.addEventListener('keyup', onKeyUp);
  keyboardTarget.addEventListener('blur', onBlur);

  let disposed = false;
  return {
    readSnapshot(): CharacterInputSnapshot {
      if (disposed) return { keysDown: [], gamepads: [] };
      const connected: CharacterGamepadSnapshot[] = [];
      const pads = gamepadSource.getGamepads();
      for (let i = 0; i < pads.length; i += 1) {
        const pad = pads[i];
        if (!pad) continue;
        const buttons: number[] = new Array(pad.buttons.length);
        for (let buttonIndex = 0; buttonIndex < pad.buttons.length; buttonIndex += 1) {
          const button = pad.buttons[buttonIndex];
          const rawValue = button?.value;
          buttons[buttonIndex] = button?.pressed
            ? 1
            : (typeof rawValue === 'number' && Number.isFinite(rawValue)
              ? Math.max(0, Math.min(1, rawValue))
              : 0);
        }
        const axes = new Array<number>(pad.axes.length);
        for (let axisIndex = 0; axisIndex < pad.axes.length; axisIndex += 1) {
          const value = pad.axes[axisIndex];
          axes[axisIndex] = typeof value === 'number' && Number.isFinite(value)
            ? Math.max(-1, Math.min(1, value))
            : 0;
        }
        connected.push({ id: pad.id, axes, buttons });
      }
      return { keysDown: [...keysDown], gamepads: connected };
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      keysDown.clear();
      keyboardTarget.removeEventListener('keydown', onKeyDown);
      keyboardTarget.removeEventListener('keyup', onKeyUp);
      keyboardTarget.removeEventListener('blur', onBlur);
    },
  };
}
