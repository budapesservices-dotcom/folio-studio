export type PrototypeCanvasMode = 'edit' | 'interact';

export interface PrototypeScopeUiMemory {
  mode: PrototypeCanvasMode;
  editPreviewStateId: string | null;
  autoRevealNodeIds: string[];
}

export type PrototypeScopeUiMemoryMap = Readonly<Record<string, PrototypeScopeUiMemory>>;

export const DEFAULT_PROTOTYPE_SCOPE_UI_MEMORY: PrototypeScopeUiMemory = Object.freeze({
  mode: 'edit',
  editPreviewStateId: null,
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
    autoRevealNodeIds: patch.autoRevealNodeIds === undefined
      ? [...previous.autoRevealNodeIds]
      : [...new Set(patch.autoRevealNodeIds.filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 128))].slice(0, 512),
  };
  const unchanged =
    Object.prototype.hasOwnProperty.call(current, scopeId) &&
    previous.mode === next.mode &&
    previous.editPreviewStateId === next.editPreviewStateId &&
    previous.autoRevealNodeIds.length === next.autoRevealNodeIds.length &&
    previous.autoRevealNodeIds.every((nodeId, index) => nodeId === next.autoRevealNodeIds[index]);
  if (unchanged) return current as Record<string, PrototypeScopeUiMemory>;
  return { ...current, [scopeId]: next };
}
