import { useLayoutEffect, useRef } from 'preact/hooks';
import type { AssetReference, ComponentDefinition, DesignTokenCollection, FolioDocument, PrototypeStateDef } from '../../core/document/types';
import { PrototypeCanvasArtboard } from './PrototypeCanvasArtboard';
import { getPrototypeDockSnapshotGeometry, getPrototypeDockStateFocusBounds, type PrototypeDockSnapshotMode } from './prototypeDockSnapshot';

interface PrototypeDockSnapshotCaptureProps {
  scopeId: string;
  document: FolioDocument;
  state: PrototypeStateDef;
  components: readonly ComponentDefinition[];
  assets: readonly AssetReference[];
  designTokens?: DesignTokenCollection;
  viewportHeight: number;
  cacheKey: string;
  onCaptured: (stateId: string, cacheKey: string, dataUrl: string | null, mode: PrototypeDockSnapshotMode) => void;
}

/** Mounts one offscreen artboard at a time, serializes it, then unmounts it from the dock. */
export function PrototypeDockSnapshotCapture({
  scopeId,
  document,
  state,
  components,
  assets,
  designTokens,
  viewportHeight,
  cacheKey,
  onCaptured,
}: PrototypeDockSnapshotCaptureProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const geometry = getPrototypeDockSnapshotGeometry({
    width: document.width,
    height: document.height,
    viewportHeight,
    focusBounds: getPrototypeDockStateFocusBounds(document, state),
  });

  useLayoutEffect(() => {
    const source = hostRef.current?.querySelector('svg.prototype-canvas-artboard-svg');
    if (!(source instanceof SVGSVGElement)) {
      onCaptured(state.id, cacheKey, null, geometry.mode);
      return;
    }
    try {
      const clone = source.cloneNode(true) as SVGSVGElement;
      clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      clone.setAttribute('width', '88');
      clone.setAttribute('height', '56');
      clone.setAttribute('viewBox', [
        geometry.viewBox.x,
        geometry.viewBox.y,
        geometry.viewBox.width,
        geometry.viewBox.height,
      ].join(' '));
      clone.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      clone.setAttribute('style', 'display:block;width:88px;height:56px;background:transparent;');

      // Inline the SVG presentation styles so the data-URL snapshot does not rely
      // on the editor stylesheet after it has been detached from the live DOM.
      const sourceElements = [source, ...Array.from(source.querySelectorAll('*'))];
      const cloneElements = [clone, ...Array.from(clone.querySelectorAll('*'))];
      const styleProperties = [
        'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-linecap',
        'stroke-linejoin', 'stroke-dasharray', 'opacity', 'font-family',
        'font-size', 'font-weight', 'text-anchor', 'dominant-baseline',
        'visibility', 'display', 'filter', 'clip-path',
      ];
      for (let index = 0; index < Math.min(sourceElements.length, cloneElements.length); index += 1) {
        const computed = window.getComputedStyle(sourceElements[index]);
        const declarations = styleProperties
          .map((property) => property + ':' + computed.getPropertyValue(property))
          .filter((entry) => !entry.endsWith(':'));
        if (declarations.length > 0) cloneElements[index].setAttribute(
          'style',
          (cloneElements[index].getAttribute('style') ?? '') + ';' + declarations.join(';'),
        );
      }
      const markup = new XMLSerializer().serializeToString(clone);
      const dataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(markup);
      onCaptured(state.id, cacheKey, dataUrl, geometry.mode);
    } catch {
      onCaptured(state.id, cacheKey, null, geometry.mode);
    }
  }, [cacheKey, geometry.mode, geometry.viewBox.height, geometry.viewBox.y, geometry.viewBox.width, onCaptured, state.id]);

  return (
    <div
      ref={hostRef}
      data-testid="prototype-dock-snapshot-capture"
      aria-hidden="true"
      inert
      style={{
        position: 'fixed',
        left: '-20000px',
        top: '0px',
        width: document.width + 'px',
        height: document.height + 'px',
        overflow: 'hidden',
        opacity: 0,
        pointerEvents: 'none',
        zIndex: -1,
      }}
    >
      <PrototypeCanvasArtboard
        scopeId={scopeId}
        document={document}
        state={state}
        components={components}
        assets={assets}
        designTokens={designTokens}
        onSelectNode={() => undefined}
        onMoveNode={() => undefined}
      />
    </div>
  );
}
