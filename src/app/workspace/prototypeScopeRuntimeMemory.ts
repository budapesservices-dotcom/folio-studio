export type PrototypeCanvasMode = 'edit' | 'interact';
export interface PrototypeScopeRuntimeMemory {
  mode: PrototypeCanvasMode;
  editPreviewStateId: string | null;
  autoRevealNodeIds: string[];
}
export type PrototypeScopeRuntimeMemoryMap = Readonly<Record<string, PrototypeScopeRuntimeMemory>>;
export const DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY: PrototypeScopeRuntimeMemory = Object.freeze({
  mode: 'edit', editPreviewStateId: null, autoRevealNodeIds: Object.freeze([]) as unknown as string[],
});
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export function parsePrototypeScopeRuntimeMemory(raw: string | null | undefined): Record<string, PrototypeScopeRuntimeMemory> {
  if (!raw) return {};
  try {
    const input: unknown = JSON.parse(raw);
    if (!isRecord(input)) return {};
    return Object.fromEntries(Object.entries(input).flatMap(([scopeId, value]) => {
      if (!scopeId || scopeId.length > 256 || !isRecord(value)) return [];
      const ids = Array.isArray(value.autoRevealNodeIds)
        ? [...new Set(value.autoRevealNodeIds.filter((id): id is string => typeof id === 'string' && !!id && id.length <= 128))].slice(0, 512)
        : [];
      return [[scopeId, {
        mode: value.mode === 'interact' ? 'interact' as const : 'edit' as const,
        editPreviewStateId: typeof value.editPreviewStateId === 'string' && value.editPreviewStateId.length <= 128
          ? value.editPreviewStateId : null,
        autoRevealNodeIds: ids,
      }]];
    }));
  } catch { return {}; }
}

export function readPrototypeScopeRuntimeMemory(): Record<string, PrototypeScopeRuntimeMemory> {
  try {
    const current = localStorage.getItem('folio.prototype-canvas.runtime-memory.v1');
    if (current) return parsePrototypeScopeRuntimeMemory(current);
    const legacy = localStorage.getItem('folio.prototype-canvas.editor-memory.v1');
    const memory = parsePrototypeScopeRuntimeMemory(legacy);
    if (legacy) localStorage.setItem('folio.prototype-canvas.runtime-memory.v1', JSON.stringify(memory));
    return memory;
  } catch { return {}; }
}

export function updatePrototypeScopeRuntimeMemory(
  current: PrototypeScopeRuntimeMemoryMap,
  scopeId: string,
  patch: Partial<PrototypeScopeRuntimeMemory>,
): Record<string, PrototypeScopeRuntimeMemory> {
  if (!scopeId || scopeId.length > 256) return { ...current };
  const previous = current[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY;
  const next = {
    mode: patch.mode === 'interact' || patch.mode === 'edit' ? patch.mode : previous.mode,
    editPreviewStateId: patch.editPreviewStateId === undefined ? previous.editPreviewStateId
      : typeof patch.editPreviewStateId === 'string' && patch.editPreviewStateId.length <= 128 ? patch.editPreviewStateId : null,
    autoRevealNodeIds: patch.autoRevealNodeIds === undefined ? previous.autoRevealNodeIds
      : [...new Set(patch.autoRevealNodeIds.filter((id) => typeof id === 'string' && !!id && id.length <= 128))].slice(0, 512),
  };
  if (current[scopeId] && previous.mode === next.mode &&
      previous.editPreviewStateId === next.editPreviewStateId &&
      previous.autoRevealNodeIds.length === next.autoRevealNodeIds.length &&
      previous.autoRevealNodeIds.every((id, index) => id === next.autoRevealNodeIds[index])) return current as Record<string, PrototypeScopeRuntimeMemory>;
  const result = { ...current, [scopeId]: next };
  try { localStorage.setItem('folio.prototype-canvas.runtime-memory.v1', JSON.stringify(result)); } catch { /* best effort */ }
  return result;
}
