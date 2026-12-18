import type { GamepadSnapshot } from '../../engines/animation';

export interface CharacterInputEventTarget {
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
}

export interface CharacterInputDocumentTarget {
  addEventListener(type: string, listener: EventListener): void;
  removeEventListener(type: string, listener: EventListener): void;
  readonly visibilityState?: DocumentVisibilityState;
}

export interface BrowserCharacterInputAdapterOptions {
  /** Injected Window-like event target; defaults to the current browser window. */
  readonly eventTarget?: CharacterInputEventTarget;
  /** Injected Document-like visibility target; defaults to the current browser document. */
  readonly documentTarget?: CharacterInputDocumentTarget;
  /** Injected Gamepad source; defaults to navigator.getGamepads(). */
  readonly getGamepads?: () => ArrayLike<Gamepad | null>;
  /** Do not capture typing from form fields or contenteditable surfaces. Defaults to true. */
  readonly ignoreEditableTargets?: boolean;
}

export interface BrowserCharacterInputFrame {
  readonly keyboardCodes: ReadonlySet<string>;
  readonly gamepads: readonly GamepadSnapshot[];
}

export interface BrowserCharacterInputAdapter {
  /** Returns a fresh, immutable-by-convention input snapshot for the current frame. */
  readFrame(): BrowserCharacterInputFrame;
  /** Releases listeners and clears all held keys. Safe to call more than once. */
  dispose(): void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const candidate = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
  };
  const tagName = typeof candidate.tagName === 'string' ? candidate.tagName.toLowerCase() : '';
  if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') return true;
  if (candidate.isContentEditable === true) return true;
  return candidate.getAttribute?.('contenteditable') === 'true';
}

function snapshotGamepads(source: ArrayLike<Gamepad | null> | undefined): readonly GamepadSnapshot[] {
  if (!source) return [];
  const snapshots: GamepadSnapshot[] = [];
  for (let index = 0; index < source.length; index += 1) {
    const gamepad = source[index];
    if (!gamepad || !gamepad.connected) continue;
    snapshots.push({
      index: gamepad.index,
      connected: true,
      axes: Array.from(gamepad.axes, (axis) => Number.isFinite(axis) ? axis : 0),
      buttons: Array.from(gamepad.buttons, (button) => ({
        pressed: button.pressed,
        value: Number.isFinite(button.value) ? button.value : 0,
      })),
    });
  }
  return snapshots;
}

/**
 * Browser-only input adapter. The animation engine itself receives plain snapshots
 * and never reads window, document, navigator, DOM events, or hardware directly.
 */
export function createBrowserCharacterInputAdapter(
  options: BrowserCharacterInputAdapterOptions = {},
): BrowserCharacterInputAdapter {
  const eventTarget = options.eventTarget ??
    (typeof window !== 'undefined' ? window : undefined);
  if (!eventTarget) {
    throw new Error('Browser character input requires a Window-like event target.');
  }

  const documentTarget = options.documentTarget ??
    (typeof document !== 'undefined' ? document : undefined);
  const getGamepads = options.getGamepads ?? (() =>
    typeof navigator !== 'undefined' && typeof navigator.getGamepads === 'function'
      ? navigator.getGamepads()
      : []);
  const ignoreEditableTargets = options.ignoreEditableTargets !== false;
  const pressedCodes = new Set<string>();
  let disposed = false;

  const handleKeyDown: EventListener = (event) => {
    if (disposed || !(event instanceof Object)) return;
    if (ignoreEditableTargets && isEditableTarget((event as KeyboardEvent).target)) return;
    const code = (event as KeyboardEvent).code;
    if (typeof code === 'string' && code.length > 0) pressedCodes.add(code);
  };
  const handleKeyUp: EventListener = (event) => {
    if (disposed) return;
    const code = (event as KeyboardEvent).code;
    if (typeof code === 'string') pressedCodes.delete(code);
  };
  const clearKeys = () => pressedCodes.clear();
  const handleVisibilityChange: EventListener = () => {
    if (documentTarget?.visibilityState && documentTarget.visibilityState !== 'visible') {
      clearKeys();
    }
  };

  eventTarget.addEventListener('keydown', handleKeyDown);
  eventTarget.addEventListener('keyup', handleKeyUp);
  eventTarget.addEventListener('blur', clearKeys);
  documentTarget?.addEventListener('visibilitychange', handleVisibilityChange);

  return {
    readFrame: () => ({
      keyboardCodes: new Set(pressedCodes),
      gamepads: snapshotGamepads(getGamepads()),
    }),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      eventTarget.removeEventListener('keydown', handleKeyDown);
      eventTarget.removeEventListener('keyup', handleKeyUp);
      eventTarget.removeEventListener('blur', clearKeys);
      documentTarget?.removeEventListener('visibilitychange', handleVisibilityChange);
      pressedCodes.clear();
    },
  };
}
