/**
 * Folio Node Logic & Component Variant — Unified Override Resolution Layer.
 *
 * Single source of truth for:
 * - Merging Variant-derived overrides with explicit runtime `Set Layer` overrides
 *   without execution-order clobbering or per-property whitelists that drift.
 * - Applying `PrototypeNodeOverride` consistently to `DesignNode` trees (Canvas / Preview).
 * - Computing canonical effective Component Variant state and per-layer change
 *   summaries for Variant Inspector, Node Logic Simulator, and regression tests.
 *
 * Canonical precedence (lowest -> highest):
 *   Master Base -> Active Variant Axes -> Slots -> Local Instance Overrides
 *   -> Design Tokens -> Explicit Runtime Layer Overrides (`Set Layer`).
 */

import {
  getEffectiveVariantSelection,
  resolveComponentInstanceNodes,
} from '../../core/document/components';
import type {
  ComponentDefinition,
  ComponentInstanceNode,
  ComponentVariantOption,
  ComponentVariantOverride,
  DesignNode,
  DesignTokenCollection,
} from '../../core/document/types';
import { hasPersistentVisualTransform } from '../../core/transform';
import { COMPONENT_INSTANCE_NODE_SEP } from './componentScope';
import type { LayerPropertyTransitionSpec } from './layerTransition';
import { serializeVisualTransformToCss, type TransformVisualValues } from './transformValue';

export interface PrototypeNodeOverride {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  visualOffset?: { x: number; y: number };
  customPivot?: { x: number; y: number };
  style?: Record<string, unknown>;
  effects?: DesignNode['effects'];
  cssFilters?: DesignNode['cssFilters'];
  surface3d?: DesignNode['surface3d'];
  visible?: boolean;
  text?: string;
  fill?: string;
  stroke?: string;
  opacity?: number;
  transform?: string;
  /** Canonical numeric TRS channels; transform is their serialized Preview/export compatibility value. */
  transformChannels?: TransformVisualValues;
  /** Optional 9-point CSS transform-origin (e.g. "0% 0%", "50% 50%", or ReferenceOrigin). */
  transformOrigin?: string;
  imageUrl?: string;
  disabled?: boolean;
  variantSelection?: Record<string, string>;
  /** Per-property transition specs (duration, easing, spring physics) recorded by Set Layer actions. */
  transitions?: Record<string, LayerPropertyTransitionSpec>;
}

export type OverridePropertySource = 'variant' | 'slot' | 'local' | 'runtime';

export interface VariantAxisSelectionInfo {
  readonly axisId: string;
  readonly axisName: string;
  readonly optionId: string;
  readonly optionLabel: string;
}

export interface EffectivePropertyChange {
  readonly property: string;
  readonly baseValue: unknown;
  readonly effectiveValue: unknown;
  readonly source: OverridePropertySource;
}

export interface EffectiveLayerChangeSummary {
  readonly nodeId: string;
  readonly scopedNodeId: string;
  readonly nodeName: string;
  readonly nodeType: DesignNode['type'];
  readonly changes: readonly EffectivePropertyChange[];
}

export interface EffectiveComponentVariantSummary {
  readonly componentId: string;
  readonly componentName: string;
  readonly targetId: string;
  readonly effectiveSelection: Readonly<Record<string, string>>;
  readonly activeVariants: readonly VariantAxisSelectionInfo[];
  readonly hasRuntimeVariantOverride: boolean;
  readonly effectiveNodes: readonly DesignNode[];
  readonly layerChanges: readonly EffectiveLayerChangeSummary[];
}

export interface ResolvedVariantAxisOverrides {
  readonly effectiveSelection: Readonly<Record<string, string>>;
  readonly activeAxes: readonly VariantAxisSelectionInfo[];
  readonly affectedPropsByChild: ReadonlyMap<string, ReadonlySet<keyof ComponentVariantOverride>>;
  readonly activePatchByChild: ReadonlyMap<string, ComponentVariantOverride>;
}

const PROPERTY_DISPLAY_LABELS: Readonly<Record<string, string>> = {
  imageUrl: 'image',
};

/**
 * Returns all defined non-`variantSelection` property entries on an override object.
 * Iterates dynamically over object keys so newly added properties are automatically covered.
 */
export function extractLayerOverrideEntries(
  override: PrototypeNodeOverride | ComponentVariantOverride | Readonly<Record<string, unknown>> | undefined,
): Array<[string, unknown]> {
  if (!override) return [];
  const entries: Array<[string, unknown]> = [];
  for (const [key, value] of Object.entries(override)) {
    if (key === 'variantSelection' || key === 'transitions' || key === 'transformChannels') continue;
    if (value !== undefined) {
      entries.push([key, value]);
    }
  }
  return entries;
}

/**
 * Checks whether any node in `nodeOverrides` has at least one active runtime override
 * across ANY supported property (transform, fill, stroke, opacity, visible, text,
 * imageUrl, disabled, variantSelection, or any future property).
 */
/**
 * True only when a runtime transform changes the rendered result.
 * Numeric channels are authoritative when present, including identity channels
 * that intentionally clear an older serialized CSS compatibility value.
 */
export function hasActiveNodeTransformOverrides(
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
): boolean {
  if (!nodeOverrides) return false;
  for (const override of Object.values(nodeOverrides)) {
    if (!override) continue;
    if (override.transformChannels !== undefined) {
      const channels = override.transformChannels;
      if (
        Math.abs(channels.translateX) > 1e-6 ||
        Math.abs(channels.translateY) > 1e-6 ||
        Math.abs(channels.rotate) > 1e-6 ||
        Math.abs(channels.scaleX - 1) > 1e-6 ||
        Math.abs(channels.scaleY - 1) > 1e-6
      ) return true;
      continue;
    }
    const cssTransform = typeof override.transform === 'string'
      ? override.transform.trim()
      : '';
    if (cssTransform.length > 0 && cssTransform.toLowerCase() !== 'none') return true;
  }
  return false;
}

/**
 * Whether any effective runtime override can change the scene.
 * Transform identity/reset values are excluded so they do not activate a
 * dynamic renderer path unnecessarily.
 */
export function hasActiveNodeOverrides(
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
): boolean {
  if (!nodeOverrides) return false;
  if (hasActiveNodeTransformOverrides(nodeOverrides)) return true;
  for (const override of Object.values(nodeOverrides)) {
    if (!override) continue;
    if (override.variantSelection && Object.keys(override.variantSelection).length > 0) {
      return true;
    }
    for (const [key, value] of Object.entries(override)) {
      if (
        key === 'variantSelection' ||
        key === 'transitions' ||
        key === 'transform' ||
        key === 'transformChannels' ||
        key === 'transformOrigin' ||
        value === undefined
      ) continue;
      return true;
    }
  }
  return false;
}

/** Formats a single override property key/value pair consistently for UI and diagnostics. */
export function formatOverridePropertyEntry(property: string, value: unknown): string {
  const displayKey = PROPERTY_DISPLAY_LABELS[property] ?? property;
  if (property === 'text' && typeof value === 'string') {
    return `${displayKey}: "${value}"`;
  }
  if (typeof value === 'number') {
    const rounded = Math.round(value * 1000) / 1000;
    return `${displayKey}: ${rounded}`;
  }
  return `${displayKey}: ${String(value)}`;
}

/** Formats all defined layer override properties (excluding `variantSelection`) consistently. */
export function formatOverridePropertiesSummary(
  override: PrototypeNodeOverride | ComponentVariantOverride | undefined,
): string {
  return extractLayerOverrideEntries(override)
    .map(([key, value]) => formatOverridePropertyEntry(key, value))
    .join(' · ');
}

/** Extracts the base value of any overrideable property from a `DesignNode`. */
export function getNodeBasePropertyValue(node: DesignNode | undefined, property: string): unknown {
  if (!node) return undefined;
  switch (property) {
    case 'visible':
      return node.visible;
    case 'opacity':
      return node.opacity;
    case 'text':
      return node.type === 'text' ? node.text : undefined;
    case 'fill':
      if ('style' in node && node.style && 'fill' in node.style && typeof node.style.fill === 'string') {
        return node.style.fill;
      }
      return undefined;
    case 'stroke':
      if ('style' in node && node.style && 'stroke' in node.style && typeof node.style.stroke === 'string') {
        return node.style.stroke;
      }
      return undefined;
    case 'transform': {
      if (hasPersistentVisualTransform(node)) {
        const sx = node.scaleX ?? 1;
        const sy = node.scaleY ?? 1;
        return serializeVisualTransformToCss({
          translateX: node.visualOffset?.x ?? 0,
          translateY: node.visualOffset?.y ?? 0,
          rotate: node.type === 'group' ? 0 : (node.rotation || 0),
          scaleX: sx,
          scaleY: sy,
          uniformScale: Math.abs(sx - sy) < 0.0005,
        });
      }
      return node.rotation ? `rotate(${node.rotation}deg)` : '';
    }
    case 'imageUrl':
      return node.type === 'image' ? node.assetId : '';
    case 'disabled':
      return false;
    default:
      return undefined;
  }
}

/**
 * Resolves all Variant axes of a ComponentDefinition against a selection map,
 * tracking **per-property** `affectedPropsByChild` so switching a Variant axis
 * never resets unrelated properties on a child layer.
 */
export function resolveVariantAxisOverrides(
  component: ComponentDefinition,
  variantSelection?: Readonly<Record<string, string>>,
): ResolvedVariantAxisOverrides {
  const effectiveSelection: Record<string, string> = {};
  const activeAxes: VariantAxisSelectionInfo[] = [];
  const affectedPropsByChild = new Map<string, Set<keyof ComponentVariantOverride>>();
  const activePatchByChild = new Map<string, ComponentVariantOverride>();

  for (const axis of component.variants ?? []) {
    if (axis.options.length === 0) continue;

    for (const option of axis.options) {
      for (const [childId, patch] of Object.entries(option.overrides)) {
        if (!patch) continue;
        let propSet = affectedPropsByChild.get(childId);
        for (const [propKey, propVal] of Object.entries(patch)) {
          if (propVal === undefined) continue;
          if (!propSet) {
            propSet = new Set<keyof ComponentVariantOverride>();
            affectedPropsByChild.set(childId, propSet);
          }
          propSet.add(propKey as keyof ComponentVariantOverride);
        }
      }
    }

    const requestedOptId = variantSelection?.[axis.id];
    const activeOpt =
      (requestedOptId ? axis.options.find((opt) => opt.id === requestedOptId) : undefined)
      ?? axis.options.find((opt) => opt.id === axis.defaultOptionId)
      ?? axis.options[0];
    if (!activeOpt) continue;

    effectiveSelection[axis.id] = activeOpt.id;
    activeAxes.push({
      axisId: axis.id,
      axisName: axis.name,
      optionId: activeOpt.id,
      optionLabel: activeOpt.label,
    });

    for (const [childId, patch] of Object.entries(activeOpt.overrides)) {
      if (!patch) continue;
      const prev = activePatchByChild.get(childId) ?? {};
      const next: ComponentVariantOverride = { ...prev };
      for (const [propKey, propVal] of Object.entries(patch)) {
        if (propVal !== undefined) {
          (next as Record<string, unknown>)[propKey] = propVal;
        }
      }
      activePatchByChild.set(childId, next);
    }
  }

  return {
    effectiveSelection,
    activeAxes,
    affectedPropsByChild,
    activePatchByChild,
  };
}

/**
 * Clones a single `PrototypeNodeOverride` cleanly (including nested `variantSelection`).
 */
export function clonePrototypeNodeOverride(override: PrototypeNodeOverride): PrototypeNodeOverride {
  const cloned: PrototypeNodeOverride = { ...override };
  if (override.variantSelection) {
    cloned.variantSelection = { ...override.variantSelection };
  }
  if (override.transitions) {
    const nextTransitions: Record<string, LayerPropertyTransitionSpec> = {};
    for (const [prop, spec] of Object.entries(override.transitions)) {
      nextTransitions[prop] = spec.spring ? { ...spec, spring: { ...spec.spring } } : { ...spec };
    }
    cloned.transitions = nextTransitions;
  }
  return cloned;
}

/**
 * Computes the effective `nodeOverrides` map for Component Master simulator mode.
 *
 * Guarantees:
 * - Explicit runtime `Set Layer` overrides ALWAYS win over Variant-derived values
 *   regardless of Branch/connection execution order.
 * - Switching Variants only populates properties actually governed by the component's
 *   Variant axes (`affectedPropsByChild`) when no explicit `Set Layer` override exists.
 * - All `ComponentVariantOverride` properties (`visible`, `fill`, `stroke`, `text`)
 *   and all `PrototypeNodeOverride` properties are treated consistently.
 */
export function computeMasterEffectiveNodeOverrides(
  component: ComponentDefinition,
  astNodesById: ReadonlyMap<string, DesignNode>,
  explicitOverrides: Readonly<Record<string, PrototypeNodeOverride>>,
): Record<string, PrototypeNodeOverride> {
  const result: Record<string, PrototypeNodeOverride> = {};
  for (const [id, ov] of Object.entries(explicitOverrides)) {
    result[id] = clonePrototypeNodeOverride(ov);
  }

  const selfVariantSelection = explicitOverrides[component.id]?.variantSelection;
  if (!selfVariantSelection || Object.keys(selfVariantSelection).length === 0) {
    return result;
  }

  const { affectedPropsByChild, activePatchByChild } = resolveVariantAxisOverrides(
    component,
    selfVariantSelection,
  );

  for (const [childId, affectedProps] of affectedPropsByChild.entries()) {
    const baseNode = astNodesById.get(childId);
    const activePatch = activePatchByChild.get(childId);
    const explicitChild = explicitOverrides[childId];
    const target = result[childId] ? { ...result[childId] } : {};
    let mutated = false;

    for (const prop of affectedProps) {
      if (explicitChild && (explicitChild as Record<string, unknown>)[prop] !== undefined) {
        // Explicit `Set Layer` override takes precedence and is never clobbered by `Set Variant`.
        continue;
      }
      const patchValue = activePatch ? (activePatch as Record<string, unknown>)[prop] : undefined;
      const effectiveValue = patchValue !== undefined ? patchValue : getNodeBasePropertyValue(baseNode, prop);
      if (effectiveValue !== undefined) {
        (target as Record<string, unknown>)[prop] = effectiveValue;
        mutated = true;
      }
    }

    if (mutated || result[childId]) {
      result[childId] = target;
    }
  }

  return result;
}

/**
 * Applies all runtime `PrototypeNodeOverride` fields cleanly to a single `DesignNode`
 * (immutable; returns the original node reference when no effective change applies).
 */
export function applyPrototypeOverrideToNode<T extends DesignNode>(
  node: T,
  override: PrototypeNodeOverride | undefined,
): T {
  if (!override) return node;

  const source = override as unknown as Record<string, unknown>;
  const current = node as unknown as Record<string, unknown>;
  const nodePatch: Record<string, unknown> = {};
  let changed = false;

  // Canonical document properties are applied as immutable top-level patches.
  // This path is shared by Canvas, Live Preview and static scene preparation.
  for (const property of [
    'x', 'y', 'width', 'height', 'rotation', 'scaleX', 'scaleY',
    'visualOffset', 'customPivot', 'effects', 'cssFilters', 'surface3d',
  ] as const) {
    const value = source[property];
    if (value !== undefined && value !== current[property]) {
      nodePatch[property] = value;
      changed = true;
    }
  }

  let nextVisible = node.visible;
  let nextOpacity = node.opacity;
  let nextText = node.type === 'text' ? node.text : undefined;
  let nextVariantSelection = node.type === 'component-instance' ? node.variantSelection : undefined;

  if (override.visible !== undefined && override.visible !== node.visible) {
    nextVisible = override.visible;
    changed = true;
  }

  if (override.opacity !== undefined) {
    if (override.opacity !== node.opacity) {
      nextOpacity = override.opacity;
      changed = true;
    }
  } else if (override.disabled === true && node.opacity !== 0.5) {
    nextOpacity = 0.5;
    changed = true;
  }

  if (override.text !== undefined && node.type === 'text' && override.text !== node.text) {
    nextText = override.text;
    changed = true;
  }

  let nextStyle: Record<string, unknown> | undefined;
  if ('style' in node && node.style) {
    const baseStyle = node.style as unknown as Record<string, unknown>;
    const stylePatch = override.style && typeof override.style === 'object' && !Array.isArray(override.style)
      ? { ...(override.style as Record<string, unknown>) }
      : {};
    for (const property of [
      'fill', 'stroke', 'radius', 'fontSize', 'fontWeight',
      'letterSpacing', 'lineHeight', 'textAlign', 'textTransform',
    ] as const) {
      const value = source[property];
      if (value !== undefined) stylePatch[property] = value;
    }
    const styleKeys = Object.keys(stylePatch);
    if (styleKeys.some((key) => baseStyle[key] !== stylePatch[key])) {
      nextStyle = { ...baseStyle, ...stylePatch };
      changed = true;
    }
  }

  if (
    override.variantSelection
    && Object.keys(override.variantSelection).length > 0
    && node.type === 'component-instance'
  ) {
    nextVariantSelection = {
      ...(node.variantSelection ?? {}),
      ...override.variantSelection,
    };
    changed = true;
  }

  if (!changed) return node;

  const updated = {
    ...node,
    ...nodePatch,
    visible: nextVisible,
    opacity: nextOpacity,
    ...(node.type === 'text' && nextText !== undefined ? { text: nextText } : {}),
    ...(nextStyle ? { style: nextStyle } : {}),
    ...(node.type === 'component-instance' && nextVariantSelection
      ? { variantSelection: nextVariantSelection }
      : {}),
  };
  return updated as T;
}

/**
 * Applies runtime `nodeOverrides` across a list of `DesignNode`s using an optional
 * scoped ID prefix (e.g. `"inst-1__"` for children inside a Component Instance).
 * Returns the original array reference when no node changes.
 */
export function applyPrototypeOverridesToNodes(
  nodes: readonly DesignNode[],
  nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>,
  overrideIdPrefix = '',
): DesignNode[] {
  if (!nodeOverrides || !hasActiveNodeOverrides(nodeOverrides)) {
    return nodes as DesignNode[];
  }
  let anyChanged = false;
  const next = nodes.map((node) => {
    const scopedId = overrideIdPrefix ? `${overrideIdPrefix}${node.id}` : node.id;
    const updated = applyPrototypeOverrideToNode(node, nodeOverrides[scopedId]);
    if (updated !== node) anyChanged = true;
    return updated;
  });
  return anyChanged ? next : (nodes as DesignNode[]);
}

function valuesDiffer(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) > 1e-6;
  }
  return a !== b;
}

/**
 * Canonical single-source-of-truth resolver for a Component's active Variant state
 * and ALL effective per-layer property changes (across Variant, Slot, Local Override,
 * and Runtime `Set Layer` overrides).
 *
 * Works identically for:
 * - Component Instance on a Page (with or without runtime `nodeOverrides`)
 * - Component Master in Component Canvas / Simulator (with or without runtime `nodeOverrides`)
 */
export function resolveEffectiveComponentVariantSummary({
  component,
  instanceNode,
  nodeOverrides,
  explicitNodeOverrides,
  tokens,
  overrideIdPrefix,
}: {
  readonly component: ComponentDefinition;
  readonly instanceNode?: ComponentInstanceNode | null;
  readonly nodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  readonly explicitNodeOverrides?: Readonly<Record<string, PrototypeNodeOverride>>;
  readonly tokens?: DesignTokenCollection;
  readonly overrideIdPrefix?: string;
}): EffectiveComponentVariantSummary {
  const targetId = instanceNode
    ? (overrideIdPrefix ? `${overrideIdPrefix}${instanceNode.id}` : instanceNode.id)
    : component.id;
  const childPrefix = instanceNode ? `${targetId}${COMPONENT_INSTANCE_NODE_SEP}` : '';
  const runtimeVariantSelection =
    explicitNodeOverrides?.[targetId]?.variantSelection
    ?? nodeOverrides?.[targetId]?.variantSelection;
  const hasRuntimeVariantOverride = Boolean(
    runtimeVariantSelection && Object.keys(runtimeVariantSelection).length > 0,
  );

  const staticSelection = instanceNode
    ? getEffectiveVariantSelection(instanceNode, component)
    : {};
  const mergedVariantSelection: Record<string, string> = {
    ...staticSelection,
    ...(runtimeVariantSelection ?? {}),
  };

  const { effectiveSelection, activeAxes, activePatchByChild } = resolveVariantAxisOverrides(
    component,
    mergedVariantSelection,
  );

  // Resolve nodes through canonical Component Instance resolution (Master -> Variants -> Slots -> Local -> Tokens)
  const syntheticInstance: ComponentInstanceNode = instanceNode
    ? {
        ...instanceNode,
        variantSelection: { ...effectiveSelection },
      }
    : {
        id: component.id,
        type: 'component-instance',
        name: component.name,
        componentId: component.id,
        overrides: {},
        variantSelection: { ...effectiveSelection },
        x: 0,
        y: 0,
        width: component.document.width,
        height: component.document.height,
        rotation: 0,
        opacity: 1,
        visible: true,
        locked: false,
      };

  const resolvedBeforeRuntime = resolveComponentInstanceNodes(syntheticInstance, component, tokens);
  const resolvedBeforeRuntimeById = new Map(resolvedBeforeRuntime.map((n) => [n.id, n]));
  const effectiveRuntimeOverrides = explicitNodeOverrides ?? nodeOverrides;
  const effectiveNodes = applyPrototypeOverridesToNodes(
    resolvedBeforeRuntime,
    effectiveRuntimeOverrides,
    childPrefix,
  );
  const effectiveById = new Map(effectiveNodes.map((n) => [n.id, n]));

  const slotByTargetId = new Map((component.slots ?? []).map((slot) => [slot.targetNodeId, slot]));
  const layerChanges: EffectiveLayerChangeSummary[] = [];

  for (const baseNode of component.document.nodes) {
    const scopedNodeId = `${childPrefix}${baseNode.id}`;
    const resolvedPreRuntime = resolvedBeforeRuntimeById.get(baseNode.id) ?? baseNode;
    const effectiveNode = effectiveById.get(baseNode.id) ?? resolvedPreRuntime;
    const explicitOv = explicitNodeOverrides?.[scopedNodeId];
    const runtimeOv = nodeOverrides?.[scopedNodeId];
    const variantPatch = activePatchByChild.get(baseNode.id);
    const localOv = instanceNode?.overrides?.[baseNode.id];
    const slotDef = slotByTargetId.get(baseNode.id);
    const slotAssign = slotDef ? instanceNode?.slotAssignments?.[slotDef.id] : undefined;

    // Collect every property touched by Variant, Slot, Local Override, or Runtime `Set Layer`
    // dynamically — no brittle hardcoded subset that drops new properties!
    const candidateProps = new Set<string>();
    for (const [key] of extractLayerOverrideEntries(variantPatch)) candidateProps.add(key);
    for (const [key] of extractLayerOverrideEntries(localOv as Readonly<Record<string, unknown>> | undefined)) {
      candidateProps.add(key);
    }
    for (const [key] of extractLayerOverrideEntries(slotAssign as Readonly<Record<string, unknown>> | undefined)) {
      candidateProps.add(key);
    }
    for (const [key] of extractLayerOverrideEntries(explicitOv)) candidateProps.add(key);
    for (const [key] of extractLayerOverrideEntries(runtimeOv)) candidateProps.add(key);

    if (candidateProps.size === 0) continue;

    const changes: EffectivePropertyChange[] = [];
    for (const property of candidateProps) {
      const baseValue = getNodeBasePropertyValue(baseNode, property);
      const explicitVal = explicitOv ? (explicitOv as Record<string, unknown>)[property] : undefined;
      const runtimeVal = runtimeOv ? (runtimeOv as Record<string, unknown>)[property] : undefined;
      const localVal = localOv ? (localOv as Record<string, unknown>)[property] : undefined;
      const slotVal = slotAssign ? (slotAssign as Record<string, unknown>)[property] : undefined;
      const variantVal = variantPatch ? (variantPatch as Record<string, unknown>)[property] : undefined;

      // Determine true effective value & highest-precedence active source
      let effectiveValue: unknown;
      let source: OverridePropertySource;

      if (explicitVal !== undefined) {
        effectiveValue = explicitVal;
        source = 'runtime';
      } else if (explicitNodeOverrides === undefined && runtimeVal !== undefined) {
        effectiveValue = runtimeVal;
        source = !instanceNode && variantVal !== undefined && !valuesDiffer(runtimeVal, variantVal)
          ? 'variant'
          : 'runtime';
      } else if (localVal !== undefined) {
        effectiveValue = getNodeBasePropertyValue(effectiveNode, property) ?? localVal;
        source = 'local';
      } else if (slotVal !== undefined) {
        effectiveValue = getNodeBasePropertyValue(effectiveNode, property) ?? slotVal;
        source = 'slot';
      } else if (variantVal !== undefined) {
        effectiveValue = getNodeBasePropertyValue(effectiveNode, property) ?? variantVal;
        source = 'variant';
      } else {
        // Only present as a variant-reset fallback in `nodeOverrides` (reverted back to base)
        continue;
      }

      // When `explicitNodeOverrides` wasn't passed in Master mode, filter out no-op variant-reset fallbacks
      const isNoOpVariantFallback =
        explicitNodeOverrides === undefined
        && !instanceNode
        && runtimeVal !== undefined
        && variantVal === undefined
        && localVal === undefined
        && slotVal === undefined
        && !valuesDiffer(effectiveValue, baseValue)
        && (property === 'visible' || property === 'fill' || property === 'stroke' || property === 'text');

      if (isNoOpVariantFallback) {
        continue;
      }

      changes.push({
        property,
        baseValue,
        effectiveValue,
        source,
      });
    }

    if (changes.length > 0) {
      layerChanges.push({
        nodeId: baseNode.id,
        scopedNodeId,
        nodeName: baseNode.name,
        nodeType: baseNode.type,
        changes,
      });
    }
  }

  return {
    componentId: component.id,
    componentName: component.name,
    targetId,
    effectiveSelection,
    activeVariants: activeAxes,
    hasRuntimeVariantOverride,
    effectiveNodes,
    layerChanges,
  };
}

/**
 * Summarizes all layer property overrides declared on a single `ComponentVariantOption`
 * across all layers and all properties dynamically.
 */
export function resolveVariantOptionChangeSummary(
  component: ComponentDefinition,
  option: ComponentVariantOption,
): EffectiveLayerChangeSummary[] {
  const summaries: EffectiveLayerChangeSummary[] = [];
  for (const node of component.document.nodes) {
    const patch = option.overrides[node.id];
    const entries = extractLayerOverrideEntries(patch);
    if (entries.length === 0) continue;
    const changes: EffectivePropertyChange[] = entries.map(([property, effectiveValue]) => ({
      property,
      baseValue: getNodeBasePropertyValue(node, property),
      effectiveValue,
      source: 'variant',
    }));
    summaries.push({
      nodeId: node.id,
      scopedNodeId: node.id,
      nodeName: node.name,
      nodeType: node.type,
      changes,
    });
  }
  return summaries;
}
