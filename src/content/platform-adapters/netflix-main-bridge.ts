/**
 * ISOLATED-world side of the Netflix playback bridge (docs/REDESIGN-V2.md
 * §4.5, §3 H2).
 *
 * The Netflix player lives in the page's MAIN world. Its API —
 * `netflix.appContext.state.playerApp.getAPI().videoPlayer` — is the only way
 * to move the playhead without interrupting playback (M7375). This module
 * posts a command over `window.postMessage` (the same channel the subtitle
 * interceptor already uses), and waits for the MAIN script's answer.
 *
 * The nonce on `<html data-kivara-nonce>` is required on both directions.
 * The page can read it, so this is a bar-raiser against stray messages, not a
 * cryptographic boundary — the same trade-off documented in
 * `intercepted-bus.ts`.
 */

const CMD_EVENT = 'kivara-lingo:playback';
const RESULT_EVENT = 'kivara-lingo:playback-result';
const DEFAULT_TIMEOUT_MS = 1500;

interface PendingSeek {
  resolve: (data?: unknown) => void;
  reject: (error: Error) => void;
  timer: number;
}

const pending = new Map<string, PendingSeek>();
let counter = 0;
let listening = false;

function currentNonce(): string {
  return document.documentElement.getAttribute('data-kivara-nonce') ?? '';
}

function ensureListener(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const data = event.data as
      | { source?: unknown; id?: unknown; nonce?: unknown; ok?: unknown; error?: unknown; data?: unknown }
      | null;
    if (!data || typeof data !== 'object' || data.source !== RESULT_EVENT) return;
    if (data.nonce !== currentNonce()) return;
    if (typeof data.id !== 'string') return;
    const entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    window.clearTimeout(entry.timer);
    if (data.ok === true) entry.resolve(data.data);
    else entry.reject(new Error(typeof data.error === 'string' ? data.error : 'seek refused'));
  });
}

/**
 * Ask the MAIN world to seek. Rejects when the MAIN world does not answer in
 * time (no player API yet, e.g. before the watch page booted) — the caller
 * shows "not seekable" and playback keeps going.
 */
function playbackCommand<T = unknown>(command: Record<string, unknown>, timeoutMs: number): Promise<T> {
  ensureListener();
  const nonce = currentNonce();
  if (!nonce) return Promise.reject(new Error('playback bridge not ready'));
  const id = `p${(++counter).toString(36)}${Date.now().toString(36)}`;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error('player API did not answer'));
    }, timeoutMs);
    pending.set(id, { resolve: (data) => resolve(data as T), reject, timer });
    try {
      window.postMessage({ source: CMD_EVENT, id, nonce, ...command }, '*');
    } catch (err) {
      pending.delete(id);
      window.clearTimeout(timer);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

export function seekThroughMainWorld(timeMs: number, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<void> {
  return playbackCommand({ cmd: 'seek', timeMs }, timeoutMs);
}

/**
 * Point 3: set the playback rate through the platform's own API. Rejects when
 * there is no nonce (generic hosts), no MAIN answer in time, or the MAIN side
 * has no rate API — the caller falls back to the element in every case.
 */
export function rateThroughMainWorld(rate: number, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<void> {
  return playbackCommand({ cmd: 'rate', rate }, timeoutMs);
}

/** Test seam: drop every pending request (module reloads in unit tests). */
/**
 * Ask Netflix's MAIN world to switch episodes without a full document reload.
 * Uses only guarded, defensive checks on the player's own API: when no SPA
 * route is available the caller falls back to `window.location.assign`.
 */
export function navigateEpisodeThroughMainWorld(
  episodeId: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<void> {
  return playbackCommand({ cmd: 'navigateEpisode', episodeId }, timeoutMs);
}

export function resetPlaybackBridgeForTests(): void {
  for (const entry of pending.values()) window.clearTimeout(entry.timer);
  pending.clear();
  counter = 0;
}

/**
 * Point 5: the player's own metadata for the current video. `title` is what
 * the MAIN world sees for the session; `videoId` identifies the stream.
 */
export function mediaThroughMainWorld(
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ videoId?: string; title?: string }> {
  return playbackCommand<{ videoId?: string; title?: string }>({ cmd: 'media' }, timeoutMs)
    .then((data) => ({ videoId: data?.videoId, title: data?.title }));
}

/**
 * Ask the player to switch to the subtitle track of `lang`. The language is
 * the one the user configured to learn — the app does the switching.
 */
export function selectSubtitleTrackThroughMainWorld(
  lang: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ trackId?: string; bcp47?: string }> {
  return playbackCommand<{ trackId?: string; bcp47?: string }>(
    { cmd: 'subtitles', action: 'select', lang },
    timeoutMs,
  );
}

/** The player's own subtitle track list and the current track. */
export function listSubtitleTracks(
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ tracks: import('./timed-text').TimedTextTrackInfo[]; current: import('./timed-text').TimedTextTrackInfo | null }> {
  return playbackCommand<{ tracks?: import('./timed-text').TimedTextTrackInfo[]; current?: import('./timed-text').TimedTextTrackInfo }>(
    { cmd: 'subtitles', action: 'list' },
    timeoutMs,
  ).then((data) => ({ tracks: data?.tracks ?? [], current: data?.current ?? null }));
}

/** One audio track, as the player reports it. */
export interface NetflixAudioTrackInfo {
  trackId: string;
  bcp47?: string;
  displayName?: string;
  trackType?: string;
  rawTrackType?: string;
  isNative?: boolean;
  channels?: string;
}

/** The player's audio track list and the active one. */
export function listAudioTracks(
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ tracks: NetflixAudioTrackInfo[]; current: NetflixAudioTrackInfo | null }> {
  return playbackCommand<{ tracks?: NetflixAudioTrackInfo[]; current?: NetflixAudioTrackInfo }>(
    { cmd: 'audio', action: 'list' },
    timeoutMs,
  ).then((data) => ({ tracks: data?.tracks ?? [], current: data?.current ?? null }));
}

/**
 * Switch the audio track by id. Cadmium builds differ on the argument: modern
 * ones take the TRACK OBJECT, older ones its id — the MAIN world tries the
 * object first and falls back, and reports what really applied.
 */
export function selectAudioTrackThroughMainWorld(
  trackId: string,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ trackId?: string; bcp47?: string; applied?: boolean }> {
  return playbackCommand<{ trackId?: string; bcp47?: string; applied?: boolean }>(
    { cmd: 'audio', action: 'select', trackId },
    timeoutMs,
  );
}

/**
 * Switch the subtitle track by id, or turn subtitles off with `null`.
 * The language-based path (`selectSubtitleTrackThroughMainWorld`) is a
 * different command on purpose: this one is the user choosing by hand.
 */
export function selectSubtitleTrackByIdThroughMainWorld(
  trackId: string | null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ trackId?: string | null; bcp47?: string; applied?: boolean; off?: boolean } | undefined> {
  return playbackCommand<{ trackId?: string | null; bcp47?: string; applied?: boolean; off?: boolean }>(
    { cmd: 'subtitles', action: 'selectTrack', trackId },
    timeoutMs,
  );
}

/** The episode catalog of the current video, straight from the page's graph. */
/**
 * PR #176: ask the MAIN world to republish the session's timed-text tracks as
 * a manifest flow — the backstop for a manifest whose JSON.parse happened
 * before the loader's hook was installed. The bus then fetches the native
 * track through the very same flow a hook parse would use.
 */
export function syncNetflixManifestThroughMainWorld(timeoutMs = DEFAULT_TIMEOUT_MS): Promise<void> {
  return playbackCommand({ cmd: 'subtitles', action: 'syncManifest' }, timeoutMs).then(() => undefined);
}

/**
 * Ask the player to hydrate the NATIVE-language track and read its TTML.
 *
 * Netflix signs the CDN URL of the SELECTED track only, and the interceptable
 * manifest ships no URL per track (measured: four `es` tracks, `ttDownloadUrl:
 * ""`). The MAIN world therefore selects the target track for a moment, reads
 * the signed URL, downloads the TTML and puts the user's track back, publishing
 * the result as the AUXILIARY native line (never as a source caption).
 */
export function hydrateNativeTrackThroughMainWorld(
  lang: string,
  timeoutMs = 6000,
): Promise<{ url?: boolean; bytes?: number; already?: boolean } | undefined> {
  return playbackCommand<{ url?: boolean; bytes?: number; already?: boolean }>(
    { cmd: 'subtitles', action: 'hydrateNative', lang },
    timeoutMs,
  );
}

export function listEpisodesThroughMainWorld(
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<import('./netflix-episodes').NetflixEpisodesCatalog | null> {
  return playbackCommand<{ catalog?: import('./netflix-episodes').NetflixEpisodesCatalog | null }>(
    { cmd: 'episodes' },
    timeoutMs,
  ).then((data) => data?.catalog ?? null);
}

/**
 * Set the output volume through the Cadmium session player. Netflix keeps the
 * level on the PLAYER, not on the `<video>` it replaces between episodes and
 * audio tracks — writing the element alone loses it on the next switch. The
 * caller falls back to the element when the MAIN world refuses.
 */
export function volumeThroughMainWorld(volume: number, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<void> {
  return playbackCommand({ cmd: 'volume', volume }, timeoutMs);
}

/** Mute/unmute through the Cadmium session player (same reasoning as volume). */
export function muteThroughMainWorld(muted: boolean, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<void> {
  return playbackCommand({ cmd: 'mute', muted }, timeoutMs);
}
