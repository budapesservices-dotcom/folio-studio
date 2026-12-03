import type { DesignNode } from '../../core/document/types';

export function escapeJsxText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\{/g, '&#123;')
    .replace(/\}/g, '&#125;');
}

export function escapeTsString(value: string): string {
  return JSON.stringify(value);
}

export function escapeCssAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\r\n]/g, ' ');
}

export function hasVisibleTextContent(
  node: DesignNode,
  childrenByParent: ReadonlyMap<string | null, readonly DesignNode[]>,
): boolean {
  if (!node.visible) return false;
  if (node.type === 'text' && node.text.trim().length > 0) return true;
  if (node.type === 'image' && (node.alt?.trim().length ?? 0) > 0) return true;
  const children = childrenByParent.get(node.id);
  if (!children) return false;
  for (const child of children) {
    if (hasVisibleTextContent(child, childrenByParent)) return true;
  }
  return false;
}

export function buildInteractiveKeyboardAttr(options: {
  readonly eventKind: 'click' | 'double-click';
  readonly isScopedComponent: boolean;
  readonly idExpr: string;
  readonly disabledExpr?: string;
}): string {
  const { eventKind, isScopedComponent, idExpr, disabledExpr } = options;
  const disabledGuard = disabledExpr ? `if (${disabledExpr}) return; ` : '';
  const triggerCall = isScopedComponent
    ? `onLogicEvent(${escapeTsString(eventKind)}, ${idExpr})`
    : `runLogicTrigger(${escapeTsString(eventKind)}, ${idExpr})`;
  const body = `(ev: { key: string; preventDefault: () => void }) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); ${disabledGuard}${triggerCall}; } }`;
  return isScopedComponent
    ? `onKeyDown={onLogicEvent ? ${body} : undefined}`
    : `onKeyDown={${body}}`;
}
