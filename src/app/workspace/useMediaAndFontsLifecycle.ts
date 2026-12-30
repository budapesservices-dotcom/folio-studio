import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import { getActiveDocument } from '../../core/document/project';
import {
  collectProjectGoogleFontFaces,
  ensureStudioCustomFontsLoaded,
  ensureStudioGoogleFontsReady,
  formatCustomFontCssStack,
} from '../../core/document/fonts';
import {
  createImageNodeFromAsset,
  getAssetCacheRevision,
  ingestFontFile,
  ingestImageFile,
  ingestVideoFile,
  subscribeAssetCacheUpdates,
} from '../../core/persistence/assetStore';
import type { AssetReference, FolioProject, ImageNode } from '../../core/document/types';
import { createAssetProvenanceSnapshot, isStockMediaSearchItem, type StockMediaSearchItem } from '../../core/document/stockMedia';
import type { EditorTarget } from '../editorContext';
import type { CanonicalEditorStore } from '../editorStore';
import type { MainCanvasCommandClient, WorkspaceCommandClient } from '../mainCanvasCommandClient';

/**
 * Pure helper that replaces an ImageNode's source asset while strictly preserving
 * its node ID, position, dimensions, hierarchy, styling, responsive overrides,
 * and accessibility metadata (unless `keepAlt: false` is explicitly requested).
 */
export function buildReplacedImageNode(
  existing: ImageNode,
  asset: AssetReference,
  options?: { keepAlt?: boolean },
): ImageNode {
  const keepAlt = options?.keepAlt !== false;
  const fallbackAlt = asset.name.replace(/\.[^.]+$/, '').trim() || existing.name;
  return {
    ...existing,
    assetId: asset.id,
    naturalWidth: asset.width ?? existing.naturalWidth,
    naturalHeight: asset.height ?? existing.naturalHeight,
    alt: keepAlt ? existing.alt : fallbackAlt,
  };
}

export interface UseMediaAndFontsLifecycleOptions {
  project: FolioProject;
  activeEditorId: EditorTarget;
  isHydrating: boolean;
  canonicalStore: CanonicalEditorStore;
  componentStore: CanonicalEditorStore;
  mainCommandClient: MainCanvasCommandClient;
  componentCommandClient: WorkspaceCommandClient;
  selectionSourceRef: { current: 'canvas' | 'layers' | 'inspector' };
  setInspectorVisible: (visible: boolean) => void;
  setNotice: (message: string) => void;
}

/**
 * Manages Studio Google Fonts / @font-face dynamic stylesheet loading,
 * SHA-256 deduplicated image ingestion, and custom font file import (.woff2/.woff/.ttf/.otf).
 */
export function useMediaAndFontsLifecycle({
  project,
  activeEditorId,
  isHydrating,
  canonicalStore,
  componentStore,
  mainCommandClient,
  componentCommandClient,
  selectionSourceRef,
  setInspectorVisible,
  setNotice,
}: UseMediaAndFontsLifecycleOptions) {
  const projectGoogleFontFaces = useMemo(() => collectProjectGoogleFontFaces(project), [project]);
  const projectGoogleFontFacesKey = projectGoogleFontFaces.map((face) => `${face.family}:${face.weight}`).join('|');
  const [, setFontLoadRevision] = useState(0);
  const [assetCacheRevision, setAssetCacheRevision] = useState(() => getAssetCacheRevision());

  useEffect(() => subscribeAssetCacheUpdates(() => {
    setAssetCacheRevision(getAssetCacheRevision());
  }), []);

  useEffect(() => {
    let cancelled = false;
    void ensureStudioGoogleFontsReady(projectGoogleFontFaces).then(() => {
      if (!cancelled) setFontLoadRevision((revision) => revision + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [projectGoogleFontFaces, projectGoogleFontFacesKey]);

  useEffect(() => {
    ensureStudioCustomFontsLoaded(project.assets);
  }, [project.assets, assetCacheRevision]);

  const handleInsertImageFiles = useCallback(async (
    files: readonly File[],
    targetEditor: EditorTarget = activeEditorId,
    dropPoint?: { x: number; y: number },
  ) => {
    if (isHydrating || files.length === 0) return;
    const targetDoc = targetEditor === 'component'
      ? getActiveDocument(componentStore.getSnapshot().editorState.project)
      : getActiveDocument(canonicalStore.getSnapshot().editorState.project);
    let insertedCount = 0;
    let reusedCount = 0;
    let sanitizedSvgCount = 0;
    let latestPortabilityWarning: string | null = null;
    const errors: string[] = [];

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      try {
        const existingAssets = canonicalStore.getSnapshot().editorState.project.assets;
        const ingested = await ingestImageFile(file, existingAssets);
        if (ingested.deduplicated) reusedCount += 1;
        if (ingested.asset.mimeType === 'image/svg+xml') sanitizedSvgCount += 1;
        if (ingested.portabilityWarning) latestPortabilityWarning = ingested.portabilityWarning;

        const offset = i * 28;
        const assetW = ingested.asset.width ?? 360;
        const assetH = ingested.asset.height ?? 240;
        const imageNode = createImageNodeFromAsset(ingested.asset, {
          x: dropPoint ? Math.round(dropPoint.x - Math.min(480, assetW) / 2 + offset) : Math.round(120 + offset),
          y: dropPoint ? Math.round(dropPoint.y - Math.min(360, assetH) / 2 + offset) : Math.round(120 + offset),
          maxDimension: Math.max(160, Math.min(520, Math.round(targetDoc.width * 0.65))),
        });

        if (targetEditor === 'component') {
          const res = componentCommandClient.insertImageWithAsset(
            ingested.asset,
            imageNode,
            `Insert image "${imageNode.name}"`,
          );
          if (res.status === 'applied') {
            mainCommandClient.upsertAsset(ingested.asset, `Register asset "${ingested.asset.name}"`);
            insertedCount += 1;
          }
        } else {
          const res = mainCommandClient.insertImageWithAsset(
            ingested.asset,
            imageNode,
            `Insert image "${imageNode.name}"`,
          );
          if (res.status === 'applied') insertedCount += 1;
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Unsupported image file.';
        errors.push(`${file.name}: ${msg}`);
      }
    }

    if (insertedCount > 0) {
      selectionSourceRef.current = 'canvas';
      setInspectorVisible(true);
      const details: string[] = [];
      if (reusedCount > 0) details.push(`${reusedCount} deduplicated`);
      if (sanitizedSvgCount > 0) details.push(`${sanitizedSvgCount} SVG sanitized`);
      const suffix = details.length > 0 ? ` (${details.join(', ')})` : '';
      const baseNotice = `Inserted ${insertedCount} image${insertedCount === 1 ? '' : 's'}${suffix}.`;
      setNotice(latestPortabilityWarning ? `${baseNotice} Warning: ${latestPortabilityWarning}` : baseNotice);
    } else if (errors.length > 0) {
      setNotice(errors[0]);
    }
  }, [
    activeEditorId,
    canonicalStore,
    componentCommandClient,
    componentStore,
    isHydrating,
    mainCommandClient,
    selectionSourceRef,
    setInspectorVisible,
    setNotice,
  ]);

  const handleImportFontFiles = useCallback(async (
    files: readonly File[],
    targetEditor: EditorTarget = activeEditorId,
  ) => {
    if (isHydrating || files.length === 0) return;
    let importedCount = 0;
    let reusedCount = 0;
    let lastFamilyName = '';
    let latestPortabilityWarning: string | null = null;
    const errors: string[] = [];

    for (const file of files) {
      try {
        const existingAssets = canonicalStore.getSnapshot().editorState.project.assets;
        const ingested = await ingestFontFile(file, existingAssets);
        if (ingested.deduplicated) reusedCount += 1;
        if (ingested.portabilityWarning) latestPortabilityWarning = ingested.portabilityWarning;

        const res = mainCommandClient.upsertAsset(
          ingested.asset,
          `Import font "${ingested.familyName}"`,
        );
        if (res.status === 'applied') {
          importedCount += 1;
          lastFamilyName = ingested.familyName;
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Unsupported font file.';
        errors.push(`${file.name}: ${msg}`);
      }
    }

    if (importedCount > 0) {
      const updatedProject = canonicalStore.getSnapshot().editorState.project;
      ensureStudioCustomFontsLoaded(updatedProject.assets);

      let appliedToText = false;
      if (lastFamilyName) {
        const targetStore = targetEditor === 'component' ? componentStore : canonicalStore;
        const targetClient = targetEditor === 'component' ? componentCommandClient : mainCommandClient;
        const snap = targetStore.getSnapshot().editorState;
        const activeDoc = getActiveDocument(snap.project);
        const selectedTextNodes = snap.selectedNodeIds
          .map((id) => activeDoc.nodes.find((n) => n.id === id))
          .filter((node): node is Extract<typeof activeDoc.nodes[number], { type: 'text' }> => node?.type === 'text');
        if (selectedTextNodes.length > 0) {
          const stack = formatCustomFontCssStack(lastFamilyName);
          targetClient.transformNodes(
            selectedTextNodes.map((node) => ({
              ...node,
              style: { ...node.style, fontFamily: stack },
            })),
            `Apply imported font "${lastFamilyName}"`,
          );
          appliedToText = true;
        }
      }

      const details: string[] = [];
      if (reusedCount > 0) details.push(`${reusedCount} deduplicated`);
      if (appliedToText) details.push('applied to selection');
      const suffix = details.length > 0 ? ` (${details.join(', ')})` : '';
      const baseNotice =
        importedCount === 1
          ? `Imported font "${lastFamilyName}"${suffix}.`
          : `Imported ${importedCount} custom fonts${suffix}.`;
      setNotice(latestPortabilityWarning ? `${baseNotice} Warning: ${latestPortabilityWarning}` : baseNotice);
    } else if (errors.length > 0) {
      setNotice(errors[0]);
    }
  }, [
    activeEditorId,
    canonicalStore,
    componentCommandClient,
    componentStore,
    isHydrating,
    mainCommandClient,
    setNotice,
  ]);

  const handleReplaceImageFile = useCallback(async (
    nodeId: string,
    file: File,
    options?: { keepAlt?: boolean },
    targetEditor: EditorTarget = activeEditorId,
  ) => {
    if (isHydrating || !file) return;
    const targetStore = targetEditor === 'component' ? componentStore : canonicalStore;
    const targetClient = targetEditor === 'component' ? componentCommandClient : mainCommandClient;
    const targetDoc = getActiveDocument(targetStore.getSnapshot().editorState.project);
    const existing = targetDoc.nodes.find((node) => node.id === nodeId);
    if (!existing || existing.type !== 'image') {
      setNotice('Select an image layer to replace its source.');
      return;
    }

    try {
      const existingAssets = canonicalStore.getSnapshot().editorState.project.assets;
      const ingested = await ingestImageFile(file, existingAssets);

      if (targetEditor === 'component') {
        componentCommandClient.upsertAsset(ingested.asset, `Register asset "${ingested.asset.name}"`);
        mainCommandClient.upsertAsset(ingested.asset, `Register asset "${ingested.asset.name}"`);
      } else {
        mainCommandClient.upsertAsset(ingested.asset, `Register asset "${ingested.asset.name}"`);
      }

      const updated = buildReplacedImageNode(existing, ingested.asset, options);
      const res = targetClient.transformNodes([updated], `Replace image "${existing.name}"`);
      if (res.status === 'applied') {
        const details: string[] = [];
        if (ingested.deduplicated) details.push('deduplicated');
        if (ingested.asset.mimeType === 'image/svg+xml') details.push('SVG sanitized');
        const suffix = details.length > 0 ? ` (${details.join(', ')})` : '';
        const baseNotice = `Replaced image "${existing.name}" with "${ingested.asset.name}"${suffix}.`;
        setNotice(
          ingested.portabilityWarning ? `${baseNotice} Warning: ${ingested.portabilityWarning}` : baseNotice,
        );
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unsupported image file.';
      setNotice(`${file.name}: ${msg}`);
    }
  }, [
    activeEditorId,
    canonicalStore,
    componentCommandClient,
    componentStore,
    isHydrating,
    mainCommandClient,
    setNotice,
  ]);

  const handleUploadMediaAsset = useCallback(async (
    file: File,
    kind: 'image' | 'video',
    targetEditor: EditorTarget = activeEditorId,
  ): Promise<{ asset: AssetReference | null; error?: string }> => {
    if (isHydrating || !file) return { asset: null };
    try {
      const existingAssets = canonicalStore.getSnapshot().editorState.project.assets;
      const ingested = kind === 'video'
        ? await ingestVideoFile(file, existingAssets)
        : await ingestImageFile(file, existingAssets);

      if (targetEditor === 'component') {
        componentCommandClient.upsertAsset(ingested.asset, `Register asset "${ingested.asset.name}"`);
        mainCommandClient.upsertAsset(ingested.asset, `Register asset "${ingested.asset.name}"`);
      } else {
        mainCommandClient.upsertAsset(ingested.asset, `Register asset "${ingested.asset.name}"`);
      }

      const details: string[] = [];
      if (ingested.deduplicated) details.push('deduplicated');
      if (ingested.asset.mimeType === 'image/svg+xml') details.push('SVG sanitized');
      const suffix = details.length > 0 ? ` (${details.join(', ')})` : '';
      const label = kind === 'video' ? 'video' : 'image';
      const baseNotice = `Loaded ${label} asset "${ingested.asset.name}"${suffix}.`;
      setNotice(
        ingested.portabilityWarning ? `${baseNotice} Warning: ${ingested.portabilityWarning}` : baseNotice,
      );
      return { asset: ingested.asset };
    } catch (error) {
      const msg = error instanceof Error ? error.message : `Unsupported ${kind} file.`;
      setNotice(`${file.name}: ${msg}`);
      return { asset: null, error: msg };
    }
  }, [
    activeEditorId,
    canonicalStore,
    componentCommandClient,
    isHydrating,
    mainCommandClient,
    setNotice,
  ]);

  const handleImportStockMedia = useCallback(async (
    item: StockMediaSearchItem,
    workerUrl: string,
    targetEditor: EditorTarget = activeEditorId,
  ): Promise<{ asset: AssetReference | null; error?: string }> => {
    if (isHydrating) return { asset: null };
    if (!isStockMediaSearchItem(item)) return { asset: null, error: 'The stock provider returned incomplete media or license metadata.' };

    try {
      const provenance = createAssetProvenanceSnapshot(item);
      const existingAssets = canonicalStore.getSnapshot().editorState.project.assets;
      let asset: AssetReference;

      if (item.provider === 'unsplash') {
        if (!workerUrl) return { asset: null, error: 'Configure your FOLIO Stock Media Worker URL before importing Unsplash media.' };
        if (!item.downloadTrackingUrl) return { asset: null, error: 'Unsplash did not provide a download-tracking URL. This result cannot be imported.' };
        const tracked = await fetch(`${workerUrl.replace(/\/+$/, '')}/v1/track-unsplash-download`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ downloadTrackingUrl: item.downloadTrackingUrl }),
        });
        if (!tracked.ok) {
          const payload = await tracked.json().catch(() => null) as { error?: string } | null;
          throw new Error(payload?.error ?? `Unsplash download tracking failed (HTTP ${tracked.status}).`);
        }
        asset = {
          id: `stock-unsplash-${item.providerAssetId}`,
          name: item.name,
          kind: 'image',
          mimeType: 'image/jpeg',
          source: item.sourceUrl,
          createdAt: new Date().toISOString(),
          ...(item.width ? { width: item.width } : {}),
          ...(item.height ? { height: item.height } : {}),
          provenance,
        };
      } else if (item.provider === 'wikimedia-commons' && !workerUrl) {
        // Wikimedia file URLs are public. Without a proxy, preserve the source URL and
        // the exact file license rather than silently converting an external URL to an unlicensed local copy.
        asset = {
          id: `stock-wikimedia-${item.providerAssetId}`,
          name: item.name,
          kind: item.mediaKind,
          mimeType: item.mimeType,
          source: item.sourceUrl,
          createdAt: new Date().toISOString(),
          ...(item.width ? { width: item.width } : {}),
          ...(item.height ? { height: item.height } : {}),
          ...(item.durationSec !== undefined ? { durationSec: item.durationSec } : {}),
          provenance,
        };
      } else {
        if (!workerUrl) {
          return {
            asset: null,
            error: `${item.provider} media must be downloaded through your FOLIO Stock Media Worker. Configure its URL first.`,
          };
        }
        const response = await fetch(`${workerUrl.replace(/\/+$/, '')}/v1/import`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: item.provider, sourceUrl: item.sourceUrl }),
        });
        if (!response.ok) {
          const payload = await response.json().catch(() => null) as { error?: string } | null;
          throw new Error(payload?.error ?? `Stock media download failed (HTTP ${response.status}).`);
        }
        const blob = await response.blob();
        const mimeType = (response.headers.get('Content-Type') ?? item.mimeType).split(';')[0].trim().toLowerCase();
        const fileName = response.headers.get('X-Folio-File-Name') || item.name;
        const file = new File([blob], fileName, { type: mimeType });
        const ingested = item.mediaKind === 'video'
          ? await ingestVideoFile(file, existingAssets)
          : await ingestImageFile(file, existingAssets);
        asset = { ...ingested.asset, provenance };
        if (ingested.portabilityWarning) setNotice(ingested.portabilityWarning);
      }

      const targetClient = targetEditor === 'component' ? componentCommandClient : mainCommandClient;
      const result = targetClient.upsertAsset(asset, `Import ${item.provider} media "${item.name}"`);
      if (result.status !== 'applied' && result.status !== 'no-op') {
        return { asset: null, error: 'FOLIO could not register the imported stock asset.' };
      }
      if (targetEditor === 'component') {
        mainCommandClient.upsertAsset(asset, `Register shared stock asset "${item.name}"`);
      }
      const suffix = asset.source.startsWith('https://') ? ' (linked source)' : ' (stored in project assets)';
      setNotice(`Imported ${item.provider} ${item.mediaKind} "${item.name}"${suffix}. License and attribution details were recorded.`);
      return { asset };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unable to import this stock media item.';
      setNotice(`${item.name}: ${msg}`);
      return { asset: null, error: msg };
    }
  }, [
    activeEditorId,
    canonicalStore,
    componentCommandClient,
    isHydrating,
    mainCommandClient,
    setNotice,
  ]);

  return {
    handleInsertImageFiles,
    handleReplaceImageFile,
    handleUploadMediaAsset,
    handleImportStockMedia,
    handleImportFontFiles,
  };
}
