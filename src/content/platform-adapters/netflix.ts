/**
 * Netflix adapter.
 *
 * Netflix serves subtitles as TTML/DFXP from `*.nflxvideo.net` URLs with a
 * `?o=...` query string. The MAIN-world interceptor catches them; this
 * adapter wires up the video element + native subtitle hiding.
 *
 * Tested anchor selectors:
 *  - `.watch-video` — the modern Netflix watch page wrapper
 *  - `.player-timedtext` / `.player-timedtext-text-container` — native
 *    subtitle rendering containers
 */
import { createInterceptedAdapter } from './intercepted-adapter';
import { listSubtitleTracks, mediaThroughMainWorld, listEpisodesThroughMainWorld } from './netflix-main-bridge';
import { switchSubtitleToLanguage } from './subtitle-switch';
import { createSubtitleTrackWatcher } from './subtitle-track-watcher';
import { getTrackByLanguage, onTrack } from './intercepted-bus';
import { hydrateNativeTrackThroughMainWorld, syncNetflixManifestThroughMainWorld } from './netflix-main-bridge';
import { createNativeTrackHydrator } from './native-track-hydration';
import { useKivaraStore } from '../../shared/use-kivara-store';
import { devLog } from '../../shared/logger';
import { getDomMediaInfo } from './media-info';
import type { MediaInfo } from '../../shared/types';
import type { NetflixEpisodesCatalog } from './netflix-episodes';
import type { SubtitleSource } from './types';

/**
 * TRUE while the native-track hydration is borrowing the player's track (it
 * selects the target language for a few hundred ms to read its signed TTML
 * URL). The subtitle-track watcher stands down while it lasts: switching the
 * track back mid-read would starve the hydration.
 */
let hydratingNative = false;

const HIDE_NATIVE_CSS = `
  .player-timedtext,
  .player-timedtext-text-container,
  .player-timedtext-text-container > *,
  [class^="watch-video--player-view"] .player-timedtext { display: none !important; }
`;

/**
 * Netflix only renders the watch-page title while the controls are visible;
 * once they auto-hide the DOM (and `document.title`) degrade to "Netflix",
 * and a tag built from that would be `kivara::netflix` for every show. The
 * last real title is therefore cached per `<video>` and reused while the same
 * element plays the same URL; a new element or a new watch URL starts empty,
 * so a wrong title never leaks into the next episode.
 */

/**
 * Point 5 — the real title.
 *
 * `readNetflixMedia` trusted the first DOM selector that answered. On the QA
 * build that was interface copy ("Así aprenderás"), and the wrong title went
 * into `source.title` and into the Anki tags (`kivara::asi_aprenderas`).
 *
 * Netflix's own title lives in `document.title` ("<Título> | Netflix"), so
 * that is the truth. DOM candidates are accepted only when they agree with
 * it; the MAIN-world player metadata (video id + title) is asked first
 * because it belongs to the player, not to the page chrome.
 */
export function officialTitleFrom(documentTitle: string): string {
  const cleaned = (documentTitle ?? '').replace(/\s*[|·-]\s*Netflix\s*$/i, '').trim();
  return /^netflix$/i.test(cleaned) ? '' : cleaned;
}

/** Metadata the MAIN world can report about the current video. */
export interface NetflixMainMedia {
  videoId?: string;
  title?: string;
}

const normTitle = (value: string | undefined): string =>
  (value ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Pick the title, preferring the player's metadata, then a DOM candidate that
 * the document title corroborates, then the document title itself.
 */
export function netflixTitleFrom(
  documentTitle: string,
  dom: { title?: string; series?: string },
  main?: NetflixMainMedia | null,
): { title?: string; series?: string } {
  const official = officialTitleFrom(documentTitle);
  const agrees = (candidate: string | undefined): boolean => {
    const c = normTitle(candidate);
    if (!c || c.length < 2) return false;
    // «netflix» is the PLATFORM, never the title: with the controls hidden the
    // page degrades to it ("Netflix") and the owned bar printed it as the
    // series — «‹ Netflix» instead of the show.
    if (/^netflix$/.test(c)) return false;
    if (!official) return true; // nothing to contradict it
    const o = normTitle(official);
    return o.includes(c) || c.includes(o);
  };
  const fromMain = agrees(main?.title) ? main?.title : '';
  const fromDom = agrees(dom.title) ? dom.title : '';
  const title = fromMain || fromDom || official;
  const series = agrees(dom.series) ? dom.series : undefined;
  return series ? { title, series } : { title };
}

interface CachedNetflixMedia {
  /** Watch URL the title belongs to (`/watch/<id>` changes per episode). */
  url: string;
  title: string;
  series?: string;
  season?: number;
  episode?: number;
}

const mediaByVideo = new WeakMap<HTMLVideoElement, CachedNetflixMedia>();

/** Player metadata from the MAIN world, refreshed once per adapter mount. */
let mainMedia: NetflixMainMedia | null = null;
const mainMediaByVideo = new WeakMap<HTMLVideoElement, NetflixMainMedia>();

/**
 * The page's own Falcor catalog per video, and whether a read is in flight.
 *
 * Netflix unmounts `[data-uia="video-title"]` the moment its controls hide, so
 * the catalog the player itself shows in its episode menu is the second source
 * for the same facts: which season and episode are playing, and what the
 * episode is called. Read once per video, on demand — never on frame 0, where
 * walking a real falcorCache steals time from the decoder.
 */
const catalogByVideo = new WeakMap<HTMLVideoElement, NetflixEpisodesCatalog | null>();
const catalogInFlight = new WeakSet<HTMLVideoElement>();

/** The facts the catalog holds for the video playing right now, if any. */
function episodeFromCatalog(
  catalog: NetflixEpisodesCatalog | null,
): { season: number; episode: number; title?: string } | null {
  const current = catalog?.currentVideoId;
  if (!catalog || !current) return null;
  for (const season of catalog.seasons) {
    const episode = season.episodes.find((item) => item.id === current);
    if (episode) return { season: season.number, episode: episode.number, title: episode.title };
  }
  return null;
}

function findNetflixVideo(): HTMLVideoElement | null {
  // Prefer the in-watch container video; fall back to the first <video>.
  const watch = document.querySelector('.watch-video');
  return (
    watch?.querySelector<HTMLVideoElement>('video') ??
    document.querySelector<HTMLVideoElement>('video')
  );
}

function readNetflixMedia(): MediaInfo {
  const dom = getDomMediaInfo('netflix', {
    titleSelectors: [
      '[data-uia="video-title"] h4',
      '.video-title h4',
      '.ellipsize-text h4',
      '[data-uia="video-title"]',
    ],
    seriesSelectors: ['.video-title h4', '.ellipsize-text h4'],
    episodeSelectors: ['[data-uia="video-title"] span', '.video-title span'],
    titlePrefixes: ['Watch '],
    titleSuffixes: [' | Netflix', ' - Netflix'],
    genericTitles: ['Netflix'],
  });

  const video = findNetflixVideo();
  const guarded = netflixTitleFrom(
    typeof document === 'undefined' ? '' : document.title,
    { title: dom.title, series: dom.series },
    video ? mainMediaByVideo.get(video) : mainMedia,
  );
  const info: MediaInfo = {
    ...dom,
    ...(guarded.title ? { title: guarded.title } : {}),
    series: guarded.series,
  };
  if (!video) return info;

  // A different watch URL means a different episode/movie on the same
  // element — the previous title is no longer valid.
  const previous = mediaByVideo.get(video);
  const sameUrl = previous?.url === info.url;
  if (previous && !sameUrl) mediaByVideo.delete(video);
  const cached = sameUrl ? previous : undefined;

  // The DOM only carries season/episode while the controls are up. With them
  // gone, ask the page's own catalog — once per video, and the answer lands in
  // the cache for the next read (this function runs on the adapter's own
  // timer, so a late graph is picked up without a render-path request).
  const knowsEpisode = Boolean(info.season && info.episode);
  if (!knowsEpisode && !catalogByVideo.has(video) && !catalogInFlight.has(video)) {
    catalogInFlight.add(video);
    void listEpisodesThroughMainWorld()
      .then((catalog) => { catalogByVideo.set(video, catalog ?? null); })
      .catch(() => { catalogByVideo.set(video, null); })
      .then(() => { catalogInFlight.delete(video); });
  }
  const fromGraph = episodeFromCatalog(catalogByVideo.get(video) ?? null);

  // The catalog names the EPISODE; the page's own title is the SERIES. With a
  // real series name in hand, cache the pair.
  //
  // `seriesName` reads `cached.series`, never `cached.title`, so this is
  // IDEMPOTENT on every later read: read 2 writes {series, Chapter Three},
  // read 3 recomputes the same pair and writes it again — the old
  // `cached?.title !== graphEpisode` guard made odd/even reads fight and the
  // episode title blink in and out (and vanish for good if the controls hid
  // right after an odd one).
  const seriesName = info.series ?? cached?.series ?? info.title;
  const domEpisode = info.series && info.title && info.title !== info.series ? info.title : undefined;
  const episodeTitle = domEpisode ?? fromGraph?.title;
  if (seriesName && seriesName !== 'Netflix' && episodeTitle && episodeTitle !== seriesName) {
    const promoted: CachedNetflixMedia = {
      url: info.url,
      title: episodeTitle,
      series: seriesName,
      season: info.season ?? cached?.season ?? fromGraph?.season,
      episode: info.episode ?? cached?.episode ?? fromGraph?.episode,
    };
    mediaByVideo.set(video, promoted);
    return { ...info, title: promoted.title, series: promoted.series, season: promoted.season, episode: promoted.episode };
  }

  if (info.title) {
    const merged: CachedNetflixMedia = {
      url: info.url,
      title: info.title,
      series: info.series ?? cached?.series,
      season: info.season ?? cached?.season ?? fromGraph?.season,
      episode: info.episode ?? cached?.episode ?? fromGraph?.episode,
    };
    mediaByVideo.set(video, merged);
    return { ...info, series: merged.series, season: merged.season, episode: merged.episode };
  }

  const title = cached?.title ?? fromGraph?.title;
  if (!title) return info;
  return {
    ...info,
    title,
    series: cached?.series ?? info.series,
    season: info.season ?? cached?.season ?? fromGraph?.season,
    episode: info.episode ?? cached?.episode ?? fromGraph?.episode,
  };
}

/** The user's "Switch subtitles to the language I am learning" setting.
 *  When OFF, Kivara NEVER changes the player's subtitle track — not the
 *  watcher, not the native-track hydration, not the restore guards. */
function autoSubtitleEnabled(): boolean {
  return useKivaraStore.getState().study.autoSubtitleTrack !== false;
}

/**
 * Keep the player's subtitle language in step with what the user learns.
 *
 * The policy lives in `createSubtitleTrackWatcher` (unit-tested): nothing
 * happens while Kivara is off, and the loop stops the moment the master switch
 * goes off. This function only supplies the real dependencies.
 */
function makeTrackWatcher() {
  return createSubtitleTrackWatcher({
    // Two gates, and both matter: the persisted value may not have arrived
    // yet when the adapter mounts (it defaults to ON), so acting before
    // hydration would touch the player of a user who switched Kivara off.
    isEnabled: () => {
      const persist = (useKivaraStore as unknown as { persist?: { hasHydrated?: () => boolean } }).persist;
      if (persist?.hasHydrated && !persist.hasHydrated()) return false;
      return useKivaraStore.getState().enabled !== false;
    },
    learningLang: () => (useKivaraStore.getState().translate.sourceLang || 'en').split(/[-_]/)[0].toLowerCase(),
    autoEnabled: () => autoSubtitleEnabled(),
    // Quiet while the native-track hydration borrows the player's track.
    isSuspended: () => hydratingNative,
    hasTrackFor: (lang) => {
      // A background-published native track is NOT a player caption: do not
      // treat it as "already on" or the watcher skips switching to the
      // learning language (B1 with subtitles OFF).
      const t = getTrackByLanguage(lang);
      return !!t && !t.background;
    },
    currentTrack: () => listSubtitleTracks().then((list) => list.current ?? null),
    switchTo: (lang) => switchSubtitleToLanguage(lang),
    // AUXILIARY publishes (background: true) are our own downloads — they
    // are NOT a player change and must never trigger a track switch.
    onTrack: (listener) => onTrack((track) => {
      if (track.background) return;
      listener((track.language ?? '').split(/[-_]/)[0].toLowerCase());
    }),
    subscribeEnabled: (listener) => {
      const offStore = useKivaraStore.subscribe((state, prev) => {
        if (state.enabled !== prev.enabled) listener();
      });
      const persist = (useKivaraStore as unknown as {
        persist?: { onFinishHydration?: (cb: () => void) => () => void };
      }).persist;
      const offHydration = persist?.onFinishHydration?.(listener) ?? (() => {});
      return () => {
        offStore();
        offHydration();
      };
    },
    setInterval: (handler, ms) => window.setInterval(handler, ms),
    clearInterval: (id) => window.clearInterval(id),
    log: (...args) => devLog(...args),
  });
}

export function createNetflixAdapter(): SubtitleSource {
  // One shot per mount: the player's own title/id, used as the first choice
  // for `readNetflixMedia`. Failure is silent — document.title still answers.
  // One watcher per adapter: it starts and stops with the mount.
  const trackWatcher = makeTrackWatcher();
  const adapter = createInterceptedAdapter({
    platform: 'netflix',
    // Netflix doesn't expose the cue language in the URL; the shared factory
    // resolves the source track from the user's `translate.sourceLang` — the
    // panel override this file used to promise — instead of a hardcoded 'en'.
    hideNativeCss: HIDE_NATIVE_CSS,
    // Never `video.currentTime` on Netflix (error M7375): seeks go through the
    // player API in the MAIN world (F6 · docs/REDESIGN-V2.md §4.5).
    playback: 'netflix',
    getVideo: findNetflixVideo,
    getMediaInfo: readNetflixMedia,
  });
  // PR #176: the MAIN-world loader's import is async — the page may have
  // JSON.parsed its manifest BEFORE the hook was installed, so the bus can sit
  // empty even though the session has tracks. Ask the session for them: once
  // now, once more after the player settles, and never again while this
  // adapter lives. The timer dies with the adapter (no cross-episode leaks).
  const targetPrimary = () => (useKivaraStore.getState().translate.targetLanguage || 'es')
    .trim().toLowerCase().split(/[-_]/)[0];
  const sourcePrimary = () => (useKivaraStore.getState().translate.sourceLang || 'en')
    .trim().toLowerCase().split(/[-_]/)[0];
  /**
   * La pista FUENTE (la que alimenta la placa y el rail) va en la MISMA llamada
   * diferida que la nativa, no en una nueva: PR #177 prohíbe tráfico Cadmium al
   * inicio y deja UN sondeo 1500 ms después del `loadedmetadata`. El disparo de
   * antes sólo miraba el idioma DESTINO, así que si el bus ya lo tenía —lo
   * hidrata para la segunda línea— no pedía nada y la fuente se quedaba sin
   * pedir. Ahora también pregunta por la fuente, y el mundo MAIN sondea la URL
   * firmada por su cuenta (ver `syncManifest`).
   */
  const requestNativeTrack = () => {
    if (!autoSubtitleEnabled()) return;
    const target = targetPrimary();
    const source = sourcePrimary();
    if (getTrackByLanguage(target) && (!source || getTrackByLanguage(source))) return;
    void syncNetflixManifestThroughMainWorld().catch(() => {});
  };
  /**
   * El subtítulo del STREAM es la fuente principal de la segunda línea; la
   * traducción es el respaldo. El manifest no trae la URL de la pista nativa,
   * así que se la pedimos al reproductor (ver `native-track-hydration`): hasta
   * que llegue, la línea cae a la cadena de traducción.
   */
  const hydrator = createNativeTrackHydrator({
    sourceLanguage: () => useKivaraStore.getState().translate.sourceLang || 'en',
    targetLanguage: () => useKivaraStore.getState().translate.targetLanguage || 'es',
    hasNativeTrack: (primary) => !!getTrackByLanguage(primary),
    isPaused: () => {
      const video = findNetflixVideo();
      return !video || video.paused;
    },
    currentTimeMs: () => {
      const video = findNetflixVideo();
      return Math.round((video?.currentTime ?? 0) * 1000);
    },
    hydrate: async (primary) => {
      hydratingNative = true;
      try {
        await hydrateNativeTrackThroughMainWorld(primary).catch(() => undefined);
      } finally {
        if (!autoSubtitleEnabled() || manualTrackChoice) {
          hydratingNative = false;
          return undefined;
        }
        /**
         * Put the LEARNED language back, and make sure it stuck.
         *
         * The hydration selects the native track for a moment to read its TTML
         * URL; the MAIN world restores the previous one, but Netflix debounces
         * rapid switches — measured on the owner's episode, the restore could
         * lose the race and the player stayed on the native track (the overlay
         * then showed Spanish as the SOURCE line and the notice read «No pude
         * cambiarlos a English»). So the isolated side verifies and re-asserts
         * the source language itself; three rounds, because the first one takes.
         */
        const source = (useKivaraStore.getState().translate.sourceLang || 'en')
          .split(/[-_]/)[0]
          .toLowerCase();
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const current = await listSubtitleTracks()
            .then((list) => (list.current?.bcp47 ?? '').split(/[-_]/)[0].toLowerCase())
            .catch(() => '');
          if (!current || current === source) break;
          await switchSubtitleToLanguage(source).catch(() => undefined);
          await new Promise((resolve) => window.setTimeout(resolve, 600));
        }
        // Keep the watcher quiet through the restore: its tick would race the
        // switch, lose, and spend its one automatic attempt for the episode.
        window.setTimeout(() => {
          hydratingNative = false;
          restoreSourceTrack();
        }, 1200);
        return undefined;
      }
    },
    enabled: () => useKivaraStore.getState().enabled !== false && autoSubtitleEnabled(),
    log: (...args) => devLog('netflix', 'native track', ...args),
  });
  let hydrationTimer: number | null = null;
  /** TRUE when the user picked a subtitle track by hand: hands off. */
  let manualTrackChoice = false;
  /**
   * The player must END UP on the language being learned.
   *
   * The hydration borrows the track for a moment, and Netflix debounces rapid
   * switches: measured on the owner's episode, the player could stay on the
   * NATIVE track (the source line turned Spanish and the notice read «No pude
   * cambiarlos a English»). The watcher cannot repair it — it only acts while
   * we do NOT have a track for the learning language, and after a hydration we
   * do. So this guard checks the player's own selection and puts it back.
   * Bounded: a couple of checks per episode, and never after a manual choice.
   */
  const restoreSourceTrack = (): void => {
    if (manualTrackChoice || !autoSubtitleEnabled()) return;
    const source = (useKivaraStore.getState().translate.sourceLang || 'en')
      .split(/[-_]/)[0]
      .toLowerCase();
    void listSubtitleTracks()
      .then((list) => {
        const current = (list.current?.bcp47 ?? '').split(/[-_]/)[0].toLowerCase();
        if (!current || current === source || manualTrackChoice) return;
        return switchSubtitleToLanguage(source);
      })
      .catch(() => undefined);
  };
  /** Late la hidratación hasta que el reproductor esté asentado (ver arriba). */
  const armNativeHydration = () => {
    let ticks = 0;
    hydrationTimer = window.setInterval(() => {
      ticks += 1;
      const settled = hydrator.tick();
      // The guard runs on its own beats: the hydration may have settled long
      // ago (the track already in the bus) and still have left the player on
      // the native track.
      if (ticks === 2 || ticks === 6) restoreSourceTrack();
      if (settled && ticks >= 6 && hydrationTimer !== null) {
        window.clearInterval(hydrationTimer);
        hydrationTimer = null;
      }
    }, 1500);
  };
  // PR #177: ZERO Cadmium traffic at t = 0. Netflix is still negotiating the
  // stream (the <video> has no metadata yet); a bridge command here lands in
  // the middle of the player's own boot and stalls the video load. Wait for
  // the media to settle (`readyState >= 1` — or one `loadedmetadata`), THEN
  // the 1500 ms grace, THEN one probe (the normal case: the manifest hook
  // already delivered without touching Cadmium).
  let manifestSyncTimer: number | null = null;
  let settleListener: (() => void) | null = null;
  let settleVideo: HTMLVideoElement | null = null;
  let destroyed = false;
  const armDeferredNativeTrack = () => {
    const arm = () => {
      if (settleVideo && settleListener) {
        settleVideo.removeEventListener('loadedmetadata', settleListener);
        settleVideo.removeEventListener('canplay', settleListener);
      }
      settleListener = null;
      settleVideo = null;
      if (destroyed) return;
      manifestSyncTimer = window.setTimeout(() => {
        manifestSyncTimer = null;
        if (!destroyed) requestNativeTrack();
      }, 1500);
    };
    const video = findNetflixVideo();
    if (!video || video.readyState >= 1) {
      arm();
      return;
    }
    settleVideo = video;
    settleListener = arm;
    video.addEventListener('loadedmetadata', arm, { once: true });
    video.addEventListener('canplay', arm, { once: true });
  };
  armDeferredNativeTrack();
  armNativeHydration();
  // PR #177: ZERO Cadmium traffic at t = 0. Defer both the watcher and the
  // metadata probe until the <video> has loadedmetadata / canplay; teardown
  // cancels the timer and listeners.
  let bootTimer: number | null = null;
  let bootListener: (() => void) | null = null;
  let bootVideo: HTMLVideoElement | null = null;
  const startBoot = () => {
    if (destroyed || bootTimer !== null || bootListener === null) return;
    if (bootVideo) {
      bootVideo.removeEventListener('loadedmetadata', bootListener);
      bootVideo.removeEventListener('canplay', bootListener);
    }
    bootListener = null;
    bootVideo = null;
    bootTimer = window.setTimeout(() => {
      bootTimer = null;
      if (destroyed) return;
      trackWatcher.start();
      void mediaThroughMainWorld()
        .then((media) => {
          if (destroyed) return;
          mainMedia = media;
          const video = findNetflixVideo();
          if (video) mainMediaByVideo.set(video, media);
        })
        .catch(() => {});
    }, 300);
  };
  bootVideo = findNetflixVideo();
  if (!bootVideo || bootVideo.readyState >= 1) {
    bootListener = () => {};
    startBoot();
  } else {
    bootListener = startBoot;
    bootVideo.addEventListener('loadedmetadata', startBoot, { once: true });
    bootVideo.addEventListener('canplay', startBoot, { once: true });
  }

  return {
    ...adapter,
    // PR #172: a track chosen in OUR menu must survive the automatic switch.
    markManualSubtitleChoice: () => {
      // Two sides of the same decision: the watcher stops switching for this
      // episode, and the adapter adopts the track that arrives next even if it
      // is not in the learning language.
      manualTrackChoice = true;
      adapter.markManualTrack?.();
      trackWatcher.markManualChoice();
    },
    destroy() {
      destroyed = true;
      if (manifestSyncTimer !== null) window.clearTimeout(manifestSyncTimer);
      if (hydrationTimer !== null) window.clearInterval(hydrationTimer);
      if (bootTimer !== null) window.clearTimeout(bootTimer);
      if (settleListener && settleVideo) {
        settleVideo.removeEventListener('loadedmetadata', settleListener);
        settleVideo.removeEventListener('canplay', settleListener);
      }
      if (bootListener && bootVideo) {
        bootVideo.removeEventListener('loadedmetadata', bootListener);
        bootVideo.removeEventListener('canplay', bootListener);
      }
      settleListener = bootListener = null;
      settleVideo = bootVideo = null;
      trackWatcher.stop();
      adapter.destroy?.();
    },
  };
}
