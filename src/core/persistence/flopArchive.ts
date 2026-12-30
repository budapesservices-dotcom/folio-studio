import { migrateProjectToV2 } from '../document/migrations';
import {
  buildProjectAssetCreditsMarkdown,
  PROJECT_ASSET_CREDITS_PATH,
  PROJECT_ASSET_LICENSE_REPORT_PATH,
  serializeProjectAssetLicenseReport,
} from '../document/mediaProvenance';
import { sanitizeProjectNetworkSecrets } from '../document/networkSecrets';
import { requireValidProject } from '../document/validation';
import type { AssetReference, FolioProject } from '../document/types';
import { buildZipArchive, normalizeArchiveEntryPath, parseZipArchive, type ZipArchiveEntry } from '../../engines/codegen/zipArchive';
import {
  MAX_PROJECT_FILE_BYTES,
  MissingExportAssetsError,
  ProjectFileSizeLimitError,
  findLargestProjectAsset,
  findUnmaterializedInternalAssets,
} from './projectPortability';
import { parseProjectJsonSafe } from './projectFile';
import { isAstDepthWithinLimit, MAX_AST_DEPTH } from '../document/validation/nodesAndDocument';
import { assertAssetMagicBytes, computeBytesSha256 } from './assetStore';

export const FLOP_ARCHIVE_MANIFEST_PATH = 'manifest.json';
export const FLOP_ARCHIVE_PROJECT_PATH = 'project.json';
export const FLOP_ARCHIVE_ASSET_SCHEME = 'folio-archive://';
export const FLOP_ARCHIVE_CONTAINER_FORMAT = 'flop-archive' as const;
export const FLOP_ARCHIVE_CONTAINER_VERSION = 3 as const;
export const FLOP_ARCHIVE_LEGACY_CONTAINER_VERSION = 2 as const;

export interface FlopArchiveManifestEntry {
  readonly path: string;
  readonly role: 'project' | 'asset' | 'license' | 'credits';
  readonly sha256: string;
  readonly byteLength: number;
  readonly assetId?: string;
  readonly mimeType?: string;
}

export interface FlopArchiveManifest {
  readonly containerFormat: typeof FLOP_ARCHIVE_CONTAINER_FORMAT;
  readonly containerVersion: typeof FLOP_ARCHIVE_CONTAINER_VERSION;
  readonly projectFormatVersion: number;
  readonly projectId: string;
  readonly projectName: string;
  readonly assetCount: number;
  readonly extractedAssetCount: number;
  /** Hashes every payload entry; manifest.json is CRC-protected but cannot hash itself. */
  readonly entries: readonly FlopArchiveManifestEntry[];
  readonly exportedAt: string;
}

const textDecoder = new TextDecoder();

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'font/woff2': 'woff2',
  'font/woff': 'woff',
  'font/ttf': 'ttf',
  'font/otf': 'otf',
  'application/font-woff': 'woff',
  'application/font-woff2': 'woff2',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'application/octet-stream': 'bin',
  'application/json': 'json',
};

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

function encodeBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  const chunks: string[] = [];
  const chunkSize = 0x3000; // divisible by 3
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const end = Math.min(bytes.length, offset + chunkSize);
    let part = '';
    for (let i = offset; i < end; i += 3) {
      const b0 = bytes[i];
      const hasB1 = i + 1 < end;
      const hasB2 = i + 2 < end;
      const b1 = hasB1 ? bytes[i + 1] : 0;
      const b2 = hasB2 ? bytes[i + 2] : 0;
      const triple = (b0 << 16) | (b1 << 8) | b2;
      part += BASE64_ALPHABET[(triple >>> 18) & 0x3f];
      part += BASE64_ALPHABET[(triple >>> 12) & 0x3f];
      part += hasB1 ? BASE64_ALPHABET[(triple >>> 6) & 0x3f] : '=';
      part += hasB2 ? BASE64_ALPHABET[triple & 0x3f] : '=';
    }
    chunks.push(part);
  }
  return chunks.join('');
}

function decodeBase64(input: string): Uint8Array | null {
  const cleaned = input.replace(/[\r\n\t ]+/g, '');
  if (cleaned.length === 0) return new Uint8Array(0);
  if (cleaned.length % 4 !== 0) return null;

  let padding = 0;
  if (cleaned.endsWith('==')) padding = 2;
  else if (cleaned.endsWith('=')) padding = 1;

  const outLen = (cleaned.length / 4) * 3 - padding;
  const output = new Uint8Array(outLen);
  let outIdx = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);
    if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;

    const v0 = BASE64_LOOKUP[c0];
    const v1 = BASE64_LOOKUP[c1];
    const v2 = c2 === 61 ? 0 : BASE64_LOOKUP[c2];
    const v3 = c3 === 61 ? 0 : BASE64_LOOKUP[c3];
    if (v0 < 0 || v1 < 0 || (c2 !== 61 && v2 < 0) || (c3 !== 61 && v3 < 0)) return null;

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outIdx < outLen) output[outIdx++] = (triple >>> 16) & 0xff;
    if (outIdx < outLen) output[outIdx++] = (triple >>> 8) & 0xff;
    if (outIdx < outLen) output[outIdx++] = triple & 0xff;
  }

  return output;
}

function parseBase64DataUri(source: string): { readonly mimeType: string; readonly bytes: Uint8Array } | null {
  if (!source.startsWith('data:')) return null;
  const commaIdx = source.indexOf(',');
  if (commaIdx < 0) return null;
  const header = source.slice(5, commaIdx);
  if (!/;base64$/i.test(header)) return null;
  const mimeType = header.slice(0, header.length - ';base64'.length).trim().toLowerCase() || 'application/octet-stream';
  const payload = source.slice(commaIdx + 1);
  const bytes = decodeBase64(payload);
  if (!bytes) return null;
  return { mimeType, bytes };
}

function safeArchiveAssetSlug(assetId: string, fallbackIndex: number): string {
  const cleaned = assetId.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 80) : `asset-${fallbackIndex}`;
}

function safeDownloadBaseName(name: string): string {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return cleaned || 'untitled-project';
}

/** Returns true if the leading 4 bytes match a PKZIP local file header (`PK\x03\x04`). */
export function isZipArchiveBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

/**
 * Serializes a validated, secret-sanitized Folio project into a `.flop` ZIP container
 * (`manifest.json`, `project.json`, and binary `assets/<id>.<ext>` entries).
 */
export async function serializeProjectToFlopZip(project: FolioProject): Promise<Uint8Array> {
  const sanitizedProject = sanitizeProjectNetworkSecrets(project);
  const validatedProject = requireValidProject(sanitizedProject);
  const unmaterialized = findUnmaterializedInternalAssets(validatedProject.assets);
  if (unmaterialized.length > 0) throw new MissingExportAssetsError(unmaterialized);

  const assetEntries: ZipArchiveEntry[] = [];
  const manifestEntries: FlopArchiveManifestEntry[] = [];
  const usedPaths = new Set<string>();
  const rewrittenAssets: AssetReference[] = [];
  let extractedAssetCount = 0;

  for (let i = 0; i < validatedProject.assets.length; i += 1) {
    const asset = validatedProject.assets[i];
    const parsedDataUri = parseBase64DataUri(asset.source);
    if (!parsedDataUri) {
      if (/^data:/i.test(asset.source.trim())) {
        throw new Error('Invalid .flop asset data URL for "' + asset.name + '".');
      }
      rewrittenAssets.push(asset);
      continue;
    }

    const declaredMime = (asset.mimeType || parsedDataUri.mimeType || 'application/octet-stream')
      .toLowerCase().split(';')[0].trim();
    const payloadMime = parsedDataUri.mimeType.toLowerCase().split(';')[0].trim();
    if (declaredMime && payloadMime && declaredMime !== payloadMime &&
      !(declaredMime === 'image/jpeg' && payloadMime === 'image/jpg')) {
      throw new Error('Asset MIME type does not match its data URL for "' + asset.name + '".');
    }
    const mime = declaredMime || payloadMime;
    const ext = MIME_EXTENSIONS[mime] ?? (asset.kind === 'file' ? 'bin' : undefined);
    if (!ext) throw new Error('Unsupported embedded asset MIME type "' + mime + '" for "' + asset.name + '".');

    const baseSlug = safeArchiveAssetSlug(asset.id, i);
    let entryPath = 'assets/' + baseSlug + '.' + ext;
    let suffix = 1;
    while (usedPaths.has(entryPath)) {
      entryPath = 'assets/' + baseSlug + '-' + suffix + '.' + ext;
      suffix += 1;
    }
    usedPaths.add(entryPath);

    if (asset.kind === 'image' || asset.kind === 'font') {
      assertAssetMagicBytes(parsedDataUri.bytes, mime, entryPath);
      if (asset.name) assertAssetMagicBytes(parsedDataUri.bytes, mime, asset.name);
    }
    const sha256 = await computeBytesSha256(parsedDataUri.bytes);
    if (asset.sha256 && asset.sha256.toLowerCase() !== sha256) {
      throw new Error('Asset SHA-256 does not match its embedded bytes for "' + asset.name + '".');
    }

    assetEntries.push({ path: entryPath, content: parsedDataUri.bytes });
    manifestEntries.push({
      path: entryPath,
      role: 'asset',
      sha256,
      byteLength: parsedDataUri.bytes.byteLength,
      assetId: asset.id,
      mimeType: mime,
    });
    extractedAssetCount += 1;
    rewrittenAssets.push({
      ...asset,
      source: FLOP_ARCHIVE_ASSET_SCHEME + entryPath,
      sha256,
      mimeType: mime,
      byteLength: parsedDataUri.bytes.byteLength,
    });
  }

  const archivedProject: FolioProject = { ...validatedProject, assets: rewrittenAssets };
  const licenseReportBytes = new TextEncoder().encode(serializeProjectAssetLicenseReport(archivedProject));
  const creditsBytes = new TextEncoder().encode(buildProjectAssetCreditsMarkdown(archivedProject));
  manifestEntries.push({
    path: PROJECT_ASSET_LICENSE_REPORT_PATH,
    role: 'license',
    sha256: await computeBytesSha256(licenseReportBytes),
    byteLength: licenseReportBytes.byteLength,
  });
  manifestEntries.push({
    path: PROJECT_ASSET_CREDITS_PATH,
    role: 'credits',
    sha256: await computeBytesSha256(creditsBytes),
    byteLength: creditsBytes.byteLength,
  });
  const projectJson = JSON.stringify(archivedProject, null, 2);
  const projectBytes = new TextEncoder().encode(projectJson);
  manifestEntries.unshift({
    path: FLOP_ARCHIVE_PROJECT_PATH,
    role: 'project',
    sha256: await computeBytesSha256(projectBytes),
    byteLength: projectBytes.byteLength,
  });

  const manifest: FlopArchiveManifest = {
    containerFormat: FLOP_ARCHIVE_CONTAINER_FORMAT,
    containerVersion: FLOP_ARCHIVE_CONTAINER_VERSION,
    projectFormatVersion: validatedProject.formatVersion,
    projectId: validatedProject.metadata.id,
    projectName: validatedProject.metadata.name,
    assetCount: validatedProject.assets.length,
    extractedAssetCount,
    entries: manifestEntries,
    exportedAt: new Date().toISOString(),
  };
  const entries: ZipArchiveEntry[] = [
    { path: FLOP_ARCHIVE_MANIFEST_PATH, content: JSON.stringify(manifest, null, 2) },
    { path: FLOP_ARCHIVE_PROJECT_PATH, content: projectJson },
    { path: PROJECT_ASSET_LICENSE_REPORT_PATH, content: licenseReportBytes },
    { path: PROJECT_ASSET_CREDITS_PATH, content: creditsBytes },
    ...assetEntries,
  ];
  const zipBytes = buildZipArchive(entries);
  if (zipBytes.byteLength > MAX_PROJECT_FILE_BYTES) {
    throw new ProjectFileSizeLimitError({
      direction: 'export',
      actualBytes: zipBytes.byteLength,
      maxBytes: MAX_PROJECT_FILE_BYTES,
      largestAsset: findLargestProjectAsset(validatedProject.assets),
    });
  }
  return zipBytes;
}

/**
 * Parses a .flop ZIP container entirely in temporary memory. ZIP headers,
 * manifest allowlist, payload hashes, MIME signatures, project references, and
 * project schema are all validated before the caller can persist or activate it.
 */
export async function parseFlopZipArchive(bytes: Uint8Array): Promise<FolioProject> {
  if (bytes.byteLength > MAX_PROJECT_FILE_BYTES) {
    throw new ProjectFileSizeLimitError({
      direction: 'import',
      actualBytes: bytes.byteLength,
      maxBytes: MAX_PROJECT_FILE_BYTES,
    });
  }
  if (!isZipArchiveBytes(bytes)) throw new Error('The selected file is not a valid .flop ZIP archive.');

  const entries = parseZipArchive(bytes);
  const byPath = new Map<string, Uint8Array>();
  for (const entry of entries) byPath.set(entry.path, entry.data);

  const manifestBytes = byPath.get(FLOP_ARCHIVE_MANIFEST_PATH);
  if (!manifestBytes) throw new Error('Invalid .flop archive: missing manifest.json.');
  let manifestValue: unknown;
  try {
    manifestValue = parseProjectJsonSafe(textDecoder.decode(manifestBytes));
  } catch {
    throw new Error('Invalid .flop archive: manifest.json is not valid JSON.');
  }
  if (typeof manifestValue !== 'object' || manifestValue === null || Array.isArray(manifestValue)) {
    throw new Error('Invalid .flop archive: manifest.json must contain an object.');
  }
  const manifest = manifestValue as Record<string, unknown>;
  const archiveVersion = manifest.containerVersion;
  const supportsLegacyArchive = archiveVersion === FLOP_ARCHIVE_LEGACY_CONTAINER_VERSION;
  const supportsLicenseArchive = archiveVersion === FLOP_ARCHIVE_CONTAINER_VERSION;
  if (
    manifest.containerFormat !== FLOP_ARCHIVE_CONTAINER_FORMAT ||
    (!supportsLegacyArchive && !supportsLicenseArchive)
  ) {
    throw new Error('Unsupported .flop archive container format or version. Re-export using the current FOLIO version.');
  }
  if (
    !Number.isInteger(manifest.assetCount) ||
    (manifest.assetCount as number) < 0 ||
    !Number.isInteger(manifest.extractedAssetCount) ||
    (manifest.extractedAssetCount as number) < 0 ||
    !Array.isArray(manifest.entries)
  ) {
    throw new Error('Invalid .flop archive manifest: asset counts or entry hash list are missing or malformed.');
  }

  const manifestEntries = new Map<string, FlopArchiveManifestEntry>();
  for (const rawEntry of manifest.entries) {
    if (typeof rawEntry !== 'object' || rawEntry === null || Array.isArray(rawEntry)) {
      throw new Error('Invalid .flop archive manifest: malformed entry record.');
    }
    const record = rawEntry as Record<string, unknown>;
    if (
      typeof record.path !== 'string' ||
      (record.role !== 'project' && record.role !== 'asset' && record.role !== 'license' && record.role !== 'credits') ||
      typeof record.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/i.test(record.sha256) ||
      !Number.isSafeInteger(record.byteLength) ||
      (record.byteLength as number) < 0
    ) {
      throw new Error('Invalid .flop archive manifest: entry path, role, SHA-256, or byte length is invalid.');
    }
    const path = normalizeArchiveEntryPath(record.path);
    if (
      path === FLOP_ARCHIVE_MANIFEST_PATH ||
      (record.role === 'project' && path !== FLOP_ARCHIVE_PROJECT_PATH) ||
      (record.role === 'asset' && (!path.startsWith('assets/') || path.split('/').length !== 2)) ||
      (record.role === 'license' && path !== PROJECT_ASSET_LICENSE_REPORT_PATH) ||
      (record.role === 'credits' && path !== PROJECT_ASSET_CREDITS_PATH)
    ) {
      throw new Error('Invalid .flop archive manifest: entry path is outside the strict allowlist.');
    }
    if (record.role === 'asset' && (typeof record.assetId !== 'string' || typeof record.mimeType !== 'string')) {
      throw new Error('Invalid .flop archive manifest: asset hash record is missing its asset identity or MIME type.');
    }
    if (record.role !== 'asset' && (record.assetId !== undefined || record.mimeType !== undefined)) {
      throw new Error('Invalid .flop archive manifest: non-asset entry has unexpected asset metadata.');
    }
    if (manifestEntries.has(path)) {
      throw new Error('Invalid .flop archive manifest: duplicate entry path "' + path + '".');
    }
    manifestEntries.set(path, {
      path,
      role: record.role,
      sha256: record.sha256.toLowerCase(),
      byteLength: record.byteLength as number,
      ...(typeof record.assetId === 'string' ? { assetId: record.assetId } : {}),
      ...(typeof record.mimeType === 'string' ? { mimeType: record.mimeType } : {}),
    });
  }

  const projectBytes = byPath.get(FLOP_ARCHIVE_PROJECT_PATH);
  const projectHashRecord = manifestEntries.get(FLOP_ARCHIVE_PROJECT_PATH);
  if (!projectBytes || !projectHashRecord || projectHashRecord.role !== 'project') {
    throw new Error('Invalid .flop archive: project.json is missing or has no manifest integrity record.');
  }
  if (projectHashRecord.byteLength !== projectBytes.byteLength) {
    throw new Error('Invalid .flop archive: project.json byte length does not match manifest.');
  }
  if (await computeBytesSha256(projectBytes) !== projectHashRecord.sha256) {
    throw new Error('SHA-256 mismatch for archive entry "project.json".');
  }

  let parsedProject: unknown;
  try {
    parsedProject = parseProjectJsonSafe(textDecoder.decode(projectBytes));
  } catch {
    throw new Error('Invalid .flop archive: project.json is not valid JSON.');
  }
  if (typeof parsedProject !== 'object' || parsedProject === null || Array.isArray(parsedProject)) {
    throw new Error('Invalid .flop archive: project.json does not contain a project object.');
  }
  if (!isAstDepthWithinLimit(parsedProject)) {
    throw new Error('Invalid .flop archive: project AST exceeds the maximum supported depth of ' + MAX_AST_DEPTH + '.');
  }

  const candidate = parsedProject as Record<string, unknown>;
  if (!Array.isArray(candidate.assets)) throw new Error('Invalid .flop archive: project.assets must be an array.');
  if ((manifest.assetCount as number) !== candidate.assets.length) {
    throw new Error('Invalid .flop archive: manifest assetCount does not match project.assets.');
  }

  const referencedAssetPaths = new Set<string>();
  const rewrittenAssets = candidate.assets.map(async (rawAsset) => {
    if (typeof rawAsset !== 'object' || rawAsset === null || Array.isArray(rawAsset)) return rawAsset;
    const assetRecord = rawAsset as Record<string, unknown>;
    const source = typeof assetRecord.source === 'string' ? assetRecord.source : '';
    if (!source.startsWith(FLOP_ARCHIVE_ASSET_SCHEME)) return rawAsset;

    const relPath = normalizeArchiveEntryPath(source.slice(FLOP_ARCHIVE_ASSET_SCHEME.length));
    if (!relPath.startsWith('assets/') || relPath.split('/').length !== 2) {
      throw new Error('Invalid .flop archive: asset reference is outside the assets allowlist.');
    }
    if (referencedAssetPaths.has(relPath)) {
      throw new Error('Invalid .flop archive: multiple project assets reference the same archive entry.');
    }
    referencedAssetPaths.add(relPath);
    const assetData = byPath.get(relPath);
    const integrity = manifestEntries.get(relPath);
    if (!assetData || !integrity || integrity.role !== 'asset') {
      throw new Error('Invalid .flop archive: referenced asset "' + relPath + '" is missing from the archive manifest or ZIP.');
    }
    if (typeof assetRecord.id !== 'string' || integrity.assetId !== assetRecord.id) {
      throw new Error('Invalid .flop archive: manifest asset identity does not match project reference for "' + relPath + '".');
    }
    const declaredMime = typeof assetRecord.mimeType === 'string'
      ? assetRecord.mimeType.toLowerCase().split(';')[0].trim()
      : '';
    const manifestMime = (integrity.mimeType ?? '').toLowerCase().split(';')[0].trim();
    if (!declaredMime || declaredMime !== manifestMime) {
      throw new Error('Invalid .flop archive: manifest MIME type does not match project reference for "' + relPath + '".');
    }
    if (integrity.byteLength !== assetData.byteLength) {
      throw new Error('Invalid .flop archive: asset byte length does not match manifest for "' + relPath + '".');
    }
    const actualHash = await computeBytesSha256(assetData);
    if (actualHash !== integrity.sha256) {
      throw new Error('SHA-256 mismatch for archive entry "' + relPath + '".');
    }
    if (typeof assetRecord.sha256 === 'string' && assetRecord.sha256.toLowerCase() !== actualHash) {
      throw new Error('Project asset SHA-256 does not match archive bytes for "' + relPath + '".');
    }
    if (assetRecord.kind === 'image' || assetRecord.kind === 'font') {
      assertAssetMagicBytes(assetData, manifestMime, relPath);
    }
    return {
      ...assetRecord,
      source: 'data:' + manifestMime + ';base64,' + encodeBase64(assetData),
      sha256: actualHash,
      mimeType: manifestMime,
      byteLength: assetData.byteLength,
    };
  });

  const resolvedAssets = await Promise.all(rewrittenAssets);
  const manifestAssetCount = Array.from(manifestEntries.values()).filter((entry) => entry.role === 'asset').length;
  if (
    referencedAssetPaths.size !== (manifest.extractedAssetCount as number) ||
    manifestAssetCount !== referencedAssetPaths.size
  ) {
    throw new Error('Invalid .flop archive: manifest extractedAssetCount or asset entry list does not match project references.');
  }
  const allowedPaths = new Set<string>([
    FLOP_ARCHIVE_MANIFEST_PATH,
    FLOP_ARCHIVE_PROJECT_PATH,
    ...(supportsLicenseArchive ? [PROJECT_ASSET_LICENSE_REPORT_PATH, PROJECT_ASSET_CREDITS_PATH] : []),
    ...referencedAssetPaths,
  ]);
  if (byPath.size !== allowedPaths.size || Array.from(byPath.keys()).some((path) => !allowedPaths.has(path))) {
    throw new Error('Invalid .flop archive: contains foreign or unreferenced entries.');
  }
  if (manifestEntries.size !== allowedPaths.size - 1) {
    throw new Error('Invalid .flop archive: manifest entry list does not exactly match archive payload entries.');
  }

  const metadata = candidate.metadata as Record<string, unknown> | undefined;
  if (
    !metadata ||
    manifest.projectId !== metadata.id ||
    manifest.projectName !== metadata.name ||
    manifest.projectFormatVersion !== candidate.formatVersion
  ) {
    throw new Error('Invalid .flop archive: manifest project identity or format version does not match project.json.');
  }

  if (supportsLicenseArchive) {
    const verifyAuxiliaryEntry = async (path: string, role: 'license' | 'credits'): Promise<Uint8Array> => {
      const payload = byPath.get(path);
      const integrity = manifestEntries.get(path);
      if (!payload || !integrity || integrity.role !== role) {
        throw new Error('Invalid .flop archive: required media license record is missing from the manifest or ZIP.');
      }
      if (payload.byteLength !== integrity.byteLength || await computeBytesSha256(payload) !== integrity.sha256) {
        throw new Error('Invalid .flop archive: media license record integrity check failed for "' + path + '".');
      }
      return payload;
    };
    const licenseReportBytes = await verifyAuxiliaryEntry(PROJECT_ASSET_LICENSE_REPORT_PATH, 'license');
    await verifyAuxiliaryEntry(PROJECT_ASSET_CREDITS_PATH, 'credits');
    let reportValue: unknown;
    try {
      reportValue = parseProjectJsonSafe(textDecoder.decode(licenseReportBytes));
    } catch {
      throw new Error('Invalid .flop archive: licenses/asset-licenses.json is not valid JSON.');
    }
    if (typeof reportValue !== 'object' || reportValue === null || Array.isArray(reportValue)) {
      throw new Error('Invalid .flop archive: asset license report must contain an object.');
    }
    const report = reportValue as Record<string, unknown>;
    const projectAssets = candidate.assets as unknown[];
    const expectedRecords = projectAssets
      .filter((asset) => typeof asset === 'object' && asset !== null && !Array.isArray(asset))
      .map((asset) => asset as Record<string, unknown>)
      .filter((asset) =>
        (asset.kind === 'image' || asset.kind === 'video') &&
        typeof asset.provenance === 'object' && asset.provenance !== null && !Array.isArray(asset.provenance)
      )
      .map((asset) => ({
        assetId: asset.id,
        assetName: asset.name,
        mediaKind: asset.kind,
        mimeType: asset.mimeType,
        provenance: asset.provenance,
      }));
    const reportRecords = Array.isArray(report.records) ? report.records : [];
    if (
      report.schemaVersion !== 1 ||
      report.projectId !== metadata.id ||
      report.projectName !== metadata.name ||
      report.projectUpdatedAt !== metadata.updatedAt ||
      JSON.stringify(reportRecords) !== JSON.stringify(expectedRecords)
    ) {
      throw new Error('Invalid .flop archive: media license report does not match the project asset provenance.');
    }
  }

  candidate.assets = resolvedAssets;
  return migrateProjectToV2(candidate);
}

/** Triggers a browser download of the project packaged as a `.flop` ZIP archive. */
export async function downloadProjectArchive(project: FolioProject): Promise<void> {
  const zipBytes = await serializeProjectToFlopZip(project);
  const copy = new Uint8Array(zipBytes.byteLength);
  copy.set(zipBytes);
  const blob = new Blob([copy.buffer], { type: 'application/vnd.folio.project+zip' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `${safeDownloadBaseName(project.metadata.name)}.flop`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
