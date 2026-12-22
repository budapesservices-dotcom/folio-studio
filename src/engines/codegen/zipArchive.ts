/**
 * Pure, zero-dependency PKZIP Store-mode archive builder and reader.
 * Used to export multi-file compiled Folio projects (HTML/CSS or React TSX)
 * directly in the browser or Node without adding external compression packages.
 */

export interface ZipArchiveEntry {
  readonly path: string;
  readonly content: string | Uint8Array;
}

export interface ParsedZipEntry {
  readonly path: string;
  readonly data: Uint8Array;
  readonly crc32: number;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = (CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function normalizeArchiveEntryPath(rawPath: string): string {
  if (!rawPath || rawPath !== rawPath.trim()) {
    throw new Error('Unsafe archive entry path: empty path or leading/trailing whitespace.');
  }
  if (rawPath.includes('\\') || rawPath.startsWith('/') || rawPath.includes('\0')) {
    throw new Error('Unsafe archive entry path: "' + rawPath + '".');
  }
  const segments = rawPath.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      throw new Error('Unsafe archive entry path segment in "' + rawPath + '".');
    }
  }
  return segments.join('/');
}

const textEncoder = new TextEncoder();

/**
 * Builds a standards-compliant Store-mode ZIP archive (PKZIP 2.0, UTF-8 flag 0x0800).
 * Uses a deterministic fixed DOS timestamp (2026-01-01 00:00:00) so identical project
 * inputs produce byte-for-byte reproducible archives.
 */
export const MAX_ZIP_ENTRIES = 10_000;
export const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 128 * 1024 * 1024;

export function buildZipArchive(entries: readonly ZipArchiveEntry[]): Uint8Array {
  if (entries.length > 0xffff) {
    throw new Error(`ZIP archive entry count (${entries.length}) exceeds standard PKZIP limit (65535).`);
  }
  const seenPaths = new Set<string>();
  const prepared: Array<{
    pathBytes: Uint8Array;
    dataBytes: Uint8Array;
    crc32: number;
    localHeaderOffset: number;
  }> = [];
  const orderedEntries = entries
    .map((entry) => ({ entry, normalizedPath: normalizeArchiveEntryPath(entry.path) }))
    .sort((left, right) =>
      left.normalizedPath < right.normalizedPath
        ? -1
        : left.normalizedPath > right.normalizedPath
          ? 1
          : 0,
    );

  // Fixed DOS timestamp for deterministic builds: 2026-01-01 00:00:00
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  let localSectionSize = 0;
  let centralSectionSize = 0;

  for (const { entry, normalizedPath } of orderedEntries) {
    if (seenPaths.has(normalizedPath)) {
      throw new Error(`Duplicate archive entry path: "${normalizedPath}".`);
    }
    seenPaths.add(normalizedPath);

    const pathBytes = textEncoder.encode(normalizedPath);
    const dataBytes = typeof entry.content === 'string'
      ? textEncoder.encode(entry.content)
      : entry.content;
    const crc32 = computeCrc32(dataBytes);
    const localHeaderOffset = localSectionSize;

    prepared.push({ pathBytes, dataBytes, crc32, localHeaderOffset });

    localSectionSize += 30 + pathBytes.length + dataBytes.length;
    centralSectionSize += 46 + pathBytes.length;
  }

  if (localSectionSize > 0xffffffff || centralSectionSize > 0xffffffff) {
    throw new Error('ZIP archive exceeds standard 32-bit PKZIP size limit.');
  }

  const totalSize = localSectionSize + centralSectionSize + 22;
  const buffer = new Uint8Array(totalSize);
  const view = new DataView(buffer.buffer);

  // 1. Write local file headers + raw file payloads
  let offset = 0;
  for (const item of prepared) {
    view.setUint32(offset, 0x04034b50, true); // Local file header signature
    view.setUint16(offset + 4, 20, true); // Version needed to extract (2.0)
    view.setUint16(offset + 6, 0x0800, true); // General purpose bit flag (UTF-8)
    view.setUint16(offset + 8, 0, true); // Compression method (0 = Store)
    view.setUint16(offset + 10, dosTime, true);
    view.setUint16(offset + 12, dosDate, true);
    view.setUint32(offset + 14, item.crc32, true);
    view.setUint32(offset + 18, item.dataBytes.length, true); // Compressed size
    view.setUint32(offset + 22, item.dataBytes.length, true); // Uncompressed size
    view.setUint16(offset + 26, item.pathBytes.length, true);
    view.setUint16(offset + 28, 0, true); // Extra field length
    offset += 30;

    buffer.set(item.pathBytes, offset);
    offset += item.pathBytes.length;
    buffer.set(item.dataBytes, offset);
    offset += item.dataBytes.length;
  }

  // 2. Write central directory records
  const centralDirOffset = offset;
  for (const item of prepared) {
    view.setUint32(offset, 0x02014b50, true); // Central directory file header signature
    view.setUint16(offset + 4, 20, true); // Version made by
    view.setUint16(offset + 6, 20, true); // Version needed to extract
    view.setUint16(offset + 8, 0x0800, true); // UTF-8 flag
    view.setUint16(offset + 10, 0, true); // Compression method (Store)
    view.setUint16(offset + 12, dosTime, true);
    view.setUint16(offset + 14, dosDate, true);
    view.setUint32(offset + 16, item.crc32, true);
    view.setUint32(offset + 20, item.dataBytes.length, true);
    view.setUint32(offset + 24, item.dataBytes.length, true);
    view.setUint16(offset + 28, item.pathBytes.length, true);
    view.setUint16(offset + 30, 0, true); // Extra field length
    view.setUint16(offset + 32, 0, true); // File comment length
    view.setUint16(offset + 34, 0, true); // Disk number start
    view.setUint16(offset + 36, 0, true); // Internal file attributes
    view.setUint32(offset + 38, 0, true); // External file attributes
    view.setUint32(offset + 42, item.localHeaderOffset, true);
    offset += 46;

    buffer.set(item.pathBytes, offset);
    offset += item.pathBytes.length;
  }

  // 3. Write End of Central Directory (EOCD) record
  view.setUint32(offset, 0x06054b50, true); // EOCD signature
  view.setUint16(offset + 4, 0, true); // Number of this disk
  view.setUint16(offset + 6, 0, true); // Disk with central directory
  view.setUint16(offset + 8, prepared.length, true); // Entries on this disk
  view.setUint16(offset + 10, prepared.length, true); // Total entries
  view.setUint32(offset + 12, centralSectionSize, true); // Size of central directory
  view.setUint32(offset + 16, centralDirOffset, true); // Offset of central directory
  view.setUint16(offset + 20, 0, true); // Comment length

  return buffer;
}

/**
 * Parses a Store-mode ZIP archive and validates every entry's CRC-32 checksum.
 */
export function parseZipArchive(bytes: Uint8Array): ParsedZipEntry[] {
  if (bytes.length < 22) {
    throw new Error('Invalid ZIP archive: shorter than EOCD header.');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = bytes.length - 22;
  if (view.getUint32(eocdOffset, true) !== 0x06054b50) {
    throw new Error('Invalid ZIP archive: missing EOCD signature or unsupported ZIP comment.');
  }

  const diskNumber = view.getUint16(eocdOffset + 4, true);
  const centralDiskNumber = view.getUint16(eocdOffset + 6, true);
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true);
  const totalEntries = view.getUint16(eocdOffset + 10, true);
  if (diskNumber !== 0 || centralDiskNumber !== 0 || entriesOnDisk !== totalEntries) {
    throw new Error('Unsupported multi-disk ZIP archive.');
  }
  if (totalEntries === 0xffff) {
    throw new Error('Unsupported ZIP64 archive.');
  }
  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new Error('Invalid ZIP archive: entry count exceeds safety limit.');
  }

  const centralSize = view.getUint32(eocdOffset + 12, true);
  const centralOffset = view.getUint32(eocdOffset + 16, true);
  const centralEnd = centralOffset + centralSize;
  if (
    centralSize === 0xffffffff ||
    centralOffset === 0xffffffff ||
    centralOffset > eocdOffset ||
    centralEnd !== eocdOffset ||
    centralSize < totalEntries * 46
  ) {
    throw new Error('Invalid ZIP archive: central directory bounds exceed archive size.');
  }

  const results: ParsedZipEntry[] = [];
  const seenPaths = new Set<string>();
  const validatedEntries: Array<{
    path: string;
    localOffset: number;
    dataStart: number;
    dataEnd: number;
    expectedCrc: number;
  }> = [];
  let totalExtractedBytes = 0;
  let cursor = centralOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > centralEnd || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('Invalid ZIP archive: malformed or out-of-bounds central directory entry.');
    }

    const flags = view.getUint16(cursor + 8, true);
    if (flags !== 0x0800) {
      throw new Error('Unsupported ZIP general-purpose flags: only UTF-8 filename flag 0x0800 is allowed.');
    }
    const method = view.getUint16(cursor + 10, true);
    if (method !== 0) {
      throw new Error('Unsupported ZIP compression method: ' + method + '.');
    }
    const expectedCrc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      compressedSize !== uncompressedSize
    ) {
      throw new Error('Invalid ZIP archive: unsupported or mismatched Store-mode entry sizes.');
    }

    totalExtractedBytes += uncompressedSize;
    if (totalExtractedBytes > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('Invalid ZIP archive: total extracted size exceeds the configured safety limit.');
    }

    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const diskStart = view.getUint16(cursor + 34, true);
    const localOffset = view.getUint32(cursor + 42, true);
    if (diskStart !== 0 || localOffset === 0xffffffff) {
      throw new Error('Unsupported ZIP entry disk or ZIP64 offset.');
    }

    const entryRecordEnd = cursor + 46 + nameLen + extraLen + commentLen;
    if (entryRecordEnd > centralEnd) {
      throw new Error('Invalid ZIP archive: central directory entry fields out of bounds.');
    }

    const centralNameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLen);
    let rawPath: string;
    try {
      rawPath = new TextDecoder('utf-8', { fatal: true }).decode(centralNameBytes);
    } catch {
      throw new Error('Invalid ZIP archive: entry filename is not valid UTF-8.');
    }
    const path = normalizeArchiveEntryPath(rawPath);
    if (seenPaths.has(path)) {
      throw new Error('Invalid ZIP archive: duplicate entry path "' + path + '".');
    }
    seenPaths.add(path);
    cursor = entryRecordEnd;

    if (localOffset + 30 > centralOffset || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error('Invalid ZIP archive: missing or out-of-bounds local header for "' + path + '".');
    }

    const localFlags = view.getUint16(localOffset + 6, true);
    const localMethod = view.getUint16(localOffset + 8, true);
    const localCrc = view.getUint32(localOffset + 14, true);
    const localCompressedSize = view.getUint32(localOffset + 18, true);
    const localUncompressedSize = view.getUint32(localOffset + 22, true);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    if (localFlags !== 0x0800 || localFlags !== flags) {
      throw new Error('Unsupported or mismatched ZIP general-purpose flags for "' + path + '".');
    }
    if (localMethod !== method) {
      throw new Error('ZIP compression method mismatch between local header and central directory for "' + path + '".');
    }
    if (
      localCrc !== expectedCrc ||
      localCompressedSize !== compressedSize ||
      localUncompressedSize !== uncompressedSize
    ) {
      throw new Error('ZIP CRC-32 or size mismatch between local header and central directory for "' + path + '".');
    }
    if (localNameLen !== nameLen) {
      throw new Error('ZIP filename length mismatch between local header and central directory for "' + path + '".');
    }
    const localNameStart = localOffset + 30;
    const localNameEnd = localNameStart + localNameLen;
    if (localNameEnd + localExtraLen > centralOffset) {
      throw new Error('Invalid ZIP archive: local header fields out of bounds for "' + path + '".');
    }
    for (let nameIndex = 0; nameIndex < nameLen; nameIndex += 1) {
      if (bytes[localNameStart + nameIndex] !== centralNameBytes[nameIndex]) {
        throw new Error('ZIP filename mismatch between local header and central directory.');
      }
    }

    const dataStart = localNameEnd + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataStart > centralOffset || dataEnd > centralOffset || dataEnd < dataStart) {
      throw new Error('Invalid ZIP archive: payload out of bounds for "' + path + '".');
    }
    validatedEntries.push({ path, localOffset, dataStart, dataEnd, expectedCrc });
  }

  if (cursor !== centralEnd) {
    throw new Error('Invalid ZIP archive: central directory size does not match its entries.');
  }

  const sortedRanges = validatedEntries
    .map((entry) => ({ start: entry.localOffset, end: entry.dataEnd, path: entry.path }))
    .sort((a, b) => a.start - b.start);
  if (sortedRanges.length > 0 && sortedRanges[0].start !== 0) {
    throw new Error('Invalid ZIP archive: unindexed data exists before the first local file header.');
  }
  for (let i = 1; i < sortedRanges.length; i += 1) {
    if (sortedRanges[i].start !== sortedRanges[i - 1].end) {
      throw new Error('Invalid ZIP archive: local file records overlap or contain unindexed gaps.');
    }
  }
  if (
    sortedRanges.length > 0 &&
    sortedRanges[sortedRanges.length - 1].end !== centralOffset
  ) {
    throw new Error('Invalid ZIP archive: unindexed local file data exists before the central directory.');
  }
  if (sortedRanges.length === 0 && centralOffset !== 0) {
    throw new Error('Invalid ZIP archive: unexpected unindexed local data.');
  }

  for (const entry of validatedEntries) {
    const data = bytes.slice(entry.dataStart, entry.dataEnd);
    const actualCrc = computeCrc32(data);
    if (actualCrc !== entry.expectedCrc) {
      throw new Error('CRC-32 mismatch for archive entry "' + entry.path + '".');
    }
    results.push({ path: entry.path, data, crc32: actualCrc });
  }

  return results;
}
