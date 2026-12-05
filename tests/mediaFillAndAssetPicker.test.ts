import { describe, expect, it } from 'vitest';
import {
  collectNodeMediaFillAssetIds,
  computeMediaFillImageRect,
  createDefaultImageFill,
  createDefaultVideoFill,
  isSafeMediaFillUrl,
  remapNodeMediaFillAssetIds,
} from '../src/core/document/mediaFill';
import {
  createBlankProject,
  createFrameNode,
  createPolygonNode,
  createRectNode,
} from '../src/core/document/factory';
import { isFillPaint } from '../src/core/document/styling';
import type { AssetReference } from '../src/core/document/types';
import { isAssetReference } from '../src/core/document/validation/assetsAndCode';
import { validateAssetUpsertPayload } from '../src/core/commands/validation/systemsAndAssets';
import {
  getAssetBundlePath,
  ingestVideoBytes,
  MAX_VIDEO_ASSET_BYTES,
} from '../src/core/persistence/assetStore';
import { compileFolioProject } from '../src/engines/codegen';
import { compilePageHtmlCss } from '../src/engines/codegen/htmlCssCompiler';

function makeImageAsset(id = 'asset-img-hero'): AssetReference {
  return {
    id,
    kind: 'image',
    name: 'hero-bg.png',
    mimeType: 'image/png',
    source: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    createdAt: '2026-01-01T00:00:00.000Z',
    byteLength: 128,
    width: 1600,
    height: 900,
    sha256: 'a'.repeat(64),
  };
}

function makeVideoAsset(id = 'asset-vid-reel'): AssetReference {
  return {
    id,
    kind: 'video',
    name: 'ambient-loop.mp4',
    mimeType: 'video/mp4',
    source: 'data:video/mp4;base64,AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDE=',
    createdAt: '2026-01-01T00:00:00.000Z',
    byteLength: 2048,
    width: 1920,
    height: 1080,
    durationSec: 12.4,
    sha256: 'b'.repeat(64),
  };
}

describe('Media Fill core schema, validation & geometry', () => {
  it('validates safe HTTP(S) URLs and rejects unsafe schemes', () => {
    expect(isSafeMediaFillUrl('https://cdn.example.com/reel.mp4')).toBe(true);
    expect(isSafeMediaFillUrl('http://localhost:8080/hero.jpg')).toBe(true);
    expect(isSafeMediaFillUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeMediaFillUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeMediaFillUrl('vbscript:msgbox(1)')).toBe(false);
    expect(isSafeMediaFillUrl('/relative/path.mp4')).toBe(false);
  });

  it('validates ImageFillPaint and VideoFillPaint in isFillPaint', () => {
    const imgFill = createDefaultImageFill('fill-img-1', {
      assetId: 'asset-img-hero',
      fit: 'cover',
      positionX: 25,
      positionY: 75,
      opacity: 0.85,
    });
    const vidFill = createDefaultVideoFill('fill-vid-1', {
      url: 'https://cdn.example.com/loop.mp4',
      fit: 'contain',
      autoplay: true,
      loop: false,
      muted: true,
    });
    expect(isFillPaint(imgFill)).toBe(true);
    expect(isFillPaint(vidFill)).toBe(true);

    expect(
      isFillPaint({
        ...imgFill,
        url: 'javascript:alert(1)',
      }),
    ).toBe(false);
    expect(
      isFillPaint({
        ...imgFill,
        fit: 'stretch',
      }),
    ).toBe(false);
    expect(
      isFillPaint({
        ...vidFill,
        positionX: 150,
      }),
    ).toBe(false);
    expect(
      isFillPaint({
        ...vidFill,
        opacity: -0.2,
      }),
    ).toBe(false);
  });

  it('validates video AssetReference and AssetUpsert command payload', () => {
    const vid = makeVideoAsset();
    expect(isAssetReference(vid)).toBe(true);
    expect(
      isAssetReference({
        ...vid,
        mimeType: 'video/x-msvideo',
      }),
    ).toBe(false);
    expect(
      isAssetReference({
        ...vid,
        durationSec: -3,
      }),
    ).toBe(false);

    const ok = validateAssetUpsertPayload({
      asset: {
        id: vid.id,
        name: vid.name,
        kind: 'video',
        mimeType: 'video/mp4',
        source: vid.source,
        createdAt: vid.createdAt,
        byteLength: 2048,
        durationSec: 12.4,
      },
    });
    expect(ok.ok).toBe(true);

    const bad = validateAssetUpsertPayload({
      asset: {
        id: vid.id,
        name: vid.name,
        kind: 'video',
        mimeType: 'video/mp4',
        source: 'data:text/html;base64,PHNjcmlwdD48L3NjcmlwdD4=',
        createdAt: vid.createdAt,
      },
    });
    expect(bad.ok).toBe(false);
  });

  it('computes exact cover, contain, and fill focal geometry', () => {
    // 100x100 square box at (0,0) displaying a 200x100 (2:1) landscape image
    const coverCenter = computeMediaFillImageRect(0, 0, 100, 100, 200, 100, 'cover', 50, 50);
    expect(coverCenter).toEqual({ x: -50, y: 0, width: 200, height: 100 });

    const coverLeft = computeMediaFillImageRect(0, 0, 100, 100, 200, 100, 'cover', 0, 50);
    expect(coverLeft).toEqual({ x: 0, y: 0, width: 200, height: 100 });

    const coverRight = computeMediaFillImageRect(0, 0, 100, 100, 200, 100, 'cover', 100, 50);
    expect(coverRight).toEqual({ x: -100, y: 0, width: 200, height: 100 });

    const containBottom = computeMediaFillImageRect(0, 0, 100, 100, 200, 100, 'contain', 50, 100);
    expect(containBottom).toEqual({ x: 0, y: 50, width: 100, height: 50 });

    const fillStretch = computeMediaFillImageRect(0, 0, 100, 100, 200, 100, 'fill', 20, 80);
    expect(fillStretch).toEqual({ x: 0, y: 0, width: 100, height: 100 });
  });

  it('collects and remaps assetId and posterAssetId across multi-fill stacks', () => {
    const baseFrame = createFrameNode(0);
    const frame = {
      ...baseFrame,
      id: 'frame-1',
      name: 'Hero',
      style: {
        ...baseFrame.style,
        fills: [
          createDefaultVideoFill('fill-v1', { assetId: 'vid-old', posterAssetId: 'poster-old' }),
          createDefaultImageFill('fill-i1', { assetId: 'img-old' }),
        ],
      },
    };

    expect(collectNodeMediaFillAssetIds(frame)).toEqual(['vid-old', 'poster-old', 'img-old']);

    const remapped = remapNodeMediaFillAssetIds(frame, {
      'vid-old': 'vid-new',
      'poster-old': 'poster-new',
      'img-old': 'img-new',
    });
    expect(collectNodeMediaFillAssetIds(remapped)).toEqual(['vid-new', 'poster-new', 'img-new']);
  });
});

describe('Video asset ingestion and bundle path portability', () => {
  it('ingests MP4/WebM bytes, deduplicates by SHA-256, and rejects invalid payloads', async () => {
    const mp4Header = new Uint8Array([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70,
      0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00,
    ]);

    const first = await ingestVideoBytes({
      name: 'hero-loop.mp4',
      mimeType: 'video/mp4',
      bytes: mp4Header,
      width: 1280,
      height: 720,
      durationSec: 8.5,
    });
    expect(first.deduplicated).toBe(false);
    expect(first.asset.kind).toBe('video');
    expect(first.asset.mimeType).toBe('video/mp4');
    expect(first.asset.durationSec).toBe(8.5);
    expect(getAssetBundlePath(first.asset)).toMatch(/^assets\/.+\.mp4$/);

    // Deduplicate identical bytes
    const second = await ingestVideoBytes(
      {
        name: 'duplicate-copy.mp4',
        mimeType: 'video/mp4',
        bytes: mp4Header,
      },
      [first.asset],
    );
    expect(second.deduplicated).toBe(true);
    expect(second.asset.id).toBe(first.asset.id);

    // WebM support
    const webmBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
    const webmRes = await ingestVideoBytes({
      name: 'clip.webm',
      mimeType: 'video/webm',
      bytes: webmBytes,
    });
    expect(webmRes.asset.mimeType).toBe('video/webm');
    expect(getAssetBundlePath(webmRes.asset)).toMatch(/^assets\/.+\.webm$/);

    // Reject HTML disguised as MP4
    const htmlPayload = new TextEncoder().encode('<!DOCTYPE html><script>alert(1)</script>');
    await expect(
      ingestVideoBytes({
        name: 'fake.mp4',
        mimeType: 'video/mp4',
        bytes: htmlPayload,
      }),
    ).rejects.toThrow();

    // Reject oversized video
    const oversized = new Uint8Array(MAX_VIDEO_ASSET_BYTES + 1);
    await expect(
      ingestVideoBytes({
        name: 'too-big.mp4',
        mimeType: 'video/mp4',
        bytes: oversized,
      }),
    ).rejects.toThrow(/25 MB/i);
  });
});

describe('HTML/CSS and React codegen for Media Fills', () => {
  it('emits native CSS background for full-opacity Image Fill on box nodes', () => {
    const project = createBlankProject('Media Fill CSS Test');
    const imgAsset = makeImageAsset();
    project.assets.push(imgAsset);

    const baseRect = createRectNode(0);
    const card = {
      ...baseRect,
      id: 'rect-photo',
      name: 'Photo Card',
      x: 40,
      y: 40,
      width: 400,
      height: 260,
      radius: 16,
      style: {
        ...baseRect.style,
        fills: [
          createDefaultImageFill('fill-photo', {
            assetId: imgAsset.id,
            fit: 'cover',
            positionX: 30,
            positionY: 70,
            opacity: 1,
          }),
        ],
      },
    };
    project.pages[0].document.nodes = [card];

    const compiled = compilePageHtmlCss(project, project.pages[0], { assetMode: 'bundle' });
    expect(compiled.cssFile.content).toContain(`url("../${getAssetBundlePath(imgAsset)}") 30% 70% / cover no-repeat`);
    expect(compiled.htmlFile.content).not.toContain('data-folio-media-fill');
  });

  it('emits DOM video + stacked gradient overlay layers and z-index rules for Video Fill frames', () => {
    const project = createBlankProject('Media Fill Video Test');
    const vidAsset = makeVideoAsset();
    const posterAsset = makeImageAsset('asset-poster');
    project.assets.push(vidAsset, posterAsset);

    const baseFrame = createFrameNode(0);
    const hero = {
      ...baseFrame,
      id: 'frame-hero',
      name: 'Hero Video',
      x: 0,
      y: 0,
      width: 1200,
      height: 600,
      radius: 24,
      style: {
        ...baseFrame.style,
        fills: [
          createDefaultVideoFill('fill-vid-hero', {
            assetId: vidAsset.id,
            posterAssetId: posterAsset.id,
            fit: 'cover',
            positionX: 50,
            positionY: 20,
            opacity: 0.9,
            autoplay: true,
            loop: true,
            muted: true,
          }),
          {
            id: 'grad-scrim',
            type: 'linear-gradient' as const,
            angle: 180,
            visible: true,
            stops: [
              { offset: 0, color: '#000000', opacity: 0.1 },
              { offset: 1, color: '#000000', opacity: 0.7 },
            ],
          },
        ],
      },
    };

    const baseCta = createRectNode(1);
    const cta = {
      ...baseCta,
      id: 'rect-cta',
      parentId: hero.id,
      name: 'CTA',
      x: 80,
      y: 420,
      width: 200,
      height: 48,
      radius: 12,
    };

    project.pages[0].document.nodes = [hero, cta];

    const compiled = compilePageHtmlCss(project, project.pages[0], { assetMode: 'bundle' });
    expect(compiled.htmlFile.content).toContain('data-folio-media-fill="video"');
    expect(compiled.htmlFile.content).toContain(`src="../${getAssetBundlePath(vidAsset)}"`);
    expect(compiled.htmlFile.content).toContain(`poster="../${getAssetBundlePath(posterAsset)}"`);
    expect(compiled.htmlFile.content).toContain('autoplay loop muted playsinline');
    expect(compiled.htmlFile.content).toContain('data-folio-media-fill="paint"');

    expect(compiled.cssFile.content).toContain('isolation: isolate;');
    expect(compiled.cssFile.content).toContain('overflow: hidden;');
    expect(compiled.cssFile.content).toContain('object-fit: cover;');
    expect(compiled.cssFile.content).toContain('object-position: 50% 20%;');
    expect(compiled.cssFile.content).toContain('opacity: 0.9;');
    expect(compiled.cssFile.content).toContain('> :not([data-folio-media-fill])');

    // React codegen parity
    const reactOut = compileFolioProject(project, { target: 'react' });
    const pageTsx = reactOut.files.find((f) => f.path.endsWith('.tsx') && f.content.includes('data-folio-media-fill="video"'));
    expect(pageTsx).toBeDefined();
    expect(pageTsx?.content).toContain(`src="/${getAssetBundlePath(vidAsset)}"`);
    expect(pageTsx?.content).toContain('autoPlay loop muted playsInline');
  });

  it('emits clipped SVG <image> and <foreignObject><video> for PathNode Media Fills', () => {
    const project = createBlankProject('Path Media Fill Test');
    const imgAsset = makeImageAsset();
    project.assets.push(imgAsset);

    const basePath = createPolygonNode(100, 100, 240, 240, 6);
    const blob = {
      ...basePath,
      id: 'path-blob',
      name: 'Blob Mask',
      x: 100,
      y: 100,
      width: 240,
      height: 240,
      style: {
        ...basePath.style,
        fills: [
          createDefaultImageFill('fill-path-img', { assetId: imgAsset.id, fit: 'cover' }),
          createDefaultVideoFill('fill-path-vid', {
            url: 'https://cdn.example.com/texture.mp4',
            autoplay: false,
            loop: false,
            muted: true,
          }),
        ],
      },
    };
    project.pages[0].document.nodes = [blob];

    const compiled = compilePageHtmlCss(project, project.pages[0], { assetMode: 'bundle' });
    expect(compiled.htmlFile.content).toContain('<clipPath id=');
    expect(compiled.htmlFile.content).toContain(`<image href="../${getAssetBundlePath(imgAsset)}"`);
    expect(compiled.htmlFile.content).toContain('<foreignObject');
    expect(compiled.htmlFile.content).toContain('src="https://cdn.example.com/texture.mp4"');
    expect(compiled.htmlFile.content).not.toContain('autoplay');
  });
});
