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

export interface VariantVisibilityRule {
  readonly propName: string;
  readonly optionLabel: string;
  readonly visible: boolean;
}

/**
 * Compiles ordered variant visibility rules for a single node into a concise,
 * deterministic TypeScript boolean expression (`true` = hidden, `false` = visible)
 * with identical semantics to sequentially applying each rule over `baseVisible`.
 */
export function buildVariantHiddenExpression(
  baseVisible: boolean,
  rules: readonly VariantVisibilityRule[],
): string {
  // Group contiguous rules by axis propName (matching variantAxes iteration order).
  const axisGroups: Array<{
    propName: string;
    byOption: Map<string, boolean>;
  }> = [];
  for (const rule of rules) {
    const prev = axisGroups[axisGroups.length - 1];
    if (prev && prev.propName === rule.propName) {
      prev.byOption.set(rule.optionLabel, rule.visible);
    } else {
      axisGroups.push({
        propName: rule.propName,
        byOption: new Map([[rule.optionLabel, rule.visible]]),
      });
    }
  }

  let expr: string = baseVisible ? 'false' : 'true';
  for (const group of axisGroups) {
    const hideLabels: string[] = [];
    const showLabels: string[] = [];
    for (const [label, visible] of group.byOption.entries()) {
      if (visible) {
        showLabels.push(label);
      } else {
        hideLabels.push(label);
      }
    }

    if (expr === 'false') {
      if (hideLabels.length > 0) {
        expr = hideLabels
          .map((label) => `${group.propName} === ${escapeTsString(label)}`)
          .join(' || ');
      }
      continue;
    }

    if (expr === 'true') {
      if (showLabels.length > 0) {
        expr = showLabels
          .map((label) => `${group.propName} !== ${escapeTsString(label)}`)
          .join(' && ');
      }
      continue;
    }

    const hideCond = hideLabels
      .map((label) => `${group.propName} === ${escapeTsString(label)}`)
      .join(' || ');
    const showCond = showLabels
      .map((label) => `${group.propName} === ${escapeTsString(label)}`)
      .join(' || ');
    const showNotCond = showLabels
      .map((label) => `${group.propName} !== ${escapeTsString(label)}`)
      .join(' && ');

    if (hideLabels.length > 0 && showLabels.length > 0) {
      expr = `(${hideCond}) ? true : (${showCond}) ? false : (${expr})`;
    } else if (hideLabels.length > 0) {
      expr = `${hideCond} || (${expr})`;
    } else if (showLabels.length > 0) {
      expr = `${showNotCond} && (${expr})`;
    }
  }

  return expr;
}

