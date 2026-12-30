import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchStockMedia } from '../src/app/workspace/mediaFill/stockMediaSearch';
import type { StockMediaSearchItem } from '../src/core/document/stockMedia';

afterEach(() => {
  vi.unstubAllGlobals();
});

const commonsPayload = {
  query: {
    pages: [
      {
        pageid: 123,
        title: 'File:Licensed ocean.jpg',
        imageinfo: [{
          mime: 'image/jpeg',
          url: 'https://upload.wikimedia.org/wikipedia/commons/a/ab/ocean.jpg',
          thumburl: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/ocean.jpg/480px-ocean.jpg',
          descriptionurl: 'https://commons.wikimedia.org/wiki/File:Licensed_ocean.jpg',
          width: 1600,
          height: 900,
          extmetadata: {
            Artist: { value: 'A. Photographer' },
            Credit: { value: 'A. Photographer / source archive' },
            LicenseShortName: { value: 'CC BY-SA 4.0' },
            LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0/' },
            AttributionRequired: { value: 'true' },
          },
        }],
      },
      {
        pageid: 124,
        title: 'File:No license.jpg',
        imageinfo: [{
          mime: 'image/jpeg',
          url: 'https://upload.wikimedia.org/wikipedia/commons/no-license.jpg',
          thumburl: 'https://upload.wikimedia.org/wikipedia/commons/no-license-thumb.jpg',
          descriptionurl: 'https://commons.wikimedia.org/wiki/File:No_license.jpg',
          extmetadata: { LicenseShortName: { value: 'Unknown' } },
        }],
      },
      {
        pageid: 125,
        title: 'File:Ogg video.ogv',
        imageinfo: [{
          mime: 'video/ogg',
          url: 'https://upload.wikimedia.org/wikipedia/commons/video.ogv',
          thumburl: 'https://upload.wikimedia.org/wikipedia/commons/video-thumb.jpg',
          descriptionurl: 'https://commons.wikimedia.org/wiki/File:Ogg_video.ogv',
          extmetadata: {
            LicenseShortName: { value: 'CC BY 4.0' },
            LicenseUrl: { value: 'https://creativecommons.org/licenses/by/4.0/' },
          },
        }],
      },
    ],
  },
};

const workerItem: StockMediaSearchItem = {
  provider: 'pexels',
  providerAssetId: 'pexels-1',
  mediaKind: 'image',
  name: 'Ocean',
  mimeType: 'image/jpeg',
  thumbnailUrl: 'https://images.pexels.com/photos/1/medium.jpeg',
  sourceUrl: 'https://images.pexels.com/photos/1/large.jpeg',
  assetPageUrl: 'https://www.pexels.com/photo/1/',
  creatorName: 'Creator',
  licenseName: 'Pexels License',
  licenseUrl: 'https://www.pexels.com/license/',
  attributionText: 'Photo by Creator on Pexels',
  attributionRequired: false,
  apiGuidelinesUrl: 'https://www.pexels.com/api/documentation/',
};

describe('stock media search adapters', () => {
  it('searches Wikimedia Commons and only returns files with supported MIME and explicit HTTPS licenses', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify(commonsPayload), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const results = await searchStockMedia('ocean', 'image', 'wikimedia-commons', '');
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      provider: 'wikimedia-commons',
      providerAssetId: '123',
      mediaKind: 'image',
      licenseName: 'CC BY-SA 4.0',
      licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
      attributionRequired: true,
    });
    const requestedUrl = new URL(String(fetchMock.mock.calls[0][0]));
    expect(requestedUrl.searchParams.get('formatversion')).toBe('2');
    expect(requestedUrl.searchParams.get('origin')).toBe('*');
  });

  it('searches Pexels through the configured Worker and validates normalized license data', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response(JSON.stringify({ items: [workerItem] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const results = await searchStockMedia('ocean', 'image', 'pexels', 'https://stock.example.workers.dev/');
    expect(results).toEqual([workerItem]);
    const requestedUrl = new URL(String(fetchMock.mock.calls[0][0]));
    expect(requestedUrl.origin).toBe('https://stock.example.workers.dev');
    expect(requestedUrl.pathname).toBe('/v1/search');
    expect(requestedUrl.searchParams.get('provider')).toBe('pexels');
    expect(requestedUrl.searchParams.get('q')).toBe('ocean');
  });

  it('does not send unsupported or unsafe Worker URLs to fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(searchStockMedia('ocean', 'image', 'pixabay', 'http://stock.example.workers.dev'))
      .rejects.toThrow(/HTTPS FOLIO Stock Media Worker URL/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
