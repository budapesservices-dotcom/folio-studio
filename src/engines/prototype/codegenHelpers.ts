import type { FolioProject, LogicGraph } from '../../core/document/types';
import { isBuiltInLogicNodeType } from './catalog';
import { getApplicableGraphsForPage } from './runtime';

export function getActiveBuiltInPageLogicGraphs(
  project: FolioProject,
  pageId: string,
): LogicGraph[] {
  return getApplicableGraphsForPage(project, pageId).filter((graph) =>
    graph.nodes.some((node) => isBuiltInLogicNodeType(node.type)),
  );
}

export function graphsUseStorage(graphs: LogicGraph[]): boolean {
  return graphs.some(
    (graph) =>
      (graph.variables ?? []).some((variable) => variable.persist === 'local' || variable.persist === 'session')
      || graph.nodes.some((node) => {
        if (node.type.startsWith('storage.')) return true;
        if (node.type === 'source.context') {
          const kind = String(node.data?.contextKind ?? node.data?.contextType ?? '');
          return kind === 'storage';
        }
        if (node.type === 'action.system-form') {
          const act = String(node.data?.action ?? '');
          return act === 'storage' || act.startsWith('storage.') || act.startsWith('storage-');
        }
        return false;
      }),
  );
}

export function graphsUseComputed(graphs: LogicGraph[]): boolean {
  return graphs.some((graph) =>
    (graph.variables ?? []).some(
      (variable) =>
        Boolean(variable.computed)
        && typeof variable.computedExpression === 'string'
        && variable.computedExpression.trim().length > 0,
    ),
  );
}

export function graphsUseLiveHttp(graphs: LogicGraph[]): boolean {
  return graphs.some((graph) =>
    graph.nodes.some(
      (node) =>
        (node.type === 'network.http' || node.type === 'source.external')
        && node.data?.executionMode === 'live',
    ),
  );
}

/**
 * Emits a pure, zero-`eval` CSS-to-SVG transform converter matching `transformUtils.ts`
 * (`cssTransformToSvgTransform`) so Live Preview JS and exported React TSX synchronize
 * SVG `<mask>` `<g data-folio-mask-base="...">` geometry with CSS `transform` around `(cx, cy)`.
 */
export function emitCssTransformToSvgHelperLines(mode: 'js' | 'ts', indent: string): string[] {
  const isTs = mode === 'ts';
  const sig = isTs
    ? `${indent}function folioCssTransformToSvg(cssTransform: string | undefined, cx: number, cy: number, width: number, height: number, fallbackStatic?: string): string | undefined {`
    : `${indent}function folioCssTransformToSvg(cssTransform, cx, cy, width, height, fallbackStatic) {`;
  const v = isTs ? 'const' : 'var';
  const l = isTs ? 'let' : 'var';
  const numT = isTs ? ': number' : '';
  const strT = isTs ? ': string' : '';
  const numOrNull = isTs ? ': number | null' : '';
  const strArr = isTs ? ': string[]' : '';

  return [
    sig,
    `${indent}  ${v} fallback = fallbackStatic || undefined;`,
    `${indent}  if (typeof cssTransform !== "string") return fallback;`,
    `${indent}  ${v} trimmed = cssTransform.trim();`,
    `${indent}  if (!trimmed || trimmed.toLowerCase() === "none") return fallback;`,
    `${indent}  ${v} rnd = (val${numT})${numT} => { if (!Number.isFinite(val)) return 0; ${v} r = Math.round(val * 10000) / 10000; return Object.is(r, -0) ? 0 : r; };`,
    `${indent}  ${v} parseLen = (raw${strT}, ref${numT})${numOrNull} => { ${v} m = /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)(px|%|em|rem|vw|vh)?$/i.exec(raw.trim()); if (!m) return null; ${v} n = Number(m[1]); if (!Number.isFinite(n)) return null; ${v} u = (m[2] || "").toLowerCase(); if (u === "%") return (n / 100) * ref; if (u === "em" || u === "rem") return n * 16; return n; };`,
    `${indent}  ${v} parseAng = (raw${strT})${numOrNull} => { ${v} m = /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)(deg|rad|grad|turn)?$/i.exec(raw.trim()); if (!m) return null; ${v} n = Number(m[1]); if (!Number.isFinite(n)) return null; ${v} u = (m[2] || "deg").toLowerCase(); if (u === "rad") return (n * 180) / Math.PI; if (u === "grad") return n * 0.9; if (u === "turn") return n * 360; return n; };`,
    `${indent}  ${v} parseSc = (raw${strT})${numOrNull} => { ${v} m = /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)(%)?$/i.exec(raw.trim()); if (!m) return null; ${v} n = Number(m[1]); if (!Number.isFinite(n)) return null; return m[2] === "%" ? n / 100 : n; };`,
    `${indent}  ${v} re = /([a-zA-Z0-9_-]+)\\s*\\(([^)]*)\\)/g;`,
    `${indent}  ${v} ops${strArr} = [];`,
    `${indent}  ${l} onlyTrans = true;`,
    `${indent}  ${l} m${isTs ? ': RegExpExecArray | null' : ''};`,
    `${indent}  while ((m = re.exec(trimmed)) !== null) {`,
    `${indent}    ${v} fn = m[1].toLowerCase();`,
    `${indent}    ${v} args = m[2].split(/[\\s,]+/).map((p) => p.trim()).filter(Boolean);`,
    `${indent}    if (!args.length) continue;`,
    `${indent}    if (fn === "translate" || fn === "translate3d") { ${v} tx = parseLen(args[0], width); ${v} ty = args.length >= 2 ? parseLen(args[1], height) : 0; if (tx !== null && ty !== null) ops.push("translate(" + rnd(tx) + " " + rnd(ty) + ")"); }`,
    `${indent}    else if (fn === "translatex") { ${v} tx = parseLen(args[0], width); if (tx !== null) ops.push("translate(" + rnd(tx) + " 0)"); }`,
    `${indent}    else if (fn === "translatey") { ${v} ty = parseLen(args[0], height); if (ty !== null) ops.push("translate(0 " + rnd(ty) + ")"); }`,
    `${indent}    else if (fn === "rotate" || fn === "rotatez") { ${v} deg = parseAng(args[0]); if (deg !== null) { onlyTrans = false; ops.push("rotate(" + rnd(deg) + ")"); } }`,
    `${indent}    else if (fn === "scale" || fn === "scale3d") { ${v} sx = parseSc(args[0]); ${v} sy = args.length >= 2 ? parseSc(args[1]) : sx; if (sx !== null && sy !== null) { onlyTrans = false; ops.push("scale(" + rnd(sx) + " " + rnd(sy) + ")"); } }`,
    `${indent}    else if (fn === "scalex") { ${v} sx = parseSc(args[0]); if (sx !== null) { onlyTrans = false; ops.push("scale(" + rnd(sx) + " 1)"); } }`,
    `${indent}    else if (fn === "scaley") { ${v} sy = parseSc(args[0]); if (sy !== null) { onlyTrans = false; ops.push("scale(1 " + rnd(sy) + ")"); } }`,
    `${indent}    else if (fn === "skewx") { ${v} deg = parseAng(args[0]); if (deg !== null) { onlyTrans = false; ops.push("skewX(" + rnd(deg) + ")"); } }`,
    `${indent}    else if (fn === "skewy") { ${v} deg = parseAng(args[0]); if (deg !== null) { onlyTrans = false; ops.push("skewY(" + rnd(deg) + ")"); } }`,
    `${indent}    else if (fn === "skew") { ${v} ax = parseAng(args[0]); ${v} ay = args.length >= 2 ? parseAng(args[1]) : 0; if (ax !== null && ay !== null) { onlyTrans = false; ops.push("matrix(1 " + rnd(Math.tan((ay * Math.PI) / 180)) + " " + rnd(Math.tan((ax * Math.PI) / 180)) + " 1 0 0)"); } }`,
    `${indent}    else if (fn === "matrix" && args.length >= 6) { ${v} ns = args.slice(0, 6).map(Number); if (ns.every(Number.isFinite)) { onlyTrans = false; ops.push("matrix(" + ns.map(rnd).join(" ") + ")"); } }`,
    `${indent}  }`,
    `${indent}  if (!ops.length) return fallback;`,
    `${indent}  if (onlyTrans) return ops.join(" ");`,
    `${indent}  ${v} rcx = rnd(cx); ${v} rcy = rnd(cy);`,
    `${indent}  if (rcx === 0 && rcy === 0) return ops.join(" ");`,
    `${indent}  return "translate(" + rcx + " " + rcy + ") " + ops.join(" ") + " translate(" + rnd(-cx) + " " + rnd(-cy) + ")";`,
    `${indent}}`,
  ];
}

/**
 * Emits a pure inverse CSS-to-SVG transform converter matching `folioCssTransformToSvg`
 * so when a non-shared ancestor container of a clipped layer transforms by `T`,
 * the SVG `<mask>` counter-transforms by `T^-1` and stays locked to the stationary mask base.
 */
export function emitCssTransformToInverseSvgHelperLines(mode: 'js' | 'ts', indent: string): string[] {
  const isTs = mode === 'ts';
  const sig = isTs
    ? `${indent}function folioCssTransformToInverseSvg(cssTransform: string | undefined, cx: number, cy: number, width: number, height: number): string | undefined {`
    : `${indent}function folioCssTransformToInverseSvg(cssTransform, cx, cy, width, height) {`;
  const v = isTs ? 'const' : 'var';
  const l = isTs ? 'let' : 'var';
  const numT = isTs ? ': number' : '';
  const strT = isTs ? ': string' : '';
  const numOrNull = isTs ? ': number | null' : '';
  const strArr = isTs ? ': string[]' : '';

  return [
    sig,
    `${indent}  if (typeof cssTransform !== "string") return undefined;`,
    `${indent}  ${v} trimmed = cssTransform.trim();`,
    `${indent}  if (!trimmed || trimmed.toLowerCase() === "none") return undefined;`,
    `${indent}  ${v} rnd = (val${numT})${numT} => { if (!Number.isFinite(val)) return 0; ${v} r = Math.round(val * 10000) / 10000; return Object.is(r, -0) ? 0 : r; };`,
    `${indent}  ${v} parseLen = (raw${strT}, ref${numT})${numOrNull} => { ${v} m = /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)(px|%|em|rem|vw|vh)?$/i.exec(raw.trim()); if (!m) return null; ${v} n = Number(m[1]); if (!Number.isFinite(n)) return null; ${v} u = (m[2] || "").toLowerCase(); if (u === "%") return (n / 100) * ref; if (u === "em" || u === "rem") return n * 16; return n; };`,
    `${indent}  ${v} parseAng = (raw${strT})${numOrNull} => { ${v} m = /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)(deg|rad|grad|turn)?$/i.exec(raw.trim()); if (!m) return null; ${v} n = Number(m[1]); if (!Number.isFinite(n)) return null; ${v} u = (m[2] || "deg").toLowerCase(); if (u === "rad") return (n * 180) / Math.PI; if (u === "grad") return n * 0.9; if (u === "turn") return n * 360; return n; };`,
    `${indent}  ${v} parseSc = (raw${strT})${numOrNull} => { ${v} m = /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)(%)?$/i.exec(raw.trim()); if (!m) return null; ${v} n = Number(m[1]); if (!Number.isFinite(n)) return null; return m[2] === "%" ? n / 100 : n; };`,
    `${indent}  ${v} re = /([a-zA-Z0-9_-]+)\\s*\\(([^)]*)\\)/g;`,
    `${indent}  ${v} invOps${strArr} = [];`,
    `${indent}  ${l} onlyTrans = true;`,
    `${indent}  ${l} m${isTs ? ': RegExpExecArray | null' : ''};`,
    `${indent}  while ((m = re.exec(trimmed)) !== null) {`,
    `${indent}    ${v} fn = m[1].toLowerCase();`,
    `${indent}    ${v} args = m[2].split(/[\\s,]+/).map((p) => p.trim()).filter(Boolean);`,
    `${indent}    if (!args.length) continue;`,
    `${indent}    if (fn === "translate" || fn === "translate3d") { ${v} tx = parseLen(args[0], width); ${v} ty = args.length >= 2 ? parseLen(args[1], height) : 0; if (tx !== null && ty !== null) invOps.push("translate(" + rnd(-tx) + " " + rnd(-ty) + ")"); }`,
    `${indent}    else if (fn === "translatex") { ${v} tx = parseLen(args[0], width); if (tx !== null) invOps.push("translate(" + rnd(-tx) + " 0)"); }`,
    `${indent}    else if (fn === "translatey") { ${v} ty = parseLen(args[0], height); if (ty !== null) invOps.push("translate(0 " + rnd(-ty) + ")"); }`,
    `${indent}    else if (fn === "rotate" || fn === "rotatez") { ${v} deg = parseAng(args[0]); if (deg !== null) { onlyTrans = false; invOps.push("rotate(" + rnd(-deg) + ")"); } }`,
    `${indent}    else if (fn === "scale" || fn === "scale3d") { ${v} sx = parseSc(args[0]); ${v} sy = args.length >= 2 ? parseSc(args[1]) : sx; if (sx !== null && sy !== null && Math.abs(sx) > 1e-6 && Math.abs(sy) > 1e-6) { onlyTrans = false; invOps.push("scale(" + rnd(1 / sx) + " " + rnd(1 / sy) + ")"); } }`,
    `${indent}    else if (fn === "scalex") { ${v} sx = parseSc(args[0]); if (sx !== null && Math.abs(sx) > 1e-6) { onlyTrans = false; invOps.push("scale(" + rnd(1 / sx) + " 1)"); } }`,
    `${indent}    else if (fn === "scaley") { ${v} sy = parseSc(args[0]); if (sy !== null && Math.abs(sy) > 1e-6) { onlyTrans = false; invOps.push("scale(1 " + rnd(1 / sy) + ")"); } }`,
    `${indent}    else if (fn === "skewx") { ${v} deg = parseAng(args[0]); if (deg !== null) { onlyTrans = false; invOps.push("skewX(" + rnd(-deg) + ")"); } }`,
    `${indent}    else if (fn === "skewy") { ${v} deg = parseAng(args[0]); if (deg !== null) { onlyTrans = false; invOps.push("skewY(" + rnd(-deg) + ")"); } }`,
    `${indent}    else if (fn === "skew") { ${v} ax = parseAng(args[0]); ${v} ay = args.length >= 2 ? parseAng(args[1]) : 0; if (ax !== null && ay !== null) { ${v} tx = Math.tan((ax * Math.PI) / 180); ${v} ty = Math.tan((ay * Math.PI) / 180); ${v} det = 1 - tx * ty; if (Math.abs(det) > 1e-6) { onlyTrans = false; invOps.push("matrix(" + rnd(1 / det) + " " + rnd(-ty / det) + " " + rnd(-tx / det) + " " + rnd(1 / det) + " 0 0)"); } } }`,
    `${indent}    else if (fn === "matrix" && args.length >= 6) { ${v} ns = args.slice(0, 6).map(Number); if (ns.every(Number.isFinite)) { ${v} det = ns[0] * ns[3] - ns[1] * ns[2]; if (Math.abs(det) > 1e-6) { onlyTrans = false; invOps.push("matrix(" + rnd(ns[3] / det) + " " + rnd(-ns[1] / det) + " " + rnd(-ns[2] / det) + " " + rnd(ns[0] / det) + " " + rnd((ns[2] * ns[5] - ns[3] * ns[4]) / det) + " " + rnd((ns[1] * ns[4] - ns[0] * ns[5]) / det) + ")"); } } }`,
    `${indent}  }`,
    `${indent}  if (!invOps.length) return undefined;`,
    `${indent}  invOps.reverse();`,
    `${indent}  if (onlyTrans) return invOps.join(" ");`,
    `${indent}  ${v} rcx = rnd(cx); ${v} rcy = rnd(cy);`,
    `${indent}  if (rcx === 0 && rcy === 0) return invOps.join(" ");`,
    `${indent}  return "translate(" + rcx + " " + rcy + ") " + invOps.join(" ") + " translate(" + rnd(-cx) + " " + rnd(-cy) + ")";`,
    `${indent}}`,
  ];
}

/**
 * Emits shared DOM SVG mask synchronization helpers used by Live Preview, State Machine,
 * and Bone Rig runtimes:
 * 1. Syncs `[data-folio-mask-base]` transforms in lockstep with mask base layers.
 * 2. Syncs `[data-folio-mask-inverse-ancestor]` counter-transforms when a non-shared
 *    ancestor of a clipped layer transforms.
 * 3. Invalidates Chromium/Blink's cached SVG `<mask>` surface without layout reflow when
 *    a clipped element inside `[data-folio-clip-host]` changes its CSS transform.
 * 4. Clears conflicting CSS `@keyframes` animations on matching SVG mask groups.
 */
export function emitDomMaskSyncHelperLines(
  mode: 'js' | 'ts',
  indent: string,
  options: { readonly syncFnName?: string; readonly clearAnimFnName?: string } = {},
): string[] {
  const isTs = mode === 'ts';
  const syncFn = options.syncFnName ?? 'syncMaskBaseTransform';
  const clearFn = options.clearAnimFnName ?? 'clearMaskBaseCssAnimation';
  const v = isTs ? 'const' : 'var';
  const l = isTs ? 'let' : 'var';
  const strT = isTs ? ': string' : '';
  const anyT = isTs ? ': any' : '';
  const voidT = isTs ? ': void' : '';

  return [
    `${indent}function ${syncFn}(targetId${strT}, cssTransform${isTs ? ': string | undefined' : ''}, targetEl${isTs ? '?: any' : ''})${voidT} {`,
    `${indent}  if (!targetId || typeof document === "undefined") return;`,
    `${indent}  ${v} baseList = document.querySelectorAll("[data-folio-mask-base]");`,
    `${indent}  for (${l} i = 0; i < baseList.length; i++) {`,
    `${indent}    ${v} maskEl = baseList[i];`,
    `${indent}    if (maskEl.getAttribute("data-folio-mask-base") !== targetId) continue;`,
    `${indent}    ${v} cx = Number(maskEl.getAttribute("data-folio-mask-cx") || "0");`,
    `${indent}    ${v} cy = Number(maskEl.getAttribute("data-folio-mask-cy") || "0");`,
    `${indent}    ${v} w = Number(maskEl.getAttribute("data-folio-mask-w") || "0");`,
    `${indent}    ${v} h = Number(maskEl.getAttribute("data-folio-mask-h") || "0");`,
    `${indent}    ${v} staticTr = maskEl.getAttribute("data-folio-mask-static-transform") || "";`,
    `${indent}    ${v} nextSvg = folioCssTransformToSvg(cssTransform, cx, cy, w, h, staticTr);`,
    `${indent}    if (nextSvg) maskEl.setAttribute("transform", nextSvg);`,
    `${indent}    else maskEl.removeAttribute("transform");`,
    `${indent}  }`,
    `${indent}  ${v} invList = document.querySelectorAll("[data-folio-mask-inverse-ancestor]");`,
    `${indent}  for (${l} j = 0; j < invList.length; j++) {`,
    `${indent}    ${v} invEl = invList[j];`,
    `${indent}    if (invEl.getAttribute("data-folio-mask-inverse-ancestor") !== targetId) continue;`,
    `${indent}    ${v} icx = Number(invEl.getAttribute("data-folio-mask-cx") || "0");`,
    `${indent}    ${v} icy = Number(invEl.getAttribute("data-folio-mask-cy") || "0");`,
    `${indent}    ${v} iw = Number(invEl.getAttribute("data-folio-mask-w") || "0");`,
    `${indent}    ${v} ih = Number(invEl.getAttribute("data-folio-mask-h") || "0");`,
    `${indent}    ${v} invSvg = folioCssTransformToInverseSvg(cssTransform, icx, icy, iw, ih);`,
    `${indent}    if (invSvg) invEl.setAttribute("transform", invSvg);`,
    `${indent}    else invEl.removeAttribute("transform");`,
    `${indent}  }`,
    `${indent}  ${l} hostEl${anyT} = targetEl && targetEl.closest ? targetEl.closest("[data-folio-clip-host]") : null;`,
    `${indent}  if (!hostEl) {`,
    `${indent}    ${v} hosts = document.querySelectorAll("[data-folio-clip-host]");`,
    `${indent}    for (${l} k = 0; k < hosts.length; k++) {`,
    `${indent}      if (hosts[k].getAttribute("data-folio-clip-host") === targetId) { hostEl = hosts[k]; break; }`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  if (hostEl) {`,
    `${indent}    ${l} maskId = hostEl.getAttribute("data-folio-mask-id") || "";`,
    `${indent}    if (!maskId && typeof window !== "undefined" && typeof window.getComputedStyle === "function") {`,
    `${indent}      ${v} cs = window.getComputedStyle(hostEl);`,
    `${indent}      ${v} mVal = (cs && (cs.maskImage || cs.mask || cs.webkitMaskImage || cs.webkitMask)) || "";`,
    `${indent}      ${v} mm = /url\\(["']?#([^"')]+)["']?\\)/.exec(mVal);`,
    `${indent}      if (mm) maskId = mm[1];`,
    `${indent}    }`,
    `${indent}    if (maskId) {`,
    `${indent}      ${v} svgMask = document.getElementById(maskId);`,
    `${indent}      if (svgMask) svgMask.setAttribute("x", svgMask.getAttribute("x") === "-10000" ? "-10001" : "-10000");`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}}`,
    `${indent}function ${clearFn}(targetId${strT})${voidT} {`,
    `${indent}  if (!targetId || typeof document === "undefined") return;`,
    `${indent}  ${v} bList = document.querySelectorAll("[data-folio-mask-base]");`,
    `${indent}  for (${l} i = 0; i < bList.length; i++) {`,
    `${indent}    if (bList[i].getAttribute("data-folio-mask-base") === targetId && (bList[i]${isTs ? ' as HTMLElement' : ''}).style) {`,
    `${indent}      (bList[i]${isTs ? ' as HTMLElement' : ''}).style.animation = "none";`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}  ${v} aList = document.querySelectorAll("[data-folio-mask-inverse-ancestor]");`,
    `${indent}  for (${l} j = 0; j < aList.length; j++) {`,
    `${indent}    if (aList[j].getAttribute("data-folio-mask-inverse-ancestor") === targetId && (aList[j]${isTs ? ' as HTMLElement' : ''}).style) {`,
    `${indent}      (aList[j]${isTs ? ' as HTMLElement' : ''}).style.animation = "none";`,
    `${indent}    }`,
    `${indent}  }`,
    `${indent}}`,
  ];
}

/**
 * Emits the ReDoS-hardened `safeRegexTest` helper for both Live Preview JS and
 * exported React TSX so all three runtimes (Headless, Live Preview, React)
 * maintain exact parity with `analyzeRegexPattern`/`safeRegexTest` in `sanitize.ts`.
 */
export function emitSafeRegexTestLines(mode: 'js' | 'ts', indent: string): string[] {
  const isTs = mode === 'ts';
  const header = isTs
    ? `${indent}const safeRegexTest = (pat: string, str: string): boolean => {`
    : `${indent}function safeRegexTest(pat, str) {`;
  const footer = isTs ? `${indent}};` : `${indent}}`;
  const c = isTs ? 'const' : 'var';
  const l = isTs ? 'let' : 'var';
  const catchClause = isTs ? 'catch { return false; }' : 'catch (e) { return false; }';
  const cs = isTs ? ': number[]' : '';
  const csn = isTs ? ': number[] | null' : '';
  const frameType = isTs
    ? ': Array<{ q: boolean; uq: boolean; qc: number; ms: number; a: boolean; la: boolean; sm: boolean; lu: number[] | null; tu: number[] | null; alu: number[] | null; atu: number[] | null; aam: boolean; gs: number[] | null; wc: number }>'
    : '';
  const quantFnSig = isTs
    ? 'const readQ = (idx: number): { len: number; max: number; sp: number; rep: boolean; unb: boolean; nul: boolean; bad?: boolean } | null => {'
    : 'function readQ(idx) {';
  const applySig = isTs
    ? 'const applyAtom = (fr: (typeof stack)[number], set: number[], isWc: boolean, q: ReturnType<typeof readQ>): boolean => {'
    : 'function applyAtom(fr, set, isWc, q) {';

  return [
    header,
    `${indent}  if (typeof pat !== "string" || !pat || pat.length > 200 || typeof str !== "string" || str.length > 10000) return false;`,
    `${indent}  ${c} WC = { "[\\\\s\\\\S]": 1, "[\\\\S\\\\s]": 1, "[\\\\d\\\\D]": 1, "[\\\\D\\\\d]": 1, "[\\\\w\\\\W]": 1, "[\\\\W\\\\w]": 1, "[^]": 1 }${isTs ? ' as Record<string, number>' : ''};`,
    `${indent}  ${c} ALL${cs} = [-1, -1, -1, -1, 3];`,
    `${indent}  ${c} DOT${cs} = [-1 & ~((1 << 10) | (1 << 13)), -1, -1, -1, 3];`,
    `${indent}  ${c} mkSet = ()${cs} => [0, 0, 0, 0, 0];`,
    `${indent}  ${c} cpSet = (s${cs})${cs} => [s[0], s[1], s[2], s[3], s[4]];`,
    `${indent}  ${c} addC = (s${cs}, cd${isTs ? ': number' : ''}) => { if (cd < 0) return; if (cd < 128) { s[cd >>> 5] |= 1 << (cd & 31); return; } s[4] |= (cd === 0xa0 || cd === 0x1680 || (cd >= 0x2000 && cd <= 0x200a) || cd === 0x2028 || cd === 0x2029 || cd === 0x202f || cd === 0x205f || cd === 0x3000 || cd === 0xfeff) ? 1 : 2; };`,
    `${indent}  ${c} addR = (s${cs}, lo${isTs ? ': number' : ''}, hi${isTs ? ': number' : ''}) => { ${c} ah = Math.min(hi, 127); for (${l} k = Math.max(0, lo); k <= ah; k += 1) s[k >>> 5] |= 1 << (k & 31); if (hi >= 128) s[4] |= 3; };`,
    `${indent}  ${c} uni = (a${csn}, b${csn})${csn} => !a ? (b ? cpSet(b) : null) : !b ? cpSet(a) : [a[0] | b[0], a[1] | b[1], a[2] | b[2], a[3] | b[3], a[4] | b[4]];`,
    `${indent}  ${c} inv = (s${cs})${cs} => [~s[0], ~s[1], ~s[2], ~s[3], ~s[4] & 3];`,
    `${indent}  ${c} ov = (a${csn}, b${csn})${isTs ? ': boolean' : ''} => Boolean(a && b && (((a[0] & b[0]) | (a[1] & b[1]) | (a[2] & b[2]) | (a[3] & b[3]) | (a[4] & b[4])) !== 0));`,
    `${indent}  ${c} isWcSet = (s${cs})${isTs ? ': boolean' : ''} => (s[0] & DOT[0]) === DOT[0] && s[1] === -1 && s[2] === -1 && s[3] === -1 && s[4] === 3;`,
    `${indent}  ${c} DIG = mkSet(); addR(DIG, 48, 57);`,
    `${indent}  ${c} WRD = mkSet(); addR(WRD, 48, 57); addR(WRD, 65, 90); addR(WRD, 97, 122); addC(WRD, 95);`,
    `${indent}  ${c} SPC = mkSet(); addC(SPC, 9); addC(SPC, 10); addC(SPC, 11); addC(SPC, 12); addC(SPC, 13); addC(SPC, 32); SPC[4] = 1;`,
    `${indent}  ${c} NDIG = inv(DIG), NWRD = inv(WRD), NSPC = inv(SPC);`,
    `${indent}  ${c} parseEsc = (idx${isTs ? ': number' : ''}, inCls${isTs ? ': boolean' : ''})${isTs ? ': { len: number; set: number[]; sc: number | null; bad?: boolean }' : ''} => {`,
    `${indent}    ${c} nx = pat.charAt(idx + 1);`,
    `${indent}    if (nx === "d") return { len: 2, set: cpSet(DIG), sc: null };`,
    `${indent}    if (nx === "D") return { len: 2, set: cpSet(NDIG), sc: null };`,
    `${indent}    if (nx === "w") return { len: 2, set: cpSet(WRD), sc: null };`,
    `${indent}    if (nx === "W") return { len: 2, set: cpSet(NWRD), sc: null };`,
    `${indent}    if (nx === "s") return { len: 2, set: cpSet(SPC), sc: null };`,
    `${indent}    if (nx === "S") return { len: 2, set: cpSet(NSPC), sc: null };`,
    `${indent}    if (nx === "t" || nx === "n" || nx === "v" || nx === "f" || nx === "r" || nx === "0") { ${c} mc = nx === "t" ? 9 : nx === "n" ? 10 : nx === "v" ? 11 : nx === "f" ? 12 : nx === "r" ? 13 : 0; ${c} ms = mkSet(); addC(ms, mc); return { len: 2, set: ms, sc: mc }; }`,
    `${indent}    if (nx === "b") { ${c} bs = mkSet(); if (inCls) { addC(bs, 8); return { len: 2, set: bs, sc: 8 }; } return { len: 2, set: bs, sc: null }; }`,
    `${indent}    if (nx === "x") { ${c} hx = /^[0-9a-fA-F]{2}/.exec(pat.slice(idx + 2)); if (hx) { ${c} hc = Number.parseInt(hx[0], 16), hs = mkSet(); addC(hs, hc); return { len: 4, set: hs, sc: hc }; } }`,
    `${indent}    if (nx === "u") { ${c} bu = /^\\\\u\\{([0-9a-fA-F]+)\\}/.exec(pat.slice(idx)); if (bu) { ${c} uc = Number.parseInt(bu[1], 16), us = mkSet(); addC(us, uc); return { len: bu[0].length, set: us, sc: uc }; } ${c} h4 = /^[0-9a-fA-F]{4}/.exec(pat.slice(idx + 2)); if (h4) { ${c} u4 = Number.parseInt(h4[0], 16), u4s = mkSet(); addC(u4s, u4); return { len: 6, set: u4s, sc: u4 }; } }`,
    `${indent}    if ((nx === "p" || nx === "P") && pat.charAt(idx + 2) === "{") { ${c} pc = pat.indexOf("}", idx + 3); if (pc === -1) return { len: 2, set: cpSet(ALL), sc: null, bad: true }; return { len: pc - idx + 1, set: cpSet(ALL), sc: null }; }`,
    `${indent}    if (nx === "c") { ${c} cc = pat.charAt(idx + 2); if (cc && /[A-Za-z]/.test(cc)) { ${c} cv = cc.charCodeAt(0) % 32, cs0 = mkSet(); addC(cs0, cv); return { len: 3, set: cs0, sc: cv }; } }`,
    `${indent}    ${c} lc = nx.charCodeAt(0), ls = mkSet(); addC(ls, lc); return { len: 2, set: ls, sc: lc };`,
    `${indent}  };`,
    `${indent}  ${quantFnSig}`,
    `${indent}    if (idx >= pat.length) return null;`,
    `${indent}    ${c} ch = pat.charAt(idx);`,
    `${indent}    if (ch === "+" || ch === "*" || ch === "?") {`,
    `${indent}      ${c} lz = pat.charAt(idx + 1) === "?" ? 1 : 0;`,
    `${indent}      return { len: 1 + lz, max: ch === "?" ? 1 : Infinity, sp: ch === "?" ? 1 : Infinity, rep: ch === "+" || ch === "*", unb: ch === "+" || ch === "*", nul: ch === "*" || ch === "?" };`,
    `${indent}    }`,
    `${indent}    if (ch === "{") {`,
    `${indent}      ${c} bm = /^\\{(\\d+)(?:,(\\d*))?\\}/.exec(pat.slice(idx));`,
    `${indent}      if (!bm) return null;`,
    `${indent}      ${c} mn = Number(bm[1]), mx = bm[2] === undefined ? mn : (bm[2] === "" ? Infinity : Number(bm[2]));`,
    `${indent}      if ((Number.isFinite(mx) && mx < mn) || mn > 100 || (Number.isFinite(mx) && mx > 100)) return { len: bm[0].length, max: mx, sp: 0, rep: false, unb: false, nul: false, bad: true };`,
    `${indent}      ${c} lz2 = pat.charAt(idx + bm[0].length) === "?" ? 1 : 0;`,
    `${indent}      return { len: bm[0].length + lz2, max: mx, sp: Number.isFinite(mx) ? mx - mn : Infinity, rep: mx > 1, unb: !Number.isFinite(mx), nul: mn === 0 };`,
    `${indent}    }`,
    `${indent}    return null;`,
    `${indent}  }${isTs ? ';' : ''}`,
    `${indent}  ${c} mkFr = (la${isTs ? ': boolean' : ''}) => ({ q: false, uq: false, qc: 0, ms: 0, a: false, la: la, sm: false, lu: null${isTs ? ' as number[] | null' : ''}, tu: null${isTs ? ' as number[] | null' : ''}, alu: null${isTs ? ' as number[] | null' : ''}, atu: null${isTs ? ' as number[] | null' : ''}, aam: true, gs: null${isTs ? ' as number[] | null' : ''}, wc: 0 });`,
    `${indent}  ${c} stack${frameType} = [mkFr(false)];`,
    `${indent}  ${applySig}`,
    `${indent}    fr.gs = uni(fr.gs, set);`,
    `${indent}    if (!q) { fr.sm = true; fr.tu = null; return true; }`,
    `${indent}    if (q.bad) return false;`,
    `${indent}    fr.q = true; fr.qc += 1;`,
    `${indent}    if (q.unb) { fr.uq = true; fr.ms = Infinity; } else if (q.sp > fr.ms) { fr.ms = q.sp; }`,
    `${indent}    if (q.unb) {`,
    `${indent}      if (isWc) { fr.wc += 1; if (fr.wc > 2) return false; }`,
    `${indent}      if (ov(fr.tu, set)) return false;`,
    `${indent}      if (!fr.sm) fr.lu = uni(fr.lu, set);`,
    `${indent}      if (q.nul) { fr.tu = uni(fr.tu, set); } else { fr.sm = true; fr.tu = cpSet(set); }`,
    `${indent}    } else if (!q.nul) { fr.sm = true; fr.tu = null; }`,
    `${indent}    return true;`,
    `${indent}  }${isTs ? ';' : ''}`,
    `${indent}  ${l} i = 0;`,
    `${indent}  while (i < pat.length) {`,
    `${indent}    ${c} fr = stack[stack.length - 1];`,
    `${indent}    ${c} ch = pat.charAt(i);`,
    `${indent}    if (ch === "\\\\") {`,
    `${indent}      if (i + 1 >= pat.length) return false;`,
    `${indent}      ${c} nx = pat.charAt(i + 1);`,
    `${indent}      if ((nx >= "1" && nx <= "9") || (nx === "k" && pat.charAt(i + 2) === "<")) return false;`,
    `${indent}      ${c} esc = parseEsc(i, false);`,
    `${indent}      if (esc.bad) return false;`,
    `${indent}      i += esc.len;`,
    `${indent}      if (nx === "b" || nx === "B") continue;`,
    `${indent}      ${c} q1 = readQ(i);`,
    `${indent}      if (q1) { i += q1.len; if (readQ(i)) return false; }`,
    `${indent}      if (!applyAtom(fr, esc.set, isWcSet(esc.set), q1)) return false;`,
    `${indent}      continue;`,
    `${indent}    }`,
    `${indent}    if (ch === "[") {`,
    `${indent}      ${l} j = i + 1, closed = false, neg = false, prevC${isTs ? ': number | null' : ''} = null, rng = false;`,
    `${indent}      if (pat.charAt(j) === "^") { neg = true; j += 1; }`,
    `${indent}      ${c} cs2 = mkSet();`,
    `${indent}      while (j < pat.length) {`,
    `${indent}        ${c} cc = pat.charAt(j);`,
    `${indent}        if (cc === "]") { if (rng) addC(cs2, 45); closed = true; j += 1; break; }`,
    `${indent}        if (cc === "-" && prevC !== null && !rng && pat.charAt(j + 1) !== "]") { rng = true; j += 1; continue; }`,
    `${indent}        ${l} tSet${cs}, sc${isTs ? ': number | null' : ''};`,
    `${indent}        if (cc === "\\\\") { if (j + 1 >= pat.length) return false; ${c} e2 = parseEsc(j, true); if (e2.bad) return false; tSet = e2.set; sc = e2.sc; j += e2.len; }`,
    `${indent}        else { sc = cc.charCodeAt(0); tSet = mkSet(); addC(tSet, sc); j += 1; }`,
    `${indent}        if (rng) { if (prevC !== null && sc !== null && sc >= prevC) addR(cs2, prevC, sc); else { addC(cs2, 45); for (${l} k = 0; k < 5; k += 1) cs2[k] |= tSet[k]; } prevC = null; rng = false; }`,
    `${indent}        else { for (${l} k = 0; k < 5; k += 1) cs2[k] |= tSet[k]; prevC = sc; }`,
    `${indent}      }`,
    `${indent}      if (!closed) return false;`,
    `${indent}      ${c} fSet = neg ? inv(cs2) : cs2, cls = pat.slice(i, j), wc2 = Boolean(WC[cls]) || isWcSet(fSet);`,
    `${indent}      i = j;`,
    `${indent}      ${c} q2 = readQ(i);`,
    `${indent}      if (q2) { i += q2.len; if (readQ(i)) return false; }`,
    `${indent}      if (!applyAtom(fr, fSet, wc2, q2)) return false;`,
    `${indent}      continue;`,
    `${indent}    }`,
    `${indent}    if (ch === "(") {`,
    `${indent}      if (stack.length > 6) return false;`,
    `${indent}      ${l} la = false;`,
    `${indent}      if (pat.charAt(i + 1) === "?") {`,
    `${indent}        ${c} p2 = pat.charAt(i + 2);`,
    `${indent}        if (p2 === ":") i += 3;`,
    `${indent}        else if (p2 === "=" || p2 === "!") { la = true; i += 3; }`,
    `${indent}        else if (p2 === "<") {`,
    `${indent}          ${c} p3 = pat.charAt(i + 3);`,
    `${indent}          if (p3 === "=" || p3 === "!") { la = true; i += 4; }`,
    `${indent}          else { ${c} nm = /^([A-Za-z_$][A-Za-z0-9_$]*)>/.exec(pat.slice(i + 3)); if (!nm) return false; i += 3 + nm[0].length; }`,
    `${indent}        } else return false;`,
    `${indent}      } else i += 1;`,
    `${indent}      stack.push(mkFr(la));`,
    `${indent}      continue;`,
    `${indent}    }`,
    `${indent}    if (ch === ")") {`,
    `${indent}      if (stack.length <= 1) return false;`,
    `${indent}      ${c} pop = stack.pop()${isTs ? '!' : ''}, par = stack[stack.length - 1];`,
    `${indent}      i += 1;`,
    `${indent}      ${c} pLead = uni(pop.alu, pop.lu), pTrail = uni(pop.atu, pop.tu), pMand = pop.aam && pop.sm, pGrp = pop.gs || cpSet(ALL);`,
    `${indent}      if (!pop.la && pop.gs) par.gs = uni(par.gs, pop.gs);`,
    `${indent}      ${c} q3 = readQ(i);`,
    `${indent}      if (q3) {`,
    `${indent}        if (q3.bad) return false;`,
    `${indent}        i += q3.len;`,
    `${indent}        if (readQ(i)) return false;`,
    `${indent}        if (q3.rep) {`,
    `${indent}          if (pop.la) return false;`,
    `${indent}          ${c} smallOk = !q3.unb && q3.max <= 4 && !pop.a && !pop.uq && pop.qc <= 1 && pop.ms <= 4;`,
    `${indent}          if ((pop.q || pop.a) && !smallOk) return false;`,
    `${indent}          par.q = true; par.qc += 1;`,
    `${indent}          if (q3.unb) {`,
    `${indent}            par.uq = true; par.ms = Infinity;`,
    `${indent}            if (isWcSet(pGrp)) { par.wc += 1; if (par.wc > 2) return false; }`,
    `${indent}            if (ov(par.tu, pGrp)) return false;`,
    `${indent}            if (!par.sm) par.lu = uni(par.lu, pGrp);`,
    `${indent}            if (q3.nul) { par.tu = uni(par.tu, pGrp); } else { par.sm = true; par.tu = cpSet(pGrp); }`,
    `${indent}          } else {`,
    `${indent}            if (q3.sp > par.ms) par.ms = q3.sp;`,
    `${indent}            if (!q3.nul && pMand) { par.sm = true; par.tu = null; }`,
    `${indent}          }`,
    `${indent}        } else {`,
    `${indent}          par.q = true; par.qc += 1;`,
    `${indent}          if (pop.uq) par.uq = true;`,
    `${indent}          if (q3.sp > par.ms) par.ms = q3.sp;`,
    `${indent}          if (pop.ms > par.ms) par.ms = pop.ms;`,
    `${indent}          if (!pop.la) {`,
    `${indent}            if (ov(par.tu, pLead)) return false;`,
    `${indent}            if (!par.sm) par.lu = uni(par.lu, pLead);`,
    `${indent}            if (!q3.nul && pMand) { par.sm = true; par.tu = pTrail; } else { par.tu = uni(par.tu, pTrail); }`,
    `${indent}          }`,
    `${indent}        }`,
    `${indent}      } else {`,
    `${indent}        if (pop.q) par.q = true;`,
    `${indent}        if (pop.uq) par.uq = true;`,
    `${indent}        par.qc += pop.qc;`,
    `${indent}        if (pop.ms > par.ms) par.ms = pop.ms;`,
    `${indent}        if (pop.a && !pop.la) par.a = true;`,
    `${indent}        if (!pop.la) {`,
    `${indent}          if (ov(par.tu, pLead)) return false;`,
    `${indent}          if (!par.sm) par.lu = uni(par.lu, pLead);`,
    `${indent}          if (pMand) { par.sm = true; par.tu = pTrail; } else { par.tu = uni(par.tu, pTrail); }`,
    `${indent}          par.wc += pop.wc;`,
    `${indent}          if (par.wc > 2) return false;`,
    `${indent}        }`,
    `${indent}      }`,
    `${indent}      continue;`,
    `${indent}    }`,
    `${indent}    if (ch === "|") { fr.a = true; fr.alu = uni(fr.alu, fr.lu); fr.atu = uni(fr.atu, fr.tu); fr.aam = fr.aam && fr.sm; fr.sm = false; fr.lu = null; fr.tu = null; fr.wc = 0; i += 1; continue; }`,
    `${indent}    if (ch === "^" || ch === "$") { i += 1; continue; }`,
    `${indent}    if (readQ(i)) return false;`,
    `${indent}    ${c} isDot = ch === ".";`,
    `${indent}    ${c} set3 = isDot ? cpSet(DOT) : mkSet();`,
    `${indent}    if (!isDot) addC(set3, ch.charCodeAt(0));`,
    `${indent}    i += 1;`,
    `${indent}    ${c} q4 = readQ(i);`,
    `${indent}    if (q4) { i += q4.len; if (readQ(i)) return false; }`,
    `${indent}    if (!applyAtom(fr, set3, isDot, q4)) return false;`,
    `${indent}  }`,
    `${indent}  if (stack.length !== 1) return false;`,
    `${indent}  try { return new RegExp(pat).test(str); } ${catchClause}`,
    footer,
  ];
}

const LOGIC_TIMING_FN_HOIST_MIN_LENGTH = 25;

/**
 * Emits `logicLayerTimingFns` for React logic codegen, hoisting any long
 * timing curve string (length > 24, such as sampled `linear(...)` spring curves)
 * that appears 2 or more times into concise local constants (`logicTimingFn_1`, ...).
 * Short values or values used once remain inline as plain string literals.
 */
export function emitLogicLayerTimingFnsLines(
  timingFnMap: Readonly<Record<string, string>>,
  indent = '  ',
): string[] {
  const entries = Object.entries(timingFnMap).sort(([left], [right]) =>\n    left < right ? -1 : left > right ? 1 : 0,\n  );
  if (entries.length === 0) {
    return [`${indent}const logicLayerTimingFns: Record<string, string> = {};`];
  }

  const counts = new Map<string, number>();
  for (const [, value] of entries) {
    if (value.length >= LOGIC_TIMING_FN_HOIST_MIN_LENGTH) {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }

  const hoistedByValue = new Map<string, string>();
  const hoistLines: string[] = [];
  let counter = 0;
  for (const [, value] of entries) {
    if ((counts.get(value) ?? 0) >= 2 && !hoistedByValue.has(value)) {
      counter += 1;
      const ident = `logicTimingFn_${counter}`;
      hoistedByValue.set(value, ident);
      hoistLines.push(`${indent}const ${ident} = ${JSON.stringify(value)};`);
    }
  }

  if (hoistedByValue.size === 0) {
    return [`${indent}const logicLayerTimingFns: Record<string, string> = ${JSON.stringify(Object.fromEntries(entries))};`];
  }

  const pairs = entries.map(([key, value]) => {
    const valueExpr = hoistedByValue.get(value) ?? JSON.stringify(value);
    return `${JSON.stringify(key)}: ${valueExpr}`;
  });
  return [
    ...hoistLines,
    `${indent}const logicLayerTimingFns: Record<string, string> = { ${pairs.join(', ')} };`,
  ];
}

