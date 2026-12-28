import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  readZipDirectory,
  readZipEntryBytes,
  streamZipEntryBytes,
} from '../../src/content/nlp/yomitan-zip';

function centralOffset(bytes: Uint8Array, name: string): number {
  for (let p = 0; p + 46 <= bytes.length; p += 1) {
    if (
      bytes[p] === 0x50 && bytes[p + 1] === 0x4b
      && bytes[p + 2] === 0x01 && bytes[p + 3] === 0x02
    ) {
      const nameLen = bytes[p + 28]! | (bytes[p + 29]! << 8);
      const entryName = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));
      if (entryName === name) return p;
    }
  }
  throw new Error(`central entry ${name} not found`);
}

describe('R4A.3 Yomitan ZIP integrity', () => {
  it('reads crc32 from the Central Directory and streams valid members', async () => {
    const bytes = zipSync({ 'entry.txt': strToU8('hello streaming world '.repeat(20)) });
    const entry = readZipDirectory(bytes).find((e) => e.name === 'entry.txt')!;
    expect(entry.crc32).not.toBe(0);
    const chunks: Uint8Array[] = [];
    await streamZipEntryBytes(bytes, entry, (chunk) => { chunks.push(chunk); });
    const out = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
    let at = 0;
    for (const chunk of chunks) { out.set(chunk, at); at += chunk.length; }
    expect(new TextDecoder().decode(out)).toBe('hello streaming world '.repeat(20));
  });

  it('rejects a member with an altered CRC-32', async () => {
    const bytes = zipSync({ 'entry.txt': strToU8('crc payload '.repeat(30)) });
    const pos = centralOffset(bytes, 'entry.txt');
    const altered = bytes.slice();
    altered[pos + 16] = altered[pos + 16]! ^ 0xff;
    const entry = readZipDirectory(altered).find((e) => e.name === 'entry.txt')!;
    await expect(streamZipEntryBytes(altered, entry, () => {})).rejects.toThrow(/CRC-32 mismatch/i);
  });

  it('rejects a truncated/mismatched member size', async () => {
    const bytes = zipSync({ 'entry.txt': strToU8('size payload '.repeat(30)) });
    const pos = centralOffset(bytes, 'entry.txt');
    const altered = bytes.slice();
    const original = altered[pos + 24]! | (altered[pos + 25]! << 8)
      | (altered[pos + 26]! << 16) | (altered[pos + 27]! << 24);
    const bumped = (original + 10) >>> 0;
    altered[pos + 24] = bumped & 0xff;
    altered[pos + 25] = (bumped >>> 8) & 0xff;
    altered[pos + 26] = (bumped >>> 16) & 0xff;
    altered[pos + 27] = (bumped >>> 24) & 0xff;
    const entry = readZipDirectory(altered).find((e) => e.name === 'entry.txt')!;
    await expect(streamZipEntryBytes(altered, entry, () => {})).rejects.toThrow(/size mismatch/i);
  });

  it('rejects an in-memory entry declaring more than 16 MiB before inflating', () => {
    const bytes = zipSync({ 'index.json': strToU8('{"title":"x"}') });
    const entry = readZipDirectory(bytes).find((e) => e.name === 'index.json')!;
    const oversized = { ...entry, uncompressedSize: 16 * 1024 * 1024 + 1 };
    expect(() => readZipEntryBytes(bytes, oversized)).toThrow(/too large/i);
  });
});
