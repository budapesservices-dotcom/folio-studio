import { isAutoLayoutContainerNode } from '../../core/document/layers';
import { sanitizeProjectNetworkSecrets } from '../../core/document/networkSecrets';
import {
  applyMorphGeometryToDesignNode,
  extractMorphSnapshotFromNode,
} from '../../core/document/pathMorph';
import { hasActiveTrimPath } from '../../core/document/pathStudio';
import { samplePhysicsTerrainProfile } from '../../core/document/physicsTerrain';
import { getActivePage } from '../../core/document/project';
import { getProjectDesignTokens } from '../../core/document/tokens';
import { toCssTransformOrigin } from '../../core/transform';
import type {
  DesignNode,
  DesignTokenCollection,
  FolioPage,
  FolioProject,
} from '../../core/document/types';
import { isSafeHtmlClassName, isSafeHtmlId } from '../../core/document/cssUnits';
import { getAssetBundlePath } from '../../core/persistence/assetStore';
import {
  collectPageComponentInstanceAnimations,
  collectPageInitialMorphSnapshots,
  collectPageMorphNodeIds,
  collectPageTrimNodeIds,
  compilePageMorphClips,
  compilePageScrollClipDescriptors,
} from '../animation/codegen';
import { compilePageBoneRigsPayload } from '../animation/boneRigCodegen';
import { compilePageStateMachinesPayload } from '../animation/stateMachineCodegen';
import {
  buildChildrenMap,
  buildShapeContainerClipId,
  buildVectorMaskDefsLines,
  buildVectorMaskId,
  collectDynamicTransformTargets,
  collectDynamicVisibilityTargets,
  isVoidHtmlTag,
  needsClipHostWrapper,
  resolveSemanticTag,
  resolveTokenCssVar,
  roundCss,
  type DynamicTransformTargets,
} from './htmlCssCompiler';
import { buildNodeMediaFillJsxLines } from './mediaFillCompiler';
import { applyAutoLayoutToNodes } from '../layout/autoLayout';
import {
  sanitizeCommentLabel,
  sanitizeCssValue,
  sanitizeHref,
  sanitizeRelativeModulePath,
  toCamelCase,
  toCssClassName,
  toPageFileSlug,
  toPascalCase,
} from './sanitize';
import type { CodeMappingEntry, CompiledCodeFile, ExportCodeProfile } from './types';
import {
  collectRequiredComponentRuntimeAnchorIds,
  collectRequiredPageRuntimeAnchorIds,
} from './handoff/runtimeAnchorAnalyzer';
import { isBuiltInLogicNodeType } from '../prototype/catalog';
import {
  buildReactPageLogicPlan,
  emitCssTransformToSvgHelperLines,
  type ReactPageLogicPlan,
} from '../prototype/codegen';
import { getApplicableGraphsForPage } from '../prototype/runtime';
import {
  buildInteractiveKeyboardAttr,
  escapeJsxText,
  escapeTsString,
  hasVisibleTextContent,
} from './reactCompilerUtils';
import {
  buildComponentFiles,
  collectComponentInteractionBindings,
} from './reactComponentCompiler';
import {
  buildAppEntryFile,
  buildFolioBoneRigHookFile,
  buildFolioInteractive3DHookFile,
  buildFolioShapeMorphHookFile,
  buildFolioScrollHookFile,
  buildFolioStateMachineHookFile,
} from './reactRuntimeHooks';
import {
  buildInlineJsxSvgLines,
  buildShapeTrimOverlayJsxLines,
} from './reactSvgMarkup';
import {
  buildSurface3DInteractiveMarkupAttrs,
  buildSurface3DSvgFilterDefsLines,
  hasAnyInteractive3DNode,
  isSurface3DActive,
} from '../effects3d';

function createUniqueIdentifierMap<T extends { id: string }>(
  items: readonly T[],
  toBaseName: (item: T) => string,
): Map<string, string> {
  const used = new Set<string>();
  const map = new Map<string, string>();
  for (const item of items) {
    const base = toBaseName(item);
    let candidate = base;
    let index = 2;
    while (used.has(candidate)) {
      candidate = `${base}${index}`;
      index += 1;
    }
    used.add(candidate);
    map.set(item.id, candidate);
  }
  return map;
}

function buildPageReactFile(
  project: FolioProject,
  page: FolioPage,
  pageComponentName: string,
  componentNamesById: ReadonlyMap<string, string>,
  tokens: DesignTokenCollection,
  logicPlan: ReactPageLogicPlan,
  componentsWithScopedLogic: ReadonlySet<string>,
  exportProfile: ExportCodeProfile = 'studio-synced',
): CompiledCodeFile {
  const requiredAnchorIds =
    exportProfile === 'clean-production'
      ? collectRequiredPageRuntimeAnchorIds(project, page).requiredNodeIds
      : null;
  const slug = toPageFileSlug(page.route, page.name);
  const componentsById = new Map(project.components.map((c) => [c.id, c]));
  const assetsById = new Map(project.assets.map((asset) => [asset.id, asset]));

  const usedComponents = new Set<string>();
  for (const node of page.document.nodes) {
    if (node.type === 'component-instance' && componentsById.has(node.componentId)) {
      usedComponents.add(node.componentId);
    }
  }

  const morphClips = compilePageMorphClips(project, page);
  const scrollClips = compilePageScrollClipDescriptors(project, page);
  const hasScrollDrivenMotion = scrollClips.length > 0;
  const morphNodeIds = collectPageMorphNodeIds(project, page);
  const trimNodeIds = collectPageTrimNodeIds(project, page);
  const initialMorphSnapshots = collectPageInitialMorphSnapshots(project, page);
  const multiContourMorphNodeIds = new Set<string>();
  for (const clip of morphClips) {
    for (const tr of clip.tracks) {
      if (tr.segments.some((seg) => seg.subpaths && seg.subpaths.length > 0)) {
        multiContourMorphNodeIds.add(tr.nodeId);
      }
    }
  }
  const hasShapeMorphTracks = morphClips.length > 0;
  const boneRigsPayload = compilePageBoneRigsPayload(project, page);
  const hasBoneRigs = boneRigsPayload.length > 0;
  const stateMachinesPayload = compilePageStateMachinesPayload(project, page);
  const hasStateMachines = stateMachinesPayload.length > 0;
  const pageHasInteractive3D = hasAnyInteractive3DNode(page.document.nodes, componentsById);

  const reactImport = logicPlan.hasLogic
    ? `import React, { useState${logicPlan.needsUseEffect ? ', useEffect' : ''} } from 'react';`
    : "import React from 'react';";

  const lines: string[] = [
    `// Mapped by FOLIO Code Engine — Page "${sanitizeCommentLabel(page.name)}" (${sanitizeCommentLabel(page.route)})`,
    reactImport,
  ];

  // Import Master Components before the page stylesheet so page layout rules (`.f-*`)
  // can position instances cleanly without colliding with component base positioning.
  for (const compId of usedComponents) {
    const compName = componentNamesById.get(compId);
    if (!compName) continue;
    lines.push(`import { ${compName} } from '../components/${compName}';`);
  }

  if (hasShapeMorphTracks) {
    lines.push("import { useFolioShapeMorph, type FolioMorphClip } from '../motion/useFolioShapeMorph';");
  }
  if (hasBoneRigs) {
    lines.push("import { useFolioBoneRig, type FolioCompiledBoneRigScope } from '../motion/useFolioBoneRig';");
  }
  if (hasStateMachines) {
    lines.push("import { useFolioStateMachine, type FolioCompiledStateMachine } from '../motion/useFolioStateMachine';");
  }
  if (hasScrollDrivenMotion) {
    lines.push("import { useFolioScroll, type FolioScrollClip } from '../motion/useFolioScroll';");
  }
  if (pageHasInteractive3D) {
    lines.push("import { useFolioInteractive3D } from '../motion/useFolioInteractive3D';");
  }

  lines.push(`import '../styles/${slug}.css';`);

  const animatedNodeIds = new Set<string>();
  for (const clip of project.animations ?? []) {
    if (clip.pageId !== page.id) continue;
    for (const track of clip.tracks) {
      if (track.keyframes.length > 0) {
        animatedNodeIds.add(track.targetNodeId);
      }
    }
    for (const mp of clip.motionPaths ?? []) {
      if (mp.points.length >= 2) {
        animatedNodeIds.add(mp.targetNodeId);
      }
    }
  }
  for (const rig of page.document.rigs ?? []) {
    for (const binding of rig.bindings ?? []) {
      if (binding.targetNodeId) {
        animatedNodeIds.add(binding.targetNodeId);
      }
    }
  }

  for (const mod of project.codeModules ?? []) {
    if (mod.language === 'css' && (!mod.targetPageId || mod.targetPageId === page.id)) {
      const safePath = sanitizeRelativeModulePath(mod.path);
      if (!safePath) continue;
      lines.push(`import '../../${safePath}';`);
    }
  }

  if (hasShapeMorphTracks) {
    lines.push('');
    lines.push('// FOLIO Native Shape Morph (`pathMorph`) compiled clip data (single & multi-contour)');
    lines.push(`const FOLIO_MORPH_CLIPS: readonly FolioMorphClip[] = ${JSON.stringify(morphClips)};`);
  }
  if (hasBoneRigs) {
    lines.push('');
    lines.push('// FOLIO Native Bone Rig FK (`rigs` + `boneTracks`) compiled runtime definitions');
    lines.push(`const FOLIO_BONE_RIGS: readonly FolioCompiledBoneRigScope[] = ${JSON.stringify(boneRigsPayload)};`);
  }
  if (hasStateMachines) {
    lines.push('');
    lines.push('// FOLIO Native Animation State Machine V1 compiled definitions');
    lines.push(`const FOLIO_STATE_MACHINES: readonly FolioCompiledStateMachine[] = ${JSON.stringify(stateMachinesPayload)};`);
  }
  if (hasScrollDrivenMotion) {
    lines.push('');
    lines.push('// FOLIO Native Scroll Motion clip descriptors (shared React scroll driver)');
    lines.push(`const FOLIO_SCROLL_CLIPS: readonly FolioScrollClip[] = ${JSON.stringify(scrollClips)};`);
  }

  const solvedPageNodes = applyAutoLayoutToNodes(page.document.nodes, undefined, tokens);
  const pageAnimations = (project.animations ?? []).filter(
    (clip) => !clip.pageId || clip.pageId === page.id,
  );
  const { scopedClips: pageComponentScopedClips } = collectPageComponentInstanceAnimations(project, page);
  const pageApplicableGraphs = getApplicableGraphsForPage(project, page.id);
  const pageAllRigs = [
    ...(page.document.rigs ?? []),
    ...project.components.flatMap((c) => c.document.rigs ?? []),
  ];
  const pageDynamicTransformTargets = collectDynamicTransformTargets(
    pageApplicableGraphs,
    [...pageAnimations, ...pageComponentScopedClips],
    pageAllRigs,
  );
  const pageDynamicVisibilityTargets = collectDynamicVisibilityTargets(pageApplicableGraphs, project.components);
  let pageUsesMaskTransformHelper = false;
  const pageMaskDefs = buildVectorMaskDefsLines(solvedPageNodes, slug, true, '      ', {
    dynamicTransformTargets: pageDynamicTransformTargets,
    dynamicVisibilityTargets: pageDynamicVisibilityTargets,
    componentsById,
    tokens,
    jsxTransformExpr: logicPlan.hasLogic
      ? ({ localNodeId, cx, cy, width, height, staticTransform }) => {
          const isTargeted = Boolean(
            logicPlan.hasDynamicTransform(localNodeId)
            || pageDynamicTransformTargets.hasWildcard
            || pageDynamicTransformTargets.ids.has(localNodeId),
          );
          if (!isTargeted) return undefined;
          pageUsesMaskTransformHelper = true;
          const staticArg = staticTransform ? `, ${escapeTsString(staticTransform)}` : '';
          return `folioCssTransformToSvg(logicOverrides[${escapeTsString(localNodeId)}]?.transform, ${cx}, ${cy}, ${width}, ${height}${staticArg})`;
        }
      : undefined,
  });

  const pageSurface3DFilterDefs = buildSurface3DSvgFilterDefsLines(solvedPageNodes, slug, true, '      ', {
    morphNodeIds,
  });

  if (pageUsesMaskTransformHelper) {
    lines.push('');
    lines.push(...emitCssTransformToSvgHelperLines('ts', ''));
  }

  lines.push('');
  const pageSignature = logicPlan.hasNavigation
    ? `export function ${pageComponentName}({ onNavigate }: { onNavigate?: (route: string) => void } = {}) {`
    : `export function ${pageComponentName}() {`;
  lines.push(pageSignature);
  if (hasShapeMorphTracks) {
    lines.push('  useFolioShapeMorph(FOLIO_MORPH_CLIPS);');
  }
  if (hasBoneRigs) {
    lines.push('  useFolioBoneRig(FOLIO_BONE_RIGS);');
  }
  if (hasStateMachines) {
    lines.push('  useFolioStateMachine(FOLIO_STATE_MACHINES);');
  }
  if (hasScrollDrivenMotion) {
    lines.push('  useFolioScroll(FOLIO_SCROLL_CLIPS);');
  }
  if (pageHasInteractive3D) {
    lines.push('  useFolioInteractive3D();');
  }
  if (logicPlan.hasLogic) {
    lines.push(...logicPlan.hookLines);
  }
  lines.push('  return (');
  lines.push(`    <main className=${escapeTsString(`folio-page-${slug}`)} data-folio-page=${escapeTsString(page.id)} data-folio-document-width={${Math.max(1, page.document.width)}} data-folio-document-height={${Math.max(1, page.document.height)}}>`);
  if (pageMaskDefs.length > 0) {
    lines.push(...pageMaskDefs);
  }
  if (pageSurface3DFilterDefs.length > 0) {
    lines.push(...pageSurface3DFilterDefs);
  }
  const pushMultilineJsx = (value: string) => {
    if (!value.includes('\n')) {
      lines.push(value);
      return;
    }
    for (const part of value.split('\n')) {
      lines.push(part);
    }
  };

  const { roots, childrenByParent, nodeById: pageNodeById } = buildChildrenMap(solvedPageNodes);
  const mappings: CodeMappingEntry[] = [];

  const emitJsx = (node: DesignNode, depth: number) => {
    const usesClipHost = needsClipHostWrapper(node, pageNodeById, {
      dynamicTransformTargets: pageDynamicTransformTargets,
      dynamicVisibilityTargets: pageDynamicVisibilityTargets,
      allNodes: solvedPageNodes,
    });
    const outerIndent = '  '.repeat(depth);
    const nodeDepth = usesClipHost ? depth + 1 : depth;
    const indent = '  '.repeat(nodeDepth);
    const cls = toCssClassName('f', node.name, node.id);
    const startLine = lines.length + 1;

    if (usesClipHost) {
      const clipHostMode: 'inside' | 'outside' = node.clipMaskMode === 'outside' ? 'outside' : 'inside';
      const clipHostMaskId = buildVectorMaskId(slug, node.id, clipHostMode);
      lines.push(
        `${outerIndent}<div className=${escapeTsString(`${cls}__clip-host`)} data-folio-clip-host=${escapeTsString(node.id)} data-folio-mask-id=${escapeTsString(clipHostMaskId)}>`,
      );
    }

    if (node.type === 'component-instance') {
      const comp = componentsById.get(node.componentId);
      const compName = componentNamesById.get(node.componentId);
      if (comp && compName) {
        const masterW = Math.max(1, comp.document.width);
        const masterH = Math.max(1, comp.document.height);
        const scaleX = node.width / masterW;
        const scaleY = node.height / masterH;
        const needsScale = Math.abs(scaleX - 1) > 0.001 || Math.abs(scaleY - 1) > 0.001;

        const instanceProps: string[] = needsScale
          ? [`style={{ transform: ${escapeTsString(`scale(${roundCss(scaleX)}, ${roundCss(scaleY)})`)}, transformOrigin: "top left" }}`]
          : [`className=${escapeTsString(cls)}`];
        const supportsScopedForComp = componentsWithScopedLogic.has(comp.id);
        const usedPropNames = new Set<string>(
          supportsScopedForComp
            ? ['className', 'style', 'overrides', 'instanceId', 'logicOverrides', 'onLogicEvent']
            : ['className', 'style', 'overrides'],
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
            if (logicPlan.hasDynamicVariant(node.id, axis.id)) {
              const unionType = axis.options.map((o) => escapeTsString(o.label)).join(' | ') || 'string';
              instanceProps.push(
                `${propName}={(logicOverrides[${escapeTsString(node.id)}]?.variants?.[${escapeTsString(axis.id)}] ?? ${escapeTsString(opt.label)}) as ${unionType}}`,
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
        for (const [childId, ov] of Object.entries(node.overrides).sort(([left], [right]) =>
          left < right ? -1 : left > right ? 1 : 0,
        )) {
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
        if (supportsScopedForComp) {
          instanceProps.push(`instanceId=${escapeTsString(node.id)}`);
          if (logicPlan.hasLogic) {
            instanceProps.push('logicOverrides={logicOverrides}');
            instanceProps.push('onLogicEvent={runLogicTrigger}');
          }
        }

        const instanceEventAttrs = logicPlan.getNodeEventAttrs(node.id);
        const instanceDynamicVisible = logicPlan.hasDynamicVisible(node.id);
        const instanceDynamicOpacity = logicPlan.hasDynamicOpacity(node.id);
        const instanceDynamicTransform = logicPlan.hasDynamicTransform(node.id);
        const instanceDynamicDisabled = logicPlan.hasDynamicDisabled(node.id);
        const instanceDynamicTransition = logicPlan.hasDynamicTransition(node.id);
        const componentHasCharacterPhysics = Boolean(
          comp.stateMachines?.some((machine) => machine.characterPhysics?.enabled === true),
        );
        const needsInteractiveWrapper =
          componentHasCharacterPhysics
          || needsScale
          || animatedNodeIds.has(node.id)
          || isSurface3DActive(node.surface3d)
          || instanceEventAttrs.length > 0
          || instanceDynamicVisible
          || instanceDynamicOpacity
          || instanceDynamicTransform
          || Boolean(node.transformOrigin)
          || instanceDynamicDisabled
          || instanceDynamicTransition;

        if (needsInteractiveWrapper) {
          const instanceHasClick = logicPlan.hasClickInteraction(node.id);
          const instanceHasDoubleClick = logicPlan.hasDoubleClickInteraction(node.id);
          const instanceIsClickable = instanceHasClick || instanceHasDoubleClick;
          const instanceDisabledExpr = instanceDynamicDisabled
            ? `Boolean(logicOverrides[${escapeTsString(node.id)}]?.disabled)`
            : undefined;
          const wrapperAttrs: string[] = [
            `className=${escapeTsString(cls)}`,
            ...(!requiredAnchorIds || requiredAnchorIds.has(node.id)
              ? [`data-folio-id=${escapeTsString(node.id)}`]
              : []),
            `data-folio-component=${escapeTsString(node.componentId)}`,
            `data-folio-component-instance-id=${escapeTsString(node.id)}`,
            ...buildSurface3DInteractiveMarkupAttrs(node.surface3d),
          ];
          if (node.ariaLabel?.trim()) {
            wrapperAttrs.push(`aria-label=${escapeTsString(node.ariaLabel.trim())}`);
          } else if (instanceIsClickable && node.name.trim()) {
            wrapperAttrs.push(`aria-label=${escapeTsString(node.name.trim())}`);
          }
          if (instanceIsClickable) {
            wrapperAttrs.push('role="button"');
            wrapperAttrs.push(instanceDisabledExpr ? `tabIndex={${instanceDisabledExpr} ? -1 : 0}` : 'tabIndex={0}');
          }
          wrapperAttrs.push(...instanceEventAttrs);
          if (instanceIsClickable) {
            wrapperAttrs.push(
              buildInteractiveKeyboardAttr({
                eventKind: instanceHasClick ? 'click' : 'double-click',
                isScopedComponent: false,
                idExpr: escapeTsString(node.id),
                disabledExpr: instanceDisabledExpr,
              }),
            );
          }
          const wrapperStyles: string[] = [];
          if (node.transformOrigin) {
            wrapperStyles.push(`transformOrigin: ${escapeTsString(toCssTransformOrigin(node.transformOrigin))}`);
          }
          if (instanceDynamicVisible) {
            wrapperStyles.push(
              `...(logicOverrides[${escapeTsString(node.id)}]?.visible === false ? { display: "none" } : logicOverrides[${escapeTsString(node.id)}]?.visible === true ? { display: "block" } : {})`,
            );
          }
          if (instanceDynamicOpacity) {
            wrapperStyles.push(
              `...(logicOverrides[${escapeTsString(node.id)}]?.opacity !== undefined ? { opacity: logicOverrides[${escapeTsString(node.id)}]?.opacity } : {})`,
            );
          }
          if (instanceDynamicTransform) {
            wrapperStyles.push(
              `...(logicOverrides[${escapeTsString(node.id)}]?.transform ? { transform: logicOverrides[${escapeTsString(node.id)}]?.transform } : {})`,
            );
            wrapperStyles.push(
              `...(logicOverrides[${escapeTsString(node.id)}]?.transformOrigin ? { transformOrigin: logicOverrides[${escapeTsString(node.id)}]?.transformOrigin } : {})`,
            );
          }
          if (instanceDynamicTransform || instanceDynamicOpacity) {
            wrapperStyles.push(
              `...(logicOverrides[${escapeTsString(node.id)}]?.clearAnimation ? { animation: "none" } : {})`,
            );
          }
          if (instanceDynamicTransition) {
            wrapperStyles.push(
              `...(logicOverrides[${escapeTsString(node.id)}]?.transitionCss ? { transition: logicOverrides[${escapeTsString(node.id)}]?.transitionCss } : {})`,
            );
          }
          if (instanceDynamicDisabled) {
            wrapperAttrs.push(`aria-disabled={logicOverrides[${escapeTsString(node.id)}]?.disabled ? "true" : undefined}`);
            wrapperStyles.push(
              `...(logicOverrides[${escapeTsString(node.id)}]?.disabled ? { pointerEvents: "none" as const, ...(logicOverrides[${escapeTsString(node.id)}]?.opacity === undefined ? { opacity: 0.5 } : {}) } : {})`,
            );
          }
          if (wrapperStyles.length > 0) {
            wrapperAttrs.push(`style={{ ${wrapperStyles.join(', ')} }}`);
          }
          const innerProps = [
            ...(needsScale
              ? instanceProps
              : instanceProps.filter((prop) => !prop.startsWith('className='))),
            'omitRootDataAttrs',
          ];
          lines.push(`${indent}<div ${wrapperAttrs.join(' ')}>`);
          lines.push(`${indent}  <${compName}${innerProps.length > 0 ? ` ${innerProps.join(' ')}` : ''} />`);
          lines.push(`${indent}</div>`);
        } else {
          lines.push(`${indent}<${compName} ${instanceProps.join(' ')} />`);
        }
        if (usesClipHost) {
          lines.push(`${outerIndent}</div>`);
        }
        mappings.push({
          nodeId: node.id,
          nodeName: node.name,
          pageId: page.id,
          category: 'mapped',
          startLine,
          endLine: lines.length,
          selector: `.${cls}`,
        });
        return;
      }
    }

    const tag = resolveSemanticTag(node);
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
        if (node.physicsColliderMaterial && node.physicsColliderMaterial !== 'default') {
          attrs.push(`data-folio-physics-material=${escapeTsString(node.physicsColliderMaterial)}`);
        }
        if (node.physicsColliderSlope) attrs.push(`data-folio-physics-slope=${escapeTsString(node.physicsColliderSlope)}`);
        if (node.physicsColliderTerrain) {
          const terrainProfile = node.physicsColliderTerrain
            .map((point) => `${roundCss(point.x * 100)},${roundCss(point.y * 100)}`)
            .join(';');
          attrs.push(`data-folio-physics-terrain=${escapeTsString(terrainProfile)}`);
          if (node.physicsColliderTerrainMode === 'smooth') attrs.push('data-folio-physics-terrain-mode="smooth"');
        }
      }
    }
    if (!requiredAnchorIds || requiredAnchorIds.has(node.id) || node.physicsCollider === true || node.physicsColliderSensor === true) {
      attrs.push(`data-folio-id=${escapeTsString(node.id)}`);
    }
    const pageHasClick = logicPlan.hasClickInteraction(node.id);
    const pageHasDoubleClick = logicPlan.hasDoubleClickInteraction(node.id);
    const pageIsNativeInteractive = tag === 'button' || tag === 'a' || tag === 'input';
    const pageIsKeyboardClickable = !pageIsNativeInteractive && (pageHasClick || pageHasDoubleClick);
    const pageIsDynamicDisabled = logicPlan.hasDynamicDisabled(node.id);
    const pageDisabledExpr = pageIsDynamicDisabled
      ? `Boolean(logicOverrides[${escapeTsString(node.id)}]?.disabled)`
      : undefined;

    if (node.ariaLabel?.trim()) {
      attrs.push(`aria-label=${escapeTsString(node.ariaLabel.trim())}`);
    } else if (
      (pageIsKeyboardClickable || tag === 'button')
      && node.name.trim()
      && !hasVisibleTextContent(node, childrenByParent)
    ) {
      attrs.push(`aria-label=${escapeTsString(node.name.trim())}`);
    }
    if (pageIsKeyboardClickable) {
      attrs.push('role="button"');
      attrs.push(pageDisabledExpr ? `tabIndex={${pageDisabledExpr} ? -1 : 0}` : 'tabIndex={0}');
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
    attrs.push(...logicPlan.getNodeEventAttrs(node.id));
    if (pageIsKeyboardClickable) {
      attrs.push(
        buildInteractiveKeyboardAttr({
          eventKind: pageHasClick ? 'click' : 'double-click',
          isScopedComponent: false,
          idExpr: escapeTsString(node.id),
          disabledExpr: pageDisabledExpr,
        }),
      );
    }
    if (pageIsDynamicDisabled) {
      if (tag === 'button' || tag === 'input') {
        attrs.push(`disabled={Boolean(logicOverrides[${escapeTsString(node.id)}]?.disabled)}`);
      }
      attrs.push(`aria-disabled={logicOverrides[${escapeTsString(node.id)}]?.disabled ? "true" : undefined}`);
    }
    const surface3dInteractiveAttrs = buildSurface3DInteractiveMarkupAttrs(node.surface3d);
    if (surface3dInteractiveAttrs.length > 0) {
      attrs.push(...surface3dInteractiveAttrs);
    }

    const logicStyleParts: string[] = [];
    if (node.transformOrigin) {
      logicStyleParts.push(`transformOrigin: ${escapeTsString(toCssTransformOrigin(node.transformOrigin))}`);
    }
    if (node.physicsColliderSlope === 'rising-right') {
      logicStyleParts.push('clipPath: "polygon(0 100%, 100% 0, 100% 100%)"');
    } else if (node.physicsColliderSlope === 'rising-left') {
      logicStyleParts.push('clipPath: "polygon(0 0, 100% 100%, 0 100%)"');
    } else if (node.physicsColliderTerrain) {
      const sampledTerrain = samplePhysicsTerrainProfile(node.physicsColliderTerrain, node.physicsColliderTerrainMode ?? 'linear');
      const polygonPoints = sampledTerrain
        .map((point) => `${roundCss(point.x * 100)}% ${roundCss(point.y * 100)}%`)
        .concat(['100% 100%', '0% 100%'])
        .join(', ');
      logicStyleParts.push(`clipPath: ${escapeTsString(`polygon(${polygonPoints})`)}`);
    }
    if (logicPlan.hasDynamicVisible(node.id)) {
      const shownDisplay = isAutoLayoutContainerNode(node)
        ? node.layout.mode === 'flex'
          ? 'flex'
          : 'grid'
        : 'block';
      logicStyleParts.push(
        `...(logicOverrides[${escapeTsString(node.id)}]?.visible === false ? { display: "none" } : logicOverrides[${escapeTsString(node.id)}]?.visible === true ? { display: ${escapeTsString(shownDisplay)} } : {})`,
      );
    }
    const hasBoundFill = Boolean(resolveTokenCssVar(tokens, node.tokenBindings?.fill));
    if (logicPlan.hasDynamicFill(node.id) && !hasBoundFill) {
      if (node.type === 'text') {
        logicStyleParts.push(`...(logicOverrides[${escapeTsString(node.id)}]?.fill ? { color: logicOverrides[${escapeTsString(node.id)}]?.fill } : {})`);
      } else if (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') {
        logicStyleParts.push(`...(logicOverrides[${escapeTsString(node.id)}]?.fill ? { background: logicOverrides[${escapeTsString(node.id)}]?.fill } : {})`);
      }
    }
    if (logicPlan.hasDynamicOpacity(node.id)) {
      logicStyleParts.push(
        `...(logicOverrides[${escapeTsString(node.id)}]?.opacity !== undefined ? { opacity: logicOverrides[${escapeTsString(node.id)}]?.opacity } : {})`,
      );
    }
    if (logicPlan.hasDynamicTransform(node.id)) {
      logicStyleParts.push(
        `...(logicOverrides[${escapeTsString(node.id)}]?.transform ? { transform: logicOverrides[${escapeTsString(node.id)}]?.transform } : {})`,
      );
      logicStyleParts.push(
        `...(logicOverrides[${escapeTsString(node.id)}]?.transformOrigin ? { transformOrigin: logicOverrides[${escapeTsString(node.id)}]?.transformOrigin } : {})`,
      );
    }
    if (logicPlan.hasDynamicImage(node.id) && node.type !== 'image') {
      logicStyleParts.push(
        `...(logicOverrides[${escapeTsString(node.id)}]?.imageUrl ? { backgroundImage: \`url(\${JSON.stringify(logicOverrides[${escapeTsString(node.id)}]?.imageUrl)})\` } : {})`,
      );
    }
    if (logicPlan.hasDynamicTransform(node.id) || logicPlan.hasDynamicOpacity(node.id) || logicPlan.hasDynamicFill(node.id)) {
      logicStyleParts.push(
        `...(logicOverrides[${escapeTsString(node.id)}]?.clearAnimation ? { animation: "none" } : {})`,
      );
    }
    if (logicPlan.hasDynamicTransition(node.id)) {
      logicStyleParts.push(
        `...(logicOverrides[${escapeTsString(node.id)}]?.transitionCss ? { transition: logicOverrides[${escapeTsString(node.id)}]?.transitionCss } : {})`,
      );
    }
    if (logicPlan.hasDynamicDisabled(node.id)) {
      logicStyleParts.push(
        `...(logicOverrides[${escapeTsString(node.id)}]?.disabled ? { pointerEvents: "none" as const, ...(logicOverrides[${escapeTsString(node.id)}]?.opacity === undefined ? { opacity: 0.5 } : {}) } : {})`,
      );
    }
    if (logicStyleParts.length > 0) {
      attrs.push(`style={{ ${logicStyleParts.join(', ')} }}`);
    }

    if (node.type === 'text') {
      if (tag === 'input') {
        const valueProp = logicPlan.hasDynamicText(node.id)
          ? `defaultValue={logicOverrides[${escapeTsString(node.id)}]?.text ?? ${escapeTsString(node.text)}}`
          : `defaultValue=${escapeTsString(node.text)}`;
        pushMultilineJsx(`${indent}<input ${attrs.join(' ')} type="text" ${valueProp} />`);
      } else if (tag === 'img') {
        const altProp = logicPlan.hasDynamicText(node.id)
          ? `alt={logicOverrides[${escapeTsString(node.id)}]?.text ?? ${escapeTsString(node.text || node.ariaLabel || node.name)}}`
          : `alt=${escapeTsString(node.text || node.ariaLabel || node.name)}`;
        pushMultilineJsx(`${indent}<img ${attrs.join(' ')} src="" ${altProp} />`);
      } else {
        const textBody = logicPlan.hasDynamicText(node.id)
          ? `{logicOverrides[${escapeTsString(node.id)}]?.text ?? ${escapeTsString(node.text)}}`
          : escapeJsxText(node.text);
        pushMultilineJsx(`${indent}<${tag} ${attrs.join(' ')}>${textBody}</${tag}>`);
      }
    } else if (node.type === 'image') {
      const asset = assetsById.get(node.assetId);
      const src = asset ? `/${getAssetBundlePath(asset)}` : '';
      const alt = node.alt ?? node.name;
      const srcAttr = logicPlan.hasDynamicImage(node.id)
        ? `src={logicOverrides[${escapeTsString(node.id)}]?.imageUrl || ${escapeTsString(src)}}`
        : `src=${escapeTsString(src)}`;
      lines.push(`${indent}<img ${attrs.join(' ')} ${srcAttr} alt=${escapeTsString(alt)} />`);
    } else if (node.type === 'path') {
      const wrapperTag = isVoidHtmlTag(tag) ? 'div' : tag;
      const children = childrenByParent.get(node.id) ?? [];
      const dynamicPathFill = logicPlan.hasDynamicFill(node.id)
        ? `logicOverrides[${escapeTsString(node.id)}]?.fill`
        : undefined;
      const isMorph = morphNodeIds.has(node.id);
      const isTrim = trimNodeIds.has(node.id);
      const initialSnap = isMorph ? initialMorphSnapshots.get(node.id) : undefined;
      const renderedNode = initialSnap ? applyMorphGeometryToDesignNode(node, initialSnap) : node;
      const containerClipId =
        node.isContainer === true && node.clipContent === true
          ? buildShapeContainerClipId(slug, node.id)
          : undefined;
      lines.push(`${indent}<${wrapperTag} ${attrs.join(' ')}>`);
      lines.push(
        ...buildInlineJsxSvgLines(
          renderedNode.type === 'path' ? renderedNode : node,
          tokens,
          `${indent}  `,
          dynamicPathFill,
          {
            isMorphTarget: isMorph,
            isTrimTarget: isTrim,
            asBackdrop: children.length > 0 || node.isContainer === true,
            forceEvenOdd: multiContourMorphNodeIds.has(node.id),
            containerClipId,
            dynamicFillTransitionExpr: logicPlan.hasDynamicFill(node.id)
              ? `logicOverrides[${escapeTsString(node.id)}]?.propTransitions?.fill`
              : undefined,
          },
        ),
      );
      for (const child of children) {
        emitJsx(child, nodeDepth + 1);
      }
      lines.push(`${indent}</${wrapperTag}>`);
    } else if (
      (node.type === 'ellipse' || node.type === 'rect' || node.type === 'frame') &&
      morphNodeIds.has(node.id)
    ) {
      const wrapperTag = isVoidHtmlTag(tag) ? 'div' : tag;
      const children =
        node.type === 'frame' || ((node.type === 'rect' || node.type === 'ellipse') && node.isContainer === true)
          ? (childrenByParent.get(node.id) ?? [])
          : [];
      const dynamicPathFill = logicPlan.hasDynamicFill(node.id)
        ? `logicOverrides[${escapeTsString(node.id)}]?.fill`
        : undefined;
      const snap = initialMorphSnapshots.get(node.id) ?? extractMorphSnapshotFromNode(node);
      const projected = snap ? applyMorphGeometryToDesignNode(node, snap) : null;
      const isTrim = trimNodeIds.has(node.id);
      lines.push(`${indent}<${wrapperTag} ${attrs.join(' ')}>`);
      if (projected && projected.type === 'path') {
        lines.push(
          ...buildInlineJsxSvgLines(
            projected,
            tokens,
            `${indent}  `,
            dynamicPathFill,
            {
              isMorphTarget: true,
              isTrimTarget: isTrim,
              asBackdrop: children.length > 0,
              forceEvenOdd: multiContourMorphNodeIds.has(node.id),
              dynamicFillTransitionExpr: logicPlan.hasDynamicFill(node.id)
                ? `logicOverrides[${escapeTsString(node.id)}]?.propTransitions?.fill`
                : undefined,
            },
          ),
        );
      }
      for (const child of children) {
        emitJsx(child, nodeDepth + 1);
      }
      lines.push(`${indent}</${wrapperTag}>`);
    } else {
      const children = childrenByParent.get(node.id) ?? [];
      const trimOverlayLines =
        (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') &&
        (trimNodeIds.has(node.id) || hasActiveTrimPath(node.style))
          ? buildShapeTrimOverlayJsxLines(node, tokens, `${indent}  `)
          : [];
      const mediaFillJsxLines = buildNodeMediaFillJsxLines(
        node,
        cls,
        assetsById,
        `${indent}  `,
      );
      if (children.length === 0 && trimOverlayLines.length === 0 && mediaFillJsxLines.length === 0) {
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
        if (mediaFillJsxLines.length > 0) {
          lines.push(...mediaFillJsxLines);
        }
        if (trimOverlayLines.length > 0) {
          lines.push(...trimOverlayLines);
        }
        for (const child of children) {
          emitJsx(child, nodeDepth + 1);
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
      pageId: page.id,
      category: 'mapped',
      startLine,
      endLine: lines.length,
      selector: `.${cls}`,
    });
  };

  for (const root of roots) {
    emitJsx(root, 3);
  }

  if (logicPlan.hasToastAction) {
    lines.push('      {logicToasts.length > 0 && (');
    lines.push('        <div role="status" aria-live="polite" style={{ position: "fixed", right: 16, bottom: 16, zIndex: 9999, display: "flex", flexDirection: "column", gap: 8 }}>');
    lines.push('          {logicToasts.map((toast) => (');
    lines.push('            <div key={toast.id} data-folio-toast={toast.tone} style={{ padding: "10px 14px", borderRadius: 8, background: toast.tone === "success" ? "#059669" : toast.tone === "warning" ? "#D97706" : toast.tone === "error" ? "#DC2626" : "#1E293B", color: "#FFFFFF", fontSize: 13 }}>');
    lines.push('              {toast.message}');
    lines.push('            </div>');
    lines.push('          ))}');
    lines.push('        </div>');
    lines.push('      )}');
  }

  lines.push('    </main>');
  lines.push('  );');
  lines.push('}');
  lines.push('');

  return {
    id: `mapped:react:page:${page.id}`,
    path: `src/pages/${pageComponentName}.tsx`,
    language: 'tsx',
    category: 'mapped',
    readOnly: false,
    content: lines.join('\n'),
    pageId: page.id,
    description: `React + TypeScript page mapped to Folio AST "${page.name}".`,
    mappings,
  };
}

export function compileReactProjectFiles(
  inputProject: FolioProject,
  activePageId?: string,
  options: { exportProfile?: ExportCodeProfile } = {},
): CompiledCodeFile[] {
  const exportProfile: ExportCodeProfile = options.exportProfile ?? 'studio-synced';
  const project = sanitizeProjectNetworkSecrets(inputProject);
  const activePage =
    (activePageId ? project.pages.find((p) => p.id === activePageId) : undefined) ??
    getActivePage(project);
  const tokens = getProjectDesignTokens(project);

  const pageNamesById = createUniqueIdentifierMap(
    project.pages,
    (page) => `${toPascalCase(page.name, 'Page')}Page`,
  );
  const componentNamesById = createUniqueIdentifierMap(
    project.components,
    (component) => toPascalCase(component.name, 'FolioComponent'),
  );

  const pageLogicPlans = new Map<string, ReactPageLogicPlan>();
  const pagesWithNavigation = new Set<string>();
  const componentsWithScopedLogic = new Set<string>();

  for (const comp of project.components) {
    const hasEmbeddedAnimation = Boolean(
      comp.animations?.some(
        (clip) =>
          clip.tracks.some((tr) => tr.keyframes.length > 0) ||
          (clip.motionPaths !== undefined && clip.motionPaths.some((mp) => mp.points.length >= 2)) ||
          (clip.boneTracks !== undefined && clip.boneTracks.some((bt) => bt.keyframes.length > 0)),
      ),
    );
    const hasEnabledStateMachine = Boolean(
      comp.stateMachines?.some((machine) => machine.enabled && machine.states.length > 0),
    );
    if (
      hasEmbeddedAnimation ||
      hasEnabledStateMachine ||
      (comp.nodeLogicEnabled
      && project.logicGraphs.some(
        (graph) =>
          graph.scope === 'component'
          && graph.targetId === comp.id
          && graph.nodes.some((n) => isBuiltInLogicNodeType(n.type)),
      ))
    ) {
      componentsWithScopedLogic.add(comp.id);
    }
  }

  let hasAnyShapeMorph = false;
  let hasAnyBoneRigs = false;
  let hasAnyStateMachines = false;
  let hasAnyScrollDrivenMotion = false;
  let hasAnyInteractive3D = false;
  const componentsByIdForInteractive3D = new Map(project.components.map((c) => [c.id, c]));
  for (const page of project.pages) {
    const plan = buildReactPageLogicPlan(project, page);
    pageLogicPlans.set(page.id, plan);
    if (plan.hasNavigation) {
      pagesWithNavigation.add(page.id);
    }
    if (!hasAnyShapeMorph && compilePageMorphClips(project, page).length > 0) {
      hasAnyShapeMorph = true;
    }
    if (!hasAnyBoneRigs && compilePageBoneRigsPayload(project, page).length > 0) {
      hasAnyBoneRigs = true;
    }
    if (!hasAnyStateMachines && compilePageStateMachinesPayload(project, page).length > 0) {
      hasAnyStateMachines = true;
    }
    if (!hasAnyScrollDrivenMotion && compilePageScrollClipDescriptors(project, page).length > 0) {
      hasAnyScrollDrivenMotion = true;
    }
    if (!hasAnyInteractive3D && hasAnyInteractive3DNode(page.document.nodes, componentsByIdForInteractive3D)) {
      hasAnyInteractive3D = true;
    }
    for (const node of page.document.nodes) {
      if (node.type === 'component-instance' && plan.hasScopedChildLogic(node.id)) {
        componentsWithScopedLogic.add(node.componentId);
      }
    }
  }

  // Propagate scoped logic support upward through nested component masters
  for (let pass = 0; pass < project.components.length; pass += 1) {
    let added = false;
    for (const comp of project.components) {
      if (componentsWithScopedLogic.has(comp.id)) continue;
      if (
        comp.document.nodes.some(
          (node) => node.type === 'component-instance' && componentsWithScopedLogic.has(node.componentId),
        )
      ) {
        componentsWithScopedLogic.add(comp.id);
        added = true;
      }
    }
    if (!added) break;
  }

  const pageFiles: CompiledCodeFile[] = [];
  for (const page of project.pages) {
    const pageCompName = pageNamesById.get(page.id) ?? `${toPascalCase(page.name, 'Page')}Page`;
    const plan = pageLogicPlans.get(page.id) ?? buildReactPageLogicPlan(project, page);
    pageFiles.push(
      buildPageReactFile(
        project,
        page,
        pageCompName,
        componentNamesById,
        tokens,
        plan,
        componentsWithScopedLogic,
        exportProfile,
      ),
    );
  }

  const files: CompiledCodeFile[] = [
    buildAppEntryFile(project, activePage, pageNamesById, pagesWithNavigation),
    ...(hasAnyShapeMorph ? [buildFolioShapeMorphHookFile()] : []),
    ...(hasAnyBoneRigs ? [buildFolioBoneRigHookFile()] : []),
    ...(hasAnyScrollDrivenMotion ? [buildFolioScrollHookFile()] : []),
    ...(hasAnyStateMachines ? [buildFolioStateMachineHookFile()] : []),
    ...(hasAnyInteractive3D ? [buildFolioInteractive3DHookFile()] : []),
    ...pageFiles,
  ];
  const componentsById = new Map(project.components.map((c) => [c.id, c]));
  const assetsById = new Map(project.assets.map((asset) => [asset.id, asset]));
  const componentInteractionsById = collectComponentInteractionBindings(project);
  const pageDynamicTargetsByPageId = new Map<string, DynamicTransformTargets>();
  for (const page of project.pages) {
    const pageAnimations = (project.animations ?? []).filter(
      (clip) => !clip.pageId || clip.pageId === page.id,
    );
    const { scopedClips: pageCompScopedClips } = collectPageComponentInstanceAnimations(project, page);
    const pageRigs = [
      ...(page.document.rigs ?? []),
      ...project.components.flatMap((c) => c.document.rigs ?? []),
    ];
    pageDynamicTargetsByPageId.set(
      page.id,
      collectDynamicTransformTargets(
        getApplicableGraphsForPage(project, page.id),
        [...pageAnimations, ...pageCompScopedClips],
        pageRigs,
      ),
    );
  }
  for (const component of project.components) {
    const compName = componentNamesById.get(component.id) ?? toPascalCase(component.name, 'FolioComponent');
    const compGraphs = project.logicGraphs.filter(
      (g) => g.scope === 'component' && g.targetId === component.id,
    );
    const baseTargets = collectDynamicTransformTargets(compGraphs, component.animations, component.document.rigs);
    const mergedIds = new Set<string>(baseTargets.ids);
    let mergedWildcard = baseTargets.hasWildcard;
    for (const page of project.pages) {
      const pageTargets = pageDynamicTargetsByPageId.get(page.id);
      if (!pageTargets) continue;
      if (pageTargets.hasWildcard) {
        mergedWildcard = true;
      }
      for (const node of page.document.nodes) {
        if (node.type !== 'component-instance' || node.componentId !== component.id) continue;
        const prefix = `${node.id}__`;
        for (const tid of pageTargets.ids) {
          if (tid.startsWith(prefix)) {
            mergedIds.add(tid.slice(prefix.length));
          }
        }
      }
    }
    const compRequiredAnchorIds =
      exportProfile === 'clean-production'
        ? collectRequiredComponentRuntimeAnchorIds(
            project,
            component,
            componentsWithScopedLogic.has(component.id),
          ).requiredNodeIds
        : undefined;
    files.push(
      ...buildComponentFiles(
        component,
        compName,
        tokens,
        componentsById,
        componentNamesById,
        assetsById,
        componentsWithScopedLogic.has(component.id),
        componentsWithScopedLogic,
        { ids: mergedIds, hasWildcard: mergedWildcard },
        componentInteractionsById.get(component.id),
        compRequiredAnchorIds,
      ),
    );
  }
  return files;
}
