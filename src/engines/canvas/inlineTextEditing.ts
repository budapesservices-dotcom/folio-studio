import { measureTextIntrinsicBounds } from '../../core/document/typography';
import type { TextNode } from '../../core/document/types';

/** Keep enough room for the final glyph row while avoiding scroll-only text editing. */
const INLINE_TEXT_EDIT_BOTTOM_GUTTER = 4;

export function getInlineTextEditHeight(node: Pick<TextNode, 'width' | 'height' | 'style'>, text: string): number {
  const measured = measureTextIntrinsicBounds(text, {
    maxWidth: Math.max(1, node.width),
    fontSize: node.style.fontSize,
    fontFamily: node.style.fontFamily,
    fontWeight: node.style.fontWeight,
    letterSpacing: node.style.letterSpacing ?? 0,
    lineHeight: node.style.lineHeight,
    textWrap: node.style.textWrap,
    textTransform: node.style.textTransform,
  });

  return Math.max(
    24,
    node.height,
    Math.ceil(measured.height + INLINE_TEXT_EDIT_BOTTOM_GUTTER),
  );
}

/** Enter accepts the edit; Shift+Enter remains the native textarea line-break gesture. */
export function shouldCommitInlineTextOnEnter(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'isComposing' | 'keyCode'>,
): boolean {
  return event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229;
}
