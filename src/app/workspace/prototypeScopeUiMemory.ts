export type PrototypeCanvasMode = 'edit' | 'interact';

export interface PrototypeScopeUiMemory {
  mode: PrototypeCanvasMode;
  editPreviewStateId: string | null;
  /** Graph position and selection stay editor-only and are never serialized to .flop. */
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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const bounded = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
const optionalId = (value: unknown, fallback: string | null): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= 128 ? value
    : value === null ? null : fallback;

function normalizeMemory(
  value: unknown,
  fallback: PrototypeScopeUiMemory = DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY,
): PrototypeScopeUiMemory {
  const record = isRecord(value) ? value : {};
  const autoRevealNodeIds = Array.isArray(record.autoRevealNodeIds)
    ? [...new Set(record.autoRevealNodeIds.filter((id): id is string =>
        typeof id === 'string' && id.length > 0 && id.length <= 128,
      ))].slice(0, 512)
    : fallback.autoRevealNodeIds;
  const sameIds = autoRevealNodeIds.length === fallback.autoRevealNodeIds.length &&
    autoRevealNodeIds.every((id, index) => id === fallback.autoRevealNodeIds[index]);
  return {
    mode: record.mode === undefined ? fallback.mode : record.mode === 'interact' ? 'interact' : 'edit',
    editPreviewStateId: record.editPreviewStateId === undefined
      ? fallback.editPreviewStateId : optionalId(record.editPreviewStateId, fallback.editPreviewStateId),
    graphPanX: bounded(record.graphPanX, fallback.graphPanX, -100000, 100000),
    graphPanY: bounded(record.graphPanY, fallback.graphPanY, -100000, 100000),
    graphZoom: bounded(record.graphZoom, fallback.graphZoom, 0.25, 2.5),
    selectedStateId: record.selectedStateId === undefined
      ? fallback.selectedStateId : optionalId(record.selectedStateId, fallback.selectedStateId),
    selectedNodeId: record.selectedNodeId === undefined
      ? fallback.selectedNodeId : optionalId(record.selectedNodeId, fallback.selectedNodeId),
    selectedEdgeId: record.selectedEdgeId === undefined
      ? fallback.selectedEdgeId : optionalId(record.selectedEdgeId, fallback.selectedEdgeId),
    inspectorOpen: record.inspectorOpen === undefined ? fallback.inspectorOpen : record.inspectorOpen === true,
    autoRevealNodeIds: sameIds ? fallback.autoRevealNodeIds : autoRevealNodeIds,
  };
}

export function parsePrototypeScopeUiMemory(raw: string | null | undefined): Record<string, PrototypeScopeUiMemory> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return {};
    const result: Record<string, PrototypeScopeUiMemory> = {};
    for (const [scopeId, value] of Object.entries(parsed)) {
      if (scopeId && scopeId.length <= 256 && isRecord(value)) result[scopeId] = normalizeMemory(value);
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
  const next = normalizeMemory({ ...previous, ...patch }, previous);
  const unchanged = Object.keys(next).every((key) =>
    Object.is(next[key as keyof PrototypeScopeUiMemory], previous[key as keyof PrototypeScopeUiMemory]),
  );
  return unchanged && Object.prototype.hasOwnProperty.call(current, scopeId)
    ? current as Record<string, PrototypeScopeUiMemory>
    : { ...current, [scopeId]: next };
}
