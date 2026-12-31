import type {
  AnimationClip,
  AnimationStateMachine,
  FolioDocument,
  PrototypeMouseTrackingConfig,
  PrototypeFollowActiveTargetConfig,
  PrototypeScopeAST,
} from '../../core/document/types';
import type { PrototypeAnimationBindingRuntimeHandle } from './prototypeAnimationBindingRuntime';
import type { PrototypeScopeRuntimeContext } from './prototypeScopeInheritance';
import type { PrototypeNodeOverride } from './overrideResolution';
import {
  clearCanvasAnimationFrameInstanceOverrides,
  getCanvasAnimationFrameScopeKey,
  publishCanvasAnimationFrame,
  publishCanvasAnimationFrameForInstance,
} from '../canvas/animationFrameBridge';

export interface PrototypeMouseChannelFrame {
  readonly [channel: string]: number;
  readonly 'pointer.nx': number;
  readonly 'pointer.ny': number;
  readonly 'pointer.distance': number;
  readonly 'pointer.angle': number;
  readonly 'pointer.idleMs': number;
  readonly 'pointer.zoneX': number;
  readonly 'pointer.zoneY': number;
}

export interface PrototypePointerSample {
  readonly clientX: number;
  readonly clientY: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly container?: { readonly left: number; readonly top: number; readonly width: number; readonly height: number };
}

export interface PrototypePhase3RuntimeOptions {
  readonly scopeId: string;
  readonly scope: PrototypeScopeAST;
  readonly document: FolioDocument;
  readonly workspace: 'main' | 'component';
  readonly root: SVGSVGElement;
  readonly initialStateId?: string;
  readonly onMouseChannels?: (channels: PrototypeMouseChannelFrame) => void;
  readonly animations?: readonly AnimationClip[];
  readonly stateMachines?: readonly AnimationStateMachine[];
  readonly instancePath?: string;
  /** Main canvas document used as the frame scope for a Component Instance runtime. */
  readonly frameDocument?: FolioDocument;
  /** Concrete Component Instance path for resolving its local SVG node IDs. */
  readonly componentInstancePath?: string;
  /** Immediate runtime parent context, isolated by the concrete child instance path. */
  readonly parentContext?: PrototypeScopeRuntimeContext;
  /** Emit immutable snapshots so nested child scopes can subscribe imperatively. */
  readonly onRuntimeContext?: (context: PrototypeScopeRuntimeContext) => void;
}

export interface PrototypePhase3RuntimeHandle {
  setActiveStateId(stateId: string, activeTargetNodeId?: string): void;
  setParentContext(context: PrototypeScopeRuntimeContext | null): void;
  getRuntimeContext(): PrototypeScopeRuntimeContext;
  dispose(): void;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

export function updatePrototypeHysteresisZone(
  previous: -1 | 0 | 1,
  value: number,
  enter: number,
  exit: number,
  deadzone: number,
): -1 | 0 | 1 {
  if (!Number.isFinite(value) || !Number.isFinite(enter) || !Number.isFinite(exit) ||
      !Number.isFinite(deadzone) || enter <= exit || exit < deadzone || deadzone < 0) return 0;
  const next = Math.abs(value) <= deadzone ? 0 : value;
  if (previous === 0) {
    if (next >= enter) return 1;
    if (next <= -enter) return -1;
    return 0;
  }
  if (previous === 1) {
    if (next <= -enter) return -1;
    return next <= exit ? 0 : 1;
  }
  if (next >= enter) return 1;
  return next >= -exit ? 0 : -1;
}

export function normalizePrototypePointer(
  config: Pick<PrototypeMouseTrackingConfig, 'coordinateSpace' | 'normalization' | 'deadzone'>,
  sample: PrototypePointerSample,
): Pick<PrototypeMouseChannelFrame, 'pointer.nx' | 'pointer.ny' | 'pointer.distance' | 'pointer.angle'> {
  const bounds = config.coordinateSpace === 'container' && sample.container
    ? sample.container
    : { left: 0, top: 0, width: sample.viewportWidth, height: sample.viewportHeight };
  if (bounds.width <= 0 || bounds.height <= 0) {
    return { 'pointer.nx': 0, 'pointer.ny': 0, 'pointer.distance': 0, 'pointer.angle': 0 };
  }
  const unitX = clamp((sample.clientX - bounds.left) / bounds.width, 0, 1);
  const unitY = clamp((sample.clientY - bounds.top) / bounds.height, 0, 1);
  const nx = config.normalization === 'signed' ? unitX * 2 - 1 : unitX;
  const ny = config.normalization === 'signed' ? unitY * 2 - 1 : unitY;
  const centerX = config.normalization === 'signed' ? nx : (nx - 0.5) * 2;
  const centerY = config.normalization === 'signed' ? ny : (ny - 0.5) * 2;
  const magnitude = Math.hypot(centerX, centerY);
  const inDeadzone = magnitude <= config.deadzone;
  const neutralCoordinate = config.normalization === 'unit' ? 0.5 : 0;
  return {
    'pointer.nx': inDeadzone ? neutralCoordinate : nx,
    'pointer.ny': inDeadzone ? neutralCoordinate : ny,
    'pointer.distance': inDeadzone ? 0 : clamp(magnitude / Math.SQRT2, 0, 1),
    'pointer.angle': inDeadzone ? 0 : Math.atan2(centerY, centerX),
  };
}

export function resolvePrototypeActiveTargetNodeId(
  scope: PrototypeScopeAST,
  activeStateId: string,
  nodeIds: ReadonlySet<string>,
  activeTargetOverride?: string | null,
): string | null {
  const activeTarget = activeTargetOverride ?? scope.states[activeStateId]?.activeTargetNodeId;
  const fallbackTarget = scope.followActiveTarget?.fallbackTargetNodeId;
  const initialTarget = scope.states[scope.initialStateId]?.activeTargetNodeId;
  for (const candidate of [activeTarget, fallbackTarget, initialTarget]) {
    if (candidate && nodeIds.has(candidate)) return candidate;
  }
  return null;
}

function readSvgBounds(root: SVGSVGElement, element: Element): { x: number; y: number; width: number; height: number } | null {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const screenMatrix = root.getScreenCTM();
  if (!screenMatrix) return null;
  const inverse = screenMatrix.inverse();
  const points = [
    [rect.left, rect.top],
    [rect.right, rect.top],
    [rect.right, rect.bottom],
    [rect.left, rect.bottom],
  ].map(([x, y]) => {
    const point = root.createSVGPoint();
    point.x = x;
    point.y = y;
    return point.matrixTransform(inverse);
  });
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return {
    x: left,
    y: top,
    width: Math.max(0, Math.max(...xs) - left),
    height: Math.max(0, Math.max(...ys) - top),
  };
}

export interface PrototypeFollowerBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Resolve target alignment and fixed-size behavior without reading or mutating DOM. */
export function resolvePrototypeFollowerBounds(
  target: PrototypeFollowerBounds,
  indicatorBase: PrototypeFollowerBounds,
  config: Pick<PrototypeFollowActiveTargetConfig,
    'followAxis' | 'anchorX' | 'anchorY' | 'widthMode' | 'heightMode' |
    'fixedWidth' | 'fixedHeight' | 'offsetX' | 'offsetY'>,
): PrototypeFollowerBounds {
  const followAxis = config.followAxis ?? 'xy';
  const offsetX = config.offsetX ?? 0;
  const offsetY = config.offsetY ?? 0;
  const widthMode = config.widthMode ?? 'match';
  const heightMode = config.heightMode ?? 'match';
  const width = widthMode === 'fixed' ? (config.fixedWidth ?? indicatorBase.width) : target.width;
  const height = heightMode === 'fixed' ? (config.fixedHeight ?? indicatorBase.height) : target.height;
  const anchorX = config.anchorX ?? 'center';
  const anchorY = config.anchorY ?? 'center';
  const alignedX = widthMode === 'match'
    ? target.x
    : target.x + (anchorX === 'start' ? 0 : anchorX === 'end'
      ? target.width - width : (target.width - width) / 2);
  const alignedY = heightMode === 'match'
    ? target.y
    : target.y + (anchorY === 'start' ? 0 : anchorY === 'end'
      ? target.height - height : (target.height - height) / 2);
  return {
    x: (followAxis === 'y' ? indicatorBase.x : alignedX) + offsetX,
    y: (followAxis === 'x' ? indicatorBase.y : alignedY) + offsetY,
    width,
    height,
  };
}

function findNodeElement(
  root: SVGSVGElement,
  nodeId: string,
  componentInstancePath?: string,
): SVGElement | null {
  if (componentInstancePath) {
    return Array.from(root.querySelectorAll<SVGElement>(
      '[data-folio-instance-path][data-folio-instance-node-id]',
    )).find((element) =>
      element.getAttribute('data-folio-instance-path') === componentInstancePath &&
      element.getAttribute('data-folio-instance-node-id') === nodeId,
    ) ?? null;
  }
  return Array.from(root.querySelectorAll<SVGElement>('[data-node-id]'))
    .find((element) => element.getAttribute('data-node-id') === nodeId) ?? null;
}

function collectScopeNodeIds(root: SVGSVGElement, componentInstancePath?: string): Set<string> {
  if (componentInstancePath) {
    return new Set(Array.from(root.querySelectorAll<SVGElement>(
      '[data-folio-instance-path][data-folio-instance-node-id]',
    )).filter((element) =>
      element.getAttribute('data-folio-instance-path') === componentInstancePath,
    ).map((element) => element.getAttribute('data-folio-instance-node-id'))
      .filter((nodeId): nodeId is string => Boolean(nodeId)));
  }
  return new Set(Array.from(root.querySelectorAll<SVGElement>('[data-node-id]'))
    .map((element) => element.getAttribute('data-node-id'))
    .filter((nodeId): nodeId is string => Boolean(nodeId)));
}

function easeProgress(name: string, progress: number): number {
  const t = clamp(progress, 0, 1);
  if (name === 'linear') return t;
  if (name === 'ease-in') return t * t;
  if (name === 'ease-out') return 1 - (1 - t) * (1 - t);
  if (name === 'ease-in-out') return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  return t * t * (3 - 2 * t);
}

function springProgress(progress: number, spring: NonNullable<NonNullable<PrototypeScopeAST['followActiveTarget']>['motion']['spring']>): number {
  const t = clamp(progress, 0, 1);
  const dampingRatio = spring.damping / (2 * Math.sqrt(spring.stiffness * (spring.mass ?? 1)));
  const damped = Math.exp(-Math.max(0.01, dampingRatio) * 8 * t);
  const oscillation = Math.cos(Math.sqrt(Math.max(0.01, spring.stiffness)) * 0.02 * t * 8);
  return t === 1 ? 1 : clamp(1 - damped * oscillation, 0, 1.08);
}

export function attachPrototypePhase3Runtime(
  options: PrototypePhase3RuntimeOptions,
): PrototypePhase3RuntimeHandle {
  const {
    scopeId, scope, document, workspace, root, onMouseChannels,
  } = options;
  const frameScopeKey = getCanvasAnimationFrameScopeKey(workspace, options.frameDocument?.id ?? document.id);
  const componentInstancePath = options.componentInstancePath;
  const follower = scope.followActiveTarget;
  let animationBindingHandle: PrototypeAnimationBindingRuntimeHandle | null = null;
  let animationBindingLoadDisposed = false;
  const indicatorNodeId = follower?.indicatorNodeId;
  const mouseConfig = scope.mouseTracking;
  const instancePath = options.instancePath ?? scopeId;
  let activeStateId = options.initialStateId ?? scope.initialStateId;
  let activeTargetNodeOverride: string | null = null;
  let localStateOverride = options.initialStateId !== undefined;
  let inheritedChannels: Readonly<Record<string, number>> = {};
  let resolvedAncestry: readonly string[] = [];
  let parentContextRevision = 0;
  let followerFrameId: number | null = null;
  let mouseFrameId: number | null = null;
  let disposed = false;
  let reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
  let currentMouse: PrototypeMouseChannelFrame = {
    'pointer.nx': mouseConfig?.normalization === 'unit' ? 0.5 : 0,
    'pointer.ny': mouseConfig?.normalization === 'unit' ? 0.5 : 0,
    'pointer.distance': 0,
    'pointer.angle': 0,
    'pointer.idleMs': 0,
    'pointer.zoneX': 0,
    'pointer.zoneY': 0,
  };
  let mouseTarget = currentMouse;
  let zoneX: -1 | 0 | 1 = 0;
  let zoneY: -1 | 0 | 1 = 0;
  let lastPointerAt = 0;
  let pointerInside = false;
  let pointerLeftAt = 0;
  let pointerPosition = { clientX: 0, clientY: 0 };
  let lastPointerSample: Pick<PrototypeMouseChannelFrame,
    'pointer.nx' | 'pointer.ny' | 'pointer.distance' | 'pointer.angle'> = {
      'pointer.nx': mouseConfig?.normalization === 'unit' ? 0.5 : 0,
      'pointer.ny': mouseConfig?.normalization === 'unit' ? 0.5 : 0,
      'pointer.distance': 0,
      'pointer.angle': 0,
    };
  let tweenSequence = 0;
  let mediaQuery: MediaQueryList | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let mutationObserver: MutationObserver | null = null;
  let observedTarget: Element | null = null;
  // Immutable authored bounds: the live SVG element is transformed every frame,
  // so re-reading it as a base would compound fixed-size scaling and axis locks.
  let indicatorBaseBounds: PrototypeFollowerBounds | null = null;
  let resizeHandler: (() => void) | null = null;
  let scrollHandler: (() => void) | null = null;
  let pointerMoveHandler: ((event: PointerEvent) => void) | null = null;
  let pointerLeaveHandler: (() => void) | null = null;
  let blurHandler: (() => void) | null = null;
  let visibilityHandler: (() => void) | null = null;
  let mediaChangeHandler: ((event: MediaQueryListEvent) => void) | null = null;

  const publishFollower = (override: PrototypeNodeOverride | null) => {
    const indicatorId = follower?.indicatorNodeId;
    if (!indicatorId) return;
    const overrideId = componentInstancePath ? `${componentInstancePath}__${indicatorId}` : indicatorId;
    if (componentInstancePath) {
      if (override) {
        publishCanvasAnimationFrameForInstance(
          frameScopeKey,
          componentInstancePath,
          {
            document: options.frameDocument ?? document,
            rigs: null,
            nodeOverrides: { [overrideId]: override },
          },
          'prototype-follow',
        );
      } else {
        clearCanvasAnimationFrameInstanceOverrides(
          frameScopeKey,
          componentInstancePath,
          'prototype-follow',
        );
      }
      return;
    }
    publishCanvasAnimationFrame(frameScopeKey, 'prototype-follow', override ? {
      document: options.frameDocument ?? document,
      rigs: null,
      nodeOverrides: { [overrideId]: override },
    } : null);
  };

  const retargetFollower = () => {
    if (!indicatorNodeId || disposed) return;
    const indicator = findNodeElement(root, indicatorNodeId, componentInstancePath);
    if (!indicator) return;
    const nodeIds = collectScopeNodeIds(root, componentInstancePath);
    const targetId = resolvePrototypeActiveTargetNodeId(scope, activeStateId, nodeIds, activeTargetNodeOverride);
    const target = targetId ? findNodeElement(root, targetId, componentInstancePath) : null;
    if (!target) {
      publishFollower({ visible: false });
      return;
    }
    const targetBounds = readSvgBounds(root, target);
    indicatorBaseBounds ??= readSvgBounds(root, indicator);
    const baseBounds = indicatorBaseBounds;
    if (!targetBounds || !baseBounds) return;
    const destination = resolvePrototypeFollowerBounds(targetBounds, baseBounds, follower!);
    const current = readSvgBounds(root, indicator) ?? baseBounds;
    const targetNode = document.nodes.find((node) => node.id === targetId);
    const targetRadius = targetNode && 'style' in targetNode && 'radius' in targetNode.style &&
      typeof targetNode.style.radius === 'number'
      ? targetNode.style.radius
      : undefined;
    const targetShape = target.querySelector('rect, ellipse, path') ?? target;
    const computedRadius = typeof getComputedStyle === 'function'
      ? Number.parseFloat(getComputedStyle(targetShape).borderTopLeftRadius)
      : Number.NaN;
    const matchedRadius = targetRadius ?? (Number.isFinite(computedRadius) ? computedRadius : undefined);
    tweenSequence += 1;
    const sequence = tweenSequence;
    if (followerFrameId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(followerFrameId);
      followerFrameId = null;
    }
    const duration = reducedMotion ? 0 : clamp(follower.motion.durationMs, 0, 60000);
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const apply = (progress: number) => {
      const eased = follower.motion.spring
        ? springProgress(progress, follower.motion.spring)
        : easeProgress(follower.motion.easing, progress);
      const lerp = (from: number, to: number) => from + (to - from) * eased;
      const x = lerp(current.x, destination.x);
      const y = lerp(current.y, destination.y);
      const width = lerp(current.width, destination.width);
      const height = lerp(current.height, destination.height);
      const scaleX = width / Math.max(0.0001, baseBounds.width);
      const scaleY = height / Math.max(0.0001, baseBounds.height);
      publishFollower({
        visible: true,
        // Retain resolved document bounds for diagnostics/compatibility; the Canvas hot path
        // consumes the numeric transform channels below and never schedules a Preact render.
        x,
        y,
        width,
        height,
        transformChannels: {
          translateX: x + width / 2 - (baseBounds.x + baseBounds.width / 2),
          translateY: y + height / 2 - (baseBounds.y + baseBounds.height / 2),
          rotate: 0,
          scaleX,
          scaleY,
          uniformScale: Math.abs(scaleX - scaleY) < 0.0005,
        },
        ...(follower.matchBorderRadius && matchedRadius !== undefined
          ? { style: { radius: matchedRadius } }
          : {}),
      });
    };
    if (duration <= 0 || typeof requestAnimationFrame !== 'function') {
      apply(1);
      return;
    }
    const tick = (now: number) => {
      if (disposed || sequence !== tweenSequence) return;
      const progress = clamp((now - startedAt) / duration, 0, 1);
      apply(progress);
      if (progress >= 1) {
        followerFrameId = null;
        return;
      }
      followerFrameId = requestAnimationFrame(tick);
    };
    followerFrameId = requestAnimationFrame(tick);
  };

  const updateObservedTarget = () => {
    if (!indicatorNodeId || !resizeObserver) return;
    const ids = collectScopeNodeIds(root, componentInstancePath);
    const nextTargetId = resolvePrototypeActiveTargetNodeId(scope, activeStateId, ids, activeTargetNodeOverride);
    const next = nextTargetId ? findNodeElement(root, nextTargetId, componentInstancePath) : null;
    if (observedTarget === next) return;
    if (observedTarget) resizeObserver.unobserve(observedTarget);
    observedTarget = next;
    if (observedTarget) resizeObserver.observe(observedTarget);
  };
  const applyParentContext = async (parent: PrototypeScopeRuntimeContext | null) => {
    const revision = ++parentContextRevision;
    if (!parent || !scope.parentInheritance) {
      inheritedChannels = {};
      resolvedAncestry = parent ? [...parent.ancestry, parent.instancePath] : [];
      if (!localStateOverride) {
        activeStateId = scope.initialStateId;
        animationBindingHandle?.setActiveStateId(activeStateId);
        updateObservedTarget();
        retargetFollower();
      }
      publishMouse();
      return;
    }
    const inheritanceModule = await import('./prototypeScopeInheritance');
    if (disposed || revision !== parentContextRevision) return;
    const result = inheritanceModule.resolvePrototypeParentScopeInheritance({
      childInstancePath: instancePath,
      childStateIds: new Set(Object.keys(scope.states)),
      ...(localStateOverride ? { localActiveStateId: activeStateId } : {}),
      defaultStateId: scope.initialStateId,
      localChannels: mouseConfig ? { ...currentMouse } : {},
      parent,
      inheritance: scope.parentInheritance,
    });
    if (!result.ok) {
      inheritedChannels = {};
      resolvedAncestry = [];
      if (!localStateOverride) {
        activeStateId = scope.initialStateId;
        animationBindingHandle?.setActiveStateId(activeStateId);
        updateObservedTarget();
        retargetFollower();
      }
      console.warn('FOLIO rejected a cyclic or over-budget Prototype parent scope context:', result.reason);
      publishMouse();
      return;
    }
    const allowed: Record<string, number> = {};
    for (const channel of scope.parentInheritance.channels) {
      const value = result.channels[channel];
      if (typeof value === 'number' && Number.isFinite(value)) allowed[channel] = value;
    }
    inheritedChannels = allowed;
    resolvedAncestry = result.ancestry;
    if (!localStateOverride && activeStateId !== result.activeStateId) {
      activeStateId = result.activeStateId;
      animationBindingHandle?.setActiveStateId(activeStateId);
      updateObservedTarget();
      retargetFollower();
    }
    publishMouse();
  };

  if (indicatorNodeId) {
    const observedIndicatorNodeId = indicatorNodeId;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => retargetFollower());
      resizeObserver.observe(root);
      updateObservedTarget();
    }
    if (typeof MutationObserver !== 'undefined') {
      mutationObserver = new MutationObserver((records) => {
        const indicatorElement = findNodeElement(root, observedIndicatorNodeId, componentInstancePath);
        const isFollowerOutputMutation = (target: Node): boolean => {
          let current: Node | null = target;
          while (current && current !== root) {
            if (current === indicatorElement) return true;
            if (current instanceof Element &&
                current.getAttribute('data-folio-mask-base-shape') === 'true' &&
                current.getAttribute('data-mask-base-id') === observedIndicatorNodeId) return true;
            current = current.parentNode;
          }
          return false;
        };
        const structuralChange = records.some((record) => {
          if (isFollowerOutputMutation(record.target)) return false;
          return record.type === 'childList' || record.type === 'attributes';
        });
        if (structuralChange) {
          updateObservedTarget();
          retargetFollower();
        }
      });
      mutationObserver.observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['data-node-id', 'transform', 'x', 'y', 'width', 'height', 'style', 'visibility'],
      });
    }
    resizeHandler = () => retargetFollower();
    scrollHandler = () => retargetFollower();
    window.addEventListener('resize', resizeHandler, { passive: true });
    window.addEventListener('scroll', scrollHandler, { passive: true, capture: true });
    retargetFollower();
  }

  const neutralMouse = (idleMs: number): PrototypeMouseChannelFrame => ({
    'pointer.nx': mouseConfig?.normalization === 'unit' ? 0.5 : 0,
    'pointer.ny': mouseConfig?.normalization === 'unit' ? 0.5 : 0,
    'pointer.distance': 0,
    'pointer.angle': 0,
    'pointer.idleMs': idleMs,
    'pointer.zoneX': 0,
    'pointer.zoneY': 0,
  });
  const runtimeContextSnapshot = (): PrototypeScopeRuntimeContext => ({
    instancePath,
    activeStateId,
    channels: {
      ...neutralMouse(0),
      ...inheritedChannels,
      ...(mouseConfig ? currentMouse : {}),
    },
    ancestry: [...resolvedAncestry],
  });
  const publishMouse = () => {
    const snapshot = {
      ...neutralMouse(0),
      ...inheritedChannels,
      ...(mouseConfig ? currentMouse : {}),
    } as PrototypeMouseChannelFrame;
    onMouseChannels?.(snapshot);
    animationBindingHandle?.setMouseChannels(snapshot);
    options.onRuntimeContext?.(runtimeContextSnapshot());
  };
  const sampleMouseTarget = (now: number): PrototypeMouseChannelFrame => {
    const idleMs = Math.max(0, now - lastPointerAt);
    const idleDuration = pointerInside ? idleMs : mouseConfig!.idleTimeoutMs + Math.max(0, now - pointerLeftAt);
    if (pointerInside && idleDuration < mouseConfig!.idleTimeoutMs) {
      const bounds = mouseConfig!.coordinateSpace === 'container'
        ? root.getBoundingClientRect()
        : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
      lastPointerSample = normalizePrototypePointer(mouseConfig!, {
        ...pointerPosition,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        container: { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height },
      });
    }
    const decayProgress = !pointerInside
      ? clamp((now - pointerLeftAt) / mouseConfig!.idleDecayMs, 0, 1)
      : clamp((idleDuration - mouseConfig!.idleTimeoutMs) / mouseConfig!.idleDecayMs, 0, 1);
    const remaining = 1 - decayProgress;
    const normalized = {
      'pointer.nx': pointerInside && idleDuration < mouseConfig!.idleTimeoutMs
        ? lastPointerSample['pointer.nx']
        : neutralMouse(idleMs)['pointer.nx'] + (lastPointerSample['pointer.nx'] - neutralMouse(idleMs)['pointer.nx']) * remaining,
      'pointer.ny': pointerInside && idleDuration < mouseConfig!.idleTimeoutMs
        ? lastPointerSample['pointer.ny']
        : neutralMouse(idleMs)['pointer.ny'] + (lastPointerSample['pointer.ny'] - neutralMouse(idleMs)['pointer.ny']) * remaining,
      'pointer.distance': lastPointerSample['pointer.distance'] * remaining,
      'pointer.angle': lastPointerSample['pointer.angle'] * remaining,
    };
    const signedX = mouseConfig!.normalization === 'unit' ? (normalized['pointer.nx'] - 0.5) * 2 : normalized['pointer.nx'];
    const signedY = mouseConfig!.normalization === 'unit' ? (normalized['pointer.ny'] - 0.5) * 2 : normalized['pointer.ny'];
    zoneX = updatePrototypeHysteresisZone(zoneX, signedX, mouseConfig!.hysteresis.enter, mouseConfig!.hysteresis.exit, mouseConfig!.deadzone);
    zoneY = updatePrototypeHysteresisZone(zoneY, signedY, mouseConfig!.hysteresis.enter, mouseConfig!.hysteresis.exit, mouseConfig!.deadzone);
    return {
      ...normalized,
      'pointer.idleMs': idleMs,
      'pointer.zoneX': pointerInside && decayProgress < 1 ? zoneX : 0,
      'pointer.zoneY': pointerInside && decayProgress < 1 ? zoneY : 0,
    };
  };

  const scheduleMouseFrame = () => {
    if (!mouseConfig || disposed || mouseFrameId !== null || typeof requestAnimationFrame !== 'function') return;
    mouseFrameId = requestAnimationFrame(tickMouse);
  };
  const tickMouse = (now: number) => {
    mouseFrameId = null;
    if (disposed || !mouseConfig) return;
    mouseTarget = sampleMouseTarget(now);
    const amount = reducedMotion || mouseConfig.smoothing <= 0
      ? 1
      : clamp(mouseConfig.smoothing, 0, 1);
    const next = { ...currentMouse };
    for (const key of Object.keys(next) as Array<keyof PrototypeMouseChannelFrame>) {
      const targetValue = mouseTarget[key];
      const value = key === 'pointer.idleMs' || key === 'pointer.zoneX' || key === 'pointer.zoneY'
        ? targetValue
        : currentMouse[key] + (targetValue - currentMouse[key]) * amount;
      next[key] = value;
    }
    currentMouse = next;
    publishMouse();
    const idleMs = Math.max(0, now - lastPointerAt);
    const isMovingTowardTarget = Object.keys(currentMouse).some((key) =>
      key !== 'pointer.idleMs' &&
      Math.abs(currentMouse[key as keyof PrototypeMouseChannelFrame] - mouseTarget[key as keyof PrototypeMouseChannelFrame]) > 0.001,
    );
    const idleDecayActive = pointerInside
      ? idleMs >= mouseConfig.idleTimeoutMs && idleMs < mouseConfig.idleTimeoutMs + mouseConfig.idleDecayMs
      : now - pointerLeftAt < mouseConfig.idleDecayMs;
    if (isMovingTowardTarget || (pointerInside && idleMs < mouseConfig.idleTimeoutMs) || idleDecayActive) {
      scheduleMouseFrame();
    }
  };

  if ((follower || mouseConfig) && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    mediaChangeHandler = (event) => {
      reducedMotion = event.matches;
      if (reducedMotion) {
        if (mouseConfig) {
          currentMouse = sampleMouseTarget(performance.now());
          publishMouse();
        }
        retargetFollower();
      }
      scheduleMouseFrame();
    };
    if (mediaQuery.addEventListener) mediaQuery.addEventListener('change', mediaChangeHandler);
    else mediaQuery.addListener?.(mediaChangeHandler);
  }

  if (mouseConfig) {
    pointerMoveHandler = (event) => {
      const bounds = mouseConfig.coordinateSpace === 'container'
        ? root.getBoundingClientRect()
        : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
      pointerPosition = { clientX: event.clientX, clientY: event.clientY };
      const wasInside = pointerInside;
      pointerInside = event.clientX >= bounds.left && event.clientX <= bounds.left + bounds.width &&
        event.clientY >= bounds.top && event.clientY <= bounds.top + bounds.height;
      lastPointerAt = performance.now();
      if (wasInside && !pointerInside) pointerLeftAt = lastPointerAt;
      scheduleMouseFrame();
    };
    pointerLeaveHandler = () => {
      pointerInside = false;
      pointerLeftAt = performance.now();
      scheduleMouseFrame();
    };
    blurHandler = pointerLeaveHandler;
    visibilityHandler = () => { if (window.document.visibilityState === 'hidden') pointerLeaveHandler?.(); };
    window.addEventListener('pointermove', pointerMoveHandler, { passive: true });
    window.addEventListener('blur', blurHandler);
    root.addEventListener('pointerleave', pointerLeaveHandler, { passive: true });
    window.document.addEventListener('visibilitychange', visibilityHandler);
  }

  if (options.parentContext) {
    void applyParentContext(options.parentContext);
  } else {
    publishMouse();
  }

  if (Object.keys(scope.animationBindings ?? {}).length > 0) {
    void import('./prototypeAnimationBindingRuntime')
      .then((adapter) => adapter.attachPrototypeAnimationBindingRuntime({
        scopeId,
        scope,
        document,
        clips: options.animations ?? [],
        stateMachines: options.stateMachines ?? [],
        workspace,
        instancePath: options.instancePath ?? scopeId,
        frameDocument: options.frameDocument,
        componentInstancePath,
        initialStateId: activeStateId,
      }))
      .then((handle) => {
        if (disposed || animationBindingLoadDisposed) {
          handle.dispose();
          return;
        }
        animationBindingHandle = handle;
        handle.setActiveStateId(activeStateId);
        handle.setMouseChannels({ ...currentMouse });
      })
      .catch((error: unknown) => {
        console.error('FOLIO could not load the lazy Prototype animation binding bridge:', error);
      });
  }

  return {
    setActiveStateId(stateId: string, activeTargetNodeId?: string) {
      if (disposed || !scope.states[stateId]) return;
      localStateOverride = true;
      activeStateId = stateId;
      activeTargetNodeOverride = activeTargetNodeId ?? null;
      animationBindingHandle?.setActiveStateId(stateId);
      updateObservedTarget();
      retargetFollower();
      publishMouse();
    },
    setParentContext(context) {
      if (disposed) return;
      void applyParentContext(context);
    },
    getRuntimeContext() {
      return runtimeContextSnapshot();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      parentContextRevision += 1;
      inheritedChannels = {};
      animationBindingLoadDisposed = true;
      animationBindingHandle?.dispose();
      animationBindingHandle = null;
      tweenSequence += 1;
      if (followerFrameId !== null) cancelAnimationFrame(followerFrameId);
      if (mouseFrameId !== null) cancelAnimationFrame(mouseFrameId);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      if (resizeHandler) window.removeEventListener('resize', resizeHandler);
      if (scrollHandler) window.removeEventListener('scroll', scrollHandler, true);
      if (pointerMoveHandler) window.removeEventListener('pointermove', pointerMoveHandler);
      if (blurHandler) window.removeEventListener('blur', blurHandler);
      if (pointerLeaveHandler) root.removeEventListener('pointerleave', pointerLeaveHandler);
      if (visibilityHandler) window.document.removeEventListener('visibilitychange', visibilityHandler);
      if (mediaQuery && mediaChangeHandler) {
        if (mediaQuery.removeEventListener) mediaQuery.removeEventListener('change', mediaChangeHandler);
        else mediaQuery.removeListener?.(mediaChangeHandler);
      }
      publishFollower(null);
      onMouseChannels?.(neutralMouse(0));
      options.onRuntimeContext?.({
        instancePath,
        activeStateId,
        channels: neutralMouse(0),
        ancestry: [...resolvedAncestry],
      });
    },
  };
}
