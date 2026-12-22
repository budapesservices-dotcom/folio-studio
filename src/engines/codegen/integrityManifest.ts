import type { ZipArchiveEntry } from './zipArchive';
import { normalizeArchiveEntryPath } from './zipArchive';

export const FOLIO_INTEGRITY_MANIFEST_PATH = 'folio-integrity.json' as const;

export interface IntegrityFileEntry {
  readonly path: string;
  readonly sha256: string;
}

export interface FolioIntegrityManifest {
  readonly schemaVersion: 1;
  readonly algorithm: 'SHA-256';
  readonly rootHash: string;
  /**
   * Sorted by normalized archive path. The manifest intentionally excludes
   * itself because a file cannot contain its own ordinary SHA-256 digest
   * without introducing a self-referential hash definition.
   */
  readonly files: readonly IntegrityFileEntry[];
}

export interface IntegrityVerificationResult {
  readonly valid: boolean;
  readonly rootHashValid: boolean;
  readonly fileCount: number;
  readonly mismatchedPaths: readonly string[];
  readonly missingPaths: readonly string[];
  readonly unexpectedPaths: readonly string[];
  readonly error?: string;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function entryBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === 'string' ? textEncoder.encode(content) : new Uint8Array(content);
}

function getWebCryptoSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new Error('FOLIO export integrity requires the built-in Web Crypto API (crypto.subtle).');
  }
  return subtle;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // Copy to an exact ArrayBuffer so Web Crypto never receives an unrelated
  // backing-buffer prefix/suffix from a sliced view.
  const exactBytes = new Uint8Array(bytes.byteLength);
  exactBytes.set(bytes);
  const digest = await getWebCryptoSubtle().digest('SHA-256', exactBytes.buffer);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function canonicalRootPayload(files: readonly IntegrityFileEntry[]): Uint8Array {
  // Canonical tuple order avoids object-key-order ambiguity:
  // SHA-256(UTF8(JSON.stringify([[path, sha256], ...]))).
  return textEncoder.encode(JSON.stringify(files.map((file) => [file.path, file.sha256])));
}

async function computeRootHash(files: readonly IntegrityFileEntry[]): Promise<string> {
  return sha256Hex(canonicalRootPayload(files));
}

function sortedUniqueEntries(entries: readonly ZipArchiveEntry[]): Array<{
  path: string;
  content: string | Uint8Array;
}> {
  const seenPaths = new Set<string>();
  const sorted = entries.map((entry) => {
    const path = normalizeArchiveEntryPath(entry.path);
    if (path === FOLIO_INTEGRITY_MANIFEST_PATH) {
      throw new Error(
        `"${FOLIO_INTEGRITY_MANIFEST_PATH}" is reserved for the generated integrity manifest.`,
      );
    }
    if (seenPaths.has(path)) {
      throw new Error(`Duplicate export path while creating integrity manifest: "${path}".`);
    }
    seenPaths.add(path);
    return { path, content: entry.content };
  });
  sorted.sort((left, right) => comparePaths(left.path, right.path));
  return sorted;
}

/**
 * Hashes the final, already-optimized export entries. Every byte digest is
 * computed with the browser/Node built-in Web Crypto SHA-256 implementation.
 */
export async function createFolioIntegrityManifest(
  entries: readonly ZipArchiveEntry[],
): Promise<{ manifest: FolioIntegrityManifest; entry: ZipArchiveEntry }> {
  const sortedEntries = sortedUniqueEntries(entries);
  const files: IntegrityFileEntry[] = [];

  for (const item of sortedEntries) {
    files.push({
      path: item.path,
      sha256: await sha256Hex(entryBytes(item.content)),
    });
  }

  const manifest: FolioIntegrityManifest = {
    schemaVersion: 1,
    algorithm: 'SHA-256',
    rootHash: await computeRootHash(files),
    files,
  };
  const content = `${JSON.stringify(manifest, null, 2)}\\n`;

  return {
    manifest,
    entry: {
      path: FOLIO_INTEGRITY_MANIFEST_PATH,
      content,
    },
  };
}

/**
 * Verifies the manifest against the exact files present in a package.
 * The manifest itself is excluded from its own file list by design.
 */
export async function verifyFolioIntegrityManifest(
  entries: readonly ZipArchiveEntry[],
): Promise<IntegrityVerificationResult> {
  const manifestEntry = entries.find((entry) => entry.path === FOLIO_INTEGRITY_MANIFEST_PATH);
  if (!manifestEntry) {
    return {
      valid: false,
      rootHashValid: false,
      fileCount: 0,
      mismatchedPaths: [],
      missingPaths: [],
      unexpectedPaths: [],
      error: `Missing ${FOLIO_INTEGRITY_MANIFEST_PATH}.`,
    };
  }

  let parsed: unknown;
  try {
    const raw = typeof manifestEntry.content === 'string'
      ? manifestEntry.content
      : textDecoder.decode(manifestEntry.content);
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return {
      valid: false,
      rootHashValid: false,
      fileCount: 0,
      mismatchedPaths: [],
      missingPaths: [],
      unexpectedPaths: [],
      error: 'Integrity manifest is not valid UTF-8 JSON.',
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      valid: false,
      rootHashValid: false,
      fileCount: 0,
      mismatchedPaths: [],
      missingPaths: [],
      unexpectedPaths: [],
      error: 'Integrity manifest must be a JSON object.',
    };
  }

  const candidate = parsed as Partial<FolioIntegrityManifest>;
  if (
    candidate.schemaVersion !== 1 ||
    candidate.algorithm !== 'SHA-256' ||
    typeof candidate.rootHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(candidate.rootHash) ||
    !Array.isArray(candidate.files)
  ) {
    return {
      valid: false,
      rootHashValid: false,
      fileCount: Array.isArray(candidate.files) ? candidate.files.length : 0,
      mismatchedPaths: [],
      missingPaths: [],
      unexpectedPaths: [],
      error: 'Integrity manifest schema or SHA-256 fields are invalid.',
    };
  }

  const listedFiles: IntegrityFileEntry[] = [];
  const listedPaths = new Set<string>();
  for (const rawFile of candidate.files) {
    if (
      !rawFile ||
      typeof rawFile !== 'object' ||
      typeof rawFile.path !== 'string' ||
      typeof rawFile.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(rawFile.sha256)
    ) {
      return {
        valid: false,
        rootHashValid: false,
        fileCount: candidate.files.length,
        mismatchedPaths: [],
        missingPaths: [],
        unexpectedPaths: [],
        error: 'Integrity manifest contains a malformed file entry.',
      };
    }
    const path = normalizeArchiveEntryPath(rawFile.path);
    if (path === FOLIO_INTEGRITY_MANIFEST_PATH || listedPaths.has(path)) {
      return {
        valid: false,
        rootHashValid: false,
        fileCount: candidate.files.length,
        mismatchedPaths: [],
        missingPaths: [],
        unexpectedPaths: [],
        error: 'Integrity manifest contains a duplicate or reserved file path.',
      };
    }
    listedPaths.add(path);
    listedFiles.push({ path, sha256: rawFile.sha256 });
  }

  const isSorted = listedFiles.every(
    (file, index) => index === 0 || comparePaths(listedFiles[index - 1].path, file.path) < 0,
  );
  const rootHashValid = isSorted && (await computeRootHash(listedFiles)) === candidate.rootHash;

  const actualEntries = entries
    .filter((entry) => entry.path !== FOLIO_INTEGRITY_MANIFEST_PATH)
    .map((entry) => ({
      path: normalizeArchiveEntryPath(entry.path),
      content: entry.content,
    }))
    .sort((left, right) => comparePaths(left.path, right.path));
  const actualByPath = new Map(actualEntries.map((entry) => [entry.path, entry]));
  const expectedByPath = new Map(listedFiles.map((file) => [file.path, file]));
  const missingPaths = listedFiles
    .filter((file) => !actualByPath.has(file.path))
    .map((file) => file.path);
  const unexpectedPaths = actualEntries
    .filter((entry) => !expectedByPath.has(entry.path))
    .map((entry) => entry.path);
  const mismatchedPaths: string[] = [];

  for (const file of listedFiles) {
    const actual = actualByPath.get(file.path);
    if (!actual) continue;
    const actualHash = await sha256Hex(entryBytes(actual.content));
    if (actualHash !== file.sha256) mismatchedPaths.push(file.path);
  }

  return {
    valid:
      rootHashValid &&
      missingPaths.length === 0 &&
      unexpectedPaths.length === 0 &&
      mismatchedPaths.length === 0,
    rootHashValid,
    fileCount: listedFiles.length,
    mismatchedPaths,
    missingPaths,
    unexpectedPaths,
  };
}
