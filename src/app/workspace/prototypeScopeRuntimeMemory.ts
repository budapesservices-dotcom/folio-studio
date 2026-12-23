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
  !!value && typeof value === 'object' && !Array.isArray(value);
const cleanIds = (value: unknown): string[] => Array.isArray(value)
  ? [...new Set(value.filter((id): id is string => typeof id === 'string' && !!id && id.length <= 128))].slice(0, 512)
  : [];

export function parsePrototypeScopeRuntimeMemory(raw: string | null | undefined): Record<string, PrototypeScopeRuntimeMemory> {
  try {
    const input: unknown = raw ? JSON.parse(raw) : null;
    if (!isRecord(input)) return {};
    return Object.fromEntries(Object.entries(input).flatMap(([id, value]) => !id || id.length > 256 || !isRecord(value)
      ? []
      : [[id, {
          mode: value.mode === 'interact' ? 'interact' as const : 'edit' as const,
          editPreviewStateId: typeof value.editPreviewStateId === 'string' && value.editPreviewStateId.length <= 128
            ? value.editPreviewStateId : null,
          autoRevealNodeIds: cleanIds(value.autoRevealNodeIds),
        }]],
    ));
  } catch { return {}; }
}

export function readPrototypeScopeRuntimeMemory(): Record<string, PrototypeScopeRuntimeMemory> {
  try {
    const key = 'folio.prototype-canvas.runtime-memory.v1';
    const current = localStorage.getItem(key);
    if (current) return parsePrototypeScopeRuntimeMemory(current);
    const legacy = localStorage.getItem('folio.prototype-canvas.editor-memory.v1');
    const migrated = parsePrototypeScopeRuntimeMemory(legacy);
    if (legacy) localStorage.setItem(key, JSON.stringify(migrated));
    return migrated;
  } catch { return {}; }
}

export function updatePrototypeScopeRuntimeMemory(
  current: PrototypeScopeRuntimeMemoryMap, scopeId: string, patch: Partial<PrototypeScopeRuntimeMemory>,
): Record<string, PrototypeScopeRuntimeMemory> {
  if (!scopeId || scopeId.length > 256) return { ...current };
  const old = current[scopeId] ?? DEFAULT_PROTOTYPE_SCOPE_RUNTIME_MEMORY;
  const next: PrototypeScopeRuntimeMemory = {
    mode: patch.mode === 'interact' || patch.mode === 'edit' ? patch.mode : old.mode,
    editPreviewStateId: patch.editPreviewStateId === undefined ? old.editPreviewStateId
      : typeof patch.editPreviewStateId === 'string' && patch.editPreviewStateId.length <= 128 ? patch.editPreviewStateId : null,
    autoRevealNodeIds: patch.autoRevealNodeIds === undefined ? old.autoRevealNodeIds : cleanIds(patch.autoRevealNodeIds),
  };
  if (current[scopeId] && old.mode === next.mode && old.editPreviewStateId === next.editPreviewStateId &&
      old.autoRevealNodeIds.length === next.autoRevealNodeIds.length &&
      old.autoRevealNodeIds.every((id, i) => id === next.autoRevealNodeIds[i])) return current as Record<string, PrototypeScopeRuntimeMemory>;
  const result = { ...current, [scopeId]: next };
  try { localStorage.setItem('folio.prototype-canvas.runtime-memory.v1', JSON.stringify(result)); } catch { /* best effort */ }
  return result;
}


export function createPrototypeScopeRuntimeMemoryStore(
  initialMemory: PrototypeScopeRuntimeMemoryMap = {},
) {
  let memory = { ...readPrototypeScopeRuntimeMemory(), ...initialMemory };
  if (Object.keys(initialMemory).length > 0) {
    try { localStorage.setItem('folio.prototype-canvas.runtime-memory.v1', JSON.stringify(memory)); } catch { /* best effort */ }
  }
  return {
    getSnapshot: () => memory,
    update: (scopeId: string, patch: Partial<PrototypeScopeRuntimeMemory>) => {
      memory = updatePrototypeScopeRuntimeMemory(memory, scopeId, patch);
      return memory;
    },
  };
}
