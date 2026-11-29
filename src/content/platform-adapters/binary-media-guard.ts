/**
 * PR #173 — the guard that keeps the subtitle interceptor AWAY from media.
 *
 * Netflix serves video and subtitles through the SAME CDN host
 * (`nflxvideo.net`), and the byte-range URLs of the MSE stream carry the very
 * `?o=<n>` parameter the TTML URLs carry. Before this guard, every video and
 * audio segment (`/range/0-1850432?o=1…`, megabytes of Widevine-encrypted
 * media) was cloned and handed to the subtitle parser — and on Windows that
 * readback storm on a DRM surface is what kills the GPU (TDR, green frames).
 *
 * Pure and exported: the unit suite drives it directly, and the interceptor
 * calls it BEFORE touching a single byte of a response.
 */

/** No real subtitle file is this big; a video segment always is. */
export const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024;

/** Byte-range URLs of an MSE stream: video/audio, always. */
const RANGE_URL = /\/range\/\d+/i;
const RANGE_PARAM = /[?&]range=\d+-\d+/i;

/** MIME families that are media by definition (the parameters never matter). */
const BINARY_MIME = /^(?:video\/|audio\/|image\/|font\/|application\/octet-stream)/i;

/**
 * True when the response is streaming media and must be left untouched: a
 * `/range/` URL, a media MIME type, or a payload too big to be a subtitle.
 * Everything is decided from the URL and the headers — O(1), zero bytes read.
 */
export function isBinaryMediaRangeOrMime(
  url: string,
  contentType?: string | null,
  contentLength?: string | null,
  status?: number | null,
  contentRange?: string | null,
): boolean {
  if (!url) return false;
  // PR #174: Open Connect serves the `/?o=1` segments WITHOUT `/range/` in the
  // URL — the `Range` machinery shows up only as a 206 status or a
  // Content-Range header. Either one is media, decided in O(1).
  if (status === 206) return true;
  if (Boolean(contentRange && contentRange.trim())) return true;
  if (RANGE_URL.test(url) || RANGE_PARAM.test(url)) return true;
  const mime = (contentType ?? '').split(';')[0]?.trim() ?? '';
  if (mime && BINARY_MIME.test(mime)) return true;
  const length = Number.parseInt((contentLength ?? '').trim(), 10);
  return Number.isFinite(length) && length > MAX_SUBTITLE_BYTES;
}

/** What the head of a text track or a DASH manifest looks like — YouTube's
 * JSON3 (`{"wireMagic":…}` / `{"events":…}`, parsers.ts:200) included. */
const TEXT_HEAD = /^(?:WEBVTT|<\?xml|<tt[\s>]|<MPD[\s>]|\{\s*"(?:wireMagic|events)"\s*:)/i;

/**
 * Decide from the FIRST 512 bytes whether an ArrayBuffer can be a subtitle or
 * a manifest. `WEBVTT`, `<?xml`, `<tt` and `<MPD` all declare themselves at
 * the head of the file; MP4 boxes (`ftyp`/`moof`/`sidx`) start with NUL bytes.
 * Decoding megabytes of encrypted media to "check" it was the readback this
 * PR exists to stop — so anything that is not text at the head answers false
 * in microseconds and the buffer is never decoded whole.
 */
/**
 * Read a candidate response as subtitle text, BOUNDED.
 *
 * The head chunk decides (`looksLikeTextPrefix`, first 512 bytes): a binary
 * answer is `cancel()`led at that point, so the rest of the stream is never
 * pulled, never cloned and never decoded — this is the backstop for media
 * that carries no range headers at all. A genuinely textual answer is
 * accumulated up to `MAX_SUBTITLE_BYTES` (anything bigger is cancelled too:
 * no subtitle is that big) and decoded exactly once.
 */
export async function readSubtitleTextBounded(response: Response): Promise<string | null> {
  if (!response.body) {
    // No stream (some polyfills): text() is safe only when the headers bound
    // the size. Without a length there is no bound, so we do not read.
    const length = Number.parseInt((response.headers?.get?.('content-length') ?? '').trim(), 10);
    if (!Number.isFinite(length) || length > MAX_SUBTITLE_BYTES) return null;
    return await response.text();
  }
  const reader = response.body.getReader();
  try {
    const parts: Uint8Array[] = [];
    let total = 0;
    let decided = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      if (!decided) {
        // The first chunk with data decides for the WHOLE stream.
        if (!looksLikeTextPrefix(value)) {
          await reader.cancel();
          return null;
        }
        decided = true;
      }
      parts.push(value);
      total += value.length;
      if (total > MAX_SUBTITLE_BYTES) {
        await reader.cancel();
        return null;
      }
    }
    if (parts.length === 0) return null;
    const whole = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      whole.set(part, offset);
      offset += part.length;
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(whole);
  } catch {
    try {
      await reader.cancel();
    } catch {
      /* the stream was already gone */
    }
    return null;
  }
}

export function looksLikeTextPrefix(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length === 0) return false;
  const prefix = bytes.subarray(0, Math.min(512, bytes.length));
  const headOf = (decoded: string) => decoded.replace(/^\uFEFF/, '').trimStart().slice(0, 64);
  if (TEXT_HEAD.test(headOf(new TextDecoder('utf-8', { fatal: false }).decode(prefix)))) return true;
  // UTF-16 tracks carry a NUL byte every other character: the NUL heuristic
  // alone would reject a legitimate file, so read the prefix as UTF-16 too.
  let hasNul = false;
  for (const byte of prefix) {
    if (byte === 0) {
      hasNul = true;
      break;
    }
  }
  if (!hasNul) return false;
  const utf16 = new TextDecoder('utf-16le', { fatal: false }).decode(prefix);
  return TEXT_HEAD.test(headOf(utf16));
}
