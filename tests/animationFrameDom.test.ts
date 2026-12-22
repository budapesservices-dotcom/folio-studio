import { describe, expect, it } from 'vitest';
import type { DesignNode, FolioDocument } from '../src/core/document/types';
import type { PrototypeNodeOverride } from '../src/engines/prototype/overrideResolution';
import type { CanvasAnimationFrame } from '../src/engines/canvas/animationFrameBridge';
import { applyCanvasAnimationFrameToSvg } from '../src/engines/canvas/animationFrameDom';

interface MockSvgElement {
  readonly classList: { contains(name: string): boolean };
  readonly attributes: Map<string, string>;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  querySelectorAll(selector?: string): MockSvgElement[];
}

function createMockElement(
  isCanvasNode = false,
  nodeId?: string,
  descendants: readonly MockSvgElement[] = [],
): MockSvgElement {
  const attributes = new Map<string, string>();
  if (nodeId) attributes.set('data-node-id', nodeId);
  return {
    classList: { contains: (name) => isCanvasNode && name === 'canvas-node' },
    attributes,
    getAttribute: (name) => attributes.get(name) ?? null,
    hasAttribute: (name) => attributes.has(name),
    setAttribute: (name, value) => { attributes.set(name, value); },
    removeAttribute: (name) => { attributes.delete(name); },
    querySelectorAll: (selector = '') => {
      if (selector === '[data-folio-anim-radius-target="true"]') {
        return descendants.filter((element) => element.getAttribute('data-folio-anim-radius-target') === 'true');
      }
      return [];
    },
  };
}

function createMockSvg(wrappers: ReadonlyMap<string, MockSvgElement>): SVGSVGElement {
  const svg = {
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: (selector: string) => {
      if (selector === '[data-node-id]') return Array.from(wrappers.values());
      return [];
    },
  };
  return svg as unknown as SVGSVGElement;
}

function createNode(id: string): DesignNode {
  return {
    id,
    type: 'rect',
    x: 0,
    y: 0,
    width: 80,
    height: 40,
    rotation: 0,
    transformOrigin: 'center',
    opacity: 1,
    style: {
      fill: '#FFFFFF',
      stroke: '#111111',
      strokeWidth: 1,
      radius: 4,
    },
  } as unknown as DesignNode;
}

function createDocument(nodes: readonly DesignNode[]): FolioDocument {
  return {
    id: 'doc-node-logic-frame',
    width: 320,
    height: 240,
    nodes: [...nodes],
    rigs: [],
  } as unknown as FolioDocument;
}

function createTrackedOverrides(
  values: Record<string, PrototypeNodeOverride>,
  reads: string[],
): Readonly<Record<string, PrototypeNodeOverride>> {
  return new Proxy(values, {
    get(target, property, receiver) {
      if (typeof property === 'string') reads.push(property);
      return Reflect.get(target, property, receiver) as PrototypeNodeOverride | undefined;
    },
  });
}

describe('Canvas Node Logic sparse frame patching', () => {
  it('patches a simple animated rect radius through the SVG rx attribute', () => {
    const baseNode = createNode('rounded-target');
    if (baseNode.type !== 'rect') throw new Error('Expected a rect animation fixture.');
    const nextNode = {
      ...baseNode,
      style: { ...baseNode.style, radius: 14 },
    } as DesignNode;
    const baseDocument = createDocument([baseNode]);
    const nextDocument = { ...baseDocument, nodes: [nextNode] } as FolioDocument;
    const radiusTarget = createMockElement();
    radiusTarget.setAttribute('data-folio-anim-radius-target', 'true');
    const wrapper = createMockElement(true, baseNode.id, [radiusTarget]);
    const svg = createMockSvg(new Map([[baseNode.id, wrapper]]));
    const frame: CanvasAnimationFrame = {
      document: nextDocument,
      rigs: null,
      animationTimeMs: 48,
    };

    applyCanvasAnimationFrameToSvg(svg, baseDocument, frame);

    expect(radiusTarget.getAttribute('rx')).toBe('14');
  });

  it('only reads overridden nodes at the base pose', () => {
    const target = createNode('target');
    const untouched = createNode('untouched');
    const document = createDocument([target, untouched]);
    const targetWrapper = createMockElement(true, target.id);
    targetWrapper.setAttribute('transform', 'translate(7 3) rotate(12)');
    const untouchedWrapper = createMockElement(true, untouched.id);
    const svg = createMockSvg(new Map([
      [target.id, targetWrapper],
      [untouched.id, untouchedWrapper],
    ]));
    const reads: string[] = [];
    const overrides = createTrackedOverrides({
      [target.id]: { opacity: 0.45 },
    }, reads);
    const frame: CanvasAnimationFrame = {
      document,
      rigs: null,
      animationTimeMs: 0,
      nodeOverrides: overrides,
      nodeLogicActive: true,
    };

    applyCanvasAnimationFrameToSvg(svg, document, frame);

    expect(reads).toContain(target.id);
    expect(reads).not.toContain(untouched.id);
    expect(targetWrapper.getAttribute('opacity')).toBe('0.45');
    expect(targetWrapper.getAttribute('transform')).toBe('translate(7 3) rotate(12)');
    expect(untouchedWrapper.getAttribute('opacity')).toBeNull();
  });

  it('keeps the full node scan when a Motion or State Machine frame advances', () => {
    const target = createNode('target');
    const untouched = createNode('untouched');
    const document = createDocument([target, untouched]);
    const targetWrapper = createMockElement(true, target.id);
    const untouchedWrapper = createMockElement(true, untouched.id);
    const svg = createMockSvg(new Map([
      [target.id, targetWrapper],
      [untouched.id, untouchedWrapper],
    ]));
    const reads: string[] = [];
    const overrides = createTrackedOverrides({
      [target.id]: { opacity: 0.45 },
    }, reads);
    const frame: CanvasAnimationFrame = {
      document,
      rigs: null,
      animationTimeMs: 24,
      nodeOverrides: overrides,
      nodeLogicActive: true,
    };

    applyCanvasAnimationFrameToSvg(svg, document, frame);

    expect(reads).toContain(target.id);
    expect(reads).toContain(untouched.id);
  });
});
