/**
 * Folio Node Logic — Unified Set Layer Transition, Easing, Spring Physics & Transform Engine.
 *
 * Single source of truth shared across:
 * - Headless Prototype Runtime (`runtime.ts`)
 * - Studio Canvas Simulator (`NodeLogicWorkspace.tsx`)
 * - Live Preview Micro-Runtime (`codegen.ts`)
 * - React TSX Compiler (`codegen.ts` + `reactCompiler.ts`)
 *
 * Reuses `src/engines/animation/easing.ts` directly for all standard/cubic/back/
 * bounce/elastic/spring presets and provides an analytical damped harmonic
 * oscillator for configurable physical Spring parameters (`stiffness`, `damping`, `mass`).
 */

import type { AnimationEasingPreset, CubicBezierEasing } from '../../core/document/types';
import {
  evaluateEasing,
  getEasingPresetDefinition,
  toCssTimingFunction,
} from '../animation/easing';
import { sanitizeCssTransformValue } from '../codegen/sanitize';
import {
  parseCssTransformForVisual,
  serializeVisualTransformToCss,
  type TransformVisualValues,
} from './transformValue';

export interface LayerSpringParams {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

export const DEFAULT_LAYER_SPRING_PARAMS: LayerSpringParams = Object.freeze({
  stiffness: 260,
  damping: 22,
  mass: 1,
});

export interface SetLayerEasingOption {
  readonly id: string;
  readonly label: string;
  readonly group: 'standard' | 'cubic' | 'expressive' | 'spring';
}

export const SET_LAYER_EASING_OPTIONS: readonly SetLayerEasingOption[] = Object.freeze([
  { id: 'ease-out', label: 'Ease Out', group: 'standard' },
  { id: 'ease-in-out', label: 'Ease In-Out', group: 'standard' },
  { id: 'ease-in', label: 'Ease In', group: 'standard' },
  { id: 'ease', label: 'Ease (CSS Default)', group: 'standard' },
  { id: 'linear', label: 'Linear', group: 'standard' },
  { id: 'ease-out-cubic', label: 'Ease Out Cubic', group: 'cubic' },
  { id: 'ease-in-cubic', label: 'Ease In Cubic', group: 'cubic' },
  { id: 'ease-in-out-cubic', label: 'Ease In-Out Cubic', group: 'cubic' },
  { id: 'ease-out-back', label: 'Ease Out Back (Overshoot)', group: 'expressive' },
  { id: 'ease-in-back', label: 'Ease In Back (Anticipation)', group: 'expressive' },
  { id: 'bounce-out', label: 'Bounce Out', group: 'expressive' },
  { id: 'elastic-out', label: 'Elastic Out', group: 'expressive' },
  { id: 'spring', label: 'Spring (Physics)', group: 'spring' },
  { id: 'spring-gentle', label: 'Spring Gentle', group: 'spring' },
  { id: 'spring-snappy', label: 'Spring Snappy', group: 'spring' },
  { id: 'spring-bouncy', label: 'Spring Bouncy', group: 'spring' },
  { id: 'spring-stiff', label: 'Spring Stiff', group: 'spring' },
  { id: 'spring-wobbly', label: 'Spring Wobbly', group: 'spring' },
  { id: 'spring-heavy', label: 'Spring Heavy', group: 'spring' },
]);

export interface LayerPropertyTransitionSpec {
  readonly property: string;
  readonly durationMs: number;
  readonly easing: string;
  readonly spring?: LayerSpringParams;
  readonly fromValue?: unknown;
  readonly toValue?: unknown;
  readonly cssTimingFunction: string;
}

export interface TransformValidationResult {
  readonly valid: boolean;
  readonly value: string;
  readonly reason?: string;
}

const MAX_TRANSITION_MS = 5000;

const CSS_EASE_BEZIER: CubicBezierEasing = {
  type: 'cubic-bezier',
  p1: [0.25, 0.1],
  p2: [0.25, 1],
};

const VALID_CSS_TRANSFORM_FUNCTIONS = new Set([
  'translate',
  'translatex',
  'translatey',
  'translatez',
  'translate3d',
  'rotate',
  'rotatex',
  'rotatey',
  'rotatez',
  'rotate3d',
  'scale',
  'scalex',
  'scaley',
  'scalez',
  'scale3d',
  'skew',
  'skewx',
  'skewy',
  'matrix',
  'matrix3d',
  'perspective',
]);

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

function roundDecimal(value: number, decimals = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, decimals);
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function normalizeTransitionDurationMs(raw: unknown): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(MAX_TRANSITION_MS, Math.round(num));
}

const SET_LAYER_EASING_ALIAS_TO_ANIMATION: Readonly<Record<string, AnimationEasingPreset>> = {
  'ease-out-back': 'overshoot-out',
  'ease-in-back': 'back-in',
  'ease-in-out-back': 'back-in-out',
};

function resolveAnimationPresetId(normalized: string): AnimationEasingPreset {
  return SET_LAYER_EASING_ALIAS_TO_ANIMATION[normalized] ?? (normalized as AnimationEasingPreset);
}

export function normalizeSetLayerEasing(raw: unknown): string {
  if (typeof raw !== 'string') return 'ease-out';
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return 'ease-out';
  if (trimmed === 'ease' || trimmed === 'spring') return trimmed;
  if (Object.prototype.hasOwnProperty.call(SET_LAYER_EASING_ALIAS_TO_ANIMATION, trimmed)) {
    return trimmed;
  }
  if (getEasingPresetDefinition(trimmed as AnimationEasingPreset)) return trimmed;
  return 'ease-out';
}

export function resolveLayerSpringParams(
  data: Readonly<Record<string, unknown>> | undefined,
): LayerSpringParams {
  const stiffnessRaw = data ? Number(data.springStiffness) : NaN;
  const dampingRaw = data ? Number(data.springDamping) : NaN;
  const massRaw = data ? Number(data.springMass) : NaN;
  return {
    stiffness: Number.isFinite(stiffnessRaw)
      ? clamp(stiffnessRaw, 10, 2000)
      : DEFAULT_LAYER_SPRING_PARAMS.stiffness,
    damping: Number.isFinite(dampingRaw)
      ? clamp(dampingRaw, 1, 200)
      : DEFAULT_LAYER_SPRING_PARAMS.damping,
    mass: Number.isFinite(massRaw)
      ? clamp(massRaw, 0.1, 20)
      : DEFAULT_LAYER_SPRING_PARAMS.mass,
  };
}

/**
 * Analytical solution to the damped harmonic spring ODE:
 *   m * x''(t) + c * x'(t) + k * (x(t) - 1) = 0,  x(0) = 0, x'(0) = 0
 *
 * Handles underdamped (overshoot), critically damped, and overdamped regimes.
 * Smoothly settles to exact 0 at rawT <= 0 and exact 1 at rawT >= 1.
 */
export function evaluatePhysicalSpring(
  rawT: number,
  params: LayerSpringParams = DEFAULT_LAYER_SPRING_PARAMS,
  durationMs = 500,
): number {
  if (!Number.isFinite(rawT) || rawT <= 0) return 0;
  if (rawT >= 1) return 1;

  const k = clamp(params.stiffness, 10, 2000);
  const c = clamp(params.damping, 1, 200);
  const m = clamp(params.mass, 0.1, 20);
  const durationSec = Math.max(0.15, (Number.isFinite(durationMs) && durationMs > 0 ? durationMs : 500) / 1000);

  const omega0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));

  const sampleRaw = (tau: number): number => {
    if (tau <= 0) return 0;
    if (zeta < 0.9999) {
      const omegaD = omega0 * Math.sqrt(1 - zeta * zeta);
      const decay = Math.exp(-zeta * omega0 * tau);
      return 1 - decay * (Math.cos(omegaD * tau) + ((zeta * omega0) / omegaD) * Math.sin(omegaD * tau));
    }
    if (zeta <= 1.0001) {
      const decay = Math.exp(-omega0 * tau);
      return 1 - decay * (1 + omega0 * tau);
    }
    const sq = Math.sqrt(zeta * zeta - 1);
    const r1 = -omega0 * (zeta - sq);
    const r2 = -omega0 * (zeta + sq);
    return 1 + (r2 * Math.exp(r1 * tau) - r1 * Math.exp(r2 * tau)) / (r1 - r2);
  };

  const tau = rawT * durationSec;
  const val = sampleRaw(tau);
  const endVal = sampleRaw(durationSec);
  // Smooth cubic endpoint compensation ensures exact f(1)=1 while preserving physical overshoot.
  return val + (1 - endVal) * rawT * rawT * rawT;
}

/**
 * Evaluates eased transition progress for any supported `Set Layer` easing preset
 * or physical spring configuration.
 *
 * Guarantees exact 0 at rawT <= 0 and exact 1 at rawT >= 1 while preserving
 * authentic overshoot for back, bounce, elastic, and spring curves.
 */
export function evaluateLayerTransitionProgress(
  rawT: number,
  easing: string,
  spring?: LayerSpringParams,
  durationMs = 500,
): number {
  if (!Number.isFinite(rawT) || rawT <= 0) return 0;
  if (rawT >= 1) return 1;

  const normalized = normalizeSetLayerEasing(easing);
  if (normalized === 'linear') return rawT;
  if (normalized === 'ease') {
    return evaluateEasing(CSS_EASE_BEZIER, rawT);
  }
  if (normalized === 'spring') {
    return evaluatePhysicalSpring(rawT, spring ?? DEFAULT_LAYER_SPRING_PARAMS, durationMs);
  }
  return evaluateEasing(resolveAnimationPresetId(normalized), rawT);
}

/**
 * Generates an accurate CSS timing function string (`cubic-bezier(...)`, `linear`,
 * or sampled CSS `linear(...)` for physics spring / bounce / elastic curves).
 */
export function buildLayerCssTimingFunction(
  easing: string,
  spring?: LayerSpringParams,
  durationMs = 500,
  samples = 24,
): string {
  const normalized = normalizeSetLayerEasing(easing);
  if (normalized === 'linear') return 'linear';
  if (normalized === 'ease') return 'cubic-bezier(0.25, 0.1, 0.25, 1)';
  if (normalized === 'spring') {
    const stops: string[] = [];
    const safeSamples = Math.max(8, Math.min(48, Math.round(samples)));
    for (let i = 0; i <= safeSamples; i += 1) {
      const t = i / safeSamples;
      const y = evaluatePhysicalSpring(t, spring ?? DEFAULT_LAYER_SPRING_PARAMS, durationMs);
      stops.push(String(roundDecimal(y, 4)));
    }
    return `linear(${stops.join(', ')})`;
  }
  return toCssTimingFunction(resolveAnimationPresetId(normalized));
}

export function buildLayerPropertyTransitionSpec(
  property: string,
  data: Readonly<Record<string, unknown>>,
  fromValue?: unknown,
  toValue?: unknown,
): LayerPropertyTransitionSpec | undefined {
  const durationMs = normalizeTransitionDurationMs(data.transitionMs);
  if (durationMs <= 0) return undefined;
  const easing = normalizeSetLayerEasing(data.transitionEasing);
  const spring = easing === 'spring' ? resolveLayerSpringParams(data) : undefined;
  return {
    property,
    durationMs,
    easing,
    ...(spring ? { spring } : {}),
    fromValue,
    toValue,
    cssTimingFunction: buildLayerCssTimingFunction(easing, spring, durationMs),
  };
}

/**
 * Strictly validates that a CSS `transform` value is either empty/`"none"` or a
 * well-formed sequence of valid CSS transform functions (e.g. `translateX(40px) rotate(15deg)`).
 * Rejects accidental pipeline value leakage such as `"true"`, `"false"`, `"0.5"`, or `"#ff0000"`.
 */
export function validateAndSanitizeTransform(raw: string): TransformValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, value: '' };
  if (trimmed.toLowerCase() === 'none') return { valid: true, value: 'none' };

  const sanitized = sanitizeCssTransformValue(trimmed);
  if (!sanitized) {
    return { valid: false, value: '', reason: 'Blocked unsafe CSS transform expression.' };
  }

  let cursor = 0;
  let functionCount = 0;
  const len = sanitized.length;

  while (cursor < len) {
    while (cursor < len && /\s/.test(sanitized[cursor])) cursor += 1;
    if (cursor >= len) break;

    const nameStart = cursor;
    while (cursor < len && /[a-zA-Z0-9_-]/.test(sanitized[cursor])) cursor += 1;
    const fnName = sanitized.slice(nameStart, cursor).toLowerCase();
    if (!fnName || !VALID_CSS_TRANSFORM_FUNCTIONS.has(fnName)) {
      return {
        valid: false,
        value: '',
        reason: `Invalid CSS transform function "${sanitized.slice(nameStart, Math.min(len, nameStart + 24))}".`,
      };
    }

    while (cursor < len && /\s/.test(sanitized[cursor])) cursor += 1;
    if (cursor >= len || sanitized[cursor] !== '(') {
      return {
        valid: false,
        value: '',
        reason: `CSS transform function "${fnName}" is missing parentheses.`,
      };
    }

    cursor += 1; // skip '('
    const argStart = cursor;
    let depth = 1;
    while (cursor < len && depth > 0) {
      const ch = sanitized[cursor];
      if (ch === '(') depth += 1;
      else if (ch === ')') depth -= 1;
      cursor += 1;
    }
    if (depth !== 0) {
      return {
        valid: false,
        value: '',
        reason: `CSS transform function "${fnName}" has unbalanced parentheses.`,
      };
    }

    const argBody = sanitized.slice(argStart, cursor - 1).trim();
    if (!argBody || !/^[0-9a-zA-Z.%+\-,/\s()]+$/.test(argBody)) {
      return {
        valid: false,
        value: '',
        reason: `CSS transform function "${fnName}" has invalid arguments.`,
      };
    }

    functionCount += 1;
  }

  if (functionCount === 0) {
    return {
      valid: false,
      value: '',
      reason: 'Transform value must use CSS transform functions like translateX(40px), rotate(15deg), or scale(1.1).',
    };
  }

  return { valid: true, value: sanitized };
}

interface ExplicitTransformAxes {
  readonly translateX: boolean;
  readonly translateY: boolean;
  readonly rotate: boolean;
  readonly scaleX: boolean;
  readonly scaleY: boolean;
}

function detectExplicitTransformAxes(raw: string): ExplicitTransformAxes {
  let translateX = false;
  let translateY = false;
  let rotate = false;
  let scaleX = false;
  let scaleY = false;
  const tokenRe = /([a-zA-Z0-9_-]+)\s*\(([^()]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(raw)) !== null) {
    const fn = match[1].toLowerCase();
    const args = match[2].split(',').map((s) => s.trim()).filter(Boolean);
    if (fn === 'translate') {
      translateX = true;
      if (args.length >= 2) translateY = true;
    } else if (fn === 'translatex') {
      translateX = true;
    } else if (fn === 'translatey') {
      translateY = true;
    } else if (fn === 'rotate' || fn === 'rotatez') {
      rotate = true;
    } else if (fn === 'scale') {
      scaleX = true;
      scaleY = true;
    } else if (fn === 'scalex') {
      scaleX = true;
    } else if (fn === 'scaley') {
      scaleY = true;
    }
  }
  return { translateX, translateY, rotate, scaleX, scaleY };
}

/** Parses supported Node Logic transforms once into numeric Visual Mode channels. */
export function parseTransformChannels(
  raw: string | undefined | null,
): TransformVisualValues | undefined {
  const source = raw ?? '';
  let lastRank = -1;
  const tokenRe = /([a-zA-Z0-9_-]+)\s*\(([^()]*)\)/g;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(source)) !== null) {
    const fn = match[1].toLowerCase();
    const rank = fn === 'translate' || fn === 'translatex' || fn === 'translatey'
      ? 0
      : fn === 'rotate' || fn === 'rotatez'
        ? 1
        : fn === 'scale' || fn === 'scalex' || fn === 'scaley'
          ? 2
          : -1;
    // Transform order is significant in CSS. Only the canonical translate -> rotate -> scale
    // order has a lossless representation in the independent numeric channels.
    if (rank < 0 || rank < lastRank) return undefined;
    lastRank = rank;
  }
  const parsed = parseCssTransformForVisual(source);
  return parsed.supported ? parsed.values : undefined;
}

/** Composes a Set Layer transform by numeric axis; unsupported CSS returns undefined. */
export function composeSamePassTransformChannels(
  existing: TransformVisualValues | undefined,
  incoming: string,
): TransformVisualValues | undefined {
  const nextText = incoming.trim();
  if (!nextText || nextText.toLowerCase() === 'none') {
    return {
      translateX: 0,
      translateY: 0,
      rotate: 0,
      scaleX: 1,
      scaleY: 1,
      uniformScale: true,
    };
  }
  const parsedNext = parseCssTransformForVisual(nextText);
  if (!parsedNext.supported) return undefined;
  const previous = existing ?? {
    translateX: 0,
    translateY: 0,
    rotate: 0,
    scaleX: 1,
    scaleY: 1,
    uniformScale: true,
  };
  const next = parsedNext.values;
  const axes = detectExplicitTransformAxes(nextText);
  const scaleX = axes.scaleX ? next.scaleX : previous.scaleX;
  const scaleY = axes.scaleY ? next.scaleY : previous.scaleY;
  return {
    translateX: axes.translateX ? next.translateX : previous.translateX,
    translateY: axes.translateY ? next.translateY : previous.translateY,
    rotate: axes.rotate ? next.rotate : previous.rotate,
    scaleX,
    scaleY,
    uniformScale: Math.abs(scaleX - scaleY) < 0.0005,
  };
}

/** Interpolates already-parsed numeric channels; no CSS token parsing occurs per frame. */
export function interpolateTransformChannels(
  from: TransformVisualValues | undefined,
  to: TransformVisualValues | undefined,
  easedProgress: number,
  rawProgress = easedProgress,
  reusableOutput?: TransformVisualValues,
): TransformVisualValues | undefined {
  if (!from || !to) return undefined;
  if (rawProgress <= 0) return from;
  if (rawProgress >= 1) return to;
  const scaleX = from.scaleX + (to.scaleX - from.scaleX) * easedProgress;
  const scaleY = from.scaleY + (to.scaleY - from.scaleY) * easedProgress;
  const output = (reusableOutput ?? {}) as {
    translateX: number;
    translateY: number;
    rotate: number;
    scaleX: number;
    scaleY: number;
    uniformScale: boolean;
  };
  output.translateX = from.translateX + (to.translateX - from.translateX) * easedProgress;
  output.translateY = from.translateY + (to.translateY - from.translateY) * easedProgress;
  output.rotate = from.rotate + (to.rotate - from.rotate) * easedProgress;
  output.scaleX = scaleX;
  output.scaleY = scaleY;
  output.uniformScale = Math.abs(scaleX - scaleY) < 0.0005;
  return output;
}

/**
 * Composes two CSS transform strings targeting the same layer within the SAME
 * execution pass (e.g. `Set Layer 1: translateX(60px)` followed by
 * `Set Layer 2: rotate(25deg)` -> `translateX(60px) rotate(25deg)`), while
 * allowing explicit same-axis overrides (`translateX(60px)` + `translateX(120px)`
 * -> `translateX(120px)`) and explicit resets (`""` or `"none"`).
 */
export function composeSamePassTransform(
  existing: string | undefined,
  incoming: string,
): string {
  const nextTrim = incoming.trim();
  if (!nextTrim || nextTrim.toLowerCase() === 'none') return nextTrim;
  const prevTrim = typeof existing === 'string' ? existing.trim() : '';
  if (!prevTrim || prevTrim.toLowerCase() === 'none') return nextTrim;

  const parsedPrev = parseCssTransformForVisual(prevTrim);
  const parsedNext = parseCssTransformForVisual(nextTrim);
  if (parsedPrev.supported && parsedNext.supported) {
    const axes = detectExplicitTransformAxes(nextTrim);
    const mergedX = axes.translateX ? parsedNext.values.translateX : parsedPrev.values.translateX;
    const mergedY = axes.translateY ? parsedNext.values.translateY : parsedPrev.values.translateY;
    const mergedRot = axes.rotate ? parsedNext.values.rotate : parsedPrev.values.rotate;
    const mergedSx = axes.scaleX ? parsedNext.values.scaleX : parsedPrev.values.scaleX;
    const mergedSy = axes.scaleY ? parsedNext.values.scaleY : parsedPrev.values.scaleY;
    const merged: TransformVisualValues = {
      translateX: mergedX,
      translateY: mergedY,
      rotate: mergedRot,
      scaleX: mergedSx,
      scaleY: mergedSy,
      uniformScale: Math.abs(mergedSx - mergedSy) < 0.0005,
    };
    return serializeVisualTransformToCss(merged);
  }

  if (prevTrim === nextTrim) return nextTrim;
  return `${prevTrim} ${nextTrim}`;
}

/**
 * Interpolates two CSS transform strings at an eased progress value (supporting
 * overshoot values outside `[0, 1]` for spring / back / elastic curves).
 */
export function interpolateTransformString(
  fromCss: string | undefined | null,
  toCss: string | undefined | null,
  easedProgress: number,
  rawProgress = easedProgress,
): string {
  if (rawProgress <= 0) {
    return typeof fromCss === 'string' ? fromCss : '';
  }
  if (rawProgress >= 1) {
    return typeof toCss === 'string' ? toCss : '';
  }

  const parsedFrom = parseCssTransformForVisual(fromCss ?? '');
  const parsedTo = parseCssTransformForVisual(toCss ?? '');
  if (!parsedFrom.supported || !parsedTo.supported) {
    return easedProgress >= 0.5 ? (toCss ?? '') : (fromCss ?? '');
  }

  const a = parsedFrom.values;
  const b = parsedTo.values;
  const lerp = (start: number, end: number) => start + (end - start) * easedProgress;

  const nextSx = lerp(a.scaleX, b.scaleX);
  const nextSy = lerp(a.scaleY, b.scaleY);
  const interpolated: TransformVisualValues = {
    translateX: lerp(a.translateX, b.translateX),
    translateY: lerp(a.translateY, b.translateY),
    rotate: lerp(a.rotate, b.rotate),
    scaleX: nextSx,
    scaleY: nextSy,
    uniformScale: Math.abs(nextSx - nextSy) < 0.0005,
  };
  return serializeVisualTransformToCss(interpolated);
}

export function interpolateOpacityValue(
  fromOpacity: number,
  toOpacity: number,
  easedProgress: number,
  rawProgress = easedProgress,
): number {
  if (rawProgress <= 0) return clamp(fromOpacity, 0, 1);
  if (rawProgress >= 1) return clamp(toOpacity, 0, 1);
  return roundDecimal(clamp(fromOpacity + (toOpacity - fromOpacity) * easedProgress, 0, 1), 4);
}

interface ParsedRgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function parseColorToRgba(raw: string | undefined | null): ParsedRgba | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };

  const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);
  if (hex) {
    const h = hex[1];
    if (h.length === 3 || h.length === 4) {
      const r = parseInt(h[0] + h[0], 16);
      const g = parseInt(h[1] + h[1], 16);
      const b = parseInt(h[2] + h[2], 16);
      const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1;
      return { r, g, b, a };
    }
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    return { r, g, b, a };
  }

  const rgb = /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(s);
  if (rgb) {
    return {
      r: clamp(Number(rgb[1]), 0, 255),
      g: clamp(Number(rgb[2]), 0, 255),
      b: clamp(Number(rgb[3]), 0, 255),
      a: rgb[4] !== undefined ? clamp(Number(rgb[4]), 0, 1) : 1,
    };
  }
  return null;
}

export function interpolateFillColor(
  fromColor: string | undefined | null,
  toColor: string | undefined | null,
  easedProgress: number,
  rawProgress = easedProgress,
): string {
  if (rawProgress <= 0) return typeof fromColor === 'string' ? fromColor : '';
  if (rawProgress >= 1) return typeof toColor === 'string' ? toColor : '';
  const a = parseColorToRgba(fromColor);
  const b = parseColorToRgba(toColor);
  if (!a || !b) {
    return easedProgress >= 0.5 ? (toColor ?? '') : (fromColor ?? '');
  }
  const r = Math.round(clamp(a.r + (b.r - a.r) * easedProgress, 0, 255));
  const g = Math.round(clamp(a.g + (b.g - a.g) * easedProgress, 0, 255));
  const bl = Math.round(clamp(a.b + (b.b - a.b) * easedProgress, 0, 255));
  const al = roundDecimal(clamp(a.a + (b.a - a.a) * easedProgress, 0, 1), 3);
  if (al >= 0.999) {
    const toHex = (n: number) => n.toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(bl)}`;
  }
  return `rgba(${r}, ${g}, ${bl}, ${al})`;
}

/**
 * Maps a `Set Layer` logical property to the corresponding CSS property name(s)
 * for per-property CSS `transition` composition in React TSX export.
 */
export function mapSetLayerPropertyToCssTransitionProps(
  property: string,
  nodeType?: string,
): readonly string[] {
  switch (property) {
    case 'transform':
      return ['transform'];
    case 'opacity':
      return ['opacity'];
    case 'fill':
      return nodeType === 'text' ? ['color'] : nodeType === 'path' ? ['fill'] : ['background-color', 'background'];
    case 'disabled':
      return ['opacity'];
    default:
      return [];
  }
}

/**
 * Emits a self-contained, zero-`eval`, sandbox-safe ES5 transition & transform
 * engine for Live Preview (`codegen.ts`), mathematically synchronized with
 * `evaluateLayerTransitionProgress`, `validateAndSanitizeTransform`,
 * `composeSamePassTransform`, and `interpolateTransformString`.
 */
export function emitPreviewTransitionEngineLines(indent = '  '): string[] {
  const i = indent;
  return [
    `${i}var LAYER_BEZIER_MAP = {`,
    `${i}  "ease": [0.25, 0.1, 0.25, 1],`,
    `${i}  "ease-in": [0.42, 0, 1, 1],`,
    `${i}  "ease-out": [0, 0, 0.58, 1],`,
    `${i}  "ease-in-out": [0.42, 0, 0.58, 1],`,
    `${i}  "ease-in-cubic": [0.32, 0, 0.67, 0],`,
    `${i}  "ease-out-cubic": [0.33, 1, 0.68, 1],`,
    `${i}  "ease-in-out-cubic": [0.65, 0, 0.35, 1],`,
    `${i}  "ease-in-back": [0.36, 0, 0.66, -0.56],`,
    `${i}  "back-in": [0.36, 0, 0.66, -0.56],`,
    `${i}  "ease-out-back": [0.34, 1.56, 0.64, 1],`,
    `${i}  "overshoot-out": [0.34, 1.56, 0.64, 1],`,
    `${i}  "ease-in-out-back": [0.68, -0.6, 0.32, 1.6],`,
    `${i}  "back-in-out": [0.68, -0.6, 0.32, 1.6]`,
    `${i}};`,
    `${i}var LAYER_SPRING_PRESETS = {`,
    `${i}  "spring-gentle": [4.8, Math.PI * 1.65],`,
    `${i}  "spring-snappy": [8.2, Math.PI * 2.2],`,
    `${i}  "spring-bouncy": [4.1, Math.PI * 3.6],`,
    `${i}  "spring-stiff": [9.6, Math.PI * 3.2],`,
    `${i}  "spring-wobbly": [3.0, Math.PI * 5.0],`,
    `${i}  "spring-heavy": [5.2, Math.PI * 1.45]`,
    `${i}};`,
    `${i}var VALID_TR_FNS = { translate:1, translatex:1, translatey:1, translatez:1, translate3d:1, rotate:1, rotatex:1, rotatey:1, rotatez:1, rotate3d:1, scale:1, scalex:1, scaley:1, scalez:1, scale3d:1, skew:1, skewx:1, skewy:1, matrix:1, matrix3d:1, perspective:1 };`,
    `${i}function solveBezierEasing(x, x1, y1, x2, y2) {`,
    `${i}  if (x <= 0) return 0; if (x >= 1) return 1;`,
    `${i}  function sample(u, a, b) { var inv = 1 - u; return 3 * inv * inv * u * a + 3 * inv * u * u * b + u * u * u; }`,
    `${i}  function deriv(u, a, b) { var inv = 1 - u; return 3 * inv * inv * a + 6 * inv * u * (b - a) + 3 * u * u * (1 - b); }`,
    `${i}  var u = x;`,
    `${i}  for (var it = 0; it < 6; it++) { var err = sample(u, x1, x2) - x; if (Math.abs(err) < 1e-6) break; var d = deriv(u, x1, x2); if (Math.abs(d) < 1e-6) break; u = Math.max(0, Math.min(1, u - err / d)); }`,
    `${i}  var lo = 0, hi = 1;`,
    `${i}  for (var bi = 0; bi < 10; bi++) { var cur = sample(u, x1, x2); if (Math.abs(cur - x) < 1e-6) break; if (cur < x) lo = u; else hi = u; u = (lo + hi) * 0.5; }`,
    `${i}  return sample(u, y1, y2);`,
    `${i}}`,
    `${i}function evalDampedPreset(t, decay, omega) {`,
    `${i}  if (t <= 0) return 0; if (t >= 1) return 1;`,
    `${i}  var raw = function (u) { return 1 - Math.exp(-decay * u) * Math.cos(omega * u); };`,
    `${i}  var endV = raw(1);`,
    `${i}  return Math.abs(endV) < 1e-5 ? t : raw(t) / endV;`,
    `${i}}`,
    `${i}function evalPhysicalSpring(t, springCfg, durMs) {`,
    `${i}  if (t <= 0) return 0; if (t >= 1) return 1;`,
    `${i}  var k = Math.max(10, Math.min(2000, Number(springCfg && springCfg.stiffness) || 260));`,
    `${i}  var c = Math.max(1, Math.min(200, Number(springCfg && springCfg.damping) || 22));`,
    `${i}  var m = Math.max(0.1, Math.min(20, Number(springCfg && springCfg.mass) || 1));`,
    `${i}  var durSec = Math.max(0.15, (Number(durMs) > 0 ? Number(durMs) : 500) / 1000);`,
    `${i}  var omega0 = Math.sqrt(k / m);`,
    `${i}  var zeta = c / (2 * Math.sqrt(k * m));`,
    `${i}  function sampleRaw(tau) {`,
    `${i}    if (tau <= 0) return 0;`,
    `${i}    if (zeta < 0.9999) {`,
    `${i}      var omegaD = omega0 * Math.sqrt(1 - zeta * zeta);`,
    `${i}      return 1 - Math.exp(-zeta * omega0 * tau) * (Math.cos(omegaD * tau) + ((zeta * omega0) / omegaD) * Math.sin(omegaD * tau));`,
    `${i}    }`,
    `${i}    if (zeta <= 1.0001) return 1 - Math.exp(-omega0 * tau) * (1 + omega0 * tau);`,
    `${i}    var sq = Math.sqrt(zeta * zeta - 1);`,
    `${i}    var r1 = -omega0 * (zeta - sq); var r2 = -omega0 * (zeta + sq);`,
    `${i}    return 1 + (r2 * Math.exp(r1 * tau) - r1 * Math.exp(r2 * tau)) / (r1 - r2);`,
    `${i}  }`,
    `${i}  var endVal = sampleRaw(durSec);`,
    `${i}  return sampleRaw(t * durSec) + (1 - endVal) * t * t * t;`,
    `${i}}`,
    `${i}function evalLayerEasing(t, easingName, springCfg, durMs) {`,
    `${i}  if (t <= 0) return 0; if (t >= 1) return 1;`,
    `${i}  var name = String(easingName || "ease-out").trim().toLowerCase();`,
    `${i}  if (name === "linear") return t;`,
    `${i}  if (name === "spring") return evalPhysicalSpring(t, springCfg, durMs);`,
    `${i}  if (LAYER_SPRING_PRESETS[name]) return evalDampedPreset(t, LAYER_SPRING_PRESETS[name][0], LAYER_SPRING_PRESETS[name][1]);`,
    `${i}  if (name === "bounce-out") {`,
    `${i}    var n1 = 7.5625, d1 = 2.75;`,
    `${i}    if (t < 1 / d1) return n1 * t * t;`,
    `${i}    if (t < 2 / d1) { var u1 = t - 1.5 / d1; return n1 * u1 * u1 + 0.75; }`,
    `${i}    if (t < 2.5 / d1) { var u2 = t - 2.25 / d1; return n1 * u2 * u2 + 0.9375; }`,
    `${i}    var u3 = t - 2.625 / d1; return n1 * u3 * u3 + 0.984375;`,
    `${i}  }`,
    `${i}  if (name === "elastic-out") {`,
    `${i}    return Math.pow(2, -10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1;`,
    `${i}  }`,
    `${i}  var bz = LAYER_BEZIER_MAP[name] || LAYER_BEZIER_MAP["ease-out"];`,
    `${i}  return solveBezierEasing(t, bz[0], bz[1], bz[2], bz[3]);`,
    `${i}}`,
    `${i}function validateTransformStr(val) {`,
    `${i}  if (typeof val !== "string") return { valid: false, value: "" };`,
    `${i}  var trimmed = val.trim();`,
    `${i}  if (!trimmed) return { valid: true, value: "" };`,
    `${i}  if (trimmed.toLowerCase() === "none") return { valid: true, value: "none" };`,
    `${i}  var cleaned = sanitizeTransform(trimmed);`,
    `${i}  if (!cleaned) return { valid: false, value: "" };`,
    `${i}  var cursor = 0, fnCount = 0, len = cleaned.length;`,
    `${i}  while (cursor < len) {`,
    `${i}    while (cursor < len && /\\s/.test(cleaned.charAt(cursor))) cursor++;`,
    `${i}    if (cursor >= len) break;`,
    `${i}    var ns = cursor;`,
    `${i}    while (cursor < len && /[a-zA-Z0-9_-]/.test(cleaned.charAt(cursor))) cursor++;`,
    `${i}    var fn = cleaned.slice(ns, cursor).toLowerCase();`,
    `${i}    if (!fn || !VALID_TR_FNS[fn]) return { valid: false, value: "" };`,
    `${i}    while (cursor < len && /\\s/.test(cleaned.charAt(cursor))) cursor++;`,
    `${i}    if (cursor >= len || cleaned.charAt(cursor) !== "(") return { valid: false, value: "" };`,
    `${i}    cursor++; var as = cursor; var depth = 1;`,
    `${i}    while (cursor < len && depth > 0) { var ch = cleaned.charAt(cursor); if (ch === "(") depth++; else if (ch === ")") depth--; cursor++; }`,
    `${i}    if (depth !== 0) return { valid: false, value: "" };`,
    `${i}    var body = cleaned.slice(as, cursor - 1).trim();`,
    `${i}    if (!body || !/^[0-9a-zA-Z.%+\\-,/\\s()]+$/.test(body)) return { valid: false, value: "" };`,
    `${i}    fnCount++;`,
    `${i}  }`,
    `${i}  return fnCount > 0 ? { valid: true, value: cleaned } : { valid: false, value: "" };`,
    `${i}}`,
    `${i}function parseVisualTransform(raw) {`,
    `${i}  var def = { tx: 0, ty: 0, rot: 0, sx: 1, sy: 1, hasTx: false, hasTy: false, hasRot: false, hasSx: false, hasSy: false };`,
    `${i}  if (typeof raw !== "string") return { ok: true, v: def };`,
    `${i}  var s = raw.trim();`,
    `${i}  if (!s || s.toLowerCase() === "none") return { ok: true, v: def };`,
    `${i}  var re = /([a-zA-Z0-9_-]+)\\s*\\(([^()]*)\\)/g, m, consumed = "";`,
    `${i}  function pPx(tok) { var t = tok.trim(); if (/^[+-]?(?:0(?:\\.0+)?|\\.0+)$/.test(t)) return 0; var r = /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+))px$/i.exec(t); return r ? Number(r[1]) : null; }`,
    `${i}  function pDeg(tok) { var t = tok.trim(); if (/^[+-]?(?:0(?:\\.0+)?|\\.0+)$/.test(t)) return 0; var r = /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+))deg$/i.exec(t); return r ? Number(r[1]) : null; }`,
    `${i}  function pNum(tok) { var r = /^([+-]?(?:\\d+\\.?\\d*|\\.\\d+))$/.exec(tok.trim()); return r ? Number(r[1]) : null; }`,
    `${i}  while ((m = re.exec(s)) !== null) {`,
    `${i}    if (s.slice(consumed.length, m.index).trim().length > 0) return { ok: false, v: def };`,
    `${i}    consumed = s.slice(0, m.index + m[0].length);`,
    `${i}    var fn = m[1].toLowerCase(); var args = m[2].split(",").map(function (a) { return a.trim(); }).filter(Boolean);`,
    `${i}    if (!args.length) return { ok: false, v: def };`,
    `${i}    if (fn === "translate") {`,
    `${i}      if (args.length > 2 || def.hasTx || (args.length === 2 && def.hasTy)) return { ok: false, v: def };`,
    `${i}      var px = pPx(args[0]); var py = args.length === 2 ? pPx(args[1]) : 0;`,
    `${i}      if (px === null || py === null) return { ok: false, v: def };`,
    `${i}      def.tx = px; def.ty = py; def.hasTx = true; if (args.length === 2) def.hasTy = true;`,
    `${i}    } else if (fn === "translatex") {`,
    `${i}      if (args.length !== 1 || def.hasTx) return { ok: false, v: def };`,
    `${i}      var txv = pPx(args[0]); if (txv === null) return { ok: false, v: def }; def.tx = txv; def.hasTx = true;`,
    `${i}    } else if (fn === "translatey") {`,
    `${i}      if (args.length !== 1 || def.hasTy) return { ok: false, v: def };`,
    `${i}      var tyv = pPx(args[0]); if (tyv === null) return { ok: false, v: def }; def.ty = tyv; def.hasTy = true;`,
    `${i}    } else if (fn === "rotate" || fn === "rotatez") {`,
    `${i}      if (args.length !== 1 || def.hasRot) return { ok: false, v: def };`,
    `${i}      var dv = pDeg(args[0]); if (dv === null) return { ok: false, v: def }; def.rot = dv; def.hasRot = true;`,
    `${i}    } else if (fn === "scale") {`,
    `${i}      if (args.length > 2 || def.hasSx || def.hasSy) return { ok: false, v: def };`,
    `${i}      var sxv = pNum(args[0]); var syv = args.length === 2 ? pNum(args[1]) : sxv;`,
    `${i}      if (sxv === null || syv === null) return { ok: false, v: def };`,
    `${i}      def.sx = sxv; def.sy = syv; def.hasSx = true; def.hasSy = true;`,
    `${i}    } else if (fn === "scalex") {`,
    `${i}      if (args.length !== 1 || def.hasSx) return { ok: false, v: def };`,
    `${i}      var sx1 = pNum(args[0]); if (sx1 === null) return { ok: false, v: def }; def.sx = sx1; def.hasSx = true;`,
    `${i}    } else if (fn === "scaley") {`,
    `${i}      if (args.length !== 1 || def.hasSy) return { ok: false, v: def };`,
    `${i}      var sy1 = pNum(args[0]); if (sy1 === null) return { ok: false, v: def }; def.sy = sy1; def.hasSy = true;`,
    `${i}    } else { return { ok: false, v: def }; }`,
    `${i}  }`,
    `${i}  if (!consumed.length || s.slice(consumed.length).trim().length > 0) return { ok: false, v: def };`,
    `${i}  return { ok: true, v: def };`,
    `${i}}`,
    `${i}function serializeVisualTr(v) {`,
    `${i}  var tx = Math.round(v.tx * 100) / 100, ty = Math.round(v.ty * 100) / 100, rot = Math.round(v.rot * 100) / 100;`,
    `${i}  var sx = Math.round(v.sx * 1000) / 1000, sy = Math.round(v.sy * 1000) / 1000;`,
    `${i}  if (tx === 0) tx = 0; if (ty === 0) ty = 0; if (rot === 0) rot = 0; if (sx === 0) sx = 0; if (sy === 0) sy = 0;`,
    `${i}  var result = "";`,
    `${i}  if (tx !== 0 && ty !== 0) result = "translate(" + tx + "px, " + ty + "px)";`,
    `${i}  else if (tx !== 0) result = "translateX(" + tx + "px)";`,
    `${i}  else if (ty !== 0) result = "translateY(" + ty + "px)";`,
    `${i}  if (rot !== 0) result += (result ? " " : "") + "rotate(" + rot + "deg)";`,
    `${i}  if (Math.abs(sx - 1) >= 0.0005 || Math.abs(sy - 1) >= 0.0005) {`,
    `${i}    result += (result ? " " : "") + (Math.abs(sx - sy) < 0.0005 ? ("scale(" + sx + ")") : ("scale(" + sx + ", " + sy + ")"));`,
    `${i}  }`,
    `${i}  return result || "scale(1)";`,
    `${i}}`,
    `${i}function composeSamePassTr(prevStr, nextStr) {`,
    `${i}  var nt = String(nextStr || "").trim();`,
    `${i}  if (!nt || nt.toLowerCase() === "none") return nt;`,
    `${i}  var pt = String(prevStr || "").trim();`,
    `${i}  if (!pt || pt.toLowerCase() === "none") return nt;`,
    `${i}  var pp = parseVisualTransform(pt); var pn = parseVisualTransform(nt);`,
    `${i}  if (pp.ok && pn.ok) {`,
    `${i}    return serializeVisualTr({`,
    `${i}      tx: pn.v.hasTx ? pn.v.tx : pp.v.tx,`,
    `${i}      ty: pn.v.hasTy ? pn.v.ty : pp.v.ty,`,
    `${i}      rot: pn.v.hasRot ? pn.v.rot : pp.v.rot,`,
    `${i}      sx: pn.v.hasSx ? pn.v.sx : pp.v.sx,`,
    `${i}      sy: pn.v.hasSy ? pn.v.sy : pp.v.sy`,
    `${i}    });`,
    `${i}  }`,
    `${i}  return pt === nt ? nt : (pt + " " + nt);`,
    `${i}}`,
    `${i}function interpTrStr(fromStr, toStr, eased, rawT) {`,
    `${i}  if (rawT <= 0) return fromStr || "";`,
    `${i}  if (rawT >= 1) return toStr || "";`,
    `${i}  var pf = parseVisualTransform(fromStr || ""); var pt = parseVisualTransform(toStr || "");`,
    `${i}  if (!pf.ok || !pt.ok) return eased >= 0.5 ? (toStr || "") : (fromStr || "");`,
    `${i}  return serializeVisualTr({`,
    `${i}    tx: pf.v.tx + (pt.v.tx - pf.v.tx) * eased,`,
    `${i}    ty: pf.v.ty + (pt.v.ty - pf.v.ty) * eased,`,
    `${i}    rot: pf.v.rot + (pt.v.rot - pf.v.rot) * eased,`,
    `${i}    sx: pf.v.sx + (pt.v.sx - pf.v.sx) * eased,`,
    `${i}    sy: pf.v.sy + (pt.v.sy - pf.v.sy) * eased`,
    `${i}  });`,
    `${i}}`,
    `${i}function interpParsedTr(fromParsed, toParsed, fromStr, toStr, eased, rawT, scratch) {`,
    `${i}  if (rawT <= 0) return fromStr || "";`,
    `${i}  if (rawT >= 1) return toStr || "";`,
    `${i}  if (!fromParsed || !toParsed || !fromParsed.ok || !toParsed.ok) return eased >= 0.5 ? (toStr || "") : (fromStr || "");`,
    `${i}  scratch.tx = fromParsed.v.tx + (toParsed.v.tx - fromParsed.v.tx) * eased;`,
    `${i}  scratch.ty = fromParsed.v.ty + (toParsed.v.ty - fromParsed.v.ty) * eased;`,
    `${i}  scratch.rot = fromParsed.v.rot + (toParsed.v.rot - fromParsed.v.rot) * eased;`,
    `${i}  scratch.sx = fromParsed.v.sx + (toParsed.v.sx - fromParsed.v.sx) * eased;`,
    `${i}  scratch.sy = fromParsed.v.sy + (toParsed.v.sy - fromParsed.v.sy) * eased;`,
    `${i}  return serializeVisualTr(scratch);`,
    `${i}}`,
    `${i}function parseColorRgba(raw) {`,
    `${i}  if (typeof raw !== "string") return null;`,
    `${i}  var s = raw.trim().toLowerCase();`,
    `${i}  if (!s) return null;`,
    `${i}  if (s === "transparent") return [0, 0, 0, 0];`,
    `${i}  var hm = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(s);`,
    `${i}  if (hm) {`,
    `${i}    var h = hm[1];`,
    `${i}    if (h.length === 3 || h.length === 4) return [parseInt(h[0]+h[0],16), parseInt(h[1]+h[1],16), parseInt(h[2]+h[2],16), h.length===4 ? parseInt(h[3]+h[3],16)/255 : 1];`,
    `${i}    return [parseInt(h.slice(0,2),16), parseInt(h.slice(2,4),16), parseInt(h.slice(4,6),16), h.length===8 ? parseInt(h.slice(6,8),16)/255 : 1];`,
    `${i}  }`,
    `${i}  var rm = /^rgba?\\(\\s*([0-9.]+)\\s*,\\s*([0-9.]+)\\s*,\\s*([0-9.]+)(?:\\s*,\\s*([0-9.]+))?\\s*\\)$/i.exec(s);`,
    `${i}  if (rm) return [Number(rm[1]), Number(rm[2]), Number(rm[3]), rm[4] !== undefined ? Number(rm[4]) : 1];`,
    `${i}  return null;`,
    `${i}}`,
    `${i}function interpColorStr(fromC, toC, eased, rawT) {`,
    `${i}  if (rawT <= 0) return fromC || "";`,
    `${i}  if (rawT >= 1) return toC || "";`,
    `${i}  var a = parseColorRgba(fromC); var b = parseColorRgba(toC);`,
    `${i}  if (!a || !b) return eased >= 0.5 ? (toC || "") : (fromC || "");`,
    `${i}  var r = Math.round(Math.max(0, Math.min(255, a[0] + (b[0] - a[0]) * eased)));`,
    `${i}  var g = Math.round(Math.max(0, Math.min(255, a[1] + (b[1] - a[1]) * eased)));`,
    `${i}  var bl = Math.round(Math.max(0, Math.min(255, a[2] + (b[2] - a[2]) * eased)));`,
    `${i}  var al = Math.round(Math.max(0, Math.min(1, a[3] + (b[3] - a[3]) * eased)) * 1000) / 1000;`,
    `${i}  if (al >= 0.999) return "#" + (r < 16 ? "0" : "") + r.toString(16) + (g < 16 ? "0" : "") + g.toString(16) + (bl < 16 ? "0" : "") + bl.toString(16);`,
    `${i}  return "rgba(" + r + ", " + g + ", " + bl + ", " + al + ")";`,
    `${i}}`,
    `${i}var activeLayerTweens = Object.create(null);`,
    `${i}var currentLayerTransform = Object.create(null);`,
    `${i}var currentLayerOpacity = Object.create(null);`,
    `${i}var currentLayerFill = Object.create(null);`,
    `${i}function clearConflictingCssAnimation(el) {`,
    `${i}  if (!el || !el.style) return;`,
    `${i}  if (el.className && typeof el.className === "string" && el.className.indexOf("folio-anim-") !== -1) {`,
    `${i}    el.style.animation = "none";`,
    `${i}  } else if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {`,
    `${i}    try {`,
    `${i}      var animName = window.getComputedStyle(el).animationName;`,
    `${i}      if (animName && animName !== "none") el.style.animation = "none";`,
    `${i}    } catch (e) {}`,
    `${i}  }`,
    `${i}}`,
    `${i}function stopLayerTween(targetId, prop) {`,
    `${i}  var key = targetId + ":" + prop;`,
    `${i}  var existing = activeLayerTweens[key];`,
    `${i}  if (existing && typeof cancelAnimationFrame === "function") cancelAnimationFrame(existing.rafId);`,
    `${i}  delete activeLayerTweens[key];`,
    `${i}}`,
    `${i}function runLayerPropertyTween(targetId, prop, fromVal, toVal, durationMs, easingName, springCfg, applyFn) {`,
    `${i}  stopLayerTween(targetId, prop);`,
    `${i}  var dur = Math.min(5000, Math.max(0, Number(durationMs) || 0));`,
    `${i}  if (dur <= 0 || typeof requestAnimationFrame !== "function") {`,
    `${i}    applyFn(toVal, 1, 1);`,
    `${i}    return;`,
    `${i}  }`,
    `${i}  var key = targetId + ":" + prop;`,
    `${i}  var nowFn = (typeof performance !== "undefined" && typeof performance.now === "function") ? function () { return performance.now(); } : function () { return Date.now(); };`,
    `${i}  var startTs = null;`,
    `${i}  var transformFromParsed = prop === "transform" ? parseVisualTransform(fromVal || "") : null;`,
    `${i}  var transformToParsed = prop === "transform" ? parseVisualTransform(toVal || "") : null;`,
    `${i}  var transformScratch = { tx: 0, ty: 0, rot: 0, sx: 1, sy: 1 };`,
    `${i}  var tweenState = { rafId: 0 };`,
    `${i}  activeLayerTweens[key] = tweenState;`,
    `${i}  function tick(ts) {`,
    `${i}    if (activeLayerTweens[key] !== tweenState) return;`,
    `${i}    var curTs = typeof ts === "number" ? ts : nowFn();`,
    `${i}    if (startTs === null) startTs = curTs;`,
    `${i}    var rawT = Math.max(0, Math.min(1, (curTs - startTs) / dur));`,
    `${i}    var eased = evalLayerEasing(rawT, easingName, springCfg, dur);`,
    `${i}    var frameVal = toVal;`,
    `${i}    if (prop === "transform") frameVal = interpParsedTr(transformFromParsed, transformToParsed, fromVal, toVal, eased, rawT, transformScratch);`,
    `${i}    else if (prop === "opacity") frameVal = Math.max(0, Math.min(1, Number(fromVal) + (Number(toVal) - Number(fromVal)) * eased));`,
    `${i}    else if (prop === "fill") frameVal = interpColorStr(fromVal, toVal, eased, rawT);`,
    `${i}    applyFn(frameVal, rawT, eased);`,
    `${i}    if (rawT < 1) {`,
    `${i}      tweenState.rafId = requestAnimationFrame(tick);`,
    `${i}    } else {`,
    `${i}      delete activeLayerTweens[key];`,
    `${i}    }`,
    `${i}  }`,
    `${i}  tweenState.rafId = requestAnimationFrame(tick);`,
    `${i}}`,
  ];
}
