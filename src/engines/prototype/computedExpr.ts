/**
 * Folio Node Logic — Zero-`eval` Safe Computed Variable Expression Evaluator.
 *
 * Pure TypeScript recursive-descent parser and evaluator shared across:
 * 1. Headless Prototype Runtime (`runtime.ts`)
 * 2. Live Preview Micro-Runtime (`codegen.ts` -> emitted JS helper)
 * 3. Exported React TSX (`codegen.ts` -> emitted strict-TS helper)
 *
 * Strictly zero `eval()`, zero `new Function()`, prototype-pollution safe,
 * and bounded in length, token count, and AST depth.
 */

import type { LogicVariableValue } from '../../core/document/types';

export const MAX_COMPUTED_EXPR_LENGTH = 512;
const MAX_COMPUTED_EXPR_TOKENS = 256;
const MAX_COMPUTED_EXPR_DEPTH = 32;

const FORBIDDEN_IDENTIFIERS = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'window',
  'document',
  'globalThis',
  'process',
  'eval',
  'Function',
]);

type TokenKind = 'num' | 'str' | 'ident' | 'op' | 'punct' | 'eof';

interface ExprToken {
  readonly kind: TokenKind;
  readonly value: string;
}

function tokenizeExpression(expr: string): { ok: true; tokens: ExprToken[] } | { ok: false; error: string } {
  if (expr.length > MAX_COMPUTED_EXPR_LENGTH) {
    return { ok: false, error: `Expression exceeds maximum length (${MAX_COMPUTED_EXPR_LENGTH} chars).` };
  }
  const tokens: ExprToken[] = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr.charAt(i);
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (tokens.length >= MAX_COMPUTED_EXPR_TOKENS) {
      return { ok: false, error: 'Expression is too complex (token limit exceeded).' };
    }
    // Number literal
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(expr.charAt(i + 1)))) {
      let j = i;
      let seenDot = false;
      while (j < expr.length) {
        const c = expr.charAt(j);
        if (c === '.') {
          if (seenDot) break;
          seenDot = true;
          j += 1;
        } else if (/[0-9]/.test(c)) {
          j += 1;
        } else {
          break;
        }
      }
      tokens.push({ kind: 'num', value: expr.slice(i, j) });
      i = j;
      continue;
    }
    // String literal ('...' or "...")
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      let out = '';
      let closed = false;
      while (j < expr.length) {
        const c = expr.charAt(j);
        if (c === '\\' && j + 1 < expr.length) {
          const nx = expr.charAt(j + 1);
          out += nx === 'n' ? '\n' : nx === 't' ? '\t' : nx;
          j += 2;
        } else if (c === quote) {
          closed = true;
          j += 1;
          break;
        } else {
          out += c;
          j += 1;
        }
      }
      if (!closed) {
        return { ok: false, error: 'Unterminated string literal in expression.' };
      }
      tokens.push({ kind: 'str', value: out });
      i = j;
      continue;
    }
    // Identifier
    if (/[a-zA-Z_$]/.test(ch)) {
      let j = i + 1;
      while (j < expr.length && /[a-zA-Z0-9_$-]/.test(expr.charAt(j))) {
        // Stop before '-' unless surrounded by identifier chars in a variable id? Avoid ambiguity with minus operator!
        if (expr.charAt(j) === '-') break;
        j += 1;
      }
      const ident = expr.slice(i, j);
      if (FORBIDDEN_IDENTIFIERS.has(ident)) {
        return { ok: false, error: `Identifier "${ident}" is not allowed in computed expressions.` };
      }
      tokens.push({ kind: 'ident', value: ident });
      i = j;
      continue;
    }
    // Two-character operators
    const two = expr.slice(i, i + 2);
    if (two === '==' || two === '!=' || two === '<=' || two === '>=' || two === '&&' || two === '||') {
      tokens.push({ kind: 'op', value: two });
      i += 2;
      continue;
    }
    // Single-character operators
    if ('+-*/%<>!?:'.includes(ch)) {
      tokens.push({ kind: 'op', value: ch });
      i += 1;
      continue;
    }
    // Punctuation
    if ('(),'.includes(ch)) {
      tokens.push({ kind: 'punct', value: ch });
      i += 1;
      continue;
    }
    return { ok: false, error: `Unexpected character "${ch}" in computed expression.` };
  }
  tokens.push({ kind: 'eof', value: '' });
  return { ok: true, tokens };
}

function callSafeBuiltin(name: string, args: unknown[]): unknown {
  const num = (v: unknown, fb = 0): number => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  };
  switch (name.toLowerCase()) {
    case 'min':
      return args.length === 0 ? 0 : Math.min(...args.map((a) => num(a, 0)));
    case 'max':
      return args.length === 0 ? 0 : Math.max(...args.map((a) => num(a, 0)));
    case 'round':
      return Math.round(num(args[0], 0));
    case 'floor':
      return Math.floor(num(args[0], 0));
    case 'ceil':
      return Math.ceil(num(args[0], 0));
    case 'abs':
      return Math.abs(num(args[0], 0));
    case 'clamp': {
      const v = num(args[0], 0);
      const lo = num(args[1], 0);
      const hi = num(args[2], 100);
      return Math.max(lo, Math.min(hi, v));
    }
    case 'len': {
      const target = args[0];
      if (typeof target === 'string' || Array.isArray(target)) return target.length;
      if (target && typeof target === 'object') return Object.keys(target as Record<string, unknown>).length;
      return 0;
    }
    case 'lower':
      return String(args[0] ?? '').toLowerCase();
    case 'upper':
      return String(args[0] ?? '').toUpperCase();
    case 'trim':
      return String(args[0] ?? '').trim();
    case 'num':
      return num(args[0], 0);
    case 'str':
      return args[0] === null || args[0] === undefined
        ? ''
        : typeof args[0] === 'object'
          ? JSON.stringify(args[0])
          : String(args[0]);
    case 'bool':
      return Boolean(args[0]);
    default:
      return 0;
  }
}

const ALLOWED_BUILTINS = new Set([
  'min',
  'max',
  'round',
  'floor',
  'ceil',
  'abs',
  'clamp',
  'len',
  'lower',
  'upper',
  'trim',
  'num',
  'str',
  'bool',
]);

type NameToIdLookup = ReadonlyMap<string, string> | Readonly<Record<string, string>>;

function lookupNameToId(
  key: string,
  map: NameToIdLookup | undefined,
): string | undefined {
  if (!map) return undefined;
  if (map instanceof Map) {
    return map.get(key) ?? map.get(key.toLowerCase());
  }
  const rec = map as Readonly<Record<string, string>>;
  if (Object.prototype.hasOwnProperty.call(rec, key)) return rec[key];
  const lower = key.toLowerCase();
  if (Object.prototype.hasOwnProperty.call(rec, lower)) return rec[lower];
  return undefined;
}

function resolveVariableIdForKey(
  rawKey: string,
  hasVarId: (id: string) => boolean,
  variableNameToId: NameToIdLookup,
  scopedNameToId?: NameToIdLookup,
): string | undefined {
  const scopedMapped = lookupNameToId(rawKey, scopedNameToId);
  if (scopedMapped && hasVarId(scopedMapped)) {
    return scopedMapped;
  }
  if (hasVarId(rawKey)) {
    return rawKey;
  }
  const mappedId = lookupNameToId(rawKey, variableNameToId);
  if (mappedId && hasVarId(mappedId)) {
    return mappedId;
  }
  return undefined;
}

function resolveVarByIdent(
  ident: string,
  variables: Readonly<Record<string, LogicVariableValue>>,
  variableNameToId: NameToIdLookup,
  scopedNameToId?: NameToIdLookup,
): unknown {
  const resolvedId = resolveVariableIdForKey(
    ident,
    (id) => Object.prototype.hasOwnProperty.call(variables, id),
    variableNameToId,
    scopedNameToId,
  );
  return resolvedId !== undefined ? variables[resolvedId] : 0;
}

function interpolateTemplateOnly(
  expr: string,
  variables: Readonly<Record<string, LogicVariableValue>>,
  variableNameToId: NameToIdLookup,
  scopedNameToId?: NameToIdLookup,
): string {
  return expr.replace(/\{\{\s*([a-zA-Z0-9_.:-]+)\s*\}\}/g, (_match, rawKey: string) => {
    const resolvedId = resolveVariableIdForKey(
      rawKey,
      (id) => Object.prototype.hasOwnProperty.call(variables, id),
      variableNameToId,
      scopedNameToId,
    );
    if (resolvedId !== undefined) {
      const v = variables[resolvedId];
      return typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
    }
    return '';
  });
}

function runParser(
  tokens: readonly ExprToken[],
  evaluate: boolean,
  variables: Readonly<Record<string, LogicVariableValue>>,
  variableNameToId: NameToIdLookup,
  scopedNameToId?: NameToIdLookup,
  onIdentRef?: (ident: string) => void,
): { ok: true; value: unknown } | { ok: false; error: string } {
  let pos = 0;
  let depth = 0;

  const peek = (): ExprToken => tokens[pos] ?? { kind: 'eof', value: '' };
  const consume = (): ExprToken => {
    const tok = peek();
    pos += 1;
    return tok;
  };

  const enter = () => {
    depth += 1;
    if (depth > MAX_COMPUTED_EXPR_DEPTH) {
      throw new Error('Expression nesting depth exceeded.');
    }
  };
  const leave = () => {
    depth -= 1;
  };

  const parseTernary = (): unknown => {
    enter();
    try {
      const cond = parseOr();
      if (peek().kind === 'op' && peek().value === '?') {
        consume();
        const whenTrue = parseTernary();
        if (peek().kind !== 'op' || peek().value !== ':') {
          throw new Error('Expected ":" in ternary expression.');
        }
        consume();
        const whenFalse = parseTernary();
        return evaluate ? (Boolean(cond) ? whenTrue : whenFalse) : null;
      }
      return cond;
    } finally {
      leave();
    }
  };

  const parseOr = (): unknown => {
    let left = parseAnd();
    while (peek().kind === 'op' && peek().value === '||') {
      consume();
      const right = parseAnd();
      if (evaluate) left = Boolean(left) ? left : right;
    }
    return left;
  };

  const parseAnd = (): unknown => {
    let left = parseEquality();
    while (peek().kind === 'op' && peek().value === '&&') {
      consume();
      const right = parseEquality();
      if (evaluate) left = Boolean(left) ? right : left;
    }
    return left;
  };

  const parseEquality = (): unknown => {
    let left = parseRelational();
    while (peek().kind === 'op' && (peek().value === '==' || peek().value === '!=')) {
      const op = consume().value;
      const right = parseRelational();
      if (evaluate) {
        left = op === '==' ? left === right : left !== right;
      }
    }
    return left;
  };

  const parseRelational = (): unknown => {
    let left = parseAdditive();
    while (
      peek().kind === 'op'
      && (peek().value === '<' || peek().value === '<=' || peek().value === '>' || peek().value === '>=')
    ) {
      const op = consume().value;
      const right = parseAdditive();
      if (evaluate) {
        const l = Number(left);
        const r = Number(right);
        if (!Number.isFinite(l) || !Number.isFinite(r)) {
          left = false;
        } else if (op === '<') {
          left = l < r;
        } else if (op === '<=') {
          left = l <= r;
        } else if (op === '>') {
          left = l > r;
        } else {
          left = l >= r;
        }
      }
    }
    return left;
  };

  const parseAdditive = (): unknown => {
    let left = parseMultiplicative();
    while (peek().kind === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = consume().value;
      const right = parseMultiplicative();
      if (evaluate) {
        if (op === '+' && (typeof left === 'string' || typeof right === 'string')) {
          left = `${left == null ? '' : String(left)}${right == null ? '' : String(right)}`;
        } else {
          const l = Number(left);
          const r = Number(right);
          const sl = Number.isFinite(l) ? l : 0;
          const sr = Number.isFinite(r) ? r : 0;
          left = op === '+' ? sl + sr : sl - sr;
        }
      }
    }
    return left;
  };

  const parseMultiplicative = (): unknown => {
    let left = parseUnary();
    while (peek().kind === 'op' && (peek().value === '*' || peek().value === '/' || peek().value === '%')) {
      const op = consume().value;
      const right = parseUnary();
      if (evaluate) {
        const l = Number(left);
        const r = Number(right);
        const sl = Number.isFinite(l) ? l : 0;
        const sr = Number.isFinite(r) ? r : 0;
        if (op === '*') left = sl * sr;
        else if (op === '/') left = sr === 0 ? 0 : sl / sr;
        else left = sr === 0 ? 0 : sl % sr;
      }
    }
    return left;
  };

  const parseUnary = (): unknown => {
    if (peek().kind === 'op' && (peek().value === '-' || peek().value === '+' || peek().value === '!')) {
      const op = consume().value;
      const operand = parseUnary();
      if (!evaluate) return null;
      if (op === '!') return !Boolean(operand);
      const n = Number(operand);
      const safe = Number.isFinite(n) ? n : 0;
      return op === '-' ? -safe : safe;
    }
    return parsePrimary();
  };

  const parsePrimary = (): unknown => {
    const tok = peek();
    if (tok.kind === 'num') {
      consume();
      const parsed = Number(tok.value);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    if (tok.kind === 'str') {
      consume();
      return tok.value;
    }
    if (tok.kind === 'ident') {
      consume();
      if (tok.value === 'true') return true;
      if (tok.value === 'false') return false;
      if (tok.value === 'null') return null;
      if (peek().kind === 'punct' && peek().value === '(') {
        if (!ALLOWED_BUILTINS.has(tok.value.toLowerCase())) {
          throw new Error(`Unsupported function "${tok.value}" in computed expression.`);
        }
        consume(); // '('
        const args: unknown[] = [];
        if (!(peek().kind === 'punct' && peek().value === ')')) {
          args.push(parseTernary());
          while (peek().kind === 'punct' && peek().value === ',') {
            consume();
            args.push(parseTernary());
          }
        }
        if (peek().kind !== 'punct' || peek().value !== ')') {
          throw new Error(`Expected ")" after arguments to "${tok.value}".`);
        }
        consume();
        return evaluate ? callSafeBuiltin(tok.value, args) : null;
      }
      onIdentRef?.(tok.value);
      return evaluate ? resolveVarByIdent(tok.value, variables, variableNameToId, scopedNameToId) : null;
    }
    if (tok.kind === 'punct' && tok.value === '(') {
      consume();
      const inner = parseTernary();
      if (peek().kind !== 'punct' || peek().value !== ')') {
        throw new Error('Missing closing ")".');
      }
      consume();
      return inner;
    }
    throw new Error(`Unexpected token "${tok.value || 'end of expression'}".`);
  };

  try {
    const value = parseTernary();
    if (peek().kind !== 'eof') {
      return { ok: false, error: `Unexpected trailing token "${peek().value}".` };
    }
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Invalid computed expression.' };
  }
}

export function validateComputedExpression(expr: string): { valid: boolean; error?: string } {
  const trimmed = expr.trim();
  if (!trimmed) {
    return { valid: false, error: 'Computed expression is empty.' };
  }
  if (trimmed.length > MAX_COMPUTED_EXPR_LENGTH) {
    return { valid: false, error: `Computed expression exceeds ${MAX_COMPUTED_EXPR_LENGTH} characters.` };
  }
  if (trimmed.includes('{{')) {
    return { valid: true };
  }
  const tokenized = tokenizeExpression(trimmed);
  if (!tokenized.ok) {
    return { valid: false, error: tokenized.error };
  }
  const parsed = runParser(tokenized.tokens, false, {}, {});
  if (!parsed.ok) {
    return { valid: false, error: parsed.error };
  }
  return { valid: true };
}

export function evaluateComputedExpression(
  expr: string,
  variables: Readonly<Record<string, LogicVariableValue>>,
  variableNameToId: NameToIdLookup,
  scopedNameToId?: NameToIdLookup,
): { ok: true; value: unknown } | { ok: false; error: string } {
  const trimmed = expr.trim();
  if (!trimmed) {
    return { ok: false, error: 'Computed expression is empty.' };
  }
  if (trimmed.includes('{{')) {
    return { ok: true, value: interpolateTemplateOnly(trimmed, variables, variableNameToId, scopedNameToId) };
  }
  const tokenized = tokenizeExpression(trimmed);
  if (!tokenized.ok) {
    return { ok: false, error: tokenized.error };
  }
  return runParser(tokenized.tokens, true, variables, variableNameToId, scopedNameToId);
}

/**
 * Extracts resolved variable ID dependencies from a computed expression using
 * FOLIO's exact template and recursive-descent parser rules (ignoring string
 * literals, boolean/null literals, and built-in function call names).
 */
export function extractComputedExpressionDependencies(
  expr: string,
  declaredVariableIds: ReadonlySet<string>,
  variableNameToId: NameToIdLookup,
  scopedNameToId?: NameToIdLookup,
): { readonly ok: true; readonly dependencies: readonly string[] } | { readonly ok: false; readonly error: string; readonly dependencies: readonly string[] } {
  const trimmed = expr.trim();
  if (!trimmed) {
    return { ok: false, error: 'Computed expression is empty.', dependencies: [] };
  }
  if (trimmed.length > MAX_COMPUTED_EXPR_LENGTH) {
    return {
      ok: false,
      error: `Computed expression exceeds ${MAX_COMPUTED_EXPR_LENGTH} characters.`,
      dependencies: [],
    };
  }

  const deps: string[] = [];
  const seen = new Set<string>();
  const recordKey = (rawKey: string) => {
    const resolvedId = resolveVariableIdForKey(
      rawKey,
      (id) => declaredVariableIds.has(id),
      variableNameToId,
      scopedNameToId,
    );
    if (resolvedId && !seen.has(resolvedId)) {
      seen.add(resolvedId);
      deps.push(resolvedId);
    }
  };

  if (trimmed.includes('{{')) {
    const re = /\{\{\s*([a-zA-Z0-9_.:-]+)\s*\}\}/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(trimmed)) !== null) {
      recordKey(match[1]);
    }
    return { ok: true, dependencies: deps };
  }

  const tokenized = tokenizeExpression(trimmed);
  if (!tokenized.ok) {
    return { ok: false, error: tokenized.error, dependencies: [] };
  }
  const parsed = runParser(tokenized.tokens, false, {}, variableNameToId, scopedNameToId, recordKey);
  if (!parsed.ok) {
    return { ok: false, error: parsed.error, dependencies: [] };
  }
  return { ok: true, dependencies: deps };
}

export interface ComputedVariablePlanInputItem {
  readonly id: string;
  readonly name: string;
  readonly computed?: boolean;
  readonly computedExpression?: string;
  /** Optional component instance scope ID owning this variable. */
  readonly scopeKey?: string;
}

export interface ComputedVariablePlanDiagnostic {
  readonly severity: 'error' | 'warning';
  readonly code:
    | 'COMPUTED_VARIABLE_CYCLE'
    | 'COMPUTED_VARIABLE_BLOCKED_BY_CYCLE'
    | 'COMPUTED_VARIABLE_BLOCKED_BY_INVALID_DEPENDENCY';
  readonly message: string;
  readonly variableIds: readonly string[];
}

export interface ComputedVariablePlan {
  /** Safe, deterministic evaluation order for all valid, non-cyclic, non-blocked computed variables. */
  readonly evaluationOrder: readonly string[];
  /** Groups of computed variable IDs forming true cycles (self-loop or SCC size >= 2). */
  readonly cycleGroups: readonly (readonly string[])[];
  /** Flat list of all variable IDs participating in a cycle. */
  readonly cycleIds: readonly string[];
  /** Non-cyclic computed variables transitively blocked by one or more cyclic variables. */
  readonly blockedIds: readonly string[];
  /** For each cycle-blocked variable ID, the cyclic variable IDs that block it. */
  readonly blockedByById: Readonly<Record<string, readonly string[]>>;
  /** Non-cyclic, syntactically valid computed variables transitively blocked by one or more invalid computed variables. */
  readonly blockedByInvalidIds: readonly string[];
  /** For each invalid-blocked variable ID, the invalid computed variable IDs that block it. */
  readonly blockedByInvalidById: Readonly<Record<string, readonly string[]>>;
  /** All resolved variable ID dependencies (base + computed) per computed variable ID. */
  readonly dependenciesById: Readonly<Record<string, readonly string[]>>;
  /** Resolved computed-only variable ID dependencies per computed variable ID. */
  readonly computedDependenciesById: Readonly<Record<string, readonly string[]>>;
  /** Computed variables whose expressions failed syntax validation. */
  readonly invalidIds: readonly string[];
  /** Informative cycle and downstream-blocked diagnostics naming involved variables. */
  readonly diagnostics: readonly ComputedVariablePlanDiagnostic[];
}

export interface PlanComputedVariablesOptions {
  /** Global variable name/lowercase -> ID map (auto-built from `variables` when omitted). */
  readonly variableNameToId?: NameToIdLookup;
  /** Optional per-scope (component instance) name/origId -> scopedId map. */
  readonly scopedNameToIdByScope?: ReadonlyMap<string, NameToIdLookup> | Readonly<Record<string, NameToIdLookup>>;
}

function getScopeLookup(
  scopeKey: string | undefined,
  map: PlanComputedVariablesOptions['scopedNameToIdByScope'],
): NameToIdLookup | undefined {
  if (!scopeKey || !map) return undefined;
  if (map instanceof Map) return map.get(scopeKey);
  const rec = map as Readonly<Record<string, NameToIdLookup>>;
  return Object.prototype.hasOwnProperty.call(rec, scopeKey) ? rec[scopeKey] : undefined;
}

class OrderIndexMinHeap {
  private readonly items: number[] = [];

  get size(): number {
    return this.items.length;
  }

  push(val: number): void {
    const arr = this.items;
    arr.push(val);
    let idx = arr.length - 1;
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (arr[parent] <= arr[idx]) break;
      const tmp = arr[parent];
      arr[parent] = arr[idx];
      arr[idx] = tmp;
      idx = parent;
    }
  }

  pop(): number | undefined {
    const arr = this.items;
    if (arr.length === 0) return undefined;
    const min = arr[0];
    const last = arr.pop()!;
    if (arr.length > 0) {
      arr[0] = last;
      let idx = 0;
      const len = arr.length;
      while (true) {
        const left = idx * 2 + 1;
        const right = left + 1;
        let smallest = idx;
        if (left < len && arr[left] < arr[smallest]) smallest = left;
        if (right < len && arr[right] < arr[smallest]) smallest = right;
        if (smallest === idx) break;
        const tmp = arr[idx];
        arr[idx] = arr[smallest];
        arr[smallest] = tmp;
        idx = smallest;
      }
    }
    return min;
  }
}

/**
 * Canonical pure-TypeScript Computed Variable Dependency Planner shared across
 * Validator, Headless Prototype Runtime, Live Preview, and React TSX Codegen.
 *
 * Uses iterative Tarjan's SCC (no call-stack recursion), iterative BFS downstream
 * blockage propagation, and a deterministic Kahn topological sort backed by a
 * declaration-order min-heap. Complexity is O((V + E) log V) with zero fixed pass cap.
 */
export function planComputedVariables(
  variables: readonly ComputedVariablePlanInputItem[],
  options: PlanComputedVariablesOptions = {},
): ComputedVariablePlan {
  const declaredIds = new Set<string>();
  const varNameById = new Map<string, string>();
  const computedItems: ComputedVariablePlanInputItem[] = [];
  const computedIdSet = new Set<string>();
  const autoNameToId = new Map<string, string>();

  for (const v of variables) {
    declaredIds.add(v.id);
    varNameById.set(v.id, v.name);
    if (!v.scopeKey) {
      autoNameToId.set(v.name, v.id);
      autoNameToId.set(v.name.toLowerCase(), v.id);
    }
    if (v.computed) {
      if (!computedIdSet.has(v.id)) {
        computedIdSet.add(v.id);
        computedItems.push(v);
      }
    }
  }

  if (computedItems.length === 0) {
    return {
      evaluationOrder: [],
      cycleGroups: [],
      cycleIds: [],
      blockedIds: [],
      blockedByById: {},
      blockedByInvalidIds: [],
      blockedByInvalidById: {},
      dependenciesById: {},
      computedDependenciesById: {},
      invalidIds: [],
      diagnostics: [],
    };
  }

  const globalNameToId = options.variableNameToId ?? autoNameToId;
  const orderIndex = new Map<string, number>();
  const idByOrderIndex: string[] = [];
  for (let i = 0; i < computedItems.length; i += 1) {
    orderIndex.set(computedItems[i].id, i);
    idByOrderIndex.push(computedItems[i].id);
  }

  const dependenciesById: Record<string, readonly string[]> = {};
  const computedDependenciesById: Record<string, readonly string[]> = {};
  const reverseAdj = new Map<string, string[]>(); // dep -> dependents
  const invalidIds: string[] = [];

  for (const item of computedItems) {
    reverseAdj.set(item.id, []);
  }

  for (const item of computedItems) {
    const scopeLookup = getScopeLookup(item.scopeKey, options.scopedNameToIdByScope);
    const extracted = extractComputedExpressionDependencies(
      item.computedExpression ?? '',
      declaredIds,
      globalNameToId,
      scopeLookup,
    );
    if (!extracted.ok) {
      invalidIds.push(item.id);
      dependenciesById[item.id] = [];
      computedDependenciesById[item.id] = [];
      continue;
    }
    dependenciesById[item.id] = extracted.dependencies;
    const compDeps = extracted.dependencies.filter((depId) => computedIdSet.has(depId));
    computedDependenciesById[item.id] = compDeps;
    for (const depId of compDeps) {
      reverseAdj.get(depId)!.push(item.id);
    }
  }

  // 1. Iterative Tarjan's SCC over computed variables (directed edge: var -> computed dependency)
  const indexMap = new Map<string, number>();
  const lowlinkMap = new Map<string, number>();
  const onStack = new Set<string>();
  const tarjanStack: string[] = [];
  const sccs: string[][] = [];
  let nextTarjanIndex = 0;

  interface Frame {
    readonly id: string;
    edgeIdx: number;
  }

  for (const startItem of computedItems) {
    if (indexMap.has(startItem.id)) continue;
    const callStack: Frame[] = [{ id: startItem.id, edgeIdx: 0 }];
    indexMap.set(startItem.id, nextTarjanIndex);
    lowlinkMap.set(startItem.id, nextTarjanIndex);
    nextTarjanIndex += 1;
    tarjanStack.push(startItem.id);
    onStack.add(startItem.id);

    while (callStack.length > 0) {
      const top = callStack[callStack.length - 1];
      const deps = computedDependenciesById[top.id] ?? [];
      if (top.edgeIdx < deps.length) {
        const depId = deps[top.edgeIdx];
        top.edgeIdx += 1;
        if (!indexMap.has(depId)) {
          indexMap.set(depId, nextTarjanIndex);
          lowlinkMap.set(depId, nextTarjanIndex);
          nextTarjanIndex += 1;
          tarjanStack.push(depId);
          onStack.add(depId);
          callStack.push({ id: depId, edgeIdx: 0 });
        } else if (onStack.has(depId)) {
          const curLow = lowlinkMap.get(top.id)!;
          const depIdx = indexMap.get(depId)!;
          if (depIdx < curLow) {
            lowlinkMap.set(top.id, depIdx);
          }
        }
      } else {
        callStack.pop();
        const topLow = lowlinkMap.get(top.id)!;
        const topIdx = indexMap.get(top.id)!;
        if (callStack.length > 0) {
          const parentId = callStack[callStack.length - 1].id;
          const parentLow = lowlinkMap.get(parentId)!;
          if (topLow < parentLow) {
            lowlinkMap.set(parentId, topLow);
          }
        }
        if (topLow === topIdx) {
          const component: string[] = [];
          while (tarjanStack.length > 0) {
            const member = tarjanStack.pop()!;
            onStack.delete(member);
            component.push(member);
            if (member === top.id) break;
          }
          sccs.push(component);
        }
      }
    }
  }

  // Identify true cycles (SCC size > 1 or self-loop) deterministically
  const cycleSet = new Set<string>();
  const cycleGroups: string[][] = [];
  for (const scc of sccs) {
    const isSelfLoop =
      scc.length === 1 && (computedDependenciesById[scc[0]] ?? []).includes(scc[0]);
    if (scc.length > 1 || isSelfLoop) {
      const sortedGroup = [...scc].sort((a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0));
      cycleGroups.push(sortedGroup);
      for (const id of sortedGroup) {
        cycleSet.add(id);
      }
    }
  }
  cycleGroups.sort((a, b) => (orderIndex.get(a[0]) ?? 0) - (orderIndex.get(b[0]) ?? 0));
  const cycleIds = computedItems.map((i) => i.id).filter((id) => cycleSet.has(id));

  // 2. Iterative BFS forward along reverse edges (dep -> dependent) to mark blocked downstream variables
  const blockedBySets = new Map<string, Set<string>>();
  const bfsQueue: string[] = [];
  for (const cid of cycleIds) {
    bfsQueue.push(cid);
  }
  let bfsHead = 0;
  while (bfsHead < bfsQueue.length) {
    const cur = bfsQueue[bfsHead];
    bfsHead += 1;
    const sources: readonly string[] = cycleSet.has(cur)
      ? [cur]
      : Array.from(blockedBySets.get(cur) ?? []);
    for (const dependentId of reverseAdj.get(cur) ?? []) {
      if (cycleSet.has(dependentId)) continue;
      let blockerSet = blockedBySets.get(dependentId);
      const isNew = !blockerSet;
      if (!blockerSet) {
        blockerSet = new Set<string>();
        blockedBySets.set(dependentId, blockerSet);
      }
      let addedAny = false;
      for (const src of sources) {
        if (!blockerSet.has(src)) {
          blockerSet.add(src);
          addedAny = true;
        }
      }
      if (isNew || addedAny) {
        bfsQueue.push(dependentId);
      }
    }
  }

  const blockedIds = computedItems.map((i) => i.id).filter((id) => blockedBySets.has(id));
  const blockedByById: Record<string, readonly string[]> = {};
  for (const bid of blockedIds) {
    blockedByById[bid] = Array.from(blockedBySets.get(bid)!).sort(
      (a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0),
    );
  }

  // 2b. Iterative BFS forward from invalidIds along reverse edges (dep -> dependent)
  //     to block all computed variables directly or transitively depending on invalid expressions.
  const invalidSet = new Set<string>(invalidIds);
  const blockedByInvalidSets = new Map<string, Set<string>>();
  const invalidBfsQueue: string[] = [...invalidIds];
  let invalidBfsHead = 0;
  while (invalidBfsHead < invalidBfsQueue.length) {
    const cur = invalidBfsQueue[invalidBfsHead];
    invalidBfsHead += 1;
    const sources: readonly string[] = invalidSet.has(cur)
      ? [cur]
      : Array.from(blockedByInvalidSets.get(cur) ?? []);
    for (const dependentId of reverseAdj.get(cur) ?? []) {
      if (invalidSet.has(dependentId) || cycleSet.has(dependentId)) continue;
      let blockerSet = blockedByInvalidSets.get(dependentId);
      const isNew = !blockerSet;
      if (!blockerSet) {
        blockerSet = new Set<string>();
        blockedByInvalidSets.set(dependentId, blockerSet);
      }
      let addedAny = false;
      for (const src of sources) {
        if (!blockerSet.has(src)) {
          blockerSet.add(src);
          addedAny = true;
        }
      }
      if (isNew || addedAny) {
        invalidBfsQueue.push(dependentId);
      }
    }
  }

  const blockedByInvalidIds = computedItems
    .map((i) => i.id)
    .filter((id) => blockedByInvalidSets.has(id));
  const blockedByInvalidById: Record<string, readonly string[]> = {};
  for (const bid of blockedByInvalidIds) {
    blockedByInvalidById[bid] = Array.from(blockedByInvalidSets.get(bid)!).sort(
      (a, b) => (orderIndex.get(a) ?? 0) - (orderIndex.get(b) ?? 0),
    );
  }

  // 3. Deterministic Kahn topological sort on remaining valid DAG (dependencies evaluated first)
  const inDegree = new Map<string, number>();
  const readyHeap = new OrderIndexMinHeap();
  for (const item of computedItems) {
    if (
      cycleSet.has(item.id) ||
      blockedBySets.has(item.id) ||
      invalidSet.has(item.id) ||
      blockedByInvalidSets.has(item.id)
    ) {
      continue;
    }
    const deps = computedDependenciesById[item.id] ?? [];
    inDegree.set(item.id, deps.length);
    if (deps.length === 0) {
      readyHeap.push(orderIndex.get(item.id)!);
    }
  }

  const evaluationOrder: string[] = [];
  while (readyHeap.size > 0) {
    const idx = readyHeap.pop()!;
    const currentId = idByOrderIndex[idx];
    evaluationOrder.push(currentId);
    for (const dependentId of reverseAdj.get(currentId) ?? []) {
      const deg = inDegree.get(dependentId);
      if (deg === undefined) continue;
      const nextDeg = deg - 1;
      inDegree.set(dependentId, nextDeg);
      if (nextDeg === 0) {
        readyHeap.push(orderIndex.get(dependentId)!);
      }
    }
  }

  // 4. Build clear, human-readable diagnostics
  const formatVarLabel = (id: string): string => {
    const name = varNameById.get(id);
    return name && name !== id ? `"${name}" (${id})` : `"${id}"`;
  };

  const diagnostics: ComputedVariablePlanDiagnostic[] = [];
  for (const group of cycleGroups) {
    if (group.length === 1) {
      const label = formatVarLabel(group[0]);
      diagnostics.push({
        severity: 'error',
        code: 'COMPUTED_VARIABLE_CYCLE',
        variableIds: group,
        message: `Circular dependency detected in computed variable ${label}: self-referencing expression cannot be evaluated.`,
      });
    } else {
      const chainLabels = [...group, group[0]].map(formatVarLabel).join(' -> ');
      diagnostics.push({
        severity: 'error',
        code: 'COMPUTED_VARIABLE_CYCLE',
        variableIds: group,
        message: `Circular dependency detected across computed variables: ${chainLabels}.`,
      });
    }
  }
  for (const bid of blockedIds) {
    const blockers = (blockedByById[bid] ?? []).map(formatVarLabel).join(', ');
    diagnostics.push({
      severity: 'warning',
      code: 'COMPUTED_VARIABLE_BLOCKED_BY_CYCLE',
      variableIds: [bid],
      message: `Computed variable ${formatVarLabel(bid)} cannot be evaluated because it depends on cyclic variable(s): ${blockers}.`,
    });
  }
  for (const bid of blockedByInvalidIds) {
    const blockers = (blockedByInvalidById[bid] ?? []).map(formatVarLabel).join(', ');
    diagnostics.push({
      severity: 'warning',
      code: 'COMPUTED_VARIABLE_BLOCKED_BY_INVALID_DEPENDENCY',
      variableIds: [bid],
      message: `Computed variable ${formatVarLabel(bid)} cannot be evaluated because it depends on invalid computed variable(s): ${blockers}.`,
    });
  }

  return {
    evaluationOrder,
    cycleGroups,
    cycleIds,
    blockedIds,
    blockedByById,
    blockedByInvalidIds,
    blockedByInvalidById,
    dependenciesById,
    computedDependenciesById,
    invalidIds,
    diagnostics,
  };
}

/**
 * Emits the exact same zero-`eval` computed expression evaluator for both
 * Live Preview JS (`mode: 'js'`) and Exported React TSX (`mode: 'ts'`).
 */
export function emitComputedExprEvaluatorLines(mode: 'js' | 'ts', indent: string): string[] {
  const isTs = mode === 'ts';
  const c = isTs ? 'const' : 'var';
  const l = isTs ? 'let' : 'var';
  const fnHdr = isTs
    ? `${indent}const evalComputedExpr = (expr: string, vars: Record<string, string | number | boolean | unknown[] | Record<string, unknown>>, nameToId: Record<string, string>, scopedNameToId?: Record<string, string>): { ok: boolean; value: unknown } => {`
    : `${indent}function evalComputedExpr(expr, vars, nameToId, scopedNameToId) {`;
  const fnEnd = isTs ? `${indent}};` : `${indent}}`;
  const tokArrType = isTs ? ': Array<{ k: string; v: string }>' : '';
  const unkType = isTs ? ': unknown' : '';
  const numType = isTs ? ': number' : '';
  const strType = isTs ? ': string' : '';

  return [
    fnHdr,
    `${indent}  ${c} trimmed = String(expr || "").trim();`,
    `${indent}  if (!trimmed || trimmed.length > ${MAX_COMPUTED_EXPR_LENGTH}) return { ok: false, value: null };`,
    `${indent}  if (trimmed.indexOf("{{") !== -1) {`,
    `${indent}    ${c} out = trimmed.replace(/\\{\\{\\s*([a-zA-Z0-9_.:-]+)\\s*\\}\\}/g, function (_${isTs ? ': string' : ''}, rawKey${strType}) {`,
    `${indent}      ${c} sm = scopedNameToId && (scopedNameToId[rawKey] || scopedNameToId[rawKey.toLowerCase()]);`,
    `${indent}      if (sm && Object.prototype.hasOwnProperty.call(vars, sm)) { ${c} vs = vars[sm]; return typeof vs === "object" && vs !== null ? JSON.stringify(vs) : String(vs); }`,
    `${indent}      if (Object.prototype.hasOwnProperty.call(vars, rawKey)) { ${c} v = vars[rawKey]; return typeof v === "object" && v !== null ? JSON.stringify(v) : String(v); }`,
    `${indent}      ${c} mid = nameToId[rawKey] || nameToId[rawKey.toLowerCase()];`,
    `${indent}      if (mid && Object.prototype.hasOwnProperty.call(vars, mid)) { ${c} v2 = vars[mid]; return typeof v2 === "object" && v2 !== null ? JSON.stringify(v2) : String(v2); }`,
    `${indent}      return "";`,
    `${indent}    });`,
    `${indent}    return { ok: true, value: out };`,
    `${indent}  }`,
    `${indent}  ${c} FORBID${isTs ? ': Record<string, number>' : ''} = { __proto__: 1, constructor: 1, prototype: 1, window: 1, document: 1, globalThis: 1, process: 1, eval: 1, Function: 1 };`,
    `${indent}  ${c} FNS${isTs ? ': Record<string, number>' : ''} = { min: 1, max: 1, round: 1, floor: 1, ceil: 1, abs: 1, clamp: 1, len: 1, lower: 1, upper: 1, trim: 1, num: 1, str: 1, bool: 1 };`,
    `${indent}  ${c} toks${tokArrType} = [];`,
    `${indent}  ${l} ti = 0;`,
    `${indent}  while (ti < trimmed.length) {`,
    `${indent}    ${c} ch = trimmed.charAt(ti);`,
    `${indent}    if (/\\s/.test(ch)) { ti += 1; continue; }`,
    `${indent}    if (toks.length >= ${MAX_COMPUTED_EXPR_TOKENS}) return { ok: false, value: null };`,
    `${indent}    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(trimmed.charAt(ti + 1)))) {`,
    `${indent}      ${l} tj = ti, dot = false;`,
    `${indent}      while (tj < trimmed.length) { ${c} cc = trimmed.charAt(tj); if (cc === ".") { if (dot) break; dot = true; tj += 1; } else if (/[0-9]/.test(cc)) { tj += 1; } else break; }`,
    `${indent}      toks.push({ k: "num", v: trimmed.slice(ti, tj) }); ti = tj; continue;`,
    `${indent}    }`,
    `${indent}    if (ch === "\\"" || ch === "'") {`,
    `${indent}      ${l} tj2 = ti + 1, sout = "", closed = false;`,
    `${indent}      while (tj2 < trimmed.length) { ${c} cc2 = trimmed.charAt(tj2); if (cc2 === "\\\\" && tj2 + 1 < trimmed.length) { ${c} nx = trimmed.charAt(tj2 + 1); sout += nx === "n" ? "\\n" : nx === "t" ? "\\t" : nx; tj2 += 2; } else if (cc2 === ch) { closed = true; tj2 += 1; break; } else { sout += cc2; tj2 += 1; } }`,
    `${indent}      if (!closed) return { ok: false, value: null };`,
    `${indent}      toks.push({ k: "str", v: sout }); ti = tj2; continue;`,
    `${indent}    }`,
    `${indent}    if (/[a-zA-Z_$]/.test(ch)) {`,
    `${indent}      ${l} tj3 = ti + 1;`,
    `${indent}      while (tj3 < trimmed.length && /[a-zA-Z0-9_$]/.test(trimmed.charAt(tj3))) tj3 += 1;`,
    `${indent}      ${c} idn = trimmed.slice(ti, tj3);`,
    `${indent}      if (FORBID[idn]) return { ok: false, value: null };`,
    `${indent}      toks.push({ k: "id", v: idn }); ti = tj3; continue;`,
    `${indent}    }`,
    `${indent}    ${c} two = trimmed.slice(ti, ti + 2);`,
    `${indent}    if (two === "==" || two === "!=" || two === "<=" || two === ">=" || two === "&&" || two === "||") { toks.push({ k: "op", v: two }); ti += 2; continue; }`,
    `${indent}    if ("+-*/%<>!?:".indexOf(ch) !== -1) { toks.push({ k: "op", v: ch }); ti += 1; continue; }`,
    `${indent}    if ("(),".indexOf(ch) !== -1) { toks.push({ k: "p", v: ch }); ti += 1; continue; }`,
    `${indent}    return { ok: false, value: null };`,
    `${indent}  }`,
    `${indent}  toks.push({ k: "eof", v: "" });`,
    `${indent}  ${l} pos = 0, dep = 0;`,
    `${indent}  ${c} pk = () => toks[pos] || { k: "eof", v: "" };`,
    `${indent}  ${c} nxTok = () => { ${c} t = pk(); pos += 1; return t; };`,
    `${indent}  ${c} toN = (x${unkType})${numType} => { ${c} n = Number(x); return Number.isFinite(n) ? n : 0; };`,
    `${indent}  ${c} callFn = (fnName${strType}, args${isTs ? ': unknown[]' : ''})${unkType} => {`,
    `${indent}    ${c} f = fnName.toLowerCase();`,
    `${indent}    if (f === "min") return args.length ? Math.min.apply(null, args.map(toN)) : 0;`,
    `${indent}    if (f === "max") return args.length ? Math.max.apply(null, args.map(toN)) : 0;`,
    `${indent}    if (f === "round") return Math.round(toN(args[0]));`,
    `${indent}    if (f === "floor") return Math.floor(toN(args[0]));`,
    `${indent}    if (f === "ceil") return Math.ceil(toN(args[0]));`,
    `${indent}    if (f === "abs") return Math.abs(toN(args[0]));`,
    `${indent}    if (f === "clamp") return Math.max(toN(args[1]), Math.min(args.length > 2 ? toN(args[2]) : 100, toN(args[0])));`,
    `${indent}    if (f === "len") { ${c} t = args[0]; if (typeof t === "string" || Array.isArray(t)) return t.length; if (t && typeof t === "object") return Object.keys(t${isTs ? ' as Record<string, unknown>' : ''}).length; return 0; }`,
    `${indent}    if (f === "lower") return String(args[0] == null ? "" : args[0]).toLowerCase();`,
    `${indent}    if (f === "upper") return String(args[0] == null ? "" : args[0]).toUpperCase();`,
    `${indent}    if (f === "trim") return String(args[0] == null ? "" : args[0]).trim();`,
    `${indent}    if (f === "num") return toN(args[0]);`,
    `${indent}    if (f === "str") return args[0] == null ? "" : (typeof args[0] === "object" ? JSON.stringify(args[0]) : String(args[0]));`,
    `${indent}    if (f === "bool") return Boolean(args[0]);`,
    `${indent}    return 0;`,
    `${indent}  };`,
    `${indent}  ${c} pTern = ()${unkType} => { dep += 1; if (dep > ${MAX_COMPUTED_EXPR_DEPTH}) throw new Error("depth"); try { ${c} cd = pOr(); if (pk().k === "op" && pk().v === "?") { nxTok(); ${c} wt = pTern(); if (pk().k !== "op" || pk().v !== ":") throw new Error("colon"); nxTok(); ${c} wf = pTern(); return Boolean(cd) ? wt : wf; } return cd; } finally { dep -= 1; } };`,
    `${indent}  ${c} pOr = ()${unkType} => { ${l} lv = pAnd(); while (pk().k === "op" && pk().v === "||") { nxTok(); ${c} rv = pAnd(); lv = Boolean(lv) ? lv : rv; } return lv; };`,
    `${indent}  ${c} pAnd = ()${unkType} => { ${l} lv = pEq(); while (pk().k === "op" && pk().v === "&&") { nxTok(); ${c} rv = pEq(); lv = Boolean(lv) ? rv : lv; } return lv; };`,
    `${indent}  ${c} pEq = ()${unkType} => { ${l} lv = pRel(); while (pk().k === "op" && (pk().v === "==" || pk().v === "!=")) { ${c} op = nxTok().v; ${c} rv = pRel(); lv = op === "==" ? lv === rv : lv !== rv; } return lv; };`,
    `${indent}  ${c} pRel = ()${unkType} => { ${l} lv = pAdd(); while (pk().k === "op" && (pk().v === "<" || pk().v === "<=" || pk().v === ">" || pk().v === ">=")) { ${c} op = nxTok().v; ${c} rv = pAdd(); ${c} ln = Number(lv), rn = Number(rv); if (!Number.isFinite(ln) || !Number.isFinite(rn)) lv = false; else if (op === "<") lv = ln < rn; else if (op === "<=") lv = ln <= rn; else if (op === ">") lv = ln > rn; else lv = ln >= rn; } return lv; };`,
    `${indent}  ${c} pAdd = ()${unkType} => { ${l} lv = pMul(); while (pk().k === "op" && (pk().v === "+" || pk().v === "-")) { ${c} op = nxTok().v; ${c} rv = pMul(); if (op === "+" && (typeof lv === "string" || typeof rv === "string")) lv = String(lv == null ? "" : lv) + String(rv == null ? "" : rv); else lv = op === "+" ? toN(lv) + toN(rv) : toN(lv) - toN(rv); } return lv; };`,
    `${indent}  ${c} pMul = ()${unkType} => { ${l} lv = pUn(); while (pk().k === "op" && (pk().v === "*" || pk().v === "/" || pk().v === "%")) { ${c} op = nxTok().v; ${c} rv = pUn(); ${c} ln = toN(lv), rn = toN(rv); lv = op === "*" ? ln * rn : (rn === 0 ? 0 : (op === "/" ? ln / rn : ln % rn)); } return lv; };`,
    `${indent}  ${c} pUn = ()${unkType} => { if (pk().k === "op" && (pk().v === "-" || pk().v === "+" || pk().v === "!")) { ${c} op = nxTok().v; ${c} ov = pUn(); return op === "!" ? !Boolean(ov) : (op === "-" ? -toN(ov) : toN(ov)); } return pPri(); };`,
    `${indent}  ${c} pPri = ()${unkType} => {`,
    `${indent}    ${c} t = pk();`,
    `${indent}    if (t.k === "num") { nxTok(); ${c} nv = Number(t.v); return Number.isFinite(nv) ? nv : 0; }`,
    `${indent}    if (t.k === "str") { nxTok(); return t.v; }`,
    `${indent}    if (t.k === "id") {`,
    `${indent}      nxTok();`,
    `${indent}      if (t.v === "true") return true; if (t.v === "false") return false; if (t.v === "null") return null;`,
    `${indent}      if (pk().k === "p" && pk().v === "(") {`,
    `${indent}        if (!FNS[t.v.toLowerCase()]) throw new Error("fn");`,
    `${indent}        nxTok(); ${c} args${isTs ? ': unknown[]' : ''} = [];`,
    `${indent}        if (!(pk().k === "p" && pk().v === ")")) { args.push(pTern()); while (pk().k === "p" && pk().v === ",") { nxTok(); args.push(pTern()); } }`,
    `${indent}        if (pk().k !== "p" || pk().v !== ")") throw new Error("rparen");`,
    `${indent}        nxTok(); return callFn(t.v, args);`,
    `${indent}      }`,
    `${indent}      ${c} sm = scopedNameToId && (scopedNameToId[t.v] || scopedNameToId[t.v.toLowerCase()]);`,
    `${indent}      if (sm && Object.prototype.hasOwnProperty.call(vars, sm)) return vars[sm];`,
    `${indent}      if (Object.prototype.hasOwnProperty.call(vars, t.v)) return vars[t.v];`,
    `${indent}      ${c} m = nameToId[t.v] || nameToId[t.v.toLowerCase()];`,
    `${indent}      return m && Object.prototype.hasOwnProperty.call(vars, m) ? vars[m] : 0;`,
    `${indent}    }`,
    `${indent}    if (t.k === "p" && t.v === "(") { nxTok(); ${c} iv = pTern(); if (pk().k !== "p" || pk().v !== ")") throw new Error("rparen"); nxTok(); return iv; }`,
    `${indent}    throw new Error("tok");`,
    `${indent}  };`,
    `${indent}  try { ${c} val = pTern(); if (pk().k !== "eof") return { ok: false, value: null }; return { ok: true, value: val }; } catch ${isTs ? '' : '(e) '}{ return { ok: false, value: null }; }`,
    fnEnd,
  ];
}
