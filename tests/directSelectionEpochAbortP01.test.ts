import { describe, expect, it, vi } from 'vitest';
import {
  createGestureSessionController,
  hasActiveCanvasGesture,
  isGestureCommitTokenValid,
  registerActiveCanvasGestureBridge,
  runAbortFirstUndoRedo,
} from '../src/engines/canvas/gestureSessionGate';

describe('P0.1 Central Abort + Dual Epoch/Revision Gate + Abort-First Undo', () => {
  it('(a) allows normal gesture commit exactly once when documentId, revision, and gestureEpoch are unchanged', () => {
    const ctrl = createGestureSessionController('doc-1');
    const token = ctrl.beginGesture();

    expect(ctrl.hasActiveGesture()).toBe(true);
    expect(isGestureCommitTokenValid(token, ctrl.getState())).toBe(true);

    let commitCalls = 0;
    const tryCommit = () => {
      if (ctrl.canCommitActiveGesture()) {
        commitCalls += 1;
        ctrl.endGesture();
      }
    };

    tryCommit();
    expect(commitCalls).toBe(1);
    expect(ctrl.hasActiveGesture()).toBe(false);
  });

  it('(b) rejects stale pointerup commit when documentRevision increments mid-gesture', () => {
    const ctrl = createGestureSessionController('doc-1');
    const token = ctrl.beginGesture();

    // External mutation / programmatic undo increments documentRevision
    ctrl.syncDocument('doc-1', true);

    expect(isGestureCommitTokenValid(token, ctrl.getState())).toBe(false);
    expect(ctrl.canCommitActiveGesture()).toBe(false);

    let commitCalls = 0;
    if (ctrl.canCommitActiveGesture()) commitCalls += 1;
    expect(commitCalls).toBe(0);
  });

  it('(c) rejects stale pointerup commit when gestureEpoch increments via abort, blur, pointercancel, or tool-change', () => {
    const reasons = ['blur', 'pointercancel', 'tool-change', 'undo'] as const;
    for (const reason of reasons) {
      const ctrl = createGestureSessionController('doc-1');
      const token = ctrl.beginGesture();
      const epochBefore = ctrl.getState().gestureEpoch;

      const aborted = ctrl.abortActiveGesture(reason);
      expect(aborted).toBe(true);
      expect(ctrl.getState().gestureEpoch).toBe(epochBefore + 1);
      expect(isGestureCommitTokenValid(token, ctrl.getState())).toBe(false);
    }
  });

  it('(d) rejects commit when documentId changes mid-gesture', () => {
    const ctrl = createGestureSessionController('doc-1');
    const token = ctrl.beginGesture();

    ctrl.syncDocument('doc-2', true);

    expect(ctrl.hasActiveGesture()).toBe(false);
    expect(isGestureCommitTokenValid(token, ctrl.getState())).toBe(false);
  });

  it('(e) Abort-First Ctrl/Cmd+Z: first press aborts gesture without calling undo, second press calls undo once', () => {
    const ctrl = createGestureSessionController('doc-1');
    const releaseCapture = vi.fn();
    const cleanup = vi.fn();
    const unregister = registerActiveCanvasGestureBridge({
      hasActiveGesture: () => ctrl.hasActiveGesture(),
      abortActiveGesture: (reason) => ctrl.abortActiveGesture(reason, releaseCapture, cleanup),
    });

    try {
      ctrl.beginGesture();
      expect(hasActiveCanvasGesture()).toBe(true);

      let undoCalls = 0;
      const firstResult = runAbortFirstUndoRedo('undo', () => {
        undoCalls += 1;
      });
      expect(firstResult).toBe(false);
      expect(undoCalls).toBe(0);
      expect(ctrl.hasActiveGesture()).toBe(false);
      expect(releaseCapture).toHaveBeenCalledTimes(1);
      expect(cleanup).toHaveBeenCalledTimes(1);

      const secondResult = runAbortFirstUndoRedo('undo', () => {
        undoCalls += 1;
      });
      expect(secondResult).toBe(true);
      expect(undoCalls).toBe(1);
    } finally {
      unregister();
    }
  });

  it('(f) Abort-First Redo & toolbar Undo button abort active gesture first without triggering history', () => {
    const ctrl = createGestureSessionController('doc-1');
    const unregister = registerActiveCanvasGestureBridge({
      hasActiveGesture: () => ctrl.hasActiveGesture(),
      abortActiveGesture: (reason) => ctrl.abortActiveGesture(reason),
    });

    try {
      // Redo shortcut while gesture active
      ctrl.beginGesture();
      let redoCalls = 0;
      const redoFirst = runAbortFirstUndoRedo('redo', () => {
        redoCalls += 1;
      });
      expect(redoFirst).toBe(false);
      expect(redoCalls).toBe(0);

      // Toolbar Undo click while gesture active
      ctrl.beginGesture();
      let toolbarUndoCalls = 0;
      const onToolbarUndo = () =>
        runAbortFirstUndoRedo('undo', () => {
          toolbarUndoCalls += 1;
        });

      expect(onToolbarUndo()).toBe(false);
      expect(toolbarUndoCalls).toBe(0);
      expect(onToolbarUndo()).toBe(true);
      expect(toolbarUndoCalls).toBe(1);
    } finally {
      unregister();
    }
  });

  it('(g) abortActiveGesture is idempotent: calling twice releases pointer capture once without throwing', () => {
    const ctrl = createGestureSessionController('doc-1');
    const releaseCapture = vi.fn();
    const cleanup = vi.fn();

    ctrl.beginGesture();
    const first = ctrl.abortActiveGesture('blur', releaseCapture, cleanup);
    const second = ctrl.abortActiveGesture('blur', releaseCapture, cleanup);

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(releaseCapture).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});
