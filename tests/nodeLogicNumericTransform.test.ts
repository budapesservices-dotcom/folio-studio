import { describe, expect, it } from 'vitest';
import {
  resolveNodeEffectiveSvgTransform,
  resolveNodeRuntimeSvgTransform,
} from '../src/engines/canvas/transformUtils';
import {
  composeSamePassTransformChannels,
  emitPreviewTransitionEngineLines,
  interpolateTransformChannels,
  parseTransformChannels,
} from '../src/engines/prototype/layerTransition';
import { serializeVisualTransformToCss } from '../src/engines/prototype/transformValue';

const node = {
  id: 'node-1',
  type: 'rect' as const,
  x: 10,
  y: 20,
  width: 80,
  height: 40,
  rotation: 0,
  transformOrigin: 'center' as const,
};

describe('Node Logic numeric transform channels', () => {
  it('composes same-pass Set Layer actions as numeric channels', () => {
    const translated = composeSamePassTransformChannels(undefined, 'translateX(24px)');
    const rotated = composeSamePassTransformChannels(translated, 'rotate(30deg)');
    expect(rotated).toMatchObject({
      translateX: 24,
      translateY: 0,
      rotate: 30,
      scaleX: 1,
      scaleY: 1,
    });
    expect(serializeVisualTransformToCss(rotated!)).toBe('translateX(24px) rotate(30deg)');
  });

  it('interpolates supported channels without parsing a CSS string per frame', () => {
    const from = parseTransformChannels('translate(0px, 0px) rotate(0deg) scale(1)')!;
    const to = parseTransformChannels('translate(100px, 20px) rotate(90deg) scale(2)')!;
    const frame = interpolateTransformChannels(from, to, 1.15, 0.5)!;
    expect(frame.translateX).toBeCloseTo(115);
    expect(frame.translateY).toBeCloseTo(23);
    expect(frame.rotate).toBeCloseTo(103.5);
    expect(frame.scaleX).toBeCloseTo(2.15);
  });

  it('produces the same SVG affine result as the serialized Preview compatibility value', () => {
    const channels = parseTransformChannels('translate(18px, 9px) rotate(30deg) scale(1.2, 0.8)')!;
    const numeric = resolveNodeEffectiveSvgTransform(node, {
      [node.id]: {
        transformChannels: channels,
        transform: serializeVisualTransformToCss(channels),
      },
    }).svgTransform;
    const compatibility = resolveNodeEffectiveSvgTransform(node, {
      [node.id]: { transform: serializeVisualTransformToCss(channels) },
    }).svgTransform;
    expect(numeric).toBe(compatibility);
  });

  it('serializes numeric runtime channels in stable SVG transform order around the node pivot', () => {
    const channels = parseTransformChannels('translate(18px, 9px) rotate(30deg) scale(1.2, 0.8)')!;
    expect(resolveNodeRuntimeSvgTransform(node, {
      [node.id]: { transformChannels: channels },
    })).toBe('translate(50 40) translate(18 9) rotate(30) scale(1.2 0.8) translate(-50 -40)');
  });

  it('writes interpolated channels into an existing per-target scratch record', () => {
    const from = parseTransformChannels('translate(0px, 0px) rotate(0deg) scale(1)')!;
    const to = parseTransformChannels('translate(100px, 40px) rotate(80deg) scale(2)')!;
    const scratch = {
      translateX: 0,
      translateY: 0,
      rotate: 0,
      scaleX: 1,
      scaleY: 1,
      uniformScale: true,
    };
    const first = interpolateTransformChannels(from, to, 0.25, 0.25, scratch);
    const second = interpolateTransformChannels(from, to, 0.5, 0.5, scratch);
    expect(first).toBe(scratch);
    expect(second).toBe(scratch);
    expect(second).toMatchObject({ translateX: 50, translateY: 20, rotate: 40, scaleX: 1.5 });
  });

  it('treats identity numeric channels as an explicit clear over stale CSS compatibility text', () => {
    const cleared = {
      [node.id]: {
        transform: 'translateX(120px)',
        transformChannels: {
          translateX: 0,
          translateY: 0,
          rotate: 0,
          scaleX: 1,
          scaleY: 1,
          uniformScale: true,
        },
      },
    };
    expect(resolveNodeRuntimeSvgTransform(node, cleared)).toBeUndefined();
    expect(resolveNodeEffectiveSvgTransform(node, cleared)).toMatchObject({
      svgTransform: undefined,
      hasOverrideTransform: false,
    });
  });

  it('pre-parses Live Preview transform endpoints once and reuses numeric scratch per frame', () => {
    const emitted = emitPreviewTransitionEngineLines().join('\n');
    expect(emitted).toContain('var transformFromParsed = prop === "transform" ? parseVisualTransform(fromVal || "") : null;');
    expect(emitted).toContain('var transformToParsed = prop === "transform" ? parseVisualTransform(toVal || "") : null;');
    expect(emitted).toContain('var transformScratch = { tx: 0, ty: 0, rot: 0, sx: 1, sy: 1 };');
    expect(emitted).toContain('interpParsedTr(transformFromParsed, transformToParsed, fromVal, toVal, eased, rawT, transformScratch)');
    expect(emitted).not.toContain('if (prop === "transform") frameVal = interpTrStr(fromVal, toVal, eased, rawT);');
    expect(emitted).toContain('var result = "";');
    expect(emitted).not.toContain('var parts = [];');
    expect(emitted).not.toContain('function rd(n, d)');
  });

  it('keeps advanced CSS transforms on the lossless compatibility path', () => {
    expect(parseTransformChannels('matrix(1, 0.2, 0, 1, 4, 8)')).toBeUndefined();
  });
});
