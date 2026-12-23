import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, FolioDocument } from '../src/core/document/types';
import { isDisabledPrototypePath } from '../src/engines/prototype/prototypeInteractionBridge';

const pageDocument = {
  id: 'page-home',
  nodes: [
    { id: 'instance-a', type: 'component-instance', componentId: 'component-a' },
    { id: 'instance-b', type: 'component-instance', componentId: 'component-b' },
    { id: 'page-disabled', type: 'rect', disabled: true },
  ],
} as unknown as FolioDocument;

const components = [
  {
    id: 'component-a',
    document: { id: 'component-doc-a', nodes: [{ id: 'button', type: 'rect', disabled: true }] },
  },
  {
    id: 'component-b',
    document: { id: 'component-doc-b', nodes: [{ id: 'button', type: 'rect', disabled: false }] },
  },
] as unknown as ComponentDefinition[];

describe('Prototype Disabled hard lock', () => {
  it('blocks disabled page nodes and their direct delegated event paths', () => {
    expect(isDisabledPrototypePath(pageDocument, ['page-disabled'], components)).toBe(true);
    expect(isDisabledPrototypePath(pageDocument, ['page-enabled'], components)).toBe(false);
  });

  it('checks only the component master referenced by each concrete instance path', () => {
    expect(isDisabledPrototypePath(pageDocument, ['instance-a', 'instance-a__button'], components)).toBe(true);
    expect(isDisabledPrototypePath(pageDocument, ['instance-b', 'instance-b__button'], components)).toBe(false);
  });

  it('does not let a similarly named disabled master node lock unrelated component instances', () => {
    const unrelatedPage = {
      ...pageDocument,
      nodes: [{ id: 'instance-b', type: 'component-instance', componentId: 'component-b' }],
    } as unknown as FolioDocument;
    expect(isDisabledPrototypePath(unrelatedPage, ['instance-b', 'instance-b__button'], components)).toBe(false);
  });
});
