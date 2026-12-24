import type { DocumentRigPoseInput, FolioDocument } from '../../core/document/types';
import type { DocumentRigsEvaluationResult } from '../rig';
import type { PrototypeNodeOverride } from '../prototype/overrideResolution';
export type CanvasAnimationFrameSource = 'component' | 'motion' | 'state-machine' | 'node-logic' | 'prototype' | 'prototype-follow' | 'prototype-state-machine' | 'prototype-instance';
export interface CanvasAnimationFrame {
  readonly document: FolioDocument;
  readonly rigs: DocumentRigsEvaluationResult | null;
  readonly animationTimeMs?: number;
  readonly nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  readonly nodeLogicActive?: boolean;
  /** Per-Component-Instance rig poses produced by lazy Prototype animation bindings. */
  readonly instanceRigPosesByPath?: Readonly<Record<string, Readonly<DocumentRigPoseInput>>>;
}
type FrameListener = (frame: CanvasAnimationFrame | null) => void;
const SOURCE_PRIORITY: Readonly<Record<CanvasAnimationFrameSource, number>> = {
  'node-logic': -1,
  component: 0,
  motion: 1,
  'state-machine': 2,
  prototype: 3,
  'prototype-follow': 4,
  'prototype-state-machine': -2,
  'prototype-instance': -3,
};
const framesByScope = new Map<string, Map<CanvasAnimationFrameSource, CanvasAnimationFrame>>();
const listenersByScope = new Map<string, Set<FrameListener>>();
const lastNotifiedFrameByScope = new Map<string, CanvasAnimationFrame | null>();
export function getCanvasAnimationFrameScopeKey(scope: 'main' | 'component', documentId: string): string { return `${scope}:${documentId}`; }
function getActiveFrame(frames: Map<CanvasAnimationFrameSource, CanvasAnimationFrame> | undefined): CanvasAnimationFrame | null {
  if (!frames) return null;
  let winner: CanvasAnimationFrame | null = null, winnerPriority = -1;
  for (const [source, frame] of frames) {
    if (source === 'node-logic' || source === 'prototype' || source === 'prototype-follow' || source === 'prototype-state-machine' || source === 'prototype-instance') continue;
    const priority = SOURCE_PRIORITY[source];
    if (priority > winnerPriority) {
      winner = frame;
      winnerPriority = priority;
    }
  }

  const nodeLogicFrame = frames.get('node-logic');
  if (!winner) winner = nodeLogicFrame ?? null;
  const componentTimeMs = frames.get('component')?.animationTimeMs;
  if (winner && winner !== nodeLogicFrame && nodeLogicFrame?.nodeOverrides !== undefined) {
    // Keep the active scene/rig frame but apply Node Logic overrides at the same
    // precedence the Canvas previously received through its Preact props.
    const animationTimeMs = winner.animationTimeMs ?? componentTimeMs ?? nodeLogicFrame.animationTimeMs;
    winner = {
      ...winner,
      nodeOverrides: nodeLogicFrame.nodeOverrides,
      nodeLogicActive: nodeLogicFrame.nodeLogicActive,
      ...(animationTimeMs !== undefined ? { animationTimeMs } : {}),
    };
  }
  const prototypeFrame = frames.get('prototype');
  const prototypeFollowFrame = frames.get('prototype-follow');
  const prototypeInstanceFrame = frames.get('prototype-instance');
  if (prototypeFrame || prototypeFollowFrame || prototypeInstanceFrame) {
    const baseFrame = winner ?? nodeLogicFrame ?? prototypeFrame ?? prototypeFollowFrame ?? prototypeInstanceFrame!;
    const mergedOverrides: Record<string, PrototypeNodeOverride> = {
      ...(baseFrame.nodeOverrides ?? {}),
      ...(prototypeFrame?.nodeOverrides ?? {}),
      ...(prototypeInstanceFrame?.nodeOverrides ?? {}),
      ...(prototypeFollowFrame?.nodeOverrides ?? {}),
    };
    winner = {
      ...baseFrame,
      nodeOverrides: mergedOverrides,
      ...(nodeLogicFrame?.nodeLogicActive !== undefined
        ? { nodeLogicActive: nodeLogicFrame.nodeLogicActive }
        : {}),
    };
  }
  const prototypeStateMachineFrame = frames.get('prototype-state-machine');
  if (prototypeStateMachineFrame?.instanceRigPosesByPath) {
    const baseFrame = winner ?? nodeLogicFrame ?? prototypeFrame ?? prototypeStateMachineFrame;
    winner = {
      ...baseFrame,
      instanceRigPosesByPath: {
        ...(baseFrame.instanceRigPosesByPath ?? {}),
        ...prototypeStateMachineFrame.instanceRigPosesByPath,
      },
    };
  }
  if (winner && winner.animationTimeMs === undefined && componentTimeMs !== undefined) {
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
  if (frame && source === 'prototype-state-machine' && frame.instanceRigPosesByPath) {
    const previous = frames.get(source);
    frames.set(source, {
      ...frame,
      instanceRigPosesByPath: {
        ...(previous?.instanceRigPosesByPath ?? {}),
        ...frame.instanceRigPosesByPath,
      },
    });
  } else if (frame) {
    frames.set(source, frame);
  } else {
    frames.delete(source);
  }
  if (frames.size === 0) framesByScope.delete(scopeKey);
  notifyScope(scopeKey);
}

export function clearCanvasAnimationFrameInstance(
  scopeKey: string,
  source: CanvasAnimationFrameSource,
  instancePath: string,
): void {
  const frames = framesByScope.get(scopeKey);
  const frame = frames?.get(source);
  if (!frames || !frame?.instanceRigPosesByPath?.[instancePath]) return;
  const next = { ...frame.instanceRigPosesByPath };
  delete next[instancePath];
  if (Object.keys(next).length === 0) frames.delete(source);
  else frames.set(source, { ...frame, instanceRigPosesByPath: next });
  if (frames.size === 0) framesByScope.delete(scopeKey);
  notifyScope(scopeKey);
}
export function subscribeCanvasAnimationFrame(scopeKey: string, listener: FrameListener): () => void {
  let listeners = listenersByScope.get(scopeKey);
  if (!listeners) { listeners = new Set(); listenersByScope.set(scopeKey, listeners); }
  listeners.add(listener); listener(getActiveFrame(framesByScope.get(scopeKey)));
  return () => { const current = listenersByScope.get(scopeKey); if (!current) return; current.delete(listener); if (current.size === 0) { listenersByScope.delete(scopeKey); if (!framesByScope.has(scopeKey)) lastNotifiedFrameByScope.delete(scopeKey); } };
}

/** Replace only one Component Instance's override slice without touching sibling instances. */
export function publishCanvasAnimationFrameForInstance(
  scopeKey: string,
  instancePath: string,
  frame: CanvasAnimationFrame,
  source: 'prototype-instance' | 'prototype-follow' = 'prototype-instance',
): void {
  let frames = framesByScope.get(scopeKey);
  if (!frames) {
    frames = new Map();
    framesByScope.set(scopeKey, frames);
  }
  const previous = frames.get(source);
  const prefix = `${instancePath}__`;
  const nodeOverrides: Record<string, PrototypeNodeOverride> = {
    ...(previous?.nodeOverrides ?? {}),
  };
  for (const key of Object.keys(nodeOverrides)) {
    if (key.startsWith(prefix)) delete nodeOverrides[key];
  }
  Object.assign(nodeOverrides, frame.nodeOverrides ?? {});
  if (Object.keys(nodeOverrides).length === 0) {
    frames.delete(source);
  } else {
    frames.set(source, { ...frame, nodeOverrides });
  }
  if (frames.size === 0) framesByScope.delete(scopeKey);
  notifyScope(scopeKey);
}

export function clearCanvasAnimationFrameInstanceOverrides(
  scopeKey: string,
  instancePath: string,
  source: 'prototype-instance' | 'prototype-follow' = 'prototype-instance',
): void {
  const frames = framesByScope.get(scopeKey);
  const frame = frames?.get(source);
  if (!frames || !frame?.nodeOverrides) return;
  const prefix = `${instancePath}__`;
  const nodeOverrides = { ...frame.nodeOverrides };
  for (const key of Object.keys(nodeOverrides)) {
    if (key.startsWith(prefix)) delete nodeOverrides[key];
  }
  if (Object.keys(nodeOverrides).length === 0) frames.delete(source);
  else frames.set(source, { ...frame, nodeOverrides });
  if (frames.size === 0) framesByScope.delete(scopeKey);
  notifyScope(scopeKey);
}
