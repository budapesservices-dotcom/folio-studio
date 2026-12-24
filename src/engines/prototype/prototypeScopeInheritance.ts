import type { PrototypeParentScopeInheritance } from '../../core/document/types';
import { MAX_LOGIC_EXECUTION_STEPS } from './runtimeTypes';

export interface PrototypeScopeRuntimeContext {
  readonly instancePath: string;
  readonly activeStateId: string;
  readonly channels: Readonly<Record<string, number>>;
  /** Ordered root -> immediate-parent instance paths. */
  readonly ancestry: readonly string[];
}

export interface PrototypeScopeInheritanceInput {
  readonly childInstancePath: string;
  readonly childStateIds: ReadonlySet<string>;
  readonly localActiveStateId?: string;
  readonly defaultStateId: string;
  readonly localChannels: Readonly<Record<string, number>>;
  readonly parent: PrototypeScopeRuntimeContext | null;
  readonly inheritance?: PrototypeParentScopeInheritance;
}

export type PrototypeScopeInheritanceResult =
  | {
      readonly ok: true;
      readonly activeStateId: string;
      readonly channels: Readonly<Record<string, number>>;
      readonly ancestry: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: 'cycle' | 'step-budget' | 'invalid-context';
    };

/**
 * Resolves one child scope from its immediate runtime parent.
 *
 * Component definitions are shared; callers must supply the concrete instance path
 * on every invocation. The function only returns fresh immutable value snapshots,
 * so sibling instances cannot share mutable channel/state objects.
 */
export function resolvePrototypeParentScopeInheritance(
  input: PrototypeScopeInheritanceInput,
): PrototypeScopeInheritanceResult {
  const { childInstancePath, childStateIds, localActiveStateId, localChannels, parent, inheritance } = input;
  if (!childInstancePath.trim() ||
      (localActiveStateId !== undefined && !childStateIds.has(localActiveStateId)) ||
      !childStateIds.has(input.defaultStateId)) {
    return { ok: false, reason: 'invalid-context' };
  }

  const local = Object.fromEntries(
    Object.entries(localChannels).filter(([, value]) => Number.isFinite(value)),
  );
  const parentPath = parent?.instancePath.trim() ?? '';
  if (parent && (!parentPath || parentPath === childInstancePath ||
      parent.ancestry.includes(childInstancePath) ||
      new Set(parent.ancestry).size !== parent.ancestry.length ||
      parent.ancestry.includes(parentPath))) {
    return { ok: false, reason: 'cycle' };
  }
  if (parent && parent.ancestry.length + 1 > MAX_LOGIC_EXECUTION_STEPS) {
    return { ok: false, reason: 'step-budget' };
  }
  if (!inheritance || !parent) {
    return {
      ok: true,
      activeStateId: localActiveStateId ?? input.defaultStateId,
      channels: local,
      ancestry: parent ? [...parent.ancestry, parentPath] : [],
    };
  }

  let inheritedStateId: string | undefined;
  if (inheritance.inheritActiveState) {
    const mapped = inheritance.stateMap?.[parent.activeStateId];
    const candidate = mapped ?? parent.activeStateId;
    if (childStateIds.has(candidate)) inheritedStateId = candidate;
  }

  const inheritedChannels: Record<string, number> = {};
  for (const channel of inheritance.channels) {
    const value = parent.channels[channel];
    if (typeof value === 'number' && Number.isFinite(value)) {
      inheritedChannels[channel] = value;
    }
  }

  return {
    ok: true,
    // Local child state always wins; inherited state is used only when child has no local state.
    activeStateId: localActiveStateId ?? inheritedStateId ?? input.defaultStateId,
    channels: { ...inheritedChannels, ...local },
    ancestry: [...parent.ancestry, parentPath],
  };
}

/** Pure validator helper for a concrete runtime parent chain. */
export function validatePrototypeScopeInheritancePath(
  childInstancePath: string,
  parentAncestry: readonly string[],
  immediateParentPath: string,
): boolean {
  if (!childInstancePath.trim() || !immediateParentPath.trim()) return false;
  if (parentAncestry.length + 1 > MAX_LOGIC_EXECUTION_STEPS) return false;
  if (new Set(parentAncestry).size !== parentAncestry.length) return false;
  if (parentAncestry.includes(immediateParentPath)) return false;
  if (parentAncestry.includes(childInstancePath) || immediateParentPath === childInstancePath) return false;
  return true;
}
