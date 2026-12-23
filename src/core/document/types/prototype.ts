/**
 * Canonical per-page / per-component interaction scope.
 *
 * State records contain only stable-node-ID deltas. They never clone a component
 * master document; layers are inherited from the current master unless overridden.
 */
import type { LogicConnection, LogicNode } from './logic';

export type PrototypeScopeKind = 'component' | 'page';
export type StateLayerKind = 'base' | 'modifier';

export interface PrototypeStateDef {
  id: string;
  name: string;
  layer: StateLayerKind;
  propertyOverrides: Record<string, Record<string, unknown>>;
  addedNodeIds: string[];
  linkedClipId?: string;
  graphPosition: { x: number; y: number };
}

export type PrototypeTrigger =
  | { type: 'hover'; reversible: true }
  | { type: 'focus'; reversible: true }
  | { type: 'pointerDown'; reversible: boolean }
  | { type: 'click' }
  | { type: 'doubleClick' }
  | { type: 'idle'; delayMs: number }
  | { type: 'pointerTrack'; axis: 'x' | 'y' | 'radial'; hysteresisPx: number; idleMs?: number }
  | { type: 'scrollTrigger'; sectionId: string; start: number; end: number; targetInstanceId?: string };

export type PrototypeAction =
  | { type: 'setState'; targetStateId: string; targetInstanceId?: string }
  | { type: 'toggleState'; stateAId: string; stateBId: string }
  | { type: 'navigatePage'; targetPageId: string }
  | { type: 'openOverlay'; overlayNodeId: string }
  | { type: 'closeOverlay'; overlayNodeId?: string }
  | { type: 'scrollToSection'; sectionId: string; behavior: 'smooth' | 'instant' }
  | { type: 'externalUrl'; url: string; newTab: boolean };

export interface PrototypeTransitionEdge {
  id: string;
  sourceStateId: string;
  sourceNodeId?: string;
  targetStateId?: string;
  trigger: PrototypeTrigger;
  action: PrototypeAction;
  motion: {
    easing: string;
    durationMs: number;
    spring?: { stiffness: number; damping: number; mass?: number };
  };
  customLogicPatch?: PrototypeCustomLogicPatch;
}

/**
 * Lossless, edge-owned Node Logic fragment. Node IDs are stable within this
 * edge fragment and must never be validated against visual DesignNode IDs.
 */
export interface PrototypeCustomLogicPatch {
  guardNodeIds: string[];
  sideEffectNodeIds: string[];
  preservedRawGraph: boolean;
  nodes: LogicNode[];
  connections: LogicConnection[];
}

export interface PrototypeScopeAST {
  schemaVersion: 1;
  scopeId: string;
  scopeKind: PrototypeScopeKind;
  initialStateId: string;
  states: Record<string, PrototypeStateDef>;
  transitions: Record<string, PrototypeTransitionEdge>;
}

/** Typed, atomic mutations routed only through the Native Command Engine. */
export type PrototypeScopeMutation =
  | { type: 'state.create'; state: PrototypeStateDef }
  | { type: 'state.rename'; stateId: string; name: string }
  | { type: 'state.delete'; stateId: string }
  | { type: 'initial.set'; stateId: string }
  | { type: 'override.upsert'; stateId: string; nodeId: string; properties: Record<string, unknown> }
  | { type: 'override.reset'; stateId: string; nodeId: string }
  | { type: 'graph.position'; stateId: string; position: { x: number; y: number }; coalesceKey?: string }
  | { type: 'transition.create'; edge: PrototypeTransitionEdge }
  | {
      type: 'transition.update';
      transitionId: string;
      /** Targeted edge fields only. customLogicPatch is intentionally excluded. */
      patch: Partial<Pick<PrototypeTransitionEdge, 'sourceStateId' | 'sourceNodeId' | 'targetStateId' | 'trigger' | 'action' | 'motion'>>;
    }
  | { type: 'transition.delete'; transitionId: string }
  | { type: 'transition.custom-logic.attach'; transitionId: string; customLogicPatch: PrototypeCustomLogicPatch }
  | { type: 'transition.custom-logic.update'; transitionId: string; customLogicPatch: PrototypeCustomLogicPatch }
  | { type: 'transition.custom-logic.detach'; transitionId: string };
