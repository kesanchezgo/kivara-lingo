/**
 * ISOLATED-world side of the MAIN-world subtitle interceptor.
 *
 * Listens for `window.postMessage` events that the MAIN-world script posts,
 * collects them into language-keyed tracks and exposes a tiny API the
 * platform adapters use to drive `onCueChange`.
 *
 * Multiple language tracks may arrive in any order (the player loads them
 * in parallel as the user picks an audio/subtitle pair). We keep:
 *   - `lastTrack`     — the most recently seen track of any language. Used
 *                       by the adapter as the "primary" caption source so
 *                       legacy behaviour is preserved.
 *   - `tracksByLang`  — every track we've seen, keyed by primary subtag
 *                       (`es`, `en`, ...). Used by Tier B to pull the
 *                       native-language dual caption.
 *
 * **YouTube auto-translate**: when we see a YouTube `/api/timedtext` URL
 * with the source language but no `tlang`, we kick off a parallel fetch
 * with `tlang=<user's native language>` to populate the bus with the
 * translated track. YouTube serves it as a regular VTT/JSON3 over HTTPS,
 * so the user can seek anywhere in the video and the bilingual line is
 * already loaded — exactly the same UX YouTube's own "auto-translate"
 * setting offers, but driven by our extension settings.
 */
import { publishCapturedSubtitle } from './captured-subtitle';
import { parseAny, detectTrackLanguage, type RawCue } from './parsers';
import {
  NETFLIX_MANIFEST_EVENT,
  type NetflixManifestTrack,
} from './netflix-manifest-hook';
import {
  parseDashSubtitleTracks,
  parseDashAudioTracks,
  downloadDashSubtitleTrack,
  pickBestTrack,
  fetchTrackTextHttpsBounded,
  isHttpsUrl,
  MAX_TRACK_TEXT_BYTES,
} from './dash-subtitle-loader';

/** Logged when a subtitle-track listener throws. */
const TRACK_THREW = '[Kivara Lingo] track listener threw';

const EVENT = 'kivara-lingo:subtitle-track';
const MPD_EVENT = 'kivara-lingo:dash-manifest';
/** El archivo de subtítulo que el usuario sube en el reproductor del sitio. */
const CAPTURED_SUBTITLE_EVENT = 'kivara-lingo:captured-subtitle';

export interface InterceptedTrack {
  url: string;
  cues: RawCue[];
  language: string | null;
  /** An AUXILIARY surface (Netflix manifest, DASH target, YouTube tlang):
   * never the player's caption. Adapters must not adopt it as primary and
   * the auto-track watcher must not treat it as a player change. */
  background?: boolean;
}

type TrackListener = (track: InterceptedTrack) => void;

const listeners = new Set<TrackListener>();

/**
 * Hard limits on what a page script can push through `window.postMessage`.
 *
 * The bus is fed by the MAIN-world interceptor, but the channel is public
 * shape knowledge: any script on the page can post a `kivara-lingo:*` message
 * with the (readable) nonce. Before these limits it could hand us a 500k-cue
 * array, cues whose text was megabytes of HTML, or an MPD of arbitrary size,
 * and every one of those went straight into memory and the regex parsers.
 *
 * Generous for real captions (a 3-hour film is ~5k cues, the longest line a
 * few hundred characters; a live MPD is tens of KB), tight enough that a
 * hostile post cannot become a memory or CPU event.
 */
export const INTERCEPT_LIMITS = {
  /** Cues kept from one track (the rest are dropped, oldest-first order kept). */
  cues: 20_000,
  /** Characters kept per cue text. */
  cueText: 2_000,
  /** Bytes of DASH manifest accepted. */
  mpdBytes: 2 * 1024 * 1024,
  /** Track URLs remembered for de-duplication (LRU). */
  seenUrls: 500,
} as const;

/**
 * Bounded, insertion-ordered set: `Set` already iterates oldest-first, so the
 * eviction is the same one the DASH guard uses. A plain `Set` here grew for the
 * whole life of a live session, one URL per subtitle segment refresh.
 */
function rememberSeen(seen: Set<string>, key: string, limit: number): boolean {
  if (seen.has(key)) return false;
  seen.add(key);
  while (seen.size > limit) {
    const oldest = seen.values().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
  return true;
}

const seenUrls = new Set<string>();

/** One message's cues, validated field by field and bounded. */
function sanitizeCues(raw: unknown): RawCue[] {
  if (!Array.isArray(raw)) return [];
  const out: RawCue[] = [];
  for (const item of raw) {
    if (out.length >= INTERCEPT_LIMITS.cues) break;
    if (!item || typeof item !== 'object') continue;
    const cue = item as { start?: unknown; end?: unknown; text?: unknown; align?: unknown };
    if (typeof cue.start !== 'number' || !Number.isFinite(cue.start)) continue;
    if (typeof cue.end !== 'number' || !Number.isFinite(cue.end)) continue;
    // A backwards cue never matches a playhead and poisons the list App sorts
    // for "next line": drop it here, not downstream.
    if (cue.end < cue.start) continue;
    if (typeof cue.text !== 'string') continue;
    const align = cue.align;
    const keepAlign = align === 'start' || align === 'center' || align === 'end'
      || align === 'left' || align === 'right';
    out.push({
      start: cue.start,
      end: cue.end,
      text: cue.text.slice(0, INTERCEPT_LIMITS.cueText),
      ...(keepAlign ? { align } : {}),
    });
  }
  return out;
}
const tracksByLang = new Map<string, InterceptedTrack>();
let lastTrack: InterceptedTrack | null = null;

/**
 * Cross-world nonce (MAIN ↔ ISOLATED).
 *
 * The MAIN-world interceptor posts cues over `window.postMessage`, which
 * ANY page script can forge (`{source: EVENT, url, cues}` is public shape
 * knowledge). We publish an unpredictable nonce on the documentElement and
 * require it on every message:
 *  - set here, synchronously, BEFORE the listener is attached, so every
 *    message that can reach this listener was posted while the attr existed;
 *  - the MAIN script reads the attr at post time (it runs at document_start
 *    but only posts after network responses, i.e. after ISOLATED load);
 *  - a forged message without / with a wrong nonce is dropped.
 * The page CAN read the attribute, so this is a bar-raiser against casual
 * spoofing, not a cryptographic boundary between page and extension.
 */
const BUS_NONCE = `kv${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
try {
  document.documentElement.setAttribute('data-kivara-nonce', BUS_NONCE);
} catch {
  // detached document — nothing to publish to
}

function nonceOk(payload: unknown): boolean {
  const n = (payload as { nonce?: unknown } | null)?.nonce;
  return typeof n === 'string' && n === BUS_NONCE;
}

function isOurMessage(
  payload: unknown,
): payload is { source: string; url: string; cues: RawCue[]; language?: unknown } {
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as { source?: unknown; url?: unknown; cues?: unknown };
  return (
    p.source === EVENT &&
    typeof p.url === 'string' &&
    Array.isArray(p.cues) &&
    nonceOk(payload)
  );
}

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const data = event.data as unknown;
  // DASH manifest — a separate code path that parses every subtitle track
  // declared in the MPD and downloads the one in the user's target
  // language. This gives platforms that don't ship a per-language
  // endpoint (HBO Max, Disney+, etc.) the same zero-latency dual line as
  // YouTube.
  if (
    data &&
    typeof data === 'object' &&
    (data as { source?: unknown }).source === MPD_EVENT
  ) {
    const m = data as { url?: unknown; body?: unknown; nonce?: unknown };
    // Same nonce gate as cue messages — a page script could otherwise feed
    // us a forged MPD and hijack the dual-subtitle track.
    if (m.nonce !== BUS_NONCE) return;
    if (typeof m.url === 'string' && typeof m.body === 'string') {
      // A manifest bigger than the limit is not a manifest we can trust (or
      // parse cheaply): drop it once, loudly enough to debug, and move on.
      if (m.body.length > INTERCEPT_LIMITS.mpdBytes) {
        console.warn('[Kivara Lingo] DASH manifest ignored: over the size limit');
        return;
      }
      void handleDashManifest(m.url, m.body);
    }
    return;
  }
  // Subtitle the user UPLOADED in the site's own player (mapple's panel): the
  // MAIN world read the file; here it goes to the adapter as our source track.
  if (
    data &&
    typeof data === 'object' &&
    (data as { source?: unknown }).source === CAPTURED_SUBTITLE_EVENT
  ) {
    const m = data as { name?: unknown; text?: unknown; nonce?: unknown };
    if (m.nonce !== BUS_NONCE) return;
    if (typeof m.name === 'string' && typeof m.text === 'string') {
      publishCapturedSubtitle({ name: m.name, text: m.text });
    }
    return;
  }
  // Netflix manifest — the MAIN world's JSON.parse hook posts the parsed
  // timedtexttracks (each with its downloadable TTML URL); the bus downloads
  // the NATIVE-language track the way the MPD flow does for HBO Max /
  // Disney+. Without this, Netflix's transcript has no per-row native line
  // and the dual caption falls back to machine translation.
  if (
    data &&
    typeof data === 'object' &&
    (data as { source?: unknown }).source === NETFLIX_MANIFEST_EVENT
  ) {
    const m = data as { tracks?: unknown; nativeBody?: unknown; nativeUrl?: unknown; nonce?: unknown };
    if (m.nonce !== BUS_NONCE) return;
    if (Array.isArray(m.tracks)) {
      void handleNetflixManifest(
        m.tracks as NetflixManifestTrack[],
        typeof m.nativeBody === 'string' ? m.nativeBody : null,
        typeof m.nativeUrl === 'string' ? m.nativeUrl : null,
      );
    }
    return;
  }
  if (!isOurMessage(event.data)) return;
  const url = event.data.url;
  const cues = sanitizeCues(event.data.cues);
  if (!cues.length) return;
  const language =
    typeof event.data.language === 'string' && event.data.language ? event.data.language : null;

  // De-dup identical track downloads — but always replace `lastTrack` so a
  // new track (different timestamps) immediately drives the active cue
  // selector. For language-keyed lookups we also store on the latest URL.
  const alreadySeen = seenUrls.has(url) && lastTrack?.url === url;
  if (alreadySeen) return;
  rememberSeen(seenUrls, url, INTERCEPT_LIMITS.seenUrls);

  const next: InterceptedTrack = { url, cues, language };
  lastTrack = next;
  if (language) {
    // Normalize to a 2-letter primary subtag so `es`, `es-419`, `es-ES`
    // and `ES` all collide on the same key. Lookup uses the same rule.
    const key = language.trim().toLowerCase().split(/[-_]/)[0];
    if (key) tracksByLang.set(key, next);
  }

  listeners.forEach((l) => {
    try {
      l(next);
    } catch (err) {
      console.warn(TRACK_THREW, err);
    }
  });

  // YouTube only — auto-fetch the translated track once we've seen the
  // source-language original. This gives the user the entire video's
  // bilingual line cached in memory the moment captions load, so seeking
  // anywhere shows both subtitles in the same frame.
  void maybeFetchTranslatedTrack(url, language);
});

/**
 * Per-tab guard so we don't re-process the same MPD manifest twice (DASH
 * players reload the manifest every few minutes for live edge updates).
 *
 * Bounded: a long live session without navigation used to push a new URL every
 * manifest refresh for minutes at a time, and the Set grew without limit.
 */
const MAX_DASH_MANIFESTS_SEEN = 200;
const dashManifestsSeen = new Set<string>();

function rememberDashManifest(mpdUrl: string): void {
  dashManifestsSeen.add(mpdUrl);
  // Sets iterate in insertion order, so the first entry is the oldest.
  while (dashManifestsSeen.size > MAX_DASH_MANIFESTS_SEEN) {
    const oldest = dashManifestsSeen.values().next().value;
    if (oldest === undefined) break;
    dashManifestsSeen.delete(oldest);
  }
}

/**
 * Last MPD body we saw, kept so we can re-fire the language-track download
 * when the user changes their source/target language in the panel without
 * having to wait for the player to refresh its manifest.
 */
let lastMpdBody: { url: string; body: string } | null = null;
const MAX_NETFLIX_MANIFESTS_SEEN = 200;
const netflixManifestsSeen = new Set<string>();
/**
 * Last manifest's tracks (+ the MAIN world's download), kept so a target
 * language change can reprocess WITHOUT waiting for the player's next
 * JSON.parse — the DASH flow has the same replay via `lastMpdBody`.
 */
let lastNetflixManifest: {
  tracks: NetflixManifestTrack[];
  nativeBody: string | null;
  nativeUrl: string | null;
} | null = null;

/**
 * Handle a DASH manifest: parse, identify both the source-language and
 * target-language subtitle tracks, download whichever isn't already in
 * the bus, and publish the cues so the adapter's `getAltCueAt` can
 * resolve them.
 *
 * Mirrors the YouTube `?tlang=…` flow but for platforms that ship
 * MPD-DASH (HBO Max, some Disney+ assets, etc.). Auto-fetching BOTH
 * source and target means the user doesn't have to fiddle with the
 * platform's subtitle menu — once we see the manifest we know every
 * available language and can pull the two we need straight from the
 * CDN, exactly the way Migaku / Trancy / Language Reactor do it.
 */
async function handleDashManifest(mpdUrl: string, body: string): Promise<void> {
  if (dashManifestsSeen.has(mpdUrl)) return;
  rememberDashManifest(mpdUrl);
  lastMpdBody = { url: mpdUrl, body };

  const sourceLang = (
    document.documentElement.getAttribute('data-kivara-source-lang') || 'en'
  ).toLowerCase();
  const targetLang = (
    document.documentElement.getAttribute('data-kivara-target-lang') || 'es'
  ).toLowerCase();
  const sourcePrimary = sourceLang.split(/[-_]/)[0];
  const targetPrimary = targetLang.split(/[-_]/)[0];

  let tracks;
  try {
    tracks = parseDashSubtitleTracks(body, mpdUrl);
  } catch (err) {
    console.warn('[Kivara Lingo] MPD parse failed', err);
    return;
  }
  if (tracks.length === 0) return;

  // Fetch the source-language track if the player hasn't already
  // requested it. On platforms where the user has a DIFFERENT default
  // subtitle selected (e.g. LATAM HBO accounts default to Spanish CC
  // even when the user wants English), this is what makes the source
  // line show up at all.
  if (
    sourcePrimary &&
    sourcePrimary !== targetPrimary &&
    !tracksByLang.has(sourcePrimary)
  ) {
    const src = pickBestTrack(tracks, sourceLang);
    if (src) void downloadAndPublishDashTrack(src, sourcePrimary, false);
  }
  // Fetch the target-language (native) track for the dual line.
  if (targetPrimary && !tracksByLang.has(targetPrimary)) {
    const tgt = pickBestTrack(tracks, targetLang);
    if (tgt) void downloadAndPublishDashTrack(tgt, targetPrimary, sourcePrimary !== targetPrimary);
  }

  // Audio auto-select — opt-in via `translate.autoSelectSourceAudio`.
  // When on, switch the player's audio track to the one tagged with
  // the user's source language, so they hear AND read the language
  // they're learning. This is purely a UX convenience — we don't
  // download audio (the player owns the buffers), we just call
  // `audioTrack.enabled = true` on the matching HTMLMediaElement track.
  if (
    document.documentElement.getAttribute('data-kivara-auto-source-audio') === '1'
  ) {
    const audioTracks = parseDashAudioTracks(body);
    if (audioTracks.length > 1) {
      // Wait one tick so the media element has a chance to be created /
      // populated by the player before we try to enumerate its
      // audioTracks list.
      window.setTimeout(() => {
        applyAudioTrackSelection(sourcePrimary, audioTracks);
      }, 200);
    }
  }
}

/**
 * Netflix manifest: download the NATIVE-language track declared in the
 * player's timedtexttracks (the MAIN world's JSON.parse hook posts them)
 * and publish it on the bus, exactly like the MPD flow does for HBO Max /
 * Disney+. No track, no downloadable URL, or a failed download keeps the
 * current machine-translation fallback.
 */
async function handleNetflixManifest(
  tracks: NetflixManifestTrack[],
  nativeBody: string | null,
  nativeUrl: string | null = null,
): Promise<void> {
  // Store the manifest FIRST: even a manifest for a language we do not
  // currently target must be replayable when the user changes language.
  lastNetflixManifest = { tracks, nativeBody, nativeUrl };
  const targetLang = (
    document.documentElement.getAttribute('data-kivara-target-lang') || 'es'
  ).toLowerCase();
  const targetPrimary = targetLang.split(/[-_]/)[0];
  if (!targetPrimary || tracksByLang.has(targetPrimary)) return;
  const picked = tracks.find((t) => {
    const primary = (t.bcp47 ?? '').split(/[-_]/)[0].toLowerCase();
    return primary === targetPrimary && !t.isNoneTrack && !t.isForcedNarrative && !t.isImageBased && !!t.ttDownloadUrl;
  });
  if (!picked?.ttDownloadUrl) return;
  const url = picked.ttDownloadUrl;
  if (!isHttpsUrl(url)) return;
  if (netflixManifestsSeen.has(url)) return;
  rememberNetflixManifest(url);
  // The MAIN world's download is only trusted for the URL it actually
  // fetched — a body from another track would poison the parse.
  let body: string | null = nativeUrl === url ? nativeBody : null;
  try {
    if (body !== null && new TextEncoder().encode(body).length > MAX_TRACK_TEXT_BYTES) return;
    if (body === null) {
      body = await fetchTrackTextHttpsBounded(url, { credentials: 'include' });
      if (body === null) return;
    }
    const cues = parseAny(url, body);
    if (cues.length === 0) return;
    const tTrack: InterceptedTrack = {
      url,
      cues,
      language: detectTrackLanguage(url, body) ?? targetLang,
      // AUXILIARY: the player's caption choice is untouched. The adapter
      // keeps the source track; App reads this track for the dual line.
      background: true,
    };
    tracksByLang.set(targetPrimary, tTrack);
    rememberSeen(seenUrls, url, INTERCEPT_LIMITS.seenUrls);
    listeners.forEach((l) => {
      try {
        l(tTrack);
      } catch (err) {
        console.warn(TRACK_THREW, err);
      }
    });
  } catch {
    // Network failed — non-fatal, the bilingual line falls back to MT.
  }
}

/** Bounded per-tab guard for Netflix manifest URLs (same LRU rule as DASH). */
function rememberNetflixManifest(url: string): void {
  netflixManifestsSeen.add(url);
  // Sets iterate in insertion order, so the first entry is the oldest.
  while (netflixManifestsSeen.size > MAX_NETFLIX_MANIFESTS_SEEN) {
    const oldest = netflixManifestsSeen.values().next().value;
    if (oldest === undefined) break;
    netflixManifestsSeen.delete(oldest);
  }
}

/**
 * Re-run the LAST Netflix manifest for a changed target language: the bus
 * picks the new target's track out of the stored manifest (self-fetching its
 * URL — the stored MAIN-world body belongs to the OLD target's pick).
 * Returns silently when no manifest has been seen.
 */
export function reprocessLastNetflixManifest(): void {
  if (!lastNetflixManifest) return;
  void handleNetflixManifest(
    lastNetflixManifest.tracks,
    lastNetflixManifest.nativeBody,
    lastNetflixManifest.nativeUrl,
  );
}

/**
 * Switch the page's <video> element to the audio track matching
 * `desiredLang`. Uses the standard HTMLMediaElement.audioTracks API,
 * which is supported by Chrome / Edge on most DASH-MSE players (HBO Max,
 * Disney+). Returns silently when:
 *   - no <video> element is on the page yet
 *   - audioTracks isn't populated (some players hide it behind the
 *     internal MSE buffer)
 *   - the desired language isn't in the list
 *
 * Safe by design: we never DISABLE the user's current track unless we
 * have a replacement enabled, so playback never goes silent. We also
 * skip when the desired track is already the active one.
 */
/**
 * Minimal structural types for the non-standard HTML Audio Track API. TS's
 * bundled `lib.dom.d.ts` no longer ships `AudioTrack`/`AudioTrackList` (the
 * spec is deprecated and only Chromium implements it), so we describe just the
 * members we touch instead of pulling a global lib we can't rely on.
 */
interface MediaAudioTrack {
  readonly language: string;
  readonly label: string;
  enabled: boolean;
}
interface MediaAudioTrackList {
  readonly length: number;
  [index: number]: MediaAudioTrack;
}

function applyAudioTrackSelection(
  desiredLang: string,
  knownAudioLangs: Array<{ language: string; fullLanguage: string }>,
): void {
  const video = document.querySelector<HTMLVideoElement>('video');
  if (!video) return;
  // Some browsers don't expose audioTracks (Firefox needs a flag,
  // Safari hides it behind a vendor prefix). Bail silently — we only
  // help on Chromium where audioTracks is standard.
  const tracks = (video as unknown as { audioTracks?: MediaAudioTrackList }).audioTracks;
  if (!tracks || typeof tracks.length !== 'number' || tracks.length === 0) {
    return;
  }
  // Find the matching track. The browser usually populates
  // `track.language` from the MPD AdaptationSet's `lang`, so we can
  // match by primary subtag.
  let target: MediaAudioTrack | null = null;
  for (let i = 0; i < tracks.length; i += 1) {
    const t = tracks[i];
    const primary = (t.language || '').toLowerCase().split(/[-_]/)[0];
    if (primary === desiredLang) {
      target = t;
      break;
    }
  }
  if (!target) {
    // Fallback: some MPDs don't surface lang on the audioTrack object,
    // only on the `kind` or `label`. Try matching by label substring.
    for (let i = 0; i < tracks.length; i += 1) {
      const t = tracks[i];
      const labelLower = (t.label || '').toLowerCase();
      if (labelLower.includes(desiredLang)) {
        target = t;
        break;
      }
    }
  }
  if (!target) return;
  if (target.enabled) return; // already on
  // Enable target FIRST so playback never goes silent during the
  // transition. Then disable everything else.
  target.enabled = true;
  for (let i = 0; i < tracks.length; i += 1) {
    if (tracks[i] !== target && tracks[i].enabled) {
      tracks[i].enabled = false;
    }
  }
  // Note: knownAudioLangs is currently unused here — we trust
  // `audioTracks` from the media element. We keep the parameter for
  // future use (e.g. logging which tracks the platform offers vs which
  // the browser exposes, for debugging mismatches).
  void knownAudioLangs;
}

/**
 * Download every segment of a DASH subtitle track, store it in the
 * bus under `langKey`, and notify all listeners.
 */
async function downloadAndPublishDashTrack(
  track: import('./dash-subtitle-loader').DashSubtitleTrack,
  langKey: string,
  isBackground: boolean,
): Promise<void> {
  let cues: RawCue[];
  try {
    cues = await downloadDashSubtitleTrack(track);
  } catch (err) {
    console.warn('[Kivara Lingo] DASH track download failed', err);
    return;
  }
  if (cues.length === 0) return;
  const trackUrl =
    track.segmentUrls[0] ?? `dash:${track.id}:${track.representationId}`;
  const tTrack: InterceptedTrack = {
    url: trackUrl,
    cues,
    language: track.fullLanguage,
    // The SOURCE track IS the caption (adopted as lastTrack); only the
    // target-language download is an AUXILIARY dual-caption surface.
    // only the target carries the auxiliary flag
    background: isBackground ? true : undefined,
  };
  if (!isBackground) lastTrack = tTrack;
  tracksByLang.set(langKey, tTrack);
  rememberSeen(seenUrls, trackUrl, INTERCEPT_LIMITS.seenUrls);
  listeners.forEach((l) => {
    try {
      l(tTrack);
    } catch (err) {
      console.warn(TRACK_THREW, err);
    }
  });
}

/**
 * Per-tab guard so we don't fetch the same translated URL twice. Keys are
 * the (untranslated) source URL.
 */
const translatedRequested = new Set<string>();

async function maybeFetchTranslatedTrack(
  url: string,
  language: string | null,
): Promise<void> {
  // YouTube identifier — `/api/timedtext` requests with NO `tlang`
  // already in the URL. The user-selected target language comes from
  // localStorage (we sync it from Zustand on every change).
  if (!/\/api\/timedtext\b/.test(url)) return;
  let parsed: URL;
  try {
    parsed = new URL(url, window.location.href);
  } catch {
    return;
  }
  // Skip if YouTube itself is already requesting a translated version.
  if (parsed.searchParams.get('tlang')) return;

  // Read the user's native (target) language from the dataset attribute
  // we set in the isolated-world content script. Fallback to "es" so the
  // ISOLATED-world bus still works during early bootstrap before the
  // attribute is set.
  const targetLang =
    document.documentElement.getAttribute('data-kivara-target-lang') || 'es';
  const target = targetLang.trim().toLowerCase().split(/[-_]/)[0];
  if (!target) return;

  const sourceKey = language?.trim().toLowerCase().split(/[-_]/)[0] ?? null;
  // Skip if the source IS already the target language (no translation needed).
  if (sourceKey === target) return;
  // Skip if we already have a track in the target language (real native
  // pista) — we don't want to clobber it with a YouTube auto-translate.
  if (tracksByLang.has(target)) return;

  // Translated URL = same URL + `&tlang=<target>`. Force `fmt=json3`
  // because that's the format YouTube uses by default and the parser we
  // ship is heavily exercised on it. (`fmt=vtt` also works but YouTube
  // sometimes serves a stripped version with no `Language:` header.)
  parsed.searchParams.set('tlang', target);
  parsed.searchParams.set('fmt', 'json3');
  const translatedUrl = parsed.toString();
  if (!rememberSeen(translatedRequested, translatedUrl, INTERCEPT_LIMITS.seenUrls)) return;

  try {
    const res = await fetch(translatedUrl, { credentials: 'include' });
    if (!res.ok) {
      return;
    }
    const body = await res.text();
    const tCues = parseAny(translatedUrl, body);
    if (!tCues.length) {
      return;
    }
    // The translated body sometimes carries its own `Language: es` header,
    // but the URL `tlang=es` is the authoritative source — use it.
    const tLanguage = detectTrackLanguage(translatedUrl, body) ?? target;
    const tTrack: InterceptedTrack = {
      url: translatedUrl,
      cues: tCues,
      language: tLanguage,
      background: true,
    };
    tracksByLang.set(target, tTrack);
    rememberSeen(seenUrls, translatedUrl, INTERCEPT_LIMITS.seenUrls);
    listeners.forEach((l) => {
      try {
        l(tTrack);
      } catch (err) {
        console.warn(TRACK_THREW, err);
      }
    });
  } catch (err) {
    // Network failed — non-fatal, the bilingual line falls back to MT.
  }
}

/**
 * Forget every collected track (tests). Module state otherwise outlives a
 * suite the way it outlives a page: the bus is a per-tab singleton.
 */
/**
 * How many track URLs the de-dup LRU currently holds (tests). The bound IS the
 * property under test: it cannot be observed through the public API, because a
 * replayed URL is treated as a new track either way once it is no longer the
 * current one.
 */
export function __seenUrlCountForTests(): number {
  return seenUrls.size;
}

export function __netflixManifestsSeenCountForTests(): number {
  return netflixManifestsSeen.size;
}

export function __translatedRequestedCountForTests(): number {
  return translatedRequested.size;
}

export function __resetInterceptedBusForTests(): void {
  tracksByLang.clear();
  seenUrls.clear();
  translatedRequested.clear();
  dashManifestsSeen.clear();
  netflixManifestsSeen.clear();
  lastTrack = null;
  lastMpdBody = null;
  lastNetflixManifest = null;
}

export function onTrack(listener: TrackListener): () => void {
  listeners.add(listener);
  // Replay last track if we already have one — adapters can mount late.
  if (lastTrack) {
    try {
      listener(lastTrack);
    } catch {
      // ignore
    }
  }
  return () => listeners.delete(listener);
}

export function getLastTrack(): InterceptedTrack | null {
  return lastTrack;
}

/**
 * Return the most recently seen track for a given primary language subtag
 * (`es`, `en`, ...). Returns `null` when no track for that language has
 * been intercepted yet.
 */
export function getTrackByLanguage(lang: string): InterceptedTrack | null {
  const key = lang.trim().toLowerCase().split(/[-_]/)[0];
  if (!key) return null;
  return tracksByLang.get(key) ?? null;
}

/** List of language codes seen so far. */
export function getKnownLanguages(): string[] {
  return Array.from(tracksByLang.keys());
}

/**
 * Return the FULL cue list for the most recently seen track. Used by the
 * prefetch logic to pre-translate upcoming cues while the current one
 * shows, so the bilingual line never lags behind.
 */
export function getActiveTrackCues(): RawCue[] | null {
  return lastTrack?.cues ?? null;
}

/**
 * Clear all cached tracks. Called by the content script whenever the user
 * navigates to a new video (SPA URL change) so we don't leak stale cues
 * from a previous video into the new one.
 *
 * Also called when the user changes their target language in the panel —
 * the previously fetched `?tlang=es` URL is no longer relevant if they
 * now want Portuguese, and `translatedRequested` would otherwise prevent
 * the new fetch.
 */
export function clearBus(opts: { keepManifests?: boolean } = {}): void {
  tracksByLang.clear();
  seenUrls.clear();
  translatedRequested.clear();
  dashManifestsSeen.clear();
  netflixManifestsSeen.clear();
  lastTrack = null;
  if (opts.keepManifests) {
    // Language change: keep the manifests so the reprocess* calls that follow
    // can re-pick tracks for the NEW language without a player refresh.
    return;
  }
  // Navigation to another video (SPA): the old title's manifests belong to
  // the previous episode and must not be replayed on the new one.
  lastMpdBody = null;
  lastNetflixManifest = null;
}

/**
 * Re-run DASH manifest processing using the most recently seen manifest.
 * Called when the user changes their source/target language so the bus
 * can pick up the newly-needed track without waiting for the player to
 * refresh its manifest. Returns silently when no manifest has been seen
 * (e.g. on YouTube, which uses /api/timedtext instead).
 */
export function reprocessLastDashManifest(): void {
  if (!lastMpdBody) return;
  // Reset the seen-set so handleDashManifest will run again.
  dashManifestsSeen.delete(lastMpdBody.url);
  void handleDashManifest(lastMpdBody.url, lastMpdBody.body);
}
