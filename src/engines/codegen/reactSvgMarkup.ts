import {
  computeContourTrimIntervals,
  getNodeContourLengths,
  getPathNodeContours,
  hasActiveTrimPath,
  intervalsToSvgStrokeDash,
} from '../../core/document/pathStudio';
import type {
  DesignNode,
  DesignTokenCollection,
  PathNode,
} from '../../core/document/types';
import { resolveArrowPathGeometry, serializePathPointsToSvgD } from '../../core/document/vector';
import { resolveTokenCssVar, roundCss } from './compilerSharedUtils';
import { escapeTsString } from './reactCompilerUtils';
import { sanitizeCssValue } from './sanitize';

export function buildInlineJsxSvgLines(
  node: PathNode,
  tokens: DesignTokenCollection,
  indent: string,
  dynamicFillExpr?: string,
  options?: {
    readonly isMorphTarget?: boolean;
    readonly isTrimTarget?: boolean;
    readonly asBackdrop?: boolean;
    readonly forceEvenOdd?: boolean;
    readonly containerClipId?: string;
    readonly containerClipIdExpr?: string;
    readonly dynamicFillTransitionExpr?: string;
  },
): string[] {
  const arrowGeom =
    !node.closed && (node.style.arrowStart || node.style.arrowEnd)
      ? resolveArrowPathGeometry(node.points, node.closed, {
          arrowStart: node.style.arrowStart,
          arrowEnd: node.style.arrowEnd,
          strokeWidth: node.style.strokeWidth,
          subpaths: node.subpaths,
        })
      : null;
  const d = arrowGeom ? arrowGeom.shaftD : serializePathPointsToSvgD(node.points, node.closed, node.subpaths);
  const w = Math.max(1, roundCss(node.width));
  const h = Math.max(1, roundCss(node.height));
  const fillVar = resolveTokenCssVar(tokens, node.tokenBindings?.fill);
  const strokeVar = resolveTokenCssVar(tokens, node.tokenBindings?.stroke);
  const baseFill = fillVar ?? sanitizeCssValue(node.style.fill || 'none', 'none');
  const baseStroke = strokeVar ?? sanitizeCssValue(node.style.stroke || 'none', 'none');
  const strokeWidth = Math.max(0, roundCss(node.style.strokeWidth));
  const effectiveDynamicFill = fillVar ? undefined : dynamicFillExpr;
  const effectiveFillTransitionExpr = fillVar ? undefined : options?.dynamicFillTransitionExpr;
  const hasStaticTrim = hasActiveTrimPath(node.style);
  const useTrimContours = Boolean(options?.isTrimTarget) || hasStaticTrim;

  const svgStyle = options?.asBackdrop
    ? '{ position: "absolute", inset: 0, display: "block", width: "100%", height: "100%", pointerEvents: "none" }'
    : '{ display: "block", width: "100%", height: "100%" }';

  const svgLines: string[] = [
    `${indent}<svg width={${w}} height={${h}} viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" fill="none" overflow="visible" style={${svgStyle}} aria-hidden="true">`,
  ];

  if (options?.containerClipIdExpr || options?.containerClipId) {
    const clipRuleProp =
      node.style.fillRule === 'evenodd' || (node.subpaths && node.subpaths.length > 0)
        ? ' clipRule="evenodd"'
        : '';
    const clipIdAttr = options.containerClipIdExpr
      ? `id={${options.containerClipIdExpr}}`
      : `id=${escapeTsString(options.containerClipId ?? '')}`;
    svgLines.push(
      `${indent}  <defs><clipPath ${clipIdAttr} clipPathUnits="userSpaceOnUse"><path data-folio-path-skin-main="true" d=${escapeTsString(d)}${clipRuleProp} /></clipPath></defs>`,
    );
  }

  if (useTrimContours) {
    const fillAttr = effectiveDynamicFill
      ? `fill={${effectiveDynamicFill} ?? ${escapeTsString(baseFill)}}`
      : `fill=${escapeTsString(baseFill)}`;
    if (baseFill !== 'none' || effectiveDynamicFill) {
      const fillAttrs = [
        'data-folio-path-skin-main="true"',
        `d=${escapeTsString(d)}`,
        fillAttr,
        'stroke="none"',
        ...(options?.forceEvenOdd || node.style.fillRule === 'evenodd' || (node.subpaths && node.subpaths.length > 0)
          ? ['fillRule="evenodd"']
          : []),
        ...(options?.isMorphTarget ? ['data-folio-morph-path="true"'] : []),
        ...(effectiveFillTransitionExpr
          ? [`style={${effectiveFillTransitionExpr} ? { transition: ${effectiveFillTransitionExpr} } : undefined}`]
          : []),
      ];
      svgLines.push(`${indent}  <path ${fillAttrs.join(' ')} />`);
    } else if (d) {
      // Keep the canonical shape geometry addressable when a trimmed path is stroke-only.
      // The visible stroke remains on the separate per-contour paths below.
      const geometryAttrs = [
        'data-folio-path-skin-main="true"',
        `d=${escapeTsString(d)}`,
        'fill="none"',
        'stroke="none"',
        ...(options?.isMorphTarget ? ['data-folio-morph-path="true"', 'data-folio-morph-geometry="true"'] : []),
        ...(options?.forceEvenOdd || node.style.fillRule === 'evenodd' || (node.subpaths && node.subpaths.length > 0)
          ? ['fillRule="evenodd"']
          : []),
      ];
      svgLines.push(`${indent}  <path ${geometryAttrs.join(' ')} />`);
    }
    if (strokeWidth > 0 && baseStroke !== 'none') {
      const contours = getPathNodeContours(node);
      const lengths = getNodeContourLengths(node);
      const perContour = hasStaticTrim
        ? computeContourTrimIntervals(
            lengths,
            node.style.trimStart ?? 0,
            node.style.trimEnd ?? 100,
            node.style.trimOffset ?? 0,
            node.style.trimMode ?? 'simultaneous',
          )
        : null;
      contours.forEach((contour, cIdx) => {
        const contourD = serializePathPointsToSvgD(contour.points, contour.closed);
        const sAttrs: string[] = [
          ...(options?.isMorphTarget ? ['data-folio-morph-path="true"'] : []),
          `data-folio-path-skin-contour="${cIdx}"`,
          `data-folio-trim-contour="${cIdx}"`,
          `d=${escapeTsString(contourD)}`,
          'fill="none"',
          `stroke=${escapeTsString(baseStroke)}`,
          `strokeWidth={${strokeWidth}}`,
          `strokeLinecap=${escapeTsString(node.style.strokeLinecap ?? 'round')}`,
          `strokeLinejoin=${escapeTsString(node.style.strokeLinejoin ?? 'round')}`,
        ];
        if (perContour) {
          const res = intervalsToSvgStrokeDash(lengths[cIdx] ?? 0, perContour[cIdx] ?? []);
          if (!res.visible) sAttrs.push('strokeOpacity={0}');
          if (!res.full && res.dasharray) {
            sAttrs.push(`strokeDasharray=${escapeTsString(res.dasharray)}`);
            if (res.dashoffset !== undefined) sAttrs.push(`strokeDashoffset={${roundCss(res.dashoffset)}}`);
          }
        } else if (node.style.strokeDasharray) {
          sAttrs.push(`strokeDasharray=${escapeTsString(node.style.strokeDasharray)}`);
        }
        svgLines.push(`${indent}  <path ${sAttrs.join(' ')} />`);
      });
    }
  } else {
    const pathAttrs: string[] = [
      'data-folio-path-skin-main="true"',
        `d=${escapeTsString(d)}`,
      effectiveDynamicFill
        ? `fill={${effectiveDynamicFill} ?? ${escapeTsString(baseFill)}}`
        : `fill=${escapeTsString(baseFill)}`,
      `stroke=${escapeTsString(baseStroke)}`,
      `strokeWidth={${strokeWidth}}`,
      `strokeLinecap=${escapeTsString(node.style.strokeLinecap ?? 'round')}`,
      `strokeLinejoin=${escapeTsString(node.style.strokeLinejoin ?? 'round')}`,
    ];
    if (options?.forceEvenOdd || node.style.fillRule === 'evenodd' || (node.subpaths && node.subpaths.length > 0)) {
      pathAttrs.push('fillRule="evenodd"');
    }
    if (node.style.strokeDasharray) {
      pathAttrs.push(`strokeDasharray=${escapeTsString(node.style.strokeDasharray)}`);
    }
    if (options?.isMorphTarget) {
      pathAttrs.push('data-folio-morph-path="true"');
    }
    if (effectiveFillTransitionExpr) {
      pathAttrs.push(`style={${effectiveFillTransitionExpr} ? { transition: ${effectiveFillTransitionExpr} } : undefined}`);
    }
    if (d) svgLines.push(`${indent}  <path ${pathAttrs.join(' ')} />`);
  }

  if (arrowGeom && arrowGeom.heads.length > 0) {
    const arrowColor =
      baseStroke !== 'none' && baseStroke !== '#00000000' ? baseStroke : baseFill;
    if (arrowColor && arrowColor !== 'none') {
      for (const head of arrowGeom.heads) {
        svgLines.push(`${indent}  <polygon points=${escapeTsString(head.pointsAttr)} fill=${escapeTsString(arrowColor)} />`);
      }
    }
  }

  svgLines.push(`${indent}</svg>`);
  return svgLines;
}

export function buildShapeTrimOverlayJsxLines(
  node: Extract<DesignNode, { type: 'rect' | 'frame' | 'ellipse' }>,
  tokens: DesignTokenCollection,
  indent: string,
): string[] {
  const sw = Math.max(0, roundCss(node.style.strokeWidth));
  const strokeVar = resolveTokenCssVar(tokens, node.tokenBindings?.stroke);
  const stroke = strokeVar ?? sanitizeCssValue(node.style.stroke || 'none', 'none');
  if (sw <= 0 || !stroke || stroke === 'none') return [];
  const w = Math.max(1, roundCss(node.width));
  const h = Math.max(1, roundCss(node.height));
  const extraAttrs: string[] = [];
  if (hasActiveTrimPath(node.style)) {
    const len = getNodeContourLengths(node)[0] ?? 0;
    const intervals = computeContourTrimIntervals(
      [len],
      node.style.trimStart ?? 0,
      node.style.trimEnd ?? 100,
      node.style.trimOffset ?? 0,
      node.style.trimMode ?? 'simultaneous',
    )[0] ?? [];
    const res = intervalsToSvgStrokeDash(len, intervals);
    if (!res.visible) extraAttrs.push('strokeOpacity={0}');
    if (!res.full && res.dasharray) {
      extraAttrs.push(`strokeDasharray=${escapeTsString(res.dasharray)}`);
      if (res.dashoffset !== undefined) extraAttrs.push(`strokeDashoffset={${roundCss(res.dashoffset)}}`);
    }
  }
  const extraStr = extraAttrs.length > 0 ? ` ${extraAttrs.join(' ')}` : '';
  const shapeEl =
    node.type === 'ellipse'
      ? `<ellipse data-folio-trim-contour="0" cx={${roundCss(w / 2)}} cy={${roundCss(h / 2)}} rx={${roundCss(w / 2)}} ry={${roundCss(h / 2)}} fill="none" stroke=${escapeTsString(stroke)} strokeWidth={${sw}} strokeLinecap="round"${extraStr} />`
      : `<rect data-folio-trim-contour="0" x={0} y={0} width={${w}} height={${h}}${(node.style.radius ?? 0) > 0 ? ` rx={${roundCss(node.style.radius ?? 0)}}` : ''} fill="none" stroke=${escapeTsString(stroke)} strokeWidth={${sw}} strokeLinecap="round"${extraStr} />`;
  return [
    `${indent}<svg width={${w}} height={${h}} viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" fill="none" overflow="visible" style={{ position: "absolute", inset: 0, display: "block", width: "100%", height: "100%", pointerEvents: "none" }} aria-hidden="true">`,
    `${indent}  ${shapeEl}`,
    `${indent}</svg>`,
  ];
}
