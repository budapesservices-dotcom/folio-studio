/**
 * Multi-target atomic batch and legacy single-target execution for `action.set-layer`.
 *
 * Set Layer is the final node-property writer stage: Responsive Layout and all
 * Timeline/State Machine motion composition finish before this runtime override
 * is projected into Canvas/Preview/React. Its documented resolution priority is
 * `PROPERTY_RESOLUTION_ORDER.nodeLogic`; multiple actions in one execution pass
 * still use deterministic graph queue order, with later same-target transforms
 * composed onto the result of earlier actions.
 */
export const NODE_LOGIC_SET_LAYER_RESOLUTION_PRIORITY = PROPERTY_RESOLUTION_ORDER.nodeLogic;

import { isSafeCssColorValue } from '../../core/document/tokens';
import { PROPERTY_RESOLUTION_ORDER } from '../animation/runtimeContracts';
import { toCssTransformOrigin } from '../../core/transform';
import type {
  ComponentDefinition,
  DesignNode,
  DesignTokenCollection,
  LogicNode,
} from '../../core/document/types';
import { sanitizeCssTransformValue, sanitizeImageUrl } from '../codegen/sanitize';
import {
  buildLayerPropertyTransitionSpec,
  composeSamePassTransform,
  composeSamePassTransformChannels,
  parseTransformChannels,
  validateAndSanitizeTransform,
  type LayerPropertyTransitionSpec,
} from './layerTransition';
import {
  getNodeBasePropertyValue,
  type PrototypeNodeOverride,
} from './overrideResolution';
import { serializeVisualTransformToCss, type TransformVisualValues } from './transformValue';
import {
  clonePipelineContextWithStep,
  resolveAstNodeById,
  resolvePipelineRefValue,
  resolvePipelineTargetLayerId,
  type PipelineContext,
  type PipelineStepOutput,
} from './pipeline';
import {
  hasDynamicInput,
  resolveInputValue,
  type RuntimeDataEvalContext,
} from './runtimeDataEvaluator';
import type {
  ActiveLayerTransition,
  DispatchExecutionContext,
  ExecutionQueueItem,
  IndexedGraph,
  LogicExecutionTraceEntry,
} from './runtimeTypes';
import {
  parseSetLayerActionsConfig,
  resolveSetLayerTargetId,
  type SetLayerPropertyAction,
} from './setLayerActions';

const CUSTOM_CSS_ORIGIN_PAIR_RE =
  /^([+-]?(?:\d+\.?\d*|\.\d+)(?:%|px)|left|center|right)\s+([+-]?(?:\d+\.?\d*|\.\d+)(?:%|px)|top|center|bottom)$/i;

/**
 * Normalizes a runtime `transformOrigin` for `action.set-layer`: preserves exact custom
 * CSS percentage/pixel pairs (e.g. `"25% 75%"` from `customPivot`) while mapping canonical
 * 9-point names/codes through `toCssTransformOrigin`.
 */
export function normalizeRuntimeTransformOriginCss(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '50% 50%';
  const match = CUSTOM_CSS_ORIGIN_PAIR_RE.exec(trimmed);
  if (match) {
    const xTok = match[1].toLowerCase();
    const yTok = match[2].toLowerCase();
    const isStandardPair =
      (xTok === 'left' || xTok === 'center' || xTok === 'right' || xTok === '0%' || xTok === '50%' || xTok === '100%') &&
      (yTok === 'top' || yTok === 'center' || yTok === 'bottom' || yTok === '0%' || yTok === '50%' || yTok === '100%');
    return isStandardPair ? toCssTransformOrigin(trimmed) : `${match[1]} ${match[2]}`;
  }
  return toCssTransformOrigin(trimmed);
}

export interface HoverRevertSnapshot {
  readonly value: unknown;
  readonly transformOrigin?: string | null;
}

interface HoverBothState {
  readonly isHovered: boolean;
}

function getHoverBothState(ctx: PipelineContext): HoverBothState | null {
  for (const step of Object.values(ctx.steps)) {
    if (step.hoverMode === 'both' && typeof step.isHovered === 'boolean') {
      return { isHovered: step.isHovered };
    }
  }
  return null;
}

function getHoverRevertSnapshotKey(
  next: ExecutionQueueItem,
  ctx: PipelineContext,
  actionNodeId: string,
  targetNodeId: string,
  property: string,
): string {
  return [
    next.indexed.graph.id,
    next.indexed.instanceId ?? '',
    ctx.origin?.instanceId ?? '',
    ctx.origin?.layerId ?? '',
    actionNodeId,
    targetNodeId,
    property,
  ].join(':');
}

function readTransformOrigin(
  override: PrototypeNodeOverride | undefined,
  effectiveAst: DesignNode | undefined,
  astNode: DesignNode,
): string | null {
  return override?.transformOrigin ?? astNode.transformOrigin ?? effectiveAst?.transformOrigin ?? null;
}

function readTransformCss(override: PrototypeNodeOverride | undefined): string {
  return override?.transformChannels
    ? serializeVisualTransformToCss(override.transformChannels)
    : override?.transform ?? '';
}

function resolveSetLayerTransformValue(
  existingCss: string,
  existingChannels: TransformVisualValues | undefined,
  incomingCss: string,
  compose: boolean,
): { readonly value: string; readonly channels?: TransformVisualValues } {
  const parsedIncoming = parseTransformChannels(incomingCss);
  if (parsedIncoming) {
    const trimmed = incomingCss.trim();
    if (!trimmed || trimmed.toLowerCase() === 'none') {
      // A reset is represented by the raw CSS value, not an active identity override.
      return { value: incomingCss };
    }
    if (!compose) {
      // Keep the authored CSS value byte-for-byte for Preview/export while Canvas consumes channels.
      return { value: incomingCss, channels: parsedIncoming };
    }
    const channels = composeSamePassTransformChannels(
      existingChannels ?? parseTransformChannels(existingCss),
      incomingCss,
    );
    if (channels) {
      return {
        value: composeSamePassTransform(existingCss, incomingCss),
        channels,
      };
    }
  }
  return {
    value: compose ? composeSamePassTransform(existingCss, incomingCss) : incomingCss,
  };
}

export interface SetLayerActionEnv {
  readonly tokens: DesignTokenCollection;
  readonly astNodesById: ReadonlyMap<string, DesignNode>;
  readonly componentsById: ReadonlyMap<string, ComponentDefinition>;
  readonly nodeOverrides: Record<string, PrototypeNodeOverride>;
  readonly activeTransitions: Map<string, ActiveLayerTransition>;
  readonly hoverRevertSnapshots: Map<string, HoverRevertSnapshot>;
  readonly trace: LogicExecutionTraceEntry[];
  readonly warnings: string[];
  readonly dataEvalCtx: RuntimeDataEvalContext;
  readonly ensureNodeOverride: (nodeId: string) => PrototypeNodeOverride;
  readonly getEffectiveNodeOverride: (nodeId: string) => PrototypeNodeOverride | undefined;
  readonly resolveEffectiveAstNodeById: (nodeId: string) => DesignNode | undefined;
}

export function executeSetLayerNodeAction(
  env: SetLayerActionEnv,
  next: ExecutionQueueItem,
  node: LogicNode,
  ctx: PipelineContext,
  visiting: Set<string>,
  dispatch: DispatchExecutionContext,
  totalSteps: number,
  enqueueOutgoing: (indexed: IndexedGraph, nodeId: string, portId: string, nextContext: PipelineContext) => void,
): void {
  const parsedMulti = parseSetLayerActionsConfig(node.data);
  if (parsedMulti.mode === 'invalid') {
    for (const err of parsedMulti.errors) {
      env.warnings.push(`Set Layer "${node.id}" aborted: ${err.message}`);
    }
    enqueueOutgoing(next.indexed, node.id, 'next', ctx);
    return;
  }

  if (parsedMulti.mode === 'multi') {
    const portHasDynVal = hasDynamicInput(next.indexed, node, 'value', ctx);
    const portConnectedVal = portHasDynVal
      ? resolveInputValue(env.dataEvalCtx, next.indexed, node, 'value', null, visiting, ctx)
      : undefined;

    interface PreparedMultiOp {
      readonly targetNodeId: string;
      readonly astNode: DesignNode;
      readonly prop: SetLayerPropertyAction;
      readonly fromValue: unknown;
      readonly appliedValue: unknown;
      readonly transitionSpec: LayerPropertyTransitionSpec | undefined;
      readonly transformChannels?: TransformVisualValues;
      readonly transformFromChannels?: TransformVisualValues;
      readonly hoverSnapshotKey?: string;
      readonly hoverSnapshotToCapture?: HoverRevertSnapshot;
      readonly consumeHoverSnapshot?: boolean;
      readonly restoreTransformOrigin?: string | null;
    }

    const preparedOps: PreparedMultiOp[] = [];
    const batchErrors: string[] = [];
    const missingTargetWarnings: string[] = [];
    const seenResolvedTargetProps = new Set<string>();
    const localAstCache = new Map<string, DesignNode | undefined>();

    for (const group of parsedMulti.config.targets) {
      const targetNodeId = resolveSetLayerTargetId(group.target, ctx);
      let astNode: DesignNode | undefined;
      if (localAstCache.has(targetNodeId)) {
        astNode = localAstCache.get(targetNodeId);
      } else {
        astNode = targetNodeId
          ? resolveAstNodeById(targetNodeId, env.astNodesById, env.componentsById, env.tokens)
          : undefined;
        localAstCache.set(targetNodeId, astNode);
      }

      if (!astNode) {
        missingTargetWarnings.push(`Set Layer "${node.id}" (${group.id}) target node "${targetNodeId}" not found.`);
        continue;
      }

      const prevEffectiveOv = env.getEffectiveNodeOverride(targetNodeId);
      const effectiveAst = env.resolveEffectiveAstNodeById(targetNodeId);

      for (const prop of group.properties) {
        const resolvedKey = `${targetNodeId}:${prop.property}`;
        if (seenResolvedTargetProps.has(resolvedKey)) {
          batchErrors.push(
            `Set Layer "${node.id}" has conflicting duplicate property "${prop.property}" on target "${astNode.name}" ("${targetNodeId}").`,
          );
          continue;
        }
        seenResolvedTargetProps.add(resolvedKey);

        let hasDynVal = false;
        let connectedVal: unknown = undefined;
        if (typeof prop.pipelineRef === 'string' && prop.pipelineRef.trim().length > 0) {
          const refResolved = resolvePipelineRefValue(ctx, prop.pipelineRef);
          if (refResolved.found) {
            hasDynVal = true;
            connectedVal = refResolved.value;
          }
        } else if (portHasDynVal) {
          hasDynVal = true;
          connectedVal = portConnectedVal;
        }

        let fromValue: unknown = undefined;
        let appliedValue: unknown = null;
        let appliedTransformChannels: TransformVisualValues | undefined;
        let fromTransformChannels: TransformVisualValues | undefined;
        let opValid = true;

        if (prop.property === 'visible') {
          const curVis = prevEffectiveOv?.visible ?? effectiveAst?.visible ?? astNode.visible;
          fromValue = curVis;
          if (hasDynVal) {
            appliedValue = Boolean(connectedVal);
          } else {
            const mode = prop.visibleMode ?? 'toggle';
            appliedValue = mode === 'show' ? true : mode === 'hide' ? false : !curVis;
          }
        } else if (prop.property === 'fill') {
          const baseFill = getNodeBasePropertyValue(effectiveAst ?? astNode, 'fill');
          fromValue = prevEffectiveOv?.fill ?? (typeof baseFill === 'string' ? baseFill : '');
          const fill = String(hasDynVal ? connectedVal ?? '' : prop.fill ?? '').trim();
          if (!isSafeCssColorValue(fill)) {
            batchErrors.push(`Set Layer "${node.id}" (${group.id}.fill) blocked unsafe CSS fill color.`);
            opValid = false;
          } else {
            appliedValue = fill;
          }
        } else if (prop.property === 'opacity') {
          fromValue = prevEffectiveOv?.opacity ?? effectiveAst?.opacity ?? astNode.opacity;
          const rawOp = Number(hasDynVal ? connectedVal : prop.opacity ?? 1);
          appliedValue = Number.isFinite(rawOp) ? Math.max(0, Math.min(1, rawOp)) : 1;
        } else if (prop.property === 'transform') {
          const currentTransform = readTransformCss(prevEffectiveOv);
          fromValue = dispatch.initialTransformByTarget.has(targetNodeId)
            ? (dispatch.initialTransformByTarget.get(targetNodeId) ?? '')
            : currentTransform;
          fromTransformChannels = parseTransformChannels(String(fromValue ?? ''));
          const rawTransform = String(hasDynVal ? connectedVal ?? '' : prop.transform ?? '').trim();
          const safeRaw = sanitizeCssTransformValue(rawTransform);
          if (rawTransform && !safeRaw) {
            batchErrors.push(`Set Layer "${node.id}" (${group.id}.transform) blocked unsafe CSS transform value.`);
            opValid = false;
          } else {
            const validation = validateAndSanitizeTransform(rawTransform);
            if (!validation.valid) {
              batchErrors.push(`Set Layer "${node.id}" (${group.id}.transform) ignored invalid CSS transform value "${rawTransform}".`);
              opValid = false;
            } else {
              const currentOverride = env.nodeOverrides[targetNodeId] ?? prevEffectiveOv;
              const resolved = resolveSetLayerTransformValue(
                currentTransform,
                currentOverride?.transformChannels,
                validation.value,
                dispatch.transformedTargets.has(targetNodeId),
              );
              appliedValue = resolved.value;
              appliedTransformChannels = resolved.channels;
            }
          }
        } else if (prop.property === 'text') {
          const baseText = getNodeBasePropertyValue(effectiveAst ?? astNode, 'text');
          fromValue = prevEffectiveOv?.text ?? (typeof baseText === 'string' ? baseText : '');
          appliedValue = String(hasDynVal ? connectedVal ?? '' : prop.text ?? '');
        } else if (prop.property === 'image') {
          fromValue = prevEffectiveOv?.imageUrl ?? '';
          const url = String(hasDynVal ? connectedVal ?? '' : prop.imageUrl ?? '').trim();
          const safeUrl = url ? sanitizeImageUrl(url) : '';
          if (url && !safeUrl) {
            batchErrors.push(`Set Layer "${node.id}" (${group.id}.image) blocked unsafe image URL.`);
            opValid = false;
          } else {
            appliedValue = safeUrl ?? '';
          }
        } else if (prop.property === 'disabled') {
          fromValue = prevEffectiveOv?.disabled ?? false;
          appliedValue = hasDynVal ? Boolean(connectedVal) : Boolean(prop.disabled);
        }

        let hoverSnapshotKey: string | undefined;
        let hoverSnapshotToCapture: HoverRevertSnapshot | undefined;
        let consumeHoverSnapshot = false;
        let restoreTransformOrigin: string | null | undefined;
        const hoverBoth = getHoverBothState(ctx);
        if (opValid && hoverBoth) {
          hoverSnapshotKey = getHoverRevertSnapshotKey(next, ctx, node.id, targetNodeId, prop.property);
          if (hoverBoth.isHovered) {
            if (!env.hoverRevertSnapshots.has(hoverSnapshotKey)) {
              hoverSnapshotToCapture = {
                value: fromValue,
                ...(prop.property === 'transform'
                  ? { transformOrigin: readTransformOrigin(prevEffectiveOv, effectiveAst, astNode) }
                  : {}),
              };
            }
          } else {
            const snapshot = env.hoverRevertSnapshots.get(hoverSnapshotKey);
            if (!snapshot) {
              opValid = false;
            } else {
              appliedValue = snapshot.value;
              const snapshotTransform = String(snapshot.value ?? '').trim();
              appliedTransformChannels = snapshotTransform && snapshotTransform.toLowerCase() !== 'none'
                ? parseTransformChannels(snapshotTransform)
                : undefined;
              restoreTransformOrigin = snapshot.transformOrigin;
              consumeHoverSnapshot = true;
            }
          }
        }

        if (opValid) {
          const transitionSpec = buildLayerPropertyTransitionSpec(
            prop.property,
            prop as unknown as Record<string, unknown>,
            fromValue,
            appliedValue,
          );
          preparedOps.push({
            targetNodeId,
            astNode,
            prop,
            fromValue,
            appliedValue,
            transitionSpec,
            ...(hoverSnapshotKey ? { hoverSnapshotKey } : {}),
            ...(hoverSnapshotToCapture ? { hoverSnapshotToCapture } : {}),
            ...(prop.property === 'transform'
              ? {
                  transformChannels: appliedTransformChannels,
                  transformFromChannels: fromTransformChannels,
                }
              : {}),
            ...(consumeHoverSnapshot ? { consumeHoverSnapshot: true, restoreTransformOrigin } : {}),
          });
        }
      }
    }

    if (batchErrors.length > 0) {
      for (const errMsg of batchErrors) {
        env.warnings.push(errMsg);
      }
      enqueueOutgoing(next.indexed, node.id, 'next', ctx);
      return;
    }

    for (const warnMsg of missingTargetWarnings) {
      env.warnings.push(warnMsg);
    }

    const touchedTargets = new Set<string>();
    for (const op of preparedOps) {
      touchedTargets.add(op.targetNodeId);
      if (op.hoverSnapshotKey && op.hoverSnapshotToCapture && !env.hoverRevertSnapshots.has(op.hoverSnapshotKey)) {
        env.hoverRevertSnapshots.set(op.hoverSnapshotKey, op.hoverSnapshotToCapture);
      }
      if (op.hoverSnapshotKey && op.consumeHoverSnapshot) {
        env.hoverRevertSnapshots.delete(op.hoverSnapshotKey);
      }
      const ov = env.ensureNodeOverride(op.targetNodeId);
      switch (op.prop.property) {
        case 'visible':
          ov.visible = Boolean(op.appliedValue);
          break;
        case 'fill':
          ov.fill = String(op.appliedValue ?? '');
          break;
        case 'opacity':
          ov.opacity = Number(op.appliedValue);
          break;
        case 'transform': {
          if (!dispatch.initialTransformByTarget.has(op.targetNodeId)) {
            dispatch.initialTransformByTarget.set(op.targetNodeId, String(op.fromValue ?? ''));
          }
          dispatch.transformedTargets.add(op.targetNodeId);
          const appliedTr = String(op.appliedValue ?? '');
          ov.transform = appliedTr;
          if (op.transformChannels) ov.transformChannels = op.transformChannels;
          else delete ov.transformChannels;
          if (typeof op.prop.transformOrigin === 'string' && op.prop.transformOrigin.trim()) {
            ov.transformOrigin = normalizeRuntimeTransformOriginCss(op.prop.transformOrigin);
          } else if (!appliedTr.trim() || appliedTr.trim().toLowerCase() === 'none') {
            delete ov.transformOrigin;
          }
          if (op.consumeHoverSnapshot) {
            if (op.restoreTransformOrigin) ov.transformOrigin = op.restoreTransformOrigin;
            else delete ov.transformOrigin;
          }
          break;
        }
        case 'text':
          ov.text = String(op.appliedValue ?? '');
          break;
        case 'image':
          ov.imageUrl = String(op.appliedValue ?? '');
          break;
        case 'disabled':
          ov.disabled = Boolean(op.appliedValue);
          break;
      }

      const transitionKey = `${op.targetNodeId}:${op.prop.property}`;
      if (op.transitionSpec) {
        if (!ov.transitions) ov.transitions = {};
        ov.transitions[op.prop.property] = op.transitionSpec;
        env.activeTransitions.set(transitionKey, {
          ...op.transitionSpec,
          targetNodeId: op.targetNodeId,
          ...(op.transformFromChannels && op.transformChannels
            ? { transformFromChannels: op.transformFromChannels, transformToChannels: op.transformChannels }
            : {}),
        });
      } else {
        if (ov.transitions && Object.prototype.hasOwnProperty.call(ov.transitions, op.prop.property)) {
          delete ov.transitions[op.prop.property];
          if (Object.keys(ov.transitions).length === 0) {
            delete ov.transitions;
          }
        }
        env.activeTransitions.delete(transitionKey);
      }
    }

    const lastOp = preparedOps[preparedOps.length - 1];
    const stepPayload: PipelineStepOutput = {
      targetsCount: touchedTargets.size,
      propertiesCount: preparedOps.length,
      ...(lastOp
        ? {
            targetNodeId: lastOp.targetNodeId,
            targetName: lastOp.astNode.name,
            property: lastOp.prop.property,
            value: lastOp.appliedValue,
          }
        : {}),
    };
    const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
    env.trace.push({
      step: totalSteps,
      graphId: next.indexed.graph.id,
      nodeId: node.id,
      nodeType: node.type,
      detail: `Set Layer batch (${touchedTargets.size} targets, ${preparedOps.length} properties)`,
      originLayerId: ctx.origin?.layerId ?? null,
      payload: {
        targetsCount: touchedTargets.size,
        propertiesCount: preparedOps.length,
        actions: preparedOps.map((op) => ({
          targetNodeId: op.targetNodeId,
          target: op.astNode.name,
          property: op.prop.property,
          value: op.appliedValue,
        })),
      },
    });
    enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
    return;
  }

  const targetNodeId = resolvePipelineTargetLayerId(node, ctx);
  const astNode = resolveAstNodeById(targetNodeId, env.astNodesById, env.componentsById, env.tokens);
  if (!astNode) {
    env.warnings.push(`Set Layer "${node.id}" target node "${targetNodeId}" not found.`);
    enqueueOutgoing(next.indexed, node.id, 'next', ctx);
    return;
  }
  const property = String(node.data.property ?? 'text');
  const hoverBoth = getHoverBothState(ctx);
  const hoverSnapshotKey = hoverBoth
    ? getHoverRevertSnapshotKey(next, ctx, node.id, targetNodeId, property)
    : undefined;
  const hasDynVal = hasDynamicInput(next.indexed, node, 'value', ctx, 'pipelineRef');
  const connectedVal = hasDynVal
    ? resolveInputValue(env.dataEvalCtx, next.indexed, node, 'value', null, visiting, ctx, 'pipelineRef')
    : undefined;
  const prevEffectiveOv = env.getEffectiveNodeOverride(targetNodeId);
  const effectiveAst = env.resolveEffectiveAstNodeById(targetNodeId);
  // Capture before mutating the override: prevEffectiveOv can alias the same object.
  const initialTransformOrigin = property === 'transform'
    ? readTransformOrigin(prevEffectiveOv, effectiveAst, astNode)
    : null;
  const ov = env.ensureNodeOverride(targetNodeId);
  let appliedValue: unknown = null;
  let fromValue: unknown = undefined;
  let appliedTransformChannels: TransformVisualValues | undefined;
  let fromTransformChannels: TransformVisualValues | undefined;
  let didApply = true;

  if (property === 'visible') {
    const curVis = prevEffectiveOv?.visible ?? effectiveAst?.visible ?? astNode.visible;
    fromValue = curVis;
    if (hasDynVal) {
      ov.visible = Boolean(connectedVal);
    } else {
      const mode = String(node.data.visibleMode ?? 'toggle');
      ov.visible = mode === 'show' ? true : mode === 'hide' ? false : !curVis;
    }
    appliedValue = ov.visible;
  } else if (property === 'fill') {
    const baseFill = getNodeBasePropertyValue(effectiveAst ?? astNode, 'fill');
    fromValue = prevEffectiveOv?.fill ?? (typeof baseFill === 'string' ? baseFill : '');
    const fill = String(hasDynVal ? connectedVal ?? '' : node.data.fill ?? '').trim();
    if (!isSafeCssColorValue(fill)) {
      env.warnings.push(`Set Layer "${node.id}" blocked unsafe CSS fill color.`);
      didApply = false;
    } else {
      ov.fill = fill;
      appliedValue = fill;
    }
  } else if (property === 'opacity') {
    fromValue = prevEffectiveOv?.opacity ?? effectiveAst?.opacity ?? astNode.opacity;
    const rawOp = Number(hasDynVal ? connectedVal : node.data.opacity ?? 1);
    ov.opacity = Number.isFinite(rawOp) ? Math.max(0, Math.min(1, rawOp)) : 1;
    appliedValue = ov.opacity;
  } else if (property === 'transform') {
    const currentTransform = readTransformCss(prevEffectiveOv);
    if (!dispatch.initialTransformByTarget.has(targetNodeId)) {
      dispatch.initialTransformByTarget.set(targetNodeId, currentTransform);
    }
    fromValue = dispatch.initialTransformByTarget.get(targetNodeId) ?? '';
    fromTransformChannels = parseTransformChannels(String(fromValue));
    const rawTransform = String(hasDynVal ? connectedVal ?? '' : node.data.transform ?? '').trim();
    const safeRaw = sanitizeCssTransformValue(rawTransform);
    if (rawTransform && !safeRaw) {
      env.warnings.push(`Set Layer "${node.id}" blocked unsafe CSS transform value.`);
      didApply = false;
    } else {
      const validation = validateAndSanitizeTransform(rawTransform);
      if (!validation.valid) {
        env.warnings.push(`Set Layer "${node.id}" ignored invalid CSS transform value "${rawTransform}".`);
        didApply = false;
      } else {
        const resolved = resolveSetLayerTransformValue(
          currentTransform,
          prevEffectiveOv?.transformChannels,
          validation.value,
          dispatch.transformedTargets.has(targetNodeId),
        );
        const nextTransform = resolved.value;
        appliedTransformChannels = resolved.channels;
        dispatch.transformedTargets.add(targetNodeId);
        ov.transform = nextTransform;
        if (appliedTransformChannels) ov.transformChannels = appliedTransformChannels;
        else delete ov.transformChannels;
        if (typeof node.data.transformOrigin === 'string' && node.data.transformOrigin.trim()) {
          ov.transformOrigin = normalizeRuntimeTransformOriginCss(node.data.transformOrigin);
        } else if (!nextTransform.trim() || nextTransform.trim().toLowerCase() === 'none') {
          delete ov.transformOrigin;
        }
        appliedValue = nextTransform;
      }
    }
  } else if (property === 'text') {
    const baseText = getNodeBasePropertyValue(effectiveAst ?? astNode, 'text');
    fromValue = prevEffectiveOv?.text ?? (typeof baseText === 'string' ? baseText : '');
    ov.text = String(hasDynVal ? connectedVal ?? '' : node.data.text ?? '');
    appliedValue = ov.text;
  } else if (property === 'image') {
    fromValue = prevEffectiveOv?.imageUrl ?? '';
    const url = String(hasDynVal ? connectedVal ?? '' : node.data.imageUrl ?? '').trim();
    const safeUrl = url ? sanitizeImageUrl(url) : '';
    if (url && !safeUrl) {
      env.warnings.push(`Set Layer "${node.id}" blocked unsafe image URL.`);
      didApply = false;
    } else {
      ov.imageUrl = safeUrl ?? '';
      appliedValue = safeUrl ?? '';
    }
  } else if (property === 'disabled') {
    fromValue = prevEffectiveOv?.disabled ?? false;
    ov.disabled = hasDynVal ? Boolean(connectedVal) : Boolean(node.data.disabled);
    appliedValue = ov.disabled;
  }

  let restoreHoverTransformOrigin: string | null | undefined;
  if (didApply && hoverBoth && hoverSnapshotKey) {
    if (hoverBoth.isHovered) {
      if (!env.hoverRevertSnapshots.has(hoverSnapshotKey)) {
        env.hoverRevertSnapshots.set(hoverSnapshotKey, {
          value: fromValue,
          ...(property === 'transform'
            ? { transformOrigin: initialTransformOrigin }
            : {}),
        });
      }
    } else {
      const snapshot = env.hoverRevertSnapshots.get(hoverSnapshotKey);
      if (!snapshot) {
        didApply = false;
      } else {
        appliedValue = snapshot.value;
        restoreHoverTransformOrigin = snapshot.transformOrigin;
        switch (property) {
          case 'visible': ov.visible = Boolean(appliedValue); break;
          case 'fill': ov.fill = String(appliedValue ?? ''); break;
          case 'opacity': ov.opacity = Number(appliedValue); break;
          case 'transform':
            ov.transform = String(appliedValue ?? '');
            const restoredTransform = ov.transform.trim();
            appliedTransformChannels = restoredTransform && restoredTransform.toLowerCase() !== 'none'
              ? parseTransformChannels(restoredTransform)
              : undefined;
            if (appliedTransformChannels) ov.transformChannels = appliedTransformChannels;
            else delete ov.transformChannels;
            if (restoreHoverTransformOrigin) ov.transformOrigin = restoreHoverTransformOrigin;
            else delete ov.transformOrigin;
            break;
          case 'text': ov.text = String(appliedValue ?? ''); break;
          case 'image': ov.imageUrl = String(appliedValue ?? ''); break;
          case 'disabled': ov.disabled = Boolean(appliedValue); break;
        }
        env.hoverRevertSnapshots.delete(hoverSnapshotKey);
      }
    }
  }

  if (didApply) {
    const transitionSpec = buildLayerPropertyTransitionSpec(property, node.data, fromValue, appliedValue);
    const transitionKey = `${targetNodeId}:${property}`;
    if (transitionSpec) {
      if (!ov.transitions) ov.transitions = {};
      ov.transitions[property] = transitionSpec;
      env.activeTransitions.set(transitionKey, {
        ...transitionSpec,
        targetNodeId,
        ...(fromTransformChannels && appliedTransformChannels
          ? {
              transformFromChannels: fromTransformChannels,
              transformToChannels: appliedTransformChannels,
            }
          : {}),
      });
    } else {
      if (ov.transitions && Object.prototype.hasOwnProperty.call(ov.transitions, property)) {
        delete ov.transitions[property];
        if (Object.keys(ov.transitions).length === 0) {
          delete ov.transitions;
        }
      }
      env.activeTransitions.delete(transitionKey);
    }
  }

  const stepPayload: PipelineStepOutput = {
    targetNodeId,
    targetName: astNode.name,
    property,
    value: appliedValue,
  };
  const nextCtx = clonePipelineContextWithStep(ctx, node.id, stepPayload);
  env.trace.push({
    step: totalSteps,
    graphId: next.indexed.graph.id,
    nodeId: node.id,
    nodeType: node.type,
    detail: `Set Layer(${astNode.name}).${property} = ${JSON.stringify(appliedValue)}`,
    originLayerId: ctx.origin?.layerId ?? null,
    payload: { target: astNode.name, [property]: appliedValue },
  });
  enqueueOutgoing(next.indexed, node.id, 'next', nextCtx);
}
