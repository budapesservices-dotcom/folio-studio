/**
 * Dataflow port evaluation and dynamic input resolution for Folio's prototype runtime.
 */

import type {
  DesignNode,
  FolioPage,
  LogicNode,
  LogicVariableValue,
} from '../../core/document/types';
import { safeRegexTest } from '../codegen/sanitize';
import { isBuiltInLogicNodeType, type LogicCompareOperator } from './catalog';
import { getNodeBasePropertyValue, type PrototypeNodeOverride } from './overrideResolution';
import {
  getPrivateToggleMemoryKey,
  resolvePipelineRefValue,
  type PipelineContext,
} from './pipeline';
import type {
  CachedExternalData,
  CachedHttpResponse,
  IndexedGraph,
  PrototypeRuntimeOptions,
  RuntimeMemoryStorage,
} from './runtimeTypes';
import {
  evaluateComparison,
  getNestedField,
  interpolateLogicTemplate,
  parseListValue,
  parseObjectValue,
} from './runtimeValueUtils';

export interface RuntimeDataEvalContext {
  readonly variables: Record<string, LogicVariableValue>;
  readonly privateMemory: Record<string, boolean>;
  readonly memoryStorage: RuntimeMemoryStorage;
  readonly variableNameToId: ReadonlyMap<string, string>;
  readonly pagesById: ReadonlyMap<string, FolioPage>;
  readonly activeRoute: string;
  readonly activeThemeId: string;
  readonly options: PrototypeRuntimeOptions;
  readonly warnings: string[];
  readonly latestExternalData: ReadonlyMap<string, CachedExternalData>;
  readonly latestHttpResponses: ReadonlyMap<string, CachedHttpResponse>;
  readonly getEffectiveNodeOverride: (nodeId: string) => PrototypeNodeOverride | undefined;
  readonly resolveEffectiveAstNodeById: (nodeId: string) => DesignNode | undefined;
}

export function evaluateDataPort(
  evalCtx: RuntimeDataEvalContext,
  indexed: IndexedGraph,
  nodeId: string,
  portId: string,
  visiting: Set<string>,
  context: PipelineContext,
): unknown {
  const key = `${indexed.graph.id}:${nodeId}:${portId}`;
  // First check scoped PipelineContext steps (isolated per execution branch).
  const stepOut = context.steps[nodeId];
  if (stepOut) {
    if (Object.prototype.hasOwnProperty.call(stepOut, portId)) {
      return stepOut[portId];
    }
    if (portId === 'result' && Object.prototype.hasOwnProperty.call(stepOut, 'value')) {
      return stepOut.value;
    }
    if (portId === 'target' && Object.prototype.hasOwnProperty.call(stepOut, 'targetLayerId')) {
      return stepOut.targetLayerId;
    }
  }
  if (visiting.has(key)) {
    evalCtx.warnings.push(`Dataflow cycle encountered while evaluating "${nodeId}.${portId}".`);
    return null;
  }
  const node = indexed.nodesById.get(nodeId);
  if (!node || !isBuiltInLogicNodeType(node.type)) return null;

  visiting.add(key);
  try {
    switch (node.type) {
      case 'state.toggle': {
        const variableId = typeof node.data.variableId === 'string' ? node.data.variableId.trim() : '';
        if (!variableId) {
          const ownerFrame = indexed.bakedFrameByNodeId.get(node.id);
          const memKey = getPrivateToggleMemoryKey(node.id, context.origin, ownerFrame?.id, indexed.instanceId);
          return Object.prototype.hasOwnProperty.call(evalCtx.privateMemory, memKey)
            ? evalCtx.privateMemory[memKey]
            : Boolean(node.data.initialValue);
        }
        return Object.prototype.hasOwnProperty.call(evalCtx.variables, variableId)
          ? Boolean(evalCtx.variables[variableId])
          : false;
      }
      case 'state.get':
      case 'state.set':
      case 'state.increment':
      case 'state.update':
      case 'event.on-state-change': {
        const variableId = typeof node.data.variableId === 'string' ? node.data.variableId : '';
        return Object.prototype.hasOwnProperty.call(evalCtx.variables, variableId)
          ? evalCtx.variables[variableId]
          : null;
      }

      case 'source.element': {
        const targetId = typeof node.data.targetNodeId === 'string' ? node.data.targetNodeId : '';
        if (portId === 'target') return targetId;
        const ast = evalCtx.resolveEffectiveAstNodeById(targetId);
        const prop = String(node.data.property ?? 'value');
        const ov = evalCtx.getEffectiveNodeOverride(targetId);
        if (prop === 'text' || prop === 'value') {
          if (ov?.text !== undefined) return ov.text;
          return ast && ast.type === 'text' ? ast.text : (ast?.name ?? '');
        }
        if (prop === 'visible') return ov?.visible ?? ast?.visible ?? true;
        if (prop === 'fill') {
          if (ov?.fill !== undefined) return ov.fill;
          return (getNodeBasePropertyValue(ast, 'fill') as string | undefined) ?? '';
        }
        if (prop === 'opacity') return ov?.opacity ?? ast?.opacity ?? 1;
        if (prop === 'componentId') return typeof node.data.componentId === 'string' ? node.data.componentId : '';
        return targetId;
      }

      case 'source.context': {
        const kind = String(node.data.contextKind ?? 'page');
        if (portId === 'route') {
          const pId = typeof node.data.pageId === 'string' ? node.data.pageId : '';
          return (pId ? evalCtx.pagesById.get(pId)?.route : undefined) ?? evalCtx.activeRoute;
        }
        if (portId === 'themeId') {
          const tId = typeof node.data.themeId === 'string' ? node.data.themeId : '';
          return tId || evalCtx.activeThemeId;
        }
        if (kind === 'theme') return (typeof node.data.themeId === 'string' && node.data.themeId) || evalCtx.activeThemeId;
        if (kind === 'viewport') return node.data.viewportMetric === 'height' ? 900 : 1440;
        if (kind === 'user-auth') {
          const field = String(node.data.authField ?? 'isSignedIn');
          const auth = evalCtx.options.authContext;
          if (field === 'email') return auth?.email ?? 'guest@folio.app';
          if (field === 'name') return auth?.name ?? 'Guest';
          if (field === 'role') return auth?.role ?? 'guest';
          return Boolean(auth?.isSignedIn ?? false);
        }
        if (kind === 'url-params') {
          const paramKey = typeof node.data.paramKey === 'string' ? node.data.paramKey.trim() : '';
          return paramKey && evalCtx.options.urlParams ? (evalCtx.options.urlParams[paramKey] ?? '') : '';
        }
        if (kind === 'storage') {
          const storageKey = typeof node.data.storageKey === 'string' ? node.data.storageKey.trim() : '';
          const scope = node.data.storageScope === 'session' ? 'session' : 'local';
          const stored = storageKey ? evalCtx.memoryStorage[scope].get(storageKey) : undefined;
          return stored !== undefined ? stored : (node.data.value ?? '');
        }
        const pId = typeof node.data.pageId === 'string' ? node.data.pageId : '';
        return (pId ? evalCtx.pagesById.get(pId)?.route : undefined) ?? evalCtx.activeRoute;
      }

      case 'source.external': {
        const cachedExt = evalCtx.latestExternalData.get(node.id);
        if (cachedExt) {
          if (portId === 'count') return cachedExt.count;
          return cachedExt.data;
        }
        if (portId === 'count') return 0;
        return [];
      }

      case 'network.http': {
        const cachedHttp = evalCtx.latestHttpResponses.get(node.id);
        if (cachedHttp) {
          if (portId === 'status') return cachedHttp.status;
          if (portId === 'error') return cachedHttp.error ?? '';
          return cachedHttp.data;
        }
        return portId === 'status' ? 0 : null;
      }

      case 'source.page': {
        const pageId = typeof node.data.pageId === 'string' ? node.data.pageId : '';
        return evalCtx.pagesById.get(pageId)?.route ?? '';
      }
      case 'source.component':
        return typeof node.data.componentId === 'string' ? node.data.componentId : '';
      case 'source.theme':
        return typeof node.data.themeId === 'string' ? node.data.themeId : '';

      case 'logic.compare':
      case 'logic.condition': {
        const mode = node.type === 'logic.condition' ? String(node.data.mode ?? 'compare') : 'compare';
        const left = resolveInputValue(evalCtx, indexed, node, 'left', node.data.left ?? null, visiting, context, 'leftRef');
        const right = resolveInputValue(evalCtx, indexed, node, 'right', node.data.right ?? null, visiting, context, 'rightRef');
        if (mode === 'and') return Boolean(left) && Boolean(right);
        if (mode === 'or') return Boolean(left) || Boolean(right);
        if (mode === 'not') return !Boolean(left);
        if (mode === 'is-empty') {
          if (left === null || left === undefined || left === '') return true;
          if (Array.isArray(left)) return left.length === 0;
          if (typeof left === 'object') return Object.keys(left as Record<string, unknown>).length === 0;
          return false;
        }
        if (mode === 'regex') {
          const pattern = typeof node.data.pattern === 'string' ? node.data.pattern : '';
          if (!pattern) return false;
          return safeRegexTest(pattern, String(left ?? ''));
        }
        const operator = String(node.data.operator ?? '==') as LogicCompareOperator;
        return evaluateComparison(operator, left, right);
      }

      case 'logic.math': {
        const a = Number(resolveInputValue(evalCtx, indexed, node, 'a', node.data.a ?? 0, visiting, context, 'leftRef'));
        const b = Number(resolveInputValue(evalCtx, indexed, node, 'b', node.data.b ?? 0, visiting, context, 'rightRef'));
        const safeA = Number.isFinite(a) ? a : 0;
        const safeB = Number.isFinite(b) ? b : 0;
        const op = String(node.data.operation ?? '+');
        if (op === '+') return safeA + safeB;
        if (op === '-') return safeA - safeB;
        if (op === '*') return safeA * safeB;
        if (op === '/') return safeB === 0 ? 0 : safeA / safeB;
        if (op === '%') return safeB === 0 ? 0 : safeA % safeB;
        if (op === 'clamp') {
          const min = Number(node.data.min ?? 0);
          const max = Number(node.data.max ?? 100);
          return Math.max(min, Math.min(max, safeA));
        }
        if (op === 'map-range') {
          const inMin = Number(node.data.inMin ?? 0);
          const inMax = Number(node.data.inMax ?? 100);
          const outMin = Number(node.data.outMin ?? 0);
          const outMax = Number(node.data.outMax ?? 1);
          if (inMax === inMin) return outMin;
          return outMin + ((safeA - inMin) / (inMax - inMin)) * (outMax - outMin);
        }
        return safeA;
      }

      case 'logic.template':
      case 'logic.text': {
        const mode = node.type === 'logic.text' ? String(node.data.mode ?? 'template') : 'template';
        const connected = resolveInputValue(evalCtx, indexed, node, 'value', undefined, visiting, context, 'pipelineRef');
        if (mode === 'format-number' || mode === 'format-currency') {
          const num = Number(connected ?? 0);
          const safeNum = Number.isFinite(num) ? num : 0;
          const locale = typeof node.data.locale === 'string' && node.data.locale ? node.data.locale : 'en-US';
          const decimals = typeof node.data.decimals === 'number' ? Math.max(0, Math.min(6, node.data.decimals)) : 2;
          try {
            if (mode === 'format-currency') {
              const currency = typeof node.data.currency === 'string' && node.data.currency ? node.data.currency : 'USD';
              return new Intl.NumberFormat(locale, {
                style: 'currency',
                currency,
                maximumFractionDigits: decimals,
              }).format(safeNum);
            }
            return new Intl.NumberFormat(locale, { maximumFractionDigits: decimals }).format(safeNum);
          } catch {
            return safeNum.toFixed(decimals);
          }
        }
        const template = typeof node.data.template === 'string' ? node.data.template : '';
        return interpolateLogicTemplate(template, evalCtx.variables, evalCtx.variableNameToId, connected);
      }

      case 'logic.list': {
        const rawList = resolveInputValue(evalCtx, indexed, node, 'list', [], visiting, context, 'pipelineRef');
        const list = parseListValue(rawList);
        const op = String(node.data.operation ?? 'filter');
        const field = typeof node.data.field === 'string' ? node.data.field.trim() : '';
        const rawQuery = resolveInputValue(evalCtx, indexed, node, 'query', node.data.matchValue ?? '', visiting, context);
        const query = String(rawQuery ?? '').trim().toLowerCase();

        let outList = [...list];
        if (op === 'filter' && query) {
          outList = list.filter((item) => {
            const target = field ? getNestedField(item, field) : item;
            return String(target ?? '').toLowerCase().includes(query);
          });
        } else if (op === 'sort') {
          const desc = node.data.sortOrder === 'desc';
          outList.sort((a, b) => {
            const va = field ? getNestedField(a, field) : a;
            const vb = field ? getNestedField(b, field) : b;
            const cmp = String(va ?? '').localeCompare(String(vb ?? ''), undefined, { numeric: true });
            return desc ? -cmp : cmp;
          });
        } else if (op === 'map' && field) {
          outList = list.map((item) => getNestedField(item, field));
        }
        if (portId === 'count') return outList.length;
        return outList;
      }

      case 'network.json': {
        const raw = resolveInputValue(evalCtx, indexed, node, 'input', null, visiting, context, 'pipelineRef');
        const mode = String(node.data.mode ?? 'get-field');
        if (mode === 'stringify') {
          if (portId === 'valid') return true;
          try {
            return JSON.stringify(raw);
          } catch {
            return '';
          }
        }
        if (mode === 'parse') {
          if (typeof raw === 'string') {
            try {
              const parsed = JSON.parse(raw);
              return portId === 'valid' ? true : parsed;
            } catch {
              return portId === 'valid' ? false : null;
            }
          }
          return portId === 'valid' ? raw !== null : raw;
        }
        // get-field
        const path = typeof node.data.path === 'string' ? node.data.path : '';
        const baseObj = typeof raw === 'string' ? parseObjectValue(raw) : raw;
        const extracted = getNestedField(baseObj, path);
        return portId === 'valid' ? extracted !== null : extracted;
      }

      default:
        return null;
    }
  } finally {
    visiting.delete(key);
  }
}

export function resolveInputValue(
  evalCtx: RuntimeDataEvalContext,
  indexed: IndexedGraph,
  node: LogicNode,
  portId: string,
  fallback: unknown,
  visiting: Set<string>,
  context: PipelineContext,
  refField?: string,
): unknown {
  const bakedStep = indexed.compiledStepByNodeId.get(node.id)?.step;
  const compiledDataInput = bakedStep?.dataInputs[portId];
  if (compiledDataInput) {
    return evaluateDataPort(
      evalCtx,
      indexed,
      compiledDataInput.sourceNodeId,
      compiledDataInput.sourcePort,
      visiting,
      context,
    );
  }
  const incoming = indexed.incomingByTarget.get(`${node.id}:${portId}`);
  if (incoming && incoming.length > 0) {
    const first = incoming[0];
    return evaluateDataPort(evalCtx, indexed, first.sourceNodeId, first.sourcePortId, visiting, context);
  }
  if (refField) {
    const refVal = node.data[refField];
    if (typeof refVal === 'string' && refVal.trim().length > 0) {
      const resolved = resolvePipelineRefValue(context, refVal);
      if (resolved.found) return resolved.value;
    }
  }
  return fallback;
}

export function hasDynamicInput(
  indexed: IndexedGraph,
  node: LogicNode,
  portId: string,
  context: PipelineContext,
  refField?: string,
): boolean {
  const bakedStep = indexed.compiledStepByNodeId.get(node.id)?.step;
  if (bakedStep?.dataInputs[portId]) return true;
  if ((indexed.incomingByTarget.get(`${node.id}:${portId}`)?.length ?? 0) > 0) return true;
  if (refField) {
    const refVal = node.data[refField];
    if (typeof refVal === 'string' && refVal.trim().length > 0) {
      return resolvePipelineRefValue(context, refVal).found;
    }
  }
  return false;
}
