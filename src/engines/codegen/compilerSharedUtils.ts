import type { DesignNode, NodeLayoutConfig, PseudoStateKey } from '../../core/document/types';

export const PSEUDO_STATE_ORDER: readonly PseudoStateKey[] = ['hover', 'focus', 'active', 'disabled'];

export const MAX_COMPONENT_RENDER_DEPTH = 16;

export function roundCss(value: number): number {
  return Math.round(value * 100) / 100;
}

export function getNodeBorderInset(node: DesignNode | null | undefined): { top: number; left: number } {
  if (!node) return { top: 0, left: 0 };
  if (node.type === 'rect' || node.type === 'frame' || node.type === 'ellipse') {
    if (node.style.borderSides) {
      const topSide = node.style.borderSides.top;
      const leftSide = node.style.borderSides.left;
      const top = topSide && topSide.width > 0 && topSide.color && topSide.color !== 'none'
        && (!topSide.widthUnit || topSide.widthUnit === 'px')
        ? topSide.width
        : 0;
      const left = leftSide && leftSide.width > 0 && leftSide.color && leftSide.color !== 'none'
        && (!leftSide.widthUnit || leftSide.widthUnit === 'px')
        ? leftSide.width
        : 0;
      return { top, left };
    }
    const sw = node.style.strokeWidth;
    if (
      sw > 0
      && node.style.stroke
      && node.style.stroke !== 'none'
      && node.style.strokeAlign !== 'outside'
      && (!node.style.strokeWidthUnit || node.style.strokeWidthUnit === 'px')
    ) {
      return { top: sw, left: sw };
    }
  } else if (node.type === 'image') {
    if (node.style.borderSides) {
      const topSide = node.style.borderSides.top;
      const leftSide = node.style.borderSides.left;
      const top = topSide && topSide.width > 0 && topSide.color && topSide.color !== 'none'
        && (!topSide.widthUnit || topSide.widthUnit === 'px')
        ? topSide.width
        : 0;
      const left = leftSide && leftSide.width > 0 && leftSide.color && leftSide.color !== 'none'
        && (!leftSide.widthUnit || leftSide.widthUnit === 'px')
        ? leftSide.width
        : 0;
      return { top, left };
    }
    const sw = node.style.strokeWidth ?? 0;
    if (
      sw > 0
      && node.style.stroke
      && node.style.stroke !== 'none'
      && (!node.style.strokeWidthUnit || node.style.strokeWidthUnit === 'px')
    ) {
      return { top: sw, left: sw };
    }
  }
  return { top: 0, left: 0 };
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
