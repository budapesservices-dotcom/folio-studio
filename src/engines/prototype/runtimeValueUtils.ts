/**
 * Pure value coercion, list/object helpers, graph indexing, template interpolation,
 * and network URL/header/proxy utilities for Folio's prototype runtime.
 */

import {
  isSensitiveHeaderName,
  sanitizeGlobalHeadersForPersistence,
  sanitizeUrlCredentials,
} from '../../core/document/networkSecrets';
import type {
  FolioProject,
  LogicConnection,
  LogicFrame,
  LogicGraph,
  LogicNode,
  LogicValueType,
  LogicVariableValue,
} from '../../core/document/types';
import type { LogicCompareOperator } from './catalog';
import {
  getInstanceIdFromExpandedGraphId,
  resolveApplicableGraphsForPage,
} from './componentScope';
import {
  HARD_MAX_EXECUTION_STEPS,
  MAX_LOGIC_EXECUTION_STEPS,
  type BakedFrameNodeIndex,
  type IndexedGraph,
  type ListRemoveMode,
  type PrototypeHttpProxyExecutor,
  type PrototypeHttpProxyRequest,
  type PrototypeHttpProxyResponse,
} from './runtimeTypes';

export function clampStepBudget(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return MAX_LOGIC_EXECUTION_STEPS;
  return Math.max(1, Math.min(HARD_MAX_EXECUTION_STEPS, Math.floor(raw)));
}

export function indexGraph(graph: LogicGraph): IndexedGraph {
  const nodesById = new Map<string, LogicNode>();
  for (const node of graph.nodes) {
    nodesById.set(node.id, node);
  }
  const outgoingBySource = new Map<string, LogicConnection[]>();
  const incomingByTarget = new Map<string, LogicConnection[]>();
  for (const conn of graph.connections) {
    const outKey = `${conn.sourceNodeId}:${conn.sourcePortId}`;
    const outList = outgoingBySource.get(outKey) ?? [];
    outList.push(conn);
    outgoingBySource.set(outKey, outList);

    const inKey = `${conn.targetNodeId}:${conn.targetPortId}`;
    const inList = incomingByTarget.get(inKey) ?? [];
    inList.push(conn);
    incomingByTarget.set(inKey, inList);
  }
  const bakedFrameByNodeId = new Map<string, LogicFrame>();
  const compiledStepByNodeId = new Map<string, BakedFrameNodeIndex>();
  for (const frame of graph.frames ?? []) {
    if (!frame.isBaked || !frame.bakedData?.compiledPlan) continue;
    const childSet = new Set(frame.childNodeIds);
    for (const childId of frame.childNodeIds) {
      bakedFrameByNodeId.set(childId, frame);
    }
    for (const step of frame.bakedData.compiledPlan.steps) {
      compiledStepByNodeId.set(step.nodeId, { frame, step, childSet });
    }
  }
  const instanceId = getInstanceIdFromExpandedGraphId(graph.id);
  return {
    graph,
    nodesById,
    outgoingBySource,
    incomingByTarget,
    bakedFrameByNodeId,
    compiledStepByNodeId,
    ...(instanceId ? { instanceId } : {}),
  };
}

export function parseListValue(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return [...raw];
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return raw.split(',').map((s) => s.trim()).filter(Boolean);
    }
  }
  return [];
}

export function parseValidListIndex(raw: unknown, length: number): number | null {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 0 && raw < length ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || !/^\d+$/.test(trimmed)) return null;
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 0 && parsed < length ? parsed : null;
  }
  return null;
}

export function applyListRemove(
  list: readonly unknown[],
  incomingVal: unknown,
  rawRemoveMode?: unknown,
): { readonly next: unknown[]; readonly changed: boolean } {
  const mode: ListRemoveMode | undefined =
    rawRemoveMode === 'index' || rawRemoveMode === 'value' ? rawRemoveMode : undefined;

  if (mode === 'index') {
    const idx = parseValidListIndex(incomingVal, list.length);
    if (idx === null) {
      return { next: [...list], changed: false };
    }
    const next = [...list];
    next.splice(idx, 1);
    return { next, changed: true };
  }

  if (mode === 'value') {
    const next = list.filter((item) => item !== incomingVal);
    return { next, changed: next.length !== list.length };
  }

  // Legacy compatibility when `removeMode` is not specified:
  // numbers are strictly treated as indices (invalid indices do NOT fall back to value removal),
  // while non-numbers are treated as values.
  if (typeof incomingVal === 'number') {
    const idx = parseValidListIndex(incomingVal, list.length);
    if (idx === null) {
      return { next: [...list], changed: false };
    }
    const next = [...list];
    next.splice(idx, 1);
    return { next, changed: true };
  }

  const next = list.filter((item) => item !== incomingVal);
  return { next, changed: next.length !== list.length };
}

export function parseObjectValue(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return { ...(raw as Record<string, unknown>) };
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function coerceVariableValue(
  raw: unknown,
  expectedType: LogicValueType,
  fallback: LogicVariableValue,
): LogicVariableValue {
  if (expectedType === 'list') {
    return parseListValue(raw);
  }
  if (expectedType === 'object') {
    return parseObjectValue(raw);
  }
  if (expectedType === 'string') {
    if (raw === null || raw === undefined) return '';
    if (typeof raw === 'object') return JSON.stringify(raw);
    return String(raw);
  }
  if (expectedType === 'number') {
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim() !== '') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return parsed;
    }
    if (typeof raw === 'boolean') return raw ? 1 : 0;
    return typeof fallback === 'number' ? fallback : 0;
  }
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1') return true;
    if (normalized === 'false' || normalized === '0' || normalized === '') return false;
    return true;
  }
  return Boolean(raw);
}

export function getNestedField(target: unknown, path: string): unknown {
  if (!path.trim()) return target;
  const parts = path.split('.').map((p) => p.trim()).filter(Boolean);
  let cur: unknown = target;
  for (const part of parts) {
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') return null;
    if (cur === null || cur === undefined) return null;
    if (Array.isArray(cur)) {
      const idx = Number(part);
      cur = Number.isInteger(idx) ? cur[idx] : null;
    } else if (typeof cur === 'object') {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return null;
    }
  }
  return cur ?? null;
}

export function setNestedField(target: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const parts = path.split('.').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return target;
  const clone: Record<string, unknown> = { ...target };
  let cur: Record<string, unknown> = clone;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const key = parts[i];
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return clone;
    const nextVal = cur[key];
    const nextObj =
      nextVal && typeof nextVal === 'object' && !Array.isArray(nextVal)
        ? { ...(nextVal as Record<string, unknown>) }
        : {};
    cur[key] = nextObj;
    cur = nextObj;
  }
  const lastKey = parts[parts.length - 1];
  if (lastKey !== '__proto__' && lastKey !== 'constructor' && lastKey !== 'prototype') {
    cur[lastKey] = value;
  }
  return clone;
}

/**
 * Safely interpolates `{{token}}` placeholders against declared runtime
 * variables and optional connected `value` input without using `eval`.
 */
export function interpolateLogicTemplate(
  template: string,
  variables: Readonly<Record<string, LogicVariableValue>>,
  variableNameToId: ReadonlyMap<string, string>,
  connectedValue?: unknown,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.:-]+)\s*\}\}/g, (_match, rawKey: string) => {
    if (rawKey === 'value' && connectedValue !== undefined && connectedValue !== null) {
      return typeof connectedValue === 'object' ? JSON.stringify(connectedValue) : String(connectedValue);
    }
    if (Object.prototype.hasOwnProperty.call(variables, rawKey)) {
      const v = variables[rawKey];
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
    }
    const mappedId = variableNameToId.get(rawKey) ?? variableNameToId.get(rawKey.toLowerCase());
    if (mappedId && Object.prototype.hasOwnProperty.call(variables, mappedId)) {
      const v = variables[mappedId];
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
    }
    return '';
  });
}

export function evaluateComparison(
  operator: LogicCompareOperator,
  left: unknown,
  right: unknown,
): boolean {
  switch (operator) {
    case '==':
      return left === right;
    case '!=':
      return left !== right;
    case '>':
      return typeof left === 'number' && typeof right === 'number' && left > right;
    case '>=':
      return typeof left === 'number' && typeof right === 'number' && left >= right;
    case '<':
      return typeof left === 'number' && typeof right === 'number' && left < right;
    case '<=':
      return typeof left === 'number' && typeof right === 'number' && left <= right;
  }
}

export function getApplicableGraphsForPage(
  project: FolioProject,
  pageId: string,
): LogicGraph[] {
  const page = project.pages.find((item) => item.id === pageId);
  if (!page) {
    return project.logicGraphs.filter(
      (graph) => graph.scope === 'project' || (graph.scope === 'page' && graph.targetId === pageId),
    );
  }
  return [...resolveApplicableGraphsForPage(project, page).graphs];
}

export function parseGraphSafeHeaders(rawHeaders: string | undefined): Record<string, string> | undefined {
  if (!rawHeaders || !rawHeaders.trim()) return undefined;
  const sanitized = sanitizeGlobalHeadersForPersistence(rawHeaders).trim();
  if (!sanitized) return undefined;
  try {
    const parsed = JSON.parse(sanitized) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const key = k.trim();
      if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      if (isSensitiveHeaderName(key)) continue;
      if (!/^[a-zA-Z0-9-]+$/.test(key)) continue;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        out[key] = String(v).replace(/[\r\n\u0000]/g, '').slice(0, 1024);
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

export function resolveEndpointWithBaseUrl(rawPathOrUrl: string, baseUrl: string | undefined): string {
  const trimmed = sanitizeUrlCredentials(rawPathOrUrl.trim());
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const cleanBase = sanitizeUrlCredentials((baseUrl ?? '').trim());
  if (cleanBase) {
    return `${cleanBase.replace(/\/+$/, '')}/${trimmed.replace(/^\/+/, '')}`;
  }
  return trimmed;
}

export function resolveExternalSourceUrl(node: LogicNode, baseUrl: string | undefined): string {
  const sourceKind = node.data.sourceKind === 'cms' ? 'cms' : 'api';
  const rawTarget =
    sourceKind === 'cms'
      ? (typeof node.data.endpoint === 'string' && node.data.endpoint.trim()
          ? node.data.endpoint.trim()
          : `/collections/${String(node.data.collection ?? '').trim().replace(/^\/+/, '')}`)
      : String(node.data.endpoint ?? '').trim();
  let fullUrl = resolveEndpointWithBaseUrl(rawTarget, baseUrl);
  const query = typeof node.data.query === 'string' ? node.data.query.trim().replace(/^\?/, '') : '';
  if (query && fullUrl) {
    fullUrl += (fullUrl.includes('?') ? '&' : '?') + query;
  }
  return fullUrl;
}

export function normalizeExternalListData(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    const rec = raw as Record<string, unknown>;
    if (Array.isArray(rec.items)) return rec.items;
    if (Array.isArray(rec.data)) return rec.data;
  }
  if (raw !== null && raw !== undefined && raw !== '') return [raw];
  return [];
}

export async function invokeLiveHttpProxy(
  payload: PrototypeHttpProxyRequest,
  httpProxyExecutor?: PrototypeHttpProxyExecutor,
): Promise<PrototypeHttpProxyResponse> {
  if (httpProxyExecutor) {
    return httpProxyExecutor(payload);
  }
  if (typeof globalThis.fetch !== 'function') {
    return {
      status: 0,
      ok: false,
      data: null,
      error: 'Fetch API is unavailable in this environment for live HTTP requests.',
    };
  }
  try {
    const response = await globalThis.fetch('/api/logic/http-proxy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await response.text();
    try {
      const parsed = JSON.parse(text) as PrototypeHttpProxyResponse;
      return {
        status: typeof parsed.status === 'number' ? parsed.status : response.status,
        ok: Boolean(parsed.ok),
        contentType: parsed.contentType ?? response.headers.get('content-type') ?? 'application/json',
        data: parsed.data ?? null,
        durationMs: parsed.durationMs,
        error: parsed.error,
      };
    } catch {
      return {
        status: response.status,
        ok: false,
        contentType: response.headers.get('content-type') ?? 'text/plain',
        data: text,
        error: `Proxy returned non-JSON HTTP ${response.status}.`,
      };
    }
  } catch (err) {
    return {
      status: 0,
      ok: false,
      data: null,
      error: err instanceof Error ? err.message : 'Network request failed.',
    };
  }
}
