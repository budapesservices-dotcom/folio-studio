import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentDefinition, DesignNode, FolioDocument, FolioPage, PrototypeAction, PrototypeScopeAST, PrototypeTransitionEdge } from '../../core/document/types';
import type { EditorTarget } from '../editorContext';
import type { CanvasPrototypeEvent } from '../../engines/canvas/canvasTypes';
import { getCanvasAnimationFrameScopeKey, publishCanvasAnimationFrame } from '../../engines/canvas/animationFrameBridge';
import type { PrototypeNodeOverride } from '../../engines/prototype/overrideResolution';
import {
  DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
  readPrototypeScopeUiMemory,
  updatePrototypeScopeUiMemory,
  type PrototypeCanvasMode,
  type PrototypeScopeUiMemory,
} from './prototypeScopeUiMemory';

interface PrototypeCanvasWorkspaceBridgeOptions {
  activeEditorId: EditorTarget;
  activePage: FolioPage;
  components: readonly ComponentDefinition[];
  editingComponentId: string | null;
  componentDocument?: FolioDocument | null;
  focusedNodes: readonly DesignNode[];
  pageRuntimeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  componentRuntimeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  prototypeInteractModeRef?: { current: boolean };
  onPrototypeAction?: (action: PrototypeAction, scopeId: string) => void;
}

type ReversibleModifierKind = 'hover' | 'focus' | 'pressed';

interface ReversibleHoverOrigin {
  readonly kind: ReversibleModifierKind;
  readonly fromStateId: string;
  readonly toStateId: string;
  readonly transition: PrototypeTransitionEdge;
}
interface PrototypeScopeEventRuntime {
  evaluateLayerTransitionProgress: typeof import('../../engines/prototype/layerTransition').evaluateLayerTransitionProgress;
  createPrototypeScopeAnimationTracks: typeof import('../../engines/prototype/scopeTransitionAnimation').createPrototypeScopeAnimationTracks;
  samplePrototypeScopeAnimationTracks: typeof import('../../engines/prototype/scopeTransitionAnimation').samplePrototypeScopeAnimationTracks;
  resolvePrototypeScopeTransition: typeof import('../../engines/prototype/scopeEventEvaluator').resolvePrototypeScopeTransition;
  resolvePrototypeScopeAction: typeof import('../../engines/prototype/scopeEventEvaluator').resolvePrototypeScopeAction;
  resolvePrototypeScrollTransition: typeof import('../../engines/prototype/scopeEventEvaluator').resolvePrototypeScrollTransition;
}

let prototypeScopeEventRuntimePromise: Promise<PrototypeScopeEventRuntime> | null = null;

/** Keep Prototype evaluator/interpolation code out of the initial index/canvas-engine chunks. */
function loadPrototypeScopeEventRuntime(): Promise<PrototypeScopeEventRuntime> {
  if (!prototypeScopeEventRuntimePromise) {
    prototypeScopeEventRuntimePromise = Promise.all([
      import('../../engines/prototype/layerTransition'),
      import('../../engines/prototype/scopeTransitionAnimation'),
      import('../../engines/prototype/scopeEventEvaluator'),
    ]).then(([layerTransition, transitionAnimation, eventEvaluator]) => ({
      evaluateLayerTransitionProgress: layerTransition.evaluateLayerTransitionProgress,
      createPrototypeScopeAnimationTracks: transitionAnimation.createPrototypeScopeAnimationTracks,
      samplePrototypeScopeAnimationTracks: transitionAnimation.samplePrototypeScopeAnimationTracks,
      resolvePrototypeScopeTransition: eventEvaluator.resolvePrototypeScopeTransition,
      resolvePrototypeScopeAction: eventEvaluator.resolvePrototypeScopeAction,
      resolvePrototypeScrollTransition: eventEvaluator.resolvePrototypeScrollTransition,
    }));
  }
  return prototypeScopeEventRuntimePromise;
}


function readVisibilityByScope(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem('folio.prototype-canvas.visibility.v1');
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter(([key, value]) =>
      key.length <= 256 && typeof value === 'boolean'));
  } catch {
    return {};
  }
}

function resolveStateOverrides(
  scope: PrototypeScopeAST | undefined,
  previewStateId: string | null,
): Readonly<Record<string, PrototypeNodeOverride>> {
  if (!scope) return {};
  const stateId = previewStateId && scope.states[previewStateId]
    ? previewStateId
    : scope.initialStateId;
  const state = scope.states[stateId];
  if (!state) return {};
  return Object.fromEntries(Object.entries(state.propertyOverrides).map(([nodeId, properties]) => [
    nodeId,
    properties as PrototypeNodeOverride,
  ]));
}

/**
 * Merge override patches at the property level so a visibility-only patch does
 * not discard state geometry, opacity, text, or style values for the same node.
 */
function resolveComponentInstanceStateOverrides(
  scope: PrototypeScopeAST,
  stateId: string,
  instanceId: string,
): Record<string, PrototypeNodeOverride> {
  const state = scope.states[stateId];
  if (!state) return {};
  const prefix = `${instanceId}__`;
  return Object.fromEntries(Object.entries(state.propertyOverrides).map(([nodeId, properties]) => [
    `${prefix}${nodeId}`,
    properties as PrototypeNodeOverride,
  ]));
}

function mergeNodeOverrides(
  ...sources: Array<Readonly<Record<string, PrototypeNodeOverride>> | undefined>
): Record<string, PrototypeNodeOverride> {
  const merged: Record<string, PrototypeNodeOverride> = {};
  for (const source of sources) {
    if (!source) continue;
    for (const [nodeId, patch] of Object.entries(source)) {
      merged[nodeId] = {
        ...(merged[nodeId] ?? {}),
        ...patch,
      };
    }
  }
  return merged;
}

function isDisabledPrototypePath(
  document: FolioDocument | null,
  nodePath: readonly string[],
  components: readonly ComponentDefinition[],
): boolean {
  if (nodePath.length === 0) return false;
  const pageNodeIds = new Set((document?.nodes ?? []).filter((node) => node.disabled === true).map((node) => node.id));
  if (nodePath.some((nodeId) => pageNodeIds.has(nodeId))) return true;
  // Nodes rendered from a Component Instance carry a stable instance prefix
  // (instanceId__masterNodeId). Resolve disabled flags against the canonical
  // Component master instead of expecting those projected IDs in page.document.
  return components.some((component) => {
    const disabledNodeIds = component.document.nodes
      .filter((node) => node.disabled === true)
      .map((node) => node.id);
    return disabledNodeIds.some((masterNodeId) =>
      nodePath.some((nodeId) => nodeId === masterNodeId || nodeId.endsWith(`__${masterNodeId}`)),
    );
  });
}

function collectHiddenAncestors(nodes: readonly DesignNode[], nodeId: string): string[] {
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const hiddenIds: string[] = [];
  const visited = new Set<string>();
  let current = nodeById.get(nodeId);
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    if (!current.visible) hiddenIds.push(current.id);
    current = current.parentId ? nodeById.get(current.parentId) : undefined;
  }
  return hiddenIds;
}

type LayerTreeModifiers = { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean };

type PrototypeBridgeDebugEntry = Readonly<Record<string, unknown>>;
type PrototypeBridgeDebugWindow = Window & {
  __folioPrototypeBridgeDebug?: PrototypeBridgeDebugEntry[];
};

function recordPrototypeBridgeDebug(entry: PrototypeBridgeDebugEntry): void {
  if (import.meta.env.MODE !== 'test' || typeof window === 'undefined') return;
  const debugWindow = window as PrototypeBridgeDebugWindow;
  (debugWindow.__folioPrototypeBridgeDebug ??= []).push(entry);
}

export interface PrototypeCanvasWorkspaceBridge {
  activeScopeId: string;
  visible: boolean;
  toggleVisibility: () => void;
  pageNodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
  componentNodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
  pageMode: PrototypeCanvasMode;
  componentMode: PrototypeCanvasMode;
  pageEditingStateLabel: string | null;
  componentEditingStateLabel: string | null;
  setPageMode: (mode: PrototypeCanvasMode) => void;
  setComponentMode: (mode: PrototypeCanvasMode) => void;
  resetPagePreview: () => void;
  resetComponentPreview: () => void;
  clearPageAutoReveal: () => void;
  clearComponentAutoReveal: () => void;
  handleLayerTreeSelect: (
    nodeId: string,
    modifiers: LayerTreeModifiers,
    selectLayer: (nodeId: string, modifiers: LayerTreeModifiers) => void,
  ) => void;
  mainCanvasProps: {
    nodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
    prototypeMode: PrototypeCanvasMode;
    editingStateLabel: string | null;
    onPrototypeModeChange: (mode: PrototypeCanvasMode) => void;
    onResetPrototypePreview: () => void;
    onPrototypeEvent: (event: CanvasPrototypeEvent) => void;
  };
  secondaryHostProps: {
    prototypeCanvasVisible: boolean;
    prototypeCanvasPreviewStateId: string | null;
    prototypeCanvasUiMemory: PrototypeScopeUiMemory;
    onPrototypeCanvasUiMemoryChange: (scopeId: string, patch: Partial<PrototypeScopeUiMemory>) => void;
    onTogglePrototypeCanvas: () => void;
    componentNodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
    componentPrototypeMode: PrototypeCanvasMode;
    componentEditingStateLabel: string | null;
    onComponentPrototypeModeChange: (mode: PrototypeCanvasMode) => void;
    onResetComponentPrototypePreview: () => void;
    onComponentCanvasFocus: () => void;
    onSelectPrototypeStatePreview: (scopeId: string, stateId: string) => void;
    onComponentPrototypeEvent: (event: CanvasPrototypeEvent) => void;
  };
}

export function usePrototypeCanvasWorkspaceBridge({
  activeEditorId,
  activePage,
  components,
  editingComponentId,
  componentDocument,
  focusedNodes,
  pageRuntimeOverrides,
  componentRuntimeOverrides,
  prototypeInteractModeRef,
  onPrototypeAction,
}: PrototypeCanvasWorkspaceBridgeOptions): PrototypeCanvasWorkspaceBridge {
  const componentOwner = editingComponentId
    ? components.find((component) => component.id === editingComponentId) ?? null
    : null;
  const [visibilityByScope, setVisibilityByScope] = useState<Record<string, boolean>>(readVisibilityByScope);
  const [uiMemoryByScope, setUiMemoryByScope] = useState<Record<string, PrototypeScopeUiMemory>>(
    readPrototypeScopeUiMemory,
  );
  // Keep target-state-only visibility changes separate from the selected preview
  // state so hidden nodes can mount before a tween without pre-applying geometry.
  const [animationVisibilityOverridesByScope, setAnimationVisibilityOverridesByScope] = useState<
    Record<string, Readonly<Record<string, PrototypeNodeOverride>>>
  >({});
  const [overlayVisibilityOverridesByScope, setOverlayVisibilityOverridesByScope] = useState<
    Record<string, Readonly<Record<string, PrototypeNodeOverride>>>
  >({});
  const [componentInstanceOverridesByPageScope, setComponentInstanceOverridesByPageScope] = useState<
    Record<string, Readonly<Record<string, PrototypeNodeOverride>>>
  >({});
  const scrollTriggerActiveByScopeRef = useRef(new Map<string, Map<string, boolean>>());
  const componentInstanceStateByPageScopeRef = useRef(new Map<string, Map<string, string>>());
  // updateScopeMemory synchronizes this ref before scheduling state updates.
  // Do not overwrite it from a possibly stale render during batched UI transitions.
  const uiMemoryByScopeRef = useRef(uiMemoryByScope);
  const currentStateByScopeRef = useRef(new Map<string, string>());
  const hoverOriginsByScopeRef = useRef(new Map<string, Map<string, ReversibleHoverOrigin>>());
  const animationFrameIdsByScopeRef = useRef(new Map<string, number>());

  useEffect(() => {
    try {
      localStorage.setItem('folio.prototype-canvas.visibility.v1', JSON.stringify(visibilityByScope));
    } catch {
      // Visibility is editor-only state and never enters project files.
    }
  }, [visibilityByScope]);

  useEffect(() => {
    try {
      localStorage.setItem('folio.prototype-canvas.editor-memory.v1', JSON.stringify(uiMemoryByScope));
    } catch {
      // Preview, mode and temporary reveal are editor-only state.
    }
  }, [uiMemoryByScope]);

  const setScopeAnimationVisibilityOverrides = useCallback((
    scopeId: string,
    overrides: Readonly<Record<string, PrototypeNodeOverride>> | null,
  ) => {
    setAnimationVisibilityOverridesByScope((current) => {
      if (!overrides || Object.keys(overrides).length === 0) {
        if (!Object.prototype.hasOwnProperty.call(current, scopeId)) return current;
        const next = { ...current };
        delete next[scopeId];
        return next;
      }
      return { ...current, [scopeId]: overrides };
    });
  }, []);

  const updateScopeMemory = useCallback((
    scopeId: string,
    patch: Partial<PrototypeScopeUiMemory>,
  ) => {
    // Keep the imperative event guard current before the next render/microtask.
    // A lazy interaction chunk may resolve while a mode change is being committed.
    const previous = uiMemoryByScopeRef.current[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
    const next = updatePrototypeScopeUiMemory(uiMemoryByScopeRef.current, scopeId, patch);
    uiMemoryByScopeRef.current = next;
    if (import.meta.env.MODE === 'test') recordPrototypeBridgeDebug({
      stage: 'memory-update',
      scopeId,
      patch,
      previous,
      next: next[scopeId] ?? null,
      callsite: new Error().stack?.split('\n').slice(1, 5),
    });
    setUiMemoryByScope(next);
  }, []);

  const pageScopeId = `page:${activePage.id}`;
  const componentScopeId = componentOwner ? `component:${componentOwner.id}` : null;
  const activeScopeId = activeEditorId === 'component' && componentScopeId
    ? componentScopeId
    : pageScopeId;
  const visible = visibilityByScope[activeScopeId] ?? false;
  const toggleVisibility = useCallback(() => {
    setVisibilityByScope((current) => ({
      ...current,
      [activeScopeId]: !(current[activeScopeId] ?? false),
    }));
  }, [activeScopeId]);

  const pageMemory = uiMemoryByScopeRef.current[pageScopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
  const componentMemory = componentScopeId
    ? uiMemoryByScopeRef.current[componentScopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY
    : DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;

  useLayoutEffect(() => {
    if (!prototypeInteractModeRef) return;
    prototypeInteractModeRef.current = activeEditorId === 'component' && componentScopeId
      ? componentMemory.mode === 'interact'
      : pageMemory.mode === 'interact';
  }, [activeEditorId, componentScopeId, componentMemory.mode, pageMemory.mode, prototypeInteractModeRef]);

  const pageAutoRevealOverrides = useMemo(() => Object.fromEntries(
    pageMemory.autoRevealNodeIds.map((nodeId) => [nodeId, { visible: true }]),
  ), [pageMemory.autoRevealNodeIds]);
  const componentAutoRevealOverrides = useMemo(() => Object.fromEntries(
    componentMemory.autoRevealNodeIds.map((nodeId) => [nodeId, { visible: true }]),
  ), [componentMemory.autoRevealNodeIds]);
  const pageAmbientOverrides = useMemo(
    () => mergeNodeOverrides(pageRuntimeOverrides, pageAutoRevealOverrides),
    [pageRuntimeOverrides, pageAutoRevealOverrides],
  );
  const componentAmbientOverrides = useMemo(
    () => mergeNodeOverrides(componentRuntimeOverrides, componentAutoRevealOverrides),
    [componentRuntimeOverrides, componentAutoRevealOverrides],
  );

  const pageNodeOverrides = useMemo(() => mergeNodeOverrides(
    pageRuntimeOverrides,
    resolveStateOverrides(activePage.prototypeScope, pageMemory.editPreviewStateId),
    // A temporary Layer Tree reveal changes only visibility; retain any state
    // geometry/style properties attached to the same node.
    pageAutoRevealOverrides,
    // During a tween, mount target-visible nodes without applying the target pose;
    // the imperative frame continues to own interpolation.
    animationVisibilityOverridesByScope[pageScopeId],
    overlayVisibilityOverridesByScope[pageScopeId],
    componentInstanceOverridesByPageScope[pageScopeId],
  ), [pageRuntimeOverrides, pageAutoRevealOverrides, activePage.prototypeScope, pageMemory.editPreviewStateId, animationVisibilityOverridesByScope, overlayVisibilityOverridesByScope, componentInstanceOverridesByPageScope, pageScopeId]);

  const componentNodeOverrides = useMemo(() => mergeNodeOverrides(
    componentRuntimeOverrides,
    resolveStateOverrides(componentOwner?.prototypeScope, componentMemory.editPreviewStateId),
    componentAutoRevealOverrides,
    componentScopeId ? animationVisibilityOverridesByScope[componentScopeId] : undefined,
    componentScopeId ? overlayVisibilityOverridesByScope[componentScopeId] : undefined,
  ), [componentRuntimeOverrides, componentAutoRevealOverrides, componentOwner?.prototypeScope, componentMemory.editPreviewStateId, animationVisibilityOverridesByScope, overlayVisibilityOverridesByScope, componentScopeId]);

  const pageEditingPreviewStateId = pageMemory.editPreviewStateId
    ?? currentStateByScopeRef.current.get(pageScopeId)
    ?? null;
  const pageEditingStateLabel = pageMemory.mode === 'edit' && pageEditingPreviewStateId
    && pageEditingPreviewStateId !== activePage.prototypeScope?.initialStateId
    ? activePage.prototypeScope?.states[pageEditingPreviewStateId]?.name ?? null
    : null;
  if (import.meta.env.MODE === 'test' && pageMemory.mode === 'edit') {
    recordPrototypeBridgeDebug({
      stage: 'page-render-snapshot',
      scopeId: pageScopeId,
      pageId: activePage.id,
      documentId: activePage.document?.id ?? null,
      memory: pageMemory,
      previewStateId: pageEditingPreviewStateId,
      hasPreviewState: Boolean(pageEditingPreviewStateId && activePage.prototypeScope?.states[pageEditingPreviewStateId]),
      stateName: pageEditingPreviewStateId ? activePage.prototypeScope?.states[pageEditingPreviewStateId]?.name ?? null : null,
      editingStateLabel: pageEditingStateLabel,
      nodeOverrideIds: Object.keys(pageNodeOverrides),
      nodeOverrides: pageNodeOverrides,
    });
  }
  const componentEditingPreviewStateId = componentScopeId
    ? componentMemory.editPreviewStateId ?? currentStateByScopeRef.current.get(componentScopeId) ?? null
    : null;
  const componentEditingStateLabel = componentMemory.mode === 'edit' && componentEditingPreviewStateId
    && componentEditingPreviewStateId !== componentOwner?.prototypeScope?.initialStateId
    ? componentOwner?.prototypeScope?.states[componentEditingPreviewStateId]?.name ?? null
    : null;
  if (import.meta.env.MODE === 'test' && componentScopeId && componentMemory.mode === 'edit') {
    recordPrototypeBridgeDebug({
      stage: 'component-render-snapshot',
      scopeId: componentScopeId,
      memory: componentMemory,
      previewStateId: componentEditingPreviewStateId,
      hasPreviewState: Boolean(componentEditingPreviewStateId && componentOwner?.prototypeScope?.states[componentEditingPreviewStateId]),
      stateName: componentEditingPreviewStateId
        ? componentOwner?.prototypeScope?.states[componentEditingPreviewStateId]?.name ?? null
        : null,
      editingStateLabel: componentEditingStateLabel,
      nodeOverrideIds: Object.keys(componentNodeOverrides),
      nodeOverrides: componentNodeOverrides,
      ownerId: componentOwner?.id ?? null,
      documentId: componentOwner?.document.id ?? null,
    });
  }

  const pageDocument = activePage.document;
  const componentCanvasDocument = componentDocument ?? componentOwner?.document ?? null;

  const cancelScopeAnimation = useCallback((
    scopeId: string,
    workspace: 'main' | 'component',
    document: FolioDocument | null,
  ) => {
    setScopeAnimationVisibilityOverrides(scopeId, null);
    const frameId = animationFrameIdsByScopeRef.current.get(scopeId);
    if (frameId !== undefined) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId);
      animationFrameIdsByScopeRef.current.delete(scopeId);
      if (document) {
        publishCanvasAnimationFrame(
          getCanvasAnimationFrameScopeKey(workspace, document.id),
          'prototype',
          null,
        );
      }
    }
  }, [setScopeAnimationVisibilityOverrides]);

  /**
   * Settle an in-flight Prototype tween at the target state's exact AST values
   * before entering Edit Mode. Keep the final frame active until Preact has
   * committed the matching editor-only preview overrides, avoiding a fractional
   * transform from leaking into the editable canvas for a paint.
   */
  const settleScopeAnimation = useCallback((
    scopeId: string,
    workspace: 'main' | 'component',
    document: FolioDocument | null,
    nodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>,
  ) => {
    if (!document) {
      cancelScopeAnimation(scopeId, workspace, document);
      return;
    }

    const pendingFrameId = animationFrameIdsByScopeRef.current.get(scopeId);
    if (pendingFrameId !== undefined) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(pendingFrameId);
      animationFrameIdsByScopeRef.current.delete(scopeId);
    }

    const frameScopeKey = getCanvasAnimationFrameScopeKey(workspace, document.id);
    publishCanvasAnimationFrame(frameScopeKey, 'prototype', {
      document,
      rigs: null,
      nodeOverrides,
    });

    if (typeof requestAnimationFrame !== 'function') {
      publishCanvasAnimationFrame(frameScopeKey, 'prototype', null);
      setScopeAnimationVisibilityOverrides(scopeId, null);
      return;
    }

    // Preact applies the matching edit-preview state before this two-paint
    // release. Keep the temporary node visibility until the state-driven scene
    // has committed, then release both the SVG frame and visibility override.
    // A newer transition cancels this release through the same scope map.
    const releaseId = requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (animationFrameIdsByScopeRef.current.get(scopeId) !== releaseId) return;
        animationFrameIdsByScopeRef.current.delete(scopeId);
        publishCanvasAnimationFrame(frameScopeKey, 'prototype', null);
        setScopeAnimationVisibilityOverrides(scopeId, null);
      });
    });
    animationFrameIdsByScopeRef.current.set(scopeId, releaseId);
  }, [cancelScopeAnimation, setScopeAnimationVisibilityOverrides]);

  const commitPreviewState = useCallback((scopeId: string, stateId: string) => {
    if (uiMemoryByScopeRef.current[scopeId]?.editPreviewStateId === stateId) return;
    updateScopeMemory(scopeId, { editPreviewStateId: stateId });
  }, [updateScopeMemory]);

  const currentStateForScope = useCallback((
    scopeId: string,
    scope: PrototypeScopeAST,
    memory: PrototypeScopeUiMemory,
  ) => {
    const runtimeStateId = currentStateByScopeRef.current.get(scopeId);
    if (runtimeStateId && scope.states[runtimeStateId]) return runtimeStateId;
    const previewStateId = memory.editPreviewStateId;
    if (previewStateId && scope.states[previewStateId]) return previewStateId;
    return scope.initialStateId;
  }, []);

  const runScopeTransition = useCallback((
    scopeId: string,
    scope: PrototypeScopeAST,
    document: FolioDocument | null,
    workspace: 'main' | 'component',
    ambientOverrides: Readonly<Record<string, PrototypeNodeOverride>>,
    fromStateId: string,
    toStateId: string,
    transition: PrototypeTransitionEdge,
    runtime: PrototypeScopeEventRuntime,
  ) => {
    currentStateByScopeRef.current.set(scopeId, toStateId);
    if (!document || uiMemoryByScopeRef.current[scopeId]?.mode === 'edit') {
      if (import.meta.env.MODE === 'test') recordPrototypeBridgeDebug({
        stage: 'transition-committed-without-animation',
        scopeId,
        hasDocument: Boolean(document),
        currentMode: uiMemoryByScopeRef.current[scopeId]?.mode ?? null,
        fromStateId,
        toStateId,
      });
      commitPreviewState(scopeId, toStateId);
      return;
    }
    cancelScopeAnimation(scopeId, workspace, document);
    const fromState = scope.states[fromStateId];
    const toState = scope.states[toStateId];
    if (!fromState || !toState) return;

    const tracks = runtime.createPrototypeScopeAnimationTracks(document, fromState, toState);
    const reducedMotion = typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const durationMs = reducedMotion ? 0 : Math.max(0, Math.min(60000, transition.motion.durationMs));
    if (tracks.length === 0 || durationMs <= 0 || typeof requestAnimationFrame !== 'function') {
      if (import.meta.env.MODE === 'test') recordPrototypeBridgeDebug({
        stage: 'transition-has-no-animation-tracks',
        scopeId,
        fromStateId,
        toStateId,
        trackCount: tracks.length,
        durationMs,
        hasRequestAnimationFrame: typeof requestAnimationFrame === 'function',
      });
      commitPreviewState(scopeId, toStateId);
      return;
    }

    const frameScopeKey = getCanvasAnimationFrameScopeKey(workspace, document.id);
    const targetStateOverrides = resolveStateOverrides(scope, toStateId);
    const targetVisibilityOverrides = Object.fromEntries(
      Object.entries(targetStateOverrides)
        .filter(([, override]) => override.visible === true)
        .map(([nodeId]) => [nodeId, { visible: true } satisfies PrototypeNodeOverride]),
    );
    // Mount target-visible nodes in Preact without applying the target pose.
    // Geometry, transform and style remain at the source state until the sampled
    // animation frame writes their interpolated values into the existing SVG DOM.
    setScopeAnimationVisibilityOverrides(scopeId, targetVisibilityOverrides);
    if (import.meta.env.MODE === 'test') recordPrototypeBridgeDebug({
      stage: 'target-visibility-mounted-for-animation',
      scopeId,
      fromStateId,
      toStateId,
      targetVisibleNodeIds: Object.keys(targetVisibilityOverrides),
    });
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const tick = (now: number) => {
      const reduceMotionNow = typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduceMotionNow) {
        commitPreviewState(scopeId, toStateId);
        setScopeAnimationVisibilityOverrides(scopeId, null);
        animationFrameIdsByScopeRef.current.delete(scopeId);
        publishCanvasAnimationFrame(frameScopeKey, 'prototype', null);
        return;
      }
      const rawProgress = Math.max(0, Math.min(1, (now - startedAt) / durationMs));
      const spring = transition.motion.spring
        ? {
            stiffness: transition.motion.spring.stiffness,
            damping: transition.motion.spring.damping,
            mass: transition.motion.spring.mass ?? 1,
          }
        : undefined;
      const easedProgress = runtime.evaluateLayerTransitionProgress(
        rawProgress,
        transition.motion.easing,
        spring,
        durationMs,
      );
      const sampledOverrides = runtime.samplePrototypeScopeAnimationTracks(tracks, easedProgress, rawProgress);
      const frameOverrides = mergeNodeOverrides(ambientOverrides, targetStateOverrides);
      for (const [nodeId, override] of Object.entries(sampledOverrides)) {
        frameOverrides[nodeId] = {
          ...(frameOverrides[nodeId] ?? {}),
          ...override,
        };
      }
      publishCanvasAnimationFrame(frameScopeKey, 'prototype', {
        document,
        rigs: null,
        nodeOverrides: frameOverrides,
      });

      if (rawProgress >= 1) {
        commitPreviewState(scopeId, toStateId);
        setScopeAnimationVisibilityOverrides(scopeId, null);
        // Keep the final imperative sample for one paint so the Preact state commit
        // can land before the frame source is released.
        const releaseId = requestAnimationFrame(() => {
          animationFrameIdsByScopeRef.current.delete(scopeId);
          publishCanvasAnimationFrame(frameScopeKey, 'prototype', null);
        });
        animationFrameIdsByScopeRef.current.set(scopeId, releaseId);
        return;
      }
      const nextFrameId = requestAnimationFrame(tick);
      animationFrameIdsByScopeRef.current.set(scopeId, nextFrameId);
    };

    const firstFrameId = requestAnimationFrame(tick);
    animationFrameIdsByScopeRef.current.set(scopeId, firstFrameId);
    if (import.meta.env.MODE === 'test') recordPrototypeBridgeDebug({
      stage: 'transition-animation-started',
      scopeId,
      documentId: document.id,
      workspace,
      frameScopeKey,
      fromStateId,
      toStateId,
      trackCount: tracks.length,
      durationMs,
      firstFrameId,
    });
  }, [cancelScopeAnimation, commitPreviewState, setScopeAnimationVisibilityOverrides]);

  const setOverlayVisibility = useCallback((
    scopeId: string,
    nodeId: string,
    visible: boolean,
  ) => {
    setOverlayVisibilityOverridesByScope((current) => {
      const scopeOverrides = { ...(current[scopeId] ?? {}) };
      scopeOverrides[nodeId] = { ...(scopeOverrides[nodeId] ?? {}), visible };
      return { ...current, [scopeId]: scopeOverrides };
    });
  }, []);

  const closeOverlayVisibility = useCallback((scopeId: string, nodeId?: string) => {
    setOverlayVisibilityOverridesByScope((current) => {
      const existing = current[scopeId];
      if (!existing) return current;
      if (!nodeId) {
        const next = { ...current };
        delete next[scopeId];
        return next;
      }
      if (!Object.prototype.hasOwnProperty.call(existing, nodeId)) return current;
      const nextScope = { ...existing };
      delete nextScope[nodeId];
      if (Object.keys(nextScope).length === 0) {
        const next = { ...current };
        delete next[scopeId];
        return next;
      }
      return { ...current, [scopeId]: nextScope };
    });
  }, []);

  const handleScopeEvent = useCallback((
    scopeId: string,
    scope: PrototypeScopeAST | undefined,
    document: FolioDocument | null,
    workspace: 'main' | 'component',
    ambientOverrides: Readonly<Record<string, PrototypeNodeOverride>>,
    event: CanvasPrototypeEvent,
  ) => {
    const eventMemory = uiMemoryByScopeRef.current[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
    if (import.meta.env.MODE === 'test') recordPrototypeBridgeDebug({
      stage: 'received',
      scopeId,
      hasScope: Boolean(scope),
      hasDocument: Boolean(document),
      documentId: document?.id ?? null,
      memoryMode: eventMemory.mode,
      previewStateId: eventMemory.editPreviewStateId,
      eventType: event.type,
      nodePath: [...event.nodePath],
    });
    if (!scope || eventMemory.mode !== 'interact' || isDisabledPrototypePath(document, event.nodePath, components)) return;

    void loadPrototypeScopeEventRuntime().then((runtime) => {
      const memory = uiMemoryByScopeRef.current[scopeId] ?? eventMemory;
      // The user may leave Interact Mode while the lazy runtime chunk is loading.
      // Drop the queued input rather than changing the selected Edit Mode preview.
      if (memory.mode !== 'interact' || isDisabledPrototypePath(document, event.nodePath, components)) return;
      const currentStateId = currentStateForScope(scopeId, scope, memory);
      const hoverMap = hoverOriginsByScopeRef.current.get(scopeId) ?? new Map<string, ReversibleHoverOrigin>();
      hoverOriginsByScopeRef.current.set(scopeId, hoverMap);

      const releaseKind: ReversibleModifierKind | null =
        event.type === 'pointerLeave' ? 'hover' :
        event.type === 'blur' ? 'focus' :
        event.type === 'pointerUp' ? 'pressed' : null;
      if (releaseKind) {
        for (const nodeId of event.nodePath) {
          const key = `${releaseKind}:${nodeId}`;
          const origin = hoverMap.get(key);
          if (!origin) continue;
          hoverMap.delete(key);
          const activeStateId = currentStateForScope(scopeId, scope, memory);
          if (activeStateId !== origin.toStateId) continue;
          runScopeTransition(
            scopeId,
            scope,
            document,
            workspace,
            ambientOverrides,
            activeStateId,
            origin.fromStateId,
            origin.transition,
            runtime,
          );
          break;
        }
        return;
      }

      const actionMatch = runtime.resolvePrototypeScopeAction(scope, currentStateId, event);
      if (actionMatch) {
        const action = actionMatch.transition.action;
        if (action.type === 'openOverlay') {
          const overlayNode = document?.nodes.find((node) => node.id === action.overlayNodeId);
          if (overlayNode?.overlay) setOverlayVisibility(scopeId, action.overlayNodeId, true);
          return;
        }
        if (action.type === 'closeOverlay') {
          closeOverlayVisibility(scopeId, action.overlayNodeId);
          return;
        }
        if (action.type !== 'setState' && action.type !== 'toggleState') {
          onPrototypeAction?.(action, scopeId);
          return;
        }
      }
      const match = runtime.resolvePrototypeScopeTransition(scope, currentStateId, event);
      if (import.meta.env.MODE === 'test') recordPrototypeBridgeDebug({
        stage: 'resolved',
        scopeId,
        memoryMode: memory.mode,
        currentStateId,
        stateIds: Object.keys(scope.states),
        transitions: Object.values(scope.transitions).map((edge) => ({
          id: edge.id,
          sourceStateId: edge.sourceStateId,
          sourceNodeId: edge.sourceNodeId ?? null,
          trigger: edge.trigger.type,
          action: edge.action,
        })),
        eventType: event.type,
        nodePath: [...event.nodePath],
        match: match ? {
          transitionId: match.transition.id,
          fromStateId: match.fromStateId,
          toStateId: match.toStateId,
        } : null,
      });
      if (!match) return;
      const modifierKind: ReversibleModifierKind | null =
        event.type === 'pointerEnter' && match.transition.trigger.type === 'hover' ? 'hover' :
        event.type === 'focus' && match.transition.trigger.type === 'focus' ? 'focus' :
        event.type === 'pointerDown' && match.transition.trigger.type === 'pointerDown' ? 'pressed' :
        null;
      if (modifierKind && match.transition.trigger.type !== 'click' &&
          ('reversible' in match.transition.trigger) && match.transition.trigger.reversible) {
        const nodeId = match.transition.sourceNodeId ?? event.nodePath[0] ?? '__scope__';
        hoverMap.set(`${modifierKind}:${nodeId}`, {
          kind: modifierKind,
          fromStateId: match.fromStateId,
          toStateId: match.toStateId,
          transition: match.transition,
        });
      }

      runScopeTransition(
        scopeId,
        scope,
        document,
        workspace,
        ambientOverrides,
        match.fromStateId,
        match.toStateId,
        match.transition,
        runtime,
      );
    }).catch((error: unknown) => {
      if (import.meta.env.MODE === 'test') recordPrototypeBridgeDebug({
        stage: 'runtime-error',
        scopeId,
        eventType: event.type,
        error: error instanceof Error ? error.message : String(error),
      });
      console.error('FOLIO could not load the Prototype interaction runtime:', error);
    });
  }, [closeOverlayVisibility, currentStateForScope, onPrototypeAction, runScopeTransition, setOverlayVisibility]);

  const setPageMode = useCallback((mode: PrototypeCanvasMode) => {
    if (mode === 'interact') {
      void loadPrototypeScopeEventRuntime().catch((error: unknown) => {
        console.error('FOLIO could not preload the Prototype interaction runtime:', error);
      });
    }
    if (mode === 'edit' && activePage.prototypeScope) {
      const memoryBefore = uiMemoryByScopeRef.current[pageScopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
      const currentStateId = currentStateForScope(
        pageScopeId,
        activePage.prototypeScope,
        memoryBefore,
      );
      if (import.meta.env.MODE === 'test') recordPrototypeBridgeDebug({
        stage: 'page-mode-edit',
        scopeId: pageScopeId,
        pageId: activePage.id,
        prototypeScopeId: activePage.prototypeScope.scopeId,
        currentStateId,
        initialStateId: activePage.prototypeScope.initialStateId,
        hasSelectedState: Boolean(activePage.prototypeScope.states[currentStateId]),
        selectedStateName: activePage.prototypeScope.states[currentStateId]?.name ?? null,
        availableStateIds: Object.keys(activePage.prototypeScope.states),
        memoryBefore,
      });
      settleScopeAnimation(pageScopeId, 'main', pageDocument, mergeNodeOverrides(
        pageRuntimeOverrides,
        resolveStateOverrides(activePage.prototypeScope, currentStateId),
        pageAutoRevealOverrides,
      ));
      updateScopeMemory(pageScopeId, {
        mode,
        editPreviewStateId: currentStateId === activePage.prototypeScope.initialStateId ? null : currentStateId,
      });
      return;
    }
    updateScopeMemory(pageScopeId, { mode });
  }, [activePage.prototypeScope, currentStateForScope, pageAutoRevealOverrides, pageDocument, pageRuntimeOverrides, pageScopeId, settleScopeAnimation, setScopeAnimationVisibilityOverrides, updateScopeMemory]);

  const setComponentMode = useCallback((mode: PrototypeCanvasMode) => {
    if (mode === 'interact') {
      void loadPrototypeScopeEventRuntime().catch((error: unknown) => {
        console.error('FOLIO could not preload the Prototype interaction runtime:', error);
      });
    }
    if (mode === 'edit' && componentOwner?.prototypeScope && componentScopeId) {
      const currentStateId = currentStateForScope(
        componentScopeId,
        componentOwner.prototypeScope,
        uiMemoryByScopeRef.current[componentScopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
      );
      settleScopeAnimation(componentScopeId, 'component', componentCanvasDocument, mergeNodeOverrides(
        componentRuntimeOverrides,
        resolveStateOverrides(componentOwner.prototypeScope, currentStateId),
        componentAutoRevealOverrides,
      ));
      updateScopeMemory(componentScopeId, {
        mode,
        editPreviewStateId: currentStateId === componentOwner.prototypeScope.initialStateId ? null : currentStateId,
      });
      return;
    }
    if (componentScopeId) updateScopeMemory(componentScopeId, { mode });
  }, [componentAutoRevealOverrides, componentCanvasDocument, componentOwner?.prototypeScope, componentRuntimeOverrides, componentScopeId, currentStateForScope, settleScopeAnimation, setScopeAnimationVisibilityOverrides, updateScopeMemory]);

  const resetPagePreview = useCallback(() => {
    cancelScopeAnimation(pageScopeId, 'main', pageDocument);
    if (activePage.prototypeScope) currentStateByScopeRef.current.set(pageScopeId, activePage.prototypeScope.initialStateId);
    hoverOriginsByScopeRef.current.delete(pageScopeId);
    updateScopeMemory(pageScopeId, { editPreviewStateId: null });
  }, [activePage.prototypeScope, cancelScopeAnimation, pageDocument, pageScopeId, updateScopeMemory]);

  const resetComponentPreview = useCallback(() => {
    if (!componentScopeId) return;
    cancelScopeAnimation(componentScopeId, 'component', componentCanvasDocument);
    if (componentOwner?.prototypeScope) {
      currentStateByScopeRef.current.set(componentScopeId, componentOwner.prototypeScope.initialStateId);
    }
    hoverOriginsByScopeRef.current.delete(componentScopeId);
    updateScopeMemory(componentScopeId, { editPreviewStateId: null });
  }, [cancelScopeAnimation, componentCanvasDocument, componentOwner?.prototypeScope, componentScopeId, updateScopeMemory]);

  const clearPageAutoReveal = useCallback(() => {
    updateScopeMemory(pageScopeId, { autoRevealNodeIds: [] });
  }, [pageScopeId, updateScopeMemory]);
  const clearComponentAutoReveal = useCallback(() => {
    if (componentScopeId) updateScopeMemory(componentScopeId, { autoRevealNodeIds: [] });
  }, [componentScopeId, updateScopeMemory]);

  const handleLayerTreeSelect = useCallback((
    nodeId: string,
    modifiers: LayerTreeModifiers,
    selectLayer: (nodeId: string, modifiers: LayerTreeModifiers) => void,
  ) => {
    selectLayer(nodeId, modifiers);
    updateScopeMemory(activeScopeId, { autoRevealNodeIds: collectHiddenAncestors(focusedNodes, nodeId) });
  }, [activeScopeId, focusedNodes, updateScopeMemory]);

  const selectStatePreview = useCallback((scopeId: string, stateId: string) => {
    const targetScope = scopeId === pageScopeId
      ? activePage.prototypeScope
      : (componentScopeId === scopeId ? componentOwner?.prototypeScope : undefined);
    const targetDocument = scopeId === pageScopeId
      ? pageDocument
      : (componentScopeId === scopeId ? componentCanvasDocument : null);
    const workspace = scopeId === pageScopeId ? 'main' as const : 'component' as const;
    if (!targetScope?.states[stateId]) return;
    cancelScopeAnimation(scopeId, workspace, targetDocument);
    currentStateByScopeRef.current.set(scopeId, stateId);
    hoverOriginsByScopeRef.current.delete(scopeId);
    updateScopeMemory(scopeId, {
      editPreviewStateId: stateId === targetScope.initialStateId ? null : stateId,
    });
  }, [
    activePage.prototypeScope,
    cancelScopeAnimation,
    componentCanvasDocument,
    componentOwner?.prototypeScope,
    componentScopeId,
    pageDocument,
    pageScopeId,
    updateScopeMemory,
  ]);

  const onPagePrototypeEvent = useCallback((event: CanvasPrototypeEvent) => {
    handleScopeEvent(
      pageScopeId,
      activePage.prototypeScope,
      pageDocument,
      'main',
      pageAmbientOverrides,
      event,
    );
  }, [activePage.prototypeScope, handleScopeEvent, pageAmbientOverrides, pageDocument, pageScopeId]);

  const onComponentPrototypeEvent = useCallback((event: CanvasPrototypeEvent) => {
    if (!componentScopeId || !componentOwner?.prototypeScope) return;
    handleScopeEvent(
      componentScopeId,
      componentOwner.prototypeScope,
      componentCanvasDocument,
      'component',
      componentAmbientOverrides,
      event,
    );
  }, [
    componentAmbientOverrides,
    componentCanvasDocument,
    componentOwner?.prototypeScope,
    componentScopeId,
    handleScopeEvent,
  ]);

  useEffect(() => {
    if (pageMemory.mode !== 'interact' || typeof document === 'undefined') return;
    let disposed = false;
    const handleScrollProgress = (nativeEvent: Event) => {
      const detail = (nativeEvent as CustomEvent<{
        sectionId?: string | null;
        progress?: number;
        componentId?: string | null;
        instanceId?: string | null;
      }>).detail;
      if (!detail || typeof detail.sectionId !== 'string' ||
          !Number.isFinite(detail.progress) || detail.progress === undefined) return;

      const candidates: Array<{
        scopeId: string;
        scope: PrototypeScopeAST;
        instanceId: string | null;
        instanceScoped: boolean;
      }> = [];
      if (detail.componentId && detail.instanceId) {
        const component = components.find((item) => item.id === detail.componentId);
        if (component?.prototypeScope) {
          candidates.push({
            scopeId: `component:${component.id}`,
            scope: component.prototypeScope,
            instanceId: detail.instanceId,
            instanceScoped: true,
          });
        }
      }
      if (activePage.prototypeScope) {
        candidates.push({
          scopeId: pageScopeId,
          scope: activePage.prototypeScope,
          instanceId: detail.instanceId ?? null,
          instanceScoped: false,
        });
      }

      for (const candidate of candidates) {
        const scrollEdges = Object.values(candidate.scope.transitions).filter((edge) =>
          edge.trigger.type === 'scrollTrigger' &&
          (edge.trigger.targetInstanceId === undefined || edge.trigger.targetInstanceId === candidate.instanceId ||
            (candidate.instanceId !== null && candidate.instanceId.endsWith(`__${edge.trigger.targetInstanceId}`))) &&
          (edge.trigger.sectionId === detail.sectionId ||
            (candidate.instanceId !== null && detail.sectionId === `${candidate.instanceId}__${edge.trigger.sectionId}`)),
        );
        if (scrollEdges.length === 0) continue;
        const instanceKey = candidate.instanceId ?? '__page__';
        const activationKey = `${candidate.scopeId}:${instanceKey}`;
        let activeEdges = scrollTriggerActiveByScopeRef.current.get(activationKey);
        if (!activeEdges) {
          activeEdges = new Map<string, boolean>();
          scrollTriggerActiveByScopeRef.current.set(activationKey, activeEdges);
        }
        const instanceStates = candidate.instanceScoped && candidate.instanceId
          ? componentInstanceStateByPageScopeRef.current.get(pageScopeId)
          : undefined;
        const currentStateId = candidate.instanceScoped && candidate.instanceId
          ? (instanceStates?.get(candidate.instanceId) ?? candidate.scope.initialStateId)
          : currentStateForScope(candidate.scopeId, candidate.scope, pageMemory);

        for (const edge of scrollEdges) {
          if (edge.trigger.type !== 'scrollTrigger') continue;
          const wasActive = activeEdges.get(edge.id) === true;
          const isActive = detail.progress >= edge.trigger.start && detail.progress <= edge.trigger.end;
          activeEdges.set(edge.id, isActive);
          if (!isActive || wasActive || edge.sourceStateId !== currentStateId) continue;
          void loadPrototypeScopeEventRuntime().then((runtime) => {
            if (disposed) return;
            const match = runtime.resolvePrototypeScrollTransition(
              candidate.scope,
              currentStateId,
              detail.sectionId!,
              detail.progress!,
              candidate.instanceId,
            );
            if (!match || match.transition.id !== edge.id) return;
            const action = match.transition.action;
            if (action.type === 'setState' || action.type === 'toggleState') {
              const nextStateId = action.type === 'setState'
                ? action.targetStateId
                : currentStateId === action.stateAId ? action.stateBId
                  : currentStateId === action.stateBId ? action.stateAId : null;
              if (!nextStateId || !candidate.scope.states[nextStateId]) return;
              const targetInstanceId = action.type === 'setState'
                ? (action.targetInstanceId ?? (candidate.instanceScoped ? candidate.instanceId : null))
                : (candidate.instanceScoped ? candidate.instanceId : null);
              if (targetInstanceId) {
                const nextOverrides = resolveComponentInstanceStateOverrides(candidate.scope, nextStateId, targetInstanceId);
                setComponentInstanceOverridesByPageScope((current) => {
                  const merged = { ...(current[pageScopeId] ?? {}) };
                  const prefix = `${targetInstanceId}__`;
                  for (const nodeId of Object.keys(merged)) {
                    if (nodeId.startsWith(prefix)) delete merged[nodeId];
                  }
                  Object.assign(merged, nextOverrides);
                  return { ...current, [pageScopeId]: merged };
                });
                const states = componentInstanceStateByPageScopeRef.current.get(pageScopeId) ?? new Map<string, string>();
                states.set(targetInstanceId, nextStateId);
                componentInstanceStateByPageScopeRef.current.set(pageScopeId, states);
              } else {
                runScopeTransition(
                  candidate.scopeId,
                  candidate.scope,
                  pageDocument,
                  'main',
                  pageAmbientOverrides,
                  match.fromStateId,
                  nextStateId,
                  match.transition,
                  runtime,
                );
              }
              return;
            }
            if (action.type === 'openOverlay') {
              const component = candidate.instanceScoped
                ? components.find((item) => item.id === detail.componentId)
                : undefined;
              const overlayNode = component
                ? component.document.nodes.find((node) => node.id === action.overlayNodeId)
                : pageDocument?.nodes.find((node) => node.id === action.overlayNodeId);
              const overlayId = component && candidate.instanceId
                ? `${candidate.instanceId}__${action.overlayNodeId}`
                : action.overlayNodeId;
              if (overlayNode?.overlay) setOverlayVisibility(pageScopeId, overlayId, true);
              return;
            }
            if (action.type === 'closeOverlay') {
              const overlayId = candidate.instanceScoped && candidate.instanceId && action.overlayNodeId
                ? `${candidate.instanceId}__${action.overlayNodeId}`
                : action.overlayNodeId;
              closeOverlayVisibility(pageScopeId, overlayId);
              return;
            }
            const resolvedAction = candidate.instanceScoped && candidate.instanceId &&
              action.type === 'scrollToSection'
              ? { ...action, sectionId: `${candidate.instanceId}__${action.sectionId}` }
              : action;
            onPrototypeAction?.(resolvedAction, candidate.scopeId);
          }).catch(() => {
            // Fail closed: a lazy runtime load failure must never trigger a different action.
          });
        }
      }
    };
    document.addEventListener('folio-scroll-progress', handleScrollProgress as EventListener);
    return () => {
      disposed = true;
      document.removeEventListener('folio-scroll-progress', handleScrollProgress as EventListener);
    };
  }, [
    activePage.prototypeScope,
    activePage.id,
    components,
    closeOverlayVisibility,
    currentStateForScope,
    onPrototypeAction,
    pageAmbientOverrides,
    pageDocument,
    pageMemory,
    pageMemory.mode,
    pageScopeId,
    runScopeTransition,
    setOverlayVisibility,
  ]);

  useEffect(() => () => {
    for (const [scopeId, frameId] of animationFrameIdsByScopeRef.current) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId);
      animationFrameIdsByScopeRef.current.delete(scopeId);
    }
    if (pageDocument) {
      publishCanvasAnimationFrame(getCanvasAnimationFrameScopeKey('main', pageDocument.id), 'prototype', null);
    }
    if (componentCanvasDocument) {
      publishCanvasAnimationFrame(getCanvasAnimationFrameScopeKey('component', componentCanvasDocument.id), 'prototype', null);
    }
  }, [componentCanvasDocument?.id, pageDocument.id]);

  const setPageResetFromScope = resetPagePreview;
  const setComponentResetFromScope = resetComponentPreview;

  return {
    activeScopeId,
    visible,
    toggleVisibility,
    pageNodeOverrides,
    componentNodeOverrides,
    pageMode: pageMemory.mode,
    componentMode: componentMemory.mode,
    pageEditingStateLabel,
    componentEditingStateLabel,
    setPageMode,
    setComponentMode,
    resetPagePreview: setPageResetFromScope,
    resetComponentPreview: setComponentResetFromScope,
    clearPageAutoReveal,
    clearComponentAutoReveal,
    handleLayerTreeSelect,
    mainCanvasProps: {
      nodeOverrides: pageNodeOverrides,
      prototypeMode: pageMemory.mode,
      editingStateLabel: pageEditingStateLabel,
      onPrototypeModeChange: setPageMode,
      onResetPrototypePreview: resetPagePreview,
      onPrototypeEvent: onPagePrototypeEvent,
    },
    secondaryHostProps: {
      prototypeCanvasVisible: visible,
      prototypeCanvasPreviewStateId: activeEditorId === 'component' && componentScopeId
        ? componentMemory.editPreviewStateId
        : pageMemory.editPreviewStateId,
      prototypeCanvasUiMemory: activeEditorId === 'component' && componentScopeId
        ? componentMemory
        : pageMemory,
      onPrototypeCanvasUiMemoryChange: updateScopeMemory,
      onTogglePrototypeCanvas: toggleVisibility,
      componentNodeOverrides,
      componentPrototypeMode: componentMemory.mode,
      componentEditingStateLabel,
      onComponentPrototypeModeChange: setComponentMode,
      onResetComponentPrototypePreview: resetComponentPreview,
      onComponentCanvasFocus: clearComponentAutoReveal,
      onSelectPrototypeStatePreview: selectStatePreview,
      onComponentPrototypeEvent,
    },
  };
}
