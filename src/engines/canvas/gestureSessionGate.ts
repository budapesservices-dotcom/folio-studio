export type GestureAbortReason =
  | 'undo'
  | 'redo'
  | 'blur'
  | 'pointercancel'
  | 'lostpointercapture'
  | 'tool-change'
  | 'document-change'
  | 'escape'
  | 'external';

export interface GestureCommitToken {
  readonly documentId: string;
  readonly startRevision: number;
  readonly startGestureEpoch: number;
}

export interface GestureGateState {
  readonly documentId: string;
  readonly documentRevision: number;
  readonly gestureEpoch: number;
  readonly activeToken: GestureCommitToken | null;
}

/**
 * Pure dual-gate check: a gesture commit is valid only if the target document,
 * runtime document revision, and runtime gesture epoch still match the token
 * captured when the gesture started.
 */
export function isGestureCommitTokenValid(
  token: GestureCommitToken | null,
  state: Pick<GestureGateState, 'documentId' | 'documentRevision' | 'gestureEpoch'>,
): boolean {
  if (!token) return false;
  return (
    token.documentId === state.documentId &&
    token.startRevision === state.documentRevision &&
    token.startGestureEpoch === state.gestureEpoch
  );
}

export interface GestureSessionController {
  getState(): GestureGateState;
  hasActiveGesture(): boolean;
  beginGesture(): GestureCommitToken;
  syncDocument(documentId: string, documentChanged: boolean): void;
  bumpDocumentRevision(): number;
  bumpGestureEpoch(): number;
  canCommitActiveGesture(): boolean;
  endGesture(): void;
  abortActiveGesture(
    reason: GestureAbortReason,
    releaseCapture?: () => void,
    onAbortCleanup?: () => void,
  ): boolean;
}

/**
 * Runtime-only gesture session controller managing dual-gate tokens
 * (`documentId`, `documentRevision`, `gestureEpoch`) and idempotent aborts.
 * Never serialized into `.flop` documents.
 */
export function createGestureSessionController(
  initialDocumentId: string,
): GestureSessionController {
  let documentId = initialDocumentId;
  let documentRevision = 0;
  let gestureEpoch = 0;
  let activeToken: GestureCommitToken | null = null;
  let captureReleasedForActive = false;

  const getState = (): GestureGateState => ({
    documentId,
    documentRevision,
    gestureEpoch,
    activeToken,
  });

  return {
    getState,
    hasActiveGesture: () => activeToken !== null,
    beginGesture() {
      captureReleasedForActive = false;
      activeToken = {
        documentId,
        startRevision: documentRevision,
        startGestureEpoch: gestureEpoch,
      };
      return activeToken;
    },
    syncDocument(nextDocumentId: string, documentChanged: boolean) {
      if (nextDocumentId !== documentId) {
        documentId = nextDocumentId;
        documentRevision += 1;
        gestureEpoch += 1;
        activeToken = null;
        captureReleasedForActive = false;
        return;
      }
      if (documentChanged) {
        documentRevision += 1;
      }
    },
    bumpDocumentRevision() {
      documentRevision += 1;
      return documentRevision;
    },
    bumpGestureEpoch() {
      gestureEpoch += 1;
      return gestureEpoch;
    },
    canCommitActiveGesture() {
      if (!activeToken) return true;
      return isGestureCommitTokenValid(activeToken, {
        documentId,
        documentRevision,
        gestureEpoch,
      });
    },
    endGesture() {
      activeToken = null;
      captureReleasedForActive = false;
    },
    abortActiveGesture(_reason, releaseCapture, onAbortCleanup) {
      if (!activeToken) return false;
      activeToken = null;
      gestureEpoch += 1;
      if (releaseCapture && !captureReleasedForActive) {
        captureReleasedForActive = true;
        try {
          releaseCapture();
        } catch {
          // Pointer capture may already have been released by the browser.
        }
      }
      onAbortCleanup?.();
      return true;
    },
  };
}

export interface ActiveCanvasGestureBridge {
  readonly hasActiveGesture: () => boolean;
  readonly abortActiveGesture: (reason: GestureAbortReason) => boolean;
}

const activeCanvasGestureBridges = new Set<ActiveCanvasGestureBridge>();

export function registerActiveCanvasGestureBridge(
  bridge: ActiveCanvasGestureBridge,
): () => void {
  activeCanvasGestureBridges.add(bridge);
  return () => {
    activeCanvasGestureBridges.delete(bridge);
  };
}

export function hasActiveCanvasGesture(): boolean {
  for (const bridge of activeCanvasGestureBridges) {
    if (bridge.hasActiveGesture()) return true;
  }
  return false;
}

export function tryAbortActiveCanvasGesture(reason: GestureAbortReason): boolean {
  let aborted = false;
  for (const bridge of activeCanvasGestureBridges) {
    if (bridge.abortActiveGesture(reason)) {
      aborted = true;
    }
  }
  return aborted;
}

/**
 * Abort-First UX contract for Undo/Redo shortcuts and toolbar buttons:
 * - If an active pointer gesture is in flight, aborts the gesture and returns `false`
 *   without executing history undo/redo.
 * - Otherwise executes `executeHistory()` and returns `true`.
 */
export function runAbortFirstUndoRedo(
  action: 'undo' | 'redo',
  executeHistory: () => void,
): boolean {
  if (tryAbortActiveCanvasGesture(action)) {
    return false;
  }
  executeHistory();
  return true;
}
