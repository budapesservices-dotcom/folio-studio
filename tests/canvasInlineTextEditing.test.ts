import { describe, expect, it } from 'vitest';
import { createInitialProject, createTextNode } from '../src/core/document/factory';
import { getActiveDocument } from '../src/core/document/project';
import { createToolOperation } from '../src/core/tools/operationContract';
import { evaluateToolOperation } from '../src/engines/canvas/geometryEngine';
import {
  getInlineTextEditHeight,
  shouldCommitInlineTextOnEnter,
} from '../src/engines/canvas/inlineTextEditing';
import type { TextNode } from '../src/core/document/types';

function evaluateTextCommit(node: TextNode, text: string) {
  const document = {
    ...getActiveDocument(createInitialProject('Inline text editing')),
    nodes: [node],
  };
  const operation = createToolOperation('select', 'main', {
    kind: 'commit-inline-text',
    nodeId: node.id,
    text,
  });
  return evaluateToolOperation(operation, { document, selectedNodeIds: [] });
}

describe('Canvas inline text editing ergonomics', () => {
  it('commits Enter but preserves Shift+Enter and IME composition', () => {
    expect(shouldCommitInlineTextOnEnter({
      key: 'Enter',
      shiftKey: false,
      isComposing: false,
      keyCode: 13,
    })).toBe(true);
    expect(shouldCommitInlineTextOnEnter({
      key: 'Enter',
      shiftKey: true,
      isComposing: false,
      keyCode: 13,
    })).toBe(false);
    expect(shouldCommitInlineTextOnEnter({
      key: 'Enter',
      shiftKey: false,
      isComposing: true,
      keyCode: 13,
    })).toBe(false);
    expect(shouldCommitInlineTextOnEnter({
      key: 'Enter',
      shiftKey: false,
      isComposing: false,
      keyCode: 229,
    })).toBe(false);
  });

  it('expands the edit box with wrapped and explicit newline content without shrinking it', () => {
    const base = createTextNode(0);
    const node: TextNode = {
      ...base,
      id: 'inline-text',
      width: 150,
      height: 28,
      style: { ...base.style, textWrap: 'wrap', verticalAlign: 'top' },
    };
    const expanded = getInlineTextEditHeight(
      node,
      'A paragraph that wraps onto multiple lines\nA second paragraph',
    );

    expect(expanded).toBeGreaterThan(node.height);
    expect(getInlineTextEditHeight({ ...node, height: expanded + 80 }, 'Short')).toBe(expanded + 80);
  });

  it('persists the expanded text height on commit, including when the text itself is unchanged', () => {
    const base = createTextNode(0);
    const node: TextNode = {
      ...base,
      id: 'inline-text',
      width: 150,
      height: 8,
      text: 'First line\nSecond line\nThird line',
      style: { ...base.style, textWrap: 'wrap', verticalAlign: 'top' },
    };

    const result = evaluateTextCommit(node, node.text);
    expect(result.status).toBe('ready');
    if (result.status !== 'ready') return;
    expect(result.operation.payload.kind).toBe('commit-inline-text');
    if (result.operation.payload.kind !== 'commit-inline-text') return;
    expect(result.operation.payload.resolvedNode.height).toBeGreaterThan(node.height);
    expect(result.operation.payload.resolvedNode.text).toBe(node.text);
  });
});
