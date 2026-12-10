import { buildCssEffectsAndBlendDeclarations } from '../../core/document/styling';
import type { DesignNode } from '../../core/document/types';
import { roundCss } from './compilerSharedUtils';
import { escapeTsString } from './reactCompilerUtils';
import { VARIANT_VISIBILITY_TRANSITION_MS } from './reactComponentStylesheet';

export interface VariantAxisSummary {
  readonly propName: string;
  readonly optionLabels: readonly string[];
}

export interface VariantVisibilityRule {
  readonly propName: string;
  readonly optionLabel: string;
  readonly visible: boolean;
}

export interface VariantHiddenDeclarationsResult {
  readonly lines: readonly string[];
  readonly varByNodeId: ReadonlyMap<string, string>;
}

/**
 * Computes concise variant-driven hidden boolean declarations for component
 * master nodes.
 *
 * - Eliminates dead `variantHidden_*` blocks when a node can never be hidden
 *   across any variant combination (e.g. visible base + all overrides `visible: true`).
 * - Emits a single `const isHidden_N = ...` expression for single-axis rules
 *   (e.g. `const isHidden_1 = variant === "Default";` or `variant !== "Night"`).
 * - Preserves exact last-matching-axis precedence when multiple variant axes
 *   toggle visibility of the same node.
 */
export function buildVariantHiddenDeclarations(
  variantVisRulesByNodeId: ReadonlyMap<string, readonly VariantVisibilityRule[]>,
  masterNodeById: ReadonlyMap<string, DesignNode>,
  variantAxes: readonly VariantAxisSummary[],
): VariantHiddenDeclarationsResult {
  const axisByPropName = new Map(variantAxes.map((axis) => [axis.propName, axis]));
  const lines: string[] = [];
  const varByNodeId = new Map<string, string>();
  const varByExpr = new Map<string, string>();
  let counter = 0;

  const allocConstExprVar = (targetId: string, expr: string) => {
    let varName = varByExpr.get(expr);
    if (!varName) {
      counter += 1;
      varName = `isHidden_${counter}`;
      varByExpr.set(expr, varName);
      lines.push(`  const ${varName} = ${expr};`);
    }
    varByNodeId.set(targetId, varName);
  };

  for (const [targetId, rules] of variantVisRulesByNodeId.entries()) {
    const targetNode = masterNodeById.get(targetId);
    if (!targetNode || rules.length === 0) continue;

    const baseHidden = !targetNode.visible;
    const distinctProps = new Set(rules.map((rule) => rule.propName));

    if (distinctProps.size === 1) {
      const propName = rules[0].propName;
      const axis = axisByPropName.get(propName);
      const overrideByLabel = new Map<string, boolean>();
      for (const rule of rules) {
        overrideByLabel.set(rule.optionLabel, !rule.visible);
      }

      if (axis && axis.optionLabels.length > 0) {
        const hiddenLabels: string[] = [];
        const visibleLabels: string[] = [];
        for (const label of axis.optionLabels) {
          const isHidden = overrideByLabel.has(label) ? overrideByLabel.get(label)! : baseHidden;
          if (isHidden) hiddenLabels.push(label);
          else visibleLabels.push(label);
        }

        // Node is never hidden in any variant option — omit dead code completely.
        if (hiddenLabels.length === 0) continue;

        let expr: string;
        if (visibleLabels.length === 0) {
          expr = 'true';
        } else if (hiddenLabels.length === 1) {
          expr = `${propName} === ${escapeTsString(hiddenLabels[0])}`;
        } else if (visibleLabels.length === 1) {
          expr = `${propName} !== ${escapeTsString(visibleLabels[0])}`;
        } else {
          expr = hiddenLabels
            .map((label) => `${propName} === ${escapeTsString(label)}`)
            .join(' || ');
        }
        allocConstExprVar(targetId, expr);
        continue;
      }

      // Fallback when axis options list is unavailable
      if (!baseHidden && rules.every((rule) => rule.visible)) continue;
      const hiddenLabels = Array.from(overrideByLabel.entries())
        .filter(([, hidden]) => hidden)
        .map(([label]) => label);
      const visibleLabels = Array.from(overrideByLabel.entries())
        .filter(([, hidden]) => !hidden)
        .map(([label]) => label);

      let expr: string;
      if (!baseHidden) {
        const cond = hiddenLabels
          .map((label) => `${propName} === ${escapeTsString(label)}`)
          .join(' || ');
        expr = cond || 'false';
      } else if (visibleLabels.length > 0) {
        expr = visibleLabels
          .map((label) => `${propName} !== ${escapeTsString(label)}`)
          .join(' && ');
      } else {
        expr = 'true';
      }
      allocConstExprVar(targetId, expr);
      continue;
    }

    // Multi-axis visibility overrides: skip if node starts visible and no rule can hide it
    if (!baseHidden && rules.every((rule) => rule.visible)) continue;

    counter += 1;
    const varName = `isHidden_${counter}`;
    varByNodeId.set(targetId, varName);
    lines.push(`  let ${varName} = ${baseHidden ? 'true' : 'false'};`);
    for (const rule of rules) {
      lines.push(
        `  if (${rule.propName} === ${escapeTsString(rule.optionLabel)}) ${varName} = ${rule.visible ? 'false' : 'true'};`,
      );
    }
  }

  return { lines, varByNodeId };
}

/**
 * Emits compact, strictly-typed local helpers inside generated React components
 * that support scoped Node Logic (`resolveNodeStyle` and optional `isNodeHidden`),
 * replacing 1,500+ char inline `logicOverrides?.[scopedId(...)]` JSX style bloat.
 */
export function emitScopedComponentHelperLines(options: {
  readonly includeResolveNodeStyle: boolean;
  readonly includeIsNodeHidden: boolean;
}): string[] {
  const lines: string[] = [];

  if (options.includeIsNodeHidden) {
    lines.push(
      '  const isNodeHidden = (localId: string, variantHidden: boolean): boolean => {',
      '    const v = logicOverrides?.[scopedId(localId)]?.visible;',
      '    return v === false || (v !== true && variantHidden);',
      '  };',
    );
  }

  if (options.includeResolveNodeStyle) {
    lines.push(
      '  const resolveNodeStyle = (',
      '    localId: string,',
      '    opts?: {',
      '      display?: string;',
      '      baseHidden?: boolean;',
      '      variantHidden?: boolean;',
      '      baseOpacity?: number;',
      '      basePointerEvents?: "auto" | "none";',
      '      fillProp?: "color" | "background";',
      '      fallbackFill?: string;',
      '      allowImageBg?: boolean;',
      '      canDisable?: boolean;',
      '      slotVisible?: boolean;',
      '      extra?: React.CSSProperties;',
      '    },',
      '  ): React.CSSProperties | undefined => {',
      '    const ov = logicOverrides?.[scopedId(localId)];',
      '    const out: React.CSSProperties = opts?.extra ? { ...opts.extra } : {};',
      '    const fillVal = ov?.fill ?? opts?.fallbackFill;',
      '    if (fillVal && opts?.fillProp) {',
      '      if (opts.fillProp === "color") out.color = fillVal;',
      '      else out.background = fillVal;',
      '    }',
      '    if (opts?.slotVisible === false) out.display = "none";',
      '    else if (opts?.slotVisible === true) out.display = opts.display ?? "block";',
      '    const hasVarHidden = opts?.variantHidden !== undefined;',
      '    const effVarHidden = hasVarHidden && (ov?.visible === false || (ov?.visible !== true && Boolean(opts?.variantHidden)));',
      '    if (opts?.baseHidden) {',
      '      out.display = ov?.visible === true ? (opts.display ?? "block") : "none";',
      '    } else if (hasVarHidden) {',
      '      if (ov?.visible === false) {',
      '        out.opacity = 0;',
      '        out.visibility = "hidden";',
      '        out.pointerEvents = "none";',
      '      } else if (ov?.visible === true) {',
      '        out.opacity = opts?.baseOpacity ?? 1;',
      '        out.visibility = "visible";',
      '        out.pointerEvents = opts?.basePointerEvents ?? "auto";',
      '      }',
      '    } else if (ov?.visible === false) {',
      '      out.display = "none";',
      '    } else if (ov?.visible === true) {',
      '      out.display = opts?.display ?? "block";',
      '    }',
      '    if (effVarHidden) {',
      '      out.opacity = 0;',
      '    } else if (ov?.opacity !== undefined) {',
      '      out.opacity = ov.opacity;',
      '    }',
      '    if (ov?.transform) out.transform = ov.transform;',
      '    if (ov?.transformOrigin) out.transformOrigin = ov.transformOrigin;',
      '    if (opts?.allowImageBg && ov?.imageUrl) out.backgroundImage = `url(${JSON.stringify(ov.imageUrl)})`;',
      '    if (ov?.clearAnimation) out.animation = "none";',
      '    if (ov?.transitionCss) {',
      '      if (hasVarHidden) {',
      `        out.transition = ov.propTransitions?.opacity ? \`\${ov.transitionCss}, visibility 0ms linear \${effVarHidden ? \`\${ov.transitionMs ?? ${VARIANT_VISIBILITY_TRANSITION_MS}}ms\` : "0ms"}\` : \`\${ov.transitionCss}, opacity ${VARIANT_VISIBILITY_TRANSITION_MS}ms ease-out, visibility 0ms linear \${effVarHidden ? "${VARIANT_VISIBILITY_TRANSITION_MS}ms" : "0ms"}\`;`,
      '      } else {',
      '        out.transition = ov.transitionCss;',
      '      }',
      '    }',
      '    if (opts?.canDisable && ov?.disabled) {',
      '      out.pointerEvents = "none";',
      '      if (ov.opacity === undefined) out.opacity = 0.5;',
      '    }',
      '    return Object.keys(out).length > 0 ? out : undefined;',
      '  };',
    );
  }

  return lines;
}

export interface NodeStyleCallOptions {
  readonly nodeId: string;
  readonly node: DesignNode;
  readonly shownDisplay: 'flex' | 'grid' | 'block';
  readonly baseHidden: boolean;
  readonly variantHiddenVar?: string;
  readonly hasBoundFill: boolean;
  readonly fallbackFillExpr?: string;
  readonly slotVisibleProp?: string;
  readonly canDisable: boolean;
  readonly extraStyleEntries: readonly string[];
}

/**
 * Builds a concise `resolveNodeStyle("nodeId", { ... })` call expression for a
 * component master node inside a scoped-logic React component.
 */
export function buildResolveNodeStyleCallExpr(options: NodeStyleCallOptions): string {
  const {
    nodeId,
    node,
    shownDisplay,
    baseHidden,
    variantHiddenVar,
    hasBoundFill,
    fallbackFillExpr,
    slotVisibleProp,
    canDisable,
    extraStyleEntries,
  } = options;

  const entries: string[] = [];
  if (shownDisplay !== 'block') {
    entries.push(`display: ${escapeTsString(shownDisplay)}`);
  }
  if (baseHidden) {
    entries.push('baseHidden: true');
  }
  if (variantHiddenVar) {
    entries.push(`variantHidden: ${variantHiddenVar}`);
    if (node.opacity < 0.999) {
      entries.push(`baseOpacity: ${roundCss(node.opacity)}`);
    }
    if (node.pointerEvents === 'none') {
      entries.push('basePointerEvents: "none"');
    }
  }
  if (node.type === 'text') {
    entries.push('fillProp: "color"');
    if (!hasBoundFill && fallbackFillExpr) {
      entries.push(`fallbackFill: ${fallbackFillExpr}`);
    }
  } else if (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') {
    entries.push('fillProp: "background"');
    if (!hasBoundFill && fallbackFillExpr) {
      entries.push(`fallbackFill: ${fallbackFillExpr}`);
    }
  }
  if (node.type !== 'image') {
    entries.push('allowImageBg: true');
  }
  if (canDisable) {
    entries.push('canDisable: true');
  }
  if (slotVisibleProp) {
    entries.push(`slotVisible: ${slotVisibleProp}`);
  }
  if (extraStyleEntries.length > 0) {
    entries.push(`extra: { ${extraStyleEntries.join(', ')} }`);
  }

  const idLit = escapeTsString(nodeId);
  return entries.length > 0
    ? `resolveNodeStyle(${idLit}, { ${entries.join(', ')} })`
    : `resolveNodeStyle(${idLit})`;
}

/**
 * Extracts any static CSS `filter:` value (e.g. `drop-shadow(...)`, `blur(...)`)
 * produced for a node so an instance-scoped inline 3D SVG filter URL can compose
 * with it instead of overwriting it.
 */
export function extractStaticCssFilterValue(
  node: DesignNode,
  isMorphRenderedAsSvg = false,
): string | null {
  const decls = buildCssEffectsAndBlendDeclarations(node, {
    forceVectorShadow: isMorphRenderedAsSvg,
  });
  const filterDecl = decls.find((decl) => decl.startsWith('filter:'));
  if (!filterDecl) return null;
  const val = filterDecl
    .replace(/^filter:\s*/i, '')
    .replace(/;\s*$/, '')
    .trim();
  return val || null;
}
