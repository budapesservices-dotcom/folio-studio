import { describe, expect, it } from 'vitest';
import type { AssetReference } from '../src/core/document/types';
import { createInitialProject } from '../src/core/document/factory';
import {
  buildProjectAssetCreditsHtml,
  buildProjectAssetCreditsMarkdown,
  createProjectAssetLicenseReport,
  serializeProjectAssetLicenseReport,
} from '../src/core/document/mediaProvenance';
import {
  createAssetProvenanceSnapshot,
  isAllowedStockMediaWorkerUrl,
  isStockMediaSearchItem,
  normalizeStockMediaWorkerUrl,
  type StockMediaSearchItem,
} from '../src/core/document/stockMedia';
import { isAssetReference } from '../src/core/document/validation/assetsAndCode';

const sample: StockMediaSearchItem = {
  provider: 'unsplash',
  providerAssetId: 'photo-abc',
  mediaKind: 'image',
  name: 'Quiet ocean',
  mimeType: 'image/jpeg',
  thumbnailUrl: 'https://images.unsplash.com/photo-abc?w=400',
  sourceUrl: 'https://images.unsplash.com/photo-abc?w=1600',
  downloadTrackingUrl: 'https://api.unsplash.com/photos/photo-abc/download',
  assetPageUrl: 'https://unsplash.com/photos/photo-abc?utm_source=folio_studio&utm_medium=referral',
  creatorName: 'A. Photographer',
  creatorUrl: 'https://unsplash.com/@photographer?utm_source=folio_studio&utm_medium=referral',
  licenseName: 'Unsplash License + API Guidelines',
  licenseUrl: 'https://unsplash.com/license',
  attributionText: 'Photo by A. Photographer on Unsplash (via FOLIO)',
  attributionRequired: true,
  apiGuidelinesUrl: 'https://unsplash.com/documentation',
  width: 1600,
  height: 900,
};

describe('stock media provenance and license records', () => {
  it('accepts complete provider metadata and rejects unsafe source/license URLs', () => {
    expect(isStockMediaSearchItem(sample)).toBe(true);
    expect(isStockMediaSearchItem({ ...sample, sourceUrl: 'javascript:alert(1)' })).toBe(false);
    expect(isStockMediaSearchItem({ ...sample, licenseUrl: 'http://license.example.com' })).toBe(false);
  });

  it('creates a validated AssetReference provenance snapshot without storing API credentials', () => {
    const provenance = createAssetProvenanceSnapshot(sample, '2026-12-30T12:00:00.000Z');
    const asset: AssetReference = {
      id: 'stock-unsplash-photo-abc',
      name: sample.name,
      kind: 'image',
      mimeType: sample.mimeType,
      source: sample.sourceUrl,
      createdAt: '2026-12-30T12:00:00.000Z',
      provenance,
    };
    expect(isAssetReference(asset)).toBe(true);
    expect(JSON.stringify(asset)).not.toContain('access_key');
    expect(JSON.stringify(asset)).not.toContain('client_secret');
  });

  it('exports stock attribution, license links, and unverified external URLs in reports', () => {
    const project = createInitialProject('Stock Media License Report');
    project.assets = [
      {
        id: 'stock-unsplash-photo-abc',
        name: sample.name,
        kind: 'image',
        mimeType: sample.mimeType,
        source: sample.sourceUrl,
        createdAt: '2026-12-30T12:00:00.000Z',
        provenance: createAssetProvenanceSnapshot(sample, '2026-12-30T12:00:00.000Z'),
      },
      {
        id: 'private-remote-image',
        name: 'Private CDN image',
        kind: 'image',
        mimeType: 'image/jpeg',
        source: 'https://media.example.com/private-photo.jpg',
        createdAt: '2026-12-30T12:00:00.000Z',
      },
    ];
    const report = createProjectAssetLicenseReport(project);
    expect(report.records).toHaveLength(1);
    expect(report.unverifiedExternalReferences).toContainEqual(expect.objectContaining({
      reference: 'asset',
      url: 'https://media.example.com/private-photo.jpg',
    }));
    expect(serializeProjectAssetLicenseReport(project)).toContain('"attributionRequired": true');
    expect(buildProjectAssetCreditsMarkdown(project)).toContain('Photo by A. Photographer');
    expect(buildProjectAssetCreditsMarkdown(project)).toContain('External URLs without imported license metadata');
    expect(buildProjectAssetCreditsHtml(project)).toContain('Unsplash License');
  });

  it('only accepts HTTPS worker endpoints outside local development', () => {
    expect(isAllowedStockMediaWorkerUrl('https://stock.example.workers.dev')).toBe(true);
    expect(isAllowedStockMediaWorkerUrl('http://localhost:8787')).toBe(true);
    expect(isAllowedStockMediaWorkerUrl('http://stock.example.workers.dev')).toBe(false);
    expect(isAllowedStockMediaWorkerUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedStockMediaWorkerUrl('https://stock.example.workers.dev/api')).toBe(false);
    expect(isAllowedStockMediaWorkerUrl('https://user:pass@stock.example.workers.dev')).toBe(false);
    expect(isAllowedStockMediaWorkerUrl('https://stock.example.workers.dev/?key=secret')).toBe(false);
    expect(normalizeStockMediaWorkerUrl(' https://stock.example.workers.dev/ ')).toBe('https://stock.example.workers.dev');
  });
});
