import { NumericInput } from './NumericInput';
import { createPortal, lazy, Suspense } from 'preact/compat';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type {
  AssetReference,
  ComponentDefinition,
  DesignTokenCollection,
  FolioDocument,
  PrototypeActiveTargetBinding,
  PrototypeFollowActiveTargetConfig,
  PrototypeScopeAST,
  PrototypeScopeKind,
  PrototypeStateDef,
  PrototypeTransitionEdge,
  PrototypeTrigger,
  PrototypeAction,
  PrototypeScopeMutation,
} from '../../core/document/types';
import {
  createAdjacentPrototypeArtboardState,
  createInitialPrototypeArtboardState,
  doesPrototypeArtboardOverlapSourceCanvas,
  getAvailablePrototypeArtboardDirections,
  getPrototypeArtboardScreenPosition,
} from './prototypeArtboardLayout';
import type { PrototypeArtboardDirection } from './prototypeArtboardLayout';
import { calculatePrototypeStateTreeLayout, getPrototypeStateSubtreeIds, normalizePrototypeScopeV1ToV2 } from '../../core/document/prototypeScopeTree';
import type { PrototypeScopeUiMemory } from './prototypeScopeUiMemory';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import type { PrototypeDockCreateTrigger, PrototypeDockSnapshot } from './PrototypeFloatingStateDock';
import { PrototypeCanvasArtboard } from './PrototypeCanvasArtboard';
import {
  getPrototypeDockSnapshotGeometry,
  getPrototypeDockStateFocusBounds,
  serializePrototypeArtboardSvg,
  limitPrototypeDockSnapshotRecords,
} from './prototypeDockSnapshot';
import './PrototypeCanvasWorkspace.css';

const LazyPrototypeStateGraph = lazy(() => import('./PrototypeStateGraph'));
const LazyPrototypeFloatingStateDock = lazy(() =>
  import('./PrototypeFloatingStateDock').then((module) => ({ default: module.PrototypeFloatingStateDock })),
);
const LazyPrototypeDockSnapshotCapture = lazy(() =>
  import('./PrototypeDockSnapshotCapture').then((module) => ({ default: module.PrototypeDockSnapshotCapture })),
);

interface PrototypeNodeOption {
  id: string;
  name: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  opacity: number;
  supportsFill: boolean;
  overlay?: boolean;
}

interface PrototypeCanvasWorkspaceProps {
  scopeId: string;
  scopeKind: PrototypeScopeKind;
  ownerId: string;
  activePageId: string;
  pages: readonly { id: string; name: string }[];
  document: FolioDocument;
  workspace: 'main' | 'component';
  prototypeMode: 'edit' | 'interact';
  components: readonly ComponentDefinition[];
  assets: readonly AssetReference[];
  designTokens?: DesignTokenCollection;
  scope?: PrototypeScopeAST;
  previewStateId?: string | null;
  selectedNodeIds?: readonly string[];
  onSelectNode?: (nodeId: string) => void;
  sharedViewport: { x: number; y: number; zoom: number };
  onSharedViewportChange: (viewport: { x: number; y: number; zoom: number }) => void;
  uiMemory: PrototypeScopeUiMemory;
  onUiMemoryChange: (patch: Partial<PrototypeScopeUiMemory>) => void;
  nodes: readonly PrototypeNodeOption[];
  commandClient: MainCanvasCommandClient;
  onClose: () => void;
  onOpenCustomLogic?: (transitionId: string, patch?: import('../../core/document/types').PrototypeCustomLogicPatch) => void;
}


const prototypeDockReferenceRevisionIds = new WeakMap<object, number>();
let nextPrototypeDockReferenceRevisionId = 1;

function getReferenceRevision(value: unknown): string {
  if ((typeof value === 'object' && value !== null) || typeof value === 'function') {
    const reference = value as object;
    let id = prototypeDockReferenceRevisionIds.get(reference);
    if (!id) {
      id = nextPrototypeDockReferenceRevisionId++;
      prototypeDockReferenceRevisionIds.set(reference, id);
    }
    return 'r' + id;
  }
  return typeof value + ':' + String(value);
}

/** Reference-based cache identity avoids serializing a full project on each editor render. */
function createPrototypeDockSnapshotCacheKey(
  scopeId: string,
  stateId: string,
  revision: unknown,
  viewportHeight: number,
): string {
  const revisionKey = Array.isArray(revision)
    ? revision.map(getReferenceRevision).join('.')
    : getReferenceRevision(revision);
  const safeViewportHeight = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 720;
  return scopeId + ':' + stateId + ':' + revisionKey + ':' + Math.round(safeViewportHeight);
}

function createId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ? `state-${uuid}` : `state-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Lazy-mounted Prototype Canvas editor for a single isolated scope.
 * The component deliberately owns no animation loop, observer, or external store
 * subscription. Unmounting this component is the render gate.
 */
export function PrototypeCanvasWorkspace({
  scopeId,
  scopeKind,
  ownerId,
  activePageId,
  pages,
  document,
  workspace,
  prototypeMode,
  components,
  assets,
  designTokens,
  scope: sourceScope,
  previewStateId,
  selectedNodeIds = [],
  onSelectNode,
  sharedViewport,
  onSharedViewportChange,
  uiMemory,
  onUiMemoryChange,
  nodes,
  commandClient,
  onOpenCustomLogic,
}: PrototypeCanvasWorkspaceProps) {
  const scope = useMemo(
    () => sourceScope ? normalizePrototypeScopeV1ToV2(sourceScope) : undefined,
    [sourceScope],
  );

  const previewSyncIdentityRef = useRef<{
    scopeId: string;
    previewStateId: string | null | undefined;
    initialStateId: string | undefined;
  } | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [overrideTextDraft, setOverrideTextDraft] = useState('');
  const [overrideFillDraft, setOverrideFillDraft] = useState('');
  const [overrideVisible, setOverrideVisible] = useState(true);
  const [externalUrlDraft, setExternalUrlDraft] = useState('https://example.com');
  const [bindingDraftNodeId, setBindingDraftNodeId] = useState('');
  const [bindingDraftTargetStateId, setBindingDraftTargetStateId] = useState('');
  const [bindingDraftTrigger, setBindingDraftTrigger] = useState<'click' | 'hover' | 'focus'>('click');
  const [showFlowGraph, setShowFlowGraph] = useState(false);
  const [snapshotRecords, setSnapshotRecords] = useState<Record<string, PrototypeDockSnapshot>>({});
  const [snapshotJob, setSnapshotJob] = useState<{ stateId: string; cacheKey: string } | null>(null);
  const autoCreatedScopeRef = useRef<string | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const inspectorRef = useRef<HTMLElement | null>(null);
  const [sourceBoard, setSourceBoard] = useState<{
    left: number; top: number; overlayLeft: number; overlayTop: number;
    sourceLeft: number; sourceTop: number;
    width: number; height: number; viewportWidth: number; viewportHeight: number;
  } | null>(null);
  const [dockPortalTarget, setDockPortalTarget] = useState<HTMLElement | null>(null);
  const [dockLayout, setDockLayout] = useState<{ centerX: number; width: number } | null>(null);
  const dockInteractionDisabled = prototypeMode === 'interact';

  useEffect(() => {
    setRenameDraft('');
  }, [scopeId]);

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const appShell = panel?.closest<HTMLElement>('.app-shell');
    const workspaceWindow = appShell?.querySelector<HTMLElement>(
      `[data-window-id="${workspace === 'main' ? 'main-canvas' : 'component-canvas'}"]`,
    );
    const scrollArea = workspaceWindow?.querySelector<HTMLElement>('.canvas-scroll-area');
    if (!panel || !appShell || !workspaceWindow || !scrollArea) return;
    setDockPortalTarget((previous) => previous === appShell ? previous : appShell);
    let observedDockCards: HTMLElement | null = null;
    const updateSourceBoard = () => {
      const shellRect = appShell.getBoundingClientRect();
      const workspaceRect = workspaceWindow.getBoundingClientRect();
      const nextDockLayout = {
        centerX: workspaceRect.left - shellRect.left + workspaceRect.width / 2,
        width: Math.max(0, Math.min(980, Math.max(420, workspaceRect.width * 0.72), workspaceRect.width - 24)),
      };
      setDockLayout((previous) => previous
        && Math.abs(previous.centerX - nextDockLayout.centerX) < 0.5
        && Math.abs(previous.width - nextDockLayout.width) < 0.5
          ? previous
          : nextDockLayout);
      const scrollRect = scrollArea.getBoundingClientRect();
      const visibleRight = Math.min(scrollRect.right, window.innerWidth);
      const visibleBottom = Math.min(scrollRect.bottom, window.innerHeight);
      const source = scrollArea.querySelector<SVGSVGElement>(
        `.canvas-stage svg.artboard[data-workspace="${workspace}"]`,
      );
      if (!source) return;
      const dockCards = appShell.querySelector<HTMLElement>('.prototype-dock-cards');
      if (dockCards !== observedDockCards) {
        observedDockCards?.removeEventListener('scroll', updateSourceBoard);
        observedDockCards = dockCards;
        observedDockCards?.addEventListener('scroll', updateSourceBoard, { passive: true });
      }
      if (dockCards) {
        const sourceHitRects = Array.from(source.querySelectorAll<SVGGraphicsElement>('[data-node-id]'))
          .filter((node) => getComputedStyle(node).pointerEvents !== 'none')
          .map((node) => node.getBoundingClientRect())
          .filter((rect) => rect.width > 1 && rect.height > 1);
        let hasSourceOverlap = false;
        for (const card of Array.from(dockCards.querySelectorAll<HTMLElement>('.prototype-dock-card-wrap'))) {
          const cardRect = card.getBoundingClientRect();
          const overlapsSourceHit = sourceHitRects.some((nodeRect) =>
            cardRect.left < nodeRect.right && cardRect.right > nodeRect.left
            && cardRect.top < nodeRect.bottom && cardRect.bottom > nodeRect.top,
          );
          card.classList.toggle('is-source-hit-overlap', overlapsSourceHit);
          hasSourceOverlap ||= overlapsSourceHit;
        }
        dockCards.classList.toggle('is-source-overlap', hasSourceOverlap);
      }
      const sourceRect = source.getBoundingClientRect();
      if (sourceRect.width <= 0 || sourceRect.height <= 0) return;
      const next = {
        // The overlay root is portaled to .app-shell. Position its local origin at
        // the visible scroll viewport, but keep every overlay node out of scroll content.
        overlayLeft: scrollRect.left - shellRect.left,
        overlayTop: scrollRect.top - shellRect.top,
        left: sourceRect.right - scrollRect.left + 48,
        top: sourceRect.top - scrollRect.top,
        sourceLeft: sourceRect.left - scrollRect.left,
        sourceTop: sourceRect.top - scrollRect.top,
        width: sourceRect.width,
        height: sourceRect.height,
        viewportWidth: Math.max(0, visibleRight - scrollRect.left),
        viewportHeight: Math.max(0, visibleBottom - scrollRect.top),
      };
      setSourceBoard((previous) => previous &&
        Math.abs(previous.left - next.left) < 0.25 &&
        Math.abs(previous.top - next.top) < 0.25 &&
        Math.abs(previous.overlayLeft - next.overlayLeft) < 0.25 &&
        Math.abs(previous.overlayTop - next.overlayTop) < 0.25 &&
        Math.abs(previous.sourceLeft - next.sourceLeft) < 0.25 &&
        Math.abs(previous.sourceTop - next.sourceTop) < 0.25 &&
        Math.abs(previous.width - next.width) < 0.25 &&
        Math.abs(previous.height - next.height) < 0.25 &&
        previous.viewportWidth === next.viewportWidth &&
        previous.viewportHeight === next.viewportHeight
          ? previous
          : next);
    };
    updateSourceBoard();
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateSourceBoard) : null;
    const source = scrollArea.querySelector<SVGSVGElement>(
      `.canvas-stage svg.artboard[data-workspace="${workspace}"]`,
    );
    if (source) resizeObserver?.observe(source);
    resizeObserver?.observe(scrollArea);
    resizeObserver?.observe(workspaceWindow);
    resizeObserver?.observe(appShell);
    scrollArea.addEventListener('scroll', updateSourceBoard, { passive: true });
    window.addEventListener('resize', updateSourceBoard);
    window.addEventListener('scroll', updateSourceBoard, true);
    const mutationObserver = typeof MutationObserver !== 'undefined' ? new MutationObserver(updateSourceBoard) : null;
    mutationObserver?.observe(scrollArea, {
      childList: true,
      subtree: true,
    });
    const dockMutationObserver = typeof MutationObserver !== 'undefined'
      ? new MutationObserver((records) => {
          const containsDockMutation = records.some((record) => {
            const target = record.target instanceof Element ? record.target : record.target.parentElement;
            if (target?.closest('.prototype-floating-dock')) return true;
            return [...record.addedNodes, ...record.removedNodes].some((node) =>
              node instanceof Element && (
                node.matches('.prototype-floating-dock, .prototype-dock-cards')
                || Boolean(node.querySelector('.prototype-floating-dock, .prototype-dock-cards'))
              ),
            );
          });
          if (containsDockMutation) updateSourceBoard();
        })
      : null;
    dockMutationObserver?.observe(appShell, { childList: true, subtree: true });
    const windowLayoutObserver = workspaceWindow && typeof MutationObserver !== 'undefined'
      ? new MutationObserver(updateSourceBoard)
      : null;
    windowLayoutObserver?.observe(workspaceWindow, { attributes: true, attributeFilter: ['style', 'class'] });
    windowLayoutObserver?.observe(appShell, { attributes: true, attributeFilter: ['style', 'class'] });
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      dockMutationObserver?.disconnect();
      windowLayoutObserver?.disconnect();
      observedDockCards?.removeEventListener('scroll', updateSourceBoard);
      observedDockCards = null;
      scrollArea.removeEventListener('scroll', updateSourceBoard);
      window.removeEventListener('resize', updateSourceBoard);
      window.removeEventListener('scroll', updateSourceBoard, true);
    };
  }, [workspace, sharedViewport.x, sharedViewport.y, sharedViewport.zoom, document.width, document.height, scopeId, dockPortalTarget, uiMemory.dockExpanded]);

  useEffect(() => {
    const previous = previewSyncIdentityRef.current;
    const externalPreviewChanged = previous
      ? previous.scopeId !== scopeId
        || previous.previewStateId !== previewStateId
        || previous.initialStateId !== scope?.initialStateId
      : Boolean(
          previewStateId
          && previewStateId !== scope?.initialStateId
          && scope?.states[previewStateId],
        );
    previewSyncIdentityRef.current = {
      scopeId,
      previewStateId,
      initialStateId: scope?.initialStateId,
    };
    if (!externalPreviewChanged) return;

    // On first mount, a non-initial runtime state is an explicit preview.
    // The initial state is also the runtime's Reset fallback, so it must not
    // overwrite a valid editor-only board selection restored from UI memory.
    const nextStateId = previewStateId && scope?.states[previewStateId]
      ? previewStateId
      : (scope?.initialStateId ?? null);
    onUiMemoryChange({ selectedStateId: nextStateId, selectedEdgeId: null });
  }, [scopeId, scope?.initialStateId, previewStateId, onUiMemoryChange]);

  const stateEntries = useMemo(
    () => Object.values(scope?.states ?? {}).sort((a, b) => a.graphPosition.y - b.graphPosition.y || a.graphPosition.x - b.graphPosition.x || a.name.localeCompare(b.name)),
    [scope?.states],
  );
  const hasValidLocalSelection = Boolean(
    uiMemory.selectedStateId && stateEntries.some((state) => state.id === uiMemory.selectedStateId),
  );
  // A persisted scope can outlive a deleted or migrated initial-state record.
  // Never let a dangling initialStateId suppress the only live artboard renderer.
  const validInitialStateId = stateEntries.find((state) => state.id === scope?.initialStateId)?.id ?? null;
  const activeStateId = hasValidLocalSelection
    ? uiMemory.selectedStateId!
    : (validInitialStateId ?? stateEntries[0]?.id ?? null);
  const activeState = activeStateId ? scope?.states[activeStateId] : undefined;

  const snapshotViewportHeight = Math.max(1, sourceBoard?.viewportHeight ?? 720);
  const snapshotCacheKeys = useMemo(() => new Map(stateEntries.map((state) => [
    state.id,
    createPrototypeDockSnapshotCacheKey(
      scopeId,
      state.id,
      [document, state, components, assets, designTokens],
      snapshotViewportHeight,
    ),
  ] as const)), [scopeId, stateEntries, document, components, assets, designTokens, snapshotViewportHeight]);

  const validSnapshotRecords = useMemo(() => {
    const records: Record<string, PrototypeDockSnapshot> = {};
    for (const state of stateEntries) {
      const record = snapshotRecords[state.id];
      if (record) records[state.id] = record;
    }
    return records;
  }, [snapshotRecords, snapshotCacheKeys, stateEntries]);

  const onSnapshotCaptured = useCallback((
    stateId: string,
    cacheKey: string,
    dataUrl: string | null,
    mode: PrototypeDockSnapshot['mode'],
    artboardDataUrl: string | null = null,
  ) => {
    setSnapshotRecords((current) => {
      const previous = current[stateId];
      if (
        previous?.cacheKey === cacheKey
        && previous.dataUrl === dataUrl
        && previous.artboardDataUrl === artboardDataUrl
        && previous.mode === mode
      ) return current;
      const { [stateId]: _previous, ...withoutPrevious } = current;
      return limitPrototypeDockSnapshotRecords({
        ...withoutPrevious,
        [stateId]: { cacheKey, dataUrl, artboardDataUrl, mode },
      });
    });
    setSnapshotJob((current) => current?.stateId === stateId ? null : current);
  }, []);

  const inspectorRightInset = (() => {
    const shell = panelRef.current?.closest<HTMLElement>('.app-shell');
    const scrollArea = shell?.querySelector<HTMLElement>(
      `[data-window-id="${workspace === 'main' ? 'main-canvas' : 'component-canvas'}"] .canvas-scroll-area`,
    );
    const globalInspector = shell?.querySelector<HTMLElement>('.inspector-panel:not(.is-hidden)');
    const scrollRect = scrollArea?.getBoundingClientRect();
    const inspectorRect = globalInspector?.getBoundingClientRect();
    const inspectorVisible = Boolean(
      shell
      && !shell.classList.contains('inspector-hidden')
      && globalInspector
      && !globalInspector.classList.contains('is-hidden')
      && getComputedStyle(globalInspector).display !== 'none'
      && inspectorRect
      && inspectorRect.width > 0,
    );
    const rightBoundary = Math.min(
      window.innerWidth,
      scrollRect?.right ?? window.innerWidth,
      inspectorVisible ? inspectorRect!.left : window.innerWidth,
    );
    return Math.max(12, window.innerWidth - rightBoundary + 12);
  })();

  const hasSourceBoard = Boolean(sourceBoard);
  const activeSnapshotCacheKey = activeStateId ? snapshotCacheKeys.get(activeStateId) : undefined;
  useEffect(() => {
    if (!hasSourceBoard || showFlowGraph || !activeState || !activeSnapshotCacheKey) return;
    const liveSvg = Array.from(
      panelRef.current?.querySelectorAll<SVGSVGElement>('.prototype-canvas-artboard-svg') ?? [],
    ).find((svg) => svg.closest<HTMLElement>('[data-state-id]')?.dataset.stateId === activeStateId);
    if (!liveSvg) return;

    const geometry = getPrototypeDockSnapshotGeometry({
      width: document.width,
      height: document.height,
      viewportHeight: snapshotViewportHeight,
      focusBounds: getPrototypeDockStateFocusBounds(document, activeState),
    });
    try {
      const dataUrl = serializePrototypeArtboardSvg(liveSvg, {
        width: 88,
        height: 56,
        viewBox: [
          geometry.viewBox.x,
          geometry.viewBox.y,
          geometry.viewBox.width,
          geometry.viewBox.height,
        ].join(' '),
        preserveAspectRatio: 'xMidYMid meet',
      });
      const artboardDataUrl = serializePrototypeArtboardSvg(liveSvg, {
        width: document.width,
        height: document.height,
        viewBox: '0 0 ' + document.width + ' ' + document.height,
        preserveAspectRatio: 'none',
      });
      onSnapshotCaptured(activeStateId, activeSnapshotCacheKey, dataUrl, geometry.mode, artboardDataUrl);
    } catch {
      onSnapshotCaptured(activeStateId, activeSnapshotCacheKey, null, geometry.mode, null);
    }
  }, [
    hasSourceBoard,
    showFlowGraph,
    activeState,
    activeStateId,
    activeSnapshotCacheKey,
    document,
    snapshotViewportHeight,
    onSnapshotCaptured,
  ]);

  useEffect(() => {
    if (snapshotJob || !hasSourceBoard || showFlowGraph) return;
    const nextState = stateEntries.find((state) => {
      if (state.id === activeStateId) return false;
      const cacheKey = snapshotCacheKeys.get(state.id);
      const record = snapshotRecords[state.id];
      return Boolean(cacheKey) && (!record || record.cacheKey !== cacheKey);
    });
    if (!nextState) return;
    const cacheKey = snapshotCacheKeys.get(nextState.id);
    if (!cacheKey) return;
    let cancelled = false;
    const start = () => {
      if (!cancelled) setSnapshotJob({ stateId: nextState.id, cacheKey });
    };
    const idleWindow = window as Window & {
      requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
      cancelIdleCallback?: (handle: number) => void;
    };
    if (idleWindow.requestIdleCallback) {
      const handle = idleWindow.requestIdleCallback(start, { timeout: 1200 });
      return () => {
        cancelled = true;
        idleWindow.cancelIdleCallback?.(handle);
      };
    }
    const handle = window.setTimeout(start, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(handle);
    };
  }, [uiMemory.dockExpanded, snapshotJob, hasSourceBoard, activeStateId, stateEntries, snapshotRecords, snapshotCacheKeys, showFlowGraph]);

  useEffect(() => {
    if (snapshotJob && !stateEntries.some((state) => state.id === snapshotJob.stateId)) {
      setSnapshotJob(null);
    }
  }, [snapshotJob, stateEntries]);


  const sourceSelectedNodeId = selectedNodeIds.find((nodeId) => nodes.some((node) => node.id === nodeId)) ?? null;
  const previousSourceSelectionRef = useRef(sourceSelectedNodeId);
  useEffect(() => {
    if (previousSourceSelectionRef.current === sourceSelectedNodeId) return;
    previousSourceSelectionRef.current = sourceSelectedNodeId;
    if (sourceSelectedNodeId) onUiMemoryChange({ selectedNodeId: sourceSelectedNodeId });
  }, [sourceSelectedNodeId, onUiMemoryChange]);

  // A deliberate choice in the Prototype Inspector must be able to override
  // the Main Canvas selection. New source-canvas selections are synchronized
  // into UI memory above, so they still become the new active layer normally.
  const hasValidLocalNodeSelection = Boolean(
    uiMemory.selectedNodeId && nodes.some((node) => node.id === uiMemory.selectedNodeId),
  );
  const selectedNodeId = hasValidLocalNodeSelection
    ? uiMemory.selectedNodeId!
    : (sourceSelectedNodeId ?? nodes[0]?.id ?? null);
  const selectedNode = nodes.find((node) => node.id === selectedNodeId);
  const selectedEdge = uiMemory.selectedEdgeId ? scope?.transitions[uiMemory.selectedEdgeId] : undefined;
  useEffect(() => {
    setExternalUrlDraft(selectedEdge?.action.type === 'externalUrl' ? selectedEdge.action.url : 'https://example.com');
  }, [selectedEdge?.id, selectedEdge?.action.type === 'externalUrl' ? selectedEdge.action.url : null]);
  const selectedOverride = activeState && selectedNodeId
    ? activeState.propertyOverrides[selectedNodeId] ?? {}
    : {};

  useLayoutEffect(() => {
    setOverrideTextDraft(typeof selectedOverride.text === 'string' ? selectedOverride.text : '');
    setOverrideFillDraft(typeof selectedOverride.fill === 'string' ? selectedOverride.fill : '');
    setOverrideVisible(typeof selectedOverride.visible === 'boolean' ? selectedOverride.visible : true);
  }, [activeStateId, selectedNodeId, scope]);

  const update = useCallback((
    mutation: Parameters<MainCanvasCommandClient['updatePrototypeScope']>[2],
    description: string,
  ) => {
    const result = commandClient.updatePrototypeScope(scopeKind, ownerId, mutation, description);
    if (import.meta.env.MODE === 'test' && typeof window !== 'undefined') {
      const debugWindow = window as Window & {
        __folioPrototypeCommandDebug?: Array<Readonly<Record<string, unknown>>>;
      };
      (debugWindow.__folioPrototypeCommandDebug ??= []).push({
        scopeId,
        scopeKind,
        ownerId,
        mutation,
        description,
        result,
      });
    }
    return result;
  }, [commandClient, ownerId, scopeId, scopeKind]);

  const executePrototypeMutations = useCallback((
    mutations: readonly PrototypeScopeMutation[],
    description: string,
  ) => {
    const projectId = commandClient.getProjectSnapshot?.().metadata.id;
    if (!projectId || mutations.length === 0) return null;
    const transactionId = createId().replace(/^state-/, 'prototype-transaction-');
    const commands = mutations.map((mutation) => commandClient.createEnvelope(
      'prototype.scope.update',
      { kind: 'project', projectId },
      { scopeId, scopeKind, ownerId, mutation },
      description,
      transactionId,
    ));
    return commandClient.executeTransaction(commands);
  }, [commandClient, ownerId, scopeId, scopeKind]);

  useEffect(() => {
    const activeBranchParentId = uiMemory.activeBranchParentId;
    if (activeBranchParentId && !scope?.states[activeBranchParentId]) {
      onUiMemoryChange({ activeBranchParentId: null });
    }
  }, [scope, uiMemory.activeBranchParentId, onUiMemoryChange]);

  const selectState = (stateId: string) => {
    // Selecting a state changes the graph focus, not the inspector visibility.
    // In Flow view, only the midpoint transition control may open an inspector.
    onUiMemoryChange({ selectedStateId: stateId, selectedEdgeId: null, inspectorOpen: false });
  };

  useEffect(() => {
    if (!uiMemory.inspectorOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target.closest(
        '.prototype-artboard-inspector-toggle, .prototype-state-inspector, .prototype-graph-edge-inspector-trigger, .prototype-edge-logic-overlay',
      )) return;
      onUiMemoryChange({ inspectorOpen: false });
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onUiMemoryChange({ inspectorOpen: false });
    };
    window.addEventListener('pointerdown', handlePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [uiMemory.inspectorOpen, onUiMemoryChange]);



  const createAdjacentArtboard = (sourceStateId: string, direction: PrototypeArtboardDirection) => {
    const states = scope?.states ?? {};
    if (!states[sourceStateId]) return;
    const created = createAdjacentPrototypeArtboardState(states, sourceStateId, direction, createId());
    if (!created) return;
    const activeBranchParentId = states[sourceStateId].parentStateId ?? null;
    const result = update({
      type: 'state.create',
      state: { ...created, parentStateId: activeBranchParentId },
    }, 'Add adjacent prototype artboard');
    if (result.status !== 'applied') return;
    onUiMemoryChange({
      selectedStateId: created.id,
      selectedNodeId: null,
      selectedEdgeId: null,
      inspectorOpen: false,
      activeBranchParentId,
    });
  };

  const createDockBranch = (sourceStateId: string, triggerType: PrototypeDockCreateTrigger) => {
    const states = scope?.states ?? {};
    const scrollSectionId = nodes[0]?.id;
    if (!states[sourceStateId] || (triggerType === 'scrollTrigger' && !scrollSectionId)) return;
    const created = createAdjacentPrototypeArtboardState(states, sourceStateId, 'right', createId());
    if (!created) return;
    // Empty states are siblings in the currently projected Dock level.
    // Interactive branches remain children of their transition source.
    const activeBranchParentId = uiMemory.activeBranchParentId
      && states[uiMemory.activeBranchParentId]
      ? uiMemory.activeBranchParentId
      : null;
    const nextState: PrototypeStateDef = {
      ...created,
      layer: 'modifier',
      parentStateId: triggerType === 'empty' ? activeBranchParentId : sourceStateId,
    };

    if (triggerType === 'empty') {
      const result = update({ type: 'state.create', state: nextState }, 'Create prototype child state');
      if (result.status !== 'applied') return;
      onUiMemoryChange({
        selectedStateId: nextState.id,
        selectedEdgeId: null,
        inspectorOpen: false,
        activeBranchParentId,
      });
      return;
    }

    let trigger: PrototypeTrigger;
    if (triggerType === 'hover') trigger = { type: 'hover', reversible: true };
    else if (triggerType === 'focus') trigger = { type: 'focus', reversible: true };
    else if (triggerType === 'scrollTrigger') {
      trigger = { type: 'scrollTrigger', sectionId: scrollSectionId!, start: 0, end: 1 };
    } else trigger = { type: 'click' };

    const edge: PrototypeTransitionEdge = {
      id: createId().replace(/^state-/, 'transition-'),
      sourceStateId,
      targetStateId: nextState.id,
      trigger,
      action: { type: 'setState', targetStateId: nextState.id },
      motion: { easing: 'ease-out', durationMs: 180 },
    };
    const result = executePrototypeMutations([
      { type: 'state.create', state: nextState },
      { type: 'transition.create', edge },
    ], 'Create prototype state and transition');
    if (result?.status !== 'applied') return;
    onUiMemoryChange({
      selectedStateId: nextState.id,
      selectedEdgeId: null,
      inspectorOpen: false,
      activeBranchParentId: sourceStateId,
    });
  };

  const duplicateDockState = (stateId: string) => {
    const original = scope?.states[stateId];
    if (!original) return;
    const duplicate: PrototypeStateDef = {
      ...original,
      id: createId(),
      name: original.name + ' Copy',
      propertyOverrides: JSON.parse(JSON.stringify(original.propertyOverrides)) as PrototypeStateDef['propertyOverrides'],
      addedNodeIds: [...original.addedNodeIds],
      graphPosition: { x: original.graphPosition.x + 440, y: original.graphPosition.y },
    };
    const activeBranchParentId = original.parentStateId ?? null;
    const result = update({ type: 'state.create', state: duplicate }, 'Duplicate prototype dock state');
    if (result.status === 'applied') onUiMemoryChange({
      selectedStateId: duplicate.id,
      selectedEdgeId: null,
      inspectorOpen: false,
      activeBranchParentId,
    });
  };

  const setDockInitialState = (stateId: string) => {
    if (!scope?.states[stateId] || scope.initialStateId === stateId) return;
    update({ type: 'initial.set', stateId }, 'Set prototype initial state');
    onUiMemoryChange({ selectedStateId: stateId, selectedEdgeId: null, inspectorOpen: false });
  };

  const deleteDockState = (stateId: string) => {
    const deletedState = scope?.states[stateId];
    if (!deletedState || stateEntries.length <= 1) return;
    const nextId = scope.initialStateId === stateId
      ? stateEntries.find((state) => state.id !== stateId)?.id ?? null
      : scope.initialStateId ?? stateEntries.find((state) => state.id !== stateId)?.id ?? null;
    const result = update({ type: 'state.delete', stateId }, 'Delete prototype dock state');
    if (result.status !== 'applied') return;
    onUiMemoryChange({
      selectedStateId: nextId,
      selectedEdgeId: null,
      inspectorOpen: false,
      activeBranchParentId: uiMemory.activeBranchParentId === stateId
        ? deletedState.parentStateId ?? null
        : uiMemory.activeBranchParentId,
    });
  };

  const deleteDockBranch = (stateId: string) => {
    if (!scope?.states[stateId] || stateEntries.length <= 1) return;
    const subtreeIds = getPrototypeStateSubtreeIds(scope, stateId);
    if (subtreeIds.length === 0 || subtreeIds.length >= stateEntries.length) return;
    const root = scope.states[stateId];
    const confirmed = window.confirm(
      `Hapus cabang "${root.name}" beserta ${subtreeIds.length - 1} state turunannya? Total ${subtreeIds.length} state akan dihapus.`,
    );
    if (!confirmed) return;
    const result = update({ type: 'state.delete-branch', stateId }, 'Delete prototype state branch');
    if (result.status !== 'applied') return;
    const remaining = stateEntries.filter((state) => !subtreeIds.includes(state.id));
    const selectedStateId = remaining.find((state) => state.id === scope.initialStateId)?.id
      ?? remaining[0]?.id ?? null;
    onUiMemoryChange({
      selectedStateId,
      selectedEdgeId: null,
      inspectorOpen: false,
      activeBranchParentId: uiMemory.activeBranchParentId && subtreeIds.includes(uiMemory.activeBranchParentId)
        ? root.parentStateId ?? null
        : uiMemory.activeBranchParentId,
    });
  };

  const reparentDockState = (stateId: string, parentStateId: string | null) => {
    if (!scope?.states[stateId]) return;
    const result = update({ type: 'state.reparent', stateId, parentStateId }, 'Reparent prototype state');
    if (result.status === 'applied') {
      onUiMemoryChange({
        activeBranchParentId: uiMemory.activeBranchParentId === stateId
          ? parentStateId
          : uiMemory.activeBranchParentId,
      });
    }
  };

  const openDockCustomLogic = (stateId: string) => {
    const edge = Object.values(scope?.transitions ?? {}).find((transition) =>
      transition.action.type === 'setState'
      && transition.action.targetStateId === stateId
      && Boolean(transition.customLogicPatch),
    );
    if (edge?.customLogicPatch) onOpenCustomLogic?.(edge.id, edge.customLogicPatch);
  };

  const openDockSettings = (stateId: string) => {
    onUiMemoryChange({ selectedStateId: stateId, selectedEdgeId: null, inspectorOpen: true });
  };

  useEffect(() => {
    if (stateEntries.length > 0) {
      autoCreatedScopeRef.current = null;
      return;
    }
    if (autoCreatedScopeRef.current === scopeId) return;
    autoCreatedScopeRef.current = scopeId;
    const initialState = createInitialPrototypeArtboardState(createId());
    const result = update({ type: 'state.create', state: initialState }, 'Initialize first prototype artboard');
    if (result.status === 'applied') {
      onUiMemoryChange({ selectedStateId: initialState.id, selectedEdgeId: null });
    } else {
      autoCreatedScopeRef.current = null;
    }
  }, [onUiMemoryChange, scopeId, stateEntries.length, update]);

  const renameState = () => {
    if (!activeState || !renameDraft.trim()) return;
    update({ type: 'state.rename', stateId: activeState.id, name: renameDraft.trim() }, 'Rename prototype state');
    setRenameDraft('');
    onUiMemoryChange({ inspectorOpen: false });
  };

  const deleteState = () => {
    if (!activeState || stateEntries.length <= 1) return;
    const nextId = scope?.initialStateId === activeState.id
      ? stateEntries.find((state) => state.id !== activeState.id)?.id ?? null
      : scope?.initialStateId ?? stateEntries.find((state) => state.id !== activeState.id)?.id ?? null;
    update({ type: 'state.delete', stateId: activeState.id }, 'Delete prototype state');
    onUiMemoryChange({ selectedStateId: nextId, selectedEdgeId: null, inspectorOpen: false });
  };

  const saveTextOverride = () => {
    if (!activeState || !selectedNodeId) return;
    update({
      type: 'override.upsert',
      stateId: activeState.id,
      nodeId: selectedNodeId,
      properties: { text: overrideTextDraft },
    }, 'Update prototype text override');
  };

  const saveFillOverride = () => {
    if (!activeState || !selectedNodeId || !overrideFillDraft.trim()) return;
    update({
      type: 'override.upsert',
      stateId: activeState.id,
      nodeId: selectedNodeId,
      properties: { fill: overrideFillDraft.trim() },
    }, 'Update prototype fill override');
  };

  const saveNumericOverride = (property: 'x' | 'y' | 'width' | 'height' | 'rotation' | 'opacity', value: number) => {
    if (!activeState || !selectedNodeId || !Number.isFinite(value)) return;
    const bounded = property === 'width' || property === 'height'
      ? Math.max(0, Math.min(100000, value))
      : property === 'opacity'
        ? Math.max(0, Math.min(1, value))
        : Math.max(-100000, Math.min(100000, value));
    update({
      type: 'override.upsert',
      stateId: activeState.id,
      nodeId: selectedNodeId,
      properties: { [property]: bounded },
    }, `Update prototype ${property} override`);
  };

  const saveVisibleOverride = (visible: boolean) => {
    setOverrideVisible(visible);
    if (!activeState || !selectedNodeId) return;
    update({
      type: 'override.upsert',
      stateId: activeState.id,
      nodeId: selectedNodeId,
      properties: { visible },
    }, 'Update prototype visibility override');
  };

  const resetOverride = () => {
    if (!activeState || !selectedNodeId || !Object.prototype.hasOwnProperty.call(activeState.propertyOverrides, selectedNodeId)) return;
    update({ type: 'override.reset', stateId: activeState.id, nodeId: selectedNodeId }, 'Reset prototype override');
    setOverrideTextDraft('');
    setOverrideFillDraft('');
    setOverrideVisible(true);
    onUiMemoryChange({ inspectorOpen: false });
  };

  const setInitialState = () => {
    if (!activeState || scope?.initialStateId === activeState.id) return;
    update({ type: 'initial.set', stateId: activeState.id }, 'Set prototype initial state');
    onUiMemoryChange({ inspectorOpen: false });
  };

  const setActiveTarget = (nodeId: string) => {
    if (!activeState) return;
    update({
      type: 'state.active-target.set',
      stateId: activeState.id,
      nodeId: nodeId || null,
    }, 'Set active target for prototype state');
  };

  const saveFollowConfig = (config: PrototypeFollowActiveTargetConfig | null) => {
    update({ type: 'scope.follow-active-target.set', config }, 'Update Follow Active Target');
  };

  const patchFollowConfig = (patch: Partial<PrototypeFollowActiveTargetConfig>) => {
    const current = scope?.followActiveTarget;
    saveFollowConfig({
      ...current,
      ...patch,
      motion: current?.motion ?? { easing: 'ease-out', durationMs: 180 },
    });
  };

  const setFollowEnabled = (enabled: boolean) => {
    if (!enabled) {
      saveFollowConfig(null);
      return;
    }
    saveFollowConfig(scope?.followActiveTarget ?? {
      indicatorNodeId: selectedNodeId ?? undefined,
      motion: { easing: 'ease-out', durationMs: 180 },
    });
  };

  const applyFollowPreset = (
    preset: 'pill' | 'underline' | 'side-rail' | 'fixed-notch',
  ) => {
    const current = scope?.followActiveTarget;
    const base = current ?? { motion: { easing: 'ease-out', durationMs: 180 } };
    const presets: Record<typeof preset, Partial<PrototypeFollowActiveTargetConfig>> = {
      pill: {
        followAxis: 'xy', widthMode: 'match', heightMode: 'match',
        anchorX: 'center', anchorY: 'center', matchBorderRadius: true,
      },
      underline: {
        followAxis: 'x', widthMode: 'match', heightMode: 'fixed',
        anchorY: 'end', matchBorderRadius: false,
      },
      'side-rail': {
        followAxis: 'y', widthMode: 'fixed', heightMode: 'match',
        anchorX: 'start', matchBorderRadius: false,
      },
      'fixed-notch': {
        followAxis: 'x', widthMode: 'fixed', heightMode: 'fixed',
        anchorX: 'center', matchBorderRadius: false,
      },
    };
    saveFollowConfig({ ...base, ...presets[preset], motion: base.motion });
  };

  const saveActiveTargetBindings = (bindings: PrototypeActiveTargetBinding[]) => {
    update({
      type: 'scope.active-target-bindings.set',
      bindings: bindings.length > 0 ? bindings : null,
    }, 'Update Active Target Item Bindings');
  };

  const updateActiveTargetBinding = (
    index: number,
    patch: Partial<PrototypeActiveTargetBinding>,
  ) => {
    const bindings = [...(scope?.activeTargetBindings ?? [])];
    if (!bindings[index]) return;
    bindings[index] = { ...bindings[index], ...patch };
    saveActiveTargetBindings(bindings);
  };

  const addActiveTargetBinding = () => {
    const itemNodeId = bindingDraftNodeId || selectedNodeId || nodes[0]?.id;
    const targetStateId = bindingDraftTargetStateId ||
      stateEntries.find((state) => state.id !== scope?.initialStateId)?.id ||
      scope?.initialStateId;
    if (!itemNodeId || !targetStateId || !nodes.some((node) => node.id === itemNodeId) ||
        !scope?.states[targetStateId]) return;
    const next = (scope.activeTargetBindings ?? []).filter((binding) =>
      !(binding.itemNodeId === itemNodeId && (binding.trigger ?? 'click') === bindingDraftTrigger),
    );
    next.push({
      itemNodeId,
      targetStateId,
      trigger: bindingDraftTrigger,
    });
    saveActiveTargetBindings(next);
  };

  const createTransition = (sourceStateId: string, targetStateId: string, sourceNodeId?: string) => {
    if (!scope || !scope.states[sourceStateId] || !scope.states[targetStateId]) return;
    const edge: PrototypeTransitionEdge = {
      id: createId().replace(/^state-/, 'transition-'),
      sourceStateId,
      ...(sourceNodeId ? { sourceNodeId } : {}),
      targetStateId,
      trigger: { type: 'click' },
      action: { type: 'setState', targetStateId },
      motion: { easing: 'ease-out', durationMs: 180 },
    };
    const result = update({ type: 'transition.create', edge }, 'Create prototype transition');
    if (result.status === 'applied') onUiMemoryChange({ selectedEdgeId: edge.id, inspectorOpen: false });
  };

  const updateSelectedEdge = (patch: Partial<Pick<PrototypeTransitionEdge, 'trigger' | 'action' | 'motion' | 'sourceNodeId' | 'sourceStateId' | 'targetStateId'>>) => {
    if (!selectedEdge) return;
    update({ type: 'transition.update', transitionId: selectedEdge.id, patch }, 'Update prototype transition');
  };

  const setSelectedEdgeTrigger = (triggerType: string) => {
    if (!selectedEdge) return;
    let trigger: PrototypeTrigger;
    if (triggerType === 'hover') trigger = { type: 'hover', reversible: true };
    else if (triggerType === 'focus') trigger = { type: 'focus', reversible: true };
    else if (triggerType === 'doubleClick') trigger = { type: 'doubleClick' };
    else if (triggerType === 'pointerDown') trigger = { type: 'pointerDown', reversible: true };
    else if (triggerType === 'scrollTrigger') {
      const sectionId = selectedEdge.sourceNodeId ?? nodes[0]?.id;
      if (!sectionId) return;
      trigger = { type: 'scrollTrigger', sectionId, start: 0, end: 1 };
    } else trigger = { type: 'click' };
    updateSelectedEdge({ trigger });
  };

  const updateScrollTrigger = (patch: Partial<Pick<Extract<PrototypeTrigger, { type: 'scrollTrigger' }>, 'sectionId' | 'start' | 'end' | 'targetInstanceId'>>) => {
    if (selectedEdge?.trigger.type !== 'scrollTrigger') return;
    const next = { ...selectedEdge.trigger, ...patch };
    if (!next.sectionId || next.start < 0 || next.end > 1 || next.start > next.end) return;
    updateSelectedEdge({ trigger: next });
  };

  const setScrollStart = (value: number) => {
    if (selectedEdge?.trigger.type !== 'scrollTrigger' || !Number.isFinite(value)) return;
    updateScrollTrigger({ start: Math.max(0, Math.min(value, selectedEdge.trigger.end)) });
  };

  const setScrollEnd = (value: number) => {
    if (selectedEdge?.trigger.type !== 'scrollTrigger' || !Number.isFinite(value)) return;
    updateScrollTrigger({ end: Math.max(selectedEdge.trigger.start, Math.min(1, value)) });
  };

  const setScrollInstanceTarget = (value: string) => {
    if (selectedEdge?.trigger.type !== 'scrollTrigger') return;
    const { targetInstanceId: _oldTarget, ...trigger } = selectedEdge.trigger;
    updateSelectedEdge({
      trigger: value.trim()
        ? { ...trigger, targetInstanceId: value.trim() }
        : trigger,
    });
  };

  const setSelectedEdgeAction = (actionType: string) => {
    if (!selectedEdge) return;
    let action: PrototypeAction;
    if (actionType === 'navigatePage') action = { type: 'navigatePage', targetPageId: pages[0]?.id ?? activePageId };
    else if (actionType === 'openOverlay') {
      const overlay = nodes.find((node) => node.overlay);
      if (!overlay) return;
      action = { type: 'openOverlay', overlayNodeId: overlay.id };
    } else if (actionType === 'closeOverlay') action = { type: 'closeOverlay' };
    else if (actionType === 'scrollToSection') {
      const section = nodes[0];
      if (!section) return;
      action = { type: 'scrollToSection', sectionId: section.id, behavior: 'smooth' };
    } else if (actionType === 'externalUrl') action = { type: 'externalUrl', url: 'https://example.com', newTab: true };
    else action = { type: 'setState', targetStateId: selectedEdge.targetStateId ?? scope?.initialStateId ?? '' };
    updateSelectedEdge({ action });
  };

  const setSelectedEdgeActionTarget = (value: string) => {
    if (!selectedEdge) return;
    const action = selectedEdge.action;
    if (action.type === 'setState') updateSelectedEdge({ action: { ...action, targetStateId: value }, targetStateId: value });
    else if (action.type === 'navigatePage') updateSelectedEdge({ action: { ...action, targetPageId: value } });
    else if (action.type === 'openOverlay') updateSelectedEdge({ action: { ...action, overlayNodeId: value } });
    else if (action.type === 'scrollToSection') updateSelectedEdge({ action: { ...action, sectionId: value } });
    else if (action.type === 'externalUrl') updateSelectedEdge({ action: { ...action, url: value } });
  };

  const setExternalUrlNewTab = (newTab: boolean) => {
    const action = selectedEdge?.action;
    if (action?.type !== 'externalUrl') return;
    updateSelectedEdge({ action: { ...action, newTab } });
  };

  const applyExternalUrl = () => {
    try {
      const url = new URL(externalUrlDraft);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        setSelectedEdgeActionTarget(url.toString());
      }
    } catch {
      // Keep the draft until it becomes a valid HTTP(S) URL.
    }
  };

  const attachCustomLogic = () => {
    if (!selectedEdge || selectedEdge.customLogicPatch) return;
    update({
      type: 'transition.custom-logic.attach',
      transitionId: selectedEdge.id,
      customLogicPatch: {
        guardNodeIds: [],
        sideEffectNodeIds: [],
        preservedRawGraph: true,
        nodes: [],
        connections: [],
      },
    }, 'Attach custom transition logic');
  };

  const detachCustomLogic = () => {
    if (!selectedEdge?.customLogicPatch) return;
    update({ type: 'transition.custom-logic.detach', transitionId: selectedEdge.id }, 'Detach custom transition logic');
  };

  const deleteSelectedEdge = () => {
    if (!selectedEdge) return;
    update({ type: 'transition.delete', transitionId: selectedEdge.id }, 'Delete prototype transition');
    onUiMemoryChange({ selectedEdgeId: null, inspectorOpen: false });
  };

  const saveGraphPosition = (state: PrototypeStateDef, position: { x: number; y: number }) => {
    update({
      type: 'graph.position',
      stateId: state.id,
      position,
      coalesceKey: `prototype-graph-position:${scopeId}:${state.id}`,
    }, 'Move prototype state card');
  };

  const updateGraphPosition = (axis: 'x' | 'y', raw: string) => {
    if (!activeState || !/^-?\d{1,6}(?:\.\d{1,3})?$/.test(raw)) return;
    const value = Number(raw);
    if (!Number.isFinite(value) || Math.abs(value) > 100000) return;
    saveGraphPosition(activeState, { ...activeState.graphPosition, [axis]: value });
  };

  return (
    <div
      ref={panelRef}
      class={'prototype-canvas-panel prototype-canvas-overlay' + (dockInteractionDisabled ? ' is-source-interacting' : '') + (uiMemory.inspectorOpen && activeState && !selectedEdge ? ' has-state-inspector' : '')}
      data-testid="prototype-canvas-panel"
      data-scope-id={scopeId}
      aria-label="Prototype Canvas"
      style={sourceBoard ? {
        left: sourceBoard.overlayLeft + 'px',
        top: sourceBoard.overlayTop + 'px',
        right: 'auto',
        bottom: 'auto',
        width: sourceBoard.viewportWidth + 'px',
        height: sourceBoard.viewportHeight + 'px',
      } : undefined}
    >
      <small class="prototype-canvas-scope-identity" aria-hidden="true" style={{ display: 'none' }}>{scopeId}</small>
      {scope && showFlowGraph ? (
        <Suspense fallback={<div class="prototype-canvas-loading" role="status">Loading state graph…</div>}>
          <LazyPrototypeStateGraph
            scope={scope}
            selectedStateId={activeStateId}
            selectedEdgeId={uiMemory.selectedEdgeId}
            viewport={sharedViewport}
            sharedCamera
            onSelectState={selectState}
            onEditState={(stateId) => {
              selectState(stateId);
              setShowFlowGraph(false);
              onUiMemoryChange({ selectedStateId: stateId, selectedEdgeId: null, inspectorOpen: false });
            }}
            onSelectEdge={(edgeId) => onUiMemoryChange({ selectedEdgeId: edgeId, inspectorOpen: true })}
            onViewportChange={onSharedViewportChange}
            onMoveState={(stateId, position) => {
              const state = scope.states[stateId];
              if (state) saveGraphPosition(state, position);
            }}
            onConnect={createTransition}
            onAutoLayout={() => {
              if (!scope) return;
              const positions = calculatePrototypeStateTreeLayout(scope);
              const mutations: PrototypeScopeMutation[] = Object.entries(positions).flatMap(([stateId, position]) => {
                const state = scope.states[stateId];
                return state && (state.graphPosition.x !== position.x || state.graphPosition.y !== position.y)
                  ? [{ type: 'graph.position' as const, stateId, position }]
                  : [];
              });
              if (mutations.length > 0) executePrototypeMutations(mutations, 'Auto-layout prototype state map');
            }}
            onClose={() => {
              setShowFlowGraph(false);
              onUiMemoryChange({ inspectorOpen: false, selectedEdgeId: null });
            }}
          />
        </Suspense>
      ) : (
        <>
          {sourceBoard && scope && stateEntries.length > 0 && stateEntries.map((state) => {
            const isSelected = state.id === activeStateId;
            const boardPosition = getPrototypeArtboardScreenPosition({
              left: sourceBoard.sourceLeft,
              top: sourceBoard.sourceTop,
              width: sourceBoard.width,
              height: sourceBoard.height,
            }, state);
            // The origin artboard mirrors the source Canvas at the same screen
            // position. It is a visual projection, not a second tool surface.
            const overlapsSourceCanvas = doesPrototypeArtboardOverlapSourceCanvas(
              {
                left: sourceBoard.sourceLeft,
                top: sourceBoard.sourceTop,
                width: sourceBoard.width,
                height: sourceBoard.height,
              },
              {
                left: boardPosition.left,
                top: boardPosition.top,
                width: sourceBoard.width,
                height: sourceBoard.height,
              },
            );
            const stateHasCustomLogic = Object.values(scope.transitions).some((edge) =>
              edge.action.type === 'setState'
              && edge.action.targetStateId === state.id
              && Boolean(edge.customLogicPatch),
            );
            const availableDirections = getAvailablePrototypeArtboardDirections(scope.states, state.id);
            const artboardSnapshot = validSnapshotRecords[state.id]?.artboardDataUrl ?? null;
            const renderMode = isSelected ? 'live' : artboardSnapshot ? 'snapshot' : 'snapshot-pending';
            return (
              <article
                key={state.id}
                class={'prototype-canvas-artboard ' + (isSelected ? 'prototype-dock-active-artboard is-selected ' : '') + (
                  state.id === scope.initialStateId
                    ? 'is-initial-state'
                    : state.layer === 'modifier' ? 'is-reversible-state' : 'is-base-state'
                ) + (stateHasCustomLogic ? ' has-custom-logic' : '') + (overlapsSourceCanvas ? ' is-source-overlap' : '')}
                data-testid={'prototype-artboard-board-' + state.id}
                data-state-id={state.id}
                data-source-overlap={overlapsSourceCanvas ? 'true' : 'false'}
                data-state-layer={state.layer}
                data-render-mode={renderMode}
                data-parent-width={document.width}
                data-parent-height={document.height}
                style={{
                  left: boardPosition.left + 'px',
                  top: boardPosition.top + 'px',
                  width: sourceBoard.width + 'px',
                  height: sourceBoard.height + 'px',
                }}
              >
                <div class="prototype-artboard-titlebar">
                  <button
                    type="button"
                    class="prototype-artboard-title"
                    data-testid={'prototype-artboard-title-' + state.id}
                    aria-pressed={isSelected}
                    onClick={() => selectState(state.id)}
                  >
                    <strong>{state.name}</strong>
                    <em>{state.id === scope.initialStateId ? 'INITIAL' : state.layer.toUpperCase()}</em>
                  </button>
                  <button
                    type="button"
                    class="prototype-artboard-inspector-toggle"
                    data-testid={'prototype-artboard-inspector-toggle-' + state.id}
                    aria-label={'Open ' + state.name + ' settings'}
                    title={'Open ' + state.name + ' settings'}
                    onClick={() => openDockSettings(state.id)}
                  >▾</button>
                </div>
                <div
                  class="prototype-artboard-surface"
                  data-testid={'prototype-artboard-surface-' + state.id}
                  style={{
                    width: sourceBoard.width + 'px',
                    height: sourceBoard.height + 'px',
                    pointerEvents: overlapsSourceCanvas ? 'none' : 'auto',
                  }}
                >
                  {isSelected ? (
                    <PrototypeCanvasArtboard
                      scopeId={scopeId}
                      document={document}
                      state={state}
                      components={components}
                      assets={assets}
                      designTokens={designTokens}
                      onSelectNode={(nodeId) => {
                        onUiMemoryChange({
                          selectedStateId: state.id,
                          selectedNodeId: nodeId,
                          selectedEdgeId: null,
                          inspectorOpen: false,
                        });
                        onSelectNode?.(nodeId);
                      }}
                      onMoveNode={(nodeId, position) => {
                        update({
                          type: 'override.upsert',
                          stateId: state.id,
                          nodeId,
                          properties: position,
                        }, 'Move layer on prototype artboard');
                        onUiMemoryChange({
                          selectedStateId: state.id,
                          selectedNodeId: nodeId,
                          selectedEdgeId: null,
                          inspectorOpen: false,
                        });
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      class="prototype-artboard-snapshot-trigger"
                      data-testid={'prototype-artboard-snapshot-' + state.id}
                      aria-label={'Select ' + state.name + ' snapshot'}
                      style={{ pointerEvents: overlapsSourceCanvas ? 'none' : 'auto' }}
                      onClick={() => selectState(state.id)}
                    >
                      {artboardSnapshot ? (
                        <img
                          class="prototype-artboard-snapshot"
                          data-testid={'prototype-artboard-snapshot-image-' + state.id}
                          src={artboardSnapshot}
                          alt=""
                          draggable={false}
                        />
                      ) : (
                        <span class="prototype-artboard-snapshot-placeholder" role="img" aria-label="Snapshot is being prepared" />
                      )}
                    </button>
                  )}
                </div>
                <div class="prototype-artboard-edge-controls" aria-label={'Add a state next to ' + state.name}>
                  {availableDirections.map((direction) => (
                    <button
                      key={direction}
                      type="button"
                      class={'prototype-artboard-add prototype-artboard-add-' + direction}
                      data-testid={'prototype-artboard-add-' + direction + '-' + state.id}
                      data-direction={direction}
                      aria-label={'Add artboard ' + direction + ' of ' + state.name}
                      title={'Add artboard ' + direction}
                      onClick={() => createAdjacentArtboard(state.id, direction)}
                    >+</button>
                  ))}
                </div>
              </article>
            );
          })}
          {!sourceBoard && (
            <div class="prototype-canvas-empty" role="status">
              <strong>Preparing Prototype Canvas…</strong>
              <p>The selected state will appear at the active Main or Component Canvas dimensions.</p>
            </div>
          )}
        </>
      )}

      {scope && sourceBoard && dockPortalTarget && (
        <Suspense fallback={<div class="prototype-canvas-loading" role="status">Loading State Dock…</div>}>
          <LazyPrototypeFloatingStateDock
            scopeId={scopeId}
            scope={scope}
            states={stateEntries}
            selectedStateId={activeStateId}
            snapshots={validSnapshotRecords}
            parentWidth={document.width}
            parentHeight={document.height}
            expanded={uiMemory.dockExpanded}
            activeBranchParentId={uiMemory.activeBranchParentId}
            onExpandedChange={(dockExpanded) => {
              if (!dockExpanded) {
                setShowFlowGraph(false);
                // A lazy snapshot module may still be loading. Clear its pending job
                // so expanding the dock can schedule the snapshot again.
                setSnapshotJob(null);
                onUiMemoryChange({ dockExpanded: false, selectedEdgeId: null, inspectorOpen: false });
                return;
              }
              onUiMemoryChange({ dockExpanded: true });
            }}
            onPathChange={(activeBranchParentId) => onUiMemoryChange({ activeBranchParentId })}
            onSelectState={selectState}
            onCreateBranch={createDockBranch}
            onDuplicateState={duplicateDockState}
            onSetInitialState={setDockInitialState}
            onDeleteState={deleteDockState}
            onDeleteBranch={deleteDockBranch}
            onReparentState={reparentDockState}
            onOpenSettings={openDockSettings}
            onOpenCustomLogic={openDockCustomLogic}
            onOpenGraph={() => {
              if (showFlowGraph) {
                setShowFlowGraph(false);
                onUiMemoryChange({ inspectorOpen: false, selectedEdgeId: null });
                return;
              }
              setSnapshotJob(null);
              setShowFlowGraph(true);
              onUiMemoryChange({ inspectorOpen: false, selectedEdgeId: null });
            }}
            flowGraphOpen={showFlowGraph}
            portalTarget={dockPortalTarget}
            layout={dockLayout}
            interactionDisabled={dockInteractionDisabled}
          />
        </Suspense>
      )}

      {snapshotJob && scope && !showFlowGraph && (() => {
        const snapshotState = stateEntries.find((state) => state.id === snapshotJob.stateId);
        if (!snapshotState) return null;
        return (
          <Suspense fallback={null}>
            <LazyPrototypeDockSnapshotCapture
              scopeId={scopeId}
              document={document}
              state={snapshotState}
              components={components}
              assets={assets}
              designTokens={designTokens}
              viewportHeight={snapshotViewportHeight}
              cacheKey={snapshotJob.cacheKey}
              onCaptured={onSnapshotCaptured}
            />
          </Suspense>
        );
      })()}

            {uiMemory.inspectorOpen && activeState && !selectedEdge && dockPortalTarget && createPortal(
        <section
          ref={inspectorRef}
          class="prototype-state-inspector prototype-floating-inspector"
          data-testid="prototype-state-inspector"
          style={{
            top: ((sourceBoard?.overlayTop ?? 0) + 48) + 'px',
            right: inspectorRightInset + 'px',
            zIndex: 319,
            maxHeight: Math.max(120, (sourceBoard?.viewportHeight ?? window.innerHeight) - 168) + 'px',
          }}
        >
          <div class="prototype-state-title-row">
            <div>
              <span class="prototype-canvas-eyebrow">SELECTED STATE</span>
              <h3>{activeState.name}</h3>
            </div>
            <div class="prototype-inspector-actions">
              <button type="button" disabled={scope?.initialStateId === activeState.id} onClick={setInitialState}>Set Initial</button>
              <button type="button" aria-label="Close state inspector" data-testid="prototype-state-inspector-close" onClick={() => onUiMemoryChange({ inspectorOpen: false })}>×</button>
            </div>
          </div>

          <label class="prototype-field">
            <span>Active target item</span>
            <select
              data-testid="prototype-active-target-node"
              value={activeState.activeTargetNodeId ?? ''}
              onChange={(event) => setActiveTarget(event.currentTarget.value)}
            >
              <option value="">No active target</option>
              {nodes.map((node) => <option key={node.id} value={node.id}>{node.name || node.id} · {node.type}</option>)}
            </select>
          </label>

          <div class="prototype-canvas-section-label">FOLLOW ACTIVE TARGET</div>
          <label class="prototype-check-field">
            <input
              data-testid="prototype-follow-enabled"
              type="checkbox"
              checked={Boolean(scope?.followActiveTarget)}
              onChange={(event) => setFollowEnabled(event.currentTarget.checked)}
            />
            <span>Enable visual follower (off = pill-less)</span>
          </label>
          {scope?.followActiveTarget && (
            <>
              <div class="prototype-fields-grid">
                <label class="prototype-field">
                  <span>Indicator node</span>
                  <select
                    data-testid="prototype-follow-indicator"
                    value={scope.followActiveTarget.indicatorNodeId ?? ''}
                    onChange={(event) => patchFollowConfig({ indicatorNodeId: event.currentTarget.value || undefined })}
                  >
                    <option value="">None (pill-less)</option>
                    {nodes.map((node) => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
                  </select>
                </label>
                <label class="prototype-field">
                  <span>Fallback target</span>
                  <select
                    data-testid="prototype-follow-fallback"
                    value={scope.followActiveTarget.fallbackTargetNodeId ?? ''}
                    onChange={(event) => patchFollowConfig({ fallbackTargetNodeId: event.currentTarget.value || undefined })}
                  >
                    <option value="">Use initial state's target</option>
                    {nodes.map((node) => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
                  </select>
                </label>
              </div>
              <div class="prototype-fields-grid">
                <label class="prototype-field">
                  <span>Follow axis</span>
                  <select
                    data-testid="prototype-follow-axis"
                    value={scope.followActiveTarget.followAxis ?? 'xy'}
                    onChange={(event) => patchFollowConfig({ followAxis: event.currentTarget.value as PrototypeFollowActiveTargetConfig['followAxis'] })}
                  >
                    <option value="xy">XY</option><option value="x">X Only</option><option value="y">Y Only</option>
                  </select>
                </label>
                <label class="prototype-field">
                  <span>Anchor X</span>
                  <select value={scope.followActiveTarget.anchorX ?? 'center'} onChange={(event) => patchFollowConfig({ anchorX: event.currentTarget.value as PrototypeFollowActiveTargetConfig['anchorX'] })}>
                    <option value="start">Start</option><option value="center">Center</option><option value="end">End</option>
                  </select>
                </label>
                <label class="prototype-field">
                  <span>Anchor Y</span>
                  <select value={scope.followActiveTarget.anchorY ?? 'center'} onChange={(event) => patchFollowConfig({ anchorY: event.currentTarget.value as PrototypeFollowActiveTargetConfig['anchorY'] })}>
                    <option value="start">Start</option><option value="center">Center</option><option value="end">End</option>
                  </select>
                </label>
              </div>
              <div class="prototype-fields-grid">
                <label class="prototype-field">
                  <span>Width</span>
                  <select value={scope.followActiveTarget.widthMode ?? 'match'} onChange={(event) => patchFollowConfig({ widthMode: event.currentTarget.value as PrototypeFollowActiveTargetConfig['widthMode'] })}>
                    <option value="match">Match</option><option value="fixed">Fixed</option>
                  </select>
                </label>
                {scope.followActiveTarget.widthMode === 'fixed' && (
                  <label class="prototype-field">
                    <span>Fixed width (optional)</span>
                    <NumericInput min="0.1" max="100000" value={scope.followActiveTarget.fixedWidth ?? ''} onChange={(event) => patchFollowConfig({ fixedWidth: event.currentTarget.value === '' ? undefined : Number(event.currentTarget.value) })} />
                  </label>
                )}
                <label class="prototype-field">
                  <span>Height</span>
                  <select value={scope.followActiveTarget.heightMode ?? 'match'} onChange={(event) => patchFollowConfig({ heightMode: event.currentTarget.value as PrototypeFollowActiveTargetConfig['heightMode'] })}>
                    <option value="match">Match</option><option value="fixed">Fixed</option>
                  </select>
                </label>
                {scope.followActiveTarget.heightMode === 'fixed' && (
                  <label class="prototype-field">
                    <span>Fixed height (optional)</span>
                    <NumericInput min="0.1" max="100000" value={scope.followActiveTarget.fixedHeight ?? ''} onChange={(event) => patchFollowConfig({ fixedHeight: event.currentTarget.value === '' ? undefined : Number(event.currentTarget.value) })} />
                  </label>
                )}
                <label class="prototype-field">
                  <span>Offset X</span>
                  <NumericInput data-testid="prototype-follow-offset-x" value={scope.followActiveTarget.offsetX ?? 0} onChange={(event) => patchFollowConfig({ offsetX: Number(event.currentTarget.value) })} />
                </label>
                <label class="prototype-field">
                  <span>Offset Y</span>
                  <NumericInput data-testid="prototype-follow-offset-y" value={scope.followActiveTarget.offsetY ?? 0} onChange={(event) => patchFollowConfig({ offsetY: Number(event.currentTarget.value) })} />
                </label>
              </div>
              <label class="prototype-check-field">
                <input type="checkbox" checked={scope.followActiveTarget.matchBorderRadius ?? false} onChange={(event) => patchFollowConfig({ matchBorderRadius: event.currentTarget.checked })} />
                <span>Match target corner radius</span>
              </label>
              <div class="prototype-canvas-section-label">QUICK PRESETS</div>
              <div class="prototype-fields-grid">
                <button type="button" onClick={() => applyFollowPreset('pill')}>Pill (Match)</button>
                <button type="button" data-testid="prototype-follow-preset-underline" onClick={() => applyFollowPreset('underline')}>Underline</button>
                <button type="button" onClick={() => applyFollowPreset('side-rail')}>Side Rail</button>
                <button type="button" onClick={() => applyFollowPreset('fixed-notch')}>Fixed Notch / Dot</button>
              </div>
            </>
          )}

          <div class="prototype-canvas-section-label">ACTIVE TARGET GROUP BINDINGS</div>
          {(scope?.activeTargetBindings ?? []).map((binding, index) => (
            <div class="prototype-fields-grid" key={binding.itemNodeId + ':' + (binding.trigger ?? 'click') + ':' + index} data-testid="prototype-active-binding-row">
              <label class="prototype-field">
                <span>Item</span>
                <select value={binding.itemNodeId} onChange={(event) => updateActiveTargetBinding(index, { itemNodeId: event.currentTarget.value })}>
                  {nodes.map((node) => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
                </select>
              </label>
              <label class="prototype-field">
                <span>Target state</span>
                <select value={binding.targetStateId} onChange={(event) => updateActiveTargetBinding(index, { targetStateId: event.currentTarget.value })}>
                  {stateEntries.map((state) => <option key={state.id} value={state.id}>{state.name}</option>)}
                </select>
              </label>
              <label class="prototype-field">
                <span>Trigger</span>
                <select value={binding.trigger ?? 'click'} onChange={(event) => updateActiveTargetBinding(index, { trigger: event.currentTarget.value as 'click' | 'hover' | 'focus' })}>
                  <option value="click">Click</option><option value="hover">Hover</option><option value="focus">Focus</option>
                </select>
              </label>
              <button type="button" aria-label="Remove active target binding" onClick={() => saveActiveTargetBindings((scope?.activeTargetBindings ?? []).filter((_, itemIndex) => itemIndex !== index))}>Remove</button>
            </div>
          ))}
          <div class="prototype-fields-grid">
            <label class="prototype-field">
              <span>New item</span>
              <select data-testid="prototype-active-binding-item" value={bindingDraftNodeId || selectedNodeId || nodes[0]?.id || ''} onChange={(event) => setBindingDraftNodeId(event.currentTarget.value)}>
                {nodes.map((node) => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
              </select>
            </label>
            <label class="prototype-field">
              <span>Target state</span>
              <select data-testid="prototype-active-binding-state" value={bindingDraftTargetStateId || stateEntries.find((state) => state.id !== scope?.initialStateId)?.id || scope?.initialStateId || ''} onChange={(event) => setBindingDraftTargetStateId(event.currentTarget.value)}>
                {stateEntries.map((state) => <option key={state.id} value={state.id}>{state.name}</option>)}
              </select>
            </label>
            <label class="prototype-field">
              <span>Trigger</span>
              <select data-testid="prototype-active-binding-trigger" value={bindingDraftTrigger} onChange={(event) => setBindingDraftTrigger(event.currentTarget.value as 'click' | 'hover' | 'focus')}>
                <option value="click">Click</option><option value="hover">Hover</option><option value="focus">Focus</option>
              </select>
            </label>
            <button type="button" data-testid="prototype-active-binding-add" disabled={nodes.length === 0 || stateEntries.length === 0} onClick={addActiveTargetBinding}>Add binding</button>
          </div>

          <label class="prototype-field">
            <span>Rename state</span>
            <div class="prototype-inline-field">
              <input value={renameDraft} placeholder={activeState.name} onInput={(event) => setRenameDraft(event.currentTarget.value)} />
              <button type="button" disabled={!renameDraft.trim() || renameDraft.trim() === activeState.name} onClick={renameState}>Save</button>
            </div>
          </label>

          <div class="prototype-fields-grid">
            <label class="prototype-field">
              <span>Card X</span>
              <NumericInput value={activeState.graphPosition.x} onChange={(event) => updateGraphPosition('x', event.currentTarget.value)} />
            </label>
            <label class="prototype-field">
              <span>Card Y</span>
              <NumericInput value={activeState.graphPosition.y} onChange={(event) => updateGraphPosition('y', event.currentTarget.value)} />
            </label>
          </div>

          <div class="prototype-canvas-section-label">DELTA OVERRIDES</div>
          {selectedNode && (
            <>
              <label class="prototype-field">
                <span>Master layer</span>
                <select
                  data-testid="prototype-delta-override-node"
                  value={selectedNodeId ?? ''}
                  onChange={(event) => onUiMemoryChange({ selectedNodeId: event.currentTarget.value })}
                >
                  {nodes.map((node) => <option key={node.id} value={node.id}>{node.name} · {node.type}</option>)}
                </select>
              </label>
              <label class="prototype-check-field">
                <input
                  data-testid="prototype-override-visible"
                  type="checkbox"
                  checked={overrideVisible}
                  onInput={(event) => saveVisibleOverride(event.currentTarget.checked)}
                />
                <span>Visible in this state</span>
              </label>
              <div class="prototype-canvas-section-label">POSITION & SIZE</div>
              <div class="prototype-fields-grid" data-testid="prototype-artboard-geometry">
                {(['x', 'y', 'width', 'height'] as const).map((property) => (
                  <label class="prototype-field" key={property}>
                    <span>{property.toUpperCase()}</span>
                    <NumericInput
                      value={typeof selectedOverride[property] === 'number'
                        ? selectedOverride[property] as number
                        : selectedNode[property]}
                      onChange={(event) => saveNumericOverride(property, Number(event.currentTarget.value))}
                    />
                  </label>
                ))}
              </div>
              <div class="prototype-canvas-section-label">TRANSFORM & APPEARANCE</div>
              <div class="prototype-fields-grid" data-testid="prototype-artboard-visual-properties">
                <label class="prototype-field">
                  <span>Rotation (°)</span>
                  <NumericInput
                    data-testid="prototype-override-rotation"
                    step="1"
                    value={typeof selectedOverride.rotation === 'number' ? selectedOverride.rotation : selectedNode.rotation}
                    onChange={(event) => saveNumericOverride('rotation', Number(event.currentTarget.value))}
                  />
                </label>
                <label class="prototype-field">
                  <span>Opacity (0–1)</span>
                  <NumericInput
                    data-testid="prototype-override-opacity"
                    min="0"
                    max="1"
                    step="0.05"
                    value={typeof selectedOverride.opacity === 'number' ? selectedOverride.opacity : selectedNode.opacity}
                    onChange={(event) => saveNumericOverride('opacity', Number(event.currentTarget.value))}
                  />
                </label>
              </div>
              {selectedNode.type === 'text' && (
                <label class="prototype-field">
                  <span>Text override</span>
                  <div class="prototype-inline-field">
                    <input data-testid="prototype-text-override-input" value={overrideTextDraft} placeholder="Inherit from Master" onInput={(event) => setOverrideTextDraft(event.currentTarget.value)} />
                    <button type="button" data-testid="prototype-text-override-apply" onClick={saveTextOverride}>Apply</button>
                  </div>
                </label>
              )}
              {selectedNode.supportsFill && (
                <label class="prototype-field">
                  <span>Fill override</span>
                  <div class="prototype-inline-field">
                    <input data-testid="prototype-fill-override-input" value={overrideFillDraft} placeholder="Inherit from Master" onInput={(event) => setOverrideFillDraft(event.currentTarget.value)} />
                    <button type="button" data-testid="prototype-fill-override-apply" disabled={!overrideFillDraft.trim()} onClick={saveFillOverride}>Apply</button>
                  </div>
                </label>
              )}
              <button
                type="button"
                class="prototype-reset-override"
                disabled={!Object.prototype.hasOwnProperty.call(activeState.propertyOverrides, selectedNodeId ?? '')}
                onClick={resetOverride}
              >
                Reset layer override
              </button>
            </>
          )}
          {!selectedNode && <p class="prototype-muted">No master layers are available in this scope.</p>}
          <button type="button" class="prototype-delete-state" disabled={stateEntries.length <= 1} onClick={deleteState}>Delete state</button>
        </section>,
        dockPortalTarget,
      )}

            {uiMemory.inspectorOpen && selectedEdge && dockPortalTarget && createPortal(
        <section
          class="prototype-state-inspector prototype-floating-inspector"
          data-testid="prototype-edge-inspector"
          style={{
            top: ((sourceBoard?.overlayTop ?? 0) + 48) + 'px',
            right: inspectorRightInset + 'px',
            zIndex: 319,
            maxHeight: Math.max(120, (sourceBoard?.viewportHeight ?? window.innerHeight) - 168) + 'px',
          }}
        >
          <div class="prototype-state-title-row">
            <div>
              <span class="prototype-canvas-eyebrow">SELECTED TRANSITION</span>
              <h3>{selectedEdge.trigger.type} → {selectedEdge.action.type}</h3>
            </div>
            <div class="prototype-inspector-actions">
              <button type="button" class="prototype-delete-state" onClick={deleteSelectedEdge}>Delete edge</button>
              <button type="button" aria-label="Close transition inspector" data-testid="prototype-edge-inspector-close" onClick={() => onUiMemoryChange({ inspectorOpen: false, selectedEdgeId: null })}>×</button>
            </div>
          </div>
          <label class="prototype-field">
            <span>Source node</span>
            <select
              data-testid="prototype-source-node-id"
              value={selectedEdge.sourceNodeId ?? ''}
              onChange={(event) => updateSelectedEdge({ sourceNodeId: event.currentTarget.value || undefined })}
            >
              <option value="">Any node in source state</option>
              {nodes.map((node) => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
            </select>
          </label>
          <label class="prototype-field">
            <span>Trigger</span>
            <select data-testid="prototype-edge-trigger-type" value={selectedEdge.trigger.type} onChange={(event) => setSelectedEdgeTrigger(event.currentTarget.value)}>
              <option value="click">Click</option>
              <option value="doubleClick">Double click</option>
              <option value="hover">Hover (reversible)</option>
              <option value="focus">Focus (reversible)</option>
              <option value="pointerDown">Pressed</option>
              <option value="scrollTrigger">Scroll range</option>
            </select>
          </label>
          {selectedEdge.trigger.type === 'scrollTrigger' && (
            <div class="prototype-scroll-trigger-fields" data-testid="prototype-scroll-trigger-fields">
              <label class="prototype-field">
                <span>Section / trigger node</span>
                <select
                  value={selectedEdge.trigger.sectionId}
                  onChange={(event) => updateScrollTrigger({ sectionId: event.currentTarget.value })}
                >
                  {nodes.map((node) => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
                </select>
              </label>
              <div class="prototype-scroll-range-fields">
                <label class="prototype-field">
                  <span>Start progress</span>
                  <NumericInput
                    min="0"
                    max="1"
                    step="0.01"
                    value={selectedEdge.trigger.start}
                    onChange={(event) => setScrollStart(Number(event.currentTarget.value))}
                  />
                </label>
                <label class="prototype-field">
                  <span>End progress</span>
                  <NumericInput
                    min="0"
                    max="1"
                    step="0.01"
                    value={selectedEdge.trigger.end}
                    onChange={(event) => setScrollEnd(Number(event.currentTarget.value))}
                  />
                </label>
              </div>
              <label class="prototype-field">
                <span>Target Component Instance ID (optional)</span>
                <input
                  value={selectedEdge.trigger.targetInstanceId ?? ''}
                  placeholder="All matching instances"
                  onChange={(event) => setScrollInstanceTarget(event.currentTarget.value)}
                />
              </label>
              <small>Uses the existing Scroll Experience progress signal; no additional observer or timeline is created.</small>
            </div>
          )}
          <label class="prototype-field">
            <span>Action</span>
            <select value={selectedEdge.action.type} onChange={(event) => setSelectedEdgeAction(event.currentTarget.value)}>
              <option value="setState">Set state</option>
              <option value="navigatePage">Navigate page</option>
              <option value="openOverlay">Open overlay</option>
              <option value="closeOverlay">Close overlay</option>
              <option value="scrollToSection">Scroll to section</option>
              <option value="externalUrl">External URL</option>
            </select>
          </label>
          {selectedEdge.action.type === 'setState' && (
            <label class="prototype-field">
              <span>Target state</span>
              <select value={selectedEdge.action.targetStateId} onChange={(event) => setSelectedEdgeActionTarget(event.currentTarget.value)}>
                {stateEntries.map((state) => <option key={state.id} value={state.id}>{state.name}</option>)}
              </select>
            </label>
          )}
          {selectedEdge.action.type === 'navigatePage' && (
            <label class="prototype-field">
              <span>Target page</span>
              <select value={selectedEdge.action.targetPageId} onChange={(event) => setSelectedEdgeActionTarget(event.currentTarget.value)}>
                {pages.map((page) => <option key={page.id} value={page.id}>{page.name}</option>)}
              </select>
            </label>
          )}
          {selectedEdge.action.type === 'openOverlay' && (
            <label class="prototype-field">
              <span>Overlay layer</span>
              <select value={selectedEdge.action.overlayNodeId} onChange={(event) => setSelectedEdgeActionTarget(event.currentTarget.value)}>
                {nodes.filter((node) => node.overlay).map((node) => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
              </select>
            </label>
          )}
          {selectedEdge.action.type === 'scrollToSection' && (
            <label class="prototype-field">
              <span>Section</span>
              <select value={selectedEdge.action.sectionId} onChange={(event) => setSelectedEdgeActionTarget(event.currentTarget.value)}>
                {nodes.map((node) => <option key={node.id} value={node.id}>{node.name || node.id}</option>)}
              </select>
            </label>
          )}
          {selectedEdge.action.type === 'externalUrl' && (
            <>
              <label class="prototype-field">
                <span>URL</span>
                <div class="prototype-inline-field">
                  <input value={externalUrlDraft} onInput={(event) => setExternalUrlDraft(event.currentTarget.value)} />
                  <button type="button" onClick={applyExternalUrl} disabled={!/^https?:\/\//i.test(externalUrlDraft)}>Apply</button>
                </div>
              </label>
              <label class="prototype-check-field">
                <input
                  type="checkbox"
                  checked={selectedEdge.action.newTab}
                  onChange={(event) => setExternalUrlNewTab(event.currentTarget.checked)}
                />
                <span>Open in new tab</span>
              </label>
            </>
          )}
          <label class="prototype-field">
            <span>Transition duration (ms)</span>
            <NumericInput
              min="0"
              max="10000"
              value={selectedEdge.motion.durationMs}
              onInput={(event) => {
                const durationMs = Number(event.currentTarget.value);
                if (Number.isFinite(durationMs) && durationMs >= 0 && durationMs <= 10000) {
                  updateSelectedEdge({ motion: { ...selectedEdge.motion, durationMs } });
                }
              }}
            />
          </label>
          {selectedEdge.customLogicPatch ? (
            <button
              type="button"
              class="prototype-custom-logic-badge"
              data-testid="prototype-custom-logic-badge"
              onClick={() => {
                onUiMemoryChange({ selectedEdgeId: selectedEdge.id, inspectorOpen: true });
                onOpenCustomLogic?.(selectedEdge.id, selectedEdge.customLogicPatch);
              }}
              title="Custom Logic fragment is attached to this transition"
            >⚡ Custom Logic · {selectedEdge.customLogicPatch.nodes.length} nodes</button>
          ) : (
            <button type="button" onClick={attachCustomLogic}>Attach Custom Logic</button>
          )}
          {selectedEdge.customLogicPatch && (
            <button type="button" class="prototype-reset-override" onClick={detachCustomLogic}>Detach Custom Logic</button>
          )}
        </section>,
        dockPortalTarget,
      )}

    </div>
  );
}