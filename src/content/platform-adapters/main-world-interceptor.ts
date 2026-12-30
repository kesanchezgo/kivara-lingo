/**
 * MAIN-world subtitle interceptor.
 *
 * Runs at `document_start` in the page's main world (via the second
 * content_scripts entry in manifest.json with `"world": "MAIN"`). Patches
 * `window.fetch` and `XMLHttpRequest` so that every response that looks like
 * a subtitle file (WebVTT / TTML / DFXP) gets parsed and the resulting cues
 * are forwarded to the ISOLATED-world content script via
 * `window.postMessage`.
 *
 * Why MAIN world: streaming sites enforce strict CSP that blocks
 * `<script src=...>` injection, and the player calls live in the page's own
 * realm. Manifest-declared MAIN content scripts bypass CSP at the runtime
 * level (Chrome 102+).
 *
 * Subtitle detection happens in two passes:
 *   1. URL fast-path — file extension or path keyword match (cheap).
 *   2. Content sniff — for "interesting" hosts (streaming CDNs, the current
 *      origin, etc.) we read the response body and check for the WEBVTT /
 *      TTML signatures. This catches platforms (notably HBO Max) that serve
 *      WebVTT segments without a `.vtt` extension in the URL.
 */
import { devLog } from '../../shared/logger';
import {
  extractTrackUrl,
  extractTrackUrls,
  maybeInstallNetflixManifestHook,
  NETFLIX_MANIFEST_EVENT,
  pickNetflixManifestTrack,
} from './netflix-manifest-hook';
import { parseAny, detectSubtitleKind, detectTrackLanguage } from './parsers';
import {
  MAX_SUBTITLE_BYTES,
  isBinaryMediaRangeOrMime,
  looksLikeTextPrefix,
  readSubtitleTextBounded,
} from './binary-media-guard';
import { pickTimedTextTrack } from './timed-text';
import { extractNetflixEpisodesCatalog } from './netflix-episodes';

const TAG = '[Kivara Lingo / MAIN]';
const EVENT = 'kivara-lingo:subtitle-track';
const MPD_EVENT = 'kivara-lingo:dash-manifest';

declare global {
  interface Window {
    __KIVARA_MAIN_INSTALLED?: boolean;
  }
}

/**
 * La pista de subtítulos que la SESIÓN DE REPRODUCCIÓN está tirando.
 *
 * Medido en Netflix (2026-12-14): `session.getTimedTextTrack()` —y la familia
 * `getTextTrack*`— responden el descriptor PÚBLICO del reproductor (`trackId`,
 * `bcp47`, `displayName`, `trackType`, `rawTrackType`…, 11 claves) y NUNCA
 * llevan la URL firmada; la URL vive en la pista del PLAYGRAPH
 * (`…playback.tracks.timedTextTrack`), que trae `hydrated: true`,
 * `downloadableId` y `urls` con TRES CDNs firmados. Comprobado a mano: esa
 * `urls[0].url` responde 200 `text/xml` con 215 KB de TTML IMSC 1.1 del
 * episodio. Leer el descriptor público es el camino muerto, y por eso este
 * lector vive en UN solo sitio.
 */
function readPlaygraphTimedTextTrack(session: unknown): Record<string, unknown> | null {
  try {
    const playback = (session as {
      playgraphManager?: {
        playbackStrategy?: {
          segmentManager?: {
            currSession?: {
              player?: { playback?: { tracks?: { timedTextTrack?: unknown } } };
            };
          };
        };
      };
    })?.playgraphManager?.playbackStrategy?.segmentManager?.currSession?.player?.playback;
    const track = playback?.tracks?.timedTextTrack;
    return track && typeof track === 'object' ? (track as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

(() => {
  if (window.__KIVARA_MAIN_INSTALLED) return;
  window.__KIVARA_MAIN_INSTALLED = true;

  /**
   * PR #178: OFF the watch route Netflix is inert for us. `/browse` plays
   * trailer previews over the SAME CDN (`nflxvideo.net?o=`) with progressive
   * MSE segments; reading them cloned megabytes of protected-ish media and
   * starved the page. `/title`, `/search`, everything: untouched.
   */
  function isNetflixNonWatchPage(): boolean {
    const host = (window.location?.hostname ?? '').toLowerCase();
    if (host !== 'netflix.com' && !host.endsWith('.netflix.com')) return false;
    return !(window.location?.pathname ?? '').startsWith('/watch');
  }

  /**
   * PR #178: the ONLY subtitle URLs the CDN is trusted to answer. Every
   * `ttDownloadUrl` the manifest names is remembered here (bounded LRU), so
   * the active track's `?o=` request matches by EXACT equality even when the
   * URL carries no extension and the CDN exposes no useful headers.
   */
  const MAX_KNOWN_SUB_URLS = 300;
  const knownNetflixSubtitleUrls = new Set<string>();
  function rememberNetflixSubtitleUrls(urls: Array<string | undefined>): void {
    for (const url of urls) {
      if (!url) continue;
      if (knownNetflixSubtitleUrls.has(url)) knownNetflixSubtitleUrls.delete(url);
      knownNetflixSubtitleUrls.add(url);
      if (knownNetflixSubtitleUrls.size > MAX_KNOWN_SUB_URLS) {
        const oldest = knownNetflixSubtitleUrls.values().next().value;
        if (oldest) knownNetflixSubtitleUrls.delete(oldest);
      }
    }
  }

  /** PR #178: a Netflix CDN answer may be read only when it is explicitly text. */
  const SUBTITLE_MIME = /^(?:text\/(?:xml|vtt|ttml)|application\/(?:xml|ttml\+xml))/i;

  function isNetflixCdnSubtitleMime(url: string, contentType: string | null | undefined): boolean {
    if (!/nflxvideo\.net/i.test(url)) return false;
    const mime = (contentType ?? '').split(';')[0]?.trim() ?? '';
    return SUBTITLE_MIME.test(mime);
  }

  /**
   * PR #178: is this a Netflix CDN stream that must NOT be read? True only on
   * `nflxvideo.net` for a URL the manifest never named, with no track-shaped
   * path and a MIME that is not explicitly textual.
   */
  function isNetflixCdnStream(url: string, contentType: string | null | undefined): boolean {
    if (!/nflxvideo\.net/i.test(url)) return false;
    if (knownNetflixSubtitleUrls.has(url)) return false;
    if (/\.(?:dfxp|xml|ttml|vtt)(?:\?|$)/i.test(url)) return false;
    if (/\/sub(?:s|titles?)?\//i.test(url)) return false;
    return !isNetflixCdnSubtitleMime(url, contentType);
  }

  // Fast-path URL matchers — these match in O(1) and skip the content sniff.
  const fastMatchers: Array<(url: string) => boolean> = [
    // Netflix TTML/DFXP — PR #178: the BLIND `?o=` matcher is gone (it matched
    // every video/audio segment). Only an explicit track URL qualifies: one
    // the manifest named, a subtitle extension, or a /sub/ path.
    (url) =>
      /nflxvideo\.net/i.test(url) &&
      (knownNetflixSubtitleUrls.has(url)
        || /\.(?:dfxp|xml|ttml|vtt)(?:\?|$)/i.test(url)
        || /\/sub(?:s|titles?)?\//i.test(url)),
    // Disney+ WebVTT
    (url) => /disneyplus\.com/i.test(url) && /\.vtt(\?|$)/i.test(url),
    (url) => /\.bamgrid\.com/i.test(url) && /\.vtt(\?|$)/i.test(url),
    // HBO Max / Max WebVTT — narrower than the previous `(hbomax|max)\.com`
    // which over-matched things like `maxcdn-other-thing.com`.
    (url) =>
      /(?:^|\/\/)([a-z0-9-]+\.)?(hbomax|hbomaxsdash|maxcdn|maxstream)\.(?:com|net)/i.test(url) &&
      /\.vtt(\?|$)/i.test(url),
    (url) => /(?:play|cdn)\.max\.com/i.test(url) && /\.vtt(\?|$)/i.test(url),
    // Prime Video TTML/DFXP — often hosted on cloudfront
    (url) => /cloudfront\.net/i.test(url) && /\.dfxp(\?|$)/i.test(url),
    (url) => /(media-amazon|primevideo)\.com/i.test(url) && /\.(xml|dfxp|ttml)(\?|$)/i.test(url),
    // Generic extension match — covers same-origin and unknown CDNs.
    (url) => /\.(vtt|ttml|dfxp)(\?|$)/i.test(url),
    // Path-keyword match — captures URLs that have no extension but live
    // under a subtitle-ish path segment (covers HBO segmented VTT, where the
    // URL ends in `/subtitle/<n>` without `.vtt`).
    (url) =>
      /\/(subtitles?|captions?|webvtt|wvtt|texttrack|timedtext|t\/sub)(?:\/|\?|$)/i.test(url),
    // DASH manifest — needed so we can pre-fetch alternate-language
    // subtitle tracks on platforms that ship MPD-DASH (HBO Max, some
    // Disney+ assets, etc.). Without this the user's selected track is
    // the only one we ever see.
    (url) => /\.mpd(\?|$)/i.test(url),
  ];

  // Hosts where we *also* run the content sniff (i.e. the URL pattern is
  // unknown but the host is known to serve streaming media). Keep this list
  // narrow to avoid pointless body reads on analytics / ad / API endpoints.
  const SNIFF_HOSTS: RegExp[] = [
    /(^|\.)hbomax\.com$/i,
    /(^|\.)max\.com$/i,
    /hbomaxsdash/i,
    /maxcdn/i,
    // PR #178: no blind sniffing of the Netflix CDN — its `?o=` endpoints are
    // video/audio segments far more often than subtitles. The allowlist (and
    // an explicit text MIME) are the only ways in.
    /(^|\.)disneyplus\.com$/i,
    /\.bamgrid\.com$/i,
    /(^|\.)primevideo\.com$/i,
    /media-amazon\.com$/i,
    /cloudfront\.net$/i,
    /akamaihd\.net$/i,
  ];

  // Extensions / hosts that are obviously NOT subtitles — skip them so we
  // don't waste bandwidth reading binary streams or analytics pings.
  // NOTE: `.mpd` is intentionally NOT in this list — manifests are XML
  // and we parse them to discover alternate-language subtitle tracks.
  const SKIP_EXT =
    /\.(m4s|mp4|m4a|m4v|ts|aac|webm|m3u8|jpg|jpeg|png|webp|gif|svg|woff2?|ttf|js|css|wasm)(\?|$)/i;
  const SKIP_HOSTS: RegExp[] = [
    /events\.brightline\.tv/i,
    /\.litix\.io$/i,
    /\.fwmrm\.net$/i,
    /branch\.io$/i,
    /app\.link$/i,
    /google-analytics\.com$/i,
    /googletagmanager\.com$/i,
    /doubleclick\.net$/i,
  ];

  function hostOf(url: string): string {
    try {
      return new URL(url, window.location.href).hostname;
    } catch {
      return '';
    }
  }

  /**
   * Rewrite the `lang` parameter in a YouTube timedtext URL to match the
   * user's configured source language. The source language is synced to
   * `document.documentElement.dataset.kivaraSourceLang` by the isolated-world
   * content script.
   *
   * IMPORTANT: only rewrite when the URL has NO `tlang`. YouTube uses
   * `lang=<src>&tlang=<dst>` for auto-translated tracks; rewriting `lang`
   * on those would break the source side of the translation pair and
   * effectively delete the user-selected dual subtitle. We must let those
   * through unchanged.
   */
  function rewriteTimedtextLang(url: string): string {
    const sourceLang = document.documentElement.getAttribute('data-kivara-source-lang');
    if (!sourceLang) return url;
    try {
      const parsed = new URL(url, window.location.href);
      // Skip if this is an auto-translated request (has `tlang`). Those
      // are explicit user selections — they want the SOURCE in `lang`
      // translated to `tlang`, so we must NOT rewrite either.
      if (parsed.searchParams.get('tlang')) return url;
      const currentLang = parsed.searchParams.get('lang');
      if (currentLang === sourceLang) return url;
      parsed.searchParams.set('lang', sourceLang);
      return parsed.toString();
    } catch {
      return url;
    }
  }

  function isFastMatch(url: string): boolean {
    try {
      return fastMatchers.some((m) => m(url));
    } catch {
      return false;
    }
  }

  // PR #174: DRM and player-internal endpoints. A license POST, a path
  // evaluator call or a player-API request is never a subtitle, and reading
  // one means reading Widevine traffic.
  const SKIP_PATHS =
    /\/(?:nq\/msl_|msl_v\d|playapi\/|api\/shakti\/|pathEvaluator|youtubei\/v\d\/(?:player|next|log_event)|graphql\b)/i;

  function shouldSniff(url: string): boolean {
    if (SKIP_PATHS.test(url)) return false;
    if (SKIP_EXT.test(url)) return false;
    const host = hostOf(url);
    if (!host) return false;
    if (SKIP_HOSTS.some((re) => re.test(host))) return false;
    // PR #178: the PAGE's own origin is not a subtitle host. YouTube serves
    // text from `/api/timedtext` (a fast match), Netflix from `nflxvideo.net`
    // (the allowlist); sniffing every same-origin JSON/HTML answer was pure
    // noise, and on Netflix it read player-API traffic.
    if (/(?:^|\.)(?:netflix|youtube)\.com$/i.test(host)) return false;
    return SNIFF_HOSTS.some((re) => re.test(host)) || host === window.location.hostname;
  }

  function looksLikeDashManifest(body: string, url: string): boolean {
    if (!body) return false;
    if (/\.mpd(\?|$)/i.test(url)) return true;
    return /<MPD\b[^>]*xmlns\s*=\s*"urn:mpeg:dash:schema:mpd/i.test(body);
  }

  // ── Nonce ACK gate ──────────────────────────────────────────────────────
  // The MAIN script runs at document_start while the ISOLATED bus publishes
  // its nonce at document_idle. Any cue fetched in that window would carry an
  // empty nonce and be dropped by the bus's validation — so we QUEUE the
  // post and flush it as soon as the attribute appears (this is the ACK).
  // Bounded: stop polling after NONCE_WAIT_MAX_TRIES so a page where the bus
  // never loads can't leave an interval running forever, and cap the queue so
  // a burst can't grow without limit.
  const NONCE_WAIT_MAX_TRIES = 200; // ~10 s at 50 ms
  const NONCE_QUEUE_MAX = 20;
  let nonceWaiters: Array<() => void> = [];
  let noncePoll: number | null = null;
  let nonceTries = 0;

  function currentNonce(): string {
    return document.documentElement.getAttribute('data-kivara-nonce') ?? '';
  }

  function withNonce(action: () => void): void {
    if (currentNonce()) {
      action();
      return;
    }
    nonceWaiters.push(action);
    if (nonceWaiters.length > NONCE_QUEUE_MAX) nonceWaiters.shift();
    if (noncePoll !== null) return;
    noncePoll = window.setInterval(() => {
      nonceTries += 1;
      const ready = currentNonce();
      if (!ready && nonceTries < NONCE_WAIT_MAX_TRIES) return;
      // Either the bus published its nonce (flush) or we timed out (drop
      // the queue — same as before the ACK existed) — stop polling either way.
      const poll = noncePoll;
      if (poll !== null) window.clearInterval(poll);
      noncePoll = null;
      nonceTries = 0;
      if (!ready) {
        nonceWaiters = [];
        return;
      }
      const queued = nonceWaiters;
      nonceWaiters = [];
      for (const fn of queued) fn();
    }, 50);
  }

  function postCues(url: string, body: string) {
    try {
      // DASH manifest — has its own dispatch path so the bus can pull the
      // user's target-language subtitle track in parallel with playback.
      // (HBO Max / Disney+ ship this, YouTube does not.)
      if (looksLikeDashManifest(body, url)) {
        withNonce(() =>
          window.postMessage({ source: MPD_EVENT, url, body, nonce: currentNonce() }, '*'),
        );
        return;
      }
      const cues = parseAny(url, body);
      if (!cues.length) return;
      const language = detectTrackLanguage(url, body);
      // Nonce read INSIDE the action (at flush time) — that's the moment the
      // ISOLATED bus can actually validate it.
      withNonce(() =>
        window.postMessage({ source: EVENT, url, language, cues, nonce: currentNonce() }, '*'),
      );
    } catch (err) {
      console.warn(TAG, 'parse failed for', url, err);
    }
  }

  function maybePostCues(url: string, body: string) {
    // PR #173: the signature gate is UNCONDITIONAL. A fast-matched URL whose
    // body is not a subtitle or a manifest — a binary that lied about its
    // headers, an empty placeholder — must never reach the parser, whatever
    // path brought the body here.
    if (detectSubtitleKind(url, body) === null && !looksLikeDashManifest(body, url)) {
      return;
    }
    // The native-track hydration asks the player for the target-language track
    // and reads its TTML itself, to publish it as the AUXILIARY line. That same
    // response must never ALSO travel as a source caption, or the line on
    // screen would switch languages for the length of the hydration.
    if (hydratingUrl && url === hydratingUrl) return;
    postCues(url, body);
  }

  /**
   * The URL the native-track hydration is reading right now, set only while
   * that read is in flight (see the `hydrateNative` action below).
   */
  let hydratingUrl: string | null = null;

  const origFetch = window.fetch;
  window.fetch = async function patchedFetch(...args: Parameters<typeof fetch>): Promise<Response> {
    // Rewrite YouTube timedtext lang parameter to match user's source language
    try {
      const url =
        typeof args[0] === 'string'
          ? args[0]
          : (args[0] as Request)?.url || (args[0] as URL)?.href || '';
      if (url && /\/api\/timedtext\?/.test(url)) {
        const rewritten = rewriteTimedtextLang(url);
        if (rewritten !== url) {
          if (typeof args[0] === 'string') {
            args[0] = rewritten;
          } else if (args[0] instanceof Request) {
            args[0] = new Request(rewritten, args[0]);
          }
        }
      }
    } catch {
      // Don't break fetch if rewrite fails
    }

    // PR #178: off the watch route the interceptor is INERT — Netflix
    // /browse trailers stream over the same CDN and must not be touched.
    if (isNetflixNonWatchPage()) return origFetch.apply(this, args);
    const response = await origFetch.apply(this, args);
    try {
      const url =
        typeof args[0] === 'string'
          ? args[0]
          : (args[0] as Request)?.url || (args[0] as URL)?.href || '';
      if (!url) return response;
      // PR #174: DRM and player-internal endpoints are never intercepted —
      // not by the sniff path (shouldSniff) and not by the fast path either:
      // a text-shaped answer from a license or evaluator route is NOT a track.
      if (SKIP_PATHS.test(url)) return response;
      // PR #174: only GETs carry subtitle bodies. A POST is a license
      // handshake (`/nq/msl_v1/`), a player command or a GraphQL call —
      // cloning one means reading Widevine traffic.
      const method = (typeof args[1]?.method === 'string' && args[1].method
        ? args[1].method
        : args[0] instanceof Request
          ? args[0].method
          : 'GET').toUpperCase();
      if (method !== 'GET') return response;
      // PR #173: the binary guard runs BEFORE any clone. Netflix's video and
      // audio segments share the subtitle CDN and its `?o=` parameter; cloning
      // one read the whole encrypted stream back into memory on every chunk —
      // on Windows with Widevine DRM that is the readback storm that kills the
      // decoder (TDR, green frames). Media answers here untouched. The 206 /
      // Content-Range pair is what Open Connect sends for `/?o=` segments.
      const responseType = response.headers?.get?.('content-type');
      if (
        isBinaryMediaRangeOrMime(
          url,
          responseType,
          response.headers?.get?.('content-length'),
          response.status,
          response.headers?.get?.('content-range'),
        )
        // PR #178: the strict CDN rule — anything on nflxvideo.net that is not
        // a known track, a track-shaped path or an explicitly textual MIME is
        // media, whatever the headers expose (often: nothing).
        || isNetflixCdnStream(url, responseType)
      ) {
        return response;
      }
      const fast = isFastMatch(url);
      // A TTML whose MIME says so is readable even when the manifest had not
      // named it yet (the track can arrive first).
      const sniff = !fast && (shouldSniff(url) || isNetflixCdnSubtitleMime(url, responseType));
      if (fast || sniff) {
        // PR #174: the read is BOUNDED — the head chunk decides, and a binary
        // answer is cancelled before its second chunk is ever pulled.
        readSubtitleTextBounded(response.clone())
          .then((body) => { if (body) maybePostCues(url, body); })
          .catch(() => {});
      }
    } catch (err) {
      console.warn(TAG, 'fetch wrap failed', err);
    }
    return response;
  };

  // Decode an arraybuffer / blob xhr.response into text, best-effort. Returns
  // `null` if we can't reasonably convert (e.g. non-text MIME type, oversized
  // payload, or a blob that needs async reading from the load handler).
  function decodeXhrBody(xhr: XMLHttpRequest): string | null {
    const t = xhr.responseType;
    try {
      if (t === '' || t === 'text') {
        return typeof xhr.responseText === 'string' ? xhr.responseText : null;
      }
      if (t === 'arraybuffer' && xhr.response instanceof ArrayBuffer) {
        if (xhr.response.byteLength > MAX_SUBTITLE_BYTES) return null;
        // PR #173: decide on the first 512 bytes only. A subtitle or a
        // manifest declares itself at the head of the file; encrypted media
        // starts with NUL bytes and box names. If the head is not text, the
        // buffer is NEVER decoded whole.
        const head = new Uint8Array(xhr.response, 0, Math.min(512, xhr.response.byteLength));
        if (!looksLikeTextPrefix(head)) return null;
        return new TextDecoder('utf-8', { fatal: false }).decode(xhr.response);
      }
      if (t === 'json') return null;
      if (typeof xhr.response === 'string') return xhr.response;
    } catch {
      // ignore — we just won't try to parse this one
    }
    return null;
  }

  const OrigXHR = window.XMLHttpRequest;

  function PatchedXHR(this: any) {
    const xhr = new OrigXHR();
    let interceptUrl: string | null = null;
    const origOpen = xhr.open;
    xhr.open = function (
      method: string,
      url: string | URL,
      async_?: boolean,
      username?: string | null,
      password?: string | null,
    ) {
      // PR #178: an instance can be REUSED (GET subtitles, then a license
      // POST). The previous target is forgotten on the very first line.
      interceptUrl = null;
      try {
        // PR #174: a non-GET XHR is a license handshake or a player command —
        // it is never registered, never read.
        if (String(method ?? 'GET').toUpperCase() !== 'GET') {
          return origOpen.call(this, method, url as string, async_ ?? true, username ?? null, password ?? null);
        }
        // PR #178: off the watch route nothing is registered (trailers).
        if (isNetflixNonWatchPage()) {
          return origOpen.call(this, method, url as string, async_ ?? true, username ?? null, password ?? null);
        }
        let u = typeof url === 'string' ? url : url.href;
        // Rewrite YouTube timedtext lang parameter
        if (/\/api\/timedtext\?/.test(u)) {
          const rewritten = rewriteTimedtextLang(u);
          if (rewritten !== u) {
            u = rewritten;
            url = u;
          }
        }
        // PR #178: Netflix CDN requests ARE registered so the load handler can
        // accept an explicitly textual MIME; the guard below keeps every other
        // answer there (media, text/plain, nothing) unread.
        if (!SKIP_PATHS.test(u) && (isFastMatch(u) || shouldSniff(u) || /nflxvideo\.net/i.test(u))) {
          interceptUrl = u;
        }
      } catch {
        // ignore
      }
      return origOpen.call(this, method, url as string, async_ ?? true, username ?? null, password ?? null);
    };
    xhr.addEventListener('load', () => {
      if (!interceptUrl) return;
      // PR #178: `Content-Range`/`Content-Length` are NOT CORS-safelisted. On a
      // cross-origin XHR the browser answers `Refused to get unsafe header` and
      // returns null — reading them was pure console noise and a blind guard.
      // `status` decides first, and `content-type` is the only header we ask
      // for (safelisted, always readable).
      if (xhr.status === 206) return;
      const contentType = xhr.getResponseHeader?.('content-type') ?? null;
      if (
        isBinaryMediaRangeOrMime(interceptUrl, contentType, null)
        || isNetflixCdnStream(interceptUrl, contentType)
      ) {
        return;
      }
      try {
        const body = decodeXhrBody(xhr);
        if (body) maybePostCues(interceptUrl, body);
      } catch (err) {
        // Players that use `responseType = 'arraybuffer'` (HBO Max, etc.) used
        // to throw an InvalidStateError here because we read `responseText`
        // unconditionally. `decodeXhrBody` now handles that, but keep this
        // guard so any future surprise doesn't spam the console.
        const name = (err as { name?: string })?.name;
        if (name !== 'InvalidStateError') {
          console.warn(TAG, 'XHR load handler failed', err);
        }
      }
    });
    return xhr;
  }
  PatchedXHR.prototype = OrigXHR.prototype;
  // PR #174: static inheritance AND the ready-state constants. Replacing
  // `window.XMLHttpRequest` with a bare function used to leave
  // `XMLHttpRequest.DONE === undefined`, and page code comparing against it
  // (Netflix's player does) broke in ways that were miserable to trace.
  Object.setPrototypeOf(PatchedXHR, OrigXHR);
  // defineProperty, never assignment: the real XMLHttpRequest constants are
  // inherited NON-WRITABLE data properties after the setPrototypeOf above, so
  // a plain assignment throws (strict mode) and would kill the whole script.
  for (const [index, constant] of ['UNSENT', 'OPENED', 'HEADERS_RECEIVED', 'LOADING', 'DONE'].entries()) {
    Object.defineProperty(PatchedXHR, constant, {
      value: (OrigXHR as unknown as Record<string, unknown>)[constant] ?? index,
      writable: false,
      enumerable: true,
      configurable: true,
    });
  }

  (window as any).XMLHttpRequest = PatchedXHR;

  /* ── Playback control (F6 · docs/REDESIGN-V2.md §4.5) ────────────────────
   *
   * The ISOLATED adapter cannot move Netflix's playhead without breaking the
   * stream (error M7375), so it asks this MAIN-world script to call the
   * player API instead. The command arrives over the same postMessage
   * channel as the subtitle tracks and carries the bus nonce; the answer goes
   * back with the same nonce so a page script cannot acknowledge someone
   * else's seek.
   *
   * `videoPlayer.seek()` takes MILLISECONDS on every Netflix build we have
   * seen. Routes are tried in order, first match wins:
   *   1. The documented player API — `getAllPlayerSessionIds()` +
   *      `getVideoPlayerBySessionId(id).seek(ms)`, preferring the session
   *      that reports the active video.
   *   2. `getPlayerByIndex(0)` — the pre-session fallback, unchanged.
   *   3. `getAllPlayerStates()[0]` — second pre-session fallback, unchanged.
   *   4. `seek` straight on the `videoPlayer` facade — last resort.
   * Everything is read defensively: a DOM revision that moves the API answers
   * an error instead of throwing into the page's console.
   */
  const PLAYBACK_CMD = 'kivara-lingo:playback';
  const PLAYBACK_RESULT = 'kivara-lingo:playback-result';
  const MEDIA_INFO_CMD = 'kivara-lingo:media-info';
  const MEDIA_INFO_RESULT = 'kivara-lingo:media-info-result';

  interface YoutubeVideoDetails {
    title?: string;
    videoId?: string;
    author?: string;
  }
  type YoutubeMainWindow = Window & {
    ytInitialPlayerResponse?: { videoDetails?: YoutubeVideoDetails };
    ytplayer?: { config?: { args?: { player_response?: unknown } } };
  };

  /**
   * YouTube metadata bridge. `ytInitialPlayerResponse` only exists in this
   * MAIN world, so the ISOLATED adapter asks for it here. Routes, first match
   * wins: the initial response, the live `#movie_player` response (survives
   * SPA navigation), then the legacy `ytplayer.config.args.player_response`
   * JSON string.
   */
  function youtubeVideoDetails(): YoutubeVideoDetails | null {
    const usable = (value: unknown): YoutubeVideoDetails | null => {
      const details = (value as { videoDetails?: YoutubeVideoDetails } | null)?.videoDetails;
      return details && typeof details.title === 'string' && details.title.trim() ? details : null;
    };
    const fromInitial = usable((window as YoutubeMainWindow).ytInitialPlayerResponse);
    if (fromInitial) return fromInitial;
    try {
      const movie = document.getElementById('movie_player') as
        | { getPlayerResponse?: () => unknown }
        | null;
      const fromPlayer = usable(movie?.getPlayerResponse?.());
      if (fromPlayer) return fromPlayer;
    } catch {
      // The player route moved — fall through to the legacy config.
    }
    const raw = (window as YoutubeMainWindow).ytplayer?.config?.args?.player_response;
    if (typeof raw === 'string') {
      try {
        return usable(JSON.parse(raw));
      } catch {
        return null;
      }
    }
    return null;
  }

  interface NetflixVideoPlayer {
    seek?: (ms: number) => void;
    /** Point 3: present on current builds (the native speed menu uses it). */
    setPlaybackRate?: (rate: number) => void;
    /**
     * Output volume / mute on the PLAYER. Netflix keeps these across episode
     * and audio-track switches, so they must be set here rather than on the
     * `<video>` the player replaces.
     */
    setVolume?: (volume: number) => void;
    setMuted?: (muted: boolean) => void;
    /** Documented on current builds; used to pick the active session. */
    isPlaying?: () => boolean;
    /** Point 5: the id of the video this session is playing. */
    getCurrentVideoId?: () => string | undefined;
    /**
     * PR #179: current builds expose the session's video id as `getMovieId`
     * (the legacy `getCurrentVideoId` is gone). Used to resolve the episode
     * catalog when the /watch URL cannot be parsed.
     */
    getMovieId?: () => string | number | undefined;
    /** Subtitle track control — the app picks the learning language itself. */
    getTimedTextTrackList?: () => Array<{
      trackId?: string;
      bcp47?: string;
      displayName?: string;
      trackType?: string;
      rawTrackType?: string;
      isNoneTrack?: boolean;
      isForcedNarrative?: boolean;
      isImageBased?: boolean;
    }>;
    getTimedTextTrack?: () => { trackId?: string; bcp47?: string } | undefined;
    setTimedTextTrack?: (trackId: string) => void;
    setTimedTextVisible?: (visible: boolean) => void;
    getTimedTextVisibility?: () => boolean;
    /** Audio track control (PR #172): list, read and switch. */
    getAudioTrackList?: () => Array<Record<string, unknown>>;
    getAudioTrack?: () => Record<string, unknown> | undefined;
    setAudioTrack?: (track: unknown) => void;
  }
  interface NetflixVideoPlayerApi {
    getPlayerByIndex?: (index: number) => NetflixVideoPlayer | undefined;
    getAllPlayerStates?: () => NetflixVideoPlayer[];
    getAllPlayerSessionIds?: () => string[];
    getVideoPlayerBySessionId?: (id: string) => NetflixVideoPlayer | undefined;
    getPlayingSessionId?: () => string | undefined;
    seek?: (ms: number) => void;
  }
  interface NetflixPlayerApp {
    getAPI?: () => {
      videoPlayer?: NetflixVideoPlayerApi;
    };
  }
  type NetflixWindow = Window & {
    netflix?: { appContext?: { state?: { playerApp?: NetflixPlayerApp } } };
  };

  function videoPlayerApi(): NetflixVideoPlayerApi | null {
    try {
      return (
        (window as NetflixWindow).netflix?.appContext?.state?.playerApp?.getAPI?.()?.videoPlayer ??
        null
      );
    } catch {
      // API moved or not ready yet — the caller gets a legible refusal.
      return null;
    }
  }

  /**
   * Route 1 — the documented Netflix player API. Enumerates
   * `getAllPlayerSessionIds()` and resolves the player that owns the active
   * video. Netflix keeps several sessions alive across episode / profile
   * switches, so the id is picked in preference order: the one the API itself
   * reports as playing (`getPlayingSessionId`), then one whose player reports
   * `isPlaying()`, then the first id with a usable player. Returns `null`
   * when the route yields nothing — the caller falls back to the older
   * routes, unchanged.
   */
  function netflixSessionPlayer(): NetflixVideoPlayer | null {
    const videoPlayer = videoPlayerApi();
    if (!videoPlayer) return null;
    const getSessionIds = videoPlayer.getAllPlayerSessionIds;
    const getPlayerBySessionId = videoPlayer.getVideoPlayerBySessionId;
    if (typeof getSessionIds !== 'function' || typeof getPlayerBySessionId !== 'function') {
      return null;
    }
    let sessionIds: string[];
    try {
      sessionIds = getSessionIds.call(videoPlayer) ?? [];
    } catch {
      return null;
    }
    if (!Array.isArray(sessionIds) || sessionIds.length === 0) return null;
    const resolvePlayer = (id: string): NetflixVideoPlayer | null => {
      try {
        const player = getPlayerBySessionId.call(videoPlayer, id);
        return player && typeof player.seek === 'function' ? player : null;
      } catch {
        return null;
      }
    };
    let reportedPlayingId: string | undefined;
    try {
      if (typeof videoPlayer.getPlayingSessionId === 'function') {
        reportedPlayingId = videoPlayer.getPlayingSessionId();
      }
    } catch {
      reportedPlayingId = undefined;
    }
    if (typeof reportedPlayingId === 'string') {
      const player = resolvePlayer(reportedPlayingId);
      if (player) return player;
    }
    for (const id of sessionIds) {
      const player = resolvePlayer(id);
      try {
        if (player && typeof player.isPlaying === 'function' && player.isPlaying()) return player;
      } catch {
        // A player that throws on `isPlaying` is skipped, not fatal.
      }
    }
    for (const id of sessionIds) {
      const player = resolvePlayer(id);
      if (player) return player;
    }
    return null;
  }

  /** Routes 2-4 — the pre-session fallbacks, in the order they always ran. */
  function netflixPlayer(): NetflixVideoPlayer | null {
    try {
      const videoPlayer = videoPlayerApi();
      if (!videoPlayer) return null;
      const byIndex = videoPlayer.getPlayerByIndex?.(0);
      if (byIndex) return byIndex;
      const states = videoPlayer.getAllPlayerStates?.();
      if (states && states.length > 0) return states[0];
      // Some builds expose `seek` straight on the videoPlayer facade.
      if (typeof videoPlayer.seek === 'function') {
        return { seek: (ms: number) => videoPlayer.seek?.(ms) };
      }
    } catch {
      // API moved or not ready yet — the caller gets a legible refusal.
    }
    return null;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data as
      | { source?: unknown; id?: unknown; cmd?: unknown; timeMs?: unknown; rate?: unknown; action?: unknown; lang?: unknown; trackId?: unknown; nonce?: unknown; volume?: unknown; muted?: unknown }
      | null;
    if (!data || typeof data !== 'object') return;

    // Metadata query — answered straight from the player response this world
    // owns. No `id`: the ISOLATED side only caches the latest title per video.
    if (data.source === MEDIA_INFO_CMD) {
      if (data.nonce !== currentNonce()) return;
      try {
        window.postMessage(
          {
            source: MEDIA_INFO_RESULT,
            details: youtubeVideoDetails(),
            nonce: currentNonce(),
          },
          '*',
        );
      } catch {
        /* page is going away */
      }
      return;
    }

    if (data.source !== PLAYBACK_CMD) return;
    if (data.nonce !== currentNonce()) return;
    if (typeof data.id !== 'string') return;
    const reply = (ok: boolean, error?: string, payload?: unknown) => {
      try {
        window.postMessage(
          { source: PLAYBACK_RESULT, id: data.id, ok, error, data: payload, nonce: currentNonce() },
          '*',
        );
      } catch {
        /* page is going away */
      }
    };
    // Subtitle track: list them, or select the one for a language. The user
    // configures what they are learning; Kivara does the switching.
    if (data.cmd === 'subtitles') {
      const session = netflixSessionPlayer();
      if (!session || typeof session.getTimedTextTrackList !== 'function') {
        reply(false, 'no subtitle API');
        return;
      }
      let tracks: ReturnType<NonNullable<typeof session.getTimedTextTrackList>> = [];
      try {
        tracks = session.getTimedTextTrackList() ?? [];
      } catch {
        reply(false, 'subtitle API threw');
        return;
      }
      if (data.action === 'list') {
        let current: unknown = undefined;
        try { current = session.getTimedTextTrack?.(); } catch { /* none */ }
        reply(true, undefined, { tracks, current });
        return;
      }
      // PR #172: the user picked a track BY HAND in our own menu — the id they
      // chose, or `null` for "Desactivados". This is NOT the language path
      // below: that one is the app choosing for the user, and it keeps handing
      // `setTimedTextTrack` the id STRING.
      // PR #176: the loader's async import can resolve AFTER the page
      // JSON.parsed its manifest, so the hook never saw it. The session still
      // holds the track list: republish it as a manifest flow (the bus then
      // fetches the native track exactly like a hook parse would).
      if (data.action === 'syncManifest') {
        type SessionTrack = Record<string, unknown> & { bcp47?: string };
        // PR #178: the session's tracks feed the same allowlist the CDN
        // requests are matched against.
        rememberNetflixSubtitleUrls(
          (tracks as Array<{ ttDownloadUrl?: string }>).map((track) => track?.ttDownloadUrl),
        );
        /**
         * Y la pista que el playgraph está tirando, por si el manifiesto no
         * llegó. Medido el 2026-12-14: el descriptor público trae las pistas sin
         * URL (11 claves, ninguna URL) y el playgraph trae TRES firmadas; pero
         * además, con su tapa pintando texto, la red muestra CERO peticiones a
         * esas URLs: el reproductor no pide el TTML por la página, así que
         * capturar su respuesta no puede funcionar. La URL sí responde (200
         * `text/xml`, 215 KB de IMSC 1.1), así que la descargamos NOSOTROS y la
         * publicamos como pista fuente — lo mismo que habría publicado la
         * captura, sin depender de cómo la entregue Netflix.
         */
        const graphTrack = readPlaygraphTimedTextTrack(session);
        rememberNetflixSubtitleUrls(extractTrackUrls(graphTrack));
        if (!isNetflixNonWatchPage()) {
          void (async () => {
            /**
             * La URL firmada NO está en el primer instante: el playgraph la
             * hidrata cuando el reproductor empieza a tirar de la pista (medido:
             * `hydrated: true` y `urls` con tres CDNs). Se sondea un rato
             * acotado en vez de rendirse en el primer intento.
             */
            let graphUrl: string | null = null;
            let graphLang: string | null = null;
            for (let intento = 0; intento < 12 && !graphUrl; intento += 1) {
              const pista = readPlaygraphTimedTextTrack(session);
              const candidata = extractTrackUrl(pista);
              if (candidata) {
                graphUrl = candidata;
                graphLang = typeof pista?.bcp47 === 'string' ? pista.bcp47 : null;
                break;
              }
              await new Promise((resolve) => window.setTimeout(resolve, 500));
            }
            if (!graphUrl || !graphLang) return;
            try {
              // ORIG fetch, sin credenciales: el comodín CORS se rechaza con
              // ellas y el TTML no va con galletas (misma regla que el flujo
              // del manifiesto). `.call(window)` mantiene el receptor WebIDL.
              const res = await origFetch.call(window, graphUrl);
              if (!res.ok) return;
              const body = await res.text();
              const cues = parseAny(graphUrl, body);
              if (!cues.length) return;
              window.postMessage(
                {
                  source: EVENT,
                  url: graphUrl,
                  // Manda el bcp47 de la PISTA que hemos leído: la app busca su
                  // fuente por el idioma que pidió, y el `xml:lang` del
                  // documento es de Netflix (puede venir sin declarar).
                  language: graphLang || detectTrackLanguage(graphUrl, body),
                  cues,
                  nonce: currentNonce(),
                },
                '*',
              );
            } catch {
              /* sin fuente descargada: el bus se queda con lo que tenga */
            }
          })();
        }
        const sessionTracks = (tracks as unknown as SessionTrack[])
          // The none track (bcp47 '') travels too: the real manifest flow
          // carries it, and `pickNetflixManifestTrack` skips it by name.
          .filter((track) => track && typeof track === 'object' && typeof track.bcp47 === 'string')
          .map((track) => ({ ...track, ttDownloadUrl: extractTrackUrl(track) ?? undefined }));
        reply(true, undefined, { published: sessionTracks.length });
        void (async () => {
          let nativeBody: string | null = null;
          let nativeUrl: string | null = null;
          const targetLang = (document.documentElement.getAttribute('data-kivara-target-lang') || 'es')
            .toLowerCase()
            .split(/[-_]/)[0];
          const picked = pickNetflixManifestTrack(sessionTracks as never, targetLang);
          if (picked?.ttDownloadUrl) {
            try {
              // ORIG fetch, never patchedFetch: no ghost primary track.
              // `.call(window)` keeps the receiver WebIDL expects.
              const res = await origFetch.call(window, picked.ttDownloadUrl);
              if (res.ok) {
                nativeBody = await res.text();
                nativeUrl = picked.ttDownloadUrl;
              }
            } catch {
              nativeBody = null; // the bus keeps its machine-translation fallback
            }
          }
          withNonce(() =>
            window.postMessage(
              { source: NETFLIX_MANIFEST_EVENT, tracks: sessionTracks, nativeBody, nativeUrl, nonce: currentNonce() },
              '*',
            ),
          );
        })();
        return;
      }
      /**
       * Hydrate the NATIVE-language track so the second caption line can be the
       * platform's OWN subtitle instead of a machine translation.
       *
       * Netflix signs the TTML URL of the SELECTED track only
       * (`…tracks.timedTextTrack.urls`), and the manifest we can intercept
       * ships no URL per track — measured on a live page: four `es` tracks,
       * `ttDownloadUrl: ""` on every one of them. So we ask the player for it:
       * select the target-language track for a moment, read the signed URL the
       * session hydrates, fetch the TTML (MAIN-world ORIG fetch, the same rule
       * the manifest flow follows) and put the user's track back. The body goes
       * to the bus as the AUXILIARY native line, never as a source caption.
       *
       * The switch is invisible: Kivara hides the platform's own caption layer,
       * and it is asked for while the video is PAUSED (Netflix paints no
       * caption of its own while paused either).
       */
      if (data.action === 'hydrateNative') {
        const wanted = String(data.lang ?? '').toLowerCase().split(/[-_]/)[0];
        type HydrationTrack = {
          trackId?: string;
          bcp47?: string;
          displayName?: string;
          isNoneTrack?: boolean;
          isForcedNarrative?: boolean;
          isImageBased?: boolean;
          rawTrackType?: string;
          urls?: unknown;
        };
        const list = tracks as unknown as HydrationTrack[];
        const candidate = list
          .filter((track) => track
            && (track.bcp47 ?? '').split(/[-_]/)[0].toLowerCase() === wanted
            && !track.isNoneTrack
            && !track.isForcedNarrative
            && !track.isImageBased)
          // Plain SUBTITLES first: a CLOSEDCAPTIONS track carries sound
          // descriptions (`[door slams]`) a translation should not show.
          .sort((a, b) => (a.rawTrackType === 'SUBTITLES' ? 0 : 1) - (b.rawTrackType === 'SUBTITLES' ? 0 : 1))[0];
        if (!candidate?.trackId) {
          reply(false, 'no native track for that language');
          return;
        }
        /**
         * The track the PLAYBACK SESSION is actually pulling.
         *
         * Measured on a live page: `session.getTimedTextTrack()` answers the
         * player's PUBLIC descriptor (`trackId`, `bcp47`, `displayName`, …) and
         * NEVER carries the signed URL; the URL lives in the playgraph's own
         * track object (`…playback.tracks.timedTextTrack.urls`, three entries
         * for the selected language). Reading the public one is why the first
         * version of this action always came back empty-handed.
         */
        const readPlaygraphTrack = (): HydrationTrack | null => {
          return readPlaygraphTimedTextTrack(session) as HydrationTrack | null;
        };
        const readSelected = (): HydrationTrack | null => {
          const graph = readPlaygraphTrack();
          if (graph?.trackId) return graph;
          try {
            return (session.getTimedTextTrack?.() ?? null) as HydrationTrack | null;
          } catch {
            return null;
          }
        };
        const previous = readSelected();
        if ((previous?.bcp47 ?? '').split(/[-_]/)[0].toLowerCase() === wanted) {
          // The player is already ON the native track. If its signed URL is
          // hydrated there is nothing to switch: read it as it is.
          const hydrated = extractTrackUrl(previous);
          if (!hydrated) {
            reply(true, undefined, { already: true, url: false });
            return;
          }
        }
        const select = (track: HydrationTrack): void => {
          // Object first, id second: builds differ on which one they accept.
          try { session.setTimedTextTrack?.(track as unknown as string); } catch { /* try the id */ }
          if (readSelected()?.trackId !== track.trackId && track.trackId) {
            try { session.setTimedTextTrack?.(track.trackId as string); } catch { /* give up */ }
          }
        };
        // The handler itself is synchronous (the bus answers over postMessage),
        // so the hydration runs as its own task and replies when it is done.
        void (async () => {
        if ((previous?.bcp47 ?? '').split(/[-_]/)[0].toLowerCase() !== wanted) select(candidate);
        // The signed URL lands with the hydration (a few hundred ms) — but only
        // while the player is actually pulling that track, so the caller asks
        // during playback. A throw while reading must NOT strand the loop: the
        // restore below is what puts the user's own track back, and it has to
        // run whatever happened here.
        const readHydratedUrl = (): string | null => {
          const selected = readSelected();
          return selected && selected.trackId === candidate.trackId
            ? extractTrackUrl(selected)
            : null;
        };
        let url: string | null = null;
        try {
          for (let tries = 0; tries < 50 && !url; tries += 1) {
            url = readHydratedUrl();
            if (!url) await new Promise((resolve) => window.setTimeout(resolve, 100));
          }
        } catch {
          url = null;
        }
        let body: string | null = null;
        if (url) {
          hydratingUrl = url;
          try {
            const res = await origFetch.call(window, url);
            if (res.ok) body = await res.text();
          } catch {
            body = null; // the bus keeps its machine-translation fallback
          }
        }
        // Put the user's own track back — but only while OURS is still the
        // selected one, so a manual change during the window is never undone.
        // The source-language track is the fallback when the previous selection
        // could not be read: leaving the user on the native track would change
        // the line they are studying.
        const restoreTo = previous
          ?? list.find((track) => (track.bcp47 ?? '').split(/[-_]/)[0].toLowerCase() === 'en')
          ?? null;
        if (restoreTo?.trackId) {
          // The player debounces rapid switches: the object form can be accepted
          // and applied a moment LATER, so each attempt is verified against the
          // session's own track and retried (object, then id) before giving up.
          for (let attempt = 0; attempt < 3; attempt += 1) {
            if (readSelected()?.trackId !== candidate.trackId) break;
            try { session.setTimedTextTrack?.(restoreTo as unknown as string); } catch { /* try the id */ }
            await new Promise((resolve) => window.setTimeout(resolve, 250));
            if (readSelected()?.trackId !== candidate.trackId) break;
            try { session.setTimedTextTrack?.(restoreTo.trackId as string); } catch { /* next round */ }
            await new Promise((resolve) => window.setTimeout(resolve, 250));
          }
        }
        hydratingUrl = null;
        if (body) {
          // Auxiliary publication: `handleNetflixManifest` stores it with
          // `background: true`, so it answers the dual caption through
          // `getAltCueAt` and never becomes the source line.
          const published = [{
            bcp47: candidate.bcp47,
            isNoneTrack: false,
            isForcedNarrative: false,
            isImageBased: false,
            ttDownloadUrl: url ?? undefined,
          }];
          withNonce(() =>
            window.postMessage(
              {
                source: NETFLIX_MANIFEST_EVENT,
                tracks: published,
                nativeBody: body,
                nativeUrl: url,
                nonce: currentNonce(),
              },
              '*',
            ),
          );
        }
        reply(true, undefined, { url: !!url, bytes: body?.length ?? 0, restored: previous?.trackId ?? null });
        })().catch((err) => {
          // The task ALWAYS answers: a caller waiting on a promise that never
          // settles would leave the player on the native track for good.
          hydratingUrl = null;
          reply(false, err instanceof Error ? err.message : String(err));
        });
        return;
      }
      if (data.action === 'selectTrack') {
        type TrackLike = { trackId?: string; bcp47?: string; isNoneTrack?: boolean };
        const list = tracks as unknown as TrackLike[];
        if (data.trackId === null) {
          const noneTrack = list.find((track) => track.isNoneTrack);
          if (noneTrack) {
            // Object first, id second, exactly like a real selection: builds
            // differ on which one they accept.
            try { session.setTimedTextTrack?.(noneTrack as unknown as string); } catch { /* try the id */ }
            try {
              if (session.getTimedTextTrack?.()?.trackId !== noneTrack.trackId) session.setTimedTextTrack?.(noneTrack.trackId as string);
            } catch { /* both refused: visibility below is the honest answer */ }
          }
          try { session.setTimedTextVisible?.(false); } catch { /* best effort */ }
          reply(true, undefined, { trackId: noneTrack?.trackId ?? null, off: true, applied: true });
          return;
        }
        if (typeof data.trackId === 'string') {
          const target = list.find((track) => track.trackId === data.trackId);
          if (!target) {
            reply(false, 'track not found');
            return;
          }
          try { session.setTimedTextTrack?.(target as unknown as string); } catch { /* try the id */ }
          let afterObject = false;
          try { afterObject = session.getTimedTextTrack?.()?.trackId === target.trackId; } catch { /* unreadable */ }
          if (!afterObject) {
            try { session.setTimedTextTrack?.(target.trackId as string); } catch { /* give up, report below */ }
          }
          try { session.setTimedTextVisible?.(true); } catch { /* best effort */ }
          let applied = false;
          try { applied = session.getTimedTextTrack?.()?.trackId === target.trackId; } catch { /* unreadable */ }
          reply(true, undefined, { trackId: target.trackId, bcp47: target.bcp47, applied });
          return;
        }
        reply(false, 'no track id');
        return;
      }
      const picked = pickTimedTextTrack(tracks, String(data.lang ?? ''));
      if (!picked?.trackId) {
        reply(false, 'no track for that language');
        return;
      }
      /**
       * The ID string FIRST (PR #172: it is what the language path hands over,
       * and what the fixtures record), and the track OBJECT as the fallback
       * when the player ignored it. Measured on a live page (2026-12-13): this
       * build REFUSES the bare id — `setTimedTextTrack('T:2:0;1;es;…')` leaves
       * the selection untouched — so an id-only call made every automatic
       * switch look like a refusal («No pude cambiarlos a English») while a
       * manual pick, which tries the object, worked. Each attempt is verified
       * against the session's own selection before the next one is tried.
       */
      const pickedTrack = (tracks as unknown as Array<{ trackId?: string }>)
        .find((track) => track?.trackId === picked.trackId);
      let applied = false;
      try {
        session.setTimedTextTrack?.(picked.trackId);
        applied = session.getTimedTextTrack?.()?.trackId === picked.trackId;
      } catch {
        applied = false;
      }
      if (!applied && pickedTrack) {
        try {
          session.setTimedTextTrack?.(pickedTrack as unknown as string);
          applied = session.getTimedTextTrack?.()?.trackId === picked.trackId;
        } catch {
          reply(false, 'setTimedTextTrack threw');
          return;
        }
      }
      try {
        if (session.getTimedTextVisibility?.() === false) session.setTimedTextVisible?.(true);
      } catch { /* visibility is best effort */ }
      reply(true, undefined, { trackId: picked.trackId, bcp47: picked.bcp47, applied });
      return;
    }

    // PR #172: audio tracks. Same reasoning as subtitles: the session player
    // knows them, the <video> element does not.
    if (data.cmd === 'audio') {
      const session = netflixSessionPlayer();
      if (!session || typeof session.getAudioTrackList !== 'function') {
        reply(false, 'no audio API');
        return;
      }
      let tracks: Array<Record<string, unknown>> = [];
      try {
        tracks = session.getAudioTrackList() ?? [];
      } catch {
        reply(false, 'audio API threw');
        return;
      }
      const normalize = (track: Record<string, unknown> | undefined) => (track ? {
        trackId: typeof track.trackId === 'string' ? track.trackId : String(track.trackId ?? ''),
        bcp47: typeof track.bcp47 === 'string' ? track.bcp47 : undefined,
        displayName: typeof track.displayName === 'string' ? track.displayName : undefined,
        trackType: typeof track.trackType === 'string' ? track.trackType : undefined,
        rawTrackType: typeof track.rawTrackType === 'string' ? track.rawTrackType : undefined,
        isNative: track.isNative === true,
        channels: typeof track.channels === 'string' ? track.channels : undefined,
      } : null);
      if (data.action === 'list') {
        let current: Record<string, unknown> | undefined;
        try { current = session.getAudioTrack?.(); } catch { /* none */ }
        reply(true, undefined, {
          tracks: tracks.map((track) => normalize(track)).filter(Boolean),
          current: normalize(current),
        });
        return;
      }
      // `select`: the object first (modern Cadmium), the id second.
      const target = tracks.find((track) => track.trackId === data.trackId);
      if (!target) {
        reply(false, 'track not found');
        return;
      }
      try { session.setAudioTrack?.(target); } catch { /* try the id */ }
      let applied = false;
      try { applied = session.getAudioTrack?.()?.trackId === target.trackId; } catch { /* unreadable */ }
      if (!applied) {
        try { session.setAudioTrack?.(target.trackId); } catch { /* give up, report below */ }
        try { applied = session.getAudioTrack?.()?.trackId === target.trackId; } catch { /* unreadable */ }
      }
      reply(true, undefined, { trackId: target.trackId, bcp47: target.bcp47 ?? target.language, applied });
      return;
    }

    // PR #172: the season/episode catalog of the current video, read from the
    // page's Falcor graph. The extractor is pure and bounded: it answers `null`
    // for a film or an unknown shape, and the menu falls back to Netflix's own.
    if (data.cmd === 'episodes') {
      let currentVideoId: string | undefined;
      try {
        const session = netflixSessionPlayer();
        if (typeof session?.getCurrentVideoId === 'function') currentVideoId = session.getCurrentVideoId();
        // PR #179: current builds renamed the accessor; `getMovieId` answers
        // the same numeric id.
        if (!currentVideoId && typeof session?.getMovieId === 'function') {
          const id = session.getMovieId();
          if (id !== undefined && id !== null) currentVideoId = String(id);
        }
      } catch { /* no player API on this page */ }
      if (!currentVideoId && typeof window !== 'undefined') {
        currentVideoId = /\/watch\/(\d+)/.exec(window.location.pathname)?.[1];
      }
      reply(true, undefined, { catalog: extractNetflixEpisodesCatalog(window, currentVideoId) });
      return;
    }

    // R4B.7: a clean in-app episode change without destroying the document.
    // Netflix keeps an SPA router / history; a full `location.assign` is a
    // cold load that triggers `.watch-video--autoplay-blocked` and Cadmium's
    // single `safeVideoElementPause`. We try only defensive, guarded routes
    // on the page's own objects and refuse anything unknown — the isolated
    // side then falls back to `window.location.assign`.
    if (data.cmd === 'navigateEpisode') {
      const id = (data as { episodeId?: unknown }).episodeId;
      const url = typeof id === 'string' && /^\d+$/.test(id)
        ? `https://www.netflix.com/watch/${id}`
        : null;
      if (!url) {
        reply(false, 'invalid episode id');
        return;
      }
      try {
        const win = window as Window & {
          netflix?: {
            appContext?: {
              state?: {
                playerApp?: {
                  getAPI?: () => {
                    player?: { load?: (videoId: number) => void; play?: (videoId: number) => void };
                    videoPlayer?: { load?: (videoId: number) => void };
                  };
                };
              };
            };
          };
        };
        const api = win.netflix?.appContext?.state?.playerApp?.getAPI?.();
        const numericId = Number(id);
        if (typeof api?.player?.load === 'function') {
          api.player.load(numericId);
          reply(true, undefined, { via: 'player.load' });
          return;
        }
        if (typeof api?.player?.play === 'function') {
          api.player.play(numericId);
          reply(true, undefined, { via: 'player.play' });
          return;
        }
        if (typeof api?.videoPlayer?.load === 'function') {
          api.videoPlayer.load(numericId);
          reply(true, undefined, { via: 'videoPlayer.load' });
          return;
        }
      } catch {
        /* fall through to the guarded SPA history route */
      }
      try {
        // Netflix's own SPA router listens to popstate; pushState keeps the
        // document (and its video element) alive, unlike location.assign.
        window.history.pushState({ kivaraEpisode: id }, '', url);
        window.dispatchEvent(new PopStateEvent('popstate', { state: { kivaraEpisode: id } }));
        reply(true, undefined, { via: 'history' });
        return;
      } catch {
        /* fall through to the full-navigation fallback */
      }
      reply(false, 'no SPA episode route');
      return;
    }

    // Point 5: the player's own metadata for the CURRENT video. The page's
    // DOM is full of interface strings ("Así aprenderás"); the session id and
    // the document title are the only title facts that belong to the video.
    if (data.cmd === 'media') {
      let videoId: string | undefined;
      try {
        const session = netflixSessionPlayer();
        videoId = typeof session?.getCurrentVideoId === 'function' ? session.getCurrentVideoId() : undefined;
      } catch { /* no player API on this page */ }
      reply(true, undefined, {
        videoId: videoId ?? undefined,
        title: typeof document === 'undefined' ? '' : document.title,
      });
      return;
    }

    // Point 3: the rate goes through the platform's own API so the native
    // speed menu stays in sync. YouTube first (the documented player object),
    // then Netflix's session player, then the facade. A build that renames
    // the API answers an error and the ISOLATED side falls back to the
    // element — no fight, no guesswork.
    if (data.cmd === 'rate') {
      const rate = Number(data.rate);
      if (!Number.isFinite(rate) || rate < 0.25 || rate > 4) {
        reply(false, 'rate out of range');
        return;
      }
      try {
        const yt = (window as unknown as { movie_player?: { setPlaybackRate?: (r: number) => void } })
          .movie_player;
        if (typeof yt?.setPlaybackRate === 'function') {
          yt.setPlaybackRate(rate);
          reply(true);
          return;
        }
      } catch {
        /* fall through to Netflix */
      }
      try {
        const session = netflixSessionPlayer();
        if (typeof session?.setPlaybackRate === 'function') {
          session.setPlaybackRate(rate);
          reply(true);
          return;
        }
      } catch {
        /* fall through to the facade */
      }
      try {
        const player = netflixPlayer();
        if (typeof player?.setPlaybackRate === 'function') {
          player.setPlaybackRate(rate);
          reply(true);
          return;
        }
      } catch {
        /* fall through to the error reply */
      }
      reply(false, 'no rate API available');
      return;
    }
    // Volume / mute on the Cadmium session player. The element the adapter
    // also writes is replaced on every episode / audio-track switch; the
    // player keeps the level, which is why this route exists. A build without
    // the method answers an error and the ISOLATED side writes the element.
    if (data.cmd === 'volume') {
      const volume = Number((data as { volume?: unknown }).volume);
      if (!Number.isFinite(volume) || volume < 0 || volume > 1) {
        reply(false, 'volume out of range');
        return;
      }
      try {
        const session = netflixSessionPlayer();
        if (typeof session?.setVolume === 'function') {
          session.setVolume(volume);
          reply(true);
          return;
        }
      } catch {
        /* fall through to the error reply */
      }
      reply(false, 'no volume API available');
      return;
    }
    if (data.cmd === 'mute') {
      const muted = (data as { muted?: unknown }).muted;
      if (typeof muted !== 'boolean') {
        reply(false, 'muted must be a boolean');
        return;
      }
      try {
        const session = netflixSessionPlayer();
        if (typeof session?.setMuted === 'function') {
          session.setMuted(muted);
          reply(true);
          return;
        }
      } catch {
        /* fall through to the error reply */
      }
      reply(false, 'no mute API available');
      return;
    }
    if (data.cmd !== 'seek' || typeof data.timeMs !== 'number') {
      reply(false, 'unsupported command');
      return;
    }
    const timeMs = Math.max(0, data.timeMs);
    // Route 1 first: the documented session-id API. Any throw in that path —
    // resolution or the seek itself — falls through to the backup routes,
    // which run exactly as they did before this route existed.
    try {
      const sessionPlayer = netflixSessionPlayer();
      if (sessionPlayer?.seek) {
        sessionPlayer.seek(timeMs);
        reply(true);
        return;
      }
    } catch {
      // The documented API half-works — let the fallbacks decide.
    }
    const player = netflixPlayer();
    if (!player?.seek) {
      reply(false, 'player API unavailable');
      return;
    }
    try {
      player.seek(timeMs);
      reply(true);
    } catch (err) {
      reply(false, err instanceof Error ? err.message : String(err));
    }
  });

  devLog(TAG, 'fetch / XHR interception installed');

  // Netflix's manifest arrives DECRYPTED only inside JSON.parse (the MSL
  // envelope on the wire is opaque). The hook posts the parsed timedtexttracks
  // to the ISOLATED bus, which parses the NATIVE-language track — the same
  // manifest flow the MPD path already runs for HBO Max / Disney+. The
  // native track's TTML is fetched HERE, in the MAIN world: the bus's own
  // fetch is not reliably routed (the isolated world's requests can hang on
  // an unmatched route), while the page's fetch is. The hook fires with the
  // nonce waiters' mechanics so a parse before the bus is ready is queued.
  const manifestUnhook = maybeInstallNetflixManifestHook(window, (tracks) => {
    void (async () => {
      // PR #178: every text track's download URL is remembered — that is the
      // allowlist the CDN's `?o=` requests are matched against, so the active
      // track is recognised by EXACT equality.
      rememberNetflixSubtitleUrls(tracks.map((track) => track.ttDownloadUrl));
      // A /browse preview: nothing else happens (no download, no publish).
      if (isNetflixNonWatchPage()) return;
      let nativeBody: string | null = null;
      let nativeUrl: string | null = null;
      const targetLang = (document.documentElement.getAttribute('data-kivara-target-lang') || 'es')
        .toLowerCase()
        .split(/[-_]/)[0];
      const picked = pickNetflixManifestTrack(tracks, targetLang);
      if (picked?.ttDownloadUrl) {
        try {
          // No credentials: the CORS wildcard is refused with them, and the
          // TTML download is not cookie-gated. PR #176: ORIG fetch — running
          // this auxiliary download through patchedFetch republished the
          // native track as a GHOST PRIMARY (no `background: true`), and the
          // dual caption's source line switched languages.
          const res = await origFetch.call(window, picked.ttDownloadUrl);
          if (res.ok) {
            nativeBody = await res.text();
            nativeUrl = picked.ttDownloadUrl;
          }
        } catch {
          nativeBody = null; // the bus keeps its machine-translation fallback
        }
      }
      // `nativeUrl` travels with the body: the bus only reuses the download
      // for the URL it actually came from, and self-fetches otherwise.
      withNonce(() =>
        window.postMessage(
          { source: NETFLIX_MANIFEST_EVENT, tracks, nativeBody, nativeUrl, nonce: currentNonce() },
          '*',
        ),
      );
    })();
  });
  devLog(TAG, 'Netflix manifest hook guard evaluated');
  void manifestUnhook; // the interceptor lives for the page's whole life

  // ── El subtítulo que SUBE el usuario ─────────────────────────────────────
  /**
   * Medido en mapple.fun: su «Subir subtítulo» monta un panel con un
   * `input[type=file]` para `.srt` (máx. 1 MB). Ese archivo lo eligió el usuario
   * para ESTE vídeo, así que es mejor fuente que cualquier addon: se lee aquí
   * —el `input` vive en este mundo— y se manda al bus, que lo publica para que
   * el adaptador lo use como su línea principal. Sus subtítulos propios siguen
   * apagándose mientras los nuestros están puestos, así que no se duplica nada.
   *
   * Sólo se leen archivos que PARECEN subtítulos (extensión conocida o tipo
   * `text/*`) y de tamaño razonable: ninguna otra subida de la página se toca.
   */
  const CAPTURED_SUBTITLE_EVENT = 'kivara-lingo:captured-subtitle';
  const CAPTURED_MAX_BYTES = 1_500_000;
  const SUBTITLE_FILE_RE = /\.(srt|vtt|ass|ssa|ttml|dfxp|xml|json|txt)$/i;
  const looksLikeSubtitleFile = (file: File): boolean =>
    SUBTITLE_FILE_RE.test(file.name) || /^text\//i.test(file.type) || file.type === '';
  const publishCapturedSubtitle = (file: File | null | undefined): void => {
    if (!file || !looksLikeSubtitleFile(file) || file.size > CAPTURED_MAX_BYTES) return;
    void file
      .text()
      .then((text) => {
        if (!text.trim()) return;
        withNonce(() =>
          window.postMessage(
            { source: CAPTURED_SUBTITLE_EVENT, name: file.name, text, nonce: currentNonce() },
            '*',
          ),
        );
      })
      .catch(() => {
        /* un archivo ilegible no rompe nada */
      });
  };
  document.addEventListener(
    'change',
    (event) => {
      const target = event.target;
      if (target instanceof HTMLInputElement && target.type === 'file') {
        publishCapturedSubtitle(target.files?.[0]);
      }
    },
    true,
  );
  // Y la vía nueva del navegador (File System Access), por si el sitio la usa.
  type FilePicker = (options?: unknown) => Promise<Array<{ getFile: () => Promise<File> }>>;
  const pickerHost = window as unknown as { showOpenFilePicker?: FilePicker };
  const origShowOpenFilePicker = pickerHost.showOpenFilePicker;
  if (typeof origShowOpenFilePicker === 'function') {
    pickerHost.showOpenFilePicker = async (options?: unknown) => {
      const handles = await origShowOpenFilePicker(options);
      publishCapturedSubtitle(await handles?.[0]?.getFile());
      return handles;
    };
  }
})();
