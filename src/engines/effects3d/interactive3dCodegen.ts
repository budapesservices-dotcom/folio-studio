import type { ComponentDefinition, DesignNode } from '../../core/document/types';
import {
  clampSurface3DInteractive,
  isSurface3DInteractiveActive,
  round3d,
  type NodeSurface3D,
  type Surface3DInteractive,
} from './types';

export interface Surface3DInteractiveAttrMap {
  readonly 'data-folio-tilt3d': '1';
  readonly 'data-folio-tilt3d-max': string;
  readonly 'data-folio-tilt3d-scale': string;
  readonly 'data-folio-tilt3d-glare'?: string;
  readonly 'data-folio-tilt3d-reverse'?: '1';
}

/**
 * Returns sanitized interactive 3D pointer-follow config when enabled, or `null` when disabled.
 */
export function resolveInteractive3DConfig(
  surface3d: NodeSurface3D | undefined,
): Surface3DInteractive | null {
  if (!isSurface3DInteractiveActive(surface3d)) return null;
  return clampSurface3DInteractive(surface3d.interactive);
}

/**
 * Builds deterministic HTML/JSX `data-folio-tilt3d*` attribute key/value pairs
 * ONLY when interactive 3D pointer-follow is enabled (returns `null` when disabled).
 */
export function buildSurface3DInteractiveAttrMap(
  surface3d: NodeSurface3D | undefined,
): Surface3DInteractiveAttrMap | null {
  const cfg = resolveInteractive3DConfig(surface3d);
  if (!cfg) return null;

  const glareAlpha = cfg.glare ? round3d(cfg.glareOpacity / 100) : 0;
  return {
    'data-folio-tilt3d': '1',
    'data-folio-tilt3d-max': String(round3d(cfg.maxTilt)),
    'data-folio-tilt3d-scale': String(round3d(cfg.scaleOnHover)),
    ...(glareAlpha > 0 ? { 'data-folio-tilt3d-glare': String(glareAlpha) } : {}),
    ...(cfg.reverse ? { 'data-folio-tilt3d-reverse': '1' } : {}),
  };
}

/**
 * Formats `data-folio-tilt3d*` attributes for HTML5 / JSX output.
 * Returns an empty array when interactive 3D is inactive (zero diff).
 */
export function buildSurface3DInteractiveMarkupAttrs(
  surface3d: NodeSurface3D | undefined,
): string[] {
  const map = buildSurface3DInteractiveAttrMap(surface3d);
  if (!map) return [];
  const attrs: string[] = [];
  for (const [key, val] of Object.entries(map)) {
    if (val !== undefined) {
      attrs.push(`${key}="${val}"`);
    }
  }
  return attrs;
}

/**
 * Returns true if any visible on-canvas node (including nested component instances)
 * has active interactive 3D pointer-follow enabled.
 */
export function hasAnyInteractive3DNode(
  nodes: readonly DesignNode[],
  componentsById?: ReadonlyMap<string, ComponentDefinition>,
  visitedComponentIds?: ReadonlySet<string>,
): boolean {
  for (const node of nodes) {
    if (node.onCanvas === false) continue;
    if (isSurface3DInteractiveActive(node.surface3d)) {
      return true;
    }
    if (node.type === 'component-instance' && componentsById) {
      const visited = visitedComponentIds ?? new Set<string>();
      if (visited.has(node.componentId)) continue;
      const comp = componentsById.get(node.componentId);
      if (comp) {
        const nextVisited = new Set(visited);
        nextVisited.add(node.componentId);
        if (hasAnyInteractive3DNode(comp.document.nodes, componentsById, nextVisited)) {
          return true;
        }
      }
    }
  }
  return false;
}

/**
 * Generates a tiny, zero-dependency, scoped vanilla JS runtime for Interactive 3D
 * Pointer-Follow Tilt + Dynamic Specular Glare.
 *
 * Non-destructive architecture:
 * - NEVER writes `el.style.transform` (preserves 2D rotation, constraints, animations, static tilt).
 * - ONLY updates CSS custom properties (`--f3d-rx`, `--f3d-ry`, `--f3d-sc`, `--f3d-gx`, `--f3d-gy`, `--f3d-go`)
 *   and toggles `data-folio-tilt3d-active`.
 * - Respects `prefers-reduced-motion: reduce` and throttles updates with `requestAnimationFrame`.
 */
export function buildInteractive3DTiltScriptLines(indent = ''): string[] {
  const raw = [
    '(function(){',
    '  if (typeof window === "undefined" || typeof document === "undefined") return;',
    '  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;',
    '  var els = document.querySelectorAll("[data-folio-tilt3d]");',
    '  if (!els.length) return;',
    '  var clamp = function(v, min, max){ return v < min ? min : (v > max ? max : v); };',
    '  var round = function(v){ return Math.round(v * 100) / 100; };',
    '  els.forEach(function(el){',
    '    if (el.getAttribute("data-folio-tilt3d-bound") === "1") return;',
    '    el.setAttribute("data-folio-tilt3d-bound", "1");',
    '    var maxTilt = parseFloat(el.getAttribute("data-folio-tilt3d-max") || "14") || 14;',
    '    var scale = parseFloat(el.getAttribute("data-folio-tilt3d-scale") || "1.03") || 1;',
    '    var glare = parseFloat(el.getAttribute("data-folio-tilt3d-glare") || "0") || 0;',
    '    var dir = el.getAttribute("data-folio-tilt3d-reverse") === "1" ? -1 : 1;',
    '    var rafId = 0;',
    '    var pending = null;',
    '    var apply = function(pt){',
    '      var rect = el.getBoundingClientRect();',
    '      if (!rect || rect.width <= 0 || rect.height <= 0) return;',
    '      var nx = clamp((pt.x - rect.left) / rect.width, 0, 1);',
    '      var ny = clamp((pt.y - rect.top) / rect.height, 0, 1);',
    '      var rx = round((0.5 - ny) * 2 * maxTilt * dir);',
    '      var ry = round((nx - 0.5) * 2 * maxTilt * dir);',
    '      el.style.setProperty("--f3d-rx", rx + "deg");',
    '      el.style.setProperty("--f3d-ry", ry + "deg");',
    '      el.style.setProperty("--f3d-sc", String(scale));',
    '      el.style.setProperty("--f3d-gx", round(nx * 100) + "%");',
    '      el.style.setProperty("--f3d-gy", round(ny * 100) + "%");',
    '      el.style.setProperty("--f3d-go", String(glare));',
    '    };',
    '    var reset = function(){',
    '      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }',
    '      pending = null;',
    '      el.removeAttribute("data-folio-tilt3d-active");',
    '      el.style.setProperty("--f3d-rx", "0deg");',
    '      el.style.setProperty("--f3d-ry", "0deg");',
    '      el.style.setProperty("--f3d-sc", "1");',
    '      el.style.setProperty("--f3d-gx", "50%");',
    '      el.style.setProperty("--f3d-gy", "50%");',
    '      el.style.setProperty("--f3d-go", "0");',
    '    };',
    '    var onMove = function(e){',
    '      el.setAttribute("data-folio-tilt3d-active", "true");',
    '      pending = { x: e.clientX, y: e.clientY };',
    '      if (!rafId) {',
    '        rafId = requestAnimationFrame(function(){',
    '          rafId = 0;',
    '          if (pending) apply(pending);',
    '        });',
    '      }',
    '    };',
    '    el.addEventListener("pointerenter", onMove);',
    '    el.addEventListener("pointermove", onMove);',
    '    el.addEventListener("pointerleave", reset);',
    '    el.addEventListener("pointercancel", reset);',
    '  });',
    '})();',
  ];
  return indent ? raw.map((line) => `${indent}${line}`) : raw;
}

/**
 * Generates the self-contained React TypeScript hook (`src/motion/useFolioInteractive3D.ts`)
 * that attaches the exact same non-destructive CSS variable pointer-follow controller
 * with proper React `useEffect` teardown cleanup.
 */
export function buildFolioInteractive3DHookSource(): string {
  return [
    "import { useEffect } from 'react';",
    '',
    '/**',
    ' * FOLIO Studio Interactive 3D Pointer-Follow Tilt & Dynamic Specular Glare runtime.',
    ' * Updates only `--f3d-*` CSS custom properties via `requestAnimationFrame` (never overwrites `style.transform`)',
    ' * and automatically respects `prefers-reduced-motion: reduce`.',
    ' */',
    'export function useFolioInteractive3D(): void {',
    '  useEffect(() => {',
    '    if (typeof window === "undefined" || typeof document === "undefined") return;',
    '    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;',
    '    const els = Array.from(document.querySelectorAll<HTMLElement>("[data-folio-tilt3d]"));',
    '    if (els.length === 0) return;',
    '    const clamp = (v: number, min: number, max: number) => (v < min ? min : v > max ? max : v);',
    '    const round = (v: number) => Math.round(v * 100) / 100;',
    '    const cleanups: Array<() => void> = [];',
    '',
    '    for (const el of els) {',
    '      const maxTilt = parseFloat(el.getAttribute("data-folio-tilt3d-max") || "14") || 14;',
    '      const scale = parseFloat(el.getAttribute("data-folio-tilt3d-scale") || "1.03") || 1;',
    '      const glare = parseFloat(el.getAttribute("data-folio-tilt3d-glare") || "0") || 0;',
    '      const dir = el.getAttribute("data-folio-tilt3d-reverse") === "1" ? -1 : 1;',
    '      let rafId = 0;',
    '      let pending: { x: number; y: number } | null = null;',
    '',
    '      const apply = (pt: { x: number; y: number }) => {',
    '        const rect = el.getBoundingClientRect();',
    '        if (!rect || rect.width <= 0 || rect.height <= 0) return;',
    '        const nx = clamp((pt.x - rect.left) / rect.width, 0, 1);',
    '        const ny = clamp((pt.y - rect.top) / rect.height, 0, 1);',
    '        const rx = round((0.5 - ny) * 2 * maxTilt * dir);',
    '        const ry = round((nx - 0.5) * 2 * maxTilt * dir);',
    '        el.style.setProperty("--f3d-rx", `${rx}deg`);',
    '        el.style.setProperty("--f3d-ry", `${ry}deg`);',
    '        el.style.setProperty("--f3d-sc", String(scale));',
    '        el.style.setProperty("--f3d-gx", `${round(nx * 100)}%`);',
    '        el.style.setProperty("--f3d-gy", `${round(ny * 100)}%`);',
    '        el.style.setProperty("--f3d-go", String(glare));',
    '      };',
    '',
    '      const reset = () => {',
    '        if (rafId) {',
    '          cancelAnimationFrame(rafId);',
    '          rafId = 0;',
    '        }',
    '        pending = null;',
    '        el.removeAttribute("data-folio-tilt3d-active");',
    '        el.style.setProperty("--f3d-rx", "0deg");',
    '        el.style.setProperty("--f3d-ry", "0deg");',
    '        el.style.setProperty("--f3d-sc", "1");',
    '        el.style.setProperty("--f3d-gx", "50%");',
    '        el.style.setProperty("--f3d-gy", "50%");',
    '        el.style.setProperty("--f3d-go", "0");',
    '      };',
    '',
    '      const onMove = (e: PointerEvent) => {',
    '        el.setAttribute("data-folio-tilt3d-active", "true");',
    '        pending = { x: e.clientX, y: e.clientY };',
    '        if (!rafId) {',
    '          rafId = requestAnimationFrame(() => {',
    '            rafId = 0;',
    '            if (pending) apply(pending);',
    '          });',
    '        }',
    '      };',
    '',
    '      el.addEventListener("pointerenter", onMove);',
    '      el.addEventListener("pointermove", onMove);',
    '      el.addEventListener("pointerleave", reset);',
    '      el.addEventListener("pointercancel", reset);',
    '      cleanups.push(() => {',
    '        if (rafId) cancelAnimationFrame(rafId);',
    '        el.removeEventListener("pointerenter", onMove);',
    '        el.removeEventListener("pointermove", onMove);',
    '        el.removeEventListener("pointerleave", reset);',
    '        el.removeEventListener("pointercancel", reset);',
    '      });',
    '    }',
    '',
    '    return () => {',
    '      for (const cleanup of cleanups) cleanup();',
    '    };',
    '  }, []);',
    '}',
    '',
  ].join('\n');
}
