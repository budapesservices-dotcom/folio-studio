import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AnimationClip,
  AnimationStateMachine,
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  FolioDocument,
  FolioPage,
  PrototypeAction,
  PrototypeScopeAST,
  PrototypeTransitionEdge,
} from '../../core/document/types';
import type { EditorTarget } from '../editorContext';
import type { CanvasPrototypeEvent } from '../../engines/canvas/canvasTypes';
import {
  clearCanvasAnimationFrameInstanceOverrides,
  getCanvasAnimationFrameScopeKey,
  publishCanvasAnimationFrame,
  publishCanvasAnimationFrameForInstance,
} from '../../engines/canvas/animationFrameBridge';
import type { PrototypeNodeOverride } from '../../engines/prototype/overrideResolution';
import type {
  PrototypeScopeEventRuntime,
  PrototypeTransientNodeOverridesByScope,
  ReversibleHoverOrigin,
  SetPrototypeTransientNodeOverridesByScope,
} from '../../engines/prototype/prototypeInteractionBridge';
import type { PrototypeCanvasMode, PrototypeScopeRuntimeMemory } from './prototypeScopeRuntimeMemory';
import type {
  PrototypeMouseChannelFrame,
  PrototypePhase3RuntimeHandle,
} from '../../engines/prototype/prototypePhase3Runtime';
import type { PrototypeScopeRuntimeContext } from '../../engines/prototype/prototypeScopeInheritance';
import type { PrototypeScrollProgressDetail } from '../../engines/prototype/prototypeScrollExperienceBridge';

interface PrototypeCanvasWorkspaceBridgeOptions {
  activeEditorId: EditorTarget;
  activePage: FolioPage;
  components: readonly ComponentDefinition[];
  animations: readonly AnimationClip[];
  stateMachines: readonly AnimationStateMachine[];
  editingComponentId: string | null;
  componentDocument?: FolioDocument | null;
  focusedNodes: readonly DesignNode[];
  pageRuntimeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  componentRuntimeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  prototypeInteractModeRef?: { current: boolean };
  onPrototypeAction?: (action: PrototypeAction, scopeId: string) => void;
}

const DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY: PrototypeScopeRuntimeMemory = {
  mode: 'edit', editPreviewStateId: null, autoRevealNodeIds: [],
};

function readQueuedPrototypeScrollProgressDetail(value: unknown): PrototypeScrollProgressDetail | null {
  if (!value || typeof value !== 'object') return null;
  const detail = value as Record<string, unknown>;
  if (typeof detail.sectionId !== 'string' ||
      typeof detail.progress !== 'number' || !Number.isFinite(detail.progress) ||
      detail.progress < 0 || detail.progress > 1 ||
      (detail.componentId !== undefined && detail.componentId !== null && typeof detail.componentId !== 'string') ||
      (detail.instanceId !== undefined && detail.instanceId !== null && typeof detail.instanceId !== 'string')) {
    return null;
  }
  return detail as unknown as PrototypeScrollProgressDetail;
}
type PrototypeScopeRuntimeMemoryStore = ReturnType<typeof import('./prototypeScopeRuntimeMemory').createPrototypeScopeRuntimeMemoryStore>;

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
      resolvePrototypeActiveTargetBinding: eventEvaluator.resolvePrototypeActiveTargetBinding,
      resolvePrototypeScopeAction: eventEvaluator.resolvePrototypeScopeAction,
      resolvePrototypeScrollTransition: eventEvaluator.resolvePrototypeScrollTransition,
    }));
  }
  return prototypeScopeEventRuntimePromise;
}


interface EmbeddedPrototypeComponentInstance {
  readonly instancePath: string;
  readonly parentInstancePath?: string;
  readonly component: ComponentDefinition;
}

interface EmbeddedPrototypeRuntimeMeta extends EmbeddedPrototypeComponentInstance {
  readonly runtimeKey: string;
  readonly scope: PrototypeScopeAST;
}

function collectEmbeddedPrototypeComponentInstances(
  document: FolioDocument,
  components: readonly ComponentDefinition[],
): EmbeddedPrototypeComponentInstance[] {
  const componentById = new Map(components.map((component) => [component.id, component]));
  const entries: EmbeddedPrototypeComponentInstance[] = [];
  const visit = (
    instance: ComponentInstanceNode,
    instancePath: string,
    parentInstancePath: string | undefined,
    visitedComponentIds: ReadonlySet<string>,
    depth: number,
  ) => {
    if (depth >= 16 || visitedComponentIds.has(instance.componentId)) return;
    const component = componentById.get(instance.componentId);
    if (!component) return;
    entries.push({
      instancePath,
      ...(parentInstancePath ? { parentInstancePath } : {}),
      component,
    });
    const nextVisited = new Set(visitedComponentIds);
    nextVisited.add(component.id);
    for (const child of component.document.nodes) {
      if (child.type !== 'component-instance') continue;
      visit(child, `${instancePath}__${child.id}`, instancePath, nextVisited, depth + 1);
    }
  };
  for (const node of document.nodes) {
    if (node.type === 'component-instance') visit(node, node.id, undefined, new Set(), 0);
  }
  return entries;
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
    prototypeCanvasPreviewStateId: string | null;
    componentPrototypeCanvasVisible: boolean;
    componentPrototypeCanvasPreviewStateId: string | null;
    onToggleComponentPrototypeCanvas: () => void;
    componentNodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
    componentPrototypeMode: PrototypeCanvasMode;
    componentEditingStateLabel: string | null;
    onComponentPrototypeModeChange: (mode: PrototypeCanvasMode) => void;
    onResetComponentPrototypePreview: () => void;
    onComponentCanvasFocus: () => void;
    onComponentPrototypeEvent: (event: CanvasPrototypeEvent) => void;
  };
}

export function usePrototypeCanvasWorkspaceBridge({
  activeEditorId,
  activePage,
  components,
  animations,
  stateMachines,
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
  const [uiMemoryByScope, setUiMemoryByScope] = useState<Record<string, PrototypeScopeRuntimeMemory>>({});
  // Seed the lazy store from the latest snapshot so pre-load edits are not lost.
  const runtimeMemoryStoreRef = useRef<PrototypeScopeRuntimeMemoryStore | null>(null);
  // Keep target-state-only visibility changes separate from the selected preview
  // state so hidden nodes can mount before a tween without pre-applying geometry.
  const [transientNodeOverridesByScope, setTransientNodeOverridesByScope] = useState<
    Record<string, Readonly<Record<string, PrototypeNodeOverride>>>
  >({});
  const transientNodeOverridesByScopeRef = useRef<PrototypeTransientNodeOverridesByScope>(transientNodeOverridesByScope);
  const updateTransientNodeOverridesByScope = useCallback<SetPrototypeTransientNodeOverridesByScope>((updater) => {
    const current = transientNodeOverridesByScopeRef.current;
    const next = updater(current);
    if (next === current) return;
    transientNodeOverridesByScopeRef.current = next;
    setTransientNodeOverridesByScope(next);
    if (import.meta.env.MODE === 'test') {
      const overrideIds = Object.values(next).flatMap((scopedOverrides) => Object.keys(scopedOverrides));
      if (overrideIds.some((nodeId) => nodeId.startsWith('scroll-instance-'))) {
        recordPrototypeBridgeDebug({ stage: 'transient-node-overrides-committed', overrideIds });
      }
    }
  }, []);
  const [runtimeStateOverridesByScope, setRuntimeStateOverridesByScope] = useState<
    Record<string, Readonly<Record<string, PrototypeNodeOverride>>>
  >({});
  const componentInstanceStateByPageScopeRef = useRef(new Map<string, Map<string, string>>());
  // updateScopeMemory synchronizes this ref before scheduling state updates.
  // Do not overwrite it from a possibly stale render during batched UI transitions.
  const uiMemoryByScopeRef = useRef(uiMemoryByScope);
  const currentStateByScopeRef = useRef(new Map<string, string>());
  const hoverOriginsByScopeRef = useRef(new Map<string, Map<string, ReversibleHoverOrigin>>());
  const animationFrameIdsByScopeRef = useRef(new Map<string, number>());
  const phase3RuntimeByScopeRef = useRef(new Map<string, PrototypePhase3RuntimeHandle>());
  const embeddedPrototypeRuntimeMetaByPathRef = useRef(new Map<string, EmbeddedPrototypeRuntimeMeta>());
  const prototypeMouseChannelsByScopeRef = useRef(new Map<string, PrototypeMouseChannelFrame>());

  useEffect(() => {
    let disposed = false;
    void import('./prototypeScopeRuntimeMemory').then(({ createPrototypeScopeRuntimeMemoryStore }) => {
      if (disposed) return;
      const store = createPrototypeScopeRuntimeMemoryStore(uiMemoryByScopeRef.current);
      runtimeMemoryStoreRef.current = store;
      const loaded = store.getSnapshot();
      uiMemoryByScopeRef.current = loaded;
      setUiMemoryByScope(loaded);
    }).catch(() => {
      // Interaction memory is best-effort; a missing lazy chunk keeps defaults.
    });
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('folio.prototype-canvas.visibility.v1', JSON.stringify(visibilityByScope));
    } catch {
      // Visibility is editor-only state and never enters project files.
    }
  }, [visibilityByScope]);

  const setScopeAnimationVisibilityOverrides = useCallback((
    scopeId: string,
    overrides: Readonly<Record<string, PrototypeNodeOverride>> | null,
  ) => {
    updateTransientNodeOverridesByScope((current) => {
      if (!overrides || Object.keys(overrides).length === 0) {
        if (!Object.prototype.hasOwnProperty.call(current, scopeId)) return current;
        const next = { ...current };
        delete next[scopeId];
        return next;
      }
      return { ...current, [scopeId]: overrides };
    });
  }, [updateTransientNodeOverridesByScope]);

  const setScopeRuntimeStateOverrides = useCallback((
    scopeId: string,
    overrides: Readonly<Record<string, PrototypeNodeOverride>> | null,
  ) => {
    setRuntimeStateOverridesByScope((current) => {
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
    patch: Partial<PrototypeScopeRuntimeMemory>,
  ) => {
    // Keep the imperative event guard current before the next render/microtask.
    // A lazy interaction chunk may resolve while a mode change is being committed.
    const previous = uiMemoryByScopeRef.current[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY;
    const patchIsUnchanged = (patch.mode === undefined || patch.mode === previous.mode)
      && (patch.editPreviewStateId === undefined || patch.editPreviewStateId === previous.editPreviewStateId)
      && (patch.autoRevealNodeIds === undefined
        || (patch.autoRevealNodeIds.length === previous.autoRevealNodeIds.length
          && patch.autoRevealNodeIds.every((id, index) => id === previous.autoRevealNodeIds[index])));
    // Before the lazy store hydrates, this ref contains defaults only and
    // cannot prove that persisted memory already matches the patch. Keep the
    // update so store initialization can merge it over the persisted snapshot.
    if (patchIsUnchanged && runtimeMemoryStoreRef.current) return;
    const store = runtimeMemoryStoreRef.current;
    const next = store
      ? store.update(scopeId, patch)
      : { ...uiMemoryByScopeRef.current, [scopeId]: { ...previous, ...patch } as PrototypeScopeRuntimeMemory };
    uiMemoryByScopeRef.current = next;
    setUiMemoryByScope(next);
    if (import.meta.env.MODE === 'test') recordPrototypeBridgeDebug({
      stage: 'memory-update',
      scopeId,
      patch,
      previous,
      next: next[scopeId] ?? null,
      callsite: new Error().stack?.split('\n').slice(1, 5),
    });
  }, []);

  const pageScopeId = `page:${activePage.id}`;
  const componentScopeId = componentOwner ? `component:${componentOwner.id}` : null;
  const activeScopeId = activeEditorId === 'component'
    ? (componentScopeId ?? 'component:unresolved')
    : pageScopeId;
  const visible = visibilityByScope[pageScopeId] ?? false;
  const componentPrototypeCanvasVisible = componentScopeId
    ? (visibilityByScope[componentScopeId] ?? false)
    : false;
  const disposePhase3Runtime = useCallback((scopeId: string) => {
    phase3RuntimeByScopeRef.current.get(scopeId)?.dispose();
    phase3RuntimeByScopeRef.current.delete(scopeId);
    prototypeMouseChannelsByScopeRef.current.delete(scopeId);
    for (const [instancePath, metadata] of embeddedPrototypeRuntimeMetaByPathRef.current) {
      if (metadata.runtimeKey !== scopeId && !metadata.runtimeKey.startsWith(`${scopeId}::instance::`)) continue;
      phase3RuntimeByScopeRef.current.get(metadata.runtimeKey)?.dispose();
      phase3RuntimeByScopeRef.current.delete(metadata.runtimeKey);
      prototypeMouseChannelsByScopeRef.current.delete(metadata.runtimeKey);
      embeddedPrototypeRuntimeMetaByPathRef.current.delete(instancePath);
    }
  }, []);

  const restoreScopeEditModeWhenCanvasVisibilityChanges = useCallback((scopeId: string) => {
    const memory = uiMemoryByScopeRef.current[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY;
    if (memory.mode !== 'interact') return;
    // Interact Mode suppresses design tools. Do not retain that lock after the
    // Prototype workspace is hidden or reopened from its persistent toggle.
    disposePhase3Runtime(scopeId);
    setScopeRuntimeStateOverrides(scopeId, null);
    updateScopeMemory(scopeId, { mode: 'edit' });
    if (activeScopeId === scopeId && prototypeInteractModeRef) {
      prototypeInteractModeRef.current = false;
    }
  }, [activeScopeId, disposePhase3Runtime, prototypeInteractModeRef, setScopeRuntimeStateOverrides, updateScopeMemory]);

  const toggleVisibility = useCallback(() => {
    if (visible) disposePhase3Runtime(pageScopeId);
    restoreScopeEditModeWhenCanvasVisibilityChanges(pageScopeId);
    setVisibilityByScope((current) => ({
      ...current,
      [pageScopeId]: !(current[pageScopeId] ?? false),
    }));
  }, [disposePhase3Runtime, pageScopeId, restoreScopeEditModeWhenCanvasVisibilityChanges, visible]);

  const toggleComponentPrototypeCanvas = useCallback(() => {
    if (!componentScopeId) return;
    if (componentPrototypeCanvasVisible) disposePhase3Runtime(componentScopeId);
    restoreScopeEditModeWhenCanvasVisibilityChanges(componentScopeId);
    setVisibilityByScope((current) => ({
      ...current,
      [componentScopeId]: !(current[componentScopeId] ?? false),
    }));
  }, [componentPrototypeCanvasVisible, componentScopeId, disposePhase3Runtime, restoreScopeEditModeWhenCanvasVisibilityChanges]);

  const pageMemory = uiMemoryByScopeRef.current[pageScopeId] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY;
  const componentMemory = componentScopeId
    ? uiMemoryByScopeRef.current[componentScopeId] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY
    : DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY;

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
    runtimeStateOverridesByScope[pageScopeId],
    // A temporary Layer Tree reveal changes only visibility; retain any state
    // geometry/style properties attached to the same node.
    pageAutoRevealOverrides,
    // During a tween, mount target-visible nodes without applying the target pose;
    // the imperative frame continues to own interpolation.
    transientNodeOverridesByScope[pageScopeId],
  ), [pageRuntimeOverrides, pageAutoRevealOverrides, activePage.prototypeScope, pageMemory.editPreviewStateId, runtimeStateOverridesByScope, transientNodeOverridesByScope, pageScopeId]);

  const componentNodeOverrides = useMemo(() => mergeNodeOverrides(
    componentRuntimeOverrides,
    resolveStateOverrides(componentOwner?.prototypeScope, componentMemory.editPreviewStateId),
    componentScopeId ? runtimeStateOverridesByScope[componentScopeId] : undefined,
    componentAutoRevealOverrides,
    componentScopeId ? transientNodeOverridesByScope[componentScopeId] : undefined,
  ), [componentRuntimeOverrides, componentAutoRevealOverrides, componentOwner?.prototypeScope, componentMemory.editPreviewStateId, runtimeStateOverridesByScope, transientNodeOverridesByScope, componentScopeId]);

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
    const memory = uiMemoryByScopeRef.current[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY;
    // Interact Mode owns runtime state; never overwrite the editor's frozen preview selection.
    if (memory.mode !== 'edit' || memory.editPreviewStateId === stateId) return;
    updateScopeMemory(scopeId, { editPreviewStateId: stateId });
  }, [updateScopeMemory]);

  const currentStateForScope = useCallback((
    scopeId: string,
    scope: PrototypeScopeAST,
    memory: PrototypeScopeRuntimeMemory,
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
    instancePath?: string,
    frameDocument?: FolioDocument,
    activeTargetNodeId?: string,
  ) => {
    currentStateByScopeRef.current.set(scopeId, toStateId);
    phase3RuntimeByScopeRef.current.get(scopeId)?.setActiveStateId(toStateId, activeTargetNodeId);
    void import('../../engines/prototype/prototypeInteractionBridge').then(({ runPrototypeScopeTransition }) =>
      runPrototypeScopeTransition(
        {
          currentStateByScopeRef,
          animationFrameIdsByScopeRef,
          getMemory: (id) => uiMemoryByScopeRef.current[id] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY,
          resolveStateOverrides,
          mergeNodeOverrides,
          cancelScopeAnimation,
          commitPreviewState,
          setScopeAnimationVisibilityOverrides,
          setScopeRuntimeStateOverrides,
          recordDebug: recordPrototypeBridgeDebug,
        },
        { scopeId, scope, document, frameDocument, instancePath, workspace, ambientOverrides, fromStateId, toStateId, transition, runtime },
      ),
    ).catch((error: unknown) => {
      console.error('FOLIO could not load the Prototype transition runner:', error);
    });
  }, [cancelScopeAnimation, commitPreviewState, setScopeAnimationVisibilityOverrides, setScopeRuntimeStateOverrides]);


  const handleScopeEvent = useCallback((
    scopeId: string,
    scope: PrototypeScopeAST | undefined,
    document: FolioDocument | null,
    workspace: 'main' | 'component',
    ambientOverrides: Readonly<Record<string, PrototypeNodeOverride>>,
    event: CanvasPrototypeEvent,
    frameDocument?: FolioDocument,
  ) => {
    const eventMemory = uiMemoryByScopeRef.current[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY;
    if (!scope || eventMemory.mode !== 'interact') return;
    void import('../../engines/prototype/prototypeInteractionBridge').then((bridge) => {
      const overlayHandlers = bridge.createPrototypeOverlayVisibilityHandlers(updateTransientNodeOverridesByScope);
      bridge.dispatchPrototypeScopeEvent({
        scopeId,
        scope,
        document,
        frameDocument,
        workspace,
        ambientOverrides,
        event,
        components,
        getMemory: (id) => uiMemoryByScopeRef.current[id] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY,
        hoverOriginsByScopeRef,
        loadRuntime: loadPrototypeScopeEventRuntime,
        currentStateForScope,
        runScopeTransition,
        ...overlayHandlers,
        onPrototypeAction,
        recordDebug: recordPrototypeBridgeDebug,
      });
    }).catch((error: unknown) => {
      if (import.meta.env.MODE === 'test') recordPrototypeBridgeDebug({
        stage: 'runtime-error',
        scopeId,
        eventType: event.type,
        error: error instanceof Error ? error.message : String(error),
      });
      console.error('FOLIO could not load the Prototype interaction bridge:', error);
    });
  }, [
    components,
    currentStateForScope,
    onPrototypeAction,
    runScopeTransition,
    updateTransientNodeOverridesByScope,
  ]);

  const setScopeMode = useCallback((
    scopeId: string,
    mode: PrototypeCanvasMode,
    scope: PrototypeScopeAST | undefined,
    document: FolioDocument | null,
    workspace: 'main' | 'component',
    resolveNodeOverrides?: (stateId: string) => Readonly<Record<string, PrototypeNodeOverride>>,
    pageId?: string,
  ) => {
    if (mode !== 'interact') disposePhase3Runtime(scopeId);
    if (mode === 'interact') {
      setScopeRuntimeStateOverrides(scopeId, null);
      updateScopeMemory(scopeId, { mode });
      void import('../../engines/prototype/prototypeInteractionBridge').catch((error: unknown) => {
        console.error('FOLIO could not preload the Prototype interaction bridge:', error);
      });
      void loadPrototypeScopeEventRuntime().catch((error: unknown) => {
        console.error('FOLIO could not preload the Prototype interaction runtime:', error);
      });
      return;
    }
    if (!scope || !resolveNodeOverrides) {
      setScopeRuntimeStateOverrides(scopeId, null);
      updateScopeMemory(scopeId, { mode });
      return;
    }
    void import('../../engines/prototype/prototypeInteractionBridge').then(({ applyPrototypeScopeModeUpdate }) => {
      applyPrototypeScopeModeUpdate({
        scopeId, mode, scope, document, workspace,
        memory: uiMemoryByScopeRef.current[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY,
        currentStateByScopeRef, resolveNodeOverrides, settleScopeAnimation,
        updateMemory: (patch) => {
          setScopeRuntimeStateOverrides(scopeId, null);
          updateScopeMemory(scopeId, patch);
        },
        recordDebug: workspace === 'main' && import.meta.env.MODE === 'test' ? recordPrototypeBridgeDebug : undefined,
        pageId,
      });
    }).catch((error: unknown) => {
      console.error('FOLIO could not restore the Prototype Edit Mode preview:', error);
    });
  }, [disposePhase3Runtime, settleScopeAnimation, setScopeRuntimeStateOverrides, updateScopeMemory]);

  const setPageMode = useCallback((mode: PrototypeCanvasMode) => setScopeMode(
    pageScopeId, mode, activePage.prototypeScope, pageDocument, 'main',
    activePage.prototypeScope ? (stateId) => mergeNodeOverrides(
      pageRuntimeOverrides,
      resolveStateOverrides(activePage.prototypeScope!, stateId),
      pageAutoRevealOverrides,
    ) : undefined,
    activePage.id,
  ), [activePage.id, activePage.prototypeScope, pageAutoRevealOverrides, pageDocument, pageRuntimeOverrides, pageScopeId, setScopeMode]);

  const setComponentMode = useCallback((mode: PrototypeCanvasMode) => {
    if (!componentScopeId) return;
    const scope = componentOwner?.prototypeScope;
    setScopeMode(
      componentScopeId, mode, scope, componentCanvasDocument, 'component',
      scope ? (stateId) => mergeNodeOverrides(
        componentRuntimeOverrides,
        resolveStateOverrides(scope, stateId),
        componentAutoRevealOverrides,
      ) : undefined,
    );
  }, [componentAutoRevealOverrides, componentCanvasDocument, componentOwner?.prototypeScope, componentRuntimeOverrides, componentScopeId, setScopeMode]);

  const resetPagePreview = useCallback(() => {
    cancelScopeAnimation(pageScopeId, 'main', pageDocument);
    setScopeRuntimeStateOverrides(pageScopeId, null);
    if (activePage.prototypeScope) currentStateByScopeRef.current.set(pageScopeId, activePage.prototypeScope.initialStateId);
    hoverOriginsByScopeRef.current.delete(pageScopeId);
    updateScopeMemory(pageScopeId, { editPreviewStateId: null });
  }, [activePage.prototypeScope, cancelScopeAnimation, pageDocument, pageScopeId, setScopeRuntimeStateOverrides, updateScopeMemory]);

  const resetComponentPreview = useCallback(() => {
    if (!componentScopeId) return;
    cancelScopeAnimation(componentScopeId, 'component', componentCanvasDocument);
    setScopeRuntimeStateOverrides(componentScopeId, null);
    if (componentOwner?.prototypeScope) {
      currentStateByScopeRef.current.set(componentScopeId, componentOwner.prototypeScope.initialStateId);
    }
    hoverOriginsByScopeRef.current.delete(componentScopeId);
    updateScopeMemory(componentScopeId, { editPreviewStateId: null });
  }, [cancelScopeAnimation, componentCanvasDocument, componentOwner?.prototypeScope, componentScopeId, setScopeRuntimeStateOverrides, updateScopeMemory]);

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

  const routePrototypeEvent = useCallback((
    event: CanvasPrototypeEvent,
    fallbackScopeId: string,
    fallbackScope: PrototypeScopeAST | undefined,
    fallbackDocument: FolioDocument | null,
    workspace: 'main' | 'component',
    ambientOverrides: Readonly<Record<string, PrototypeNodeOverride>>,
  ) => {
    const embedded = event.instancePath
      ? embeddedPrototypeRuntimeMetaByPathRef.current.get(event.instancePath)
      : undefined;
    if (embedded) {
      const memory = uiMemoryByScopeRef.current[embedded.runtimeKey] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY;
      const stateId = currentStateForScope(embedded.runtimeKey, embedded.scope, memory);
      handleScopeEvent(
        embedded.runtimeKey,
        embedded.scope,
        embedded.component.document,
        workspace,
        resolveStateOverrides(embedded.scope, stateId),
        event,
        fallbackDocument ?? undefined,
      );
      return;
    }
    handleScopeEvent(
      fallbackScopeId,
      fallbackScope,
      fallbackDocument,
      workspace,
      ambientOverrides,
      event,
      fallbackDocument ?? undefined,
    );
  }, [currentStateForScope, handleScopeEvent]);

  const onPagePrototypeEvent = useCallback((event: CanvasPrototypeEvent) => {
    routePrototypeEvent(
      event,
      pageScopeId,
      activePage.prototypeScope,
      pageDocument,
      'main',
      pageAmbientOverrides,
    );
  }, [activePage.prototypeScope, pageAmbientOverrides, pageDocument, pageScopeId, routePrototypeEvent]);

  const onComponentPrototypeEvent = useCallback((event: CanvasPrototypeEvent) => {
    if (!componentScopeId || !componentOwner?.prototypeScope) return;
    routePrototypeEvent(
      event,
      componentScopeId,
      componentOwner.prototypeScope,
      componentCanvasDocument,
      'component',
      componentAmbientOverrides,
    );
  }, [
    componentAmbientOverrides,
    componentCanvasDocument,
    componentOwner?.prototypeScope,
    componentScopeId,
    routePrototypeEvent,
  ]);

  const activeRuntimeMode = activeEditorId === 'component' && componentScopeId
    ? componentMemory.mode
    : pageMemory.mode;
  const activeRuntimeScope = activeEditorId === 'component' && componentOwner
    ? componentOwner.prototypeScope
    : activePage.prototypeScope;
  const activeRuntimeDocument = activeEditorId === 'component'
    ? componentCanvasDocument
    : pageDocument;
  const activeRuntimeWorkspace = activeEditorId === 'component' ? 'component' : 'main';
  const activeRuntimeAnimations = useMemo(
    () => activeEditorId === 'component'
      ? componentOwner?.animations ?? []
      : animations.filter((clip) => clip.pageId === activePage.id),
    [activeEditorId, activePage.id, animations, componentOwner?.animations],
  );
  const activeRuntimeStateMachines = useMemo(
    () => activeEditorId === 'component'
      ? componentOwner?.stateMachines ?? []
      : stateMachines.filter((machine) => machine.pageId === activePage.id),
    [activeEditorId, activePage.id, stateMachines, componentOwner?.stateMachines],
  );

  useEffect(() => {
    const scope = activeRuntimeScope;
    const runtimeDocument = activeRuntimeDocument;
    const scopeId = activeScopeId;
    if (!visible || activeRuntimeMode !== 'interact' || !runtimeDocument) {
      disposePhase3Runtime(scopeId);
      return;
    }
    const embeddedEntries = collectEmbeddedPrototypeComponentInstances(runtimeDocument, components)
      .filter((entry) => Boolean(entry.component.prototypeScope));
    const rootHasFeatures = Boolean(scope && (
      scope.followActiveTarget ||
      (scope.activeTargetBindings?.length ?? 0) > 0 ||
      scope.mouseTracking ||
      Object.keys(scope.animationBindings ?? {}).length > 0
    ));
    if (!scope && embeddedEntries.length === 0) {
      disposePhase3Runtime(scopeId);
      return;
    }

    let disposed = false;
    let detachRoot: PrototypePhase3RuntimeHandle | null = null;
    const childHandlesByPath = new Map<string, PrototypePhase3RuntimeHandle>();
    const childrenByParentPath = new Map<string, EmbeddedPrototypeComponentInstance[]>();
    const latestContextByPath = new Map<string, PrototypeScopeRuntimeContext>();
    const lastPublishedStateByPath = new Map<string, string>();
    const frameScopeKey = getCanvasAnimationFrameScopeKey(activeRuntimeWorkspace, runtimeDocument.id);
    for (const entry of embeddedEntries) {
      const parentKey = entry.parentInstancePath ?? '';
      const siblings = childrenByParentPath.get(parentKey) ?? [];
      siblings.push(entry);
      childrenByParentPath.set(parentKey, siblings);
    }

    const publishEmbeddedState = (entry: EmbeddedPrototypeRuntimeMeta, stateId: string) => {
      const localOverrides = resolveStateOverrides(entry.scope, stateId);
      const prefix = `${entry.instancePath}__`;
      const scopedOverrides = Object.fromEntries(Object.entries(localOverrides).map(([nodeId, patch]) => [
        `${prefix}${nodeId}`,
        patch,
      ]));
      publishCanvasAnimationFrameForInstance(frameScopeKey, entry.instancePath, {
        document: runtimeDocument,
        rigs: null,
        nodeOverrides: scopedOverrides,
      });
    };

    const propagateParentContext = (parentPath: string, context: PrototypeScopeRuntimeContext) => {
      latestContextByPath.set(parentPath, context);
      for (const child of childrenByParentPath.get(parentPath) ?? []) {
        childHandlesByPath.get(child.instancePath)?.setParentContext(context);
      }
    };

    const root = Array.from(window.document.querySelectorAll<SVGSVGElement>('svg.artboard'))
      .find((element) => element.getAttribute('data-workspace') === activeRuntimeWorkspace) ?? null;
    if (!root) return;

    void import('../../engines/prototype/prototypePhase3Runtime').then((runtime) => {
      if (disposed) return;
      if (scope && (rootHasFeatures || embeddedEntries.length > 0)) {
        const rootInitialState = currentStateByScopeRef.current.get(scopeId);
        detachRoot = runtime.attachPrototypePhase3Runtime({
          scopeId,
          scope,
          document: runtimeDocument,
          workspace: activeRuntimeWorkspace,
          root,
          ...(rootInitialState ? { initialStateId: rootInitialState } : {}),
          animations: activeRuntimeAnimations,
          stateMachines: activeRuntimeStateMachines,
          instancePath: scopeId,
          onMouseChannels: scope.mouseTracking
            ? (channels) => { prototypeMouseChannelsByScopeRef.current.set(scopeId, channels); }
            : undefined,
          onRuntimeContext: (context) => propagateParentContext('', context),
        });
        phase3RuntimeByScopeRef.current.set(scopeId, detachRoot);
        latestContextByPath.set('', detachRoot.getRuntimeContext());
      }

      for (const entry of embeddedEntries) {
        if (disposed) break;
        const childScope = entry.component.prototypeScope;
        if (!childScope) continue;
        const runtimeKey = `${childScope.scopeId}::instance::${entry.instancePath}`;
        const metadata: EmbeddedPrototypeRuntimeMeta = { ...entry, runtimeKey, scope: childScope };
        embeddedPrototypeRuntimeMetaByPathRef.current.set(entry.instancePath, metadata);
        const parentKey = entry.parentInstancePath ?? '';
        const parentHandle = entry.parentInstancePath
          ? childHandlesByPath.get(entry.parentInstancePath) ?? null
          : detachRoot;
        const parentContext = parentHandle?.getRuntimeContext() ?? latestContextByPath.get(parentKey) ?? null;
        const localStateId = currentStateByScopeRef.current.get(runtimeKey);
        const childHandle = runtime.attachPrototypePhase3Runtime({
          scopeId: runtimeKey,
          scope: childScope,
          document: entry.component.document,
          frameDocument: runtimeDocument,
          componentInstancePath: entry.instancePath,
          workspace: activeRuntimeWorkspace,
          root,
          instancePath: entry.instancePath,
          ...(localStateId ? { initialStateId: localStateId } : {}),
          ...(parentContext ? { parentContext } : {}),
          animations: entry.component.animations ?? [],
          stateMachines: entry.component.stateMachines ?? [],
          onMouseChannels: childScope.mouseTracking
            ? (channels) => { prototypeMouseChannelsByScopeRef.current.set(runtimeKey, channels); }
            : undefined,
          onRuntimeContext: (context) => {
            const previousState = lastPublishedStateByPath.get(entry.instancePath);
            if (previousState !== context.activeStateId) {
              lastPublishedStateByPath.set(entry.instancePath, context.activeStateId);
              publishEmbeddedState(metadata, context.activeStateId);
            }
            propagateParentContext(entry.instancePath, context);
          },
        });
        childHandlesByPath.set(entry.instancePath, childHandle);
        phase3RuntimeByScopeRef.current.set(runtimeKey, childHandle);
        latestContextByPath.set(entry.instancePath, childHandle.getRuntimeContext());
        // The parent may have published its first context before this child mounted.
        if (parentContext) childHandle.setParentContext(parentContext);
      }
    }).catch((error: unknown) => {
      console.error('FOLIO could not load the lazy Prototype Phase 3 runtime:', error);
    });

    return () => {
      disposed = true;
      detachRoot?.dispose();
      if (phase3RuntimeByScopeRef.current.get(scopeId) === detachRoot) {
        phase3RuntimeByScopeRef.current.delete(scopeId);
      }
      for (const [instancePath, handle] of childHandlesByPath) {
        const metadata = embeddedPrototypeRuntimeMetaByPathRef.current.get(instancePath);
        handle.dispose();
        if (metadata) {
          clearCanvasAnimationFrameInstanceOverrides(frameScopeKey, instancePath);
          phase3RuntimeByScopeRef.current.delete(metadata.runtimeKey);
          prototypeMouseChannelsByScopeRef.current.delete(metadata.runtimeKey);
          embeddedPrototypeRuntimeMetaByPathRef.current.delete(instancePath);
        }
      }
      prototypeMouseChannelsByScopeRef.current.delete(scopeId);
    };
  }, [
    activeEditorId, activePage.prototypeScope, activeRuntimeDocument, activeRuntimeMode,
    activeRuntimeScope, activeRuntimeWorkspace, activeScopeId, componentCanvasDocument,
    componentOwner?.prototypeScope, components, disposePhase3Runtime, visible,
    activeRuntimeAnimations, activeRuntimeStateMachines,
  ]);

  useLayoutEffect(() => {
    if (pageMemory.mode !== 'interact' || typeof document === 'undefined') return;
    let disposed = false;
    let detach: (() => void) | undefined;
    const pendingProgressEvents: PrototypeScrollProgressDetail[] = [];

    // Arm a lightweight capture before starting the dynamic imports. Scroll
    // progress can arrive as soon as Interact Mode is entered, before the lazy
    // bridge's module evaluation and listener registration have completed.
    const queueDocumentProgress = (event: Event) => {
      if (disposed) return;
      const detail = readQueuedPrototypeScrollProgressDetail(
        (event as CustomEvent<unknown>).detail,
      );
      if (detail) pendingProgressEvents.push(detail);
    };
    const queuePreviewProgress = (event: MessageEvent<unknown>) => {
      if (disposed || !event.data || typeof event.data !== 'object') return;
      const message = event.data as { type?: unknown; detail?: unknown };
      if (message.type !== 'folio-scroll-progress' ||
          (event.origin !== 'null' && event.origin !== window.location.origin)) return;
      const sourceIsOwnedFrame = Array.from(document.querySelectorAll('iframe'))
        .some((frame) => frame.contentWindow === event.source);
      if (!sourceIsOwnedFrame) return;
      const detail = readQueuedPrototypeScrollProgressDetail(message.detail);
      if (detail) pendingProgressEvents.push(detail);
    };
    const detachQueueListeners = () => {
      document.removeEventListener('folio-scroll-progress', queueDocumentProgress as EventListener, true);
      if (typeof window !== 'undefined') {
        window.removeEventListener('message', queuePreviewProgress as EventListener, true);
      }
    };

    document.addEventListener('folio-scroll-progress', queueDocumentProgress as EventListener, true);
    if (typeof window !== 'undefined') {
      window.addEventListener('message', queuePreviewProgress as EventListener, true);
    }

    void Promise.all([
      import('../../engines/prototype/prototypeScrollExperienceBridge'),
      import('../../engines/prototype/prototypeInteractionBridge'),
    ]).then(([scrollBridge, interactionBridge]) => {
      if (disposed) return;
      const bufferedProgress = pendingProgressEvents.splice(0);
      detachQueueListeners();
      const overlayHandlers = interactionBridge.createPrototypeOverlayVisibilityHandlers(updateTransientNodeOverridesByScope);
      detach = scrollBridge.attachPrototypeScrollExperienceBridge({
        pageScopeId,
        activePageScope: activePage.prototypeScope,
        components,
        pageDocument,
        pageAmbientOverrides,
        getPageState: (scopeId, scope) => currentStateForScope(scopeId, scope, pageMemory),
        componentInstanceStateByPageScopeRef,
        setComponentInstanceOverridesByPageScope: updateTransientNodeOverridesByScope,
        loadRuntime: loadPrototypeScopeEventRuntime,
        runScopeTransition,
        initialProgressEvents: bufferedProgress,
        onDebug: import.meta.env.MODE === 'test' ? recordPrototypeBridgeDebug : undefined,
        ...overlayHandlers,
        onPrototypeAction,
      });
    }).catch(() => {
      detachQueueListeners();
      // The optional scroll bridge stays inert if its lazy module cannot load.
    });
    return () => {
      disposed = true;
      detachQueueListeners();
      detach?.();
    };
  }, [
    activePage.prototypeScope, components, currentStateForScope,
    onPrototypeAction, pageAmbientOverrides, pageDocument, pageMemory, pageMemory.mode,
    pageScopeId, runScopeTransition, updateTransientNodeOverridesByScope,
  ]);

  useEffect(() => () => {
    for (const [scopeId, runtime] of phase3RuntimeByScopeRef.current) {
      runtime.dispose();
      phase3RuntimeByScopeRef.current.delete(scopeId);
    }
    prototypeMouseChannelsByScopeRef.current.clear();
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
      prototypeCanvasPreviewStateId: pageEditingPreviewStateId,
      componentPrototypeCanvasVisible,
      componentPrototypeCanvasPreviewStateId: componentEditingPreviewStateId,
      onToggleComponentPrototypeCanvas: toggleComponentPrototypeCanvas,
      componentNodeOverrides,
      componentPrototypeMode: componentMemory.mode,
      componentEditingStateLabel,
      onComponentPrototypeModeChange: setComponentMode,
      onResetComponentPrototypePreview: resetComponentPreview,
      onComponentCanvasFocus: clearComponentAutoReveal,
      onComponentPrototypeEvent,
    },
  };
}
