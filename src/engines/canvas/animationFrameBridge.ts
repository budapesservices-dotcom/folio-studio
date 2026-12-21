import type { FolioDocument } from '../../core/document/types';
import type { DocumentRigsEvaluationResult } from '../rig';
export type CanvasAnimationFrameSource = 'component' | 'motion' | 'state-machine';
export interface CanvasAnimationFrame { readonly document: FolioDocument; readonly rigs: DocumentRigsEvaluationResult | null; /** Clock time for direct embedded Component Instance DOM updates. */ readonly animationTimeMs?: number; }
type FrameListener = (frame: CanvasAnimationFrame | null) => void;
const SOURCE_PRIORITY: Readonly<Record<CanvasAnimationFrameSource, number>> = { component: 0, motion: 1, 'state-machine': 2 };
const framesByScope = new Map<string, Map<CanvasAnimationFrameSource, CanvasAnimationFrame>>();
const listenersByScope = new Map<string, Set<FrameListener>>();
const lastNotifiedFrameByScope = new Map<string, CanvasAnimationFrame | null>();
export function getCanvasAnimationFrameScopeKey(scope: 'main' | 'component', documentId: string): string { return `${scope}:${documentId}`; }
function getActiveFrame(frames: Map<CanvasAnimationFrameSource, CanvasAnimationFrame> | undefined): CanvasAnimationFrame | null {
  if (!frames) return null;
  let winner: CanvasAnimationFrame | null = null, winnerPriority = -1;
  for (const [source, frame] of frames) {
    const priority = SOURCE_PRIORITY[source];
    if (priority > winnerPriority) {
      winner = frame;
      winnerPriority = priority;
    }
  }
  const componentTimeMs = frames.get('component')?.animationTimeMs;
  if (winner && winner.animationTimeMs === undefined && componentTimeMs !== undefined) {
    // Scene/rig ownership follows source priority, while embedded component time
    // remains an independent channel and continues ticking underneath overlays.
    return { ...winner, animationTimeMs: componentTimeMs };
  }
  return winner;
}
function notifyScope(scopeKey: string): void {
  const frame = getActiveFrame(framesByScope.get(scopeKey));
  const listeners = listenersByScope.get(scopeKey);
  if (!listeners || listeners.size === 0) {
    if (!framesByScope.has(scopeKey)) lastNotifiedFrameByScope.delete(scopeKey);
    return;
  }
  if (lastNotifiedFrameByScope.has(scopeKey) && lastNotifiedFrameByScope.get(scopeKey) === frame) {
    return;
  }
  lastNotifiedFrameByScope.set(scopeKey, frame);
  for (const listener of listeners) listener(frame);
}
/** Publish a high-frequency frame without scheduling a Preact render. */
export function publishCanvasAnimationFrame(scopeKey: string, source: CanvasAnimationFrameSource, frame: CanvasAnimationFrame | null): void {
  let frames = framesByScope.get(scopeKey);
  if (!frames) { frames = new Map(); framesByScope.set(scopeKey, frames); }
  if (frame) frames.set(source, frame); else frames.delete(source);
  if (frames.size === 0) framesByScope.delete(scopeKey);
  notifyScope(scopeKey);
}
export function subscribeCanvasAnimationFrame(scopeKey: string, listener: FrameListener): () => void {
  let listeners = listenersByScope.get(scopeKey);
  if (!listeners) { listeners = new Set(); listenersByScope.set(scopeKey, listeners); }
  listeners.add(listener); listener(getActiveFrame(framesByScope.get(scopeKey)));
  return () => { const current = listenersByScope.get(scopeKey); if (!current) return; current.delete(listener); if (current.size === 0) { listenersByScope.delete(scopeKey); if (!framesByScope.has(scopeKey)) lastNotifiedFrameByScope.delete(scopeKey); } };
}
