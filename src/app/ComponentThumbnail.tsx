import { useEffect, useMemo, useState } from 'preact/hooks';
import type { AssetReference, ComponentDefinition, DesignTokenCollection } from '../core/document/types';
import { resolveComponentDefaultNodes } from '../core/document/components';
import { getEffectiveLayerStates } from '../core/document/layers';
import { getAssetCacheRevision, subscribeAssetCacheUpdates } from '../core/persistence/assetStore';
import { lazy, Suspense } from 'preact/compat';
import { sanitizeMaskIdSegment } from '../engines/canvas/svgIds';
import { computeAutoLayoutNodes } from '../engines/layout/autoLayout';

const LazyDocumentArtworkContent = lazy(() =>
  import('../engines/canvas/artwork').then((module) => ({ default: module.DocumentArtworkContent })),
);

/**
 * Renders a live, proportional SVG preview of a ComponentDefinition's document.
 * Uses the exact same contract resolution (Master -> Default Variants -> Default Slots -> Tokens),
 * Auto-Layout, artwork, group, and clipping-mask pipeline as the Canvas engine
 * with a thumbnail-scoped mask ID prefix so DOM mask IDs never collide.
 */
export function ComponentThumbnail({
  component,
  components = [],
  designTokens,
  assets,
}: {
  component: ComponentDefinition;
  components?: ComponentDefinition[];
  designTokens?: DesignTokenCollection;
  assets?: readonly AssetReference[];
}) {
  const doc = component.document;
  const [, setAssetCacheRevision] = useState(() => getAssetCacheRevision());
  const [, setRigRuntimeRevision] = useState(0);

  useEffect(() => subscribeAssetCacheUpdates(() => {
    setAssetCacheRevision(getAssetCacheRevision());
  }), []);

  useEffect(() => {
    if (!doc.rigs?.length) return;
    let cancelled = false;
    void import('../engines/canvas/animationFrameDom')
      .then((module) => module.preloadCanvasAnimationFrameRuntime({ componentWorkload: true }))
      .then(() => {
        if (!cancelled) setRigRuntimeRevision((revision) => revision + 1);
      })
      .catch((error: unknown) => {
        if (!cancelled) console.error('[FOLIO] Component thumbnail rig runtime preload failed.', error);
      });
    return () => {
      cancelled = true;
    };
  }, [component.id, doc.rigs]);

  const resolvedDoc = useMemo(() => {
    const resolvedNodes = resolveComponentDefaultNodes(component, designTokens);
    return { ...doc, nodes: resolvedNodes };
  }, [component, doc, designTokens]);

  const thumbnailGeometry = useMemo(() => {
    const laidOutNodes = computeAutoLayoutNodes(resolvedDoc.nodes, {
      breakpoint: 'desktop',
      tokens: designTokens,
      canvasWidth: resolvedDoc.width,
    });
    const visibleNodes = laidOutNodes.filter((node) => node.onCanvas !== false);
    const states = getEffectiveLayerStates(visibleNodes);
    const renderedLeaves = visibleNodes.filter((node) => node.type !== 'group' && states.get(node.id)?.visible);
    if (renderedLeaves.length === 0) return null;

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;

    for (const node of renderedLeaves) {
      minX = Math.min(minX, node.x);
      minY = Math.min(minY, node.y);
      maxX = Math.max(maxX, node.x + Math.max(1, node.width));
      maxY = Math.max(maxY, node.y + Math.max(1, node.height));
    }

    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const padding = Math.max(6, Math.round(Math.max(contentW, contentH) * 0.08));
    const vbX = Math.floor(minX - padding);
    const vbY = Math.floor(minY - padding);
    const vbW = Math.ceil(contentW + padding * 2);
    const vbH = Math.ceil(contentH + padding * 2);

    return {
      viewBox: `${vbX} ${vbY} ${vbW} ${vbH}`,
      maskPrefix: `folio-thumb-mask-${sanitizeMaskIdSegment(component.id)}`,
    };
  }, [component.id, designTokens, resolvedDoc.nodes, resolvedDoc.width]);

  if (!thumbnailGeometry) {
    return (
      <span class="component-rack-thumbnail component-rack-thumbnail-empty" aria-hidden="true">
        <span class="component-rack-thumbnail-placeholder">Empty</span>
      </span>
    );
  }

  return (
    <span class="component-rack-thumbnail" aria-hidden="true">
      <svg
        class="component-rack-thumbnail-svg"
        viewBox={thumbnailGeometry.viewBox}
        preserveAspectRatio="xMidYMid meet"
        role="presentation"
      >
        <Suspense fallback={null}>
          <LazyDocumentArtworkContent
            document={resolvedDoc}
            components={components}
            maskPrefix={thumbnailGeometry.maskPrefix}
            tokens={designTokens}
            assets={assets}
          />
        </Suspense>
      </svg>
    </span>
  );
}
