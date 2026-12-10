import { parseColorWithAlpha } from '../../core/document/styling';
import { toCssVariableName } from '../../core/document/tokens';
import type {
  DesignNode,
  DesignTokenCollection,
  NodeLayoutConfig,
  NodePadding,
  PseudoStateKey,
  SemanticHtmlTag,
} from '../../core/document/types';

export const PSEUDO_STATE_ORDER: readonly PseudoStateKey[] = ['hover', 'focus', 'active', 'disabled'];

export const MAX_COMPONENT_RENDER_DEPTH = 16;

export function roundCss(value: number): number {
  return Math.round(value * 100) / 100;
}

export function isTransparentStrokeColor(color: string | undefined): boolean {
  if (!color) return true;
  const trimmed = color.trim().toLowerCase();
  if (!trimmed || trimmed === 'none' || trimmed === 'transparent') return true;
  if (trimmed.startsWith('var(')) return false;
  const parsed = parseColorWithAlpha(trimmed);
  return parsed.alpha <= 0.001;
}

export function getNodeBorderInset(node: DesignNode | null | undefined): { top: number; left: number } {
  if (!node) return { top: 0, left: 0 };
  if (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') {
    if (node.style.borderSides) {
      const topSide = node.style.borderSides.top;
      const leftSide = node.style.borderSides.left;
      const top = topSide && topSide.width > 0 && !isTransparentStrokeColor(topSide.color)
        && (!topSide.widthUnit || topSide.widthUnit === 'px')
        ? topSide.width
        : 0;
      const left = leftSide && leftSide.width > 0 && !isTransparentStrokeColor(leftSide.color)
        && (!leftSide.widthUnit || leftSide.widthUnit === 'px')
        ? leftSide.width
        : 0;
      return { top, left };
    }
    const sw = node.style.strokeWidth;
    if (
      sw > 0
      && !isTransparentStrokeColor(node.style.stroke)
      && node.style.strokeAlign !== 'outside'
      && (!node.style.strokeWidthUnit || node.style.strokeWidthUnit === 'px')
    ) {
      return { top: sw, left: sw };
    }
  } else if (node.type === 'image') {
    if (node.style.borderSides) {
      const topSide = node.style.borderSides.top;
      const leftSide = node.style.borderSides.left;
      const top = topSide && topSide.width > 0 && !isTransparentStrokeColor(topSide.color)
        && (!topSide.widthUnit || topSide.widthUnit === 'px')
        ? topSide.width
        : 0;
      const left = leftSide && leftSide.width > 0 && !isTransparentStrokeColor(leftSide.color)
        && (!leftSide.widthUnit || leftSide.widthUnit === 'px')
        ? leftSide.width
        : 0;
      return { top, left };
    }
    const sw = node.style.strokeWidth ?? 0;
    if (
      sw > 0
      && !isTransparentStrokeColor(node.style.stroke)
      && (!node.style.strokeWidthUnit || node.style.strokeWidthUnit === 'px')
    ) {
      return { top: sw, left: sw };
    }
  }
  return { top: 0, left: 0 };
}

export function mapJustifyContent(value: NodeLayoutConfig['justifyContent']): string {
  switch (value) {
    case 'center': return 'center';
    case 'end': return 'flex-end';
    case 'space-between': return 'space-between';
    case 'space-around': return 'space-around';
    case 'space-evenly': return 'space-evenly';
    case 'start':
    default:
      return 'flex-start';
  }
}

export function mapAlignItems(value: NodeLayoutConfig['alignItems']): string {
  switch (value) {
    case 'center': return 'center';
    case 'end': return 'flex-end';
    case 'stretch': return 'stretch';
    case 'start':
    default:
      return 'flex-start';
  }
}

export function formatPadding(padding: NodePadding): string {
  const { top, right, bottom, left } = padding;
  if (top === right && right === bottom && bottom === left) {
    return `${roundCss(top)}px`;
  }
  if (top === bottom && left === right) {
    return `${roundCss(top)}px ${roundCss(right)}px`;
  }
  return `${roundCss(top)}px ${roundCss(right)}px ${roundCss(bottom)}px ${roundCss(left)}px`;
}

export function resolveTokenCssVar(
  tokens: DesignTokenCollection,
  tokenId: string | undefined,
): string | null {
  if (!tokenId) return null;
  const token = tokens.tokens.find((item) => item.id === tokenId);
  if (!token) return null;
  return `var(${toCssVariableName(token.name)})`;
}

const VOID_HTML_TAGS = new Set<SemanticHtmlTag>(['img', 'input']);

export function isVoidHtmlTag(tag: SemanticHtmlTag): boolean {
  return VOID_HTML_TAGS.has(tag);
}

export function resolveSemanticTag(node: DesignNode): SemanticHtmlTag {
  if (node.semanticTag) return node.semanticTag;
  if (node.type === 'image') return 'img';
  if (node.type === 'text') {
    if (node.style.fontSize >= 36) return 'h1';
    if (node.style.fontSize >= 26) return 'h2';
    if (node.style.fontSize >= 20) return 'h3';
    return 'p';
  }
  if (node.type === 'frame') {
    return node.isSection ? 'section' : 'div';
  }
  if (node.type === 'component-instance') {
    return 'div';
  }
  return 'div';
}
