/** Editor-only graph memory; never serialized into the .flop AST. */
export interface PrototypeScopeUiMemory {
  graphPanX: number;
  graphPanY: number;
  graphZoom: number;
  selectedStateId: string | null;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  inspectorOpen: boolean;
}

export type PrototypeScopeUiMemoryMap = Readonly<Record<string, PrototypeScopeUiMemory>>;

export const DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY: PrototypeScopeUiMemory = Object.freeze({
  graphPanX: 0,
  graphPanY: 0,
  graphZoom: 1,
  selectedStateId: null,
  selectedNodeId: null,
  selectedEdgeId: null,
  inspectorOpen: false,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const bounded = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
const optionalId = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 && value.length <= 128 ? value : null;

function normalizeMemory(value: unknown): PrototypeScopeUiMemory {
  const record = isRecord(value) ? value : {};
  return {
    graphPanX: bounded(record.graphPanX, 0, -100000, 100000),
    graphPanY: bounded(record.graphPanY, 0, -100000, 100000),
    graphZoom: bounded(record.graphZoom, 1, 0.25, 2.5),
    selectedStateId: optionalId(record.selectedStateId),
    selectedNodeId: optionalId(record.selectedNodeId),
    selectedEdgeId: optionalId(record.selectedEdgeId),
    inspectorOpen: record.inspectorOpen === true,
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
    const current = localStorage.getItem('folio.prototype-canvas.graph-ui-memory.v1');
    const stored = current
      ? parsePrototypeScopeUiMemory(current)
      : parsePrototypeScopeUiMemory(localStorage.getItem('folio.prototype-canvas.editor-memory.v1'));
    // Inspector visibility is transient: reopening the workspace must never cover
    // the design canvas merely because an older session left the inspector open.
    const memory = Object.fromEntries(
      Object.entries(stored).map(([scopeId, value]) => [scopeId, { ...value, inspectorOpen: false }]),
    );
    if (!current && Object.keys(memory).length > 0) {
      localStorage.setItem('folio.prototype-canvas.graph-ui-memory.v1', JSON.stringify(memory));
    }
    return memory;
  } catch {
    return {};
  }
}

export function writePrototypeScopeUiMemory(memory: PrototypeScopeUiMemoryMap): void {
  try {
    localStorage.setItem('folio.prototype-canvas.graph-ui-memory.v1', JSON.stringify(memory));
  } catch {
    // Graph UI memory is best-effort and never blocks project editing.
  }
}

export function updatePrototypeScopeUiMemory(
  current: PrototypeScopeUiMemoryMap,
  scopeId: string,
  patch: Partial<PrototypeScopeUiMemory>,
): Record<string, PrototypeScopeUiMemory> {
  if (!scopeId || scopeId.length > 256) return { ...current };
  const previous = current[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY;
  const next = normalizeMemory({ ...previous, ...patch });
  if (Object.keys(next).every((key) =>
    Object.is(next[key as keyof PrototypeScopeUiMemory], previous[key as keyof PrototypeScopeUiMemory]),
  ) && Object.prototype.hasOwnProperty.call(current, scopeId)) return current as Record<string, PrototypeScopeUiMemory>;
  const result = { ...current, [scopeId]: next };
  writePrototypeScopeUiMemory(result);
  return result;
}
