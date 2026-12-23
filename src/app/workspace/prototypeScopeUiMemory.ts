export type PrototypeCanvasMode = 'edit' | 'interact';

export interface PrototypeScopeUiMemory {
  mode: PrototypeCanvasMode;
  editPreviewStateId: string | null;
  /** Prototype graph viewport and selection are editor-only, never serialized to .flop. */
  graphPanX: number;
  graphPanY: number;
  graphZoom: number;
  selectedStateId: string | null;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  inspectorOpen: boolean;
  autoRevealNodeIds: string[];
}

export type PrototypeScopeUiMemoryMap = Readonly<Record<string, PrototypeScopeUiMemory>>;

export const DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY: PrototypeScopeUiMemory = Object.freeze({
  mode: 'edit',
  editPreviewStateId: null,
  graphPanX: 0,
  graphPanY: 0,
  graphZoom: 1,
  selectedStateId: null,
  selectedNodeId: null,
  selectedEdgeId: null,
  inspectorOpen: true,
  autoRevealNodeIds: Object.freeze([]) as unknown as string[],
});

export function parsePrototypeScopeUiMemory(raw: string | null | undefined): Record<string, PrototypeScopeUiMemory> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, PrototypeScopeUiMemory> = {};
    for (const [scopeId, value] of Object.entries(parsed)) {
      if (!scopeId || scopeId.length > 256 || !value || typeof value !== 'object' || Array.isArray(value)) continue;
      const record = value as Record<string, unknown>;
      const autoRevealNodeIds = Array.isArray(record.autoRevealNodeIds)
        ? [...new Set(record.autoRevealNodeIds.filter((id): id is string =>
            typeof id === 'string' && id.length > 0 && id.length <= 128,
          ))].slice(0, 512)
        : [];
      result[scopeId] = {
        mode: record.mode === 'interact' ? 'interact' : 'edit',
        editPreviewStateId: typeof record.editPreviewStateId === 'string' && record.editPreviewStateId.length <= 128
          ? record.editPreviewStateId
          : null,
        graphPanX: typeof record.graphPanX === 'number' && Number.isFinite(record.graphPanX)
          ? Math.max(-100000, Math.min(100000, record.graphPanX))
          : 0,
        graphPanY: typeof record.graphPanY === 'number' && Number.isFinite(record.graphPanY)
          ? Math.max(-100000, Math.min(100000, record.graphPanY))
          : 0,
        graphZoom: typeof record.graphZoom === 'number' && Number.isFinite(record.graphZoom)
          ? Math.max(0.25, Math.min(2.5, record.graphZoom))
          : 1,
        selectedStateId: typeof record.selectedStateId === 'string' && record.selectedStateId.length <= 128
          ? record.selectedStateId
          : null,
        selectedNodeId: typeof record.selectedNodeId === 'string' && record.selectedNodeId.length <= 128
          ? record.selectedNodeId
          : null,
        selectedEdgeId: typeof record.selectedEdgeId === 'string' && record.selectedEdgeId.length <= 128
          ? record.selectedEdgeId
          : null,
        inspectorOpen: record.inspectorOpen !== false,
        autoRevealNodeIds,
      };
    }
    return result;
  } catch {
    return {};
  }
}

export function readPrototypeScopeUiMemory(): Record<string, PrototypeScopeUiMemory> {
  try {
    return parsePrototypeScopeUiMemory(localStorage.getItem('folio.prototype-canvas.editor-memory.v1'));
  } catch {
    return {};
  }
}

export function updatePrototypeScopeUiMemory(
  current: PrototypeScopeUiMemoryMap,
  scopeId: string,
  patch: Partial<PrototypeScopeUiMemory>,
): Record<string, PrototypeScopeUiMemory> {
  if (!scopeId || scopeId.length > 256) return { ...current };
  const previous = current[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
  const next: PrototypeScopeUiMemory = {
    mode: patch.mode === 'interact' || patch.mode === 'edit' ? patch.mode : previous.mode,
    editPreviewStateId: patch.editPreviewStateId === undefined
      ? previous.editPreviewStateId
      : typeof patch.editPreviewStateId === 'string' && patch.editPreviewStateId.length <= 128
        ? patch.editPreviewStateId
        : null,
    graphPanX: patch.graphPanX === undefined ? previous.graphPanX
      : Number.isFinite(patch.graphPanX) ? Math.max(-100000, Math.min(100000, patch.graphPanX)) : 0,
    graphPanY: patch.graphPanY === undefined ? previous.graphPanY
      : Number.isFinite(patch.graphPanY) ? Math.max(-100000, Math.min(100000, patch.graphPanY)) : 0,
    graphZoom: patch.graphZoom === undefined ? previous.graphZoom
      : Number.isFinite(patch.graphZoom) ? Math.max(0.25, Math.min(2.5, patch.graphZoom)) : 1,
    selectedStateId: patch.selectedStateId === undefined ? previous.selectedStateId
      : typeof patch.selectedStateId === 'string' && patch.selectedStateId.length <= 128 ? patch.selectedStateId : null,
    selectedNodeId: patch.selectedNodeId === undefined ? previous.selectedNodeId
      : typeof patch.selectedNodeId === 'string' && patch.selectedNodeId.length <= 128 ? patch.selectedNodeId : null,
    selectedEdgeId: patch.selectedEdgeId === undefined ? previous.selectedEdgeId
      : typeof patch.selectedEdgeId === 'string' && patch.selectedEdgeId.length <= 128 ? patch.selectedEdgeId : null,
    inspectorOpen: patch.inspectorOpen === undefined ? previous.inspectorOpen : patch.inspectorOpen === true,
    autoRevealNodeIds: patch.autoRevealNodeIds === undefined
      ? [...previous.autoRevealNodeIds]
      : [...new Set(patch.autoRevealNodeIds.filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 128))].slice(0, 512),
  };
  const unchanged =
    Object.prototype.hasOwnProperty.call(current, scopeId) &&
    previous.mode === next.mode &&
    previous.editPreviewStateId === next.editPreviewStateId &&
    previous.graphPanX === next.graphPanX &&
    previous.graphPanY === next.graphPanY &&
    previous.graphZoom === next.graphZoom &&
    previous.selectedStateId === next.selectedStateId &&
    previous.selectedNodeId === next.selectedNodeId &&
    previous.selectedEdgeId === next.selectedEdgeId &&
    previous.inspectorOpen === next.inspectorOpen &&
    previous.autoRevealNodeIds.length === next.autoRevealNodeIds.length &&
    previous.autoRevealNodeIds.every((nodeId, index) => nodeId === next.autoRevealNodeIds[index]);
  if (unchanged) return current as Record<string, PrototypeScopeUiMemory>;
  return { ...current, [scopeId]: next };
}
