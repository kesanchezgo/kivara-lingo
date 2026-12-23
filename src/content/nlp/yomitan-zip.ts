/**
 * Minimal streaming ZIP reader (Central Directory → per-entry raw slice).
 *
 * The previous Yomitan importer pushed the ENTIRE archive through fflate's
 * `Unzip` and kept every decompressed file in memory before parsing. A
 * 3 GB EN→EN pack therefore held several GB simultaneously and OOM-killed
 * the MV3 service worker.
 *
 * This reader parses only the Central Directory, validates compressed sizes
 * and offsets, and exposes each member's compressed slice on demand. Callers
 * can decompress one member at a time (or stream it in chunks) and drop it
 * before moving to the next member. No full-archive decompression happens
 * here.
 */
import { Inflate, inflateSync } from 'fflate';

export interface ZipDirectoryEntry {
  name: string;
  flags: number;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function u16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function u32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>> 0
  );
}

function u64(bytes: Uint8Array, offset: number): number {
  const lo = u32(bytes, offset);
  const hi = u32(bytes, offset + 4);
  const value = hi * 0x1_0000_0000 + lo;
  if (!Number.isSafeInteger(value)) throw new Error('ZIP64 value exceeds safe integer range');
  return value;
}

function findEocd(bytes: Uint8Array): number {
  const min = Math.max(0, bytes.length - 22 - 0xffff);
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (u32(bytes, i) === 0x06054b50) {
      const commentLen = u16(bytes, i + 20);
      if (i + 22 + commentLen <= bytes.length) return i;
    }
  }
  throw new Error('Invalid ZIP: end of central directory not found');
}

function readZip64End(bytes: Uint8Array, eocd: number): {
  totalEntries: number;
  cdSize: number;
  cdOffset: number;
} | null {
  const locatorOffset = eocd - 20;
  if (locatorOffset < 0 || u32(bytes, locatorOffset) !== 0x07064b50) return null;
  const zip64Offset = u64(bytes, locatorOffset + 8);
  if (zip64Offset + 56 > bytes.length || u32(bytes, zip64Offset) !== 0x06064b50) {
    throw new Error('Invalid ZIP64 end of central directory');
  }
  return {
    totalEntries: u64(bytes, zip64Offset + 32),
    cdSize: u64(bytes, zip64Offset + 40),
    cdOffset: u64(bytes, zip64Offset + 48),
  };
}

function zip64FromExtra(extra: Uint8Array, needed: {
  uncompressed: boolean;
  compressed: boolean;
  offset: boolean;
}): { uncompressed?: number; compressed?: number; offset?: number } {
  let p = 0;
  while (p + 4 <= extra.length) {
    const id = u16(extra, p);
    const len = u16(extra, p + 2);
    const start = p + 4;
    const end = start + len;
    if (end > extra.length) break;
    if (id === 0x0001) {
      let q = start;
      const out: { uncompressed?: number; compressed?: number; offset?: number } = {};
      if (needed.uncompressed && q + 8 <= end) { out.uncompressed = u64(extra, q); q += 8; }
      if (needed.compressed && q + 8 <= end) { out.compressed = u64(extra, q); q += 8; }
      if (needed.offset && q + 8 <= end) { out.offset = u64(extra, q); q += 8; }
      return out;
    }
    p = end;
  }
  return {};
}

/**
 * Parse the Central Directory only. Throws on malformed/truncated archives,
 * multi-disk archives or unsupported compression methods.
 */
export function readZipDirectory(zipBytes: Uint8Array): ZipDirectoryEntry[] {
  if (zipBytes.length < 22) throw new Error('Invalid ZIP: file is too small');
  const eocd = findEocd(zipBytes);
  const diskNo = u16(zipBytes, eocd + 4);
  const cdDisk = u16(zipBytes, eocd + 6);
  let totalEntries = u16(zipBytes, eocd + 10);
  let cdSize = u32(zipBytes, eocd + 12);
  let cdOffset = u32(zipBytes, eocd + 16);
  if (diskNo !== 0 || cdDisk !== 0) throw new Error('Multi-disk ZIP archives are not supported');
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const z64 = readZip64End(zipBytes, eocd);
    if (!z64) throw new Error('ZIP64 archive is missing its end-of-central-directory locator');
    totalEntries = z64.totalEntries;
    cdSize = z64.cdSize;
    cdOffset = z64.cdOffset;
  }
  if (cdOffset + cdSize > zipBytes.length) throw new Error('Invalid ZIP: central directory out of bounds');

  const entries: ZipDirectoryEntry[] = [];
  let p = cdOffset;
  const decoder = new TextDecoder('utf-8');
  for (let i = 0; i < totalEntries; i += 1) {
    if (p + 46 > zipBytes.length || u32(zipBytes, p) !== 0x02014b50) {
      throw new Error('Invalid ZIP: bad central directory entry');
    }
    const flags = u16(zipBytes, p + 8);
    const method = u16(zipBytes, p + 10);
    let compressedSize = u32(zipBytes, p + 20);
    let uncompressedSize = u32(zipBytes, p + 24);
    const nameLen = u16(zipBytes, p + 28);
    const extraLen = u16(zipBytes, p + 30);
    const commentLen = u16(zipBytes, p + 32);
    let localHeaderOffset = u32(zipBytes, p + 42);
    const nameStart = p + 46;
    const extraStart = nameStart + nameLen;
    const commentStart = extraStart + extraLen;
    if (commentStart + commentLen > zipBytes.length) {
      throw new Error('Invalid ZIP: central directory entry out of bounds');
    }
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      const z = zip64FromExtra(zipBytes.subarray(extraStart, extraStart + extraLen), {
        uncompressed: uncompressedSize === 0xffffffff,
        compressed: compressedSize === 0xffffffff,
        offset: localHeaderOffset === 0xffffffff,
      });
      if (z.uncompressed !== undefined) uncompressedSize = z.uncompressed;
      if (z.compressed !== undefined) compressedSize = z.compressed;
      if (z.offset !== undefined) localHeaderOffset = z.offset;
      if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
        throw new Error('Invalid ZIP64 extra field');
      }
    }
    const name = decoder.decode(zipBytes.subarray(nameStart, nameStart + nameLen));
    if (flags & 0x1) throw new Error('Encrypted ZIP entries are not supported');
    if (method !== 0 && method !== 8) {
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
    entries.push({
      name,
      flags,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    p = commentStart + commentLen;
  }
  return entries;
}

/** Return the compressed raw slice for one entry, validating its local header. */
export function zipEntrySlice(zipBytes: Uint8Array, entry: ZipDirectoryEntry): Uint8Array {
  const off = entry.localHeaderOffset;
  if (off + 30 > zipBytes.length || u32(zipBytes, off) !== 0x04034b50) {
    throw new Error(`Invalid ZIP: bad local header for ${entry.name}`);
  }
  const nameLen = u16(zipBytes, off + 26);
  const extraLen = u16(zipBytes, off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataStart > zipBytes.length || dataEnd > zipBytes.length) {
    throw new Error(`Invalid ZIP: data out of bounds for ${entry.name}`);
  }
  return zipBytes.subarray(dataStart, dataEnd);
}

/** Decompress a small entry (index.json) to a single buffer. */
export function readZipEntryBytes(zipBytes: Uint8Array, entry: ZipDirectoryEntry): Uint8Array {
  const slice = zipEntrySlice(zipBytes, entry);
  let out: Uint8Array;
  if (entry.method === 0) {
    out = slice.slice();
  } else {
    out = inflateSync(slice);
  }
  if (entry.uncompressedSize > 0 && out.length !== entry.uncompressedSize) {
    throw new Error(`ZIP entry size mismatch for ${entry.name}`);
  }
  return out;
}

const STREAM_CHUNK = 64 * 1024;
const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Stream one entry's decompressed bytes in chunks, never holding the whole
 * member in memory. Yields to the event loop between compressed chunks so the
 * MV3 worker stays alive and can report progress.
 */
export async function streamZipEntryBytes(
  zipBytes: Uint8Array,
  entry: ZipDirectoryEntry,
  onChunk: (chunk: Uint8Array) => Promise<void> | void,
): Promise<void> {
  const slice = zipEntrySlice(zipBytes, entry);
  if (entry.method === 0) {
    for (let off = 0; off < slice.length; off += STREAM_CHUNK) {
      await onChunk(slice.subarray(off, Math.min(off + STREAM_CHUNK, slice.length)));
      if (off + STREAM_CHUNK < slice.length) await yieldToEventLoop();
    }
    return;
  }

  // Raw DEFLATE: fflate's Inflate emits chunks synchronously; queue them and
  // drain asynchronously (so IndexedDB writes / progress yields can happen)
  // between small compressed pushes.
  const queue: Uint8Array[] = [];
  let finalSeen = false;
  let failure: Error | null = null;
  const inflate = new Inflate();
  inflate.ondata = (chunk: Uint8Array, final: boolean) => {
    if (failure) return;
    if (chunk && chunk.length > 0) queue.push(chunk);
    if (final) finalSeen = true;
  };
  const flush = async () => {
    while (queue.length > 0) {
      const chunk = queue.shift()!;
      await onChunk(chunk);
    }
  };
  for (let off = 0; off < slice.length; off += STREAM_CHUNK) {
    const end = Math.min(off + STREAM_CHUNK, slice.length);
    const finalPush = end === slice.length;
    try {
      inflate.push(slice.subarray(off, end), finalPush);
    } catch (err) {
      failure = err instanceof Error ? err : new Error(String(err));
      throw failure;
    }
    await flush();
    if (!finalPush) await yieldToEventLoop();
  }
  await flush();
  if (failure) throw failure;
  if (!finalSeen && slice.length > 0) {
    throw new Error(`Truncated DEFLATE stream for ${entry.name}`);
  }
}
