import { createPortal } from 'preact/compat';
import type { RefObject } from 'preact';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { getActivePage } from '../../core/document/project';
import { getProjectDesignTokens } from '../../core/document/tokens';
import type {
  ComponentDefinition,
  DesignNode,
  FolioProject,
  LogicFrame,
  LogicFramePreset,
  LogicGraph,
  LogicNetworkSettings,
  LogicNode,
  LogicValueType,
  LogicVariableDefinition,
  LogicVariablePersist,
  LogicVariableScope,
  LogicVariableValue,
} from '../../core/document/types';
import {
  getLogicNodeDefinition,
  getLogicNodeGuide,
  getUpstreamPipelineOrigins,
  loadStoredLogicFramePresets,
  parseSetLayerActionsConfig,
  validateLogicGraphSemantics,
  type BuiltInLogicNodeType,
  type LogicDiagnostic,
  type LogicNodeCategory,
  type PrototypeRuntimeSnapshot,
} from '../../engines/prototype';
import type { MainCanvasCommandClient } from '../mainCanvasCommandClient';
import {
  LOGIC_NODE_WIDTH,
  addNodeToGraph,
  addVariableToGraph,
  autoArrangeLogicGraph,
  buildLogicWirePath,
  computeFitViewTransform,
  computeNextNodePosition,
  createComponentVariantToggleStarterGraph,
  createLogicId,
  createLogicPresetGraph,
  createCharacterControllerPresetBundle,
  createOwnerScopedEmptyLogicGraph,
  createStarterMainPageLogicGraph,
  deriveOwnerContextFromLogicGraph,
  formatNodeLogicOwnerBreadcrumb,
  getUsedSourceReferenceIds,
  migrateLegacyNodeInGraph,
  normalizeLogicMarqueeRect,
  removeConnectionFromGraph,
  removeNodeFromGraph,
  removeVariableFromGraph,
  resolveActiveLogicGraphForOwner,
  resolveLogicPortWorldPosition,
  resolveOwnerScopedLogicGraphs,
  touchLogicGraph,
  updateNetworkSettingsInGraph,
  updateNodeDataInGraph,
  updateVariableInGraph,
  type LogicPoint,
  type LogicPresetId,
  type LogicViewportTransform,
  type NodeLogicOwnerContext,
} from './nodeLogicGraphHelpers';
import { NodeLogicBrowser } from './NodeLogicBrowser';
import { NodeLogicCanvasWorld } from './NodeLogicCanvasWorld';
import { buildNodeLogicContextMenuItems } from './nodeLogicContextMenuItems';
import { NodeLogicGuidePopover } from './NodeLogicGuidePopover';
import { NodeLogicInspector, type NodeLogicInspectorTab } from './NodeLogicInspector';
import { NodeLogicPalette } from './NodeLogicPalette';
import {
  NodeLogicPresetsMenu,
  computePresetsMenuLayout,
  type PresetsMenuLayout,
} from './NodeLogicPresetsMenu';
import { NodeLogicTopbar } from './NodeLogicTopbar';
import { NodeLogicTransformPreview } from './NodeLogicTransformPreview';
import type {
  FrameDragState,
  MarqueeDragState,
  NodeDragState,
  PanDragState,
  StageContextMenuState,
  WireLiftCandidate,
  WirePatchState,
} from './nodeLogicWorkspaceTypes';
import { StudioContextMenu } from './StudioContextMenu';
import { StudioIcon } from './StudioIcon';
import { useNodeLogicFrameActions } from './useNodeLogicFrameActions';
import { useNodeLogicRuntime } from './useNodeLogicRuntime';
import { useNodeLogicStageInteractions } from './useNodeLogicStageInteractions';

export interface NodeLogicWorkspaceProps {
  project: FolioProject;
  activePageId: string;
  ownerContext?: NodeLogicOwnerContext | null;
  onOwnerContextChange?: (next: NodeLogicOwnerContext) => void;
  onOpenOwner?: (owner: NodeLogicOwnerContext) => void;
  mainCommandClient: MainCanvasCommandClient;
  onNotice: (message: string) => void;
  onOpenLivePreview: (pageId?: string) => void;
  onToggleComponentNodeLogic?: (component: ComponentDefinition, enabled?: boolean) => void;
  focusRequest?: {
    readonly graphId: string;
    readonly nodeIds: readonly string[];
    readonly nonce: number;
  } | null;
  autoArrangeRequestNonce?: number;
  leftSidebarPortalRef?: RefObject<HTMLDivElement>;
  rightSidebarPortalRef?: RefObject<HTMLDivElement>;
  onActiveGraphNodeCountChange?: (nodeCount: number) => void;
  onRuntimeSnapshotChange?: (
    snapshot: PrototypeRuntimeSnapshot | null,
    scope: 'page' | 'component' | 'project',
    targetId?: string,
  ) => void;
}

export default function NodeLogicWorkspace({
  project,
  activePageId,
  ownerContext = null,
  onOwnerContextChange,
  onOpenOwner,
  mainCommandClient,
  onNotice,
  onOpenLivePreview,
  onToggleComponentNodeLogic,
  focusRequest = null,
  autoArrangeRequestNonce = 0,
  leftSidebarPortalRef,
  rightSidebarPortalRef,
  onActiveGraphNodeCountChange,
  onRuntimeSnapshotChange,
}: NodeLogicWorkspaceProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const topbarRef = useRef<HTMLDivElement | null>(null);
  const presetsButtonRef = useRef<HTMLButtonElement | null>(null);
  const presetsMenuRef = useRef<HTMLDivElement | null>(null);
  const lastHandledArrangeNonceRef = useRef<number>(0);
  const lastHandledFocusNonceRef = useRef<number>(0);
  const [internalOwnerContext, setInternalOwnerContext] = useState<NodeLogicOwnerContext>(() => {
    if (ownerContext) return ownerContext;
    if (focusRequest?.graphId) {
      const focused = project.logicGraphs.find((g) => g.id === focusRequest.graphId);
      if (focused) return deriveOwnerContextFromLogicGraph(focused, activePageId);
    }
    return { scope: 'page', pageId: activePageId };
  });
  const effectiveOwnerContext: NodeLogicOwnerContext = ownerContext ?? internalOwnerContext;
  const setOwnerContext = useCallback(
    (next: NodeLogicOwnerContext) => {
      if (onOwnerContextChange) {
        onOwnerContextChange(next);
      } else {
        setInternalOwnerContext(next);
      }
    },
    [onOwnerContextChange],
  );
  const [activeGraphId, setActiveGraphId] = useState<string | null>(() => {
    const initialOwner: NodeLogicOwnerContext = ownerContext ?? { scope: 'page', pageId: activePageId };
    return resolveActiveLogicGraphForOwner(
      project.logicGraphs,
      initialOwner,
      focusRequest?.graphId ?? null,
    )?.id ?? null;
  });
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectedFrameId, setSelectedFrameId] = useState<string | null>(null);
  const [selectedConnectionId, setSelectedConnectionId] = useState<string | null>(null);
  const [frameBakeErrors, setFrameBakeErrors] = useState<readonly LogicDiagnostic[]>([]);
  const [savedFramePresets, setSavedFramePresets] = useState<LogicFramePreset[]>(() => {
    const merged = new Map<string, LogicFramePreset>();
    for (const p of project.logicFramePresets ?? []) merged.set(p.id, p);
    for (const p of loadStoredLogicFramePresets()) merged.set(p.id, p);
    return Array.from(merged.values());
  });
  const [openGuideNodeId, setOpenGuideNodeId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<NodeLogicInspectorTab>('node');
  const [paletteCategory, setPaletteCategory] = useState<'all' | LogicNodeCategory>('all');
  const [paletteSearch, setPaletteSearch] = useState('');
  const [presetsOpen, setPresetsOpen] = useState(false);
  const [presetsMenuPos, setPresetsMenuPos] = useState<PresetsMenuLayout | null>(null);
  const [browserOpen, setBrowserOpen] = useState(false);
  const [leftSidebarPortalTarget, setLeftSidebarPortalTarget] = useState<HTMLDivElement | null>(null);
  const [rightSidebarPortalTarget, setRightSidebarPortalTarget] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    setLeftSidebarPortalTarget(leftSidebarPortalRef?.current ?? null);
    setRightSidebarPortalTarget(rightSidebarPortalRef?.current ?? null);
  }, [leftSidebarPortalRef, rightSidebarPortalRef]);

  const [transformPreviewNodeId, setTransformPreviewNodeId] = useState<string | null>(null);
  const [renamingGraph, setRenamingGraph] = useState(false);
  const [graphNameDraft, setGraphNameDraft] = useState('');
  const [viewport, setViewport] = useState<LogicViewportTransform>({ panX: 32, panY: 32, zoom: 0.85 });
  const [nodeDrag, setNodeDrag] = useState<NodeDragState | null>(null);
  const [marqueeDrag, setMarqueeDrag] = useState<MarqueeDragState | null>(null);
  const [frameDrag, setFrameDrag] = useState<FrameDragState | null>(null);
  const [panDrag, setPanDrag] = useState<PanDragState | null>(null);
  const [spacePanHeld, setSpacePanHeld] = useState(false);
  const [wirePatch, setWirePatch] = useState<WirePatchState | null>(null);
  const [wireLiftCandidate, setWireLiftCandidate] = useState<WireLiftCandidate | null>(null);
  const suppressNextPortClickRef = useRef(false);
  const suppressContextMenuRef = useRef(false);
  const [stageContextMenu, setStageContextMenu] = useState<StageContextMenuState | null>(null);

  const computePresetsMenuPosition = useCallback((): PresetsMenuLayout | null => {
    const btn = presetsButtonRef.current;
    if (!btn) return null;
    const rect = btn.getBoundingClientRect();
    return computePresetsMenuLayout(
      { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
      { width: window.innerWidth, height: window.innerHeight },
    );
  }, []);

  useEffect(() => {
    if (!presetsOpen) return;
    const syncPosition = () => {
      const next = computePresetsMenuPosition();
      if (next) setPresetsMenuPos(next);
    };
    syncPosition();
    const handleOutsidePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (presetsButtonRef.current?.contains(target) || presetsMenuRef.current?.contains(target)) {
        return;
      }
      setPresetsOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPresetsOpen(false);
      }
    };
    const topbarEl = topbarRef.current;
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' && topbarEl
        ? new ResizeObserver(() => syncPosition())
        : null;
    if (resizeObserver && topbarEl) {
      resizeObserver.observe(topbarEl);
    }
    window.addEventListener('resize', syncPosition);
    topbarEl?.addEventListener('scroll', syncPosition, { passive: true });
    window.addEventListener('pointerdown', handleOutsidePointerDown, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      resizeObserver?.disconnect();
      window.removeEventListener('resize', syncPosition);
      topbarEl?.removeEventListener('scroll', syncPosition);
      window.removeEventListener('pointerdown', handleOutsidePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [presetsOpen, computePresetsMenuPosition]);

  const activePage = useMemo(
    () => project.pages.find((page) => page.id === activePageId) ?? getActivePage(project),
    [project, activePageId],
  );
  const designTokens = useMemo(() => getProjectDesignTokens(project), [project]);

  const ownerComponent = useMemo(
    () =>
      effectiveOwnerContext.scope === 'component'
        ? (project.components.find((comp) => comp.id === effectiveOwnerContext.componentId) ?? null)
        : null,
    [effectiveOwnerContext, project.components],
  );

  const ownerBreadcrumb = useMemo(
    () => formatNodeLogicOwnerBreadcrumb(project, activePage.id, effectiveOwnerContext),
    [project, activePage.id, effectiveOwnerContext],
  );

  const scopedGraphs = useMemo(
    () => resolveOwnerScopedLogicGraphs(project.logicGraphs, effectiveOwnerContext),
    [project.logicGraphs, effectiveOwnerContext],
  );

  // Keep activeGraphId strictly synced with the current owner context — never hijack project.logicGraphs[0].
  useEffect(() => {
    const resolved = resolveActiveLogicGraphForOwner(
      project.logicGraphs,
      effectiveOwnerContext,
      activeGraphId,
    );
    const nextId = resolved?.id ?? null;
    if (nextId !== activeGraphId) {
      setActiveGraphId(nextId);
    }
  }, [project.logicGraphs, effectiveOwnerContext, activeGraphId]);

  const activeGraph: LogicGraph | null = useMemo(
    () => resolveActiveLogicGraphForOwner(project.logicGraphs, effectiveOwnerContext, activeGraphId),
    [project.logicGraphs, effectiveOwnerContext, activeGraphId],
  );

  // Clean up stale selection when active graph changes
  useEffect(() => {
    if (!activeGraph) {
      setSelectedNodeId(null);
      setSelectedNodeIds([]);
      setSelectedFrameId(null);
      setSelectedConnectionId(null);
      setFrameBakeErrors([]);
      setOpenGuideNodeId(null);
      return;
    }
    const validIds = new Set(activeGraph.nodes.map((n) => n.id));
    if (selectedNodeId && !validIds.has(selectedNodeId)) {
      setSelectedNodeId(null);
    }
    if (selectedNodeIds.some((id) => !validIds.has(id))) {
      setSelectedNodeIds((prev) => prev.filter((id) => validIds.has(id)));
    }
    if (selectedFrameId && !(activeGraph.frames ?? []).some((f) => f.id === selectedFrameId)) {
      setSelectedFrameId(null);
      setFrameBakeErrors([]);
    }
    if (selectedConnectionId && !activeGraph.connections.some((c) => c.id === selectedConnectionId)) {
      setSelectedConnectionId(null);
    }
    if (openGuideNodeId && !validIds.has(openGuideNodeId)) {
      setOpenGuideNodeId(null);
    }
    if (transformPreviewNodeId && !validIds.has(transformPreviewNodeId.split('::')[0])) {
      setTransformPreviewNodeId(null);
    }
  }, [activeGraph, selectedNodeId, selectedNodeIds, selectedFrameId, selectedConnectionId, openGuideNodeId, transformPreviewNodeId]);

  // Fit view when switching to a different graph
  const fittedGraphIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeGraph || fittedGraphIdRef.current === activeGraph.id) return;
    fittedGraphIdRef.current = activeGraph.id;
    const el = stageRef.current;
    if (el && el.clientWidth > 0 && el.clientHeight > 0 && activeGraph.nodes.length > 0) {
      setViewport(computeFitViewTransform(activeGraph.nodes, el.clientWidth, el.clientHeight));
    }
  }, [activeGraph]);

  // Honor external "Open in Node Graph" focus requests from Canvas Inspector
  useEffect(() => {
    if (!focusRequest || focusRequest.nonce === lastHandledFocusNonceRef.current) return;
    const targetGraph = project.logicGraphs.find((g) => g.id === focusRequest.graphId);
    if (!targetGraph) return;
    lastHandledFocusNonceRef.current = focusRequest.nonce;
    fittedGraphIdRef.current = targetGraph.id;
    setOwnerContext(deriveOwnerContextFromLogicGraph(targetGraph, activePageId));
    setActiveGraphId(targetGraph.id);

    const validIds = new Set(targetGraph.nodes.map((n) => n.id));
    const focusedIds = focusRequest.nodeIds.filter((id) => validIds.has(id));
    setSelectedFrameId(null);
    setSelectedConnectionId(null);
    setFrameBakeErrors([]);
    if (focusedIds.length > 0) {
      setSelectedNodeIds(focusedIds);
      setSelectedNodeId(focusedIds[0]);
      setInspectorTab('node');
    }

    const targetNodes =
      focusedIds.length > 0
        ? targetGraph.nodes.filter((n) => focusedIds.includes(n.id))
        : targetGraph.nodes;

    const applyFit = () => {
      const el = stageRef.current;
      if (el && el.clientWidth > 0 && el.clientHeight > 0 && targetNodes.length > 0) {
        setViewport(computeFitViewTransform(targetNodes, el.clientWidth, el.clientHeight));
      }
    };

    if (stageRef.current && stageRef.current.clientWidth > 0) {
      applyFit();
    } else if (typeof requestAnimationFrame === 'function') {
      const rafId = requestAnimationFrame(applyFit);
      return () => cancelAnimationFrame(rafId);
    }
  }, [focusRequest, project.logicGraphs, activePageId, setOwnerContext]);

  const scopedAstNodes: readonly DesignNode[] = useMemo(() => {
    if (activeGraph) {
      if (activeGraph.scope === 'page') {
        return (
          project.pages.find((p) => p.id === activeGraph.targetId)?.document.nodes
          ?? activePage.document.nodes
        );
      }
      if (activeGraph.scope === 'component') {
        return (
          project.components.find((c) => c.id === activeGraph.targetId)?.document.nodes ?? []
        );
      }
      return project.pages.flatMap((p) => p.document.nodes);
    }
    if (effectiveOwnerContext.scope === 'component') {
      return ownerComponent?.document.nodes ?? [];
    }
    if (effectiveOwnerContext.scope === 'project') {
      return project.pages.flatMap((p) => p.document.nodes);
    }
    return (
      project.pages.find((p) => p.id === effectiveOwnerContext.pageId)?.document.nodes
      ?? activePage.document.nodes
    );
  }, [activeGraph, effectiveOwnerContext, ownerComponent, project.pages, project.components, activePage.document.nodes]);

  const scopedPreviewDocument = useMemo(() => {
    if (activeGraph?.scope === 'component') {
      return project.components.find((c) => c.id === activeGraph.targetId)?.document ?? activePage.document;
    }
    if (activeGraph?.scope === 'page') {
      return project.pages.find((p) => p.id === activeGraph.targetId)?.document ?? activePage.document;
    }
    if (effectiveOwnerContext.scope === 'component') {
      return ownerComponent?.document ?? activePage.document;
    }
    if (effectiveOwnerContext.scope === 'page') {
      return project.pages.find((p) => p.id === effectiveOwnerContext.pageId)?.document ?? activePage.document;
    }
    return activePage.document;
  }, [activeGraph, effectiveOwnerContext, ownerComponent, project.components, project.pages, activePage.document]);

  const activeTransformPreviewTarget = useMemo<{
    readonly node: LogicNode;
    readonly targetId: string | null;
    readonly propId: string | null;
    readonly resolvedTargetNodeId: string | null;
  } | null>(() => {
    if (!transformPreviewNodeId || !activeGraph) return null;
    const parts = transformPreviewNodeId.split('::');
    const baseNodeId = parts[0];
    const targetId = parts[1] ?? null;
    const propId = parts[2] ?? null;
    const found = activeGraph.nodes.find((n) => n.id === baseNodeId);
    if (!found || found.type !== 'action.set-layer') return null;

    const astNodesById = new Map(scopedPreviewDocument.nodes.map((item) => [item.id, item]));
    const componentsById = new Map(project.components.map((item) => [item.id, item]));
    const upstreamOrigins = getUpstreamPipelineOrigins(
      activeGraph.nodes,
      activeGraph.connections,
      found.id,
      astNodesById,
      componentsById,
      project.animations ?? [],
      designTokens,
    );
    const resolveTargetNodeId = (selector: {
      readonly targetMode?: unknown;
      readonly targetNodeId?: unknown;
      readonly pipelineChildId?: unknown;
    }): string | null => {
      const directTargetId = typeof selector.targetNodeId === 'string'
        ? selector.targetNodeId.trim()
        : '';
      if (selector.targetMode === 'override' || (selector.targetMode !== 'pipeline' && directTargetId)) {
        return directTargetId || null;
      }
      const pipelineChildId = typeof selector.pipelineChildId === 'string'
        ? selector.pipelineChildId.trim()
        : '';
      if (pipelineChildId) {
        return upstreamOrigins.some((origin) =>
          origin.children?.some((child) => child.id === pipelineChildId),
        ) ? pipelineChildId : null;
      }
      return upstreamOrigins[0]?.layerId ?? null;
    };

    const parsedMulti = parseSetLayerActionsConfig(found.data);
    if (parsedMulti.mode === 'multi') {
      if (!targetId || !propId) return null;
      const grp = parsedMulti.config.targets.find((g) => g.id === targetId);
      const pr = grp?.properties.find((p) => p.id === propId);
      if (!grp || !pr || pr.property !== 'transform') return null;
      return {
        node: found,
        targetId,
        propId,
        resolvedTargetNodeId: resolveTargetNodeId(grp.target),
      };
    }
    if (found.data.property !== 'transform') return null;
    return {
      node: found,
      targetId: null,
      propId: null,
      resolvedTargetNodeId: resolveTargetNodeId({
        targetMode: found.data.targetMode,
        targetNodeId: found.data.targetNodeId,
        pipelineChildId: found.data.pipelineChildId,
      }),
    };
  }, [
    transformPreviewNodeId,
    activeGraph,
    scopedPreviewDocument,
    project.components,
    project.animations,
    designTokens,
  ]);

  const availableVariables: readonly LogicVariableDefinition[] = useMemo(() => {
    if (!activeGraph) return [];
    const map = new Map<string, LogicVariableDefinition>();
    for (const graph of project.logicGraphs) {
      if (graph.scope === 'project' && graph.id !== activeGraph.id) {
        for (const variable of graph.variables ?? []) {
          map.set(variable.id, variable);
        }
      }
    }
    for (const variable of activeGraph.variables ?? []) {
      map.set(variable.id, variable);
    }
    return Array.from(map.values());
  }, [activeGraph, project.logicGraphs]);

  const validationReport = useMemo(
    () => (activeGraph ? validateLogicGraphSemantics(activeGraph, project) : null),
    [activeGraph, project],
  );
  const diagnostics = validationReport?.diagnostics ?? [];
  const diagnosticsByNodeId = useMemo(() => {
    const map = new Map<string, { errors: number; warnings: number }>();
    for (const diag of diagnostics) {
      if (!diag.nodeId) continue;
      const entry = map.get(diag.nodeId) ?? { errors: 0, warnings: 0 };
      if (diag.severity === 'error') entry.errors += 1;
      else entry.warnings += 1;
      map.set(diag.nodeId, entry);
    }
    return map;
  }, [diagnostics]);

  const targetPageIdForRuntime =
    activeGraph?.scope === 'page' && activeGraph.targetId
      ? activeGraph.targetId
      : effectiveOwnerContext.scope === 'page'
        ? effectiveOwnerContext.pageId
        : activePage.id;
  const targetComponentIdForRuntime =
    activeGraph?.scope === 'component' && activeGraph.targetId
      ? activeGraph.targetId
      : effectiveOwnerContext.scope === 'component'
        ? effectiveOwnerContext.componentId
        : undefined;

  const {
    runtimeSnapshot,
    handleRunMount,
    handleTriggerNodeEvent,
    handleResetRuntime,
  } = useNodeLogicRuntime({
    project,
    runtimeScope: activeGraph?.scope ?? effectiveOwnerContext.scope,
    targetPageIdForRuntime,
    targetComponentIdForRuntime,
    onRuntimeSnapshotChange,
  });

  const commitGraphUpdate = useCallback(
    (nextGraph: LogicGraph, description: string) => {
      mainCommandClient.updateLogicGraph(nextGraph, description);
    },
    [mainCommandClient],
  );

  const ensureComponentLogicEnabledIfOwned = () => {
    if (
      effectiveOwnerContext.scope === 'component'
      && ownerComponent
      && !ownerComponent.nodeLogicEnabled
      && onToggleComponentNodeLogic
    ) {
      onToggleComponentNodeLogic(ownerComponent, true);
    }
  };

  const handleCreateEmptyGraph = () => {
    const graph = createOwnerScopedEmptyLogicGraph(project, activePage, effectiveOwnerContext);
    const res = mainCommandClient.createLogicGraph(graph, `Create logic graph "${graph.name}"`);
    if (res.status === 'applied') {
      ensureComponentLogicEnabledIfOwned();
      setActiveGraphId(graph.id);
      setSelectedNodeId(null);
      setSelectedConnectionId(null);
      onNotice(`Created ${effectiveOwnerContext.scope} logic graph “${graph.name}”.`);
    }
  };

  const handleInsertPreset = (presetId: LogicPresetId) => {
    if (presetId === 'character-controller') {
      setPresetsOpen(false);
      if (effectiveOwnerContext.scope !== 'page') {
        onNotice('Character Controller creates a Page State Machine. Switch to a Page graph before inserting this preset.');
        return;
      }
      const targetPage = project.pages.find((page) => page.id === effectiveOwnerContext.pageId) ?? activePage;
      const bundle = createCharacterControllerPresetBundle(project, targetPage);
      const transactionId = createLogicId('tx');
      const projectTarget = { kind: 'project' as const, projectId: project.metadata.id };
      const result = mainCommandClient.executeTransaction([
        mainCommandClient.createEnvelope(
          'state-machine.create',
          projectTarget,
          { stateMachine: bundle.stateMachine },
          'Create Character Controller State Machine',
          transactionId,
        ),
        mainCommandClient.createEnvelope(
          'logic.create-graph',
          projectTarget,
          { graph: bundle.graph },
          'Create Character Controller Node Logic',
          transactionId,
        ),
      ]);
      if (result.status === 'applied') {
        fittedGraphIdRef.current = null;
        setActiveGraphId(bundle.graph.id);
        setSelectedNodeId(null);
        setSelectedConnectionId(null);
        const activationNote = bundle.stateMachine.enabled
          ? 'The controller is enabled.'
          : 'It was created disabled because another State Machine is already enabled on this page; enable it when ready.';
        onNotice(`Created Character Controller with ${bundle.stateMachine.states.length} empty states. ${activationNote} Assign animation clips and Rig constraints; tracked target: ${bundle.trackedLayerId ? 'selected' : 'not set'}.`);
      } else {
        onNotice(`Character Controller could not be created: ${result.message}`);
      }
      return;
    }
    let graph = createLogicPresetGraph(presetId, project, activePage);
    if (effectiveOwnerContext.scope === 'component') {
      const compName = ownerComponent?.name ?? 'Component';
      const firstInteractive =
        ownerComponent?.document.nodes.find((n) => n.type !== 'group' && n.onCanvas !== false)
        ?? ownerComponent?.document.nodes[0];
      const firstText = ownerComponent?.document.nodes.find((n) => n.type === 'text');
      graph = {
        ...graph,
        name: `${compName} · ${graph.name}`,
        scope: 'component',
        targetId: effectiveOwnerContext.componentId,
        nodes: graph.nodes.map((node) => {
          if (node.type === 'action.set-variant') {
            const firstAxis = ownerComponent?.variants?.find((a) => a.options.length > 0);
            return {
              ...node,
              data: {
                ...node.data,
                targetMode: 'override',
                targetNodeId: '',
                ...(firstAxis
                  ? { axisId: firstAxis.id, optionId: firstAxis.options[0]?.id ?? '' }
                  : {}),
              },
            };
          }
          if (typeof node.data.targetNodeId === 'string' && node.data.targetNodeId) {
            const reboundId =
              node.type === 'action.set-text'
                ? (firstText?.id ?? firstInteractive?.id ?? '')
                : (firstInteractive?.id ?? '');
            return {
              ...node,
              data: {
                ...node.data,
                targetNodeId: reboundId,
              },
            };
          }
          return node;
        }),
      };
    } else if (effectiveOwnerContext.scope === 'project') {
      graph = {
        ...graph,
        scope: 'project',
        targetId: null,
      };
    }
    const res = mainCommandClient.createLogicGraph(graph, `Create preset graph "${graph.name}"`);
    setPresetsOpen(false);
    if (res.status === 'applied') {
      ensureComponentLogicEnabledIfOwned();
      fittedGraphIdRef.current = null;
      setActiveGraphId(graph.id);
      setSelectedNodeId(null);
      setSelectedConnectionId(null);
      onNotice(`Loaded “${graph.name}” preset graph.`);
    }
  };

  const handleLoadStarterFlow = () => {
    let graph: LogicGraph;
    if (effectiveOwnerContext.scope === 'component' && ownerComponent) {
      graph = createComponentVariantToggleStarterGraph(ownerComponent);
    } else if (effectiveOwnerContext.scope === 'project') {
      graph = {
        ...createLogicPresetGraph('click-counter', project, activePage),
        scope: 'project',
        targetId: null,
      };
    } else {
      const targetPageId = effectiveOwnerContext.scope === 'page' ? effectiveOwnerContext.pageId : activePage.id;
      const targetPage =
        project.pages.find((p) => p.id === targetPageId) ?? activePage;
      const starter = createStarterMainPageLogicGraph(targetPage);
      graph = starter
        ? { ...starter, id: createLogicId('lgraph') }
        : createLogicPresetGraph('click-counter', project, targetPage);
    }
    const res = mainCommandClient.createLogicGraph(graph, `Create starter graph "${graph.name}"`);
    if (res.status === 'applied') {
      ensureComponentLogicEnabledIfOwned();
      fittedGraphIdRef.current = null;
      setActiveGraphId(graph.id);
      setSelectedNodeId(null);
      setSelectedConnectionId(null);
      onNotice(`Loaded interactive starter flow “${graph.name}”.`);
    }
  };

  const handleDeleteActiveGraph = () => {
    if (!activeGraph) return;
    const name = activeGraph.name;
    const res = mainCommandClient.deleteLogicGraph(activeGraph.id, `Delete logic graph "${name}"`);
    if (res.status === 'applied') {
      setSelectedNodeId(null);
      setSelectedConnectionId(null);
      onNotice(`Deleted logic graph “${name}”.`);
    }
  };

  const handleCommitGraphRename = () => {
    setRenamingGraph(false);
    if (!activeGraph) return;
    const trimmed = graphNameDraft.trim();
    if (!trimmed || trimmed === activeGraph.name) return;
    commitGraphUpdate(touchLogicGraph({ ...activeGraph, name: trimmed }), `Rename logic graph to "${trimmed}"`);
  };

  const screenToWorld = useCallback(
    (clientX: number, clientY: number): LogicPoint => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return { x: 120, y: 120 };
      return {
        x: (clientX - rect.left - viewport.panX) / viewport.zoom,
        y: (clientY - rect.top - viewport.panY) / viewport.zoom,
      };
    },
    [viewport],
  );

  const handleAddNodeFromPalette = (type: BuiltInLogicNodeType) => {
    let targetGraph = activeGraph;
    if (!targetGraph) {
      const created = createOwnerScopedEmptyLogicGraph(
        project,
        activePage,
        effectiveOwnerContext,
        effectiveOwnerContext.scope === 'component' ? 'Logic' : 'Interactions',
      );
      const res = mainCommandClient.createLogicGraph(created, `Create logic graph "${created.name}"`);
      if (res.status !== 'applied') return;
      ensureComponentLogicEnabledIfOwned();
      targetGraph = created;
      setActiveGraphId(created.id);
    }

    const rect = stageRef.current?.getBoundingClientRect();
    const centerWorld = rect
      ? {
          x: (rect.width / 2 - viewport.panX) / viewport.zoom,
          y: (rect.height / 2 - viewport.panY) / viewport.zoom,
        }
      : { x: 260, y: 160 };
    const pos = computeNextNodePosition(targetGraph, centerWorld);

    // Pre-fill helpful defaults — auto-picking the first unused source reference for source.* nodes
    const defaultExtras: Record<string, string | number | boolean | null> = {};
    if (type === 'source.page') {
      const usedPages = getUsedSourceReferenceIds(targetGraph, 'source.page');
      const firstAvailable = project.pages.find((page) => !usedPages.has(page.id));
      defaultExtras.pageId = firstAvailable?.id ?? '';
    } else if (type === 'source.component') {
      const usedComponents = getUsedSourceReferenceIds(targetGraph, 'source.component');
      const firstAvailable = project.components.find(
        (comp) => comp.nodeLogicEnabled && !usedComponents.has(comp.id),
      );
      defaultExtras.componentId = firstAvailable?.id ?? '';
    } else if (type === 'source.element') {
      const usedElements = getUsedSourceReferenceIds(targetGraph, 'source.element');
      const firstAvailable = scopedAstNodes.find((item) => !usedElements.has(item.id));
      defaultExtras.targetNodeId = firstAvailable?.id ?? '';
    } else if (type === 'source.context') {
      const usedPages = getUsedSourceReferenceIds(targetGraph, 'source.context');
      const firstAvailable = project.pages.find((page) => !usedPages.has(page.id));
      defaultExtras.contextKind = 'page';
      defaultExtras.pageId = firstAvailable?.id ?? '';
    } else if (type === 'source.theme') {
      const usedThemes = getUsedSourceReferenceIds(targetGraph, 'source.theme');
      const firstAvailable = designTokens.themes.find((theme) => !usedThemes.has(theme.id));
      defaultExtras.themeId = firstAvailable?.id ?? '';
    } else if (type === 'action.set-theme' && designTokens.themes[0]) {
      defaultExtras.themeId = designTokens.themes[0].id;
    } else if (type === 'action.system-form' && designTokens.themes[0]) {
      defaultExtras.action = 'set-theme';
      defaultExtras.themeId = designTokens.themes[0].id;
    } else if (type === 'action.navigate') {
      defaultExtras.route = activePage.route;
    } else if (type === 'action.set-variant') {
      defaultExtras.targetMode = 'override';
      if (targetGraph.scope === 'component') {
        const compMaster = project.components.find((comp) => comp.id === targetGraph.targetId);
        const firstAxis = compMaster?.variants?.find((axis) => axis.options.length > 0);
        defaultExtras.targetNodeId = '';
        defaultExtras.axisId = firstAxis?.id ?? '';
        defaultExtras.optionId = firstAxis?.options[0]?.id ?? '';
      } else {
        const firstInstance = scopedAstNodes.find((item) => item.type === 'component-instance');
        const instMaster =
          firstInstance && firstInstance.type === 'component-instance'
            ? project.components.find((comp) => comp.id === firstInstance.componentId)
            : undefined;
        const firstAxis = instMaster?.variants?.find((axis) => axis.options.length > 0);
        defaultExtras.targetNodeId = firstInstance?.id ?? '';
        defaultExtras.axisId = firstAxis?.id ?? '';
        defaultExtras.optionId = firstAxis?.options[0]?.id ?? '';
      }
    } else if (
      type === 'action.set-layer'
      || type === 'action.set-visible'
      || type === 'action.set-fill'
      || type === 'action.set-text'
      || type === 'action.media-animation'
    ) {
      defaultExtras.targetMode = 'pipeline';
    }

    const { graph: nextGraph, node } = addNodeToGraph(targetGraph, type, pos, defaultExtras);
    commitGraphUpdate(nextGraph, `Add ${getLogicNodeDefinition(type)?.label ?? type} node`);
    setSelectedNodeId(node.id);
    setSelectedConnectionId(null);
    setInspectorTab('node');
  };

  const handleFitView = () => {
    if (!activeGraph || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    setViewport(computeFitViewTransform(activeGraph.nodes, rect.width, rect.height));
  };

  const handleAutoArrange = useCallback(() => {
    if (!activeGraph || activeGraph.nodes.length === 0) {
      onNotice('No logic nodes to arrange.');
      return;
    }
    const arranged = autoArrangeLogicGraph(activeGraph);
    const rect = stageRef.current?.getBoundingClientRect();
    if (arranged === activeGraph) {
      if (rect && rect.width > 0 && rect.height > 0) {
        setViewport(computeFitViewTransform(arranged.nodes, rect.width, rect.height));
      }
      onNotice('Logic graph is already neatly arranged.');
      return;
    }
    commitGraphUpdate(arranged, 'Auto-arrange logic graph');
    if (rect && rect.width > 0 && rect.height > 0) {
      setViewport(computeFitViewTransform(arranged.nodes, rect.width, rect.height));
    }
    const count = arranged.nodes.length;
    onNotice(`Auto-arranged ${count} logic ${count === 1 ? 'node' : 'nodes'}.`);
  }, [activeGraph, commitGraphUpdate, onNotice]);

  useEffect(() => {
    onActiveGraphNodeCountChange?.(activeGraph?.nodes.length ?? 0);
  }, [activeGraph?.nodes.length, onActiveGraphNodeCountChange]);

  useEffect(() => {
    if (autoArrangeRequestNonce <= lastHandledArrangeNonceRef.current) return;
    lastHandledArrangeNonceRef.current = autoArrangeRequestNonce;
    handleAutoArrange();
  }, [autoArrangeRequestNonce, handleAutoArrange]);

  const stepZoom = (direction: 'in' | 'out') => {
    setViewport((current) => {
      const factor = direction === 'in' ? 1.15 : 1 / 1.15;
      const nextZoom = Math.max(0.4, Math.min(1.6, Math.round(current.zoom * factor * 100) / 100));
      return { ...current, zoom: nextZoom };
    });
  };

  const {
    handleCreateOrWrapFrame,
    handleUpdateFrame,
    handleBakeFrame,
    handleUnbakeFrame,
    handleSaveFramePreset,
    handleInsertSavedFramePreset,
    handleDeleteSavedFramePreset,
    handleDeleteFrame,
  } = useNodeLogicFrameActions({
    project,
    activeGraph,
    stageRef,
    viewport,
    selectedNodeId,
    selectedNodeIds,
    savedFramePresets,
    setSavedFramePresets,
    setSelectedFrameId,
    setSelectedNodeId,
    setSelectedNodeIds,
    setSelectedConnectionId,
    setFrameBakeErrors,
    setInspectorTab,
    setPresetsOpen,
    commitGraphUpdate,
    onNotice,
  });

  // Render positions with live node drag and frame drag previews overlaid smoothly
  const displayFrames: readonly LogicFrame[] = useMemo(() => {
    const frames = activeGraph?.frames ?? [];
    if (!frameDrag) return frames;
    return frames.map((frame) =>
      frame.id === frameDrag.frameId
        ? {
            ...frame,
            bounds: {
              ...frame.bounds,
              x: Math.round(frame.bounds.x + frameDrag.dx),
              y: Math.round(frame.bounds.y + frameDrag.dy),
            },
          }
        : frame,
    );
  }, [activeGraph, frameDrag]);

  const draggedFrameChildIds = useMemo(() => {
    if (!frameDrag || !activeGraph) return null;
    const target = (activeGraph.frames ?? []).find((f) => f.id === frameDrag.frameId);
    return target ? new Set(target.childNodeIds) : null;
  }, [frameDrag, activeGraph]);

  const displayNodes = useMemo(() => {
    if (!activeGraph) return [];
    if (!nodeDrag && !frameDrag) return activeGraph.nodes;
    const draggedNodeIdSet = nodeDrag ? new Set(nodeDrag.nodeIds) : null;
    return activeGraph.nodes.map((node) => {
      if (nodeDrag && draggedNodeIdSet?.has(node.id)) {
        return {
          ...node,
          x: Math.round(node.x + nodeDrag.dx),
          y: Math.round(node.y + nodeDrag.dy),
        };
      }
      if (frameDrag && draggedFrameChildIds?.has(node.id)) {
        return {
          ...node,
          x: Math.round(node.x + frameDrag.dx),
          y: Math.round(node.y + frameDrag.dy),
        };
      }
      return node;
    });
  }, [activeGraph, nodeDrag, frameDrag, draggedFrameChildIds]);

  const displayNodesById = useMemo(
    () => new Map(displayNodes.map((node) => [node.id, node])),
    [displayNodes],
  );

  const bakedFrameByChildId = useMemo(() => {
    const map = new Map<string, LogicFrame>();
    for (const frame of displayFrames) {
      if (!frame.isBaked) continue;
      for (const cid of frame.childNodeIds) {
        map.set(cid, frame);
      }
    }
    return map;
  }, [displayFrames]);

  const marqueeRect = useMemo(
    () =>
      marqueeDrag?.hasDragged
        ? normalizeLogicMarqueeRect(marqueeDrag.startWorld, marqueeDrag.currentWorld)
        : null,
    [marqueeDrag],
  );

  const connectedPortKeys = useMemo(() => {
    const keys = new Set<string>();
    if (!activeGraph) return keys;
    const liftedId =
      wirePatch?.hasDragged && wirePatch.detachedConnection ? wirePatch.detachedConnection.id : null;
    for (const conn of activeGraph.connections) {
      if (conn.id === liftedId) continue;
      keys.add(`${conn.sourceNodeId}:${conn.sourcePortId}`);
      keys.add(`${conn.targetNodeId}:${conn.targetPortId}`);
    }
    return keys;
  }, [activeGraph, wirePatch]);

  const {
    handlePortPointerDown,
    handlePortClick,
    handleStageKeyDown,
  } = useNodeLogicStageInteractions({
    activeGraph,
    viewport,
    setViewport,
    displayNodes,
    displayNodesById,
    displayFrames,
    bakedFrameByChildId,
    nodeDrag,
    setNodeDrag,
    marqueeDrag,
    setMarqueeDrag,
    frameDrag,
    setFrameDrag,
    panDrag,
    setPanDrag,
    setSpacePanHeld,
    wirePatch,
    setWirePatch,
    wireLiftCandidate,
    setWireLiftCandidate,
    selectedNodeId,
    setSelectedNodeId,
    selectedNodeIds,
    setSelectedNodeIds,
    selectedFrameId,
    setSelectedFrameId,
    selectedConnectionId,
    setSelectedConnectionId,
    openGuideNodeId,
    setOpenGuideNodeId,
    presetsOpen,
    setPresetsOpen,
    setInspectorTab,
    suppressNextPortClickRef,
    suppressContextMenuRef,
    screenToWorld,
    commitGraphUpdate,
    handleCreateOrWrapFrame,
    handleDeleteFrame,
    onNotice,
  });

  const selectedNode = activeGraph?.nodes.find((n) => n.id === selectedNodeId) ?? null;
  const selectedFrame = (activeGraph?.frames ?? []).find((f) => f.id === selectedFrameId) ?? null;
  const selectedConnection = activeGraph?.connections.find((c) => c.id === selectedConnectionId) ?? null;
  const openGuideNode = activeGraph?.nodes.find((n) => n.id === openGuideNodeId) ?? null;
  const openNodeGuide = openGuideNode ? getLogicNodeGuide(openGuideNode.type) : null;

  const isWireActivelyShown = Boolean(wirePatch && (wirePatch.mode === 'click' || wirePatch.hasDragged));

  const pendingWirePath = useMemo(() => {
    if (!wirePatch || !isWireActivelyShown) return null;
    const anchorPos = resolveLogicPortWorldPosition(
      displayNodesById,
      displayFrames,
      wirePatch.anchorNodeId,
      wirePatch.anchorPortId,
      wirePatch.anchorDirection,
    );
    if (!anchorPos) return null;
    const endPoint = wirePatch.snapTarget ? wirePatch.snapTarget.position : wirePatch.pointerWorld;
    return wirePatch.anchorDirection === 'out'
      ? buildLogicWirePath(anchorPos, endPoint)
      : buildLogicWirePath(endPoint, anchorPos);
  }, [wirePatch, isWireActivelyShown, displayNodesById, displayFrames]);

  const isUnpluggingWire = Boolean(
    isWireActivelyShown && wirePatch?.detachedConnection && !wirePatch.snapTarget,
  );

  const errorCount = validationReport?.errors.length ?? 0;
  const warningCount = validationReport?.warnings.length ?? 0;

  const nodeLogicInspector = (
        <NodeLogicInspector
          sharedSidebar={Boolean(rightSidebarPortalRef)}
          activeTab={inspectorTab}
          graph={activeGraph}
          selectedNode={selectedNode}
          selectedFrame={selectedFrame}
          selectedConnection={selectedConnection}
          frameBakeErrors={frameBakeErrors}
          scopedAstNodes={scopedAstNodes}
          availableVariables={availableVariables}
          components={project.components}
          pages={project.pages}
          themes={designTokens.themes}
          animations={project.animations ?? []}
          stateMachines={project.stateMachines ?? []}
          diagnostics={diagnostics}
          runtimeSnapshot={runtimeSnapshot}
          onChangeTab={setInspectorTab}
          onUpdateNodeData={(nodeId, patch) => {
            if (!activeGraph) return;
            commitGraphUpdate(updateNodeDataInGraph(activeGraph, nodeId, patch), 'Update logic node properties');
          }}
          onUpdateFrame={handleUpdateFrame}
          onBakeFrame={handleBakeFrame}
          onUnbakeFrame={handleUnbakeFrame}
          onSaveFramePreset={handleSaveFramePreset}
          onDeleteFrame={handleDeleteFrame}
          onDeleteNode={(nodeId) => {
            if (!activeGraph) return;
            commitGraphUpdate(removeNodeFromGraph(activeGraph, nodeId), 'Delete logic node');
            setSelectedNodeId(null);
            setSelectedNodeIds((prev) => prev.filter((id) => id !== nodeId));
          }}
          onDeleteConnection={(connectionId) => {
            if (!activeGraph) return;
            commitGraphUpdate(removeConnectionFromGraph(activeGraph, connectionId), 'Disconnect logic wire');
            setSelectedConnectionId(null);
          }}
          onFocusNode={(nodeId) => {
            setSelectedNodeId(nodeId);
            setSelectedNodeIds([nodeId]);
            setSelectedFrameId(null);
            setSelectedConnectionId(null);
            setInspectorTab('node');
            const target = activeGraph?.nodes.find((n) => n.id === nodeId);
            const rect = stageRef.current?.getBoundingClientRect();
            if (target && rect) {
              setViewport((current) => ({
                ...current,
                panX: Math.round(rect.width / 2 - (target.x + LOGIC_NODE_WIDTH / 2) * current.zoom),
                panY: Math.round(rect.height / 2 - (target.y + 70) * current.zoom),
              }));
            }
          }}
          onAddVariable={(args: {
            name: string;
            valueType: LogicValueType;
            initialValue: LogicVariableValue;
            scope?: LogicVariableScope;
            persist?: LogicVariablePersist;
            computed?: boolean;
            computedExpression?: string;
          }) => {
            if (!activeGraph) return;
            const { graph: nextGraph, variable } = addVariableToGraph(activeGraph, args);
            commitGraphUpdate(nextGraph, `Add logic variable "${variable.name}"`);
            onNotice(`Declared variable “${variable.name}” (${variable.valueType}).`);
          }}
          onUpdateVariable={(variableId, patch) => {
            if (!activeGraph) return;
            commitGraphUpdate(updateVariableInGraph(activeGraph, variableId, patch), 'Update logic variable');
          }}
          onDeleteVariable={(variableId) => {
            if (!activeGraph) return;
            commitGraphUpdate(removeVariableFromGraph(activeGraph, variableId), 'Delete logic variable');
          }}
          onUpdateNetworkSettings={(patch: Partial<LogicNetworkSettings>) => {
            if (!activeGraph) return;
            commitGraphUpdate(updateNetworkSettingsInGraph(activeGraph, patch), 'Update project network settings');
          }}
          onRunMount={handleRunMount}
          onTriggerNodeEvent={handleTriggerNodeEvent}
          onResetRuntime={handleResetRuntime}
          onUpgradeLegacyNode={(nodeId) => {
            if (!activeGraph) return;
            const nextGraph = migrateLegacyNodeInGraph(activeGraph, nodeId);
            if (nextGraph === activeGraph) return;
            const upgradedNode = nextGraph.nodes.find((n) => n.id === nodeId);
            const upgradedDef = upgradedNode ? getLogicNodeDefinition(upgradedNode.type) : undefined;
            commitGraphUpdate(nextGraph, `Upgrade legacy node to ${upgradedDef?.label ?? 'modern node'}`);
            onNotice(`Upgraded legacy node to “${upgradedDef?.label ?? 'modern node'}”.`);
          }}
          onToggleComponentNodeLogic={onToggleComponentNodeLogic}
          activeTransformPreviewNodeId={activeTransformPreviewTarget ? transformPreviewNodeId : null}
          onToggleTransformPreview={(logicNodeId) => setTransformPreviewNodeId(logicNodeId)}
        />
  );

  return (
    <div
      class="nl-studio"
      tabIndex={0}
      onKeyDown={handleStageKeyDown}
      data-testid="node-logic-studio"
    >
      {/* Top Graph Control & Live Preview Bridge Bar */}
      <NodeLogicTopbar
        topbarRef={topbarRef}
        presetsButtonRef={presetsButtonRef}
        browserOpen={browserOpen}
        totalGraphsCount={project.logicGraphs.length}
        effectiveOwnerContext={effectiveOwnerContext}
        ownerBreadcrumb={ownerBreadcrumb}
        activePage={activePage}
        scopedGraphs={scopedGraphs}
        activeGraph={activeGraph}
        renamingGraph={renamingGraph}
        graphNameDraft={graphNameDraft}
        selectedNodeId={selectedNodeId}
        selectedNodeIds={selectedNodeIds}
        presetsOpen={presetsOpen}
        savedFramePresetsCount={savedFramePresets.length}
        errorCount={errorCount}
        warningCount={warningCount}
        zoom={viewport.zoom}
        onToggleBrowser={() => setBrowserOpen((open) => !open)}
        onOpenOwner={onOpenOwner}
        onChangeOwnerScope={(nextScope) => {
          fittedGraphIdRef.current = null;
          setSelectedNodeId(null);
          setSelectedConnectionId(null);
          if (nextScope === 'project') {
            setOwnerContext({ scope: 'project' });
          } else {
            setOwnerContext({ scope: 'page', pageId: activePage.id });
          }
        }}
        onGraphNameDraftInput={setGraphNameDraft}
        onCommitGraphRename={handleCommitGraphRename}
        onCancelGraphRename={() => setRenamingGraph(false)}
        onStartGraphRename={() => {
          if (!activeGraph) return;
          setGraphNameDraft(activeGraph.name);
          setRenamingGraph(true);
        }}
        onSelectGraph={(graphId) => {
          fittedGraphIdRef.current = null;
          setActiveGraphId(graphId);
          setSelectedNodeId(null);
          setSelectedConnectionId(null);
          setWirePatch(null);
          setWireLiftCandidate(null);
        }}
        onCreateEmptyGraph={handleCreateEmptyGraph}
        onCreateOrWrapFrame={handleCreateOrWrapFrame}
        onTogglePresets={() => {
          if (!presetsOpen) {
            const pos = computePresetsMenuPosition();
            if (pos) setPresetsMenuPos(pos);
          }
          setPresetsOpen((open) => !open);
        }}
        onDeleteActiveGraph={handleDeleteActiveGraph}
        onStepZoom={stepZoom}
        onFitView={handleFitView}
        onOpenLivePreview={() => onOpenLivePreview(targetPageIdForRuntime)}
      />

      {presetsOpen && presetsMenuPos && (
        <NodeLogicPresetsMenu
          menuRef={presetsMenuRef}
          layout={presetsMenuPos}
          savedFramePresets={savedFramePresets}
          onInsertPreset={handleInsertPreset}
          onInsertSavedFramePreset={handleInsertSavedFramePreset}
          onDeleteSavedFramePreset={handleDeleteSavedFramePreset}
        />
      )}

      {/* Main Node Logic Studio Body */}
      <div class="nl-body">
        {browserOpen && (
          <NodeLogicBrowser
            project={project}
            activePageId={activePageId}
            activeOwnerContext={effectiveOwnerContext}
            activeGraphId={activeGraph?.id ?? null}
            onOpenLogic={(nextOwner, graphId) => {
              fittedGraphIdRef.current = null;
              setOwnerContext(nextOwner);
              setActiveGraphId(graphId);
              setSelectedNodeId(null);
              setSelectedNodeIds([]);
              setSelectedFrameId(null);
              setSelectedConnectionId(null);
              setTransformPreviewNodeId(null);
            }}
            onOpenOwner={onOpenOwner}
            onClose={() => setBrowserOpen(false)}
          />
        )}

        {/* Left Node Catalog Palette */}
        {leftSidebarPortalRef
          ? (leftSidebarPortalTarget
              ? createPortal(
                  <NodeLogicPalette
                    paletteCategory={paletteCategory}
                    paletteSearch={paletteSearch}
                    onChangeCategory={setPaletteCategory}
                    onChangeSearch={setPaletteSearch}
                    onAddNode={handleAddNodeFromPalette}
                    sharedSidebar
                  />,
                  leftSidebarPortalTarget,
                )
              : null)
          : (
              <NodeLogicPalette
                paletteCategory={paletteCategory}
                paletteSearch={paletteSearch}
                onChangeCategory={setPaletteCategory}
                onChangeSearch={setPaletteSearch}
                onAddNode={handleAddNodeFromPalette}
              />
            )}

        {/* Center Pan/Zoom Node-Wire Graph Canvas */}
        <div
          ref={stageRef}
          class={`nl-canvas-stage ${panDrag ? 'is-panning' : ''} ${spacePanHeld && !panDrag ? 'is-space-pan' : ''} ${marqueeDrag?.hasDragged ? 'is-marquee-selecting' : ''} ${isWireActivelyShown ? 'is-connecting' : ''}`}
          data-testid="node-logic-canvas"
          onContextMenu={(event) => {
            event.preventDefault();
            if (suppressContextMenuRef.current) {
              suppressContextMenuRef.current = false;
              return;
            }
            const target = event.target as HTMLElement | null;
            if (target?.closest('input, textarea, select')) return;
            const nodeCard = target?.closest<HTMLElement>('[data-logic-node-id]');
            const hitNodeId = nodeCard?.getAttribute('data-logic-node-id') ?? null;
            if (hitNodeId) {
              setSelectedNodeId(hitNodeId);
              if (!selectedNodeIds.includes(hitNodeId)) {
                setSelectedNodeIds([hitNodeId]);
              }
              setSelectedFrameId(null);
              setSelectedConnectionId(null);
            }
            setStageContextMenu({ x: event.clientX, y: event.clientY, nodeId: hitNodeId });
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 && event.button !== 1 && event.button !== 2) return;
            setPresetsOpen(false);
            setOpenGuideNodeId(null);
            setStageContextMenu(null);
            if (wirePatch) {
              setWirePatch(null);
              return;
            }
            const wantsPan =
              event.button === 1
              || event.button === 2
              || (event.button === 0 && (spacePanHeld || event.altKey));
            if (wantsPan) {
              if (event.button === 1 || event.button === 2) {
                event.preventDefault();
              }
              if (event.button === 2) {
                suppressContextMenuRef.current = false;
              }
              setPanDrag({
                pointerId: event.pointerId,
                startClientX: event.clientX,
                startClientY: event.clientY,
                originPanX: viewport.panX,
                originPanY: viewport.panY,
              });
              return;
            }
            const startWorld = screenToWorld(event.clientX, event.clientY);
            const baseSelection =
              selectedNodeIds.length > 0
                ? selectedNodeIds
                : selectedNodeId
                  ? [selectedNodeId]
                  : [];
            setSelectedFrameId(null);
            setSelectedConnectionId(null);
            if (!event.shiftKey) {
              setSelectedNodeId(null);
              setSelectedNodeIds([]);
            }
            setMarqueeDrag({
              pointerId: event.pointerId,
              startClientX: event.clientX,
              startClientY: event.clientY,
              startWorld,
              currentWorld: startWorld,
              hasDragged: false,
              additive: event.shiftKey,
              baseSelection,
            });
          }}
          onWheel={(event) => {
            if (event.ctrlKey || event.metaKey) {
              event.preventDefault();
              stepZoom(event.deltaY < 0 ? 'in' : 'out');
              return;
            }
            event.preventDefault();
            setViewport((current) => ({
              ...current,
              panX: Math.round(current.panX - event.deltaX),
              panY: Math.round(current.panY - event.deltaY),
            }));
          }}
        >
          {!activeGraph ? (
            <div class="nl-empty-state" data-testid="nl-empty-state">
              <div class="nl-empty-icon"><StudioIcon name="logicNodes" /></div>
              <strong>
                {effectiveOwnerContext.scope === 'component'
                  ? `No Node Logic for Component “${ownerBreadcrumb.ownerName}”`
                  : effectiveOwnerContext.scope === 'project'
                    ? 'No Project Logic Graphs Yet'
                    : `No Logic Graphs on Page “${ownerBreadcrumb.ownerName}”`}
              </strong>
              <p>
                {effectiveOwnerContext.scope === 'component'
                  ? `Logic created here belongs exclusively to Component “${ownerBreadcrumb.ownerName}” and runs independently per instance.`
                  : 'Connect visual events, state variables, branches, and live actions over your .flop AST.'}
              </p>
              <div class="nl-empty-actions">
                <button type="button" class="nl-primary-btn" onClick={handleLoadStarterFlow}>
                  {effectiveOwnerContext.scope === 'component'
                    ? 'Create Component Starter Flow'
                    : 'Load Starter Interaction Flow'}
                </button>
                <button type="button" class="nl-secondary-btn" onClick={handleCreateEmptyGraph}>
                  {effectiveOwnerContext.scope === 'component'
                    ? 'Create Blank Component Graph'
                    : 'Create Blank Graph'}
                </button>
              </div>
            </div>
          ) : (
            <NodeLogicCanvasWorld
              activeGraph={activeGraph}
              viewport={viewport}
              displayFrames={displayFrames}
              displayNodes={displayNodes}
              displayNodesById={displayNodesById}
              bakedFrameByChildId={bakedFrameByChildId}
              selectedFrameId={selectedFrameId}
              selectedNodeId={selectedNodeId}
              selectedNodeIds={selectedNodeIds}
              selectedConnectionId={selectedConnectionId}
              openGuideNodeId={openGuideNodeId}
              connectedPortKeys={connectedPortKeys}
              wirePatch={wirePatch}
              isWireActivelyShown={isWireActivelyShown}
              isUnpluggingWire={isUnpluggingWire}
              pendingWirePath={pendingWirePath}
              marqueeRect={marqueeRect}
              diagnosticsByNodeId={diagnosticsByNodeId}
              scopedAstNodes={scopedAstNodes}
              availableVariables={availableVariables}
              themes={designTokens.themes}
              animations={project.animations ?? []}
              pages={project.pages}
              components={project.components}
              onCommitGraphUpdate={commitGraphUpdate}
              onSelectFrameId={setSelectedFrameId}
              onSelectNodeId={setSelectedNodeId}
              onSelectNodeIds={setSelectedNodeIds}
              onSelectConnectionId={setSelectedConnectionId}
              onSetInspectorTab={setInspectorTab}
              onSetOpenGuideNodeId={setOpenGuideNodeId}
              onSetFrameDrag={setFrameDrag}
              onSetNodeDrag={setNodeDrag}
              onSetWireLiftCandidate={setWireLiftCandidate}
              onBakeFrame={handleBakeFrame}
              onUnbakeFrame={handleUnbakeFrame}
              onPortPointerDown={handlePortPointerDown}
              onPortClick={handlePortClick}
            />
          )}

          {openNodeGuide && openGuideNode && (
            <NodeLogicGuidePopover
              guide={openNodeGuide}
              onClose={() => setOpenGuideNodeId(null)}
            />
          )}

          {isWireActivelyShown && wirePatch && (
            <div class={`nl-wire-banner ${isUnpluggingWire ? 'is-unplugging' : ''}`} role="status">
              {wirePatch.detachedConnection
                ? wirePatch.snapTarget
                  ? 'Release to re-patch wire onto highlighted port'
                  : 'Release on empty canvas to disconnect wire · Drag onto a port to re-patch'
                : wirePatch.snapTarget
                  ? 'Release to connect wire'
                  : wirePatch.mode === 'drag'
                    ? 'Drag onto a highlighted compatible port to connect · Release on canvas to cancel'
                    : 'Click a highlighted compatible port to connect · Press Escape to cancel'}
            </div>
          )}
        </div>

        {/* Set Layer visual editing shares the right inspector dock. */}
        {rightSidebarPortalRef
          ? (rightSidebarPortalTarget
              ? createPortal(
                  <>
                    {activeTransformPreviewTarget && activeGraph && (
                      <NodeLogicTransformPreview
              document={scopedPreviewDocument}
              components={project.components}
              assets={project.assets}
              tokens={designTokens}
              logicNode={activeTransformPreviewTarget.node}
              multiActionTargetId={activeTransformPreviewTarget.targetId}
              multiActionPropId={activeTransformPreviewTarget.propId}
              resolvedTargetNodeId={activeTransformPreviewTarget.resolvedTargetNodeId}
              ownerLabel={ownerBreadcrumb.ownerName}
              snapProfile={activeGraph.scope === 'component' ? 'component' : 'main'}
              onUpdateNodeData={(nodeId, patch) => {
                commitGraphUpdate(updateNodeDataInGraph(activeGraph, nodeId, patch), 'Update transform visually in canvas preview');
              }}
              onClose={() => setTransformPreviewNodeId(null)}
            />
                    )}
                    {nodeLogicInspector}
                  </>,
                  rightSidebarPortalTarget,
                )
              : null)
          : (
              <>
                {activeTransformPreviewTarget && activeGraph && (
                  <NodeLogicTransformPreview
              document={scopedPreviewDocument}
              components={project.components}
              assets={project.assets}
              tokens={designTokens}
              logicNode={activeTransformPreviewTarget.node}
              multiActionTargetId={activeTransformPreviewTarget.targetId}
              multiActionPropId={activeTransformPreviewTarget.propId}
              resolvedTargetNodeId={activeTransformPreviewTarget.resolvedTargetNodeId}
              ownerLabel={ownerBreadcrumb.ownerName}
              snapProfile={activeGraph.scope === 'component' ? 'component' : 'main'}
              onUpdateNodeData={(nodeId, patch) => {
                commitGraphUpdate(updateNodeDataInGraph(activeGraph, nodeId, patch), 'Update transform visually in canvas preview');
              }}
              onClose={() => setTransformPreviewNodeId(null)}
            />
                )}
                {nodeLogicInspector}
              </>
            )}
      </div>
      {stageContextMenu && (
        <StudioContextMenu
          open={true}
          x={stageContextMenu.x}
          y={stageContextMenu.y}
          ariaLabel="Node Logic actions"
          testId="node-logic-context-menu"
          onClose={() => setStageContextMenu(null)}
          items={buildNodeLogicContextMenuItems({
            stageContextMenu,
            activeGraph,
            commitGraphUpdate,
            setSelectedNodeId,
            setSelectedNodeIds,
            handleCreateOrWrapFrame,
            handleAddNodeFromPalette,
            handleAutoArrange,
            handleFitView,
            handleResetZoom: () => setViewport((current) => ({ ...current, zoom: 1 })),
          })}
        />
      )}
    </div>
  );
}
