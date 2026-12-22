import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import type { ComponentDefinition, DesignNode, FolioPage, PrototypeScopeAST } from '../../core/document/types';
import type { EditorTarget } from '../editorContext';
import type { PrototypeNodeOverride } from '../../engines/prototype/runtime';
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
  focusedNodes: readonly DesignNode[];
  pageRuntimeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  componentRuntimeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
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
  };
  secondaryHostProps: {
    prototypeCanvasVisible: boolean;
    onTogglePrototypeCanvas: () => void;
    componentNodeOverrides: Readonly<Record<string, PrototypeNodeOverride>>;
    componentPrototypeMode: PrototypeCanvasMode;
    componentEditingStateLabel: string | null;
    onComponentPrototypeModeChange: (mode: PrototypeCanvasMode) => void;
    onResetComponentPrototypePreview: () => void;
    onComponentCanvasFocus: () => void;
    onSelectPrototypeStatePreview: (scopeId: string, stateId: string) => void;
  };
}

export function usePrototypeCanvasWorkspaceBridge({
  activeEditorId,
  activePage,
  components,
  editingComponentId,
  focusedNodes,
  pageRuntimeOverrides,
  componentRuntimeOverrides,
}: PrototypeCanvasWorkspaceBridgeOptions): PrototypeCanvasWorkspaceBridge {
  const componentOwner = editingComponentId
    ? components.find((component) => component.id === editingComponentId) ?? null
    : null;
  const [visibilityByScope, setVisibilityByScope] = useState<Record<string, boolean>>(readVisibilityByScope);
  const [uiMemoryByScope, setUiMemoryByScope] = useState<Record<string, PrototypeScopeUiMemory>>(
    readPrototypeScopeUiMemory,
  );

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

  const updateScopeMemory = useCallback((
    scopeId: string,
    patch: Partial<PrototypeScopeUiMemory>,
  ) => {
    setUiMemoryByScope((current) => updatePrototypeScopeUiMemory(current, scopeId, patch));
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

  const pageMemory = uiMemoryByScope[pageScopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
  const componentMemory = componentScopeId
    ? uiMemoryByScope[componentScopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY
    : DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;

  const pageNodeOverrides = useMemo(() => ({
    ...(pageRuntimeOverrides ?? {}),
    ...resolveStateOverrides(activePage.prototypeScope, pageMemory.editPreviewStateId),
    ...Object.fromEntries(pageMemory.autoRevealNodeIds.map((nodeId) => [nodeId, { visible: true }])),
  }), [pageRuntimeOverrides, activePage.prototypeScope, pageMemory]);

  const componentNodeOverrides = useMemo(() => ({
    ...(componentRuntimeOverrides ?? {}),
    ...resolveStateOverrides(componentOwner?.prototypeScope, componentMemory.editPreviewStateId),
    ...Object.fromEntries(componentMemory.autoRevealNodeIds.map((nodeId) => [nodeId, { visible: true }])),
  }), [componentRuntimeOverrides, componentOwner?.prototypeScope, componentMemory]);

  const pageEditingStateLabel = pageMemory.mode === 'edit' && pageMemory.editPreviewStateId
    ? activePage.prototypeScope?.states[pageMemory.editPreviewStateId]?.name ?? null
    : null;
  const componentEditingStateLabel = componentMemory.mode === 'edit' && componentMemory.editPreviewStateId
    ? componentOwner?.prototypeScope?.states[componentMemory.editPreviewStateId]?.name ?? null
    : null;

  const setPageMode = useCallback((mode: PrototypeCanvasMode) => {
    updateScopeMemory(pageScopeId, { mode });
  }, [pageScopeId, updateScopeMemory]);
  const setComponentMode = useCallback((mode: PrototypeCanvasMode) => {
    if (componentScopeId) updateScopeMemory(componentScopeId, { mode });
  }, [componentScopeId, updateScopeMemory]);
  const resetPagePreview = useCallback(() => {
    updateScopeMemory(pageScopeId, { editPreviewStateId: null });
  }, [pageScopeId, updateScopeMemory]);
  const resetComponentPreview = useCallback(() => {
    if (componentScopeId) updateScopeMemory(componentScopeId, { editPreviewStateId: null });
  }, [componentScopeId, updateScopeMemory]);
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
    updateScopeMemory(scopeId, { editPreviewStateId: stateId });
  }, [updateScopeMemory]);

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
    resetPagePreview,
    resetComponentPreview,
    clearPageAutoReveal,
    clearComponentAutoReveal,
    handleLayerTreeSelect,
    mainCanvasProps: {
      nodeOverrides: pageNodeOverrides,
      prototypeMode: pageMemory.mode,
      editingStateLabel: pageEditingStateLabel,
      onPrototypeModeChange: setPageMode,
      onResetPrototypePreview: resetPagePreview,
    },
    secondaryHostProps: {
      prototypeCanvasVisible: visible,
      onTogglePrototypeCanvas: toggleVisibility,
      componentNodeOverrides,
      componentPrototypeMode: componentMemory.mode,
      componentEditingStateLabel,
      onComponentPrototypeModeChange: setComponentMode,
      onResetComponentPrototypePreview: resetComponentPreview,
      onComponentCanvasFocus: clearComponentAutoReveal,
      onSelectPrototypeStatePreview: selectStatePreview,
    },
  };
}
