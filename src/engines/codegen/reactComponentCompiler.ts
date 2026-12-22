import { isAutoLayoutContainerNode } from '../../core/document/layers';
import {
  applyMorphGeometryToDesignNode,
  extractMorphSnapshotFromNode,
  parsePathMorphSnapshot,
} from '../../core/document/pathMorph';
import { hasActiveTrimPath } from '../../core/document/pathStudio';
import type {
  AssetReference,
  ComponentDefinition,
  ComponentInstanceNode,
  DesignNode,
  DesignTokenCollection,
  FolioProject,
} from '../../core/document/types';
import { isSafeHtmlClassName, isSafeHtmlId } from '../../core/document/cssUnits';
import { getAssetBundlePath } from '../../core/persistence/assetStore';
import {
  buildChildrenMap,
  buildShapeContainerClipId,
  buildVectorMaskDefsLines,
  collectSvgMaskIdsByNodeId,
  isVoidHtmlTag,
  needsClipHostWrapper,
  resolveSemanticTag,
  resolveTokenCssVar,
  roundCss,
  type DynamicTransformTargets,
} from './htmlCssCompiler';
import {
  emitCssTransformToSvgHelperLines,
  REACT_LOGIC_EVENT_KIND_UNION,
  REACT_LOGIC_OVERRIDE_TYPE,
} from '../prototype/codegen';
import { collectPageComponentInstances } from '../prototype/componentScope';
import { parseSetLayerActionsConfig } from '../prototype/setLayerActions';
import {
  buildInteractiveKeyboardAttr,
  escapeTsString,
  hasVisibleTextContent,
} from './reactCompilerUtils';
import {
  buildResolveNodeStyleCallExpr,
  buildVariantHiddenDeclarations,
  emitScopedComponentHelperLines,
  extractStaticCssFilterValue,
} from './reactComponentCleanHelpers';
import {
  buildComponentStylesheet,
  type VariantAxisMeta,
} from './reactComponentStylesheet';
import {
  buildInlineJsxSvgLines,
  buildShapeTrimOverlayJsxLines,
} from './reactSvgMarkup';
import {
  buildSurface3DInteractiveMarkupAttrs,
  buildSurface3DSvgFilterDefsLines,
  collectSurface3DSvgFilterIdsByNodeId,
} from '../effects3d';
import {
  sanitizeCssValue,
  sanitizeHref,
  toCamelCase,
  toCssClassName,
  toKebabCase,
} from './sanitize';
import type { CodeMappingEntry, CompiledCodeFile } from './types';

interface SlotMeta {
  id: string;
  name: string;
  targetNodeId: string;
  contentProp: string;
  visibleProp: string;
  fillProp: string;
  defaultText?: string;
}

export interface ComponentInteractionBindings {
  readonly eventKindsByNodeId: ReadonlyMap<string, ReadonlySet<string>>;
  readonly disabledTargetedNodeIds: ReadonlySet<string>;
}

export function collectComponentInteractionBindings(
  project: FolioProject,
): Map<string, ComponentInteractionBindings> {
  const eventsByComp = new Map<string, Map<string, Set<string>>>();
  const disabledByComp = new Map<string, Set<string>>();

  const addEvent = (componentId: string, localNodeId: string, kind: string) => {
    const cleanNodeId = localNodeId.trim();
    if (!cleanNodeId) return;
    let nodeMap = eventsByComp.get(componentId);
    if (!nodeMap) {
      nodeMap = new Map<string, Set<string>>();
      eventsByComp.set(componentId, nodeMap);
    }
    let kinds = nodeMap.get(cleanNodeId);
    if (!kinds) {
      kinds = new Set<string>();
      nodeMap.set(cleanNodeId, kinds);
    }
    kinds.add(kind);
  };

  const addDisabled = (componentId: string, localNodeId: string) => {
    const cleanNodeId = localNodeId.trim();
    if (!cleanNodeId) return;
    let set = disabledByComp.get(componentId);
    if (!set) {
      set = new Set<string>();
      disabledByComp.set(componentId, set);
    }
    set.add(cleanNodeId);
  };

  const componentsById = new Map(project.components.map((c) => [c.id, c]));

  const resolveScopedRoute = (
    compId: string,
    rawTargetId: string,
    onMatch: (targetCompId: string, targetLocalId: string) => void,
  ) => {
    const trimmed = rawTargetId.trim();
    if (!trimmed) return;
    const sepIdx = trimmed.indexOf('__');
    if (sepIdx <= 0) {
      onMatch(compId, trimmed);
      return;
    }
    const firstSeg = trimmed.slice(0, sepIdx);
    const rest = trimmed.slice(sepIdx + 2);
    const comp = componentsById.get(compId);
    const instChild = comp?.document.nodes.find(
      (n): n is ComponentInstanceNode => n.type === 'component-instance' && n.id === firstSeg,
    );
    if (instChild) {
      resolveScopedRoute(instChild.componentId, rest, onMatch);
    } else {
      onMatch(compId, trimmed);
    }
  };

  const inspectGraphNode = (
    graph: FolioProject['logicGraphs'][number],
    node: FolioProject['logicGraphs'][number]['nodes'][number],
    onEventTarget: (rawTargetId: string, kind: string) => void,
    onDisabledTarget: (rawTargetId: string) => void,
  ) => {
    const tid = typeof node.data.targetNodeId === 'string' ? node.data.targetNodeId.trim() : '';
    if (node.type === 'event.on-click' && tid) {
      const mode = String(node.data.mode ?? 'click');
      if (mode === 'double-click') onEventTarget(tid, 'double-click');
      else if (mode !== 'click-outside') onEventTarget(tid, 'click');
    } else if (node.type === 'event.on-hover' && tid) {
      const phase = String(node.data.phase ?? 'enter');
      onEventTarget(tid, phase === 'leave' ? 'hover-leave' : 'hover-enter');
    } else if (node.type === 'event.on-input' && tid) {
      const mode = String(node.data.mode ?? node.data.trigger ?? 'change');
      onEventTarget(tid, `input-${mode}`);
    } else if (node.type === 'event.on-drag' && tid) {
      const phase = String(node.data.phase ?? 'start');
      onEventTarget(tid, `drag-${phase}`);
    } else if (node.type === 'source.element' && tid) {
      const outgoingPorts = new Set(
        graph.connections.filter((c) => c.sourceNodeId === node.id).map((c) => c.sourcePortId),
      );
      if (outgoingPorts.has('onClick')) onEventTarget(tid, 'click');
      if (outgoingPorts.has('onHover')) onEventTarget(tid, 'hover-enter');
    } else if (node.type === 'source.component') {
      const outgoingPorts = new Set(
        graph.connections.filter((c) => c.sourceNodeId === node.id).map((c) => c.sourcePortId),
      );
      if (tid) {
        if (outgoingPorts.has('onClick') || outgoingPorts.size === 0) onEventTarget(tid, 'click');
        if (outgoingPorts.has('onHover')) onEventTarget(tid, 'hover-enter');
      }
    } else if (node.type === 'action.set-layer') {
      const parsed = parseSetLayerActionsConfig(node.data);
      if (parsed.mode === 'multi') {
        for (const group of parsed.config.targets) {
          if (group.properties.some((p) => p.property === 'disabled') && group.target.targetNodeId) {
            onDisabledTarget(group.target.targetNodeId);
          }
        }
      } else if (String(node.data.property ?? '') === 'disabled' && tid) {
        onDisabledTarget(tid);
      }
    }
  };

  // 1. Component-scoped graphs
  for (const graph of project.logicGraphs) {
    if (graph.scope !== 'component' || !graph.targetId) continue;
    const ownerComp = componentsById.get(graph.targetId);
    if (!ownerComp || !ownerComp.nodeLogicEnabled) continue;
    for (const node of graph.nodes) {
      inspectGraphNode(
        graph,
        node,
        (rawTid, kind) => resolveScopedRoute(ownerComp.id, rawTid, (cid, lid) => addEvent(cid, lid, kind)),
        (rawTid) => resolveScopedRoute(ownerComp.id, rawTid, (cid, lid) => addDisabled(cid, lid)),
      );
    }
  }

  // 2. Page & project graphs targeting scoped children of component instances (including nested instances)
  const pageInstancesByPrefix: Array<{ readonly prefix: string; readonly componentId: string }> = [];
  for (const page of project.pages) {
    const { expandedInstances } = collectPageComponentInstances(project, page);
    for (const inst of expandedInstances) {
      pageInstancesByPrefix.push({ prefix: `${inst.instanceId}__`, componentId: inst.componentId });
    }
  }
  // Sort longest prefix first so nested instances match before parent prefixes
  pageInstancesByPrefix.sort((a, b) => b.prefix.length - a.prefix.length);

  const matchScopedPageTarget = (rawTargetId: string): { componentId: string; localNodeId: string } | null => {
    for (const entry of pageInstancesByPrefix) {
      if (rawTargetId.startsWith(entry.prefix)) {
        const rest = rawTargetId.slice(entry.prefix.length);
        if (rest && !rest.includes('__')) {
          return { componentId: entry.componentId, localNodeId: rest };
        }
      }
    }
    return null;
  };

  for (const graph of project.logicGraphs) {
    if (graph.scope === 'component') continue;
    for (const node of graph.nodes) {
      inspectGraphNode(
        graph,
        node,
        (rawTid, kind) => {
          const matched = matchScopedPageTarget(rawTid);
          if (matched) addEvent(matched.componentId, matched.localNodeId, kind);
        },
        (rawTid) => {
          const matched = matchScopedPageTarget(rawTid);
          if (matched) addDisabled(matched.componentId, matched.localNodeId);
        },
      );
    }
  }

  const result = new Map<string, ComponentInteractionBindings>();
  for (const comp of project.components) {
    result.set(comp.id, {
      eventKindsByNodeId: eventsByComp.get(comp.id) ?? new Map<string, Set<string>>(),
      disabledTargetedNodeIds: disabledByComp.get(comp.id) ?? new Set<string>(),
    });
  }
  return result;
}

function buildScopedNodeEventAttrs(
  eventKinds: ReadonlySet<string> | undefined,
  scopedIdExpr: string,
): string[] {
  if (!eventKinds || eventKinds.size === 0) return [];
  const attrs: string[] = [];
  if (eventKinds.has('click')) {
    attrs.push(`onClick={onLogicEvent ? () => onLogicEvent("click", ${scopedIdExpr}) : undefined}`);
  }
  if (eventKinds.has('double-click')) {
    attrs.push(`onDoubleClick={onLogicEvent ? () => onLogicEvent("double-click", ${scopedIdExpr}) : undefined}`);
  }
  if (eventKinds.has('hover-enter')) {
    attrs.push(`onMouseEnter={onLogicEvent ? () => onLogicEvent("hover-enter", ${scopedIdExpr}) : undefined}`);
  }
  if (eventKinds.has('hover-leave')) {
    attrs.push(`onMouseLeave={onLogicEvent ? () => onLogicEvent("hover-leave", ${scopedIdExpr}) : undefined}`);
  }
  if (eventKinds.has('input-change')) {
    attrs.push(`onChange={onLogicEvent ? (ev) => onLogicEvent("input-change", ${scopedIdExpr}, { value: (ev.currentTarget as unknown as { value?: string }).value ?? ev.currentTarget.textContent ?? "" }) : undefined}`);
  }
  if (eventKinds.has('input-focus')) {
    attrs.push(`onFocus={onLogicEvent ? (ev) => onLogicEvent("input-focus", ${scopedIdExpr}, { value: (ev.currentTarget as unknown as { value?: string }).value ?? ev.currentTarget.textContent ?? "" }) : undefined}`);
  }
  if (eventKinds.has('input-blur')) {
    attrs.push(`onBlur={onLogicEvent ? (ev) => onLogicEvent("input-blur", ${scopedIdExpr}, { value: (ev.currentTarget as unknown as { value?: string }).value ?? ev.currentTarget.textContent ?? "" }) : undefined}`);
  }
  if (eventKinds.has('input-submit')) {
    attrs.push(`onSubmit={onLogicEvent ? (ev) => { ev.preventDefault(); onLogicEvent("input-submit", ${scopedIdExpr}); } : undefined}`);
  }
  if (eventKinds.has('drag-start')) {
    attrs.push(`onPointerDown={onLogicEvent ? (ev) => onLogicEvent("drag-start", ${scopedIdExpr}, { x: ev.clientX ?? 0, y: ev.clientY ?? 0 }) : undefined}`);
  }
  if (eventKinds.has('drag-move')) {
    attrs.push(`onPointerMove={onLogicEvent ? (ev) => onLogicEvent("drag-move", ${scopedIdExpr}, { x: ev.clientX ?? 0, y: ev.clientY ?? 0 }) : undefined}`);
  }
  if (eventKinds.has('drag-drop')) {
    attrs.push(`onPointerUp={onLogicEvent ? (ev) => onLogicEvent("drag-drop", ${scopedIdExpr}, { x: ev.clientX ?? 0, y: ev.clientY ?? 0 }) : undefined}`);
  }
  return attrs;
}

function buildNestedInstancePropsList(
  node: ComponentInstanceNode,
  comp: ComponentDefinition,
  cls: string,
  childSupportsScopedLogic: boolean,
  parentSupportsScopedLogic: boolean,
): { props: string[]; needsScale: boolean } {
  const masterW = Math.max(1, comp.document.width);
  const masterH = Math.max(1, comp.document.height);
  const scaleX = node.width / masterW;
  const scaleY = node.height / masterH;
  const needsScale = Math.abs(scaleX - 1) > 0.001 || Math.abs(scaleY - 1) > 0.001;

  const instanceProps: string[] = needsScale
    ? [`style={{ transform: ${escapeTsString(`scale(${roundCss(scaleX)}, ${roundCss(scaleY)})`)}, transformOrigin: "top left" }}`]
    : [`className=${escapeTsString(cls)}`];

  const usedPropNames = new Set<string>(
    childSupportsScopedLogic
      ? ['className', 'style', 'overrides', 'omitRootDataAttrs', 'instanceId', 'logicOverrides', 'onLogicEvent']
      : ['className', 'style', 'overrides', 'omitRootDataAttrs'],
  );
  const allocProp = (raw: string, fallback: string): string => {
    const base = toCamelCase(raw, fallback);
    let candidate = base;
    let idx = 2;
    while (usedPropNames.has(candidate)) {
      candidate = `${base}${idx}`;
      idx += 1;
    }
    usedPropNames.add(candidate);
    return candidate;
  };

  for (const axis of comp.variants ?? []) {
    const propName = allocProp(axis.name, 'variant');
    const chosenId = node.variantSelection?.[axis.id] ?? axis.defaultOptionId;
    const opt = axis.options.find((o) => o.id === chosenId) ?? axis.options[0];
    if (opt) {
      if (parentSupportsScopedLogic) {
        const unionType = axis.options.map((o) => escapeTsString(o.label)).join(' | ') || 'string';
        instanceProps.push(
          `${propName}={(logicOverrides?.[scopedId(${escapeTsString(node.id)})]?.variants?.[${escapeTsString(axis.id)}] ?? ${escapeTsString(opt.label)}) as ${unionType}}`,
        );
      } else {
        instanceProps.push(`${propName}=${escapeTsString(opt.label)}`);
      }
    }
  }
  for (const slot of comp.slots ?? []) {
    const contentProp = allocProp(slot.name, 'slot');
    const visibleProp = allocProp(`${slot.name}Visible`, 'slotVisible');
    const fillProp = allocProp(`${slot.name}Fill`, 'slotFill');
    const assignment = node.slotAssignments?.[slot.id];
    if (assignment?.text !== undefined) {
      instanceProps.push(`${contentProp}=${escapeTsString(assignment.text)}`);
    }
    if (assignment?.visible !== undefined) {
      instanceProps.push(`${visibleProp}={${assignment.visible ? 'true' : 'false'}}`);
    }
    if (assignment?.fill !== undefined) {
      instanceProps.push(`${fillProp}=${escapeTsString(sanitizeCssValue(assignment.fill, 'transparent'))}`);
    }
  }
  const cleanedOverrides: Record<string, { fill?: string; text?: string }> = {};
  for (const [childId, ov] of Object.entries(node.overrides).sort(([left], [right]) =>\n      left < right ? -1 : left > right ? 1 : 0,\n    )) {
    const entry: { fill?: string; text?: string } = {};
    if (ov.fill !== undefined) entry.fill = sanitizeCssValue(ov.fill, 'transparent');
    if (ov.text !== undefined) entry.text = ov.text;
    if (entry.fill !== undefined || entry.text !== undefined) {
      cleanedOverrides[childId] = entry;
    }
  }
  if (Object.keys(cleanedOverrides).length > 0) {
    instanceProps.push(`overrides={${JSON.stringify(cleanedOverrides)}}`);
  }
  if (parentSupportsScopedLogic && childSupportsScopedLogic) {
    instanceProps.push(`instanceId={scopedId(${escapeTsString(node.id)})}`);
    instanceProps.push('logicOverrides={logicOverrides}');
    instanceProps.push('onLogicEvent={onLogicEvent}');
  }

  return { props: instanceProps, needsScale };
}

export function buildComponentFiles(
  component: ComponentDefinition,
  componentName: string,
  tokens: DesignTokenCollection,
  componentsById: ReadonlyMap<string, ComponentDefinition>,
  componentNamesById: ReadonlyMap<string, string>,
  assetsById: ReadonlyMap<string, AssetReference>,
  supportsScopedLogic: boolean,
  componentsWithScopedLogic: ReadonlySet<string>,
  dynamicTransformTargets?: DynamicTransformTargets,
  interactionBindings?: ComponentInteractionBindings,
  requiredAnchorIds?: ReadonlySet<string>,
): CompiledCodeFile[] {
  const rootClass = `folio-comp-${toKebabCase(component.name, 'component')}`;
  const compMaskPrefix = toKebabCase(componentName, 'comp');
  const eventKindsByNodeId = interactionBindings?.eventKindsByNodeId ?? new Map<string, ReadonlySet<string>>();
  const disabledTargetedNodeIds = interactionBindings?.disabledTargetedNodeIds ?? new Set<string>();
  const usedProps = new Set<string>(
    supportsScopedLogic
      ? ['className', 'style', 'overrides', 'omitRootDataAttrs', 'instanceId', 'logicOverrides', 'onLogicEvent']
      : ['className', 'style', 'overrides', 'omitRootDataAttrs'],
  );

  const allocProp = (raw: string, fallback: string): string => {
    const base = toCamelCase(raw, fallback);
    let candidate = base;
    let index = 2;
    while (usedProps.has(candidate)) {
      candidate = `${base}${index}`;
      index += 1;
    }
    usedProps.add(candidate);
    return candidate;
  };

  const variantAxes: VariantAxisMeta[] = (component.variants ?? []).map((axis) => {
    const defaultOpt = axis.options.find((opt) => opt.id === axis.defaultOptionId) ?? axis.options[0];
    const propName = allocProp(axis.name, 'variant');
    return {
      id: axis.id,
      name: axis.name,
      propName,
      dataAttr: `data-variant-${toKebabCase(axis.name, 'variant')}`,
      defaultLabel: defaultOpt?.label ?? '',
      options: axis.options.map((opt) => ({ id: opt.id, label: opt.label })),
    };
  });

  const slots: SlotMeta[] = (component.slots ?? []).map((slot) => {
    const contentProp = allocProp(slot.name, 'slot');
    const visibleProp = allocProp(`${slot.name}Visible`, 'slotVisible');
    const fillProp = allocProp(`${slot.name}Fill`, 'slotFill');
    return {
      id: slot.id,
      name: slot.name,
      targetNodeId: slot.targetNodeId,
      contentProp,
      visibleProp,
      fillProp,
      defaultText: slot.defaultText,
    };
  });

  const slotByTargetId = new Map<string, SlotMeta>();
  for (const slot of slots) {
    slotByTargetId.set(slot.targetNodeId, slot);
  }

  // Track which master nodes are targeted by any variant override (visibility or text)
  const variantTargetedNodes = new Set<string>();
  const variantVisibilityNodeIds = new Set<string>();
  const variantTextRulesByNodeId = new Map<string, Array<{ propName: string; optionLabel: string; text: string }>>();
  const variantVisRulesByNodeId = new Map<string, Array<{ propName: string; optionLabel: string; visible: boolean }>>();
  for (const axisMeta of variantAxes) {
    const axis = (component.variants ?? []).find((item) => item.id === axisMeta.id);
    if (!axis) continue;
    for (const option of axis.options) {
      for (const [targetId, patch] of Object.entries(option.overrides).sort(([left], [right]) =>\n        left < right ? -1 : left > right ? 1 : 0,\n      )) {
        variantTargetedNodes.add(targetId);
        if (patch.visible !== undefined) {
          variantVisibilityNodeIds.add(targetId);
          const vList = variantVisRulesByNodeId.get(targetId) ?? [];
          vList.push({ propName: axisMeta.propName, optionLabel: option.label, visible: patch.visible });
          variantVisRulesByNodeId.set(targetId, vList);
        }
        if (patch.text !== undefined) {
          const list = variantTextRulesByNodeId.get(targetId) ?? [];
          list.push({ propName: axisMeta.propName, optionLabel: option.label, text: patch.text });
          variantTextRulesByNodeId.set(targetId, list);
        }
      }
    }
  }

  const compTrimNodeIds = new Set<string>();
  const compMorphNodeIds = new Set<string>();
  const compMultiContourMorphNodeIds = new Set<string>();
  const compInitialMorphSnapshots = new Map<string, string>();
  for (const clip of component.animations ?? []) {
    for (const track of clip.tracks) {
      if (track.keyframes.length === 0) continue;
      if (track.property === 'trimStart' || track.property === 'trimEnd' || track.property === 'trimOffset') {
        compTrimNodeIds.add(track.targetNodeId);
      } else if (track.property === 'pathMorph') {
        compMorphNodeIds.add(track.targetNodeId);
        const sortedKfs = [...track.keyframes].sort((a, b) => a.timeMs - b.timeMs);
        if (!compInitialMorphSnapshots.has(track.targetNodeId) && typeof sortedKfs[0]?.value === 'string') {
          compInitialMorphSnapshots.set(track.targetNodeId, sortedKfs[0].value);
        }
        if (sortedKfs.some((kf) => typeof kf.value === 'string' && parsePathMorphSnapshot(kf.value)?.subpaths?.length)) {
          compMultiContourMorphNodeIds.add(track.targetNodeId);
        }
      }
    }
  }

  const svgMaskIdsByNodeId = collectSvgMaskIdsByNodeId(
    component.document.nodes,
    compMaskPrefix,
    { dynamicTransformTargets },
  );
  const compSurface3DFilterIdsByNodeId = collectSurface3DSvgFilterIdsByNodeId(
    component.document.nodes,
    compMaskPrefix,
    { morphNodeIds: compMorphNodeIds },
  );
  const clippedShapeContainerIds = new Map<string, string>();
  for (const node of component.document.nodes) {
    if (node.type === 'path' && node.isContainer === true && node.clipContent === true) {
      clippedShapeContainerIds.set(node.id, buildShapeContainerClipId(compMaskPrefix, node.id));
    }
  }
  const needsUniqueSvgIdScope =
    svgMaskIdsByNodeId.size > 0
    || clippedShapeContainerIds.size > 0
    || compSurface3DFilterIdsByNodeId.size > 0;

  const usedNestedComponents = new Set<string>();
  for (const node of component.document.nodes) {
    if (
      node.type === 'component-instance'
      && node.componentId !== component.id
      && componentsById.has(node.componentId)
    ) {
      usedNestedComponents.add(node.componentId);
    }
  }

  const lines: string[] = [
    '// Generated by FOLIO Code Engine — Component Contract',
    '// Precedence: Master -> Variants -> Slots -> Local Overrides -> Tokens.',
    needsUniqueSvgIdScope ? "import React, { useId } from 'react';" : "import React from 'react';",
  ];
  for (const nestedCompId of usedNestedComponents) {
    const nestedCompName = componentNamesById.get(nestedCompId);
    if (nestedCompName) {
      lines.push(`import { ${nestedCompName} } from './${nestedCompName}';`);
    }
  }
  lines.push(`import './${componentName}.css';`);
  lines.push('');

  let compUsesMaskTransformHelper = false;
  const compMaskDefs = buildVectorMaskDefsLines(
    component.document.nodes,
    compMaskPrefix,
    true,
    '      ',
    {
      isInstanceChild: true,
      dynamicTransformTargets,
      componentsById,
      tokens,
      jsxMaskIdExpr: needsUniqueSvgIdScope
        ? (baseMaskId) => `\`${baseMaskId}-\${svgScopeId}\``
        : undefined,
      jsxMaskBaseIdExpr: supportsScopedLogic
        ? (localId) => `scopedId(${escapeTsString(localId)})`
        : undefined,
      jsxTransformExpr: supportsScopedLogic
        ? ({ localNodeId, cx, cy, width, height, staticTransform }) => {
            const isTargeted = Boolean(
              dynamicTransformTargets?.hasWildcard
              || dynamicTransformTargets?.ids.has(localNodeId),
            );
            if (!isTargeted) return undefined;
            compUsesMaskTransformHelper = true;
            const staticArg = staticTransform ? `, ${escapeTsString(staticTransform)}` : '';
            return `folioCssTransformToSvg(logicOverrides?.[scopedId(${escapeTsString(localNodeId)})]?.transform, ${cx}, ${cy}, ${width}, ${height}${staticArg})`;
          }
        : undefined,
    },
  );
  const compSurface3DFilterDefs = buildSurface3DSvgFilterDefsLines(
    component.document.nodes,
    compMaskPrefix,
    true,
    '      ',
    {
      morphNodeIds: compMorphNodeIds,
      jsxFilterIdExpr: needsUniqueSvgIdScope
        ? (baseFilterId) => `\`${baseFilterId}-\${svgScopeId}\``
        : undefined,
    },
  );
  if (compUsesMaskTransformHelper) {
    lines.push(...emitCssTransformToSvgHelperLines('ts', ''));
    lines.push('');
  }

  const propLines: string[] = [];
  const destructuredProps: string[] = [];

  for (const axisMeta of variantAxes) {
    const unionType = axisMeta.options.map((opt) => escapeTsString(opt.label)).join(' | ') || 'string';
    propLines.push(`  ${axisMeta.propName}?: ${unionType};`);
    destructuredProps.push(
      axisMeta.defaultLabel
        ? `${axisMeta.propName} = ${escapeTsString(axisMeta.defaultLabel)}`
        : axisMeta.propName,
    );
  }

  for (const slot of slots) {
    propLines.push(`  ${slot.contentProp}?: React.ReactNode;`);
    propLines.push(`  ${slot.visibleProp}?: boolean;`);
    propLines.push(`  ${slot.fillProp}?: string;`);
    destructuredProps.push(slot.contentProp, slot.visibleProp, slot.fillProp);
  }

  propLines.push('  overrides?: Record<string, { fill?: string; text?: string }>;');
  if (supportsScopedLogic) {
    propLines.push('  instanceId?: string;');
    propLines.push(`  logicOverrides?: Record<string, ${REACT_LOGIC_OVERRIDE_TYPE}>;`);
    propLines.push(
      `  onLogicEvent?: (kind: ${REACT_LOGIC_EVENT_KIND_UNION}, targetId: string, payload?: Record<string, unknown>) => void;`,
    );
  }
  propLines.push('  className?: string;');
  propLines.push('  style?: React.CSSProperties;');
  propLines.push('  omitRootDataAttrs?: boolean;');
  destructuredProps.push(
    'overrides',
    ...(supportsScopedLogic ? ['instanceId', 'logicOverrides', 'onLogicEvent'] : []),
    'className',
    'style',
    'omitRootDataAttrs',
  );

  lines.push(`export interface ${componentName}Props {`);
  lines.push(...propLines);
  lines.push('}');
  lines.push('');

  lines.push(`export function ${componentName}({`);
  for (const entry of destructuredProps) {
    lines.push(`  ${entry},`);
  }
  lines.push(`}: ${componentName}Props) {`);
  if (needsUniqueSvgIdScope) {
    lines.push("  const svgScopeId = useId().replace(/[^a-zA-Z0-9_-]/g, '');");
  }
  if (supportsScopedLogic) {
    lines.push('  const scopedId = (localId: string) => (instanceId ? `${instanceId}__${localId}` : localId);');
  }

  const masterNodeById = new Map(component.document.nodes.map((n) => [n.id, n]));
  const { roots, childrenByParent } = buildChildrenMap(component.document.nodes);

  // Precompute variant-driven text resolution for any node that has variant text overrides
  const variantTextVarByNodeId = new Map<string, string>();
  let variantTextCounter = 0;
  for (const [targetId, rules] of variantTextRulesByNodeId.entries()) {
    variantTextCounter += 1;
    const varName = `variantText_${variantTextCounter}`;
    variantTextVarByNodeId.set(targetId, varName);
    lines.push(`  let ${varName}: string | undefined;`);
    for (const rule of rules) {
      lines.push(`  if (${rule.propName} === ${escapeTsString(rule.optionLabel)}) ${varName} = ${escapeTsString(rule.text)};`);
    }
  }

  // Precompute concise, deduplicated variant-driven visibility state (eliminating dead hidden vars)
  const variantHiddenDecls = buildVariantHiddenDeclarations(
    variantVisRulesByNodeId,
    masterNodeById,
    variantAxes.map((axis) => ({
      propName: axis.propName,
      optionLabels: axis.options.map((opt) => opt.label),
    })),
  );
  const variantHiddenVarByNodeId = variantHiddenDecls.varByNodeId;
  if (variantHiddenDecls.lines.length > 0) {
    lines.push(...variantHiddenDecls.lines);
  }

  if (supportsScopedLogic) {
    const helperLines = emitScopedComponentHelperLines({
      includeResolveNodeStyle: roots.length > 0,
      includeIsNodeHidden: variantHiddenVarByNodeId.size > 0,
    });
    if (helperLines.length > 0) {
      lines.push(...helperLines);
    }
  }

  const rootAttrs: string[] = [
    `className={[${escapeTsString(rootClass)}, className].filter(Boolean).join(' ')}`,
    ...(supportsScopedLogic ? ['data-folio-id={omitRootDataAttrs ? undefined : instanceId}'] : []),
    ...(supportsScopedLogic ? ['data-folio-component-instance-id={omitRootDataAttrs ? undefined : instanceId}'] : []),
    `data-folio-component={omitRootDataAttrs ? undefined : ${escapeTsString(component.id)}}`,
  ];
  for (const axisMeta of variantAxes) {
    rootAttrs.push(`${axisMeta.dataAttr}={${axisMeta.propName}}`);
  }
  rootAttrs.push('style={style}');

  lines.push('  return (');
  lines.push(`    <div ${rootAttrs.join(' ')}>`);
  if (compMaskDefs.length > 0) {
    lines.push(...compMaskDefs);
  }
  if (compSurface3DFilterDefs.length > 0) {
    lines.push(...compSurface3DFilterDefs);
  }
  const mappings: CodeMappingEntry[] = [];

  const emitMasterJsx = (node: DesignNode, depth: number) => {
    const slot = slotByTargetId.get(node.id);
    const hasVariantTarget = variantTargetedNodes.has(node.id);
    if (!node.visible && !slot && !hasVariantTarget && !supportsScopedLogic) return;

    const usesClipHost = needsClipHostWrapper(node, masterNodeById, { dynamicTransformTargets });
    const outerIndent = '  '.repeat(depth);
    const nodeDepth = usesClipHost ? depth + 1 : depth;
    const indent = '  '.repeat(nodeDepth);
    const tag = resolveSemanticTag(node);
    const cls = toCssClassName('fc', node.name, node.id);
    const startLine = lines.length + 1;
    const nodeIdLit = escapeTsString(node.id);
    const scopedIdExpr = `scopedId(${nodeIdLit})`;
    const dynOvExpr = `logicOverrides?.[${scopedIdExpr}]`;
    const variantHiddenVar = variantHiddenVarByNodeId.get(node.id);

    const extraClass =
      node.className?.trim() && isSafeHtmlClassName(node.className.trim())
        ? ` ${node.className.trim()}`
        : '';
    const attrs: string[] = [];
    if (node.htmlId?.trim() && isSafeHtmlId(node.htmlId.trim())) {
      attrs.push(`id=${escapeTsString(node.htmlId.trim())}`);
    }
    attrs.push(`className=${escapeTsString(`${cls}${extraClass}`)}`);
    if (node.physicsCollider === true) {
      if (node.physicsColliderSensor === true) {
        attrs.push('data-folio-physics-sensor="true"');
      } else {
        attrs.push('data-folio-physics-solid="true"');
        if (node.physicsColliderOneWay === true) attrs.push('data-folio-physics-one-way="true"');
        if (node.physicsColliderMoving === true) attrs.push('data-folio-physics-moving="true"');
      }
    }
    if (!requiredAnchorIds || requiredAnchorIds.has(node.id) || node.physicsCollider === true || node.physicsColliderSensor === true) {
      attrs.push(supportsScopedLogic ? `data-folio-id={${scopedIdExpr}}` : `data-folio-id=${nodeIdLit}`);
    }
    const nodeEventKinds = supportsScopedLogic ? eventKindsByNodeId.get(node.id) : undefined;
    const hasClick = Boolean(nodeEventKinds?.has('click'));
    const hasDoubleClick = Boolean(nodeEventKinds?.has('double-click'));
    const isNativeInteractive = tag === 'button' || tag === 'a' || tag === 'input';
    const isKeyboardClickable = !isNativeInteractive && (hasClick || hasDoubleClick);
    const isDynamicDisabled = supportsScopedLogic && disabledTargetedNodeIds.has(node.id);
    const disabledExpr = isDynamicDisabled ? `Boolean(${dynOvExpr}?.disabled)` : undefined;

    if (node.ariaLabel?.trim()) {
      attrs.push(`aria-label=${escapeTsString(node.ariaLabel.trim())}`);
    } else if (
      (isKeyboardClickable || tag === 'button')
      && node.name.trim()
      && !hasVisibleTextContent(node, childrenByParent)
    ) {
      attrs.push(`aria-label=${escapeTsString(node.name.trim())}`);
    }
    const effectiveVariantHiddenExpr = variantHiddenVar
      ? supportsScopedLogic
        ? `isNodeHidden(${nodeIdLit}, ${variantHiddenVar})`
        : variantHiddenVar
      : undefined;
    if (effectiveVariantHiddenExpr) {
      attrs.push(`aria-hidden={${effectiveVariantHiddenExpr} ? "true" : undefined}`);
    }
    if (isKeyboardClickable) {
      attrs.push('role="button"');
    }
    if (isKeyboardClickable) {
      const inactiveConds: string[] = [];
      if (effectiveVariantHiddenExpr) inactiveConds.push(effectiveVariantHiddenExpr);
      if (disabledExpr) inactiveConds.push(disabledExpr);
      if (inactiveConds.length > 0) {
        attrs.push(`tabIndex={${inactiveConds.join(' || ')} ? -1 : 0}`);
      } else {
        attrs.push('tabIndex={0}');
      }
    } else if (effectiveVariantHiddenExpr) {
      const hasInteractiveEvents = supportsScopedLogic && (nodeEventKinds?.size ?? 0) > 0;
      if (isNativeInteractive || hasInteractiveEvents) {
        attrs.push(`tabIndex={${effectiveVariantHiddenExpr} ? -1 : undefined}`);
      }
    }
    if (tag === 'a') {
      attrs.push(`href=${escapeTsString(sanitizeHref(node.href) ?? '#')}`);
      if (node.linkTarget === '_blank') {
        attrs.push('target="_blank"');
        attrs.push('rel="noopener noreferrer"');
      }
    }
    if (tag === 'button') {
      attrs.push('type="button"');
    }
    if (supportsScopedLogic) {
      attrs.push(...buildScopedNodeEventAttrs(nodeEventKinds, scopedIdExpr));
      if (isKeyboardClickable) {
        attrs.push(
          buildInteractiveKeyboardAttr({
            eventKind: hasClick ? 'click' : 'double-click',
            isScopedComponent: true,
            idExpr: scopedIdExpr,
            disabledExpr,
          }),
        );
      }
      if (isDynamicDisabled) {
        attrs.push(`aria-disabled={${dynOvExpr}?.disabled ? "true" : undefined}`);
        if (tag === 'button' || tag === 'input') {
          attrs.push(`disabled={Boolean(${dynOvExpr}?.disabled)}`);
        }
      }
    }

    const surface3dInteractiveAttrs = buildSurface3DInteractiveMarkupAttrs(node.surface3d);
    if (surface3dInteractiveAttrs.length > 0) {
      attrs.push(...surface3dInteractiveAttrs);
    }

    // Build inline style override expression respecting canonical precedence:
    // Master -> Variants -> Slots -> Local Overrides -> Tokens (+ Runtime Logic Overrides).
    // When fill is bound to a Design Token, the token CSS variable governs final color.
    const hasBoundFill = Boolean(resolveTokenCssVar(tokens, node.tokenBindings?.fill));
    const directFillExpr = `overrides?.[${nodeIdLit}]?.fill`;
    const baseFillExpr = slot
      ? `${directFillExpr} ?? ${slot.fillProp}`
      : directFillExpr;
    const effectiveFillExpr = supportsScopedLogic
      ? `${dynOvExpr}?.fill ?? ${baseFillExpr}`
      : baseFillExpr;

    const shownDisplay: 'flex' | 'grid' | 'block' = isAutoLayoutContainerNode(node)
      ? node.layout.mode === 'flex'
        ? 'flex'
        : 'grid'
      : 'block';
    const extraStyleEntries: string[] = [];
    const baseMaskId = svgMaskIdsByNodeId.get(node.id);
    if (baseMaskId && !usesClipHost) {
      extraStyleEntries.push(`mask: \`url(#${baseMaskId}-\${svgScopeId})\``);
      extraStyleEntries.push(`WebkitMask: \`url(#${baseMaskId}-\${svgScopeId})\``);
    }
    const baseContainerClipId = clippedShapeContainerIds.get(node.id);
    if (baseContainerClipId) {
      extraStyleEntries.push(`clipPath: \`url(#${baseContainerClipId}-\${svgScopeId})\``);
      extraStyleEntries.push(`WebkitClipPath: \`url(#${baseContainerClipId}-\${svgScopeId})\``);
    }
    const baseSurface3DFilterId = compSurface3DFilterIdsByNodeId.get(node.id);
    if (baseSurface3DFilterId) {
      const isMorphRenderedAsSvg =
        (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse')
        && compMorphNodeIds.has(node.id);
      const staticFilter = extractStaticCssFilterValue(node, isMorphRenderedAsSvg);
      extraStyleEntries.push(
        staticFilter
          ? `filter: \`url(#${baseSurface3DFilterId}-\${svgScopeId}) ${staticFilter}\``
          : `filter: \`url(#${baseSurface3DFilterId}-\${svgScopeId})\``,
      );
    }

    let styleAttr: string | undefined;
    if (supportsScopedLogic) {
      const callExpr = buildResolveNodeStyleCallExpr({
        nodeId: node.id,
        node,
        shownDisplay,
        baseHidden: !node.visible && !slot && !hasVariantTarget,
        variantHiddenVar,
        hasBoundFill,
        fallbackFillExpr: baseFillExpr,
        slotVisibleProp: slot?.visibleProp,
        canDisable: disabledTargetedNodeIds.has(node.id),
        extraStyleEntries,
      });
      styleAttr = `style={${callExpr}}`;
      attrs.push(styleAttr);
    } else {
      const styleParts: string[] = [...extraStyleEntries];
      const runtimeFillExpr = hasBoundFill ? undefined : baseFillExpr;
      if (runtimeFillExpr) {
        if (node.type === 'text') {
          styleParts.push(`...(${runtimeFillExpr} ? { color: ${runtimeFillExpr} } : {})`);
        } else if (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') {
          styleParts.push(`...(${runtimeFillExpr} ? { background: ${runtimeFillExpr} } : {})`);
        }
      }
      if (slot) {
        styleParts.push(
          `...(${slot.visibleProp} === false ? { display: 'none' } : ${slot.visibleProp} === true ? { display: ${escapeTsString(shownDisplay)} } : {})`,
        );
      }
      if (styleParts.length > 0) {
        styleAttr = `style={{ ${styleParts.join(', ')} }}`;
        attrs.push(styleAttr);
      }
    }

    if (usesClipHost) {
      const clipHostAttrs: string[] = [
        `className=${escapeTsString(`${cls}__clip-host`)}`,
        supportsScopedLogic ? `data-folio-clip-host={${scopedIdExpr}}` : `data-folio-clip-host=${nodeIdLit}`,
      ];
      if (baseMaskId) {
        clipHostAttrs.push(
          `style={{ mask: \`url(#${baseMaskId}-\${svgScopeId})\`, WebkitMask: \`url(#${baseMaskId}-\${svgScopeId})\`, maskClip: "no-clip", WebkitMaskClip: "no-clip" }}`,
        );
      }
      lines.push(`${outerIndent}<div ${clipHostAttrs.join(' ')}>`);
    }

    if (node.type === 'component-instance') {
      const childComp = node.componentId !== component.id ? componentsById.get(node.componentId) : undefined;
      const childCompName = node.componentId !== component.id ? componentNamesById.get(node.componentId) : undefined;
      if (childComp && childCompName) {
        const childSupportsScoped = componentsWithScopedLogic.has(childComp.id);
        const { props: nestedProps, needsScale } = buildNestedInstancePropsList(
          node,
          childComp,
          cls,
          childSupportsScoped,
          supportsScopedLogic,
        );
        if (needsScale || slot || supportsScopedLogic) {
          const wrapperAttrs = [
            `className=${escapeTsString(cls)}`,
            ...(!requiredAnchorIds || requiredAnchorIds.has(node.id)
              ? [supportsScopedLogic ? `data-folio-id={${scopedIdExpr}}` : `data-folio-id=${nodeIdLit}`]
              : []),
            `data-folio-component=${escapeTsString(node.componentId)}`,
            supportsScopedLogic
              ? `data-folio-component-instance-id={${scopedIdExpr}}`
              : `data-folio-component-instance-id={${nodeIdLit}}`,
          ];
          if (supportsScopedLogic) {
            if (isKeyboardClickable) {
              wrapperAttrs.push('role="button"');
              const inactiveConds: string[] = [];
              if (effectiveVariantHiddenExpr) inactiveConds.push(effectiveVariantHiddenExpr);
              if (disabledExpr) inactiveConds.push(disabledExpr);
              wrapperAttrs.push(inactiveConds.length > 0 ? `tabIndex={${inactiveConds.join(' || ')} ? -1 : 0}` : 'tabIndex={0}');
              if (node.ariaLabel?.trim()) {
                wrapperAttrs.push(`aria-label=${escapeTsString(node.ariaLabel.trim())}`);
              } else if (node.name.trim()) {
                wrapperAttrs.push(`aria-label=${escapeTsString(node.name.trim())}`);
              }
            }
            wrapperAttrs.push(...buildScopedNodeEventAttrs(nodeEventKinds, scopedIdExpr));
            if (isKeyboardClickable) {
              wrapperAttrs.push(
                buildInteractiveKeyboardAttr({
                  eventKind: hasClick ? 'click' : 'double-click',
                  isScopedComponent: true,
                  idExpr: scopedIdExpr,
                  disabledExpr,
                }),
              );
            }
            if (isDynamicDisabled) {
              wrapperAttrs.push(`aria-disabled={${dynOvExpr}?.disabled ? "true" : undefined}`);
            }
          }
          if (styleAttr) {
            wrapperAttrs.push(styleAttr);
          }
          const innerProps = [
            ...(needsScale
              ? nestedProps
              : nestedProps.filter((prop) => !prop.startsWith('className='))),
            'omitRootDataAttrs',
          ];
          lines.push(`${indent}<div ${wrapperAttrs.join(' ')}>`);
          lines.push(`${indent}  <${childCompName}${innerProps.length > 0 ? ` ${innerProps.join(' ')}` : ''} />`);
          lines.push(`${indent}</div>`);
        } else {
          lines.push(`${indent}<${childCompName} ${nestedProps.join(' ')} />`);
        }
      } else {
        lines.push(`${indent}<div ${attrs.join(' ')} />`);
      }
    } else if (node.type === 'image') {
      const asset = assetsById.get(node.assetId);
      const src = asset ? `/${getAssetBundlePath(asset)}` : '';
      const alt = node.alt ?? node.name;
      const srcAttr = supportsScopedLogic
        ? `src={${dynOvExpr}?.imageUrl || ${escapeTsString(src)}}`
        : `src=${escapeTsString(src)}`;
      lines.push(`${indent}<img ${attrs.join(' ')} ${srcAttr} alt=${escapeTsString(alt)} />`);
    } else if (node.type === 'text') {
      const variantTextVar = variantTextVarByNodeId.get(node.id);
      const fallbackText =
        slot?.defaultText !== undefined
          ? escapeTsString(slot.defaultText)
          : escapeTsString(node.text);
      const baseWithVariant = variantTextVar
        ? `${variantTextVar} ?? ${fallbackText}`
        : fallbackText;
      const directTextExpr = `overrides?.[${nodeIdLit}]?.text`;
      const baseContentExpr = slot
        ? `${directTextExpr} ?? (${slot.contentProp} !== undefined ? ${slot.contentProp} : (${baseWithVariant}))`
        : `${directTextExpr} ?? (${baseWithVariant})`;
      const contentExpr = supportsScopedLogic
        ? `${dynOvExpr}?.text ?? (${baseContentExpr})`
        : baseContentExpr;
      if (tag === 'input') {
        lines.push(`${indent}<input ${attrs.join(' ')} type="text" defaultValue={${contentExpr}} />`);
      } else if (tag === 'img') {
        lines.push(`${indent}<img ${attrs.join(' ')} src="" alt={${contentExpr}} />`);
      } else {
        lines.push(`${indent}<${tag} ${attrs.join(' ')}>{${contentExpr}}</${tag}>`);
      }
    } else if (node.type === 'path') {
      const wrapperTag = isVoidHtmlTag(tag) ? 'div' : tag;
      const children = childrenByParent.get(node.id) ?? [];
      const isMorph = compMorphNodeIds.has(node.id);
      const isTrim = compTrimNodeIds.has(node.id) || hasActiveTrimPath(node.style);
      const containerClipIdExpr = baseContainerClipId
        ? `\`${baseContainerClipId}-\${svgScopeId}\``
        : undefined;
      lines.push(`${indent}<${wrapperTag} ${attrs.join(' ')}>`);
      lines.push(
        ...buildInlineJsxSvgLines(node, tokens, `${indent}  `, effectiveFillExpr, {
          isMorphTarget: isMorph,
          isTrimTarget: isTrim,
          asBackdrop: children.length > 0 || node.isContainer === true,
          forceEvenOdd: compMultiContourMorphNodeIds.has(node.id),
          containerClipIdExpr,
          dynamicFillTransitionExpr: supportsScopedLogic ? `${dynOvExpr}?.propTransitions?.fill` : undefined,
        }),
      );
      for (const child of children) {
        emitMasterJsx(child, nodeDepth + 1);
      }
      lines.push(`${indent}</${wrapperTag}>`);
    } else if (
      (node.type === 'ellipse' || node.type === 'rect' || node.type === 'frame') &&
      compMorphNodeIds.has(node.id)
    ) {
      const wrapperTag = isVoidHtmlTag(tag) ? 'div' : tag;
      const children =
        node.type === 'frame' || ((node.type === 'rect' || node.type === 'ellipse') && node.isContainer === true)
          ? (childrenByParent.get(node.id) ?? [])
          : [];
      const snap = compInitialMorphSnapshots.get(node.id) ?? extractMorphSnapshotFromNode(node);
      const projected = snap ? applyMorphGeometryToDesignNode(node, snap) : null;
      const isTrim = compTrimNodeIds.has(node.id) || hasActiveTrimPath(node.style);
      lines.push(`${indent}<${wrapperTag} ${attrs.join(' ')}>`);
      if (projected && projected.type === 'path') {
        lines.push(
          ...buildInlineJsxSvgLines(projected, tokens, `${indent}  `, effectiveFillExpr, {
            isMorphTarget: true,
            isTrimTarget: isTrim,
            asBackdrop: children.length > 0,
            forceEvenOdd: compMultiContourMorphNodeIds.has(node.id),
            dynamicFillTransitionExpr: supportsScopedLogic ? `${dynOvExpr}?.propTransitions?.fill` : undefined,
          }),
        );
      }
      for (const child of children) {
        emitMasterJsx(child, nodeDepth + 1);
      }
      lines.push(`${indent}</${wrapperTag}>`);
    } else {
      const children = childrenByParent.get(node.id) ?? [];
      const trimOverlayLines =
        (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') &&
        (compTrimNodeIds.has(node.id) || hasActiveTrimPath(node.style))
          ? buildShapeTrimOverlayJsxLines(node, tokens, `${indent}  `)
          : [];
      if (slot && children.length === 0 && trimOverlayLines.length === 0) {
        if (tag === 'input') {
          lines.push(
            `${indent}<input ${attrs.join(' ')} type="text" defaultValue={typeof ${slot.contentProp} === "string" || typeof ${slot.contentProp} === "number" ? String(${slot.contentProp}) : ""} />`,
          );
        } else if (tag === 'img') {
          lines.push(
            `${indent}<img ${attrs.join(' ')} src="" alt={typeof ${slot.contentProp} === "string" ? ${slot.contentProp} : ${escapeTsString(node.ariaLabel ?? node.name)}} />`,
          );
        } else {
          lines.push(`${indent}<${tag} ${attrs.join(' ')}>{${slot.contentProp}}</${tag}>`);
        }
      } else if (children.length === 0 && trimOverlayLines.length === 0) {
        if (tag === 'input') {
          lines.push(`${indent}<input ${attrs.join(' ')} type="text" />`);
        } else if (tag === 'img') {
          lines.push(`${indent}<img ${attrs.join(' ')} src="" alt=${escapeTsString(node.ariaLabel ?? node.name)} />`);
        } else {
          lines.push(`${indent}<${tag} ${attrs.join(' ')} />`);
        }
      } else {
        const wrapperTag = isVoidHtmlTag(tag) ? 'div' : tag;
        lines.push(`${indent}<${wrapperTag} ${attrs.join(' ')}>`);
        if (trimOverlayLines.length > 0) {
          lines.push(...trimOverlayLines);
        }
        if (slot && children.length === 0) {
          lines.push(`${indent}  {${slot.contentProp}}`);
        }
        for (const child of children) {
          emitMasterJsx(child, nodeDepth + 1);
        }
        lines.push(`${indent}</${wrapperTag}>`);
      }
    }

    if (usesClipHost) {
      lines.push(`${outerIndent}</div>`);
    }

    mappings.push({
      nodeId: node.id,
      nodeName: node.name,
      componentId: component.id,
      category: 'generated',
      startLine,
      endLine: lines.length,
      selector: `.${cls}`,
    });
  };

  for (const root of roots) {
    emitMasterJsx(root, 3);
  }

  lines.push('    </div>');
  lines.push('  );');
  lines.push('}');
  lines.push('');

  const tsxFile: CompiledCodeFile = {
    id: `generated:react:component:${component.id}`,
    path: `src/components/${componentName}.tsx`,
    language: 'tsx',
    category: 'generated',
    readOnly: true,
    content: lines.join('\n'),
    componentId: component.id,
    description: `Typed React component generated from Master "${component.name}".`,
    mappings,
  };

  const cssFile = buildComponentStylesheet(
    component,
    componentName,
    rootClass,
    tokens,
    variantAxes,
    dynamicTransformTargets,
    {
      supportsScopedLogic,
      slotTargetIds: new Set(slotByTargetId.keys()),
      variantTargetedNodes,
      variantVisibilityNodeIds,
    },
  );
  return [tsxFile, cssFile];
}
