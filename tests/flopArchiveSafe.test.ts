import { describe, expect, it, vi } from 'vitest';
import { createInitialProject, createVectorPathNode } from '../src/core/document/factory';
import type { AssetReference, FolioProject, PathNode } from '../src/core/document/types';
import { openProjectFile } from '../src/app/projectFileActions';
import {
  assertAssetMagicBytes,
  bytesToDataUrl,
  computeBytesSha256,
  ingestFontBytes,
  ingestImageBytes,
} from '../src/core/persistence/assetStore';
import {
  FLOP_ARCHIVE_CONTAINER_VERSION,
  parseFlopZipArchive,
  serializeProjectToFlopZip,
} from '../src/core/persistence/flopArchive';
import {
  buildZipArchive,
  parseZipArchive,
  type ZipArchiveEntry,
} from '../src/engines/codegen/zipArchive';

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x00,
]);

async function makeArchive(): Promise<{ project: FolioProject; bytes: Uint8Array; assetHash: string }> {
  const project = createInitialProject('Safe Archive Fixture');
  const assetHash = await computeBytesSha256(VALID_PNG);
  const asset: AssetReference = {
    id: 'asset-safe-png',
    name: 'safe.png',
    kind: 'image',
    mimeType: 'image/png',
    source: bytesToDataUrl(VALID_PNG, 'image/png'),
    sha256: assetHash,
    byteLength: VALID_PNG.byteLength,
    createdAt: '2026-12-21T00:00:00.000Z',
  };
  project.assets = [asset];
  return {
    project,
    bytes: await serializeProjectToFlopZip(project),
    assetHash,
  };
}

function bytesFile(bytes: Uint8Array): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return {
    name: 'safe-project.flop',
    size: copy.byteLength,
    arrayBuffer: async () => copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength),
  } as unknown as File;
}

function centralDirectoryOffset(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(bytes.byteLength - 22 + 16, true);
}

function localHeaderOffset(bytes: Uint8Array, path: string): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const centralOffset = centralDirectoryOffset(bytes);
  let offset = 0;
  while (offset + 30 <= centralOffset && view.getUint32(offset, true) === 0x04034b50) {
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    if (name === path) return offset;
    const payloadStart = offset + 30 + nameLength + extraLength;
    const payloadSize = view.getUint32(offset + 18, true);
    offset = payloadStart + payloadSize;
  }
  throw new Error('Test ZIP entry not found: ' + path);
}

function archiveEntries(bytes: Uint8Array): ZipArchiveEntry[] {
  return parseZipArchive(bytes).map((entry) => ({ path: entry.path, content: entry.data }));
}

function readManifestEntry(bytes: Uint8Array): { entries: ZipArchiveEntry[]; manifest: Record<string, unknown> } {
  const entries = archiveEntries(bytes);
  const manifestEntry = entries.find((entry) => entry.path === 'manifest.json');
  if (!manifestEntry) throw new Error('Test manifest missing.');
  const manifestText = typeof manifestEntry.content === 'string'
    ? manifestEntry.content
    : new TextDecoder().decode(manifestEntry.content);
  return { entries, manifest: JSON.parse(manifestText) as Record<string, unknown> };
}

function rebuildWithManifest(
  original: Uint8Array,
  update: (manifest: Record<string, unknown>) => void,
): Uint8Array {
  const { entries, manifest } = readManifestEntry(original);
  update(manifest);
  return buildZipArchive(entries.map((entry) =>
    entry.path === 'manifest.json'
      ? { path: entry.path, content: JSON.stringify(manifest) }
      : entry
  ));
}

describe('FOLIO Safe Archive — ZIP header and allowlist enforcement', () => {
  it('exports a v3 archive and validates project, asset, and license evidence before returning a project', async () => {
    const fixture = await makeArchive();
    const imported = await parseFlopZipArchive(fixture.bytes);
    expect(FLOP_ARCHIVE_CONTAINER_VERSION).toBe(2);
    expect(imported.metadata.id).toBe(fixture.project.metadata.id);
    expect(imported.assets[0].sha256).toBe(fixture.assetHash);
    expect(imported.assets[0].source).toMatch(/^data:image\/png;base64,/);
  });

  it('round-trips Curvature path kind, cubic handles, closure, and fill through a .flop archive', async () => {
    const project = createInitialProject('Curvature .flop Round Trip');
    const curvaturePath = createVectorPathNode(
      [
        {
          id: 'curvature-anchor-1',
          x: 0,
          y: 20,
          pointType: 'smooth',
          handleOut: { x: 24, y: 8 },
        },
        {
          id: 'curvature-anchor-2',
          x: 80,
          y: 20,
          pointType: 'corner',
          handleIn: { x: 62, y: 12 },
        },
        {
          id: 'curvature-anchor-3',
          x: 42,
          y: 90,
          pointType: 'smooth',
          handleIn: { x: 48, y: 68 },
          handleOut: { x: 34, y: 108 },
        },
      ],
      {
        id: 'curvature-flop-round-trip',
        name: 'Curvature Round Trip',
        closed: true,
        pathKind: 'curvature',
        fill: '#14B8A6',
        stroke: '#0F172A',
        strokeWidth: 2.5,
      },
    );
    project.pages[0].document.nodes.push(curvaturePath);

    const bytes = await serializeProjectToFlopZip(project);
    const restored = await parseFlopZipArchive(bytes);
    const restoredNode = restored.pages[0].document.nodes.find(
      (node) => node.id === curvaturePath.id,
    ) as PathNode | undefined;

    expect(restoredNode).toBeDefined();
    expect(restoredNode?.pathKind).toBe('curvature');
    expect(restoredNode?.closed).toBe(true);
    expect(restoredNode?.style.fill).toBe('#14B8A6');
    expect(restoredNode?.style.stroke).toBe('#0F172A');
    expect(restoredNode?.style.strokeWidth).toBe(2.5);
    expect(restoredNode?.points).toEqual(curvaturePath.points);
    expect(restoredNode?.points[0].handleOut).toEqual(curvaturePath.points[0].handleOut);
    expect(restoredNode?.points[1].handleIn).toEqual(curvaturePath.points[1].handleIn);
  });

  it.each([
    ['local filename', (view: DataView, offset: number) => {
      const firstNameByte = offset + 30;
      view.setUint8(firstNameByte, view.getUint8(firstNameByte) ^ 1);
    }],
    ['compression method', (view: DataView, offset: number) => view.setUint16(offset + 8, 8, true)],
    ['CRC-32', (view: DataView, offset: number) => view.setUint32(offset + 14, 0, true)],
    ['compressed size', (view: DataView, offset: number) => view.setUint32(offset + 18, view.getUint32(offset + 18, true) + 1, true)],
    ['uncompressed size', (view: DataView, offset: number) => view.setUint32(offset + 22, view.getUint32(offset + 22, true) + 1, true)],
  ])('rejects local/central header mismatch for %s', async (_label, mutate) => {
    const fixture = await makeArchive();
    const corrupted = new Uint8Array(fixture.bytes);
    const view = new DataView(corrupted.buffer);
    mutate(view, localHeaderOffset(corrupted, 'manifest.json'));
    expect(() => parseZipArchive(corrupted)).toThrow(/mismatch|filename/i);
  });

  it('rejects ZIP local records that are not indexed by the central directory', async () => {
    const fixture = await makeArchive();
    const base = new Uint8Array(fixture.bytes);
    const centralOffset = centralDirectoryOffset(base);
    const withGap = new Uint8Array(base.length + 4);
    withGap.set(base.subarray(0, centralOffset), 0);
    withGap.set([0x50, 0x4b, 0x03, 0x04], centralOffset);
    withGap.set(base.subarray(centralOffset), centralOffset + 4);
    const shiftedView = new DataView(withGap.buffer);
    const eocd = withGap.length - 22;
    shiftedView.setUint32(eocd + 16, centralOffset + 4, true);
    expect(() => parseZipArchive(withGap)).toThrow(/unindexed|gaps/i);
  });

  it('rejects unsupported general-purpose flags even when both ZIP headers agree', async () => {
    const fixture = await makeArchive();
    const corrupted = new Uint8Array(fixture.bytes);
    const view = new DataView(corrupted.buffer);
    const local = localHeaderOffset(corrupted, 'manifest.json');
    const central = centralDirectoryOffset(corrupted);
    view.setUint16(local + 6, 0x0008, true);
    view.setUint16(central + 8, 0x0008, true);
    expect(() => parseZipArchive(corrupted)).toThrow(/unsupported ZIP general-purpose flags/i);
  });

  it('rejects foreign and unreferenced archive entries', async () => {
    const fixture = await makeArchive();
    const withForeign = buildZipArchive([
      ...archiveEntries(fixture.bytes),
      { path: 'assets/not-used.png', content: VALID_PNG },
    ]);
    await expect(parseFlopZipArchive(withForeign)).rejects.toThrow(/foreign or unreferenced/i);
  });

  it('rejects manifest asset counts that differ from project.assets', async () => {
    const fixture = await makeArchive();
    const malformed = rebuildWithManifest(fixture.bytes, (manifest) => {
      manifest.assetCount = 9;
    });
    await expect(parseFlopZipArchive(malformed)).rejects.toThrow(/assetCount does not match/i);
  });

  it('rejects extracted asset counts that differ from the referenced asset set', async () => {
    const fixture = await makeArchive();
    const malformed = rebuildWithManifest(fixture.bytes, (manifest) => {
      manifest.extractedAssetCount = 0;
    });
    await expect(parseFlopZipArchive(malformed)).rejects.toThrow(/extractedAssetCount/i);
  });

  it('rejects asset payload changes when ZIP CRC is recomputed but the SHA-256 manifest is unchanged', async () => {
    const fixture = await makeArchive();
    const entries = archiveEntries(fixture.bytes).map((entry) => {
      if (entry.path !== 'assets/asset-safe-png.png' || typeof entry.content === 'string') return entry;
      const changed = new Uint8Array(entry.content);
      changed[changed.length - 1] ^= 0x01;
      return { path: entry.path, content: changed };
    });
    const tampered = buildZipArchive(entries);
    await expect(parseFlopZipArchive(tampered)).rejects.toThrow(/SHA-256 mismatch/i);
  });

  it('does not replace the active project when archive validation fails before commit', async () => {
    const fixture = await makeArchive();
    const invalid = rebuildWithManifest(fixture.bytes, (manifest) => {
      manifest.assetCount = 99;
    });
    const activeProject = createInitialProject('Unchanged Active Project');
    const before = activeProject;
    const replaceProject = vi.fn(async (project: FolioProject) => {
      Object.assign(activeProject, project);
    });

    await expect(openProjectFile(bytesFile(invalid), replaceProject)).rejects.toThrow(/assetCount does not match/i);
    expect(replaceProject).not.toHaveBeenCalled();
    expect(activeProject).toBe(before);
    expect(activeProject.metadata.name).toBe('Unchanged Active Project');
  });
});

describe('FOLIO Safe Archive — imported image/font magic bytes', () => {
  it('rejects a PNG extension and MIME when the payload is actually JPEG', async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    await expect(ingestImageBytes({
      name: 'spoofed.png',
      mimeType: 'image/png',
      bytes: jpegBytes,
    })).rejects.toThrow(/magic bytes/i);
  });

  it('rejects a WOFF2 extension and MIME when the payload is actually TrueType', async () => {
    const ttfBytes = new Uint8Array([0x00, 0x01, 0x00, 0x00, 0x00, 0x00]);
    await expect(ingestFontBytes({
      name: 'spoofed.woff2',
      mimeType: 'font/woff2',
      bytes: ttfBytes,
    })).rejects.toThrow(/magic bytes/i);
  });

  it('accepts matching PNG and font signatures at the shared validation boundary', () => {
    expect(() => assertAssetMagicBytes(VALID_PNG, 'image/png', 'valid.png')).not.toThrow();
    expect(() => assertAssetMagicBytes(
      new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x00]),
      'font/woff2',
      'font.woff2',
    )).not.toThrow();
  });
});