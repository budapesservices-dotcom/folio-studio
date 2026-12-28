import { useLayoutEffect, useRef } from 'preact/hooks';
import type { AssetReference, ComponentDefinition, DesignTokenCollection, FolioDocument, PrototypeStateDef } from '../../core/document/types';
import { PrototypeCanvasArtboard } from './PrototypeCanvasArtboard';
import {
  getPrototypeDockSnapshotGeometry,
  getPrototypeDockStateFocusBounds,
  serializePrototypeArtboardSvg,
  type PrototypeDockSnapshotMode,
} from './prototypeDockSnapshot';

interface PrototypeDockSnapshotCaptureProps {
  scopeId: string;
  document: FolioDocument;
  state: PrototypeStateDef;
  components: readonly ComponentDefinition[];
  assets: readonly AssetReference[];
  designTokens?: DesignTokenCollection;
  viewportHeight: number;
  cacheKey: string;
  onCaptured: (
    stateId: string,
    cacheKey: string,
    dataUrl: string | null,
    mode: PrototypeDockSnapshotMode,
    artboardDataUrl: string | null,
  ) => void;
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
      onCaptured(state.id, cacheKey, null, geometry.mode, null);
      return;
    }
    try {
      const dataUrl = serializePrototypeArtboardSvg(source, {
        width: 88,
        height: 56,
        viewBox: [
          geometry.viewBox.x,
          geometry.viewBox.y,
          geometry.viewBox.width,
          geometry.viewBox.height,
        ].join(' '),
        preserveAspectRatio: 'xMidYMid meet',
      });
      const artboardDataUrl = serializePrototypeArtboardSvg(source, {
        width: document.width,
        height: document.height,
        viewBox: '0 0 ' + document.width + ' ' + document.height,
        preserveAspectRatio: 'none',
      });
      onCaptured(state.id, cacheKey, dataUrl, geometry.mode, artboardDataUrl);
    } catch {
      onCaptured(state.id, cacheKey, null, geometry.mode, null);
    }
  }, [cacheKey, geometry.mode, geometry.viewBox.height, geometry.viewBox.y, geometry.viewBox.width, onCaptured, state.id]);

  return (
    <div
      ref={hostRef}
      data-testid="prototype-dock-snapshot-capture"
      aria-hidden="true"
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
