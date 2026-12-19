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
  readonly eventTarget?: CharacterInputEventTarget;
  readonly documentTarget?: CharacterInputDocumentTarget;
  readonly getGamepads?: () => ArrayLike<Gamepad | null>;
  readonly ignoreEditableTargets?: boolean;
}

export interface BrowserCharacterInputFrame {
  readonly keyboardCodes: ReadonlySet<string>;
  readonly gamepads: readonly GamepadSnapshot[];
}

export interface BrowserCharacterInputAdapter {
  readFrame(): BrowserCharacterInputFrame;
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

function snapshotGamepads(
  source: ArrayLike<Gamepad | null> | undefined,
): readonly GamepadSnapshot[] {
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

function emptyFrame(): BrowserCharacterInputFrame {
  return { keyboardCodes: new Set<string>(), gamepads: [] };
}

/**
 * Browser-only input adapter. The engine receives plain snapshots and never reads
 * window, document, navigator, DOM events, or physical devices directly.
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
    if (disposed) return;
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
    if (
      documentTarget?.visibilityState !== undefined &&
      documentTarget.visibilityState !== 'visible'
    ) clearKeys();
  };

  eventTarget.addEventListener('keydown', handleKeyDown);
  eventTarget.addEventListener('keyup', handleKeyUp);
  eventTarget.addEventListener('blur', clearKeys);
  eventTarget.addEventListener('pagehide', clearKeys);
  documentTarget?.addEventListener('visibilitychange', handleVisibilityChange);

  return {
    readFrame: () => {
      if (disposed) return emptyFrame();
      let gamepads: ArrayLike<Gamepad | null> = [];
      try {
        gamepads = getGamepads() ?? [];
      } catch {
        // Device APIs may be blocked or unavailable; keyboard input remains usable.
      }
      return {
        keyboardCodes: new Set(pressedCodes),
        gamepads: snapshotGamepads(gamepads),
      };
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      eventTarget.removeEventListener('keydown', handleKeyDown);
      eventTarget.removeEventListener('keyup', handleKeyUp);
      eventTarget.removeEventListener('blur', clearKeys);
      eventTarget.removeEventListener('pagehide', clearKeys);
      documentTarget?.removeEventListener('visibilitychange', handleVisibilityChange);
      pressedCodes.clear();
    },
  };
}
