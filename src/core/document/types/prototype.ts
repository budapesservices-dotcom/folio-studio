/**
 * Canonical per-page / per-component interaction scope.
 *
 * State records contain only stable-node-ID deltas. They never clone a component
 * master document; layers are inherited from the current master unless overridden.
 */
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
  | { type: 'scrollTrigger'; sectionId: string; start: number; end: number };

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
  customLogicPatch?: {
    guardNodeIds: string[];
    sideEffectNodeIds: string[];
    preservedRawGraph: boolean;
  };
}

export interface PrototypeScopeAST {
  schemaVersion: 1;
  scopeId: string;
  scopeKind: PrototypeScopeKind;
  initialStateId: string;
  states: Record<string, PrototypeStateDef>;
  transitions: Record<string, PrototypeTransitionEdge>;
}

/** Typed, atomic Fase 1 mutations routed only through the Native Command Engine. */
export type PrototypeScopeMutation =
  | { type: 'state.create'; state: PrototypeStateDef }
  | { type: 'state.rename'; stateId: string; name: string }
  | { type: 'state.delete'; stateId: string }
  | { type: 'initial.set'; stateId: string }
  | { type: 'override.upsert'; stateId: string; nodeId: string; properties: Record<string, unknown> }
  | { type: 'override.reset'; stateId: string; nodeId: string }
  | { type: 'graph.position'; stateId: string; position: { x: number; y: number }; coalesceKey?: string };
