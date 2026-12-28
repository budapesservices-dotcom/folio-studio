/**
 * Canonical per-page / per-component interaction scope.
 *
 * State records contain only stable-node-ID deltas. They never clone a component
 * master document; layers are inherited from the current master unless overridden.
 */
import type { LogicConnection, LogicNode } from './logic';

export type PrototypeScopeKind = 'component' | 'page';
export type StateLayerKind = 'base' | 'modifier';

export type PrototypeMouseChannelName =
  | 'pointer.nx'
  | 'pointer.ny'
  | 'pointer.distance'
  | 'pointer.angle'
  | 'pointer.idleMs'
  | 'pointer.zoneX'
  | 'pointer.zoneY';

export type PrototypeFacialExpression =
  | 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'fearful';

export type PrototypeFacialChannel =
  | 'jawOpen' | 'smile' | 'mouthWide' | 'mouthPucker'
  | 'browRaise' | 'browFurrow' | 'blinkLeft' | 'blinkRight'
  | 'eyeLookX' | 'eyeLookY';

export interface PrototypeMotionConfig {
  easing: string;
  durationMs: number;
  spring?: { stiffness: number; damping: number; mass?: number };
}

export type PrototypeFollowAxis = 'xy' | 'x' | 'y';
export type PrototypeFollowAnchor = 'start' | 'center' | 'end';
export type PrototypeFollowSizeMode = 'match' | 'fixed';

/** Optional visual follower. Omitting indicatorNodeId explicitly enables pill-less groups. */
export interface PrototypeFollowActiveTargetConfig {
  indicatorNodeId?: string;
  fallbackTargetNodeId?: string;
  /** Axes whose position follows the target. Omitted keeps legacy XY behaviour. */
  followAxis?: PrototypeFollowAxis;
  /** Alignment used when the matching dimension is fixed. */
  anchorX?: PrototypeFollowAnchor;
  anchorY?: PrototypeFollowAnchor;
  widthMode?: PrototypeFollowSizeMode;
  heightMode?: PrototypeFollowSizeMode;
  /** Fixed size; omitted preserves the indicator's own base dimension. */
  fixedWidth?: number;
  fixedHeight?: number;
  /** Fine alignment offsets in canvas units. */
  offsetX?: number;
  offsetY?: number;
  /** Copy computed corner radius from target to the indicator when enabled. */
  matchBorderRadius?: boolean;
  motion: PrototypeMotionConfig;
}

/** Declarative item -> state routing. One binding replaces N × (N - 1) transition edges. */
export interface PrototypeActiveTargetBinding {
  itemNodeId: string;
  targetStateId: string;
  /** Omitted means click. Hover and focus are reversible modifiers. */
  trigger?: 'click' | 'hover' | 'focus';
}

/** Normalized pointer channels are sampled imperatively; values never enter Preact state. */
export interface PrototypeMouseTrackingConfig {
  coordinateSpace: 'container' | 'viewport';
  normalization: 'signed' | 'unit';
  deadzone: number;
  hysteresis: { enter: number; exit: number };
  idleTimeoutMs: number;
  idleDecayMs: number;
  smoothing: number;
}

/**
 * Reusable component scopes inherit from the immediate runtime parent, not a fixed
 * scope ID. Runtime identity must include the concrete instance path.
 */
export interface PrototypeParentScopeInheritance {
  source: 'immediate-parent';
  inheritActiveState: boolean;
  /** Optional parent state ID -> local child state ID mapping. */
  stateMap?: Record<string, string>;
  /** Explicitly allowlisted numeric / named parent channels. */
  channels: string[];
  /** Local child state and channel values deterministically override inherited values. */
  precedence: 'local-wins';
}

export interface PrototypeMouseChannelMapping {
  sourceChannel: PrototypeMouseChannelName;
  target:
    | { kind: 'state-machine-parameter'; parameterId: string }
    | { kind: 'facial-channel'; channel: PrototypeFacialChannel }
    | { kind: 'ik-target'; constraintId: string; axis: 'x' | 'y' };
  range?: {
    inputMin: number;
    inputMax: number;
    outputMin: number;
    outputMax: number;
  };
}

/** Persisted bindings are intent only; heavy evaluators are resolved by the lazy runtime bridge. */
export interface PrototypeAnimationBinding {
  id: string;
  stateId?: string;
  stateMachineId: string;
  rigId?: string;
  clipId?: string;
  parameterValues?: Record<string, boolean | number>;
  triggerIds?: string[];
  facial?: {
    expression?: PrototypeFacialExpression;
    channels?: Partial<Record<PrototypeFacialChannel, number>>;
  };
  mouseMappings?: PrototypeMouseChannelMapping[];
}

export interface PrototypeStateDef {
  id: string;
  name: string;
  layer: StateLayerKind;
  propertyOverrides: Record<string, Record<string, unknown>>;
  addedNodeIds: string[];
  linkedClipId?: string;
  /** Stable node currently considered active for Follow Active Target groups. */
  activeTargetNodeId?: string;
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
  /** Optional active-target follower. No indicator node is required for pill-less navigation. */
  followActiveTarget?: PrototypeFollowActiveTargetConfig;
  /** One declarative item -> state binding per menu item; works with or without a follower. */
  activeTargetBindings?: PrototypeActiveTargetBinding[];
  /** Optional numeric pointer channel source; active only behind the Interact Mode render gate. */
  mouseTracking?: PrototypeMouseTrackingConfig;
  /** Explicit inheritance from the immediate runtime parent, isolated per instance path. */
  parentInheritance?: PrototypeParentScopeInheritance;
  /** Prototype state and pointer-channel bindings to the owning scope's animation resources. */
  animationBindings?: Record<string, PrototypeAnimationBinding>;
}

/** Typed, atomic mutations routed only through the Native Command Engine. */
export type PrototypeScopeMutation =
  | { type: 'state.create'; state: PrototypeStateDef }
  | { type: 'state.rename'; stateId: string; name: string }
  | { type: 'state.active-target.set'; stateId: string; nodeId: string | null }
  | { type: 'scope.follow-active-target.set'; config: PrototypeFollowActiveTargetConfig | null }
  | { type: 'scope.active-target-bindings.set'; bindings: PrototypeActiveTargetBinding[] }
  | { type: 'scope.mouse-tracking.set'; config: PrototypeMouseTrackingConfig | null }
  | { type: 'scope.parent-inheritance.set'; config: PrototypeParentScopeInheritance | null }
  | { type: 'scope.animation-binding.upsert'; binding: PrototypeAnimationBinding }
  | { type: 'scope.animation-binding.delete'; bindingId: string }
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
      patch: Partial<Omit<Pick<PrototypeTransitionEdge, 'sourceStateId' | 'sourceNodeId' | 'targetStateId' | 'trigger' | 'action' | 'motion'>, 'sourceNodeId'>> & { sourceNodeId?: string | null };
    }
  | { type: 'transition.delete'; transitionId: string }
  | { type: 'transition.custom-logic.attach'; transitionId: string; customLogicPatch: PrototypeCustomLogicPatch }
  | { type: 'transition.custom-logic.update'; transitionId: string; customLogicPatch: PrototypeCustomLogicPatch }
  | { type: 'transition.custom-logic.detach'; transitionId: string };
